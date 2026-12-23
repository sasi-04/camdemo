"""
Isolated Super Admin Test Camera session management, Redis job enqueueing,
in-memory validation-only frame processing, PostgreSQL metadata persistence,
and structured MQTT/WebSocket lifecycle event emission.

Design guarantees:
- Performs frame validation and transport verification only (no AI/CV inference model configured yet).
- Structured so an OpenCV/YOLO/ONNX inference stage can plug into `validate_and_process_frame()` later.
- Raw frame bytes live temporarily in Redis (TTL 60s) and are deleted immediately after worker processing.
- Never writes to passenger_validations, cameras, or Redis passenger stream camera:messages.
- Never logs or publishes raw image bytes or unnecessary personal information.
- Enforces strict session ownership per authenticated Super Admin.
"""

from __future__ import annotations

import base64
import hashlib
import json
import logging
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from threading import Lock
from typing import Any, Optional

from sqlalchemy.orm import Session

from app.db.database import SessionLocal
from app.models.test_camera import TestCameraFrameRecord, TestCameraSessionRecord
from app.services import event_bus, mqtt_client, redis_queue, test_camera_queue

logger = logging.getLogger(__name__)

MAX_FRAME_BYTES = 512 * 1024  # 512 KiB per frame
MIN_FRAME_INTERVAL_MS = 400  # ~2.5 FPS hard ceiling
MAX_OUTSTANDING_FRAMES = 2
ALLOWED_CONTENT_TYPES = frozenset({"image/jpeg", "image/png", "image/webp"})

TEST_CAMERA_TOPIC_ROOT = "system/test-camera/sessions"

_JPEG_MAGIC = b"\xff\xd8\xff"
_PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
_WEBP_RIFF = b"RIFF"
_WEBP_MARKER = b"WEBP"


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _matches_image_magic(raw: bytes, content_type: str) -> bool:
    if content_type == "image/jpeg":
        return len(raw) >= 3 and raw[:3] == _JPEG_MAGIC
    if content_type == "image/png":
        return len(raw) >= 8 and raw[:8] == _PNG_MAGIC
    if content_type == "image/webp":
        return len(raw) >= 12 and raw[:4] == _WEBP_RIFF and raw[8:12] == _WEBP_MARKER
    return False


def publish_test_camera_mqtt(
    session_id: str,
    channel: str,
    payload: dict[str, Any],
    *,
    retain: bool = False,
) -> bool:
    """
    Publish structured test-camera telemetry under:
      system/test-camera/sessions/{session_id}/{status|metrics|result|errors}
    Never includes raw frame data or personal information.
    """
    client = mqtt_client.mqtt_client
    if client is None or not hasattr(client, "publish"):
        return False
    topic = f"{TEST_CAMERA_TOPIC_ROOT}/{session_id}/{channel}"
    try:
        client.publish(topic, json.dumps(payload, default=str), qos=1, retain=retain)
        return True
    except Exception:
        logger.debug("Unable to publish test-camera MQTT event to %s", topic, exc_info=True)
        return False


def emit_test_camera_event(
    *,
    session_id: str,
    channel: str,
    event_type: str,
    payload: dict[str, Any],
    retain: bool = False,
    redis_client=None,
    direct_mqtt: bool = True,
) -> None:
    """
    Publish lifecycle event over Redis Pub/Sub (for API->MQTT relay and live WebSocket UI)
    and optionally directly via mqtt_client when running inside the API process.
    """
    if direct_mqtt:
        publish_test_camera_mqtt(session_id, channel, payload, retain=retain)
    event_bus.publish_event(
        "test_camera.event",
        {
            "session_id": session_id,
            "channel": channel,
            "event_type": event_type,
            "retain": retain,
            "payload": payload,
            "_mqtt_already_published": bool(direct_mqtt and mqtt_client.mqtt_client is not None),
        },
        roles=["super_admin"],
        client=redis_client,
    )


