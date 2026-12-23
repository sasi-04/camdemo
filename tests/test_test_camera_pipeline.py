import base64
from unittest.mock import patch

import pytest

from app.models.passenger_validation import PassengerValidation
from app.models.test_camera import TestCameraFrameRecord, TestCameraSessionRecord
from app.models.user import User
from app.services import event_bus, message_worker, redis_queue, test_camera_queue, test_camera_service
from tests.test_redis_pipeline import FakeRedisStreamClient


VALID_JPEG_B64 = base64.b64encode(b"\xff\xd8\xff\xe0" + b"\x11" * 64).decode("ascii")


@pytest.fixture()
def fake_tc_redis():
    client = FakeRedisStreamClient()
    kv: dict[str, str] = {}
    hashes: dict[str, dict[str, str]] = {}

    orig_xadd = client.xadd
    client.xadd = lambda name, fields, maxlen=None, approximate=True, **kw: orig_xadd(name, fields)
    orig_xreadgroup = client.xreadgroup
    client.xreadgroup = lambda groupname, consumername, streams, count=None, block=None, **kw: orig_xreadgroup(groupname, consumername, streams, count=count, block=block)
    client.set = lambda k, v, ex=None: kv.__setitem__(k, v)
    client.get = lambda k: kv.get(k)
    client.delete = lambda k: (kv.pop(k, None), hashes.pop(k, None))
    client.hincrby = lambda k, f, n=1: (
        hashes.setdefault(k, {}).__setitem__(f, str(int(hashes.get(k, {}).get(f, "0")) + n))
        or int(hashes[k][f])
    )
    client.hset = lambda k, mapping=None, **kw: hashes.setdefault(k, {}).update(mapping or kw)
    client.expire = lambda k, s: True

    redis_queue.set_redis_client(client)
    test_camera_queue.ensure_test_camera_group(client=client)
    yield client, kv
    redis_queue.set_redis_client(None)


def test_full_redis_worker_postgres_test_camera_pipeline(db_session, fake_tc_redis):
    client, kv = fake_tc_redis
    sa = db_session.query(User).filter(User.username == "superadmin_test").first()
    sa_id = sa.id
    events = []

    with patch.object(
        event_bus,
        "publish_event",
        side_effect=lambda name, payload, **kw: events.append((name, payload)),
    ):
        session = test_camera_service.test_camera_manager.start_session(
            owner_user_id=sa_id,
            owner_ref=f"sa-{sa_id}",
            target_fps=1,
            resolution="640x480",
        )

        # Enqueue frame -> must land in test_camera:jobs, NOT camera:messages!
        q_res = test_camera_service.test_camera_manager.enqueue_frame(
            session.session_id,
            sa_id,
            content_type="image/jpeg",
            data_base64=VALID_JPEG_B64,
            width=640,
            height=480,
            redis_client=client,
        )
        assert q_res["event"] == "frame.queued"
        assert client.xlen(test_camera_queue.TEST_CAMERA_STREAM) == 1
        assert client.xlen(redis_queue.settings.REDIS_STREAM_NAME) == 0

        # Temp frame key exists before worker runs
        job_id = q_res["job_id"]
        assert f"{test_camera_queue.TEST_CAMERA_FRAME_PREFIX}{job_id}" in kv

        # Existing worker processes Test Camera job
        entries = test_camera_queue.read_test_camera_jobs(client=client)
        assert len(entries) == 1
        entry_id, fields = entries[0]
        outcome = message_worker.process_test_camera_entry(
            entry_id,
            fields,
            client=client,
            session_factory=lambda: db_session,
        )
        assert outcome == "processed"

        # Temp frame payload MUST be deleted immediately after worker ack!
        assert f"{test_camera_queue.TEST_CAMERA_FRAME_PREFIX}{job_id}" not in kv

        # Duplicate replay must be skipped safely
        dup_out = message_worker.process_test_camera_entry(
            entry_id,
            fields,
            client=client,
            session_factory=lambda: db_session,
        )
        assert dup_out == "duplicate_skipped"

        # Verify PostgreSQL persistence (metadata only, validation_only mode)
        srow = db_session.query(TestCameraSessionRecord).filter_by(session_id=session.session_id).first()
        assert srow is not None
        assert srow.frames_submitted == 1
        assert srow.frames_processed == 1
        assert srow.frames_failed == 0

        frow = db_session.query(TestCameraFrameRecord).filter_by(job_id=job_id).first()
        assert frow is not None
        assert frow.worker_status == "processed"
        assert frow.queue_status == "acked"
        assert frow.processing_mode == "validation_only"
        assert frow.result_json["inference_configured"] is False
        assert frow.result_json["processing_note"] == "No AI/CV inference model configured yet."

        # Real passenger_validations table must remain completely untouched
        assert db_session.query(PassengerValidation).count() == 0

        # Verify lifecycle events emitted for MQTT relay
        emitted_types = [p["event_type"] for n, p in events if n == "test_camera.event"]
        assert "session_started" in emitted_types
        assert "frame_received" in emitted_types
        assert "job_queued" in emitted_types
        assert "worker_processing" in emitted_types
        assert "frame_processed" in emitted_types

        # Unstream closes session and persists ended_at
        test_camera_service.test_camera_manager.stop_session(session.session_id, sa_id)
        db_session.refresh(srow)
        assert srow.status == "Stream Stopped"
        assert srow.ended_at is not None


def test_test_camera_worker_retry_and_dlq_and_redis_unavailable(db_session, fake_tc_redis):
    client, _kv = fake_tc_redis
    entry_id, job_id = test_camera_queue.enqueue_test_camera_job(
        session_id="dlq-sess-1",
        super_admin_user_id=1,
        sequence_number=1,
        content_type="image/jpeg",
        data_base64=VALID_JPEG_B64,
        client=client,
    )
    entries = test_camera_queue.read_test_camera_jobs(client=client)
    eid, fields = entries[0]

    with patch.object(
        test_camera_service,
        "process_queued_test_camera_job",
        side_effect=RuntimeError("simulated worker failure"),
    ):
        assert message_worker.process_test_camera_entry(eid, fields, client=client, session_factory=lambda: db_session) == "retry_scheduled"
        assert message_worker.process_test_camera_entry(eid, fields, client=client, session_factory=lambda: db_session) == "retry_scheduled"
        assert message_worker.process_test_camera_entry(eid, fields, client=client, session_factory=lambda: db_session) == "dlq"

    assert client.xlen(test_camera_queue.TEST_CAMERA_DLQ_STREAM) == 1

    # Redis unavailable during enqueue returns clean frame.error
    sa = db_session.query(User).filter(User.username == "superadmin_test").first()
    sess = test_camera_service.test_camera_manager.start_session(owner_user_id=sa.id, owner_ref=f"sa-{sa.id}")
    with patch.object(test_camera_queue, "enqueue_test_camera_job", side_effect=OSError("redis down")):
        err_res = test_camera_service.test_camera_manager.enqueue_frame(
            sess.session_id,
            sa.id,
            content_type="image/jpeg",
            data_base64=VALID_JPEG_B64,
        )
    assert err_res["event"] == "frame.error"
    assert err_res["status"] == "Processing Failed"
