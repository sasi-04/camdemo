"""Isolated automated tests for the standalone Linux Seed Jetson camera agent package."""

from __future__ import annotations

import json
import struct
import sys
from pathlib import Path

import pytest
from starlette.websockets import WebSocketDisconnect

from app.core.config import settings
from app.services.camera_relay import camera_relay_hub

JETSON_DIR = Path(__file__).resolve().parent.parent / "camera-streamer" / "jetson"
if str(JETSON_DIR) not in sys.path:
    sys.path.insert(0, str(JETSON_DIR))

import jetson_agent  # noqa: E402
import onvif_client  # noqa: E402
import v4l2_discovery  # noqa: E402

MINIMAL_JPEG = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xd9"


def test_ws_url_tls_enforcement_and_backoff_and_frame_packing():
    assert jetson_agent.validate_ws_url("wss://zigfeds.zusan.in/api/v1/camera-agent/ws").startswith("wss://")
    assert jetson_agent.validate_ws_url("ws://127.0.0.1:8000/api/v1/camera-agent/ws").startswith("ws://")
    with pytest.raises(ValueError, match="non-TLS"):
        jetson_agent.validate_ws_url("ws://zigfeds.zusan.in/api/v1/camera-agent/ws")

    for i in range(6):
        w_norm = jetson_agent.compute_backoff_seconds(i, auth_failed=False)
        w_auth = jetson_agent.compute_backoff_seconds(i, auth_failed=True)
        assert 2.0 <= w_norm <= 30.0
        assert 15.0 <= w_auth <= 60.0

    packed = jetson_agent.pack_binary_frame(42, MINIMAL_JPEG)
    assert struct.unpack(">I", packed[:4])[0] == 42
    assert packed[4:] == MINIMAL_JPEG

    with pytest.raises(ValueError, match="JPEG"):
        jetson_agent.pack_binary_frame(42, b"not-a-jpeg-payload")
    with pytest.raises(ValueError, match="size"):
        jetson_agent.pack_binary_frame(42, b"\xff\xd8" + b"\x00" * (jetson_agent.MAX_FRAME_BYTES + 1))

    # Header kwarg + TLS context built cleanly without disabling cert checks
    kw = jetson_agent.build_ws_connect_kwargs(
        {"Authorization": "Bearer test"},
        "wss://zigfeds.zusan.in/api/v1/camera-agent/ws",
    )
    assert "additional_headers" in kw or "extra_headers" in kw
    assert kw["ssl"].verify_mode != 0


def test_v4l2_discovery_filters_metadata_reads_vid_pid_and_reports_permissions(tmp_path):
    sysfs = tmp_path / "video4linux"
    sysfs.mkdir()

    # Empty dir -> []
    assert v4l2_discovery.enumerate_v4l2_cameras(sysfs_root=str(sysfs)) == []

    # USB camera with VID:PID under device dir (plain directory avoids Windows symlink privilege requirement)
    v0 = sysfs / "video0"
    v0.mkdir()
    (v0 / "name").write_text("USB 2.0 Bus Camera\n", encoding="utf-8")
    usb_dev = v0 / "device"
    usb_dev.mkdir()
    (usb_dev / "idVendor").write_text("0c49\n", encoding="utf-8")
    (usb_dev / "idProduct").write_text("636f\n", encoding="utf-8")

    # Metadata node (skipped by name hint)
    v1 = sysfs / "video1"
    v1.mkdir()
    (v1 / "name").write_text("USB 2.0 Bus Camera Metadata\n", encoding="utf-8")

    # Permission-denied video2 node
    v2 = sysfs / "video2"
    v2.mkdir()
    (v2 / "name").write_text("Rear Door Camera\n", encoding="utf-8")

    devs = v4l2_discovery.enumerate_v4l2_cameras(
        sysfs_root=str(sysfs),
        querycap_fn=lambda p: (True, None),
        access_fn=lambda p, m: p.endswith("video0"),
    )
    assert len(devs) == 2
    assert devs[0]["device_identifier"].startswith("v4l2:0c49:636f:")
    assert devs[0]["vid"] == "0C49"
    assert devs[0]["pid"] == "636F"
    assert devs[0]["camera_connected"] is True
    assert devs[0]["access_error"] is None

    assert devs[1]["device_identifier"].startswith("v4l2:rear-door-camera:video2")
    assert devs[1]["camera_connected"] is False
    assert "video" in (devs[1]["access_error"] or "")


