import base64
import logging
import ssl
import time
from datetime import datetime, timezone
from threading import Event, Lock, Thread
from typing import Any

import paho.mqtt.client as mqtt
from redis.exceptions import RedisError

from app.core.config import settings
from app.services import event_bus, passenger_processor, redis_queue

logger = logging.getLogger(__name__)

mqtt_client = None

_state_lock = Lock()
_lifecycle_lock = Lock()
_mqtt_connected = False
_mqtt_subscribed = False
_has_connected_once = False
_reconnect_count = 0
_mqtt_enqueue_failures = 0
_last_enqueue_error = ""
_last_message_received_at: str | None = None
_last_disconnect_reason = ""
_manually_disconnected = False
_needs_unacked_redelivery = False
_recovery_thread: Thread | None = None
_recovery_stop_event = Event()


def process_passenger_message(payload: str, message_id: str | None = None):
    """Backward-compatible helper delegating to passenger_processor."""
    return passenger_processor.process_passenger_message(payload, message_id=message_id)


def _is_tls_verified() -> bool:
    return bool(settings.MQTT_TLS_ENABLED and not settings.MQTT_TLS_INSECURE and (settings.MQTT_CA_CERTS or "").strip())


def get_mqtt_status() -> dict[str, Any]:
    """Return non-sensitive MQTT subscriber status for health and monitoring."""
    with _state_lock:
        client_ref = mqtt_client
        thread_obj = getattr(client_ref, "_thread", None) if client_ref is not None else None
        thread_alive = bool(thread_obj.is_alive()) if thread_obj is not None else None
        if _manually_disconnected:
            effective_connected = False
            effective_subscribed = False
            disconnect_reason = "manually_disconnected"
        else:
            effective_connected = _mqtt_connected and (thread_alive if thread_alive is not None else True)
            effective_subscribed = _mqtt_subscribed and effective_connected
            disconnect_reason = _last_disconnect_reason
        return {
            "initialized": client_ref is not None,
            "connected": effective_connected,
            "subscribed": effective_subscribed,
            "manually_disconnected": _manually_disconnected,
            "broker_host": settings.MQTT_BROKER_HOST,
            "broker_port": settings.MQTT_BROKER_PORT,
            "tls_enabled": bool(settings.MQTT_TLS_ENABLED),
            "tls_verified": _is_tls_verified(),
            "topic": settings.MQTT_TOPIC,
            "qos": settings.MQTT_QOS,
            "client_id": settings.MQTT_CLIENT_ID,
            "reconnect_count": _reconnect_count,
            "enqueue_failures": _mqtt_enqueue_failures,
            "last_enqueue_error": _last_enqueue_error,
            "last_message_received_at": _last_message_received_at,
            "unacked_redelivery_pending": _needs_unacked_redelivery,
            "last_disconnect_reason": disconnect_reason,
            "thread_alive": thread_alive,
        }


def on_connect(client, userdata, flags, reason_code, properties):
    global _mqtt_connected, _mqtt_subscribed, _has_connected_once, _reconnect_count, _last_disconnect_reason
    with _state_lock:
        is_manual_off = _manually_disconnected
    if is_manual_off:
        with _state_lock:
            _mqtt_connected = False
            _mqtt_subscribed = False
            _last_disconnect_reason = "manually_disconnected"
        logger.info("Ignoring MQTT on_connect while manually disconnected")
        try:
            client.disconnect()
        except Exception:
            pass
        return

    if reason_code == 0:
        with _state_lock:
            if _has_connected_once:
                _reconnect_count += 1
            _has_connected_once = True
            _mqtt_connected = True
            _mqtt_subscribed = False
            _last_disconnect_reason = ""
        logger.info("Connected to MQTT broker (%s:%s, tls=%s)", settings.MQTT_BROKER_HOST, settings.MQTT_BROKER_PORT, bool(settings.MQTT_TLS_ENABLED))

        topics = [t.strip() for t in settings.MQTT_TOPIC.split(",") if t.strip()]
        if len(topics) <= 1:
            client.subscribe(settings.MQTT_TOPIC, qos=settings.MQTT_QOS)
        else:
            for topic in topics:
                client.subscribe(topic, qos=settings.MQTT_QOS)

        logger.info(
            "Subscribed to MQTT topic(s): %s (qos=%s)",
            settings.MQTT_TOPIC,
            settings.MQTT_QOS,
        )
        event_bus.publish_event(
            "system.health",
            {"component": "mqtt", "connected": True, "topic": settings.MQTT_TOPIC},
            roles=["admin", "super_admin", "user"],
        )
    else:
        with _state_lock:
            _mqtt_connected = False
            _mqtt_subscribed = False
        logger.error(
            "MQTT connection failed. Reason code: %s",
            reason_code,
        )


