"""
Authenticated dynamic camera WSS agent relay, live viewer streaming WebSocket,
short-lived revocable camera-scoped stream URL issuance (with managed Cloudflare Tunnel
integration), device/ONVIF discovery, viewer inspection, snapshot endpoint, and
independent per-camera start/stop controls.

Security invariants:
- No unauthenticated endpoints, no public Quick Tunnels, no raw RTSP/MJPEG exposure.
- Agent WS requires `settings.CAMERA_AGENT_TOKEN` matched with `hmac.compare_digest`
  (fails closed if unset).
- Viewer WS and snapshot accept either Bearer/query JWT OR short-lived opaque stream
  token (`?st=<token>`) issued via `POST /camera/{id}/stream-url`, AND always re-verify
  live DB authorization + lifecycle status:
    * super_admin: allowed
    * admin: operational access to all active cameras
    * user: `is_active == True`, `lifecycle_status IN ('ACTIVE', 'ASSIGNED')`, AND
            explicit `camera_assignments.status == 'allocated'`
"""

from __future__ import annotations

import asyncio
import hmac
import json
import logging
import struct
from datetime import datetime, timezone
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, WebSocket, WebSocketDisconnect, status
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.api.ws import _authenticate_ws_user, _extract_ws_token
from app.core.config import settings
from app.core.crypto import (
    build_rtsp_url,
    decrypt_camera_credentials,
    encrypt_camera_credentials,
    redact_rtsp_url,
    redact_secrets_in_text,
    validate_rtsp_url,
)
from app.core.origins import is_ws_origin_allowed
from app.core.rate_limiter import check_rate_limit, get_verified_client_ip
from app.db.database import SessionLocal
from app.dependencies import get_current_admin, get_current_super_admin, get_current_user, get_db
from app.models.admin_camera_assignment import AdminCameraAssignment
from app.models.bus import Bus
from app.models.camera import Camera, USER_VISIBLE_LIFECYCLE_STATUSES
from app.models.camera_assignment import CameraAssignment
from app.models.camera_parameter import CameraParameter
from app.models.jetson_device import JetsonDevice
from app.models.user_camera_parameter_value import UserCameraParameterValue
from app.models.user import User
from app.services import event_bus, fleet_service
from app.services.audit_service import record_assignment_audit
from app.services.camera_relay import camera_relay_hub
from app.services.camera_service import serialize_camera
from app.services.frame_processor import USER_OVERRIDABLE_VISUAL_KEYS
from app.services.cloudflare_stream import (
    ensure_cloudflare_camera_route,
    get_cloudflare_tunnel_blockers,
    stream_token_store,
)
from app.services.ip_camera import (
    discover_onvif_devices,
    validate_onvif_target_ip,
    validate_onvif_xaddr,
)

logger = logging.getLogger(__name__)
router = APIRouter()


class StreamControlRequest(BaseModel):
    action: Literal["start", "stop", "auto"]


class OnvifDiscoverRequest(BaseModel):
    jetson_id: int | None = Field(default=None, ge=1)
    timeout_seconds: float = Field(default=3.0, ge=0.5, le=6.0)


class OnvifInspectRequest(BaseModel):
    ip_address: str = Field(..., min_length=3, max_length=64)
    onvif_port: int = Field(default=80, ge=1, le=65535)
    xaddr: str | None = Field(default=None, max_length=255)
    username: str | None = Field(default=None, max_length=128)
    password: str | None = Field(default=None, max_length=256)
    jetson_id: int | None = Field(default=None, ge=1)
    timeout_seconds: float = Field(default=4.0, ge=1.0, le=10.0)


class OnvifRegisterRequest(BaseModel):
    camera_name: str = Field(..., min_length=2, max_length=80)
    device_identifier: str | None = Field(default=None, max_length=255)
    ip_address: str = Field(..., min_length=3, max_length=64)
    onvif_port: int = Field(default=80, ge=1, le=65535)
    network_port: int = Field(default=554, ge=1, le=65535)
    rtsp_path: str = Field(default="/stream1", max_length=255)
    username: str | None = Field(default=None, max_length=128)
    password: str | None = Field(default=None, max_length=256)
    bus_pk: int | None = Field(default=None, ge=1)
    jetson_id: int | None = Field(default=None, ge=1)
    manufacturer: str | None = Field(default=None, max_length=128)
    model: str | None = Field(default=None, max_length=128)
    firmware_version: str | None = Field(default=None, max_length=128)
    serial_number: str | None = Field(default=None, max_length=128)
    selected_profile_token: str | None = Field(default=None, max_length=128)
    auth_status: str | None = Field(default=None, max_length=40)
    media_profiles: list[dict[str, Any]] = Field(default_factory=list, max_length=12)
    capabilities: dict[str, Any] = Field(default_factory=dict)


_FORBIDDEN_ONVIF_META_KEYS = {
    "password",
    "username",
    "rtsp_url",
    "stream_url",
    "token",
    "secret",
    "authorization",
    "encrypted_credentials",
}


def _strip_onvif_secrets(obj: Any) -> Any:
    if isinstance(obj, dict):
        cleaned: dict[str, Any] = {}
        for k, v in obj.items():
            kl = str(k).lower()
            if kl in _FORBIDDEN_ONVIF_META_KEYS:
                continue
            if kl == "redacted_rtsp_url" and isinstance(v, str):
                cleaned[k] = redact_rtsp_url(v)
            else:
                cleaned[k] = _strip_onvif_secrets(v)
        return cleaned
    if isinstance(obj, list):
        return [_strip_onvif_secrets(item) for item in obj[:12]]
    if isinstance(obj, str):
        return redact_secrets_in_text(obj)[:255]
    return obj


