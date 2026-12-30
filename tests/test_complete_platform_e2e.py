"""End-to-end tests for Inspector portal, 12-128 password policy, simulation ACK adapter, and demo seed safety."""

from __future__ import annotations

from unittest.mock import patch

import pytest

from app.core.config import settings
from app.core.rate_limiter import clear_fallback_buckets, limiter
from app.models.bus import Bus
from app.models.camera import Camera
from app.models.camera_parameter import CameraParameter
from app.models.feds_camera_selection import FedsCameraSelectionHistory
from app.models.user import User
from scripts.seed_local_demo import (
    DEMO_BUS_CODE,
    DEMO_FRONT_CAM_DEV,
    DEMO_INT_CAM_DEV,
    DEMO_INSPECTOR_USERNAME,
    DEMO_SA_USERNAME,
    DEMO_ADMIN_USERNAME,
    reset_demo_data,
    seed_demo_data,
    verify_local_database_url,
)


def _hdr(tok: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {tok}"}


def _login(client, username: str, password: str) -> dict:
    limiter.reset()
    clear_fallback_buckets()
    resp = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert resp.status_code == 200, resp.text
    return resp.json()


def test_demo_seed_safety_guard_refuses_non_local_urls():
    for bad_url in (
        "postgresql+psycopg://u:p@my-db.cluster-abc.us-east-1.rds.amazonaws.com:5432/feds",
        "postgresql+psycopg://u:p@prod.example.com:5432/feds",
        "postgresql+psycopg://u:p@staging.internal:5432/feds",
        "postgresql+psycopg://u:p@10.0.1.25:5432/feds_prod",
        "",
    ):
        with pytest.raises(RuntimeError):
            verify_local_database_url(bad_url)

    # Local hosts are accepted
    verify_local_database_url("postgresql+psycopg://u:p@localhost:5433/camera_control_test")
    verify_local_database_url("postgresql+psycopg://u:p@127.0.0.1:5433/camera_control_test")
    verify_local_database_url("postgresql+psycopg://u:p@db:5432/feds_local")


def test_complete_three_role_demo_simulation_and_inspector_isolation(client, db_session):
    # Seed demo idempotently twice (no duplicate rows)
    first = seed_demo_data(db_session, write_credentials_file=False)
    second = seed_demo_data(db_session, write_credentials_file=False)
    assert first["fleet"]["front_camera_id"] == second["fleet"]["front_camera_id"]
    assert db_session.query(Bus).filter_by(bus_id=DEMO_BUS_CODE).count() == 1
    assert db_session.query(Camera).filter_by(device_identifier=DEMO_FRONT_CAM_DEV).count() == 1

    sa_tok = _login(client, DEMO_SA_USERNAME, second["super_admin"]["password"])["access_token"]
    ad_tok = _login(client, DEMO_ADMIN_USERNAME, second["admin"]["password"])["access_token"]
    insp_tok = _login(client, DEMO_INSPECTOR_USERNAME, second["inspector"]["password"])["access_token"]

    front_cam_id = second["fleet"]["front_camera_id"]
    int_cam_id = second["fleet"]["interior_camera_id"]
    bus = db_session.query(Bus).filter_by(bus_id=DEMO_BUS_CODE).first()
    p_edit = db_session.query(CameraParameter).filter_by(key="demo_brightness_level").first()
    p_view = db_session.query(CameraParameter).filter_by(key="demo_contrast_view").first()
    p_none = db_session.query(CameraParameter).filter_by(key="demo_restricted_gain").first()

    # Dedicated /api/v1/inspector/* strictly rejects non-Inspector roles (403)
    assert client.get("/api/v1/inspector/overview", headers=_hdr(sa_tok)).status_code == 403
    assert client.get("/api/v1/inspector/overview", headers=_hdr(ad_tok)).status_code == 403

    # Gap D: GET /api/v1/admin/users/{non_user}/cameras rejects Admin & Super Admin (400)
    sa_user = db_session.query(User).filter_by(username=DEMO_SA_USERNAME).first()
    ad_user = db_session.query(User).filter_by(username=DEMO_ADMIN_USERNAME).first()
    assert client.get(f"/api/v1/admin/users/{sa_user.id}/cameras", headers=_hdr(ad_tok)).status_code == 400
    assert client.get(f"/api/v1/admin/users/{ad_user.id}/cameras", headers=_hdr(sa_tok)).status_code == 400

    # Centralized 12-128 password policy on SA/Admin create & Inspector password change
    assert client.post(
        "/api/v1/super-admin/users",
        headers=_hdr(sa_tok),
        json={"username": "short_pw_u", "password": "Short1!", "full_name": "Short PW", "phone_number": "9888800001", "age": 25, "role": "user"},
    ).status_code == 422
    assert client.post(
        "/api/v1/admin/users",
        headers=_hdr(ad_tok),
        json={"username": "short_pw_u2", "password": "Short1!", "full_name": "Short PW", "phone_number": "9888800002", "age": 25, "role": "user"},
    ).status_code == 422

    # Simulation adapter is FAIL-CLOSED when DEMO_SIMULATION_ENABLED is False
    with patch.object(settings, "DEMO_SIMULATION_ENABLED", False):
        denied = client.put(
            f"/api/v1/inspector/cameras/{front_cam_id}/parameters/{p_edit.id}",
            headers=_hdr(insp_tok),
            json={"value": 72},
        )
        assert denied.status_code == 409
        assert denied.json()["hardware_status"] == "simulation_disabled"
        assert denied.json()["confirmed_value"] == 50

    # Simulation adapter succeeds explicitly when enabled for local demo
    with patch.object(settings, "DEMO_SIMULATION_ENABLED", True):
        ov = client.get("/api/v1/inspector/overview", headers=_hdr(insp_tok))
        assert ov.status_code == 200, ov.text
        ov_data = ov.json()
        assert ov_data["account"]["role_label"] == "Inspector"
        assert ov_data["metrics"]["assigned_routes"] == 1
        assert ov_data["metrics"]["assigned_buses"] == 1
        assert ov_data["metrics"]["assigned_cameras"] == 1

        # Unassigned camera (interior) blocked (403)
        assert client.get(f"/api/v1/inspector/cameras/{int_cam_id}/parameters", headers=_hdr(insp_tok)).status_code == 403

        # Parameter list exposes edit & view only (hides 'none')
        plist = client.get(f"/api/v1/inspector/cameras/{front_cam_id}/parameters", headers=_hdr(insp_tok))
        assert plist.status_code == 200
        keys = {p["key"]: p for p in plist.json()["parameters"]}
        assert "demo_brightness_level" in keys and keys["demo_brightness_level"]["access_level"] == "edit"
        assert "demo_contrast_view" in keys and keys["demo_contrast_view"]["access_level"] == "view"
        assert "demo_restricted_gain" not in keys

        # Out-of-range edit rejected (422)
        assert client.put(
            f"/api/v1/inspector/cameras/{front_cam_id}/parameters/{p_edit.id}",
            headers=_hdr(insp_tok),
            json={"value": 150},
        ).status_code == 422

        # View-only & none edits blocked (403)
        assert client.put(
            f"/api/v1/inspector/cameras/{front_cam_id}/parameters/{p_view.id}",
            headers=_hdr(insp_tok),
            json={"value": 60},
        ).status_code == 403
        assert client.put(
            f"/api/v1/inspector/cameras/{front_cam_id}/parameters/{p_none.id}",
            headers=_hdr(insp_tok),
            json={"value": 40},
        ).status_code == 403

        # Valid edit returns explicit SIMULATED ACK (never claims real physical hardware)
        upd = client.put(
            f"/api/v1/inspector/cameras/{front_cam_id}/parameters/{p_edit.id}",
            headers=_hdr(insp_tok),
            json={"value": 75},
        )
        assert upd.status_code == 200, upd.text
        body = upd.json()
        assert body["simulated"] is True
        assert body["hardware_applied"] is False
        assert body["hardware_status"] == "simulated_ack"
        assert body["confirmed_value"] == 75

        # History records the simulated change scoped to Inspector
        hist = client.get("/api/v1/inspector/history", headers=_hdr(insp_tok))
        assert hist.status_code == 200
        assert any(h["parameter_key"] == "demo_brightness_level" and h["new_value"] == 75 and h["simulated"] is True for h in hist.json()["history"])

    # FEDS camera switching preserves history cleanly (Front -> Interior)
    sw = client.put(
        f"/api/v1/admin/buses/{bus.id}/feds-selection",
        headers=_hdr(ad_tok),
        json={"camera_id": int_cam_id, "reason": "Demo switch verification"},
    )
    assert sw.status_code == 200, sw.text
    hist_rows = db_session.query(FedsCameraSelectionHistory).filter_by(bus_id=bus.id).all()
    assert len(hist_rows) >= 2

    # Inspector change-password enforces 12..128 policy and current password
    old_pw = second["inspector"]["password"]
    assert client.post(
        "/api/v1/inspector/change-password",
        headers=_hdr(insp_tok),
        json={"current_password": "wrong-current-password", "new_password": "NewValidPassword123!"},
    ).status_code == 401
    assert client.post(
        "/api/v1/inspector/change-password",
        headers=_hdr(insp_tok),
        json={"current_password": old_pw, "new_password": "short"},
    ).status_code == 422
    assert client.post(
        "/api/v1/inspector/change-password",
        headers=_hdr(insp_tok),
        json={"current_password": old_pw, "new_password": "NewValidPassword123!"},
    ).status_code == 200
    assert _login(client, DEMO_INSPECTOR_USERNAME, "NewValidPassword123!")["role"] == "user"

    # Reset removes demo rows cleanly
    removed = reset_demo_data(db_session)
    assert removed.get("buses") == 1
    assert db_session.query(Camera).filter_by(device_identifier=DEMO_INT_CAM_DEV).count() == 0
