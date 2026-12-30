"""
Centralized, Redis-backed rate limiting with verified client IP extraction.

Design guarantees:
- Reuses the existing Redis connection pool with a dedicated key prefix (`rl:` by default)
  so queue streams, DLQ, worker heartbeats, and monitoring keys are never touched.
- Atomic fixed-window INCR + EXPIRE + TTL via Lua script in Redis.
- Bounded in-memory fallback when Redis is temporarily unavailable so login and sensitive
  endpoints never silently become unlimited.
- Trusts forwarding headers (`X-Real-IP` / `X-Forwarded-For`) ONLY when the direct TCP
  peer matches `settings.TRUSTED_PROXY_IPS`. Public clients cannot spoof their IP identity.
- Emits HTTP 429 with `Retry-After` and a generic error message (no internal details).
"""

from __future__ import annotations

import hashlib
import ipaddress
import logging
import math
import re
import threading
import time
from typing import Optional

import jwt
from fastapi.responses import JSONResponse
from slowapi import Limiter
from slowapi.util import get_remote_address
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import HTTPConnection, Request

from app.core.config import settings
from app.services import redis_queue

logger = logging.getLogger(__name__)

# Retained for backward compatibility with code referencing `app.state.limiter`.
limiter = Limiter(key_func=get_remote_address, default_limits=[])

_LUA_INCR_WINDOW = """
local current = redis.call('INCR', KEYS[1])
if current == 1 then
    redis.call('EXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('TTL', KEYS[1])
return {current, ttl}
"""

_FALLBACK_MAX_KEYS = 50000
_fallback_lock = threading.Lock()
_fallback_buckets: dict[str, tuple[int, float]] = {}

_STREAM_HEALTH_RE = re.compile(r"^/api/v1/admin/cameras/[^/]+/stream-health/?$")
_MQTT_CTRL_RE = re.compile(r"^/api/v1/admin/mqtt/(disconnect|reconnect)/?$")
_QUEUE_MUT_RE = re.compile(r"^/api/v1/queue/(dlq/[^/]+/reprocess|worker/(pause|resume))/?$")
_ADMIN_MUT_PREFIXES = ("/api/v1/admin/", "/api/v1/super-admin/", "/api/v1/configuration/")
_MUTATION_METHODS = {"POST", "PUT", "PATCH", "DELETE"}


def _parse_trusted_proxy_ips() -> set[str]:
    raw = getattr(settings, "TRUSTED_PROXY_IPS", "") or ""
    trusted: set[str] = set()
    for part in raw.split(","):
        cleaned = part.strip()
        if not cleaned or cleaned == "*":
            continue
        try:
            trusted.add(str(ipaddress.ip_address(cleaned)))
        except ValueError:
            logger.warning("Ignoring invalid TRUSTED_PROXY_IPS entry: %r", cleaned)
    return trusted


def _valid_ip(raw: str | None) -> Optional[str]:
    candidate = (raw or "").strip()
    if not candidate:
        return None
    try:
        return str(ipaddress.ip_address(candidate))
    except ValueError:
        return None


def get_verified_client_ip(conn: HTTPConnection) -> str:
    """
    Resolve the real client IP safely.
    - If the direct TCP peer is NOT in `TRUSTED_PROXY_IPS`, ignore forwarding headers completely.
    - If the direct TCP peer IS a trusted proxy (e.g. Docker bridge gateway `172.18.0.1`
      from Apache), accept `X-Real-IP` or the rightmost valid entry of `X-Forwarded-For`.
    """
    peer = (conn.client.host if conn.client else "") or "unknown"
    peer_norm = _valid_ip(peer) or peer
    trusted = _parse_trusted_proxy_ips()

    if peer_norm in trusted:
        x_real = _valid_ip(conn.headers.get("x-real-ip"))
        if x_real:
            return x_real
        xff = conn.headers.get("x-forwarded-for") or ""
        if xff:
            parts = [p.strip() for p in xff.split(",") if p.strip()]
            for item in reversed(parts):
                parsed = _valid_ip(item)
                if parsed:
                    return parsed
    return peer_norm


