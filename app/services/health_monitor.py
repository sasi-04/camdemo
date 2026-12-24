"""
Safe, timeout-bounded, cached production health & SSL certificate monitoring.

Guarantees:
- Zero fabricated values: unreachable or unconfigured checks report UNKNOWN or OFFLINE.
- Strict separation between the public website SSL certificate and the internal MQTT broker TLS certificate.
- Never reads or exposes private keys, passwords, tokens, or environment variables.
- Failures in any check are caught and returned as structured status objects so production APIs remain unaffected.
"""

from __future__ import annotations

import json
import logging
import math
import re
import socket
import ssl
import subprocess
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from threading import Lock
from typing import Any, Callable, Optional

from app.core.config import settings
from app.services import redis_queue

logger = logging.getLogger(__name__)

# Valid statuses
STATUS_HEALTHY = "HEALTHY"
STATUS_WARNING = "WARNING"
STATUS_CRITICAL = "CRITICAL"
STATUS_OFFLINE = "OFFLINE"
STATUS_UNKNOWN = "UNKNOWN"
STATUS_EXPIRED = "EXPIRED"

_cache_lock = Lock()
_cache: dict[str, tuple[float, dict[str, Any]]] = {}

_MIN_FORCE_SSL_INTERVAL_S = 10.0
_MIN_FORCE_HTTP_INTERVAL_S = 5.0

_CORE_CONTAINERS = (
    "prod_login_api",
    "prod_login_worker",
    "prod_mqtt_broker",
    "prod_login_database",
    "prod_login_redis",
)


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _utc_now_iso() -> str:
    return _utc_now().isoformat()


def _sanitize_error(msg: Any, max_len: int = 240) -> str:
    text = str(msg or "").replace("\r", " ").replace("\n", " ").strip()
    # Strip any accidental credentials from URLs (scheme://user:pass@host)
    text = re.sub(r"([a-zA-Z][a-zA-Z0-9+.-]*://)[^/\s@]+@", r"\1***@", text)
    return text[:max_len]


