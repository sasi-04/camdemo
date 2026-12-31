import json
import logging
import time
import uuid
from datetime import datetime, timezone
from typing import Any, Optional

from app.services import redis_queue

logger = logging.getLogger(__name__)

EVENT_CHANNEL = "camera:events"
_publish_backoff_until: float = 0.0


def build_event(
    event: str,
    data: dict[str, Any],
    roles: Optional[list[str]] = None,
    target_user_id: Optional[int] = None,
    notify_user_ids: Optional[list[int]] = None,
) -> dict[str, Any]:
    """Build a structured WebSocket event envelope."""
    envelope: dict[str, Any] = {
        "event": event,
        "event_id": str(uuid.uuid4()),
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "data": data,
        "_roles": roles or ["admin", "super_admin"],
    }
    if target_user_id is not None:
        envelope["_target_user_id"] = int(target_user_id)
    if notify_user_ids:
        envelope["_notify_user_ids"] = sorted({int(uid) for uid in notify_user_ids if uid is not None})
    return envelope


def publish_event(
    event: str,
    data: dict[str, Any],
    roles: Optional[list[str]] = None,
    target_user_id: Optional[int] = None,
    notify_user_ids: Optional[list[int]] = None,
    client=None,
) -> bool:
    """
    Publish a real-time system event over Redis Pub/Sub so FastAPI WebSocket
    managers across worker/API processes can fan out live updates.
    Never throws on transient Redis outage.
    """
    global _publish_backoff_until
    if client is None and time.time() < _publish_backoff_until:
        return False

    envelope = build_event(
        event=event,
        data=data,
        roles=roles,
        target_user_id=target_user_id,
        notify_user_ids=notify_user_ids,
    )
    try:
        r = client or redis_queue.get_redis_client()
        r.publish(EVENT_CHANNEL, json.dumps(envelope, default=str))
        _publish_backoff_until = 0.0
        return True
    except Exception:
        if client is None:
            _publish_backoff_until = time.time() + 3.0
        logger.debug("Unable to publish WebSocket event %s via Redis Pub/Sub", event, exc_info=True)
        return False
