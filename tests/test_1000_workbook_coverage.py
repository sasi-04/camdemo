from __future__ import annotations

import json
import zipfile
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import jwt
import pytest
from redis.exceptions import ConnectionError as RedisConnectionError
from sqlalchemy import inspect
from sqlalchemy.exc import IntegrityError, OperationalError

from app.core.config import settings
from app.core.security import create_access_token
from app.models.camera import Camera
from app.models.passenger_validation import PassengerValidation
from app.models.user import User
from app.services import (
    alert_service,
    event_bus,
    message_worker,
    monitoring_service,
    mqtt_client,
    passenger_processor,
    redis_queue,
)
from tests.test_redis_pipeline import FakeRedisStreamClient, _RedisBackingStore

ROOT_DIR = Path(__file__).resolve().parent.parent
WORKBOOK_PATH = Path(r"c:\Users\DELL\Downloads\Camera_Control_1000_Comprehensive_Test_Cases.xlsx")


def _fake_factory(store: _RedisBackingStore):
    return lambda *a, **kw: FakeRedisStreamClient(store)


def _seed_users_and_tokens(client, db_session):
    from app.api.auth import password_hash

    sa = User(
        username="wb_superadmin",
        password_hash=password_hash.hash("SuperPass!123"),
        full_name="Workbook Super Admin",
        phone_number="9800000001",
        age=35,
        role="super_admin",
        is_active=True,
    )
    adm = User(
        username="wb_admin",
        password_hash=password_hash.hash("AdminPass!123"),
        full_name="Workbook Admin",
        phone_number="9800000002",
        age=32,
        role="admin",
        is_active=True,
    )
    usr = User(
        username="wb_user01",
        password_hash=password_hash.hash("UserPass!123"),
        full_name="Arun Kumar",
        phone_number="9800000003",
        age=28,
        role="user",
        is_active=True,
    )
    ta_usr = User(
        username="wb_user_ta",
        password_hash=password_hash.hash("UserPass!123"),
        full_name="அருண் குமார்",
        phone_number="9800000004",
        age=29,
        role="user",
        is_active=True,
    )
    disabled_usr = User(
        username="wb_disabled",
        password_hash=password_hash.hash("UserPass!123"),
        full_name="Disabled Passenger",
        phone_number="9800000005",
        age=30,
        role="user",
        is_active=False,
    )
    db_session.add_all([sa, adm, usr, ta_usr, disabled_usr])
    db_session.commit()
    for obj in (sa, adm, usr, ta_usr, disabled_usr):
        db_session.refresh(obj)

    return {
        "sa": {"user": sa, "tokens": {"access_token": create_access_token(sa.id)}},
        "admin": {"user": adm, "tokens": {"access_token": create_access_token(adm.id)}},
        "user": {"user": usr, "tokens": {"access_token": create_access_token(usr.id)}},
        "ta_user": {"user": ta_usr, "tokens": {"access_token": create_access_token(ta_usr.id)}},
        "disabled": {"user": disabled_usr},
    }


def _auth_header(tokens: dict) -> dict[str, str]:
    return {"Authorization": f"Bearer {tokens['access_token']}"}


