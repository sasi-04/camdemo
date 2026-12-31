"""Tests for Phase 12 WS delivery ordering, missing mutation broadcasts, and connectivity fixes."""

from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock, MagicMock, patch

from app.models.camera import Camera
from app.models.camera_assignment import CameraAssignment
from app.models.jetson_device import JetsonDevice
from app.models.user import User
from app.services import event_bus
from app.services.camera_relay import CameraRelayHub
from app.services.camera_service import permanently_delete_camera
from app.services.user_service import hash_password
from app.services.ws_manager import WebSocketConnectionManager
from tests.conftest import clear_test_rate_limits


def _hdr(tok: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {tok}"}


def _login(client, username: str, password: str) -> dict:
    r = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert r.status_code == 200, r.text
    return r.json()


def _make_user(db, username: str, password: str, phone: str, role: str, *, can_create_inspectors: bool = False) -> User:
    u = User(
        username=username,
        password_hash=hash_password(password),
        full_name=f"User {username}",
        phone_number=phone,
        age=29,
        role=role,
        is_active=True,
        can_create_inspectors=can_create_inspectors,
    )
    db.add(u)
    db.commit()
    db.refresh(u)
    return u


def test_ws_manager_delivers_revoked_and_deleted_events_only_to_affected_user():
    mgr = WebSocketConnectionManager()
    ws_admin = AsyncMock()
    ws_affected = AsyncMock()
    ws_other = AsyncMock()
    mgr._connections = {
        "c-adm": {"ws": ws_admin, "user_id": 1, "username": "adm", "role": "admin"},
        "c-aff": {"ws": ws_affected, "user_id": 10, "username": "insp1", "role": "user"},
        "c-oth": {"ws": ws_other, "user_id": 20, "username": "insp2", "role": "user"},
    }

    # Even though camera 999 has NO remaining allocated DB row, notify_user_ids delivers strictly to user 10 + admin.
    envelope = event_bus.build_event(
        "camera.deleted",
        {"camera_id": 999, "camera_name": "Deleted Cam"},
        roles=["super_admin", "admin", "user"],
        notify_user_ids=[10],
    )
    sent = asyncio.run(mgr.broadcast_envelope(envelope))
    assert sent == 2
    ws_admin.send_json.assert_awaited_once()
    ws_affected.send_json.assert_awaited_once()
    ws_other.send_json.assert_not_awaited()
    # Internal routing keys must be stripped before reaching client.
    payload = ws_affected.send_json.call_args.args[0]
    assert "_notify_user_ids" not in payload
    assert "_roles" not in payload


def test_non_relay_camera_none_is_online_returns_false(client, db_session):
    clear_test_rate_limits()
    insp = _make_user(db_session, "p12_insp_none", "SafePass123!", "9910001001", "user")
    cam = Camera(
        camera_name="P12 HTTP Null Online",
        device_identifier="http:p12-null-1",
        source_type="ip",
        connection_method="rtsp",
        transport_mode="http",
        lifecycle_status="ACTIVE",
        is_active=True,
        is_online=False,
    )
    db_session.add(cam)
    db_session.commit()
    db_session.refresh(cam)
    db_session.add(CameraAssignment(user_id=insp.id, camera_id=cam.id, status="allocated"))
    db_session.commit()

    tok = _login(client, insp.username, "SafePass123!")["access_token"]
    res = client.get("/api/v1/camera/my-cameras", headers=_hdr(tok))
    assert res.status_code == 200, res.text
    rows = res.json().get("cameras") or res.json().get("assignments") or []
    match = next(c for c in rows if c["camera_id"] == cam.id)
    assert match["is_online"] is False
    # Also confirm app/api/camera.py and app/api/inspector.py no longer coerce None -> True
    cam_src = open("app/api/camera.py", encoding="utf-8").read()
    insp_src = open("app/api/inspector.py", encoding="utf-8").read()
    assert "is not False" not in cam_src
    assert "camera.is_online is not False" not in insp_src


def test_missing_mutation_ws_events_and_delete_notify_user_ids(client, db_session):
    clear_test_rate_limits()
    sa = _make_user(db_session, "p12_sa", "SafePass123!", "9910001010", "super_admin", can_create_inspectors=True)
    insp = _make_user(db_session, "p12_insp", "SafePass123!", "9910001011", "user")
    sa_tok = _login(client, sa.username, "SafePass123!")["access_token"]

    emitted: list[tuple[str, dict, dict]] = []

    def fake_publish(event, data, roles=None, target_user_id=None, notify_user_ids=None, client=None):
        emitted.append((event, data, {"roles": roles, "target_user_id": target_user_id, "notify_user_ids": notify_user_ids}))
        return True

    with patch("app.services.event_bus.publish_event", side_effect=fake_publish):
        # Route & Bus mutations
        r = client.post(
            "/api/v1/super-admin/routes",
            json={"route_id": "P12-R1", "route_name": "Route One"},
            headers=_hdr(sa_tok),
        )
        assert r.status_code == 201, r.text
        route_pk = (r.json().get("route") or r.json())["id"]

        b = client.post(
            "/api/v1/super-admin/buses",
            json={"bus_id": "P12-BUS-1", "current_route_id": route_pk},
            headers=_hdr(sa_tok),
        )
        assert b.status_code == 201, b.text
        bus_pk = (b.json().get("bus") or b.json())["id"]

        # Validator & Jetson mutations
        v = client.post(
            "/api/v1/super-admin/validators",
            json={"mac_address": "AA:BB:CC:DD:EE:12", "bus_pk": bus_pk},
            headers=_hdr(sa_tok),
        )
        assert v.status_code == 201, v.text

        j = client.post(
            "/api/v1/super-admin/jetsons",
            json={"jetson_device_id": "p12-jetson-01", "bus_pk": bus_pk},
            headers=_hdr(sa_tok),
        )
        assert j.status_code == 201, j.text

        # Inspector route assignment + revoke emits inspector.assignment_changed
        ar = client.post(
            "/api/v1/admin/inspector-assignments/routes",
            json={"user_id": insp.id, "route_pk": route_pk},
            headers=_hdr(sa_tok),
        )
        assert ar.status_code == 201, ar.text

        rr = client.delete(
            f"/api/v1/admin/inspector-assignments/routes/{insp.id}/{route_pk}",
            headers=_hdr(sa_tok),
        )
        assert rr.status_code == 200, rr.text

        # Invitation create emits invitation.updated with ZERO raw token
        inv = client.post(
            f"/api/v1/admin/inspectors/{insp.id}/invitations",
            json={"expire_hours": 24},
            headers=_hdr(sa_tok),
        )
        assert inv.status_code == 201, inv.text
        raw_tok = inv.json()["invitation_token"]

        # Camera delete captures affected user IDs before deleting assignments
        cam = Camera(
            camera_name="P12 Delete Cam",
            device_identifier="usb:p12-del-1",
            source_type="usb",
            connection_method="agent_relay",
            transport_mode="relay",
            lifecycle_status="ACTIVE",
            is_active=True,
            is_online=False,
        )
        db_session.add(cam)
        db_session.commit()
        db_session.refresh(cam)
        db_session.add(CameraAssignment(user_id=insp.id, camera_id=cam.id, status="allocated"))
        db_session.commit()
        asyncio.run(permanently_delete_camera(db_session, cam, actor_user_id=sa.id))

    names = [e[0] for e in emitted]
    for expected in ("route.updated", "bus.updated", "validator.updated", "jetson.updated", "inspector.assignment_changed", "invitation.updated", "camera.deleted"):
        assert expected in names, f"Missing WS event {expected}; got {names}"

    inv_events = [e for e in emitted if e[0] == "invitation.updated"]
    assert raw_tok not in str(inv_events)

    del_events = [e for e in emitted if e[0] == "camera.deleted"]
    assert del_events[-1][2]["notify_user_ids"] == [insp.id]


def test_relay_hub_syncs_only_matching_registered_jetson(db_session):
    jet = JetsonDevice(
        jetson_device_id="p12-real-jetson",
        connectivity_status="unknown",
        is_active=True,
    )
    db_session.add(jet)
    db_session.commit()
    db_session.refresh(jet)

    hub = CameraRelayHub()
    emitted = []

    def fake_publish(event, data, roles=None, target_user_id=None, notify_user_ids=None, client=None):
        emitted.append((event, data))
        return True

    with patch("app.services.event_bus.publish_event", side_effect=fake_publish):
        with patch("app.db.database.SessionLocal", return_value=MagicMock(
            query=db_session.query,
            commit=db_session.commit,
            close=lambda: None,
        )):
            hub._sync_matching_jetson_connectivity("unregistered-agent", "online")
            assert emitted == []
            hub._sync_matching_jetson_connectivity("p12-real-jetson", "online")

    db_session.refresh(jet)
    assert jet.connectivity_status == "online"
    assert jet.last_heartbeat_at is not None
    assert len(emitted) == 1
    assert emitted[0][0] == "jetson.updated"
    assert emitted[0][1]["connectivity_status"] == "online"


def test_ws_manager_enforces_notify_user_ids_when_camera_id_is_none():
    mgr = WebSocketConnectionManager()
    ws_admin = AsyncMock()
    ws_assigned = AsyncMock()
    ws_other = AsyncMock()
    mgr._connections = {
        "c-adm": {"ws": ws_admin, "user_id": 1, "username": "adm", "role": "admin"},
        "c-asg": {"ws": ws_assigned, "user_id": 10, "username": "insp1", "role": "user"},
        "c-oth": {"ws": ws_other, "user_id": 20, "username": "insp2", "role": "user"},
    }
    env = event_bus.build_event(
        "feds.selection.updated",
        {"bus_pk": 5, "bus_id": "BUS-05", "selected_camera_id": 99},
        roles=["super_admin", "admin", "user"],
        notify_user_ids=[10],
    )
    sent = asyncio.run(mgr.broadcast_envelope(env))
    assert sent == 2
    ws_admin.send_json.assert_awaited_once()
    ws_assigned.send_json.assert_awaited_once()
    ws_other.send_json.assert_not_awaited()


def test_fleet_and_feds_events_scoped_to_assigned_inspectors_only(client, db_session):
    clear_test_rate_limits()
    sa = _make_user(db_session, "p12s_sa", "SafePass123!", "9910002010", "super_admin", can_create_inspectors=True)
    insp_assigned = _make_user(db_session, "p12s_in1", "SafePass123!", "9910002011", "user")
    insp_other = _make_user(db_session, "p12s_in2", "SafePass123!", "9910002012", "user")
    sa_tok = _login(client, sa.username, "SafePass123!")["access_token"]

    emitted: list[tuple[str, dict, dict]] = []

    def fake_publish(event, data, roles=None, target_user_id=None, notify_user_ids=None, client=None):
        emitted.append((event, data, {"roles": roles, "notify_user_ids": notify_user_ids}))
        return True

    with patch("app.services.event_bus.publish_event", side_effect=fake_publish):
        r = client.post("/api/v1/super-admin/routes", json={"route_id": "P12S-R1", "route_name": "Scoped"}, headers=_hdr(sa_tok))
        assert r.status_code == 201, r.text
        route_pk = (r.json().get("route") or r.json())["id"]

        b = client.post("/api/v1/super-admin/buses", json={"bus_id": "P12S-B1", "current_route_id": route_pk}, headers=_hdr(sa_tok))
        assert b.status_code == 201, b.text
        bus_pk = (b.json().get("bus") or b.json())["id"]

        # Before any Inspector is assigned, route/bus events must exclude 'user' role completely.
        pre_events = [e for e in emitted if e[0] in ("route.updated", "bus.updated")]
        assert len(pre_events) == 2
        for _ev, _data, meta in pre_events:
            assert "user" not in (meta["roles"] or [])

        # Assign ONLY insp_assigned to route & bus.
        assert client.post("/api/v1/admin/inspector-assignments/routes", json={"user_id": insp_assigned.id, "route_pk": route_pk}, headers=_hdr(sa_tok)).status_code == 201
        assert client.post("/api/v1/admin/inspector-assignments/buses", json={"user_id": insp_assigned.id, "bus_pk": bus_pk}, headers=_hdr(sa_tok)).status_code == 201

        emitted.clear()
        v = client.post("/api/v1/super-admin/validators", json={"mac_address": "AA:BB:CC:DD:EE:99", "bus_pk": bus_pk}, headers=_hdr(sa_tok))
        assert v.status_code == 201, v.text
        j = client.post("/api/v1/super-admin/jetsons", json={"jetson_device_id": "p12s-jet-1", "bus_pk": bus_pk}, headers=_hdr(sa_tok))
        assert j.status_code == 201, j.text
        u_bus = client.patch(f"/api/v1/super-admin/buses/{bus_pk}", json={"registration_number": "REG-P12S"}, headers=_hdr(sa_tok))
        assert u_bus.status_code == 200, u_bus.text
        u_route = client.patch(f"/api/v1/super-admin/routes/{route_pk}", json={"route_name": "Scoped 2"}, headers=_hdr(sa_tok))
        assert u_route.status_code == 200, u_route.text

        for name in ("validator.updated", "jetson.updated", "bus.updated", "route.updated"):
            ev = next(e for e in emitted if e[0] == name)
            assert ev[2]["notify_user_ids"] == [insp_assigned.id]
            assert insp_other.id not in ev[2]["notify_user_ids"]

        # Cloudflare hostname update must emit camera.updated (not camera.bus_assigned).
        cam = Camera(
            camera_name="P12S CF Cam",
            device_identifier="rtsp:p12s-cf-1",
            source_type="ip_rtsp",
            connection_method="rtsp",
            transport_mode="relay",
            lifecycle_status="ACTIVE",
            is_active=True,
            is_online=False,
        )
        db_session.add(cam)
        db_session.commit()
        db_session.refresh(cam)
        emitted.clear()
        cf = client.put(f"/api/v1/admin/cloudflare/cameras/{cam.id}/hostname", json={"cf_hostname": None}, headers=_hdr(sa_tok))
        assert cf.status_code == 200, cf.text
        assert [e[0] for e in emitted] == ["camera.updated"]

