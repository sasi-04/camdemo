import asyncio
import json
import logging
import uuid
from contextlib import suppress
from datetime import datetime, timezone
from typing import Any, Optional

from fastapi import WebSocket
import redis.asyncio as aioredis

from app.core.config import settings
from app.services.event_bus import EVENT_CHANNEL

logger = logging.getLogger(__name__)


class WebSocketConnectionManager:
    """Manages authenticated WebSocket clients and Redis Pub/Sub cross-process broadcasts."""

    def __init__(self) -> None:
        self._connections: dict[str, dict[str, Any]] = {}
        self._lock = asyncio.Lock()
        self._listener_task: Optional[asyncio.Task] = None
        self._stop_event: Optional[asyncio.Event] = None

    async def connect(self, websocket: WebSocket, *, user_id: int, username: str, role: str) -> str:
        await websocket.accept()
        conn_id = str(uuid.uuid4())
        async with self._lock:
            self._connections[conn_id] = {
                "ws": websocket,
                "user_id": user_id,
                "username": username,
                "role": role,
            }
        logger.info("WebSocket connected | conn_id=%s | user=%s | role=%s", conn_id, username, role)
        return conn_id

    async def disconnect(self, conn_id: str) -> None:
        async with self._lock:
            removed = self._connections.pop(conn_id, None)
        if removed:
            logger.info("WebSocket disconnected | conn_id=%s | user=%s", conn_id, removed.get("username"))

    def active_count(self) -> int:
        return len(self._connections)

    def _filter_camera_authorized_targets(
        self,
        targets: list[tuple[str, dict[str, Any]]],
        *,
        camera_id: Optional[int],
        target_user_id: Optional[int],
    ) -> list[tuple[str, WebSocket]]:
        if target_user_id is not None:
            targets = [
                (cid, info)
                for cid, info in targets
                if int(info.get("user_id") or 0) == int(target_user_id)
                or info.get("role") in ("super_admin", "admin")
            ]
        if camera_id is None or not targets:
            return [(cid, info["ws"]) for cid, info in targets]

        needs_user_check = {
            int(info["user_id"])
            for _cid, info in targets
            if info.get("role") == "user"
        }
        needs_admin_check = {
            int(info["user_id"])
            for _cid, info in targets
            if info.get("role") == "admin"
        }
        allowed_users: set[int] = set()
        allowed_admins: set[int] = set()
        if needs_user_check or needs_admin_check:
            from app.db.database import SessionLocal
            from app.models.admin_camera_assignment import AdminCameraAssignment
            from app.models.camera_assignment import CameraAssignment

            db = SessionLocal()
            try:
                if needs_user_check:
                    rows = (
                        db.query(CameraAssignment.user_id)
                        .filter(
                            CameraAssignment.camera_id == int(camera_id),
                            CameraAssignment.status == "allocated",
                            CameraAssignment.user_id.in_(list(needs_user_check)),
                        )
                        .all()
                    )
                    allowed_users = {int(r.user_id) for r in rows}
                if needs_admin_check:
                    rows = (
                        db.query(AdminCameraAssignment.admin_id)
                        .filter(
                            AdminCameraAssignment.camera_id == int(camera_id),
                            AdminCameraAssignment.admin_id.in_(list(needs_admin_check)),
                        )
                        .all()
                    )
                    allowed_admins = {int(r.admin_id) for r in rows}
            except Exception:
                # Fail closed on authorization lookup errors
                logger.debug("WS camera authorization check failed", exc_info=True)
            finally:
                db.close()

        authorized: list[tuple[str, WebSocket]] = []
        for cid, info in targets:
            role = info.get("role")
            uid = int(info.get("user_id") or 0)
            if role == "super_admin":
                authorized.append((cid, info["ws"]))
            elif role == "admin" and uid in allowed_admins:
                authorized.append((cid, info["ws"]))
            elif role == "user" and uid in allowed_users:
                authorized.append((cid, info["ws"]))
        return authorized

    async def broadcast_envelope(self, envelope: dict[str, Any]) -> int:
        """Send an event envelope to connected clients authorized by _roles and camera assignment."""
        allowed_roles = set(envelope.get("_roles") or ["admin", "super_admin"])
        data = envelope.get("data") or {}
        client_payload = {
            "event": envelope.get("event", "unknown"),
            "event_id": envelope.get("event_id") or str(uuid.uuid4()),
            "timestamp": envelope.get("timestamp") or datetime.now(timezone.utc).isoformat(),
            "data": data,
        }
        event_name = str(envelope.get("event") or "")
        raw_cam_id = data.get("camera_id") if isinstance(data, dict) else None
        scope_cam_id: Optional[int] = None
        if raw_cam_id is not None and event_name.startswith(("camera.", "parameter.")):
            try:
                scope_cam_id = int(raw_cam_id)
            except (TypeError, ValueError):
                scope_cam_id = None
        raw_target_uid = envelope.get("_target_user_id")
        target_uid: Optional[int] = int(raw_target_uid) if raw_target_uid is not None else None

        async with self._lock:
            role_targets = [
                (cid, info)
                for cid, info in self._connections.items()
                if info.get("role") in allowed_roles
            ]

        targets = self._filter_camera_authorized_targets(
            role_targets,
            camera_id=scope_cam_id,
            target_user_id=target_uid,
        )

        sent = 0
        dead_ids: list[str] = []
        for cid, ws in targets:
            try:
                await ws.send_json(client_payload)
                sent += 1
            except Exception:
                dead_ids.append(cid)

        for cid in dead_ids:
            await self.disconnect(cid)
        return sent

    async def _pubsub_loop(self) -> None:
        assert self._stop_event is not None
        while not self._stop_event.is_set():
            client = None
            pubsub = None
            try:
                client = aioredis.from_url(settings.REDIS_URL, decode_responses=True)
                pubsub = client.pubsub()
                await pubsub.subscribe(EVENT_CHANNEL)
                logger.info("WebSocket Redis Pub/Sub listener subscribed to '%s'", EVENT_CHANNEL)

                while not self._stop_event.is_set():
                    message = await pubsub.get_message(ignore_subscribe_messages=True, timeout=1.0)
                    if message and message.get("type") == "message":
                        raw = message.get("data")
                        if isinstance(raw, str):
                            try:
                                envelope = json.loads(raw)
                                if isinstance(envelope, dict):
                                    # Relay worker-originated Test Camera events to MQTT via API's single mqtt_api_prod connection.
                                    if envelope.get("event") == "test_camera.event":
                                        tdata = envelope.get("data") or {}
                                        if not tdata.get("_mqtt_already_published") and tdata.get("session_id") and tdata.get("channel"):
                                            from app.services.test_camera_service import publish_test_camera_mqtt
                                            publish_test_camera_mqtt(
                                                str(tdata["session_id"]),
                                                str(tdata["channel"]),
                                                tdata.get("payload") or {},
                                                retain=bool(tdata.get("retain", False)),
                                            )
                                    await self.broadcast_envelope(envelope)
                            except Exception:
                                logger.debug("Malformed Pub/Sub event skipped", exc_info=True)
                    await asyncio.sleep(0.05)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.debug("WebSocket Pub/Sub listener waiting for Redis (%s)", type(exc).__name__)
                try:
                    await asyncio.wait_for(self._stop_event.wait(), timeout=3.0)
                except asyncio.TimeoutError:
                    pass
            finally:
                if pubsub is not None:
                    with suppress(Exception):
                        await pubsub.unsubscribe(EVENT_CHANNEL)
                        await pubsub.close()
                if client is not None:
                    with suppress(Exception):
                        await client.aclose()

    def start_pubsub_listener(self) -> None:
        if self._listener_task is not None and not self._listener_task.done():
            return
        self._stop_event = asyncio.Event()
        self._listener_task = asyncio.create_task(self._pubsub_loop())

    async def stop_pubsub_listener(self) -> None:
        if self._stop_event is not None:
            self._stop_event.set()
        if self._listener_task is not None:
            self._listener_task.cancel()
            with suppress(asyncio.CancelledError):
                await self._listener_task
            self._listener_task = None
        async with self._lock:
            conns = list(self._connections.items())
            self._connections.clear()
        for _cid, info in conns:
            with suppress(Exception):
                await info["ws"].close(code=1001)


ws_manager = WebSocketConnectionManager()
