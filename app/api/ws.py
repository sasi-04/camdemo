from datetime import datetime, timezone
import json
import logging
import uuid

import jwt
from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.core.config import settings
from app.core.origins import is_ws_origin_allowed
from app.core.rate_limiter import check_rate_limit, get_verified_client_ip
from app.db.database import SessionLocal
from app.models.user import User
from app.services.ws_manager import ws_manager

logger = logging.getLogger(__name__)
router = APIRouter()


def _extract_ws_token(websocket: WebSocket) -> str:
    query_token = (websocket.query_params.get("token") or "").strip()
    if query_token:
        return query_token
    auth_header = (websocket.headers.get("authorization") or "").strip()
    if auth_header.lower().startswith("bearer "):
        return auth_header[7:].strip()
    return ""


def _authenticate_ws_user(token: str) -> tuple[User | None, int]:
    if not token:
        return None, 4401
    try:
        payload = jwt.decode(
            token,
            settings.JWT_SECRET,
            algorithms=["HS256"],
            options={"require": ["sub", "type", "exp", "iat", "jti"]},
        )
        if payload.get("type") != "access":
            return None, 4401
        user_id = int(payload.get("sub"))
        if user_id <= 0:
            return None, 4401
    except (jwt.InvalidTokenError, TypeError, ValueError):
        return None, 4401

    db = SessionLocal()
    try:
        user = db.query(User).filter(User.id == user_id).first()
        if user is None:
            return None, 4401
        if getattr(user, "is_active", True) is False:
            return None, 4403
        # Detach primitives before closing session
        db.expunge(user)
        return user, 0
    finally:
        db.close()


@router.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    origin = websocket.headers.get("origin")
    if not is_ws_origin_allowed(origin):
        logger.warning("Rejected WebSocket connection from disallowed origin: %r", origin)
        await websocket.close(code=4403)
        return
    ws_ip = get_verified_client_ip(websocket)
    allowed, _retry_after = check_rate_limit("ws", ws_ip, settings.RATE_LIMIT_WS_PER_MIN, 60)
    if not allowed:
        logger.warning("Rate limited WebSocket connection attempt from ip=%s", ws_ip)
        await websocket.close(code=4429)
        return
    token = _extract_ws_token(websocket)
    user, error_code = _authenticate_ws_user(token)
    if user is None:
        await websocket.close(code=error_code or 4401)
        return

    conn_id = await ws_manager.connect(
        websocket,
        user_id=user.id,
        username=user.username,
        role=user.role,
    )
    try:
        await websocket.send_json({
            "event": "system.connected",
            "event_id": str(uuid.uuid4()),
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "data": {
                "username": user.username,
                "role": user.role,
            },
        })
        while True:
            raw = await websocket.receive_text()
            if raw == "ping":
                await websocket.send_json({
                    "event": "pong",
                    "event_id": str(uuid.uuid4()),
                    "timestamp": datetime.now(timezone.utc).isoformat(),
                    "data": {},
                })
                continue
            try:
                parsed = json.loads(raw)
                if isinstance(parsed, dict) and parsed.get("type") == "ping":
                    await websocket.send_json({
                        "event": "pong",
                        "event_id": str(uuid.uuid4()),
                        "timestamp": datetime.now(timezone.utc).isoformat(),
                        "data": {},
                    })
            except Exception:
                pass
    except WebSocketDisconnect:
        pass
    finally:
        await ws_manager.disconnect(conn_id)