def _resolve_optional_jetson(db: Session, jetson_id: int | None) -> JetsonDevice | None:
    if jetson_id is None:
        return None
    jet = db.query(JetsonDevice).filter(JetsonDevice.id == jetson_id).first()
    if jet is None:
        raise HTTPException(status_code=404, detail="Jetson device not found")
    return jet


def _reconcile_onvif_list(db: Session, devices: list[dict[str, Any]]) -> list[dict[str, Any]]:
    rows = (
        db.query(Camera.id, Camera.camera_name, Camera.device_identifier, Camera.ip_address, Camera.bus_id, Camera.source_type)
        .filter(Camera.device_identifier.isnot(None) | (Camera.source_type == "ip_onvif"))
        .all()
    )
    by_dev = {
        str(r.device_identifier).strip().lower(): r
        for r in rows
        if r.device_identifier
    }
    by_ip = {
        str(r.ip_address).strip(): r
        for r in rows
        if r.ip_address and r.source_type == "ip_onvif"
    }
    out: list[dict[str, Any]] = []
    for raw in devices:
        dev = _strip_onvif_secrets(raw)
        dev_id = str(dev.get("device_identifier") or "").strip().lower()
        ip = str(dev.get("ip_address") or "").strip()
        match = by_dev.get(dev_id) or by_ip.get(ip)
        out.append({
            **dev,
            "registered_camera_id": int(match.id) if match else None,
            "registered_camera_name": match.camera_name if match else None,
            "registered_bus_pk": int(match.bus_id) if (match and match.bus_id is not None) else None,
        })
    return out


async def _run_onvif_discovery(
    *,
    db: Session,
    jetson_id: int | None,
    timeout_seconds: float,
) -> dict[str, Any]:
    jet = _resolve_optional_jetson(db, jetson_id)
    found: dict[str, dict[str, Any]] = {}
    agent_error: str | None = None
    backend_disabled = not bool(settings.ONVIF_ALLOW_BACKEND_LAN_DISCOVERY)

    if camera_relay_hub.agent_connected:
        res = await camera_relay_hub.send_agent_rpc(
            "discover_onvif",
            {
                "timeout_seconds": float(timeout_seconds),
                "allow_cidrs": settings.ONVIF_ALLOWED_CIDRS or "",
                "jetson_device_id": jet.jetson_device_id if jet else None,
            },
            timeout=max(8.0, float(timeout_seconds) + 5.0),
        )
        if res.get("ok"):
            for dev in res.get("devices") or []:
                dev_id = str(dev.get("device_identifier") or "").strip().lower()
                if dev_id:
                    found[dev_id] = {**_strip_onvif_secrets(dev), "device_identifier": dev_id, "discovered_via": "camera_agent"}
        else:
            agent_error = redact_secrets_in_text(str(res.get("error") or "Agent ONVIF discovery failed"))[:220]
    else:
        agent_error = "No authenticated onsite camera/Jetson agent is currently connected."

    if settings.ONVIF_ALLOW_BACKEND_LAN_DISCOVERY:
        for dev in discover_onvif_devices(
            timeout_seconds=min(3.0, float(timeout_seconds)),
            allow_cidrs=settings.ONVIF_ALLOWED_CIDRS or "",
        ):
            dev_id = str(dev.get("device_identifier") or "").strip().lower()
            if dev_id:
                found.setdefault(dev_id, {**_strip_onvif_secrets(dev), "device_identifier": dev_id, "discovered_via": "backend_lan"})

    camera_relay_hub.set_discovered_onvif_devices(
        list(found.values()),
        jetson_id=jet.jetson_device_id if jet else None,
        error=agent_error if not found else None,
    )
    reconciled = _reconcile_onvif_list(db, list(found.values()))
    state = camera_relay_hub.get_discovered_onvif_state()
    return {
        "count": len(reconciled),
        "devices": reconciled,
        "agent_connected": camera_relay_hub.agent_connected,
        "agent_error": agent_error,
        "backend_lan_discovery_disabled": backend_disabled,
        "jetson": (
            {
                "id": jet.id,
                "jetson_device_id": jet.jetson_device_id,
                "connectivity_status": jet.connectivity_status,
                "bus_pk": jet.bus_id,
            }
            if jet
            else None
        ),
        "last_discovery_at": state.get("last_discovery_at"),
    }


def _verify_agent_token(websocket: WebSocket) -> bool:
    expected = (settings.CAMERA_AGENT_TOKEN or "").strip()
    if not expected:
        return False
    auth = (websocket.headers.get("authorization") or "").strip()
    provided = auth[7:].strip() if auth.lower().startswith("bearer ") else ""
    if not provided:
        provided = (websocket.query_params.get("token") or "").strip()
    if not provided:
        return False
    return hmac.compare_digest(provided.encode("utf-8"), expected.encode("utf-8"))


