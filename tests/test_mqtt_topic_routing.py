import json
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from app.core.config import settings
from app.services import mqtt_client, redis_queue
from tests.test_redis_pipeline import FakeRedisStreamClient


def _msg(topic: str, payload: bytes, qos: int = 1):
    return SimpleNamespace(topic=topic, payload=payload, qos=qos, retain=False, mid=1)


def test_classify_mqtt_topic_routes():
    assert mqtt_client.classify_mqtt_topic("bus/101/passenger/validation") == ("passenger_validation", "101")
    assert mqtt_client.classify_mqtt_topic("bus/102/passenger/ack") == ("passenger_ack", "102")
    assert mqtt_client.classify_mqtt_topic("bus/101/device/status") == ("device_status", "101")
    assert mqtt_client.classify_mqtt_topic("bus/101/device/heartbeat") == ("device_heartbeat", "101")
    assert mqtt_client.classify_mqtt_topic("bus/101/device/error") == ("device_error", "101")
    assert mqtt_client.classify_mqtt_topic("bus/101/telemetry") == ("device_telemetry", "101")
    assert mqtt_client.classify_mqtt_topic("bus/101/camera") == ("device_camera", "101")
    assert mqtt_client.classify_mqtt_topic("bus/103/status") == ("device_status", "103")
    assert mqtt_client.classify_mqtt_topic("system/health") == ("unknown", None)


def test_device_topics_never_enter_ticket_validation_stream_and_stay_separated():
    fake_redis = FakeRedisStreamClient()
    fake_redis.smembers_store = {}
    orig_sadd = getattr(fake_redis, "sadd", None)
    sets = {}
    hashes = {}

    fake_redis.sadd = lambda key, val: sets.setdefault(key, set()).add(val)
    fake_redis.smembers = lambda key: sets.get(key, set())
    fake_redis.hset = lambda key, mapping=None, **kw: hashes.setdefault(key, {}).update(mapping or kw)
    fake_redis.hgetall = lambda key: dict(hashes.get(key, {}))

    redis_queue.set_redis_client(fake_redis)
    multi_topic = "bus/+/passenger/validation,bus/+/device/+,bus/+/telemetry,bus/+/camera"
    try:
        with patch.object(settings, "MQTT_TOPIC", multi_topic):
            # Bus 101 device status (online), heartbeat, telemetry, camera, error
            mqtt_client.on_message(None, None, _msg("bus/101/device/status", json.dumps({"status": "online", "device_id": "val-101"}).encode()))
            mqtt_client.on_message(None, None, _msg("bus/101/device/heartbeat", b'{"uptime":120}'))
            mqtt_client.on_message(None, None, _msg("bus/101/telemetry", b'{"cpu":24}'))
            mqtt_client.on_message(None, None, _msg("bus/101/camera", b'{"cam1":"online"}'))
            mqtt_client.on_message(None, None, _msg("bus/101/device/error", b"sensor timeout"))

            # Bus 102 offline status — separate branch, must not overwrite Bus 101
            mqtt_client.on_message(None, None, _msg("bus/102/device/status", json.dumps({"status": "offline", "device_id": "val-102"}).encode()))

            # Future Bus 103 auto-registers without hardcoding
            mqtt_client.on_message(None, None, _msg("bus/103/device/heartbeat", b'{"ok":true}'))

            # None of those should enter the ticket validation stream!
            assert fake_redis.xlen(settings.REDIS_STREAM_NAME) == 0

            # Real passenger validation MUST still enqueue to camera:messages
            mqtt_client.on_message(None, None, _msg("bus/101/passenger/validation", b"201001#N.SASIDHARAN#1#TEST001"))
            assert fake_redis.xlen(settings.REDIS_STREAM_NAME) == 1

            devices = {d["bus_id"]: d for d in mqtt_client.get_device_registry(client=fake_redis)}
            assert sorted(devices.keys()) == ["101", "102", "103"]
            assert devices["101"]["status"] == "online"
            assert devices["101"]["device_id"] == "val-101"
            assert devices["101"]["last_heartbeat_at"]
            assert devices["101"]["last_error"] == "sensor timeout"
            assert devices["101"]["last_telemetry_payload"] == '{"cpu":24}'
            assert devices["101"]["last_camera_payload"] == '{"cam1":"online"}'
            assert devices["102"]["status"] == "offline"
            assert devices["102"]["status_updated_at"]
            assert devices["102"]["device_id"] == "val-102"
            assert "status" not in devices["103"]  # Never invent unavailable status
    finally:
        redis_queue.set_redis_client(None)


def test_publish_system_status_uses_real_fields_and_no_secrets():
    mock_client = MagicMock()
    mqtt_client.publish_system_status(mock_client, "online")
    topics = [call.args[0] for call in mock_client.publish.call_args_list]
    assert topics == ["system/status", "system/health"]
    status_body = json.loads(mock_client.publish.call_args_list[0].args[1])
    assert status_body["status"] == "online"
    assert status_body["client_id"] == settings.MQTT_CLIENT_ID
    assert "password" not in status_body
    assert mock_client.publish.call_args_list[0].kwargs.get("retain") is True
    assert mock_client.publish.call_args_list[1].kwargs.get("retain") is True
