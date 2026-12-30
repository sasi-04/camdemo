"""
Standalone pure-Python ONVIF / RTSP / SSRF / XXE helper for the Linux Seed Jetson agent.

Zero backend dependencies (no FastAPI, SQLAlchemy, pydantic-settings, or cryptography).
Matches the backend `app/services/ip_camera.py` security invariants and JSON shapes:
- RFC1918 private LAN allowlist (+ optional ONVIF_ALLOWED_CIDRS); strictly blocks hostnames,
  loopback, link-local / cloud metadata (169.254.169.254), multicast, unspecified, and public IPs.
- XXE-safe XML parsing (256 KB cap, rejects DTD/ENTITY).
- HTTP redirect blocking.
- WS-Security UsernameToken SHA-1 PasswordDigest authentication.
- Strict RTSP URL & secret redaction (never logs or returns passwords/credential-bearing URLs).
"""

from __future__ import annotations

import base64
import hashlib
import ipaddress
import logging
import os
import re
import socket
import time
import urllib.error
import urllib.request
import uuid
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from typing import Any, Optional
from urllib.parse import unquote, urlsplit, urlunsplit
from xml.sax.saxutils import escape as xml_escape

logger = logging.getLogger("jetson_agent.onvif")

_WS_DISCOVERY_ADDR = ("239.255.255.250", 3702)
_MAX_XML_BYTES = 262_144

_PRIVATE_LAN_NETWORKS = (
    ipaddress.ip_network("10.0.0.0/8"),
    ipaddress.ip_network("172.16.0.0/12"),
    ipaddress.ip_network("192.168.0.0/16"),
)

_FORBIDDEN_NETWORKS = (
    ipaddress.ip_network("0.0.0.0/8"),
    ipaddress.ip_network("127.0.0.0/8"),
    ipaddress.ip_network("169.254.0.0/16"),
    ipaddress.ip_network("224.0.0.0/4"),
    ipaddress.ip_network("240.0.0.0/4"),
    ipaddress.ip_network("::/128"),
    ipaddress.ip_network("::1/128"),
    ipaddress.ip_network("fe80::/10"),
    ipaddress.ip_network("ff00::/8"),
)

_ONVIF_PROBE_XML = """<?xml version="1.0" encoding="UTF-8"?>
<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope"
            xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing"
            xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery"
            xmlns:dn="http://www.onvif.org/ver10/network/wsdl">
  <e:Header>
    <w:MessageID>uuid:{msg_id}</w:MessageID>
    <w:To e:mustUnderstand="true">urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To>
    <w:Action a:mustUnderstand="true" xmlns:a="http://schemas.xmlsoap.org/ws/2004/08/addressing">http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action>
  </e:Header>
  <e:Body>
    <d:Probe>
      <d:Types>dn:NetworkVideoTransmitter</d:Types>
    </d:Probe>
  </e:Body>
</e:Envelope>"""


def redact_secrets_in_text(text: str) -> str:
    out = re.sub(r"(rtsps?|https?)://[^/\s:@]+:[^/\s@]+@", r"\1://***:***@", text or "", flags=re.IGNORECASE)
    out = re.sub(r"([?&](?:st|token|access_token|password)=)[^&\s]+", r"\1***", out, flags=re.IGNORECASE)
    return out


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


def redact_rtsp_url(url: Optional[str]) -> Optional[str]:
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
        return urlunsplit((parsed.scheme, netloc, parsed.path or "", "", ""))
    except Exception:
        return "[redacted]"


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise ValueError("HTTP redirects are not allowed for ONVIF device requests")


def _parse_extra_cidrs(allow_cidrs: str = "") -> list[Any]:
    nets: list[Any] = []
    for raw in (allow_cidrs or "").split(","):
        item = raw.strip()
        if not item:
            continue
        try:
            nets.append(ipaddress.ip_network(item, strict=False))
        except ValueError:
            logger.warning("Ignoring invalid allow_cidrs entry: %r", item)
    return nets


