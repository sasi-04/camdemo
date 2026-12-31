"""Hardware-independent backend tests for Jetson LAN IP validation, live enrichment,
and Admin camera onboarding invariants (no physical hardware required; relay hub
live status is isolated/mocked where explicitly labeled).
"""

from __future__ import annotations

from unittest.mock import patch

import pytest

from app.core.config import settings
from app.services.camera_relay import camera_relay_hub
from tests.conftest import clear_test_rate_limits


def _login(client, username: str, password: str) -> dict[str, str]:
    r = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def test_jetson_lan_ip_validation_and_live_agent_enrichment(client, monkeypatch):
    """[MOCKED RELAY HUB STATUS] Validates LAN IP rules, zero secret exposure, and live agent matching."""
    clear_test_rate_limits()
    sa = _login(client, "superadmin_test", "Super@123")
    adm = _login(client, "admin_test", "Admin@123")
    insp = _login(client, "sasi_test", "User@123")

    secret_token = "unit-test-agent-secret-token-never-return"
    monkeypatch.setattr(settings, "CAMERA_AGENT_TOKEN", secret_token)

    route = client.post("/api/v1/super-admin/routes", headers=sa, json={"route_id": "R-PREP-01"}).json()["route"]
    bus = client.post(
        "/api/v1/super-admin/buses",
        headers=sa,
        json={"bus_id": "BUS-PREP-01", "current_route_id": route["id"]},
    ).json()["bus"]

    # Reject malformed LAN IP / URL / port / credentials
    for bad_ip in ("999.1.1.1", "http://192.168.0.50", "192.168.0.50:554", "user:pass@192.168.0.50", "192.168.0.50 /bad"):
        resp = client.post(
            "/api/v1/super-admin/jetsons",
            headers=sa,
            json={"jetson_device_id": f"J-BAD-{abs(hash(bad_ip)) % 9999}", "metadata_json": {"lan_ip": bad_ip}},
        )
        assert resp.status_code == 422, (bad_ip, resp.text)

    # Register Jetson without IP first (incomplete hardware info allowed)
    j1 = client.post(
        "/api/v1/super-admin/jetsons",
        headers=sa,
        json={"jetson_device_id": "seedjetson-prep-001", "bus_pk": bus["id"]},
    )
    assert j1.status_code == 201, j1.text
    j1_id = j1.json()["jetson"]["id"]
    assert j1.json()["jetson"]["lan_ip"] is None
    assert j1.json()["jetson"]["agent_auth_configured"] is True
    assert secret_token not in j1.text

    # Register second unassigned Jetson with hostname LAN address
    j2 = client.post(
        "/api/v1/super-admin/jetsons",
        headers=sa,
        json={
            "jetson_device_id": "seedjetson-prep-002",
            "metadata_json": {"lan_ip": "jetson-lab.local", "notes": "Bench unit"},
        },
    )
    assert j2.status_code == 201, j2.text
    assert j2.json()["jetson"]["lan_ip"] == "jetson-lab.local"

    # Update first Jetson later with private LAN IP and verify metadata merge keeps notes
    upd = client.patch(
        f"/api/v1/super-admin/jetsons/{j1_id}",
        headers=sa,
        json={"metadata_json": {"lan_ip": "192.168.10.25", "notes": "Bus 1 Ethernet"}},
    )
    assert upd.status_code == 200, upd.text
    assert upd.json()["jetson"]["lan_ip"] == "192.168.10.25"
    assert upd.json()["jetson"]["notes"] == "Bus 1 Ethernet"

    # Register manual IP camera in DRAFT + assign to bus -> must NOT auto-select for FEDS
    cam = client.post(
        "/api/v1/super-admin/cameras",
        headers=adm,
        json={
            "camera_name": "Prep PoE Front",
            "source_type": "ip_rtsp",
            "connection_method": "rtsp",
            "ip_address": "192.168.10.50",
            "network_port": 554,
            "rtsp_path": "/stream1",
            "username": "camuser",
            "password": "SuperSecretCamPassword!9",
            "is_active": True,
            "is_online": False,
            "initial_lifecycle_status": "DRAFT",
        },
    )
    assert cam.status_code == 201, cam.text
    assert "SuperSecretCamPassword!9" not in cam.text
    cam_id = cam.json()["camera"]["id"]

    # Duplicate camera name rejected cleanly
    dup = client.post(
        "/api/v1/super-admin/cameras",
        headers=adm,
        json={
            "camera_name": "Prep PoE Front",
            "source_type": "ip_rtsp",
            "connection_method": "rtsp",
            "ip_address": "192.168.10.51",
        },
    )
    assert dup.status_code in (400, 409)

    assign = client.post(f"/api/v1/admin/cameras/{cam_id}/bus", headers=adm, json={"bus_pk": bus["id"]})
    assert assign.status_code == 200, assign.text

    # DRAFT camera must NOT be selectable for FEDS processing
    sel_bad = client.put(
        f"/api/v1/admin/buses/{bus['id']}/feds-selection",
        headers=adm,
        json={"camera_id": cam_id},
    )
    assert sel_bad.status_code in (400, 409, 422)

    # Mock ONLY seedjetson-prep-001 connected; prep-002 must stay disconnected
    mock_live = {
        "connected": True,
        "agent_id": "seedjetson-prep-001",
        "agent_version": "2.1.1-linux",
        "last_heartbeat_at": "2026-12-31T06:00:00+00:00",
    }
    with patch.object(camera_relay_hub, "get_agent_status", return_value=mock_live):
        res_adm = client.get("/api/v1/admin/jetsons", headers=adm)
        assert res_adm.status_code == 200
        assert secret_token not in res_adm.text
        by_id = {j["jetson_device_id"]: j for j in res_adm.json()["jetsons"]}
        assert by_id["seedjetson-prep-001"]["live_agent_connected"] is True
        assert by_id["seedjetson-prep-001"]["live_agent_version"] == "2.1.1-linux"
        assert by_id["seedjetson-prep-001"]["assigned_camera_count"] == 1
        assert by_id["seedjetson-prep-001"]["agent_runtime_status"] == "connected"
        assert by_id["seedjetson-prep-002"]["live_agent_connected"] is False
        assert by_id["seedjetson-prep-002"]["agent_runtime_status"] == "awaiting_agent"

    # RBAC checks: Inspector forbidden; Admin cannot register Jetsons directly
    assert client.get("/api/v1/admin/jetsons", headers=insp).status_code == 403
    assert client.post("/api/v1/admin/jetsons", headers=adm, json={"jetson_device_id": "NOPE"}).status_code == 405
