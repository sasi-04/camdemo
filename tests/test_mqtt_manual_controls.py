"""Tests for manual MQTT disconnect/reconnect controls and API authorization."""
from __future__ import annotations

from unittest.mock import MagicMock, patch

from app.core.security import create_access_token
from app.models.user import User
from app.services import mqtt_client


def _role_headers(db_session, role: str) -> dict[str, str]:
    user = db_session.query(User).filter(User.role == role).first()
    assert user is not None
    return {"Authorization": f"Bearer {create_access_token(user.id)}"}


def _reset_mqtt_state():
    mqtt_client.mqtt_client = None
    mqtt_client._recovery_thread = None
    mqtt_client._recovery_stop_event.clear()
    with mqtt_client._state_lock:
        mqtt_client._mqtt_connected = False
        mqtt_client._mqtt_subscribed = False
        mqtt_client._has_connected_once = False
        mqtt_client._manually_disconnected = False
        mqtt_client._last_disconnect_reason = ""
        mqtt_client._needs_unacked_redelivery = False


def test_manual_disconnect_stops_recovery_and_client():
    _reset_mqtt_state()
    fake_client = MagicMock()
    fake_thread = MagicMock()
    mqtt_client.mqtt_client = fake_client
    mqtt_client._recovery_thread = fake_thread
    with mqtt_client._state_lock:
        mqtt_client._mqtt_connected = True
        mqtt_client._mqtt_subscribed = True
        mqtt_client._needs_unacked_redelivery = True

    with patch.object(mqtt_client.event_bus, "publish_event") as mock_pub:
        status = mqtt_client.disconnect_mqtt()

    assert mqtt_client._recovery_stop_event.is_set() is True
    fake_thread.join.assert_called_once()
    fake_client.disconnect.assert_called_once()
    fake_client.loop_stop.assert_called_once()
    assert mqtt_client.mqtt_client is None
    assert mqtt_client._recovery_thread is None
    assert status["connected"] is False
    assert status["subscribed"] is False
    assert status["manually_disconnected"] is True
    assert status["last_disconnect_reason"] == "manually_disconnected"
    assert status["unacked_redelivery_pending"] is False
    mock_pub.assert_called_once()

    # Calling disconnect again is idempotent
    status2 = mqtt_client.disconnect_mqtt()
    assert status2["connected"] is False
    assert status2["manually_disconnected"] is True
    assert status2["last_disconnect_reason"] == "manually_disconnected"
    _reset_mqtt_state()


def test_auto_reconnect_prevented_while_manually_disconnected():
    _reset_mqtt_state()
    with patch.object(mqtt_client.event_bus, "publish_event"):
        mqtt_client.disconnect_mqtt()

    # 1. on_disconnect must preserve 'manually_disconnected' reason
    mqtt_client.on_disconnect(MagicMock(), None, None, 0, None)
    st = mqtt_client.get_mqtt_status()
    assert st["connected"] is False
    assert st["manually_disconnected"] is True
    assert st["last_disconnect_reason"] == "manually_disconnected"

    # 2. Stale on_connect must NOT subscribe or mark connected
    stale_client = MagicMock()
    mqtt_client.on_connect(stale_client, None, None, 0, None)
    stale_client.subscribe.assert_not_called()
    stale_client.disconnect.assert_called_once()
    st = mqtt_client.get_mqtt_status()
    assert st["connected"] is False
    assert st["subscribed"] is False
    assert st["manually_disconnected"] is True

    # 3. _redelivery_recovery_loop must exit without calling reconnect()
    probe_client = MagicMock()
    mqtt_client.mqtt_client = probe_client
    with mqtt_client._state_lock:
        mqtt_client._needs_unacked_redelivery = True
        mqtt_client._mqtt_connected = True
    mqtt_client._recovery_stop_event.clear()
    with patch.object(mqtt_client._recovery_stop_event, "wait", return_value=False):
        with patch.object(mqtt_client.redis_queue, "check_redis_health", return_value={"connected": True}):
            mqtt_client._redelivery_recovery_loop()
    probe_client.reconnect.assert_not_called()
    _reset_mqtt_state()


def test_reconnect_mqtt_recreates_client_with_existing_config():
    _reset_mqtt_state()
    with patch.object(mqtt_client.event_bus, "publish_event"):
        mqtt_client.disconnect_mqtt()
    assert mqtt_client.get_mqtt_status()["manually_disconnected"] is True

    fake_paho = MagicMock()
    fake_thread_obj = MagicMock()
    with patch.object(mqtt_client.mqtt, "Client", return_value=fake_paho) as mock_cls, \
         patch.object(mqtt_client, "Thread", return_value=fake_thread_obj):
        status = mqtt_client.reconnect_mqtt()

    mock_cls.assert_called_once()
    fake_paho.connect_async.assert_called_once_with(
        mqtt_client.settings.MQTT_BROKER_HOST,
        mqtt_client.settings.MQTT_BROKER_PORT,
        keepalive=60,
    )
    fake_paho.loop_start.assert_called_once()
    fake_thread_obj.start.assert_called_once()
    assert status["manually_disconnected"] is False
    assert status["initialized"] is True
    assert status["last_disconnect_reason"] == ""
    assert mqtt_client._recovery_stop_event.is_set() is False

    # Calling reconnect when already running does not recreate client
    with patch.object(mqtt_client.mqtt, "Client") as mock_cls_2:
        mqtt_client.reconnect_mqtt()
    mock_cls_2.assert_not_called()
    _reset_mqtt_state()


def test_mqtt_control_endpoints_authorization_and_flow(client, db_session):
    # Unauthenticated -> 401
    assert client.post("/api/v1/admin/mqtt/disconnect").status_code == 401
    assert client.post("/api/v1/admin/mqtt/reconnect").status_code == 401

    # Normal user -> 403
    user_hdr = _role_headers(db_session, "user")
    assert client.post("/api/v1/admin/mqtt/disconnect", headers=user_hdr).status_code == 403
    assert client.post("/api/v1/admin/mqtt/reconnect", headers=user_hdr).status_code == 403

    # Admin -> 403 on global MQTT disconnect/reconnect (Super Admin only)
    admin_hdr = _role_headers(db_session, "admin")
    assert client.post("/api/v1/admin/mqtt/disconnect", headers=admin_hdr).status_code == 403
    assert client.post("/api/v1/admin/mqtt/reconnect", headers=admin_hdr).status_code == 403

    # Super Admin -> 200 on both endpoints
    with patch.object(
        mqtt_client,
        "disconnect_mqtt",
        return_value={"connected": False, "manually_disconnected": True, "last_disconnect_reason": "manually_disconnected"},
    ) as mock_disc, patch.object(
        mqtt_client,
        "reconnect_mqtt",
        return_value={"connected": False, "initialized": True, "manually_disconnected": False, "last_disconnect_reason": ""},
    ) as mock_reconn:
        sa_hdr = _role_headers(db_session, "super_admin")
        r_d = client.post("/api/v1/admin/mqtt/disconnect", headers=sa_hdr)
        r_r = client.post("/api/v1/admin/mqtt/reconnect", headers=sa_hdr)
        assert r_d.status_code == 200
        assert r_d.json()["mqtt"]["manually_disconnected"] is True
        assert r_d.json()["mqtt"]["last_disconnect_reason"] == "manually_disconnected"
        assert r_r.status_code == 200
        assert r_r.json()["mqtt"]["manually_disconnected"] is False
        mock_disc.assert_called_once()
        mock_reconn.assert_called_once()
