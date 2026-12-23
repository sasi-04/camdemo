import json
import logging
import re
import time
import uuid
from datetime import datetime, timezone
from typing import Any, Optional
from urllib.parse import urlparse, urlunparse

import redis
from redis.exceptions import RedisError, ResponseError

from app.core.config import settings
from app.services.time_filter import parse_iso_utc, resolve_time_range

logger = logging.getLogger(__name__)

METRICS_HASH_KEY = "camera:queue:metrics"
RETRY_KEY_PREFIX = "camera:queue:retry:"
WORKER_HEARTBEAT_PREFIX = "camera:worker:heartbeat:"
WORKER_PAUSED_KEY = "camera:worker:paused"
QUEUE_AUDIT_LIST_KEY = "camera:queue:audit"
THRESHOLDS_HASH_KEY = "camera:monitoring:thresholds"

_redis_client: Optional[redis.Redis] = None
_metrics_backoff_until: float = 0.0


def sanitize_error_message(error_reason: str) -> str:
    """Redact credentials, passwords, tokens, and secrets from error text before logging or storing."""
    text = str(error_reason or "")
    # Redact user:password@ in URLs (e.g. postgresql://user:pass@host, redis://:pass@host)
    text = re.sub(r"://([^:@/\s]*):([^@/\s]+)@", r"://\1:***@", text)
    # Redact Bearer tokens
    text = re.sub(r"(?i)\bBearer\s+[A-Za-z0-9\-._~+/]+=*", "Bearer ***", text)
    # Redact key=value / key: value secrets
    text = re.sub(
        r"(?i)\b(password|passwd|pwd|secret|jwt_secret|token|api_key)\s*([=:])\s*([^\s,;'\"]+)",
        r"\1\2***",
        text,
    )
    return text
def mask_redis_url(url: str) -> str:
    """Return a log-safe Redis URL with any password redacted."""
    try:
        parsed = urlparse(url)
        if parsed.password:
            netloc = parsed.hostname or ""
            if parsed.port:
                netloc = f"{netloc}:{parsed.port}"
            user_part = f"{parsed.username}:***@" if parsed.username else ":***@"
            return urlunparse((parsed.scheme, f"{user_part}{netloc}", parsed.path, "", "", ""))
        return url
    except Exception:
        return "redis://<redacted>"


def get_redis_client() -> redis.Redis:
    """Return the shared Redis client, creating it lazily if needed."""
    global _redis_client
    if _redis_client is None:
        _redis_client = redis.Redis.from_url(
            settings.REDIS_URL,
            decode_responses=True,
            socket_timeout=settings.REDIS_SOCKET_TIMEOUT,
            socket_connect_timeout=settings.REDIS_SOCKET_CONNECT_TIMEOUT,
            health_check_interval=30,
            retry_on_timeout=True,
        )
        logger.info("Initialized Redis client for %s", mask_redis_url(settings.REDIS_URL))
    return _redis_client


def set_redis_client(client: Optional[redis.Redis]) -> None:
    """Override the shared Redis client (primarily for testing)."""
    global _redis_client, _metrics_backoff_until
    _redis_client = client
    _metrics_backoff_until = 0.0


def close_redis_client() -> None:
    """Close and clear the shared Redis client cleanly."""
    global _redis_client
    if _redis_client is not None:
        try:
            _redis_client.close()
        except Exception:
            logger.exception("Error closing Redis client")
        finally:
            _redis_client = None


def check_redis_health(client: Optional[redis.Redis] = None) -> dict[str, Any]:
    """Ping Redis and return connection status without exposing secrets."""
    try:
        r = client or get_redis_client()
        ok = bool(r.ping())
        return {
            "connected": ok,
            "status": "connected" if ok else "disconnected",
        }
    except Exception as exc:
        logger.warning("Redis health check failed: %s", type(exc).__name__)
        return {
            "connected": False,
            "status": "disconnected",
            "error": type(exc).__name__,
        }


def increment_metric(name: str, amount: int = 1, client: Optional[redis.Redis] = None) -> None:
    """Best-effort atomic counter increment stored in Redis for cross-container observability."""
    global _metrics_backoff_until
    if client is None and time.time() < _metrics_backoff_until:
        return
    try:
        r = client or get_redis_client()
        r.hincrby(METRICS_HASH_KEY, name, amount)
        _metrics_backoff_until = 0.0
    except Exception:
        if client is None:
            _metrics_backoff_until = time.time() + 5.0
        logger.debug("Unable to increment Redis metric %s", name, exc_info=True)


