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
import json
import logging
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
        blockers.append("CLOUDFLARE_ZONE_ID is not configured (zusan.in zone is currently pending NS delegation)")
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
