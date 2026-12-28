"""
Super Admin-only Test Camera HTTP & WebSocket endpoints.
Completely isolated from production cameras and passenger ticket validation.
"""

from __future__ import annotations

import json
import logging
import uuid
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, WebSocket, WebSocketDisconnect, status
from pydantic import BaseModel, Field

from app.api.ws import _authenticate_ws_user, _extract_ws_token
from app.core.config import settings
from app.core.origins import is_ws_origin_allowed
from app.core.rate_limiter import check_rate_limit, get_verified_client_ip
from app.dependencies import get_current_super_admin
from app.models.user import User
from app.services import redis_queue, test_camera_queue
from app.services.test_camera_service import test_camera_manager, utc_now_iso

logger = logging.getLogger(__name__)
router = APIRouter()


class StartTestCameraRequest(BaseModel):
    target_fps: int = Field(default=1, ge=1, le=2)
    resolution: Literal["320x240", "640x480", "1280x720"] = "640x480"


@router.post("/test-camera/sessions")
def create_test_camera_session(
    body: Optional[StartTestCameraRequest] = None,
    current_user: User = Depends(get_current_super_admin),
):
    cfg = body or StartTestCameraRequest()
    session = test_camera_manager.start_session(
        owner_user_id=current_user.id,
        owner_ref=f"sa-{current_user.id}",
        target_fps=cfg.target_fps,
        resolution=cfg.resolution,
    )
    return session.to_summary()


@router.get("/test-camera/status")
def get_test_camera_pipeline_status(
    current_user: User = Depends(get_current_super_admin),
):
    depth = test_camera_queue.get_test_camera_queue_depth()
    hb = redis_queue.get_worker_heartbeat()
    return {
        "processing_mode": "validation_only",
        "processing_note": "No AI/CV inference model configured yet.",
        "stream_name": test_camera_queue.TEST_CAMERA_STREAM,
        "dlq_stream": test_camera_queue.TEST_CAMERA_DLQ_STREAM,
        "queue_depth": depth["stream_length"],
        "pending_count": depth["pending_count"],
        "dlq_length": depth["dlq_length"],
        "worker_status": hb.get("status", "unknown"),
        "worker_alive": bool(hb.get("alive", False)),
        "timestamp": utc_now_iso(),
    }


@router.get("/test-camera/sessions/{session_id}")
def get_test_camera_session(
    session_id: str,
    current_user: User = Depends(get_current_super_admin),
):
    session = test_camera_manager.get_session(session_id)
    if session is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Test camera session not found")
    if session.owner_user_id != current_user.id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Session belongs to another Super Admin")
    return session.to_summary()


@router.post("/test-camera/sessions/{session_id}/unstream")
def unstream_test_camera_session(
    session_id: str,
    current_user: User = Depends(get_current_super_admin),
):
    try:
        session = test_camera_manager.stop_session(session_id, current_user.id)
    except PermissionError:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Session belongs to another Super Admin")
    if session is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Test camera session not found")
    return session.to_summary()


def _envelope(event: str, data: dict) -> dict:
    return {
        "event": event,
        "event_id": str(uuid.uuid4()),
        "timestamp": utc_now_iso(),
        "data": data,
    }


@router.websocket("/test-camera/ws/{session_id}")
async def test_camera_websocket(websocket: WebSocket, session_id: str):
    origin = websocket.headers.get("origin")
    if not is_ws_origin_allowed(origin):
        logger.warning("Rejected test-camera WebSocket connection from disallowed origin: %r", origin)
        await websocket.close(code=4403)
        return
    ws_ip = get_verified_client_ip(websocket)
    allowed, _retry_after = check_rate_limit("ws", ws_ip, settings.RATE_LIMIT_WS_PER_MIN, 60)
    if not allowed:
        logger.warning("Rate limited test-camera WebSocket connection attempt from ip=%s", ws_ip)
        await websocket.close(code=4429)
        return
    token = _extract_ws_token(websocket)
    user, error_code = _authenticate_ws_user(token)
    if user is None:
        await websocket.close(code=error_code or 4401)
        return
    if user.role != "super_admin":
        await websocket.close(code=4403)
        return

    session = test_camera_manager.get_session(session_id)
    if session is None:
        await websocket.close(code=4404)
        return
    if session.owner_user_id != user.id:
        await websocket.close(code=4403)
        return

    await websocket.accept()
    await websocket.send_json(_envelope("stream.started", session.to_summary()))

    try:
        while True:
            raw = await websocket.receive_text()
            try:
                msg = json.loads(raw)
            except Exception:
                await websocket.send_json(
                    _envelope("frame.error", {"status": "Processing Failed", "error": "Invalid JSON message"})
                )
                continue

            if not isinstance(msg, dict):
                continue

            msg_type = str(msg.get("type") or "").strip().lower()
            if msg_type == "ping":
                await websocket.send_json(_envelope("pong", {}))
                continue

            if msg_type == "unstream":
                stopped = test_camera_manager.stop_session(session_id, user.id)
                await websocket.send_json(
                    _envelope("stream.stopped", stopped.to_summary() if stopped else {"stream_status": "Stream Stopped"})
                )
                break

            if msg_type == "frame":
                try:
                    outcome = test_camera_manager.enqueue_frame(
                        session_id,
                        user.id,
                        content_type=str(msg.get("content_type") or ""),
                        data_base64=str(msg.get("data_base64") or ""),
                        width=msg.get("width") if isinstance(msg.get("width"), int) else None,
                        height=msg.get("height") if isinstance(msg.get("height"), int) else None,
                    )
                    await websocket.send_json(_envelope(outcome["event"], outcome))
                except PermissionError:
                    await websocket.close(code=4403)
                    return
                except KeyError:
                    await websocket.send_json(
                        _envelope("frame.error", {"status": "Processing Failed", "error": "Session not found"})
                    )
                    break
    except WebSocketDisconnect:
        pass
    finally:
        try:
            test_camera_manager.stop_session(session_id, user.id)
        except Exception:
            pass