def set_metric(name: str, value: Any, client: Optional[redis.Redis] = None) -> None:
    """Best-effort gauge metric stored in Redis."""
    global _metrics_backoff_until
    if client is None and time.time() < _metrics_backoff_until:
        return
    try:
        r = client or get_redis_client()
        r.hset(METRICS_HASH_KEY, mapping={name: str(value)})
        _metrics_backoff_until = 0.0
    except Exception:
        if client is None:
            _metrics_backoff_until = time.time() + 5.0
        logger.debug("Unable to set Redis metric %s", name, exc_info=True)


def get_metrics(client: Optional[redis.Redis] = None) -> dict[str, int]:
    """Read queue and processing counters from Redis."""
    defaults = {
        "messages_received": 0,
        "messages_enqueued": 0,
        "messages_processed": 0,
        "db_inserts": 0,
        "validation_rejections": 0,
        "retry_attempts": 0,
        "dlq_messages": 0,
        "duplicates_skipped": 0,
        "last_enqueue_ms": 0,
        "last_e2e_ms": 0,
        "total_processing_ms": 0,
    }
    try:
        r = client or get_redis_client()
        raw = r.hgetall(METRICS_HASH_KEY) or {}
        for key, value in raw.items():
            try:
                defaults[key] = int(value)
            except (TypeError, ValueError):
                pass
    except Exception:
        logger.debug("Unable to fetch Redis metrics", exc_info=True)
    return defaults


def ensure_consumer_group(
    client: Optional[redis.Redis] = None,
    stream_name: Optional[str] = None,
    group_name: Optional[str] = None,
) -> None:
    """Create the Redis Stream and Consumer Group if they do not already exist."""
    r = client or get_redis_client()
    stream = stream_name or settings.REDIS_STREAM_NAME
    group = group_name or settings.REDIS_CONSUMER_GROUP
    try:
        # id="0" ensures messages already in the stream before group creation are processed.
        r.xgroup_create(name=stream, groupname=group, id="0", mkstream=True)
        logger.info("Created Redis consumer group '%s' on stream '%s'", group, stream)
    except ResponseError as exc:
        if "BUSYGROUP" in str(exc):
            logger.debug("Redis consumer group '%s' already exists on '%s'", group, stream)
        else:
            raise


def extract_topic_and_payload_metadata(topic: str, raw_payload: str) -> dict[str, Optional[str]]:
    """
    Extract optional metadata (bus_id, camera_id) without inventing values.
    Supports current topic pattern like 'bus/001/passenger/validation' and payload '201001#...'.
    """
    bus_id: Optional[str] = None
    camera_id: Optional[str] = None

    topic_parts = [part for part in (topic or "").split("/") if part]
    for idx, part in enumerate(topic_parts):
        lower = part.lower()
        if lower == "bus" and idx + 1 < len(topic_parts):
            candidate = topic_parts[idx + 1].strip()
            if candidate and candidate != "+":
                bus_id = candidate
        elif lower in ("camera", "cameras", "cam") and idx + 1 < len(topic_parts):
            candidate = topic_parts[idx + 1].strip()
            if candidate and candidate != "+":
                camera_id = candidate

    # Also check legacy passenger payload header (e.g. 201001#Arun Kumar#user01)
    stripped = (raw_payload or "").strip()
    if stripped and "#" in stripped:
        parts = stripped.split("#")
        header = parts[0].strip()
        if len(header) == 6 and header.isdigit():
            bus_id = bus_id or header[3:]

    # Also check JSON payload metadata if a camera publishes JSON
    if stripped.startswith("{") and stripped.endswith("}"):
        try:
            obj = json.loads(stripped)
            if isinstance(obj, dict):
                if not camera_id and obj.get("camera_id") is not None:
                    camera_id = str(obj["camera_id"]).strip() or None
                if not bus_id and obj.get("bus_id") is not None:
                    bus_id = str(obj["bus_id"]).strip() or None
        except Exception:
            pass

    return {"bus_id": bus_id, "camera_id": camera_id}


