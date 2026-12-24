"""
Local Windows 11 Webcam Streaming Service for Camera Control (Camera ID 5 - WEB CAM).

Captures real live video frames directly from the laptop's physical webcam via OpenCV
and exposes:
  - GET /health        Real health, connectivity, FPS, resolution, frame age, CPU/RAM metrics
  - GET /stream.mjpg   Live browser-compatible MJPEG stream (multipart/x-mixed-replace)
  - GET /snapshot.jpg  Single latest real JPEG frame (503 when unavailable)

Design guarantees:
  - Never simulates video, uses sample files, or fabricates online status.
  - Encodes each captured frame once in a background thread for low CPU/memory overhead.
  - Releases the physical webcam cleanly on shutdown / SIGINT / SIGTERM.
  - Reports HEALTHY, WARNING, or OFFLINE accurately from real frame capture timestamps.
"""

from __future__ import annotations

import asyncio
import logging
import os
import platform
import threading
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Any, Optional

import cv2
import psutil
from fastapi import FastAPI, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(levelname)s | %(name)s | %(message)s",
)
logger = logging.getLogger("webcam_service")

# Configuration (override via environment variables)
CAMERA_ID = int(os.getenv("CAMERA_ID", "5"))
CAMERA_NAME = os.getenv("CAMERA_NAME", "WEB CAM")
CAMERA_INDEX = int(os.getenv("CAMERA_INDEX", "0"))
TARGET_WIDTH = int(os.getenv("CAMERA_WIDTH", "1280"))
TARGET_HEIGHT = int(os.getenv("CAMERA_HEIGHT", "720"))
TARGET_FPS = max(1, min(30, int(os.getenv("CAMERA_FPS", "15"))))
JPEG_QUALITY = max(30, min(95, int(os.getenv("CAMERA_JPEG_QUALITY", "78"))))
MIN_HEALTHY_FPS = float(os.getenv("CAMERA_MIN_HEALTHY_FPS", "3.0"))
WARN_FRAME_AGE_S = float(os.getenv("CAMERA_WARN_FRAME_AGE_S", "3.0"))
OFFLINE_FRAME_AGE_S = float(os.getenv("CAMERA_OFFLINE_FRAME_AGE_S", "10.0"))
REOPEN_DELAY_S = float(os.getenv("CAMERA_REOPEN_DELAY_S", "3.0"))
CORS_ALLOW_ORIGINS = os.getenv("CAMERA_CORS_ORIGINS", "*")


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _open_capture(index: int) -> cv2.VideoCapture:
    """Open the physical webcam; on Windows prefer DirectShow for reliable open/release."""
    if platform.system() == "Windows":
        cap = cv2.VideoCapture(index, cv2.CAP_DSHOW)
        if cap.isOpened():
            return cap
        cap.release()
        logger.warning("CAP_DSHOW failed for index %s; trying default backend", index)
    return cv2.VideoCapture(index)


