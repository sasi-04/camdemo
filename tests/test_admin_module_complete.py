"""End-to-end backend tests for the FEDS Console Complete Admin Module."""

from __future__ import annotations

import asyncio
import hashlib
import os
import subprocess
import sys
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

from app.core.config import settings
from app.core.rate_limiter import clear_fallback_buckets, limiter
from app.main import app
from app.models.assignment_audit_log import AssignmentAuditLog
from app.models.bus import Bus
from app.models.camera import Camera
from app.models.camera_parameter import CameraParameter
from app.models.camera_parameter_assignment import CameraParameterAssignment
from app.models.camera_parameter_value import CameraParameterValue
from app.models.inspector_invitation import InspectorInvitation
from app.models.parameter_type import ParameterType
from app.models.user import User
from app.services.camera_relay import CameraRelayHub, RelayCameraState
from app.services.user_service import hash_password


def _hdr(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _login(client: TestClient, username: str, password: str) -> dict:
    r = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert r.status_code == 200, r.text
    return r.json()


def _create_user(db, username: str, password: str, phone: str, role: str, *, can_create_inspectors: bool = False) -> User:
    u = User(
        username=username,
        password_hash=hash_password(password),
        full_name=f"Test {username}",
        phone_number=phone,
        age=28,
        role=role,
        is_active=True,
        can_create_inspectors=can_create_inspectors,
    )
    db.add(u)
    db.commit()
    db.refresh(u)
    return u


def _reset_rate_limits():
    limiter.reset()
    clear_fallback_buckets()


def test_admin_module_end_to_end_rbac_fleet_invitations_scoping_and_hw_failures(client, db_session):
    _reset_rate_limits()

    sa = _create_user(db_session, "adm_mod_sa", "SafePass123!", "9800001001", "super_admin", can_create_inspectors=True)
    adm_no_create = _create_user(db_session, "adm_mod_a1", "SafePass123!", "9800001002", "admin", can_create_inspectors=False)
    adm_can_create = _create_user(db_session, "adm_mod_a2", "SafePass123!", "9800001003", "admin", can_create_inspectors=True)
    insp = _create_user(db_session, "adm_mod_insp", "OldPass123!", "9800001004", "user")

    sa_tok = _login(client, sa.username, "SafePass123!")["access_token"]
    a1_tok = _login(client, adm_no_create.username, "SafePass123!")["access_token"]
    a2_tok = _login(client, adm_can_create.username, "SafePass123!")["access_token"]
    insp_tok = _login(client, insp.username, "OldPass123!")["access_token"]

    # 1. Auth & RBAC boundaries
    assert client.get("/api/v1/admin/dashboard").status_code == 401
    assert client.get("/api/v1/admin/dashboard", headers=_hdr(insp_tok)).status_code == 403
    assert client.get("/api/v1/admin/dashboard", headers=_hdr(a1_tok)).status_code == 200
    assert client.get("/api/v1/admin/dashboard", headers=_hdr(sa_tok)).status_code == 200

    # Admin blocked from Super Admin-only mutations
    assert client.post("/api/v1/super-admin/routes", json={"route_id": "X"}, headers=_hdr(a1_tok)).status_code == 403
    assert client.post("/api/v1/super-admin/buses", json={"bus_id": "X"}, headers=_hdr(a1_tok)).status_code == 403
    assert client.post("/api/v1/super-admin/validators", json={"mac_address": "aa:bb:cc:dd:ee:01"}, headers=_hdr(a1_tok)).status_code == 403
    assert client.post("/api/v1/super-admin/jetsons", json={"jetson_device_id": "J-1"}, headers=_hdr(a1_tok)).status_code == 403
    assert client.delete("/api/v1/super-admin/cameras/99999", headers=_hdr(a1_tok)).status_code == 403
    assert client.get("/api/v1/super-admin/audit-logs", headers=_hdr(a1_tok)).status_code == 403

    # 2. can_create_inspectors enforcement & no role escalation
    denied_create = client.post(
        "/api/v1/admin/users",
        json={
            "username": "new_insp_denied",
            "password": "Password123!",
            "full_name": "Denied Inspector",
            "phone_number": "9800001010",
            "age": 25,
            "role": "user",
        },
        headers=_hdr(a1_tok),
    )
    assert denied_create.status_code == 403

    escalate_create = client.post(
        "/api/v1/admin/users",
        json={
            "username": "escalated_adm",
            "password": "Password123!",
            "full_name": "Bad Admin",
            "phone_number": "9800001011",
            "age": 29,
            "role": "admin",
        },
        headers=_hdr(a2_tok),
    )
    assert escalate_create.status_code == 403

    ok_create = client.post(
        "/api/v1/admin/users",
        json={
            "username": "adm_mod_insp2",
            "password": "Password123!",
            "full_name": "Allowed Inspector",
            "phone_number": "9800001012",
            "age": 26,
            "role": "user",
        },
        headers=_hdr(a2_tok),
    )
    assert ok_create.status_code == 201, ok_create.text
    insp2_id = ok_create.json()["user"]["id"]

    # 3. Super Admin sets up Route A, Route B, Bus, Validator, Jetson, Cameras
    r1 = client.post("/api/v1/super-admin/routes", json={"route_id": "R-ADM-A", "route_name": "Alpha"}, headers=_hdr(sa_tok))
    r2 = client.post("/api/v1/super-admin/routes", json={"route_id": "R-ADM-B", "route_name": "Beta"}, headers=_hdr(sa_tok))
    assert r1.status_code == 201 and r2.status_code == 201
    route_a_pk = r1.json()["route"]["id"]
    route_b_pk = r2.json()["route"]["id"]

    bus_res = client.post(
        "/api/v1/super-admin/buses",
        json={"bus_id": "BUS-ADM-101", "registration_number": "CA-101", "current_route_id": route_a_pk},
        headers=_hdr(sa_tok),
    )
    assert bus_res.status_code == 201
    bus_pk = bus_res.json()["bus"]["id"]

    val_res = client.post(
        "/api/v1/super-admin/validators",
        json={"mac_address": "AA-BB-CC-11-22-33", "bus_pk": bus_pk},
        headers=_hdr(sa_tok),
    )
    assert val_res.status_code == 201
    val_id = val_res.json()["validator"]["id"]

    jet_res = client.post(
        "/api/v1/super-admin/jetsons",
        json={"jetson_device_id": "JETSON-ADM-101", "bus_pk": bus_pk, "validator_device_id": val_id},
        headers=_hdr(sa_tok),
    )
    assert jet_res.status_code == 201
    assert jet_res.json()["jetson"]["connectivity_integration_status"] == "pending_seedjetson_agent_contract"

    cam1 = Camera(
        camera_name="ADM Front Cam",
        device_identifier="usb:adm-front-101",
        source_type="usb",
        connection_method="agent_relay",
        lifecycle_status="VERIFIED",
        transport_mode="relay",
        is_active=True,
        is_online=True,
        hardware_capabilities={"brightness": {"supported": True, "min": 0, "max": 100}},
    )
    cam2 = Camera(
        camera_name="ADM Rear Cam",
        device_identifier="usb:adm-rear-101",
        source_type="usb",
        connection_method="agent_relay",
        lifecycle_status="ACTIVE",
        transport_mode="relay",
        is_active=True,
        is_online=True,
        hardware_capabilities={},
    )
    db_session.add_all([cam1, cam2])
    db_session.commit()
    db_session.refresh(cam1)
    db_session.refresh(cam2)

    _reset_rate_limits()

    # 4. Admin fleet visibility & operational camera-to-bus + FEDS selection
    assert client.get("/api/v1/admin/routes", headers=_hdr(a1_tok)).status_code == 200
    assert client.get("/api/v1/admin/validators", headers=_hdr(a1_tok)).status_code == 200
    jetsons = client.get("/api/v1/admin/jetsons", headers=_hdr(a1_tok)).json()["jetsons"]
    assert any(j["jetson_device_id"] == "JETSON-ADM-101" and j["route_id"] == "R-ADM-A" for j in jetsons)

    cf_status = client.get("/api/v1/admin/cloudflare/status", headers=_hdr(a1_tok))
    assert cf_status.status_code == 200
    assert "token" not in str(cf_status.json()).lower() or "configured" in str(cf_status.json()).lower()

    assert client.post(f"/api/v1/admin/cameras/{cam1.id}/bus", json={"bus_pk": bus_pk}, headers=_hdr(a1_tok)).status_code == 200
    assert client.post(f"/api/v1/admin/cameras/{cam2.id}/bus", json={"bus_pk": bus_pk}, headers=_hdr(a1_tok)).status_code == 200

    # Compatibility keeps unreported parameters UNKNOWN (not UNSUPPORTED)
    pt = ParameterType(name="AdmInt", control_type="number", description="int", configuration_schema={"data_type": "integer"}, is_active=True)
    db_session.add(pt)
    db_session.flush()
    p_bright = CameraParameter(name="Adm Brightness", key="brightness", parameter_type_id=pt.id, default_value=50, is_active=True)
    p_unk = CameraParameter(name="Adm Gamma", key="gamma_unknown", parameter_type_id=pt.id, default_value=10, is_active=True)
    db_session.add_all([p_bright, p_unk])
    db_session.flush()
    db_session.add(CameraParameterAssignment(camera_id=cam1.id, parameter_id=p_bright.id))
    db_session.add(CameraParameterValue(camera_id=cam1.id, parameter_id=p_bright.id, value=45))
    db_session.commit()

    compat = client.get(f"/api/v1/admin/cameras/{cam1.id}/compatibility", headers=_hdr(a1_tok)).json()["parameters"]
    by_key = {p["key"]: p["compatibility"] for p in compat}
    assert by_key["brightness"] == "SUPPORTED"
    assert by_key["gamma_unknown"] == "UNKNOWN"

    # Admin selects FEDS camera and cannot move it while selected
    sel1 = client.put(f"/api/v1/admin/buses/{bus_pk}/feds-selection", json={"camera_id": cam1.id, "reason": "initial"}, headers=_hdr(a1_tok))
    assert sel1.status_code == 200
    assert client.post(f"/api/v1/admin/cameras/{cam1.id}/bus", json={"bus_pk": None}, headers=_hdr(a1_tok)).status_code == 409

    # Admin transitions bus to ready now that all 5 conditions hold
    ready_res = client.patch(f"/api/v1/admin/buses/{bus_pk}/status", json={"status": "ready"}, headers=_hdr(a1_tok))
    assert ready_res.status_code == 200, ready_res.text

    # Switch FEDS selection & check history preserved
    sel2 = client.put(f"/api/v1/admin/buses/{bus_pk}/feds-selection", json={"camera_id": cam2.id, "reason": "swap"}, headers=_hdr(a1_tok))
    assert sel2.status_code == 200
    hist = client.get(f"/api/v1/admin/feds-selections/history?bus_pk={bus_pk}", headers=_hdr(a1_tok)).json()["history"]
    assert len(hist) == 2
    assert hist[0]["previous_camera_name_snapshot"] == "ADM Front Cam"

    # 5. Inspector outer boundary scoping (route -> bus -> camera) + fail-closed on route change
    assert client.post(
        "/api/v1/admin/inspector-assignments/buses",
        json={"user_id": insp.id, "bus_pk": bus_pk},
        headers=_hdr(a1_tok),
    ).status_code == 409  # route not assigned yet

    assert client.post(
        f"/api/v1/admin/users/{insp.id}/cameras",
        json={"camera_ids": [cam1.id]},
        headers=_hdr(a1_tok),
    ).status_code == 409  # bus not assigned yet

    assert client.post(
        "/api/v1/admin/inspector-assignments/routes",
        json={"user_id": insp.id, "route_pk": route_a_pk},
        headers=_hdr(a1_tok),
    ).status_code == 201
    assert client.post(
        "/api/v1/admin/inspector-assignments/buses",
        json={"user_id": insp.id, "bus_pk": bus_pk},
        headers=_hdr(a1_tok),
    ).status_code == 201
    assert client.post(
        f"/api/v1/admin/users/{insp.id}/cameras",
        json={"camera_ids": [cam1.id]},
        headers=_hdr(a1_tok),
    ).status_code == 200

    # Verify-and-activate cam1 so it becomes visible to Inspectors (USER_VISIBLE_LIFECYCLE_STATUSES = ACTIVE/ASSIGNED)
    assert client.post(f"/api/v1/admin/cameras/{cam1.id}/verify?activate=true", headers=_hdr(a1_tok)).status_code == 200
    assert [c["camera_id"] for c in client.get("/api/v1/camera/my-cameras", headers=_hdr(insp_tok)).json()["cameras"]] == [cam1.id]

    # Reassign bus from Route A -> Route B: Bus ID stays permanent, Jetson inherits R-ADM-B, Inspector fails closed!
    reassign = client.post(
        f"/api/v1/admin/buses/{bus_pk}/route",
        json={"route_pk": route_b_pk, "reason": "schedule shift"},
        headers=_hdr(a1_tok),
    )
    assert reassign.status_code == 200
    assert reassign.json()["bus"]["bus_id"] == "BUS-ADM-101"
    assert reassign.json()["bus"]["current_route_id"] == "R-ADM-B"
    assert client.get("/api/v1/camera/my-cameras", headers=_hdr(insp_tok)).json()["cameras"] == []
    assert client.get(f"/api/v1/configuration/cameras/{cam1.id}/parameters", headers=_hdr(insp_tok)).status_code == 403

    _reset_rate_limits()

    # 6. Inspector one-time invitation (hashed at rest, single-use, expiry audit)
    inv_res = client.post(f"/api/v1/admin/inspectors/{insp2_id}/invitations", json={"expire_hours": 24}, headers=_hdr(a1_tok))
    assert inv_res.status_code == 201, inv_res.text
    raw_token = inv_res.json()["invitation_token"]
    assert inv_res.json()["email_sent"] is False

    inv_row = db_session.query(InspectorInvitation).filter(InspectorInvitation.user_id == insp2_id).first()
    assert inv_row is not None
    assert inv_row.token_hash == hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
    db_session.rollback()
    assert raw_token not in str(client.get(f"/api/v1/admin/inspectors/{insp2_id}/invitations", headers=_hdr(a1_tok)).json())
    assert raw_token not in str(client.get("/api/v1/admin/audit-logs", headers=_hdr(a1_tok)).json())

    # Accept invitation sets password & marks consumed
    accept = client.post("/api/v1/auth/accept-invitation", json={"token": raw_token, "new_password": "BrandNewPassword1!"})
    assert accept.status_code == 200, accept.text
    # Reuse rejected
    reuse = client.post("/api/v1/auth/accept-invitation", json={"token": raw_token, "new_password": "AnotherPassword1!"})
    assert reuse.status_code == 409
    # Login works with new password
    assert _login(client, "adm_mod_insp2", "BrandNewPassword1!")["role"] == "user"

    # Expired token returns 410 and audits
    exp_res = client.post(f"/api/v1/admin/inspectors/{insp2_id}/invitations", json={"expire_hours": 1}, headers=_hdr(a1_tok))
    exp_token = exp_res.json()["invitation_token"]
    exp_row = db_session.query(InspectorInvitation).filter(InspectorInvitation.token_hash == hashlib.sha256(exp_token.encode("utf-8")).hexdigest()).first()
    exp_row.expires_at = datetime.now(timezone.utc) - timedelta(minutes=5)
    db_session.commit()
    db_session.expire_all()
    assert client.post("/api/v1/auth/accept-invitation", json={"token": exp_token, "new_password": "ExpiredTry1!"}).status_code == 410

    # 7. Hardware parameter update failure preserves last-known-good value and records failed audit row
    with patch("app.api.parameter_allocation.camera_relay_hub.send_parameter_command", new=AsyncMock(return_value={"ok": False, "status": "timeout", "error": "Camera ACK timeout"})):
        fail_res = client.put(
            f"/api/v1/configuration/cameras/{cam1.id}/parameters/{p_bright.id}",
            json={"value": 77},
            headers=_hdr(a1_tok),
        )
    assert fail_res.status_code == 502
    assert fail_res.json()["hardware_applied"] is False
    assert fail_res.json()["confirmed_value"] == 45
    db_session.expire_all()
    stored = db_session.query(CameraParameterValue).filter(
        CameraParameterValue.camera_id == cam1.id, CameraParameterValue.parameter_id == p_bright.id
    ).first()
    assert stored.value == 45

    updates = client.get(f"/api/v1/admin/parameter-updates?camera_id={cam1.id}&result=failed", headers=_hdr(a1_tok)).json()["updates"]
    assert len(updates) == 1
    assert updates[0]["requested_value"] == 77
    assert updates[0]["previous_value"] == 45
    assert updates[0]["result"] == "failed"

    # 8. Dashboard & audit logs reflect real DB state and omit Super Admin-only events
    dash = client.get("/api/v1/admin/dashboard", headers=_hdr(a1_tok)).json()
    assert dash["metrics"]["total_buses"] >= 1
    assert dash["metrics"]["total_inspectors"] >= 2
    assert dash["metrics"]["cameras_selected_for_feds"] >= 1

    sa_only_audit = AssignmentAuditLog(
        actor_user_id=sa.id,
        action="admin_scope_updated",
        details={"note": "super-admin-only"},
    )
    db_session.add(sa_only_audit)
    db_session.commit()
    adm_logs = client.get("/api/v1/admin/audit-logs?limit=200", headers=_hdr(a1_tok)).json()["logs"]
    assert all(l["action"] != "admin_scope_updated" for l in adm_logs)


def test_camera_relay_serializes_concurrent_parameter_commands():
    hub = CameraRelayHub()
    hub._agent_ws = object()
    hub._cameras[1] = RelayCameraState(camera_id=1, camera_connected=True)

    active = 0
    max_active = 0

    async def fake_send(_ws, payload):
        nonlocal active, max_active
        active += 1
        max_active = max(max_active, active)
        await asyncio.sleep(0.03)
        hub.resolve_ack(payload["request_id"], {"ok": True, "status": "applied", "applied_value": payload["value"]})
        active -= 1
        return True

    hub._send_agent_json = fake_send

    async def run():
        r1, r2 = await asyncio.gather(
            hub.send_parameter_command(1, "brightness", 10, timeout=2.0),
            hub.send_parameter_command(1, "brightness", 20, timeout=2.0),
        )
        return r1, r2

    res1, res2 = asyncio.run(run())
    assert res1["ok"] and res2["ok"]
    assert max_active == 1


def test_migration_0014_upgrade_downgrade_idempotent():
    base_url = settings.DATABASE_URL
    if "postgresql" not in base_url:
        pytest.skip("PostgreSQL required for migration round-trip test")

    tmp_db = f"feds_mig0014_{uuid.uuid4().hex[:8]}"
    admin_url = base_url.rsplit("/", 1)[0] + "/postgres"
    tmp_url = base_url.rsplit("/", 1)[0] + f"/{tmp_db}"
    admin_engine = create_engine(admin_url, isolation_level="AUTOCOMMIT")

    with admin_engine.connect() as conn:
        conn.execute(text(f'CREATE DATABASE "{tmp_db}"'))
    try:
        env = {**os.environ, "DATABASE_URL": tmp_url}
        # First create schema through 0013 (use SQLAlchemy create_all + stamp 0013 to bypass pre-existing 0005 bug)
        tmp_engine = create_engine(tmp_url)
        from app.db.database import Base
        Base.metadata.create_all(bind=tmp_engine)
        with tmp_engine.begin() as conn:
            conn.execute(text("DROP TABLE IF EXISTS inspector_invitations"))
        tmp_engine.dispose()

        subprocess.run([sys.executable, "-m", "alembic", "stamp", "0013_inspector_fleet_scoping"], env=env, check=True)
        subprocess.run([sys.executable, "-m", "alembic", "upgrade", "head"], env=env, check=True)
        # Re-running upgrade is idempotent
        subprocess.run([sys.executable, "-m", "alembic", "upgrade", "head"], env=env, check=True)
        # Downgrade to 0013 drops table cleanly
        subprocess.run([sys.executable, "-m", "alembic", "downgrade", "0013_inspector_fleet_scoping"], env=env, check=True)
        tmp_engine = create_engine(tmp_url)
        with tmp_engine.connect() as conn:
            assert conn.execute(text("SELECT to_regclass('public.inspector_invitations')")).scalar() is None
        tmp_engine.dispose()
        # Re-upgrade to head restores table cleanly
        subprocess.run([sys.executable, "-m", "alembic", "upgrade", "head"], env=env, check=True)
        tmp_engine = create_engine(tmp_url)
        with tmp_engine.connect() as conn:
            assert conn.execute(text("SELECT to_regclass('public.inspector_invitations')")).scalar() == "inspector_invitations"
        tmp_engine.dispose()
    finally:
        with admin_engine.connect() as conn:
            conn.execute(text(f"SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '{tmp_db}' AND pid <> pg_backend_pid()"))
            conn.execute(text(f'DROP DATABASE IF EXISTS "{tmp_db}"'))
        admin_engine.dispose()
