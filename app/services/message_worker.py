import argparse
import logging
import signal
import sys
import time
from datetime import datetime, timezone
from threading import Event
from typing import Any, Callable, Optional

from redis.exceptions import RedisError

from app.core.config import settings
from app.core.logging_config import setup_logging
from app.db.database import SessionLocal
from app.services import event_bus, passenger_processor, redis_queue, test_camera_queue, test_camera_service
from app.services.passenger_processor import TemporaryProcessingError

logger = logging.getLogger(__name__)


def _interruptible_sleep(seconds: float, stop_event: Optional[Event] = None) -> None:
    if seconds <= 0:
        return
    if stop_event is not None:
        stop_event.wait(timeout=seconds)
    else:
        time.sleep(seconds)


def process_stream_entry(
    entry_id: str,
    fields: dict[str, str],
    *,
    client=None,
    session_factory: Callable[[], Any] = SessionLocal,
    sleep_fn: Optional[Callable[[float], None]] = None,
    stop_event: Optional[Event] = None,
    wait_before_retry: bool = True,
) -> str:
    """
    Process a single Redis Stream entry sequentially using an isolated SQLAlchemy session.
    Returns one of: 'stored', 'duplicate_skipped', 'rejected', 'invalid_format',
    'retry_scheduled', 'dlq'.
    """
    message_id = fields.get("message_id") or entry_id
    topic = fields.get("topic", "")
    raw_payload = fields.get("raw_payload", "")
    payload_encoding = fields.get("payload_encoding", "utf-8")

    logger.info(
        "WORKER PICKED MESSAGE | message_id=%s | stream_id=%s | topic=%s",
        message_id,
        entry_id,
        topic or "unknown",
    )

    sleeper = sleep_fn or (lambda sec: _interruptible_sleep(sec, stop_event=stop_event))

    # Respect any remaining backoff delay if recovering a previously failed pending message.
    retry_state = redis_queue.get_retry_state(message_id, client=client)
    remaining_wait = retry_state["next_retry_at"] - time.time()
    if wait_before_retry and remaining_wait > 0:
        sleeper(min(remaining_wait, float(settings.MESSAGE_RETRY_MAX_DELAY)))
        if stop_event is not None and stop_event.is_set():
            return "stopped"

    db = session_factory()
    t_proc_start = time.perf_counter()
    event_bus.publish_event(
        "message.processing",
        {"message_id": message_id, "stream_id": entry_id, "topic": topic},
        client=client,
    )
    try:
        result = passenger_processor.process_queued_passenger_message(
            db,
            raw_payload=raw_payload,
            message_id=message_id,
            payload_encoding=payload_encoding,
            topic=topic,
        )
        proc_ms = max(0, int((time.perf_counter() - t_proc_start) * 1000))
        redis_queue.increment_metric("messages_processed", 1, client=client)
        redis_queue.increment_metric("total_processing_ms", proc_ms, client=client)
        redis_queue.set_metric("last_processed_epoch_ms", int(time.time() * 1000), client=client)
        received_at = fields.get("received_at")
        if received_at:
            try:
                dt = datetime.fromisoformat(received_at)
                e2e_ms = max(0, int((datetime.now(timezone.utc) - dt).total_seconds() * 1000))
                redis_queue.set_metric("last_e2e_ms", e2e_ms, client=client)
            except Exception:
                pass
        redis_queue.ack_message(entry_id, message_id=message_id, client=client)
        # Emit dedicated event strictly AFTER successful PostgreSQL commit.
        if result.outcome in ("stored", "rejected") and result.record is not None:
            event_bus.publish_event(
                "passenger.validation.created",
                {
                    "message_id": message_id,
                    "outcome": result.outcome,
                    "topic": topic,
                    "duration_ms": proc_ms,
                    "record": result.record,
                },
                client=client,
            )
        ev_name = "message.processed" if result.outcome in ("stored", "duplicate_skipped") else "message.failed"
        event_bus.publish_event(
            ev_name,
            {"message_id": message_id, "outcome": result.outcome, "topic": topic, "duration_ms": proc_ms},
            client=client,
        )
        event_bus.publish_event(
            "queue.updated",
            {"trigger": ev_name, "message_id": message_id},
            client=client,
        )
        return result.outcome
    except TemporaryProcessingError as exc:
        safe_err = redis_queue.sanitize_error_message(str(exc))
        logger.error(
            "MESSAGE PROCESSING FAILED (temporary) | message_id=%s | stream_id=%s | error=%s",
            message_id,
            entry_id,
            safe_err,
        )
        retry_count, delay = redis_queue.record_retry_failure(
            message_id,
            safe_err,
            client=client,
        )
        if retry_count > settings.MESSAGE_MAX_RETRIES:
            redis_queue.move_to_dlq(
                entry_id,
                fields,
                safe_err,
                retry_count,
                client=client,
            )
            event_bus.publish_event(
                "message.dlq",
                {"message_id": message_id, "topic": topic, "retry_count": retry_count, "reason": safe_err},
                client=client,
            )
            event_bus.publish_event("queue.updated", {"trigger": "message.dlq", "message_id": message_id}, client=client)
            return "dlq"

        logger.warning(
            "Scheduling retry %s/%s in %.1fs | message_id=%s",
            retry_count,
            settings.MESSAGE_MAX_RETRIES,
            delay,
            message_id,
        )
        event_bus.publish_event(
            "message.retrying",
            {"message_id": message_id, "retry_count": retry_count, "delay_seconds": delay},
            client=client,
        )
        if wait_before_retry:
            sleeper(delay)
        return "retry_scheduled"
    except Exception as exc:
        # Unexpected programming/data error should not loop forever; treat as non-transient
        # after logging and move to DLQ so one poison message does not stall the queue.
        logger.exception(
            "MESSAGE PROCESSING FAILED (unexpected) | message_id=%s | stream_id=%s",
            message_id,
            entry_id,
        )
        retry_count = retry_state["retry_count"] + 1
        safe_err = redis_queue.sanitize_error_message(f"{type(exc).__name__}: {exc}")
        redis_queue.move_to_dlq(
            entry_id,
            fields,
            safe_err,
            retry_count,
            client=client,
        )
        event_bus.publish_event(
            "message.dlq",
            {"message_id": message_id, "topic": topic, "retry_count": retry_count, "reason": safe_err},
            client=client,
        )
        event_bus.publish_event("queue.updated", {"trigger": "message.dlq", "message_id": message_id}, client=client)
        return "dlq"
    finally:
        db.close()