class WebcamCaptureManager:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._frame_event = threading.Condition(self._lock)
        self._stop_event = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._cap: Optional[cv2.VideoCapture] = None
        self._process = psutil.Process(os.getpid())
        self._started_at = time.time()

        self._connected = False
        self._latest_jpeg: Optional[bytes] = None
        self._frame_seq = 0
        self._frames_captured = 0
        self._failed_reads = 0
        self._last_frame_monotonic = 0.0
        self._last_frame_at: Optional[str] = None
        self._actual_width = 0
        self._actual_height = 0
        self._frame_timestamps: list[float] = []
        self._last_error: Optional[str] = "Initializing webcam capture"
        self._active_viewers = 0

    def start(self) -> None:
        if self._thread is not None and self._thread.is_alive():
            return
        self._stop_event.clear()
        self._started_at = time.time()
        # Prime psutil cpu_percent baseline
        try:
            self._process.cpu_percent(interval=None)
        except Exception:
            pass
        self._thread = threading.Thread(target=self._capture_loop, name="webcam-capture", daemon=True)
        self._thread.start()
        logger.info(
            "Started webcam capture manager (camera_id=%s, name=%s, index=%s, target=%sx%s@%sfps)",
            CAMERA_ID, CAMERA_NAME, CAMERA_INDEX, TARGET_WIDTH, TARGET_HEIGHT, TARGET_FPS,
        )

    def stop(self) -> None:
        self._stop_event.set()
        with self._frame_event:
            self._frame_event.notify_all()
        if self._thread is not None:
            self._thread.join(timeout=5.0)
            self._thread = None
        self._release_capture()
        with self._lock:
            self._connected = False
            self._latest_jpeg = None
            self._last_error = "Streaming service stopped"
        logger.info("Webcam capture manager stopped and camera released")

    def _release_capture(self) -> None:
        cap = self._cap
        self._cap = None
        if cap is not None:
            try:
                cap.release()
            except Exception:
                logger.debug("Error releasing webcam", exc_info=True)

    def _configure_and_open(self) -> bool:
        self._release_capture()
        try:
            cap = _open_capture(CAMERA_INDEX)
            if not cap.isOpened():
                cap.release()
                with self._lock:
                    self._connected = False
                    self._last_error = (
                        f"Unable to open webcam index {CAMERA_INDEX} "
                        "(disconnected, busy in another app, or permission denied)"
                    )
                return False
            # Ask for MJPG where supported for lower USB bandwidth and CPU
            try:
                cap.set(cv2.CAP_PROP_FOURCC, cv2.VideoWriter_fourcc(*"MJPG"))
            except Exception:
                pass
            cap.set(cv2.CAP_PROP_FRAME_WIDTH, TARGET_WIDTH)
            cap.set(cv2.CAP_PROP_FRAME_HEIGHT, TARGET_HEIGHT)
            cap.set(cv2.CAP_PROP_FPS, TARGET_FPS)
            try:
                cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
            except Exception:
                pass

            self._cap = cap
            w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
            h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
            with self._lock:
                self._actual_width = w
                self._actual_height = h
                self._connected = True
                self._failed_reads = 0
                self._last_error = None
            logger.info("Opened physical webcam index=%s (negotiated %sx%s)", CAMERA_INDEX, w, h)
            return True
        except Exception as exc:
            with self._lock:
                self._connected = False
                self._last_error = f"Webcam open error: {exc}"
            logger.error("Webcam open failed: %s", exc)
            return False

    def _capture_loop(self) -> None:
        frame_interval = 1.0 / float(TARGET_FPS)
        encode_params = [int(cv2.IMWRITE_JPEG_QUALITY), JPEG_QUALITY]

        while not self._stop_event.is_set():
            if self._cap is None or not self._cap.isOpened():
                if not self._configure_and_open():
                    self._stop_event.wait(timeout=REOPEN_DELAY_S)
                    continue

            t_start = time.monotonic()
            try:
                ok, frame = self._cap.read()
            except Exception as exc:
                ok, frame = False, None
                logger.warning("Webcam read exception: %s", exc)

            if not ok or frame is None or frame.size == 0:
                with self._lock:
                    self._failed_reads += 1
                    fails = self._failed_reads
                    self._last_error = f"Camera capture read failed ({fails} consecutive)"
                if fails >= 5:
                    logger.warning("Webcam disconnected or stalled after %s failed reads; reopening", fails)
                    with self._lock:
                        self._connected = False
                        self._latest_jpeg = None
                    self._release_capture()
                    self._stop_event.wait(timeout=REOPEN_DELAY_S)
                else:
                    self._stop_event.wait(timeout=0.15)
                continue

            ok_enc, buf = cv2.imencode(".jpg", frame, encode_params)
            if not ok_enc:
                with self._lock:
                    self._last_error = "JPEG encoding failed"
                self._stop_event.wait(timeout=0.1)
                continue

            jpeg_bytes = buf.tobytes()
            now_mono = time.monotonic()
            now_iso = utc_now_iso()
            fh, fw = frame.shape[:2]

            with self._frame_event:
                self._connected = True
                self._failed_reads = 0
                self._latest_jpeg = jpeg_bytes
                self._frame_seq += 1
                self._frames_captured += 1
                self._actual_width = int(fw)
                self._actual_height = int(fh)
                self._last_frame_monotonic = now_mono
                self._last_frame_at = now_iso
                self._last_error = None
                self._frame_timestamps.append(now_mono)
                cutoff = now_mono - 5.0
                while self._frame_timestamps and self._frame_timestamps[0] < cutoff:
                    self._frame_timestamps.pop(0)
                self._frame_event.notify_all()

            elapsed = time.monotonic() - t_start
            sleep_for = frame_interval - elapsed
            if sleep_for > 0:
                self._stop_event.wait(timeout=sleep_for)

    def _compute_fps_locked(self, now_mono: float) -> float:
        cutoff = now_mono - 5.0
        recent = [t for t in self._frame_timestamps if t >= cutoff]
        if len(recent) < 2:
            return 0.0
        span = max(0.001, recent[-1] - recent[0])
        return round((len(recent) - 1) / span, 2)

    def get_health(self) -> dict[str, Any]:
        now_mono = time.monotonic()
        with self._lock:
            connected = self._connected
            last_mono = self._last_frame_monotonic
            last_iso = self._last_frame_at
            fps = self._compute_fps_locked(now_mono)
            w = self._actual_width
            h = self._actual_height
            frames = self._frames_captured
            err = self._last_error
            viewers = self._active_viewers

        frame_age = round(now_mono - last_mono, 2) if last_mono > 0 else None
        if not connected or frame_age is None or frame_age > OFFLINE_FRAME_AGE_S:
            status = "OFFLINE"
        elif frame_age > WARN_FRAME_AGE_S or fps < MIN_HEALTHY_FPS:
            status = "WARNING"
            if not err:
                err = (
                    f"Frame delayed ({frame_age}s)"
                    if frame_age > WARN_FRAME_AGE_S
                    else f"Low capture FPS ({fps} < {MIN_HEALTHY_FPS})"
                )
        else:
            status = "HEALTHY"

        try:
            cpu_pct = round(self._process.cpu_percent(interval=None), 1)
            mem_mb = round(self._process.memory_info().rss / (1024.0 * 1024.0), 1)
        except Exception:
            cpu_pct = None
            mem_mb = None

        return {
            "camera_id": CAMERA_ID,
            "camera_name": CAMERA_NAME,
            "status": status,
            "camera_connected": bool(connected and frame_age is not None and frame_age <= OFFLINE_FRAME_AGE_S),
            "capture_fps": fps,
            "target_fps": TARGET_FPS,
            "resolution": f"{w}x{h}" if (w > 0 and h > 0) else None,
            "uptime_seconds": int(time.time() - self._started_at),
            "last_frame_at": last_iso,
            "last_frame_age_seconds": frame_age,
            "frames_captured": frames,
            "active_viewers": viewers,
            "cpu_percent": cpu_pct,
            "memory_mb": mem_mb,
            "error": err,
            "timestamp": utc_now_iso(),
        }

    def get_snapshot(self) -> Optional[bytes]:
        with self._lock:
            if self._latest_jpeg is None or self._last_frame_monotonic <= 0:
                return None
            if (time.monotonic() - self._last_frame_monotonic) > OFFLINE_FRAME_AGE_S:
                return None
            return self._latest_jpeg

    def wait_next_frame(self, last_seq: int, timeout: float = 2.0) -> tuple[int, Optional[bytes]]:
        with self._frame_event:
            if self._frame_seq == last_seq and not self._stop_event.is_set():
                self._frame_event.wait(timeout=timeout)
            if self._latest_jpeg is None or self._frame_seq == last_seq:
                return last_seq, None
            return self._frame_seq, self._latest_jpeg

    def adjust_viewers(self, delta: int) -> None:
        with self._lock:
            self._active_viewers = max(0, self._active_viewers + delta)