def enqueue_mqtt_message(
    *,
    topic: str,
    raw_payload: str,
    qos: int = 0,
    payload_encoding: str = "utf-8",
    message_id: Optional[str] = None,
    received_at: Optional[str] = None,
    camera_id: Optional[str] = None,
    bus_id: Optional[str] = None,
    retry_count: int = 0,
    extra_metadata: Optional[dict[str, Any]] = None,
    client: Optional[redis.Redis] = None,
) -> tuple[str, str]:
    """
    Add an incoming MQTT message to the Redis Stream.
    Returns (stream_entry_id, message_id). Raises RedisError if enqueue fails.
    """
    r = client or get_redis_client()
    msg_id = message_id or str(uuid.uuid4())
    ts = received_at or datetime.now(timezone.utc).isoformat()

    inferred = (
        extract_topic_and_payload_metadata(topic, raw_payload)
        if payload_encoding == "utf-8"
        else extract_topic_and_payload_metadata(topic, "")
    )
    resolved_bus_id = bus_id if bus_id is not None else inferred["bus_id"]
    resolved_camera_id = camera_id if camera_id is not None else inferred["camera_id"]

    fields: dict[str, str] = {
        "message_id": msg_id,
        "topic": topic or "",
        "raw_payload": raw_payload,
        "payload_encoding": payload_encoding,
        "qos": str(qos),
        "received_at": ts,
        "retry_count": str(retry_count),
    }
    if resolved_bus_id:
        fields["bus_id"] = resolved_bus_id
    if resolved_camera_id:
        fields["camera_id"] = resolved_camera_id
    if extra_metadata:
        fields["metadata"] = json.dumps(extra_metadata, separators=(",", ":"))

    entry_id = r.xadd(settings.REDIS_STREAM_NAME, fields)
    increment_metric("messages_enqueued", 1, client=r)
    logger.info(
        "MESSAGE SUCCESSFULLY ADDED TO REDIS | message_id=%s | stream_id=%s | topic=%s",
        msg_id,
        entry_id,
        topic,
    )
    return str(entry_id), msg_id


def read_new_messages(
    consumer_name: Optional[str] = None,
    count: Optional[int] = None,
    block_ms: Optional[int] = None,
    client: Optional[redis.Redis] = None,
) -> list[tuple[str, dict[str, str]]]:
    """Read new (undelivered) messages from the Redis Stream consumer group."""
    r = client or get_redis_client()
    consumer = consumer_name or settings.REDIS_CONSUMER_NAME
    batch = count if count is not None else settings.REDIS_BATCH_SIZE
    block = block_ms if block_ms is not None else settings.REDIS_BLOCK_MS

    response = r.xreadgroup(
        groupname=settings.REDIS_CONSUMER_GROUP,
        consumername=consumer,
        streams={settings.REDIS_STREAM_NAME: ">"},
        count=batch,
        block=block,
    )
    return _flatten_stream_response(response)


def read_own_pending_messages(
    consumer_name: Optional[str] = None,
    count: Optional[int] = None,
    client: Optional[redis.Redis] = None,
) -> list[tuple[str, dict[str, str]]]:
    """Read messages already delivered to this consumer that have not yet been acknowledged."""
    r = client or get_redis_client()
    consumer = consumer_name or settings.REDIS_CONSUMER_NAME
    batch = count if count is not None else settings.REDIS_BATCH_SIZE

    response = r.xreadgroup(
        groupname=settings.REDIS_CONSUMER_GROUP,
        consumername=consumer,
        streams={settings.REDIS_STREAM_NAME: "0"},
        count=batch,
    )
    return _flatten_stream_response(response)