def validate_and_process_frame(
    *,
    content_type: str,
    data_base64: str,
    width: Optional[int] = None,
    height: Optional[int] = None,
) -> tuple[bool, dict[str, Any], float]:
    """
    Validate frame metadata, size, encoding, and magic bytes, then perform
    isolated in-memory validation-only frame inspection.
    Returns (ok, result_or_error_dict, processing_duration_ms).
    """
    t0 = time.perf_counter()

    ctype = (content_type or "").strip().lower()
    if ctype not in ALLOWED_CONTENT_TYPES:
        ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return False, {"status": "Processing Failed", "error": "Unsupported frame content type"}, ms

    if not data_base64 or not isinstance(data_base64, str):
        ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return False, {"status": "Processing Failed", "error": "Empty frame payload"}, ms

    encoded = data_base64.strip()
    if encoded.startswith("data:") and "," in encoded:
        encoded = encoded.split(",", 1)[1].strip()

    try:
        raw = base64.b64decode(encoded, validate=True)
    except Exception:
        ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return False, {"status": "Processing Failed", "error": "Invalid base64 frame encoding"}, ms

    byte_size = len(raw)
    if byte_size == 0:
        ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return False, {"status": "Processing Failed", "error": "Empty frame bytes"}, ms

    if byte_size > MAX_FRAME_BYTES:
        ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return False, {"status": "Processing Failed", "error": f"Frame exceeds {MAX_FRAME_BYTES} byte limit"}, ms

    if not _matches_image_magic(raw, ctype):
        ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return False, {"status": "Processing Failed", "error": "Frame payload does not match declared image type"}, ms

    fingerprint = hashlib.sha256(raw).hexdigest()[:16]
    sample = raw[: min(byte_size, 4096)]
    mean_byte = round(sum(sample) / len(sample), 2) if sample else 0.0
    ms = round((time.perf_counter() - t0) * 1000.0, 2)

    return True, {
        "status": "Processing",
        "content_type": ctype,
        "byte_size": byte_size,
        "width": int(width) if isinstance(width, int) and width > 0 else None,
        "height": int(height) if isinstance(height, int) and height > 0 else None,
        "frame_fingerprint": fingerprint,
        "signal_estimate": mean_byte,
        "inference_configured": False,
        "processing_mode": "validation_only",
        "processing_note": "No AI/CV inference model configured yet.",
        "processing_duration_ms": ms,
        "isolated_test": True,
        "processed_at": utc_now_iso(),
    }, ms


def _persist_session_start(session: "TestCameraSession") -> None:
    db = SessionLocal()
    try:
        db.add(
            TestCameraSessionRecord(
                session_id=session.session_id,
                super_admin_user_id=session.owner_user_id,
                status=session.status,
                target_fps=session.target_fps,
                resolution=session.resolution,
            )
        )
        db.commit()
    except Exception:
        db.rollback()
        logger.debug("Unable to persist test_camera_sessions start row", exc_info=True)
    finally:
        db.close()


def _persist_session_stop(session: "TestCameraSession") -> None:
    db = SessionLocal()
    try:
        row = db.query(TestCameraSessionRecord).filter(TestCameraSessionRecord.session_id == session.session_id).first()
        if row is not None:
            row.status = "Stream Stopped"
            row.ended_at = datetime.now(timezone.utc)
            row.frames_dropped = max(row.frames_dropped, session.frames_dropped)
            db.commit()
    except Exception:
        db.rollback()
        logger.debug("Unable to persist test_camera_sessions stop row", exc_info=True)
    finally:
        db.close()


def _persist_queued_frame_row(
    *,
    job_id: str,
    session_id: str,
    sequence_number: int,
    content_type: str,
) -> None:
    db = SessionLocal()
    try:
        existing = db.query(TestCameraFrameRecord).filter(TestCameraFrameRecord.job_id == job_id).first()
        if existing is not None:
            return
        db.add(
            TestCameraFrameRecord(
                job_id=job_id,
                session_id=session_id,
                sequence_number=sequence_number,
                frame_format=content_type,
                queue_status="queued",
                worker_status="pending",
                processing_mode="validation_only",
            )
        )
        srow = db.query(TestCameraSessionRecord).filter(TestCameraSessionRecord.session_id == session_id).first()
        if srow is not None:
            srow.frames_submitted = (srow.frames_submitted or 0) + 1
        db.commit()
    except Exception:
        db.rollback()
        logger.debug("Unable to persist queued test_camera_frames row", exc_info=True)
    finally:
        db.close()


