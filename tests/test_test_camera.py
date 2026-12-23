import base64
import json
from unittest.mock import MagicMock, patch

import pytest
from starlette.websockets import WebSocketDisconnect

from app.models.passenger_validation import PassengerValidation
from app.models.user import User
from app.services import mqtt_client, test_camera_service


VALID_JPEG_B64 = base64.b64encode(b"\xff\xd8\xff\xe0" + b"\x10" * 64).decode("ascii")


def _auth_header(client, username, password):
    resp = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert resp.status_code == 200
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


def _login_token(client, username, password):
    resp = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert resp.status_code == 200
    return resp.json()["access_token"]


def test_test_camera_authorization_and_session_ownership(client, db_session):
    sa_headers = _auth_header(client, "superadmin_test", "Super@123")
    admin_headers = _auth_header(client, "admin_test", "Admin@123")
    user_headers = _auth_header(client, "sasi_test", "User@123")

    # Unauthenticated -> 401
    assert client.post("/api/v1/super-admin/test-camera/sessions").status_code == 401
    # Admin -> 403
    assert client.post("/api/v1/super-admin/test-camera/sessions", headers=admin_headers).status_code == 403
    # Normal user -> 403
    assert client.post("/api/v1/super-admin/test-camera/sessions", headers=user_headers).status_code == 403

    # Super Admin -> 200
    mock_mqtt = MagicMock()
    with patch.object(mqtt_client, "mqtt_client", mock_mqtt):
        create = client.post(
            "/api/v1/super-admin/test-camera/sessions",
            json={"target_fps": 1, "resolution": "640x480"},
            headers=sa_headers,
        )
        assert create.status_code == 200
        data = create.json()
        sid = data["session_id"]
        assert data["stream_status"] == "Stream Started"

        # Ensure forbidden words do not appear in response
        dump_lower = json.dumps(data).lower()
        assert "active" not in dump_lower
        assert "deactive" not in dump_lower

        # Second Super Admin cannot read or unstream someone else's session
        from pwdlib import PasswordHash
        ph = PasswordHash.recommended()
        db_session.add(
            User(
                username="superadmin_two",
                password_hash=ph.hash("Super@123"),
                full_name="Second SA",
                phone_number="9000000099",
                age=36,
                role="super_admin",
                is_active=True,
            )
        )
        db_session.commit()
        sa2_headers = _auth_header(client, "superadmin_two", "Super@123")
        assert client.get(f"/api/v1/super-admin/test-camera/sessions/{sid}", headers=sa2_headers).status_code == 403
        assert client.post(f"/api/v1/super-admin/test-camera/sessions/{sid}/unstream", headers=sa2_headers).status_code == 403

        # Owner can unstream cleanly
        stop = client.post(f"/api/v1/super-admin/test-camera/sessions/{sid}/unstream", headers=sa_headers)
        assert stop.status_code == 200
        assert stop.json()["stream_status"] == "Stream Stopped"

        published_topics = [call.args[0] for call in mock_mqtt.publish.call_args_list]
        assert f"system/test-camera/sessions/{sid}/status" in published_topics
        assert f"system/test-camera/sessions/{sid}/metrics" in published_topics


def test_frame_validation_limits_and_isolation(db_session):
    ok, res, _ms = test_camera_service.validate_and_process_frame(
        content_type="image/jpeg",
        data_base64=VALID_JPEG_B64,
        width=640,
        height=480,
    )
    assert ok is True
    assert res["status"] == "Processing"
    assert res["isolated_test"] is True

    # Unsupported content type
    ok_bad_type, err_type, _ = test_camera_service.validate_and_process_frame(
        content_type="text/plain",
        data_base64=VALID_JPEG_B64,
    )
    assert ok_bad_type is False
    assert err_type["status"] == "Processing Failed"

    # Bad magic bytes
    ok_magic, err_magic, _ = test_camera_service.validate_and_process_frame(
        content_type="image/jpeg",
        data_base64=base64.b64encode(b"not-a-jpeg").decode("ascii"),
    )
    assert ok_magic is False
    assert err_magic["status"] == "Processing Failed"

    # Oversized payload
    oversized = base64.b64encode(b"\xff\xd8\xff" + b"\x00" * (test_camera_service.MAX_FRAME_BYTES + 10)).decode("ascii")
    ok_big, err_big, _ = test_camera_service.validate_and_process_frame(
        content_type="image/jpeg",
        data_base64=oversized,
    )
    assert ok_big is False
    assert err_big["status"] == "Processing Failed"

    # Never writes to passenger_validations
    assert db_session.query(PassengerValidation).count() == 0


def test_test_camera_websocket_flow_and_auth(client, db_session):
    sa_token = _login_token(client, "superadmin_test", "Super@123")
    admin_token = _login_token(client, "admin_test", "Admin@123")
    sa_headers = {"Authorization": f"Bearer {sa_token}"}

    mock_mqtt = MagicMock()
    with patch.object(mqtt_client, "mqtt_client", mock_mqtt):
        sid = client.post("/api/v1/super-admin/test-camera/sessions", headers=sa_headers).json()["session_id"]

        # Unauthenticated WS rejected
        with pytest.raises(WebSocketDisconnect):
            with client.websocket_connect(f"/api/v1/super-admin/test-camera/ws/{sid}"):
                pass

        # Admin WS rejected (4403)
        with pytest.raises(WebSocketDisconnect):
            with client.websocket_connect(f"/api/v1/super-admin/test-camera/ws/{sid}?token={admin_token}"):
                pass

        # Super Admin WS receives stream.started, enqueues valid frame to test_camera:jobs, drops too-fast frame, handles unstream
        from tests.test_redis_pipeline import FakeRedisStreamClient
        fake_r = FakeRedisStreamClient()
        orig_xadd = fake_r.xadd
        fake_r.xadd = lambda name, fields, maxlen=None, approximate=True, **kw: orig_xadd(name, fields)
        kv = {}
        fake_r.set = lambda k, v, ex=None: kv.__setitem__(k, v)
        fake_r.get = lambda k: kv.get(k)
        fake_r.delete = lambda k: kv.pop(k, None)
        fake_r.hgetall = lambda k: {"status": "running", "alive": "true"}

        with patch("app.services.redis_queue.get_redis_client", return_value=fake_r):
            with client.websocket_connect(f"/api/v1/super-admin/test-camera/ws/{sid}?token={sa_token}") as ws:
                started = ws.receive_json()
                assert started["event"] == "stream.started"

                ws.send_json({
                    "type": "frame",
                    "content_type": "image/jpeg",
                    "data_base64": VALID_JPEG_B64,
                    "width": 640,
                    "height": 480,
                })
                frame_res = ws.receive_json()
                assert frame_res["event"] == "frame.queued"
                assert frame_res["data"]["summary"]["frames_queued"] == 1

                # Immediate second frame hits rate limit and is dropped safely
                ws.send_json({
                    "type": "frame",
                    "content_type": "image/jpeg",
                    "data_base64": VALID_JPEG_B64,
                })
                dropped = ws.receive_json()
                assert dropped["event"] == "frame.dropped"

                ws.send_json({"type": "unstream"})
                stopped = ws.receive_json()
                assert stopped["event"] == "stream.stopped"
                assert stopped["data"]["stream_status"] == "Stream Stopped"

        # MQTT payload must never contain raw base64 image data
        for call in mock_mqtt.publish.call_args_list:
            assert VALID_JPEG_B64 not in call.args[1]
            assert call.args[0].startswith(f"system/test-camera/sessions/{sid}/")

    assert db_session.query(PassengerValidation).count() == 0