def on_subscribe(client, userdata, mid, reason_code_list, properties):
    global _mqtt_subscribed
    granted_ok = True
    if isinstance(reason_code_list, (list, tuple)):
        granted_ok = all(not getattr(rc, "is_failure", False) and rc != 128 for rc in reason_code_list)
    with _state_lock:
        _mqtt_subscribed = granted_ok
    if granted_ok:
        logger.info("MQTT subscription acknowledged (SUBACK mid=%s, topic=%s)", mid, settings.MQTT_TOPIC)
    else:
        logger.error("MQTT subscription denied by broker ACL (mid=%s, reasons=%s)", mid, reason_code_list)


def on_disconnect(client, userdata, disconnect_flags, reason_code, properties):
    global _mqtt_connected, _mqtt_subscribed, _last_disconnect_reason
    with _state_lock:
        _mqtt_connected = False
        _mqtt_subscribed = False
        if _manually_disconnected:
            _last_disconnect_reason = "manually_disconnected"
            is_manual = True
        else:
            _last_disconnect_reason = str(reason_code)
            is_manual = False
    if is_manual:
        logger.info("MQTT client disconnected (manually_disconnected); automatic reconnect disabled")
        return
    if reason_code == 0:
        logger.info("Disconnected cleanly from MQTT broker")
    else:
        logger.warning(
            "Unexpected disconnect from MQTT broker (reason_code=%s); automatic reconnect active",
            reason_code,
        )
    event_bus.publish_event(
        "system.health",
        {"component": "mqtt", "connected": False, "reason_code": str(reason_code)},
        roles=["admin", "super_admin", "user"],
    )


def decode_mqtt_payload(raw_bytes: bytes | str | None) -> tuple[str, str]:
    """
    Safely decode an MQTT payload while preserving original content.
    Returns (payload_text, encoding_label).
    """
    if raw_bytes is None:
        return "", "utf-8"
    if isinstance(raw_bytes, str):
        return raw_bytes, "utf-8"
    try:
        return raw_bytes.decode("utf-8"), "utf-8"
    except UnicodeDecodeError:
        encoded = base64.b64encode(raw_bytes).decode("ascii")
        return encoded, "base64"


def _ack_if_manual(client, message) -> None:
    """Send MQTT QoS 1 PUBACK manually only after durable processing or explicit drop decision."""
    if client is not None and getattr(client, "_manual_ack", False) and hasattr(client, "ack"):
        qos = int(getattr(message, "qos", 0) or 0)
        mid = getattr(message, "mid", None)
        if qos > 0 and mid is not None:
            client.ack(mid, qos)


