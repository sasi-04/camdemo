from __future__ import annotations

from dataclasses import dataclass, field
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest
from redis.exceptions import ConnectionError as RedisConnectionError
from redis.exceptions import ResponseError
from sqlalchemy.exc import IntegrityError, OperationalError

from app.core.config import settings
from app.models.passenger_validation import PassengerValidation
from app.services import message_worker, mqtt_client, passenger_processor, redis_queue


@dataclass
class _StreamEntry:
    entry_id: str
    fields: dict[str, str]


@dataclass
class _PendingRecord:
    entry_id: str
    consumer: str
    delivered_at_ms: int
    delivery_count: int = 1


@dataclass
class _RedisBackingStore:
    """Persistent in-memory backing store simulating Redis Streams + AOF across restarts."""

    streams: dict[str, list[_StreamEntry]] = field(default_factory=dict)
    groups: dict[tuple[str, str], dict] = field(default_factory=dict)
    hashes: dict[str, dict[str, str]] = field(default_factory=dict)
    kv: dict[str, str] = field(default_factory=dict)
    lists: dict[str, list[str]] = field(default_factory=dict)
    published: list[tuple[str, str]] = field(default_factory=list)
    seq: int = 0
    now_ms: int = 1_000_000


class FakeRedisStreamClient:
    """Minimal, deterministic Redis Streams client compatible with redis_queue operations."""

    def __init__(self, store: _RedisBackingStore | None = None):
        self.store = store or _RedisBackingStore()
        self.closed = False
        self.fail_next_ops = False

    def _check_alive(self) -> None:
        if self.fail_next_ops:
            raise RedisConnectionError("Simulated Redis disconnect")

    def ping(self) -> bool:
        self._check_alive()
        return True

    def close(self) -> None:
        self.closed = True

    def hincrby(self, key: str, field_name: str, amount: int = 1) -> int:
        self._check_alive()
        h = self.store.hashes.setdefault(key, {})
        val = int(h.get(field_name, "0")) + amount
        h[field_name] = str(val)
        return val

    def hset(
        self,
        key: str,
        field_name: str | None = None,
        value: str | None = None,
        *,
        mapping: dict[str, str] | None = None,
    ) -> int:
        self._check_alive()
        h = self.store.hashes.setdefault(key, {})
        count = 0
        if mapping:
            for k, v in mapping.items():
                h[k] = str(v)
                count += 1
        if field_name is not None:
            h[field_name] = "" if value is None else str(value)
            count += 1
        return count

    def hgetall(self, key: str) -> dict[str, str]:
        self._check_alive()
        return dict(self.store.hashes.get(key, {}))

    def expire(self, key: str, _seconds: int) -> bool:
        self._check_alive()
        return key in self.store.hashes

    def delete(self, *keys: str) -> int:
        self._check_alive()
        deleted = 0
        for k in keys:
            if k in self.store.hashes:
                del self.store.hashes[k]
                deleted += 1
            if k in self.store.kv:
                del self.store.kv[k]
                deleted += 1
            if k in self.store.lists:
                del self.store.lists[k]
                deleted += 1
        return deleted

    def set(self, key: str, value: str) -> bool:
        self._check_alive()
        self.store.kv[key] = str(value)
        return True

    def get(self, key: str) -> str | None:
        self._check_alive()
        return self.store.kv.get(key)

    def lpush(self, key: str, *values: str) -> int:
        self._check_alive()
        lst = self.store.lists.setdefault(key, [])
        for v in values:
            lst.insert(0, str(v))
        return len(lst)

    def ltrim(self, key: str, start: int, end: int) -> bool:
        self._check_alive()
        lst = self.store.lists.get(key, [])
        self.store.lists[key] = lst[start : end + 1]
        return True

    def lrange(self, key: str, start: int, end: int) -> list[str]:
        self._check_alive()
        lst = self.store.lists.get(key, [])
        return lst[start : end + 1]

    def publish(self, channel: str, message: str) -> int:
        self._check_alive()
        self.store.published.append((channel, message))
        return 1

    def info(self, section: str = "") -> dict:
        self._check_alive()
        if section == "memory":
            return {"used_memory_human": "1.20M", "maxmemory_human": "256.00M", "maxmemory_policy": "noeviction"}
        if section == "persistence":
            return {"aof_enabled": 1, "rdb_last_bgsave_status": "ok"}
        return {}

    def xgroup_create(self, name: str, groupname: str, id: str = "0", mkstream: bool = False) -> bool:
        self._check_alive()
        if mkstream:
            self.store.streams.setdefault(name, [])
        key = (name, groupname)
        if key in self.store.groups:
            raise ResponseError("BUSYGROUP Consumer Group name already exists")
        last_idx = 0 if id == "0" else len(self.store.streams.get(name, []))
        self.store.groups[key] = {
            "last_idx": last_idx,
            "pending": {},  # entry_id -> _PendingRecord
        }
        return True

    def xadd(self, name: str, fields: dict[str, str]) -> str:
        self._check_alive()
        self.store.seq += 1
        entry_id = f"{self.store.now_ms}-{self.store.seq}"
        self.store.streams.setdefault(name, []).append(
            _StreamEntry(entry_id=entry_id, fields={str(k): str(v) for k, v in fields.items()})
        )
        return entry_id

    def xlen(self, name: str) -> int:
        self._check_alive()
        return len(self.store.streams.get(name, []))

    def xreadgroup(
        self,
        groupname: str,
        consumername: str,
        streams: dict[str, str],
        count: int | None = None,
        block: int | None = None,
    ):
        self._check_alive()
        results = []
        for stream_name, start_id in streams.items():
            grp = self.store.groups.get((stream_name, groupname))
            if grp is None:
                raise ResponseError(f"NOGROUP No such key '{stream_name}' or consumer group '{groupname}'")
            entries = self.store.streams.get(stream_name, [])
            limit = count or len(entries) or 1
            picked: list[tuple[str, dict[str, str]]] = []

            if start_id == "0":
                for e in entries:
                    pend = grp["pending"].get(e.entry_id)
                    if pend and pend.consumer == consumername:
                        pend.delivered_at_ms = self.store.now_ms
                        pend.delivery_count += 1
                        picked.append((e.entry_id, dict(e.fields)))
                        if len(picked) >= limit:
                            break
            elif start_id == ">":
                idx = grp["last_idx"]
                while idx < len(entries) and len(picked) < limit:
                    e = entries[idx]
                    grp["pending"][e.entry_id] = _PendingRecord(
                        entry_id=e.entry_id,
                        consumer=consumername,
                        delivered_at_ms=self.store.now_ms,
                    )
                    picked.append((e.entry_id, dict(e.fields)))
                    idx += 1
                grp["last_idx"] = idx

            if picked:
                results.append((stream_name, picked))
        return results

    def xautoclaim(
        self,
        name: str,
        groupname: str,
        consumername: str,
        min_idle_time: int,
        start_id: str = "0-0",
        count: int = 1,
    ):
        self._check_alive()
        grp = self.store.groups.get((name, groupname))
        if grp is None:
            raise ResponseError("NOGROUP")
        claimed = []
        entries_by_id = {e.entry_id: e for e in self.store.streams.get(name, [])}
        for entry_id, pend in grp["pending"].items():
            idle = self.store.now_ms - pend.delivered_at_ms
            if idle >= min_idle_time and entry_id in entries_by_id:
                pend.consumer = consumername
                pend.delivered_at_ms = self.store.now_ms
                pend.delivery_count += 1
                claimed.append((entry_id, dict(entries_by_id[entry_id].fields)))
                if len(claimed) >= count:
                    break
        return ("0-0", claimed, [])

    def xack(self, name: str, groupname: str, *entry_ids: str) -> int:
        self._check_alive()
        grp = self.store.groups.get((name, groupname))
        if grp is None:
            return 0
        acked = 0
        for eid in entry_ids:
            if eid in grp["pending"]:
                del grp["pending"][eid]
                acked += 1
        return acked

    def xpending(self, name: str, groupname: str) -> dict:
        self._check_alive()
        grp = self.store.groups.get((name, groupname))
        if grp is None:
            raise ResponseError("NOGROUP")
        return {"pending": len(grp["pending"])}

    def xinfo_groups(self, name: str) -> list[dict]:
        self._check_alive()
        total = len(self.store.streams.get(name, []))
        out = []
        for (sname, gname), grp in self.store.groups.items():
            if sname == name:
                out.append({
                    "name": gname,
                    "consumers": len({p.consumer for p in grp["pending"].values()}),
                    "pending": len(grp["pending"]),
                    "last-delivered-id": "0-0" if grp["last_idx"] == 0 else "1-1",
                    "lag": max(0, total - grp["last_idx"]),
                })
        return out

    def xinfo_consumers(self, name: str, groupname: str) -> list[dict]:
        self._check_alive()
        grp = self.store.groups.get((name, groupname))
        if grp is None:
            raise ResponseError("NOGROUP")
        counts: dict[str, int] = {}
        for pend in grp["pending"].values():
            counts[pend.consumer] = counts.get(pend.consumer, 0) + 1
        return [{"name": c, "pending": n, "idle": 0} for c, n in counts.items()]

    def xrevrange(self, name: str, max: str = "+", min: str = "-", count: int | None = None):
        self._check_alive()
        entries = list(reversed(self.store.streams.get(name, [])))
        if count is not None:
            entries = entries[:count]
        return [(e.entry_id, dict(e.fields)) for e in entries]

    def xrange(self, name: str, min: str = "-", max: str = "+", count: int | None = None):
        self._check_alive()
        entries = self.store.streams.get(name, [])
        if min != "-":
            entries = [e for e in entries if e.entry_id == min]
        if count is not None:
            entries = entries[:count]
        return [(e.entry_id, dict(e.fields)) for e in entries]

    def xdel(self, name: str, *entry_ids: str) -> int:
        self._check_alive()
        entries = self.store.streams.get(name, [])
        before = len(entries)
        id_set = set(entry_ids)
        self.store.streams[name] = [e for e in entries if e.entry_id not in id_set]
        return before - len(self.store.streams[name])


