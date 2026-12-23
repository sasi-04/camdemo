from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from app.models.passenger_validation import PassengerValidation
from app.services import redis_queue
from app.services.time_filter import resolve_time_range
from tests.test_redis_pipeline import FakeRedisStreamClient


def _auth_header(client, username, password):
    resp = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert resp.status_code == 200
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


def test_resolve_time_range_utc():
    ref = datetime(2026, 12, 23, 12, 0, 0, tzinfo=timezone.utc)
    assert resolve_time_range("1h", now=ref) == ref - timedelta(hours=1)
    assert resolve_time_range("24h", now=ref) == ref - timedelta(hours=24)
    assert resolve_time_range("7d", now=ref) == ref - timedelta(days=7)
    assert resolve_time_range("30d", now=ref) == ref - timedelta(days=30)
    assert resolve_time_range("90d", now=ref) == ref - timedelta(days=90)
    assert resolve_time_range("all", now=ref) is None
    assert resolve_time_range(None, now=ref) is None


def test_passenger_validation_time_ranges_summary_and_ticket_type(client, db_session):
    now = datetime.now(timezone.utc)
    samples = [
        ("tf-30m", "001", "TEST001", "N.SASIDHARAN", "201", True, "201001#N.SASIDHARAN#1#TEST001", now - timedelta(minutes=30)),
        ("tf-6h", "001", "TEST001", "sasi", "201", True, "201001#sasi#2#TEST001", now - timedelta(hours=6)),
        ("tf-3d", "002", "TEST001", "ANY", "301", False, "301001#ANY#1#TEST001", now - timedelta(days=3)),
        ("tf-15d", "002", "UNKNOWN", "A", "201", False, "201001#A#3#UNKNOWN", now - timedelta(days=15)),
        ("tf-60d", "003", "TEST001", "B", "201", True, "201001#B#1#TEST001", now - timedelta(days=60)),
        ("tf-120d", "003", "TEST001", "Old", "201", True, "201001#Old#2#TEST001", now - timedelta(days=120)),
    ]
    for msg_id, bus_id, user, name, code, valid, payload, ts in samples:
        db_session.add(
            PassengerValidation(
                message_id=msg_id,
                bus_id=bus_id,
                username=user,
                passenger_name=name,
                status_code=code,
                is_valid=valid,
                validation_reason="test",
                raw_payload=payload,
                received_at=ts,
            )
        )
    db_session.commit()

    headers = _auth_header(client, "admin_test", "Admin@123")

    expected_totals = {
        "1h": 1,
        "24h": 2,
        "7d": 3,
        "30d": 4,
        "90d": 5,
        "all": 6,
    }
    for tr, expected_total in expected_totals.items():
        resp = client.get(f"/api/v1/passenger/validations/paged?time_range={tr}", headers=headers)
        assert resp.status_code == 200
        body = resp.json()
        assert body["total"] == expected_total, f"time_range={tr} expected {expected_total}, got {body['total']}"
        assert body["summary"]["total"] == expected_total

        list_resp = client.get(f"/api/v1/passenger/validations?time_range={tr}&limit=50", headers=headers)
        assert list_resp.status_code == 200
        assert len(list_resp.json()) == expected_total

    # Verify summary breakdown for Everything (all 6 rows)
    all_body = client.get("/api/v1/passenger/validations/paged?time_range=all", headers=headers).json()
    assert all_body["summary"] == {
        "total": 6,
        "valid_count": 4,
        "invalid_count": 2,
        "single_count": 3,
        "group_count": 3,
    }

    # Verify ticket_type=group + time_range=24h returns only the 2-ticket row (tf-6h)
    grp_24h = client.get(
        "/api/v1/passenger/validations/paged?time_range=24h&ticket_type=group",
        headers=headers,
    ).json()
    assert grp_24h["total"] == 1
    assert grp_24h["items"][0]["message_id"] == "tf-6h"
    assert grp_24h["items"][0]["ticket_count"] == 2
    assert grp_24h["items"][0]["ticket_type"] == "group"

    # Verify pagination under Everything
    page1 = client.get("/api/v1/passenger/validations/paged?time_range=all&page=1&limit=2", headers=headers).json()
    page3 = client.get("/api/v1/passenger/validations/paged?time_range=all&page=3&limit=2", headers=headers).json()
    assert page1["total"] == 6
    assert len(page1["items"]) == 2
    assert len(page3["items"]) == 2
    assert page1["items"][0]["message_id"] == "tf-30m"
    assert page3["items"][1]["message_id"] == "tf-120d"


def test_queue_time_filter_preserves_old_pending_messages():
    client = FakeRedisStreamClient()
    now = datetime.now(timezone.utc)
    old_ts = (now - timedelta(days=45)).isoformat()
    recent_ts = (now - timedelta(minutes=20)).isoformat()

    # Add an old message and a recent message directly to the stream
    old_id, _ = redis_queue.enqueue_mqtt_message(
        topic="bus/001/passenger/validation",
        raw_payload="201001#OLD#1#TEST001",
        message_id="pend-old",
        received_at=old_ts,
        client=client,
    )
    redis_queue.enqueue_mqtt_message(
        topic="bus/001/passenger/validation",
        raw_payload="201001#NEW#1#TEST001",
        message_id="msg-recent",
        received_at=recent_ts,
        client=client,
    )
    # Mark old_id as pending via xpending_range simulation
    redis_queue.ensure_consumer_group(client=client)
    client.xpending_range = lambda *_args, **_kw: [{"message_id": old_id, "consumer": "worker-1"}]

    with patch.object(redis_queue, "get_redis_client", return_value=client):
        res_1h = redis_queue.list_stream_messages(source="all", time_range="1h", client=client)
        msg_ids_1h = {item["message_id"] for item in res_1h["items"]}
        assert "msg-recent" in msg_ids_1h
        assert "pend-old" in msg_ids_1h  # Pending item must NOT be hidden!

        res_pending_1h = redis_queue.list_stream_messages(source="pending", time_range="1h", client=client)
        assert [item["message_id"] for item in res_pending_1h["items"]] == ["pend-old"]

        res_all = redis_queue.list_stream_messages(source="all", time_range="all", client=client)
        assert res_all["total"] == 2