def user_can_access_camera(
    db: Session,
    user: User,
    camera_id: int,
    *,
    for_viewing_only: bool = False,
) -> tuple[bool, str]:
    """Fail-closed per-camera authorization + lifecycle visibility check.

    - Start/stop/control stream operations (`for_viewing_only=False`): Admin (scoped) & Super Admin only.
    - View-only stream access (`for_viewing_only=True`): assigned Normal Users may view ONLY while
      Admin / Super Admin has explicitly started that camera's stream.
    """
    cam = db.query(Camera).filter(Camera.id == camera_id).first()
    if cam is None:
        return False, "Camera not found"
    lifecycle = getattr(cam, "lifecycle_status", "ACTIVE") or "ACTIVE"
    if not cam.is_active or lifecycle in ("DEACTIVATED", "REVOKED"):
        if getattr(user, "role", "") != "super_admin":
            return False, "Camera is inactive or revoked"
        return True, ""

    role = getattr(user, "role", "")
    if role in ("super_admin", "admin"):
        return True, ""
    if role == "user":
        if not for_viewing_only:
            return False, "Only Admin or Super Admin can start or control camera streams"
        if lifecycle not in USER_VISIBLE_LIFECYCLE_STATUSES:
            return False, "Camera has not been verified and activated yet"
        row = (
            db.query(CameraAssignment.id)
            .filter(
                CameraAssignment.user_id == user.id,
                CameraAssignment.camera_id == camera_id,
                CameraAssignment.status == "allocated",
            )
            .first()
        )
        if row is None:
            return False, "Camera is not allocated to your account"
        if not camera_relay_hub.is_stream_started_by_admin(camera_id):
            return False, "Stream has not been started by Super Admin"
        return True, ""
    return False, "Your role cannot access camera streams"


def _resolve_rtsp_runtime_config(cam: Camera) -> dict[str, Any] | None:
    if (getattr(cam, "source_type", "") or "") not in ("ip_rtsp", "ip_onvif"):
        return None
    creds = decrypt_camera_credentials(getattr(cam, "encrypted_credentials", None))
    rtsp_url = creds.get("rtsp_url")
    if not rtsp_url and cam.ip_address:
        rtsp_url = build_rtsp_url(
            ip_address=cam.ip_address,
            port=int(getattr(cam, "network_port", None) or 554),
            rtsp_path=getattr(cam, "rtsp_path", None) or "/stream1",
            username=creds.get("username", ""),
            password=creds.get("password", ""),
        )
    if not rtsp_url:
        return None
    return {
        "camera_id": int(cam.id),
        "camera_name": cam.camera_name,
        "rtsp_url": rtsp_url,
    }


def _persist_camera_relay_state(
    camera_id: int,
    *,
    is_online: bool,
    error: str | None = None,
    capabilities: dict | None = None,
    heartbeat: bool = False,
) -> None:
    db = SessionLocal()
    try:
        cam = db.query(Camera).filter(Camera.id == camera_id).first()
        if cam is None:
            return
        prev_online = bool(cam.is_online)
        cam.is_online = bool(is_online)
        cam.last_error = error[:255] if error else None
        now = datetime.now(timezone.utc)
        if heartbeat or is_online:
            cam.last_heartbeat_at = now
        if isinstance(capabilities, dict) and capabilities:
            cam.hardware_capabilities = capabilities
        if is_online and (getattr(cam, "lifecycle_status", "") in ("DRAFT", "CONNECTING")):
            cam.lifecycle_status = "ONLINE_PENDING_VERIFICATION"
        elif (not is_online) and (getattr(cam, "lifecycle_status", "") == "CONNECTING"):
            cam.lifecycle_status = "CONNECTION_ERROR"
        db.commit()
        if prev_online != bool(is_online):
            event_bus.publish_event(
                "camera.status",
                {
                    "camera_id": cam.id,
                    "camera_name": cam.camera_name,
                    "is_online": bool(cam.is_online),
                    "is_active": bool(cam.is_active),
                    "lifecycle_status": getattr(cam, "lifecycle_status", "ACTIVE"),
                    "last_error": cam.last_error,
                },
                roles=["admin", "super_admin", "user"],
            )
    except Exception:
        db.rollback()
        logger.debug("Unable to persist relay state for camera_id=%s", camera_id, exc_info=True)
    finally:
        db.close()


def _resolve_camera_for_device(device_identifier: str, hinted_camera_id: int | None = None) -> int | None:
    norm = (device_identifier or "").strip().lower()
    if not norm:
        return None
    db = SessionLocal()
    try:
        cam = db.query(Camera).filter(Camera.device_identifier == norm).first()
        if cam is not None:
            return int(cam.id)
        if hinted_camera_id is not None:
            by_id = db.query(Camera).filter(Camera.id == int(hinted_camera_id)).first()
            if by_id is not None and not by_id.device_identifier:
                return int(by_id.id)
        return None
    finally:
        db.close()


def _warm_user_visual_profile(db: Session, user_id: int, camera_id: int) -> None:
    """Load saved per-user visual overrides into relay memory so restarts/re-logins preserve them."""
    rows = (
        db.query(CameraParameter.key, UserCameraParameterValue.value)
        .join(UserCameraParameterValue, UserCameraParameterValue.parameter_id == CameraParameter.id)
        .filter(
            UserCameraParameterValue.user_id == int(user_id),
            UserCameraParameterValue.camera_id == int(camera_id),
            CameraParameter.key.in_(list(USER_OVERRIDABLE_VISUAL_KEYS)),
        )
        .all()
    )
    overrides = {str(key): val for key, val in rows if val is not None}
    camera_relay_hub.set_user_visual_profile(int(user_id), int(camera_id), overrides)