@pytest.fixture()
def fake_redis():
    client = FakeRedisStreamClient()
    redis_queue.set_redis_client(client)
    redis_queue.ensure_consumer_group(client=client)
    yield client
    redis_queue.set_redis_client(None)


def _mqtt_msg(payload: bytes | str | None, topic: str = "bus/001/passenger/validation", qos: int = 1):
    return SimpleNamespace(topic=topic, payload=payload, qos=qos)


def test_01_mqtt_message_enqueued_without_direct_db_write(db_session, fake_redis):
    with patch("app.services.passenger_processor.process_queued_passenger_message") as proc_mock:
        mqtt_client.on_message(None, None, _mqtt_msg(b"201001#Sasi Kumar#sasi_test", qos=1))
        proc_mock.assert_not_called()

    assert db_session.query(PassengerValidation).count() == 0
    assert fake_redis.xlen(settings.REDIS_STREAM_NAME) == 1
    entries = fake_redis.xrange(settings.REDIS_STREAM_NAME)
    _, fields = entries[0]
    assert fields["topic"] == "bus/001/passenger/validation"
    assert fields["raw_payload"] == "201001#Sasi Kumar#sasi_test"
    assert fields["bus_id"] == "001"
    assert "camera_id" not in fields  # Never invent camera_id when absent
    assert fields["qos"] == "1"
    assert fields["message_id"]
    assert fields["received_at"]