def hash_identity(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8", errors="ignore")).hexdigest()[:24]


def _extract_user_id_from_bearer(request: Request) -> Optional[int]:
    auth_header = (request.headers.get("authorization") or "").strip()
    if not auth_header.lower().startswith("bearer "):
        return None
    token = auth_header[7:].strip()
    if not token:
        return None
    try:
        payload = jwt.decode(
            token,
            settings.JWT_SECRET,
            algorithms=["HS256"],
            options={"require": ["sub", "type", "exp", "iat", "jti"]},
        )
        if payload.get("type") != "access":
            return None
        user_id = int(payload.get("sub"))
        return user_id if user_id > 0 else None
    except (jwt.InvalidTokenError, TypeError, ValueError):
        return None


def _check_fallback(key: str, limit: int, window_seconds: int) -> tuple[bool, int]:
    now = time.monotonic()
    with _fallback_lock:
        if len(_fallback_buckets) >= _FALLBACK_MAX_KEYS:
            expired = [k for k, (_, exp) in _fallback_buckets.items() if exp <= now]
            for k in expired:
                _fallback_buckets.pop(k, None)
            if len(_fallback_buckets) >= _FALLBACK_MAX_KEYS:
                # Evict oldest slot defensively if saturated under attack
                first_key = next(iter(_fallback_buckets), None)
                if first_key is not None:
                    _fallback_buckets.pop(first_key, None)

        count, expires_at = _fallback_buckets.get(key, (0, 0.0))
        if expires_at <= now:
            count = 1
            expires_at = now + float(window_seconds)
        else:
            count += 1
        _fallback_buckets[key] = (count, expires_at)
        retry_after = max(1, int(math.ceil(expires_at - now)))
        return count <= limit, retry_after


def clear_fallback_buckets() -> None:
    with _fallback_lock:
        _fallback_buckets.clear()


def check_rate_limit(
    bucket: str,
    identity: str,
    limit: int,
    window_seconds: int,
) -> tuple[bool, int]:
    """
    Increment and evaluate a fixed-window limit in Redis (`rl:` prefix).
    Returns `(allowed, retry_after_seconds)`.
    """
    if not getattr(settings, "RATE_LIMIT_ENABLED", True):
        return True, 0
    if limit <= 0 or window_seconds <= 0:
        return True, 0

    prefix = getattr(settings, "RATE_LIMIT_KEY_PREFIX", "rl:") or "rl:"
    key = f"{prefix}{bucket}:{identity}"

    try:
        client = redis_queue.get_redis_client()
        result = client.eval(_LUA_INCR_WINDOW, 1, key, int(window_seconds))
        count = int(result[0])
        ttl = int(result[1])
        retry_after = max(1, ttl if ttl > 0 else window_seconds)
        return count <= limit, retry_after
    except Exception:
        logger.warning("Redis rate limiter unavailable; enforcing bounded in-memory fallback for bucket=%s", bucket)
        return _check_fallback(key, limit, window_seconds)


def rate_limit_response(retry_after: int) -> JSONResponse:
    return JSONResponse(
        status_code=429,
        content={"detail": "Too many requests. Please try again later."},
        headers={"Retry-After": str(max(1, int(retry_after)))},
    )


def _classify_http_request(request: Request) -> Optional[tuple[str, str, int, int]]:
    method = request.method.upper()
    path = request.url.path or "/"

    if method == "OPTIONS":
        return None
    if path in ("/", "/health", "/favicon.ico"):
        return None

    client_ip = get_verified_client_ip(request)

    if method == "POST" and path == "/api/v1/auth/login":
        return ("login_ip", client_ip, settings.RATE_LIMIT_LOGIN_IP_PER_MIN, 60)
    if method == "POST" and path == "/api/v1/auth/register":
        return ("register_ip", client_ip, settings.RATE_LIMIT_REGISTER_PER_HOUR, 3600)
    if method == "POST" and path == "/api/v1/auth/refresh":
        return ("refresh_ip", client_ip, settings.RATE_LIMIT_REFRESH_PER_MIN, 60)

    if not (path.startswith("/api/") or path == "/users"):
        return None

    user_id = _extract_user_id_from_bearer(request)
    actor = f"u:{user_id}" if user_id is not None else f"ip:{client_ip}"

    if method == "GET" and _STREAM_HEALTH_RE.match(path):
        return ("stream_health", actor, settings.RATE_LIMIT_STREAM_HEALTH_PER_MIN, 60)
    if method == "POST" and _MQTT_CTRL_RE.match(path):
        return ("mqtt_ctrl", actor, settings.RATE_LIMIT_ADMIN_MUTATION_PER_MIN, 60)
    if method == "POST" and _QUEUE_MUT_RE.match(path):
        return ("dlq_mut", actor, settings.RATE_LIMIT_ADMIN_MUTATION_PER_MIN, 60)
    if method in _MUTATION_METHODS and path.startswith(_ADMIN_MUT_PREFIXES):
        return ("admin_mut", actor, settings.RATE_LIMIT_ADMIN_MUTATION_PER_MIN, 60)

    if user_id is not None:
        return ("api", f"u:{user_id}", settings.RATE_LIMIT_USER_API_PER_MIN, 60)
    return ("anon_api", f"ip:{client_ip}", settings.RATE_LIMIT_ANON_API_PER_MIN, 60)


class RateLimitMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        spec = _classify_http_request(request)
        if spec is not None:
            bucket, identity, limit, window_seconds = spec
            allowed, retry_after = check_rate_limit(bucket, identity, limit, window_seconds)
            if not allowed:
                return rate_limit_response(retry_after)
        return await call_next(request)
