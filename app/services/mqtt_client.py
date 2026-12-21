import base64
import logging
import time
from threading import Lock
from typing import Any

import paho.mqtt.client as mqtt
from redis.exceptions import RedisError

from app.core.config import settings
from app.services import event_bus, passenger_processor, redis_queue

logger = logging.getLogger(__name__)

mqtt_client = None

_state_lock = Lock()
_mqtt_connected = False
_mqtt_enqueue_failures = 0
_last_enqueue_error = ""


def process_passenger_message(payload: str, message_id: str | None = None):
    """Backward-compatible helper delegating to passenger_processor."""
    return passenger_processor.process_passenger_message(payload, message_id=message_id)


def get_mqtt_status() -> dict[str, Any]:
    """Return non-sensitive MQTT subscriber status for health and monitoring."""
    with _state_lock:
        return {
            "initialized": mqtt_client is not None,
            "connected": _mqtt_connected,
            "broker_host": settings.MQTT_BROKER_HOST,
            "broker_port": settings.MQTT_BROKER_PORT,
            "topic": settings.MQTT_TOPIC,
            "qos": settings.MQTT_QOS,
            "enqueue_failures": _mqtt_enqueue_failures,
            "last_enqueue_error": _last_enqueue_error,
        }


def on_connect(client, userdata, flags, reason_code, properties):
    global _mqtt_connected
    if reason_code == 0:
        with _state_lock:
            _mqtt_connected = True
        logger.info("Connected to EMQX MQTT broker (%s:%s)", settings.MQTT_BROKER_HOST, settings.MQTT_BROKER_PORT)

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
        logger.error(
            "MQTT connection failed. Reason code: %s",
            reason_code,
        )


def on_disconnect(client, userdata, disconnect_flags, reason_code, properties):
    global _mqtt_connected
    with _state_lock:
        _mqtt_connected = False
    if reason_code == 0:
        logger.info("Disconnected cleanly from EMQX MQTT broker")
    else:
        logger.warning(
            "Unexpected disconnect from EMQX MQTT broker (reason_code=%s); automatic reconnect active",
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


def on_message(client, userdata, message):
    """
    Receive MQTT message and enqueue immediately to Redis Streams.
    Does NOT perform PostgreSQL writes inside the MQTT callback.
    """
    global _mqtt_enqueue_failures, _last_enqueue_error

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
        return

    if retained and settings.MQTT_IGNORE_RETAINED:
        logger.info("MQTT RETAINED MESSAGE IGNORED BY POLICY | topic=%s", topic)
        return

    if byte_len > settings.MQTT_MAX_PAYLOAD_BYTES:
        logger.warning(
            "MQTT PAYLOAD REJECTED (exceeds %s bytes limit) | topic=%s | bytes=%s",
            settings.MQTT_MAX_PAYLOAD_BYTES,
            topic,
            byte_len,
        )
        redis_queue.increment_metric("validation_rejections", 1)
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
        redis_queue.increment_metric("messages_received", 1)
        redis_queue.set_metric("last_enqueue_ms", enqueue_ms)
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
        logger.error(
            "REDIS UNAVAILABLE - Failed to enqueue MQTT message; message NOT queued | topic=%s | error=%s",
            topic,
            type(exc).__name__,
        )
        raise
    except Exception as exc:
        with _state_lock:
            _mqtt_enqueue_failures += 1
            _last_enqueue_error = type(exc).__name__
        logger.exception("Unexpected error enqueuing MQTT message to Redis | topic=%s", topic)
        raise


def start_mqtt():
    global mqtt_client

    if mqtt_client is not None:
        logger.warning("MQTT client is already initialized")
        return

    client = mqtt.Client(
        callback_api_version=mqtt.CallbackAPIVersion.VERSION2,
        client_id=settings.MQTT_CLIENT_ID,
        protocol=mqtt.MQTTv311,
    )

    if settings.MQTT_USERNAME:
        client.username_pw_set(
            settings.MQTT_USERNAME,
            settings.MQTT_PASSWORD,
        )

    client.reconnect_delay_set(min_delay=1, max_delay=30)
    client.on_connect = on_connect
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

        logger.info("MQTT subscriber started")

    except Exception:
        logger.exception("Unable to start MQTT subscriber")


def stop_mqtt():
    global mqtt_client, _mqtt_connected

    if mqtt_client is not None:
        try:
            mqtt_client.disconnect()
            mqtt_client.loop_stop()

            logger.info("MQTT subscriber stopped")

        except Exception:
            logger.exception("Error stopping MQTT subscriber")

        finally:
            mqtt_client = None
            with _state_lock:
                _mqtt_connected = False
