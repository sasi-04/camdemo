"""
Phase 2B — Fleet Database Foundation verification suite.

Tests real PostgreSQL constraints, composite FKs, partial unique indexes,
deletion-safe snapshot history, lifecycle eligibility, bus readiness checks,
Alembic model discovery, and real upgrade/downgrade/re-upgrade on an isolated
temporary local PostgreSQL database (`camera_control_migration_test`).

Note: Uses clearly labeled throwaway test-only fixtures inside the isolated
test database — never inserts synthetic data into migrations or app databases.
"""

from datetime import datetime, timedelta, timezone
import os
import subprocess
import sys
from pathlib import Path

import psycopg
import pytest
from sqlalchemy import inspect
from sqlalchemy.exc import IntegrityError

from app.core.config import Settings
from app.db.database import Base
from app.models.bus import Bus, BusRouteAssignment
from app.models.camera import Camera
from app.models.camera_bus_assignment import CameraBusAssignment
from app.models.feds_camera_selection import (
    FedsCameraSelection,
    FedsCameraSelectionHistory,
)
from app.models.inspector_fleet_assignment import (
    InspectorBusAssignment,
    InspectorRouteAssignment,
)
from app.models.jetson_device import JetsonDevice
from app.models.passenger_validation import PassengerValidation
from app.models.route import Route
from app.models.user import User
from app.models.validator_device import ValidatorDevice
from app.services.fleet_validation import (
    check_bus_feds_readiness,
    is_camera_feds_eligible,
    normalize_mac_address,
)
from tests.conftest import PG_PASS, PG_USER


REPO_ROOT = Path(__file__).resolve().parent.parent
MIGRATION_TEST_DB = "camera_control_migration_test"


def _make_bus(db, bus_id: str, route: Route | None = None, reg: str | None = None, status: str = "configuring") -> Bus:
    bus = Bus(
        bus_id=bus_id,
        current_route_id=route.id if route else None,
        registration_number=reg,
        status=status,
    )
    db.add(bus)
    db.flush()
    return bus


def test_metadata_excludes_agencies_and_defaults_startup_ddl_off():
    table_names = set(Base.metadata.tables.keys())
    assert "agencies" not in table_names
    for expected in (
        "routes",
        "buses",
        "bus_route_assignments",
        "validator_devices",
        "jetson_devices",
        "camera_bus_assignments",
        "feds_camera_selections",
        "feds_camera_selection_history",
        "inspector_route_assignments",
        "inspector_bus_assignments",
        "user_camera_parameter_values",
    ):
        assert expected in table_names

    assert "agency_id" not in Base.metadata.tables["routes"].c
    assert "agency_id" not in Base.metadata.tables["buses"].c
    assert Settings.model_fields["RUN_STARTUP_DDL"].default is False


def test_route_master_constraints(db_session):
    r1 = Route(route_id="RT-TEST-1", route_name="Test Route One", status="active")
    db_session.add(r1)
    db_session.commit()

    # Duplicate unified Route ID / Agency ID rejected
    db_session.add(Route(route_id="RT-TEST-1", status="active"))
    with pytest.raises(IntegrityError):
        db_session.commit()
    db_session.rollback()

    # Blank route_id rejected
    db_session.add(Route(route_id="   ", status="active"))
    with pytest.raises(IntegrityError):
        db_session.commit()
    db_session.rollback()

    # Invalid status rejected
    db_session.add(Route(route_id="RT-TEST-2", status="unknown"))
    with pytest.raises(IntegrityError):
        db_session.commit()
    db_session.rollback()


def test_bus_and_route_history_constraints(db_session):
    r1 = Route(route_id="RT-A", status="active")
    r2 = Route(route_id="RT-B", status="active")
    db_session.add_all([r1, r2])
    db_session.flush()

    b1 = _make_bus(db_session, "001", route=r1, reg=None)
    b2 = _make_bus(db_session, "002", route=r2, reg=None)  # multiple NULL regs allowed
    db_session.commit()

    # Duplicate permanent bus_id rejected
    db_session.add(Bus(bus_id="001", status="configuring"))
    with pytest.raises(IntegrityError):
        db_session.commit()
    db_session.rollback()

    # Duplicate non-null registration_number rejected
    b1.registration_number = "TEST-PLATE-1"
    db_session.commit()
    b2.registration_number = "TEST-PLATE-1"
    with pytest.raises(IntegrityError):
        db_session.commit()
    db_session.rollback()

    # Single open route assignment history row per bus
    now = datetime.now(timezone.utc)
    db_session.add(
        BusRouteAssignment(
            bus_id=b1.id,
            route_id=r1.id,
            route_id_snapshot=r1.route_id,
            effective_from=now,
            effective_to=None,
        )
    )
    db_session.commit()

    db_session.add(
        BusRouteAssignment(
            bus_id=b1.id,
            route_id=r2.id,
            previous_route_id=r1.id,
            route_id_snapshot=r2.route_id,
            effective_from=now + timedelta(minutes=1),
            effective_to=None,
        )
    )
    with pytest.raises(IntegrityError):
        db_session.commit()
    db_session.rollback()

    # Invalid date range rejected
    db_session.add(
        BusRouteAssignment(
            bus_id=b2.id,
            route_id=r2.id,
            effective_from=now,
            effective_to=now - timedelta(seconds=1),
        )
    )
    with pytest.raises(IntegrityError):
        db_session.commit()
    db_session.rollback()