def test_02_and_03_burst_messages_queued_and_processed_sequentially(db_session, fake_redis):
    # Burst of 12 MQTT messages arrives quickly across buses 001..009 using valid code 201001
    for i in range(12):
        payload = f"201001#Passenger {i}#sasi_test".encode("utf-8")
        mqtt_client.on_message(None, None, _mqtt_msg(payload, topic=f"bus/00{i % 9 + 1}/passenger/validation"))

    assert fake_redis.xlen(settings.REDIS_STREAM_NAME) == 12
    assert db_session.query(PassengerValidation).count() == 0

    # Worker processes strictly one message at a time (batch_size=1) in FIFO order
    processed_names = []
    for _ in range(12):
        outcomes = message_worker.run_worker_iteration(
            batch_size=1,
            block_ms=0,
            client=fake_redis,
            session_factory=lambda: db_session,
            wait_before_retry=False,
        )
        assert len(outcomes) == 1
        assert outcomes[0] == "stored"
        latest = db_session.query(PassengerValidation).order_by(PassengerValidation.id.desc()).first()
        processed_names.append(latest.passenger_name)

    assert processed_names == [f"Passenger {i}" for i in range(12)]
    assert fake_redis.xpending(settings.REDIS_STREAM_NAME, settings.REDIS_CONSUMER_GROUP)["pending"] == 0


def test_04_05_06_07_08_validation_rules_and_edge_cases(db_session, fake_redis):
    cases = [
        (b"201001#Sasi Kumar#sasi_test", "stored"),
        (b"301001#Sasi Kumar#sasi_test", "rejected"),
        (b"201001#Wrong Name#sasi_test", "stored"),
        (b"201001#Ghost#no_such_user", "rejected"),
        (b"badformat", "invalid_format"),
        (b"", "invalid_format"),
        (b"\xff\xfe\xfd", "invalid_format"),  # invalid UTF-8 preserved as base64 and rejected safely
        (b"201001#Sasi Kumar#sasi_test" + b"X" * 4100, "invalid_format"),  # oversized payload
    ]
    for raw, expected in cases:
        mqtt_client.on_message(None, None, _mqtt_msg(raw))
        outcomes = message_worker.run_worker_iteration(
            batch_size=1,
            block_ms=0,
            client=fake_redis,
            session_factory=lambda: db_session,
            wait_before_retry=False,
        )
        assert outcomes == [expected]

    rows = db_session.query(PassengerValidation).order_by(PassengerValidation.id.asc()).all()
    assert len(rows) == 4
    assert rows[0].username == "sasi_test"
    assert rows[0].bus_id == "001"
    assert rows[0].is_valid is True
    assert rows[1].status_code == "301"
    assert rows[1].is_valid is False
    assert rows[2].status_code == "201"
    assert rows[2].is_valid is True
    assert rows[3].status_code == "201"
    assert rows[3].is_valid is False
    assert fake_redis.xpending(settings.REDIS_STREAM_NAME, settings.REDIS_CONSUMER_GROUP)["pending"] == 0
    assert fake_redis.xlen(settings.REDIS_DLQ_STREAM) == 0