manager = WebcamCaptureManager()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    manager.start()
    try:
        yield
    finally:
        manager.stop()


app = FastAPI(
    title="Camera Control Local Webcam Streamer",
    version="1.0.0",
    lifespan=lifespan,
)

allow_origins = [o.strip() for o in CORS_ALLOW_ORIGINS.split(",") if o.strip()] or ["*"]
app.add_middleware(
    CORSMiddleware,
    allow_origins=allow_origins,
    allow_methods=["GET", "HEAD", "OPTIONS"],
    allow_headers=["*"],
)


@app.get("/health")
def health():
    data = manager.get_health()
    return JSONResponse(
        content=data,
        status_code=200,
        headers={"Cache-Control": "no-store, no-cache, must-revalidate"},
    )


@app.get("/snapshot.jpg")
def snapshot():
    jpeg = manager.get_snapshot()
    if jpeg is None:
        return JSONResponse(
            status_code=503,
            content={
                "status": "OFFLINE",
                "error": manager.get_health().get("error") or "No recent camera frame available",
            },
            headers={"Cache-Control": "no-store"},
        )
    return Response(
        content=jpeg,
        media_type="image/jpeg",
        headers={
            "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
            "Pragma": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


@app.get("/stream.mjpg")
async def stream_mjpeg():
    if manager.get_snapshot() is None:
        return JSONResponse(
            status_code=503,
            content={
                "status": "OFFLINE",
                "error": manager.get_health().get("error") or "Webcam offline or no frames captured yet",
            },
            headers={"Cache-Control": "no-store"},
        )

    async def _gen():
        manager.adjust_viewers(1)
        last_seq = -1
        loop = asyncio.get_running_loop()
        try:
            while True:
                next_seq, frame = await loop.run_in_executor(
                    None, manager.wait_next_frame, last_seq, 2.0
                )
                if frame is None:
                    # Stop stream cleanly if camera stops producing frames beyond offline threshold
                    h = manager.get_health()
                    if h["status"] == "OFFLINE":
                        break
                    continue
                last_seq = next_seq
                yield (
                    b"--frame\r\n"
                    b"Content-Type: image/jpeg\r\n"
                    + f"Content-Length: {len(frame)}\r\n\r\n".encode("ascii")
                    + frame
                    + b"\r\n"
                )
        finally:
            manager.adjust_viewers(-1)

    return StreamingResponse(
        _gen(),
        media_type="multipart/x-mixed-replace; boundary=frame",
        headers={
            "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
            "Pragma": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


if __name__ == "__main__":
    import uvicorn

    port = int(os.getenv("CAMERA_PORT", "8090"))
    host = os.getenv("CAMERA_BIND_HOST", "127.0.0.1")
    uvicorn.run(app, host=host, port=port, log_level="info")