def process_queued_test_camera_job(
    db: Session,
    fields: dict[str, str],
    *,
    redis_client=None,
) -> dict[str, Any]:
    """
    Execute a single queued Test Camera job inside the existing background worker.
    Updates PostgreSQL `test_camera_frames` and `test_camera_sessions` and emits
    lifecycle events via Redis Pub/Sub (for API->MQTT relay and live WebSocket UI).
    """
    job_id = fields.get("job_id") or str(uuid.uuid4())
    session_id = fields.get("session_id") or ""
    super_admin_id = int(fields.get("super_admin_user_id") or 0) or None
    seq = int(fields.get("sequence_number") or 0)
    content_type = fields.get("content_type") or ""
    frame_key = fields.get("frame_key") or f"{test_camera_queue.TEST_CAMERA_FRAME_PREFIX}{job_id}"
    width = int(fields["width"]) if fields.get("width", "").isdigit() else None
    height = int(fields["height"]) if fields.get("height", "").isdigit() else None

    frame_row = db.query(TestCameraFrameRecord).filter(TestCameraFrameRecord.job_id == job_id).first()
    if frame_row is not None and frame_row.worker_status in ("processed", "failed", "dlq"):
        return {
            "outcome": "duplicate_skipped",
            "job_id": job_id,
            "session_id": session_id,
        }

    if frame_row is None and session_id:
        srow_exists = db.query(TestCameraSessionRecord).filter(TestCameraSessionRecord.session_id == session_id).first()
        if srow_exists is None:
            db.add(
                TestCameraSessionRecord(
                    session_id=session_id,
                    super_admin_user_id=super_admin_id,
                    status="Stream Started",
                )
            )
            db.flush()
        frame_row = TestCameraFrameRecord(
            job_id=job_id,
            session_id=session_id,
            sequence_number=seq,
            frame_format=content_type,
            queue_status="processing",
            worker_status="processing",
            processing_mode="validation_only",
        )
        db.add(frame_row)
    elif frame_row is not None:
        frame_row.queue_status = "processing"
        frame_row.worker_status = "processing"
    db.commit()

    emit_test_camera_event(
        session_id=session_id,
        channel="status",
        event_type="worker_processing",
        payload={
            "session_id": session_id,
            "job_id": job_id,
            "sequence_number": seq,
            "super_admin_id": super_admin_id,
            "event_type": "worker_processing",
            "processing_mode": "validation_only",
            "timestamp": utc_now_iso(),
        },
        redis_client=redis_client,
        direct_mqtt=False,
    )

    data_base64 = test_camera_queue.get_temp_frame_payload(frame_key, client=redis_client)
    if not data_base64:
        ok = False
        outcome = {"status": "Processing Failed", "error": "Temporary frame payload expired or missing"}
        duration_ms = 0.0
    else:
        ok, outcome, duration_ms = validate_and_process_frame(
            content_type=content_type,
            data_base64=data_base64,
            width=width,
            height=height,
        )

    now_dt = datetime.now(timezone.utc)
    if frame_row is not None:
        frame_row.processed_at = now_dt
        frame_row.queue_status = "acked"
        frame_row.processing_duration_ms = duration_ms
        frame_row.processing_mode = "validation_only"
        if ok:
            frame_row.worker_status = "processed"
            frame_row.frame_size_bytes = int(outcome.get("byte_size") or 0)
            frame_row.sha256_fingerprint = outcome.get("frame_fingerprint")
            frame_row.result_json = outcome
            frame_row.error_details = None
        else:
            frame_row.worker_status = "failed"
            frame_row.error_details = outcome.get("error", "Processing Failed")

    srow = db.query(TestCameraSessionRecord).filter(TestCameraSessionRecord.session_id == session_id).first()
    if srow is not None:
        if ok:
            srow.frames_processed = (srow.frames_processed or 0) + 1
        else:
            srow.frames_failed = (srow.frames_failed or 0) + 1
    db.commit()

    depth = test_camera_queue.get_test_camera_queue_depth(client=redis_client)
    metrics_payload = {
        "session_id": session_id,
        "job_id": job_id,
        "sequence_number": seq,
        "super_admin_id": super_admin_id,
        "frames_sent": srow.frames_submitted if srow else 0,
        "frames_processed": srow.frames_processed if srow else (1 if ok else 0),
        "frames_failed": srow.frames_failed if srow else (0 if ok else 1),
        "frames_dropped": srow.frames_dropped if srow else 0,
        "queue_depth": depth["stream_length"],
        "pending_count": depth["pending_count"],
        "dlq_length": depth["dlq_length"],
        "processing_duration_ms": duration_ms,
        "processing_mode": "validation_only",
        "timestamp": utc_now_iso(),
    }

    if ok:
        emit_test_camera_event(
            session_id=session_id,
            channel="result",
            event_type="frame_processed",
            payload={**metrics_payload, "event_type": "frame_processed", "result": outcome},
            redis_client=redis_client,
            direct_mqtt=False,
        )
        emit_test_camera_event(
            session_id=session_id,
            channel="metrics",
            event_type="metrics",
            payload={**metrics_payload, "event_type": "metrics"},
            redis_client=redis_client,
            direct_mqtt=False,
        )
        return {"outcome": "processed", "job_id": job_id, "result": outcome, "metrics": metrics_payload}

    emit_test_camera_event(
        session_id=session_id,
        channel="errors",
        event_type="frame_failed",
        payload={**metrics_payload, "event_type": "frame_failed", "error": outcome.get("error", "Processing Failed")},
        redis_client=redis_client,
        direct_mqtt=False,
    )
    return {"outcome": "failed", "job_id": job_id, "error": outcome.get("error"), "metrics": metrics_payload}


