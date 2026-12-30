"""
Comprehensive API, RBAC, Workflow & Audit tests for the Complete Super Admin Module.

Covers:
- Live dashboard aggregates (zero fake stats)
- Route Master CRUD, duplicate/blank rejection, archive safeguard, history
- Bus Master CRUD, permanent Bus ID across route reassignment, readiness gate
- Validator registration, MAC normalization, single-active-per-bus, deactivate safeguard
- Jetson registration, same-bus validator rule, dynamic route following, pending protocol flag
- Camera-to-bus assignment, move history, compatibility states (SUPPORTED/UNSUPPORTED/UNKNOWN)
- FEDS camera selection eligibility (VERIFIED/ACTIVE/ASSIGNED), atomic swap, delete/move guards, deletion-safe history
- Global parameter deletion impact preview & audit trail
- Inspector assignments overview & unified audit logs (secret stripping)
- Strict backend RBAC: Admin and Inspector receive 403; unauthenticated receives 401
"""

import pytest

from app.core.rate_limiter import clear_fallback_buckets, limiter
from app.models.camera import Camera
from app.models.camera_assignment import CameraAssignment
from app.models.camera_parameter import CameraParameter
from app.models.camera_parameter_assignment import CameraParameterAssignment
from app.models.camera_parameter_permission import CameraParameterPermission
from app.models.camera_parameter_value import CameraParameterValue
from app.models.inspector_fleet_assignment import InspectorBusAssignment, InspectorRouteAssignment
from app.models.user import User
from app.models.user_camera_parameter_value import UserCameraParameterValue


def _login(client, username: str, password: str) -> dict[str, str]:
    res = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


def test_fleet_endpoints_enforce_super_admin_rbac(client):
    sa = _login(client, "superadmin_test", "Super@123")
    admin = _login(client, "admin_test", "Admin@123")
    insp = _login(client, "sasi_test", "User@123")

    sa_paths = [
        ("GET", "/api/v1/super-admin/dashboard"),
        ("GET", "/api/v1/super-admin/routes"),
        ("GET", "/api/v1/super-admin/buses"),
        ("GET", "/api/v1/super-admin/validators"),
        ("GET", "/api/v1/super-admin/jetsons"),
        ("GET", "/api/v1/super-admin/feds-selections"),
        ("GET", "/api/v1/super-admin/feds-selections/history"),
        ("GET", "/api/v1/super-admin/inspector-assignments"),
        ("GET", "/api/v1/super-admin/audit-logs"),
    ]
    for method, path in sa_paths:
        assert client.request(method, path).status_code == 401, path
        assert client.request(method, path, headers=admin).status_code == 403, path
        assert client.request(method, path, headers=insp).status_code == 403, path
        assert client.request(method, path, headers=sa).status_code == 200, path


