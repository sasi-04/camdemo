import pytest
from starlette.websockets import WebSocketDisconnect

from app.core.origins import is_ws_origin_allowed, normalize_origin, parse_allowed_origins


def test_parse_allowed_origins_rejects_wildcards_and_normalizes():
    raw = (
        " https://app.example.com/ , "
        "HTTPS://APP.EXAMPLE.COM, "
        "*, "
        "https://*.vercel.app, "
        "ftp://invalid.example.com, "
        "https://bad.example.com/path, "
        "http://localhost:5173 "
    )
    assert parse_allowed_origins(raw) == [
        "https://app.example.com",
        "http://localhost:5173",
    ]
    assert normalize_origin("https://camera.example.com/") == "https://camera.example.com"
    assert normalize_origin("*") is None
    assert normalize_origin("https://*.vercel.app") is None


def test_ws_origin_validation_rules():
    allowlist = ["https://app.example.com"]
    # Non-browser clients without Origin still pass origin gate (JWT gate enforces auth)
    assert is_ws_origin_allowed(None, allowlist) is True
    assert is_ws_origin_allowed("", allowlist) is True
    # Exact match allowed
    assert is_ws_origin_allowed("https://app.example.com", allowlist) is True
    assert is_ws_origin_allowed("HTTPS://APP.EXAMPLE.COM/", allowlist) is True
    # Disallowed origins rejected
    assert is_ws_origin_allowed("https://evil.example.com", allowlist) is False
    assert is_ws_origin_allowed("https://preview-123.vercel.app", allowlist) is False


def test_cors_preflight_allows_exact_origin_and_blocks_unknown(client):
    # Default local settings in test env include http://localhost:5173
    ok_resp = client.options(
        "/api/v1/auth/login",
        headers={
            "Origin": "http://localhost:5173",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "Authorization, Content-Type",
        },
    )
    assert ok_resp.status_code == 200
    assert ok_resp.headers.get("access-control-allow-origin") == "http://localhost:5173"
    assert ok_resp.headers.get("access-control-allow-credentials") is None

    bad_resp = client.options(
        "/api/v1/auth/login",
        headers={
            "Origin": "https://unapproved.example.com",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "Authorization, Content-Type",
        },
    )
    assert bad_resp.headers.get("access-control-allow-origin") is None


def test_websocket_rejects_disallowed_origin(client):
    with pytest.raises(WebSocketDisconnect) as exc_info:
        with client.websocket_connect(
            "/api/v1/ws?token=invalid",
            headers={"Origin": "https://unapproved.example.com"},
        ):
            pass
    assert exc_info.value.code == 4403

    # Allowed origin passes origin gate and hits JWT auth gate (4401)
    with pytest.raises(WebSocketDisconnect) as exc_info_ok:
        with client.websocket_connect(
            "/api/v1/ws?token=invalid",
            headers={"Origin": "http://localhost:5173"},
        ):
            pass
    assert exc_info_ok.value.code == 4401

    # Test-camera WebSocket also rejects unapproved origin
    with pytest.raises(WebSocketDisconnect) as exc_info_tc:
        with client.websocket_connect(
            "/api/v1/super-admin/test-camera/ws/sess-1?token=invalid",
            headers={"Origin": "https://unapproved.example.com"},
        ):
            pass
    assert exc_info_tc.value.code == 4403