@dataclass
class TestCameraSession:
    session_id: str
    owner_user_id: int
    owner_ref: str
    status: str = "Stream Started"
    target_fps: int = 1
    resolution: str = "640x480"
    started_at: str = field(default_factory=utc_now_iso)
    stopped_at: Optional[str] = None
    frames_sent: int = 0
    frames_queued: int = 0
    frames_processed: int = 0
    frames_failed: int = 0
    frames_dropped: int = 0
    next_sequence: int = 0
    last_frame_epoch_ms: float = 0.0
    outstanding_frames: int = 0
    last_processing_ms: float = 0.0
    last_result: Optional[dict[str, Any]] = None
    last_error: Optional[str] = None

    def to_summary(self) -> dict[str, Any]:
        return {
            "session_id": self.session_id,
            "super_admin_id": self.owner_user_id,
            "owner_ref": self.owner_ref,
            "stream_status": self.status,
            "processing_mode": "validation_only",
            "target_fps": self.target_fps,
            "resolution": self.resolution,
            "started_at": self.started_at,
            "stopped_at": self.stopped_at,
            "frames_sent": self.frames_sent,
            "frames_queued": self.frames_queued,
            "frames_processed": self.frames_processed,
            "frames_failed": self.frames_failed,
            "frames_dropped": self.frames_dropped,
            "last_processing_ms": self.last_processing_ms,
            "last_result": self.last_result,
            "last_error": self.last_error,
            "isolated_test": True,
            "timestamp": utc_now_iso(),
        }

    def to_mqtt_envelope(self, event_type: str, **extra: Any) -> dict[str, Any]:
        data: dict[str, Any] = {
            "session_id": self.session_id,
            "super_admin_id": self.owner_user_id,
            "event_type": event_type,
            "stream_status": self.status,
            "processing_mode": "validation_only",
            "frames_sent": self.frames_sent,
            "frames_processed": self.frames_processed,
            "frames_failed": self.frames_failed,
            "processing_duration_ms": self.last_processing_ms,
            "timestamp": utc_now_iso(),
        }
        data.update(extra)
        return data