def on_message(client, userdata, message):
    """
    Receive MQTT message and enqueue immediately to Redis Streams.
    Uses Paho manual_ack so PUBACK is deferred until Redis persistence succeeds.
    Does NOT perform PostgreSQL writes inside the MQTT callback.
    """
    global _mqtt_enqueue_failures, _last_enqueue_error, _last_message_received_at, _needs_unacked_redelivery

    topic = getattr(message, "topic", "") or ""
    qos = int(getattr(message, "qos", 0) or 0)
    retained = bool(getattr(message, "retain", False))
    raw_bytes = getattr(message, "payload", b"")
    byte_len = len(raw_bytes) if raw_bytes is not None else 0

    if topic and not any(
        mqtt.topic_matches_sub(sub.strip(), topic)
        for sub in settings.MQTT_TOPIC.split(",")
        if sub.strip()
    ):
        logger.warning("MQTT MESSAGE IGNORED (unexpected topic) | topic=%s", topic)
        _ack_if_manual(client, message)
        return

    if retained and settings.MQTT_IGNORE_RETAINED:
        logger.info("MQTT RETAINED MESSAGE IGNORED BY POLICY | topic=%s", topic)
        _ack_if_manual(client, message)
        return

    if byte_len > settings.MQTT_MAX_PAYLOAD_BYTES:
        logger.warning(
            "MQTT PAYLOAD REJECTED (exceeds %s bytes limit) | topic=%s | bytes=%s",
            settings.MQTT_MAX_PAYLOAD_BYTES,
            topic,
            byte_len,
        )
        redis_queue.increment_metric("validation_rejections", 1)
        _ack_if_manual(client, message)
        return

    logger.info("MQTT MESSAGE RECEIVED | topic=%s | qos=%s | retained=%s | bytes=%s", topic, qos, retained, byte_len)

    payload_text, encoding = decode_mqtt_payload(raw_bytes)
    if encoding != "utf-8":
        logger.warning(
            "MQTT payload is not valid UTF-8; preserving as base64 in Redis | topic=%s",
            topic,
        )

    extra_meta = {"retained": True} if retained else None

    try:
        t0 = time.perf_counter()
        stream_id, msg_id = redis_queue.enqueue_mqtt_message(
            topic=topic,
            raw_payload=payload_text,
            qos=qos,
            payload_encoding=encoding,
            extra_metadata=extra_meta,
        )
        enqueue_ms = int((time.perf_counter() - t0) * 1000)
        with _state_lock:
            _last_message_received_at = datetime.now(timezone.utc).isoformat()
        redis_queue.increment_metric("messages_received", 1)
        redis_queue.set_metric("last_enqueue_ms", enqueue_ms)
        _ack_if_manual(client, message)
        event_bus.publish_event(
            "mqtt.message.received",
            {"message_id": msg_id, "stream_id": stream_id, "topic": topic, "qos": qos},
        )
        event_bus.publish_event(
            "queue.updated",
            {"trigger": "mqtt.enqueue", "message_id": msg_id},
        )
    except RedisError as exc:
        with _state_lock:
            _mqtt_enqueue_failures += 1
            _last_enqueue_error = type(exc).__name__
            _needs_unacked_redelivery = True
        logger.error(
            "REDIS UNAVAILABLE - Failed to enqueue MQTT message; QoS PUBACK withheld for broker redelivery | topic=%s | error=%s",
            topic,
            type(exc).__name__,
        )
        return
    except Exception as exc:
        with _state_lock:
            _mqtt_enqueue_failures += 1
            _last_enqueue_error = type(exc).__name__
            _needs_unacked_redelivery = True
        logger.exception("Unexpected error enqueuing MQTT message to Redis; QoS PUBACK withheld | topic=%s", topic)
        return


def _redelivery_recovery_loop():
    """
    When enqueue failed during a Redis outage, PUBACK was withheld under manual_ack=True.
    Once Redis becomes healthy again, cycle the persistent (clean_session=False) MQTT session
    via reconnect() so Mosquitto immediately redelivers unacknowledged QoS 1 messages.
    """
    global _needs_unacked_redelivery
    while not _recovery_stop_event.wait(2.0):
        with _state_lock:
            if _manually_disconnected:
                return
            pending = _needs_unacked_redelivery
            connected = _mqtt_connected
            client_ref = mqtt_client
        if not (pending and connected and client_ref is not None):
            continue
        try:
            health = redis_queue.check_redis_health()
            if health.get("connected"):
                with _state_lock:
                    if _manually_disconnected:
                        return
                    _needs_unacked_redelivery = False
                logger.info("Redis recovered with unacknowledged QoS 1 messages; triggering MQTT reconnect for broker redelivery")
                client_ref.reconnect()
        except Exception:
            logger.debug("MQTT unacked redelivery check deferred", exc_info=True)


