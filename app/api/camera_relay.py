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
    * admin: fail-closed (explicit `admin_camera_assignments` row required)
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
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.api.ws import _authenticate_ws_user, _extract_ws_token
from app.core.config import settings
from app.core.crypto import build_rtsp_url, decrypt_camera_credentials
from app.core.origins import is_ws_origin_allowed
from app.core.rate_limiter import check_rate_limit, get_verified_client_ip
from app.db.database import SessionLocal
from app.dependencies import get_current_admin, get_current_super_admin, get_current_user, get_db
from app.models.admin_camera_assignment import AdminCameraAssignment
from app.models.camera import Camera, USER_VISIBLE_LIFECYCLE_STATUSES
from app.models.camera_assignment import CameraAssignment
from app.models.camera_parameter import CameraParameter
from app.models.user_camera_parameter_value import UserCameraParameterValue
from app.models.user import User
from app.services import event_bus
from app.services.audit_service import record_assignment_audit
from app.services.camera_relay import camera_relay_hub
from app.services.frame_processor import USER_OVERRIDABLE_VISUAL_KEYS
from app.services.cloudflare_stream import (
    ensure_cloudflare_camera_route,
    get_cloudflare_tunnel_blockers,
    stream_token_store,
)
from app.services.ip_camera import discover_onvif_devices

logger = logging.getLogger(__name__)
router = APIRouter()


class StreamControlRequest(BaseModel):
    action: Literal["start", "stop", "auto"]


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
    if role == "super_admin":
        return True, ""
    if role == "admin":
        row = (
            db.query(AdminCameraAssignment.id)
            .filter(
                AdminCameraAssignment.admin_id == user.id,
                AdminCameraAssignment.camera_id == camera_id,
            )
            .first()
        )
        if row is None:
            return False, "Camera is outside your assigned Admin scope"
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
        camera_relay_hub.set_agent_error("Authentication failed: missing or invalid CAMERA_AGENT_TOKEN")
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
    current_user: User = Depends(get_current_super_admin),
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
    current_user: User = Depends(get_current_super_admin),
):
    """Discover ONVIF cameras via connected agent (preferred) plus backend LAN multicast."""
    found: dict[str, dict[str, Any]] = {}
    agent_error = None
    if camera_relay_hub.agent_connected:
        res = await camera_relay_hub.send_agent_rpc("discover_onvif", {"timeout_seconds": 3.0}, timeout=8.0)
        if res.get("ok"):
            for dev in res.get("devices") or []:
                if dev.get("device_identifier"):
                    found[dev["device_identifier"]] = {**dev, "discovered_via": "camera_agent"}
        else:
            agent_error = res.get("error")
    for dev in discover_onvif_devices(timeout_seconds=2.0):
        found.setdefault(dev["device_identifier"], {**dev, "discovered_via": "backend_lan"})
    return {
        "count": len(found),
        "devices": list(found.values()),
        "agent_connected": camera_relay_hub.agent_connected,
        "agent_error": agent_error,
    }
