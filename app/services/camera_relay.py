"""
Authenticated in-memory relay hub connecting the Windows dual-camera agent (outbound WSS)
to authorized browser viewers (authenticated WSS binary JPEG frames + snapshot endpoint).

Design guarantees:
- Zero public stream URLs or unauthenticated camera endpoints.
- Bounded memory: stores only the single latest JPEG frame per camera (<= 512 KB, 10s TTL).
- On-demand streaming: asks the agent to emit JPEG frames only while >= 1 authorized viewer
  is connected (or explicit start requested), reducing CPU and bandwidth.
- Independent per-camera lifecycle: start/stop/disconnect on one camera never affects the other.
- Immediate revocation: disconnecting a user's or admin's access closes their live stream WS.
- Honest telemetry: stale/disconnected cameras always report OFFLINE (never fabricated online).
"""

from __future__ import annotations

import asyncio
import logging
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Optional

from fastapi import WebSocket

from app.core.config import settings
from app.services.frame_processor import (
    USER_OVERRIDABLE_VISUAL_KEYS,
    profile_signature,
    transform_jpeg_for_profile,
)

logger = logging.getLogger(__name__)


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


@dataclass
class RelayCameraState:
    camera_id: int
    device_identifier: str = ""
    streaming_requested: bool = False
    manual_stream_override: Optional[bool] = None  # None = auto on-demand, True = forced on, False = forced off
    camera_connected: bool = False
    capture_fps: Optional[float] = None
    target_fps: Optional[int] = None
    resolution: Optional[str] = None
    last_heartbeat_mono: float = 0.0
    last_heartbeat_at: Optional[str] = None
    last_frame_mono: float = 0.0
    last_frame_at: Optional[str] = None
    last_error: Optional[str] = None
    latest_jpeg: Optional[bytes] = None
    frame_seq: int = 0
    capabilities: dict[str, Any] = field(default_factory=dict)


