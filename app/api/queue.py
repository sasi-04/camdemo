from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from redis.exceptions import RedisError

from app.dependencies import get_current_admin, get_current_super_admin
from app.models.user import User
from app.services import event_bus, mqtt_client, redis_queue
from app.services.time_filter import TimeRangeValue

router = APIRouter()


@router.get("/status")
def get_queue_status(
    current_user: User = Depends(get_current_admin),
):
    """Return Redis queue health, stream lengths, pending counts, worker status, and counters."""
    try:
        status_data = redis_queue.get_queue_status()
    except RedisError:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Redis queue is currently unavailable",
        )
    status_data["mqtt"] = mqtt_client.get_mqtt_status()
    return status_data


@router.get("/messages")
def list_queue_messages(
    source: str = Query(default="all", pattern="^(all|stream|dlq|pending)$"),
    search: str = Query(default="", max_length=120),
    time_range: Optional[TimeRangeValue] = Query(default=None),
    page: int = Query(default=1, ge=1),
    limit: int = Query(default=25, ge=1, le=100),
    current_user: User = Depends(get_current_admin),
):
    """Server-side filtered and paginated inspection of Redis stream and DLQ entries.
    Active pending messages are never hidden by historical time_range filters.
    """
    try:
        return redis_queue.list_stream_messages(
            source=source,
            search=search,
            time_range=time_range,
            page=page,
            limit=limit,
        )
    except RedisError:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Redis queue is currently unavailable",
        )


@router.get("/dlq")
def get_dlq_messages(
    limit: int = Query(default=50, ge=1, le=500),
    time_range: Optional[TimeRangeValue] = Query(default=None),
    current_user: User = Depends(get_current_admin),
):
    """Inspect dead-letter queue entries without modifying them."""
    try:
        messages = redis_queue.list_dlq_messages(limit=limit, time_range=time_range)
        return {
            "dlq_stream": redis_queue.settings.REDIS_DLQ_STREAM,
            "time_range": time_range or "all",
            "count": len(messages),
            "messages": messages,
        }
    except RedisError:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Redis queue is currently unavailable",
        )


@router.post("/dlq/{entry_id}/reprocess")
def reprocess_dlq_entry(
    entry_id: str,
    current_user: User = Depends(get_current_admin),
):
    """Safely move a dead-letter entry back onto the main processing stream with audit logging."""
    try:
        result = redis_queue.reprocess_dlq_message(entry_id)
    except RedisError:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Redis queue is currently unavailable",
        )

    if result is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Dead-letter entry '{entry_id}' not found",
        )

    redis_queue.record_queue_audit(
        operator_id=current_user.id,
        operator_username=current_user.username,
        action="reprocess_dlq",
        target=entry_id,
        outcome="requeued",
        details=f"new_stream_id={result.get('stream_id')}",
    )
    event_bus.publish_event(
        "queue.updated",
        {"trigger": "dlq.reprocess", "dlq_id": entry_id, "message_id": result.get("message_id")},
    )
    return result


@router.post("/worker/pause")
def pause_worker_processing(
    current_user: User = Depends(get_current_super_admin),
):
    """Pause background worker consumption (incoming MQTT messages remain safely buffered in Redis)."""
    try:
        redis_queue.set_worker_paused(True)
        audit = redis_queue.record_queue_audit(
            operator_id=current_user.id,
            operator_username=current_user.username,
            action="pause_worker",
            target=redis_queue.settings.REDIS_CONSUMER_NAME,
            outcome="paused",
        )
        event_bus.publish_event(
            "worker.status",
            {"consumer": redis_queue.settings.REDIS_CONSUMER_NAME, "paused": True, "status": "paused"},
        )
        return {"message": "Background worker processing paused", "paused": True, "audit": audit}
    except RedisError:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Redis queue is currently unavailable",
        )


@router.post("/worker/resume")
def resume_worker_processing(
    current_user: User = Depends(get_current_super_admin),
):
    """Resume background worker consumption of queued Redis messages."""
    try:
        redis_queue.set_worker_paused(False)
        audit = redis_queue.record_queue_audit(
            operator_id=current_user.id,
            operator_username=current_user.username,
            action="resume_worker",
            target=redis_queue.settings.REDIS_CONSUMER_NAME,
            outcome="running",
        )
        event_bus.publish_event(
            "worker.status",
            {"consumer": redis_queue.settings.REDIS_CONSUMER_NAME, "paused": False, "status": "running"},
        )
        return {"message": "Background worker processing resumed", "paused": False, "audit": audit}
    except RedisError:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Redis queue is currently unavailable",
        )


@router.get("/audit")
def get_queue_audit_log(
    limit: int = Query(default=50, ge=1, le=500),
    time_range: Optional[TimeRangeValue] = Query(default=None),
    current_user: User = Depends(get_current_admin),
):
    """Return auditable operator queue and alert actions."""
    try:
        entries = redis_queue.list_queue_audit(limit=limit, time_range=time_range)
        return {
            "time_range": time_range or "all",
            "count": len(entries),
            "entries": entries,
        }
    except RedisError:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Redis queue is currently unavailable",
        )