def validate_onvif_target_ip(host: str, *, allow_cidrs: str = "") -> str:
    cleaned = (host or "").strip()
    if cleaned.startswith("[") and cleaned.endswith("]"):
        cleaned = cleaned[1:-1].strip()
    if not cleaned:
        raise ValueError("Camera IP address is required")
    try:
        ip = ipaddress.ip_address(cleaned)
    except ValueError as exc:
        raise ValueError(
            "Camera target must be a valid private LAN IP address (hostnames are blocked to prevent SSRF)"
        ) from exc
    for net in _FORBIDDEN_NETWORKS:
        if ip.version == net.version and ip in net:
            raise ValueError(f"Blocked camera IP address {ip} (loopback, link-local, metadata, multicast, or reserved)")
    allowed = list(_PRIVATE_LAN_NETWORKS) + _parse_extra_cidrs(allow_cidrs)
    if not any(ip.version == net.version and ip in net for net in allowed):
        raise ValueError(f"Camera IP {ip} is outside allowed private LAN ranges")
    return str(ip)


def validate_onvif_xaddr(
    xaddr: str,
    *,
    expected_ip: Optional[str] = None,
    allow_cidrs: str = "",
) -> tuple[str, str, int]:
    cleaned = (xaddr or "").strip()
    if not cleaned:
        raise ValueError("ONVIF service URL (XAddr) is empty")
    parsed = urlsplit(cleaned)
    scheme = parsed.scheme.lower()
    if scheme not in ("http", "https"):
        raise ValueError("ONVIF service URL must use http:// or https://")
    if parsed.username or parsed.password:
        raise ValueError("ONVIF service URL must not embed credentials")
    host = validate_onvif_target_ip(parsed.hostname or "", allow_cidrs=allow_cidrs)
    if expected_ip:
        norm_expected = validate_onvif_target_ip(expected_ip, allow_cidrs=allow_cidrs)
        if host != norm_expected:
            raise ValueError("ONVIF service URL host does not match target camera IP")
    port = parsed.port if parsed.port is not None else (443 if scheme == "https" else 80)
    if not (1 <= int(port) <= 65535):
        raise ValueError("ONVIF port must be between 1 and 65535")
    path = parsed.path or "/onvif/device_service"
    netloc = f"[{host}]:{port}" if ":" in host else f"{host}:{port}"
    return urlunsplit((scheme, netloc, path, parsed.query, "")), host, int(port)


def safe_parse_xml(raw: bytes | str) -> ET.Element:
    data = raw.encode("utf-8", errors="replace") if isinstance(raw, str) else raw
    if not data:
        raise ValueError("Empty XML response")
    if len(data) > _MAX_XML_BYTES:
        raise ValueError("XML payload exceeds maximum allowed size")
    low = data.lower()
    if b"<!doctype" in low or b"<!entity" in low:
        raise ValueError("Unsafe XML rejected (DTD/ENTITY declarations are forbidden)")
    try:
        return ET.fromstring(data)
    except ET.ParseError as exc:
        raise ValueError("Malformed XML response from ONVIF device") from exc


def _local_name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1] if "}" in tag else tag


def _find_first_text(root: ET.Element, name: str) -> Optional[str]:
    for elem in root.iter():
        if _local_name(elem.tag) == name and elem.text and elem.text.strip():
            return elem.text.strip()
    return None


def _find_all_elems(root: ET.Element, name: str) -> list[ET.Element]:
    return [elem for elem in root.iter() if _local_name(elem.tag) == name]


def parse_ws_discovery_response(data: bytes, source_ip: str, *, allow_cidrs: str = "") -> Optional[dict[str, Any]]:
    root = safe_parse_xml(data)
    xaddrs = (_find_first_text(root, "XAddrs") or "").split()
    epr = _find_first_text(root, "Address") or ""
    scopes = _find_first_text(root, "Scopes") or ""

    chosen_xaddr: Optional[str] = None
    chosen_ip: Optional[str] = None
    chosen_port = 80
    for cand in xaddrs:
        try:
            chosen_xaddr, chosen_ip, chosen_port = validate_onvif_xaddr(cand, allow_cidrs=allow_cidrs)
            break
        except ValueError:
            continue

    if chosen_ip is None:
        try:
            chosen_ip = validate_onvif_target_ip(source_ip, allow_cidrs=allow_cidrs)
        except ValueError:
            return None

    name_m = re.search(r"onvif://www\.onvif\.org/name/([^\s]+)", scopes)
    model_m = re.search(r"onvif://www\.onvif\.org/hardware/([^\s]+)", scopes)
    mfr_m = re.search(r"onvif://www\.onvif\.org/manufacturer/([^\s]+)", scopes)
    profiles = re.findall(r"onvif://www\.onvif\.org/Profile/([^\s]+)", scopes)

    dedup_key = epr.strip().lower() if epr.strip() else f"ip:{chosen_ip}:{chosen_port}"
    return {
        "device_identifier": f"onvif:{dedup_key}"[:255],
        "endpoint_reference": epr.strip()[:255] if epr.strip() else None,
        "ip_address": chosen_ip,
        "onvif_port": int(chosen_port),
        "xaddr": chosen_xaddr,
        "friendly_name": unquote(name_m.group(1)) if name_m else f"ONVIF Camera ({chosen_ip})",
        "manufacturer": unquote(mfr_m.group(1)) if mfr_m else None,
        "model": unquote(model_m.group(1)) if model_m else None,
        "onvif_profiles": sorted(set(unquote(p) for p in profiles)) if profiles else [],
        "source_type": "ip_onvif",
        "connection_method": "onvif",
    }