def test_wb_01_api_rest_contracts_tracing_sorting_pagination(client, db_session):
    """Covers API & REST + Observability (TC-0001..TC-0040, TC-0761..TC-0810)."""
    seeded = _seed_users_and_tokens(client, db_session)
    adm_hdr = _auth_header(seeded["admin"]["tokens"])

    # Root, OpenAPI, Docs, Health & X-Request-ID correlation tracing
    r_home = client.get("/", headers={"X-Request-ID": "trace-wb-001"})
    assert r_home.status_code == 200
    assert r_home.headers.get("X-Request-ID") == "trace-wb-001"

    r_auto_trace = client.get("/")
    assert r_auto_trace.status_code == 200
    assert len(r_auto_trace.headers.get("X-Request-ID", "")) >= 16

    expected_docs_status = 200 if settings.ENABLE_API_DOCS else 404
    assert client.get("/openapi.json").status_code == expected_docs_status
    assert client.get("/docs").status_code == expected_docs_status
    assert client.delete("/health").status_code == 405

    store = _RedisBackingStore()
    with patch("app.services.redis_queue.get_redis_client", side_effect=_fake_factory(store)):
        r_health = client.get("/health")
        assert r_health.status_code == 200
        hdata = r_health.json()
        assert hdata["database"] == "connected"
        assert hdata["redis"] == "connected"

    # Simulated database failure in /health
    from app.dependencies import get_db

    def _broken_db():
        class _Broken:
            def execute(self, *a, **kw):
                raise OperationalError("SELECT 1", {}, Exception("db down"))

            def close(self):
                pass

        yield _Broken()

    client.app.dependency_overrides[get_db] = _broken_db
    try:
        with patch("app.services.redis_queue.get_redis_client", side_effect=_fake_factory(store)):
            r_bad_health = client.get("/health")
            assert r_bad_health.status_code == 200
            assert r_bad_health.json()["status"] == "unhealthy"
            assert r_bad_health.json()["database"] == "disconnected"
    finally:
        client.app.dependency_overrides.pop(get_db, None)

    # Seed passenger validation rows for sorting/pagination/filtering/reconciliation
    base_time = datetime(2026, 12, 18, 10, 0, tzinfo=timezone.utc)
    db_session.add_all([
        PassengerValidation(
            message_id="wb-pv-1",
            bus_id="002",
            username="wb_user01",
            passenger_name="Arun Kumar",
            status_code="201",
            is_valid=True,
            validation_reason="ok",
            raw_payload="201002#Arun Kumar#wb_user01",
            received_at=base_time,
        ),
        PassengerValidation(
            message_id="wb-pv-2",
            bus_id="001",
            username="wb_user_ta",
            passenger_name="அருண் குமார்",
            status_code="201",
            is_valid=True,
            validation_reason="ok",
            raw_payload="201001#அருண் குமார்#wb_user_ta",
            received_at=base_time + timedelta(minutes=1),
        ),
    ])
    db_session.commit()

    # Backward-compatible flat list
    flat = client.get("/api/v1/passenger/validations", headers=adm_hdr)
    assert flat.status_code == 200
    assert isinstance(flat.json(), list)
    assert len(flat.json()) == 2

    # Paged sorting asc & desc + search + bus_id + invalid sort rejection
    paged_asc = client.get(
        "/api/v1/passenger/validations/paged?sort_by=bus_id&sort_dir=asc&page=1&limit=1",
        headers=adm_hdr,
    )
    assert paged_asc.status_code == 200
    assert paged_asc.json()["total"] == 2
    assert paged_asc.json()["items"][0]["bus_id"] == "001"

    paged_sqli = client.get(
        "/api/v1/passenger/validations/paged?search=' OR '1'='1",
        headers=adm_hdr,
    )
    assert paged_sqli.status_code == 200
    assert paged_sqli.json()["total"] == 0

    invalid_sort = client.get("/api/v1/passenger/validations/paged?sort_by=DROP_TABLE", headers=adm_hdr)
    assert invalid_sort.status_code == 422


