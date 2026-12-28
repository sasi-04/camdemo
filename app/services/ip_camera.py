"""
Dynamic IP Network Camera helpers:
- Pure-Python ONVIF WS-Discovery multicast probe (UDP 239.255.255.250:3702).
- Safe TCP/RTSP URL validation & direct socket reachability check.
  (Frame-level RTSP capture tests are dispatched over the authenticated Windows/site
  camera agent when LAN cameras are not directly reachable from EC2.)
"""

from __future__ import annotations

import logging
import re
import socket
import uuid
from typing import Any
from urllib.parse import urlsplit

from app.core.crypto import redact_rtsp_url, validate_rtsp_url

logger = logging.getLogger(__name__)

_WS_DISCOVERY_ADDR = ("239.255.255.250", 3702)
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


def discover_onvif_devices(timeout_seconds: float = 2.5) -> list[dict[str, Any]]:
    """Send a local ONVIF WS-Discovery multicast probe and parse responding devices."""
    devices: dict[str, dict[str, Any]] = {}
    probe = _ONVIF_PROBE_XML.format(msg_id=uuid.uuid4()).encode("utf-8")
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
    try:
        sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 2)
        sock.settimeout(0.6)
        sock.sendto(probe, _WS_DISCOVERY_ADDR)
        import time

        deadline = time.monotonic() + max(0.5, min(6.0, float(timeout_seconds)))
        while time.monotonic() < deadline:
            try:
                data, addr = sock.recvfrom(65535)
            except socket.timeout:
                continue
            except OSError:
                break
            text = data.decode("utf-8", errors="ignore")
            xaddr_match = re.search(r"<[^:>]*:?XAddrs>(.*?)</[^:>]*:?XAddrs>", text, re.S)
            epr_match = re.search(r"<[^:>]*:?Address>(.*?)</[^:>]*:?Address>", text, re.S)
            scopes_match = re.search(r"<[^:>]*:?Scopes>(.*?)</[^:>]*:?Scopes>", text, re.S)
            xaddrs = (xaddr_match.group(1).strip().split() if xaddr_match else [])
            epr = (epr_match.group(1).strip() if epr_match else f"ip:{addr[0]}")
            scopes = scopes_match.group(1).strip() if scopes_match else ""
            name_m = re.search(r"onvif://www\.onvif\.org/name/([^\s]+)", scopes)
            model_m = re.search(r"onvif://www\.onvif\.org/hardware/([^\s]+)", scopes)
            parsed = urlsplit(xaddrs[0]) if xaddrs else None
            devices[epr] = {
                "device_identifier": f"onvif:{epr.lower()}"[:255],
                "ip_address": parsed.hostname if parsed and parsed.hostname else addr[0],
                "onvif_port": parsed.port if parsed and parsed.port else 80,
                "xaddr": xaddrs[0] if xaddrs else None,
                "friendly_name": (name_m.group(1).replace("%20", " ") if name_m else f"ONVIF Camera ({addr[0]})"),
                "model": (model_m.group(1).replace("%20", " ") if model_m else None),
                "source_type": "ip_onvif",
                "connection_method": "onvif",
            }
    except OSError as exc:
        logger.info("ONVIF discovery unavailable on this host interface: %s", exc)
    finally:
        sock.close()
    return list(devices.values())


def probe_rtsp_tcp(rtsp_url: str, timeout_seconds: float = 3.0) -> dict[str, Any]:
    """Validate RTSP URL syntax and verify TCP reachability (never logs credentials)."""
    clean_url = validate_rtsp_url(rtsp_url)
    parsed = urlsplit(clean_url)
    host = parsed.hostname or ""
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
                "message": "RTSP TCP port reachable; frame capture requires connected agent verification.",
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