def _authenticate_stream_request(
    *,
    camera_id: int,
    stream_token: str | None,
    jwt_token: str | None,
) -> tuple[User | None, int]:
    """Authorize viewer using short-lived camera-scoped `st` token OR JWT, always re-checking DB."""
    if stream_token:
        rec = stream_token_store.validate(stream_token, camera_id=camera_id)
        if rec is None:
            return None, 4401
        db = SessionLocal()
        try:
            user = db.query(User).filter(User.id == int(rec["user_id"]), User.is_active.is_(True)).first()
            if user is None:
                return None, 4401
            ok, _reason = user_can_access_camera(db, user, camera_id, for_viewing_only=True)
            if not ok:
                return None, 4403
            db.expunge(user)
            return user, 0
        finally:
            db.close()

    user, err_code = _authenticate_ws_user(jwt_token)
    if user is None:
        return None, err_code or 4401
    db = SessionLocal()
    try:
        ok, _reason = user_can_access_camera(db, user, camera_id, for_viewing_only=True)
        if not ok:
            return None, 4403
        return user, 0
    finally:
        db.close()


@router.websocket("/camera-agent/ws")
async def camera_agent_websocket(websocket: WebSocket):
    """Outbound authenticated WSS endpoint for the dynamic camera capture agent."""
    if not _verify_agent_token(websocket):
        # Never let unauthenticated probes overwrite an active authenticated agent's status.
        if not camera_relay_hub.agent_connected:
            ts_utc = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
            camera_relay_hub.set_agent_error(
                f"Rejected unauthenticated agent handshake ({ts_utc}): missing or invalid CAMERA_AGENT_TOKEN"
            )
        logger.warning("Rejected camera agent WebSocket: missing/invalid CAMERA_AGENT_TOKEN")
        await websocket.close(code=4401)
        return

    await websocket.accept()
    camera_relay_hub.set_agent_error(None)
    agent_id = (websocket.query_params.get("agent_id") or "windows-agent").strip()[:64]
    await camera_relay_hub.register_agent(websocket, agent_id)
    try:
        while True:
            msg = await websocket.receive()
            if msg.get("type") == "websocket.disconnect":
                break
            raw_bytes = msg.get("bytes")
            if raw_bytes is not None:
                if len(raw_bytes) <= 4:
                    continue
                (cam_id,) = struct.unpack(">I", raw_bytes[:4])
                jpeg = raw_bytes[4:]
                await camera_relay_hub.ingest_frame(int(cam_id), jpeg)
                continue

            raw_text = msg.get("text")
            if not raw_text:
                continue
            try:
                data = json.loads(raw_text)
            except Exception:
                continue
            mtype = data.get("type")

            if mtype == "ping":
                camera_relay_hub.record_agent_heartbeat()
                await websocket.send_json({"type": "pong", "ts": datetime.now(timezone.utc).isoformat()})
            elif mtype == "agent_heartbeat":
                camera_relay_hub.record_agent_heartbeat(agent_version=data.get("agent_version"))
            elif mtype == "register_devices":
                devices = data.get("devices") or []
                camera_relay_hub.set_discovered_devices(devices, agent_version=data.get("agent_version"))
                mapping: list[dict] = []
                for dev in devices:
                    dev_id = str(dev.get("device_identifier") or "").strip().lower()
                    hinted = dev.get("camera_id")
                    resolved_id = _resolve_camera_for_device(dev_id, hinted_camera_id=hinted)
                    if resolved_id is not None:
                        await camera_relay_hub.map_device(dev_id, resolved_id)
                        caps = dev.get("capabilities")
                        if isinstance(caps, dict) and caps:
                            _persist_camera_relay_state(
                                resolved_id,
                                is_online=False,
                                error=None,
                                capabilities=caps,
                                heartbeat=False,
                            )
                        mapping.append({"device_identifier": dev_id, "camera_id": resolved_id, "matched": True})
                    else:
                        mapping.append({"device_identifier": dev_id, "camera_id": None, "matched": False})
                await websocket.send_json({"type": "register_ack", "devices": mapping})
            elif mtype == "heartbeat":
                dev_id = str(data.get("device_identifier") or "").strip().lower()
                cam_id = data.get("camera_id") or _resolve_camera_for_device(dev_id)
                if cam_id is None:
                    continue
                cam_id = int(cam_id)
                caps = data.get("capabilities") if isinstance(data.get("capabilities"), dict) else None
                connected = bool(data.get("camera_connected", False))
                await camera_relay_hub.update_camera_telemetry(
                    cam_id,
                    device_identifier=dev_id,
                    camera_connected=connected,
                    capture_fps=data.get("capture_fps"),
                    target_fps=data.get("target_fps"),
                    resolution=data.get("resolution"),
                    last_frame_at=data.get("last_frame_at"),
                    error=data.get("error"),
                    capabilities=caps,
                )
                _persist_camera_relay_state(
                    cam_id,
                    is_online=connected,
                    error=data.get("error"),
                    capabilities=caps,
                    heartbeat=True,
                )
            elif mtype in ("param_ack", "rpc_ack"):
                req_id = str(data.get("request_id") or "")
                if req_id:
                    camera_relay_hub.resolve_ack(req_id, data)
    except WebSocketDisconnect:
        pass
    finally:
        affected = await camera_relay_hub.unregister_agent(websocket)
        for cid in affected:
            _persist_camera_relay_state(cid, is_online=False, error="Camera agent disconnected")


