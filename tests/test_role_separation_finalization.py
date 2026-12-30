"""Comprehensive automated tests for Role Separation Finalization (Rules 1-21)."""

from __future__ import annotations

import hashlib
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from app.core.rate_limiter import clear_fallback_buckets, limiter
from app.models.camera import Camera
from app.models.inspector_invitation import InspectorInvitation
from app.models.user import User
from app.services.user_service import hash_password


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


def _reset():
    limiter.reset()
    clear_fallback_buckets()


def test_inspector_management_camera_revocation_and_queue_permissions(client, db_session):
    _reset()
    sa = _make_user(db_session, "fin_sa", "SafePass123!", "9700001001", "super_admin", can_create_inspectors=True)
    adm_no_create = _make_user(db_session, "fin_adm_no", "SafePass123!", "9700001002", "admin", can_create_inspectors=False)
    adm_yes_create = _make_user(db_session, "fin_adm_yes", "SafePass123!", "9700001003", "admin", can_create_inspectors=True)
    insp = _make_user(db_session, "fin_insp", "OldPass123!", "9700001004", "user")

    sa_tok = _login(client, sa.username, "SafePass123!")["access_token"]
    a_no_tok = _login(client, adm_no_create.username, "SafePass123!")["access_token"]
    a_yes_tok = _login(client, adm_yes_create.username, "SafePass123!")["access_token"]

    # 1. Admin CANNOT permanently delete an Inspector (even with can_create_inspectors=True) -> HTTP 403
    assert client.delete(f"/api/v1/admin/users/{insp.id}", headers=_hdr(a_no_tok)).status_code == 403
    assert client.delete(f"/api/v1/admin/users/{insp.id}", headers=_hdr(a_yes_tok)).status_code == 403

    # 3 & 4. Admin can deactivate & reactivate an Inspector
    assert client.patch(f"/api/v1/admin/users/{insp.id}/active", json={"is_active": False}, headers=_hdr(a_no_tok)).status_code == 200
    assert client.patch(f"/api/v1/admin/users/{insp.id}/active", json={"is_active": True}, headers=_hdr(a_no_tok)).status_code == 200

    # 5, 6, 7. Inspector creation authorization
    assert client.post(
        "/api/v1/admin/users",
        json={"username": "fin_blocked", "password": "StrongPassword123!", "full_name": "Blocked Insp", "phone_number": "9700001010", "age": 25, "role": "user"},
        headers=_hdr(a_no_tok),
    ).status_code == 403
    created_by_adm = client.post(
        "/api/v1/admin/users",
        json={"username": "fin_by_adm", "password": "StrongPassword123!", "full_name": "By Admin", "phone_number": "9700001011", "age": 26, "role": "user"},
        headers=_hdr(a_yes_tok),
    )
    assert created_by_adm.status_code == 201
    created_by_sa = client.post(
        "/api/v1/super-admin/users",
        json={"username": "fin_by_sa", "password": "StrongPassword123!", "full_name": "By SA", "phone_number": "9700001012", "age": 27, "role": "user"},
        headers=_hdr(sa_tok),
    )
    assert created_by_sa.status_code == 201

    # 2. Super Admin CAN permanently delete an Inspector
    del_id = created_by_adm.json()["user"]["id"]
    assert client.delete(f"/api/v1/admin/users/{del_id}", headers=_hdr(sa_tok)).status_code == 200

    # 8, 9, 10. Camera REVOKED restricted to Super Admin; normal Admin camera ops work
    cam = Camera(
        camera_name="FIN Bus Cam",
        device_identifier="usb:fin-bus-1",
        source_type="usb",
        connection_method="agent_relay",
        lifecycle_status="ACTIVE",
        transport_mode="relay",
        is_active=True,
        is_online=False,
    )
    db_session.add(cam)
    db_session.commit()
    db_session.refresh(cam)

    _reset()
    assert client.patch(f"/api/v1/super-admin/cameras/{cam.id}/lifecycle", json={"lifecycle_status": "DEACTIVATED"}, headers=_hdr(a_no_tok)).status_code == 200
    assert client.patch(f"/api/v1/super-admin/cameras/{cam.id}/lifecycle", json={"lifecycle_status": "ACTIVE"}, headers=_hdr(a_no_tok)).status_code == 200
    assert client.patch(f"/api/v1/super-admin/cameras/{cam.id}/lifecycle", json={"lifecycle_status": "REVOKED"}, headers=_hdr(a_no_tok)).status_code == 403
    assert client.patch(f"/api/v1/super-admin/cameras/{cam.id}/lifecycle", json={"lifecycle_status": "REVOKED"}, headers=_hdr(sa_tok)).status_code == 200

    # 11, 12, 13, 14. Queue DLQ reprocess allowed for Admin; Worker pause/resume SA-only
    with patch("app.api.queue.redis_queue.reprocess_dlq_message", return_value={"requeued": True, "stream_id": "1-0", "message_id": "m-1"}), \
         patch("app.api.queue.redis_queue.record_queue_audit", return_value={"action": "reprocess_dlq"}), \
         patch("app.api.queue.redis_queue.set_worker_paused") as pause_mock:
        assert client.post("/api/v1/queue/dlq/1-0/reprocess", headers=_hdr(a_no_tok)).status_code == 200
        assert client.post("/api/v1/queue/worker/pause", headers=_hdr(a_no_tok)).status_code == 403
        assert client.post("/api/v1/queue/worker/resume", headers=_hdr(a_no_tok)).status_code == 403
        pause_mock.assert_not_called()

        assert client.post("/api/v1/queue/worker/pause", headers=_hdr(sa_tok)).status_code == 200
        assert client.post("/api/v1/queue/worker/resume", headers=_hdr(sa_tok)).status_code == 200
        assert pause_mock.call_count == 2