def claim_stale_pending_messages(
    consumer_name: Optional[str] = None,
    min_idle_ms: Optional[int] = None,
    count: Optional[int] = None,
    client: Optional[redis.Redis] = None,
) -> list[tuple[str, dict[str, str]]]:
    """Reclaim unacknowledged messages idle longer than min_idle_ms from crashed consumers."""
    r = client or get_redis_client()
    consumer = consumer_name or settings.REDIS_CONSUMER_NAME
    idle = min_idle_ms if min_idle_ms is not None else settings.REDIS_PENDING_IDLE_MS
    batch = count if count is not None else settings.REDIS_BATCH_SIZE

    try:
        result = r.xautoclaim(
            name=settings.REDIS_STREAM_NAME,
            groupname=settings.REDIS_CONSUMER_GROUP,
            consumername=consumer,
            min_idle_time=idle,
            start_id="0-0",
            count=batch,
        )
        # redis-py returns (next_start_id, [(entry_id, fields), ...], deleted_ids)
        messages = result[1] if isinstance(result, (list, tuple)) and len(result) > 1 else []
        return [(str(entry_id), dict(fields)) for entry_id, fields in messages if fields is not None]
    except ResponseError:
        # Fallback for older Redis servers without XAUTOCLAIM
        pending = r.xpending_range(
            name=settings.REDIS_STREAM_NAME,
            groupname=settings.REDIS_CONSUMER_GROUP,
            min="-",
            max="+",
            count=batch,
        )
        stale_ids = [
            item["message_id"]
            for item in pending
            if item.get("time_since_delivered", 0) >= idle
        ]
        if not stale_ids:
            return []
        claimed = r.xclaim(
            name=settings.REDIS_STREAM_NAME,
            groupname=settings.REDIS_CONSUMER_GROUP,
            consumername=consumer,
            min_idle_time=idle,
            message_ids=stale_ids,
        )
        return [(str(entry_id), dict(fields)) for entry_id, fields in claimed if fields is not None]


def _flatten_stream_response(response: Any) -> list[tuple[str, dict[str, str]]]:
    if not response:
        return []
    items: list[tuple[str, dict[str, str]]] = []
    for _stream_name, entries in response:
        for entry_id, fields in entries:
            if fields is not None:
                items.append((str(entry_id), dict(fields)))
    return items


def get_retry_state(message_id: str, client: Optional[redis.Redis] = None) -> dict[str, Any]:
    """Read persistent retry metadata for a message ID."""
    r = client or get_redis_client()
    data = r.hgetall(f"{RETRY_KEY_PREFIX}{message_id}") or {}
    return {
        "retry_count": int(data.get("retry_count", 0)),
        "last_error": data.get("last_error", ""),
        "next_retry_at": float(data.get("next_retry_at", 0.0)),
    }


def record_retry_failure(
    message_id: str,
    error_reason: str,
    base_delay: Optional[int] = None,
    max_delay: Optional[int] = None,
    client: Optional[redis.Redis] = None,
) -> tuple[int, float]:
    """
    Increment persistent retry count and compute exponential backoff delay in seconds.
    Returns (new_retry_count, delay_seconds).
    """
    r = client or get_redis_client()
    key = f"{RETRY_KEY_PREFIX}{message_id}"
    current = get_retry_state(message_id, client=r)
    new_count = current["retry_count"] + 1
    base = base_delay if base_delay is not None else settings.MESSAGE_RETRY_BASE_DELAY
    cap = max_delay if max_delay is not None else settings.MESSAGE_RETRY_MAX_DELAY
    delay = float(min(base * (2 ** max(new_count - 1, 0)), cap))
    next_retry_at = time.time() + delay

    safe_reason = sanitize_error_message(error_reason)[:500]
    r.hset(
        key,
        mapping={
            "retry_count": str(new_count),
            "last_error": safe_reason,
            "last_failed_at": datetime.now(timezone.utc).isoformat(),
            "next_retry_at": str(next_retry_at),
        },
    )
    r.expire(key, 86400 * 7)
    increment_metric("retry_attempts", 1, client=r)
    return new_count, delay


def clear_retry_state(message_id: Optional[str], client: Optional[redis.Redis] = None) -> None:
    if not message_id:
        return
    try:
        r = client or get_redis_client()
        r.delete(f"{RETRY_KEY_PREFIX}{message_id}")
    except Exception:
        logger.debug("Unable to clear retry state for %s", message_id, exc_info=True)


def ack_message(
    entry_id: str,
    message_id: Optional[str] = None,
    client: Optional[redis.Redis] = None,
) -> int:
    """Acknowledge a processed message in the consumer group and clear retry metadata."""
    r = client or get_redis_client()
    acked = int(r.xack(settings.REDIS_STREAM_NAME, settings.REDIS_CONSUMER_GROUP, entry_id))
    clear_retry_state(message_id, client=r)
    logger.info(
        "REDIS MESSAGE ACKNOWLEDGED | message_id=%s | stream_id=%s",
        message_id or "unknown",
        entry_id,
    )
    return acked