def test_09_temporary_postgres_failure_retries_with_backoff(db_session, fake_redis):
    mqtt_client.on_message(None, None, _mqtt_msg(b"201001#Sasi Kumar#sasi_test"))

    sleep_delays: list[float] = []
    attempts = 0

    def flaky_process(*args, **kwargs):
        nonlocal attempts
        attempts += 1
        if attempts <= 2:
            raise passenger_processor.TemporaryProcessingError("Simulated Postgres outage")
        return passenger_processor.ProcessingResult(outcome="stored", reason="ok", record_id=1)

    with patch("app.services.passenger_processor.process_queued_passenger_message", side_effect=flaky_process):
        # First attempt fails -> retry_scheduled (delay 2s), remains pending in Redis
        out1 = message_worker.run_worker_iteration(
            batch_size=1,
            block_ms=0,
            client=fake_redis,
            session_factory=lambda: db_session,
            sleep_fn=sleep_delays.append,
        )
        assert out1 == ["retry_scheduled"]
        assert fake_redis.xpending(settings.REDIS_STREAM_NAME, settings.REDIS_CONSUMER_GROUP)["pending"] == 1

        # Second attempt fails -> retry_scheduled (delay 4s)
        out2 = message_worker.run_worker_iteration(
            batch_size=1,
            block_ms=0,
            client=fake_redis,
            session_factory=lambda: db_session,
            sleep_fn=sleep_delays.append,
            wait_before_retry=False,
        )
        assert out2 == ["retry_scheduled"]

        # Third attempt succeeds -> XACK'd
        out3 = message_worker.run_worker_iteration(
            batch_size=1,
            block_ms=0,
            client=fake_redis,
            session_factory=lambda: db_session,
            sleep_fn=sleep_delays.append,
            wait_before_retry=False,
        )
        assert out3 == ["stored"]
        assert fake_redis.xpending(settings.REDIS_STREAM_NAME, settings.REDIS_CONSUMER_GROUP)["pending"] == 0
        assert sleep_delays == [2.0]


def test_10_and_11_crash_before_ack_and_duplicate_idempotency(db_session, fake_redis):
    _, msg_id = redis_queue.enqueue_mqtt_message(
        topic="bus/001/passenger/validation",
        raw_payload="201001#Sasi Kumar#sasi_test",
        qos=1,
        client=fake_redis,
    )

    # Simulate worker reading message, committing to Postgres, then crashing BEFORE XACK
    entries = redis_queue.read_new_messages(consumer_name="worker-1", count=1, block_ms=0, client=fake_redis)
    assert len(entries) == 1
    entry_id, fields = entries[0]

    res1 = passenger_processor.process_queued_passenger_message(
        db_session,
        raw_payload=fields["raw_payload"],
        message_id=msg_id,
        topic=fields["topic"],
    )
    assert res1.outcome == "stored"
    # Message was NOT XACK'd yet -> still pending in Redis
    assert fake_redis.xpending(settings.REDIS_STREAM_NAME, settings.REDIS_CONSUMER_GROUP)["pending"] == 1

    # Worker restarts and re-processes the unacknowledged pending entry
    out = message_worker.run_worker_iteration(
        consumer_name="worker-1",
        batch_size=1,
        block_ms=0,
        client=fake_redis,
        session_factory=lambda: db_session,
        wait_before_retry=False,
    )
    assert out == ["duplicate_skipped"]
    assert db_session.query(PassengerValidation).count() == 1
    assert fake_redis.xpending(settings.REDIS_STREAM_NAME, settings.REDIS_CONSUMER_GROUP)["pending"] == 0

    # Also verify DB UNIQUE constraint catches a race condition if pre-check is bypassed
    dup_record = PassengerValidation(
        message_id=msg_id,
        bus_id="001",
        username="sasi_test",
        passenger_name="Sasi Kumar",
        status_code="201",
        is_valid=True,
        validation_reason="race",
        raw_payload="201001#Sasi Kumar#sasi_test",
    )
    db_session.add(dup_record)
    with pytest.raises(IntegrityError):
        db_session.commit()
    db_session.rollback()


def test_12_and_13_retry_limit_moves_to_dlq_and_preserves_payload_and_reprocesses(db_session, fake_redis):
    mqtt_client.on_message(None, None, _mqtt_msg(b"201001#Sasi Kumar#sasi_test", topic="bus/001/passenger/validation"))

    with patch.object(settings, "MESSAGE_MAX_RETRIES", 2), patch(
        "app.services.passenger_processor.process_queued_passenger_message",
        side_effect=passenger_processor.TemporaryProcessingError("DB unreachable"),
    ):
        assert message_worker.run_worker_iteration(
            batch_size=1, block_ms=0, client=fake_redis, session_factory=lambda: db_session, wait_before_retry=False
        ) == ["retry_scheduled"]
        assert message_worker.run_worker_iteration(
            batch_size=1, block_ms=0, client=fake_redis, session_factory=lambda: db_session, wait_before_retry=False
        ) == ["retry_scheduled"]
        assert message_worker.run_worker_iteration(
            batch_size=1, block_ms=0, client=fake_redis, session_factory=lambda: db_session, wait_before_retry=False
        ) == ["dlq"]

    assert fake_redis.xpending(settings.REDIS_STREAM_NAME, settings.REDIS_CONSUMER_GROUP)["pending"] == 0
    dlq_items = redis_queue.list_dlq_messages(client=fake_redis)
    assert len(dlq_items) == 1
    assert dlq_items[0]["raw_payload"] == "201001#Sasi Kumar#sasi_test"
    assert dlq_items[0]["topic"] == "bus/001/passenger/validation"
    assert "DB unreachable" in dlq_items[0]["last_error"]

    # Reprocess DLQ item back into main stream and process successfully
    requeued = redis_queue.reprocess_dlq_message(dlq_items[0]["dlq_id"], client=fake_redis)
    assert requeued is not None
    assert fake_redis.xlen(settings.REDIS_DLQ_STREAM) == 0

    out = message_worker.run_worker_iteration(
        batch_size=1, block_ms=0, client=fake_redis, session_factory=lambda: db_session, wait_before_retry=False
    )
    assert out == ["stored"]
    assert db_session.query(PassengerValidation).count() == 1


