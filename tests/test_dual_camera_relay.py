import asyncio
import json
import struct
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import IntegrityError
from starlette.websockets import WebSocketDisconnect

from app.core.config import settings
from app.models.admin_camera_assignment import AdminCameraAssignment
from app.models.assignment_audit_log import AssignmentAuditLog
from app.models.camera import Camera
from app.models.camera_assignment import CameraAssignment
from app.models.camera_parameter import CameraParameter
from app.services.camera_defaults import TEN_BASIC_PARAMETERS, seed_ten_basic_parameters
from app.services.camera_relay import camera_relay_hub
from app.services.ws_manager import ws_manager

MINIMAL_JPEG = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xd9"
MINIMAL_JPEG_2 = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x02\x00\x02\x00\x00\xff\xd9"


def _login(client: TestClient, username: str, password: str) -> dict:
    r = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert r.status_code == 200, r.text
    return r.json()


def _hdr(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _reset_relay_hub():
    camera_relay_hub._agent_ws = None
    camera_relay_hub._agent_id = None
    camera_relay_hub._cameras.clear()
    camera_relay_hub._device_to_camera_id.clear()
    camera_relay_hub._viewers.clear()
    camera_relay_hub._pending_acks.clear()


@pytest.fixture(autouse=True)
def _fast_redis_fallback():
    """Avoid 4.5s DNS lookup to Docker-only `redis` hostname during host pytest runs."""
    def _fail():
        raise ConnectionError("Redis not used in unit test")
    with patch("app.services.redis_queue.get_redis_client", side_effect=_fail):
        yield


def _setup_two_real_cameras_and_ten_params(db_session):
    seed_ten_basic_parameters(db_session)
    laptop_caps = {
        "friendly_name": "Integrated Webcam",
        "vid": "1BCF",
        "pid": "2B96",
        "control_backend": "directshow_com+opencv_dshow",
        "discrete_modes": ["320x240", "640x480", "848x480", "1280x720"],
        "controls": {
            "brightness": {"supported": True, "min": -64, "max": 64, "step": 1, "default": 0, "unit": "native"},
            "contrast": {"supported": True, "min": 0, "max": 95, "step": 1, "default": 0, "unit": "native"},
            "saturation": {"supported": True, "min": 0, "max": 100, "step": 1, "default": 64, "unit": "native"},
            "sharpness": {"supported": True, "min": 1, "max": 7, "step": 1, "default": 2, "unit": "native"},
            "exposure": {"supported": True, "min": -10, "max": -4, "step": 1, "default": -6, "unit": "log2_sec"},
            "gain": {"supported": True, "min": 1, "max": 8, "step": 1, "default": 1, "unit": "native"},
            "frame_rate": {"supported": True, "min": 1, "max": 30, "step": 1, "default": 15, "unit": "fps"},
            "resolution_width": {"supported": True, "min": 320, "max": 1280, "discrete_values": [320, 640, 848, 1280], "unit": "px"},
            "resolution_height": {"supported": True, "min": 240, "max": 720, "discrete_values": [240, 480, 720], "unit": "px"},
            "auto_exposure": {"supported": True, "default": True, "unit": "none"},
        },
    }
    ext_caps = {
        "friendly_name": "USB 2.0 Camera",
        "vid": "0C49",
        "pid": "636F",
        "control_backend": "directshow_com+opencv_dshow",
        "discrete_modes": ["320x240", "640x480", "800x600", "1280x720", "1920x1080"],
        "controls": {
            "brightness": {"supported": True, "min": -64, "max": 64, "step": 1, "default": 0, "unit": "native"},
            "contrast": {"supported": True, "min": 0, "max": 64, "step": 1, "default": 43, "unit": "native"},
            "saturation": {"supported": True, "min": 0, "max": 128, "step": 1, "default": 80, "unit": "native"},
            "sharpness": {"supported": True, "min": 0, "max": 6, "step": 1, "default": 3, "unit": "native"},
            "exposure": {"supported": True, "min": -13, "max": -1, "step": 1, "default": -6, "unit": "log2_sec"},
            "gain": {"supported": True, "min": 0, "max": 100, "step": 1, "default": 0, "unit": "native"},
            "frame_rate": {"supported": True, "min": 1, "max": 30, "step": 1, "default": 15, "unit": "fps"},
            "resolution_width": {"supported": True, "min": 320, "max": 1920, "discrete_values": [320, 640, 800, 1280, 1920], "unit": "px"},
            "resolution_height": {"supported": True, "min": 240, "max": 1080, "discrete_values": [240, 480, 600, 720, 1080], "unit": "px"},
            "auto_exposure": {"supported": False, "note": "Simulated unsupported test"},
        },
    }
    c1 = Camera(
        camera_name="Laptop Integrated Camera",
        device_identifier=r"usb\vid_1bcf&pid_2b96&mi_00\6&19739746&0&0000",
        device_type="integrated_usb",
        transport_mode="relay",
        is_active=True,
        is_online=False,
        hardware_capabilities=laptop_caps,
    )
    c2 = Camera(
        camera_name="External USB Camera",
        device_identifier=r"usb\vid_0c49&pid_636f&mi_00\6&19c24a44&0&0000",
        device_type="external_usb",
        transport_mode="relay",
        is_active=True,
        is_online=False,
        hardware_capabilities=ext_caps,
    )
    db_session.add_all([c1, c2])
    db_session.commit()
    db_session.refresh(c1)
    db_session.refresh(c2)
    return c1, c2


def test_seed_ten_basic_parameters_exact_and_idempotent(db_session):
    # Clear fixture-seeded params first to verify exact 10 global definitions
    db_session.query(CameraParameter).delete()
    db_session.commit()

    r1 = seed_ten_basic_parameters(db_session)
    assert len(r1["created_parameters"]) == 10
    assert r1["total_parameters_in_db"] == 10
    # Re-run must be idempotent (zero duplicates)
    r2 = seed_ten_basic_parameters(db_session)
    assert len(r2["created_parameters"]) == 0
    assert len(r2["existing_parameters"]) == 10
    assert r2["total_parameters_in_db"] == 10
    assert {p["key"] for p in TEN_BASIC_PARAMETERS} == {p.key for p in db_session.query(CameraParameter).all()}
    # Zero auto-assignments
    assert db_session.query(CameraAssignment).count() == 0


def test_camera_create_defaults_offline_and_blocks_duplicate_hardware_id(client, db_session):
    sa = _login(client, "superadmin_test", "Super@123")["access_token"]
    r1 = client.post(
        "/api/v1/super-admin/cameras",
        headers=_hdr(sa),
        json={
            "camera_name": "Unique HW Cam",
            "device_identifier": r"USB\VID_1BCF&PID_2B96&MI_00\UNIQUE1",
            "device_type": "integrated_usb",
            "transport_mode": "relay",
        },
    )
    assert r1.status_code == 201, r1.text
    assert r1.json()["camera"]["is_online"] is False
    # Duplicate hardware ID (different case) must return 409
    r2 = client.post(
        "/api/v1/super-admin/cameras",
        headers=_hdr(sa),
        json={
            "camera_name": "Duplicate HW Cam",
            "device_identifier": r"usb\vid_1bcf&pid_2b96&mi_00\unique1",
            "device_type": "integrated_usb",
            "transport_mode": "relay",
        },
    )
    assert r2.status_code == 409


def test_unique_user_camera_assignment_db_constraint(db_session):
    db_session.add(CameraAssignment(user_id=3, camera_id=1, status="allocated"))
    db_session.commit()
    db_session.add(CameraAssignment(user_id=3, camera_id=1, status="allocated"))
    with pytest.raises(IntegrityError):
        db_session.commit()
    db_session.rollback()


def test_admin_default_full_operational_camera_access(client, db_session):
    sa = _login(client, "superadmin_test", "Super@123")["access_token"]
    adm = _login(client, "admin_test", "Admin@123")["access_token"]
    usr = _login(client, "sasi_test", "User@123")["access_token"]

    # Default full operational access: Admin sees ALL cameras even with zero admin_camera_assignments!
    sa_cams = client.get("/api/v1/admin/cameras", headers=_hdr(sa)).json()["cameras"]
    adm_cams = client.get("/api/v1/admin/cameras", headers=_hdr(adm)).json()["cameras"]
    assert [c["id"] for c in adm_cams] == [c["id"] for c in sa_cams]
    assert len(adm_cams) >= 2
    assert client.get("/api/v1/admin/cameras/1/stream-health", headers=_hdr(adm)).status_code == 200
    assert client.get("/api/v1/configuration/cameras/1/assigned-parameters", headers=_hdr(adm)).status_code == 200
    assert client.get("/api/v1/camera-agent/discovered-devices", headers=_hdr(adm)).status_code == 200

    # Admin can register a camera and Super Admin sees it immediately
    r_adm_cam = client.post(
        "/api/v1/super-admin/cameras",
        headers=_hdr(adm),
        json={"camera_name": "Admin Created Operational Cam", "source_type": "ip_rtsp", "ip_address": "10.0.0.55"},
    )
    assert r_adm_cam.status_code == 201, r_adm_cam.text
    new_cid = r_adm_cam.json()["camera"]["id"]
    assert any(c["id"] == new_cid for c in client.get("/api/v1/admin/cameras", headers=_hdr(sa)).json()["cameras"])

    # Admin can edit that camera, CANNOT permanently delete (403); Super Admin deletes (200)
    assert client.patch(f"/api/v1/super-admin/cameras/{new_cid}", headers=_hdr(adm), json={"camera_name": "Admin Edited Cam"}).status_code == 200
    assert client.delete(f"/api/v1/super-admin/cameras/{new_cid}", headers=_hdr(adm)).status_code == 403
    assert client.delete(f"/api/v1/super-admin/cameras/{new_cid}", headers=_hdr(sa)).status_code == 200
    assert all(c["id"] != new_cid for c in client.get("/api/v1/admin/cameras", headers=_hdr(sa)).json()["cameras"])

    # Super Admin-only controls remain blocked (403) for Admin
    assert client.get("/api/v1/super-admin/policies", headers=_hdr(adm)).status_code == 403
    assert client.post("/api/v1/super-admin/users", headers=_hdr(adm), json={"username": "bad", "password": "StrongPassword123!", "full_name": "Bad", "phone_number": "9999999999", "age": 25, "role": "admin"}).status_code == 403

    # Normal Users still see ONLY explicitly assigned cameras
    assert client.get("/api/v1/camera/my-cameras", headers=_hdr(usr)).json()["cameras"] == []


def test_user_edit_view_none_permissions_ranges_unsupported_and_revoke(client, db_session):
    c1, c2 = _setup_two_real_cameras_and_ten_params(db_session)
    params = {p.key: p for p in db_session.query(CameraParameter).all()}
    sa = _login(client, "superadmin_test", "Super@123")["access_token"]
    u1 = _login(client, "sasi_test", "User@123")["access_token"]
    u2 = _login(client, "other_test", "User@123")["access_token"]

    all_10_ids = [params[k["key"]].id for k in TEN_BASIC_PARAMETERS]
    assert client.put(f"/api/v1/admin/cameras/{c1.id}/parameter-assignments", headers=_hdr(sa), json={"parameter_ids": all_10_ids}).status_code == 200
    assert client.put(f"/api/v1/admin/cameras/{c2.id}/parameter-assignments", headers=_hdr(sa), json={"parameter_ids": all_10_ids}).status_code == 200

    # Assign ONLY camera c1 to user 3 (sasi_test)
    assert client.post("/api/v1/admin/users/3/cameras", headers=_hdr(sa), json={"camera_ids": [c1.id]}).status_code == 200

    # Grant gain=edit, brightness=view, exposure=none on c1; auto_exposure=edit on c2 (after assigning c2 to user 4)
    assert client.put(
        "/api/v1/super-admin/camera-permissions/bulk",
        headers=_hdr(sa),
        json={
            "user_id": 3,
            "camera_id": c1.id,
            "permissions": [
                {"parameter_id": params["gain"].id, "access_level": "edit"},
                {"parameter_id": params["brightness"].id, "access_level": "view"},
                {"parameter_id": params["exposure"].id, "access_level": "none"},
            ],
            "replace_all": True,
        },
    ).status_code == 200

    # User 4 (unassigned) cannot access c1 or its history/snapshot
    assert client.get(f"/api/v1/configuration/cameras/{c1.id}/assigned-parameters?include_offline=true", headers=_hdr(u2)).status_code == 403
    assert client.get(f"/api/v1/configuration/cameras/{c1.id}/history", headers=_hdr(u2)).status_code == 403
    assert client.get(f"/api/v1/camera/{c1.id}/snapshot.jpg", headers=_hdr(u2)).status_code == 403
    # User 3 cannot access c2
    assert client.get(f"/api/v1/configuration/cameras/{c2.id}/assigned-parameters?include_offline=true", headers=_hdr(u1)).status_code == 403
    # User 3 cannot escalate to Super Admin
    assert client.get("/api/v1/super-admin/audit/assignments", headers=_hdr(u1)).status_code == 403

    # User 3 sees gain (edit) and brightness (view), NOT exposure (none)
    listed = client.get(f"/api/v1/configuration/cameras/{c1.id}/assigned-parameters?include_offline=true", headers=_hdr(u1)).json()["parameters"]
    by_key = {p["key"]: p for p in listed}
    assert set(by_key.keys()) == {"gain", "brightness"}
    # `gain` is a shared hardware setting -> read-only for normal users even if perm is `edit`
    assert by_key["gain"]["can_edit"] is False
    assert by_key["gain"]["scope"] == "shared_hardware"
    assert by_key["brightness"]["can_edit"] is False

    # User 3 CANNOT edit view-only brightness
    assert client.put(
        f"/api/v1/configuration/cameras/{c1.id}/assigned-parameters/{params['brightness'].id}",
        headers=_hdr(u1),
        json={"value": 10},
    ).status_code == 403

    # Super Admin CANNOT set c1 gain=50 (Integrated Webcam native max is 8!)
    r_oor = client.put(
        f"/api/v1/configuration/cameras/{c1.id}/assigned-parameters/{params['gain'].id}",
        headers=_hdr(sa),
        json={"value": 50},
    )
    assert r_oor.status_code == 422

    # Normal user CANNOT modify shared hardware-only parameter `gain` (403)
    assert client.put(
        f"/api/v1/configuration/cameras/{c1.id}/assigned-parameters/{params['gain'].id}",
        headers=_hdr(u1),
        json={"value": 5},
    ).status_code == 403

    # Super Admin hardware-first guarantee on shared camera defaults:
    # While agent is offline, MUST return 409 WITHOUT overwriting PostgreSQL or fabricating hardware_applied=True.
    r_offline = client.put(
        f"/api/v1/configuration/cameras/{c1.id}/assigned-parameters/{params['gain'].id}",
        headers=_hdr(sa),
        json={"value": 5},
    )
    assert r_offline.status_code == 409, r_offline.text
    assert r_offline.json()["hardware_applied"] is False
    assert r_offline.json()["hardware_status"] == "pending_agent_offline"
    assert r_offline.json()["confirmed_value"] != 5

    # History stays empty because hardware did not confirm the change
    hist = client.get(f"/api/v1/configuration/cameras/{c1.id}/history", headers=_hdr(sa)).json()
    assert hist["total"] == 0

    # With a simulated hardware ACK failure -> returns 502 and leaves DB untouched
    async def _fake_fail(*_args, **_kwargs):
        return {"ok": False, "status": "driver_error", "error": "DirectShow error 0x80070005"}

    with patch.object(camera_relay_hub, "send_parameter_command", side_effect=_fake_fail):
        r_fail = client.put(
            f"/api/v1/configuration/cameras/{c1.id}/assigned-parameters/{params['gain'].id}",
            headers=_hdr(sa),
            json={"value": 6},
        )
    assert r_fail.status_code == 502
    assert r_fail.json()["hardware_applied"] is False
    assert client.get(f"/api/v1/configuration/cameras/{c1.id}/history", headers=_hdr(sa)).json()["total"] == 0

    # With a confirmed hardware ACK returning readback applied_value=5 -> persists 5 to DB & logs history
    async def _fake_ok(*_args, **_kwargs):
        return {"ok": True, "status": "applied", "applied_value": 5}

    with patch.object(camera_relay_hub, "send_parameter_command", side_effect=_fake_ok):
        r_ok = client.put(
            f"/api/v1/configuration/cameras/{c1.id}/assigned-parameters/{params['gain'].id}",
            headers=_hdr(sa),
            json={"value": 5},
        )
    assert r_ok.status_code == 200, r_ok.text
    assert r_ok.json()["new_value"] == 5
    assert r_ok.json()["confirmed_value"] == 5
    assert r_ok.json()["hardware_applied"] is True
    assert r_ok.json()["hardware_status"] == "applied"

    # History returns confirmed gain update
    hist = client.get(f"/api/v1/configuration/cameras/{c1.id}/history", headers=_hdr(sa)).json()
    assert hist["total"] == 1
    assert hist["history"][0]["new_value"] == 5

    # Atomic resolution-pair endpoint: grant EDIT on resolution_width + resolution_height to test denial for user
    assert client.put(
        "/api/v1/super-admin/camera-permissions/bulk",
        headers=_hdr(sa),
        json={
            "user_id": 3,
            "camera_id": c1.id,
            "permissions": [
                {"parameter_id": params["gain"].id, "access_level": "edit"},
                {"parameter_id": params["brightness"].id, "access_level": "view"},
                {"parameter_id": params["exposure"].id, "access_level": "none"},
                {"parameter_id": params["resolution_width"].id, "access_level": "edit"},
                {"parameter_id": params["resolution_height"].id, "access_level": "edit"},
            ],
            "replace_all": True,
        },
    ).status_code == 200

    # User CANNOT call atomic resolution endpoint (403 shared hardware)
    assert client.put(
        f"/api/v1/configuration/cameras/{c1.id}/resolution",
        headers=_hdr(u1),
        json={"width": 1280, "height": 720},
    ).status_code == 403

    # Invalid pair (1280x480) rejected 422 for Super Admin
    assert client.put(
        f"/api/v1/configuration/cameras/{c1.id}/resolution",
        headers=_hdr(sa),
        json={"width": 1280, "height": 480},
    ).status_code == 422

    # Valid pair (1280x720) with confirmed hardware ACK persists BOTH width & height atomically for Super Admin
    async def _fake_res_ok(_cid, key, value, **_kwargs):
        assert key == "set_resolution"
        return {"ok": True, "status": "applied", "applied_value": {"width": value["width"], "height": value["height"]}}

    with patch.object(camera_relay_hub, "send_parameter_command", side_effect=_fake_res_ok):
        r_res = client.put(
            f"/api/v1/configuration/cameras/{c1.id}/resolution",
            headers=_hdr(sa),
            json={"width": 1280, "height": 720},
        )
    assert r_res.status_code == 200, r_res.text
    assert r_res.json()["resolution"] == "1280x720"
    assert r_res.json()["hardware_applied"] is True
    after_params = {
        p["key"]: p["value"]
        for p in client.get(f"/api/v1/configuration/cameras/{c1.id}/assigned-parameters?include_offline=true", headers=_hdr(sa)).json()["parameters"]
    }
    assert after_params["resolution_width"] == 1280
    assert after_params["resolution_height"] == 720

    # Unsupported hardware control rejected on c2 even for Super Admin
    r_unsup = client.put(
        f"/api/v1/configuration/cameras/{c2.id}/assigned-parameters/{params['auto_exposure'].id}",
        headers=_hdr(sa),
        json={"value": True},
    )
    assert r_unsup.status_code == 422
    assert "not supported" in r_unsup.json()["detail"].lower()

    # Revoke c1 from user 3 -> clears permissions, rejects access, writes audit log
    r_rev = client.delete(f"/api/v1/admin/users/3/cameras/{c1.id}", headers=_hdr(sa))
    assert r_rev.status_code == 200
    assert r_rev.json()["cleared_permissions"] == 5
    assert client.get(f"/api/v1/configuration/cameras/{c1.id}/assigned-parameters?include_offline=true", headers=_hdr(u1)).status_code == 403
    audit = client.get("/api/v1/super-admin/audit/assignments", headers=_hdr(sa)).json()["logs"]
    actions = {a["action"] for a in audit}
    assert {"camera_assigned", "permission_updated", "parameter_assigned_to_camera", "camera_revoked"}.issubset(actions)


def test_authenticated_camera_agent_relay_and_viewer_ws_isolation(client, db_session):
    _reset_relay_hub()
    c1, c2 = _setup_two_real_cameras_and_ten_params(db_session)
    sa = _login(client, "superadmin_test", "Super@123")["access_token"]
    u1 = _login(client, "sasi_test", "User@123")["access_token"]
    u2 = _login(client, "other_test", "User@123")["access_token"]
    assert client.post("/api/v1/admin/users/3/cameras", headers=_hdr(sa), json={"camera_ids": [c1.id]}).status_code == 200

    # Empty server token fails closed
    with patch.object(settings, "CAMERA_AGENT_TOKEN", ""):
        with pytest.raises(WebSocketDisconnect) as exc:
            with client.websocket_connect("/api/v1/camera-agent/ws?token=anything"):
                pass
        assert exc.value.code == 4401

    with patch.object(settings, "CAMERA_AGENT_TOKEN", "secret-agent-token-xyz"):
        # Invalid token rejected
        with pytest.raises(WebSocketDisconnect) as exc:
            with client.websocket_connect("/api/v1/camera-agent/ws?token=wrong"):
                pass
        assert exc.value.code == 4401

        # Unauthorized viewer u2 rejected on c1
        with pytest.raises(WebSocketDisconnect) as exc:
            with client.websocket_connect(
                f"/api/v1/camera/{c1.id}/stream-ws?token={u2}",
                headers={"origin": "http://localhost:5173"},
            ):
                pass
        assert exc.value.code == 4403

        # Valid agent connects, maps both physical cameras, sends distinct JPEG frames
        with client.websocket_connect(
            "/api/v1/camera-agent/ws?agent_id=test-win",
            headers={"authorization": "Bearer secret-agent-token-xyz"},
        ) as agent_ws:
            agent_ws.send_text(json.dumps({
                "type": "register_devices",
                "devices": [
                    {"device_identifier": c1.device_identifier, "camera_connected": True, "capabilities": c1.hardware_capabilities},
                    {"device_identifier": c2.device_identifier, "camera_connected": True, "capabilities": c2.hardware_capabilities},
                ],
            }))
            ack = json.loads(agent_ws.receive_text())
            assert ack["type"] == "register_ack"
            assert {d["camera_id"] for d in ack["devices"]} == {c1.id, c2.id}

            # Push distinct JPEG for c1 and c2
            agent_ws.send_bytes(struct.pack(">I", c1.id) + MINIMAL_JPEG)
            agent_ws.send_bytes(struct.pack(">I", c2.id) + MINIMAL_JPEG_2)

            # Normal user u1 cannot start/control stream OR view it BEFORE Super Admin starts it
            assert client.post(f"/api/v1/camera/{c1.id}/stream-url", headers=_hdr(u1)).status_code == 403
            assert client.post(f"/api/v1/camera/{c1.id}/stream-control", headers=_hdr(u1), json={"action": "start"}).status_code == 403
            assert client.get(f"/api/v1/camera/{c1.id}/snapshot.jpg", headers=_hdr(u1)).status_code == 403
            with pytest.raises(WebSocketDisconnect) as exc:
                with client.websocket_connect(
                    f"/api/v1/camera/{c1.id}/stream-ws?token={u1}",
                    headers={"origin": "http://localhost:5173"},
                ):
                    pass
            assert exc.value.code == 4403

            # Super Admin starts the stream for c1 -> assigned u1 can now VIEW (read-only), unassigned u2 still 403
            start_res = client.post(f"/api/v1/camera/{c1.id}/stream-control", headers=_hdr(sa), json={"action": "start"})
            assert start_res.status_code == 200
            agent_ws.send_bytes(struct.pack(">I", c1.id) + MINIMAL_JPEG)

            assert client.get(f"/api/v1/camera/{c1.id}/snapshot.jpg", headers=_hdr(u1)).status_code == 200
            assert client.get(f"/api/v1/camera/{c2.id}/snapshot.jpg", headers=_hdr(u1)).status_code == 403
            assert client.get(f"/api/v1/camera/{c1.id}/snapshot.jpg", headers=_hdr(u2)).status_code == 403

            with client.websocket_connect(
                f"/api/v1/camera/{c1.id}/stream-ws?token={u1}",
                headers={"origin": "http://localhost:5173"},
            ) as user_ws:
                status_msg = json.loads(user_ws.receive_text())
                assert status_msg["event"] == "stream.status"
                assert status_msg["data"]["stream_started_by_admin"] is True
                assert user_ws.receive_bytes() == MINIMAL_JPEG

            # Super Admin stops the stream -> u1 is immediately blocked from viewing again
            stop_res = client.post(f"/api/v1/camera/{c1.id}/stream-control", headers=_hdr(sa), json={"action": "stop"})
            assert stop_res.status_code == 200
            assert client.get(f"/api/v1/camera/{c1.id}/snapshot.jpg", headers=_hdr(u1)).status_code == 403

            # Super Admin resumes auto/start -> receives c1 snapshot (200) and c1 stream-ws JPEG frame
            assert client.post(f"/api/v1/camera/{c1.id}/stream-control", headers=_hdr(sa), json={"action": "auto"}).status_code == 200
            agent_ws.send_bytes(struct.pack(">I", c1.id) + MINIMAL_JPEG)
            snap1 = client.get(f"/api/v1/camera/{c1.id}/snapshot.jpg", headers=_hdr(sa))
            assert snap1.status_code == 200
            assert snap1.content == MINIMAL_JPEG

            with client.websocket_connect(
                f"/api/v1/camera/{c1.id}/stream-ws?token={sa}",
                headers={"origin": "http://localhost:5173"},
            ) as viewer_ws:
                status_msg = json.loads(viewer_ws.receive_text())
                assert status_msg["event"] == "stream.status"
                assert status_msg["data"]["is_online"] is True
                frame_bytes = viewer_ws.receive_bytes()
                assert frame_bytes == MINIMAL_JPEG

        # After agent disconnects, snapshots return 503 for Super Admin and hub marks offline
        assert client.get(f"/api/v1/camera/{c1.id}/snapshot.jpg", headers=_hdr(sa)).status_code == 503
        assert camera_relay_hub.get_camera_health_snapshot(c1.id)["is_online"] is False
    _reset_relay_hub()


def test_ws_manager_scopes_camera_events_by_assignment(db_session):
    c1, c2 = _setup_two_real_cameras_and_ten_params(db_session)
    db_session.add(CameraAssignment(user_id=3, camera_id=c1.id, status="allocated"))
    db_session.add(AdminCameraAssignment(admin_id=2, camera_id=c2.id))
    db_session.commit()

    class _FakeWS:
        def __init__(self, tag):
            self.tag = tag

    targets = [
        ("sa", {"ws": _FakeWS("sa"), "user_id": 1, "role": "super_admin"}),
        ("adm", {"ws": _FakeWS("adm"), "user_id": 2, "role": "admin"}),
        ("u1", {"ws": _FakeWS("u1"), "user_id": 3, "role": "user"}),
        ("u2", {"ws": _FakeWS("u2"), "user_id": 4, "role": "user"}),
    ]
    res_c1 = ws_manager._filter_camera_authorized_targets(targets, camera_id=c1.id, target_user_id=None)
    assert {cid for cid, _ in res_c1} == {"sa", "adm", "u1"}
    res_c2 = ws_manager._filter_camera_authorized_targets(targets, camera_id=c2.id, target_user_id=None)
    assert {cid for cid, _ in res_c2} == {"sa", "adm"}