def move_to_dlq(
    entry_id: str,
    fields: dict[str, str],
    error_reason: str,
    retry_count: int,
    client: Optional[redis.Redis] = None,
) -> str:
    """
    Copy message and failure metadata to the Dead-Letter Queue stream, then XACK original entry.
    Original entry is acknowledged ONLY after DLQ XADD succeeds.
    """
    r = client or get_redis_client()
    message_id = fields.get("message_id") or entry_id
    safe_reason = sanitize_error_message(error_reason or "Unknown failure")[:1000]
    dlq_fields: dict[str, str] = {
        "message_id": str(message_id),
        "original_stream_id": str(entry_id),
        "original_stream": settings.REDIS_STREAM_NAME,
        "topic": fields.get("topic", ""),
        "raw_payload": fields.get("raw_payload", ""),
        "payload_encoding": fields.get("payload_encoding", "utf-8"),
        "qos": fields.get("qos", "0"),
        "received_at": fields.get("received_at", ""),
        "retry_count": str(retry_count),
        "last_error": safe_reason,
        "failed_at": datetime.now(timezone.utc).isoformat(),
    }
    if fields.get("bus_id"):
        dlq_fields["bus_id"] = fields["bus_id"]
    if fields.get("camera_id"):
        dlq_fields["camera_id"] = fields["camera_id"]
    if fields.get("metadata"):
        dlq_fields["metadata"] = fields["metadata"]

    dlq_entry_id = str(r.xadd(settings.REDIS_DLQ_STREAM, dlq_fields))
    r.xack(settings.REDIS_STREAM_NAME, settings.REDIS_CONSUMER_GROUP, entry_id)
    clear_retry_state(message_id, client=r)
    increment_metric("dlq_messages", 1, client=r)
    logger.error(
        "MESSAGE MOVED TO DEAD LETTER QUEUE | message_id=%s | stream_id=%s | dlq_id=%s | topic=%s | reason=%s",
        message_id,
        entry_id,
        dlq_entry_id,
        fields.get("topic", ""),
        safe_reason,
    )
    return dlq_entry_id


def list_dlq_messages(
    limit: int = 50,
    time_range: Optional[str] = None,
    client: Optional[redis.Redis] = None,
) -> list[dict[str, Any]]:
    """Inspect messages in the dead-letter stream without removing them."""
    r = client or get_redis_client()
    cutoff = resolve_time_range(time_range)
    scan_count = max(limit, 1000) if cutoff is not None or time_range == "all" else limit
    entries = r.xrevrange(settings.REDIS_DLQ_STREAM, max="+", min="-", count=scan_count)
    results = []
    for entry_id, fields in entries:
        item = dict(fields)
        item["dlq_id"] = str(entry_id)
        if cutoff is not None:
            ts = parse_iso_utc(item.get("received_at") or item.get("failed_at"))
            if ts is None or ts < cutoff:
                continue
        results.append(item)
        if len(results) >= limit:
            break
    return results


def reprocess_dlq_message(dlq_entry_id: str, client: Optional[redis.Redis] = None) -> Optional[dict[str, str]]:
    """
    Safely re-enqueue a dead-letter message back onto the main stream and delete it from DLQ
    only after the main stream XADD succeeds.
    """
    r = client or get_redis_client()
    entries = r.xrange(settings.REDIS_DLQ_STREAM, min=dlq_entry_id, max=dlq_entry_id, count=1)
    if not entries:
        return None

    _entry_id, fields = entries[0]
    message_id = fields.get("message_id") or str(uuid.uuid4())
    extra_meta = None
    if fields.get("metadata"):
        try:
            extra_meta = json.loads(fields["metadata"])
        except Exception:
            extra_meta = None
    if extra_meta is None:
        extra_meta = {}
    extra_meta["reprocessed_from_dlq"] = dlq_entry_id

    new_stream_id, msg_id = enqueue_mqtt_message(
        topic=fields.get("topic", ""),
        raw_payload=fields.get("raw_payload", ""),
        qos=int(fields.get("qos", 0) or 0),
        payload_encoding=fields.get("payload_encoding", "utf-8"),
        message_id=message_id,
        received_at=fields.get("received_at") or None,
        camera_id=fields.get("camera_id"),
        bus_id=fields.get("bus_id"),
        retry_count=0,
        extra_metadata=extra_meta,
        client=r,
    )
    clear_retry_state(msg_id, client=r)
    r.xdel(settings.REDIS_DLQ_STREAM, dlq_entry_id)
    logger.info(
        "REPROCESSED DLQ MESSAGE | dlq_id=%s | new_stream_id=%s | message_id=%s",
        dlq_entry_id,
        new_stream_id,
        msg_id,
    )
    return {"dlq_id": dlq_entry_id, "stream_id": new_stream_id, "message_id": msg_id}