def discover_onvif_devices(timeout_seconds: float = 2.5, *, allow_cidrs: str = "") -> list[dict[str, Any]]:
    devices: dict[str, dict[str, Any]] = {}
    probe = _ONVIF_PROBE_XML.format(msg_id=uuid.uuid4()).encode("utf-8")
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
    try:
        sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 2)
        sock.settimeout(0.6)
        sock.sendto(probe, _WS_DISCOVERY_ADDR)
        deadline = time.monotonic() + max(0.5, min(6.0, float(timeout_seconds)))
        while time.monotonic() < deadline:
            try:
                data, addr = sock.recvfrom(65535)
            except socket.timeout:
                continue
            except OSError:
                break
            try:
                parsed = parse_ws_discovery_response(data, addr[0], allow_cidrs=allow_cidrs)
            except ValueError:
                continue
            if parsed is not None:
                devices[parsed["device_identifier"]] = parsed
    except OSError as exc:
        logger.info("ONVIF discovery unavailable on this interface: %s", exc)
    finally:
        sock.close()
    return list(devices.values())


def _build_wsse_header(username: str, password: str) -> str:
    nonce_raw = os.urandom(16)
    nonce_b64 = base64.b64encode(nonce_raw).decode("ascii")
    created = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    digest_raw = hashlib.sha1(nonce_raw + created.encode("utf-8") + password.encode("utf-8")).digest()
    digest_b64 = base64.b64encode(digest_raw).decode("ascii")
    esc_user = xml_escape(username)
    return (
        '<s:Header>'
        '<Security s:mustUnderstand="1" '
        'xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">'
        '<UsernameToken>'
        f'<Username>{esc_user}</Username>'
        '<Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest">'
        f'{digest_b64}</Password>'
        '<Nonce EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary">'
        f'{nonce_b64}</Nonce>'
        '<Created xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">'
        f'{created}</Created>'
        '</UsernameToken>'
        '</Security>'
        '</s:Header>'
    )


def _extract_soap_fault(root: ET.Element) -> Optional[str]:
    fault = next((e for e in root.iter() if _local_name(e.tag) == "Fault"), None)
    if fault is None:
        return None
    subcode = _find_first_text(fault, "Value") or ""
    reason = _find_first_text(fault, "Text") or _find_first_text(fault, "faultstring") or "ONVIF SOAP fault"
    return redact_secrets_in_text(f"{subcode}: {reason}" if subcode else reason)[:220]