def test_standalone_onvif_ssrf_xxe_and_rtsp_redaction():
    assert onvif_client.validate_onvif_target_ip("192.168.10.20") == "192.168.10.20"
    for bad in ("127.0.0.1", "169.254.169.254", "8.8.8.8", "evil.example.com"):
        with pytest.raises(ValueError):
            onvif_client.validate_onvif_target_ip(bad)

    with pytest.raises(ValueError, match="DTD/ENTITY"):
        onvif_client.safe_parse_xml(b'<!DOCTYPE x [<!ENTITY a "b">]><r/>')

    xml = b"""<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope"
      xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing"
      xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery">
      <e:Body><d:ProbeMatches><d:ProbeMatch>
        <w:Address>urn:uuid:jetson-poe-1</w:Address>
        <d:Scopes>onvif://www.onvif.org/name/Jetson%20PoE onvif://www.onvif.org/hardware/IPC-1</d:Scopes>
        <d:XAddrs>http://192.168.10.20:80/onvif/device_service</d:XAddrs>
      </d:ProbeMatch></d:ProbeMatches></e:Body></e:Envelope>"""
    parsed = onvif_client.parse_ws_discovery_response(xml, "192.168.10.20")
    assert parsed is not None
    assert parsed["device_identifier"] == "onvif:urn:uuid:jetson-poe-1"
    assert parsed["friendly_name"] == "Jetson PoE"

    # RTSP probe blocks SSRF and never leaks password
    bad_probe = jetson_agent.probe_rtsp_stream("rtsp://admin:MySecretPw@169.254.169.254:554/stream1")
    assert bad_probe["ok"] is False
    assert "MySecretPw" not in json.dumps(bad_probe)


def test_jetson_agent_protocol_against_real_backend_websocket(client, monkeypatch):
    tok = "linux-jetson-test-token-1234567890"
    monkeypatch.setattr(settings, "CAMERA_AGENT_TOKEN", tok)

    # Invalid & missing tokens rejected with 4401
    with pytest.raises(WebSocketDisconnect) as exc_bad:
        with client.websocket_connect("/api/v1/camera-agent/ws?agent_id=seedjetson-bad", headers={"Authorization": "Bearer wrong"}):
            pass
    assert exc_bad.value.code == 4401

    with pytest.raises(WebSocketDisconnect) as exc_missing:
        with client.websocket_connect("/api/v1/camera-agent/ws?agent_id=seedjetson-none"):
            pass
    assert exc_missing.value.code == 4401

    # Valid Bearer token -> register_devices -> ping/pong -> agent_heartbeat -> binary frame format check
    with client.websocket_connect(
        "/api/v1/camera-agent/ws?agent_id=seedjetson-bus-001",
        headers={"Authorization": f"Bearer {tok}"},
    ) as ws:
        ws.send_json({
            "type": "register_devices",
            "agent_version": jetson_agent.AGENT_VERSION,
            "devices": [{
                "device_identifier": "v4l2:0c49:636f:usb-1-2",
                "friendly_name": "Jetson USB Test Cam",
                "source_type": "usb",
                "device_type": "external_usb_v4l2",
                "vid": "0C49",
                "pid": "636F",
                "camera_connected": True,
                "capabilities": {"control_backend": "v4l2+opencv"},
            }],
        })
        reg_ack = ws.receive_json()
        assert reg_ack["type"] == "register_ack"
        assert reg_ack["devices"][0]["device_identifier"] == "v4l2:0c49:636f:usb-1-2"

        ws.send_json({"type": "ping"})
        pong = ws.receive_json()
        assert pong["type"] == "pong"

        ws.send_json({
            "type": "agent_heartbeat",
            "agent_id": "seedjetson-bus-001",
            "agent_version": jetson_agent.AGENT_VERSION,
            "device_count": 1,
            "ts": jetson_agent.utc_now_iso(),
        })
        # Binary frame accepted cleanly by server framing decoder without error
        ws.send_bytes(jetson_agent.pack_binary_frame(99999, MINIMAL_JPEG))

        st = camera_relay_hub.get_agent_status()
        assert st["connected"] is True
        assert st["agent_id"] == "seedjetson-bus-001"
        assert st["agent_version"] == jetson_agent.AGENT_VERSION
        assert st["discovered_count"] == 1
        assert st["last_error"] is None

        # An unauthenticated scanner hitting the endpoint must NOT overwrite an active agent's last_error.
        with pytest.raises(WebSocketDisconnect) as exc_probe:
            with client.websocket_connect("/api/v1/camera-agent/ws?agent_id=scanner", headers={"Authorization": "Bearer wrong"}):
                pass
        assert exc_probe.value.code == 4401
        assert camera_relay_hub.get_agent_status()["last_error"] is None