class CameraRelayHub:
    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._agent_ws: Optional[WebSocket] = None
        self._agent_id: Optional[str] = None
        self._agent_version: Optional[str] = None
        self._agent_connected_at: Optional[str] = None
        self._agent_last_heartbeat_at: Optional[str] = None
        self._agent_last_error: Optional[str] = None
        self._last_discovery_at: Optional[str] = None
        self._last_onvif_discovery_at: Optional[str] = None
        self._last_onvif_discovery_error: Optional[str] = None
        self._last_onvif_discovery_jetson_id: Optional[str] = None
        self._cameras: dict[int, RelayCameraState] = {}
        self._device_to_camera_id: dict[str, int] = {}
        self._viewers: dict[int, dict[str, dict[str, Any]]] = {}
        self._pending_acks: dict[str, asyncio.Future[dict[str, Any]]] = {}
        self._discovered_devices: dict[str, dict[str, Any]] = {}
        self._discovered_onvif_devices: dict[str, dict[str, Any]] = {}
        self._rtsp_configs: dict[int, dict[str, Any]] = {}
        # Isolated per-(user_id, camera_id) visual override profiles (never touch hardware!)
        self._user_visual_profiles: dict[tuple[int, int], dict[str, Any]] = {}
        # Per-camera lock to serialize hardware parameter writes so concurrent requests never race.
        self._camera_param_locks: dict[int, asyncio.Lock] = {}

    def _get_or_create_state(self, camera_id: int) -> RelayCameraState:
        state = self._cameras.get(camera_id)
        if state is None:
            state = RelayCameraState(camera_id=camera_id)
            self._cameras[camera_id] = state
        return state

    def _should_stream(self, state: RelayCameraState) -> bool:
        if state.manual_stream_override is False:
            return False
        if state.manual_stream_override is True:
            return True
        return len(self._viewers.get(state.camera_id) or {}) > 0

    @property
    def agent_connected(self) -> bool:
        return self._agent_ws is not None

    def is_stream_started_by_admin(self, camera_id: int) -> bool:
        """True only when Admin / Super Admin explicitly started streaming for this camera."""
        state = self._cameras.get(int(camera_id))
        return bool(state is not None and state.manual_stream_override is True)

    async def disconnect_all_viewers(self, camera_id: int, reason: str = "Stream stopped by administrator") -> int:
        """Immediately disconnect ALL live viewer sockets for a camera (used on explicit source stop)."""
        cid = int(camera_id)
        targets: list[tuple[str, WebSocket]] = []
        async with self._lock:
            bucket = self._viewers.get(cid) or {}
            for conn_id, info in bucket.items():
                targets.append((conn_id, info["ws"]))
        closed = 0
        for conn_id, ws in targets:
            await self.remove_viewer(cid, conn_id)
            try:
                await ws.close(code=4403, reason=reason)
            except Exception:
                pass
            closed += 1
        return closed

    async def disconnect_role_viewers(self, camera_id: int, role: str = "user") -> int:
        """Immediately disconnect live viewer sockets matching a role (e.g. when Admin stops stream)."""
        cid = int(camera_id)
        targets: list[tuple[str, WebSocket]] = []
        async with self._lock:
            bucket = self._viewers.get(cid) or {}
            for conn_id, info in bucket.items():
                if str(info.get("role") or "") == role:
                    targets.append((conn_id, info["ws"]))
        closed = 0
        for conn_id, ws in targets:
            await self.remove_viewer(cid, conn_id)
            try:
                await ws.close(code=4403, reason="Stream stopped by administrator")
            except Exception:
                pass
            closed += 1
        return closed

    async def register_agent(self, ws: WebSocket, agent_id: str) -> None:
        old_ws: Optional[WebSocket] = None
        async with self._lock:
            old_ws = self._agent_ws
            self._agent_ws = ws
            self._agent_id = agent_id
            self._agent_connected_at = _utc_now_iso()
        if old_ws is not None and old_ws is not ws:
            try:
                await old_ws.close(code=4000, reason="Replaced by newer agent session")
            except Exception:
                pass
        logger.info("Camera agent connected | agent_id=%s", agent_id)
        await self._sync_matching_jetson_connectivity_async(agent_id, "online")

    async def unregister_agent(self, ws: WebSocket) -> list[int]:
        """Clear agent reference only if `ws` is the active agent socket; return affected camera IDs."""
        affected: list[int] = []
        agent_id = ""
        async with self._lock:
            if self._agent_ws is not ws:
                return []
            agent_id = str(self._agent_id or "")
            self._agent_ws = None
            for cid, state in self._cameras.items():
                if state.camera_connected or state.latest_jpeg is not None:
                    affected.append(cid)
                state.camera_connected = False
                state.latest_jpeg = None
                state.capture_fps = 0.0
                state.last_error = "Camera agent disconnected"
                state.streaming_requested = False
            for fut in self._pending_acks.values():
                if not fut.done():
                    fut.set_result({"ok": False, "status": "agent_disconnected", "error": "Camera agent disconnected"})
            self._pending_acks.clear()
            self._discovered_devices.clear()
            self._discovered_onvif_devices.clear()
        logger.warning("Camera agent disconnected; marked %d relay camera(s) offline", len(affected))
        if agent_id:
            await self._sync_matching_jetson_connectivity_async(agent_id, "offline")
        return affected

    async def _sync_matching_jetson_connectivity_async(self, agent_id: str, status_value: str) -> None:
        loop = asyncio.get_running_loop()
        await loop.run_in_executor(None, self._sync_matching_jetson_connectivity, agent_id, status_value)

    def _sync_matching_jetson_connectivity(self, agent_id: str, status_value: str) -> None:
        """Update JetsonDevice connectivity ONLY when a real registered row matches agent_id."""
        cleaned = str(agent_id or "").strip()
        if not cleaned:
            return
        try:
            from app.db.database import SessionLocal
            from app.models.inspector_fleet_assignment import InspectorBusAssignment
            from app.models.jetson_device import JetsonDevice
            from app.services import event_bus

            db = SessionLocal()
            try:
                jet = (
                    db.query(JetsonDevice)
                    .filter(JetsonDevice.jetson_device_id == cleaned)
                    .first()
                )
                if jet is None:
                    return
                jet.connectivity_status = status_value
                jet.last_heartbeat_at = datetime.now(timezone.utc)
                db.commit()
                assigned_uids: list[int] = []
                if jet.bus_id is not None:
                    assigned_uids = [
                        int(row.user_id)
                        for row in db.query(InspectorBusAssignment.user_id)
                        .filter(
                            InspectorBusAssignment.bus_id == jet.bus_id,
                            InspectorBusAssignment.status == "allocated",
                        )
                        .all()
                    ]
                event_bus.publish_event(
                    "jetson.updated",
                    {
                        "jetson_id": jet.id,
                        "jetson_device_id": jet.jetson_device_id,
                        "bus_pk": jet.bus_id,
                        "connectivity_status": jet.connectivity_status,
                        "is_active": jet.is_active,
                    },
                    roles=["super_admin", "admin", "user"] if assigned_uids else ["super_admin", "admin"],
                    notify_user_ids=assigned_uids or None,
                )
            finally:
                db.close()
        except Exception:
            logger.debug("Unable to sync Jetson connectivity for agent_id=%s", cleaned, exc_info=True)

    def record_agent_heartbeat(self, *, agent_version: Optional[str] = None) -> None:
        self._agent_last_heartbeat_at = _utc_now_iso()
        if agent_version:
            self._agent_version = str(agent_version)[:40]
        now_mono = time.monotonic()
        last_sync = getattr(self, "_last_jetson_hb_sync_mono", 0.0)
        if self._agent_id and (now_mono - last_sync) >= 30.0:
            self._last_jetson_hb_sync_mono = now_mono
            try:
                loop = asyncio.get_running_loop()
                loop.create_task(self._sync_matching_jetson_connectivity_async(self._agent_id, "online"))
            except RuntimeError:
                self._sync_matching_jetson_connectivity(self._agent_id, "online")

    def set_agent_error(self, message: Optional[str]) -> None:
        self._agent_last_error = str(message)[:255] if message else None

    def set_discovered_devices(self, devices: list[dict[str, Any]], *, agent_version: Optional[str] = None) -> None:
        if agent_version:
            self._agent_version = str(agent_version)[:40]
        self._last_discovery_at = _utc_now_iso()
        self._agent_last_heartbeat_at = _utc_now_iso()
        fresh: dict[str, dict[str, Any]] = {}
        for dev in devices or []:
            dev_id = str(dev.get("device_identifier") or "").strip().lower()
            if not dev_id:
                continue
            fresh[dev_id] = {
                "device_identifier": dev_id,
                "friendly_name": str(dev.get("friendly_name") or dev_id),
                "source_type": str(dev.get("source_type") or "usb"),
                "device_type": str(dev.get("device_type") or ""),
                "vid": dev.get("vid"),
                "pid": dev.get("pid"),
                "camera_connected": bool(dev.get("camera_connected", True)),
                "capabilities": dev.get("capabilities") if isinstance(dev.get("capabilities"), dict) else {},
                "discovered_at": _utc_now_iso(),
            }
        self._discovered_devices = fresh

    def get_discovered_devices(self) -> list[dict[str, Any]]:
        result = []
        for dev_id, info in sorted(self._discovered_devices.items()):
            result.append({
                **info,
                "registered_camera_id": self._device_to_camera_id.get(dev_id),
            })
        return result

    def set_discovered_onvif_devices(
        self,
        devices: list[dict[str, Any]],
        *,
        jetson_id: Optional[str] = None,
        error: Optional[str] = None,
    ) -> None:
        self._last_onvif_discovery_at = _utc_now_iso()
        self._last_onvif_discovery_jetson_id = str(jetson_id)[:128] if jetson_id else None
        self._last_onvif_discovery_error = str(error)[:255] if error else None
        if error and not devices:
            return
        fresh: dict[str, dict[str, Any]] = {}
        for dev in devices or []:
            dev_id = str(dev.get("device_identifier") or "").strip().lower()
            if not dev_id:
                continue
            existing = self._discovered_onvif_devices.get(dev_id) or {}
            fresh[dev_id] = {
                **existing,
                **dev,
                "device_identifier": dev_id,
                "discovered_at": _utc_now_iso(),
            }
        self._discovered_onvif_devices = fresh

    def merge_onvif_inspection(self, inspection: dict[str, Any]) -> None:
        ip = str(inspection.get("ip_address") or "").strip()
        if not ip:
            return
        for dev_id, info in list(self._discovered_onvif_devices.items()):
            if str(info.get("ip_address") or "").strip() == ip:
                self._discovered_onvif_devices[dev_id] = {
                    **info,
                    "onvif_compatible": inspection.get("onvif_compatible"),
                    "auth_status": inspection.get("auth_status"),
                    "device_info": inspection.get("device_info"),
                    "manufacturer": (inspection.get("device_info") or {}).get("manufacturer") or info.get("manufacturer"),
                    "model": (inspection.get("device_info") or {}).get("model") or info.get("model"),
                    "firmware_version": (inspection.get("device_info") or {}).get("firmware_version"),
                    "serial_number": (inspection.get("device_info") or {}).get("serial_number"),
                    "capabilities": inspection.get("capabilities"),
                    "media_profiles": inspection.get("media_profiles") or [],
                    "rtsp_available": bool(inspection.get("rtsp_available")),
                    "selected_profile_token": inspection.get("selected_profile_token"),
                    "redacted_rtsp_url": inspection.get("redacted_rtsp_url"),
                    "last_inspected_at": _utc_now_iso(),
                    "last_error": inspection.get("error"),
                }

    def get_discovered_onvif_state(self) -> dict[str, Any]:
        return {
            "last_discovery_at": self._last_onvif_discovery_at,
            "last_error": self._last_onvif_discovery_error,
            "last_jetson_id": self._last_onvif_discovery_jetson_id,
            "devices": list(self._discovered_onvif_devices.values()),
        }

    def set_rtsp_stream_config(self, camera_id: int, rtsp_config: Optional[dict[str, Any]]) -> None:
        if rtsp_config is None:
            self._rtsp_configs.pop(int(camera_id), None)
        else:
            self._rtsp_configs[int(camera_id)] = rtsp_config

    def set_user_visual_profile(self, user_id: int, camera_id: int, overrides: Optional[dict[str, Any]]) -> None:
        """Set isolated in-memory visual transform profile for one (user_id, camera_id)."""
        key = (int(user_id), int(camera_id))
        if not overrides:
            self._user_visual_profiles.pop(key, None)
            return
        cleaned = {
            k: v
            for k, v in overrides.items()
            if k in USER_OVERRIDABLE_VISUAL_KEYS and v is not None
        }
        if cleaned:
            self._user_visual_profiles[key] = cleaned
        else:
            self._user_visual_profiles.pop(key, None)

    def get_user_visual_profile(self, user_id: int, camera_id: int) -> dict[str, Any]:
        return dict(self._user_visual_profiles.get((int(user_id), int(camera_id))) or {})

    def clear_user_camera_profile(self, user_id: int, camera_id: int) -> None:
        self._user_visual_profiles.pop((int(user_id), int(camera_id)), None)

    def _get_frame_for_viewer(
        self,
        raw_jpeg: bytes,
        *,
        role: str,
        user_id: int,
        camera_id: int,
        capabilities: dict[str, Any],
        cache: Optional[dict[str, bytes]] = None,
    ) -> bytes:
        """Return untouched raw frame for Admin/Super Admin, or isolated transformed copy for user."""
        if role != "user":
            return raw_jpeg
        profile = self._user_visual_profiles.get((int(user_id), int(camera_id)))
        sig = profile_signature(profile)
        if not sig:
            return raw_jpeg
        if cache is not None and sig in cache:
            return cache[sig]
        transformed, _changed = transform_jpeg_for_profile(raw_jpeg, profile, capabilities)
        if cache is not None:
            cache[sig] = transformed
        return transformed

    def get_camera_viewers(self, camera_id: int) -> list[dict[str, Any]]:
        bucket = self._viewers.get(int(camera_id)) or {}
        return [
            {
                "viewer_id": conn_id[:12],
                "user_id": info["user_id"],
                "username": info["username"],
                "role": info["role"],
                "connected_at": info.get("connected_at"),
            }
            for conn_id, info in bucket.items()
        ]

    def _compute_adaptive_fps(self) -> int:
        active_cams = sum(1 for cid, b in self._viewers.items() if b)
        if active_cams >= 6:
            return 6
        if active_cams >= 4:
            return 10
        if active_cams >= 2:
            return 12
        return 15

    async def map_device(self, device_identifier: str, camera_id: int) -> None:
        key = (device_identifier or "").strip().lower()
        if not key:
            return
        async with self._lock:
            self._device_to_camera_id[key] = int(camera_id)
            state = self._get_or_create_state(int(camera_id))
            state.device_identifier = key

    async def bind_device_to_camera(self, device_identifier: str, camera_id: int) -> bool:
        """Bind a physical device ID to a newly registered camera and notify live agent immediately."""
        key = (device_identifier or "").strip().lower()
        if not key:
            return False
        async with self._lock:
            self._device_to_camera_id[key] = int(camera_id)
            state = self._get_or_create_state(int(camera_id))
            state.device_identifier = key
            agent_ws = self._agent_ws
        if agent_ws is None:
            return False
        return await self._send_agent_json(agent_ws, {
            "type": "device_mapped",
            "device_identifier": key,
            "camera_id": int(camera_id),
        })

    async def unbind_camera(self, camera_id: int) -> None:
        """Remove a deleted camera from all in-memory maps/caches and tell live agent immediately."""
        cid = int(camera_id)
        async with self._lock:
            for dev_id, mapped in list(self._device_to_camera_id.items()):
                if int(mapped) == cid:
                    self._device_to_camera_id.pop(dev_id, None)
            self._cameras.pop(cid, None)
            self._rtsp_configs.pop(cid, None)
            self._viewers.pop(cid, None)
            agent_ws = self._agent_ws
        if agent_ws is not None:
            await self._send_agent_json(agent_ws, {
                "type": "device_unmapped",
                "camera_id": cid,
            })

    async def reconcile_registered_devices(self, db_device_map: dict[str, int]) -> list[int]:
        """
        Reconcile in-memory device->camera_id mappings against live PostgreSQL truth.
        Prunes stale entries for deleted cameras immediately and notifies live agent.
        """
        normalized = {str(k).strip().lower(): int(v) for k, v in (db_device_map or {}).items() if k}
        valid_ids = set(normalized.values())
        pruned_ids: list[int] = []
        async with self._lock:
            for dev_id, old_cid in list(self._device_to_camera_id.items()):
                if int(old_cid) not in valid_ids or normalized.get(dev_id) != int(old_cid):
                    self._device_to_camera_id.pop(dev_id, None)
                    if int(old_cid) not in valid_ids:
                        pruned_ids.append(int(old_cid))
                        self._cameras.pop(int(old_cid), None)
                        self._rtsp_configs.pop(int(old_cid), None)
            for dev_id, cid in normalized.items():
                self._device_to_camera_id[dev_id] = cid
            agent_ws = self._agent_ws
        if agent_ws is not None:
            for cid in sorted(set(pruned_ids)):
                await self._send_agent_json(agent_ws, {"type": "device_unmapped", "camera_id": cid})
        return sorted(set(pruned_ids))

    async def update_camera_telemetry(
        self,
        camera_id: int,
        *,
        device_identifier: str = "",
        camera_connected: bool,
        capture_fps: Optional[float] = None,
        target_fps: Optional[int] = None,
        resolution: Optional[str] = None,
        last_frame_at: Optional[str] = None,
        error: Optional[str] = None,
        capabilities: Optional[dict[str, Any]] = None,
    ) -> dict[str, Any]:
        now_mono = time.monotonic()
        now_iso = _utc_now_iso()
        async with self._lock:
            state = self._get_or_create_state(int(camera_id))
            if device_identifier:
                norm = device_identifier.strip().lower()
                state.device_identifier = norm
                self._device_to_camera_id[norm] = int(camera_id)
            state.camera_connected = bool(camera_connected)
            state.last_heartbeat_mono = now_mono
            state.last_heartbeat_at = now_iso
            if capture_fps is not None:
                state.capture_fps = float(capture_fps)
            if target_fps is not None:
                state.target_fps = int(target_fps)
            if resolution is not None:
                state.resolution = str(resolution)
            if last_frame_at:
                state.last_frame_at = str(last_frame_at)
            state.last_error = str(error)[:255] if error else None
            if not camera_connected:
                state.latest_jpeg = None
            if isinstance(capabilities, dict) and capabilities:
                state.capabilities = capabilities
            need_stream = self._should_stream(state)
            should_notify = need_stream != state.streaming_requested
            state.streaming_requested = need_stream
            agent_ws = self._agent_ws
        if should_notify and agent_ws is not None:
            await self._send_agent_json(agent_ws, {
                "type": "stream_control",
                "camera_id": int(camera_id),
                "streaming": need_stream,
            })
        return self.get_camera_health_snapshot(camera_id)

    async def ingest_frame(self, camera_id: int, jpeg_bytes: bytes) -> int:
        if not jpeg_bytes or len(jpeg_bytes) > settings.CAMERA_MAX_FRAME_BYTES:
            return 0
        # Sanity-check JPEG magic bytes (FF D8)
        if len(jpeg_bytes) < 4 or jpeg_bytes[0] != 0xFF or jpeg_bytes[1] != 0xD8:
            return 0
        now_mono = time.monotonic()
        now_iso = _utc_now_iso()
        async with self._lock:
            state = self._get_or_create_state(int(camera_id))
            if state.manual_stream_override is False:
                return 0
            # Never mutate the original shared camera frame!
            state.latest_jpeg = bytes(jpeg_bytes)
            state.frame_seq += 1
            state.last_frame_mono = now_mono
            state.last_frame_at = now_iso
            state.last_heartbeat_mono = now_mono
            state.last_heartbeat_at = now_iso
            state.camera_connected = True
            state.last_error = None
            caps_snapshot = dict(state.capabilities) if isinstance(state.capabilities, dict) else {}
            viewers = list((self._viewers.get(int(camera_id)) or {}).items())

        # Local per-frame cache keyed strictly by profile signature so identical overrides
        # avoid duplicate CPU while distinct user profiles remain 100% isolated.
        frame_cache: dict[str, bytes] = {}
        dead: list[str] = []
        sent = 0
        for conn_id, info in viewers:
            try:
                outbound = self._get_frame_for_viewer(
                    jpeg_bytes,
                    role=str(info.get("role") or ""),
                    user_id=int(info.get("user_id") or 0),
                    camera_id=int(camera_id),
                    capabilities=caps_snapshot,
                    cache=frame_cache,
                )
                await info["ws"].send_bytes(outbound)
                sent += 1
            except Exception:
                dead.append(conn_id)
        for conn_id in dead:
            await self.remove_viewer(camera_id, conn_id)
        return sent

    async def add_viewer(self, camera_id: int, ws: WebSocket, *, user_id: int, username: str, role: str) -> str:
        conn_id = str(uuid.uuid4())
        async with self._lock:
            bucket = self._viewers.setdefault(int(camera_id), {})
            bucket[conn_id] = {
                "ws": ws,
                "user_id": int(user_id),
                "username": username,
                "role": role,
                "connected_at": _utc_now_iso(),
            }
            state = self._get_or_create_state(int(camera_id))
            need_stream = self._should_stream(state)
            should_notify = need_stream != state.streaming_requested
            state.streaming_requested = need_stream
            agent_ws = self._agent_ws
            rtsp_cfg = self._rtsp_configs.get(int(camera_id)) if need_stream else None
            adaptive_fps = self._compute_adaptive_fps()
            latest = (
                state.latest_jpeg
                if (
                    need_stream
                    and state.last_frame_mono > 0
                    and (time.monotonic() - state.last_frame_mono) <= settings.CAMERA_FRAME_TTL_SECONDS
                )
                else None
            )
        if should_notify and agent_ws is not None:
            payload: dict[str, Any] = {
                "type": "stream_control",
                "camera_id": int(camera_id),
                "streaming": need_stream,
                "adaptive_fps": adaptive_fps,
            }
            if rtsp_cfg:
                payload["rtsp_config"] = rtsp_cfg
            await self._send_agent_json(agent_ws, payload)
        if latest is not None:
            try:
                outbound = self._get_frame_for_viewer(
                    latest,
                    role=str(role),
                    user_id=int(user_id),
                    camera_id=int(camera_id),
                    capabilities=dict(state.capabilities) if isinstance(state.capabilities, dict) else {},
                )
                await ws.send_bytes(outbound)
            except Exception:
                pass
        return conn_id

    async def remove_viewer(self, camera_id: int, conn_id: str) -> None:
        async with self._lock:
            bucket = self._viewers.get(int(camera_id))
            if bucket is not None:
                bucket.pop(conn_id, None)
                if not bucket:
                    self._viewers.pop(int(camera_id), None)
            state = self._cameras.get(int(camera_id))
            if state is None:
                return
            need_stream = self._should_stream(state)
            should_notify = need_stream != state.streaming_requested
            state.streaming_requested = need_stream
            agent_ws = self._agent_ws
        if should_notify and agent_ws is not None:
            await self._send_agent_json(agent_ws, {
                "type": "stream_control",
                "camera_id": int(camera_id),
                "streaming": need_stream,
            })

    async def disconnect_user_camera_viewers(self, user_id: int, camera_id: Optional[int] = None) -> int:
        """Immediately disconnect live viewer sockets when authorization is revoked or blocked."""
        targets: list[tuple[int, str, WebSocket]] = []
        async with self._lock:
            cam_ids = [int(camera_id)] if camera_id is not None else list(self._viewers.keys())
            for cid in cam_ids:
                bucket = self._viewers.get(cid) or {}
                for conn_id, info in bucket.items():
                    if int(info["user_id"]) == int(user_id):
                        targets.append((cid, conn_id, info["ws"]))
        closed = 0
        for cid, conn_id, ws in targets:
            await self.remove_viewer(cid, conn_id)
            try:
                await ws.close(code=4403, reason="Camera access revoked")
            except Exception:
                pass
            closed += 1
        return closed

    async def set_manual_stream_control(
        self,
        camera_id: int,
        action: str,
        rtsp_config: Optional[dict[str, Any]] = None,
    ) -> dict[str, Any]:
        if action not in ("start", "stop", "auto"):
            raise ValueError("action must be 'start', 'stop', or 'auto'")
        async with self._lock:
            state = self._get_or_create_state(int(camera_id))
            state.manual_stream_override = True if action == "start" else (False if action == "stop" else None)
            if action == "stop":
                state.latest_jpeg = None
                state.last_frame_mono = 0.0
                state.capture_fps = 0.0
            if rtsp_config is not None:
                self._rtsp_configs[int(camera_id)] = rtsp_config
            need_stream = self._should_stream(state)
            state.streaming_requested = need_stream
            agent_ws = self._agent_ws
        if agent_ws is None:
            return {
                "camera_id": int(camera_id),
                "action": action,
                "agent_connected": False,
                "streaming": False,
                "message": "Camera agent is currently offline; command will apply once connected.",
            }
        if sent_cfg := (rtsp_config if need_stream else None):
            cmd_payload = {"type": "stream_control", "camera_id": int(camera_id), "streaming": need_stream, "rtsp_config": sent_cfg}
        else:
            cmd_payload = {"type": "stream_control", "camera_id": int(camera_id), "streaming": need_stream}
        sent = await self._send_agent_json(agent_ws, cmd_payload)
        return {
            "camera_id": int(camera_id),
            "action": action,
            "agent_connected": True,
            "streaming": need_stream if sent else False,
            "message": f"Stream {action} command delivered to camera agent." if sent else "Failed to deliver command to agent.",
        }

    async def send_agent_rpc(
        self,
        msg_type: str,
        payload: dict[str, Any],
        timeout: float = 8.0,
    ) -> dict[str, Any]:
        async with self._lock:
            agent_ws = self._agent_ws
            if agent_ws is None:
                return {"ok": False, "status": "agent_offline", "error": "No camera agent is connected"}
            req_id = str(uuid.uuid4())
            loop = asyncio.get_running_loop()
            fut: asyncio.Future[dict[str, Any]] = loop.create_future()
            self._pending_acks[req_id] = fut

        ok = await self._send_agent_json(agent_ws, {"type": msg_type, "request_id": req_id, **payload})
        if not ok:
            async with self._lock:
                self._pending_acks.pop(req_id, None)
            return {"ok": False, "status": "send_failed", "error": "Unable to send request to camera agent"}
        try:
            return await asyncio.wait_for(fut, timeout=float(timeout))
        except asyncio.TimeoutError:
            async with self._lock:
                self._pending_acks.pop(req_id, None)
            return {"ok": False, "status": "timeout", "error": "Timed out waiting for camera agent response"}

    async def send_parameter_command(
        self,
        camera_id: int,
        key: str,
        value: Any,
        timeout: Optional[float] = None,
    ) -> dict[str, Any]:
        cid = int(camera_id)
        async with self._lock:
            cam_lock = self._camera_param_locks.get(cid)
            if cam_lock is None:
                cam_lock = asyncio.Lock()
                self._camera_param_locks[cid] = cam_lock

        async with cam_lock:
            async with self._lock:
                agent_ws = self._agent_ws
                state = self._cameras.get(cid)
                if agent_ws is None:
                    return {"ok": False, "status": "pending_agent_offline", "error": "Camera agent is offline"}
                if state is None or not state.camera_connected:
                    return {"ok": False, "status": "camera_offline", "error": "Physical camera is disconnected"}
                req_id = str(uuid.uuid4())
                loop = asyncio.get_running_loop()
                fut: asyncio.Future[dict[str, Any]] = loop.create_future()
                self._pending_acks[req_id] = fut

            ok = await self._send_agent_json(agent_ws, {
                "type": "set_parameter",
                "request_id": req_id,
                "camera_id": cid,
                "key": key,
                "value": value,
            })
            if not ok:
                async with self._lock:
                    self._pending_acks.pop(req_id, None)
                return {"ok": False, "status": "send_failed", "error": "Unable to send command to camera agent"}

            eff_timeout = float(timeout if timeout is not None else settings.CAMERA_PARAMETER_ACK_TIMEOUT_SECONDS)
            try:
                return await asyncio.wait_for(fut, timeout=eff_timeout)
            except asyncio.TimeoutError:
                async with self._lock:
                    self._pending_acks.pop(req_id, None)
                return {"ok": False, "status": "timeout", "error": "Timed out waiting for camera hardware ACK"}

    def resolve_ack(self, request_id: str, payload: dict[str, Any]) -> None:
        fut = self._pending_acks.pop(request_id, None)
        if fut is not None and not fut.done():
            fut.set_result(payload)

    def get_latest_snapshot(self, camera_id: int) -> Optional[bytes]:
        state = self._cameras.get(int(camera_id))
        if state is None or state.latest_jpeg is None or state.last_frame_mono <= 0:
            return None
        if (time.monotonic() - state.last_frame_mono) > settings.CAMERA_FRAME_TTL_SECONDS:
            return None
        return state.latest_jpeg

    def get_latest_snapshot_for_viewer(
        self,
        camera_id: int,
        *,
        user_id: int,
        role: str,
    ) -> Optional[bytes]:
        state = self._cameras.get(int(camera_id))
        if state is None or state.latest_jpeg is None or state.last_frame_mono <= 0:
            return None
        if (time.monotonic() - state.last_frame_mono) > settings.CAMERA_FRAME_TTL_SECONDS:
            return None
        return self._get_frame_for_viewer(
            state.latest_jpeg,
            role=str(role),
            user_id=int(user_id),
            camera_id=int(camera_id),
            capabilities=dict(state.capabilities) if isinstance(state.capabilities, dict) else {},
        )

    def get_camera_health_snapshot(self, camera_id: int) -> dict[str, Any]:
        now_mono = time.monotonic()
        state = self._cameras.get(int(camera_id))
        viewer_count = len(self._viewers.get(int(camera_id)) or {})
        if state is None or state.last_heartbeat_mono <= 0:
            return {
                "transport_mode": "relay",
                "agent_connected": self.agent_connected,
                "stream_url": None,
                "health_url": None,
                "stream_url_status": "agent_offline" if not self.agent_connected else "awaiting_heartbeat",
                "health_status": "OFFLINE",
                "is_online": False,
                "camera_online": False,
                "camera_connected": False,
                "capture_running": False,
                "source_streaming": False,
                "capture_fps": None,
                "target_fps": None,
                "resolution": None,
                "last_frame_at": None,
                "last_frame_age_seconds": None,
                "last_heartbeat_at": None,
                "active_viewers": viewer_count,
                "streaming": False,
                "stream_started_by_admin": bool(state is not None and state.manual_stream_override is True),
                "checked_at": _utc_now_iso(),
                "error": "Camera agent is offline" if not self.agent_connected else "Awaiting camera heartbeat",
            }

        hb_age = round(now_mono - state.last_heartbeat_mono, 2)
        frame_age = round(now_mono - state.last_frame_mono, 2) if state.last_frame_mono > 0 else None
        alive = self.agent_connected and state.camera_connected and hb_age <= settings.CAMERA_HEARTBEAT_TIMEOUT_SECONDS
        source_streaming = alive and (frame_age is not None and frame_age <= settings.CAMERA_FRAME_TTL_SECONDS)
        capture_running = alive and bool(state.streaming_requested or source_streaming)
        admin_started = bool(state.manual_stream_override is True)
        if not alive:
            status = "OFFLINE"
            url_status = "offline"
            err = state.last_error or ("Camera heartbeat timed out" if hb_age > settings.CAMERA_HEARTBEAT_TIMEOUT_SECONDS else "Physical camera disconnected")
        elif source_streaming and (state.capture_fps is None or state.capture_fps < 1.0):
            status = "WARNING"
            url_status = "degraded"
            err = state.last_error or "Low or zero frame rate"
        elif admin_started and not source_streaming:
            status = "WARNING"
            url_status = "awaiting_frames"
            err = state.last_error or "Stream started — awaiting live frames"
        else:
            status = "HEALTHY"
            url_status = "reachable" if source_streaming else "standby_ready"
            err = state.last_error

        return {
            "transport_mode": "relay",
            "agent_connected": self.agent_connected,
            "stream_url": None,
            "health_url": None,
            "stream_url_status": url_status,
            "health_status": status,
            "is_online": bool(alive),
            "camera_online": bool(alive),
            "camera_connected": bool(alive),
            "capture_running": bool(capture_running),
            "source_streaming": bool(source_streaming),
            "capture_fps": state.capture_fps if source_streaming else (0.0 if alive else None),
            "target_fps": state.target_fps,
            "resolution": state.resolution,
            "last_frame_at": state.last_frame_at,
            "last_frame_age_seconds": frame_age,
            "last_heartbeat_at": state.last_heartbeat_at,
            "active_viewers": viewer_count,
            "streaming": bool(source_streaming),
            "stream_started_by_admin": admin_started,
            "checked_at": _utc_now_iso(),
            "error": err,
        }

    def get_agent_status(self) -> dict[str, Any]:
        return {
            "connected": self.agent_connected,
            "agent_id": self._agent_id,
            "agent_version": self._agent_version,
            "connected_at": self._agent_connected_at,
            "last_heartbeat_at": self._agent_last_heartbeat_at,
            "last_discovery_at": self._last_discovery_at,
            "last_error": self._agent_last_error,
            "mapped_cameras": dict(self._device_to_camera_id),
            "discovered_count": len(self._discovered_devices),
            "adaptive_fps_hint": self._compute_adaptive_fps(),
        }

    async def _send_agent_json(self, ws: WebSocket, payload: dict[str, Any]) -> bool:
        try:
            await ws.send_json(payload)
            return True
        except Exception:
            logger.debug("Failed sending message to camera agent", exc_info=True)
            return False


camera_relay_hub = CameraRelayHub()
