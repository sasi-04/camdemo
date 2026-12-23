"""
Isolated Redis Stream queue for Super Admin Test Camera jobs.

Completely separate from the passenger-validation stream `camera:messages`.
- Stream: `test_camera:jobs` (bounded with MAXLEN ~ 100)
- Consumer group: `test_camera:processors`
- DLQ stream: `test_camera:jobs:dlq` (bounded with MAXLEN ~ 200)
- Temporary frame payload key: `test_camera:frame:{job_id}` (TTL 60s, deleted on ack/DLQ)
- Retry state hash: `test_camera:retry:{job_id}` (TTL 300s)
"""

from __future__ import annotations

import logging
import time
import uuid
from datetime import datetime, timezone
from typing import Any, Optional

import redis
from redis.exceptions import ResponseError

from app.core.config import settings
from app.services import redis_queue

logger = logging.getLogger(__name__)

TEST_CAMERA_STREAM = "test_camera:jobs"
TEST_CAMERA_GROUP = "test_camera:processors"
TEST_CAMERA_DLQ_STREAM = "test_camera:jobs:dlq"
TEST_CAMERA_FRAME_PREFIX = "test_camera:frame:"
TEST_CAMERA_RETRY_PREFIX = "test_camera:retry:"

TEST_CAMERA_STREAM_MAXLEN = 100
TEST_CAMERA_DLQ_MAXLEN = 200
TEST_CAMERA_FRAME_TTL_SECONDS = 60
TEST_CAMERA_RETRY_TTL_SECONDS = 300
TEST_CAMERA_MAX_QUEUE_DEPTH = 20
TEST_CAMERA_MAX_RETRIES = 3


def _utc_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def ensure_test_camera_group(client: Optional[redis.Redis] = None) -> None:
    r = client or redis_queue.get_redis_client()
    try:
        r.xgroup_create(
            name=TEST_CAMERA_STREAM,
            groupname=TEST_CAMERA_GROUP,
            id="0",
            mkstream=True,
        )
        logger.info("Created Redis consumer group '%s' on stream '%s'", TEST_CAMERA_GROUP, TEST_CAMERA_STREAM)
    except ResponseError as exc:
        if "BUSYGROUP" not in str(exc):
            raise


def get_test_camera_queue_depth(client: Optional[redis.Redis] = None) -> dict[str, int]:
    """Return live Redis queue depth, pending count, and DLQ length for Test Camera."""
    r = client or redis_queue.get_redis_client()
    stream_len = 0
    pending = 0
    dlq_len = 0
    try:
        stream_len = int(r.xlen(TEST_CAMERA_STREAM) or 0)
    except Exception:
        pass
    try:
        info = r.xpending(TEST_CAMERA_STREAM, TEST_CAMERA_GROUP)
        if isinstance(info, dict):
            pending = int(info.get("pending", 0) or 0)
    except Exception:
        pass
    try:
        dlq_len = int(r.xlen(TEST_CAMERA_DLQ_STREAM) or 0)
    except Exception:
        pass
    return {
        "stream_length": stream_len,
        "pending_count": pending,
        "dlq_length": dlq_len,
    }


def enqueue_test_camera_job(
    *,
    session_id: str,
    super_admin_user_id: int,
    sequence_number: int,
    content_type: str,
    data_base64: str,
    width: Optional[int] = None,
    height: Optional[int] = None,
    job_id: Optional[str] = None,
    client: Optional[redis.Redis] = None,
) -> tuple[str, str]:
    """
    Temporarily store frame bytes with TTL and enqueue job metadata onto `test_camera:jobs`.
    Raises RuntimeError if bounded queue depth / backpressure limit is exceeded.
    Returns (stream_entry_id, job_id).
    """
    r = client or redis_queue.get_redis_client()
    ensure_test_camera_group(client=r)

    depth = get_test_camera_queue_depth(client=r)
    if depth["pending_count"] >= TEST_CAMERA_MAX_QUEUE_DEPTH:
        raise RuntimeError("Test camera queue backlog limit reached")

    jid = job_id or str(uuid.uuid4())
    frame_key = f"{TEST_CAMERA_FRAME_PREFIX}{jid}"
    # Temporary frame storage with short TTL — never retained permanently.
    r.set(frame_key, data_base64, ex=TEST_CAMERA_FRAME_TTL_SECONDS)

    fields = {
        "job_id": jid,
        "session_id": session_id,
        "super_admin_user_id": str(super_admin_user_id),
        "sequence_number": str(sequence_number),
        "content_type": content_type,
        "width": str(width or ""),
        "height": str(height or ""),
        "frame_key": frame_key,
        "processing_mode": "validation_only",
        "created_at": _utc_iso(),
    }
    try:
        entry_id = r.xadd(
            TEST_CAMERA_STREAM,
            fields,
            maxlen=TEST_CAMERA_STREAM_MAXLEN,
            approximate=True,
        )
    except Exception:
        try:
            r.delete(frame_key)
        except Exception:
            pass
        raise
    return str(entry_id), jid


