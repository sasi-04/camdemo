"""
Complete Admin Panel functional, RBAC, scope isolation, CRUD, immutable audit,
and three-role (Super Admin -> Admin -> User) integration tests.
"""

from __future__ import annotations

from app.models.admin_camera_assignment import AdminCameraAssignment
from app.models.camera import Camera
from app.models.camera_parameter import CameraParameter
from app.services.camera_defaults import seed_ten_basic_parameters


def _login(client, username: str, password: str) -> dict:
    resp = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert resp.status_code == 200, resp.text
    return resp.json()


def _hdr(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def test_complete_admin_panel_crud_scope_rbac_and_audit(client, db_session):
    seed_ten_basic_parameters(db_session)
    params = {p.key: p for p in db_session.query(CameraParameter).all()}
    brightness_id = params["brightness"].id

    c_assigned = Camera(
        camera_name="Admin Scoped Cam",
        device_identifier=r"usb\vid_1bcf&pid_2b96&mi_00\admin_scoped",
        source_type="integrated",
        transport_mode="relay",
        lifecycle_status="ONLINE_PENDING_VERIFICATION",
        is_active=True,
        is_online=False,
    )
    c_unassigned = Camera(
        camera_name="Other Admin Cam",
        device_identifier=r"usb\vid_0c49&pid_636f&mi_00\other_admin",
        source_type="usb",
        transport_mode="relay",
        lifecycle_status="ACTIVE",
        is_active=True,
        is_online=False,
    )
    db_session.add_all([c_assigned, c_unassigned])
    db_session.commit()
    db_session.refresh(c_assigned)
    db_session.refresh(c_unassigned)

    sa = _login(client, "superadmin_test", "Super@123")["access_token"]
    adm = _login(client, "admin_test", "Admin@123")["access_token"]
    usr = _login(client, "sasi_test", "User@123")["access_token"]

    # 1. Default full operational access: Admin sees ALL cameras immediately without admin_camera_assignments
    ov0 = client.get("/api/v1/admin/overview", headers=_hdr(adm))
    assert ov0.status_code == 200
    adm_cams = client.get("/api/v1/admin/cameras", headers=_hdr(adm)).json()["cameras"]
    sa_cams = client.get("/api/v1/admin/cameras", headers=_hdr(sa)).json()["cameras"]
    adm_cam_ids = {c["id"] for c in adm_cams}
    sa_cam_ids = {c["id"] for c in sa_cams}
    assert adm_cam_ids == sa_cam_ids
    assert {c_assigned.id, c_unassigned.id}.issubset(adm_cam_ids)
    assert ov0.json()["total_assigned_cameras"] == len(sa_cams)

    # 2. Admin CANNOT see Admin or Super Admin accounts in GET /admin/users
    adm_users = client.get("/api/v1/admin/users", headers=_hdr(adm)).json()["users"]
    assert all(u["role"] == "user" for u in adm_users)
    assert client.get("/api/v1/admin/users?role=super_admin", headers=_hdr(adm)).json()["users"] == []

    # 3. Admin CANNOT create Admin or Super Admin accounts (403)
    assert client.post(
        "/api/v1/admin/users",
        headers=_hdr(adm),
        json={"username": "evil_admin", "password": "StrongPassword123!", "full_name": "Evil Admin", "phone_number": "9999999999", "age": 30, "role": "admin"},
    ).status_code == 403
    assert client.post(
        "/api/v1/admin/users",
        headers=_hdr(adm),
        json={"username": "evil_sa", "password": "StrongPassword123!", "full_name": "Evil SA", "phone_number": "9999999999", "age": 30, "role": "super_admin"},
    ).status_code == 403

    # 4. Default fail-closed: Admin CANNOT create Inspector accounts until Super Admin enables `can_create_inspectors`
    assert client.post(
        "/api/v1/admin/users",
        headers=_hdr(adm),
        json={"username": "ops_blocked", "password": "StrongUserPass123!", "full_name": "Blocked", "phone_number": "9876543219", "age": 27, "role": "user"},
    ).status_code == 403
    adm_id = _login(client, "admin_test", "Admin@123")["user_id"]
    assert client.patch(f"/api/v1/super-admin/users/{adm_id}", headers=_hdr(sa), json={"can_create_inspectors": True}).status_code == 200

    # Once authorized by Super Admin, Admin CAN create, edit, deactivate, reactivate a Normal User & view activity
    created = client.post(
        "/api/v1/admin/users",
        headers=_hdr(adm),
        json={"username": "ops_user_99", "password": "StrongUserPass123!", "full_name": "Ops User", "phone_number": "9876543211", "age": 27, "role": "user"},
    )
    assert created.status_code == 201, created.text
    new_uid = created.json()["user"]["id"]
    assert created.json()["user"]["role"] == "user"

    upd = client.patch(f"/api/v1/admin/users/{new_uid}", headers=_hdr(adm), json={"full_name": "Ops User Updated"})
    assert upd.status_code == 200 and upd.json()["user"]["full_name"] == "Ops User Updated"

    # Admin CANNOT modify or delete Super Admin (id=1) or Admin (id=2)
    assert client.patch("/api/v1/admin/users/1", headers=_hdr(adm), json={"full_name": "Hacked"}).status_code == 403
    assert client.patch("/api/v1/admin/users/1/active", headers=_hdr(adm), json={"is_active": False}).status_code == 403
    assert client.delete("/api/v1/admin/users/1", headers=_hdr(adm)).status_code == 403
    assert client.delete("/api/v1/admin/users/2", headers=_hdr(adm)).status_code == 403
    assert client.get("/api/v1/admin/users/1/activity", headers=_hdr(adm)).status_code == 403

    deact = client.patch(f"/api/v1/admin/users/{new_uid}/active", headers=_hdr(adm), json={"is_active": False})
    assert deact.status_code == 200 and deact.json()["is_active"] is False
    react = client.patch(f"/api/v1/admin/users/{new_uid}/active", headers=_hdr(adm), json={"is_active": True})
    assert react.status_code == 200 and react.json()["is_active"] is True

    # Admin CANNOT permanently delete Inspector accounts (HTTP 403); Super Admin retains permanent deletion
    assert client.delete(f"/api/v1/admin/users/{new_uid}", headers=_hdr(adm)).status_code == 403
    del_resp = client.delete(f"/api/v1/admin/users/{new_uid}", headers=_hdr(sa))
    assert del_resp.status_code == 200 and del_resp.json()["deleted_user_id"] == new_uid
    assert all(u["id"] != new_uid for u in client.get("/api/v1/admin/users", headers=_hdr(adm)).json()["users"])

    # 5. Admin sees all cameras including c_unassigned without manual assignment
    ov1 = client.get("/api/v1/admin/overview", headers=_hdr(adm)).json()
    assert ov1["total_assigned_cameras"] == len(sa_cams)
    assert ov1["pending_verification_cameras"] == 1

    # Admin CAN edit, verify, and manage operational cameras by default
    assert client.patch(f"/api/v1/admin/cameras/{c_unassigned.id}", headers=_hdr(adm), json={"camera_name": "Updated Operational Cam"}).status_code == 200

    # 6. Admin CANNOT modify global Parameter Library definitions, Role Access Policies, or thresholds (403); Super Admin CAN
    orig_name = params["brightness"].name
    assert client.patch(f"/api/v1/admin/parameters/{brightness_id}", headers=_hdr(adm), json={"name": "Brightness Updated"}).status_code == 403
    assert client.patch(f"/api/v1/admin/parameters/{brightness_id}/deactivate", headers=_hdr(adm)).status_code == 403
    assert client.patch(f"/api/v1/admin/parameters/{brightness_id}/activate", headers=_hdr(adm)).status_code == 403
    assert client.patch(f"/api/v1/admin/parameters/{brightness_id}", headers=_hdr(sa), json={"name": "Brightness Updated"}).status_code == 200
    assert client.patch(f"/api/v1/admin/parameters/{brightness_id}/deactivate", headers=_hdr(sa)).status_code == 200
    assert client.patch(f"/api/v1/admin/parameters/{brightness_id}/activate", headers=_hdr(sa)).status_code == 200
    assert client.patch(f"/api/v1/admin/parameters/{brightness_id}", headers=_hdr(sa), json={"name": orig_name}).status_code == 200
    assert client.get("/api/v1/admin/policies", headers=_hdr(adm)).status_code == 403
    assert client.put("/api/v1/monitoring/thresholds", headers=_hdr(adm), json={"warning": 100, "critical": 200}).status_code == 403

    # 7. Admin verifies & edits their scoped camera -> allocates params & camera -> sets user EDIT permission
    ver = client.post(f"/api/v1/admin/cameras/{c_assigned.id}/verify?activate=true", headers=_hdr(adm))
    assert ver.status_code == 200 and ver.json()["camera"]["lifecycle_status"] == "ACTIVE"
    ed = client.patch(f"/api/v1/admin/cameras/{c_assigned.id}", headers=_hdr(adm), json={"camera_name": "Admin Verified Cam"})
    assert ed.status_code == 200 and ed.json()["camera"]["camera_name"] == "Admin Verified Cam"

    assert client.put(f"/api/v1/admin/cameras/{c_assigned.id}/parameter-assignments", headers=_hdr(adm), json={"parameter_ids": [brightness_id]}).status_code == 200
    assert client.post("/api/v1/admin/users/3/cameras", headers=_hdr(adm), json={"camera_ids": [c_assigned.id]}).status_code == 200
    assert client.put(
        "/api/v1/admin/camera-permissions/bulk",
        headers=_hdr(adm),
        json={
            "user_id": 3,
            "camera_id": c_assigned.id,
            "permissions": [{"parameter_id": brightness_id, "access_level": "edit"}],
            "replace_all": True,
        },
    ).status_code == 200

    # Admin camera-permissions listing is strictly scoped
    perms = client.get("/api/v1/admin/camera-permissions", headers=_hdr(adm)).json()["permissions"]
    assert all(p["camera_id"] == c_assigned.id for p in perms)

    # Normal User sees the camera immediately & edits personal brightness override
    my_cams = client.get("/api/v1/camera/my-cameras", headers=_hdr(usr)).json()["cameras"]
    assert any(c["camera_id"] == c_assigned.id for c in my_cams)
    assert client.put(
        f"/api/v1/configuration/cameras/{c_assigned.id}/assigned-parameters/{brightness_id}",
        headers=_hdr(usr),
        json={"value": 30},
    ).status_code == 200

    # Normal User CANNOT access Admin endpoints (403)
    assert client.get("/api/v1/admin/overview", headers=_hdr(usr)).status_code == 403
    assert client.get("/api/v1/admin/audit/history", headers=_hdr(usr)).status_code == 403
    assert client.post("/api/v1/admin/users", headers=_hdr(usr), json={"username": "x", "password": "StrongPassword123!", "full_name": "XX", "phone_number": "9999999999", "age": 20}).status_code == 403

    # 8. Admin immutable audit history excludes private user overrides
    audit = client.get("/api/v1/admin/audit/history", headers=_hdr(adm)).json()
    assert audit["total"] >= 3
    assert all(e["category"] != "user_override" for e in audit["events"])

    # 9. Reverse flow: Admin revokes user camera access -> user loses camera immediately
    assert client.delete(f"/api/v1/admin/users/3/cameras/{c_assigned.id}", headers=_hdr(adm)).status_code == 200
    after_rev = client.get("/api/v1/camera/my-cameras", headers=_hdr(usr)).json()["cameras"]
    assert all(c["camera_id"] != c_assigned.id for c in after_rev)

    # Deactivating scoped camera updates lifecycle cleanly
    d_cam = client.patch(f"/api/v1/admin/cameras/{c_assigned.id}/active", headers=_hdr(adm), json={"is_active": False})
    assert d_cam.status_code == 200 and d_cam.json()["camera"]["is_active"] is False