def test_validator_and_jetson_ownership_and_composite_fk(db_session):
    assert normalize_mac_address("AA-BB-CC-DD-EE-01") == "aa:bb:cc:dd:ee:01"
    assert normalize_mac_address("aabb.ccdd.ee02") == "aa:bb:cc:dd:ee:02"
    with pytest.raises(ValueError):
        normalize_mac_address("not-a-mac")

    b1 = _make_bus(db_session, "BUS-T1")
    b2 = _make_bus(db_session, "BUS-T2")
    db_session.commit()

    # Non-canonical MAC rejected by PostgreSQL CHECK constraint
    db_session.add(ValidatorDevice(mac_address="AA:BB:CC:DD:EE:FF", bus_id=b1.id))
    with pytest.raises(IntegrityError):
        db_session.commit()
    db_session.rollback()

    v1 = ValidatorDevice(mac_address="aa:bb:cc:dd:ee:01", bus_id=b1.id, is_active=True)
    v1_old = ValidatorDevice(mac_address="aa:bb:cc:dd:ee:09", bus_id=b1.id, is_active=False, status="decommissioned")
    v2 = ValidatorDevice(mac_address="aa:bb:cc:dd:ee:02", bus_id=b2.id, is_active=True)
    db_session.add_all([v1, v1_old, v2])
    db_session.commit()

    # Second active validator on same bus rejected
    db_session.add(ValidatorDevice(mac_address="aa:bb:cc:dd:ee:03", bus_id=b1.id, is_active=True))
    with pytest.raises(IntegrityError):
        db_session.commit()
    db_session.rollback()

    # Cross-bus pairing (Jetson on Bus 1 -> Validator on Bus 2) rejected by composite FK
    db_session.add(JetsonDevice(jetson_device_id="JET-CROSS", bus_id=b1.id, validator_device_id=v2.id, is_active=True))
    with pytest.raises(IntegrityError):
        db_session.commit()
    db_session.rollback()

    # Unpaired active Jetson allowed (MATCH SIMPLE with validator_device_id NULL)
    j1 = JetsonDevice(jetson_device_id="JET-T1", bus_id=b1.id, validator_device_id=v1.id, is_active=True)
    j2 = JetsonDevice(jetson_device_id="JET-T2", bus_id=b2.id, validator_device_id=None, is_active=True)
    db_session.add_all([j1, j2])
    db_session.commit()

    # Second active Jetson on same bus rejected
    db_session.add(JetsonDevice(jetson_device_id="JET-DUP", bus_id=b1.id, is_active=True))
    with pytest.raises(IntegrityError):
        db_session.commit()
    db_session.rollback()

    # Deleting validator referenced by Jetson blocked by ON DELETE RESTRICT
    db_session.delete(v1)
    with pytest.raises(IntegrityError):
        db_session.commit()
    db_session.rollback()


