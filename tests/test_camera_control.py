from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock, patch

import jwt

from app.core.config import settings
from app.models.configuration_log import ConfigurationLog
from app.models.passenger_validation import PassengerValidation
from app.services import mqtt_client


def _login(client, username: str, password: str) -> dict:
    resp = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert resp.status_code == 200, resp.text
    return resp.json()


def _headers(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def test_auth_login_refresh_logout_and_expired_token(client):
    # Invalid login
    bad = client.post("/api/v1/auth/login", json={"username": "sasi_test", "password": "wrong"})
    assert bad.status_code == 401

    # Protected endpoint without token
    unauth = client.get("/api/v1/camera/my-cameras")
    assert unauth.status_code == 401

    # Expired token rejected
    expired_payload = {
        "sub": "3",
        "type": "access",
        "jti": "expired-jti",
        "iat": datetime.now(timezone.utc) - timedelta(hours=2),
        "exp": datetime.now(timezone.utc) - timedelta(hours=1),
    }
    expired_token = jwt.encode(expired_payload, settings.JWT_SECRET, algorithm="HS256")
    assert client.get("/api/v1/camera/my-cameras", headers=_headers(expired_token)).status_code == 401

    # Valid login + refresh rotation + logout
    tokens = _login(client, "sasi_test", "User@123")
    refreshed = client.post("/api/v1/auth/refresh", json={"refresh_token": tokens["refresh_token"]})
    assert refreshed.status_code == 200
    new_tokens = refreshed.json()
    assert new_tokens["access_token"] != tokens["access_token"]

    # Reusing old refresh token must fail
    reuse = client.post("/api/v1/auth/refresh", json={"refresh_token": tokens["refresh_token"]})
    assert reuse.status_code == 401

    # Logout revokes remaining active refresh tokens
    logout = client.post("/api/v1/auth/logout", headers=_headers(new_tokens["access_token"]))
    assert logout.status_code == 200
    after_logout = client.post("/api/v1/auth/refresh", json={"refresh_token": new_tokens["refresh_token"]})
    assert after_logout.status_code == 401


def test_role_access_restrictions(client):
    sa = _login(client, "superadmin_test", "Super@123")
    ad = _login(client, "admin_test", "Admin@123")
    us = _login(client, "sasi_test", "User@123")

    # Normal user cannot access PII / admin / super-admin endpoints
    assert client.get("/users", headers=_headers(us["access_token"])).status_code == 403
    assert client.get("/api/v1/passenger/validations", headers=_headers(us["access_token"])).status_code == 403
    assert client.get("/api/v1/admin/users", headers=_headers(us["access_token"])).status_code == 403
    assert client.get("/api/v1/super-admin/parameters", headers=_headers(us["access_token"])).status_code == 403

    # Admin can read operational & parameter library endpoints, cannot access global user dump, policies, or mutate global parameter definitions
    assert client.get("/users", headers=_headers(ad["access_token"])).status_code == 403
    assert client.get("/users", headers=_headers(sa["access_token"])).status_code == 200
    assert client.get("/api/v1/passenger/validations", headers=_headers(ad["access_token"])).status_code == 200
    assert client.get("/api/v1/super-admin/policies", headers=_headers(ad["access_token"])).status_code == 403
    assert client.get("/api/v1/admin/policies", headers=_headers(ad["access_token"])).status_code == 403
    assert client.get("/api/v1/super-admin/parameters", headers=_headers(ad["access_token"])).status_code == 200
    assert client.post(
        "/api/v1/super-admin/parameters",
        headers=_headers(ad["access_token"]),
        json={"name": "Admin Param", "key": "admin_param_key", "parameter_type_id": 1, "default_value": True},
    ).status_code == 403
    sa_param = client.post(
        "/api/v1/super-admin/parameters",
        headers=_headers(sa["access_token"]),
        json={"name": "SA Param", "key": "sa_param_key", "parameter_type_id": 1, "default_value": True},
    )
    assert sa_param.status_code == 201
    sa_param_id = sa_param.json()["parameter"]["id"]
    assert client.delete(f"/api/v1/super-admin/parameters/{sa_param_id}", headers=_headers(ad["access_token"])).status_code == 403
    assert client.delete(f"/api/v1/super-admin/parameters/{sa_param_id}", headers=_headers(sa["access_token"])).status_code == 200
    assert client.get("/api/v1/super-admin/parameters", headers=_headers(sa["access_token"])).status_code == 200


def test_camera_allocation_block_unblock_and_isolation(client):
    sa = _login(client, "superadmin_test", "Super@123")
    us = _login(client, "sasi_test", "User@123")
    other = _login(client, "other_test", "User@123")

    # Cannot allocate camera to admin
    bad_role = client.post(
        "/api/v1/admin/users/2/cameras",
        headers=_headers(sa["access_token"]),
        json={"camera_ids": [1]},
    )
    assert bad_role.status_code == 400

    # Cannot allocate inactive camera (ID 3)
    bad_cam = client.post(
        "/api/v1/admin/users/3/cameras",
        headers=_headers(sa["access_token"]),
        json={"camera_ids": [3]},
    )
    assert bad_cam.status_code == 400

    # Allocate CAM 1 and CAM 2 to sasi_test (id 3)
    alloc = client.post(
        "/api/v1/admin/users/3/cameras",
        headers=_headers(sa["access_token"]),
        json={"camera_ids": [1, 2]},
    )
    assert alloc.status_code == 200

    user_cams = client.get("/api/v1/camera/my-cameras", headers=_headers(us["access_token"])).json()
    assert [c["camera_id"] for c in user_cams["cameras"]] == [1, 2]

    # Other user sees zero cameras
    other_cams = client.get("/api/v1/camera/my-cameras", headers=_headers(other["access_token"])).json()
    assert other_cams["cameras"] == []

    # Block CAM 2 -> disappears from user's active cameras
    assert client.patch("/api/v1/admin/users/3/cameras/2/block", headers=_headers(sa["access_token"])).status_code == 200
    after_block = client.get("/api/v1/camera/my-cameras", headers=_headers(us["access_token"])).json()
    assert [c["camera_id"] for c in after_block["cameras"]] == [1]

    # Unblock CAM 2 -> returns
    assert client.patch("/api/v1/admin/users/3/cameras/2/unblock", headers=_headers(sa["access_token"])).status_code == 200
    after_unblock = client.get("/api/v1/camera/my-cameras", headers=_headers(us["access_token"])).json()
    assert [c["camera_id"] for c in after_unblock["cameras"]] == [1, 2]


def test_parameter_library_validation_and_delete(client, db_session):
    sa = _login(client, "superadmin_test", "Super@123")
    ad = _login(client, "admin_test", "Admin@123")

    # Min/max rule check (using 'min' and 'max' keys as sent by frontend)
    invalid = client.post(
        "/api/v1/super-admin/parameters",
        headers=_headers(sa["access_token"]),
        json={
            "name": "Bounded",
            "key": "bounded_param",
            "parameter_type_id": 2,
            "default_value": 500,
            "validation_rules": {"min": 10, "max": 100},
            "options": [],
        },
    )
    assert invalid.status_code == 422

    created = client.post(
        "/api/v1/super-admin/parameters",
        headers=_headers(sa["access_token"]),
        json={
            "name": "Bounded",
            "key": "bounded_param",
            "parameter_type_id": 2,
            "default_value": 50,
            "validation_rules": {"min": 10, "max": 100},
            "options": [],
        },
    )
    assert created.status_code == 201
    param_id = created.json()["parameter"]["id"]

    # Admin CANNOT edit global parameter definitions (403); Super Admin validation bounds are strictly enforced (422)
    bad_admin_edit = client.patch(
        f"/api/v1/admin/parameters/{param_id}",
        headers=_headers(ad["access_token"]),
        json={"default_value": 999},
    )
    assert bad_admin_edit.status_code == 403
    bad_sa_edit = client.patch(
        f"/api/v1/admin/parameters/{param_id}",
        headers=_headers(sa["access_token"]),
        json={"default_value": 999},
    )
    assert bad_sa_edit.status_code == 422

    # Assign and configure parameter, then delete and verify logs survive with NULL parameter_id
    assert client.put(
        "/api/v1/admin/cameras/1/parameter-assignments",
        headers=_headers(sa["access_token"]),
        json={"parameter_ids": [param_id]},
    ).status_code == 200
    assert client.put(
        f"/api/v1/configuration/cameras/1/assigned-parameters/{param_id}",
        headers=_headers(sa["access_token"]),
        json={"value": 75},
    ).status_code == 200

    deleted = client.delete(f"/api/v1/super-admin/parameters/{param_id}", headers=_headers(sa["access_token"]))
    assert deleted.status_code == 200
    assert client.get(f"/api/v1/super-admin/parameters/{param_id}", headers=_headers(sa["access_token"])).status_code == 404

    logs = db_session.query(ConfigurationLog).all()
    assert len(logs) == 1
    assert logs[0].parameter_id is None


def test_camera_parameter_allocation_is_camera_specific(client):
    sa = _login(client, "superadmin_test", "Super@123")

    # Assign parameters 1..5 to CAM 1, only 6 to CAM 2
    r1 = client.put(
        "/api/v1/admin/cameras/1/parameter-assignments",
        headers=_headers(sa["access_token"]),
        json={"parameter_ids": [1, 2, 3, 4, 5]},
    )
    assert r1.status_code == 200

    r2 = client.put(
        "/api/v1/admin/cameras/2/parameter-assignments",
        headers=_headers(sa["access_token"]),
        json={"parameter_ids": [6]},
    )
    assert r2.status_code == 200

    cam1 = client.get("/api/v1/admin/cameras/1/parameter-assignments", headers=_headers(sa["access_token"])).json()
    cam2 = client.get("/api/v1/admin/cameras/2/parameter-assignments", headers=_headers(sa["access_token"])).json()
    assert cam1["parameter_ids"] == [1, 2, 3, 4, 5]
    assert cam2["parameter_ids"] == [6]


def test_role_policy_admin_always_views_and_bulk_edit_toggle(client):
    sa = _login(client, "superadmin_test", "Super@123")
    ad = _login(client, "admin_test", "Admin@123")

    # Assign params 1, 2, 3 to CAM 1
    assert client.put(
        "/api/v1/admin/cameras/1/parameter-assignments",
        headers=_headers(sa["access_token"]),
        json={"parameter_ids": [1, 2, 3]},
    ).status_code == 200

    # Default full operational access: Admin with zero explicit camera scope immediately sees CAM 1
    # and all 3 parameters with can_edit=True (no manual policy rows required).
    view_resp = client.get("/api/v1/configuration/cameras/1/assigned-parameters", headers=_headers(ad["access_token"]))
    assert view_resp.status_code == 200
    params = view_resp.json()["parameters"]
    assert [p["parameter_id"] for p in params] == [1, 2, 3]
    assert all(p["can_edit"] is True for p in params)

    # Admin can immediately save camera default parameter values for params 2 and 3
    assert client.put(
        "/api/v1/configuration/cameras/1/assigned-parameters/2",
        headers=_headers(ad["access_token"]),
        json={"value": 80},
    ).status_code == 200
    assert client.put(
        "/api/v1/configuration/cameras/1/assigned-parameters/3",
        headers=_headers(ad["access_token"]),
        json={"value": 1280},
    ).status_code == 200

    # Role Access Policies remain strictly Super Admin-only
    assert client.get("/api/v1/super-admin/policies", headers=_headers(ad["access_token"])).status_code == 403
    assert client.get("/api/v1/admin/policies", headers=_headers(ad["access_token"])).status_code == 403
    assert client.put(
        "/api/v1/super-admin/policies",
        headers=_headers(ad["access_token"]),
        json={"parameter_ids": [1, 2], "role": "admin", "can_view": True, "can_edit": True},
    ).status_code == 403
    assert client.put(
        "/api/v1/super-admin/policies/admin-sync",
        headers=_headers(ad["access_token"]),
        json={"editable_parameter_ids": [3]},
    ).status_code == 403

    # Super Admin can still view and manage policy endpoints
    assert client.get("/api/v1/super-admin/policies", headers=_headers(sa["access_token"])).status_code == 200
    bulk = client.put(
        "/api/v1/super-admin/policies",
        headers=_headers(sa["access_token"]),
        json={"parameter_ids": [1, 2], "role": "admin", "can_view": True, "can_edit": True},
    )
    assert bulk.status_code == 200
    sync = client.put(
        "/api/v1/super-admin/policies/admin-sync",
        headers=_headers(sa["access_token"]),
        json={"editable_parameter_ids": [3]},
    )
    assert sync.status_code == 200
    assert sync.json()["editable_parameter_ids"] == [3]

    # Admin operational edit access remains enabled by default regardless of legacy policy toggles
    view_synced = client.get("/api/v1/configuration/cameras/1/assigned-parameters", headers=_headers(ad["access_token"])).json()
    assert {p["parameter_id"]: p["can_edit"] for p in view_synced["parameters"]} == {1: True, 2: True, 3: True}
    assert client.put(
        "/api/v1/configuration/cameras/1/assigned-parameters/2",
        headers=_headers(ad["access_token"]),
        json={"value": 70},
    ).status_code == 200


def test_user_five_parameter_permissions_and_readonly_dashboard(client):
    sa = _login(client, "superadmin_test", "Super@123")
    ad = _login(client, "admin_test", "Admin@123")
    us = _login(client, "sasi_test", "User@123")

    # Allocate CAM 1 (only) to sasi_test (id 3); assign 6 parameters to CAM 1
    assert client.post(
        "/api/v1/admin/users/3/cameras",
        headers=_headers(sa["access_token"]),
        json={"camera_ids": [1]},
    ).status_code == 200
    assert client.put(
        "/api/v1/admin/cameras/1/parameter-assignments",
        headers=_headers(sa["access_token"]),
        json={"parameter_ids": [1, 2, 3, 4, 5, 6]},
    ).status_code == 200

    # Default before any permission is set: user sees 0 parameters on CAM 1
    initial_user_view = client.get("/api/v1/configuration/cameras/1/assigned-parameters", headers=_headers(us["access_token"]))
    assert initial_user_view.status_code == 200
    assert initial_user_view.json()["parameters"] == []

    # User cannot access unallocated CAM 2
    assert client.get("/api/v1/configuration/cameras/2/assigned-parameters", headers=_headers(us["access_token"])).status_code == 403

    # Explicit 'edit' permission on non-visual hardware param (id 1) is still blocked for normal users (403)
    assert client.put(
        "/api/v1/super-admin/camera-permissions",
        headers=_headers(sa["access_token"]),
        json={"user_id": 3, "camera_id": 1, "parameter_id": 1, "access_level": "edit"},
    ).status_code == 200
    assert client.put(
        "/api/v1/configuration/cameras/1/assigned-parameters/1",
        headers=_headers(us["access_token"]),
        json={"value": False},
    ).status_code == 403
    # Other unassigned/view-only parameter remains forbidden
    assert client.put(
        "/api/v1/configuration/cameras/1/assigned-parameters/2",
        headers=_headers(us["access_token"]),
        json={"value": 50},
    ).status_code == 403
    # Scope CAM 1 to admin_test (id 2) for admin permission updates below
    assert client.post(
        "/api/v1/super-admin/admins/2/cameras",
        headers=_headers(sa["access_token"]),
        json={"camera_ids": [1]},
    ).status_code == 200

    # Reject permission for unallocated camera (403)
    assert client.put(
        "/api/v1/super-admin/camera-permissions/bulk",
        headers=_headers(sa["access_token"]),
        json={
            "user_id": 3,
            "camera_id": 2,
            "permissions": [{"parameter_id": 1, "access_level": "view"}],
        },
    ).status_code == 403

    # Reject permission for unassigned parameter (first assign only 1..5, reject 6 on CAM 2 after assigning CAM 2)
    assert client.post(
        "/api/v1/admin/users/3/cameras",
        headers=_headers(sa["access_token"]),
        json={"camera_ids": [2]},
    ).status_code == 200
    assert client.put(
        "/api/v1/super-admin/camera-permissions/bulk",
        headers=_headers(sa["access_token"]),
        json={
            "user_id": 3,
            "camera_id": 2,
            "permissions": [{"parameter_id": 1, "access_level": "view"}],
        },
    ).status_code == 403

    # Super Admin saves 5 View + 1 No-access on CAM 1 (with NO user role policy rows!)
    bulk_save = client.put(
        "/api/v1/super-admin/camera-permissions/bulk",
        headers=_headers(sa["access_token"]),
        json={
            "user_id": 3,
            "camera_id": 1,
            "permissions": [
                {"parameter_id": 1, "access_level": "view"},
                {"parameter_id": 2, "access_level": "view"},
                {"parameter_id": 3, "access_level": "view"},
                {"parameter_id": 4, "access_level": "view"},
                {"parameter_id": 5, "access_level": "view"},
                {"parameter_id": 6, "access_level": "none"},
            ],
        },
    )
    assert bulk_save.status_code == 200
    assert bulk_save.json()["updated_count"] == 6

    # Normal User dashboard endpoint returns all 5 'view' parameters and hides 'none' (id 6)
    user_params = client.get("/api/v1/configuration/cameras/1/assigned-parameters", headers=_headers(us["access_token"])).json()
    assert [p["parameter_id"] for p in user_params["parameters"]] == [1, 2, 3, 4, 5]
    assert all(p["can_edit"] is False for p in user_params["parameters"])

    # Normal User CANNOT modify parameter values via direct API call
    assert client.put(
        "/api/v1/configuration/cameras/1/assigned-parameters/1",
        headers=_headers(us["access_token"]),
        json={"value": False},
    ).status_code == 403

    # Admin can also update user permissions via /admin/camera-permissions/bulk
    admin_save = client.put(
        "/api/v1/admin/camera-permissions/bulk",
        headers=_headers(ad["access_token"]),
        json={
            "user_id": 3,
            "camera_id": 1,
            "permissions": [{"parameter_id": 5, "access_level": "none"}],
        },
    )
    assert admin_save.status_code == 200
    user_params_after = client.get("/api/v1/configuration/cameras/1/assigned-parameters", headers=_headers(us["access_token"])).json()
    assert [p["parameter_id"] for p in user_params_after["parameters"]] == [1, 2, 3, 4]

    # replace_all=True keeps ticked 'view'/'none' rows and deletes unticked parameters
    sync_save = client.put(
        "/api/v1/super-admin/camera-permissions/bulk",
        headers=_headers(sa["access_token"]),
        json={
            "user_id": 3,
            "camera_id": 1,
            "replace_all": True,
            "permissions": [
                {"parameter_id": 1, "access_level": "view"},
                {"parameter_id": 6, "access_level": "none"},
            ],
        },
    )
    assert sync_save.status_code == 200
    assert sync_save.json()["updated_count"] == 2
    perms_after_sync = client.get("/api/v1/super-admin/camera-permissions", headers=_headers(sa["access_token"])).json()["permissions"]
    cam1_perms = [p for p in perms_after_sync if p["user_id"] == 3 and p["camera_id"] == 1]
    assert {(p["parameter_id"], p["access_level"]) for p in cam1_perms} == {(1, "view"), (6, "none")}
    user_params_synced = client.get("/api/v1/configuration/cameras/1/assigned-parameters", headers=_headers(us["access_token"])).json()
    assert [p["parameter_id"] for p in user_params_synced["parameters"]] == [1]

    # replace_all=True with empty list clears all rows for this user and camera
    clear_save = client.put(
        "/api/v1/super-admin/camera-permissions/bulk",
        headers=_headers(sa["access_token"]),
        json={"user_id": 3, "camera_id": 1, "replace_all": True, "permissions": []},
    )
    assert clear_save.status_code == 200
    user_params_cleared = client.get("/api/v1/configuration/cameras/1/assigned-parameters", headers=_headers(us["access_token"])).json()
    assert user_params_cleared["parameters"] == []


def test_mqtt_message_processing_and_lifecycle(db_session):
    # Valid message for seeded user sasi_test ("Sasi Kumar")
    mqtt_client.process_passenger_message("201001#Sasi Kumar#sasi_test")
    # Invalid / rejected messages
    mqtt_client.process_passenger_message("301001#Sasi Kumar#sasi_test")
    mqtt_client.process_passenger_message("201001#Wrong Name#sasi_test")
    mqtt_client.process_passenger_message("201001#Ghost#no_such_user")
    mqtt_client.process_passenger_message("badformat")

    records = db_session.query(PassengerValidation).order_by(PassengerValidation.id.asc()).all()
    assert len(records) == 4
    assert records[0].bus_id == "001"
    assert records[0].username == "sasi_test"
    assert records[0].is_valid is True
    assert records[1].status_code == "301"
    assert records[1].is_valid is False
    assert records[2].status_code == "201"
    assert records[2].is_valid is True
    assert records[3].status_code == "201"
    assert records[3].is_valid is False
    assert records[3].validation_reason == "Username not found"

    # Test on_connect subscription and duplicate start_mqtt guard
    mock_client = MagicMock()
    mqtt_client.on_connect(mock_client, None, None, 0, None)
    mock_client.subscribe.assert_called_once_with(settings.MQTT_TOPIC, qos=settings.MQTT_QOS)

    with patch("app.services.mqtt_client.mqtt.Client", return_value=mock_client):
        mqtt_client.mqtt_client = None
        mqtt_client.start_mqtt()
        assert mqtt_client.mqtt_client is mock_client
        if mqtt_client.settings.MQTT_TLS_ENABLED:
            mock_client.tls_set.assert_called_once()
            mock_client.tls_insecure_set.assert_called_once_with(bool(mqtt_client.settings.MQTT_TLS_INSECURE))
        mock_client.connect_async.assert_called_once_with(
            mqtt_client.settings.MQTT_BROKER_HOST,
            mqtt_client.settings.MQTT_BROKER_PORT,
            keepalive=60,
        )
        # Second call does not create duplicate client
        mqtt_client.start_mqtt()
        mock_client.connect_async.assert_called_once()
        mqtt_client.stop_mqtt()
        assert mqtt_client.mqtt_client is None

    # Verify explicit TLS + port 8883 CA-validation configuration
    tls_mock = MagicMock()
    with (
        patch("app.services.mqtt_client.mqtt.Client", return_value=tls_mock),
        patch.object(mqtt_client.settings, "MQTT_BROKER_PORT", 8883),
        patch.object(mqtt_client.settings, "MQTT_TLS_ENABLED", True),
        patch.object(mqtt_client.settings, "MQTT_CA_CERTS", "/etc/mqtt/ca.crt"),
        patch.object(mqtt_client.settings, "MQTT_TLS_INSECURE", False),
    ):
        import ssl

        mqtt_client.mqtt_client = None
        mqtt_client.start_mqtt()
        tls_mock.tls_set.assert_called_once_with(
            ca_certs="/etc/mqtt/ca.crt",
            cert_reqs=ssl.CERT_REQUIRED,
            tls_version=ssl.PROTOCOL_TLS_CLIENT,
        )
        tls_mock.tls_insecure_set.assert_called_once_with(False)
        tls_mock.connect_async.assert_called_once_with(
            mqtt_client.settings.MQTT_BROKER_HOST,
            8883,
            keepalive=60,
        )
        status = mqtt_client.get_mqtt_status()
        assert status["broker_port"] == 8883
        assert status["tls_enabled"] is True
        mqtt_client.stop_mqtt()


def test_dynamic_cross_panel_updates_and_deactivation(client):
    """Verify Super Admin changes propagate dynamically to Admin and Normal User panels."""
    sa = _login(client, "superadmin_test", "Super@123")
    ad = _login(client, "admin_test", "Admin@123")
    us = _login(client, "sasi_test", "User@123")

    # 1. Super Admin allocates CAM 1 to sasi_test (id 3) and scopes CAM 1 to admin_test (id 2)
    assert client.post(
        "/api/v1/admin/users/3/cameras",
        headers=_headers(sa["access_token"]),
        json={"camera_ids": [1]},
    ).status_code == 200
    assert client.post(
        "/api/v1/super-admin/admins/2/cameras",
        headers=_headers(sa["access_token"]),
        json={"camera_ids": [1]},
    ).status_code == 200

    # 2. Super Admin assigns parameters 1..5 (including Decimal param 5) to CAM 1
    assert client.put(
        "/api/v1/admin/cameras/1/parameter-assignments",
        headers=_headers(sa["access_token"]),
        json={"parameter_ids": [1, 2, 3, 4, 5]},
    ).status_code == 200

    # 3. Super Admin grants Admin edit on param 5 only
    assert client.put(
        "/api/v1/super-admin/policies/admin-sync",
        headers=_headers(sa["access_token"]),
        json={"editable_parameter_ids": [5]},
    ).status_code == 200

    # 4. Super Admin grants sasi_test View only on param 5
    assert client.put(
        "/api/v1/super-admin/camera-permissions/bulk",
        headers=_headers(sa["access_token"]),
        json={
            "user_id": 3,
            "camera_id": 1,
            "permissions": [{"parameter_id": 5, "access_level": "view"}],
        },
    ).status_code == 200

    # 5. Admin edits Decimal param 5 to 0.85 -> User immediately sees 0.85
    assert client.put(
        "/api/v1/configuration/cameras/1/assigned-parameters/5",
        headers=_headers(ad["access_token"]),
        json={"value": 0.85},
    ).status_code == 200
    user_view = client.get(
        "/api/v1/configuration/cameras/1/assigned-parameters",
        headers=_headers(us["access_token"]),
    ).json()
    assert len(user_view["parameters"]) == 1
    assert user_view["parameters"][0]["parameter_id"] == 5
    assert user_view["parameters"][0]["value"] == 0.85

    # 6. Super Admin deactivates param 5 -> hidden from both Admin Config & User Dashboard
    assert client.patch(
        "/api/v1/super-admin/parameters/5/deactivate",
        headers=_headers(sa["access_token"]),
    ).status_code == 200
    admin_after_deact = client.get(
        "/api/v1/configuration/cameras/1/assigned-parameters",
        headers=_headers(ad["access_token"]),
    ).json()
    assert 5 not in [p["parameter_id"] for p in admin_after_deact["parameters"]]
    user_after_deact = client.get(
        "/api/v1/configuration/cameras/1/assigned-parameters",
        headers=_headers(us["access_token"]),
    ).json()
    assert user_after_deact["parameters"] == []

    # 7. Super Admin reactivates param 5 -> returns with saved value 0.85
    assert client.patch(
        "/api/v1/super-admin/parameters/5/activate",
        headers=_headers(sa["access_token"]),
    ).status_code == 200
    user_after_react = client.get(
        "/api/v1/configuration/cameras/1/assigned-parameters",
        headers=_headers(us["access_token"]),
    ).json()
    assert len(user_after_react["parameters"]) == 1
    assert user_after_react["parameters"][0]["value"] == 0.85

    # 8. Overview summary counts match live DB state
    sa_params = client.get("/api/v1/super-admin/parameters", headers=_headers(sa["access_token"])).json()
    sa_policies = client.get("/api/v1/super-admin/policies", headers=_headers(sa["access_token"])).json()
    sa_perms = client.get("/api/v1/super-admin/camera-permissions", headers=_headers(sa["access_token"])).json()
    assert sa_params["total"] == 6
    assert sum(1 for p in sa_policies["policies"] if p["role"] == "admin" and p["can_edit"]) == 1
    assert sum(1 for p in sa_perms["permissions"] if p["access_level"] == "view") == 1


def test_super_admin_create_and_toggle_camera(client):
    sa = _login(client, "superadmin_test", "Super@123")
    ad = _login(client, "admin_test", "Admin@123")

    # Admin now has default full operational access to create/manage cameras
    ad_created = client.post(
        "/api/v1/super-admin/cameras",
        headers=_headers(ad["access_token"]),
        json={"camera_name": "CAM 98", "is_active": True},
    )
    assert ad_created.status_code == 201
    ad_cam_id = ad_created.json()["camera"]["id"]
    assert client.patch(
        f"/api/v1/super-admin/cameras/{ad_cam_id}/deactivate",
        headers=_headers(ad["access_token"]),
    ).status_code == 200
    # Permanent delete is Super Admin-only (Admin -> 403, Super Admin -> 200)
    assert client.delete(
        f"/api/v1/super-admin/cameras/{ad_cam_id}",
        headers=_headers(ad["access_token"]),
    ).status_code == 403
    assert client.delete(
        f"/api/v1/super-admin/cameras/{ad_cam_id}",
        headers=_headers(sa["access_token"]),
    ).status_code == 200

    # Super Admin creates CAM 5
    created = client.post(
        "/api/v1/super-admin/cameras",
        headers=_headers(sa["access_token"]),
        json={"camera_name": "CAM 5", "is_active": True},
    )
    assert created.status_code == 201
    cam_id = created.json()["camera"]["id"]

    # Case-insensitive duplicate rejected (409)
    dup = client.post(
        "/api/v1/super-admin/cameras",
        headers=_headers(sa["access_token"]),
        json={"camera_name": "cam 5", "is_active": True},
    )
    assert dup.status_code == 409

    # Deactivate and reactivate CAM 5
    assert client.patch(
        f"/api/v1/super-admin/cameras/{cam_id}/deactivate",
        headers=_headers(sa["access_token"]),
    ).status_code == 200
    assert client.patch(
        f"/api/v1/super-admin/cameras/{cam_id}/activate",
        headers=_headers(sa["access_token"]),
    ).status_code == 200

    all_cams = client.get("/api/v1/admin/cameras", headers=_headers(sa["access_token"])).json()["cameras"]
    assert any(c["id"] == cam_id and c["camera_name"] == "CAM 5" and c["is_active"] is True for c in all_cams)


def test_camera_offline_status_exposed_to_user(client):
    sa = _login(client, "superadmin_test", "Super@123")
    us = _login(client, "sasi_test", "User@123")

    # Allocate CAM 1, assign parameter 1, and grant view access
    assert client.post("/api/v1/admin/users/3/cameras", headers=_headers(sa["access_token"]), json={"camera_ids": [1]}).status_code == 200
    assert client.put("/api/v1/admin/cameras/1/parameter-assignments", headers=_headers(sa["access_token"]), json={"parameter_ids": [1]}).status_code == 200
    assert client.put(
        "/api/v1/super-admin/camera-permissions/bulk",
        headers=_headers(sa["access_token"]),
        json={"user_id": 3, "camera_id": 1, "permissions": [{"parameter_id": 1, "access_level": "view"}]},
    ).status_code == 200

    # Set CAM 1 offline
    assert client.patch(
        "/api/v1/super-admin/cameras/1/status",
        headers=_headers(sa["access_token"]),
        json={"is_online": False},
    ).status_code == 200

    my_cams = client.get("/api/v1/camera/my-cameras", headers=_headers(us["access_token"])).json()["cameras"]
    assert len(my_cams) == 1
    assert my_cams[0]["camera_id"] == 1
    assert my_cams[0]["camera_name"] == "CAM 1"
    assert my_cams[0]["status"] == "allocated"
    assert my_cams[0]["is_online"] is False
    assert my_cams[0]["transport_mode"] == "relay"
    assert my_cams[0]["stream_url"] is None
    assert my_cams[0]["stream_health"]["health_status"] == "OFFLINE"

    user_params = client.get("/api/v1/configuration/cameras/1/assigned-parameters", headers=_headers(us["access_token"])).json()
    assert user_params["is_online"] is False
    assert user_params["parameters"] == []

    # Bring CAM 1 back online
    assert client.patch(
        "/api/v1/super-admin/cameras/1/status",
        headers=_headers(sa["access_token"]),
        json={"is_online": True},
    ).status_code == 200
    user_params_online = client.get("/api/v1/configuration/cameras/1/assigned-parameters", headers=_headers(us["access_token"])).json()
    assert user_params_online["is_online"] is True
    assert [p["parameter_id"] for p in user_params_online["parameters"]] == [1]