def test_wb_02_auth_rbac_jwt_and_security(client, db_session):
    """Covers Authentication & Authorization + Security & Privacy."""
    seeded = _seed_users_and_tokens(client, db_session)

    # Valid login + refresh token rotation & logout revocation
    login_ok = client.post("/api/v1/auth/login", json={"username": "wb_user01", "password": "UserPass!123"})
    assert login_ok.status_code == 200, login_ok.text
    refresh_tok = login_ok.json()["refresh_token"]
    ref_ok = client.post("/api/v1/auth/refresh", json={"refresh_token": refresh_tok})
    assert ref_ok.status_code == 200
    rotated_refresh = ref_ok.json()["refresh_token"]
    # Old refresh token was rotated out -> rejected
    assert client.post("/api/v1/auth/refresh", json={"refresh_token": refresh_tok}).status_code in (401, 403)
    # Logout revokes active refresh token (requires Bearer access token)
    new_access_hdr = {"Authorization": f"Bearer {ref_ok.json()['access_token']}"}
    assert client.post("/api/v1/auth/logout", headers=new_access_hdr).status_code == 200
    assert client.post("/api/v1/auth/refresh", json={"refresh_token": rotated_refresh}).status_code in (401, 403)

    # Missing required fields (caught by Pydantic before limiter or 422)
    assert client.post("/api/v1/auth/login", json={"username": "wb_user01"}).status_code == 422
    # Disabled account (2nd login call), invalid password (3rd), unknown user (4th)
    assert client.post("/api/v1/auth/login", json={"username": "wb_disabled", "password": "UserPass!123"}).status_code == 403
    assert client.post("/api/v1/auth/login", json={"username": "wb_user01", "password": "wrong"}).status_code == 401
    assert client.post("/api/v1/auth/login", json={"username": "no_such_user", "password": "wrong"}).status_code == 401
    # Repeated failures for the same user trigger per-user 429 rate limiting (>5/min)
    statuses = [
        client.post("/api/v1/auth/login", json={"username": "wb_user01", "password": "wrong"}).status_code
        for _ in range(settings.RATE_LIMIT_LOGIN_USER_PER_MIN)
    ]
    assert 429 in statuses, f"Expected 429 rate limit for wb_user01, got {statuses}"

    # Public self-registration is disabled (403); even with role=super_admin it cannot create accounts
    reg_resp = client.post(
        "/api/v1/auth/register",
        json={
            "username": "wb_escalate",
            "password": "StrongPass!123",
            "full_name": "Attempt Escalate",
            "phone_number": "9800000099",
            "age": 25,
            "role": "super_admin",
        },
    )
    assert reg_resp.status_code == 403, reg_resp.text

    # Tampered & expired JWT rejected
    bad_sig = seeded["sa"]["tokens"]["access_token"][:-4] + "xxxx"
    assert client.get("/users", headers={"Authorization": f"Bearer {bad_sig}"}).status_code == 401

    expired_token = jwt.encode(
        {
            "sub": str(seeded["sa"]["user"].id),
            "type": "access",
            "jti": "expired-jti",
            "iat": datetime.now(timezone.utc) - timedelta(hours=2),
            "exp": datetime.now(timezone.utc) - timedelta(hours=1),
        },
        settings.JWT_SECRET,
        algorithm="HS256",
    )
    assert client.get("/users", headers={"Authorization": f"Bearer {expired_token}"}).status_code == 401

    # RBAC boundaries: Viewer ('user') cannot access admin/queue/monitoring/reports/super-admin
    usr_hdr = _auth_header(seeded["user"]["tokens"])
    for path in (
        "/users",
        "/api/v1/passenger/validations",
        "/api/v1/passenger/validations/paged",
        "/api/v1/queue/status",
        "/api/v1/queue/messages",
        "/api/v1/queue/dlq",
        "/api/v1/queue/audit",
        "/api/v1/monitoring/system",
        "/api/v1/monitoring/alerts",
        "/api/v1/monitoring/thresholds",
        "/api/v1/super-admin/parameters",
    ):
        assert client.get(path, headers=usr_hdr).status_code == 403, f"Expected 403 on {path}"
    assert client.post("/api/v1/super-admin/cameras", headers=usr_hdr, json={"camera_name": "CAM X"}).status_code == 403

    # Admin has operational camera creation (201) but cannot revoke cameras, edit global params, or change SA thresholds (403)
    adm_hdr = _auth_header(seeded["admin"]["tokens"])
    cam_resp = client.post("/api/v1/super-admin/cameras", headers=adm_hdr, json={"camera_name": "CAM X"})
    assert cam_resp.status_code == 201
    cam_x_id = cam_resp.json()["camera"]["id"]
    assert client.patch(
        f"/api/v1/super-admin/cameras/{cam_x_id}/lifecycle",
        headers=adm_hdr,
        json={"lifecycle_status": "REVOKED"},
    ).status_code == 403
    assert client.delete(f"/api/v1/super-admin/cameras/{cam_x_id}", headers=adm_hdr).status_code == 403
    assert client.put(
        "/api/v1/monitoring/thresholds",
        headers=adm_hdr,
        json={"warning": 100, "critical": 500},
    ).status_code == 403


