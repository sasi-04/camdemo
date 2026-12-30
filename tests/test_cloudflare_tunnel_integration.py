"""Automated tests for Cloudflare Tunnel status, hostname validation, diagnostics, and RBAC."""

from __future__ import annotations

import pytest
from starlette.websockets import WebSocketDisconnect

from app.core.config import settings
from app.models.assignment_audit_log import AssignmentAuditLog
from app.models.camera import Camera


def _login(client, username: str, password: str) -> dict:
    r = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert r.status_code == 200, r.text
    return r.json()


def _hdr(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def test_cloudflare_status_rbac_non_secret_and_segregation(client, db_session, monkeypatch):
    monkeypatch.setattr(settings, "CAMERA_AGENT_TOKEN", "super-secret-agent-token-do-not-expose-123456")
    monkeypatch.setattr(settings, "CLOUDFLARE_API_TOKEN", "super-secret-cf-token-do-not-expose-123456")

    sa = _login(client, "superadmin_test", "Super@123")
    ad = _login(client, "admin_test", "Admin@123")
    usr = _login(client, "sasi_test", "User@123")

    assert client.get("/api/v1/admin/cloudflare/status").status_code == 401
    assert client.get("/api/v1/admin/cloudflare/status", headers=_hdr(usr["access_token"])).status_code == 403

    for tok in (sa["access_token"], ad["access_token"]):
        r = client.get("/api/v1/admin/cloudflare/status", headers=_hdr(tok))
        assert r.status_code == 200, r.text
        raw = r.text
        assert "super-secret-agent-token" not in raw
        assert "super-secret-cf-token" not in raw
        body = r.json()
        for legacy_key in ("managed_tunnel_ready", "blockers", "remote_contract_status", "local_preview_mode"):
            assert legacy_key in body
        for card_key in ("tunnel", "jetson_agent", "agent_auth", "websocket", "discovery", "cameras"):
            assert card_key in body
        assert body["agent_auth"]["token_configured"] is True
        assert body["agent_auth"]["fail_closed"] is True
        assert body["jetson_agent"]["connected"] is False
        assert body["websocket"]["agent_ws_path"] == "/api/v1/camera-agent/ws"
        assert "frontend_ws_connections" in body["websocket"]
        assert body["tunnel"]["quick_tunnels_blocked"] is True


def test_cloudflare_hostname_validation_audit_and_diagnostics(client, db_session):
    sa = _login(client, "superadmin_test", "Super@123")
    ad = _login(client, "admin_test", "Admin@123")
    usr = _login(client, "sasi_test", "User@123")

    # Normal user forbidden
    assert client.put(
        "/api/v1/admin/cloudflare/cameras/1/hostname",
        headers=_hdr(usr["access_token"]),
        json={"cf_hostname": "cam-1.stream.example.com"},
    ).status_code == 403
    assert client.post("/api/v1/admin/cloudflare/diagnostics", headers=_hdr(usr["access_token"])).status_code == 403

    # Unknown camera
    assert client.put(
        "/api/v1/admin/cloudflare/cameras/9999/hostname",
        headers=_hdr(ad["access_token"]),
        json={"cf_hostname": "cam-99.stream.example.com"},
    ).status_code == 404

    # Invalid hostnames strictly rejected (422)
    for bad in (
        "https://cam-1.stream.example.com",
        "cam-1.trycloudflare.com",
        "trycloudflare.com",
        "localhost",
        "127.0.0.1",
        "*.stream.example.com",
        "cam-1.stream.example.com:8443",
        "cam-1.stream.example.com/api/v1/camera-agent/ws",
        "bad host name",
    ):
        r = client.put(
            "/api/v1/admin/cloudflare/cameras/1/hostname",
            headers=_hdr(ad["access_token"]),
            json={"cf_hostname": bad},
        )
        assert r.status_code == 422, f"Expected 422 for {bad!r}, got {r.status_code}"

    # Valid save + audit log
    ok = client.put(
        "/api/v1/admin/cloudflare/cameras/1/hostname",
        headers=_hdr(ad["access_token"]),
        json={"cf_hostname": "CAM-1.Stream.Example.COM."},
    )
    assert ok.status_code == 200, ok.text
    assert ok.json()["cf_hostname"] == "cam-1.stream.example.com"
    assert db_session.query(Camera).filter(Camera.id == 1).first().cf_hostname == "cam-1.stream.example.com"

    audit = (
        db_session.query(AssignmentAuditLog)
        .filter_by(camera_id=1, action="camera_cf_hostname_updated")
        .first()
    )
    assert audit is not None
    assert audit.details["new_hostname"] == "cam-1.stream.example.com"

    # Clear hostname
    clr = client.put(
        "/api/v1/admin/cloudflare/cameras/1/hostname",
        headers=_hdr(sa["access_token"]),
        json={"cf_hostname": None},
    )
    assert clr.status_code == 200
    assert clr.json()["cf_hostname"] is None

    # Diagnostics stay honest (never fake connected)
    diag = client.post("/api/v1/admin/cloudflare/diagnostics", headers=_hdr(sa["access_token"]))
    assert diag.status_code == 200, diag.text
    checks = {c["id"]: c for c in diag.json()["checks"]}
    assert checks["agent_ws_connected"]["ok"] is False
    assert checks["quick_tunnels_blocked"]["ok"] is True

    # Agent WS still fails closed without valid token
    with pytest.raises(WebSocketDisconnect) as exc:
        with client.websocket_connect("/api/v1/camera-agent/ws?token=bad"):
            pass
    assert exc.value.code == 4401