def _stop_mqtt_locked(*, mark_manual: bool = False) -> None:
    global mqtt_client, _mqtt_connected, _mqtt_subscribed, _recovery_thread
    global _manually_disconnected, _last_disconnect_reason, _needs_unacked_redelivery

    if mark_manual:
        with _state_lock:
            _manually_disconnected = True
            _mqtt_connected = False
            _mqtt_subscribed = False
            _needs_unacked_redelivery = False
            _last_disconnect_reason = "manually_disconnected"

    _recovery_stop_event.set()
    if _recovery_thread is not None:
        _recovery_thread.join(timeout=3.0)
        _recovery_thread = None

    if mqtt_client is not None:
        client_ref = mqtt_client
        try:
            client_ref.disconnect()
            client_ref.loop_stop()
            logger.info("MQTT subscriber stopped%s", " (manually disconnected)" if mark_manual else "")
        except Exception:
            logger.exception("Error stopping MQTT subscriber")
        finally:
            mqtt_client = None
            with _state_lock:
                _mqtt_connected = False
                _mqtt_subscribed = False
                if mark_manual:
                    _last_disconnect_reason = "manually_disconnected"


def _start_mqtt_locked() -> None:
    global mqtt_client, _recovery_thread, _has_connected_once, _mqtt_connected, _mqtt_subscribed
    global _needs_unacked_redelivery, _manually_disconnected, _last_disconnect_reason

    if mqtt_client is not None:
        logger.warning("MQTT client is already initialized")
        return

    with _state_lock:
        _has_connected_once = False
        _mqtt_connected = False
        _mqtt_subscribed = False
        _needs_unacked_redelivery = False
        _manually_disconnected = False
        _last_disconnect_reason = ""

    client_id = (settings.MQTT_CLIENT_ID or "cam-api-prod").strip()
    client = mqtt.Client(
        callback_api_version=mqtt.CallbackAPIVersion.VERSION2,
        client_id=client_id,
        clean_session=False,
        protocol=mqtt.MQTTv311,
        manual_ack=True,
    )

    if settings.MQTT_USERNAME:
        client.username_pw_set(
            settings.MQTT_USERNAME,
            settings.MQTT_PASSWORD,
        )

    if settings.MQTT_TLS_ENABLED:
        ca_certs = settings.MQTT_CA_CERTS.strip() or None
        client.tls_set(
            ca_certs=ca_certs,
            cert_reqs=ssl.CERT_REQUIRED,
            tls_version=ssl.PROTOCOL_TLS_CLIENT,
        )
        client.tls_insecure_set(bool(settings.MQTT_TLS_INSECURE))

    client.reconnect_delay_set(min_delay=1, max_delay=30)
    client.on_connect = on_connect
    client.on_subscribe = on_subscribe
    client.on_disconnect = on_disconnect
    client.on_message = on_message

    try:
        client.connect_async(
            settings.MQTT_BROKER_HOST,
            settings.MQTT_BROKER_PORT,
            keepalive=60,
        )

        client.loop_start()
        mqtt_client = client

        _recovery_stop_event.clear()
        _recovery_thread = Thread(
            target=_redelivery_recovery_loop,
            name="mqtt-redelivery-recovery",
            daemon=True,
        )
        _recovery_thread.start()

        logger.info("MQTT subscriber started (client_id=%s, clean_session=False, manual_ack=True)", client_id)

    except Exception:
        logger.exception("Unable to start MQTT subscriber")


def start_mqtt():
    with _lifecycle_lock:
        _start_mqtt_locked()


def stop_mqtt():
    with _lifecycle_lock:
        _stop_mqtt_locked(mark_manual=False)


def disconnect_mqtt() -> dict[str, Any]:
    """Manually disconnect the MQTT client, stop recovery thread, and prevent auto-reconnect."""
    with _lifecycle_lock:
        _stop_mqtt_locked(mark_manual=True)
    event_bus.publish_event(
        "system.health",
        {
            "component": "mqtt",
            "connected": False,
            "reason_code": "manually_disconnected",
            "manually_disconnected": True,
        },
        roles=["admin", "super_admin", "user"],
    )
    return get_mqtt_status()


def reconnect_mqtt() -> dict[str, Any]:
    """Clear manual disconnect state and safely restart the MQTT client using existing config."""
    with _lifecycle_lock:
        with _state_lock:
            was_manual = _manually_disconnected
        if mqtt_client is not None and not was_manual:
            return get_mqtt_status()
        if mqtt_client is not None:
            _stop_mqtt_locked(mark_manual=False)
        _start_mqtt_locked()
    return get_mqtt_status()
