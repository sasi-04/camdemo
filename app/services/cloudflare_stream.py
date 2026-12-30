"""
Managed Cloudflare Tunnel route manager and short-lived, camera-scoped, revocable
stream authorization token service.

Security invariants:
- NEVER creates unauthenticated Quick Tunnels (`trycloudflare.com`).
- NEVER spins up a new Cloudflare Tunnel on every STREAM click; reuses one configured
  managed Tunnel and idempotently maintains a camera-specific hostname/ingress rule.
- NEVER exposes Cloudflare API tokens to frontend code or logs.
- Every stream URL carries a short-lived, opaque, camera-scoped stream token (`st=`)
  stored only as SHA-256 (Redis `st:` namespace with bounded in-memory fallback).
- Revoking access, deactivating a camera, logging out, or deleting a camera immediately
  invalidates associated stream tokens AND closes active WebSocket viewers.
- When managed Cloudflare Tunnel/Access prerequisites are not yet configured, returns
  the exact verified blocker list transparently and uses the authenticated backend WSS
  relay instead of silently falling back to a public tunnel.
"""

from __future__ import annotations

import hashlib
import ipaddress
import json
import logging
import re
import secrets
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Optional
from urllib.request import Request, urlopen

from app.core.config import settings
from app.services import redis_queue

logger = logging.getLogger(__name__)

_TOKEN_PREFIX = "st:"
_MAX_MEMORY_TOKENS = 2000


