from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from redis.exceptions import RedisError
from sqlalchemy.orm import Session

from app.dependencies import get_current_admin, get_current_super_admin, get_db
from app.models.user import User
from app.services import alert_service, event_bus, monitoring_service, mqtt_client, redis_queue

router = APIRouter()


class ThresholdUpdateRequest(BaseModel):
    warning: int = Field(ge=1, le=1_000_000)
    critical: int = Field(ge=2, le=2_000_000)


@router.get("/system")
def get_system_monitoring(
    force: bool = False,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    """Return complete production health, SSL certificate expiry, host, Docker, and service metrics."""
    return monitoring_service.collect_system_monitoring(db, force_refresh=force)


@router.get("/devices")
def get_observed_mqtt_devices(
    current_user: User = Depends(get_current_admin),
):
    """Return real per-bus device status, heartbeat, telemetry, camera, and error records from MQTT."""
    devices = mqtt_client.get_device_registry()
    return {"count": len(devices), "devices": devices}


@router.get("/alerts")
def get_monitoring_alerts(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    """Return active alerts derived from live backend state and alert history."""
    return alert_service.evaluate_alerts(db)


@router.post("/alerts/{alert_id}/acknowledge")
def acknowledge_monitoring_alert(
    alert_id: str,
    current_user: User = Depends(get_current_admin),
):
    """Acknowledge an active operational alert with auditable operator attribution."""
    try:
        ack = alert_service.acknowledge_alert(
            alert_id,
            operator_id=current_user.id,
            operator_username=current_user.username,
        )
        return {"message": f"Alert '{alert_id}' acknowledged", **ack}
    except RedisError:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Redis is currently unavailable",
        )


@router.get("/thresholds")
def get_monitoring_thresholds(
    current_user: User = Depends(get_current_admin),
):
    return redis_queue.get_thresholds()


@router.put("/thresholds")
def update_monitoring_thresholds(
    body: ThresholdUpdateRequest,
    current_user: User = Depends(get_current_super_admin),
):
    """Update configurable queue warning and critical thresholds (Super Admin only)."""
    if body.critical <= body.warning:
        raise HTTPException(
            status_code=422,
            detail="Critical threshold must be greater than warning threshold",
        )
    try:
        updated = redis_queue.set_thresholds(body.warning, body.critical)
        redis_queue.record_queue_audit(
            operator_id=current_user.id,
            operator_username=current_user.username,
            action="update_thresholds",
            target="queue_thresholds",
            outcome="updated",
            details=f"warning={body.warning}, critical={body.critical}",
        )
        event_bus.publish_event("queue.updated", redis_queue.get_queue_status())
        return {"message": "Queue thresholds updated", **updated}
    except RedisError:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Redis is currently unavailable",
        )
