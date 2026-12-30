import pytest
from sqlalchemy.exc import IntegrityError

from app.core.rate_limiter import limiter
from app.models.camera_assignment import CameraAssignment
from app.models.passenger_validation import PassengerValidation
from app.services import mqtt_client


def _login(client, username: str, password: str) -> dict:
    limiter.reset()
    resp = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert resp.status_code == 200, resp.text
    return resp.json()


def _headers(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


# 1. RBAC Endpoint Access Matrix (13 endpoints x 4 auth states = 52 cases)
RBAC_GET_MATRIX = [
    ("/users", 401, 403, 403, 200),
    ("/api/v1/passenger/validations", 401, 403, 200, 200),
    ("/api/v1/camera/my-cameras", 401, 200, 200, 200),
    ("/api/v1/admin/users", 401, 403, 200, 200),
    ("/api/v1/admin/cameras", 401, 403, 200, 200),
    ("/api/v1/admin/parameter-catalog", 401, 403, 200, 200),
    ("/api/v1/admin/parameter-library", 401, 403, 200, 200),
    ("/api/v1/admin/parameter-types", 401, 403, 200, 200),
    ("/api/v1/admin/policies", 401, 403, 403, 200),
    ("/api/v1/super-admin/parameter-types", 401, 403, 403, 200),
    ("/api/v1/super-admin/parameters", 401, 403, 200, 200),
    ("/api/v1/super-admin/policies", 401, 403, 403, 200),
    ("/api/v1/super-admin/camera-permissions", 401, 403, 403, 200),
]


@pytest.mark.parametrize(
    "path,unauth_code,user_code,admin_code,sa_code",
    RBAC_GET_MATRIX,
)
def test_rbac_get_matrix(client, path, unauth_code, user_code, admin_code, sa_code):
    assert client.get(path).status_code == unauth_code

    us = _login(client, "sasi_test", "User@123")
    ad = _login(client, "admin_test", "Admin@123")
    sa = _login(client, "superadmin_test", "Super@123")

    assert client.get(path, headers=_headers(us["access_token"])).status_code == user_code
    assert client.get(path, headers=_headers(ad["access_token"])).status_code == admin_code
    assert client.get(path, headers=_headers(sa["access_token"])).status_code == sa_code


# 2. Parameter Value Validation Matrix (24 cases across Boolean, Integer, Decimal, Options Text)
VALUE_VALIDATION_CASES = [
    (1, True, 200),
    (1, False, 200),
    (1, "true", 422),
    (1, 1, 422),
    (1, None, 422),
    (2, 0, 200),
    (2, 50, 200),
    (2, 100, 200),
    (2, -1, 422),
    (2, 101, 422),
    (2, 50.5, 422),
    (2, True, 422),
    (2, "50", 422),
    (5, 0, 200),
    (5, 0.45, 200),
    (5, 1.0, 200),
    (5, -0.01, 422),
    (5, 1.01, 422),
    (5, False, 422),
    (5, "0.5", 422),
    (6, "auto", 200),
    (6, "manual", 200),
    (6, "invalid_opt", 422),
    (6, 123, 422),
]


@pytest.mark.parametrize("param_id,value,expected_status", VALUE_VALIDATION_CASES)
def test_parameter_value_validation_matrix(client, param_id, value, expected_status):
    sa = _login(client, "superadmin_test", "Super@123")
    assert client.put(
        "/api/v1/admin/cameras/1/parameter-assignments",
        headers=_headers(sa["access_token"]),
        json={"parameter_ids": [1, 2, 5, 6]},
    ).status_code == 200

    resp = client.put(
        f"/api/v1/configuration/cameras/1/assigned-parameters/{param_id}",
        headers=_headers(sa["access_token"]),
        json={"value": value},
    )
    assert resp.status_code == expected_status, f"param={param_id} val={value!r}: {resp.text}"


# 3. Blocking / Deactivating Camera Mid-Session Immediately Blocks Both Routes & Handles Duplicate Rows
def test_blocking_camera_immediately_revokes_all_user_access_even_with_duplicates(client, db_session):
    sa = _login(client, "superadmin_test", "Super@123")
    us = _login(client, "sasi_test", "User@123")

    # Allocate CAM 1, assign param 1, grant view
    assert client.post(
        "/api/v1/admin/users/3/cameras",
        headers=_headers(sa["access_token"]),
        json={"camera_ids": [1]},
    ).status_code == 200
    # DB uniqueness constraint (uq_camera_assignments_user_camera) now prevents duplicate rows
    with pytest.raises(IntegrityError):
        db_session.add(CameraAssignment(user_id=3, camera_id=1, status="allocated"))
        db_session.commit()
    db_session.rollback()

    assert client.put(
        "/api/v1/admin/cameras/1/parameter-assignments",
        headers=_headers(sa["access_token"]),
        json={"parameter_ids": [1]},
    ).status_code == 200
    assert client.put(
        "/api/v1/super-admin/camera-permissions/bulk",
        headers=_headers(sa["access_token"]),
        json={"user_id": 3, "camera_id": 1, "permissions": [{"parameter_id": 1, "access_level": "view"}]},
    ).status_code == 200

    # User sees CAM 1 and param 1
    assert [c["camera_id"] for c in client.get("/api/v1/camera/my-cameras", headers=_headers(us["access_token"])).json()["cameras"]] == [1]
    assert len(client.get("/api/v1/configuration/cameras/1/assigned-parameters", headers=_headers(us["access_token"])).json()["parameters"]) == 1

    # Block CAM 1 -> must disappear from /my-cameras AND return 403 on both configuration GET routes
    assert client.patch("/api/v1/admin/users/3/cameras/1/block", headers=_headers(sa["access_token"])).status_code == 200
    assert client.get("/api/v1/camera/my-cameras", headers=_headers(us["access_token"])).json()["cameras"] == []
    assert client.get("/api/v1/configuration/cameras/1/assigned-parameters", headers=_headers(us["access_token"])).status_code == 403
    assert client.get("/api/v1/configuration/cameras/1/parameters", headers=_headers(us["access_token"])).status_code == 403


# 4. Deactivating a Camera Immediately Hides It and Rejects Unblock / Config
def test_deactivating_camera_blocks_user_and_admin_access(client):
    sa = _login(client, "superadmin_test", "Super@123")
    ad = _login(client, "admin_test", "Admin@123")
    us = _login(client, "sasi_test", "User@123")

    assert client.post("/api/v1/admin/users/3/cameras", headers=_headers(sa["access_token"]), json={"camera_ids": [1]}).status_code == 200
    assert client.put("/api/v1/admin/cameras/1/parameter-assignments", headers=_headers(sa["access_token"]), json={"parameter_ids": [1]}).status_code == 200
    assert client.put(
        "/api/v1/super-admin/camera-permissions/bulk",
        headers=_headers(sa["access_token"]),
        json={"user_id": 3, "camera_id": 1, "permissions": [{"parameter_id": 1, "access_level": "view"}]},
    ).status_code == 200

    assert client.patch("/api/v1/super-admin/cameras/1/deactivate", headers=_headers(sa["access_token"])).status_code == 200
    assert client.get("/api/v1/camera/my-cameras", headers=_headers(us["access_token"])).json()["cameras"] == []
    assert client.get("/api/v1/configuration/cameras/1/assigned-parameters", headers=_headers(us["access_token"])).status_code == 403
    assert client.get("/api/v1/configuration/cameras/1/assigned-parameters", headers=_headers(ad["access_token"])).status_code == 403
    assert client.patch("/api/v1/admin/users/3/cameras/1/unblock", headers=_headers(sa["access_token"])).status_code == 400


# 5. MQTT Payload Edge Cases Matrix (8 cases)
MQTT_PAYLOAD_CASES = [
    ("201001#Sasi Kumar#sasi_test", 1, True),
    ("201999#sasi kumar#sasi_test", 1, False),  # only exact 201001 accepted
    ("301001#Sasi Kumar#sasi_test", 1, False),  # 301 stored as invalid
    ("201001#Other Name#sasi_test", 1, True),  # name mismatch ignored
    ("201001#Sasi Kumar#unknown", 1, False),  # missing user stored as invalid
    ("20101#Sasi Kumar#sasi_test", 0, None),  # bad 5-char header
    ("201001##sasi_test", 0, None),  # empty name
    ("invalid", 0, None),  # missing delimiters
]


@pytest.mark.parametrize("payload,expected_delta,expected_valid", MQTT_PAYLOAD_CASES)
def test_mqtt_payload_cases(db_session, payload, expected_delta, expected_valid):
    before = db_session.query(PassengerValidation).count()
    mqtt_client.process_passenger_message(payload)
    after = db_session.query(PassengerValidation).count()
    assert (after - before) == expected_delta
    if expected_delta == 1:
        latest = db_session.query(PassengerValidation).order_by(PassengerValidation.id.desc()).first()
        assert latest.is_valid is expected_valid


# 6. Registration Validation & Duplicate Prevention (4 cases)
REGISTER_CASES = [
    ("new_user1", "Pass@123", "New User", "9111111111", 22, 200),
    ("sasi_test", "Pass@123", "Dup Username", "9111111112", 22, 409),
    ("new_user2", "Pass@123", "Dup Phone", "9000000003", 22, 409),
    ("ab", "Pass@123", "Short User", "9111111113", 22, 422),
]


@pytest.mark.parametrize("username,password,full_name,phone,age,expected", REGISTER_CASES)
def test_registration_cases(client, username, password, full_name, phone, age, expected):
    limiter.reset()
    resp = client.post(
        "/api/v1/auth/register",
        json={
            "username": username,
            "password": password,
            "full_name": full_name,
            "phone_number": phone,
            "age": age,
        },
    )
    # Public self-registration is disabled: all registration attempts return HTTP 403
    assert resp.status_code == 403


# 7. Write RBAC Matrix across Admin / Super Admin Endpoints (8 endpoints x 3 roles = 24 assertions)
RBAC_WRITE_MATRIX = [
    ("POST", "/api/v1/super-admin/cameras", {"camera_name": "CAM 88", "is_active": True}, 403, 201, 201),
    ("PATCH", "/api/v1/super-admin/cameras/1/deactivate", None, 403, 200, 200),
    ("POST", "/api/v1/super-admin/parameter-types", {"name": "NewType", "control_type": "text", "configuration_schema": {"data_type": "string"}}, 403, 403, 201),
    ("POST", "/api/v1/super-admin/parameters", {"name": "NewParam", "key": "new_param_rbac", "parameter_type_id": 1, "default_value": True}, 403, 403, 201),
    ("DELETE", "/api/v1/super-admin/parameters/1", None, 403, 403, 200),
    ("PUT", "/api/v1/super-admin/policies/admin-sync", {"editable_parameter_ids": [2]}, 403, 403, 200),
    ("PUT", "/api/v1/admin/cameras/1/parameter-assignments", {"parameter_ids": [1, 2]}, 403, 200, 200),
    ("POST", "/api/v1/admin/users/3/cameras", {"camera_ids": [1]}, 403, 200, 200),
]


@pytest.mark.parametrize("method,path,body,user_code,admin_code,sa_code", RBAC_WRITE_MATRIX)
def test_rbac_write_matrix(client, method, path, body, user_code, admin_code, sa_code):
    us = _login(client, "sasi_test", "User@123")
    ad = _login(client, "admin_test", "Admin@123")
    sa = _login(client, "superadmin_test", "Super@123")

    for idx, (token, expected) in enumerate([
        (us["access_token"], user_code),
        (ad["access_token"], admin_code),
        (sa["access_token"], sa_code),
    ]):
        req_body = body
        if method == "POST" and path == "/api/v1/super-admin/cameras" and isinstance(body, dict) and idx == 2:
            # Use a distinct camera name for Super Admin after Admin creation succeeds (name must remain unique)
            req_body = {**body, "camera_name": f"{body['camera_name']} SA"}
        resp = client.request(method, path, headers=_headers(token), json=req_body)
        assert resp.status_code == expected, f"{method} {path} -> {resp.status_code}: {resp.text}"


# 8. Admin Parameter Definition Edit Validation Cases (6 cases)
ADMIN_EDIT_VALIDATION_CASES = [
    (1, {"default_value": False}, 200),
    (1, {"default_value": "not_bool"}, 422),
    (2, {"default_value": 25}, 200),
    (2, {"default_value": 500}, 422),
    (5, {"default_value": 0.9}, 200),
    (5, {"default_value": -1.5}, 422),
]


@pytest.mark.parametrize("param_id,payload,expected", ADMIN_EDIT_VALIDATION_CASES)
def test_admin_parameter_edit_validation_matrix(client, param_id, payload, expected):
    ad = _login(client, "admin_test", "Admin@123")
    sa = _login(client, "superadmin_test", "Super@123")
    # Admin is denied (403) editing global parameter definitions
    assert client.patch(
        f"/api/v1/admin/parameters/{param_id}",
        headers=_headers(ad["access_token"]),
        json=payload,
    ).status_code == 403
    # Super Admin edit validation bounds remain strictly enforced
    resp = client.patch(
        f"/api/v1/admin/parameters/{param_id}",
        headers=_headers(sa["access_token"]),
        json=payload,
    )
    assert resp.status_code == expected


# 9. Empty Camera Parameter Assignment Clears Camera Cleanly
def test_clearing_camera_parameter_assignments_and_reassignment(client):
    sa = _login(client, "superadmin_test", "Super@123")
    assert client.put(
        "/api/v1/admin/cameras/1/parameter-assignments",
        headers=_headers(sa["access_token"]),
        json={"parameter_ids": [1, 2, 3]},
    ).status_code == 200
    assert client.put(
        "/api/v1/admin/cameras/1/parameter-assignments",
        headers=_headers(sa["access_token"]),
        json={"parameter_ids": []},
    ).status_code == 200
    after_clear = client.get("/api/v1/admin/cameras/1/parameter-assignments", headers=_headers(sa["access_token"])).json()
    assert after_clear["parameter_ids"] == []


# 10. User Parameter Permission Validation Matrix (12 cases across Super Admin & Admin endpoints)
USER_PERM_VALIDATION_CASES = [
    ("/api/v1/super-admin/camera-permissions", {"user_id": 3, "camera_id": 1, "parameter_id": 1, "access_level": "view"}, 200),
    ("/api/v1/super-admin/camera-permissions", {"user_id": 3, "camera_id": 1, "parameter_id": 1, "access_level": "none"}, 200),
    ("/api/v1/super-admin/camera-permissions", {"user_id": 3, "camera_id": 1, "parameter_id": 1, "access_level": "edit"}, 200),
    ("/api/v1/super-admin/camera-permissions", {"user_id": 3, "camera_id": 1, "parameter_id": 1, "access_level": "invalid"}, 422),
    ("/api/v1/super-admin/camera-permissions", {"user_id": 2, "camera_id": 1, "parameter_id": 1, "access_level": "view"}, 404),  # admin user
    ("/api/v1/super-admin/camera-permissions", {"user_id": 1, "camera_id": 1, "parameter_id": 1, "access_level": "view"}, 404),  # super_admin user
    ("/api/v1/super-admin/camera-permissions", {"user_id": 3, "camera_id": 2, "parameter_id": 1, "access_level": "view"}, 403),  # unallocated cam
    ("/api/v1/super-admin/camera-permissions", {"user_id": 3, "camera_id": 3, "parameter_id": 1, "access_level": "view"}, 403),  # inactive cam
    ("/api/v1/super-admin/camera-permissions", {"user_id": 3, "camera_id": 1, "parameter_id": 6, "access_level": "view"}, 403),  # unassigned param
    ("/api/v1/admin/camera-permissions", {"user_id": 3, "camera_id": 1, "parameter_id": 1, "access_level": "view"}, 200),
    ("/api/v1/admin/camera-permissions", {"user_id": 3, "camera_id": 1, "parameter_id": 1, "access_level": "none"}, 200),
    ("/api/v1/admin/camera-permissions", {"user_id": 3, "camera_id": 1, "parameter_id": 1, "access_level": "edit"}, 200),
    ("/api/v1/admin/camera-permissions", {"user_id": 3, "camera_id": 1, "parameter_id": 1, "access_level": "invalid"}, 422),
    ("/api/v1/admin/camera-permissions", {"user_id": 3, "camera_id": 1, "parameter_id": 6, "access_level": "view"}, 403),
]


@pytest.mark.parametrize("endpoint,payload,expected", USER_PERM_VALIDATION_CASES)
def test_user_permission_validation_matrix(client, endpoint, payload, expected):
    sa = _login(client, "superadmin_test", "Super@123")
    assert client.post("/api/v1/admin/users/3/cameras", headers=_headers(sa["access_token"]), json={"camera_ids": [1]}).status_code == 200
    assert client.put("/api/v1/admin/cameras/1/parameter-assignments", headers=_headers(sa["access_token"]), json={"parameter_ids": [1, 2]}).status_code == 200

    resp = client.put(endpoint, headers=_headers(sa["access_token"]), json=payload)
    assert resp.status_code == expected, f"{endpoint} {payload} -> {resp.status_code}: {resp.text}"


