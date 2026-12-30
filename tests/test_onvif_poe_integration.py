"""Automated tests for ONVIF PoE IP camera discovery, SOAP inspection, SSRF/XXE guards, relay APIs, and RBAC."""

from __future__ import annotations

import io
import json
import socket
import threading
import urllib.error
import urllib.request

import pytest

from app.core.config import settings
from app.core.crypto import decrypt_camera_credentials
from app.models.assignment_audit_log import AssignmentAuditLog
from app.models.bus import Bus
from app.models.camera import Camera
from app.models.feds_camera_selection import FedsCameraSelection
from app.models.jetson_device import JetsonDevice
from app.services import ip_camera
from app.services.camera_relay import camera_relay_hub


def _login(client, username: str, password: str) -> dict:
    r = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert r.status_code == 200, r.text
    return r.json()


def _hdr(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


class _FakeHttpResp(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


class _FakeOpener:
    def __init__(self, handler):
        self._handler = handler
        self.calls: list[dict] = []

    def open(self, req, timeout=4.0):
        body = req.data.decode("utf-8") if isinstance(req.data, (bytes, bytearray)) else str(req.data or "")
        self.calls.append({
            "url": req.full_url,
            "content_type": req.headers.get("Content-type", ""),
            "body": body,
            "timeout": timeout,
        })
        return self._handler(req, body)


def test_onvif_ssrf_and_xxe_guards():
    # Valid RFC1918 private LAN IPs
    assert ip_camera.validate_onvif_target_ip("192.168.10.42") == "192.168.10.42"
    assert ip_camera.validate_onvif_target_ip("10.0.5.12") == "10.0.5.12"
    assert ip_camera.validate_onvif_target_ip("172.16.8.9") == "172.16.8.9"
    # Explicit CIDR extension works for non-forbidden ranges
    assert ip_camera.validate_onvif_target_ip("100.64.1.2", allow_cidrs="100.64.0.0/10") == "100.64.1.2"

    # Blocked SSRF targets (even when allow_cidrs attempts to allow loopback/metadata)
    for bad in (
        "",
        "127.0.0.1",
        "::1",
        "169.254.169.254",
        "169.254.1.5",
        "fe80::1",
        "224.0.0.1",
        "0.0.0.0",
        "8.8.8.8",
        "1.1.1.1",
        "example.com",
        "metadata.google.internal",
    ):
        with pytest.raises(ValueError):
            ip_camera.validate_onvif_target_ip(bad, allow_cidrs="127.0.0.0/8,169.254.0.0/16")

    # XAddr SSRF & credential rejection
    for bad_xaddr in (
        "file:///etc/passwd",
        "ftp://192.168.1.10/onvif/device_service",
        "http://admin:pass@192.168.1.10/onvif/device_service",
        "http://169.254.169.254/latest/meta-data/",
        "http://8.8.8.8/onvif/device_service",
        "http://192.168.1.99/onvif/device_service",
    ):
        with pytest.raises(ValueError):
            ip_camera.validate_onvif_xaddr(bad_xaddr, expected_ip="192.168.1.10")

    # XXE / DTD / ENTITY rejection
    with pytest.raises(ValueError, match="DTD/ENTITY"):
        ip_camera._safe_parse_xml(
            b'<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><a/>'
        )


def test_ws_discovery_parsing_dedup_and_private_filter():
    valid_xml = b"""<?xml version="1.0" encoding="UTF-8"?>
    <e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope"
                xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing"
                xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery">
      <e:Body>
        <d:ProbeMatches>
          <d:ProbeMatch>
            <w:EndpointReference><w:Address>urn:uuid:1111-2222-3333</w:Address></w:EndpointReference>
            <d:Scopes>onvif://www.onvif.org/name/Bus%20Front%20PoE onvif://www.onvif.org/hardware/IPC-4K onvif://www.onvif.org/manufacturer/AcmeCam onvif://www.onvif.org/Profile/Streaming</d:Scopes>
            <d:XAddrs>http://192.168.10.42:8080/onvif/device_service</d:XAddrs>
          </d:ProbeMatch>
        </d:ProbeMatches>
      </e:Body>
    </e:Envelope>"""
    parsed = ip_camera._parse_ws_discovery_response(valid_xml, "192.168.10.42")
    assert parsed is not None
    assert parsed["device_identifier"] == "onvif:urn:uuid:1111-2222-3333"
    assert parsed["ip_address"] == "192.168.10.42"
    assert parsed["onvif_port"] == 8080
    assert parsed["friendly_name"] == "Bus Front PoE"
    assert parsed["manufacturer"] == "AcmeCam"
    assert parsed["model"] == "IPC-4K"
    assert "Streaming" in parsed["onvif_profiles"]

    # Spoofed cloud metadata / public XAddr & source IP dropped
    spoof_xml = valid_xml.replace(
        b"http://192.168.10.42:8080/onvif/device_service",
        b"http://169.254.169.254/latest/meta-data",
    )
    assert ip_camera._parse_ws_discovery_response(spoof_xml, "8.8.8.8") is None


def test_inspect_onvif_camera_full_flow_auth_fail_unsupported_and_timeout(monkeypatch):
    secret = "SuperSecretPoEPass!99"

    def happy_handler(req, body):
        if "GetDeviceInformation" in body:
            return _FakeHttpResp(b"""<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope">
              <s:Body><tds:GetDeviceInformationResponse xmlns:tds="http://www.onvif.org/ver10/device/wsdl">
                <tds:Manufacturer>AxisDemo</tds:Manufacturer>
                <tds:Model>P3245</tds:Model>
                <tds:FirmwareVersion>10.12.0</tds:FirmwareVersion>
                <tds:SerialNumber>SN123456</tds:SerialNumber>
                <tds:HardwareId>HW-7</tds:HardwareId>
              </tds:GetDeviceInformationResponse></s:Body></s:Envelope>""")
        if "GetCapabilities" in body:
            return _FakeHttpResp(b"""<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope">
              <s:Body><tds:GetCapabilitiesResponse xmlns:tds="http://www.onvif.org/ver10/device/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema">
                <tds:Capabilities><tt:Media><tt:XAddr>http://192.168.10.42:80/onvif/media_service</tt:XAddr></tt:Media></tds:Capabilities>
              </tds:GetCapabilitiesResponse></s:Body></s:Envelope>""")
        if "GetProfiles" in body:
            return _FakeHttpResp(b"""<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope">
              <s:Body><trt:GetProfilesResponse xmlns:trt="http://www.onvif.org/ver10/media/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema">
                <trt:Profiles token="prof_main"><tt:Name>MainStream</tt:Name>
                  <tt:VideoEncoderConfiguration>
                    <tt:Encoding>H264</tt:Encoding>
                    <tt:Resolution><tt:Width>1920</tt:Width><tt:Height>1080</tt:Height></tt:Resolution>
                    <tt:RateControl><tt:FrameRateLimit>25</tt:FrameRateLimit><tt:BitrateLimit>4096</tt:BitrateLimit></tt:RateControl>
                  </tt:VideoEncoderConfiguration>
                </trt:Profiles>
              </trt:GetProfilesResponse></s:Body></s:Envelope>""")
        if "GetStreamUri" in body:
            return _FakeHttpResp(
                f"""<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope">
                  <s:Body><trt:GetStreamUriResponse xmlns:trt="http://www.onvif.org/ver10/media/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema">
                    <trt:MediaUri><tt:Uri>rtsp://camadmin:{secret}@192.168.10.42:554/Streaming/Channels/101</tt:Uri></trt:MediaUri>
                  </trt:GetStreamUriResponse></s:Body></s:Envelope>""".encode("utf-8")
            )
        raise AssertionError(f"Unexpected SOAP body: {body}")

    opener = _FakeOpener(happy_handler)
    monkeypatch.setattr(urllib.request, "build_opener", lambda *a, **kw: opener)
    res = ip_camera.inspect_onvif_camera(
        ip_address="192.168.10.42",
        onvif_port=80,
        username="camadmin",
        password=secret,
    )
    assert res["ok"] is True
    assert res["onvif_compatible"] is True
    assert res["auth_status"] == "authenticated"
    assert res["device_info"]["manufacturer"] == "AxisDemo"
    assert res["device_info"]["model"] == "P3245"
    assert res["rtsp_available"] is True
    assert res["redacted_rtsp_url"] == "rtsp://192.168.10.42:554/Streaming/Channels/101"
    assert res["media_profiles"][0]["resolution"] == "1920x1080"
    assert res["media_profiles"][0]["fps"] == 25.0
    assert res["media_profiles"][0]["rtsp_path"] == "/Streaming/Channels/101"
    assert secret not in json.dumps(res)
    assert "camadmin:" not in json.dumps(res)
    assert "PasswordDigest" in opener.calls[0]["body"]

    # Auth failure (HTTP 401)
    def unauth_handler(req, body):
        raise urllib.error.HTTPError(req.full_url, 401, "Unauthorized", {}, io.BytesIO(b""))

    monkeypatch.setattr(urllib.request, "build_opener", lambda *a, **kw: _FakeOpener(unauth_handler))
    res_auth = ip_camera.inspect_onvif_camera(ip_address="192.168.10.42", username="bad", password="wrong")
    assert res_auth["ok"] is False
    assert res_auth["auth_status"] == "auth_failed"

    res_req = ip_camera.inspect_onvif_camera(ip_address="192.168.10.42")
    assert res_req["ok"] is False
    assert res_req["auth_status"] == "auth_required"

    # Unsupported GetStreamUri handled gracefully
    def unsupported_uri_handler(req, body):
        if "GetStreamUri" in body:
            return _FakeHttpResp(b"""<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope">
              <s:Body><s:Fault><s:Code><s:Subcode><s:Value>ter:ActionNotSupported</s:Value></s:Subcode></s:Code>
              <s:Reason><s:Text>Not implemented</s:Text></s:Reason></s:Fault></s:Body></s:Envelope>""")
        return happy_handler(req, body)

    monkeypatch.setattr(urllib.request, "build_opener", lambda *a, **kw: _FakeOpener(unsupported_uri_handler))
    res_unsup = ip_camera.inspect_onvif_camera(ip_address="192.168.10.42", username="camadmin", password=secret)
    assert res_unsup["ok"] is True
    assert "GetStreamUri" in res_unsup["capabilities"]["unsupported_operations"]
    assert res_unsup["rtsp_available"] is False

    # Timeout handled honestly
    def timeout_handler(req, body):
        raise socket.timeout("timed out")

    monkeypatch.setattr(urllib.request, "build_opener", lambda *a, **kw: _FakeOpener(timeout_handler))
    res_to = ip_camera.inspect_onvif_camera(ip_address="192.168.10.42")
    assert res_to["ok"] is False
    assert res_to["reachable"] is False
    assert "Timed out" in res_to["error"]


def test_onvif_endpoints_rbac_no_backend_scan_and_agent_rpc_flow(client, db_session, monkeypatch):
    agent_tok = "onvif-test-agent-token-xyz-987654"
    monkeypatch.setattr(settings, "CAMERA_AGENT_TOKEN", agent_tok)
    monkeypatch.setattr(settings, "ONVIF_ALLOW_BACKEND_LAN_DISCOVERY", False)

    sa = _login(client, "superadmin_test", "Super@123")
    ad = _login(client, "admin_test", "Admin@123")
    usr = _login(client, "sasi_test", "User@123")

    # 1. RBAC checks: unauth 401, normal user 403
    assert client.post("/api/v1/camera-agent/onvif/discover", json={}).status_code == 401
    assert client.get("/api/v1/camera-agent/onvif/discovered").status_code == 401
    assert client.post("/api/v1/camera-agent/onvif/inspect", json={"ip_address": "192.168.10.42"}).status_code == 401
    assert client.post(
        "/api/v1/camera-agent/onvif/register",
        json={"camera_name": "PoE Test", "ip_address": "192.168.10.42"},
    ).status_code == 401

    assert client.post("/api/v1/camera-agent/onvif/discover", headers=_hdr(usr["access_token"]), json={}).status_code == 403
    assert client.get("/api/v1/camera-agent/onvif/discovered", headers=_hdr(usr["access_token"])).status_code == 403
    assert client.post(
        "/api/v1/camera-agent/onvif/inspect",
        headers=_hdr(usr["access_token"]),
        json={"ip_address": "192.168.10.42"},
    ).status_code == 403
    assert client.post(
        "/api/v1/camera-agent/onvif/register",
        headers=_hdr(usr["access_token"]),
        json={"camera_name": "PoE Test", "ip_address": "192.168.10.42"},
    ).status_code == 403

    # 2. Invalid jetson_id -> 404; SSRF targets -> 422
    assert client.post(
        "/api/v1/camera-agent/onvif/discover",
        headers=_hdr(ad["access_token"]),
        json={"jetson_id": 999999},
    ).status_code == 404

    for bad_ip in ("169.254.169.254", "127.0.0.1", "8.8.8.8", "evil.example.com"):
        assert client.post(
            "/api/v1/camera-agent/onvif/inspect",
            headers=_hdr(ad["access_token"]),
            json={"ip_address": bad_ip},
        ).status_code == 422
        assert client.post(
            "/api/v1/camera-agent/onvif/register",
            headers=_hdr(ad["access_token"]),
            json={"camera_name": "SSRF Cam", "ip_address": bad_ip},
        ).status_code == 422
        assert client.post(
            "/api/v1/super-admin/cameras/test-rtsp",
            headers=_hdr(sa["access_token"]),
            json={"rtsp_url": f"rtsp://{bad_ip}:554/stream1"},
        ).status_code == 422

    # 3. EC2 backend NEVER executes LAN multicast or private inspect when agent disconnected
    def _boom(*a, **kw):
        raise AssertionError("EC2 backend must not scan or probe private LAN directly!")

    monkeypatch.setattr("app.api.camera_relay.discover_onvif_devices", _boom)
    monkeypatch.setattr(ip_camera, "discover_onvif_devices", _boom)
    monkeypatch.setattr(ip_camera, "inspect_onvif_camera", _boom)

    r_legacy = client.post("/api/v1/camera-agent/discover-onvif", headers=_hdr(ad["access_token"]))
    assert r_legacy.status_code == 200
    assert r_legacy.json()["count"] == 0
    assert r_legacy.json()["backend_lan_discovery_disabled"] is True

    r_disc_off = client.post("/api/v1/camera-agent/onvif/discover", headers=_hdr(ad["access_token"]), json={})
    assert r_disc_off.status_code == 200
    assert r_disc_off.json()["agent_connected"] is False
    assert r_disc_off.json()["count"] == 0

    r_insp_off = client.post(
        "/api/v1/camera-agent/onvif/inspect",
        headers=_hdr(ad["access_token"]),
        json={"ip_address": "192.168.10.42"},
    )
    assert r_insp_off.status_code == 200
    assert r_insp_off.json()["ok"] is False
    assert r_insp_off.json()["agent_connected"] is False

    # Create temporary Bus & Jetson in test DB (no auto-selected FEDS camera!)
    bus = Bus(bus_id="ONVIF-TEST-BUS-1", status="configuring")
    db_session.add(bus)
    db_session.commit()
    db_session.refresh(bus)

    jet = JetsonDevice(jetson_device_id="JETSON-ONVIF-TEST-1", bus_id=bus.id, connectivity_status="online", is_active=True)
    db_session.add(jet)
    db_session.commit()
    db_session.refresh(jet)

    secret_pw = "OnsiteCamSecret_2026"
    created_cam_id = None
    try:
        # 4. Connected authenticated agent full RPC round-trip (discover -> inspect -> register)
        with client.websocket_connect(f"/api/v1/camera-agent/ws?token={agent_tok}&agent_id=jetson-test-agent") as ws:
            def _agent_responder():
                while True:
                    try:
                        msg = json.loads(ws.receive_text())
                    except Exception:
                        break
                    mtype = msg.get("type")
                    req_id = msg.get("request_id")
                    if mtype == "discover_onvif":
                        ws.send_json({
                            "type": "rpc_ack",
                            "request_id": req_id,
                            "ok": True,
                            "devices": [{
                                "device_identifier": "onvif:urn:uuid:poe-cam-001",
                                "ip_address": "192.168.50.10",
                                "onvif_port": 80,
                                "xaddr": "http://192.168.50.10:80/onvif/device_service",
                                "friendly_name": "PoE Front Door",
                                "manufacturer": "DemoPoE",
                                "model": "POE-200",
                            }],
                        })
                    elif mtype == "inspect_onvif":
                        ws.send_json({
                            "type": "rpc_ack",
                            "request_id": req_id,
                            "ok": True,
                            "reachable": True,
                            "onvif_compatible": True,
                            "ip_address": msg["ip_address"],
                            "onvif_port": msg["onvif_port"],
                            "auth_status": "authenticated",
                            "device_info": {
                                "manufacturer": "DemoPoE",
                                "model": "POE-200",
                                "firmware_version": "1.2.3",
                                "serial_number": "SER-001",
                            },
                            "capabilities": {"device_service_available": True, "media_service_available": True, "profiles_supported": True, "stream_uri_supported": True},
                            "media_profiles": [{
                                "token": "profile_1",
                                "name": "Main",
                                "encoding": "H264",
                                "width": 1920,
                                "height": 1080,
                                "resolution": "1920x1080",
                                "fps": 20.0,
                                "rtsp_available": True,
                                "rtsp_port": 554,
                                "rtsp_path": "/stream1",
                                "redacted_rtsp_url": f"rtsp://admin:{secret_pw}@192.168.50.10:554/stream1",
                            }],
                            "rtsp_available": True,
                            "selected_profile_token": "profile_1",
                            "redacted_rtsp_url": f"rtsp://admin:{secret_pw}@192.168.50.10:554/stream1",
                            "password": secret_pw,  # Ensure backend strips even buggy agent output!
                        })
                        break

            t = threading.Thread(target=_agent_responder, daemon=True)
            t.start()

            r_disc = client.post(
                "/api/v1/camera-agent/onvif/discover",
                headers=_hdr(ad["access_token"]),
                json={"jetson_id": jet.id, "timeout_seconds": 2.0},
            )
            assert r_disc.status_code == 200, r_disc.text
            d_body = r_disc.json()
            assert d_body["agent_connected"] is True
            assert d_body["count"] == 1
            assert d_body["jetson"]["jetson_device_id"] == "JETSON-ONVIF-TEST-1"
            assert d_body["devices"][0]["device_identifier"] == "onvif:urn:uuid:poe-cam-001"

            r_insp = client.post(
                "/api/v1/camera-agent/onvif/inspect",
                headers=_hdr(ad["access_token"]),
                json={
                    "ip_address": "192.168.50.10",
                    "onvif_port": 80,
                    "username": "admin",
                    "password": secret_pw,
                    "jetson_id": jet.id,
                },
            )
            assert r_insp.status_code == 200, r_insp.text
            assert secret_pw not in r_insp.text
            i_body = r_insp.json()
            assert i_body["ok"] is True
            assert i_body["redacted_rtsp_url"] == "rtsp://192.168.50.10:554/stream1"
            assert i_body["media_profiles"][0]["redacted_rtsp_url"] == "rtsp://192.168.50.10:554/stream1"
            t.join(timeout=3.0)

        # Register camera -> DRAFT, encrypted creds, NOT auto-selected for FEDS
        r_reg = client.post(
            "/api/v1/camera-agent/onvif/register",
            headers=_hdr(ad["access_token"]),
            json={
                "camera_name": "PoE Front Door Test",
                "device_identifier": "onvif:urn:uuid:poe-cam-001",
                "ip_address": "192.168.50.10",
                "onvif_port": 80,
                "network_port": 554,
                "rtsp_path": "/stream1",
                "username": "admin",
                "password": secret_pw,
                "bus_pk": bus.id,
                "jetson_id": jet.id,
                "manufacturer": "DemoPoE",
                "model": "POE-200",
                "firmware_version": "1.2.3",
                "selected_profile_token": "profile_1",
                "media_profiles": [{
                    "token": "profile_1",
                    "name": "Main",
                    "encoding": "H264",
                    "resolution": "1920x1080",
                    "fps": 20.0,
                    "password": secret_pw,
                    "redacted_rtsp_url": "rtsp://192.168.50.10:554/stream1",
                }],
            },
        )
        assert r_reg.status_code == 201, r_reg.text
        assert secret_pw not in r_reg.text
        cam_json = r_reg.json()["camera"]
        created_cam_id = cam_json["id"]
        assert cam_json["source_type"] == "ip_onvif"
        assert cam_json["connection_method"] == "onvif"
        assert cam_json["lifecycle_status"] == "DRAFT"
        assert cam_json["is_online"] is False
        assert cam_json["has_credentials"] is True
        assert cam_json["bus_pk"] == bus.id
        assert secret_pw not in json.dumps(cam_json["hardware_capabilities"])

        # Verify Fernet encrypted storage works and plaintext password never persisted in metadata
        cam_row = db_session.query(Camera).filter(Camera.id == created_cam_id).first()
        assert secret_pw not in (cam_row.encrypted_credentials or "")
        decrypted = decrypt_camera_credentials(cam_row.encrypted_credentials)
        assert decrypted["password"] == secret_pw
        assert decrypted["username"] == "admin"

        # One-FEDS-camera-per-bus rule: NEVER auto-selected!
        assert db_session.query(FedsCameraSelection).filter(FedsCameraSelection.bus_id == bus.id).first() is None

        # Audit log recorded without leaking password
        audit = (
            db_session.query(AssignmentAuditLog)
            .filter(AssignmentAuditLog.camera_id == created_cam_id, AssignmentAuditLog.action == "onvif_camera_registered")
            .first()
        )
        assert audit is not None
        assert secret_pw not in json.dumps(audit.details or {})

        # Duplicate registration rejected (409)
        r_dup = client.post(
            "/api/v1/camera-agent/onvif/register",
            headers=_hdr(ad["access_token"]),
            json={
                "camera_name": "PoE Front Door Dup",
                "device_identifier": "onvif:urn:uuid:poe-cam-001",
                "ip_address": "192.168.50.10",
            },
        )
        assert r_dup.status_code == 409
    finally:
        # Clean up created rows so shared test DB stays tidy for subsequent tests
        camera_relay_hub._discovered_onvif_devices.clear()
        if created_cam_id is not None:
            db_session.query(AssignmentAuditLog).filter(AssignmentAuditLog.camera_id == created_cam_id).delete()
            from app.models.camera_bus_assignment import CameraBusAssignment
            db_session.query(CameraBusAssignment).filter(CameraBusAssignment.camera_id == created_cam_id).delete()
            db_session.query(Camera).filter(Camera.id == created_cam_id).delete()
        db_session.query(JetsonDevice).filter(JetsonDevice.id == jet.id).delete()
        db_session.query(Bus).filter(Bus.id == bus.id).delete()
        db_session.commit()