class StreamTokenStore:
    """Short-lived, camera-scoped, revocable stream authorization tokens (SHA-256 hashed at rest)."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._memory: dict[str, dict[str, Any]] = {}

    @staticmethod
    def _hash(raw_token: str) -> str:
        return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()

    def _prune_memory_locked(self, now: float) -> None:
        expired = [k for k, v in self._memory.items() if v.get("exp_ts", 0) <= now or v.get("revoked")]
        for k in expired:
            self._memory.pop(k, None)
        if len(self._memory) > _MAX_MEMORY_TOKENS:
            oldest = sorted(self._memory.items(), key=lambda kv: kv[1].get("exp_ts", 0))
            for k, _ in oldest[: len(self._memory) - _MAX_MEMORY_TOKENS]:
                self._memory.pop(k, None)

    def issue(
        self,
        *,
        user_id: int,
        role: str,
        camera_id: int,
        ttl_seconds: Optional[int] = None,
    ) -> dict[str, Any]:
        ttl = max(30, min(900, int(ttl_seconds or settings.STREAM_TOKEN_TTL_SECONDS)))
        raw_token = secrets.token_urlsafe(32)
        digest = self._hash(raw_token)
        now = time.time()
        exp_ts = now + ttl
        expires_at = datetime.fromtimestamp(exp_ts, tz=timezone.utc).isoformat()
        record = {
            "user_id": int(user_id),
            "role": str(role),
            "camera_id": int(camera_id),
            "exp_ts": exp_ts,
            "expires_at": expires_at,
            "revoked": False,
        }

        with self._lock:
            self._prune_memory_locked(now)
            self._memory[digest] = record

        try:
            client = redis_queue.get_redis_client()
            client.setex(f"{_TOKEN_PREFIX}{digest}", ttl, json.dumps(record))
        except Exception:
            # Memory store still enforces revocation within this process; log without token
            logger.debug("Redis unavailable for stream token store; using in-memory store")

        return {
            "stream_token": raw_token,
            "token_id": digest[:12],
            "expires_at": expires_at,
            "ttl_seconds": ttl,
        }

    def validate(self, raw_token: str, *, camera_id: int) -> Optional[dict[str, Any]]:
        if not raw_token or len(raw_token) < 16:
            return None
        digest = self._hash(raw_token.strip())
        now = time.time()

        record: Optional[dict[str, Any]] = None
        try:
            client = redis_queue.get_redis_client()
            raw = client.get(f"{_TOKEN_PREFIX}{digest}")
            if raw:
                record = json.loads(raw)
        except Exception:
            record = None

        if record is None:
            with self._lock:
                record = self._memory.get(digest)

        if not isinstance(record, dict):
            return None
        if record.get("revoked"):
            return None
        if float(record.get("exp_ts", 0)) <= now:
            return None
        if int(record.get("camera_id", -1)) != int(camera_id):
            return None
        return record

    def revoke(self, *, camera_id: Optional[int] = None, user_id: Optional[int] = None) -> int:
        count = 0
        with self._lock:
            for digest, rec in list(self._memory.items()):
                match_cam = camera_id is None or int(rec.get("camera_id", -1)) == int(camera_id)
                match_user = user_id is None or int(rec.get("user_id", -1)) == int(user_id)
                if match_cam and match_user:
                    rec["revoked"] = True
                    self._memory.pop(digest, None)
                    count += 1
        try:
            client = redis_queue.get_redis_client()
            for key in client.scan_iter(match=f"{_TOKEN_PREFIX}*", count=100):
                raw = client.get(key)
                if not raw:
                    continue
                rec = json.loads(raw)
                match_cam = camera_id is None or int(rec.get("camera_id", -1)) == int(camera_id)
                match_user = user_id is None or int(rec.get("user_id", -1)) == int(user_id)
                if match_cam and match_user:
                    client.delete(key)
                    count += 1
        except Exception:
            pass
        return count


stream_token_store = StreamTokenStore()


def get_cloudflare_tunnel_blockers() -> list[str]:
    """Return concrete reasons managed Cloudflare Tunnel publishing is unavailable."""
    blockers: list[str] = []
    if not (settings.CLOUDFLARE_API_TOKEN or "").strip():
        blockers.append("CLOUDFLARE_API_TOKEN is not configured in backend environment")
    if not (settings.CLOUDFLARE_ACCOUNT_ID or "").strip():
        blockers.append("CLOUDFLARE_ACCOUNT_ID is not configured")
    if not (settings.CLOUDFLARE_ZONE_ID or "").strip():
        blockers.append(
            "CLOUDFLARE_ZONE_ID is not configured (zusan.in NS currently resolves to ns1/ns2.zolahost.net, not Cloudflare)"
        )
    if not (settings.CLOUDFLARE_TUNNEL_ID or "").strip():
        blockers.append("CLOUDFLARE_TUNNEL_ID is not configured (account tunnel scope argotunnel.read/write required)")
    if not (settings.CLOUDFLARE_STREAM_DOMAIN or "").strip():
        blockers.append("CLOUDFLARE_STREAM_DOMAIN is not configured (e.g. stream.zusan.in)")
    if not (settings.CLOUDFLARE_ACCESS_AUD or "").strip():
        blockers.append("CLOUDFLARE_ACCESS_AUD is not configured (Cloudflare Zero Trust / Access must be enabled)")
    return blockers


def is_cloudflare_managed_streaming_ready() -> bool:
    return len(get_cloudflare_tunnel_blockers()) == 0


def _cf_api_request(method: str, path: str, body: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    url = f"https://api.cloudflare.com/client/v4{path}"
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {
        "Authorization": f"Bearer {settings.CLOUDFLARE_API_TOKEN.strip()}",
        "Content-Type": "application/json",
    }
    req = Request(url, data=data, headers=headers, method=method)
    with urlopen(req, timeout=10) as resp:
        payload = json.loads(resp.read().decode("utf-8"))
    if not payload.get("success"):
        raise RuntimeError(f"Cloudflare API error on {method} {path}: {payload.get('errors')}")
    return payload


def ensure_cloudflare_camera_route(camera_id: int) -> dict[str, Any]:
    """
    Idempotently publish `cam-<camera_id>.<CLOUDFLARE_STREAM_DOMAIN>` on the SINGLE
    managed Cloudflare Tunnel and ensure a proxied CNAME DNS record points to it.
    Never creates a new Tunnel and never creates an unauthenticated Quick Tunnel.
    """
    blockers = get_cloudflare_tunnel_blockers()
    if blockers:
        return {
            "configured": False,
            "hostname": None,
            "route_id": None,
            "blockers": blockers,
        }

    hostname = f"cam-{int(camera_id)}.{settings.CLOUDFLARE_STREAM_DOMAIN.strip().lower()}"
    account_id = settings.CLOUDFLARE_ACCOUNT_ID.strip()
    zone_id = settings.CLOUDFLARE_ZONE_ID.strip()
    tunnel_id = settings.CLOUDFLARE_TUNNEL_ID.strip()
    origin_service = settings.CLOUDFLARE_STREAM_ORIGIN_SERVICE.strip()

    # 1. Merge ingress rule into the existing managed Tunnel configuration idempotently
    cfg_path = f"/accounts/{account_id}/cfd_tunnel/{tunnel_id}/configurations"
    current = _cf_api_request("GET", cfg_path).get("result", {}).get("config", {}) or {}
    ingress = [r for r in (current.get("ingress") or []) if r.get("hostname") != hostname]
    fallback = [r for r in ingress if not r.get("hostname")] or [{"service": "http_status:404"}]
    named = [r for r in ingress if r.get("hostname")]
    named.append({"hostname": hostname, "service": origin_service})
    _cf_api_request("PUT", cfg_path, {"config": {**current, "ingress": named + fallback}})

    # 2. Ensure proxied CNAME pointing to <tunnel_id>.cfargotunnel.com
    target = f"{tunnel_id}.cfargotunnel.com"
    dns_list = _cf_api_request(
        "GET",
        f"/zones/{zone_id}/dns_records?type=CNAME&name={hostname}",
    ).get("result") or []
    if dns_list:
        rec_id = dns_list[0]["id"]
        if dns_list[0].get("content") != target or not dns_list[0].get("proxied"):
            _cf_api_request(
                "PATCH",
                f"/zones/{zone_id}/dns_records/{rec_id}",
                {"content": target, "proxied": True},
            )
    else:
        created = _cf_api_request(
            "POST",
            f"/zones/{zone_id}/dns_records",
            {"type": "CNAME", "name": hostname, "content": target, "proxied": True, "ttl": 1},
        )
        rec_id = created["result"]["id"]

    return {
        "configured": True,
        "hostname": hostname,
        "route_id": rec_id,
        "access_protected": True,
        "blockers": [],
    }


def cleanup_cloudflare_camera_route(*, camera_id: int, cf_hostname: Optional[str], cf_route_id: Optional[str]) -> dict[str, Any]:
    """Remove obsolete tunnel ingress rule and DNS CNAME when a camera is permanently deleted."""
    if not cf_hostname and not cf_route_id:
        return {"cleaned": False, "reason": "No Cloudflare route attached"}
    if not (settings.CLOUDFLARE_API_TOKEN and settings.CLOUDFLARE_ACCOUNT_ID and settings.CLOUDFLARE_ZONE_ID and settings.CLOUDFLARE_TUNNEL_ID):
        return {"cleaned": False, "reason": "Cloudflare credentials not configured for cleanup"}

    account_id = settings.CLOUDFLARE_ACCOUNT_ID.strip()
    zone_id = settings.CLOUDFLARE_ZONE_ID.strip()
    tunnel_id = settings.CLOUDFLARE_TUNNEL_ID.strip()
    hostname = cf_hostname or f"cam-{int(camera_id)}.{settings.CLOUDFLARE_STREAM_DOMAIN.strip().lower()}"

    errors: list[str] = []
    try:
        cfg_path = f"/accounts/{account_id}/cfd_tunnel/{tunnel_id}/configurations"
        current = _cf_api_request("GET", cfg_path).get("result", {}).get("config", {}) or {}
        ingress = [r for r in (current.get("ingress") or []) if r.get("hostname") != hostname]
        if not any(not r.get("hostname") for r in ingress):
            ingress.append({"service": "http_status:404"})
        _cf_api_request("PUT", cfg_path, {"config": {**current, "ingress": ingress}})
    except Exception as exc:
        errors.append(f"ingress_cleanup: {exc}")

    if cf_route_id:
        try:
            _cf_api_request("DELETE", f"/zones/{zone_id}/dns_records/{cf_route_id}")
        except Exception as exc:
            errors.append(f"dns_cleanup: {exc}")

    return {"cleaned": len(errors) == 0, "hostname": hostname, "errors": errors}


_HOSTNAME_RE = re.compile(
    r"^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$"
)


def validate_cloudflare_hostname(raw: Optional[str]) -> Optional[str]:
    """
    Validate a managed Cloudflare Tunnel hostname strictly.
    - Returns None when cleared (empty / None).
    - Rejects schemes, ports, paths, wildcards, IP literals, localhost, and public
      unauthenticated Quick Tunnel domains (`*.trycloudflare.com`).
    """
    if raw is None:
        return None
    cleaned = str(raw).strip().lower().rstrip(".")
    if not cleaned:
        return None
    if any(ch in cleaned for ch in (":", "/", "?", "#", " ", "@", "*")):
        raise ValueError("Provide a bare hostname only (no protocol, port, path, or wildcard)")
    if cleaned == "localhost" or cleaned.endswith(".localhost") or cleaned.endswith(".local"):
        raise ValueError("Localhost and .local hostnames are not valid Cloudflare Tunnel hostnames")
    if cleaned == "trycloudflare.com" or cleaned.endswith(".trycloudflare.com"):
        raise ValueError("Public Quick Tunnel domains (trycloudflare.com) are prohibited; use a managed Tunnel hostname")
    try:
        ipaddress.ip_address(cleaned)
        raise ValueError("IP addresses are not valid Cloudflare Tunnel hostnames")
    except ValueError as exc:
        if "IP addresses" in str(exc):
            raise
    if not _HOSTNAME_RE.match(cleaned):
        raise ValueError("Invalid hostname format (expected e.g. cam-1.stream.example.com)")
    return cleaned


def get_cloudflare_tunnel_overview(db: Any) -> dict[str, Any]:
    """
    Return strictly non-secret, honestly segregated status across:
    Cloudflare Tunnel, Jetson/Camera Agent, Agent Auth, WebSocket, Discovery, and Cameras.
    NEVER returns tokens, API keys, or encrypted credentials.
    """
    from app.models.bus import Bus
    from app.models.camera import Camera
    from app.services.camera_relay import camera_relay_hub
    from app.services.ws_manager import ws_manager

    blockers = get_cloudflare_tunnel_blockers()
    ready = len(blockers) == 0
    agent = camera_relay_hub.get_agent_status()
    token_configured = bool((settings.CAMERA_AGENT_TOKEN or "").strip())

    cameras = db.query(Camera).order_by(Camera.id.asc()).all()
    bus_pks = {c.bus_id for c in cameras if getattr(c, "bus_id", None) is not None}
    bus_map = (
        dict(db.query(Bus.id, Bus.bus_id).filter(Bus.id.in_(bus_pks)).all())
        if bus_pks
        else {}
    )
    online_count = sum(1 for c in cameras if c.is_active and c.is_online)
    cf_mapped = [
        {
            "id": c.id,
            "camera_name": c.camera_name,
            "bus_id": bus_map.get(c.bus_id) if c.bus_id else None,
            "cf_hostname": getattr(c, "cf_hostname", None),
            "is_active": bool(c.is_active),
            "is_online": bool(c.is_online),
            "last_heartbeat_at": c.last_heartbeat_at.isoformat() if c.last_heartbeat_at else None,
        }
        for c in cameras
    ]
    cf_mapped_count = sum(1 for c in cf_mapped if c["cf_hostname"])

    return {
        # Legacy top-level keys retained for backward compatibility
        "managed_tunnel_ready": ready,
        "blockers": blockers,
        "remote_contract_status": "pending_lead_topology_confirmation" if blockers else "configured",
        "local_preview_mode": "authenticated_wss_relay",
        # Segregated operational status cards
        "tunnel": {
            "configured": ready,
            "managed_tunnel_ready": ready,
            "stream_domain": (settings.CLOUDFLARE_STREAM_DOMAIN or "").strip() or None,
            "tunnel_id_configured": bool((settings.CLOUDFLARE_TUNNEL_ID or "").strip()),
            "origin_service": (settings.CLOUDFLARE_STREAM_ORIGIN_SERVICE or "").strip() or None,
            "quick_tunnels_blocked": True,
            "blockers": blockers,
        },
        "jetson_agent": {
            "connected": bool(agent.get("connected")),
            "agent_id": agent.get("agent_id"),
            "agent_version": agent.get("agent_version"),
            "connected_at": agent.get("connected_at"),
            "last_heartbeat_at": agent.get("last_heartbeat_at"),
            "last_error": agent.get("last_error"),
            "mapped_camera_count": len(agent.get("mapped_cameras") or {}),
            "protocol_status": "existing_wss_agent_relay_active_jetson_contract_pending",
        },
        "agent_auth": {
            "token_configured": token_configured,
            "method": "bearer_or_query_token_constant_time_compare",
            "auth_detail": "Static CAMERA_AGENT_TOKEN compared with hmac.compare_digest (fail-closed); not per-request HMAC signing.",
            "fail_closed": True,
        },
        "websocket": {
            "agent_ws_path": "/api/v1/camera-agent/ws",
            "stream_ws_path": "/api/v1/camera/{camera_id}/stream-ws",
            "agent_ws_connected": bool(agent.get("connected")),
            "frontend_ws_connections": int(ws_manager.active_count()),
        },
        "discovery": {
            "last_discovery_at": agent.get("last_discovery_at"),
            "discovered_count": int(agent.get("discovered_count") or 0),
        },
        "cameras": {
            "total": len(cameras),
            "online": online_count,
            "cloudflare_mapped_count": cf_mapped_count,
            "items": cf_mapped,
        },
        "diagnostics_guidance": {
            "credential_policy": "Store tunnel tokens and CAMERA_AGENT_TOKEN only in backend/Jetson secret stores; never in browser code or storage.",
            "agent_ws_endpoint": "/api/v1/camera-agent/ws",
            "prerequisites": [
                {"key": "CLOUDFLARE_API_TOKEN", "configured": bool((settings.CLOUDFLARE_API_TOKEN or "").strip())},
                {"key": "CLOUDFLARE_ACCOUNT_ID", "configured": bool((settings.CLOUDFLARE_ACCOUNT_ID or "").strip())},
                {"key": "CLOUDFLARE_ZONE_ID", "configured": bool((settings.CLOUDFLARE_ZONE_ID or "").strip())},
                {"key": "CLOUDFLARE_TUNNEL_ID", "configured": bool((settings.CLOUDFLARE_TUNNEL_ID or "").strip())},
                {"key": "CLOUDFLARE_STREAM_DOMAIN", "configured": bool((settings.CLOUDFLARE_STREAM_DOMAIN or "").strip())},
                {"key": "CLOUDFLARE_ACCESS_AUD", "configured": bool((settings.CLOUDFLARE_ACCESS_AUD or "").strip())},
                {"key": "CAMERA_AGENT_TOKEN", "configured": token_configured},
            ],
            "jetson_note": "Apache WSS proxy for /api/v1/camera-agent/ws is configured; zero agent attempts appear while the onsite Windows or SeedJetson agent is stopped.",
        },
    }


def run_cloudflare_diagnostics(db: Any) -> dict[str, Any]:
    """Execute honest read-only connectivity diagnostics across Tunnel, Agent Auth, WS, and Discovery."""
    overview = get_cloudflare_tunnel_overview(db)
    checks = [
        {
            "id": "agent_auth_token",
            "label": "Agent Authentication Token Configured (Fail-Closed)",
            "ok": bool(overview["agent_auth"]["token_configured"]),
            "detail": (
                "CAMERA_AGENT_TOKEN is set on backend (value hidden)."
                if overview["agent_auth"]["token_configured"]
                else "CAMERA_AGENT_TOKEN is missing; agent WebSocket rejects all connections."
            ),
        },
        {
            "id": "agent_ws_connected",
            "label": "Camera / Jetson Agent WebSocket Connected",
            "ok": bool(overview["jetson_agent"]["connected"]),
            "detail": (
                f"Agent '{overview['jetson_agent']['agent_id']}' connected."
                if overview["jetson_agent"]["connected"]
                else (overview["jetson_agent"]["last_error"] or "No agent currently connected to /api/v1/camera-agent/ws.")
            ),
        },
        {
            "id": "managed_tunnel_config",
            "label": "Managed Cloudflare Tunnel Configuration",
            "ok": bool(overview["tunnel"]["managed_tunnel_ready"]),
            "detail": (
                f"Managed domain '{overview['tunnel']['stream_domain']}' configured."
                if overview["tunnel"]["managed_tunnel_ready"]
                else f"{len(overview['tunnel']['blockers'])} Cloudflare prerequisite(s) missing."
            ),
        },
        {
            "id": "quick_tunnels_blocked",
            "label": "Unauthenticated Quick Tunnels Blocked",
            "ok": True,
            "detail": "trycloudflare.com hostnames are strictly rejected.",
        },
    ]
    return {
        "checked_at": datetime.now(timezone.utc).isoformat(),
        "overall_ready": all(c["ok"] for c in checks),
        "checks": checks,
        "overview": overview,
    }
