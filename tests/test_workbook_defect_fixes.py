"""Targeted regression tests for the 4 defects identified by the 1,000-test workbook run."""
from __future__ import annotations

from unittest.mock import patch

from redis.exceptions import RedisError

from app.core.security import create_access_token
from app.models.passenger_validation import PassengerValidation
from app.models.user import User
from app.services import passenger_processor, redis_queue


def _admin_headers(db_session) -> dict[str, str]:
    admin = db_session.query(User).filter(User.role == "admin").first()
    assert admin is not None
    return {"Authorization": f"Bearer {create_access_token(admin.id)}"}


def test_def_api_001_queue_status_handles_redis_error(client, db_session):
    """DEF-API-001 (TC-0026): /queue/status must return 503 (not 500) on RedisError."""
    headers = _admin_headers(db_session)
    with patch.object(redis_queue, "get_queue_status", side_effect=RedisError("Redis down")):
        resp = client.get("/api/v1/queue/status", headers=headers)
    assert resp.status_code == 503
    assert "unavailable" in resp.json()["detail"].lower()


def test_def_api_002_monitoring_system_degrades_gracefully_on_redis_error(client, db_session):
    """DEF-API-002 (TC-0116): /monitoring/system must return degraded JSON (not 500) when Redis fails."""
    headers = _admin_headers(db_session)
    with patch.object(redis_queue, "get_queue_status", side_effect=RedisError("Redis down")):
        resp = client.get("/api/v1/monitoring/system", headers=headers)
    assert resp.status_code == 200
    body = resp.json()
    assert body["redis"]["connected"] is False
    assert body["postgresql"]["connected"] is True


def test_def_api_003_passenger_filters_reject_null_bytes(client, db_session):
    """DEF-API-003 (TC-0057): NUL bytes in bus_id or search must return 422 (not 500)."""
    headers = _admin_headers(db_session)
    r_bus = client.get("/api/v1/passenger/validations?bus_id=%00101", headers=headers)
    assert r_bus.status_code == 422

    r_search = client.get("/api/v1/passenger/validations/paged?search=foo%00bar", headers=headers)
    assert r_search.status_code == 422


def test_def_wrk_001_inactive_user_rejected_by_passenger_processor(db_session):
    """DEF-WRK-001 (TC-0444): Deactivated user accounts must be rejected and recorded as invalid."""
    inactive_user = User(
        username="inactive_passenger_fix",
        password_hash="hashed-not-used",
        full_name="Inactive Passenger",
        phone_number="9988776655",
        age=29,
        role="user",
        is_active=False,
    )
    db_session.add(inactive_user)
    db_session.commit()

    with patch.object(redis_queue, "increment_metric"):
        result = passenger_processor.process_queued_passenger_message(
            db_session,
            raw_payload="201001#Inactive Passenger#inactive_passenger_fix",
            message_id="fix-def-wrk-001",
            topic="bus/999/passenger/validation",
        )

    assert result.outcome == "rejected"
    assert "inactive" in result.reason.lower()
    row = (
        db_session.query(PassengerValidation)
        .filter(PassengerValidation.message_id == "fix-def-wrk-001")
        .first()
    )
    assert row is not None
    assert row.is_valid is False
    assert row.status_code == "201"
    assert "inactive" in row.validation_reason.lower()


def test_def_wrk_001_active_user_still_validated(db_session):
    """Ensure active users continue to validate and store cleanly."""
    with patch.object(redis_queue, "increment_metric"):
        result = passenger_processor.process_queued_passenger_message(
            db_session,
            raw_payload="201001#Sasi Kumar#sasi_test",
            message_id="fix-def-wrk-001-active",
            topic="bus/999/passenger/validation",
        )

    assert result.outcome == "stored"
    assert result.record_id is not None