def test_public_registration_disabled_and_invitation_lifecycle(client, db_session):
    _reset()
    # 15. Public Inspector self-registration is disabled for both full and empty payloads
    assert client.post(
        "/api/v1/auth/register",
        json={"username": "self_reg", "password": "Password1!", "full_name": "Self Reg", "phone_number": "9700002001", "age": 25},
    ).status_code == 403
    assert client.post("/api/v1/auth/register", json={}).status_code == 403

    sa = _make_user(db_session, "inv_sa", "SafePass123!", "9700002010", "super_admin")
    insp = _make_user(db_session, "inv_insp", "InitialTemp1!", "9700002011", "user")
    sa_tok = _login(client, sa.username, "SafePass123!")["access_token"]

    # 17. Invalid token rejected
    assert client.post(
        "/api/v1/auth/accept-invitation",
        json={"token": "completely-invalid-token-value-123", "new_password": "ValidPassword1!"},
    ).status_code == 404

    # 19. Revoked token rejected (generating a second invitation revokes the first)
    tok_revoked = client.post(f"/api/v1/admin/inspectors/{insp.id}/invitations", json={"expire_hours": 24}, headers=_hdr(sa_tok)).json()["invitation_token"]
    tok_expired = client.post(f"/api/v1/admin/inspectors/{insp.id}/invitations", json={"expire_hours": 24}, headers=_hdr(sa_tok)).json()["invitation_token"]
    assert client.post(
        "/api/v1/auth/accept-invitation",
        json={"token": tok_revoked, "new_password": "ValidPassword1!"},
    ).status_code == 409

    # 18. Expired token rejected
    exp_hash = hashlib.sha256(tok_expired.encode("utf-8")).hexdigest()
    exp_row = db_session.query(InspectorInvitation).filter(InspectorInvitation.token_hash == exp_hash).first()
    exp_row.expires_at = datetime.now(timezone.utc) - timedelta(minutes=1)
    db_session.commit()
    db_session.expire_all()
    assert client.post(
        "/api/v1/auth/accept-invitation",
        json={"token": tok_expired, "new_password": "ValidPassword1!"},
    ).status_code == 410

    # 16, 20, 21. Valid token redeemed once, activates Inspector login, reuse rejected
    _reset()
    tok_valid = client.post(f"/api/v1/admin/inspectors/{insp.id}/invitations", json={"expire_hours": 24}, headers=_hdr(sa_tok)).json()["invitation_token"]
    ok = client.post(
        "/api/v1/auth/accept-invitation",
        json={"token": tok_valid, "new_password": "FinalNewPassword1!"},
    )
    assert ok.status_code == 200, ok.text
    assert ok.json()["username"] == insp.username

    reused = client.post(
        "/api/v1/auth/accept-invitation",
        json={"token": tok_valid, "new_password": "AnotherPassword1!"},
    )
    assert reused.status_code == 409

    # Password bounds match centralized 12..128 policy
    assert client.post(
        "/api/v1/auth/accept-invitation",
        json={"token": tok_valid, "new_password": "short"},
    ).status_code == 422
    assert client.post(
        "/api/v1/auth/accept-invitation",
        json={"token": tok_valid, "new_password": "x" * 129},
    ).status_code == 422

    # Stream-health consistency: stale relay camera (no heartbeat) must report is_online=False
    stale_cam = Camera(
        camera_name="FIN Stale Relay Cam",
        device_identifier="usb:fin-stale-1",
        source_type="usb",
        connection_method="agent_relay",
        lifecycle_status="ACTIVE",
        transport_mode="relay",
        is_active=True,
        is_online=True,
        last_heartbeat_at=None,
    )
    db_session.add(stale_cam)
    db_session.commit()
    db_session.refresh(stale_cam)
    health_resp = client.get(f"/api/v1/admin/cameras/{stale_cam.id}/stream-health", headers=_hdr(sa_tok))
    assert health_resp.status_code == 200, health_resp.text
    assert health_resp.json()["is_online"] is False
    assert health_resp.json()["stream_health"]["is_online"] is False

    login = _login(client, insp.username, "FinalNewPassword1!")
    assert login["role"] == "user"
