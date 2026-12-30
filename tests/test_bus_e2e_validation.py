"""Isolated automated tests for single-bus real-time FEDS E2E readiness, config, and Inspector processing results."""

from __future__ import annotations

import json

from app.core.crypto import encrypt_camera_credentials
from app.models.assignment_audit_log import AssignmentAuditLog
from app.models.bus import Bus
from app.models.camera import Camera
from app.models.camera_assignment import CameraAssignment
from app.models.camera_bus_assignment import CameraBusAssignment
from app.models.feds_camera_selection import FedsCameraSelection, FedsCameraSelectionHistory
from app.models.inspector_fleet_assignment import InspectorBusAssignment, InspectorRouteAssignment
from app.models.jetson_device import JetsonDevice
from app.models.passenger_validation import PassengerValidation
from app.models.route import Route
from app.models.user import User
from app.models.validator_device import ValidatorDevice


def _login(client, username: str, password: str) -> dict:
    r = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert r.status_code == 200, r.text
    return r.json()


def _hdr(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def test_single_bus_e2e_readiness_feds_config_and_inspector_results(client, db_session):
    sa = _login(client, "superadmin_test", "Super@123")
    ad = _login(client, "admin_test", "Admin@123")
    usr = _login(client, "sasi_test", "User@123")
    inspector = db_session.query(User).filter(User.username == "sasi_test").first()
    assert inspector is not None

    secret_pw = "BusCamSecret_9988"
    route = Route(route_id="E2E-ROUTE-01", route_name="Test Route 1", status="active")
    other_bus = Bus(bus_id="OTHER-BUS-999", status="configuring")
    bus = Bus(bus_id="E2E-BUS-01", status="configuring")
    db_session.add_all([route, other_bus])
    db_session.flush()
    bus.current_route_id = route.id
    db_session.add(bus)
    db_session.flush()

    val = ValidatorDevice(mac_address="aa:bb:cc:dd:ee:11", bus_id=bus.id, status="active", is_active=True)
    db_session.add(val)
    db_session.flush()

    jet = JetsonDevice(
        jetson_device_id="E2E-JETSON-01",
        bus_id=bus.id,
        validator_device_id=val.id,
        connectivity_status="unknown",
        is_active=True,
    )
    cam_a = Camera(
        camera_name="E2E Cam A Front",
        ip_address="192.168.88.10",
        onvif_port=80,
        network_port=554,
        rtsp_path="/stream1",
        source_type="ip_onvif",
        connection_method="onvif",
        transport_mode="relay",
        lifecycle_status="ACTIVE",
        bus_id=bus.id,
        is_active=True,
        is_online=False,
        encrypted_credentials=encrypt_camera_credentials({
            "username": "camuser",
            "password": secret_pw,
            "rtsp_url": f"rtsp://camuser:{secret_pw}@192.168.88.10:554/stream1",
        }),
    )
    cam_b = Camera(
        camera_name="E2E Cam B Rear",
        ip_address="192.168.88.11",
        network_port=554,
        rtsp_path="/stream2",
        source_type="ip_rtsp",
        connection_method="rtsp",
        transport_mode="relay",
        lifecycle_status="ACTIVE",
        bus_id=bus.id,
        is_active=True,
        is_online=False,
    )
    db_session.add_all([jet, cam_a, cam_b])
    db_session.commit()

    ev_ids: list[int] = []
    try:
        # 1. RBAC on E2E readiness & processing config endpoints
        assert client.get(f"/api/v1/admin/buses/{bus.id}/e2e-readiness").status_code == 401
        assert client.get(f"/api/v1/admin/buses/{bus.id}/e2e-readiness", headers=_hdr(usr["access_token"])).status_code == 403
        assert client.get(f"/api/v1/admin/buses/{bus.id}/feds-processing-config", headers=_hdr(usr["access_token"])).status_code == 403
        assert client.get(f"/api/v1/super-admin/buses/{bus.id}/e2e-readiness", headers=_hdr(ad["access_token"])).status_code == 403
        assert client.get(f"/api/v1/super-admin/buses/{bus.id}/e2e-readiness", headers=_hdr(sa["access_token"])).status_code == 200
        assert client.get("/api/v1/inspector/processing-results", headers=_hdr(ad["access_token"])).status_code == 403

        # 2. Honest baseline BEFORE FEDS selection, Inspector assignment, or real events
        r0 = client.get(f"/api/v1/admin/buses/{bus.id}/e2e-readiness", headers=_hdr(ad["access_token"]))
        assert r0.status_code == 200, r0.text
        assert secret_pw not in r0.text
        b0 = r0.json()
        assert b0["e2e_verified"] is False
        assert b0["processing_config"] is None
        assert b0["pipeline_statuses"]["jetson_registered"] is True
        assert b0["pipeline_statuses"]["agent_connected"] is False
        assert b0["pipeline_statuses"]["camera_registered"] is True
        assert b0["pipeline_statuses"]["camera_connected"] is False
        assert b0["pipeline_statuses"]["stream_accessible"] is False
        assert b0["pipeline_statuses"]["feds_camera_selected"] is False
        assert b0["pipeline_statuses"]["inspector_assigned"] is False
        assert b0["pipeline_statuses"]["processing_events_received"] is False
        assert all(c["role_in_bus"] == "viewing_only" for c in b0["cameras"])
        assert len(b0["blockers"]) >= 4

        # 3. Assign Inspector strictly through hierarchy: Route -> Bus -> Camera A only
        db_session.add(InspectorRouteAssignment(user_id=inspector.id, route_id=route.id, status="allocated"))
        db_session.add(InspectorBusAssignment(user_id=inspector.id, bus_id=bus.id, status="allocated"))
        db_session.add(CameraAssignment(user_id=inspector.id, camera_id=cam_a.id, status="allocated"))
        db_session.commit()

        # 4. Select Cam A as the single FEDS processing camera (Cam B remains viewing_only)
        r_sel_a = client.put(
            f"/api/v1/admin/buses/{bus.id}/feds-selection",
            headers=_hdr(ad["access_token"]),
            json={"camera_id": cam_a.id, "reason": "Front door validation"},
        )
        assert r_sel_a.status_code == 200, r_sel_a.text

        r_cfg = client.get(f"/api/v1/admin/buses/{bus.id}/feds-processing-config", headers=_hdr(ad["access_token"]))
        assert r_cfg.status_code == 200
        assert secret_pw not in r_cfg.text
        cfg = r_cfg.json()["processing_config"]
        assert cfg["selected_camera_id"] == cam_a.id
        assert cfg["jetson_device_id"] == "E2E-JETSON-01"
        assert cfg["redacted_rtsp_url"] == "rtsp://192.168.88.10:554/stream1"
        assert cfg["has_credentials"] is True
        assert cfg["agent_push_status"] == "pending_seedjetson_agent_contract"

        # Switching to Cam B atomically enforces exactly one FEDS camera per bus
        r_sel_b = client.put(
            f"/api/v1/admin/buses/{bus.id}/feds-selection",
            headers=_hdr(ad["access_token"]),
            json={"camera_id": cam_b.id, "reason": "Switch test"},
        )
        assert r_sel_b.status_code == 200
        assert db_session.query(FedsCameraSelection).filter(FedsCameraSelection.bus_id == bus.id).count() == 1
        assert db_session.query(FedsCameraSelection).filter(FedsCameraSelection.bus_id == bus.id).first().camera_id == cam_b.id
        assert db_session.query(FedsCameraSelectionHistory).filter(FedsCameraSelectionHistory.bus_id == bus.id).count() == 2

        # 5. Inspector processing results: unassigned bus blocked (403); empty honestly before real events
        assert client.get(
            f"/api/v1/inspector/processing-results?bus_pk={other_bus.id}",
            headers=_hdr(usr["access_token"]),
        ).status_code == 403

        r_ov_empty = client.get("/api/v1/inspector/overview", headers=_hdr(usr["access_token"]))
        assert r_ov_empty.status_code == 200
        bus_ov = next(b for b in r_ov_empty.json()["assigned_buses"] if b["bus_id"] == "E2E-BUS-01")
        assert bus_ov["feds_processing_status"] == "awaiting_real_events"
        assert bus_ov["processing_events_count"] == 0

        # 6. Persist one real validation event for E2E-BUS-01 and one for unassigned OTHER-BUS-999
        ev_ok = PassengerValidation(
            message_id="e2e-msg-bus-01",
            bus_id="E2E-BUS-01",
            bus_ref_id=bus.id,
            username="rider1",
            passenger_name="Rider One",
            status_code="201",
            is_valid=True,
            validation_reason="Valid ticket",
            raw_payload="201001#Rider One#1#rider1",
        )
        ev_other = PassengerValidation(
            message_id="e2e-msg-other-999",
            bus_id="OTHER-BUS-999",
            bus_ref_id=other_bus.id,
            username="rider2",
            passenger_name="Rider Two",
            status_code="301",
            is_valid=False,
            validation_reason="Invalid",
            raw_payload="301001#Rider Two#1#rider2",
        )
        db_session.add_all([ev_ok, ev_other])
        db_session.commit()
        ev_ids = [ev_ok.id, ev_other.id]

        r_proc = client.get("/api/v1/inspector/processing-results", headers=_hdr(usr["access_token"]))
        assert r_proc.status_code == 200, r_proc.text
        body_proc = r_proc.json()
        assert body_proc["total"] == 1
        assert body_proc["results"][0]["bus_id"] == "E2E-BUS-01"
        assert "raw_payload" not in body_proc["results"][0]
        assert "OTHER-BUS-999" not in json.dumps(body_proc)

        # Admin readiness flips processing_events_received=True, STILL keeps e2e_verified=False without live stream/agent!
        r_final = client.get(f"/api/v1/admin/buses/{bus.id}/e2e-readiness", headers=_hdr(ad["access_token"]))
        assert r_final.status_code == 200
        bf = r_final.json()
        assert bf["pipeline_statuses"]["processing_events_received"] is True
        assert bf["processing_events"]["total_count"] == 1
        assert bf["e2e_verified"] is False
        assert bf["assigned_inspectors"][0]["username"] == "sasi_test"
        assert bf["assigned_inspectors"][0]["permitted_camera_ids"] == [cam_a.id]
    finally:
        if ev_ids:
            db_session.query(PassengerValidation).filter(PassengerValidation.id.in_(ev_ids)).delete(synchronize_session=False)
        db_session.query(FedsCameraSelection).filter(FedsCameraSelection.bus_id == bus.id).delete()
        db_session.query(FedsCameraSelectionHistory).filter(FedsCameraSelectionHistory.bus_id == bus.id).delete()
        db_session.query(AssignmentAuditLog).filter(AssignmentAuditLog.camera_id.in_([cam_a.id, cam_b.id])).delete(synchronize_session=False)
        db_session.query(CameraAssignment).filter(CameraAssignment.camera_id.in_([cam_a.id, cam_b.id])).delete(synchronize_session=False)
        db_session.query(CameraBusAssignment).filter(CameraBusAssignment.camera_id.in_([cam_a.id, cam_b.id])).delete(synchronize_session=False)
        db_session.query(InspectorBusAssignment).filter(InspectorBusAssignment.bus_id == bus.id).delete()
        db_session.query(InspectorRouteAssignment).filter(InspectorRouteAssignment.route_id == route.id).delete()
        db_session.query(Camera).filter(Camera.id.in_([cam_a.id, cam_b.id])).delete(synchronize_session=False)
        db_session.query(JetsonDevice).filter(JetsonDevice.id == jet.id).delete()
        db_session.query(ValidatorDevice).filter(ValidatorDevice.id == val.id).delete()
        db_session.query(Bus).filter(Bus.id.in_([bus.id, other_bus.id])).delete(synchronize_session=False)
        db_session.query(Route).filter(Route.id == route.id).delete()
        db_session.commit()