def record_worker_heartbeat(
    consumer_name: Optional[str] = None,
    status: str = "running",
    last_message_id: Optional[str] = None,
    client: Optional[redis.Redis] = None,
) -> None:
    """Store lightweight worker liveness info in Redis with a short TTL."""
    try:
        r = client or get_redis_client()
        consumer = consumer_name or settings.REDIS_CONSUMER_NAME
        key = f"{WORKER_HEARTBEAT_PREFIX}{consumer}"
        mapping = {
            "consumer": consumer,
            "status": status,
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }
        if last_message_id:
            mapping["last_message_id"] = last_message_id
        r.hset(key, mapping=mapping)
        r.expire(key, 60)
    except Exception:
        logger.debug("Unable to update worker heartbeat", exc_info=True)


def set_worker_paused(paused: bool, client: Optional[redis.Redis] = None) -> bool:
    """Persist worker pause/resume state in Redis."""
    r = client or get_redis_client()
    r.set(WORKER_PAUSED_KEY, "1" if paused else "0")
    return paused


def is_worker_paused(client: Optional[redis.Redis] = None) -> bool:
    """Check whether queue worker processing is currently paused."""
    try:
        r = client or get_redis_client()
        return r.get(WORKER_PAUSED_KEY) == "1"
    except Exception:
        return False


def record_queue_audit(
    *,
    operator_id: int,
    operator_username: str,
    action: str,
    target: str,
    outcome: str,
    details: str = "",
    client: Optional[redis.Redis] = None,
) -> dict[str, Any]:
    """Record operator queue actions in a bounded Redis audit log."""
    entry = {
        "audit_id": str(uuid.uuid4()),
        "operator_id": operator_id,
        "operator_username": operator_username,
        "action": action,
        "target": target,
        "outcome": outcome,
        "details": sanitize_error_message(details)[:300],
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }
    try:
        r = client or get_redis_client()
        r.lpush(QUEUE_AUDIT_LIST_KEY, json.dumps(entry))
        r.ltrim(QUEUE_AUDIT_LIST_KEY, 0, 499)
    except Exception:
        logger.debug("Unable to store queue audit record", exc_info=True)
    return entry


def list_queue_audit(
    limit: int = 50,
    time_range: Optional[str] = None,
    client: Optional[redis.Redis] = None,
) -> list[dict[str, Any]]:
    """Return queue operator audit log entries filtered by optional time_range."""
    r = client or get_redis_client()
    cutoff = resolve_time_range(time_range)
    fetch_end = 499 if cutoff is not None or time_range == "all" else max(0, limit - 1)
    try:
        raw_items = r.lrange(QUEUE_AUDIT_LIST_KEY, 0, fetch_end)
    except (RedisError, AttributeError):
        return []
    results = []
    for raw in raw_items:
        try:
            entry = json.loads(raw)
        except Exception:
            continue
        if cutoff is not None:
            ts = parse_iso_utc(entry.get("timestamp"))
            if ts is None or ts < cutoff:
                continue
        results.append(entry)
        if len(results) >= limit:
            break
    return results


def get_thresholds(client: Optional[redis.Redis] = None) -> dict[str, int]:
    """Return configurable queue warning/critical thresholds (falling back to settings)."""
    warn_th = settings.QUEUE_WARNING_THRESHOLD
    crit_th = settings.QUEUE_CRITICAL_THRESHOLD
    try:
        r = client or get_redis_client()
        raw = r.hgetall(THRESHOLDS_HASH_KEY) or {}
        if raw.get("warning") is not None:
            warn_th = int(raw["warning"])
        if raw.get("critical") is not None:
            crit_th = int(raw["critical"])
    except Exception:
        pass
    return {"warning": warn_th, "critical": crit_th}


def set_thresholds(warning: int, critical: int, client: Optional[redis.Redis] = None) -> dict[str, int]:
    """Persist updated queue alert thresholds in Redis."""
    r = client or get_redis_client()
    r.hset(THRESHOLDS_HASH_KEY, mapping={"warning": str(warning), "critical": str(critical)})
    return {"warning": warning, "critical": critical}


