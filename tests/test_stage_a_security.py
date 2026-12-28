import threading
import time
from unittest.mock import patch

import pytest
from starlette.datastructures import Headers
from starlette.requests import Request
from starlette.websockets import WebSocketDisconnect

from app.core import rate_limiter, security
from app.core.config import settings
from app.services import redis_queue


class FakeEvalRedis:
    """Thread-safe minimal Redis stub supporting eval() for fixed-window Lua INCR/EXPIRE/TTL."""

    def __init__(self):
        self._lock = threading.Lock()
        self.counts: dict[str, int] = {}
        self.expires: dict[str, float] = {}

    def eval(self, _script, _numkeys, key, window_seconds):
        now = time.monotonic()
        with self._lock:
            exp = self.expires.get(key, 0.0)
            if exp <= now:
                self.counts[key] = 1
                self.expires[key] = now + float(window_seconds)
            else:
                self.counts[key] = self.counts.get(key, 0) + 1
            ttl = max(1, int(self.expires[key] - now))
            return [self.counts[key], ttl]


def _make_request(peer_ip: str, headers: dict[str, str] | None = None, path: str = "/api/v1/auth/login", method: str = "POST") -> Request:
    scope = {
        "type": "http",
        "method": method,
        "path": path,
        "headers": Headers(headers or {}).raw,
        "client": (peer_ip, 12345),
        "scheme": "https",
        "server": ("zigfeds.zusan.in", 443),
    }
    return Request(scope)


def test_verified_client_ip_blocks_spoofed_headers_from_untrusted_peer():
    # Direct untrusted client trying to spoof X-Forwarded-For & X-Real-IP
    req = _make_request(
        "203.0.113.50",
        {"X-Forwarded-For": "1.2.3.4", "X-Real-IP": "5.6.7.8", "CF-Connecting-IP": "9.9.9.9"},
    )
    assert rate_limiter.get_verified_client_ip(req) == "203.0.113.50"

    # Trusted Docker bridge gateway (Apache -> 127.0.0.1:8000 -> 172.18.0.1)
    req_proxy = _make_request("172.18.0.1", {"X-Real-IP": "198.51.100.10"})
    assert rate_limiter.get_verified_client_ip(req_proxy) == "198.51.100.10"

    # Trusted proxy with multi-hop XFF uses rightmost valid IP
    req_xff = _make_request("172.18.0.1", {"X-Forwarded-For": "1.1.1.1, 198.51.100.22"})
    assert rate_limiter.get_verified_client_ip(req_xff) == "198.51.100.22"

    # Trusted proxy with malformed header falls back to peer IP
    req_bad = _make_request("172.18.0.1", {"X-Real-IP": "not-an-ip", "X-Forwarded-For": "garbage"})
    assert rate_limiter.get_verified_client_ip(req_bad) == "172.18.0.1"


def test_redis_rate_limiter_uses_rl_namespace_and_isolates_identities():
    fake = FakeEvalRedis()
    rate_limiter.clear_fallback_buckets()
    with patch.object(redis_queue, "get_redis_client", return_value=fake):
        for i in range(5):
            ok, _ = rate_limiter.check_rate_limit("login_user", "hash-a", 5, 60)
            assert ok is True, f"hit {i + 1} should pass"
        ok6, retry_after = rate_limiter.check_rate_limit("login_user", "hash-a", 5, 60)
        assert ok6 is False
        assert retry_after >= 1

        # Separate identity is NOT affected
        ok_b, _ = rate_limiter.check_rate_limit("login_user", "hash-b", 5, 60)
        assert ok_b is True

    assert "rl:login_user:hash-a" in fake.counts
    assert "rl:login_user:hash-b" in fake.counts


def test_redis_outage_falls_back_to_bounded_in_memory_limiter():
    rate_limiter.clear_fallback_buckets()
    with patch.object(redis_queue, "get_redis_client", side_effect=RuntimeError("redis down")):
        for _ in range(3):
            ok, _ = rate_limiter.check_rate_limit("login_ip", "198.51.100.99", 3, 60)
            assert ok is True
        ok4, retry_after = rate_limiter.check_rate_limit("login_ip", "198.51.100.99", 3, 60)
        assert ok4 is False
        assert retry_after >= 1


def test_api_docs_disabled_by_default(client):
    for path in ("/docs", "/redoc", "/openapi.json"):
        resp = client.get(path)
        assert resp.status_code == 404, f"{path} should be disabled (got {resp.status_code})"


def test_login_per_ip_and_user_isolation_plus_429_cors_headers(client):
    fake = FakeEvalRedis()
    rate_limiter.clear_fallback_buckets()
    with patch.object(redis_queue, "get_redis_client", return_value=fake), patch.object(
        settings, "RATE_LIMIT_LOGIN_IP_PER_MIN", 10
    ), patch.object(settings, "RATE_LIMIT_LOGIN_USER_PER_MIN", 5):
        # 5 bad logins for user_a -> 401; 6th -> 429 with Retry-After and CORS header
        for _ in range(5):
            r = client.post(
                "/api/v1/auth/login",
                json={"username": "user_a", "password": "wrong"},
                headers={"Origin": "http://localhost:5173"},
            )
            assert r.status_code == 401
        r6 = client.post(
            "/api/v1/auth/login",
            json={"username": "user_a", "password": "wrong"},
            headers={"Origin": "http://localhost:5173"},
        )
        assert r6.status_code == 429
        assert int(r6.headers.get("retry-after", "0")) >= 1
        assert r6.headers.get("access-control-allow-origin") == "http://localhost:5173"
        assert "redis" not in r6.text.lower()
        assert "slowapi" not in r6.text.lower()

        # Different user from same office IP is NOT locked out by user_a's 5 attempts
        r_b = client.post(
            "/api/v1/auth/login",
            json={"username": "user_b", "password": "wrong"},
            headers={"Origin": "http://localhost:5173"},
        )
        assert r_b.status_code == 401


def test_authenticated_user_buckets_do_not_block_other_users(client):
    fake = FakeEvalRedis()
    rate_limiter.clear_fallback_buckets()
    tok_a = security.create_access_token(101)
    tok_b = security.create_access_token(202)
    with patch.object(redis_queue, "get_redis_client", return_value=fake), patch.object(
        settings, "RATE_LIMIT_USER_API_PER_MIN", 2
    ):
        for _ in range(2):
            client.get("/api/v1/camera/my-cameras", headers={"Authorization": f"Bearer {tok_a}"})
        r_blocked = client.get("/api/v1/camera/my-cameras", headers={"Authorization": f"Bearer {tok_a}"})
        assert r_blocked.status_code == 429

        # Separate authenticated user stays unaffected (returns 401/403 from DB lookup, NOT 429)
        r_other = client.get("/api/v1/camera/my-cameras", headers={"Authorization": f"Bearer {tok_b}"})
        assert r_other.status_code != 429


def test_websocket_rate_limit_enforced(client):
    fake = FakeEvalRedis()
    rate_limiter.clear_fallback_buckets()
    with patch.object(redis_queue, "get_redis_client", return_value=fake), patch.object(
        settings, "RATE_LIMIT_WS_PER_MIN", 2
    ):
        for _ in range(2):
            with pytest.raises(WebSocketDisconnect) as exc:
                with client.websocket_connect("/api/v1/ws?token=bad", headers={"Origin": "http://localhost:5173"}):
                    pass
            assert exc.value.code == 4401

        with pytest.raises(WebSocketDisconnect) as exc_rl:
            with client.websocket_connect("/api/v1/ws?token=bad", headers={"Origin": "http://localhost:5173"}):
                pass
        assert exc_rl.value.code == 4429