@router.websocket("/camera/{camera_id}/stream-ws")
async def camera_viewer_stream_ws(websocket: WebSocket, camera_id: int):
    """Authenticated live binary JPEG stream WebSocket (accepts short-lived `?st=` OR JWT)."""
    origin = websocket.headers.get("origin")
    if not is_ws_origin_allowed(origin):
        logger.warning("Rejected camera stream WS from disallowed origin: %r", origin)
        await websocket.close(code=4403)
        return
    ws_ip = get_verified_client_ip(websocket)
    allowed, _retry = check_rate_limit("ws", ws_ip, settings.RATE_LIMIT_WS_PER_MIN, 60)
    if not allowed:
        await websocket.close(code=4429)
        return

    stream_tok = (websocket.query_params.get("st") or "").strip() or None
    jwt_tok = _extract_ws_token(websocket) if not stream_tok else None
    user, err_code = _authenticate_stream_request(
        camera_id=camera_id,
        stream_token=stream_tok,
        jwt_token=jwt_tok,
    )
    if user is None:
        await websocket.close(code=err_code or 4401)
        return

    # Load transient RTSP config into relay hub when streaming IP cameras
    db = SessionLocal()
    try:
        cam = db.query(Camera).filter(Camera.id == camera_id).first()
        if cam is not None and (getattr(cam, "source_type", "") in ("ip_rtsp", "ip_onvif")):
            try:
                rtsp_cfg = _resolve_rtsp_runtime_config(cam)
                camera_relay_hub.set_rtsp_stream_config(camera_id, rtsp_cfg)
            except ValueError:
                pass
        if getattr(user, "role", "") == "user":
            _warm_user_visual_profile(db, user.id, camera_id)
    finally:
        db.close()

    await websocket.accept()
    await websocket.send_json({
        "event": "stream.status",
        "data": camera_relay_hub.get_camera_health_snapshot(camera_id),
    })
    conn_id = await camera_relay_hub.add_viewer(
        camera_id,
        websocket,
        user_id=user.id,
        username=user.username,
        role=user.role,
    )
    try:
        while True:
            try:
                raw = await asyncio.wait_for(websocket.receive_text(), timeout=20.0)
            except asyncio.TimeoutError:
                # Re-verify token + DB authorization periodically so revoked users drop immediately
                if stream_tok and stream_token_store.validate(stream_tok, camera_id=camera_id) is None:
                    await websocket.close(code=4401)
                    break
                db = SessionLocal()
                try:
                    still_ok, _ = user_can_access_camera(db, user, camera_id, for_viewing_only=True)
                finally:
                    db.close()
                if not still_ok:
                    await websocket.close(code=4403)
                    break
                await websocket.send_json({
                    "event": "stream.status",
                    "data": camera_relay_hub.get_camera_health_snapshot(camera_id),
                })
                continue
            if raw == "ping":
                await websocket.send_json({"event": "pong", "data": {}})
            elif raw == "status":
                await websocket.send_json({
                    "event": "stream.status",
                    "data": camera_relay_hub.get_camera_health_snapshot(camera_id),
                })
    except WebSocketDisconnect:
        pass
    finally:
        await camera_relay_hub.remove_viewer(camera_id, conn_id)


