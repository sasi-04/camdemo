"""
Real HTTP(S) stream health monitoring for registered cameras (e.g., Camera ID 5 - WEB CAM).

Probes the camera streaming service's `/health` endpoint derived from `cameras.stream_url`
(e.g. `https://<tunnel>/stream.mjpg` -> `https://<tunnel>/health`) using strict TLS
verification, safe timeouts, and short caching.

Guarantees:
- Zero fabricated status: unreachable, timed-out, or stale streams report OFFLINE.
- Active (`is_active`) and online (`is_online`) remain strictly separate.
- Updates `cameras.is_online`, `last_heartbeat_at`, `last_message_at`, and `last_error`
  in PostgreSQL from real observed health responses (never using manual fake flags).
- No database schema changes required.
"""

from __future__ import annotations

import json
import logging
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from threading import Lock
from typing import Any, Optional

from sqlalchemy.orm import Session

from app.models.camera import Camera
from app.services import event_bus

logger = logging.getLogger(__name__)

STATUS_HEALTHY = "HEALTHY"
STATUS_WARNING = "WARNING"
STATUS_OFFLINE = "OFFLINE"
STATUS_UNKNOWN = "UNKNOWN"

HEALTH_CACHE_TTL_SECONDS = 10.0
MIN_FORCE_INTERVAL_SECONDS = 3.0
HTTP_TIMEOUT_SECONDS = 4.0
HEARTBEAT_DB_REFRESH_SECONDS = 15.0
WARN_FRAME_AGE_SECONDS = 3.0
OFFLINE_FRAME_AGE_SECONDS = 10.0

_cache_lock = Lock()
_health_cache: dict[int, tuple[float, dict[str, Any]]] = {}


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _utc_now_iso() -> str:
    return _utc_now().isoformat()


def _sanitize_error(msg: Any, max_len: int = 240) -> str:
    text = str(msg or "").replace("\r", " ").replace("\n", " ").strip()
    text = re.sub(r"([a-zA-Z][a-zA-Z0-9+.-]*://)[^/\s@]+@", r"\1***@", text)
    return text[:max_len]


def derive_health_url(stream_url: Optional[str]) -> Optional[str]:
    """
    Convert an HTTP(S) stream URL such as `https://example.trycloudflare.com/stream.mjpg`
    to its sibling `/health` endpoint `https://example.trycloudflare.com/health`.
    Returns None for empty or non-HTTP(S) schemes (e.g. rtsp://).
    """
    raw = (stream_url or "").strip()
    if not raw:
        return None
    parsed = urllib.parse.urlparse(raw)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return None
    path = parsed.path or ""
    if "/" in path:
        base_path = path.rsplit("/", 1)[0]
    else:
        base_path = ""
    health_path = f"{base_path}/health" if base_path else "/health"
    return urllib.parse.urlunparse((parsed.scheme, parsed.netloc, health_path, "", "", ""))


def _parse_iso_dt(raw: Any) -> Optional[datetime]:
    if not raw:
        return None
    try:
        dt = datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except Exception:
        return None


def clear_camera_health_cache() -> None:
    with _cache_lock:
        _health_cache.clear()


