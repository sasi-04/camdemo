"""
Encryption-at-rest helpers for IP camera credentials (RTSP/ONVIF) and safe URL redaction.

Security invariants:
- Uses authenticated symmetric encryption (Fernet: AES-128-CBC + HMAC-SHA256).
- Dedicated `CAMERA_CREDENTIAL_KEY` is preferred in production; when unset in dev/test,
  derives a deterministic 32-byte key from `JWT_SECRET` (logged once as a warning).
- Plaintext passwords, tokens, and full RTSP URLs with credentials are NEVER logged or
  returned in API responses.
"""

from __future__ import annotations

import base64
import hashlib
import json
import logging
import re
from typing import Any, Optional
from urllib.parse import urlsplit, urlunsplit

from cryptography.fernet import Fernet, InvalidToken

from app.core.config import settings

logger = logging.getLogger(__name__)
_warned_derived = False


def _get_fernet() -> Fernet:
    global _warned_derived
    raw_key = (settings.CAMERA_CREDENTIAL_KEY or "").strip()
    if raw_key:
        try:
            return Fernet(raw_key.encode("utf-8"))
        except Exception as exc:
            raise ValueError("CAMERA_CREDENTIAL_KEY must be a valid URL-safe base64 Fernet key") from exc
    if not _warned_derived:
        _warned_derived = True
        logger.warning(
            "CAMERA_CREDENTIAL_KEY is unset; deriving camera credential encryption key from JWT_SECRET. "
            "Configure a dedicated CAMERA_CREDENTIAL_KEY in production."
        )
    digest = hashlib.sha256(f"{settings.JWT_SECRET}:camera-creds:v1".encode("utf-8")).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def encrypt_camera_credentials(payload: dict[str, Any]) -> str:
    serialized = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    return _get_fernet().encrypt(serialized).decode("utf-8")


def decrypt_camera_credentials(token: Optional[str]) -> dict[str, Any]:
    if not token:
        return {}
    try:
        raw = _get_fernet().decrypt(token.encode("utf-8"))
        data = json.loads(raw.decode("utf-8"))
        return data if isinstance(data, dict) else {}
    except (InvalidToken, ValueError, json.JSONDecodeError) as exc:
        logger.error("Failed to decrypt stored camera credentials (key mismatch or corrupt ciphertext)")
        raise ValueError("Stored camera credentials could not be decrypted") from exc


def validate_rtsp_url(url: str) -> str:
    cleaned = (url or "").strip()
    parsed = urlsplit(cleaned)
    if parsed.scheme.lower() not in ("rtsp", "rtsps"):
        raise ValueError("IP camera stream URL must use rtsp:// or rtsps:// scheme")
    if not parsed.hostname:
        raise ValueError("IP camera stream URL must include a valid hostname or IP address")
    if parsed.port is not None and not (1 <= parsed.port <= 65535):
        raise ValueError("IP camera port must be between 1 and 65535")
    return cleaned


def build_rtsp_url(
    *,
    ip_address: str,
    port: int = 554,
    rtsp_path: str = "/stream1",
    username: str = "",
    password: str = "",
    use_tls: bool = False,
) -> str:
    scheme = "rtsps" if use_tls else "rtsp"
    host = ip_address.strip()
    if ":" in host and not host.startswith("["):
        host = f"[{host}]"
    path = (rtsp_path or "/").strip()
    if not path.startswith("/"):
        path = f"/{path}"
    auth = ""
    if username:
        from urllib.parse import quote

        auth = quote(username, safe="")
        if password:
            auth = f"{auth}:{quote(password, safe='')}"
        auth = f"{auth}@"
    return f"{scheme}://{auth}{host}:{int(port)}{path}"


def redact_rtsp_url(url: Optional[str]) -> Optional[str]:
    """Return scheme://host:port/path with credentials and query secrets stripped."""
    if not url:
        return None
    try:
        parsed = urlsplit(url.strip())
        if not parsed.scheme or not parsed.hostname:
            return "[redacted]"
        host = parsed.hostname
        if ":" in host and not host.startswith("["):
            host = f"[{host}]"
        netloc = f"{host}:{parsed.port}" if parsed.port else host
        path = parsed.path or ""
        return urlunsplit((parsed.scheme, netloc, path, "", ""))
    except Exception:
        return "[redacted]"


def redact_secrets_in_text(text: str) -> str:
    """Redact credentials inside URLs and query parameters (`st=`, `token=`, `password=`)."""
    out = re.sub(r"(rtsps?|https?)://[^/\s:@]+:[^/\s@]+@", r"\1://***:***@", text or "", flags=re.IGNORECASE)
    out = re.sub(r"([?&](?:st|token|access_token|password)=)[^&\s]+", r"\1***", out, flags=re.IGNORECASE)
    return out
