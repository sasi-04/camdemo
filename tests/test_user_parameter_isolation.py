"""
Comprehensive verification of the 10 mandatory security, database isolation,
WebSocket privacy, and per-user stream transformation requirements.
"""

from __future__ import annotations

import io
import json
import struct
from unittest.mock import patch

import pytest
from fastapi import WebSocketDisconnect
from PIL import Image

from app.core.config import settings
from app.models.admin_camera_assignment import AdminCameraAssignment
from app.models.camera import Camera
from app.models.camera_parameter import CameraParameter
from app.models.camera_parameter_value import CameraParameterValue
from app.models.user_camera_parameter_value import UserCameraParameterValue
from app.services.camera_relay import camera_relay_hub
from app.services.camera_defaults import seed_ten_basic_parameters
from app.services.ws_manager import ws_manager


def _make_sample_jpeg(rgb: tuple[int, int, int] = (120, 140, 160)) -> bytes:
    img = Image.new("RGB", (64, 48), color=rgb)
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=90)
    return buf.getvalue()


def _mean_luma(jpeg_bytes: bytes) -> float:
    with Image.open(io.BytesIO(jpeg_bytes)) as im:
        gray = im.convert("L")
        pixels = list(gray.getdata())
        return sum(pixels) / max(1, len(pixels))


def _login(client, username: str, password: str) -> dict:
    resp = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert resp.status_code == 200, resp.text
    return resp.json()