def test_camera_bus_mapping_feds_selection_and_deletion_safe_history(db_session):
    b1 = _make_bus(db_session, "BUS-S1")
    b2 = _make_bus(db_session, "BUS-S2")

    # Existing unmapped camera stays NULL
    unmapped = db_session.query(Camera).filter(Camera.camera_name == "CAM 1").first()
    assert unmapped.bus_id is None

    c1a = Camera(camera_name="T-BUS1-A", bus_id=b1.id, device_identifier="dev-t1-a", is_active=True, lifecycle_status="ACTIVE")
    c1b = Camera(camera_name="T-BUS1-B", bus_id=b1.id, device_identifier="dev-t1-b", is_active=True, lifecycle_status="VERIFIED")
    c2a = Camera(camera_name="T-BUS2-A", bus_id=b2.id, device_identifier="dev-t2-a", is_active=True, lifecycle_status="ASSIGNED")
    db_session.add_all([c1a, c1b, c2a])
    db_session.commit()

    # Cannot select Bus 2's camera for Bus 1
    db_session.add(FedsCameraSelection(bus_id=b1.id, camera_id=c2a.id))
    with pytest.raises(IntegrityError):
        db_session.commit()
    db_session.rollback()

    # Valid selections on Bus 1 and Bus 2
    sel1 = FedsCameraSelection(bus_id=b1.id, camera_id=c1a.id, reason="initial")
    db_session.add(sel1)
    db_session.add(
        FedsCameraSelectionHistory(
            bus_id=b1.id,
            selected_camera_id=c1a.id,
            selected_camera_id_snapshot=c1a.id,
            selected_camera_name_snapshot=c1a.camera_name,
            selected_device_id_snapshot=c1a.device_identifier,
        )
    )
    db_session.add(
        CameraBusAssignment(
            camera_id=c1a.id,
            camera_id_snapshot=c1a.id,
            camera_name_snapshot=c1a.camera_name,
            device_identifier_snapshot=c1a.device_identifier,
            bus_id=b1.id,
        )
    )
    db_session.commit()

    # Cannot delete or move actively selected camera
    db_session.delete(c1a)
    with pytest.raises(IntegrityError):
        db_session.commit()
    db_session.rollback()

    c1a = db_session.query(Camera).filter(Camera.id == c1a.id).first()
    c1a.bus_id = b2.id
    with pytest.raises(IntegrityError):
        db_session.commit()
    db_session.rollback()

    # Cannot select same camera for a second bus
    db_session.add(FedsCameraSelection(bus_id=b2.id, camera_id=c1a.id))
    with pytest.raises(IntegrityError):
        db_session.commit()
    db_session.rollback()

    # After swapping selection to c1b and deleting c1a, immutable snapshots survive
    c1a_id = c1a.id
    hist_old = db_session.query(FedsCameraSelectionHistory).filter(FedsCameraSelectionHistory.bus_id == b1.id).first()
    hist_old.effective_to = datetime.now(timezone.utc)
    sel_row = db_session.query(FedsCameraSelection).filter(FedsCameraSelection.bus_id == b1.id).first()
    sel_row.camera_id = c1b.id
    db_session.add(
        FedsCameraSelectionHistory(
            bus_id=b1.id,
            selected_camera_id=c1b.id,
            selected_camera_id_snapshot=c1b.id,
            selected_camera_name_snapshot=c1b.camera_name,
            selected_device_id_snapshot=c1b.device_identifier,
            previous_camera_id=c1a.id,
            previous_camera_id_snapshot=c1a.id,
            previous_camera_name_snapshot=c1a.camera_name,
        )
    )
    db_session.commit()

    db_session.delete(db_session.query(Camera).filter(Camera.id == c1a_id).first())
    db_session.commit()

    db_session.expire_all()
    hist_rows = (
        db_session.query(FedsCameraSelectionHistory)
        .filter(FedsCameraSelectionHistory.bus_id == b1.id)
        .order_by(FedsCameraSelectionHistory.id)
        .all()
    )
    assert len(hist_rows) == 2
    assert hist_rows[0].selected_camera_id is None
    assert hist_rows[0].selected_camera_id_snapshot == c1a_id
    assert hist_rows[0].selected_camera_name_snapshot == "T-BUS1-A"
    assert hist_rows[0].selected_device_id_snapshot == "dev-t1-a"
    assert hist_rows[1].previous_camera_id is None
    assert hist_rows[1].previous_camera_id_snapshot == c1a_id
    assert hist_rows[1].previous_camera_name_snapshot == "T-BUS1-A"

    cam_hist = db_session.query(CameraBusAssignment).first()
    assert cam_hist.camera_id is None
    assert cam_hist.camera_id_snapshot == c1a_id
    assert cam_hist.camera_name_snapshot == "T-BUS1-A"


