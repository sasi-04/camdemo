#!/usr/bin/env python3
"""
Standalone Linux Seed Jetson Camera Agent for FEDS Camera Control.

Compatible with the EXACT existing FastAPI authenticated relay protocol at:
  wss://zigfeds.zusan.in/api/v1/camera-agent/ws

Key guarantees:
- Zero Windows/DirectShow imports; uses Linux V4L2 sysfs enumeration + optional OpenCV.
- Zero backend dependencies (no FastAPI, SQLAlchemy, pydantic-settings, or cryptography).
- Full TLS certificate verification by default (rejects ws:// to non-loopback hosts).
- Bearer token auth (`Authorization: Bearer <CAMERA_AGENT_TOKEN>`); never logs tokens.
- Compatible with both `websockets >= 14` (`additional_headers`) and `< 14` (`extra_headers`).
- Handles exact backend messages:
  * Outbound: register_devices, agent_heartbeat, heartbeat, rpc_ack, param_ack,
              ping, binary JPEG frames (`struct.pack(">I", camera_id) + jpeg_bytes`)
  * Inbound:  register_ack, device_mapped, device_unmapped, stream_control,
              discover_devices, discover_onvif, inspect_onvif, probe_rtsp,
              set_parameter, ping, pong
- Exponential backoff with jitter for 4G LTE drops + longer backoff on HTTP 401/403.
- Clean SIGINT/SIGTERM shutdown releasing all capture handles.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import inspect
import json
import logging
import os
import platform
import random
import signal
import ssl
import struct
import sys
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional
from urllib.parse import quote, urlsplit

try:
    from dotenv import load_dotenv
except Exception:
    load_dotenv = None

try:
    import cv2  # type: ignore
except Exception:
    cv2 = None

try:
    import websockets  # type: ignore
except Exception:
    websockets = None

# Allow running either as `python jetson_agent.py` or imported as `camera-streamer.jetson.jetson_agent`
_HERE = Path(__file__).resolve().parent
if str(_HERE) not in sys.path:
    sys.path.insert(0, str(_HERE))

from onvif_client import (  # noqa: E402
    discover_onvif_devices,
    inspect_onvif_camera,
    probe_rtsp_tcp,
    redact_rtsp_url,
    redact_secrets_in_text,
    validate_onvif_target_ip,
    validate_rtsp_url,
)
from v4l2_discovery import enumerate_v4l2_cameras  # noqa: E402

AGENT_VERSION = "2.1.1-linux"
MAX_FRAME_BYTES = 512_000

_PLACEHOLDER_PREFIXES = (
    "replace_with",
    "your_",
    "changeme",
    "example_",
    "placeholder",
)


def is_placeholder_token(token: str) -> bool:
    """Detect unedited template tokens locally before opening a WebSocket."""
    t = (token or "").strip()
    if not t:
        return False
    low = t.lower()
    if low.startswith("<") and low.endswith(">"):
        return True
    return any(low.startswith(p) for p in _PLACEHOLDER_PREFIXES)


def _load_env_file(target: Path) -> bool:
    """Load key=value pairs via python-dotenv or stdlib fallback; never crash on PermissionError."""
    if not target.exists():
        return False
    if load_dotenv is not None:
        try:
            return bool(load_dotenv(target, override=False))
        except PermissionError:
            logger.warning("Cannot read %s (permission denied); relying on process environment.", target)
            return False
    try:
        lines = target.read_text(encoding="utf-8").splitlines()
    except PermissionError:
        logger.warning("Cannot read %s (permission denied); relying on process environment.", target)
        return False
    for raw in lines:
        s = raw.strip()
        if not s or s.startswith("#"):
            continue
        if s.startswith("export "):
            s = s[7:].strip()
        if "=" not in s:
            continue
        key, val = s.split("=", 1)
        key = key.strip()
        val = val.strip()
        if len(val) >= 2 and val[0] == val[-1] and val[0] in ("'", '"'):
            val = val[1:-1]
        if key and key not in os.environ:
            os.environ[key] = val
    return True


def build_agent_connect_url(ws_url: str, agent_id: str) -> str:
    """Append URL-encoded agent_id query param safely (never puts token in query string)."""
    clean_url = validate_ws_url(ws_url)
    sep = "&" if "?" in clean_url else "?"
    encoded_id = quote((agent_id or "jetson-bus").strip()[:64], safe="-_.")
    return f"{clean_url}{sep}agent_id={encoded_id}"


def is_auth_rejection(exc: Exception) -> bool:
    """Classify HTTP 401/403 or close code 4401 across websockets v11–v16."""
    resp = getattr(exc, "response", None)
    if getattr(resp, "status_code", None) in (401, 403):
        return True
    if getattr(exc, "status_code", None) in (401, 403):
        return True
    rcvd = getattr(exc, "rcvd", None)
    if getattr(rcvd, "code", None) == 4401:
        return True
    msg = str(exc)
    return any(code in msg for code in ("HTTP 401", "HTTP 403", "4401"))


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _configure_logging(level_name: str = "INFO") -> logging.Logger:
    lvl = getattr(logging, (level_name or "INFO").upper(), logging.INFO)
    logging.basicConfig(
        level=lvl,
        format="%(asctime)s | %(levelname)s | %(name)s | %(message)s",
    )
    return logging.getLogger("jetson_agent")


logger = _configure_logging(os.getenv("LOG_LEVEL", "INFO"))


def load_config(env_path: Optional[Path] = None) -> dict[str, Any]:
    target = env_path or (_HERE / ".env.agent")
    _load_env_file(target)
    ws_url = os.getenv("CAMERA_AGENT_WS_URL", "wss://zigfeds.zusan.in/api/v1/camera-agent/ws").strip()
    token = os.getenv("CAMERA_AGENT_TOKEN", "").strip()
    if len(token) >= 2 and token[0] == token[-1] and token[0] in ("'", '"'):
        token = token[1:-1].strip()
    agent_id = os.getenv("CAMERA_AGENT_ID", f"jetson-{platform.node() or 'bus'}").strip()[:64]
    hb_s = max(1.0, min(60.0, float(os.getenv("CAMERA_HEARTBEAT_INTERVAL_S", "3.0"))))
    jpeg_q = max(35, min(92, int(os.getenv("CAMERA_JPEG_QUALITY", "72"))))
    default_fps = max(1, min(30, int(os.getenv("CAMERA_DEFAULT_FPS", "10"))))
    default_w = max(160, min(1920, int(os.getenv("CAMERA_DEFAULT_WIDTH", "640"))))
    default_h = max(120, min(1080, int(os.getenv("CAMERA_DEFAULT_HEIGHT", "480"))))
    allow_cidrs = os.getenv("ONVIF_ALLOWED_CIDRS", "").strip()
    ca_bundle = os.getenv("CAMERA_AGENT_CA_BUNDLE", "").strip()
    return {
        "ws_url": ws_url,
        "token": token,
        "agent_id": agent_id,
        "heartbeat_interval_s": hb_s,
        "jpeg_quality": jpeg_q,
        "default_fps": default_fps,
        "default_width": default_w,
        "default_height": default_h,
        "allow_cidrs": allow_cidrs,
        "ca_bundle": ca_bundle,
    }


def validate_ws_url(ws_url: str) -> str:
    parsed = urlsplit((ws_url or "").strip())
    scheme = parsed.scheme.lower()
    host = (parsed.hostname or "").lower()
    if scheme == "wss":
        return ws_url.strip()
    if scheme == "ws" and host in ("127.0.0.1", "localhost", "::1"):
        return ws_url.strip()
    raise ValueError("Refusing non-TLS ws:// URL for non-localhost backend; use wss://")


def build_ws_connect_kwargs(headers: dict[str, str], ws_url: str, ca_bundle: str = "") -> dict[str, Any]:
    """Support both websockets >= 14 (`additional_headers`) and < 14 (`extra_headers`)."""
    if websockets is None:
        raise RuntimeError("Missing 'websockets' package; install requirements.txt")
    kwargs: dict[str, Any] = {
        "max_size": 1024 * 1024,
        "open_timeout": 12,
        "ping_interval": 20,
        "ping_timeout": 20,
    }
    sig = inspect.signature(websockets.connect)
    if "additional_headers" in sig.parameters:
        kwargs["additional_headers"] = headers
    else:
        kwargs["extra_headers"] = headers
    if ws_url.lower().startswith("wss://"):
        ctx = ssl.create_default_context(cafile=ca_bundle if ca_bundle else None)
        kwargs["ssl"] = ctx
    return kwargs


def compute_backoff_seconds(attempt: int, *, auth_failed: bool = False) -> float:
    base = 15.0 if auth_failed else 2.0
    cap = 60.0 if auth_failed else 30.0
    exp = min(cap, base * (1.5 ** max(0, attempt)))
    jitter = random.uniform(0.0, min(2.0, exp * 0.2))
    return round(min(cap, exp + jitter), 2)


def pack_binary_frame(camera_id: int, jpeg_bytes: bytes) -> bytes:
    """Exact backend relay frame format: 4-byte big-endian unsigned camera_id + raw JPEG."""
    if not jpeg_bytes or len(jpeg_bytes) > MAX_FRAME_BYTES:
        raise ValueError(f"JPEG frame size out of bounds (1..{MAX_FRAME_BYTES} bytes)")
    if len(jpeg_bytes) < 4 or jpeg_bytes[0] != 0xFF or jpeg_bytes[1] != 0xD8:
        raise ValueError("Payload is not a valid JPEG frame")
    return struct.pack(">I", int(camera_id)) + jpeg_bytes


def probe_rtsp_stream(rtsp_url: str, *, timeout_s: float = 8.0, allow_cidrs: str = "") -> dict[str, Any]:
    """Validate private-LAN RTSP stream via TCP reachability + OpenCV frame decode when installed."""
    try:
        clean_url = validate_rtsp_url(rtsp_url)
        validate_onvif_target_ip(urlsplit(clean_url).hostname or "", allow_cidrs=allow_cidrs)
    except ValueError as exc:
        return {"ok": False, "reachable": False, "error": redact_secrets_in_text(str(exc))[:220]}

    redacted = redact_rtsp_url(clean_url)
    tcp = probe_rtsp_tcp(clean_url, timeout_seconds=min(4.0, timeout_s), allow_cidrs=allow_cidrs)
    if not tcp.get("reachable"):
        return tcp
    if cv2 is None:
        return {
            **tcp,
            "message": f"RTSP TCP reachable at {redacted}; install OpenCV (python3-opencv) for frame decoding.",
        }

    cap = cv2.VideoCapture(clean_url, cv2.CAP_FFMPEG)
    try:
        cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
    except Exception:
        pass
    try:
        if not cap.isOpened():
            return {"ok": False, "reachable": True, "redacted_url": redacted, "error": f"TCP open but unable to open RTSP stream {redacted}"}
        deadline = time.monotonic() + max(2.0, timeout_s)
        while time.monotonic() < deadline:
            ok, frame = cap.read()
            if ok and frame is not None and getattr(frame, "size", 0) > 0:
                fh, fw = frame.shape[:2]
                ok_enc, buf = cv2.imencode(".jpg", frame, [int(cv2.IMWRITE_JPEG_QUALITY), 70])
                return {
                    "ok": True,
                    "reachable": True,
                    "redacted_url": redacted,
                    "resolution": f"{fw}x{fh}",
                    "frame_bytes": len(buf.tobytes()) if ok_enc else 0,
                    "message": f"Captured real RTSP frame ({fw}x{fh})",
                }
            time.sleep(0.1)
        return {"ok": False, "reachable": True, "redacted_url": redacted, "error": f"Connected to {redacted} but no frame decoded"}
    finally:
        cap.release()


class _BaseStreamWorker:
    def __init__(self, frame_queue: asyncio.Queue, loop: asyncio.AbstractEventLoop, cfg: dict[str, Any]) -> None:
        self._frame_queue = frame_queue
        self._loop = loop
        self._cfg = cfg
        self._lock = threading.Lock()
        self._stop_event = threading.Event()
        self._streaming_enabled = False
        self._target_fps = int(cfg["default_fps"])
        self._thread: Optional[threading.Thread] = None
        self._connected = False
        self._last_error: Optional[str] = None
        self._last_frame_at: Optional[str] = None
        self._actual_w = 0
        self._actual_h = 0
        self._frame_ts: list[float] = []

    def _compute_fps_locked(self, now_mono: float) -> float:
        cutoff = now_mono - 3.0
        self._frame_ts = [t for t in self._frame_ts if t >= cutoff]
        if len(self._frame_ts) < 2:
            return 0.0
        span = max(0.001, self._frame_ts[-1] - self._frame_ts[0])
        return round((len(self._frame_ts) - 1) / span, 1)

    def _enqueue_jpeg(self, cam_id: int, jpeg_bytes: bytes) -> None:
        if len(jpeg_bytes) > MAX_FRAME_BYTES:
            return

        def _put() -> None:
            if self._frame_queue.full():
                try:
                    self._frame_queue.get_nowait()
                except Exception:
                    pass
            try:
                self._frame_queue.put_nowait((int(cam_id), jpeg_bytes))
            except Exception:
                pass

        self._loop.call_soon_threadsafe(_put)


class V4l2CameraWorker(_BaseStreamWorker):
    def __init__(self, dev_info: dict[str, Any], frame_queue: asyncio.Queue, loop: asyncio.AbstractEventLoop, cfg: dict[str, Any]) -> None:
        super().__init__(frame_queue, loop, cfg)
        self.device_identifier: str = str(dev_info["device_identifier"]).lower()
        self.friendly_name: str = str(dev_info["friendly_name"])
        self.device_path: str = str(dev_info["device_path"])
        self.video_index: int = int(dev_info["video_index"])
        self.capabilities: dict[str, Any] = dict(dev_info.get("capabilities") or {})
        self.camera_id: Optional[int] = None
        self._target_w = int(cfg["default_width"])
        self._target_h = int(cfg["default_height"])
        self._needs_reconfigure = False
        self._cap = None
        self._connected = bool(dev_info.get("camera_connected", True))
        self._last_error = dev_info.get("access_error")

    def start(self) -> None:
        if self._thread is not None and self._thread.is_alive():
            return
        self._stop_event.clear()
        self._thread = threading.Thread(target=self._run, name=f"v4l2-{self.video_index}", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop_event.set()
        if self._thread is not None:
            self._thread.join(timeout=3.0)
            self._thread = None
        self._release()

    def set_streaming(self, enabled: bool) -> None:
        with self._lock:
            self._streaming_enabled = bool(enabled)

    def _release(self) -> None:
        if self._cap is not None:
            try:
                self._cap.release()
            except Exception:
                pass
            self._cap = None

    def _run(self) -> None:
        jpeg_q = int(self._cfg["jpeg_quality"])
        while not self._stop_event.is_set():
            with self._lock:
                want_stream = self._streaming_enabled and self.camera_id is not None
                cid = self.camera_id
                tw, th, fps = self._target_w, self._target_h, self._target_fps
                reconf = self._needs_reconfigure
                self._needs_reconfigure = False
            if not want_stream or cid is None:
                self._release()
                self._stop_event.wait(timeout=0.25)
                continue
            if cv2 is None:
                with self._lock:
                    self._last_error = "OpenCV not installed; frame streaming unavailable"
                self._stop_event.wait(timeout=1.0)
                continue
            if reconf:
                self._release()
            if self._cap is None:
                backend = getattr(cv2, "CAP_V4L2", cv2.CAP_ANY)
                cap = cv2.VideoCapture(self.device_path, backend)
                if not cap.isOpened():
                    cap.release()
                    cap = cv2.VideoCapture(self.video_index, backend)
                if not cap.isOpened():
                    with self._lock:
                        self._connected = False
                        self._last_error = f"Unable to open {self.device_path}"
                    self._stop_event.wait(timeout=2.0)
                    continue
                cap.set(cv2.CAP_PROP_FRAME_WIDTH, tw)
                cap.set(cv2.CAP_PROP_FRAME_HEIGHT, th)
                cap.set(cv2.CAP_PROP_FPS, fps)
                try:
                    cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
                except Exception:
                    pass
                self._cap = cap
                with self._lock:
                    self._connected = True
                    self._last_error = None

            t0 = time.monotonic()
            ok, frame = self._cap.read()
            if not ok or frame is None:
                with self._lock:
                    self._connected = False
                    self._last_error = f"Frame read failed on {self.device_path}"
                self._release()
                self._stop_event.wait(timeout=1.0)
                continue
            fh, fw = frame.shape[:2]
            ok_enc, buf = cv2.imencode(".jpg", frame, [int(cv2.IMWRITE_JPEG_QUALITY), jpeg_q])
            if ok_enc:
                now_mono = time.monotonic()
                with self._lock:
                    self._connected = True
                    self._actual_w = int(fw)
                    self._actual_h = int(fh)
                    self._last_frame_at = utc_now_iso()
                    self._last_error = None
                    self._frame_ts.append(now_mono)
                self._enqueue_jpeg(cid, buf.tobytes())
            sleep_for = (1.0 / float(max(1, fps))) - (time.monotonic() - t0)
            if sleep_for > 0:
                self._stop_event.wait(timeout=sleep_for)
        self._release()

    def heartbeat_payload(self) -> dict[str, Any]:
        with self._lock:
            fps = self._compute_fps_locked(time.monotonic()) if self._streaming_enabled else 0.0
            res = f"{self._actual_w}x{self._actual_h}" if (self._actual_w > 0 and self._actual_h > 0) else f"{self._target_w}x{self._target_h}"
            return {
                "type": "heartbeat",
                "camera_id": self.camera_id,
                "device_identifier": self.device_identifier,
                "camera_connected": bool(self._connected),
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
            if not isinstance(value, dict) or "width" not in value or "height" not in value:
                return {"ok": False, "status": "out_of_range", "error": "Resolution payload must contain integer width and height"}
            try:
                tw, th = int(value["width"]), int(value["height"])
            except Exception:
                return {"ok": False, "status": "out_of_range", "error": "Resolution width and height must be integers"}
            with self._lock:
                self._target_w, self._target_h = max(160, min(1920, tw)), max(120, min(1080, th))
                self._needs_reconfigure = True
            return {"ok": True, "status": "applied", "applied_value": {"width": self._target_w, "height": self._target_h}}
        if key == "frame_rate":
            iv = max(1, min(30, int(value)))
            with self._lock:
                self._target_fps = iv
            return {"ok": True, "status": "applied", "applied_value": iv}
        if key in ("resolution_width", "resolution_height"):
            iv = int(value)
            with self._lock:
                if key == "resolution_width":
                    self._target_w = max(160, min(1920, iv))
                else:
                    self._target_h = max(120, min(1080, iv))
                self._needs_reconfigure = True
            return {"ok": True, "status": "applied", "applied_value": iv}
        return {"ok": False, "status": "unsupported", "error": f"Parameter '{key}' is not supported on {self.friendly_name} (V4L2)"}


class RtspCameraWorker(_BaseStreamWorker):
    def __init__(self, camera_id: int, camera_name: str, rtsp_url: str, frame_queue: asyncio.Queue, loop: asyncio.AbstractEventLoop, cfg: dict[str, Any]) -> None:
        super().__init__(frame_queue, loop, cfg)
        self.camera_id = int(camera_id)
        self.friendly_name = camera_name
        self._rtsp_url = rtsp_url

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
        jpeg_q = int(self._cfg["jpeg_quality"])
        allow_cidrs = str(self._cfg.get("allow_cidrs") or "")
        cap = None
        while not self._stop_event.is_set():
            with self._lock:
                want = self._streaming_enabled
                url = self._rtsp_url
                fps = self._target_fps
            if not want:
                if cap is not None:
                    cap.release()
                    cap = None
                self._stop_event.wait(timeout=0.3)
                continue
            try:
                validate_rtsp_url(url)
                validate_onvif_target_ip(urlsplit(url).hostname or "", allow_cidrs=allow_cidrs)
            except ValueError as exc:
                with self._lock:
                    self._connected = False
                    self._last_error = redact_secrets_in_text(str(exc))[:200]
                self._stop_event.wait(timeout=3.0)
                continue
            if cv2 is None:
                with self._lock:
                    self._connected = False
                    self._last_error = "OpenCV not installed; RTSP streaming unavailable"
                self._stop_event.wait(timeout=2.0)
                continue
            if cap is None:
                cap = cv2.VideoCapture(url, cv2.CAP_FFMPEG)
                try:
                    cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
                except Exception:
                    pass
                if not cap.isOpened():
                    redacted = redact_rtsp_url(url)
                    with self._lock:
                        self._connected = False
                        self._last_error = f"Unable to open RTSP {redacted}"
                    cap.release()
                    cap = None
                    self._stop_event.wait(timeout=3.0)
                    continue
            t0 = time.monotonic()
            ok, frame = cap.read()
            if not ok or frame is None:
                with self._lock:
                    self._connected = False
                    self._last_error = "RTSP stream read interrupted"
                cap.release()
                cap = None
                self._stop_event.wait(timeout=2.0)
                continue
            fh, fw = frame.shape[:2]
            ok_enc, buf = cv2.imencode(".jpg", frame, [int(cv2.IMWRITE_JPEG_QUALITY), jpeg_q])
            if ok_enc:
                now_mono = time.monotonic()
                with self._lock:
                    self._connected = True
                    self._actual_w = int(fw)
                    self._actual_h = int(fh)
                    self._last_frame_at = utc_now_iso()
                    self._last_error = None
                    self._frame_ts.append(now_mono)
                self._enqueue_jpeg(self.camera_id, buf.tobytes())
            sleep_for = (1.0 / float(max(1, fps))) - (time.monotonic() - t0)
            if sleep_for > 0:
                self._stop_event.wait(timeout=sleep_for)
        if cap is not None:
            cap.release()

    def heartbeat_payload(self) -> dict[str, Any]:
        with self._lock:
            fps = self._compute_fps_locked(time.monotonic()) if self._streaming_enabled else 0.0
            res = f"{self._actual_w}x{self._actual_h}" if (self._actual_w > 0 and self._actual_h > 0) else None
            return {
                "type": "heartbeat",
                "camera_id": self.camera_id,
                "device_identifier": "",
                "camera_connected": bool(self._connected),
                "streaming": self._streaming_enabled,
                "capture_fps": fps,
                "target_fps": self._target_fps,
                "resolution": res,
                "last_frame_at": self._last_frame_at,
                "error": self._last_error,
            }


def _devices_payload(workers: dict[str, V4l2CameraWorker]) -> list[dict[str, Any]]:
    return [
        {
            "device_identifier": w.device_identifier,
            "friendly_name": w.friendly_name,
            "source_type": w.capabilities.get("source_type", "usb"),
            "device_type": "integrated_v4l2" if w.capabilities.get("source_type") == "integrated" else "external_usb_v4l2",
            "vid": w.capabilities.get("vid"),
            "pid": w.capabilities.get("pid"),
            "camera_connected": bool(w.heartbeat_payload()["camera_connected"]),
            "capabilities": w.capabilities,
        }
        for w in list(workers.values())
    ]


async def run_diagnostics(cfg: dict[str, Any]) -> int:
    tok = cfg["token"]
    placeholder = is_placeholder_token(tok)
    tok_hash = hashlib.sha256(tok.encode("utf-8")).hexdigest()[:12] if (tok and not placeholder) else ("PLACEHOLDER" if placeholder else "MISSING")
    print(f"OS={platform.system()} {platform.release()} | ARCH={platform.machine()} | PYTHON={platform.python_version()}")
    print(f"AGENT_ID={cfg['agent_id']} | VERSION={AGENT_VERSION}")
    print(f"WS_URL={cfg['ws_url']}")
    print(f"TOKEN_SET={bool(tok) and not placeholder} | TOKEN_LEN={0 if placeholder else len(tok)} | TOKEN_SHA256_12={tok_hash}")
    print(f"OPENCV={getattr(cv2, '__version__', 'NOT_INSTALLED')}")
    print(f"WEBSOCKETS={getattr(websockets, '__version__', 'NOT_INSTALLED')}")
    devs = enumerate_v4l2_cameras()
    print(f"V4L2_DEVICES_FOUND={len(devs)}")
    for d in devs:
        print(f"  - {d['device_identifier']} | {d['friendly_name']} | {d['device_path']} | ok={d['camera_connected']} | err={d.get('access_error') or 'none'}")
    if placeholder:
        print("ERROR: CAMERA_AGENT_TOKEN is still an unedited placeholder value. Replace it in .env.agent before connecting.")
        return 1
    if not tok or websockets is None:
        return 1
    ws_url = validate_ws_url(cfg["ws_url"])
    full_url = build_agent_connect_url(ws_url, f"{cfg['agent_id']}-diag")
    kwargs = build_ws_connect_kwargs({"Authorization": f"Bearer {tok}"}, ws_url, cfg["ca_bundle"])
    async with websockets.connect(full_url, **kwargs) as ws:
        await ws.send(json.dumps({"type": "ping"}))
        reply = await asyncio.wait_for(ws.recv(), timeout=5.0)
        print(f"WSS_PING_PONG={reply}")
    return 0


async def run_agent(cfg: dict[str, Any]) -> None:
    if websockets is None:
        raise SystemExit("Missing 'websockets' dependency. Run install_jetson.sh.")
    if not cfg["token"] or is_placeholder_token(cfg["token"]):
        raise SystemExit("CAMERA_AGENT_TOKEN is missing or still a placeholder (fail-closed). Set the real token in .env.agent.")
    ws_url = validate_ws_url(cfg["ws_url"])

    loop = asyncio.get_running_loop()
    stop_event = asyncio.Event()
    for sig_name in ("SIGINT", "SIGTERM"):
        sig = getattr(signal, sig_name, None)
        if sig is not None:
            try:
                loop.add_signal_handler(sig, stop_event.set)
            except (NotImplementedError, RuntimeError):
                pass

    frame_queue: asyncio.Queue[tuple[int, bytes]] = asyncio.Queue(maxsize=8)
    workers: dict[str, V4l2CameraWorker] = {}
    rtsp_workers: dict[int, RtspCameraWorker] = {}
    cam_id_to_worker: dict[int, V4l2CameraWorker] = {}

    def discover_workers() -> None:
        found = enumerate_v4l2_cameras()
        seen: set[str] = set()
        for dev in found:
            dev_id = str(dev["device_identifier"]).lower()
            seen.add(dev_id)
            if dev_id not in workers:
                logger.info("Detected V4L2 camera: %s (%s) path=%s", dev["friendly_name"], dev_id, dev["device_path"])
                w = V4l2CameraWorker(dev, frame_queue, loop, cfg)
                workers[dev_id] = w
                w.start()
        for dev_id in list(workers.keys()):
            if dev_id not in seen:
                logger.warning("V4L2 camera disconnected: %s", dev_id)
                old = workers.pop(dev_id)
                old.stop()
                if old.camera_id is not None:
                    cam_id_to_worker.pop(old.camera_id, None)

    attempt = 0
    try:
        while not stop_event.is_set():
            auth_failed = False
            try:
                discover_workers()
                connect_url = build_agent_connect_url(ws_url, cfg["agent_id"])
                kwargs = build_ws_connect_kwargs(
                    {"Authorization": f"Bearer {cfg['token']}"},
                    ws_url,
                    cfg["ca_bundle"],
                )
                logger.info("Connecting outbound WSS | url=%s | agent_id=%s", ws_url, cfg["agent_id"])
                async with websockets.connect(connect_url, **kwargs) as ws:
                    attempt = 0
                    logger.info("WSS connected & authenticated | agent_id=%s", cfg["agent_id"])
                    await ws.send(json.dumps({
                        "type": "register_devices",
                        "agent_version": AGENT_VERSION,
                        "devices": _devices_payload(workers),
                    }))

                    async def sender_frames() -> None:
                        while not stop_event.is_set():
                            cid, jpeg = await frame_queue.get()
                            try:
                                await ws.send(pack_binary_frame(cid, jpeg))
                            except ValueError:
                                continue

                    async def sender_heartbeats() -> None:
                        tick = 0
                        interval = float(cfg["heartbeat_interval_s"])
                        while not stop_event.is_set():
                            tick += 1
                            await ws.send(json.dumps({
                                "type": "agent_heartbeat",
                                "agent_id": cfg["agent_id"],
                                "agent_version": AGENT_VERSION,
                                "device_count": len(workers) + len(rtsp_workers),
                                "ts": utc_now_iso(),
                            }))
                            if tick % 5 == 0:
                                try:
                                    prev = set(workers.keys())
                                    discover_workers()
                                    if set(workers.keys()) != prev or any(w.camera_id is None for w in workers.values()):
                                        await ws.send(json.dumps({
                                            "type": "register_devices",
                                            "agent_version": AGENT_VERSION,
                                            "devices": _devices_payload(workers),
                                        }))
                                except Exception as exc:
                                    logger.warning("Hot-plug re-scan error: %s", redact_secrets_in_text(str(exc)))
                            for w in list(workers.values()):
                                if w.camera_id is not None:
                                    await ws.send(json.dumps(w.heartbeat_payload()))
                            for rw in list(rtsp_workers.values()):
                                await ws.send(json.dumps(rw.heartbeat_payload()))
                            await asyncio.sleep(interval)

                    async def receiver() -> None:
                        async for raw in ws:
                            if not isinstance(raw, str):
                                continue
                            try:
                                msg = json.loads(raw)
                            except Exception:
                                continue
                            mtype = msg.get("type")
                            if mtype == "ping":
                                await ws.send(json.dumps({"type": "pong", "ts": utc_now_iso()}))
                            elif mtype == "register_ack":
                                for item in msg.get("devices") or []:
                                    dev_id = str(item.get("device_identifier") or "").strip().lower()
                                    cid = item.get("camera_id")
                                    if dev_id in workers and cid is not None:
                                        cid_i = int(cid)
                                        workers[dev_id].camera_id = cid_i
                                        cam_id_to_worker[cid_i] = workers[dev_id]
                                        logger.info("Mapped %s -> camera_id=%s", dev_id, cid_i)
                                        await ws.send(json.dumps(workers[dev_id].heartbeat_payload()))
                                    elif dev_id in workers and workers[dev_id].camera_id is not None:
                                        cam_id_to_worker.pop(workers[dev_id].camera_id, None)
                                        workers[dev_id].set_streaming(False)
                                        workers[dev_id].camera_id = None
                            elif mtype == "device_mapped":
                                dev_id = str(msg.get("device_identifier") or "").strip().lower()
                                cid = msg.get("camera_id")
                                if dev_id in workers and cid is not None:
                                    cid_i = int(cid)
                                    workers[dev_id].camera_id = cid_i
                                    cam_id_to_worker[cid_i] = workers[dev_id]
                                    await ws.send(json.dumps(workers[dev_id].heartbeat_payload()))
                            elif mtype == "device_unmapped":
                                cid_i = int(msg.get("camera_id"))
                                w = cam_id_to_worker.pop(cid_i, None)
                                if w is not None:
                                    w.set_streaming(False)
                                    if w.camera_id == cid_i:
                                        w.camera_id = None
                                rw = rtsp_workers.pop(cid_i, None)
                                if rw is not None:
                                    rw.stop()
                            elif mtype == "stream_control":
                                cid_i = int(msg.get("camera_id"))
                                streaming = bool(msg.get("streaming", False))
                                adaptive_fps = msg.get("adaptive_fps")
                                rtsp_cfg = msg.get("rtsp_config")
                                w = cam_id_to_worker.get(cid_i)
                                if w is not None:
                                    if adaptive_fps:
                                        w.apply_parameter("frame_rate", int(adaptive_fps))
                                    w.set_streaming(streaming)
                                elif isinstance(rtsp_cfg, dict) and rtsp_cfg.get("rtsp_url"):
                                    rw = rtsp_workers.get(cid_i)
                                    if rw is None:
                                        rw = RtspCameraWorker(
                                            cid_i,
                                            str(rtsp_cfg.get("camera_name") or f"IP Cam {cid_i}"),
                                            str(rtsp_cfg["rtsp_url"]),
                                            frame_queue,
                                            loop,
                                            cfg,
                                        )
                                        rtsp_workers[cid_i] = rw
                                        rw.start()
                                    rw.set_streaming(streaming, adaptive_fps=adaptive_fps, rtsp_url=str(rtsp_cfg["rtsp_url"]))
                                elif cid_i in rtsp_workers:
                                    rtsp_workers[cid_i].set_streaming(streaming, adaptive_fps=adaptive_fps)
                            elif mtype == "discover_devices":
                                req_id = str(msg.get("request_id") or "")
                                try:
                                    await loop.run_in_executor(None, discover_workers)
                                    devs_out = _devices_payload(workers)
                                    await ws.send(json.dumps({
                                        "type": "register_devices",
                                        "agent_version": AGENT_VERSION,
                                        "devices": devs_out,
                                    }))
                                    ack = {"type": "rpc_ack", "request_id": req_id, "ok": True, "devices": devs_out, "agent_version": AGENT_VERSION}
                                except Exception as exc:
                                    ack = {"type": "rpc_ack", "request_id": req_id, "ok": False, "error": redact_secrets_in_text(str(exc))[:220]}
                                await ws.send(json.dumps(ack))
                            elif mtype == "discover_onvif":
                                req_id = str(msg.get("request_id") or "")
                                try:
                                    timeout_s = max(0.5, min(6.0, float(msg.get("timeout_seconds") or 2.5)))
                                    cidrs = str(msg.get("allow_cidrs") or cfg.get("allow_cidrs") or "")
                                    devs = await loop.run_in_executor(
                                        None,
                                        lambda: discover_onvif_devices(timeout_seconds=timeout_s, allow_cidrs=cidrs),
                                    )
                                    ack = {"type": "rpc_ack", "request_id": req_id, "ok": True, "devices": devs}
                                except Exception as exc:
                                    ack = {"type": "rpc_ack", "request_id": req_id, "ok": False, "error": redact_secrets_in_text(str(exc))[:220]}
                                await ws.send(json.dumps(ack))
                            elif mtype == "inspect_onvif":
                                req_id = str(msg.get("request_id") or "")
                                try:
                                    cidrs = str(msg.get("allow_cidrs") or cfg.get("allow_cidrs") or "")
                                    res = await loop.run_in_executor(
                                        None,
                                        lambda: inspect_onvif_camera(
                                            ip_address=str(msg.get("ip_address") or ""),
                                            onvif_port=int(msg.get("onvif_port") or 80),
                                            xaddr=msg.get("xaddr"),
                                            username=msg.get("username"),
                                            password=msg.get("password"),
                                            timeout_seconds=max(1.0, min(10.0, float(msg.get("timeout_seconds") or 4.0))),
                                            allow_cidrs=cidrs,
                                        ),
                                    )
                                    ack = {"type": "rpc_ack", "request_id": req_id, **res}
                                except Exception as exc:
                                    ack = {"type": "rpc_ack", "request_id": req_id, "ok": False, "error": redact_secrets_in_text(str(exc))[:220]}
                                await ws.send(json.dumps(ack))
                            elif mtype == "probe_rtsp":
                                req_id = str(msg.get("request_id") or "")
                                cidrs = str(msg.get("allow_cidrs") or cfg.get("allow_cidrs") or "")
                                res = await loop.run_in_executor(
                                    None,
                                    lambda: probe_rtsp_stream(str(msg.get("rtsp_url") or ""), timeout_s=8.0, allow_cidrs=cidrs),
                                )
                                await ws.send(json.dumps({"type": "rpc_ack", "request_id": req_id, **res}))
                            elif mtype == "set_parameter":
                                req_id = str(msg.get("request_id") or "")
                                cid_i = int(msg.get("camera_id"))
                                key = str(msg.get("key") or "")
                                val = msg.get("value")
                                w = cam_id_to_worker.get(cid_i)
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
                msg = redact_secrets_in_text(str(exc))
                if is_auth_rejection(exc):
                    auth_failed = True
                    logger.error("Agent authentication rejected (%s); verify CAMERA_AGENT_TOKEN without exposing it.", msg)
                else:
                    logger.warning("Agent connection error (%s)", msg)
                wait_s = compute_backoff_seconds(attempt, auth_failed=auth_failed)
                attempt += 1
                logger.info("Reconnecting in %.1fs (attempt=%d)", wait_s, attempt)
                try:
                    await asyncio.wait_for(stop_event.wait(), timeout=wait_s)
                except asyncio.TimeoutError:
                    pass
    finally:
        for w in list(workers.values()):
            w.stop()
        for rw in list(rtsp_workers.values()):
            rw.stop()
        logger.info("Linux Jetson camera agent stopped cleanly and all devices released.")


def main() -> int:
    parser = argparse.ArgumentParser(description="FEDS Linux Seed Jetson Camera Agent")
    parser.add_argument("--env", type=Path, default=None, help="Path to .env.agent")
    parser.add_argument("--diag", action="store_true", help="Run read-only diagnostics and WSS ping/pong check")
    args = parser.parse_args()
    cfg = load_config(args.env)
    if args.diag:
        return asyncio.run(run_diagnostics(cfg))
    asyncio.run(run_agent(cfg))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