def _hdr(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _reset_relay() -> None:
    camera_relay_hub._agent_ws = None
    camera_relay_hub._cameras.clear()
    camera_relay_hub._device_to_camera_id.clear()
    camera_relay_hub._viewers.clear()
    camera_relay_hub._pending_acks.clear()
    camera_relay_hub._user_visual_profiles.clear()


def _setup_shared_camera_and_users(client, db_session):
    _reset_relay()
    seed_ten_basic_parameters(db_session)
    params = {p.key: p for p in db_session.query(CameraParameter).all()}
    cam = Camera(
        camera_name="Shared Camera 11",
        device_identifier=r"usb\vid_1bcf&pid_2b96&mi_00\shared_11",
        device_type="integrated_usb",
        source_type="integrated",
        connection_method="agent_relay",
        transport_mode="relay",
        lifecycle_status="ACTIVE",
        is_active=True,
        is_online=True,
        hardware_capabilities={
            "discrete_modes": ["320x240", "640x480", "1280x720"],
            "controls": {
                "brightness": {"supported": True, "min": -64, "max": 64, "step": 1, "default": 0, "unit": "native"},
                "contrast": {"supported": True, "min": 0, "max": 95, "step": 1, "default": 50, "unit": "native"},
                "saturation": {"supported": True, "min": 0, "max": 100, "step": 1, "default": 50, "unit": "native"},
                "sharpness": {"supported": True, "min": 1, "max": 7, "step": 1, "default": 2, "unit": "native"},
                "exposure": {"supported": True, "min": -10, "max": -4, "step": 1, "default": -6, "unit": "log2_sec"},
                "gain": {"supported": True, "min": 1, "max": 8, "step": 1, "default": 1, "unit": "native"},
                "auto_exposure": {"supported": True, "default": True, "unit": "none"},
                "frame_rate": {"supported": True, "min": 1, "max": 30, "step": 1, "default": 15, "unit": "fps"},
                "resolution_width": {"supported": True, "min": 320, "max": 1280, "step": 1, "default": 640, "discrete_values": [320, 640, 1280]},
                "resolution_height": {"supported": True, "min": 240, "max": 720, "step": 1, "default": 480, "discrete_values": [240, 480, 720]},
            },
        },
    )
    db_session.add(cam)
    db_session.commit()
    db_session.refresh(cam)

    # Set explicit camera baseline defaults: brightness=0, contrast=50, saturation=50
    for key, val in (("brightness", 0), ("contrast", 50), ("saturation", 50), ("sharpness", 2)):
        db_session.add(CameraParameterValue(camera_id=cam.id, parameter_id=params[key].id, value=val))
    db_session.add(AdminCameraAssignment(admin_id=2, camera_id=cam.id))
    db_session.commit()

    sa = _login(client, "superadmin_test", "Super@123")["access_token"]
    adm = _login(client, "admin_test", "Admin@123")["access_token"]
    u1 = _login(client, "sasi_test", "User@123")["access_token"]   # user_id=3
    u2 = _login(client, "other_test", "User@123")["access_token"]  # user_id=4

    all_ids = [p.id for p in params.values()]
    assert client.put(f"/api/v1/admin/cameras/{cam.id}/parameter-assignments", headers=_hdr(sa), json={"parameter_ids": all_ids}).status_code == 200
    assert client.post("/api/v1/admin/users/3/cameras", headers=_hdr(sa), json={"camera_ids": [cam.id]}).status_code == 200
    assert client.post("/api/v1/admin/users/4/cameras", headers=_hdr(sa), json={"camera_ids": [cam.id]}).status_code == 200

    for uid in (3, 4):
        assert client.put(
            "/api/v1/super-admin/camera-permissions/bulk",
            headers=_hdr(sa),
            json={
                "user_id": uid,
                "camera_id": cam.id,
                "permissions": [{"parameter_id": pid, "access_level": "edit"} for pid in all_ids],
                "replace_all": True,
            },
        ).status_code == 200

    return cam, params, sa, adm, u1, u2


def _get_param_map(client, cam_id: int, token: str) -> dict[str, dict]:
    r = client.get(f"/api/v1/configuration/cameras/{cam_id}/assigned-parameters?include_offline=true", headers=_hdr(token))
    assert r.status_code == 200, r.text
    return {p["key"]: p for p in r.json()["parameters"]}


def test_user_parameter_isolation_defaults_persistence_and_history_privacy(client, db_session):
    cam, params, sa, adm, u1, u2 = _setup_shared_camera_and_users(client, db_session)

    # 1. User 01 changes brightness=40 -> User 02 remains unchanged (0)
    r_u1_b = client.put(
        f"/api/v1/configuration/cameras/{cam.id}/assigned-parameters/{params['brightness'].id}",
        headers=_hdr(u1),
        json={"value": 40},
    )
    assert r_u1_b.status_code == 200, r_u1_b.text
    assert r_u1_b.json()["scope"] == "user_override"
    assert r_u1_b.json()["hardware_applied"] is False
    assert r_u1_b.json()["is_overridden"] is True

    # 2. User 01 changes contrast=60 -> Admin defaults remain unchanged (50)
    assert client.put(
        f"/api/v1/configuration/cameras/{cam.id}/assigned-parameters/{params['contrast'].id}",
        headers=_hdr(u1),
        json={"value": 60},
    ).status_code == 200

    # 3. User 02 changes brightness=-35 and saturation=80 -> Super Admin defaults remain unchanged (0, 50)
    assert client.put(
        f"/api/v1/configuration/cameras/{cam.id}/assigned-parameters/{params['brightness'].id}",
        headers=_hdr(u2),
        json={"value": -35},
    ).status_code == 200
    assert client.put(
        f"/api/v1/configuration/cameras/{cam.id}/assigned-parameters/{params['saturation'].id}",
        headers=_hdr(u2),
        json={"value": 80},
    ).status_code == 200

    u1_map = _get_param_map(client, cam.id, u1)
    u2_map = _get_param_map(client, cam.id, u2)
    adm_map = _get_param_map(client, cam.id, adm)
    sa_map = _get_param_map(client, cam.id, sa)

    assert (u1_map["brightness"]["value"], u1_map["contrast"]["value"], u1_map["saturation"]["value"]) == (40, 60, 50)
    assert (u2_map["brightness"]["value"], u2_map["contrast"]["value"], u2_map["saturation"]["value"]) == (-35, 50, 80)
    assert (adm_map["brightness"]["value"], adm_map["contrast"]["value"], adm_map["saturation"]["value"]) == (0, 50, 50)
    assert (sa_map["brightness"]["value"], sa_map["contrast"]["value"], sa_map["saturation"]["value"]) == (0, 50, 50)

    # DB integrity: camera_parameter_values untouched; separate user rows exist
    assert db_session.query(UserCameraParameterValue).count() == 4
    base_b = db_session.query(CameraParameterValue).filter_by(camera_id=cam.id, parameter_id=params["brightness"].id).first()
    assert base_b.value == 0

    # 4. User 01 logs out and logs back in -> personal profile persists
    client.post("/api/v1/auth/logout", headers=_hdr(u1))
    u1_relogin = _login(client, "sasi_test", "User@123")["access_token"]
    u1_after = _get_param_map(client, cam.id, u1_relogin)
    assert (u1_after["brightness"]["value"], u1_after["contrast"]["value"]) == (40, 60)

    # 6. Super Admin changes camera default brightness=10 (mock HW ACK) -> User 01 (40) & User 02 (-35) overrides remain!
    async def _fake_ack(_cid, key, value, **_kwargs):
        return {"ok": True, "status": "applied", "applied_value": value}

    with patch.object(camera_relay_hub, "send_parameter_command", side_effect=_fake_ack):
        r_sa = client.put(
            f"/api/v1/configuration/cameras/{cam.id}/assigned-parameters/{params['brightness'].id}",
            headers=_hdr(sa),
            json={"value": 10},
        )
    assert r_sa.status_code == 200
    assert _get_param_map(client, cam.id, sa)["brightness"]["value"] == 10
    assert _get_param_map(client, cam.id, adm)["brightness"]["value"] == 10
    assert _get_param_map(client, cam.id, u1_relogin)["brightness"]["value"] == 40
    assert _get_param_map(client, cam.id, u2)["brightness"]["value"] == -35
    assert _get_param_map(client, cam.id, u1_relogin)["brightness"]["camera_default_value"] == 10

    # 7. User 01 cannot see User 02's profile in history or access Super Admin audit endpoint
    u1_hist = client.get(f"/api/v1/configuration/cameras/{cam.id}/history", headers=_hdr(u1_relogin)).json()["history"]
    assert all(h["scope"] == "default" or h["target_user_id"] == 3 for h in u1_hist)
    assert client.get(f"/api/v1/super-admin/cameras/{cam.id}/user-profiles", headers=_hdr(u1_relogin)).status_code == 403
    assert client.get(f"/api/v1/super-admin/cameras/{cam.id}/user-profiles", headers=_hdr(adm)).status_code == 403

    sa_audit = client.get(f"/api/v1/super-admin/cameras/{cam.id}/user-profiles", headers=_hdr(sa)).json()
    assert sa_audit["total_users"] == 2

    # 10. Normal user CANNOT change shared hardware settings through personal endpoint or /resolution
    for hw_key in ("exposure", "gain", "frame_rate", "resolution_width", "resolution_height", "auto_exposure"):
        val = True if hw_key == "auto_exposure" else (10 if hw_key == "frame_rate" else (-6 if hw_key == "exposure" else (4 if hw_key == "gain" else (480 if hw_key == "resolution_height" else 640))))
        res = client.put(
            f"/api/v1/configuration/cameras/{cam.id}/assigned-parameters/{params[hw_key].id}",
            headers=_hdr(u1_relogin),
            json={"value": val},
        )
        assert res.status_code == 403, f"Expected 403 for user editing {hw_key}, got {res.status_code}"
    assert client.put(f"/api/v1/configuration/cameras/{cam.id}/resolution", headers=_hdr(u1_relogin), json={"width": 1280, "height": 720}).status_code == 403

    # Reset override restores camera default (10)
    rst = client.delete(
        f"/api/v1/configuration/cameras/{cam.id}/assigned-parameters/{params['brightness'].id}/override",
        headers=_hdr(u1_relogin),
    )
    assert rst.status_code == 200
    assert rst.json()["value"] == 10
    assert _get_param_map(client, cam.id, u1_relogin)["brightness"]["is_overridden"] is False

    # 5. User 01 loses camera assignment -> stream and parameter access revoked immediately
    assert client.delete(f"/api/v1/admin/users/3/cameras/{cam.id}", headers=_hdr(sa)).status_code == 200
    assert client.get(f"/api/v1/configuration/cameras/{cam.id}/assigned-parameters?include_offline=true", headers=_hdr(u1_relogin)).status_code == 403
    assert client.get(f"/api/v1/camera/{cam.id}/snapshot.jpg", headers=_hdr(u1_relogin)).status_code == 403


def test_ws_privacy_and_isolated_per_user_stream_transformations(client, db_session):
    cam, params, sa, adm, u1, u2 = _setup_shared_camera_and_users(client, db_session)

    # 8. WebSocket privacy: personal event with roles=["user"] and target_user_id=3 reaches ONLY user 3!
    class _FakeWS:
        def __init__(self, tag):
            self.tag = tag

    targets = [
        ("sa", {"ws": _FakeWS("sa"), "user_id": 1, "role": "super_admin"}),
        ("adm", {"ws": _FakeWS("adm"), "user_id": 2, "role": "admin"}),
        ("u1", {"ws": _FakeWS("u1"), "user_id": 3, "role": "user"}),
        ("u2", {"ws": _FakeWS("u2"), "user_id": 4, "role": "user"}),
    ]
    role_filtered = [item for item in targets if item[1]["role"] in {"user"}]
    final_targets = ws_manager._filter_camera_authorized_targets(role_filtered, camera_id=cam.id, target_user_id=3)
    assert {cid for cid, _ in final_targets} == {"u1"}

    # Set distinct personal brightness overrides: User 01 brighter (+55), User 02 darker (-55)
    assert client.put(
        f"/api/v1/configuration/cameras/{cam.id}/assigned-parameters/{params['brightness'].id}",
        headers=_hdr(u1),
        json={"value": 55},
    ).status_code == 200
    assert client.put(
        f"/api/v1/configuration/cameras/{cam.id}/assigned-parameters/{params['brightness'].id}",
        headers=_hdr(u2),
        json={"value": -55},
    ).status_code == 200

    # 9. Simultaneous viewers receive strictly isolated stream transformations from untouched raw JPEG
    raw_jpeg = _make_sample_jpeg((128, 128, 128))
    raw_luma = _mean_luma(raw_jpeg)

    with patch.object(settings, "CAMERA_AGENT_TOKEN", "secret-iso-tok"):
        with client.websocket_connect(
            "/api/v1/camera-agent/ws?agent_id=iso-win",
            headers={"authorization": "Bearer secret-iso-tok"},
        ) as agent_ws:
            agent_ws.send_text(json.dumps({
                "type": "register_devices",
                "devices": [{
                    "device_identifier": cam.device_identifier,
                    "camera_connected": True,
                    "capabilities": cam.hardware_capabilities,
                }],
            }))
            ack = json.loads(agent_ws.receive_text())
            assert ack["type"] == "register_ack"

            # Super Admin starts the stream
            assert client.post(f"/api/v1/camera/{cam.id}/stream-control", headers=_hdr(sa), json={"action": "start"}).status_code == 200
            agent_ws.send_bytes(struct.pack(">I", cam.id) + raw_jpeg)

            snap_sa = client.get(f"/api/v1/camera/{cam.id}/snapshot.jpg", headers=_hdr(sa))
            snap_adm = client.get(f"/api/v1/camera/{cam.id}/snapshot.jpg", headers=_hdr(adm))
            snap_u1 = client.get(f"/api/v1/camera/{cam.id}/snapshot.jpg", headers=_hdr(u1))
            snap_u2 = client.get(f"/api/v1/camera/{cam.id}/snapshot.jpg", headers=_hdr(u2))

            assert snap_sa.status_code == 200 and snap_sa.content == raw_jpeg
            assert snap_adm.status_code == 200 and snap_adm.content == raw_jpeg
            assert snap_u1.status_code == 200 and snap_u2.status_code == 200
            # Verify raw frame remained untouched and user streams diverged strictly in the requested direction!
            assert _mean_luma(snap_u1.content) > raw_luma + 30
            assert _mean_luma(snap_u2.content) < raw_luma - 30
            assert camera_relay_hub.get_latest_snapshot(cam.id) == raw_jpeg
    _reset_relay()