def test_14_and_15_redis_and_mqtt_temporary_disconnects(client, fake_redis):
    # Redis temporarily disconnects during MQTT message arrival; on_message must NOT re-raise
    # so Paho's network thread stays alive during temporary Redis outages.
    fake_redis.fail_next_ops = True
    mqtt_client.on_message(None, None, _mqtt_msg(b"201001#Sasi Kumar#sasi_test"))

    status = mqtt_client.get_mqtt_status()
    assert status["enqueue_failures"] >= 1
    assert status["last_enqueue_error"] == "ConnectionError"
    health = client.get("/health").json()
    assert health["database"] == "connected"
    assert health["redis"] == "disconnected"
    assert health["status"] == "degraded"

    # Recovery once Redis is reachable again without restarting the MQTT client
    fake_redis.fail_next_ops = False
    mqtt_client.on_message(None, None, _mqtt_msg(b"201001#Sasi Kumar#sasi_test"))
    assert fake_redis.xlen(settings.REDIS_STREAM_NAME) >= 1

    # Redis reconnects -> /health recovers
    assert client.get("/health").json()["redis"] == "connected"

    # MQTT disconnect & reconnect lifecycle
    mock_client = MagicMock()
    mqtt_client.on_connect(mock_client, None, None, 0, None)
    assert mqtt_client.get_mqtt_status()["connected"] is True
    mqtt_client.on_disconnect(mock_client, None, None, 1, None)
    assert mqtt_client.get_mqtt_status()["connected"] is False
    mqtt_client.on_connect(mock_client, None, None, 0, None)
    assert mqtt_client.get_mqtt_status()["connected"] is True


def test_15b_paho_client_survives_redis_outage_in_on_message(fake_redis):
    import paho.mqtt.client as mqtt

    paho_client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id="test-paho-survival", manual_ack=True)
    paho_client.on_message = mqtt_client.on_message
    ack_calls = []
    paho_client.ack = lambda mid, qos: ack_calls.append((mid, qos)) or 0

    fake_redis.fail_next_ops = True
    # _handle_on_message mirrors Paho's internal _thread_main dispatch; it must not raise
    # and MUST NOT send QoS 1 PUBACK while Redis persistence fails.
    fail_msg = _mqtt_msg(b"201001#Sasi Kumar#sasi_test")
    fail_msg.mid = 41
    paho_client._handle_on_message(fail_msg)

    status = mqtt_client.get_mqtt_status()
    assert status["enqueue_failures"] >= 1
    assert status["last_enqueue_error"] == "ConnectionError"
    assert status["unacked_redelivery_pending"] is True
    assert ack_calls == []

    # Subsequent message succeeds after Redis recovers and now sends manual QoS 1 PUBACK
    fake_redis.fail_next_ops = False
    ok_msg = _mqtt_msg(b"201001#Sasi Kumar#sasi_test")
    ok_msg.mid = 42
    paho_client._handle_on_message(ok_msg)
    assert fake_redis.xlen(settings.REDIS_STREAM_NAME) >= 1
    assert ack_calls == [(42, 1)]
    assert mqtt_client.get_mqtt_status()["last_message_received_at"] is not None

    # Verify on_subscribe and reconnect_count tracking
    mock_client = MagicMock()
    mqtt_client.on_connect(mock_client, None, None, 0, None)
    mqtt_client.on_subscribe(mock_client, None, 1, [1], None)
    s1 = mqtt_client.get_mqtt_status()
    assert s1["subscribed"] is True
    before_rc = s1["reconnect_count"]
    mqtt_client.on_disconnect(mock_client, None, None, 1, None)
    mqtt_client.on_connect(mock_client, None, None, 0, None)
    assert mqtt_client.get_mqtt_status()["reconnect_count"] == before_rc + 1


