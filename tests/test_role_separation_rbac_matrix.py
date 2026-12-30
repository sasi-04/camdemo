"""Automated RBAC Matrix & Dashboard Data Consistency Audit Tests (Super Admin vs Admin vs Inspector vs Unauth)."""

from __future__ import annotations

import pytest

from app.core.config import settings
from app.models.bus import Bus
from app.models.camera import Camera
from app.models.jetson_device import JetsonDevice
from app.models.route import Route
from app.models.validator_device import ValidatorDevice
from app.services import redis_queue
from tests.conftest import clear_test_rate_limits


def _login(client, username: str, password: str) -> str:
    res = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert res.status_code == 200, res.text
    return res.json()["access_token"]


def _hdr(tok: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {tok}"}


def test_complete_rbac_matrix_and_dashboard_consistency(client, db_session):
    clear_test_rate_limits()

    sa = _login(client, "superadmin_test", "Super@123")
    adm = _login(client, "admin_test", "Admin@123")
    usr = _login(client, "sasi_test", "User@123")
    redis_up = bool(redis_queue.check_redis_health().get("connected"))
    redis_sa_status = 200 if redis_up else 503

    # (method, path, payload, anon, user, admin, super_admin)
    matrix = [
        # Root & Super Admin-exclusive platform endpoints
        ("GET", "/users", None, 401, 403, 403, 200),
        ("GET", "/api/v1/super-admin/dashboard", None, 401, 403, 403, 200),
        ("GET", "/api/v1/super-admin/routes", None, 401, 403, 403, 200),
        ("POST", "/api/v1/super-admin/routes", {"route_id": "R-RBAC-1"}, 401, 403, 403, 201),
        ("GET", "/api/v1/super-admin/buses", None, 401, 403, 403, 200),
        ("POST", "/api/v1/super-admin/buses", {"bus_id": "B-RBAC-1"}, 401, 403, 403, 201),
        ("GET", "/api/v1/super-admin/validators", None, 401, 403, 403, 200),
        ("POST", "/api/v1/super-admin/validators", {"mac_address": "aa:bb:cc:dd:ee:99"}, 401, 403, 403, 201),
        ("GET", "/api/v1/super-admin/jetsons", None, 401, 403, 403, 200),
        ("POST", "/api/v1/super-admin/jetsons", {"jetson_device_id": "J-RBAC-1"}, 401, 403, 403, 201),
        ("GET", "/api/v1/super-admin/feds-selections", None, 401, 403, 403, 200),
        ("GET", "/api/v1/super-admin/inspector-assignments", None, 401, 403, 403, 200),
        ("GET", "/api/v1/super-admin/audit-logs", None, 401, 403, 403, 200),
        ("GET", "/api/v1/super-admin/audit/assignments", None, 401, 403, 403, 200),
        ("GET", "/api/v1/super-admin/policies", None, 401, 403, 403, 200),
        ("GET", "/api/v1/admin/policies", None, 401, 403, 403, 200),
        ("PUT", "/api/v1/admin/policies/1", {"role": "admin", "can_view": True, "can_edit": True}, 401, 403, 403, 200),
        ("GET", "/api/v1/super-admin/parameter-types", None, 401, 403, 403, 200),
        ("GET", "/api/v1/super-admin/camera-permissions", None, 401, 403, 403, 200),
        ("GET", "/api/v1/super-admin/parameters/1/impact", None, 401, 403, 403, 200),
        ("DELETE", "/api/v1/super-admin/cameras/99999", None, 401, 403, 403, 404),
        ("POST", "/api/v1/super-admin/users", {"username": "rbac_admin_new", "password": "StrongPassword123!", "full_name": "X One", "phone_number": "9999911111", "age": 30, "role": "admin"}, 401, 403, 403, 201),
        ("POST", "/api/v1/admin/mqtt/disconnect", None, 401, 403, 403, 200),
        ("POST", "/api/v1/queue/worker/pause", None, 401, 403, 403, redis_sa_status),
        ("PUT", "/api/v1/monitoring/thresholds", {"warning": 100, "critical": 200}, 401, 403, 403, redis_sa_status),
        ("GET", "/api/v1/super-admin/test-camera/status", None, 401, 403, 403, 200),
        ("GET", "/api/v1/super-admin/cameras/1/user-profiles", None, 401, 403, 403, 200),
        # Admin operational endpoints (Super Admin & Admin allowed; Inspector & anon blocked)
        ("GET", "/api/v1/admin/dashboard", None, 401, 403, 200, 200),
        ("GET", "/api/v1/admin/fleet", None, 401, 403, 200, 200),
        ("GET", "/api/v1/admin/routes", None, 401, 403, 200, 200),
        ("GET", "/api/v1/admin/buses", None, 401, 403, 200, 200),
        ("GET", "/api/v1/admin/validators", None, 401, 403, 200, 200),
        ("GET", "/api/v1/admin/jetsons", None, 401, 403, 200, 200),
        ("GET", "/api/v1/admin/feds-selections", None, 401, 403, 200, 200),
        ("GET", "/api/v1/admin/cloudflare/status", None, 401, 403, 200, 200),
        ("GET", "/api/v1/admin/inspectors", None, 401, 403, 200, 200),
        ("GET", "/api/v1/admin/inspector-assignments", None, 401, 403, 200, 200),
        ("GET", "/api/v1/admin/parameter-updates", None, 401, 403, 200, 200),
        ("GET", "/api/v1/admin/audit-logs", None, 401, 403, 200, 200),
        ("GET", "/api/v1/admin/cameras", None, 401, 403, 200, 200),
        ("GET", "/api/v1/admin/users", None, 401, 403, 200, 200),
        ("GET", "/api/v1/admin/camera-permissions", None, 401, 403, 200, 200),
        ("GET", "/api/v1/admin/parameter-library", None, 401, 403, 200, 200),
        ("GET", "/api/v1/super-admin/parameters", None, 401, 403, 200, 200),
        ("GET", "/api/v1/passenger/validations", None, 401, 403, 200, 200),
        ("GET", "/api/v1/monitoring/alerts", None, 401, 403, 200, 200),
        # Admin route mutation blocked if attempted via Admin prefix (405/404)
        ("POST", "/api/v1/admin/routes", {"route_id": "BAD"}, 401, 405, 405, 405),
        ("POST", "/api/v1/admin/buses", {"bus_id": "BAD"}, 401, 405, 405, 405),
        ("POST", "/api/v1/admin/validators", {"mac_address": "aa:bb:cc:dd:ee:00"}, 401, 405, 405, 405),
        ("POST", "/api/v1/admin/jetsons", {"jetson_device_id": "BAD"}, 401, 405, 405, 405),
        # Shared Inspector endpoint
        ("GET", "/api/v1/camera/my-cameras", None, 401, 200, 200, 200),
    ]

    failures = []
    for idx, (method, path, payload, exp_anon, exp_usr, exp_adm, exp_sa) in enumerate(matrix):
        if idx % 5 == 0:
            clear_test_rate_limits()
        for label, tok, exp in (
            ("anon", None, exp_anon),
            ("user", usr, exp_usr),
            ("admin", adm, exp_adm),
            ("super_admin", sa, exp_sa),
        ):
            headers = _hdr(tok) if tok else {}
            resp = client.request(method, path, json=payload, headers=headers)
            if label == "anon" and method == "POST" and path.startswith("/api/v1/admin/") and exp_adm == 405:
                if resp.status_code not in (401, 405):
                    failures.append(f"{method} {path} [{label}]: got {resp.status_code}, expected {exp}")
            elif resp.status_code != exp:
                failures.append(f"{method} {path} [{label}]: got {resp.status_code}, expected {exp} ({resp.text[:120]})")

    if redis_up:
        clear_test_rate_limits()
        client.post("/api/v1/queue/worker/resume", headers=_hdr(sa))
        client.put(
            "/api/v1/monitoring/thresholds",
            json={
                "warning": settings.QUEUE_WARNING_THRESHOLD,
                "critical": settings.QUEUE_CRITICAL_THRESHOLD,
            },
            headers=_hdr(sa),
        )

    assert not failures, "\n".join(failures)

    # Confirm exact data consistency between Super Admin & Admin dashboards even when a relay camera has stale is_online=True DB flag
    stale_cam = Camera(
        camera_name="STALE-RELAY-CAM",
        device_identifier="usb:stale-relay-check",
        source_type="usb",
        connection_method="agent_relay",
        transport_mode="relay",
        lifecycle_status="ACTIVE",
        is_active=True,
        is_online=True,  # stale DB flag with no live heartbeat
        last_heartbeat_at=None,
    )
    db_session.add(stale_cam)
    db_session.commit()

    clear_test_rate_limits()
    sa_dash = client.get("/api/v1/super-admin/dashboard", headers=_hdr(sa)).json()["metrics"]
    adm_dash = client.get("/api/v1/admin/dashboard", headers=_hdr(adm)).json()["metrics"]

    for shared_key in (
        "total_buses",
        "ready_buses",
        "configuring_buses",
        "active_buses",
        "total_routes",
        "active_routes",
        "total_cameras",
        "online_cameras",
        "offline_cameras",
        "active_validators",
        "active_jetson_devices",
        "total_inspectors",
    ):
        assert sa_dash[shared_key] == adm_dash[shared_key], (
            f"Dashboard mismatch on {shared_key}: SA={sa_dash[shared_key]} vs Admin={adm_dash[shared_key]}"
        )
    assert sa_dash["online_cameras"] == 0
    assert adm_dash["online_cameras"] == 0
    assert sa_dash["feds_selected_cameras"] == adm_dash["cameras_selected_for_feds"]
