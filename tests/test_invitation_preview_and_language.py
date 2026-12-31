"""Tests for Phase 11 invitation username preview endpoint and auth wording consistency."""

from __future__ import annotations

import hashlib
import logging
from datetime import datetime, timedelta, timezone

from app.models.inspector_invitation import InspectorInvitation
from app.models.user import User
from app.services.user_service import hash_password
from tests.conftest import clear_test_rate_limits


def _hdr(tok: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {tok}"}


def _login(client, username: str, password: str) -> dict:
    r = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert r.status_code == 200, r.text
    return r.json()


def _make_user(
    db,
    username: str,
    password: str,
    phone: str,
    role: str,
    *,
    is_active: bool = True,
    can_create_inspectors: bool = False,
) -> User:
    u = User(
        username=username,
        password_hash=hash_password(password),
        full_name=f"User {username}",
        phone_number=phone,
        age=29,
        role=role,
        is_active=is_active,
        can_create_inspectors=can_create_inspectors,
    )
    db.add(u)
    db.commit()
    db.refresh(u)
    return u


def test_preview_invitation_minimal_disclosure_and_lifecycle(client, db_session, caplog):
    clear_test_rate_limits()
    sa = _make_user(db_session, "p11_sa", "SafePass123!", "9800001001", "super_admin", can_create_inspectors=True)
    adm = _make_user(db_session, "p11_adm", "SafePass123!", "9800001002", "admin", can_create_inspectors=True)
    insp_a = _make_user(db_session, "p11_insp_a", "InitialTemp1!", "9800001003", "user")
    insp_b = _make_user(db_session, "p11_insp_b", "InitialTemp1!", "9800001004", "user")

    sa_tok = _login(client, sa.username, "SafePass123!")["access_token"]
    adm_tok = _login(client, adm.username, "SafePass123!")["access_token"]

    # GET must not be supported (never pass raw invitation tokens in query strings).
    assert client.get("/api/v1/auth/preview-invitation").status_code == 405

    # Invalid / short / unknown tokens rejected.
    assert client.post("/api/v1/auth/preview-invitation", json={"token": "short"}).status_code == 422
    assert client.post(
        "/api/v1/auth/preview-invitation",
        json={"token": "   short   " + " " * 10},
    ).status_code == 400
    assert client.post(
        "/api/v1/auth/preview-invitation",
        json={"token": "does-not-exist-token-0123456789"},
    ).status_code == 404

    with caplog.at_level(logging.DEBUG):
        # Super Admin creates invitation for insp_a; revoked when a second invite is generated.
        first_res = client.post(
            f"/api/v1/admin/inspectors/{insp_a.id}/invitations",
            json={"expire_hours": 24},
            headers=_hdr(sa_tok),
        )
        assert first_res.status_code == 201, first_res.text
        first_body = first_res.json()
        assert first_body["username"] == "p11_insp_a"
        assert first_body["email_sent"] is False
        assert "password" not in first_body
        revoked_token = first_body["invitation_token"]

        # Admin (with can_create_inspectors=True) creates invitation for insp_a, revoking the first.
        second_res = client.post(
            f"/api/v1/admin/inspectors/{insp_a.id}/invitations",
            json={"expire_hours": 24},
            headers=_hdr(adm_tok),
        )
        assert second_res.status_code == 201, second_res.text
        valid_token = second_res.json()["invitation_token"]
        assert second_res.json()["username"] == "p11_insp_a"

        # Revoked token rejected by preview.
        assert client.post("/api/v1/auth/preview-invitation", json={"token": revoked_token}).status_code == 409

        # Valid token preview returns ONLY username, role_label, and expires_at (no cross-user or PII leak).
        prev = client.post("/api/v1/auth/preview-invitation", json={"token": valid_token})
        assert prev.status_code == 200, prev.text
        prev_body = prev.json()
        assert set(prev_body.keys()) == {"username", "role_label", "expires_at"}
        assert prev_body["username"] == "p11_insp_a"
        assert prev_body["role_label"] == "Inspector"
        assert "p11_insp_b" not in prev.text
        assert "9800001003" not in prev.text

        # Preview is read-only and does not consume the token.
        prev2 = client.post("/api/v1/auth/preview-invitation", json={"token": valid_token})
        assert prev2.status_code == 200

        # Deactivated Inspector rejected on preview.
        insp_a.is_active = False
        db_session.commit()
        assert client.post("/api/v1/auth/preview-invitation", json={"token": valid_token}).status_code == 403
        insp_a.is_active = True
        db_session.commit()

        # Accepting consumes the token, returns actual username, and allows login with new password.
        clear_test_rate_limits()
        acc = client.post(
            "/api/v1/auth/accept-invitation",
            json={"token": valid_token, "new_password": "BrandNewSecurePassword1!"},
        )
        assert acc.status_code == 200, acc.text
        assert acc.json()["username"] == "p11_insp_a"

        # Both preview and accept reject the already-used token afterward.
        assert client.post("/api/v1/auth/preview-invitation", json={"token": valid_token}).status_code == 409
        assert client.post(
            "/api/v1/auth/accept-invitation",
            json={"token": valid_token, "new_password": "AnotherSecurePassword1!"},
        ).status_code == 409

        # Expired token rejected by preview.
        exp_res = client.post(
            f"/api/v1/admin/inspectors/{insp_b.id}/invitations",
            json={"expire_hours": 24},
            headers=_hdr(sa_tok),
        )
        exp_token = exp_res.json()["invitation_token"]
        exp_hash = hashlib.sha256(exp_token.encode("utf-8")).hexdigest()
        exp_row = db_session.query(InspectorInvitation).filter(InspectorInvitation.token_hash == exp_hash).first()
        exp_row.expires_at = datetime.now(timezone.utc) - timedelta(minutes=5)
        db_session.commit()
        db_session.expire_all()
        assert client.post("/api/v1/auth/preview-invitation", json={"token": exp_token}).status_code == 410

        # Raw invitation tokens must never be logged.
        for tok in (revoked_token, valid_token, exp_token):
            assert tok not in caplog.text

    login = _login(client, "p11_insp_a", "BrandNewSecurePassword1!")
    assert login["role"] == "user"
    assert login["username"] == "p11_insp_a"


def test_auth_wording_consistency(client):
    clear_test_rate_limits()
    reg = client.post("/api/v1/auth/register", json={})
    assert reg.status_code == 403
    assert "Contact an Admin for an invitation." in reg.json()["detail"]

    bad_ref = client.post("/api/v1/auth/refresh", json={"refresh_token": "invalid-token-value"})
    assert bad_ref.status_code == 401
    assert "Please sign in again." in bad_ref.json()["detail"]