@router.post("/camera/{camera_id}/stream-url")
async def generate_secure_stream_url(
    camera_id: int,
    request: Request,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    Generate an authorized, short-lived, camera-scoped streaming URL when STREAM is clicked.

    - Reuses ONE managed Cloudflare Tunnel (idempotently updating its route) when configured.
    - When Cloudflare Tunnel/Access prerequisites are unavailable, returns the exact blockers
      and issues a short-lived revocable backend relay WSS URL — NEVER a public Quick Tunnel.
    """
    ok, reason = user_can_access_camera(db, current_user, camera_id)
    if not ok:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=reason)
    cam = db.query(Camera).filter(Camera.id == camera_id).first()
    if cam is None:
        raise HTTPException(status_code=404, detail="Camera not found")

    # Pre-warm RTSP runtime config (decrypted in memory only, never returned)
    if (getattr(cam, "source_type", "") in ("ip_rtsp", "ip_onvif")):
        try:
            camera_relay_hub.set_rtsp_stream_config(camera_id, _resolve_rtsp_runtime_config(cam))
        except ValueError as exc:
            raise HTTPException(status_code=500, detail=str(exc))

    # Issue short-lived opaque revocable stream token (never logged raw!)
    tok_info = stream_token_store.issue(
        user_id=current_user.id,
        role=current_user.role,
        camera_id=camera_id,
    )

    cf_result = ensure_cloudflare_camera_route(camera_id)
    if cf_result.get("configured"):
        cam.cf_hostname = cf_result["hostname"]
        cam.cf_route_id = cf_result["route_id"]
        db.commit()
        ws_url = f"wss://{cf_result['hostname']}/api/v1/camera/{camera_id}/stream-ws?st={tok_info['stream_token']}"
        snapshot_url = f"https://{cf_result['hostname']}/api/v1/camera/{camera_id}/snapshot.jpg?st={tok_info['stream_token']}"
        mode = "cloudflare_managed"
    else:
        scheme = "wss" if request.url.scheme == "https" else "ws"
        host = request.headers.get("host") or request.url.netloc
        http_scheme = "https" if scheme == "wss" else "http"
        ws_url = f"{scheme}://{host}/api/v1/camera/{camera_id}/stream-ws?st={tok_info['stream_token']}"
        snapshot_url = f"{http_scheme}://{host}/api/v1/camera/{camera_id}/snapshot.jpg?st={tok_info['stream_token']}"
        mode = "authenticated_backend_relay"

    record_assignment_audit(
        db,
        actor_user_id=current_user.id,
        target_user_id=current_user.id,
        camera_id=camera_id,
        action="stream_url_issued",
        details={
            "mode": mode,
            "token_id": tok_info["token_id"],
            "expires_at": tok_info["expires_at"],
            "cf_hostname": cf_result.get("hostname"),
        },
    )
    db.commit()

    return {
        "camera_id": camera_id,
        "camera_name": cam.camera_name,
        "mode": mode,
        "ws_url": ws_url,
        "snapshot_url": snapshot_url,
        "stream_token_id": tok_info["token_id"],
        "expires_at": tok_info["expires_at"],
        "ttl_seconds": tok_info["ttl_seconds"],
        "agent_connected": camera_relay_hub.agent_connected,
        "camera_health": camera_relay_hub.get_camera_health_snapshot(camera_id),
        "cloudflare_configured": bool(cf_result.get("configured")),
        "cloudflare_hostname": cf_result.get("hostname"),
        "cloudflare_blockers": cf_result.get("blockers") or [],
    }


@router.get("/camera/{camera_id}/snapshot.jpg")
def get_authenticated_snapshot(
    camera_id: int,
    st: str | None = Query(default=None),
    db: Session = Depends(get_db),
    request: Request = None,
):
    """Serve latest JPEG frame; requires valid `?st=` stream token OR Bearer JWT + DB auth."""
    auth_header = (request.headers.get("authorization") or "").strip() if request else ""
    jwt_tok = auth_header[7:].strip() if auth_header.lower().startswith("bearer ") else None
    user, err_code = _authenticate_stream_request(
        camera_id=camera_id,
        stream_token=st,
        jwt_token=jwt_tok,
    )
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN if err_code == 4403 else status.HTTP_401_UNAUTHORIZED,
            detail="Unauthorized camera snapshot access",
        )
    if getattr(user, "role", "") == "user":
        _warm_user_visual_profile(db, user.id, camera_id)
    jpeg = camera_relay_hub.get_latest_snapshot_for_viewer(
        camera_id,
        user_id=user.id,
        role=user.role,
    )
    if jpeg is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="No recent live frame available from camera agent",
        )
    return Response(
        content=jpeg,
        media_type="image/jpeg",
        headers={"Cache-Control": "no-store, no-cache, must-revalidate, max-age=0"},
    )


@router.post("/camera/{camera_id}/stream-control")
async def control_camera_stream(
    camera_id: int,
    payload: StreamControlRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    ok, reason = user_can_access_camera(db, current_user, camera_id)
    if not ok:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=reason)
    cam = db.query(Camera).filter(Camera.id == camera_id).first()
    rtsp_cfg = None
    if cam is not None and payload.action == "start":
        try:
            rtsp_cfg = _resolve_rtsp_runtime_config(cam)
        except ValueError as exc:
            raise HTTPException(status_code=500, detail=str(exc))
    res = await camera_relay_hub.set_manual_stream_control(camera_id, payload.action, rtsp_config=rtsp_cfg)
    stream_started = payload.action == "start"
    if payload.action == "stop":
        # Explicit source stop terminates ALL active viewers cleanly (never leaves orphans).
        await camera_relay_hub.disconnect_all_viewers(camera_id, reason="Stream stopped by administrator")
    elif not stream_started:
        await camera_relay_hub.disconnect_role_viewers(camera_id, role="user")
    snap = camera_relay_hub.get_camera_health_snapshot(camera_id)
    event_payload = {
        "camera_id": camera_id,
        "camera_name": cam.camera_name if cam else None,
        "is_online": bool(snap.get("is_online")),
        "camera_online": bool(snap.get("camera_online")),
        "capture_running": bool(snap.get("capture_running")),
        "source_streaming": bool(snap.get("source_streaming")),
        "stream_started_by_admin": stream_started,
        "streaming": bool(res.get("streaming")),
    }
    event_bus.publish_event(
        "camera.stream.started" if stream_started else "camera.stream.stopped",
        event_payload,
        roles=["super_admin", "admin", "user"],
    )
    event_bus.publish_event(
        "camera.status",
        event_payload,
        roles=["super_admin", "admin", "user"],
    )
    return res


@router.get("/camera/{camera_id}/viewers")
def list_camera_active_viewers(
    camera_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    ok, reason = user_can_access_camera(db, current_user, camera_id)
    if not ok:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=reason)
    viewers = camera_relay_hub.get_camera_viewers(camera_id)
    return {"camera_id": camera_id, "count": len(viewers), "viewers": viewers}


@router.get("/camera-agent/status")
def get_camera_agent_status(
    current_user: User = Depends(get_current_admin),
):
    return {
        **camera_relay_hub.get_agent_status(),
        "cloudflare_blockers": get_cloudflare_tunnel_blockers(),
        "cloudflare_configured": len(get_cloudflare_tunnel_blockers()) == 0,
    }


@router.get("/camera-agent/discovered-devices")
async def get_discovered_agent_devices(
    refresh: bool = Query(default=False),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    status_info = camera_relay_hub.get_agent_status()
    discovery_error = None
    if refresh and camera_relay_hub.agent_connected:
        res = await camera_relay_hub.send_agent_rpc("discover_devices", {}, timeout=10.0)
        if not res.get("ok"):
            discovery_error = res.get("error") or "Agent discovery request failed"
        status_info = camera_relay_hub.get_agent_status()

    # Always reconcile against live PostgreSQL cameras table so deleted cameras
    # NEVER remain marked as "Registered (Camera ID X)" in discovery responses.
    db_rows = (
        db.query(Camera.id, Camera.device_identifier)
        .filter(Camera.device_identifier.isnot(None))
        .all()
    )
    db_device_map = {
        str(row.device_identifier).strip().lower(): int(row.id)
        for row in db_rows
        if row.device_identifier
    }
    await camera_relay_hub.reconcile_registered_devices(db_device_map)

    devices = [
        {
            **dev,
            "registered_camera_id": db_device_map.get(str(dev.get("device_identifier") or "").strip().lower()),
        }
        for dev in camera_relay_hub.get_discovered_devices()
    ]
    if not camera_relay_hub.agent_connected:
        agent_state = "disconnected"
    elif discovery_error:
        agent_state = "error"
    elif not devices:
        agent_state = "no_devices_found"
    else:
        agent_state = "discovery_completed"
    return {
        "agent_connected": camera_relay_hub.agent_connected,
        "agent_state": agent_state,
        "agent_id": status_info.get("agent_id"),
        "agent_version": status_info.get("agent_version"),
        "last_heartbeat_at": status_info.get("last_heartbeat_at"),
        "last_discovery_at": status_info.get("last_discovery_at"),
        "discovery_error": discovery_error or status_info.get("last_error"),
        "discovered_count": len(devices),
        "devices": devices,
    }


@router.post("/camera-agent/discover-onvif")
async def discover_onvif_cameras(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    """Discover ONVIF cameras strictly via authenticated onsite agent (EC2 direct LAN scan disabled by default)."""
    allowed, _retry = check_rate_limit("admin_mutation", str(current_user.id), settings.RATE_LIMIT_ADMIN_MUTATION_PER_MIN, 60)
    if not allowed:
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail="Too many ONVIF discovery requests")
    return await _run_onvif_discovery(db=db, jetson_id=None, timeout_seconds=3.0)


@router.post("/camera-agent/onvif/discover")
async def discover_onvif_via_jetson(
    payload: OnvifDiscoverRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    """Trigger rate-limited ONVIF WS-Discovery via the connected onsite agent (never scans private LANs from EC2)."""
    allowed, _retry = check_rate_limit("admin_mutation", str(current_user.id), settings.RATE_LIMIT_ADMIN_MUTATION_PER_MIN, 60)
    if not allowed:
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail="Too many ONVIF discovery requests")
    return await _run_onvif_discovery(
        db=db,
        jetson_id=payload.jetson_id,
        timeout_seconds=payload.timeout_seconds,
    )


@router.get("/camera-agent/onvif/discovered")
def get_discovered_onvif_cameras(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    """Return latest ONVIF discovery results reconciled against live PostgreSQL cameras."""
    state = camera_relay_hub.get_discovered_onvif_state()
    devices = _reconcile_onvif_list(db, state.get("devices") or [])
    return {
        "count": len(devices),
        "devices": devices,
        "agent_connected": camera_relay_hub.agent_connected,
        "last_discovery_at": state.get("last_discovery_at"),
        "last_discovery_error": state.get("last_error"),
        "last_jetson_id": state.get("last_jetson_id"),
        "backend_lan_discovery_disabled": not bool(settings.ONVIF_ALLOW_BACKEND_LAN_DISCOVERY),
    }


@router.post("/camera-agent/onvif/inspect")
async def inspect_onvif_camera_endpoint(
    payload: OnvifInspectRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    """
    Validate private-LAN IP/XAddr and dispatch ONVIF SOAP inspection (`GetDeviceInformation`,
    `GetCapabilities`, `GetProfiles`, `GetStreamUri`) through the connected onsite agent.
    Passwords and credential-bearing RTSP URIs are NEVER returned or logged.
    """
    allowed, _retry = check_rate_limit("admin_mutation", str(current_user.id), settings.RATE_LIMIT_ADMIN_MUTATION_PER_MIN, 60)
    if not allowed:
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail="Too many ONVIF inspect requests")

    jet = _resolve_optional_jetson(db, payload.jetson_id)
    try:
        target_ip = validate_onvif_target_ip(payload.ip_address, allow_cidrs=settings.ONVIF_ALLOWED_CIDRS or "")
        safe_xaddr = None
        eff_port = int(payload.onvif_port)
        if payload.xaddr:
            safe_xaddr, target_ip, eff_port = validate_onvif_xaddr(
                payload.xaddr,
                expected_ip=target_ip,
                allow_cidrs=settings.ONVIF_ALLOWED_CIDRS or "",
            )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))

    if not camera_relay_hub.agent_connected:
        return {
            "ok": False,
            "reachable": False,
            "onvif_compatible": False,
            "agent_connected": False,
            "ip_address": target_ip,
            "onvif_port": eff_port,
            "auth_status": "unknown",
            "device_info": {},
            "capabilities": {},
            "media_profiles": [],
            "rtsp_available": False,
            "selected_profile_token": None,
            "redacted_rtsp_url": None,
            "error": "No authenticated onsite camera/Jetson agent is connected. EC2 backend does not probe private LAN IPs directly.",
        }

    res = await camera_relay_hub.send_agent_rpc(
        "inspect_onvif",
        {
            "ip_address": target_ip,
            "onvif_port": eff_port,
            "xaddr": safe_xaddr,
            "username": payload.username,
            "password": payload.password,
            "timeout_seconds": float(payload.timeout_seconds),
            "allow_cidrs": settings.ONVIF_ALLOWED_CIDRS or "",
            "jetson_device_id": jet.jetson_device_id if jet else None,
        },
        timeout=max(10.0, float(payload.timeout_seconds) + 6.0),
    )
    sanitized = _strip_onvif_secrets(res)
    sanitized["ip_address"] = target_ip
    sanitized["onvif_port"] = eff_port
    sanitized["agent_connected"] = camera_relay_hub.agent_connected
    if isinstance(sanitized.get("media_profiles"), list):
        for prof in sanitized["media_profiles"]:
            if isinstance(prof, dict) and prof.get("redacted_rtsp_url"):
                prof["redacted_rtsp_url"] = redact_rtsp_url(str(prof["redacted_rtsp_url"]))
    if sanitized.get("redacted_rtsp_url"):
        sanitized["redacted_rtsp_url"] = redact_rtsp_url(str(sanitized["redacted_rtsp_url"]))
    sanitized.pop("type", None)
    sanitized.pop("request_id", None)
    if sanitized.get("reachable"):
        camera_relay_hub.merge_onvif_inspection(sanitized)
    return sanitized


@router.post("/camera-agent/onvif/register", status_code=status.HTTP_201_CREATED)
def register_onvif_camera_endpoint(
    payload: OnvifRegisterRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    """
    Register a discovered or manually validated ONVIF PoE IP camera safely:
    - Validates private-LAN IP (blocks loopback/metadata/public SSRF targets).
    - Prevents duplicate camera_name or device_identifier (HTTP 409).
    - Encrypts camera credentials at rest using Fernet (`encrypted_credentials`).
    - Stores non-secret ONVIF capabilities & media profile metadata in `hardware_capabilities`.
    - Starts in `DRAFT` with `is_online=False` until real heartbeat/verification arrives.
    - Optionally assigns the camera to a bus via `fleet_service.assign_camera_to_bus`.
    - NEVER auto-selects the camera for FEDS processing.
    """
    clean_name = payload.camera_name.strip()
    if len(clean_name) < 2:
        raise HTTPException(status_code=422, detail="Camera name must be at least 2 characters")

    try:
        target_ip = validate_onvif_target_ip(payload.ip_address, allow_cidrs=settings.ONVIF_ALLOWED_CIDRS or "")
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))

    clean_path = (payload.rtsp_path or "/stream1").strip()
    if not clean_path.startswith("/"):
        clean_path = f"/{clean_path}"

    try:
        built_rtsp = build_rtsp_url(
            ip_address=target_ip,
            port=int(payload.network_port),
            rtsp_path=clean_path,
            username=payload.username or "",
            password=payload.password or "",
        )
        validate_rtsp_url(built_rtsp)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))

    dev_id = (payload.device_identifier or f"onvif:ip:{target_ip}:{payload.onvif_port}").strip().lower()[:255]
    if db.query(Camera.id).filter(func.lower(Camera.camera_name) == clean_name.lower()).first():
        raise HTTPException(status_code=409, detail="Camera name already exists")
    if db.query(Camera.id).filter(Camera.device_identifier == dev_id).first():
        raise HTTPException(status_code=409, detail="This ONVIF camera device identifier is already registered")

    jet = _resolve_optional_jetson(db, payload.jetson_id)
    bus: Bus | None = None
    if payload.bus_pk is not None:
        bus = db.query(Bus).filter(Bus.id == payload.bus_pk).first()
        if bus is None:
            raise HTTPException(status_code=404, detail="Bus not found")

    cred_payload: dict[str, Any] = {"rtsp_url": built_rtsp}
    if payload.username:
        cred_payload["username"] = payload.username
    if payload.password:
        cred_payload["password"] = payload.password
    encrypted = encrypt_camera_credentials(cred_payload)

    sanitized_profiles = _strip_onvif_secrets(payload.media_profiles or [])
    sanitized_caps = _strip_onvif_secrets(payload.capabilities or {})
    hw_caps: dict[str, Any] = {
        "onvif": {
            "manufacturer": payload.manufacturer,
            "model": payload.model,
            "firmware_version": payload.firmware_version,
            "serial_number": payload.serial_number,
            "auth_status": payload.auth_status or ("authenticated" if payload.username else "unauthenticated"),
            "selected_profile_token": payload.selected_profile_token,
            "media_profiles": sanitized_profiles,
            "capabilities": sanitized_caps,
            "registered_via_jetson_id": jet.jetson_device_id if jet else None,
            "redacted_rtsp_url": redact_rtsp_url(built_rtsp),
        }
    }

    cam = Camera(
        camera_name=clean_name,
        ip_address=target_ip,
        device_identifier=dev_id,
        device_type="poe_onvif",
        source_type="ip_onvif",
        connection_method="onvif",
        transport_mode="relay",
        lifecycle_status="DRAFT",
        network_port=int(payload.network_port),
        rtsp_path=clean_path,
        onvif_port=int(payload.onvif_port),
        encrypted_credentials=encrypted,
        hardware_capabilities=hw_caps,
        is_active=True,
        is_online=False,
    )
    db.add(cam)
    db.commit()
    db.refresh(cam)

    if bus is not None:
        fleet_service.assign_camera_to_bus(
            db,
            cam.id,
            bus.id,
            reason="Assigned during ONVIF camera registration",
            actor_user_id=current_user.id,
        )
        db.refresh(cam)

    record_assignment_audit(
        db,
        actor_user_id=current_user.id,
        camera_id=cam.id,
        action="onvif_camera_registered",
        details={
            "ip_address": target_ip,
            "onvif_port": int(payload.onvif_port),
            "network_port": int(payload.network_port),
            "bus_pk": bus.id if bus else None,
            "jetson_device_id": jet.jetson_device_id if jet else None,
            "selected_profile_token": payload.selected_profile_token,
            "manufacturer": payload.manufacturer,
            "model": payload.model,
            "feds_auto_selected": False,
        },
    )
    db.commit()

    serialized = serialize_camera(cam)
    event_bus.publish_event(
        "camera.updated",
        {"camera_id": cam.id, "camera": serialized},
        roles=["super_admin", "admin"],
    )
    return {
        "message": f"Registered ONVIF camera '{cam.camera_name}' in DRAFT (credentials encrypted at rest; not auto-selected for FEDS).",
        "camera": serialized,
    }