def test_camera_lifecycle_eligibility_and_bus_readiness(db_session):
    for eligible in ("VERIFIED", "ACTIVE", "ASSIGNED"):
        assert is_camera_feds_eligible(Camera(camera_name="x", is_active=True, lifecycle_status=eligible)) is True
    for ineligible in (
        "DRAFT",
        "CONNECTING",
        "ONLINE_PENDING_VERIFICATION",
        "OFFLINE",
        "CONNECTION_ERROR",
        "DEACTIVATED",
        "REVOKED",
    ):
        assert is_camera_feds_eligible(Camera(camera_name="x", is_active=True, lifecycle_status=ineligible)) is False
    assert is_camera_feds_eligible(Camera(camera_name="x", is_active=False, lifecycle_status="ACTIVE")) is False

    # Configuring bus with incomplete setup is valid in DB but fails readiness check
    route = Route(route_id="RT-READY", status="active")
    db_session.add(route)
    db_session.flush()
    bus = _make_bus(db_session, "BUS-RDY", route=None, status="configuring")
    db_session.commit()

    res = check_bus_feds_readiness(db_session, bus.id)
    assert res["ready"] is False
    assert set(res["missing"]) == {
        "active_route_assignment",
        "single_active_validator",
        "single_active_jetson",
        "at_least_one_active_camera",
        "single_feds_selected_camera",
    }

    bus.current_route_id = route.id
    val = ValidatorDevice(mac_address="aa:bb:cc:dd:ee:10", bus_id=bus.id, is_active=True)
    db_session.add(val)
    db_session.flush()
    db_session.add(JetsonDevice(jetson_device_id="JET-RDY", bus_id=bus.id, validator_device_id=val.id, is_active=True))
    cam = Camera(camera_name="RDY-CAM", bus_id=bus.id, is_active=True, lifecycle_status="ACTIVE")
    db_session.add(cam)
    db_session.flush()
    db_session.add(FedsCameraSelection(bus_id=bus.id, camera_id=cam.id))
    db_session.commit()

    assert check_bus_feds_readiness(db_session, bus.id) == {"ready": True, "missing": []}

    # Making the selected camera OFFLINE fails eligibility readiness check
    cam.lifecycle_status = "OFFLINE"
    db_session.commit()
    res_offline = check_bus_feds_readiness(db_session, bus.id)
    assert res_offline["ready"] is False
    assert "eligible_feds_selected_camera" in res_offline["missing"]


def test_inspector_scoping_and_passenger_validation_compatibility(db_session):
    inspector = db_session.query(User).filter(User.username == "sasi_test").first()
    route = Route(route_id="RT-INSP", status="active")
    db_session.add(route)
    db_session.flush()
    bus = _make_bus(db_session, "001", route=route)

    db_session.add(InspectorRouteAssignment(user_id=inspector.id, route_id=route.id, status="allocated"))
    db_session.add(InspectorBusAssignment(user_id=inspector.id, bus_id=bus.id, status="allocated"))
    db_session.commit()

    # Duplicate route grant rejected
    db_session.add(InspectorRouteAssignment(user_id=inspector.id, route_id=route.id, status="blocked"))
    with pytest.raises(IntegrityError):
        db_session.commit()
    db_session.rollback()

    # Existing raw bus_id values including '000' work without bus_ref_id
    pv_legacy = PassengerValidation(
        message_id="msg-legacy-000",
        bus_id="000",
        username="sasi_test",
        passenger_name="Legacy Test",
        status_code="301",
        is_valid=False,
        validation_reason="Rejected prefix",
        raw_payload="301000#Legacy Test#sasi_test",
        bus_ref_id=None,
    )
    pv_linked = PassengerValidation(
        message_id="msg-linked-001",
        bus_id="001",
        username="sasi_test",
        passenger_name="Linked Test",
        status_code="201",
        is_valid=True,
        validation_reason="Ticket verified successfully",
        raw_payload="201001#Linked Test#1#sasi_test",
        bus_ref_id=bus.id,
    )
    db_session.add_all([pv_legacy, pv_linked])
    db_session.commit()

    assert pv_legacy.bus_id == "000" and pv_legacy.bus_ref_id is None
    assert pv_linked.bus_id == "001" and pv_linked.bus_ref_id == bus.id