def list_stream_messages(
    *,
    source: str = "all",
    search: str = "",
    time_range: Optional[str] = None,
    page: int = 1,
    limit: int = 25,
    client: Optional[redis.Redis] = None,
) -> dict[str, Any]:
    """
    Server-side filtered & paginated inspection of Redis stream and DLQ entries.
    Active pending messages are NEVER excluded by time_range filters.
    """
    r = client or get_redis_client()
    items: list[dict[str, Any]] = []
    pending_ids: set[str] = set()
    cutoff = resolve_time_range(time_range)
    scan_count = 5000 if time_range == "all" else 1000

    try:
        pend = r.xpending_range(settings.REDIS_STREAM_NAME, settings.REDIS_CONSUMER_GROUP, min="-", max="+", count=500)
        pending_ids = {str(p.get("message_id")) for p in pend if isinstance(p, dict)}
    except Exception:
        pass

    if source in ("all", "dlq"):
        for entry_id, fields in r.xrevrange(settings.REDIS_DLQ_STREAM, max="+", min="-", count=scan_count):
            ts_str = fields.get("received_at") or fields.get("failed_at")
            if cutoff is not None:
                ts = parse_iso_utc(ts_str)
                if ts is None or ts < cutoff:
                    continue
            items.append({
                "stream_id": str(entry_id),
                "source": "dlq",
                "status": "dlq",
                "message_id": fields.get("message_id", str(entry_id)),
                "topic": fields.get("topic", ""),
                "raw_payload": fields.get("raw_payload", ""),
                "bus_id": fields.get("bus_id"),
                "camera_id": fields.get("camera_id"),
                "qos": int(fields.get("qos", 0) or 0),
                "retry_count": int(fields.get("retry_count", 0) or 0),
                "failure_reason": fields.get("last_error", ""),
                "received_at": ts_str,
            })

    if source in ("all", "stream", "pending"):
        for entry_id, fields in r.xrevrange(settings.REDIS_STREAM_NAME, max="+", min="-", count=scan_count):
            eid = str(entry_id)
            is_pend = eid in pending_ids
            if source == "pending" and not is_pend:
                continue
            ts_str = fields.get("received_at")
            # Never hide currently pending messages behind a historical time filter.
            if cutoff is not None and not is_pend:
                ts = parse_iso_utc(ts_str)
                if ts is None or ts < cutoff:
                    continue
            items.append({
                "stream_id": eid,
                "source": "stream",
                "status": "pending" if is_pend else "queued_or_acked",
                "message_id": fields.get("message_id", eid),
                "topic": fields.get("topic", ""),
                "raw_payload": fields.get("raw_payload", ""),
                "bus_id": fields.get("bus_id"),
                "camera_id": fields.get("camera_id"),
                "qos": int(fields.get("qos", 0) or 0),
                "retry_count": int(fields.get("retry_count", 0) or 0),
                "failure_reason": "",
                "received_at": ts_str,
            })

    q = (search or "").strip().lower()
    if q:
        items = [
            it
            for it in items
            if q in f"{it['message_id']} {it['topic']} {it['raw_payload']} {it['bus_id'] or ''} {it['camera_id'] or ''} {it['failure_reason']}".lower()
        ]

    total = len(items)
    start = (page - 1) * limit
    end = start + limit
    return {
        "total": total,
        "page": page,
        "limit": limit,
        "time_range": time_range or "all",
        "items": items[start:end],
    }


def get_worker_heartbeat(
    consumer_name: Optional[str] = None,
    client: Optional[redis.Redis] = None,
) -> dict[str, Any]:
    consumer = consumer_name or settings.REDIS_CONSUMER_NAME
    try:
        r = client or get_redis_client()
        paused = is_worker_paused(client=r)
        data = r.hgetall(f"{WORKER_HEARTBEAT_PREFIX}{consumer}") or {}
        if not data:
            return {"consumer": consumer, "status": "paused" if paused else "unknown", "alive": False, "paused": paused}
        return {**data, "alive": True, "paused": paused}
    except Exception:
        return {"consumer": consumer, "status": "unknown", "alive": False, "paused": False}