def test_jetson_env_loader_placeholder_rejection_url_encoding_and_auth_classification(tmp_path, monkeypatch, capsys):
    # 1. Placeholder detection blocks unedited template tokens before opening WS.
    for bad_tok in (
        "REPLACE_WITH_PRODUCTION_CAMERA_AGENT_TOKEN",
        "YOUR_SECRET_TOKEN",
        "changeme-123",
        "<paste-token-here>",
    ):
        assert jetson_agent.is_placeholder_token(bad_tok) is True
    assert jetson_agent.is_placeholder_token("a" * 64) is False

    # 2. Stdlib fallback .env loader works even when python-dotenv is absent.
    env_file = tmp_path / ".env.agent"
    env_file.write_text(
        "# comment\n"
        "export CAMERA_AGENT_WS_URL='wss://zigfeds.zusan.in/api/v1/camera-agent/ws'\n"
        'CAMERA_AGENT_TOKEN="REPLACE_WITH_PRODUCTION_CAMERA_AGENT_TOKEN"\n'
        "CAMERA_AGENT_ID=seedjetson bus/01\n",
        encoding="utf-8",
    )
    for k in ("CAMERA_AGENT_WS_URL", "CAMERA_AGENT_TOKEN", "CAMERA_AGENT_ID"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(jetson_agent, "load_dotenv", None)
    cfg = jetson_agent.load_config(env_file)
    assert cfg["ws_url"] == "wss://zigfeds.zusan.in/api/v1/camera-agent/ws"
    assert cfg["agent_id"] == "seedjetson bus/01"
    assert jetson_agent.is_placeholder_token(cfg["token"]) is True

    # 3. Diagnostics refuse placeholder token without printing it.
    import asyncio
    rc = asyncio.run(jetson_agent.run_diagnostics(cfg))
    out = capsys.readouterr().out
    assert rc == 1
    assert "TOKEN_SHA256_12=PLACEHOLDER" in out
    assert "REPLACE_WITH_PRODUCTION_CAMERA_AGENT_TOKEN" not in out

    # 4. PermissionError on .env.agent falls back gracefully to systemd EnvironmentFile env vars.
    monkeypatch.setenv("CAMERA_AGENT_TOKEN", "env-injected-valid-like-token-0123456789")
    monkeypatch.setattr(jetson_agent, "_load_env_file", lambda _p: False)
    cfg2 = jetson_agent.load_config(env_file)
    assert cfg2["token"] == "env-injected-valid-like-token-0123456789"

    # 5. agent_id is URL-encoded safely.
    url = jetson_agent.build_agent_connect_url(cfg["ws_url"], "seedjetson bus/01")
    assert url == "wss://zigfeds.zusan.in/api/v1/camera-agent/ws?agent_id=seedjetson%20bus%2F01"
    assert "token=" not in url.lower()

    # 6. Auth rejection classifier handles websockets v11-16 exception shapes + 4401.
    class FakeResp:
        status_code = 403
    class FakeWs14Exc(Exception):
        response = FakeResp()
    class FakeWs12Exc(Exception):
        status_code = 401
    class FakeRcvd:
        code = 4401
    class FakeCloseExc(Exception):
        rcvd = FakeRcvd()
    assert jetson_agent.is_auth_rejection(FakeWs14Exc("rejected")) is True
    assert jetson_agent.is_auth_rejection(FakeWs12Exc("rejected")) is True
    assert jetson_agent.is_auth_rejection(FakeCloseExc("closed")) is True
    assert jetson_agent.is_auth_rejection(ConnectionResetError("4g drop")) is False