def test_alembic_upgrade_downgrade_reupgrade_isolated_postgres():
    """
    Verify real Alembic migrations 0010 -> 0013 -> 0009 -> 0013 on a temporary local DB.

    Note: Pre-existing `0005_test_camera_tables.py` lacks an `sa.inspect` guard against
    `0001_initial_schema.py`'s dynamic `Base.metadata.create_all()`, so blank-DB
    `<base> -> head` fails at `0005` (untouched to preserve 0001–0009). This test
    establishes a `0009` database (mirroring an existing deployment), tests real
    `upgrade head`, `downgrade 0009`, second `upgrade head`, and idempotent re-run
    of `0010–0013` when tables already exist.
    """
    url = f"postgresql+psycopg://{PG_USER}:{PG_PASS}@localhost:5433/{MIGRATION_TEST_DB}"
    env = dict(os.environ)
    env["DATABASE_URL"] = url
    env["RUN_STARTUP_DDL"] = "false"

    def _admin_conn():
        return psycopg.connect(
            host="localhost",
            port=5433,
            user=PG_USER,
            password=PG_PASS,
            dbname="postgres",
            autocommit=True,
        )

    with _admin_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(f'DROP DATABASE IF EXISTS "{MIGRATION_TEST_DB}"')
            cur.execute(f'CREATE DATABASE "{MIGRATION_TEST_DB}"')

    try:
        def _run_alembic(*args: str) -> subprocess.CompletedProcess:
            return subprocess.run(
                [sys.executable, "-m", "alembic", *args],
                cwd=str(REPO_ROOT),
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )

        heads = _run_alembic("heads")
        assert heads.returncode == 0, heads.stderr
        assert "0014_inspector_invitations (head)" in heads.stdout

        from sqlalchemy import create_engine

        mig_engine = create_engine(url, pool_pre_ping=True)
        try:
            # 1. Simulate existing DB stamped at head, then downgrade cleanly to 0009 baseline
            Base.metadata.create_all(bind=mig_engine)
            stamp_head = _run_alembic("stamp", "head")
            assert stamp_head.returncode == 0, stamp_head.stderr

            # Verify idempotency guard: re-running 0010–0013 when tables already exist succeeds
            stamp_0009 = _run_alembic("stamp", "0009_user_can_create_inspectors")
            assert stamp_0009.returncode == 0, stamp_0009.stderr
            up_idem = _run_alembic("upgrade", "head")
            assert up_idem.returncode == 0, up_idem.stderr

            # 2. Downgrade 0013 -> 0009 cleanly
            down = _run_alembic("downgrade", "0009_user_can_create_inspectors")
            assert down.returncode == 0, down.stderr
            tables_after_down = set(inspect(mig_engine).get_table_names())
            for tbl in (
                "routes",
                "buses",
                "bus_route_assignments",
                "validator_devices",
                "jetson_devices",
                "camera_bus_assignments",
                "feds_camera_selections",
                "feds_camera_selection_history",
                "inspector_route_assignments",
                "inspector_bus_assignments",
                "inspector_invitations",
            ):
                assert tbl not in tables_after_down, f"Table {tbl} not dropped on downgrade"
            assert "cameras" in tables_after_down
            assert "passenger_validations" in tables_after_down
            assert "bus_id" not in {c["name"] for c in inspect(mig_engine).get_columns("cameras")}
            assert "bus_ref_id" not in {c["name"] for c in inspect(mig_engine).get_columns("passenger_validations")}

            # 3. Real upgrade 0009 -> 0010 -> 0011 -> 0012 -> 0013 via Alembic DDL
            up_real = _run_alembic("upgrade", "head")
            assert up_real.returncode == 0, up_real.stderr

            tables_after_up = set(inspect(mig_engine).get_table_names())
            assert "agencies" not in tables_after_up
            for tbl in (
                "routes",
                "buses",
                "bus_route_assignments",
                "validator_devices",
                "jetson_devices",
                "camera_bus_assignments",
                "feds_camera_selections",
                "feds_camera_selection_history",
                "inspector_route_assignments",
                "inspector_bus_assignments",
                "user_camera_parameter_values",
            ):
                assert tbl in tables_after_up, f"Missing table {tbl}"

            cam_cols = {c["name"] for c in inspect(mig_engine).get_columns("cameras")}
            pv_cols = {c["name"] for c in inspect(mig_engine).get_columns("passenger_validations")}
            assert "bus_id" in cam_cols
            assert "bus_ref_id" in pv_cols
            assert "bus_id" in pv_cols

            # Confirm portable ON DELETE RESTRICT on composite Jetson -> Validator FK
            jetson_fks = [
                fk for fk in inspect(mig_engine).get_foreign_keys("jetson_devices")
                if fk["name"] == "fk_jetson_validator_same_bus"
            ]
            assert len(jetson_fks) == 1
            assert jetson_fks[0]["options"].get("ondelete") == "RESTRICT"
        finally:
            mig_engine.dispose()
    finally:
        with _admin_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
                    "WHERE datname = %s AND pid <> pg_backend_pid()",
                    (MIGRATION_TEST_DB,),
                )
                cur.execute(f'DROP DATABASE IF EXISTS "{MIGRATION_TEST_DB}"')