def test_16_and_17_worker_and_redis_restart_recovery(db_session):
    # Persistent backing store survives Redis client restart
    persistent_store = _RedisBackingStore()
    redis_before_restart = FakeRedisStreamClient(store=persistent_store)
    redis_queue.set_redis_client(redis_before_restart)
    try:
        redis_queue.ensure_consumer_group(client=redis_before_restart)

        mqtt_client.on_message(None, None, _mqtt_msg(b"201001#Sasi Kumar#sasi_test"))
        # Worker-A picks it up and crashes before ack
        delivered = redis_queue.read_new_messages(
            consumer_name="worker-old", count=1, block_ms=0, client=redis_before_restart
        )
        assert len(delivered) == 1

        # Simulate Redis restart (new client reading same persisted volume) & idle time passing
        persistent_store.now_ms += settings.REDIS_PENDING_IDLE_MS + 1000
        redis_after_restart = FakeRedisStreamClient(store=persistent_store)
        redis_queue.set_redis_client(redis_after_restart)

        # New worker reclaims stale pending message via XAUTOCLAIM and commits safely
        out = message_worker.run_worker_iteration(
            consumer_name="worker-1",
            batch_size=1,
            block_ms=0,
            client=redis_after_restart,
            session_factory=lambda: db_session,
            wait_before_retry=False,
        )
        assert out == ["stored"]
        assert db_session.query(PassengerValidation).count() == 1
        assert redis_after_restart.xpending(settings.REDIS_STREAM_NAME, settings.REDIS_CONSUMER_GROUP)["pending"] == 0
    finally:
        redis_queue.set_redis_client(None)


def test_18_and_19_queue_api_status_dlq_and_auth_permissions(client, fake_redis):
    sa = client.post("/api/v1/auth/login", json={"username": "superadmin_test", "password": "Super@123"}).json()
    ad = client.post("/api/v1/auth/login", json={"username": "admin_test", "password": "Admin@123"}).json()
    us = client.post("/api/v1/auth/login", json={"username": "sasi_test", "password": "User@123"}).json()

    # Unauthenticated -> 401; Normal user -> 403
    assert client.get("/api/v1/queue/status").status_code == 401
    assert client.get("/api/v1/queue/status", headers={"Authorization": f"Bearer {us['access_token']}"}).status_code == 403
    assert client.get("/api/v1/queue/dlq", headers={"Authorization": f"Bearer {us['access_token']}"}).status_code == 403

    # Enqueue one message so stream_length == 1
    mqtt_client.on_message(None, None, _mqtt_msg(b"201001#Sasi Kumar#sasi_test"))

    for tok in (ad["access_token"], sa["access_token"]):
        resp = client.get("/api/v1/queue/status", headers={"Authorization": f"Bearer {tok}"})
        assert resp.status_code == 200
        body = resp.json()
        assert body["redis"]["connected"] is True
        assert body["stream_name"] == settings.REDIS_STREAM_NAME
        assert body["stream_length"] == 1
        assert body["active_queue_count"] == 1
        assert body["unread_count"] == 1
        assert "password" not in str(body).lower()

    # Move entry to DLQ, inspect via API, and reprocess via API
    entries = redis_queue.read_new_messages(consumer_name="worker-1", count=1, block_ms=0, client=fake_redis)
    entry_id, fields = entries[0]
    redis_queue.move_to_dlq(entry_id, fields, "Simulated outage", 5, client=fake_redis)

    after_move = client.get("/api/v1/queue/status", headers={"Authorization": f"Bearer {ad['access_token']}"}).json()
    assert after_move["active_queue_count"] == 0
    assert after_move["dlq_length"] == 1

    dlq_resp = client.get("/api/v1/queue/dlq", headers={"Authorization": f"Bearer {ad['access_token']}"})
    assert dlq_resp.status_code == 200
    dlq_body = dlq_resp.json()
    assert dlq_body["count"] == 1
    dlq_id = dlq_body["messages"][0]["dlq_id"]

    reproc = client.post(
        f"/api/v1/queue/dlq/{dlq_id}/reprocess",
        headers={"Authorization": f"Bearer {ad['access_token']}"},
    )
    assert reproc.status_code == 200
    assert reproc.json()["dlq_id"] == dlq_id

    # Normal user cannot reprocess DLQ
    assert client.post(
        f"/api/v1/queue/dlq/{dlq_id}/reprocess",
        headers={"Authorization": f"Bearer {us['access_token']}"},
    ).status_code == 403


