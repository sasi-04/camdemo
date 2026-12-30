"""Comprehensive API, JWT, Refresh Token, RBAC, IDOR, Validation, WS & Header security tests."""

from __future__ import annotations

import threading
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import jwt
import pytest
from starlette.websockets import WebSocketDisconnect

from app.core.config import settings
from app.models.assignment_audit_log import AssignmentAuditLog
from app.models.camera import Camera
from app.models.camera_assignment import CameraAssignment
from app.models.refresh_token import RefreshToken
from app.models.user import User


def _login(client, username: str, password: str):
    resp = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert resp.status_code == 200, resp.text
    return resp.json()


def _hdr(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _mint(payload: dict, *, secret: str | None = None, algorithm: str = "HS256") -> str:
    return jwt.encode(payload, secret or settings.JWT_SECRET, algorithm=algorithm)


def test_jwt_validation_matrix_and_missing_claims(client, db_session):
    now = datetime.now(timezone.utc)
    sa_id = db_session.query(User).filter(User.username == "superadmin_test").first().id

    # Valid access token works
    tokens = _login(client, "superadmin_test", "Super@123")
    ok = client.get("/api/v1/super-admin/parameters", headers=_hdr(tokens["access_token"]))
    assert ok.status_code == 200

    # Wrong signature
    bad_sig = _mint(
        {"sub": str(sa_id), "type": "access", "jti": str(uuid4()), "iat": now, "exp": now + timedelta(minutes=5)},
        secret="completely-different-secret-0123456789abcdef0123456789abcdef",
    )
    assert client.get("/api/v1/super-admin/parameters", headers=_hdr(bad_sig)).status_code == 401

    # Wrong algorithm (HS512)
    hs512 = _mint(
        {"sub": str(sa_id), "type": "access", "jti": str(uuid4()), "iat": now, "exp": now + timedelta(minutes=5)},
        algorithm="HS512",
    )
    assert client.get("/api/v1/super-admin/parameters", headers=_hdr(hs512)).status_code == 401

    # Expired token
    expired = _mint(
        {"sub": str(sa_id), "type": "access", "jti": str(uuid4()), "iat": now - timedelta(hours=1), "exp": now - timedelta(seconds=5)}
    )
    assert client.get("/api/v1/super-admin/parameters", headers=_hdr(expired)).status_code == 401

    # Refresh token used as access token -> 401
    assert client.get("/api/v1/super-admin/parameters", headers=_hdr(tokens["refresh_token"])).status_code == 401

    # Access token used as refresh token -> 401
    assert client.post("/api/v1/auth/refresh", json={"refresh_token": tokens["access_token"]}).status_code == 401

    # Missing required claims (exp, iat, jti, sub, type)
    base = {"sub": str(sa_id), "type": "access", "jti": str(uuid4()), "iat": now, "exp": now + timedelta(minutes=5)}
    for missing_key in ("exp", "iat", "jti", "sub", "type"):
        crafted = {k: v for k, v in base.items() if k != missing_key}
        tok = _mint(crafted)
        r = client.get("/api/v1/super-admin/parameters", headers=_hdr(tok))
        assert r.status_code == 401, f"Missing {missing_key} should be rejected, got {r.status_code}"

    # Invalid subject values
    for bad_sub in ("0", "-1", "not-an-int"):
        tok = _mint({**base, "sub": bad_sub})
        assert client.get("/api/v1/super-admin/parameters", headers=_hdr(tok)).status_code == 401

    # Malformed token & alg=none
    assert client.get("/api/v1/super-admin/parameters", headers=_hdr("not.a.jwt")).status_code == 401
    none_alg = jwt.encode(base, "", algorithm="none")
    assert client.get("/api/v1/super-admin/parameters", headers=_hdr(none_alg)).status_code == 401

    # Inactive user rejected on protected API
    insp = db_session.query(User).filter(User.username == "sasi_test").first()
    insp_tokens = _login(client, "sasi_test", "User@123")
    insp.is_active = False
    db_session.commit()
    assert client.get("/api/v1/camera/my-cameras", headers=_hdr(insp_tokens["access_token"])).status_code == 403
    # Refreshing while deactivated returns 403 and revokes active tokens
    assert client.post("/api/v1/auth/refresh", json={"refresh_token": insp_tokens["refresh_token"]}).status_code == 403
    active_left = db_session.query(RefreshToken).filter(RefreshToken.user_id == insp.id, RefreshToken.revoked_at.is_(None)).count()
    assert active_left == 0


def test_refresh_lifecycle_reuse_detection_and_logout(client, db_session):
    # A-B: Login
    initial = _login(client, "sasi_test", "User@123")
    access_1 = initial["access_token"]
    refresh_1 = initial["refresh_token"]

    # DB stores jti UUID, never raw JWT
    stored = db_session.query(RefreshToken).filter(RefreshToken.user_id == initial["user_id"]).all()
    assert len(stored) == 1
    assert stored[0].jti != refresh_1
    assert len(stored[0].jti) == 36

    # C: Access protected API
    assert client.get("/api/v1/camera/my-cameras", headers=_hdr(access_1)).status_code == 200

    # D: Expired access token rejected
    now = datetime.now(timezone.utc)
    expired_access = _mint(
        {"sub": str(initial["user_id"]), "type": "access", "jti": str(uuid4()), "iat": now - timedelta(minutes=20), "exp": now - timedelta(seconds=1)}
    )
    assert client.get("/api/v1/camera/my-cameras", headers=_hdr(expired_access)).status_code == 401

    # E-F: Refresh rotates cleanly
    ref_resp = client.post("/api/v1/auth/refresh", json={"refresh_token": refresh_1})
    assert ref_resp.status_code == 200, ref_resp.text
    rotated = ref_resp.json()
    refresh_2 = rotated["refresh_token"]
    assert refresh_2 != refresh_1
    assert rotated["access_token"] != access_1

    # G-H: Replaying refresh_1 triggers RFC 9700 reuse detection -> revokes refresh_2 too!
    reuse_resp = client.post("/api/v1/auth/refresh", json={"refresh_token": refresh_1})
    assert reuse_resp.status_code == 401
    assert "reuse" in reuse_resp.json()["detail"].lower()

    after_reuse = client.post("/api/v1/auth/refresh", json={"refresh_token": refresh_2})
    assert after_reuse.status_code == 401

    audit = (
        db_session.query(AssignmentAuditLog)
        .filter(
            AssignmentAuditLog.target_user_id == initial["user_id"],
            AssignmentAuditLog.action == "refresh_token_reuse_detected",
        )
        .first()
    )
    assert audit is not None

    # I-J: Fresh login + logout revokes active refresh token
    fresh = _login(client, "sasi_test", "User@123")
    logout = client.post("/api/v1/auth/logout", headers=_hdr(fresh["access_token"]))
    assert logout.status_code == 200
    assert client.post("/api/v1/auth/refresh", json={"refresh_token": fresh["refresh_token"]}).status_code == 401


def test_password_change_and_admin_reset_revoke_refresh_tokens(client, db_session):
    # Inspector self password change
    insp = _login(client, "sasi_test", "User@123")
    chg = client.post(
        "/api/v1/inspector/change-password",
        headers=_hdr(insp["access_token"]),
        json={"current_password": "User@123", "new_password": "NewStrongPassword!2026"},
    )
    assert chg.status_code == 200, chg.text
    assert client.post("/api/v1/auth/refresh", json={"refresh_token": insp["refresh_token"]}).status_code == 401

    # Re-login with new password succeeds
    insp2 = _login(client, "sasi_test", "NewStrongPassword!2026")
    # Admin resets Inspector password -> revokes insp2 refresh token
    ad = _login(client, "admin_test", "Admin@123")
    reset_resp = client.patch(
        f"/api/v1/admin/users/{insp2['user_id']}",
        headers=_hdr(ad["access_token"]),
        json={"password": "AdminResetPassword!2026"},
    )
    assert reset_resp.status_code == 200, reset_resp.text
    assert client.post("/api/v1/auth/refresh", json={"refresh_token": insp2["refresh_token"]}).status_code == 401

    # Super Admin resets Admin password -> revokes ad refresh token
    sa = _login(client, "superadmin_test", "Super@123")
    sa_reset = client.patch(
        f"/api/v1/super-admin/users/{ad['user_id']}",
        headers=_hdr(sa["access_token"]),
        json={"password": "SuperResetAdminPass!2026"},
    )
    assert sa_reset.status_code == 200, sa_reset.text
    assert client.post("/api/v1/auth/refresh", json={"refresh_token": ad["refresh_token"]}).status_code == 401


def test_concurrent_refresh_allows_only_one_winner(client):
    tokens = _login(client, "sasi_test", "User@123")
    rt = tokens["refresh_token"]
    barrier = threading.Barrier(2)
    results: list[int] = []
    lock = threading.Lock()

    def _worker():
        barrier.wait()
        r = client.post("/api/v1/auth/refresh", json={"refresh_token": rt})
        with lock:
            results.append(r.status_code)

    t1 = threading.Thread(target=_worker)
    t2 = threading.Thread(target=_worker)
    t1.start()
    t2.start()
    t1.join(timeout=15)
    t2.join(timeout=15)

    assert sorted(results) == [200, 401], f"Expected exactly one winner and one rejection, got {results}"


def test_security_headers_cors_and_payload_validation(client, db_session):
    # Auth response sets strict no-store + security headers + sanitized X-Request-ID
    resp = client.post(
        "/api/v1/auth/login",
        json={"username": "sasi_test", "password": "User@123"},
        headers={"X-Request-ID": "bad id!<>", "X-Forwarded-Proto": "https", "Origin": "http://localhost:5173"},
    )
    assert resp.status_code == 200
    assert resp.headers.get("x-content-type-options") == "nosniff"
    assert resp.headers.get("x-frame-options") == "DENY"
    assert resp.headers.get("referrer-policy") == "strict-origin-when-cross-origin"
    assert "no-store" in (resp.headers.get("cache-control") or "")
    assert resp.headers.get("pragma") == "no-cache"
    assert resp.headers.get("strict-transport-security") == "max-age=31536000; includeSubDomains"
    assert resp.headers.get("x-request-id") != "bad id!<>"
    assert resp.headers.get("access-control-allow-origin") == "http://localhost:5173"
    assert resp.headers.get("access-control-allow-credentials") is None

    # Disallowed CORS origin is NOT echoed
    evil = client.get("/health", headers={"Origin": "https://evil.example.com"})
    assert evil.headers.get("access-control-allow-origin") is None

    # Oversized refresh token and login username rejected with 422
    assert client.post("/api/v1/auth/refresh", json={"refresh_token": "x" * 5000}).status_code == 422
    assert client.post("/api/v1/auth/login", json={"username": "u" * 200, "password": "p"}).status_code == 422

    # SQL injection shaped search safely handled
    sa = _login(client, "superadmin_test", "Super@123")
    sqli = client.get("/api/v1/super-admin/routes?search=' OR 1=1 --", headers=_hdr(sa["access_token"]))
    assert sqli.status_code == 200
    assert sqli.json()["total"] == 0

    # Malformed JSON returns 422
    bad_json = client.post(
        "/api/v1/auth/login",
        content=b"{not-json",
        headers={"Content-Type": "application/json"},
    )
    assert bad_json.status_code == 422

    # Public self-registration disabled
    reg = client.post(
        "/api/v1/auth/register",
        json={"username": "xuser", "password": "StrongPassword!123", "full_name": "X User", "phone_number": "9999999999", "age": 30},
    )
    assert reg.status_code == 403


def test_idor_privilege_escalation_and_websocket_security(client, db_session):
    sa = _login(client, "superadmin_test", "Super@123")
    ad = _login(client, "admin_test", "Admin@123")
    insp1 = _login(client, "sasi_test", "User@123")
    insp2 = _login(client, "other_test", "User@123")

    # Assign CAM 1 to insp1 only
    db_session.add(CameraAssignment(user_id=insp1["user_id"], camera_id=1, status="allocated"))
    db_session.commit()

    # insp2 cannot view insp1's CAM 1 parameters (IDOR)
    assert client.get("/api/v1/inspector/cameras/1/parameters", headers=_hdr(insp2["access_token"])).status_code == 403
    # insp1 cannot access SA/Admin endpoints or elevate own permissions
    assert client.get("/api/v1/super-admin/dashboard", headers=_hdr(insp1["access_token"])).status_code == 403
    assert client.get("/users", headers=_hdr(insp1["access_token"])).status_code == 403
    assert client.post(
        "/api/v1/super-admin/users",
        headers=_hdr(insp1["access_token"]),
        json={"username": "evil", "password": "StrongPassword!123", "full_name": "Evil User", "phone_number": "9999999998", "age": 30, "role": "super_admin"},
    ).status_code == 403
    assert client.get("/api/v1/admin/users", headers=_hdr(insp1["access_token"])).status_code == 403
    assert client.put(
        "/api/v1/admin/camera-permissions",
        headers=_hdr(insp1["access_token"]),
        json={"user_id": insp1["user_id"], "camera_id": 1, "parameter_id": 1, "access_level": "edit"},
    ).status_code == 403

    # Admin restrictions
    assert client.delete(f"/api/v1/admin/users/{insp1['user_id']}", headers=_hdr(ad["access_token"])).status_code == 403
    assert client.patch(f"/api/v1/admin/users/{sa['user_id']}", headers=_hdr(ad["access_token"]), json={"full_name": "Hacked"}).status_code == 403
    assert client.patch("/api/v1/super-admin/cameras/1/lifecycle", headers=_hdr(ad["access_token"]), json={"lifecycle_status": "REVOKED"}).status_code == 403
    assert client.post("/api/v1/queue/worker/pause", headers=_hdr(ad["access_token"])).status_code == 403

    # WebSocket /api/v1/ws rejects missing token, refresh token, missing-jti token, disallowed Origin
    for url, headers, expected_code in [
        ("/api/v1/ws", {}, 4401),
        (f"/api/v1/ws?token={insp1['refresh_token']}", {}, 4401),
        (f"/api/v1/ws?token={insp1['access_token']}", {"Origin": "https://evil.example.com"}, 4403),
    ]:
        with pytest.raises(WebSocketDisconnect) as exc:
            with client.websocket_connect(url, headers=headers):
                pass
        assert exc.value.code == expected_code

    # Missing-jti token rejected on WS
    now = datetime.now(timezone.utc)
    no_jti = _mint({"sub": str(insp1["user_id"]), "type": "access", "iat": now, "exp": now + timedelta(minutes=5)})
    with pytest.raises(WebSocketDisconnect) as exc:
        with client.websocket_connect(f"/api/v1/ws?token={no_jti}"):
            pass
    assert exc.value.code == 4401

    # Camera agent WS fails closed without valid agent token
    with pytest.raises(WebSocketDisconnect) as exc:
        with client.websocket_connect("/api/v1/camera-agent/ws?token=wrong-token"):
            pass
    assert exc.value.code == 4401

    # Stream WS rejects unassigned Inspector & disallowed Origin
    with pytest.raises(WebSocketDisconnect) as exc:
        with client.websocket_connect(f"/api/v1/camera/1/stream-ws?token={insp2['access_token']}"):
            pass
    assert exc.value.code == 4403

    with pytest.raises(WebSocketDisconnect) as exc:
        with client.websocket_connect(
            f"/api/v1/camera/1/stream-ws?token={insp1['access_token']}",
            headers={"Origin": "https://evil.example.com"},
        ):
            pass
    assert exc.value.code == 4403

    # Verify DB untouched on invalid route creation / transaction rollback
    cam_count = db_session.query(Camera).count()
    bad_val = client.post(
        "/api/v1/super-admin/validators",
        headers=_hdr(sa["access_token"]),
        json={"mac_address": "NOT-A-MAC"},
    )
    assert bad_val.status_code == 422
    assert db_session.query(Camera).count() == cam_count