def test_wb_03_camera_management_and_migration_0004_fields(client, db_session):
    """Covers Camera Management & Status + migration 0004 schema + IDOR."""
    seeded = _seed_users_and_tokens(client, db_session)
    sa_hdr = _auth_header(seeded["sa"]["tokens"])
    usr_hdr = _auth_header(seeded["user"]["tokens"])

    # Alembic 0004 columns exist on cameras table
    cols = {c["name"] for c in inspect(db_session.bind).get_columns("cameras")}
    assert {"last_heartbeat_at", "last_message_at", "last_error"}.issubset(cols)

    # Unique index on passenger_validations.message_id
    pv_indexes = {idx["name"]: idx for idx in inspect(db_session.bind).get_indexes("passenger_validations")}
    assert "ix_passenger_validations_message_id" in pv_indexes
    assert pv_indexes["ix_passenger_validations_message_id"]["unique"] in (True, 1)

    store = _RedisBackingStore()
    with patch("app.services.redis_queue.get_redis_client", side_effect=_fake_factory(store)):
        c_ok = client.post(
            "/api/v1/super-admin/cameras",
            headers=sa_hdr,
            json={"camera_name": "WB-CAM-01", "ip_address": "10.0.0.10", "is_active": True, "is_online": True},
        )
        assert c_ok.status_code in (200, 201), c_ok.text
        cam_id = c_ok.json()["camera"]["id"]

        # Duplicate camera name rejected with 409
        c_dup = client.post(
            "/api/v1/super-admin/cameras",
            headers=sa_hdr,
            json={"camera_name": "wb-cam-01"},
        )
        assert c_dup.status_code == 409

        # Invalid short camera name rejected with 422
        assert client.patch(f"/api/v1/super-admin/cameras/{cam_id}", headers=sa_hdr, json={"camera_name": "x"}).status_code == 422

        # Online/offline + deactivate/reactivate
        assert client.patch(f"/api/v1/super-admin/cameras/{cam_id}/status", headers=sa_hdr, json={"is_online": False}).status_code == 200
        assert client.patch(f"/api/v1/super-admin/cameras/{cam_id}/deactivate", headers=sa_hdr).status_code == 200
        assert client.patch(f"/api/v1/super-admin/cameras/{cam_id}/activate", headers=sa_hdr).status_code == 200

    # IDOR: user cannot read parameters of an unassigned camera
    r_idor = client.get(f"/api/v1/camera/{cam_id}/parameters", headers=usr_hdr)
    assert r_idor.status_code in (403, 404)


def test_wb_04_passenger_validation_unicode_formats_and_db_constraints(client, db_session):
    """Covers Passenger Validation + PostgreSQL Data Integrity + Accessibility Unicode."""
    _seed_users_and_tokens(client, db_session)
    store = _RedisBackingStore()

    with patch("app.services.redis_queue.get_redis_client", side_effect=_fake_factory(store)):
        # Valid status 201 + Tamil/Unicode passenger name
        res_ta = passenger_processor.process_queued_passenger_message(
            db_session,
            raw_payload="201001#அருண் குமார்#wb_user_ta",
            message_id="wb-unicode-1",
            topic="bus/001/passenger/validation",
        )
        assert res_ta.outcome == "stored"

        # Case-insensitive full_name match
        res_ci = passenger_processor.process_queued_passenger_message(
            db_session,
            raw_payload="201001#arun kumar#wb_user01",
            message_id="wb-ci-1",
            topic="bus/001/passenger/validation",
        )
        assert res_ci.outcome == "stored"

        # Rejections: 301, 999, unknown username, missing delimiter, extra/bad count, empty user, header != 6, non-UTF-8
        reject_cases = [
            ("301001#Arun Kumar#wb_user01", "utf-8", "rejected"),
            ("999001#Arun Kumar#wb_user01", "utf-8", "rejected"),
            ("201001#Arun Kumar#unknown_user", "utf-8", "rejected"),
            ("201001#Wrong Name#wb_user01", "utf-8", "stored"),
            ("201001-Arun Kumar-wb_user01", "utf-8", "invalid_format"),
            ("201001#Arun#Kumar#wb_user01", "utf-8", "invalid_format"),
            ("201001#Arun Kumar#", "utf-8", "invalid_format"),
            ("201001#   #wb_user01", "utf-8", "invalid_format"),
            ("2010#Arun Kumar#wb_user01", "utf-8", "invalid_format"),
            ("2010011#Arun Kumar#wb_user01", "utf-8", "invalid_format"),
            ("", "utf-8", "invalid_format"),
            ("201001#" + ("A" * 200) + "#wb_user01", "utf-8", "invalid_format"),
            ("AAAA", "base64", "invalid_format"),
        ]
        for idx, (payload, enc, expected) in enumerate(reject_cases):
            r = passenger_processor.process_queued_passenger_message(
                db_session,
                raw_payload=payload,
                message_id=f"wb-rej-{idx}",
                payload_encoding=enc,
            )
            assert r.outcome == expected, f"Case {payload} returned {r}"

        # DB level unique constraint directly enforces no duplicate message_id
        dup = PassengerValidation(
            message_id="wb-unicode-1",
            bus_id="001",
            username="wb_user_ta",
            passenger_name="அருண் குமார்",
            status_code="201",
            is_valid=True,
            validation_reason="dup",
            raw_payload="201001#அருண் குமார்#wb_user_ta",
        )
        db_session.add(dup)
        with pytest.raises(IntegrityError):
            db_session.commit()
        db_session.rollback()

        # 3 valid rows (Tamil, case-insensitive, different name) + 3 rejected rows (301, 999, unknown user)
        assert db_session.query(PassengerValidation).count() == 6
        assert db_session.query(PassengerValidation).filter(PassengerValidation.is_valid.is_(True)).count() == 3
        assert db_session.query(PassengerValidation).filter(PassengerValidation.is_valid.is_(False)).count() == 3


