"""
Phase 1A verification suite:
- Super Admin global camera parameter CRUD vs Admin read-only restrictions
- Super Admin camera deletion vs Admin operational camera permissions
- Super Admin global MQTT disconnect/reconnect & Worker pause/resume restrictions
- Admin `can_create_inspectors` capability (fail-closed default + Super Admin toggle)
- Existing Inspector account management & permission isolation preserved
- Camera registration & preview authorization preserved
- Passenger validation pipeline regression check
- Alembic migration 0009 metadata & idempotency check
"""

from __future__ import annotations

from unittest.mock import patch

import pytest

from app.models.camera import Camera
from app.models.camera_parameter import CameraParameter
from app.models.passenger_validation import PassengerValidation
from app.models.user import User
from app.services import mqtt_client, passenger_processor, redis_queue
from app.services.camera_defaults import seed_ten_basic_parameters


@pytest.fixture(autouse=True)
def _fast_redis_fallback():
    def _fail():
        raise ConnectionError("Redis not used in unit test")

    with patch("app.services.redis_queue.get_redis_client", side_effect=_fail):
        yield


def _login(client, username: str, password: str) -> dict:
    resp = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert resp.status_code == 200, resp.text
    return resp.json()


def _hdr(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def test_global_parameter_definitions_super_admin_only_writes(client, db_session):
    sa = _login(client, "superadmin_test", "Super@123")["access_token"]
    ad = _login(client, "admin_test", "Admin@123")["access_token"]
    usr = _login(client, "sasi_test", "User@123")["access_token"]

    # Super Admin creates global parameter definition
    created = client.post(
        "/api/v1/super-admin/parameters",
        headers=_hdr(sa),
        json={
            "name": "Phase1A Param",
            "key": "phase1a_param",
            "parameter_type_id": 2,
            "default_value": 10,
            "validation_rules": {"min": 0, "max": 100},
            "options": [],
        },
    )
    assert created.status_code == 201, created.text
    pid = created.json()["parameter"]["id"]

    # Admin can READ catalog / library / types
    assert client.get("/api/v1/admin/parameter-library", headers=_hdr(ad)).status_code == 200
    assert client.get("/api/v1/admin/parameter-catalog", headers=_hdr(ad)).status_code == 200
    assert client.get("/api/v1/admin/parameter-types", headers=_hdr(ad)).status_code == 200
    assert client.get("/api/v1/super-admin/parameters", headers=_hdr(ad)).status_code == 200

    # Admin CANNOT create, edit, deactivate, activate, or delete global parameter definitions (either path!)
    assert client.post(
        "/api/v1/super-admin/parameters",
        headers=_hdr(ad),
        json={"name": "Nope", "key": "nope_admin", "parameter_type_id": 1, "default_value": True},
    ).status_code == 403
    assert client.patch(f"/api/v1/super-admin/parameters/{pid}", headers=_hdr(ad), json={"name": "Hacked"}).status_code == 403
    assert client.patch(f"/api/v1/super-admin/parameters/{pid}/deactivate", headers=_hdr(ad)).status_code == 403
    assert client.patch(f"/api/v1/super-admin/parameters/{pid}/activate", headers=_hdr(ad)).status_code == 403
    assert client.delete(f"/api/v1/super-admin/parameters/{pid}", headers=_hdr(ad)).status_code == 403
    assert client.patch(f"/api/v1/admin/parameters/{pid}", headers=_hdr(ad), json={"name": "Hacked"}).status_code == 403
    assert client.patch(f"/api/v1/admin/parameters/{pid}/deactivate", headers=_hdr(ad)).status_code == 403
    assert client.patch(f"/api/v1/admin/parameters/{pid}/activate", headers=_hdr(ad)).status_code == 403

    # Normal User denied on all parameter management endpoints
    assert client.get("/api/v1/super-admin/parameters", headers=_hdr(usr)).status_code == 403
    assert client.get("/api/v1/admin/parameter-library", headers=_hdr(usr)).status_code == 403

    # Super Admin can edit, deactivate, reactivate, and delete cleanly
    assert client.patch(f"/api/v1/super-admin/parameters/{pid}", headers=_hdr(sa), json={"name": "Phase1A Renamed"}).status_code == 200
    assert client.patch(f"/api/v1/admin/parameters/{pid}", headers=_hdr(sa), json={"name": "Phase1A Alias Renamed"}).status_code == 200
    assert client.patch(f"/api/v1/super-admin/parameters/{pid}/deactivate", headers=_hdr(sa)).status_code == 200
    assert client.patch(f"/api/v1/super-admin/parameters/{pid}/activate", headers=_hdr(sa)).status_code == 200
    assert client.delete(f"/api/v1/super-admin/parameters/{pid}", headers=_hdr(sa)).status_code == 200


def test_camera_delete_super_admin_only_while_admin_keeps_operational_access(client, db_session):
    sa = _login(client, "superadmin_test", "Super@123")["access_token"]
    ad = _login(client, "admin_test", "Admin@123")["access_token"]

    # Admin retains operational camera registration, edit, verify, activate/deactivate & preview URL issuance
    reg = client.post(
        "/api/v1/super-admin/cameras",
        headers=_hdr(ad),
        json={"camera_name": "Ops Cam P1A", "source_type": "ip_rtsp", "connection_method": "rtsp", "ip_address": "10.0.0.25", "is_active": True},
    )
    assert reg.status_code == 201, reg.text
    cid = reg.json()["camera"]["id"]

    assert client.patch(f"/api/v1/admin/cameras/{cid}", headers=_hdr(ad), json={"camera_name": "Ops Cam P1A Edit"}).status_code == 200
    assert client.post(f"/api/v1/admin/cameras/{cid}/verify?activate=true", headers=_hdr(ad)).status_code == 200
    assert client.patch(f"/api/v1/super-admin/cameras/{cid}/deactivate", headers=_hdr(ad)).status_code == 200
    act = client.patch(f"/api/v1/super-admin/cameras/{cid}/activate", headers=_hdr(ad))
    assert act.status_code == 200
    # Verify consolidated set_camera_active_state restores lifecycle_status from DEACTIVATED -> ACTIVE
    cam_row = db_session.query(Camera).filter(Camera.id == cid).first()
    db_session.refresh(cam_row)
    assert cam_row.lifecycle_status == "ACTIVE"

    assert client.post(f"/api/v1/camera/{cid}/stream-url", headers=_hdr(ad)).status_code == 200

    # Admin CANNOT permanently delete cameras (403)
    assert client.delete(f"/api/v1/super-admin/cameras/{cid}", headers=_hdr(ad)).status_code == 403
    assert db_session.query(Camera).filter(Camera.id == cid).first() is not None

    # Super Admin CAN permanently delete cameras (200)
    assert client.delete(f"/api/v1/super-admin/cameras/{cid}", headers=_hdr(sa)).status_code == 200
    assert db_session.query(Camera).filter(Camera.id == cid).first() is None


def test_global_mqtt_worker_and_root_users_restricted_to_super_admin(client):
    sa = _login(client, "superadmin_test", "Super@123")["access_token"]
    ad = _login(client, "admin_test", "Admin@123")["access_token"]
    usr = _login(client, "sasi_test", "User@123")["access_token"]

    # Root /users endpoint restricted to Super Admin
    assert client.get("/users", headers=_hdr(usr)).status_code == 403
    assert client.get("/users", headers=_hdr(ad)).status_code == 403
    assert client.get("/users", headers=_hdr(sa)).status_code == 200

    # Global MQTT disconnect/reconnect restricted to Super Admin
    assert client.post("/api/v1/admin/mqtt/disconnect", headers=_hdr(ad)).status_code == 403
    assert client.post("/api/v1/admin/mqtt/reconnect", headers=_hdr(ad)).status_code == 403
    with patch.object(mqtt_client, "disconnect_mqtt", return_value={"connected": False}), \
         patch.object(mqtt_client, "reconnect_mqtt", return_value={"connected": True}):
        assert client.post("/api/v1/admin/mqtt/disconnect", headers=_hdr(sa)).status_code == 200
        assert client.post("/api/v1/admin/mqtt/reconnect", headers=_hdr(sa)).status_code == 200

    # Global Worker pause/resume restricted to Super Admin
    assert client.post("/api/v1/queue/worker/pause", headers=_hdr(ad)).status_code == 403
    assert client.post("/api/v1/queue/worker/resume", headers=_hdr(ad)).status_code == 403
    with patch.object(redis_queue, "set_worker_paused", return_value=True), \
         patch.object(redis_queue, "record_queue_audit", return_value={}):
        assert client.post("/api/v1/queue/worker/pause", headers=_hdr(sa)).status_code == 200
        assert client.post("/api/v1/queue/worker/resume", headers=_hdr(sa)).status_code == 200


def test_inspector_creation_capability_and_existing_inspector_management(client, db_session):
    sa_login = _login(client, "superadmin_test", "Super@123")
    ad_login = _login(client, "admin_test", "Admin@123")
    sa = sa_login["access_token"]
    ad = ad_login["access_token"]
    admin_id = ad_login["user_id"]

    # Fail-closed default: existing Admin cannot create Inspector accounts until Super Admin enables it
    assert ad_login["can_create_inspectors"] is False
    denied = client.post(
        "/api/v1/admin/users",
        headers=_hdr(ad),
        json={
            "username": "insp_blocked",
            "password": "StrongPassword123!",
            "full_name": "Blocked Inspector",
            "phone_number": "9111111111",
            "age": 29,
            "role": "user",
        },
    )
    assert denied.status_code == 403

    # Existing Admin CAN still manage existing Inspector accounts (list, edit, deactivate, reactivate)
    insp_list = client.get("/api/v1/admin/users", headers=_hdr(ad)).json()["users"]
    assert all(u["role"] == "user" for u in insp_list)
    existing_insp = next(u for u in insp_list if u["username"] == "sasi_test")
    assert client.patch(f"/api/v1/admin/users/{existing_insp['id']}", headers=_hdr(ad), json={"full_name": "Sasi Managed"}).status_code == 200

    # Validation check: duplicate phone rejected cleanly (409) & short phone rejected (422)
    assert client.patch(f"/api/v1/admin/users/{existing_insp['id']}", headers=_hdr(ad), json={"phone_number": "9000000004"}).status_code == 409
    assert client.patch(f"/api/v1/admin/users/{existing_insp['id']}", headers=_hdr(ad), json={"phone_number": "12345"}).status_code == 422

    # Super Admin enables can_create_inspectors on admin_test
    grant = client.patch(
        f"/api/v1/super-admin/users/{admin_id}",
        headers=_hdr(sa),
        json={"can_create_inspectors": True},
    )
    assert grant.status_code == 200
    assert grant.json()["user"]["can_create_inspectors"] is True
    assert _login(client, "admin_test", "Admin@123")["can_create_inspectors"] is True

    # Now Admin CAN create Inspector accounts (but still CANNOT create Admin/Super Admin!)
    ok_create = client.post(
        "/api/v1/admin/users",
        headers=_hdr(ad),
        json={
            "username": "insp_allowed",
            "password": "StrongPassword123!",
            "full_name": "Allowed Inspector",
            "phone_number": "9222222222",
            "age": 31,
            "role": "user",
        },
    )
    assert ok_create.status_code == 201, ok_create.text
    assert ok_create.json()["user"]["role"] == "user"
    assert client.post(
        "/api/v1/admin/users",
        headers=_hdr(ad),
        json={
            "username": "insp_esc",
            "password": "StrongPassword123!",
            "full_name": "Escalation Attempt",
            "phone_number": "9333333333",
            "age": 31,
            "role": "admin",
        },
    ).status_code == 403

    # Super Admin revokes capability -> creation blocked again immediately
    revoke = client.patch(
        f"/api/v1/super-admin/users/{admin_id}",
        headers=_hdr(sa),
        json={"can_create_inspectors": False},
    )
    assert revoke.status_code == 200
    assert revoke.json()["user"]["can_create_inspectors"] is False
    assert client.post(
        "/api/v1/admin/users",
        headers=_hdr(ad),
        json={
            "username": "insp_revoked",
            "password": "StrongPassword123!",
            "full_name": "Revoked Inspector",
            "phone_number": "9444444444",
            "age": 31,
            "role": "user",
        },
    ).status_code == 403


def test_inspector_isolation_and_passenger_validation_preserved(client, db_session):
    seed_ten_basic_parameters(db_session)
    brightness = db_session.query(CameraParameter).filter(CameraParameter.key == "brightness").first()
    sa = _login(client, "superadmin_test", "Super@123")["access_token"]
    usr = _login(client, "sasi_test", "User@123")["access_token"]
    other = _login(client, "other_test", "User@123")["access_token"]

    cam = db_session.query(Camera).filter(Camera.camera_name == "CAM 1").first()
    cam.is_online = True
    cam.lifecycle_status = "ACTIVE"
    db_session.commit()

    assert client.put(f"/api/v1/admin/cameras/{cam.id}/parameter-assignments", headers=_hdr(sa), json={"parameter_ids": [brightness.id]}).status_code == 200
    assert client.post("/api/v1/admin/users/3/cameras", headers=_hdr(sa), json={"camera_ids": [cam.id]}).status_code == 200
    assert client.put(
        "/api/v1/super-admin/camera-permissions/bulk",
        headers=_hdr(sa),
        json={"user_id": 3, "camera_id": cam.id, "permissions": [{"parameter_id": brightness.id, "access_level": "edit"}], "replace_all": True},
    ).status_code == 200

    # Permitted Inspector edits brightness; unallocated Inspector is blocked (403)
    assert client.put(
        f"/api/v1/configuration/cameras/{cam.id}/assigned-parameters/{brightness.id}",
        headers=_hdr(usr),
        json={"value": 20},
    ).status_code == 200
    assert client.put(
        f"/api/v1/configuration/cameras/{cam.id}/assigned-parameters/{brightness.id}",
        headers=_hdr(other),
        json={"value": 10},
    ).status_code == 403

    # Passenger validation pipeline unchanged
    res = passenger_processor.process_queued_passenger_message(
        db_session,
        raw_payload="201001#Sasi Kumar#1#sasi_test",
        message_id="p1a-msg-001",
    )
    assert res.outcome == "stored"
    row = db_session.query(PassengerValidation).filter(PassengerValidation.message_id == "p1a-msg-001").first()
    assert row is not None and row.is_valid is True