def _onvif_soap_call(
    url: str,
    action: str,
    body_xml: str,
    *,
    username: Optional[str] = None,
    password: Optional[str] = None,
    timeout_seconds: float = 4.0,
) -> tuple[bool, Optional[ET.Element], Optional[str], Optional[str]]:
    header = _build_wsse_header(username, password or "") if username else "<s:Header/>"
    payload = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" '
        'xmlns:tds="http://www.onvif.org/ver10/device/wsdl" '
        'xmlns:trt="http://www.onvif.org/ver10/media/wsdl" '
        'xmlns:tt="http://www.onvif.org/ver10/schema">'
        f'{header}<s:Body>{body_xml}</s:Body></s:Envelope>'
    ).encode("utf-8")
    req = urllib.request.Request(
        url=url,
        data=payload,
        method="POST",
        headers={
            "Content-Type": f'application/soap+xml; charset=utf-8; action="{action}"',
            "Accept": "application/soap+xml, text/xml",
        },
    )
    opener = urllib.request.build_opener(_NoRedirectHandler())
    try:
        with opener.open(req, timeout=max(1.0, min(10.0, float(timeout_seconds)))) as resp:
            raw = resp.read(_MAX_XML_BYTES + 1)
    except urllib.error.HTTPError as exc:
        if exc.code in (401, 403):
            return False, None, "auth_failed", f"ONVIF authentication rejected (HTTP {exc.code})"
        raw = b""
        try:
            raw = exc.read(_MAX_XML_BYTES + 1)
        except Exception:
            pass
        if raw:
            try:
                fault_msg = _extract_soap_fault(safe_parse_xml(raw))
                if fault_msg:
                    low = fault_msg.lower()
                    if any(k in low for k in ("notauthorized", "unauthorized", "failedauthentication")):
                        return False, None, "auth_failed", fault_msg
                    if any(k in low for k in ("actionnotsupported", "notimplemented", "unsupported")):
                        return False, None, "unsupported", fault_msg
                    return False, None, "soap_fault", fault_msg
            except ValueError:
                pass
        return False, None, "unreachable", f"ONVIF device returned HTTP {exc.code}"
    except socket.timeout:
        return False, None, "timeout", "Timed out waiting for ONVIF device response"
    except urllib.error.URLError as exc:
        if isinstance(exc.reason, socket.timeout):
            return False, None, "timeout", "Timed out waiting for ONVIF device response"
        return False, None, "unreachable", f"Unable to reach ONVIF service ({exc.reason.__class__.__name__})"
    except ValueError as exc:
        return False, None, "unreachable", redact_secrets_in_text(str(exc))[:200]
    except OSError as exc:
        return False, None, "unreachable", f"Network error reaching ONVIF service ({exc.__class__.__name__})"

    try:
        root = safe_parse_xml(raw)
    except ValueError as exc:
        return False, None, "xml_error", str(exc)

    fault_msg = _extract_soap_fault(root)
    if fault_msg:
        low = fault_msg.lower()
        if any(k in low for k in ("notauthorized", "unauthorized", "failedauthentication")):
            return False, None, "auth_failed", fault_msg
        if any(k in low for k in ("actionnotsupported", "notimplemented", "unsupported")):
            return False, None, "unsupported", fault_msg
        return False, None, "soap_fault", fault_msg
    return True, root, None, None


def _parse_media_profiles(root: ET.Element) -> list[dict[str, Any]]:
    profiles: list[dict[str, Any]] = []
    for elem in _find_all_elems(root, "Profiles"):
        token = (elem.attrib.get("token") or "").strip()
        if not token:
            continue
        name = _find_first_text(elem, "Name") or token
        vec = next((c for c in elem.iter() if _local_name(c.tag) == "VideoEncoderConfiguration"), None)
        encoding = _find_first_text(vec, "Encoding") if vec is not None else None
        w_txt = _find_first_text(vec, "Width") if vec is not None else None
        h_txt = _find_first_text(vec, "Height") if vec is not None else None
        fps_txt = _find_first_text(vec, "FrameRateLimit") if vec is not None else None
        br_txt = _find_first_text(vec, "BitrateLimit") if vec is not None else None
        w = int(w_txt) if (w_txt and w_txt.isdigit()) else None
        h = int(h_txt) if (h_txt and h_txt.isdigit()) else None
        fps: Optional[float] = None
        if fps_txt:
            try:
                fps = round(float(fps_txt), 2)
            except ValueError:
                fps = None
        profiles.append({
            "token": token[:128],
            "name": name[:128],
            "encoding": encoding[:32] if encoding else None,
            "width": w,
            "height": h,
            "resolution": f"{w}x{h}" if (w and h) else None,
            "fps": fps,
            "bitrate_limit_kbps": int(br_txt) if (br_txt and br_txt.isdigit()) else None,
            "rtsp_available": False,
            "rtsp_port": None,
            "rtsp_path": None,
            "redacted_rtsp_url": None,
        })
    return profiles


