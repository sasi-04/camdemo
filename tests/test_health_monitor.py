import json
import socket
import ssl
from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock, patch

from app.services import health_monitor, monitoring_service


def test_classify_ssl_expiry_thresholds():
    now = datetime(2026, 12, 24, 12, 0, 0, tzinfo=timezone.utc)

    # > 30 days: HEALTHY
    st, days, _ = health_monitor.classify_ssl_expiry(now + timedelta(days=45, hours=2), verified=True, now=now)
    assert (st, days) == ("HEALTHY", 45)

    # 30 days: WARNING
    st, days, _ = health_monitor.classify_ssl_expiry(now + timedelta(days=30, hours=1), verified=True, now=now)
    assert (st, days) == ("WARNING", 30)

    # 15 days: WARNING
    st, days, _ = health_monitor.classify_ssl_expiry(now + timedelta(days=15, hours=1), verified=True, now=now)
    assert (st, days) == ("WARNING", 15)

    # 14 days: CRITICAL
    st, days, _ = health_monitor.classify_ssl_expiry(now + timedelta(days=14, hours=1), verified=True, now=now)
    assert (st, days) == ("CRITICAL", 14)

    # 1 day: CRITICAL
    st, days, _ = health_monitor.classify_ssl_expiry(now + timedelta(days=1, hours=1), verified=True, now=now)
    assert (st, days) == ("CRITICAL", 1)

    # < 24 hours (not yet expired): CRITICAL
    st, days, hrs = health_monitor.classify_ssl_expiry(now + timedelta(hours=6), verified=True, now=now)
    assert st == "CRITICAL" and days == 0 and hrs == 6.0

    # Expired: EXPIRED
    st, days, _ = health_monitor.classify_ssl_expiry(now - timedelta(hours=2), verified=False, now=now)
    assert st == "EXPIRED" and days <= 0

    # Valid date (>30d) but untrusted chain/hostname: CRITICAL
    st, days, _ = health_monitor.classify_ssl_expiry(now + timedelta(days=60, hours=1), verified=False, now=now)
    assert st == "CRITICAL" and days == 60

    # Missing expiry: UNKNOWN
    st, days, hrs = health_monitor.classify_ssl_expiry(None, verified=False, now=now)
    assert (st, days, hrs) == ("UNKNOWN", None, None)


def test_check_ssl_certificate_disabled_and_unreachable():
    health_monitor.clear_monitoring_cache()

    disabled = health_monitor.check_ssl_certificate(
        cert_id="mqtt_plain",
        label="MQTT Plain",
        host="mqtt-broker",
        port=1883,
        termination="Broker",
        tls_enabled=False,
        cache_ttl=0,
    )
    assert disabled["status"] == "UNKNOWN"
    assert disabled["verification_status"] == "disabled"

    with patch("socket.create_connection", side_effect=socket.timeout("timed out")):
        res = health_monitor.check_ssl_certificate(
            cert_id="web_timeout",
            label="Web",
            host="zigfeds.zusan.in",
            port=443,
            termination="Apache",
            tls_enabled=True,
            cache_ttl=0,
        )
    assert res["status"] == "UNKNOWN"
    assert res["verified"] is False
    assert res["verification_status"] == "timeout"
    assert res["days_remaining"] is None