class TestCameraSessionManager:
    def __init__(self) -> None:
        self._lock = Lock()
        self._sessions: dict[str, TestCameraSession] = {}
        self._open_by_owner: dict[int, str] = {}

    def start_session(
        self,
        *,
        owner_user_id: int,
        owner_ref: str,
        target_fps: int = 1,
        resolution: str = "640x480",
    ) -> TestCameraSession:
        safe_fps = max(1, min(int(target_fps or 1), 2))
        safe_res = resolution if resolution in ("320x240", "640x480", "1280x720") else "640x480"

        prior_to_close: Optional[TestCameraSession] = None
        with self._lock:
            existing_id = self._open_by_owner.get(owner_user_id)
            if existing_id and existing_id in self._sessions:
                prior = self._sessions[existing_id]
                if prior.status == "Stream Started":
                    prior.status = "Stream Stopped"
                    prior.stopped_at = utc_now_iso()
                    prior_to_close = prior
                self._open_by_owner.pop(owner_user_id, None)

            sid = uuid.uuid4().hex[:16]
            session = TestCameraSession(
                session_id=sid,
                owner_user_id=owner_user_id,
                owner_ref=owner_ref,
                status="Stream Started",
                target_fps=safe_fps,
                resolution=safe_res,
            )
            self._sessions[sid] = session
            self._open_by_owner[owner_user_id] = sid

        if prior_to_close is not None:
            _persist_session_stop(prior_to_close)
            emit_test_camera_event(
                session_id=prior_to_close.session_id,
                channel="status",
                event_type="session_stopped",
                payload=prior_to_close.to_mqtt_envelope("session_stopped"),
                retain=True,
            )

        _persist_session_start(session)
        emit_test_camera_event(
            session_id=session.session_id,
            channel="status",
            event_type="session_started",
            payload=session.to_mqtt_envelope("session_started"),
            retain=True,
        )
        return session

    def get_session(self, session_id: str) -> Optional[TestCameraSession]:
        with self._lock:
            return self._sessions.get(session_id)

    def stop_session(self, session_id: str, owner_user_id: int) -> Optional[TestCameraSession]:
        with self._lock:
            session = self._sessions.get(session_id)
            if session is None:
                return None
            if session.owner_user_id != owner_user_id:
                raise PermissionError("Session belongs to another Super Admin")
            if session.status != "Stream Stopped":
                session.status = "Stream Stopped"
                session.stopped_at = utc_now_iso()
            if self._open_by_owner.get(owner_user_id) == session_id:
                self._open_by_owner.pop(owner_user_id, None)
            snapshot = session.to_mqtt_envelope("session_stopped")

        _persist_session_stop(session)
        emit_test_camera_event(
            session_id=session_id,
            channel="status",
            event_type="session_stopped",
            payload=snapshot,
            retain=True,
        )
        emit_test_camera_event(
            session_id=session_id,
            channel="metrics",
            event_type="metrics",
            payload=snapshot,
            retain=False,
        )
        return session

    def enqueue_frame(
        self,
        session_id: str,
        owner_user_id: int,
        *,
        content_type: str,
        data_base64: str,
        width: Optional[int] = None,
        height: Optional[int] = None,
        redis_client=None,
    ) -> dict[str, Any]:
        with self._lock:
            session = self._sessions.get(session_id)
            if session is None:
                raise KeyError("Test camera session not found")
            if session.owner_user_id != owner_user_id:
                raise PermissionError("Session belongs to another Super Admin")
            if session.status != "Stream Started":
                return {
                    "event": "frame.error",
                    "status": "Stream Stopped",
                    "error": "Stream is already stopped",
                    "summary": session.to_summary(),
                }

            now_ms = time.time() * 1000.0
            session.frames_sent += 1
            if session.last_frame_epoch_ms > 0 and (now_ms - session.last_frame_epoch_ms) < MIN_FRAME_INTERVAL_MS:
                session.frames_dropped += 1
                return {
                    "event": "frame.dropped",
                    "status": "Processing",
                    "reason": "Frame rate limit exceeded; frame dropped",
                    "summary": session.to_summary(),
                }
            session.last_frame_epoch_ms = now_ms
            session.next_sequence += 1
            seq = session.next_sequence

        job_id = str(uuid.uuid4())
        emit_test_camera_event(
            session_id=session_id,
            channel="status",
            event_type="frame_received",
            payload=session.to_mqtt_envelope("frame_received", job_id=job_id, sequence_number=seq),
            retain=False,
            redis_client=redis_client,
        )

        try:
            entry_id, jid = test_camera_queue.enqueue_test_camera_job(
                session_id=session_id,
                super_admin_user_id=owner_user_id,
                sequence_number=seq,
                content_type=content_type,
                data_base64=data_base64,
                width=width,
                height=height,
                job_id=job_id,
                client=redis_client,
            )
            with self._lock:
                session.frames_queued += 1
            _persist_queued_frame_row(
                job_id=jid,
                session_id=session_id,
                sequence_number=seq,
                content_type=content_type,
            )
            depth = test_camera_queue.get_test_camera_queue_depth(client=redis_client)
            hb = redis_queue.get_worker_heartbeat(client=redis_client)
            emit_test_camera_event(
                session_id=session_id,
                channel="status",
                event_type="job_queued",
                payload=session.to_mqtt_envelope(
                    "job_queued",
                    job_id=jid,
                    stream_id=entry_id,
                    sequence_number=seq,
                    queue_depth=depth["stream_length"],
                ),
                retain=False,
                redis_client=redis_client,
            )
            return {
                "event": "frame.queued",
                "status": "Processing",
                "job_id": jid,
                "sequence_number": seq,
                "queue_depth": depth["stream_length"],
                "pending_count": depth["pending_count"],
                "worker_status": hb.get("status", "unknown"),
                "summary": session.to_summary(),
            }
        except RuntimeError as exc:
            with self._lock:
                session.frames_dropped += 1
            return {
                "event": "frame.dropped",
                "status": "Processing",
                "reason": str(exc),
                "summary": session.to_summary(),
            }
        except Exception:
            with self._lock:
                session.frames_failed += 1
                session.last_error = "Queue unavailable"
            emit_test_camera_event(
                session_id=session_id,
                channel="errors",
                event_type="queue_error",
                payload=session.to_mqtt_envelope("queue_error", job_id=job_id, error="Redis queue unavailable"),
                retain=False,
                redis_client=redis_client,
            )
            return {
                "event": "frame.error",
                "status": "Processing Failed",
                "error": "Redis queue unavailable",
                "summary": session.to_summary(),
            }

    def process_frame(
        self,
        session_id: str,
        owner_user_id: int,
        *,
        content_type: str,
        data_base64: str,
        width: Optional[int] = None,
        height: Optional[int] = None,
    ) -> dict[str, Any]:
        """Direct in-memory validation helper preserved for backward-compatible unit tests."""
        with self._lock:
            session = self._sessions.get(session_id)
            if session is None:
                raise KeyError("Test camera session not found")
            if session.owner_user_id != owner_user_id:
                raise PermissionError("Session belongs to another Super Admin")
            if session.status != "Stream Started":
                return {
                    "event": "frame.error",
                    "status": "Stream Stopped",
                    "error": "Stream is already stopped",
                    "summary": session.to_summary(),
                }

            now_ms = time.time() * 1000.0
            session.frames_sent += 1

            if session.outstanding_frames >= MAX_OUTSTANDING_FRAMES:
                session.frames_dropped += 1
                return {
                    "event": "frame.dropped",
                    "status": "Processing",
                    "reason": "Backpressure limit reached; frame dropped",
                    "summary": session.to_summary(),
                }
            if session.last_frame_epoch_ms > 0 and (now_ms - session.last_frame_epoch_ms) < MIN_FRAME_INTERVAL_MS:
                session.frames_dropped += 1
                return {
                    "event": "frame.dropped",
                    "status": "Processing",
                    "reason": "Frame rate limit exceeded; frame dropped",
                    "summary": session.to_summary(),
                }

            session.last_frame_epoch_ms = now_ms
            session.outstanding_frames += 1

        try:
            ok, outcome, duration_ms = validate_and_process_frame(
                content_type=content_type,
                data_base64=data_base64,
                width=width,
                height=height,
            )
            with self._lock:
                session.last_processing_ms = duration_ms
                if ok:
                    session.frames_processed += 1
                    session.last_result = outcome
                    session.last_error = None
                    summary = session.to_summary()
                    mqtt_res = session.to_mqtt_envelope(
                        "frame_processed",
                        content_type=outcome.get("content_type"),
                        byte_size=outcome.get("byte_size"),
                        frame_fingerprint=outcome.get("frame_fingerprint"),
                    )
                    mqtt_metrics = session.to_mqtt_envelope("metrics")
                else:
                    session.frames_failed += 1
                    session.last_error = outcome.get("error", "Processing Failed")
                    summary = session.to_summary()
                    mqtt_err = session.to_mqtt_envelope("frame_error", error=session.last_error)

            if ok:
                publish_test_camera_mqtt(session_id, "result", mqtt_res, retain=False)
                publish_test_camera_mqtt(session_id, "metrics", mqtt_metrics, retain=False)
                return {
                    "event": "frame.result",
                    "status": "Processing",
                    "result": outcome,
                    "summary": summary,
                }

            publish_test_camera_mqtt(session_id, "errors", mqtt_err, retain=False)
            return {
                "event": "frame.error",
                "status": "Processing Failed",
                "error": outcome.get("error", "Processing Failed"),
                "summary": summary,
            }
        finally:
            with self._lock:
                session.outstanding_frames = max(0, session.outstanding_frames - 1)


test_camera_manager = TestCameraSessionManager()