def inspect_onvif_camera(
    *,
    ip_address: str,
    onvif_port: int = 80,
    xaddr: Optional[str] = None,
    username: Optional[str] = None,
    password: Optional[str] = None,
    timeout_seconds: float = 4.0,
    allow_cidrs: str = "",
) -> dict[str, Any]:
    target_ip = validate_onvif_target_ip(ip_address, allow_cidrs=allow_cidrs)
    if xaddr:
        device_url, target_ip, eff_port = validate_onvif_xaddr(xaddr, expected_ip=target_ip, allow_cidrs=allow_cidrs)
    else:
        eff_port = int(onvif_port or 80)
        if not (1 <= eff_port <= 65535):
            raise ValueError("ONVIF port must be between 1 and 65535")
        netloc = f"[{target_ip}]:{eff_port}" if ":" in target_ip else f"{target_ip}:{eff_port}"
        device_url = f"http://{netloc}/onvif/device_service"

    has_creds = bool((username or "").strip())
    eff_user = (username or "").strip() if has_creds else None
    eff_pass = password or ""
    unsupported_ops: list[str] = []
    device_info: dict[str, Optional[str]] = {
        "manufacturer": None,
        "model": None,
        "firmware_version": None,
        "serial_number": None,
        "hardware_id": None,
    }
    media_url = urlunsplit((urlsplit(device_url).scheme, urlsplit(device_url).netloc, "/onvif/media_service", "", ""))
    auth_status = "authenticated" if has_creds else "unauthenticated"
    device_ok = False
    media_ok = False
    profiles_ok = False
    uri_ok_any = False
    reachable = False
    err_out: Optional[str] = None

    ok, root, err_kind, err_msg = _onvif_soap_call(
        device_url,
        "http://www.onvif.org/ver10/device/wsdl/GetDeviceInformation",
        "<tds:GetDeviceInformation/>",
        username=eff_user,
        password=eff_pass,
        timeout_seconds=timeout_seconds,
    )
    if ok and root is not None:
        reachable = True
        device_ok = True
        device_info = {
            "manufacturer": _find_first_text(root, "Manufacturer"),
            "model": _find_first_text(root, "Model"),
            "firmware_version": _find_first_text(root, "FirmwareVersion"),
            "serial_number": _find_first_text(root, "SerialNumber"),
            "hardware_id": _find_first_text(root, "HardwareId"),
        }
    elif err_kind == "auth_failed":
        return {
            "ok": False,
            "reachable": True,
            "onvif_compatible": True,
            "ip_address": target_ip,
            "onvif_port": eff_port,
            "xaddr": device_url,
            "auth_status": "auth_failed" if has_creds else "auth_required",
            "device_info": device_info,
            "capabilities": {
                "device_service_available": False,
                "media_service_available": False,
                "profiles_supported": False,
                "stream_uri_supported": False,
                "unsupported_operations": unsupported_ops,
            },
            "media_profiles": [],
            "rtsp_available": False,
            "selected_profile_token": None,
            "redacted_rtsp_url": None,
            "error": err_msg,
        }
    elif err_kind == "unsupported":
        reachable = True
        unsupported_ops.append("GetDeviceInformation")
    else:
        return {
            "ok": False,
            "reachable": err_kind in ("xml_error", "soap_fault"),
            "onvif_compatible": False,
            "ip_address": target_ip,
            "onvif_port": eff_port,
            "xaddr": device_url,
            "auth_status": "unknown",
            "device_info": device_info,
            "capabilities": {
                "device_service_available": False,
                "media_service_available": False,
                "profiles_supported": False,
                "stream_uri_supported": False,
                "unsupported_operations": unsupported_ops,
            },
            "media_profiles": [],
            "rtsp_available": False,
            "selected_profile_token": None,
            "redacted_rtsp_url": None,
            "error": err_msg or "Unable to inspect ONVIF device",
        }

    cap_ok, cap_root, cap_err, _ = _onvif_soap_call(
        device_url,
        "http://www.onvif.org/ver10/device/wsdl/GetCapabilities",
        "<tds:GetCapabilities><tds:Category>Media</tds:Category></tds:GetCapabilities>",
        username=eff_user,
        password=eff_pass,
        timeout_seconds=timeout_seconds,
    )
    if cap_ok and cap_root is not None:
        media_elem = next((e for e in cap_root.iter() if _local_name(e.tag) == "Media"), None)
        cand = _find_first_text(media_elem, "XAddr") if media_elem is not None else None
        if cand:
            try:
                media_url, _, _ = validate_onvif_xaddr(cand, expected_ip=target_ip, allow_cidrs=allow_cidrs)
                media_ok = True
            except ValueError:
                unsupported_ops.append("MediaXAddrBlockedBySSRFPolicy")
    elif cap_err == "unsupported":
        unsupported_ops.append("GetCapabilities")

    media_profiles: list[dict[str, Any]] = []
    prof_ok, prof_root, prof_err, prof_msg = _onvif_soap_call(
        media_url,
        "http://www.onvif.org/ver10/media/wsdl/GetProfiles",
        "<trt:GetProfiles/>",
        username=eff_user,
        password=eff_pass,
        timeout_seconds=timeout_seconds,
    )
    if prof_ok and prof_root is not None:
        media_ok = True
        profiles_ok = True
        media_profiles = _parse_media_profiles(prof_root)
    elif prof_err == "unsupported":
        unsupported_ops.append("GetProfiles")
    elif prof_err == "auth_failed":
        auth_status = "auth_failed" if has_creds else "auth_required"
        err_out = prof_msg
    elif prof_msg:
        err_out = prof_msg

    selected_token: Optional[str] = None
    first_redacted: Optional[str] = None
    for prof in media_profiles[:6]:
        esc_tok = xml_escape(prof["token"])
        body = (
            "<trt:GetStreamUri>"
            "<trt:StreamSetup><tt:Stream>RTP-Unicast</tt:Stream>"
            "<tt:Transport><tt:Protocol>RTSP</tt:Protocol></tt:Transport></trt:StreamSetup>"
            f"<trt:ProfileToken>{esc_tok}</trt:ProfileToken></trt:GetStreamUri>"
        )
        u_ok, u_root, u_err, u_msg = _onvif_soap_call(
            media_url,
            "http://www.onvif.org/ver10/media/wsdl/GetStreamUri",
            body,
            username=eff_user,
            password=eff_pass,
            timeout_seconds=timeout_seconds,
        )
        if u_ok and u_root is not None:
            raw_uri = _find_first_text(u_root, "Uri")
            if raw_uri:
                try:
                    clean_uri = validate_rtsp_url(raw_uri)
                    parsed_rtsp = urlsplit(clean_uri)
                    redacted = redact_rtsp_url(clean_uri)
                    prof["rtsp_available"] = True
                    prof["rtsp_port"] = int(parsed_rtsp.port or (322 if parsed_rtsp.scheme.lower() == "rtsps" else 554))
                    prof["rtsp_path"] = (parsed_rtsp.path or "/stream1")[:255]
                    prof["redacted_rtsp_url"] = redacted
                    uri_ok_any = True
                    if selected_token is None:
                        selected_token = prof["token"]
                        first_redacted = redacted
                except ValueError:
                    pass
        elif u_err == "unsupported":
            if "GetStreamUri" not in unsupported_ops:
                unsupported_ops.append("GetStreamUri")
            break
        elif u_err == "auth_failed":
            auth_status = "auth_failed" if has_creds else "auth_required"
            err_out = u_msg
            break

    if selected_token is None and media_profiles:
        selected_token = media_profiles[0]["token"]

    return {
        "ok": bool(reachable and (device_ok or profiles_ok)),
        "reachable": reachable,
        "onvif_compatible": bool(device_ok or media_ok or profiles_ok),
        "ip_address": target_ip,
        "onvif_port": eff_port,
        "xaddr": device_url,
        "auth_status": auth_status,
        "device_info": device_info,
        "capabilities": {
            "device_service_available": device_ok,
            "media_service_available": media_ok,
            "profiles_supported": profiles_ok,
            "stream_uri_supported": uri_ok_any,
            "unsupported_operations": unsupported_ops,
        },
        "media_profiles": media_profiles,
        "rtsp_available": uri_ok_any,
        "selected_profile_token": selected_token,
        "redacted_rtsp_url": first_redacted,
        "error": err_out,
    }


def probe_rtsp_tcp(rtsp_url: str, timeout_seconds: float = 3.0, *, allow_cidrs: str = "") -> dict[str, Any]:
    clean_url = validate_rtsp_url(rtsp_url)
    parsed = urlsplit(clean_url)
    host = validate_onvif_target_ip(parsed.hostname or "", allow_cidrs=allow_cidrs)
    port = parsed.port or (322 if parsed.scheme.lower() == "rtsps" else 554)
    redacted = redact_rtsp_url(clean_url)
    try:
        with socket.create_connection((host, port), timeout=timeout_seconds):
            return {
                "ok": True,
                "reachable": True,
                "redacted_url": redacted,
                "host": host,
                "port": port,
                "message": f"RTSP TCP port reachable at {redacted}",
            }
    except OSError as exc:
        return {
            "ok": False,
            "reachable": False,
            "redacted_url": redacted,
            "host": host,
            "port": port,
            "error": f"Unable to connect to {host}:{port} ({exc.__class__.__name__})",
        }