def get_temp_frame_payload(frame_key: str, client: Optional[redis.Redis] = None) -> Optional[str]:
    r = client or redis_queue.get_redis_client()
    return r.get(frame_key)


def delete_temp_frame_payload(frame_key: str, client: Optional[redis.Redis] = None) -> None:
    if not frame_key:
        return
    try:
        r = client or redis_queue.get_redis_client()
        r.delete(frame_key)
    except Exception:
        pass


def read_test_camera_jobs(
    *,
    consumer_name: Optional[str] = None,
    count: int = 1,
    client: Optional[redis.Redis] = None,
) -> list[tuple[str, dict[str, str]]]:
    """Non-blocking read of pending first, then new Test Camera jobs (never blocks main worker)."""
    r = client or redis_queue.get_redis_client()
    consumer = consumer_name or settings.REDIS_CONSUMER_NAME
    ensure_test_camera_group(client=r)

    try:
        pend = r.xreadgroup(
            groupname=TEST_CAMERA_GROUP,
            consumername=consumer,
            streams={TEST_CAMERA_STREAM: "0"},
            count=count,
        )
        entries = _flatten_entries(pend)
        if entries:
            return entries
    except Exception:
        pass

    try:
        new_resp = r.xreadgroup(
            groupname=TEST_CAMERA_GROUP,
            consumername=consumer,
            streams={TEST_CAMERA_STREAM: ">"},
            count=count,
            block=1,
        )
        return _flatten_entries(new_resp)
    except Exception:
        return []


def _flatten_entries(resp: Any) -> list[tuple[str, dict[str, str]]]:
    out: list[tuple[str, dict[str, str]]] = []
    if not resp:
        return out
    for _stream_name, msgs in resp:
        for entry_id, fields in msgs:
            out.append((str(entry_id), {str(k): str(v) for k, v in fields.items()}))
    return out


def ack_test_camera_job(
    entry_id: str,
    job_id: str,
    frame_key: str = "",
    client: Optional[redis.Redis] = None,
) -> None:
    r = client or redis_queue.get_redis_client()
    r.xack(TEST_CAMERA_STREAM, TEST_CAMERA_GROUP, entry_id)
    delete_temp_frame_payload(frame_key or f"{TEST_CAMERA_FRAME_PREFIX}{job_id}", client=r)
    try:
        r.delete(f"{TEST_CAMERA_RETRY_PREFIX}{job_id}")
    except Exception:
        pass


def record_test_camera_retry(
    job_id: str,
    error_message: str,
    client: Optional[redis.Redis] = None,
) -> tuple[int, float]:
    r = client or redis_queue.get_redis_client()
    key = f"{TEST_CAMERA_RETRY_PREFIX}{job_id}"
    count = int(r.hincrby(key, "retry_count", 1))
    delay = float(min(2 ** max(0, count - 1), 16))
    r.hset(
        key,
        mapping={
            "retry_count": str(count),
            "last_error": redis_queue.sanitize_error_message(error_message)[:300],
            "next_retry_at": str(time.time() + delay),
        },
    )
    r.expire(key, TEST_CAMERA_RETRY_TTL_SECONDS)
    return count, delay


def move_test_camera_job_to_dlq(
    entry_id: str,
    fields: dict[str, str],
    error_message: str,
    retry_count: int,
    client: Optional[redis.Redis] = None,
) -> str:
    r = client or redis_queue.get_redis_client()
    job_id = fields.get("job_id", entry_id)
    dlq_fields = {
        **fields,
        "original_stream_id": entry_id,
        "retry_count": str(retry_count),
        "last_error": redis_queue.sanitize_error_message(error_message)[:400],
        "failed_at": _utc_iso(),
    }
    dlq_id = r.xadd(
        TEST_CAMERA_DLQ_STREAM,
        dlq_fields,
        maxlen=TEST_CAMERA_DLQ_MAXLEN,
        approximate=True,
    )
    ack_test_camera_job(entry_id, job_id, fields.get("frame_key", ""), client=r)
    return str(dlq_id)