def test_wb_05_mqtt_redis_worker_retry_dlq_xautoclaim(client, db_session):
    """Covers MQTT & EMQX + Redis Streams & Queue + Worker Processing deep edge cases."""
    _seed_users_and_tokens(client, db_session)
    store = _RedisBackingStore()

    with patch("app.services.redis_queue.get_redis_client", side_effect=_fake_factory(store)):
        # 1. Unexpected topic ignored safely
        mqtt_client.on_message(None, None, SimpleNamespace(topic="other/topic", qos=1, retain=False, payload=b"201001#Arun Kumar#wb_user01"))
        assert len(store.streams.get(settings.REDIS_STREAM_NAME, [])) == 0

        # 2. Oversized payload rejected cleanly without enqueue
        mqtt_client.on_message(
            None,
            None,
            SimpleNamespace(topic="bus/001/passenger/validation", qos=1, retain=False, payload=b"X" * (settings.MQTT_MAX_PAYLOAD_BYTES + 1)),
        )
        assert len(store.streams.get(settings.REDIS_STREAM_NAME, [])) == 0

        # 3. Topic without camera_id must NOT invent camera_id
        mqtt_client.on_message(
            None,
            None,
            SimpleNamespace(topic="bus/009/passenger/validation", qos=0, retain=False, payload=b"201009#Arun Kumar#wb_user01"),
        )
        entry = store.streams[settings.REDIS_STREAM_NAME][0]
        assert entry.fields["bus_id"] == "009"
        assert entry.fields["qos"] == "0"
        assert not entry.fields.get("camera_id")

        # 4. Simulate consumer crash -> XAUTOCLAIM idle pending recovery
        c_client = FakeRedisStreamClient(store)
        redis_queue.ensure_consumer_group(client=c_client)
        claimed_msgs = redis_queue.read_new_messages("worker-crashed", client=c_client)
        assert len(claimed_msgs) == 1
        entry_id, _ = claimed_msgs[0]
        # Advance clock past REDIS_PENDING_IDLE_MS
        store.now_ms += settings.REDIS_PENDING_IDLE_MS + 5000
        recovered = redis_queue.claim_stale_pending_messages("worker-recovery", client=c_client)
        assert any(eid == entry_id for eid, _ in recovered)

        # 5. Exponential backoff bounds check via record_retry_failure
        delays = [
            redis_queue.record_retry_failure("wb-backoff-msg", "Temporary DB timeout", client=c_client)[1]
            for _ in range(6)
        ]
        assert delays[0] == settings.MESSAGE_RETRY_BASE_DELAY
        assert max(delays) <= settings.MESSAGE_RETRY_MAX_DELAY
        assert delays[1] >= delays[0]

        # 6. Redis unavailable logs & tracks failure in on_message without crashing Paho thread
        before_failures = mqtt_client.get_mqtt_status()["enqueue_failures"]
        before_len = len(store.streams.get(settings.REDIS_STREAM_NAME, []))
        with patch("app.services.redis_queue.get_redis_client", side_effect=RedisConnectionError("down")):
            mqtt_client.on_message(
                None,
                None,
                SimpleNamespace(topic="bus/001/passenger/validation", qos=1, retain=False, payload=b"201001#Arun Kumar#wb_user01"),
            )
        after_status = mqtt_client.get_mqtt_status()
        assert after_status["enqueue_failures"] >= before_failures + 1
        assert after_status["last_enqueue_error"] == "ConnectionError"
        assert len(store.streams.get(settings.REDIS_STREAM_NAME, [])) == before_len


