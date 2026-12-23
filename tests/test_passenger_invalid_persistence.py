from unittest.mock import patch

import pytest

from app.models.passenger_validation import PassengerValidation
from app.models.user import User
from app.services import event_bus, message_worker, passenger_processor, redis_queue
from tests.test_redis_pipeline import FakeRedisStreamClient


@pytest.fixture()
def fake_redis():
    client = FakeRedisStreamClient()
    redis_queue.set_redis_client(client)
    redis_queue.ensure_consumer_group(client=client)
    yield client
    redis_queue.set_redis_client(None)


def _auth_header(client, username, password):
    resp = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert resp.status_code == 200
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


def test_301_persisted_as_invalid_and_idempotent(db_session):
    with patch.object(redis_queue, "increment_metric") as mock_metric:
        first = passenger_processor.process_queued_passenger_message(
            db_session,
            raw_payload="301001#Test Passenger#TEST001",
            message_id="msg-301-demo-001",
            topic="bus/101/passenger/validation",
        )
        dup = passenger_processor.process_queued_passenger_message(
            db_session,
            raw_payload="301001#Test Passenger#TEST001",
            message_id="msg-301-demo-001",
            topic="bus/101/passenger/validation",
        )

    assert first.outcome == "rejected"
    assert first.record_id is not None
    assert dup.outcome == "duplicate_skipped"
    assert dup.record_id == first.record_id

    rows = (
        db_session.query(PassengerValidation)
        .filter(PassengerValidation.message_id == "msg-301-demo-001")
        .all()
    )
    assert len(rows) == 1
    row = rows[0]
    assert row.status_code == "301"
    assert row.bus_id == "001"
    assert row.passenger_name == "Test Passenger"
    assert row.username == "TEST001"
    assert row.is_valid is False
    assert "301" in row.validation_reason
    assert row.raw_payload == "301001#Test Passenger#TEST001"

    metric_names = [call.args[0] for call in mock_metric.call_args_list]
    assert "db_inserts" in metric_names
    assert "validation_rejections" in metric_names
    assert "duplicates_skipped" in metric_names


def test_rejected_201_cases_persisted_as_invalid_and_valid_201_stored(db_session):
    inactive = User(
        username="inactive_demo_user",
        password_hash="hashed-not-used",
        full_name="Inactive Demo",
        phone_number="9988001122",
        age=28,
        role="user",
        is_active=False,
    )
    db_session.add(inactive)
    db_session.commit()

    with patch.object(redis_queue, "increment_metric"):
        r_valid = passenger_processor.process_queued_passenger_message(
            db_session,
            raw_payload="201001#Sasi Kumar#sasi_test",
            message_id="msg-201-valid",
            topic="bus/101/passenger/validation",
        )
        r_unknown = passenger_processor.process_queued_passenger_message(
            db_session,
            raw_payload="201001#Test Passenger#TEST001",
            message_id="msg-201-unknown",
            topic="bus/101/passenger/validation",
        )
        r_inactive = passenger_processor.process_queued_passenger_message(
            db_session,
            raw_payload="201001#Inactive Demo#inactive_demo_user",
            message_id="msg-201-inactive",
            topic="bus/101/passenger/validation",
        )
        r_mismatch = passenger_processor.process_queued_passenger_message(
            db_session,
            raw_payload="201001#Wrong Name#sasi_test",
            message_id="msg-201-mismatch",
            topic="bus/101/passenger/validation",
        )
        r_bad = passenger_processor.process_queued_passenger_message(
            db_session,
            raw_payload="malformed-payload",
            message_id="msg-bad-format",
            topic="bus/101/passenger/validation",
        )

    assert r_valid.outcome == "stored"
    assert r_unknown.outcome == "rejected"
    assert r_inactive.outcome == "rejected"
    assert r_mismatch.outcome == "stored"
    assert r_bad.outcome == "invalid_format"

    by_msg = {
        row.message_id: row
        for row in db_session.query(PassengerValidation).all()
    }
    assert set(by_msg.keys()) == {
        "msg-201-valid",
        "msg-201-unknown",
        "msg-201-inactive",
        "msg-201-mismatch",
    }
    assert by_msg["msg-201-valid"].is_valid is True
    assert by_msg["msg-201-unknown"].is_valid is False
    assert by_msg["msg-201-unknown"].validation_reason == "Username not found"
    assert by_msg["msg-201-inactive"].is_valid is False
    assert by_msg["msg-201-inactive"].validation_reason == "User account is inactive"
    assert by_msg["msg-201-mismatch"].is_valid is True