def test_20_workbook_thresholds_redaction_topic_retained_and_dlq_failure_safety(db_session, fake_redis):
    # MQTT-REDIS-010: Unexpected topic is ignored safely
    mqtt_client.on_message(None, None, _mqtt_msg(b"201001#Sasi Kumar#sasi_test", topic="other/unrelated/topic"))
    assert fake_redis.xlen(settings.REDIS_STREAM_NAME) == 0

    # MQTT-REDIS-092: Oversized payload (> MQTT_MAX_PAYLOAD_BYTES) rejected before Redis enqueue
    mqtt_client.on_message(None, None, _mqtt_msg(b"A" * (settings.MQTT_MAX_PAYLOAD_BYTES + 100)))
    assert fake_redis.xlen(settings.REDIS_STREAM_NAME) == 0

    # MQTT-REDIS-009 & 015: Retained flag + Unicode/punctuation preserved
    retained_msg = SimpleNamespace(
        topic="bus/001/passenger/validation",
        payload="201001#Sasi Kumar — Test!#sasi_test".encode("utf-8"),
        qos=0,
        retain=True,
    )
    mqtt_client.on_message(None, None, retained_msg)
    assert fake_redis.xlen(settings.REDIS_STREAM_NAME) == 1
    _, stored_fields = fake_redis.xrange(settings.REDIS_STREAM_NAME)[0]
    assert "Sasi Kumar — Test!" in stored_fields["raw_payload"]
    assert '"retained":true' in stored_fields["metadata"]

    # MQTT-REDIS-050 & 051: Warning and critical threshold alert levels without deleting messages
    with patch.object(settings, "QUEUE_WARNING_THRESHOLD", 1), patch.object(settings, "QUEUE_CRITICAL_THRESHOLD", 2):
        warn_status = redis_queue.get_queue_status(client=fake_redis)
        assert warn_status["alert_level"] == "warning"
        assert warn_status["active_queue_count"] == 1

        mqtt_client.on_message(None, None, _mqtt_msg(b"201001#Sasi Kumar#sasi_test"))
        crit_status = redis_queue.get_queue_status(client=fake_redis)
        assert crit_status["alert_level"] == "critical"
        assert crit_status["active_queue_count"] == 2
        assert fake_redis.xlen(settings.REDIS_STREAM_NAME) == 2

    # MQTT-REDIS-071: Sensitive URL/Bearer secrets redacted from retry/DLQ error text
    raw_secret_err = "Failed postgresql+psycopg://appuser:SuperSecret123!@db:5432/prod Bearer eyJhbGciOiJIUzI1NiJ9"
    redacted = redis_queue.sanitize_error_message(raw_secret_err)
    assert "SuperSecret123!" not in redacted
    assert "eyJhbGciOiJIUzI1NiJ9" not in redacted
    assert "***" in redacted

    # MQTT-REDIS-065: Failure during DLQ XADD leaves original entry pending (no premature XACK)
    entries = redis_queue.read_new_messages(consumer_name="worker-1", count=1, block_ms=0, client=fake_redis)
    entry_id, fields = entries[0]
    with patch.object(fake_redis, "xadd", side_effect=RedisConnectionError("DLQ write failed")):
        with pytest.raises(RedisConnectionError):
            redis_queue.move_to_dlq(entry_id, fields, raw_secret_err, 5, client=fake_redis)
    assert fake_redis.xpending(settings.REDIS_STREAM_NAME, settings.REDIS_CONSUMER_GROUP)["pending"] == 1
    # Now allow DLQ write -> moves safely with redacted error & XACKs original
    redis_queue.move_to_dlq(entry_id, fields, raw_secret_err, 5, client=fake_redis)
    dlq_item = redis_queue.list_dlq_messages(client=fake_redis)[0]
    assert "SuperSecret123!" not in dlq_item["last_error"]
    assert fake_redis.xpending(settings.REDIS_STREAM_NAME, settings.REDIS_CONSUMER_GROUP)["pending"] == 0