def process_test_camera_entry(
    entry_id: str,
    fields: dict[str, str],
    *,
    client=None,
    session_factory: Callable[[], Any] = SessionLocal,
) -> str:
    """
    Process a single Test Camera job from the isolated `test_camera:jobs` Redis stream.
    Handles retries with backoff and dead-letter queueing without touching `camera:messages`.
    """
    job_id = fields.get("job_id") or entry_id
    session_id = fields.get("session_id") or ""
    frame_key = fields.get("frame_key") or ""
    db = session_factory()
    try:
        res = test_camera_service.process_queued_test_camera_job(
            db,
            fields,
            redis_client=client,
        )
        test_camera_queue.ack_test_camera_job(entry_id, job_id, frame_key, client=client)
        return res.get("outcome", "processed")
    except Exception as exc:
        db.rollback()
        safe_err = redis_queue.sanitize_error_message(f"{type(exc).__name__}: {exc}")
        retry_count, _delay = test_camera_queue.record_test_camera_retry(job_id, safe_err, client=client)
        if retry_count >= test_camera_queue.TEST_CAMERA_MAX_RETRIES:
            test_camera_queue.move_test_camera_job_to_dlq(entry_id, fields, safe_err, retry_count, client=client)
            test_camera_service.emit_test_camera_event(
                session_id=session_id,
                channel="errors",
                event_type="dlq",
                payload={
                    "session_id": session_id,
                    "job_id": job_id,
                    "event_type": "dlq",
                    "retry_count": retry_count,
                    "error": safe_err,
                },
                redis_client=client,
                direct_mqtt=False,
            )
            return "dlq"
        test_camera_service.emit_test_camera_event(
            session_id=session_id,
            channel="errors",
            event_type="retry",
            payload={
                "session_id": session_id,
                "job_id": job_id,
                "event_type": "retry",
                "retry_count": retry_count,
                "error": safe_err,
            },
            redis_client=client,
            direct_mqtt=False,
        )
        return "retry_scheduled"
    finally:
        db.close()


