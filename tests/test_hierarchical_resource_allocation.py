"""Automated tests for hierarchical USER -> ROUTE -> BUS -> CAMERA -> PARAMETER PERMISSIONS."""

from __future__ import annotations

from app.models.assignment_audit_log import AssignmentAuditLog
from app.models.bus import Bus
from app.models.camera import Camera
from app.models.camera_assignment import CameraAssignment
from app.models.camera_parameter import CameraParameter
from app.models.camera_parameter_assignment import CameraParameterAssignment
from app.models.camera_parameter_permission import CameraParameterPermission
from app.models.feds_camera_selection import FedsCameraSelection
from app.models.inspector_fleet_assignment import (
    InspectorBusAssignment,
    InspectorRouteAssignment,
)
from app.models.parameter_type import ParameterType
from app.models.route import Route
from app.models.user import User


def _login(client, username: str, password: str) -> dict:
    r = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert r.status_code == 200, r.text
    return r.json()


def _hdr(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _seed_hierarchy(db_session, sa_id: int):
    r1 = Route(route_id="RT-ALLOC-A", route_name="Route A", status="active", created_by=sa_id)
    r2 = Route(route_id="RT-ALLOC-B", route_name="Route B", status="active", created_by=sa_id)
    r_inactive = Route(route_id="RT-ALLOC-OFF", route_name="Inactive Route", status="inactive", created_by=sa_id)
    db_session.add_all([r1, r2, r_inactive])
    db_session.flush()

    b1 = Bus(bus_id="BUS-ALLOC-101", current_route_id=r1.id, status="active", created_by=sa_id)
    b2 = Bus(bus_id="BUS-ALLOC-202", current_route_id=r2.id, status="active", created_by=sa_id)
    b_unrouted = Bus(bus_id="BUS-ALLOC-FREE", current_route_id=None, status="configuring", created_by=sa_id)
    db_session.add_all([b1, b2, b_unrouted])
    db_session.flush()

    cam_b1 = Camera(camera_name="B1 Front", is_active=True, is_online=True, lifecycle_status="ACTIVE", bus_id=b1.id)
    cam_b2 = Camera(camera_name="B2 Front", is_active=True, is_online=True, lifecycle_status="ACTIVE", bus_id=b2.id)
    cam_legacy = Camera(camera_name="Legacy Unmapped", is_active=True, is_online=True, lifecycle_status="ACTIVE", bus_id=None)
    db_session.add_all([cam_b1, cam_b2, cam_legacy])
    db_session.flush()

    # Keep FEDS selection on cam_b1 to prove user allocation never alters it
    db_session.add(FedsCameraSelection(bus_id=b1.id, camera_id=cam_b1.id, selected_by=sa_id))

    pt = ParameterType(name="Test Numeric", control_type="slider", description="num", configuration_schema={"min": 0, "max": 100}, is_active=True, created_by=sa_id)
    db_session.add(pt)
    db_session.flush()

    p_supported = CameraParameter(name="Brightness", key="alloc_brightness", parameter_type_id=pt.id, default_value=50, is_active=True, created_by=sa_id)
    p_unsupported = CameraParameter(name="Iris", key="alloc_iris", parameter_type_id=pt.id, default_value=10, is_active=True, created_by=sa_id)
    db_session.add_all([p_supported, p_unsupported])
    db_session.flush()

    # Only p_supported is assigned/supported on cam_b1
    db_session.add(CameraParameterAssignment(camera_id=cam_b1.id, parameter_id=p_supported.id, assigned_by=sa_id))
    db_session.commit()

    return {
        "r1": r1,
        "r2": r2,
        "r_inactive": r_inactive,
        "b1": b1,
        "b2": b2,
        "b_unrouted": b_unrouted,
        "cam_b1": cam_b1,
        "cam_b2": cam_b2,
        "cam_legacy": cam_legacy,
        "p_supported": p_supported,
        "p_unsupported": p_unsupported,
    }


def test_full_hierarchy_enforcement_isolation_and_cascading_revoke(client, db_session):
    sa = _login(client, "superadmin_test", "Super@123")
    ad = _login(client, "admin_test", "Admin@123")
    u1 = _login(client, "sasi_test", "User@123")
    u2 = _login(client, "other_test", "User@123")
    data = _seed_hierarchy(db_session, sa["user_id"])

    sa_h = _hdr(sa["access_token"])
    ad_h = _hdr(ad["access_token"])
    u1_h = _hdr(u1["access_token"])
    u2_h = _hdr(u2["access_token"])

    # --- RBAC: normal user & unauthenticated rejected ---
    assert client.get(f"/api/v1/admin/users/{u1['user_id']}/resource-hierarchy").status_code == 401
    assert client.get(f"/api/v1/admin/users/{u1['user_id']}/resource-hierarchy", headers=u1_h).status_code == 403
    assert client.post("/api/v1/admin/inspector-assignments/routes", headers=u1_h, json={"user_id": u1["user_id"], "route_pk": data["r1"].id}).status_code == 403
    # Non-normal user (Admin/SA) cannot be targeted for Inspector resource allocation
    assert client.get(f"/api/v1/admin/users/{ad['user_id']}/resource-hierarchy", headers=sa_h).status_code == 404

    # --- STEP 2: Route assignment validations ---
    assert client.post("/api/v1/admin/inspector-assignments/routes", headers=ad_h, json={"user_id": u1["user_id"], "route_pk": data["r_inactive"].id}).status_code == 409
    assert client.post("/api/v1/admin/inspector-assignments/routes", headers=ad_h, json={"user_id": u1["user_id"], "route_pk": 999999}).status_code == 404

    r_ok = client.post("/api/v1/admin/inspector-assignments/routes", headers=ad_h, json={"user_id": u1["user_id"], "route_pk": data["r1"].id})
    assert r_ok.status_code == 201, r_ok.text
    # Duplicate rejected
    assert client.post("/api/v1/admin/inspector-assignments/routes", headers=ad_h, json={"user_id": u1["user_id"], "route_pk": data["r1"].id}).status_code == 409

    # --- STEP 3: Bus assignment validations ---
    # Bus on unassigned route rejected
    assert client.post("/api/v1/admin/inspector-assignments/buses", headers=ad_h, json={"user_id": u1["user_id"], "bus_pk": data["b2"].id}).status_code == 409
    # Unrouted bus rejected
    assert client.post("/api/v1/admin/inspector-assignments/buses", headers=ad_h, json={"user_id": u1["user_id"], "bus_pk": data["b_unrouted"].id}).status_code == 409

    # Snapshot strictly shows only b1 in available_buses
    snap = client.get(f"/api/v1/admin/users/{u1['user_id']}/resource-hierarchy", headers=ad_h)
    assert snap.status_code == 200, snap.text
    avail_bus_ids = [b["bus_id"] for b in snap.json()["available_buses"]]
    assert avail_bus_ids == ["BUS-ALLOC-101"]

    b_ok = client.post("/api/v1/admin/inspector-assignments/buses", headers=ad_h, json={"user_id": u1["user_id"], "bus_pk": data["b1"].id})
    assert b_ok.status_code == 201, b_ok.text
    assert client.post("/api/v1/admin/inspector-assignments/buses", headers=ad_h, json={"user_id": u1["user_id"], "bus_pk": data["b1"].id}).status_code == 409

    # --- STEP 4: Camera assignment validations ---
    # Camera belonging to another/unassigned bus rejected
    assert client.post(f"/api/v1/admin/users/{u1['user_id']}/cameras", headers=ad_h, json={"camera_ids": [data["cam_b2"].id]}).status_code == 409

    c_ok = client.post(f"/api/v1/admin/users/{u1['user_id']}/cameras", headers=ad_h, json={"camera_ids": [data["cam_b1"].id]})
    assert c_ok.status_code == 200, c_ok.text
    # Legacy unmapped camera preserves compatibility (e.g. user01)
    assert client.post(f"/api/v1/admin/users/{u1['user_id']}/cameras", headers=ad_h, json={"camera_ids": [data["cam_legacy"].id]}).status_code == 200

    # FEDS camera selection unchanged
    assert db_session.query(FedsCameraSelection).filter(FedsCameraSelection.bus_id == data["b1"].id).first().camera_id == data["cam_b1"].id

    # --- STEP 5: Parameter permissions ---
    # Unassigned camera rejected
    assert client.put(
        "/api/v1/admin/camera-permissions",
        headers=ad_h,
        json={"user_id": u1["user_id"], "camera_id": data["cam_b2"].id, "parameter_id": data["p_supported"].id, "access_level": "view"},
    ).status_code == 403
    # Unsupported parameter rejected
    assert client.put(
        "/api/v1/admin/camera-permissions",
        headers=ad_h,
        json={"user_id": u1["user_id"], "camera_id": data["cam_b1"].id, "parameter_id": data["p_unsupported"].id, "access_level": "edit"},
    ).status_code == 403

    # Valid individual permission granted to u1 only
    perm_ok = client.put(
        "/api/v1/admin/camera-permissions",
        headers=ad_h,
        json={"user_id": u1["user_id"], "camera_id": data["cam_b1"].id, "parameter_id": data["p_supported"].id, "access_level": "edit"},
    )
    assert perm_ok.status_code == 200, perm_ok.text

    # Cross-user isolation: u2 cannot view u1's camera parameters; global default stays 50
    assert client.get(f"/api/v1/inspector/cameras/{data['cam_b1'].id}/parameters", headers=u2_h).status_code == 403
    assert db_session.query(CameraParameter).filter(CameraParameter.id == data["p_supported"].id).first().default_value == 50

    # Snapshot reflects hierarchy + granted parameter
    snap2 = client.get(f"/api/v1/admin/users/{u1['user_id']}/resource-hierarchy", headers=sa_h).json()
    b1_entry = next(c for c in snap2["assigned_cameras"] if c["camera_id"] == data["cam_b1"].id)
    assert b1_entry["parameters"][0]["access_level"] == "edit"
    assert b1_entry["is_feds_selected"] is True

    # Removing user's bus scope or clearing FEDS + moving camera to b2 causes direct permission write to fail closed (403)
    db_session.query(FedsCameraSelection).filter(FedsCameraSelection.bus_id == data["b1"].id).delete()
    db_session.commit()
    data["cam_b1"].bus_id = data["b2"].id
    db_session.commit()
    assert client.put(
        "/api/v1/super-admin/camera-permissions",
        headers=sa_h,
        json={"user_id": u1["user_id"], "camera_id": data["cam_b1"].id, "parameter_id": data["p_supported"].id, "access_level": "view"},
    ).status_code == 403
    # Move back and restore FEDS selection for cascading revoke test
    data["cam_b1"].bus_id = data["b1"].id
    db_session.commit()
    db_session.add(FedsCameraSelection(bus_id=data["b1"].id, camera_id=data["cam_b1"].id, selected_by=sa["user_id"]))
    db_session.commit()

    # --- Cascading Route Revoke: removes route, bus, cam_b1, and cam_b1 perm; leaves legacy intact ---
    rev = client.delete(f"/api/v1/admin/inspector-assignments/routes/{u1['user_id']}/{data['r1'].id}", headers=ad_h)
    assert rev.status_code == 200, rev.text
    rev_body = rev.json()
    assert rev_body["revoked_bus_pks"] == [data["b1"].id]
    assert rev_body["revoked_camera_ids"] == [data["cam_b1"].id]
    assert rev_body["cleared_permissions"] == 1

    assert db_session.query(InspectorRouteAssignment).filter_by(user_id=u1["user_id"], route_id=data["r1"].id).count() == 0
    assert db_session.query(InspectorBusAssignment).filter_by(user_id=u1["user_id"], bus_id=data["b1"].id).count() == 0
    assert db_session.query(CameraAssignment).filter_by(user_id=u1["user_id"], camera_id=data["cam_b1"].id).count() == 0
    assert db_session.query(CameraParameterPermission).filter_by(user_id=u1["user_id"], camera_id=data["cam_b1"].id).count() == 0
    # Legacy unmapped camera for user01-compatibility stays untouched
    assert db_session.query(CameraAssignment).filter_by(user_id=u1["user_id"], camera_id=data["cam_legacy"].id).count() == 1
    # Audit log recorded cascading revocation
    audit = (
        db_session.query(AssignmentAuditLog)
        .filter_by(target_user_id=u1["user_id"], action="inspector_route_revoked")
        .order_by(AssignmentAuditLog.id.desc())
        .first()
    )
    assert audit is not None
    assert audit.details["revoked_bus_pks"] == [data["b1"].id]