def test_21_worker_pause_resume_audit_explorer_monitoring_alerts_and_ws(client, db_session, fake_redis):
    from starlette.websockets import WebSocketDisconnect

    sa = client.post("/api/v1/auth/login", json={"username": "superadmin_test", "password": "Super@123"}).json()
    ad = client.post("/api/v1/auth/login", json={"username": "admin_test", "password": "Admin@123"}).json()
    us = client.post("/api/v1/auth/login", json={"username": "sasi_test", "password": "User@123"}).json()

    sa_h = {"Authorization": f"Bearer {sa['access_token']}"}
    ad_h = {"Authorization": f"Bearer {ad['access_token']}"}
    us_h = {"Authorization": f"Bearer {us['access_token']}"}

    # Normal user cannot pause/resume, view monitoring/alerts, or update thresholds
    assert client.post("/api/v1/queue/worker/pause", headers=us_h).status_code == 403
    assert client.get("/api/v1/monitoring/system", headers=us_h).status_code == 403
    assert client.get("/api/v1/monitoring/alerts", headers=us_h).status_code == 403
    assert client.put("/api/v1/monitoring/thresholds", headers=ad_h, json={"warning": 100, "critical": 200}).status_code == 403

    # Admin cannot pause & resume global worker (Super Admin only)
    assert client.post("/api/v1/queue/worker/pause", headers=ad_h).status_code == 403
    assert client.post("/api/v1/queue/worker/resume", headers=ad_h).status_code == 403

    # Super Admin can pause & resume worker with audit trail
    p_res = client.post("/api/v1/queue/worker/pause", headers=sa_h)
    assert p_res.status_code == 200
    assert p_res.json()["paused"] is True
    assert redis_queue.is_worker_paused(client=fake_redis) is True

    r_res = client.post("/api/v1/queue/worker/resume", headers=sa_h)
    assert r_res.status_code == 200
    assert r_res.json()["paused"] is False

    audit = client.get("/api/v1/queue/audit", headers=ad_h).json()
    assert audit["count"] >= 2
    assert {e["action"] for e in audit["entries"]} >= {"pause_worker", "resume_worker"}

    # Super Admin updates thresholds (validation check + valid update)
    assert client.put("/api/v1/monitoring/thresholds", headers=sa_h, json={"warning": 500, "critical": 100}).status_code == 422
    th_res = client.put("/api/v1/monitoring/thresholds", headers=sa_h, json={"warning": 250, "critical": 1000})
    assert th_res.status_code == 200
    assert th_res.json()["warning"] == 250

    # Message Explorer & Paged Passenger Validations
    mqtt_client.on_message(None, None, _mqtt_msg(b"201001#Sasi Kumar#sasi_test"))
    msg_page = client.get("/api/v1/queue/messages?source=all&search=sasi_test&page=1&limit=10", headers=ad_h)
    assert msg_page.status_code == 200
    assert msg_page.json()["total"] == 1

    message_worker.run_worker_iteration(
        batch_size=1, block_ms=0, client=fake_redis, session_factory=lambda: db_session, wait_before_retry=False
    )
    paged_val = client.get("/api/v1/passenger/validations/paged?page=1&limit=10&search=sasi_test", headers=ad_h)
    assert paged_val.status_code == 200
    assert paged_val.json()["total"] == 1

    # System Monitoring & Alerts + Auditable Acknowledge (no secrets exposed)
    sys_mon = client.get("/api/v1/monitoring/system", headers=ad_h)
    assert sys_mon.status_code == 200
    mon_body = sys_mon.json()
    assert mon_body["redis"]["maxmemory_policy"] == "noeviction"
    assert mon_body["postgresql"]["connected"] is True
    assert "password" not in str(mon_body).lower()

    mqtt_client.on_disconnect(None, None, None, 1, None)
    alerts_res = client.get("/api/v1/monitoring/alerts", headers=ad_h)
    assert alerts_res.status_code == 200
    alert_ids = [a["alert_id"] for a in alerts_res.json()["alerts"]]
    assert "mqtt-disconnected" in alert_ids
    ack_res = client.post("/api/v1/monitoring/alerts/mqtt-disconnected/acknowledge", headers=ad_h)
    assert ack_res.status_code == 200
    after_ack = client.get("/api/v1/monitoring/alerts", headers=ad_h).json()
    acked_item = next(a for a in after_ack["alerts"] if a["alert_id"] == "mqtt-disconnected")
    assert acked_item["acknowledged"] is True

    # WebSocket authentication & live ping/pong + role-scoped broadcast
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect("/api/v1/ws"):
            pass

    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect("/api/v1/ws?token=invalid.jwt.token"):
            pass

    with client.websocket_connect(f"/api/v1/ws?token={ad['access_token']}") as admin_ws:
        hello = admin_ws.receive_json()
        assert hello["event"] == "system.connected"
        assert hello["data"]["username"] == "admin_test"

        admin_ws.send_json({"type": "ping"})
        pong = admin_ws.receive_json()
        assert pong["event"] == "pong"

        # Role-based event filtering via ws_manager on a single deterministic event loop
        # (avoids cross-loop asyncio.Lock deadlock from nested TestClient.websocket_connect portals).
        import asyncio
        from app.models.camera_assignment import CameraAssignment
        from app.services import event_bus
        from app.services.ws_manager import ws_manager

        db_session.add(CameraAssignment(user_id=us["user_id"], camera_id=1, status="allocated"))
        db_session.commit()

        admin_msgs: list[dict] = []
        user_msgs: list[dict] = []

        class _CaptureWS:
            def __init__(self, bucket: list[dict]) -> None:
                self._bucket = bucket

            async def accept(self) -> None:
                return None

            async def send_json(self, payload: dict) -> None:
                self._bucket.append(payload)

        async def _run_broadcast_checks() -> None:
            saved_conns = dict(ws_manager._connections)
            ws_manager._connections.clear()
            ws_manager._lock = asyncio.Lock()
            a_cid = await ws_manager.connect(_CaptureWS(admin_msgs), user_id=ad["user_id"], username="admin_test", role="admin")
            u_cid = await ws_manager.connect(_CaptureWS(user_msgs), user_id=us["user_id"], username="sasi_test", role="user")
            try:
                await ws_manager.broadcast_envelope(
                    event_bus.build_event("queue.updated", {"active_queue_count": 3}, roles=["admin", "super_admin"])
                )
                await ws_manager.broadcast_envelope(
                    event_bus.build_event("camera.status", {"camera_id": 1, "is_online": False}, roles=["admin", "super_admin", "user"])
                )
            finally:
                await ws_manager.disconnect(a_cid)
                await ws_manager.disconnect(u_cid)
                ws_manager._connections.update(saved_conns)

        asyncio.run(_run_broadcast_checks())
        assert [m["event"] for m in admin_msgs] == ["queue.updated", "camera.status"]
        assert admin_msgs[0]["data"]["active_queue_count"] == 3
        assert [m["event"] for m in user_msgs] == ["camera.status"]
        assert user_msgs[0]["data"]["camera_id"] == 1
