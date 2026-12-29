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

    # 1. Fail-closed initial Admin overview (0 cameras assigned)
    ov0 = client.get("/api/v1/admin/overview", headers=_hdr(adm))
    assert ov0.status_code == 200
    assert ov0.json()["total_assigned_cameras"] == 0

    # 2. Admin CANNOT see Admin or Super Admin accounts in GET /admin/users
    adm_users = client.get("/api/v1/admin/users", headers=_hdr(adm)).json()["users"]
    assert all(u["role"] == "user" for u in adm_users)
    assert client.get("/api/v1/admin/users?role=super_admin", headers=_hdr(adm)).json()["users"] == []

    # 3. Admin CANNOT create Admin or Super Admin accounts (403)
    assert client.post(
        "/api/v1/admin/users",
        headers=_hdr(adm),
        json={"username": "evil_admin", "password": "Password1!", "full_name": "Evil Admin", "phone_number": "9999999999", "age": 30, "role": "admin"},
    ).status_code == 403
    assert client.post(
        "/api/v1/admin/users",
        headers=_hdr(adm),
        json={"username": "evil_sa", "password": "Password1!", "full_name": "Evil SA", "phone_number": "9999999999", "age": 30, "role": "super_admin"},
    ).status_code == 403

    # 4. Admin CAN create, edit, deactivate, reactivate a Normal User & view activity
    created = client.post(
        "/api/v1/admin/users",
        headers=_hdr(adm),
        json={"username": "ops_user_99", "password": "UserPass1!", "full_name": "Ops User", "phone_number": "9876543211", "age": 27, "role": "user"},
    )
    assert created.status_code == 201, created.text
    new_uid = created.json()["user"]["id"]
    assert created.json()["user"]["role"] == "user"

    upd = client.patch(f"/api/v1/admin/users/{new_uid}", headers=_hdr(adm), json={"full_name": "Ops User Updated"})
    assert upd.status_code == 200 and upd.json()["user"]["full_name"] == "Ops User Updated"

    # Admin CANNOT modify Super Admin (id=1) or Admin (id=2)
    assert client.patch("/api/v1/admin/users/1", headers=_hdr(adm), json={"full_name": "Hacked"}).status_code == 403
    assert client.patch("/api/v1/admin/users/1/active", headers=_hdr(adm), json={"is_active": False}).status_code == 403
    assert client.get("/api/v1/admin/users/1/activity", headers=_hdr(adm)).status_code == 403

    deact = client.patch(f"/api/v1/admin/users/{new_uid}/active", headers=_hdr(adm), json={"is_active": False})
    assert deact.status_code == 200 and deact.json()["is_active"] is False
    react = client.patch(f"/api/v1/admin/users/{new_uid}/active", headers=_hdr(adm), json={"is_active": True})
    assert react.status_code == 200 and react.json()["is_active"] is True

    # 5. Super Admin assigns ONLY c_assigned to Admin (id=2)
    assert client.post("/api/v1/super-admin/admins/2/cameras", headers=_hdr(sa), json={"camera_ids": [c_assigned.id]}).status_code == 200

    # Admin overview now sees 1 camera (pending verification)
    ov1 = client.get("/api/v1/admin/overview", headers=_hdr(adm)).json()
    assert ov1["total_assigned_cameras"] == 1
    assert ov1["pending_verification_cameras"] == 1

    # Admin CANNOT edit/activate/verify/permissions on unassigned camera (403!)
    assert client.patch(f"/api/v1/admin/cameras/{c_unassigned.id}", headers=_hdr(adm), json={"camera_name": "Tamper"}).status_code == 403
    assert client.patch(f"/api/v1/admin/cameras/{c_unassigned.id}/active", headers=_hdr(adm), json={"is_active": False}).status_code == 403
    assert client.post(f"/api/v1/admin/cameras/{c_unassigned.id}/verify", headers=_hdr(adm)).status_code == 403
    assert client.put(
        "/api/v1/admin/camera-permissions/bulk",
        headers=_hdr(adm),
        json={"user_id": 3, "camera_id": c_unassigned.id, "permissions": [], "replace_all": True},
    ).status_code == 403

    # 6. Admin CANNOT modify global Parameter Library definitions or Role Access Policies (403)
    assert client.patch(f"/api/v1/admin/parameters/{brightness_id}", headers=_hdr(adm), json={"name": "Hack"}).status_code == 403
    assert client.patch(f"/api/v1/admin/parameters/{brightness_id}/deactivate", headers=_hdr(adm)).status_code == 403
    assert client.get("/api/v1/admin/policies", headers=_hdr(adm)).status_code == 403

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
    assert client.post("/api/v1/admin/users", headers=_hdr(usr), json={"username": "x", "password": "Password1!", "full_name": "XX", "phone_number": "9999999999", "age": 20}).status_code == 403

    # 8. Admin immutable audit history excludes unassigned camera AND private user overrides
    audit = client.get("/api/v1/admin/audit/history", headers=_hdr(adm)).json()
    assert audit["total"] >= 3
    assert all(e["camera_id"] == c_assigned.id for e in audit["events"])
    assert all(e["category"] != "user_override" for e in audit["events"])

    # 9. Reverse flow: Admin revokes user camera access -> user loses camera immediately
    assert client.delete(f"/api/v1/admin/users/3/cameras/{c_assigned.id}", headers=_hdr(adm)).status_code == 200
    after_rev = client.get("/api/v1/camera/my-cameras", headers=_hdr(usr)).json()["cameras"]
    assert all(c["camera_id"] != c_assigned.id for c in after_rev)

    # Deactivating scoped camera updates lifecycle cleanly
    d_cam = client.patch(f"/api/v1/admin/cameras/{c_assigned.id}/active", headers=_hdr(adm), json={"is_active": False})
    assert d_cam.status_code == 200 and d_cam.json()["camera"]["is_active"] is False
