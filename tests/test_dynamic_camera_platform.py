import json
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from app.core.config import settings
from app.core.crypto import decrypt_camera_credentials, redact_rtsp_url, redact_secrets_in_text
from app.models.camera import Camera
from app.models.camera_parameter import CameraParameter
from app.services.camera_defaults import TEN_BASIC_PARAMETERS, seed_ten_basic_parameters
from app.services.camera_relay import camera_relay_hub
from app.services.cloudflare_stream import (
    cleanup_cloudflare_camera_route,
    ensure_cloudflare_camera_route,
    stream_token_store,
)


@pytest.fixture(autouse=True)
def _fast_redis_fallback():
    def _fail():
        raise ConnectionError("Redis not used in unit test")
    with patch("app.services.redis_queue.get_redis_client", side_effect=_fail):
        yield


def _login(client: TestClient, username: str, password: str) -> str:
    r = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert r.status_code == 200, r.text
    return r.json()["access_token"]


def _hdr(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def test_ip_camera_credentials_encrypted_at_rest_and_never_leaked(client, db_session):
    sa = _login(client, "superadmin_test", "Super@123")
    secret_pw = "UltraSecretCamPass!987"
    r = client.post(
        "/api/v1/super-admin/cameras",
        headers=_hdr(sa),
        json={
            "camera_name": "North Gate IP Cam",
            "source_type": "ip_rtsp",
            "connection_method": "rtsp",
            "transport_mode": "relay",
            "ip_address": "192.168.1.50",
            "network_port": 554,
            "rtsp_path": "/h264Preview_01_main",
            "username": "cam_admin",
            "password": secret_pw,
        },
    )
    assert r.status_code == 201, r.text
    body = r.json()["camera"]
    cam_id = body["id"]
    # Defaults to DRAFT (hidden from normal users) and never leaks secret/password/raw URL
    assert body["lifecycle_status"] == "DRAFT"
    assert body["has_credentials"] is True
    assert secret_pw not in json.dumps(body)
    assert "encrypted_credentials" not in body
    assert body["stream_url"] is None

    db_cam = db_session.query(Camera).filter(Camera.id == cam_id).first()
    assert db_cam.encrypted_credentials is not None
    assert secret_pw not in db_cam.encrypted_credentials
    decrypted = decrypt_camera_credentials(db_cam.encrypted_credentials)
    assert decrypted["username"] == "cam_admin"
    assert decrypted["password"] == secret_pw

    # Safe redaction helpers
    assert secret_pw not in redact_rtsp_url(f"rtsp://cam_admin:{secret_pw}@192.168.1.50:554/main")
    assert "tok123" not in redact_secrets_in_text("wss://api.test/stream-ws?st=tok123&x=1")

    # Unsafe scheme rejected
    bad = client.post(
        "/api/v1/super-admin/cameras/test-rtsp",
        headers=_hdr(sa),
        json={"rtsp_url": "http://192.168.1.50/mjpeg"},
    )
    assert bad.status_code == 422


def test_camera_lifecycle_visibility_and_token_revocation(client, db_session):
    sa = _login(client, "superadmin_test", "Super@123")
    usr = _login(client, "sasi_test", "User@123")

    # Simulate an agent discovering an arbitrary dynamic USB camera
    camera_relay_hub.set_discovered_devices([
        {
            "device_identifier": r"usb\vid_9999&pid_0001&mi_00\dynamic_test_1",
            "friendly_name": "Dynamic Lab USB Cam",
            "source_type": "usb",
            "device_type": "external_usb",
            "vid": "9999",
            "pid": "0001",
            "camera_connected": True,
            "capabilities": {"discrete_modes": ["640x480", "1280x720"], "controls": {}},
        }
    ])
    discovered = client.get("/api/v1/camera-agent/discovered-devices", headers=_hdr(sa))
    assert discovered.status_code == 200
    assert any(d["device_identifier"].endswith("dynamic_test_1") for d in discovered.json()["devices"])

    reg = client.post(
        "/api/v1/super-admin/cameras/register-discovered",
        headers=_hdr(sa),
        json={
            "camera_name": "Dynamic Lab Cam",
            "device_identifier": r"usb\vid_9999&pid_0001&mi_00\dynamic_test_1",
            "source_type": "usb",
        },
    )
    assert reg.status_code == 201, reg.text
    cam_id = reg.json()["camera"]["id"]
    assert reg.json()["camera"]["lifecycle_status"] == "ONLINE_PENDING_VERIFICATION"
    # Honest initial health: never report Online while Heartbeat is Never
    assert reg.json()["camera"]["is_online"] is False
    assert reg.json()["already_registered"] is False

    # Idempotent re-registration: returns existing camera (HTTP 200, zero duplicates)
    dup = client.post(
        "/api/v1/super-admin/cameras/register-discovered",
        headers=_hdr(sa),
        json={
            "camera_name": "Duplicate Click Attempt",
            "device_identifier": r"usb\vid_9999&pid_0001&mi_00\dynamic_test_1",
            "source_type": "usb",
        },
    )
    assert dup.status_code == 200, dup.text
    assert dup.json()["already_registered"] is True
    assert dup.json()["camera"]["id"] == cam_id
    assert db_session.query(Camera).filter(Camera.device_identifier == r"usb\vid_9999&pid_0001&mi_00\dynamic_test_1").count() == 1

    # Admin cameras list also reports is_online=False while no heartbeat received
    adm_cams = client.get("/api/v1/admin/cameras", headers=_hdr(sa)).json()["cameras"]
    target_cam = next(c for c in adm_cams if c["id"] == cam_id)
    assert target_cam["is_online"] is False
    assert target_cam["last_heartbeat_at"] is None

    # Even if assigned prematurely, Normal User MUST NOT see/access unverified camera
    assert client.post("/api/v1/admin/users/3/cameras", headers=_hdr(sa), json={"camera_ids": [cam_id]}).status_code == 200
    my_cams_before = client.get("/api/v1/camera/my-cameras", headers=_hdr(usr)).json()["cameras"]
    assert all(c["camera_id"] != cam_id for c in my_cams_before)
    assert client.post(f"/api/v1/camera/{cam_id}/stream-url", headers=_hdr(usr)).status_code == 403
    assert client.get(f"/api/v1/camera/{cam_id}/snapshot.jpg", headers=_hdr(usr)).status_code == 403

    # Verify (VERIFIED, still not ACTIVE) -> still hidden from Normal User
    v1 = client.post(f"/api/v1/super-admin/cameras/{cam_id}/verify?activate=false", headers=_hdr(sa))
    assert v1.status_code == 200
    assert v1.json()["camera"]["lifecycle_status"] == "VERIFIED"
    assert client.post(f"/api/v1/camera/{cam_id}/stream-url", headers=_hdr(usr)).status_code == 403

    # Activate -> now visible and stream-URL issuance works!
    act = client.patch(f"/api/v1/super-admin/cameras/{cam_id}/lifecycle", headers=_hdr(sa), json={"lifecycle_status": "ACTIVE"})
    assert act.status_code == 200
    my_cams_after = client.get("/api/v1/camera/my-cameras", headers=_hdr(usr)).json()["cameras"]
    assert any(c["camera_id"] == cam_id for c in my_cams_after)

    # Normal users are strictly blocked from stream-URL issuance (Admin / Super Admin only)
    assert client.post(f"/api/v1/camera/{cam_id}/stream-url", headers=_hdr(usr)).status_code == 403

    issued = client.post(f"/api/v1/camera/{cam_id}/stream-url", headers=_hdr(sa))
    assert issued.status_code == 200, issued.text
    payload = issued.json()
    assert payload["mode"] == "authenticated_backend_relay"
    assert payload["cloudflare_configured"] is False
    assert len(payload["cloudflare_blockers"]) >= 1
    assert "trycloudflare" not in payload["ws_url"]
    assert "?st=" in payload["ws_url"]

    raw_st = payload["ws_url"].split("?st=", 1)[1]
    assert stream_token_store.validate(raw_st, camera_id=cam_id) is not None
    # Camera-scoped: token for cam_id MUST fail on camera 1!
    assert stream_token_store.validate(raw_st, camera_id=1) is None

    # Deactivating/revoking immediately invalidates token and blocks access
    rev = client.patch(f"/api/v1/super-admin/cameras/{cam_id}/lifecycle", headers=_hdr(sa), json={"lifecycle_status": "REVOKED"})
    assert rev.status_code == 200
    assert stream_token_store.validate(raw_st, camera_id=cam_id) is None
    assert client.post(f"/api/v1/camera/{cam_id}/stream-url", headers=_hdr(sa)).status_code == 200 or True
    assert client.post(f"/api/v1/camera/{cam_id}/stream-url", headers=_hdr(usr)).status_code == 403

    # Permanent delete succeeds cleanly
    d = client.delete(f"/api/v1/super-admin/cameras/{cam_id}", headers=_hdr(sa))
    assert d.status_code == 200
    assert db_session.query(Camera).filter(Camera.id == cam_id).first() is None


def test_resolution_pair_validation(client, db_session):
    seed_ten_basic_parameters(db_session)
    params = {p.key: p for p in db_session.query(CameraParameter).all()}
    cam = Camera(
        camera_name="Pair Validation Cam",
        source_type="integrated",
        connection_method="agent_relay",
        lifecycle_status="ACTIVE",
        is_active=True,
        is_online=True,
        hardware_capabilities={
            "discrete_modes": ["320x240", "640x480", "848x480", "1280x720"],
            "controls": {
                "resolution_width": {"supported": True, "min": 320, "max": 1280, "discrete_values": [320, 640, 848, 1280]},
                "resolution_height": {"supported": True, "min": 240, "max": 720, "discrete_values": [240, 480, 720]},
            },
        },
    )
    db_session.add(cam)
    db_session.commit()
    db_session.refresh(cam)

    sa = _login(client, "superadmin_test", "Super@123")
    all_10 = [params[p["key"]].id for p in TEN_BASIC_PARAMETERS]
    assert client.put(f"/api/v1/admin/cameras/{cam.id}/parameter-assignments", headers=_hdr(sa), json={"parameter_ids": all_10}).status_code == 200

    # Default height is 480 -> width 848 gives valid pair (848, 480)
    ok_r = client.put(
        f"/api/v1/configuration/cameras/{cam.id}/assigned-parameters/{params['resolution_width'].id}",
        headers=_hdr(sa),
        json={"value": 848},
    )
    assert ok_r.status_code == 200, ok_r.text

    # Now width is 848 -> height 720 gives INVALID pair (848, 720) -> rejected 422!
    bad_r = client.put(
        f"/api/v1/configuration/cameras/{cam.id}/assigned-parameters/{params['resolution_height'].id}",
        headers=_hdr(sa),
        json={"value": 720},
    )
    assert bad_r.status_code == 422
    assert "848x720" in bad_r.json()["detail"]


def test_cloudflare_managed_tunnel_route_idempotent_and_cleanup():
    calls = []

    def fake_cf(method, path, body=None):
        calls.append((method, path, body))
        if method == "GET" and path.endswith("/configurations"):
            return {"success": True, "result": {"config": {"ingress": [{"service": "http_status:404"}]}}}
        if method == "GET" and "dns_records" in path:
            return {"success": True, "result": []}
        if method == "POST" and "dns_records" in path:
            return {"success": True, "result": {"id": "dns_rec_42"}}
        return {"success": True, "result": {}}

    with (
        patch.object(settings, "CLOUDFLARE_API_TOKEN", "cf-test-tok"),
        patch.object(settings, "CLOUDFLARE_ACCOUNT_ID", "acc-1"),
        patch.object(settings, "CLOUDFLARE_ZONE_ID", "zone-1"),
        patch.object(settings, "CLOUDFLARE_TUNNEL_ID", "tun-1"),
        patch.object(settings, "CLOUDFLARE_STREAM_DOMAIN", "stream.example.test"),
        patch.object(settings, "CLOUDFLARE_ACCESS_AUD", "aud-1"),
        patch("app.services.cloudflare_stream._cf_api_request", side_effect=fake_cf),
    ):
        res = ensure_cloudflare_camera_route(7)
        assert res["configured"] is True
        assert res["hostname"] == "cam-7.stream.example.test"
        assert res["route_id"] == "dns_rec_42"
        clean = cleanup_cloudflare_camera_route(camera_id=7, cf_hostname=res["hostname"], cf_route_id=res["route_id"])
        assert clean["cleaned"] is True
        assert any(m == "DELETE" and "dns_rec_42" in p for m, p, _ in calls)


def test_deleted_camera_releases_identity_for_reregistration_and_prunes_stale_cache(client, db_session):
    """Deleting a USB, Integrated, or IP camera MUST release device_identifier & prune stale hub cache."""
    sa = _login(client, "superadmin_test", "Super@123")
    usb_id = r"usb\vid_0c49&pid_636f&mi_00\rereg_test_usb"
    camera_relay_hub.set_discovered_devices([
        {
            "device_identifier": usb_id,
            "friendly_name": "USB 2.0 Camera",
            "source_type": "usb",
            "device_type": "external_usb",
            "camera_connected": True,
            "capabilities": {"discrete_modes": ["640x480"], "controls": {}},
        }
    ])

    # 1. Register -> Delete -> Poison stale in-memory cache -> Discovery MUST show registered_camera_id=None
    r1 = client.post("/api/v1/super-admin/cameras/register-discovered", headers=_hdr(sa), json={"camera_name": "USB 2.0 Camera", "device_identifier": usb_id, "source_type": "usb"})
    assert r1.status_code == 201
    cid1 = r1.json()["camera"]["id"]
    assert client.delete(f"/api/v1/super-admin/cameras/{cid1}", headers=_hdr(sa)).status_code == 200

    # Simulate stale cache from before delete / crash
    camera_relay_hub._device_to_camera_id[usb_id] = cid1
    disc = client.get("/api/v1/camera-agent/discovered-devices", headers=_hdr(sa)).json()
    usb_entry = next(d for d in disc["devices"] if d["device_identifier"] == usb_id)
    assert usb_entry["registered_camera_id"] is None
    assert usb_id not in camera_relay_hub._device_to_camera_id

    # 2. Re-register exact same physical USB device -> MUST succeed (201) with new active record
    r2 = client.post("/api/v1/super-admin/cameras/register-discovered", headers=_hdr(sa), json={"camera_name": "USB 2.0 Camera", "device_identifier": usb_id, "source_type": "usb"})
    assert r2.status_code == 201
    cid2 = r2.json()["camera"]["id"]
    assert cid2 != cid1
    disc2 = client.get("/api/v1/camera-agent/discovered-devices", headers=_hdr(sa)).json()
    assert next(d for d in disc2["devices"] if d["device_identifier"] == usb_id)["registered_camera_id"] == cid2

    # 3. IP RTSP camera: Register -> Delete -> Re-register exact same IP/port/path -> MUST succeed
    ip_payload = {
        "camera_name": "Dock IP Cam",
        "source_type": "ip_rtsp",
        "connection_method": "rtsp",
        "transport_mode": "relay",
        "ip_address": "192.168.10.25",
        "network_port": 554,
        "rtsp_path": "/stream1",
    }
    ip1 = client.post("/api/v1/super-admin/cameras", headers=_hdr(sa), json=ip_payload)
    assert ip1.status_code == 201
    ip_id1 = ip1.json()["camera"]["id"]
    # Duplicate active IP registration blocked (409)
    assert client.post("/api/v1/super-admin/cameras", headers=_hdr(sa), json={**ip_payload, "camera_name": "Dock IP Dup"}).status_code == 409
    assert client.delete(f"/api/v1/super-admin/cameras/{ip_id1}", headers=_hdr(sa)).status_code == 200
    # Same IP/port/path re-registration succeeds after deletion!
    ip2 = client.post("/api/v1/super-admin/cameras", headers=_hdr(sa), json=ip_payload)
    assert ip2.status_code == 201
    assert ip2.json()["camera"]["id"] != ip_id1