def _parse_asn1_datetime(raw: Optional[str]) -> Optional[datetime]:
    if not raw:
        return None
    s = raw.strip()
    for fmt in ("%b %d %H:%M:%S %Y %Z", "%b  %d %H:%M:%S %Y %Z"):
        try:
            dt = datetime.strptime(s, fmt)
            return dt.replace(tzinfo=timezone.utc)
        except ValueError:
            continue
    try:
        dt = parsedate_to_datetime(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except Exception:
        return None


def _extract_rdn_value(rdn_tuple: Any, key: str) -> Optional[str]:
    if not rdn_tuple:
        return None
    for rdn in rdn_tuple:
        for pair in rdn:
            if len(pair) == 2 and pair[0] == key:
                return str(pair[1])
    return None


def _format_dn(rdn_tuple: Any) -> Optional[str]:
    if not rdn_tuple:
        return None
    parts: list[str] = []
    for rdn in rdn_tuple:
        for pair in rdn:
            if len(pair) == 2:
                parts.append(f"{pair[0]}={pair[1]}")
    return ", ".join(parts) if parts else None


def classify_ssl_expiry(
    expires_at: Optional[datetime],
    *,
    verified: bool,
    now: Optional[datetime] = None,
) -> tuple[str, Optional[int], Optional[float]]:
    """
    Classify SSL certificate status strictly using prompt thresholds:
      - Above 30 days: HEALTHY
      - 15-30 days:    WARNING
      - 1-14 days:     CRITICAL
      - Expired:       EXPIRED
      - Unparseable:   UNKNOWN
    If the certificate is not expired but chain/hostname verification failed, return CRITICAL.
    Returns (status, days_remaining, expires_in_hours).
    """
    if expires_at is None:
        return STATUS_UNKNOWN, None, None
    ref = now or _utc_now()
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)
    delta_seconds = (expires_at - ref).total_seconds()
    hours_left = round(delta_seconds / 3600.0, 1)

    if delta_seconds <= 0:
        days_left = math.floor(delta_seconds / 86400.0)
        return STATUS_EXPIRED, int(days_left), hours_left

    days_left = int(delta_seconds // 86400.0)
    if days_left <= 14:
        return STATUS_CRITICAL, days_left, hours_left
    if not verified:
        return STATUS_CRITICAL, days_left, hours_left
    if days_left <= 30:
        return STATUS_WARNING, days_left, hours_left
    return STATUS_HEALTHY, days_left, hours_left


def _inspect_der_with_openssl(der_bytes: bytes, timeout: float = 4.0) -> dict[str, Any]:
    """Read PUBLIC certificate metadata from DER bytes when strict TLS verification failed."""
    out: dict[str, Any] = {}
    if not der_bytes:
        return out
    try:
        proc = subprocess.run(
            [
                "openssl", "x509", "-inform", "DER", "-noout",
                "-subject", "-issuer", "-dates", "-serial", "-ext", "subjectAltName",
            ],
            input=der_bytes,
            capture_output=True,
            timeout=timeout,
        )
        if proc.returncode != 0:
            return out
        text = proc.stdout.decode("utf-8", errors="replace")
        for line in text.splitlines():
            s = line.strip()
            if s.startswith("subject="):
                subj = s.split("=", 1)[1].strip()
                out["subject"] = subj
                m = re.search(r"CN\s*=\s*([^,/]+)", subj)
                if m:
                    out["subject_cn"] = m.group(1).strip()
            elif s.startswith("issuer="):
                iss = s.split("=", 1)[1].strip()
                out["issuer"] = iss
                m = re.search(r"CN\s*=\s*([^,/]+)", iss)
                if m:
                    out["issuer_cn"] = m.group(1).strip()
            elif s.startswith("notBefore="):
                out["valid_from_dt"] = _parse_asn1_datetime(s.split("=", 1)[1].strip())
            elif s.startswith("notAfter="):
                out["expires_at_dt"] = _parse_asn1_datetime(s.split("=", 1)[1].strip())
            elif s.startswith("serial="):
                out["serial_number"] = s.split("=", 1)[1].strip()
            elif "DNS:" in s or "IP Address:" in s:
                sans = [item.strip().replace("DNS:", "").replace("IP Address:", "") for item in s.split(",")]
                out["san"] = [x for x in sans if x]
    except Exception:
        logger.debug("openssl DER metadata inspection failed", exc_info=True)
    return out


def _get_cached(key: str, ttl_seconds: float, force_refresh: bool, min_force_interval: float) -> Optional[dict[str, Any]]:
    now = time.monotonic()
    with _cache_lock:
        entry = _cache.get(key)
        if entry is None:
            return None
        ts, data = entry
        age = now - ts
        if force_refresh and age >= min_force_interval:
            return None
        if age < ttl_seconds:
            return data
        return None


def _set_cached(key: str, data: dict[str, Any]) -> None:
    with _cache_lock:
        _cache[key] = (time.monotonic(), data)


def clear_monitoring_cache() -> None:
    with _cache_lock:
        _cache.clear()


def check_ssl_certificate(
    *,
    cert_id: str,
    label: str,
    host: str,
    port: int,
    termination: str,
    ca_certs: Optional[str] = None,
    check_hostname: bool = True,
    tls_enabled: bool = True,
    timeout: Optional[float] = None,
    cache_ttl: Optional[int] = None,
    force_refresh: bool = False,
) -> dict[str, Any]:
    """
    Live TLS handshake & certificate chain inspection against (host, port).
    Returns UNKNOWN if unreachable or TLS is disabled. Never fabricates metadata.
    """
    cache_key = f"ssl:{cert_id}:{host}:{port}"
    ttl = settings.MONITOR_SSL_CHECK_CACHE_SECONDS if cache_ttl is None else cache_ttl
    if ttl > 0:
        cached = _get_cached(cache_key, float(ttl), force_refresh, _MIN_FORCE_SSL_INTERVAL_S)
        if cached is not None:
            return cached

    checked_at = _utc_now_iso()
    eff_timeout = float(timeout if timeout is not None else settings.MONITOR_CHECK_TIMEOUT_SECONDS)
    base: dict[str, Any] = {
        "id": cert_id,
        "label": label,
        "endpoint": f"{host}:{port}",
        "host": host,
        "port": port,
        "domain": host,
        "termination": termination,
        "tls_enabled": bool(tls_enabled),
        "status": STATUS_UNKNOWN,
        "subject": None,
        "subject_cn": None,
        "issuer": None,
        "issuer_cn": None,
        "san": [],
        "serial_number": None,
        "valid_from": None,
        "expires_at": None,
        "days_remaining": None,
        "expires_in_hours": None,
        "protocol": None,
        "cipher": None,
        "verified": False,
        "verification_status": "unknown",
        "verification_error": None,
        "last_checked_at": checked_at,
        "error": None,
    }

    if not tls_enabled:
        base["verification_status"] = "disabled"
        base["error"] = "TLS is disabled for this endpoint"
        _set_cached(cache_key, base)
        return base

    if not host or not port:
        base["error"] = "Certificate endpoint is not configured"
        _set_cached(cache_key, base)
        return base

    def _populate_from_parsed(cert_dict: dict[str, Any], protocol: Optional[str], cipher: Optional[str], verified: bool, v_err: Optional[str]) -> None:
        valid_from_dt = _parse_asn1_datetime(cert_dict.get("notBefore"))
        expires_at_dt = _parse_asn1_datetime(cert_dict.get("notAfter"))
        sans = [val for typ, val in (cert_dict.get("subjectAltName") or ()) if typ in ("DNS", "IP Address")]
        st, days_left, hours_left = classify_ssl_expiry(expires_at_dt, verified=verified)
        base.update({
            "status": st,
            "subject": _format_dn(cert_dict.get("subject")),
            "subject_cn": _extract_rdn_value(cert_dict.get("subject"), "commonName"),
            "issuer": _format_dn(cert_dict.get("issuer")),
            "issuer_cn": _extract_rdn_value(cert_dict.get("issuer"), "commonName"),
            "san": sans,
            "serial_number": cert_dict.get("serialNumber"),
            "valid_from": valid_from_dt.isoformat() if valid_from_dt else None,
            "expires_at": expires_at_dt.isoformat() if expires_at_dt else None,
            "days_remaining": days_left,
            "expires_in_hours": hours_left,
            "protocol": protocol,
            "cipher": cipher,
            "verified": verified,
            "verification_status": "verified" if verified else "failed",
            "verification_error": _sanitize_error(v_err) if v_err else None,
            "error": _sanitize_error(v_err) if v_err else None,
        })

    try:
        ctx = ssl.create_default_context(cafile=(ca_certs.strip() if ca_certs else None))
        ctx.check_hostname = bool(check_hostname)
        ctx.verify_mode = ssl.CERT_REQUIRED
        with socket.create_connection((host, int(port)), timeout=eff_timeout) as sock:
            with ctx.wrap_socket(sock, server_hostname=host) as ssock:
                cert_dict = ssock.getpeercert() or {}
                c_info = ssock.cipher()
                cipher_name = c_info[0] if c_info else None
                _populate_from_parsed(cert_dict, ssock.version(), cipher_name, True, None)
    except ssl.SSLCertVerificationError as verify_exc:
        v_msg = _sanitize_error(getattr(verify_exc, "verify_message", None) or str(verify_exc))
        # Read public certificate metadata only (no private keys) so expiry & subject remain visible.
        try:
            noverify_ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
            noverify_ctx.check_hostname = False
            noverify_ctx.verify_mode = ssl.CERT_NONE
            with socket.create_connection((host, int(port)), timeout=eff_timeout) as sock:
                with noverify_ctx.wrap_socket(sock, server_hostname=host) as ssock:
                    der = ssock.getpeercert(binary_form=True) or b""
                    c_info = ssock.cipher()
                    meta = _inspect_der_with_openssl(der)
                    exp_dt = meta.get("expires_at_dt")
                    vf_dt = meta.get("valid_from_dt")
                    st, days_left, hours_left = classify_ssl_expiry(exp_dt, verified=False)
                    if st == STATUS_UNKNOWN:
                        st = STATUS_CRITICAL
                    base.update({
                        "status": st,
                        "subject": meta.get("subject"),
                        "subject_cn": meta.get("subject_cn"),
                        "issuer": meta.get("issuer"),
                        "issuer_cn": meta.get("issuer_cn"),
                        "san": meta.get("san", []),
                        "serial_number": meta.get("serial_number"),
                        "valid_from": vf_dt.isoformat() if vf_dt else None,
                        "expires_at": exp_dt.isoformat() if exp_dt else None,
                        "days_remaining": days_left,
                        "expires_in_hours": hours_left,
                        "protocol": ssock.version(),
                        "cipher": c_info[0] if c_info else None,
                        "verified": False,
                        "verification_status": "failed",
                        "verification_error": v_msg,
                        "error": v_msg,
                    })
        except Exception:
            base.update({
                "status": STATUS_CRITICAL,
                "verified": False,
                "verification_status": "failed",
                "verification_error": v_msg,
                "error": v_msg,
            })
    except (socket.timeout, TimeoutError):
        base["verification_status"] = "timeout"
        base["error"] = f"Timed out connecting to {host}:{port} ({eff_timeout}s)"
    except socket.gaierror as exc:
        base["verification_status"] = "dns_error"
        base["error"] = f"DNS lookup failed for {host}: {_sanitize_error(exc)}"
    except OSError as exc:
        base["verification_status"] = "unreachable"
        base["error"] = f"Unable to connect to {host}:{port}: {_sanitize_error(exc)}"
    except Exception as exc:
        base["verification_status"] = "error"
        base["error"] = f"Certificate check failed: {_sanitize_error(exc)}"

    _set_cached(cache_key, base)
    return base


def check_website_availability(
    url: Optional[str] = None,
    *,
    timeout: Optional[float] = None,
    cache_ttl: Optional[int] = None,
    force_refresh: bool = False,
) -> dict[str, Any]:
    """Perform a real HTTP(S) check against the public frontend URL with strict TLS verification."""
    target = (url if url is not None else settings.MONITOR_WEBSITE_URL).strip()
    cache_key = f"http:{target}"
    ttl = settings.MONITOR_HTTP_CHECK_CACHE_SECONDS if cache_ttl is None else cache_ttl
    if ttl > 0:
        cached = _get_cached(cache_key, float(ttl), force_refresh, _MIN_FORCE_HTTP_INTERVAL_S)
        if cached is not None:
            return cached

    eff_timeout = float(timeout if timeout is not None else settings.MONITOR_CHECK_TIMEOUT_SECONDS)
    checked_at = _utc_now_iso()
    result: dict[str, Any] = {
        "url": target,
        "status": STATUS_UNKNOWN,
        "available": False,
        "http_code": None,
        "response_time_ms": None,
        "last_checked_at": checked_at,
        "error": None,
    }
    if not target:
        result["error"] = "MONITOR_WEBSITE_URL is not configured"
        _set_cached(cache_key, result)
        return result

    t0 = time.perf_counter()
    try:
        req = urllib.request.Request(
            target,
            method="GET",
            headers={"User-Agent": "CameraControl-HealthMonitor/1.0"},
        )
        with urllib.request.urlopen(req, timeout=eff_timeout) as resp:
            elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            code = int(getattr(resp, "status", resp.getcode()) or 0)
            result["http_code"] = code
            result["response_time_ms"] = elapsed_ms
            result["available"] = 200 <= code < 400
            if 200 <= code < 400:
                result["status"] = STATUS_WARNING if elapsed_ms >= 2000 else STATUS_HEALTHY
            elif 400 <= code < 500:
                result["status"] = STATUS_WARNING
                result["error"] = f"Unexpected HTTP status {code}"
            else:
                result["status"] = STATUS_CRITICAL
                result["error"] = f"Server returned HTTP {code}"
    except urllib.error.HTTPError as exc:
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        code = int(exc.code)
        result["http_code"] = code
        result["response_time_ms"] = elapsed_ms
        result["status"] = STATUS_CRITICAL if code >= 500 else STATUS_WARNING
        result["error"] = f"HTTP {code}: {_sanitize_error(exc.reason)}"
    except Exception as exc:
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        result["response_time_ms"] = elapsed_ms
        result["status"] = STATUS_OFFLINE
        result["error"] = _sanitize_error(exc)

    _set_cached(cache_key, result)
    return result


def read_host_snapshot(client=None) -> dict[str, Any]:
    """
    Read the live host + Docker snapshot published into Redis by `cam-system-monitor.service`.
    Returns UNKNOWN when absent or OFFLINE when stale beyond MONITOR_HOST_SNAPSHOT_MAX_AGE_SECONDS.
    """
    key = settings.MONITOR_HOST_SNAPSHOT_KEY
    max_age = max(15, int(settings.MONITOR_HOST_SNAPSHOT_MAX_AGE_SECONDS))
    empty: dict[str, Any] = {
        "available": False,
        "stale": False,
        "status": STATUS_UNKNOWN,
        "age_seconds": None,
        "updated_at": None,
        "host": None,
        "docker": [],
        "docker_status": STATUS_UNKNOWN,
        "error": "Host monitoring agent snapshot unavailable in Redis",
    }
    try:
        r = client or redis_queue.get_redis_client()
        raw = r.get(key)
        if not raw:
            return empty
        payload = json.loads(raw) if isinstance(raw, str) else json.loads(raw.decode("utf-8"))
        if not isinstance(payload, dict):
            return {**empty, "error": "Invalid host snapshot format"}
    except Exception as exc:
        return {**empty, "error": f"Unable to read host snapshot: {_sanitize_error(exc)}"}

    updated_raw = payload.get("updated_at")
    age_s: Optional[int] = None
    stale = False
    if updated_raw:
        try:
            ts = datetime.fromisoformat(str(updated_raw).replace("Z", "+00:00"))
            if ts.tzinfo is None:
                ts = ts.replace(tzinfo=timezone.utc)
            age_s = max(0, int((_utc_now() - ts.astimezone(timezone.utc)).total_seconds()))
            stale = age_s > max_age
        except Exception:
            stale = True
    else:
        stale = True

    host_data = payload.get("host") if isinstance(payload.get("host"), dict) else None
    docker_map = payload.get("docker") if isinstance(payload.get("docker"), dict) else {}

    # Compute EC2 host status from real CPU/RAM/disk usage
    host_status = STATUS_UNKNOWN
    host_errors: list[str] = []
    if stale:
        host_status = STATUS_OFFLINE
        host_errors.append(f"Host monitoring snapshot is stale ({age_s}s old)")
    elif host_data:
        cpu_pct = float((host_data.get("cpu") or {}).get("percent") or 0.0)
        mem_pct = float((host_data.get("memory") or {}).get("percent") or 0.0)
        disk_pct = float((host_data.get("disk") or {}).get("percent") or 0.0)
        if cpu_pct >= 95 or mem_pct >= 95 or disk_pct >= 90:
            host_status = STATUS_CRITICAL
        elif cpu_pct >= 85 or mem_pct >= 85 or disk_pct >= 80:
            host_status = STATUS_WARNING
        else:
            host_status = STATUS_HEALTHY
        if cpu_pct >= 85:
            host_errors.append(f"CPU usage high: {cpu_pct}%")
        if mem_pct >= 85:
            host_errors.append(f"RAM usage high: {mem_pct}%")
        if disk_pct >= 80:
            host_errors.append(f"Disk usage high: {disk_pct}%")

    # Normalize Docker container list
    containers: list[dict[str, Any]] = []
    docker_status = STATUS_UNKNOWN
    docker_errors: list[str] = []
    names = list(dict.fromkeys([*_CORE_CONTAINERS, *sorted(docker_map.keys())]))
    if docker_map:
        has_crit = False
        has_warn = False
        for name in names:
            item = docker_map.get(name)
            if not isinstance(item, dict):
                continue
            rt_status = str(item.get("status") or "unknown").lower()
            hl_status = str(item.get("health") or "unknown").lower()
            restarts = int(item.get("restarts") or 0)
            if stale:
                c_state = STATUS_UNKNOWN
            elif rt_status != "running" or hl_status in ("unhealthy", "missing"):
                c_state = STATUS_CRITICAL
                has_crit = True
                docker_errors.append(f"{name}: status={rt_status}, health={hl_status}")
            elif hl_status == "starting" or restarts >= 3:
                c_state = STATUS_WARNING
                has_warn = True
                docker_errors.append(f"{name}: health={hl_status}, restarts={restarts}")
            elif hl_status in ("healthy", "none"):
                c_state = STATUS_HEALTHY
            else:
                c_state = STATUS_UNKNOWN
                has_warn = True
            containers.append({
                "name": name,
                "status": rt_status,
                "health": hl_status,
                "restarts": restarts,
                "cpu_percent": item.get("cpu_percent"),
                "mem_usage": item.get("mem_usage"),
                "mem_percent": item.get("mem_percent"),
                "state": c_state,
                "updated_at": item.get("updated_at") or updated_raw,
            })
        if stale:
            docker_status = STATUS_OFFLINE
        elif has_crit:
            docker_status = STATUS_CRITICAL
        elif has_warn:
            docker_status = STATUS_WARNING
        elif containers:
            docker_status = STATUS_HEALTHY

    return {
        "available": True,
        "stale": stale,
        "status": host_status,
        "age_seconds": age_s,
        "updated_at": updated_raw,
        "host": host_data,
        "docker": containers,
        "docker_status": docker_status,
        "host_errors": host_errors,
        "docker_errors": docker_errors,
        "error": "; ".join(host_errors + docker_errors) if (host_errors or docker_errors) else None,
    }


def rollup_overall_status(component_statuses: list[str]) -> dict[str, Any]:
    """Roll up component + SSL statuses into a truthful overall summary."""
    counts = {
        "healthy": 0,
        "warning": 0,
        "critical": 0,
        "offline": 0,
        "unknown": 0,
        "expired": 0,
    }
    for st in component_statuses:
        key = str(st or STATUS_UNKNOWN).upper()
        if key == STATUS_HEALTHY:
            counts["healthy"] += 1
        elif key == STATUS_WARNING:
            counts["warning"] += 1
        elif key == STATUS_CRITICAL:
            counts["critical"] += 1
        elif key == STATUS_OFFLINE:
            counts["offline"] += 1
        elif key == STATUS_EXPIRED:
            counts["expired"] += 1
        else:
            counts["unknown"] += 1

    if counts["expired"] > 0 or counts["critical"] > 0 or counts["offline"] > 0:
        overall = STATUS_CRITICAL
    elif counts["warning"] > 0 or counts["unknown"] > 0:
        overall = STATUS_WARNING
    elif counts["healthy"] > 0:
        overall = STATUS_HEALTHY
    else:
        overall = STATUS_UNKNOWN

    return {
        "status": overall,
        "total_checks": len(component_statuses),
        "counts": counts,
    }


def collect_external_checks(
    *,
    force_refresh: bool = False,
    ssl_checker: Callable[..., dict[str, Any]] = check_ssl_certificate,
    http_checker: Callable[..., dict[str, Any]] = check_website_availability,
) -> dict[str, Any]:
    """Collect website HTTP, public website SSL, and MQTT broker TLS checks (separate!)."""
    website = http_checker(settings.MONITOR_WEBSITE_URL, force_refresh=force_refresh)
    web_ssl = ssl_checker(
        cert_id="website",
        label="Public Website SSL",
        host=settings.MONITOR_WEB_SSL_HOST,
        port=settings.MONITOR_WEB_SSL_PORT,
        termination="Apache HTTPS Reverse Proxy (port 443)",
        ca_certs=None,
        check_hostname=True,
        tls_enabled=True,
        force_refresh=force_refresh,
    )
    mqtt_ssl = ssl_checker(
        cert_id="mqtt_broker",
        label="MQTT Broker TLS (Internal CA)",
        host=settings.MQTT_BROKER_HOST,
        port=settings.MQTT_BROKER_PORT,
        termination="Mosquitto MQTT Broker (port 8883)",
        ca_certs=(settings.MQTT_CA_CERTS.strip() or None),
        check_hostname=(not settings.MQTT_TLS_INSECURE),
        tls_enabled=bool(settings.MQTT_TLS_ENABLED),
        force_refresh=force_refresh,
    )
    return {
        "website": website,
        "ssl_certificates": {
            "website": web_ssl,
            "mqtt_broker": mqtt_ssl,
        },
    }