def test_check_ssl_certificate_verified_and_cached():
    health_monitor.clear_monitoring_cache()
    future_exp = (datetime.now(timezone.utc) + timedelta(days=89)).strftime("%b %d %H:%M:%S %Y GMT")
    past_start = (datetime.now(timezone.utc) - timedelta(days=1)).strftime("%b %d %H:%M:%S %Y GMT")

    fake_ssock = MagicMock()
    fake_ssock.getpeercert.return_value = {
        "subject": ((("commonName", "zigfeds.zusan.in"),),),
        "issuer": ((("organizationName", "Let's Encrypt"),), (("commonName", "YR1"),)),
        "notBefore": past_start,
        "notAfter": future_exp,
        "subjectAltName": (("DNS", "*.zigfeds.zusan.in"), ("DNS", "zigfeds.zusan.in")),
        "serialNumber": "ABC123",
    }
    fake_ssock.version.return_value = "TLSv1.3"
    fake_ssock.cipher.return_value = ("TLS_AES_256_GCM_SHA384", "TLSv1.3", 256)
    fake_ssock.__enter__.return_value = fake_ssock

    fake_sock = MagicMock()
    fake_sock.__enter__.return_value = fake_sock

    fake_ctx = MagicMock()
    fake_ctx.wrap_socket.return_value = fake_ssock

    with patch("ssl.create_default_context", return_value=fake_ctx), \
         patch("socket.create_connection", return_value=fake_sock) as conn_mock:
        r1 = health_monitor.check_ssl_certificate(
            cert_id="website",
            label="Public Website SSL",
            host="zigfeds.zusan.in",
            port=443,
            termination="Apache",
            cache_ttl=300,
        )
        r2 = health_monitor.check_ssl_certificate(
            cert_id="website",
            label="Public Website SSL",
            host="zigfeds.zusan.in",
            port=443,
            termination="Apache",
            cache_ttl=300,
        )

    assert conn_mock.call_count == 1  # second call served from cache
    assert r1["status"] == "HEALTHY"
    assert r1["verified"] is True
    assert r1["subject_cn"] == "zigfeds.zusan.in"
    assert r1["issuer_cn"] == "YR1"
    assert r1["protocol"] == "TLSv1.3"
    assert "zigfeds.zusan.in" in r1["san"]
    assert r2["last_checked_at"] == r1["last_checked_at"]


def test_check_website_availability_statuses_and_sanitization():
    health_monitor.clear_monitoring_cache()

    fake_resp = MagicMock()
    fake_resp.status = 200
    fake_resp.__enter__.return_value = fake_resp
    with patch("urllib.request.urlopen", return_value=fake_resp):
        ok = health_monitor.check_website_availability("https://zigfeds.zusan.in/", cache_ttl=0)
    assert ok["status"] == "HEALTHY"
    assert ok["http_code"] == 200
    assert ok["response_time_ms"] is not None

    with patch("urllib.request.urlopen", side_effect=OSError("connect failed for https://user:secret@zigfeds.zusan.in")):
        down = health_monitor.check_website_availability("https://zigfeds.zusan.in/", cache_ttl=0)
    assert down["status"] == "OFFLINE"
    assert "secret" not in (down["error"] or "")
    assert "***@" in (down["error"] or "")


def test_read_host_snapshot_missing_stale_and_healthy():
    # Missing key -> UNKNOWN (never fabricated)
    r_missing = MagicMock()
    r_missing.get.return_value = None
    snap_missing = health_monitor.read_host_snapshot(client=r_missing)
    assert snap_missing["available"] is False
    assert snap_missing["status"] == "UNKNOWN"
    assert snap_missing["docker_status"] == "UNKNOWN"
    assert snap_missing["docker"] == []

    # Stale snapshot -> OFFLINE
    stale_ts = (datetime.now(timezone.utc) - timedelta(seconds=300)).isoformat()
    r_stale = MagicMock()
    r_stale.get.return_value = json.dumps({
        "updated_at": stale_ts,
        "host": {"cpu": {"percent": 10}, "memory": {"percent": 30}, "disk": {"percent": 20}},
        "docker": {"prod_login_api": {"status": "running", "health": "healthy", "restarts": 0}},
    })
    snap_stale = health_monitor.read_host_snapshot(client=r_stale)
    assert snap_stale["stale"] is True
    assert snap_stale["status"] == "OFFLINE"
    assert snap_stale["docker_status"] == "OFFLINE"

    # Fresh snapshot with unhealthy container -> host HEALTHY, docker CRITICAL
    fresh_ts = datetime.now(timezone.utc).isoformat()
    r_fresh = MagicMock()
    r_fresh.get.return_value = json.dumps({
        "updated_at": fresh_ts,
        "host": {
            "cpu": {"percent": 15.2, "cores": 2, "load_1m": 0.2, "load_5m": 0.1, "load_15m": 0.1},
            "memory": {"percent": 42.0, "used_mb": 1600, "total_mb": 3800, "available_mb": 2200},
            "disk": {"percent": 35.0, "used_gb": 10.5, "total_gb": 30.0, "free_gb": 19.5},
            "network": {"rx_mb": 12.3, "tx_mb": 8.4},
            "uptime": {"uptime_seconds": 3600, "uptime_human": "0d 1h 0m", "hostname": "ec2-prod"},
        },
        "docker": {
            "prod_login_api": {"status": "running", "health": "healthy", "restarts": 0, "cpu_percent": 1.2, "mem_usage": "90MiB / 3.8GiB", "mem_percent": 2.3},
            "prod_login_worker": {"status": "running", "health": "unhealthy", "restarts": 4},
        },
    })
    snap_fresh = health_monitor.read_host_snapshot(client=r_fresh)
    assert snap_fresh["status"] == "HEALTHY"
    assert snap_fresh["docker_status"] == "CRITICAL"
    assert len(snap_fresh["docker"]) == 2
    assert snap_fresh["docker"][1]["state"] == "CRITICAL"