def test_wb_06_ws_monitoring_alerts_thresholds_and_secret_masking(client, db_session):
    """Covers WebSocket & Realtime + Monitoring & Alerts + Settings + Secret Redaction."""
    seeded = _seed_users_and_tokens(client, db_session)
    sa_hdr = _auth_header(seeded["sa"]["tokens"])
    usr_hdr = _auth_header(seeded["user"]["tokens"])
    store = _RedisBackingStore()

    with patch("app.services.redis_queue.get_redis_client", side_effect=_fake_factory(store)):
        # Unauthenticated, invalid JWT, and disabled user WS rejections
        from starlette.websockets import WebSocketDisconnect

        with pytest.raises(WebSocketDisconnect):
            with client.websocket_connect("/api/v1/ws"):
                pass

        with pytest.raises(WebSocketDisconnect):
            with client.websocket_connect("/api/v1/ws?token=bad.jwt.token"):
                pass

        dis_tok = create_access_token(seeded["disabled"]["user"].id)
        with pytest.raises(WebSocketDisconnect):
            with client.websocket_connect(f"/api/v1/ws?token={dis_tok}"):
                pass

        # Authenticated WS Header + plain ping + JSON ping + malformed frame ignored cleanly
        with client.websocket_connect("/api/v1/ws", headers=sa_hdr) as ws:
            welcome = ws.receive_json()
            assert welcome["event"] == "system.connected"
            assert welcome["event_id"] and welcome["timestamp"]
            ws.send_text("ping")
            assert ws.receive_json()["event"] == "pong"
            ws.send_text(json.dumps({"type": "ping"}))
            assert ws.receive_json()["event"] == "pong"
            ws.send_text("not-json-garbage")
            ws.send_text(json.dumps({"type": "ping"}))
            assert ws.receive_json()["event"] == "pong"

        # Role filtering and dead connection cleanup on ws_manager broadcast
        import asyncio
        from app.services.ws_manager import ws_manager

        sent_to_user = []
        sent_to_sa = []

        class _MockWS:
            def __init__(self, bucket, fail=False):
                self.bucket = bucket
                self.fail = fail

            async def send_json(self, payload):
                if self.fail:
                    raise RuntimeError("socket closed")
                self.bucket.append(payload)

        ws_manager._connections = {
            "u1": {"ws": _MockWS(sent_to_user), "user_id": 1, "username": "wb_user01", "role": "user"},
            "sa1": {"ws": _MockWS(sent_to_sa), "user_id": 2, "username": "wb_superadmin", "role": "super_admin"},
            "dead1": {"ws": _MockWS([], fail=True), "user_id": 3, "username": "dead_sa", "role": "super_admin"},
        }
        admin_only_env = event_bus.build_event("queue.updated", {"active_queue_count": 12}, roles=["admin", "super_admin"])
        _loop = asyncio.new_event_loop()
        try:
            sent_count = _loop.run_until_complete(ws_manager.broadcast_envelope(admin_only_env))
        finally:
            _loop.close()
        remaining_ids = set(ws_manager._connections.keys())
        ws_manager._connections.clear()
        assert sent_count == 1
        assert "dead1" not in remaining_ids
        assert len(sent_to_user) == 0
        assert len(sent_to_sa) == 1
        assert "_roles" not in sent_to_sa[0]

        # Secret masking & monitoring telemetry
        mon = client.get("/api/v1/monitoring/system", headers=sa_hdr)
        assert mon.status_code == 200
        raw_mon = json.dumps(mon.json())
        assert settings.JWT_SECRET not in raw_mon
        assert settings.DATABASE_URL not in raw_mon

        # Invalid thresholds (warning >= critical) rejected with 422
        assert client.put(
            "/api/v1/monitoring/thresholds",
            headers=sa_hdr,
            json={"warning": 500, "critical": 100},
        ).status_code == 422

        # Valid threshold update writes audit entry
        assert client.put(
            "/api/v1/monitoring/thresholds",
            headers=sa_hdr,
            json={"warning": 5, "critical": 10},
        ).status_code == 200

        # Enqueue 6 messages -> warning threshold triggers alert & deduplicates
        for i in range(6):
            redis_queue.enqueue_mqtt_message(
                topic="bus/001/passenger/validation",
                raw_payload="201001#Arun Kumar#wb_user01",
                qos=1,
                message_id=f"wb-thresh-{i}",
            )
        alerts = client.get("/api/v1/monitoring/alerts", headers=sa_hdr)
        assert alerts.status_code == 200
        alert_ids = [a["alert_id"] for a in alerts.json()["alerts"]]
        assert "queue-warning-threshold" in alert_ids
        assert alert_ids.count("queue-warning-threshold") == 1


