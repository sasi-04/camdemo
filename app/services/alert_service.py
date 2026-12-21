import json
import logging
from datetime import datetime, timezone
from typing import Any

from sqlalchemy.orm import Session

from app.models.camera import Camera
from app.services import event_bus, mqtt_client, redis_queue

logger = logging.getLogger(__name__)

ALERTS_ACK_HASH_KEY = "camera:alerts:acknowledged"
ALERTS_HISTORY_LIST_KEY = "camera:alerts:history"


def _read_acknowledged() -> dict[str, dict[str, Any]]:
    try:
        r = redis_queue.get_redis_client()
        raw = r.hgetall(ALERTS_ACK_HASH_KEY) or {}
        out: dict[str, dict[str, Any]] = {}
        for k, v in raw.items():
            try:
                out[k] = json.loads(v)
            except Exception:
                pass
        return out
    except Exception:
        return {}


def evaluate_alerts(db: Session) -> dict[str, Any]:
    """Derive active operational alerts from live backend state and attach acknowledgement info."""
    now_iso = datetime.now(timezone.utc).isoformat()
    queue_status = redis_queue.get_queue_status()
    mqtt_status = mqtt_client.get_mqtt_status()
    acks = _read_acknowledged()

    raw_alerts: list[dict[str, Any]] = []

    if not queue_status.get("redis", {}).get("connected"):
        raw_alerts.append({
            "alert_id": "redis-disconnected",
            "severity": "critical",
            "title": "Redis queue disconnected",
            "description": "Redis stream buffer is unavailable. Incoming MQTT messages cannot be queued.",
            "source": "Redis",
            "timestamp": now_iso,
        })

    if not mqtt_status.get("connected"):
        raw_alerts.append({
            "alert_id": "mqtt-disconnected",
            "severity": "critical",
            "title": "EMQX MQTT subscriber disconnected",
            "description": f"Broker {mqtt_status.get('broker_host')}:{mqtt_status.get('broker_port')} is disconnected.",
            "source": "EMQX / MQTT",
            "timestamp": now_iso,
        })

    worker = queue_status.get("worker", {})
    if worker.get("paused"):
        raw_alerts.append({
            "alert_id": "worker-paused",
            "severity": "warning",
            "title": "Background worker paused",
            "description": "Queue processing is paused by an operator.",
            "source": "Worker",
            "timestamp": worker.get("updated_at") or now_iso,
        })
    elif queue_status.get("redis", {}).get("connected") and not worker.get("alive"):
        raw_alerts.append({
            "alert_id": "worker-offline",
            "severity": "critical",
            "title": "Background worker offline",
            "description": "No active Redis worker heartbeat detected.",
            "source": "Worker",
            "timestamp": worker.get("updated_at") or now_iso,
        })

    if queue_status.get("alert_level") == "critical":
        raw_alerts.append({
            "alert_id": "queue-critical-threshold",
            "severity": "critical",
            "title": "Queue backlog critical threshold exceeded",
            "description": f"{queue_status.get('active_queue_count', 0)} messages in queue (threshold: {queue_status.get('thresholds', {}).get('critical')}).",
            "source": "Redis Stream",
            "timestamp": now_iso,
        })
    elif queue_status.get("alert_level") == "warning":
        raw_alerts.append({
            "alert_id": "queue-warning-threshold",
            "severity": "warning",
            "title": "Queue backlog warning threshold exceeded",
            "description": f"{queue_status.get('active_queue_count', 0)} messages in queue (threshold: {queue_status.get('thresholds', {}).get('warning')}).",
            "source": "Redis Stream",
            "timestamp": now_iso,
        })

    dlq_len = queue_status.get("dlq_length", 0)
    if dlq_len > 0:
        raw_alerts.append({
            "alert_id": "dlq-non-empty",
            "severity": "warning",
            "title": "Dead-letter queue requires operator review",
            "description": f"{dlq_len} failed message(s) preserved in {queue_status.get('dlq_stream')}.",
            "source": "Dead-Letter Queue",
            "timestamp": now_iso,
        })

    try:
        offline_cams = (
            db.query(Camera)
            .filter(Camera.is_active.is_(True), Camera.is_online.is_(False))
            .all()
        )
        if offline_cams:
            raw_alerts.append({
                "alert_id": "cameras-offline",
                "severity": "warning",
                "title": f"{len(offline_cams)} active camera(s) marked offline",
                "description": ", ".join(c.camera_name for c in offline_cams),
                "source": "Camera Fleet",
                "timestamp": now_iso,
            })
    except Exception:
        raw_alerts.append({
            "alert_id": "postgres-unavailable",
            "severity": "critical",
            "title": "PostgreSQL database unavailable",
            "description": "Unable to query PostgreSQL camera/validation tables.",
            "source": "PostgreSQL",
            "timestamp": now_iso,
        })

    active_alerts = []
    for alert in raw_alerts:
        ack_info = acks.get(alert["alert_id"])
        active_alerts.append({
            **alert,
            "status": "acknowledged" if ack_info else "active",
            "acknowledged": bool(ack_info),
            "resolution": ack_info,
        })

    history = get_alert_history(limit=50)
    return {
        "active_count": len(active_alerts),
        "alerts": active_alerts,
        "history": history,
    }


def acknowledge_alert(alert_id: str, *, operator_id: int, operator_username: str) -> dict[str, Any]:
    ack = {
        "alert_id": alert_id,
        "acknowledged_by_id": operator_id,
        "acknowledged_by": operator_username,
        "acknowledged_at": datetime.now(timezone.utc).isoformat(),
    }
    r = redis_queue.get_redis_client()
    r.hset(ALERTS_ACK_HASH_KEY, alert_id, json.dumps(ack))
    r.lpush(ALERTS_HISTORY_LIST_KEY, json.dumps({**ack, "action": "acknowledged"}))
    r.ltrim(ALERTS_HISTORY_LIST_KEY, 0, 199)
    redis_queue.record_queue_audit(
        operator_id=operator_id,
        operator_username=operator_username,
        action="acknowledge_alert",
        target=alert_id,
        outcome="acknowledged",
        client=r,
    )
    event_bus.publish_event("alert.resolved", ack, roles=["admin", "super_admin"], client=r)
    return ack


def get_alert_history(limit: int = 50) -> list[dict[str, Any]]:
    try:
        r = redis_queue.get_redis_client()
        raw = r.lrange(ALERTS_HISTORY_LIST_KEY, 0, max(0, limit - 1))
        return [json.loads(x) for x in raw]
    except Exception:
        return []
