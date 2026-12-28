"""
Centralized parsing and validation for HTTP CORS and WebSocket Origin allowlists.

Security notes:
- Wildcards (`*`) and wildcard subdomains (`https://*.example.com`) are rejected.
- Entries must use explicit `http://` or `https://` scheme with a concrete host.
- Non-browser WebSocket clients without an `Origin` header are allowed through
  origin checks ONLY so JWT authentication remains the authoritative gate.
  Browser requests carrying an `Origin` header must match the exact allowlist.
"""

from __future__ import annotations

import logging
from urllib.parse import urlparse

from app.core.config import settings

logger = logging.getLogger(__name__)


def normalize_origin(raw: str | None) -> str | None:
    text = (raw or "").strip().rstrip("/")
    if not text or text == "*" or "*" in text:
        return None
    parsed = urlparse(text)
    if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc:
        return None
    if parsed.path not in ("", "/") or parsed.params or parsed.query or parsed.fragment:
        return None
    return f"{parsed.scheme.lower()}://{parsed.netloc.lower()}"


def parse_allowed_origins(raw: str | None) -> list[str]:
    if not raw:
        return []
    origins: list[str] = []
    seen: set[str] = set()
    for item in str(raw).split(","):
        cleaned = item.strip()
        if not cleaned:
            continue
        normalized = normalize_origin(cleaned)
        if not normalized:
            logger.warning("Ignoring invalid or wildcard origin entry: %r", cleaned)
            continue
        if normalized not in seen:
            seen.add(normalized)
            origins.append(normalized)
    return origins


def get_cors_allowed_origins() -> list[str]:
    return parse_allowed_origins(settings.CORS_ORIGINS)


def get_ws_allowed_origins() -> list[str]:
    raw_ws = (getattr(settings, "WS_ALLOWED_ORIGINS", "") or "").strip()
    if raw_ws:
        return parse_allowed_origins(raw_ws)
    return get_cors_allowed_origins()


def is_ws_origin_allowed(origin: str | None, allowed_origins: list[str] | None = None) -> bool:
    if origin is None or not str(origin).strip():
        return True
    normalized = normalize_origin(origin)
    if not normalized:
        return False
    allowlist = get_ws_allowed_origins() if allowed_origins is None else [
        o for o in (normalize_origin(x) for x in allowed_origins) if o
    ]
    return normalized in allowlist