def test_validations_api_returns_valid_and_invalid_filters(client, db_session):
    with patch.object(redis_queue, "increment_metric"):
        passenger_processor.process_queued_passenger_message(
            db_session,
            raw_payload="201001#Sasi Kumar#sasi_test",
            message_id="api-valid-001",
            topic="bus/101/passenger/validation",
        )
        passenger_processor.process_queued_passenger_message(
            db_session,
            raw_payload="301001#Test Passenger#TEST002",
            message_id="api-invalid-301",
            topic="bus/101/passenger/validation",
        )

    headers = _auth_header(client, "admin_test", "Admin@123")
    all_rows = client.get("/api/v1/passenger/validations", headers=headers)
    assert all_rows.status_code == 200
    all_data = all_rows.json()
    assert len(all_data) == 2

    valid_only = client.get("/api/v1/passenger/validations?is_valid=true", headers=headers).json()
    assert [r["message_id"] for r in valid_only] == ["api-valid-001"]
    assert valid_only[0]["status_code"] == "201"
    assert valid_only[0]["is_valid"] is True

    invalid_only = client.get("/api/v1/passenger/validations?is_valid=false", headers=headers).json()
    assert [r["message_id"] for r in invalid_only] == ["api-invalid-301"]
    assert invalid_only[0]["status_code"] == "301"
    assert invalid_only[0]["is_valid"] is False
    assert "301" in invalid_only[0]["validation_reason"]


def test_worker_acks_and_emits_refresh_event_for_301(db_session, fake_redis):
    events = []
    with patch.object(event_bus, "publish_event", side_effect=lambda name, payload, **kw: events.append((name, payload))):
        outcome = message_worker.process_stream_entry(
            "1-0",
            {
                "message_id": "wrk-301-001",
                "topic": "bus/101/passenger/validation",
                "raw_payload": "301001#Test Passenger#TEST002",
                "payload_encoding": "utf-8",
            },
            client=fake_redis,
            session_factory=lambda: db_session,
            wait_before_retry=False,
        )

    assert outcome == "rejected"
    row = (
        db_session.query(PassengerValidation)
        .filter(PassengerValidation.message_id == "wrk-301-001")
        .first()
    )
    assert row is not None
    assert row.is_valid is False
    assert row.status_code == "301"
    event_names = [e[0] for e in events]
    assert "message.processing" in event_names
    assert "message.failed" in event_names
    assert "queue.updated" in event_names


def test_production_ticket_validation_rules_and_client_id(db_session):
    from app.core.config import Settings

    # Verify default client ID matches production configuration (cam-api-prod)
    assert Settings.model_fields["MQTT_CLIENT_ID"].default == "cam-api-prod"

    # Seed TEST001 account with a deliberately different registered full_name
    test_user = User(
        username="TEST001",
        password_hash="hashed-not-used",
        full_name="Registered Different Name",
        phone_number="9988776655",
        age=32,
        role="user",
        is_active=True,
    )
    db_session.add(test_user)
    db_session.commit()

    cases = [
        ("201001#N.SASIDHARAN#1#TEST001", "stored", True, 1),
        ("201001#sasi#2#TEST001", "stored", True, 2),
        ("201001#ANYNAME#1#TEST001", "stored", True, 1),
        ("301001#N.SASIDHARAN#TEST001", "rejected", False, 1),
        ("301001#sasi#2#TEST001", "rejected", False, 1),
        ("201001#ANYNAME#1#UNKNOWN", "rejected", False, 1),
        ("201002#N.SASIDHARAN#1#TEST001", "rejected", False, 1),
        ("201001#N.SASIDHARAN#0#TEST001", "invalid_format", None, 1),
        ("201001#N.SASIDHARAN#abc#TEST001", "invalid_format", None, 1),
    ]

    with patch.object(redis_queue, "increment_metric"):
        for idx, (payload, expected_outcome, expected_valid, expected_count) in enumerate(cases):
            res = passenger_processor.process_queued_passenger_message(
                db_session,
                raw_payload=payload,
                message_id=f"prod-case-{idx}",
                topic="bus/001/passenger/validation",
            )
            assert res.outcome == expected_outcome, f"{payload} -> {res}"
            if expected_valid is not None:
                row = (
                    db_session.query(PassengerValidation)
                    .filter(PassengerValidation.message_id == f"prod-case-{idx}")
                    .first()
                )
                assert row is not None
                assert row.is_valid is expected_valid
            if expected_outcome == "stored":
                assert res.ticket_count == expected_count
                if expected_count > 1:
                    assert f"count={expected_count}" in res.reason

    # Verify 301 validation number rejects immediately without querying User table
    with patch.object(db_session, "query", wraps=db_session.query) as spy_query, \
         patch.object(redis_queue, "increment_metric"):
        res_301 = passenger_processor.process_queued_passenger_message(
            db_session,
            raw_payload="301999#ANYNAME#2#UNKNOWN",
            message_id="prod-short-circuit-301",
            topic="bus/001/passenger/validation",
        )
    assert res_301.outcome == "rejected"
    queried_models = [call.args[0] for call in spy_query.call_args_list if call.args]
    assert all(model is not User for model in queried_models)