def test_rollup_overall_status():
    assert health_monitor.rollup_overall_status(["HEALTHY", "HEALTHY"])["status"] == "HEALTHY"
    assert health_monitor.rollup_overall_status(["HEALTHY", "UNKNOWN"])["status"] == "WARNING"
    assert health_monitor.rollup_overall_status(["HEALTHY", "WARNING"])["status"] == "WARNING"
    assert health_monitor.rollup_overall_status(["HEALTHY", "OFFLINE"])["status"] == "CRITICAL"
    assert health_monitor.rollup_overall_status(["HEALTHY", "EXPIRED"])["status"] == "CRITICAL"
    assert health_monitor.rollup_overall_status(["HEALTHY", "CRITICAL"])["status"] == "CRITICAL"


def test_collect_system_monitoring_separates_ssl_and_leaks_no_secrets():
    fake_db = MagicMock()
    fake_queue = {
        "redis": {"connected": True, "status": "connected"},
        "stream_name": "camera:messages",
        "active_queue_count": 2,
        "unread_count": 1,
        "pending_count": 1,
        "stream_length": 188,
        "dlq_length": 0,
        "oldest_pending_age_ms": 0,
        "avg_processing_ms": 4.2,
        "alert_level": "normal",
        "thresholds": {"warning": 1000, "critical": 5000},
        "worker": {"consumer": "worker-1", "alive": True, "paused": False},
        "metrics": {"messages_received": 10, "messages_processed": 10, "db_inserts": 8},
    }
    fake_mqtt = {
        "connected": True,
        "subscribed": True,
        "broker_host": "mqtt-broker",
        "broker_port": 8883,
        "tls_enabled": True,
        "tls_verified": True,
        "topic": "bus/+/passenger/validation",
        "qos": 1,
        "reconnect_count": 0,
    }
    fake_ext = {
        "website": {"url": "https://zigfeds.zusan.in/", "status": "HEALTHY", "http_code": 200, "response_time_ms": 25.0, "available": True, "error": None},
        "ssl_certificates": {
            "website": {"id": "website", "label": "Public Website SSL", "status": "HEALTHY", "domain": "zigfeds.zusan.in", "days_remaining": 89, "verified": True},
            "mqtt_broker": {"id": "mqtt_broker", "label": "MQTT Broker TLS (Internal CA)", "status": "HEALTHY", "domain": "mqtt-broker", "days_remaining": 800, "verified": True},
        },
    }
    fake_snap = {"available": False, "stale": False, "status": "UNKNOWN", "age_seconds": None, "updated_at": None, "host": None, "docker": [], "docker_status": "UNKNOWN", "host_errors": [], "docker_errors": [], "error": "missing"}

    with patch.object(monitoring_service.redis_queue, "get_queue_status", return_value=fake_queue), \
         patch.object(monitoring_service, "get_redis_runtime_info", return_value={"used_memory_human": "2.1M"}), \
         patch.object(monitoring_service.mqtt_client, "get_mqtt_status", return_value=fake_mqtt), \
         patch.object(monitoring_service, "_run_external_checks_parallel", return_value=fake_ext), \
         patch.object(monitoring_service.health_monitor, "read_host_snapshot", return_value=fake_snap):
        data = monitoring_service.collect_system_monitoring(fake_db)

    assert data["redis"]["consumer_lag"] == 1
    assert data["postgresql"]["response_time_ms"] is not None
    assert data["ssl_certificates"]["website"]["domain"] == "zigfeds.zusan.in"
    assert data["ssl_certificates"]["mqtt_broker"]["domain"] == "mqtt-broker"
    assert len(data["components"]) == 12
    # Missing host snapshot must NOT falsely claim overall HEALTHY
    assert data["overall"]["status"] == "WARNING"
    serialized = json.dumps(data).lower()
    for secret_word in ("password", "private_key", "jwt_secret", "begin private key"):
        assert secret_word not in serialized