def test_complete_super_admin_fleet_workflow_and_audit(client, db_session):
    sa = _login(client, "superadmin_test", "Super@123")

    # 1. Dashboard starts with real DB counts (0 buses, 0 routes, 3 seeded test cameras)
    dash0 = client.get("/api/v1/super-admin/dashboard", headers=sa).json()
    assert dash0["metrics"]["total_buses"] == 0
    assert dash0["metrics"]["total_routes"] == 0
    assert dash0["metrics"]["total_cameras"] == 3
    assert dash0["metrics"]["total_admins"] == 1
    assert dash0["metrics"]["total_inspectors"] == 2

    # 2. Route Master CRUD
    r1_res = client.post(
        "/api/v1/super-admin/routes",
        headers=sa,
        json={"route_id": "RT-01", "route_name": "North Line", "origin_location": "Depot A", "destination_location": "Terminal B"},
    )
    assert r1_res.status_code == 201, r1_res.text
    r1_pk = r1_res.json()["route"]["id"]

    # Duplicate & blank rejected
    assert client.post("/api/v1/super-admin/routes", headers=sa, json={"route_id": "RT-01"}).status_code == 409
    assert client.post("/api/v1/super-admin/routes", headers=sa, json={"route_id": "   "}).status_code == 422

    r2_pk = client.post(
        "/api/v1/super-admin/routes",
        headers=sa,
        json={"route_id": "RT-02", "route_name": "South Line"},
    ).json()["route"]["id"]

    r3_inactive_pk = client.post(
        "/api/v1/super-admin/routes",
        headers=sa,
        json={"route_id": "RT-INACTIVE"},
    ).json()["route"]["id"]
    assert client.patch(
        f"/api/v1/super-admin/routes/{r3_inactive_pk}/status",
        headers=sa,
        json={"status": "inactive"},
    ).status_code == 200

    # 3. Bus Master CRUD + permanent Bus ID across route reassignment
    b1_res = client.post(
        "/api/v1/super-admin/buses",
        headers=sa,
        json={"bus_id": "BUS-100", "registration_number": "TEST-100", "current_route_id": r1_pk},
    )
    assert b1_res.status_code == 201, b1_res.text
    b1_pk = b1_res.json()["bus"]["id"]
    assert b1_res.json()["bus"]["status"] == "configuring"

    b2_pk = client.post(
        "/api/v1/super-admin/buses",
        headers=sa,
        json={"bus_id": "BUS-200"},
    ).json()["bus"]["id"]

    assert client.post("/api/v1/super-admin/buses", headers=sa, json={"bus_id": "BUS-100"}).status_code == 409
    assert client.post(
        f"/api/v1/super-admin/buses/{b1_pk}/route",
        headers=sa,
        json={"route_pk": r3_inactive_pk},
    ).status_code == 409

    # Block archiving RT-01 while BUS-100 is assigned
    assert client.patch(
        f"/api/v1/super-admin/routes/{r1_pk}/status",
        headers=sa,
        json={"status": "archived"},
    ).status_code == 409

    # Reassign BUS-100 from RT-01 -> RT-02 (Bus ID remains permanent)
    re_res = client.post(
        f"/api/v1/super-admin/buses/{b1_pk}/route",
        headers=sa,
        json={"route_pk": r2_pk, "reason": "Schedule shift"},
    )
    assert re_res.status_code == 200
    assert re_res.json()["bus"]["bus_id"] == "BUS-100"
    assert re_res.json()["bus"]["current_route_id"] == "RT-02"

    # Bus readiness fails before validator/jetson/cameras/FEDS selection
    not_ready = client.patch(f"/api/v1/super-admin/buses/{b1_pk}/status", headers=sa, json={"status": "ready"})
    assert not_ready.status_code == 409
    assert "single_active_validator" in not_ready.json()["detail"]

    # 4. Validator CRUD & MAC normalization
    v1_res = client.post(
        "/api/v1/super-admin/validators",
        headers=sa,
        json={"mac_address": "AA-BB-CC-DD-EE-01", "bus_pk": b1_pk, "serial_number": "VAL-01"},
    )
    assert v1_res.status_code == 201, v1_res.text
    v1_id = v1_res.json()["validator"]["id"]
    assert v1_res.json()["validator"]["mac_address"] == "aa:bb:cc:dd:ee:01"

    assert client.post(
        "/api/v1/super-admin/validators",
        headers=sa,
        json={"mac_address": "aa:bb:cc:dd:ee:01"},
    ).status_code == 409
    assert client.post(
        "/api/v1/super-admin/validators",
        headers=sa,
        json={"mac_address": "aa:bb:cc:dd:ee:02", "bus_pk": b1_pk, "is_active": True},
    ).status_code == 409

    v2_id = client.post(
        "/api/v1/super-admin/validators",
        headers=sa,
        json={"mac_address": "aa:bb:cc:dd:ee:02", "bus_pk": b2_pk},
    ).json()["validator"]["id"]

    # 5. Jetson CRUD & same-bus pairing + dynamic route inheritance
    assert client.post(
        "/api/v1/super-admin/jetsons",
        headers=sa,
        json={"jetson_device_id": "JET-BAD", "bus_pk": b1_pk, "validator_device_id": v2_id},
    ).status_code == 409

    j1_res = client.post(
        "/api/v1/super-admin/jetsons",
        headers=sa,
        json={"jetson_device_id": "JET-100", "bus_pk": b1_pk, "validator_device_id": v1_id},
    )
    assert j1_res.status_code == 201, j1_res.text
    assert j1_res.json()["jetson"]["route_id"] == "RT-02"
    assert j1_res.json()["jetson"]["connectivity_integration_status"] == "pending_seedjetson_agent_contract"

    assert client.post(
        "/api/v1/super-admin/jetsons",
        headers=sa,
        json={"jetson_device_id": "JET-100-DUP", "bus_pk": b1_pk},
    ).status_code == 409

    # Reset bounded fallback bucket halfway through this single multi-phase workflow test
    # so we keep the real 30/min admin mutation limit intact without failing on test volume.
    limiter.reset()
    clear_fallback_buckets()

    # 6. Camera-to-Bus assignment, compatibility & FEDS selection lifecycle
    cam1 = db_session.query(Camera).filter(Camera.camera_name == "CAM 1").first()
    cam2 = db_session.query(Camera).filter(Camera.camera_name == "CAM 2").first()
    cam1.hardware_capabilities = {
        "controls": {
            "motion_detection": {"supported": True},
            "sensitivity": {"supported": False},
        }
    }
    cam2.lifecycle_status = "VERIFIED"
    cam_draft = Camera(camera_name="CAM-DRAFT", is_active=True, lifecycle_status="DRAFT")
    db_session.add(cam_draft)
    db_session.commit()

    compat = client.get(f"/api/v1/super-admin/cameras/{cam1.id}/compatibility", headers=sa).json()
    compat_map = {p["key"]: p["compatibility"] for p in compat["parameters"]}
    assert compat_map["motion_detection"] == "SUPPORTED"
    assert compat_map["sensitivity"] == "UNSUPPORTED"
    assert compat_map["frame_width"] == "UNKNOWN"  # Never falsely marked UNSUPPORTED

    for cid in (cam1.id, cam2.id, cam_draft.id):
        assert client.post(
            f"/api/v1/super-admin/cameras/{cid}/bus",
            headers=sa,
            json={"bus_pk": b1_pk, "reason": "Initial mount"},
        ).status_code == 200

    # Ineligible DRAFT camera rejected
    assert client.put(
        f"/api/v1/super-admin/buses/{b1_pk}/feds-selection",
        headers=sa,
        json={"camera_id": cam_draft.id},
    ).status_code == 409

    # Select cam1 -> succeeds; deleting or moving cam1 blocked with 409
    sel_res = client.put(
        f"/api/v1/super-admin/buses/{b1_pk}/feds-selection",
        headers=sa,
        json={"camera_id": cam1.id, "reason": "Primary FEDS feed"},
    )
    assert sel_res.status_code == 200
    assert client.delete(f"/api/v1/super-admin/cameras/{cam1.id}", headers=sa).status_code == 409
    assert client.post(
        f"/api/v1/super-admin/cameras/{cam1.id}/bus",
        headers=sa,
        json={"bus_pk": b2_pk},
    ).status_code == 409

    # Now BUS-100 satisfies all 5 readiness conditions
    assert client.patch(f"/api/v1/super-admin/buses/{b1_pk}/status", headers=sa, json={"status": "ready"}).status_code == 200
    assert client.patch(f"/api/v1/super-admin/buses/{b1_pk}/status", headers=sa, json={"status": "active"}).status_code == 200

    # Cannot deactivate validator or clear FEDS camera on an active bus
    assert client.patch(
        f"/api/v1/super-admin/validators/{v1_id}/active",
        headers=sa,
        json={"is_active": False},
    ).status_code == 409
    assert client.delete(f"/api/v1/super-admin/buses/{b1_pk}/feds-selection", headers=sa).status_code == 409

    # Switch FEDS camera to cam2, then permanently delete cam1 and verify immutable snapshots survive
    assert client.put(
        f"/api/v1/super-admin/buses/{b1_pk}/feds-selection",
        headers=sa,
        json={"camera_id": cam2.id, "reason": "Switching to verified angle"},
    ).status_code == 200
    assert client.delete(f"/api/v1/super-admin/cameras/{cam1.id}", headers=sa).status_code == 200

    hist = client.get(f"/api/v1/super-admin/feds-selections/history?bus_pk={b1_pk}", headers=sa).json()
    assert hist["total"] == 2
    assert hist["history"][0]["selected_camera_name_snapshot"] == "CAM 2"
    assert hist["history"][0]["previous_camera_name_snapshot"] == "CAM 1"
    assert hist["history"][1]["selected_camera_id"] is None
    assert hist["history"][1]["selected_camera_name_snapshot"] == "CAM 1"

    # Bus Detail overview aggregates everything cleanly
    detail = client.get(f"/api/v1/super-admin/buses/{b1_pk}", headers=sa).json()
    assert detail["bus_id"] == "BUS-100"
    assert len(detail["route_history"]) == 2
    assert len(detail["feds_selection_history"]) == 2
    assert detail["validator"]["mac_address"] == "aa:bb:cc:dd:ee:01"
    assert detail["jetson"]["jetson_device_id"] == "JET-100"
    assert len(detail["audit_logs"]) >= 4

    # 7. Global parameter deletion impact preview
    p = db_session.query(CameraParameter).filter(CameraParameter.key == "motion_detection").first()
    insp = db_session.query(User).filter(User.username == "sasi_test").first()
    db_session.add(CameraParameterAssignment(camera_id=cam2.id, parameter_id=p.id))
    db_session.add(CameraParameterValue(camera_id=cam2.id, parameter_id=p.id, value=True))
    db_session.add(UserCameraParameterValue(user_id=insp.id, camera_id=cam2.id, parameter_id=p.id, value=False))
    db_session.add(CameraParameterPermission(user_id=insp.id, camera_id=cam2.id, parameter_id=p.id, access_level="edit"))
    db_session.add(InspectorRouteAssignment(user_id=insp.id, route_id=r2_pk, status="allocated"))
    db_session.add(InspectorBusAssignment(user_id=insp.id, bus_id=b1_pk, status="allocated"))
    db_session.add(CameraAssignment(user_id=insp.id, camera_id=cam2.id, status="allocated"))
    db_session.commit()

    impact = client.get(f"/api/v1/super-admin/parameters/{p.id}/impact", headers=sa).json()
    assert impact["camera_assignments"] == 1
    assert impact["camera_values"] == 1
    assert impact["user_overrides"] == 1
    assert impact["user_permissions"] == 1

    # 8. Inspector assignments overview
    insp_ov = client.get("/api/v1/super-admin/inspector-assignments?search=sasi", headers=sa).json()
    assert insp_ov["total"] == 1
    row = insp_ov["inspectors"][0]
    assert row["assigned_routes"][0]["route_id"] == "RT-02"
    assert row["assigned_buses"][0]["bus_id"] == "BUS-100"
    assert row["assigned_cameras"][0]["camera_name"] == "CAM 2"
    assert row["granted_parameter_permissions"] == 1

    # 9. Audit logs never contain passwords/tokens
    audits = client.get("/api/v1/super-admin/audit-logs", headers=sa).json()
    assert audits["total"] >= 8
    raw_text = str(audits).lower()
    assert "password_hash" not in raw_text
    assert "encrypted_credentials" not in raw_text

    # 10. Dashboard reflects live records accurately
    dash1 = client.get("/api/v1/super-admin/dashboard", headers=sa).json()
    assert dash1["metrics"]["total_buses"] == 2
    assert dash1["metrics"]["active_buses"] == 1
    assert dash1["metrics"]["configuring_buses"] == 1
    assert dash1["metrics"]["feds_selected_cameras"] == 1
    assert dash1["metrics"]["active_routes"] == 2
    assert len(dash1["buses_requiring_attention"]) == 1
    assert dash1["buses_requiring_attention"][0]["bus_id"] == "BUS-200"