def probe_camera_stream_health(
    stream_url: Optional[str],
    *,
    timeout: float = HTTP_TIMEOUT_SECONDS,
) -> dict[str, Any]:
    """Perform a live HTTP(S) probe against the camera's `/health` endpoint."""
    now_iso = _utc_now_iso()
    raw_url = (stream_url or "").strip()
    health_url = derive_health_url(raw_url)
    base: dict[str, Any] = {
        "stream_url": raw_url or None,
        "health_url": health_url,
        "stream_url_status": "not_configured" if not raw_url else "unknown",
        "health_status": STATUS_UNKNOWN,
        "is_online": None,
        "camera_connected": None,
        "capture_fps": None,
        "target_fps": None,
        "resolution": None,
        "last_frame_at": None,
        "last_frame_age_seconds": None,
        "uptime_seconds": None,
        "response_time_ms": None,
        "http_code": None,
        "checked_at": now_iso,
        "error": None,
    }
    if not raw_url:
        return base
    if health_url is None:
        base["stream_url_status"] = "unsupported_protocol"
        base["error"] = "Automated HTTP health check applies to http(s) stream URLs only"
        return base

    t0 = time.perf_counter()
    try:
        req = urllib.request.Request(
            health_url,
            method="GET",
            headers={"User-Agent": "CameraControl-StreamHealth/1.0", "Accept": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            code = int(getattr(resp, "status", resp.getcode()) or 0)
            body = json.loads(resp.read().decode("utf-8"))
            base["http_code"] = code
            base["response_time_ms"] = elapsed_ms
            if not isinstance(body, dict):
                base["health_status"] = STATUS_OFFLINE
                base["is_online"] = False
                base["stream_url_status"] = "invalid_response"
                base["error"] = "Invalid JSON health response"
                return base

            reported_status = str(body.get("status") or "").upper()
            cam_connected = bool(body.get("camera_connected", False))
            frame_age = body.get("last_frame_age_seconds")
            frame_age_f = float(frame_age) if frame_age is not None else None
            last_frame_at = body.get("last_frame_at")
            err = body.get("error")

            base.update({
                "camera_connected": cam_connected,
                "capture_fps": body.get("capture_fps"),
                "target_fps": body.get("target_fps"),
                "resolution": body.get("resolution"),
                "last_frame_at": last_frame_at,
                "last_frame_age_seconds": frame_age_f,
                "uptime_seconds": body.get("uptime_seconds"),
                "error": _sanitize_error(err) if err else None,
            })

            if not cam_connected or reported_status == STATUS_OFFLINE or (frame_age_f is not None and frame_age_f > OFFLINE_FRAME_AGE_SECONDS):
                base["health_status"] = STATUS_OFFLINE
                base["is_online"] = False
                base["stream_url_status"] = "offline"
                if not base["error"]:
                    base["error"] = "Camera stream offline or no recent frames"
            elif reported_status == STATUS_WARNING or frame_age_f is None or frame_age_f > WARN_FRAME_AGE_SECONDS:
                base["health_status"] = STATUS_WARNING
                base["is_online"] = True
                base["stream_url_status"] = "degraded"
                if not base["error"]:
                    base["error"] = f"Delayed frames ({frame_age_f}s)" if frame_age_f is not None else "Awaiting first frame"
            else:
                base["health_status"] = STATUS_HEALTHY
                base["is_online"] = True
                base["stream_url_status"] = "reachable"
            return base
    except urllib.error.HTTPError as exc:
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        base["http_code"] = int(exc.code)
        base["response_time_ms"] = elapsed_ms
        base["health_status"] = STATUS_OFFLINE
        base["is_online"] = False
        base["stream_url_status"] = "http_error"
        base["error"] = f"Health endpoint returned HTTP {exc.code}: {_sanitize_error(exc.reason)}"
        return base
    except Exception as exc:
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        base["response_time_ms"] = elapsed_ms
        base["health_status"] = STATUS_OFFLINE
        base["is_online"] = False
        base["stream_url_status"] = "unreachable"
        base["error"] = f"Stream unreachable: {_sanitize_error(exc)}"
        return base


def _sync_camera_db_state(db: Session, camera: Camera, health: dict[str, Any]) -> None:
    """Persist real connectivity changes & heartbeat timestamps cleanly without schema changes."""
    new_online = health.get("is_online")
    if new_online is None:
        return  # Unsupported protocol or not configured — do not overwrite existing status
    now = _utc_now()
    prev_online = bool(getattr(camera, "is_online", False))
    prev_hb = getattr(camera, "last_heartbeat_at", None)
    if prev_hb is not None and prev_hb.tzinfo is None:
        prev_hb = prev_hb.replace(tzinfo=timezone.utc)
    hb_age = (now - prev_hb).total_seconds() if prev_hb is not None else 9999.0

    state_changed = prev_online != bool(new_online)
    new_err = (health.get("error") or None)
    if new_err:
        new_err = new_err[:255]
    err_changed = (getattr(camera, "last_error", None) or None) != new_err

    if not state_changed and not err_changed and (not new_online or hb_age < HEARTBEAT_DB_REFRESH_SECONDS):
        return

    try:
        camera.is_online = bool(new_online)
        camera.last_error = new_err
        if new_online:
            camera.last_heartbeat_at = now
            frame_dt = _parse_iso_dt(health.get("last_frame_at"))
            if frame_dt is not None:
                camera.last_message_at = frame_dt
        db.commit()
        db.refresh(camera)
        if state_changed:
            event_bus.publish_event(
                "camera.status",
                {
                    "camera_id": camera.id,
                    "camera_name": camera.camera_name,
                    "is_online": bool(camera.is_online),
                    "is_active": bool(camera.is_active),
                    "health_status": health.get("health_status"),
                    "last_error": camera.last_error,
                },
                roles=["admin", "super_admin", "user"],
            )
    except Exception:
        db.rollback()
        logger.debug("Unable to persist stream health for camera_id=%s", camera.id, exc_info=True)


def get_camera_stream_health(
    camera: Camera,
    *,
    db: Optional[Session] = None,
    force: bool = False,
) -> dict[str, Any]:
    """
    Return real stream health for a camera.
    - For `transport_mode == 'relay'` (or cameras with a `device_identifier` and no HTTP URL),
      read real heartbeat/FPS/frame status straight from `camera_relay_hub`.
    - For legacy `http(s)` stream URLs, preserve the existing HTTP `/health` probe.
    """
    transport_mode = (getattr(camera, "transport_mode", None) or "").strip().lower()
    stream_url = getattr(camera, "stream_url", None)
    if transport_mode == "simulation":
        from app.core.config import settings
        sim_enabled = bool(getattr(settings, "DEMO_SIMULATION_ENABLED", False))
        return {
            "stream_url": None,
            "health_url": None,
            "stream_url_status": "simulated" if sim_enabled else "simulation_disabled",
            "health_status": "SIMULATED" if sim_enabled else STATUS_OFFLINE,
            "is_online": sim_enabled and bool(getattr(camera, "is_active", True)),
            "camera_connected": sim_enabled and bool(getattr(camera, "is_active", True)),
            "simulated": True,
            "capture_fps": None,
            "resolution": None,
            "stream_started_by_admin": False,
            "last_heartbeat_at": _utc_now_iso() if sim_enabled else None,
            "error": None if sim_enabled else "Local demo simulation adapter is disabled",
        }
    if transport_mode == "relay" and not (stream_url and derive_health_url(stream_url) is not None):
        from app.services.camera_relay import camera_relay_hub
        snap = camera_relay_hub.get_camera_health_snapshot(camera.id)
        if db is not None and getattr(camera, "is_active", True) is not False and snap.get("last_heartbeat_at") is not None:
            _sync_camera_db_state(db, camera, snap)
        return snap

    if not stream_url or derive_health_url(stream_url) is None:
        if getattr(camera, "device_identifier", None):
            from app.services.camera_relay import camera_relay_hub
            return camera_relay_hub.get_camera_health_snapshot(camera.id)
        return probe_camera_stream_health(stream_url)

    now_mono = time.monotonic()
    with _cache_lock:
        entry = _health_cache.get(camera.id)
        if entry is not None:
            ts, cached_url, data = entry if len(entry) == 3 else (entry[0], None, entry[1])
            age = now_mono - ts
            if cached_url == stream_url:
                if (not force and age < HEALTH_CACHE_TTL_SECONDS) or (force and age < MIN_FORCE_INTERVAL_SECONDS):
                    return data

    result = probe_camera_stream_health(stream_url)
    with _cache_lock:
        _health_cache[camera.id] = (time.monotonic(), stream_url, result)  # type: ignore[assignment]

    if db is not None and getattr(camera, "is_active", True) is not False:
        _sync_camera_db_state(db, camera, result)
    return result