def get_queue_status(client: Optional[redis.Redis] = None) -> dict[str, Any]:
    """Collect stream, consumer group, DLQ, pending count, worker heartbeat, and counters."""
    r = client or get_redis_client()
    health = check_redis_health(client=r)
    status_payload: dict[str, Any] = {
        "redis": health,
        "stream_name": settings.REDIS_STREAM_NAME,
        "consumer_group": settings.REDIS_CONSUMER_GROUP,
        "dlq_stream": settings.REDIS_DLQ_STREAM,
        "active_queue_count": 0,
        "unread_count": 0,
        "stream_length": 0,
        "pending_count": 0,
        "oldest_pending_age_ms": 0,
        "avg_processing_ms": 0,
        "dlq_length": 0,
        "consumers": [],
        "worker": get_worker_heartbeat(client=r),
        "metrics": get_metrics(client=r),
    }

    if not health.get("connected"):
        return status_payload

    try:
        status_payload["stream_length"] = int(r.xlen(settings.REDIS_STREAM_NAME))
    except RedisError:
        pass

    try:
        status_payload["dlq_length"] = int(r.xlen(settings.REDIS_DLQ_STREAM))
    except RedisError:
        pass

    try:
        pending_info = r.xpending(settings.REDIS_STREAM_NAME, settings.REDIS_CONSUMER_GROUP)
        if isinstance(pending_info, dict):
            status_payload["pending_count"] = int(pending_info.get("pending", 0))
        elif isinstance(pending_info, (list, tuple)) and pending_info:
            status_payload["pending_count"] = int(pending_info[0])
    except RedisError:
        pass

    try:
        oldest = r.xpending_range(settings.REDIS_STREAM_NAME, settings.REDIS_CONSUMER_GROUP, min="-", max="+", count=1)
        if oldest and isinstance(oldest[0], dict):
            status_payload["oldest_pending_age_ms"] = int(oldest[0].get("time_since_delivered", 0) or 0)
    except (RedisError, AttributeError):
        pass

    processed_cnt = status_payload["metrics"].get("messages_processed", 0)
    total_proc_ms = status_payload["metrics"].get("total_processing_ms", 0)
    if processed_cnt > 0 and total_proc_ms > 0:
        status_payload["avg_processing_ms"] = round(total_proc_ms / processed_cnt, 2)

    unread_count: Optional[int] = None
    try:
        groups = r.xinfo_groups(settings.REDIS_STREAM_NAME)
        for grp in groups:
            if grp.get("name") == settings.REDIS_CONSUMER_GROUP:
                lag = grp.get("lag")
                if lag is not None:
                    unread_count = max(0, int(lag))
                elif grp.get("last-delivered-id") == "0-0":
                    unread_count = status_payload["stream_length"]
                break
    except (RedisError, AttributeError):
        pass

    if unread_count is None:
        handled = (
            status_payload["metrics"].get("messages_processed", 0)
            + status_payload["metrics"].get("dlq_messages", 0)
            + status_payload["pending_count"]
        )
        unread_count = max(0, status_payload["stream_length"] - handled)

    status_payload["unread_count"] = unread_count
    status_payload["active_queue_count"] = unread_count + status_payload["pending_count"]

    active_depth = status_payload["active_queue_count"]
    thresholds = get_thresholds(client=r)
    warn_th = thresholds["warning"]
    crit_th = thresholds["critical"]
    if active_depth >= crit_th:
        alert_level = "critical"
        logger.critical(
            "QUEUE CRITICAL THRESHOLD EXCEEDED | active_queue_count=%s | threshold=%s",
            active_depth,
            crit_th,
        )
    elif active_depth >= warn_th:
        alert_level = "warning"
        logger.warning(
            "QUEUE WARNING THRESHOLD EXCEEDED | active_queue_count=%s | threshold=%s",
            active_depth,
            warn_th,
        )
    else:
        alert_level = "normal"

    status_payload["alert_level"] = alert_level
    status_payload["thresholds"] = {"warning": warn_th, "critical": crit_th}

    try:
        consumers = r.xinfo_consumers(settings.REDIS_STREAM_NAME, settings.REDIS_CONSUMER_GROUP)
        status_payload["consumers"] = [
            {
                "name": c.get("name"),
                "pending": int(c.get("pending", 0)),
                "idle_ms": int(c.get("idle", 0)),
            }
            for c in consumers
        ]
    except RedisError:
        pass

    return status_payload
