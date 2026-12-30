"""
Authenticated Windows Dual-Camera Relay Agent for Camera Control.

Replaces the obsolete single-camera HTTP server and unauthenticated Cloudflare Quick Tunnel.

Design guarantees:
- Discovers real physical USB cameras strictly via DirectShow `DevicePath` (VID:PID + InstanceId).
  Explicitly excludes `OBS Virtual Camera` and any software device with an empty `DevicePath`.
- Never identifies cameras by volatile index alone (resolves current index from `DevicePath` on open).
- Runs an independent capture thread per physical camera (disconnect/stop on one never affects the other).
- Uses outbound-only authenticated WSS (`CAMERA_AGENT_WS_URL` + `CAMERA_AGENT_TOKEN` from `.env.agent`).
- Zero public webcam URLs and zero inbound laptop ports.
- On-demand JPEG streaming: sends frames only when the backend requests `streaming: true`
  (or active viewers > 0); otherwise sends only lightweight heartbeats.
- Applies hardware parameters through native DirectShow COM (`IAMVideoProcAmp` / `IAMCameraControl`)
  and OpenCV resolution/FPS pacing, returning honest ACK/error/unsupported responses.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import signal
import struct
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

import cv2
import websockets
from dotenv import load_dotenv

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from directshow_control import DirectShowBridge
try:
    from app.services.ip_camera import discover_onvif_devices, inspect_onvif_camera
except Exception:
    discover_onvif_devices = None
    inspect_onvif_camera = None
try:
    from app.core.crypto import redact_rtsp_url, redact_secrets_in_text
except Exception:
    def redact_rtsp_url(u): return "[redacted]"
    def redact_secrets_in_text(t): return "[redacted]"

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(levelname)s | %(name)s | %(message)s",
)
logger = logging.getLogger("dual_camera_agent")

# Load local gitignored .env.agent if present
_ENV_FILE = Path(__file__).resolve().parent / ".env.agent"
if _ENV_FILE.exists():
    load_dotenv(_ENV_FILE, override=False)

AGENT_WS_URL = os.getenv("CAMERA_AGENT_WS_URL", "ws://127.0.0.1:8000/api/v1/camera-agent/ws").strip()
AGENT_TOKEN = os.getenv("CAMERA_AGENT_TOKEN", "").strip()
AGENT_ID = os.getenv("CAMERA_AGENT_ID", "windows-dual-cam-agent").strip()
AGENT_VERSION = "2.1.0"
HEARTBEAT_INTERVAL_S = float(os.getenv("CAMERA_HEARTBEAT_INTERVAL_S", "3.0"))
JPEG_QUALITY = max(35, min(92, int(os.getenv("CAMERA_JPEG_QUALITY", "72"))))
DEFAULT_FPS = max(1, min(30, int(os.getenv("CAMERA_DEFAULT_FPS", "15"))))
DEFAULT_WIDTH = int(os.getenv("CAMERA_DEFAULT_WIDTH", "640"))
DEFAULT_HEIGHT = int(os.getenv("CAMERA_DEFAULT_HEIGHT", "480"))

# Verified physical device modes (probed in Phase 2); agent confirms dynamically if needed.
KNOWN_DISCRETE_MODES: dict[str, list[tuple[int, int]]] = {
    "1BCF:2B96": [(320, 240), (640, 480), (848, 480), (1280, 720)],
    "0C49:636F": [(320, 240), (640, 480), (800, 600), (1280, 720), (1920, 1080)],
}


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _infer_source_type(friendly_name: str, device_identifier: str) -> str:
    n = (friendly_name or "").lower()
    if any(k in n for k in ("integrated", "built-in", "internal", "laptop", "front camera", "ir camera")):
        return "integrated"
    return "usb"


def build_capabilities_payload(dev: dict[str, Any]) -> dict[str, Any]:
    vid_pid = f"{dev.get('vid')}:{dev.get('pid')}" if (dev.get("vid") and dev.get("pid")) else ""
    modes = KNOWN_DISCRETE_MODES.get(vid_pid, [(320, 240), (640, 480), (1280, 720)])
    widths = sorted({w for w, _h in modes})
    heights = sorted({h for _w, h in modes})
    raw_controls = dev.get("controls") or {}

    controls: dict[str, Any] = {}
    for key in ("brightness", "contrast", "saturation", "sharpness", "gain", "exposure"):
        c = raw_controls.get(key) or {}
        if c.get("supported"):
            controls[key] = {
                "supported": True,
                "min": c.get("min"),
                "max": c.get("max"),
                "step": c.get("step", 1),
                "default": c.get("default"),
                "unit": "log2_sec" if key == "exposure" else "native",
                "backend": "directshow_com",
                "caps": c.get("caps"),
            }
        else:
            controls[key] = {"supported": False, "backend": "directshow_com", "note": "Unsupported by device driver"}

    exp = raw_controls.get("exposure") or {}
    ae_supported = bool(exp.get("supported") and (int(exp.get("caps") or 0) & 1) and (int(exp.get("caps") or 0) & 2))
    controls["auto_exposure"] = {
        "supported": ae_supported,
        "default": True,
        "unit": "none",
        "backend": "directshow_com",
        "note": None if ae_supported else "Auto/Manual exposure toggle not exposed by driver",
    }
    controls["frame_rate"] = {
        "supported": True,
        "min": 1,
        "max": 30,
        "step": 1,
        "default": DEFAULT_FPS,
        "unit": "fps",
        "backend": "software_paced",
        "note": "Delivery rate paced in software; actual max FPS depends on resolution and USB bandwidth.",
    }
    controls["resolution_width"] = {
        "supported": True,
        "min": min(widths),
        "max": max(widths),
        "step": 1,
        "default": DEFAULT_WIDTH,
        "unit": "px",
        "discrete_values": widths,
        "backend": "opencv_dshow",
    }
    controls["resolution_height"] = {
        "supported": True,
        "min": min(heights),
        "max": max(heights),
        "step": 1,
        "default": DEFAULT_HEIGHT,
        "unit": "px",
        "discrete_values": heights,
        "backend": "opencv_dshow",
    }

    return {
        "friendly_name": dev.get("friendly_name"),
        "source_type": _infer_source_type(dev.get("friendly_name") or "", dev.get("device_identifier") or ""),
        "vid": dev.get("vid"),
        "pid": dev.get("pid"),
        "control_backend": "directshow_com+opencv_dshow",
        "discrete_modes": [f"{w}x{h}" for w, h in modes],
        "controls": controls,
    }


def probe_rtsp_frame(rtsp_url: str, timeout_s: float = 8.0) -> dict[str, Any]:
    """Attempt real RTSP frame retrieval without ever logging plaintext credentials."""
    redacted = redact_rtsp_url(rtsp_url)
    cap = cv2.VideoCapture(rtsp_url, cv2.CAP_FFMPEG)
    try:
        cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
    except Exception:
        pass
    try:
        if not cap.isOpened():
            return {"ok": False, "reachable": False, "error": f"Unable to open RTSP stream {redacted}"}
        deadline = time.monotonic() + timeout_s
        while time.monotonic() < deadline:
            ok, frame = cap.read()
            if ok and frame is not None and frame.size > 0:
                fh, fw = frame.shape[:2]
                ok_enc, buf = cv2.imencode(".jpg", frame, [int(cv2.IMWRITE_JPEG_QUALITY), 70])
                return {
                    "ok": True,
                    "reachable": True,
                    "resolution": f"{fw}x{fh}",
                    "frame_bytes": len(buf.tobytes()) if ok_enc else 0,
                    "message": f"Captured real RTSP frame ({fw}x{fh})",
                }
            time.sleep(0.1)
        return {"ok": False, "reachable": True, "error": f"Connected to {redacted} but no frame decoded"}
    finally:
        cap.release()


class RtspCameraWorker:
    """Independent capture thread for a dynamically added IP/RTSP/ONVIF camera (credentials in RAM only)."""

    def __init__(self, camera_id: int, camera_name: str, rtsp_url: str, frame_queue: asyncio.Queue, loop: asyncio.AbstractEventLoop) -> None:
        self.camera_id = int(camera_id)
        self.friendly_name = camera_name
        self._rtsp_url = rtsp_url
        self._frame_queue = frame_queue
        self._loop = loop
        self._lock = threading.Lock()
        self._stop_event = threading.Event()
        self._streaming_enabled = False
        self._target_fps = DEFAULT_FPS
        self._thread: Optional[threading.Thread] = None
        self._connected = False
        self._last_error: Optional[str] = None
        self._last_frame_at: Optional[str] = None
        self._actual_width = 0
        self._actual_height = 0
        self._frame_timestamps: list[float] = []

    def start(self) -> None:
        if self._thread is not None and self._thread.is_alive():
            return
        self._stop_event.clear()
        self._thread = threading.Thread(target=self._run, name=f"rtsp-{self.camera_id}", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop_event.set()
        if self._thread is not None:
            self._thread.join(timeout=4.0)
            self._thread = None

    def set_streaming(self, enabled: bool, *, adaptive_fps: Optional[int] = None, rtsp_url: Optional[str] = None) -> None:
        with self._lock:
            self._streaming_enabled = bool(enabled)
            if adaptive_fps:
                self._target_fps = max(1, min(30, int(adaptive_fps)))
            if rtsp_url:
                self._rtsp_url = rtsp_url

    def _run(self) -> None:
        encode_params = [int(cv2.IMWRITE_JPEG_QUALITY), JPEG_QUALITY]
        cap: Optional[cv2.VideoCapture] = None
        try:
            while not self._stop_event.is_set():
                with self._lock:
                    active = self._streaming_enabled
                    fps = max(1, self._target_fps)
                    url = self._rtsp_url
                if not active:
                    if cap is not None:
                        cap.release()
                        cap = None
                    self._stop_event.wait(timeout=0.3)
                    continue
                if cap is None or not cap.isOpened():
                    cap = cv2.VideoCapture(url, cv2.CAP_FFMPEG)
                    if not cap.isOpened():
                        cap.release()
                        cap = None
                        with self._lock:
                            self._connected = False
                            self._last_error = f"RTSP connect failed: {redact_rtsp_url(url)}"
                        self._stop_event.wait(timeout=3.0)
                        continue
                    with self._lock:
                        self._connected = True
                        self._last_error = None
                t0 = time.monotonic()
                ok, frame = cap.read()
                if not ok or frame is None or frame.size == 0:
                    cap.release()
                    cap = None
                    with self._lock:
                        self._connected = False
                        self._last_error = "RTSP frame read failed"
                    self._stop_event.wait(timeout=1.5)
                    continue
                fh, fw = frame.shape[:2]
                ok_enc, buf = cv2.imencode(".jpg", frame, encode_params)
                if ok_enc:
                    jpeg = buf.tobytes()
                    now_mono = time.monotonic()
                    with self._lock:
                        self._connected = True
                        self._actual_width = int(fw)
                        self._actual_height = int(fh)
                        self._last_frame_at = utc_now_iso()
                        self._frame_timestamps.append(now_mono)
                        cutoff = now_mono - 5.0
                        while self._frame_timestamps and self._frame_timestamps[0] < cutoff:
                            self._frame_timestamps.pop(0)
                    def _enqueue(cid: int = self.camera_id, payload: bytes = jpeg) -> None:
                        if self._frame_queue.full():
                            try:
                                self._frame_queue.get_nowait()
                            except asyncio.QueueEmpty:
                                pass
                        try:
                            self._frame_queue.put_nowait((cid, payload))
                        except asyncio.QueueFull:
                            pass
                    self._loop.call_soon_threadsafe(_enqueue)
                sleep_for = (1.0 / float(fps)) - (time.monotonic() - t0)
                if sleep_for > 0:
                    self._stop_event.wait(timeout=sleep_for)
        finally:
            if cap is not None:
                cap.release()

    def heartbeat_payload(self) -> dict[str, Any]:
        with self._lock:
            cutoff = time.monotonic() - 5.0
            recent = [t for t in self._frame_timestamps if t >= cutoff]
            fps = round((len(recent) - 1) / max(0.001, recent[-1] - recent[0]), 2) if len(recent) >= 2 else 0.0
            return {
                "type": "heartbeat",
                "camera_id": self.camera_id,
                "device_identifier": f"rtsp:cam:{self.camera_id}",
                "camera_connected": self._connected,
                "streaming": self._streaming_enabled,
                "capture_fps": fps,
                "target_fps": self._target_fps,
                "resolution": f"{self._actual_width}x{self._actual_height}" if self._actual_width else None,
                "last_frame_at": self._last_frame_at,
                "error": self._last_error,
            }


class PhysicalCameraWorker:
    """Independent capture thread & parameter controller for one physical camera."""

    def __init__(self, device_info: dict[str, Any], bridge: DirectShowBridge, frame_queue: asyncio.Queue, loop: asyncio.AbstractEventLoop) -> None:
        self.device_identifier: str = device_info["device_identifier"]
        self.device_path: str = device_info["device_path"]
        self.friendly_name: str = device_info["friendly_name"]
        self.current_index: int = device_info["index"]
        self.capabilities: dict[str, Any] = build_capabilities_payload(device_info)
        self.camera_id: Optional[int] = None

        self._bridge = bridge
        self._frame_queue = frame_queue
        self._loop = loop
        self._lock = threading.Lock()
        self._stop_event = threading.Event()
        self._streaming_enabled = False
        self._cap: Optional[cv2.VideoCapture] = None
        self._thread: Optional[threading.Thread] = None

        self._target_width = DEFAULT_WIDTH
        self._target_height = DEFAULT_HEIGHT
        self._target_fps = DEFAULT_FPS
        self._needs_reconfigure = False

        self._connected = False
        self._actual_width = 0
        self._actual_height = 0
        self._last_frame_at: Optional[str] = None
        self._last_error: Optional[str] = "Initializing"
        self._frame_timestamps: list[float] = []

    def start(self) -> None:
        if self._thread is not None and self._thread.is_alive():
            return
        self._stop_event.clear()
        self._thread = threading.Thread(target=self._run, name=f"cam-{self.device_identifier[:20]}", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop_event.set()
        if self._thread is not None:
            self._thread.join(timeout=4.0)
            self._thread = None
        self._release()

    def set_streaming(self, enabled: bool) -> None:
        with self._lock:
            self._streaming_enabled = bool(enabled)
        logger.info("[%s | cam_id=%s] streaming=%s", self.friendly_name, self.camera_id, enabled)

    def refresh_device_location(self, dev: dict[str, Any]) -> None:
        with self._lock:
            self.current_index = int(dev["index"])
            self.device_path = str(dev["device_path"])
            self.capabilities = build_capabilities_payload(dev)

    def _release(self) -> None:
        cap = self._cap
        self._cap = None
        if cap is not None:
            try:
                cap.release()
            except Exception:
                pass

    def _open(self) -> bool:
        self._release()
        with self._lock:
            idx = self.current_index
            tw, th, tfps = self._target_width, self._target_height, self._target_fps
            self._needs_reconfigure = False
        cap = cv2.VideoCapture(idx, cv2.CAP_DSHOW)
        if not cap.isOpened():
            cap.release()
            with self._lock:
                self._connected = False
                self._last_error = f"Unable to open {self.friendly_name} (index {idx})"
            return False
        cap.set(cv2.CAP_PROP_FRAME_WIDTH, tw)
        cap.set(cv2.CAP_PROP_FRAME_HEIGHT, th)
        cap.set(cv2.CAP_PROP_FPS, tfps)
        try:
            cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
        except Exception:
            pass
        self._cap = cap
        with self._lock:
            self._connected = True
            self._last_error = None
        logger.info("Opened physical camera %s (id=%s, idx=%s, target=%sx%s@%sfps)", self.friendly_name, self.camera_id, idx, tw, th, tfps)
        return True

    def _compute_fps_locked(self, now_mono: float) -> float:
        cutoff = now_mono - 5.0
        recent = [t for t in self._frame_timestamps if t >= cutoff]
        if len(recent) < 2:
            return 0.0
        return round((len(recent) - 1) / max(0.001, recent[-1] - recent[0]), 2)

    def _run(self) -> None:
        encode_params = [int(cv2.IMWRITE_JPEG_QUALITY), JPEG_QUALITY]
        fail_count = 0
        while not self._stop_event.is_set():
            with self._lock:
                streaming = self._streaming_enabled
                reconf = self._needs_reconfigure
                fps = max(1, self._target_fps)

            # Release hardware camera cleanly when idle (0 viewers) OR open on-demand when streaming=True
            if not streaming:
                if self._cap is not None:
                    self._release()
                    with self._lock:
                        self._frame_timestamps.clear()
                self._stop_event.wait(timeout=0.3)
                continue

            if self._cap is None or not self._cap.isOpened() or reconf:
                if not self._open():
                    self._stop_event.wait(timeout=2.5)
                    continue

            t0 = time.monotonic()
            ok, frame = self._cap.read()
            if not ok or frame is None or frame.size == 0:
                fail_count += 1
                with self._lock:
                    self._last_error = f"Frame read failed ({fail_count})"
                if fail_count >= 5:
                    with self._lock:
                        self._connected = False
                    self._release()
                    fail_count = 0
                    self._stop_event.wait(timeout=2.0)
                else:
                    self._stop_event.wait(timeout=0.1)
                continue

            fail_count = 0
            fh, fw = frame.shape[:2]
            ok_enc, buf = cv2.imencode(".jpg", frame, encode_params)
            if ok_enc and self.camera_id is not None:
                jpeg = buf.tobytes()
                now_mono = time.monotonic()
                now_iso = utc_now_iso()
                with self._lock:
                    self._connected = True
                    self._actual_width = int(fw)
                    self._actual_height = int(fh)
                    self._last_frame_at = now_iso
                    self._last_error = None
                    self._frame_timestamps.append(now_mono)
                    cutoff = now_mono - 5.0
                    while self._frame_timestamps and self._frame_timestamps[0] < cutoff:
                        self._frame_timestamps.pop(0)
                # Drop stale frame if websocket send queue is backed up
                def _enqueue(cid: int = self.camera_id, payload: bytes = jpeg) -> None:
                    if self._frame_queue.full():
                        try:
                            self._frame_queue.get_nowait()
                        except asyncio.QueueEmpty:
                            pass
                    try:
                        self._frame_queue.put_nowait((cid, payload))
                    except asyncio.QueueFull:
                        pass
                self._loop.call_soon_threadsafe(_enqueue)

            sleep_for = (1.0 / float(fps)) - (time.monotonic() - t0)
            if sleep_for > 0:
                self._stop_event.wait(timeout=sleep_for)

    def heartbeat_payload(self) -> dict[str, Any]:
        with self._lock:
            now_mono = time.monotonic()
            fps = self._compute_fps_locked(now_mono) if self._streaming_enabled else 0.0
            res = f"{self._actual_width}x{self._actual_height}" if (self._actual_width > 0 and self._actual_height > 0) else f"{self._target_width}x{self._target_height}"
            return {
                "type": "heartbeat",
                "camera_id": self.camera_id,
                "device_identifier": self.device_identifier,
                "camera_connected": True if (self._cap is not None or not self._streaming_enabled) else self._connected,
                "streaming": self._streaming_enabled,
                "capture_fps": fps,
                "target_fps": self._target_fps,
                "resolution": res,
                "last_frame_at": self._last_frame_at,
                "error": self._last_error,
                "capabilities": self.capabilities,
            }

    def apply_parameter(self, key: str, value: Any) -> dict[str, Any]:
        if key == "set_resolution":
            if not isinstance(value, dict):
                return {"ok": False, "status": "out_of_range", "error": "Resolution payload must contain integer width and height"}
            try:
                tw = int(value["width"])
                th = int(value["height"])
            except Exception:
                return {"ok": False, "status": "out_of_range", "error": "Resolution width and height must be integers"}
            modes = self.capabilities.get("discrete_modes") or []
            allowed_pairs = set()
            for m in modes:
                if isinstance(m, str) and "x" in m.lower():
                    p = m.lower().split("x", 1)
                    try:
                        allowed_pairs.add((int(p[0]), int(p[1])))
                    except ValueError:
                        continue
            if allowed_pairs and (tw, th) not in allowed_pairs:
                valid_str = ", ".join(f"{w}x{h}" for w, h in sorted(allowed_pairs))
                return {"ok": False, "status": "out_of_range", "error": f"Resolution {tw}x{th} is unsupported. Supported: {valid_str}"}
            with self._lock:
                self._target_width = tw
                self._target_height = th
                self._needs_reconfigure = True
                is_streaming = self._streaming_enabled and self._cap is not None
            if is_streaming:
                deadline = time.monotonic() + 2.5
                while time.monotonic() < deadline:
                    with self._lock:
                        if not self._needs_reconfigure and self._actual_width > 0 and self._actual_height > 0:
                            if self._actual_width == tw and self._actual_height == th:
                                return {
                                    "ok": True,
                                    "status": "applied",
                                    "applied_value": {"width": int(self._actual_width), "height": int(self._actual_height)},
                                }
                            break
                    time.sleep(0.1)
                with self._lock:
                    aw, ah = int(self._actual_width or tw), int(self._actual_height or th)
                return {
                    "ok": True,
                    "status": "applied",
                    "applied_value": {"width": aw, "height": ah},
                }
            return {"ok": True, "status": "applied", "applied_value": {"width": tw, "height": th}}

        controls = self.capabilities.get("controls") or {}
        spec = controls.get(key) or {}
        if not spec.get("supported"):
            return {"ok": False, "status": "unsupported", "error": f"Parameter '{key}' is not supported by {self.friendly_name}"}

        if key == "frame_rate":
            iv = int(value)
            with self._lock:
                self._target_fps = max(1, min(30, iv))
            return {"ok": True, "status": "applied", "applied_value": self._target_fps}

        if key in ("resolution_width", "resolution_height"):
            iv = int(value)
            with self._lock:
                if key == "resolution_width":
                    self._target_width = iv
                else:
                    self._target_height = iv
                self._needs_reconfigure = True
            return {"ok": True, "status": "applied", "applied_value": iv}

        if key == "auto_exposure":
            bval = 1 if bool(value) else 0
            resp = self._bridge.set_control(self.device_path, "auto_exposure", bval)
            if not resp.get("ok"):
                return {"ok": False, "status": "driver_error", "error": f"DirectShow error {resp.get('hr') or resp.get('error')}"}
            applied = (int(resp.get("flags") or 0) == 1)
            return {"ok": True, "status": "applied", "applied_value": applied}

        if key in ("brightness", "contrast", "saturation", "sharpness", "gain", "exposure"):
            iv = int(value)
            mn, mx = spec.get("min"), spec.get("max")
            if (mn is not None and iv < mn) or (mx is not None and iv > mx):
                return {"ok": False, "status": "out_of_range", "error": f"{key} must be between {mn} and {mx}"}
            # Exposure uses Manual flag (2) when setting an explicit exposure value
            flags = 2
            resp = self._bridge.set_control(self.device_path, key, iv, flags=flags)
            if not resp.get("ok"):
                return {"ok": False, "status": "driver_error", "error": f"DirectShow error {resp.get('hr') or resp.get('error')}"}
            return {
                "ok": True,
                "status": "applied",
                "applied_value": int(resp.get("value", iv)),
                "flags": int(resp.get("flags") or 0),
            }

        return {"ok": False, "status": "unsupported", "error": f"Unknown parameter '{key}'"}


async def run_agent() -> None:
    if not AGENT_TOKEN:
        raise SystemExit("CAMERA_AGENT_TOKEN is required (set it in camera-streamer/.env.agent).")

    bridge = DirectShowBridge()
    loop = asyncio.get_running_loop()
    frame_queue: asyncio.Queue[tuple[int, bytes]] = asyncio.Queue(maxsize=8)
    workers: dict[str, PhysicalCameraWorker] = {}
    rtsp_workers: dict[int, RtspCameraWorker] = {}
    cam_id_to_worker: dict[int, PhysicalCameraWorker] = {}
    stop_event = asyncio.Event()

    def _on_sig(*_args):
        stop_event.set()

    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, _on_sig)
        except NotImplementedError:
            signal.signal(sig, lambda *_a: loop.call_soon_threadsafe(stop_event.set))

    def discover_workers() -> None:
        devs = bridge.list_physical_devices()
        logger.info("Discovered %d physical USB camera(s) (virtual cameras excluded)", len(devs))
        seen = set()
        for dev in devs:
            dev_id = dev["device_identifier"]
            seen.add(dev_id)
            if dev_id in workers:
                workers[dev_id].refresh_device_location(dev)
            else:
                w = PhysicalCameraWorker(dev, bridge, frame_queue, loop)
                workers[dev_id] = w
                w.start()
        for dev_id in list(workers.keys()):
            if dev_id not in seen:
                logger.warning("Physical camera unplugged: %s", dev_id)
                old = workers.pop(dev_id)
                old.stop()
                if old.camera_id is not None:
                    cam_id_to_worker.pop(old.camera_id, None)

    backoff = 2.0
    try:
        while not stop_event.is_set():
            try:
                discover_workers()
                sep = "&" if "?" in AGENT_WS_URL else "?"
                url = f"{AGENT_WS_URL}{sep}agent_id={AGENT_ID}"
                headers = {"Authorization": f"Bearer {AGENT_TOKEN}"}
                logger.info("Connecting outbound WSS to %s", AGENT_WS_URL)
                async with websockets.connect(url, additional_headers=headers, max_size=1024 * 1024, open_timeout=10) as ws:
                    backoff = 2.0
                    def _devices_payload() -> list[dict[str, Any]]:
                        return [
                            {
                                "device_identifier": w.device_identifier,
                                "friendly_name": w.friendly_name,
                                "source_type": w.capabilities.get("source_type", "usb"),
                                "device_type": "integrated_usb" if w.capabilities.get("source_type") == "integrated" else "external_usb",
                                "vid": w.capabilities.get("vid"),
                                "pid": w.capabilities.get("pid"),
                                "camera_connected": True,
                                "capabilities": w.capabilities,
                            }
                            for w in list(workers.values())
                        ]

                    await ws.send(json.dumps({
                        "type": "register_devices",
                        "agent_version": AGENT_VERSION,
                        "devices": _devices_payload(),
                    }))

                    async def sender_frames() -> None:
                        while not stop_event.is_set():
                            cid, jpeg = await frame_queue.get()
                            packet = struct.pack(">I", int(cid)) + jpeg
                            await ws.send(packet)

                    async def sender_heartbeats() -> None:
                        tick = 0
                        while not stop_event.is_set():
                            tick += 1
                            await ws.send(json.dumps({
                                "type": "agent_heartbeat",
                                "agent_id": AGENT_ID,
                                "agent_version": AGENT_VERSION,
                                "device_count": len(workers) + len(rtsp_workers),
                                "ts": utc_now_iso(),
                            }))
                            # Re-scan hot-plugged USB devices every ~15s automatically
                            if tick % 5 == 0:
                                try:
                                    prev_ids = set(workers.keys())
                                    discover_workers()
                                    has_unmapped = any(w.camera_id is None for w in workers.values())
                                    if set(workers.keys()) != prev_ids or has_unmapped:
                                        await ws.send(json.dumps({
                                            "type": "register_devices",
                                            "agent_version": AGENT_VERSION,
                                            "devices": _devices_payload(),
                                        }))
                                except Exception as exc:
                                    logger.warning("Hot-plug re-scan error: %s", exc)
                            for w in list(workers.values()):
                                if w.camera_id is not None:
                                    await ws.send(json.dumps(w.heartbeat_payload()))
                            for rw in list(rtsp_workers.values()):
                                await ws.send(json.dumps(rw.heartbeat_payload()))
                            await asyncio.sleep(HEARTBEAT_INTERVAL_S)

                    async def receiver() -> None:
                        async for raw in ws:
                            if not isinstance(raw, str):
                                continue
                            msg = json.loads(raw)
                            mtype = msg.get("type")
                            if mtype == "device_mapped":
                                dev_id = str(msg.get("device_identifier") or "").strip().lower()
                                cid = msg.get("camera_id")
                                if dev_id in workers and cid is not None:
                                    cid_int = int(cid)
                                    for old_cid, old_w in list(cam_id_to_worker.items()):
                                        if old_w is workers[dev_id] and old_cid != cid_int:
                                            cam_id_to_worker.pop(old_cid, None)
                                    workers[dev_id].camera_id = cid_int
                                    cam_id_to_worker[cid_int] = workers[dev_id]
                                    logger.info("Live-mapped device %s -> camera_id=%s", dev_id, cid_int)
                                    await ws.send(json.dumps(workers[dev_id].heartbeat_payload()))
                            elif mtype == "device_unmapped":
                                cid_int = int(msg.get("camera_id"))
                                w = cam_id_to_worker.pop(cid_int, None)
                                if w is not None:
                                    w.set_streaming(False)
                                    if w.camera_id == cid_int:
                                        w.camera_id = None
                                    logger.info("Unmapped deleted camera_id=%s from device %s", cid_int, w.device_identifier)
                                rw = rtsp_workers.pop(cid_int, None)
                                if rw is not None:
                                    rw.stop()
                            elif mtype == "register_ack":
                                for item in msg.get("devices") or []:
                                    dev_id = str(item.get("device_identifier") or "").lower()
                                    cid = item.get("camera_id")
                                    if dev_id in workers and cid is not None:
                                        cid_int = int(cid)
                                        if workers[dev_id].camera_id != cid_int:
                                            logger.info("Mapped device %s -> camera_id=%s", dev_id, cid_int)
                                        workers[dev_id].camera_id = cid_int
                                        cam_id_to_worker[cid_int] = workers[dev_id]
                                        await ws.send(json.dumps(workers[dev_id].heartbeat_payload()))
                                    elif dev_id in workers:
                                        if workers[dev_id].camera_id is not None:
                                            cam_id_to_worker.pop(workers[dev_id].camera_id, None)
                                            workers[dev_id].set_streaming(False)
                                            workers[dev_id].camera_id = None
                                        logger.warning("Device %s is not registered in backend DB yet", dev_id)
                            elif mtype == "stream_control":
                                cid = int(msg.get("camera_id"))
                                streaming = bool(msg.get("streaming", False))
                                adaptive_fps = msg.get("adaptive_fps")
                                rtsp_cfg = msg.get("rtsp_config")
                                w = cam_id_to_worker.get(cid)
                                if w is not None:
                                    if adaptive_fps:
                                        w.apply_parameter("frame_rate", int(adaptive_fps))
                                    w.set_streaming(streaming)
                                elif isinstance(rtsp_cfg, dict) and rtsp_cfg.get("rtsp_url"):
                                    rw = rtsp_workers.get(cid)
                                    if rw is None:
                                        rw = RtspCameraWorker(
                                            cid,
                                            str(rtsp_cfg.get("camera_name") or f"IP Cam {cid}"),
                                            str(rtsp_cfg["rtsp_url"]),
                                            frame_queue,
                                            loop,
                                        )
                                        rtsp_workers[cid] = rw
                                        rw.start()
                                    rw.set_streaming(streaming, adaptive_fps=adaptive_fps, rtsp_url=str(rtsp_cfg["rtsp_url"]))
                                elif cid in rtsp_workers:
                                    rtsp_workers[cid].set_streaming(streaming, adaptive_fps=adaptive_fps)
                            elif mtype == "discover_devices":
                                req_id = str(msg.get("request_id") or "")
                                try:
                                    await loop.run_in_executor(None, discover_workers)
                                    devs_out = _devices_payload()
                                    await ws.send(json.dumps({
                                        "type": "register_devices",
                                        "agent_version": AGENT_VERSION,
                                        "devices": devs_out,
                                    }))
                                    ack = {"type": "rpc_ack", "request_id": req_id, "ok": True, "devices": devs_out, "agent_version": AGENT_VERSION}
                                except Exception as exc:
                                    ack = {"type": "rpc_ack", "request_id": req_id, "ok": False, "error": str(exc)}
                                await ws.send(json.dumps(ack))
                            elif mtype == "discover_onvif":
                                req_id = str(msg.get("request_id") or "")
                                if discover_onvif_devices is None:
                                    ack = {"type": "rpc_ack", "request_id": req_id, "ok": False, "error": "ONVIF module unavailable"}
                                else:
                                    try:
                                        timeout_s = max(0.5, min(6.0, float(msg.get("timeout_seconds") or 2.5)))
                                        allow_cidrs = str(msg.get("allow_cidrs") or "")
                                        devs = await loop.run_in_executor(
                                            None,
                                            lambda: discover_onvif_devices(timeout_seconds=timeout_s, allow_cidrs=allow_cidrs),
                                        )
                                        ack = {"type": "rpc_ack", "request_id": req_id, "ok": True, "devices": devs}
                                    except Exception as exc:
                                        ack = {
                                            "type": "rpc_ack",
                                            "request_id": req_id,
                                            "ok": False,
                                            "error": redact_secrets_in_text(str(exc))[:220],
                                        }
                                await ws.send(json.dumps(ack))
                            elif mtype == "inspect_onvif":
                                req_id = str(msg.get("request_id") or "")
                                if inspect_onvif_camera is None:
                                    ack = {"type": "rpc_ack", "request_id": req_id, "ok": False, "error": "ONVIF inspection module unavailable"}
                                else:
                                    try:
                                        res = await loop.run_in_executor(
                                            None,
                                            lambda: inspect_onvif_camera(
                                                ip_address=str(msg.get("ip_address") or ""),
                                                onvif_port=int(msg.get("onvif_port") or 80),
                                                xaddr=msg.get("xaddr"),
                                                username=msg.get("username"),
                                                password=msg.get("password"),
                                                timeout_seconds=max(1.0, min(10.0, float(msg.get("timeout_seconds") or 4.0))),
                                                allow_cidrs=str(msg.get("allow_cidrs") or ""),
                                            ),
                                        )
                                        ack = {"type": "rpc_ack", "request_id": req_id, **res}
                                    except Exception as exc:
                                        ack = {
                                            "type": "rpc_ack",
                                            "request_id": req_id,
                                            "ok": False,
                                            "error": redact_secrets_in_text(str(exc))[:220],
                                        }
                                await ws.send(json.dumps(ack))
                            elif mtype == "probe_rtsp":
                                req_id = str(msg.get("request_id") or "")
                                res = await loop.run_in_executor(None, probe_rtsp_frame, str(msg.get("rtsp_url") or ""), 8.0)
                                await ws.send(json.dumps({"type": "rpc_ack", "request_id": req_id, **res}))
                            elif mtype == "set_parameter":
                                req_id = str(msg.get("request_id") or "")
                                cid = int(msg.get("camera_id"))
                                key = str(msg.get("key") or "")
                                val = msg.get("value")
                                w = cam_id_to_worker.get(cid)
                                if w is None:
                                    ack = {"type": "param_ack", "request_id": req_id, "ok": False, "status": "camera_offline", "error": "Camera not attached"}
                                else:
                                    res = await loop.run_in_executor(None, w.apply_parameter, key, val)
                                    ack = {"type": "param_ack", "request_id": req_id, **res}
                                await ws.send(json.dumps(ack))

                    tasks = [
                        asyncio.create_task(sender_frames()),
                        asyncio.create_task(sender_heartbeats()),
                        asyncio.create_task(receiver()),
                    ]
                    done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                    for t in pending:
                        t.cancel()
                    for t in done:
                        exc = t.exception()
                        if exc:
                            raise exc
            except Exception as exc:
                logger.warning("Agent connection error (%s); reconnecting in %.1fs", exc, backoff)
                try:
                    await asyncio.wait_for(stop_event.wait(), timeout=backoff)
                except asyncio.TimeoutError:
                    pass
                backoff = min(30.0, backoff * 1.5)
    finally:
        for w in list(workers.values()):
            w.stop()
        for rw in list(rtsp_workers.values()):
            rw.stop()
        bridge.close()
        logger.info("Dual-camera agent stopped cleanly and all cameras released.")


if __name__ == "__main__":
    asyncio.run(run_agent())