def run_worker_iteration(
    *,
    consumer_name: Optional[str] = None,
    batch_size: Optional[int] = None,
    block_ms: Optional[int] = None,
    client=None,
    session_factory: Callable[[], Any] = SessionLocal,
    sleep_fn: Optional[Callable[[float], None]] = None,
    stop_event: Optional[Event] = None,
    wait_before_retry: bool = True,
) -> list[str]:
    """
    Execute one sequential worker polling cycle:
    1. Recover own pending messages (id='0') first.
    2. Reclaim stale pending messages from dead consumers via XAUTOCLAIM.
    3. Read new messages (id='>') from the stream.
    """
    consumer = consumer_name or settings.REDIS_CONSUMER_NAME
    count = batch_size if batch_size is not None else settings.REDIS_BATCH_SIZE
    block = block_ms if block_ms is not None else settings.REDIS_BLOCK_MS

    redis_queue.record_worker_heartbeat(consumer_name=consumer, status="running", client=client)

    entries = redis_queue.read_own_pending_messages(
        consumer_name=consumer,
        count=count,
        client=client,
    )
    if not entries:
        entries = redis_queue.claim_stale_pending_messages(
            consumer_name=consumer,
            count=count,
            client=client,
        )
    if not entries:
        entries = redis_queue.read_new_messages(
            consumer_name=consumer,
            count=count,
            block_ms=block,
            client=client,
        )

    outcomes: list[str] = []
    for entry_id, fields in entries:
        if stop_event is not None and stop_event.is_set():
            break
        outcome = process_stream_entry(
            entry_id,
            fields,
            client=client,
            session_factory=session_factory,
            sleep_fn=sleep_fn,
            stop_event=stop_event,
            wait_before_retry=wait_before_retry,
        )
        outcomes.append(outcome)
        redis_queue.record_worker_heartbeat(
            consumer_name=consumer,
            status="running",
            last_message_id=fields.get("message_id") or entry_id,
            client=client,
        )

    # Also drain isolated Test Camera jobs without blocking passenger-validation processing.
    try:
        tc_entries = test_camera_queue.read_test_camera_jobs(
            consumer_name=consumer,
            count=count,
            client=client,
        )
        for tc_entry_id, tc_fields in tc_entries:
            if stop_event is not None and stop_event.is_set():
                break
            process_test_camera_entry(
                tc_entry_id,
                tc_fields,
                client=client,
                session_factory=session_factory,
            )
    except Exception:
        logger.debug("Test camera queue poll skipped", exc_info=True)

    return outcomes


def run_worker_forever(stop_event: Optional[Event] = None) -> None:
    """Main worker loop with resilient Redis reconnection and graceful shutdown."""
    setup_logging()
    shutdown_event = stop_event or Event()

    def _handle_signal(signum, _frame):
        logger.info("Worker received shutdown signal (%s); finishing current message...", signum)
        shutdown_event.set()

    try:
        signal.signal(signal.SIGTERM, _handle_signal)
        signal.signal(signal.SIGINT, _handle_signal)
    except ValueError:
        # Ignore signal registration errors when called from a non-main thread in tests
        pass

    logger.info(
        "Starting Redis passenger message worker (consumer=%s, stream=%s, group=%s, batch_size=%s)",
        settings.REDIS_CONSUMER_NAME,
        settings.REDIS_STREAM_NAME,
        settings.REDIS_CONSUMER_GROUP,
        settings.REDIS_BATCH_SIZE,
    )

    group_ready = False
    while not shutdown_event.is_set():
        try:
            if not group_ready:
                redis_queue.ensure_consumer_group()
                group_ready = True

            if redis_queue.is_worker_paused():
                redis_queue.record_worker_heartbeat(status="paused")
                _interruptible_sleep(1.0, stop_event=shutdown_event)
                continue

            run_worker_iteration(stop_event=shutdown_event)
        except RedisError as exc:
            group_ready = False
            logger.error("Worker lost Redis connection (%s); retrying in 3s", type(exc).__name__)
            _interruptible_sleep(3.0, stop_event=shutdown_event)
        except Exception:
            logger.exception("Unexpected error in worker loop; continuing after 3s")
            _interruptible_sleep(3.0, stop_event=shutdown_event)

    redis_queue.record_worker_heartbeat(status="stopped")
    redis_queue.close_redis_client()
    logger.info("Redis passenger message worker stopped cleanly")


def check_worker_health() -> int:
    """Return 0 if Redis is reachable and worker heartbeat is alive, else 1."""
    health = redis_queue.check_redis_health()
    if not health.get("connected"):
        return 1
    hb = redis_queue.get_worker_heartbeat()
    return 0 if hb.get("alive") else 1


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Redis Stream passenger message worker")
    parser.add_argument(
        "--healthcheck",
        action="store_true",
        help="Check Redis connectivity and worker heartbeat, then exit",
    )
    args = parser.parse_args()
    if args.healthcheck:
        sys.exit(check_worker_health())
    run_worker_forever()