def test_wb_07_workbook_completeness_and_infra_accessibility_contracts():
    """Verifies all 1,000 workbook rows across 20 modules plus Docker, Env, Alembic, and UI/CSS contracts."""
    assert WORKBOOK_PATH.exists(), f"Workbook missing at {WORKBOOK_PATH}"
    ns = {"main": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    with zipfile.ZipFile(WORKBOOK_PATH) as z:
        s_root = ET.fromstring(z.read("xl/worksheets/sheet1.xml"))
        rows = []
        for row in s_root.findall(".//main:sheetData/main:row", ns)[1:]:
            vals = {}
            for c in row.findall("main:c", ns):
                col = "".join(ch for ch in c.attrib.get("r", "") if ch.isalpha())
                is_el = c.find("main:is", ns)
                v = c.find("main:v", ns)
                vals[col] = (
                    "".join(x.text or "" for x in is_el.iter("{http://schemas.openxmlformats.org/spreadsheetml/2006/main}t"))
                    if is_el is not None
                    else (v.text if v is not None else "")
                )
            rows.append(vals)

    assert len(rows) == 1000
    modules = {r["B"] for r in rows}
    assert len(modules) == 20
    for mod in modules:
        assert sum(1 for r in rows if r["B"] == mod) == 50

    # Docker Compose & Dockerfile security/reliability contracts
    compose_txt = (ROOT_DIR / "docker-compose.yml").read_text(encoding="utf-8")
    assert "noeviction" in compose_txt
    assert "--appendonly" in compose_txt and '"yes"' in compose_txt
    assert "postgres_data:" in compose_txt
    assert "redis_data:" in compose_txt
    assert "healthcheck:" in compose_txt
    assert "restart:" in compose_txt

    dockerfile_txt = (ROOT_DIR / "Dockerfile").read_text(encoding="utf-8")
    assert "USER appuser" in dockerfile_txt

    env_example_txt = (ROOT_DIR / ".env.example").read_text(encoding="utf-8")
    assert "replace-with-" in env_example_txt
    assert "REDIS_STREAM_NAME=camera:messages" in env_example_txt

    # Alembic linear migration revisions 0001..0004
    versions = sorted(p.name for p in (ROOT_DIR / "alembic" / "versions").glob("000*.py"))
    assert len(versions) >= 4
    assert any(v.startswith("0003_") for v in versions)
    assert any(v.startswith("0004_") for v in versions)

    # CSS tokens/light+dark themes/responsive/reduced-motion/focus rings
    ui_css = (ROOT_DIR / "frontend" / "src" / "styles" / "ui.css").read_text(encoding="utf-8")
    tokens_css = (ROOT_DIR / "frontend" / "src" / "styles" / "tokens.css").read_text(encoding="utf-8")
    assert "prefers-reduced-motion" in ui_css or "prefers-reduced-motion" in tokens_css
    assert "[data-theme='dark']" in tokens_css or '[data-theme="dark"]' in tokens_css
    assert "overflow-x" in ui_css or "@media" in ui_css
