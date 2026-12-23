from unittest.mock import patch

import pytest

from app.models.user import User
from app.services import event_bus, message_worker, passenger_processor, redis_queue
from app.services.passenger_processor import TemporaryProcessingError
from tests.test_redis_pipeline import FakeRedisStreamClient


@pytest.fixture()
def fake_redis():
    client = FakeRedisStreamClient()
    redis_queue.set_redis_client(client)
    redis_queue.ensure_consumer_group(client=client)
    yield client
    redis_queue.set_redis_client(None)


def test_ws_event_published_after_commit_for_stored_and_rejected(db_session, fake_redis):
    db_session.add(
        User(
            username="TEST001",
            password_hash="hashed",
            full_name="Test User",
            phone_number="9988112233",
            age=30,
            role="user",
            is_active=True,
        )
    )
    db_session.commit()

    events = []
    with patch.object(
        event_bus,
        "publish_event",
        side_effect=lambda name, payload, **kw: events.append((name, payload)),
    ):
        # 1. Valid group ticket (stored) -> MUST emit passenger.validation.created with record
        out_valid = message_worker.process_stream_entry(
            "1-0",
            {
                "message_id": "ws-grp-001",
                "topic": "bus/999/passenger/validation",
                "raw_payload": "201001#sasi#2#TEST001",
                "payload_encoding": "utf-8",
            },
            client=fake_redis,
            session_factory=lambda: db_session,
            wait_before_retry=False,
        )
        # 2. Duplicate message -> MUST NOT emit passenger.validation.created
        out_dup = message_worker.process_stream_entry(
            "2-0",
            {
                "message_id": "ws-grp-001",
                "topic": "bus/999/passenger/validation",
                "raw_payload": "201001#sasi#2#TEST001",
                "payload_encoding": "utf-8",
            },
            client=fake_redis,
            session_factory=lambda: db_session,
            wait_before_retry=False,
        )
        # 3. Rejected 301 ticket (persisted invalid) -> MUST emit passenger.validation.created with is_valid=False
        out_rej = message_worker.process_stream_entry(
            "3-0",
            {
                "message_id": "ws-301-001",
                "topic": "bus/999/passenger/validation",
                "raw_payload": "301001#AFRAN#1#TEST001",
                "payload_encoding": "utf-8",
            },
            client=fake_redis,
            session_factory=lambda: db_session,
            wait_before_retry=False,
        )
        # 4. Malformed payload (not persisted) -> MUST NOT emit passenger.validation.created
        out_bad = message_worker.process_stream_entry(
            "4-0",
            {
                "message_id": "ws-bad-001",
                "topic": "bus/999/passenger/validation",
                "raw_payload": "malformed",
                "payload_encoding": "utf-8",
            },
            client=fake_redis,
            session_factory=lambda: db_session,
            wait_before_retry=False,
        )

    assert out_valid == "stored"
    assert out_dup == "duplicate_skipped"
    assert out_rej == "rejected"
    assert out_bad == "invalid_format"

    created = [payload for name, payload in events if name == "passenger.validation.created"]
    assert len(created) == 2

    rec1 = created[0]["record"]
    assert rec1["message_id"] == "ws-grp-001"
    assert rec1["is_valid"] is True
    assert rec1["ticket_count"] == 2
    assert rec1["ticket_type"] == "group"
    assert rec1["received_at"] is not None

    rec2 = created[1]["record"]
    assert rec2["message_id"] == "ws-301-001"
    assert rec2["is_valid"] is False
    assert rec2["status_code"] == "301"


def test_ws_event_not_published_on_db_failure(db_session, fake_redis):
    events = []
    with patch.object(
        passenger_processor,
        "process_queued_passenger_message",
        side_effect=TemporaryProcessingError("db down"),
    ), patch.object(
        event_bus,
        "publish_event",
        side_effect=lambda name, payload, **kw: events.append((name, payload)),
    ):
        outcome = message_worker.process_stream_entry(
            "9-0",
            {
                "message_id": "ws-fail-001",
                "topic": "bus/999/passenger/validation",
                "raw_payload": "201001#AFRAN#1#TEST001",
                "payload_encoding": "utf-8",
            },
            client=fake_redis,
            session_factory=lambda: db_session,
            wait_before_retry=False,
        )

    assert outcome == "retry_scheduled"
    assert all(name != "passenger.validation.created" for name, _ in events)
