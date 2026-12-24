import json
from unittest.mock import MagicMock

from deploy.monitoring import system_monitor_agent as agent


def test_parse_meminfo_and_net_dev_and_uptime():
    mem = agent.parse_meminfo(
        "MemTotal:       4096000 kB\nMemFree:         512000 kB\nMemAvailable:   2048000 kB\n"
    )
    assert mem["total_mb"] == 4000.0
    assert mem["available_mb"] == 2000.0
    assert mem["used_mb"] == 2000.0
    assert mem["percent"] == 50.0

    net = agent.parse_net_dev(
        "Inter-|   Receive\n"
        " face |bytes packets errs drop fifo frame compressed multicast|bytes packets\n"
        "    lo: 999999 0 0 0 0 0 0 0 999999 0 0 0 0 0 0 0\n"
        "  eth0: 1048576 10 0 0 0 0 0 0 2097152 20 0 0 0 0 0 0\n"
    )
    assert net["rx_mb"] == 1.0
    assert net["tx_mb"] == 2.0
    assert agent.format_uptime(90061) == "1d 1h 1m"


def test_alert_evaluator_alert_and_recovery_transitions():
    ev = agent.AlertEvaluator(cpu_warn=90.0, mem_warn=90.0, disk_warn=85.0)
    host_ok = {"cpu": {"percent": 20.0}, "memory": {"percent": 40.0}, "disk": {"percent": 50.0}}
    docker_ok = {
        "prod_login_api": {"status": "running", "health": "healthy"},
    }
    svc_ok = {"api": {"status": "healthy"}}

    events, active = ev.evaluate(host_ok, docker_ok, svc_ok)
    assert events == []
    assert active == []

    # Trigger CPU alert + container unhealthy alert
    host_bad = {"cpu": {"percent": 95.0}, "memory": {"percent": 40.0}, "disk": {"percent": 50.0}}
    docker_bad = {"prod_login_api": {"status": "running", "health": "unhealthy"}}
    events2, active2 = ev.evaluate(host_bad, docker_bad, svc_ok)
    assert {e["event"] for e in events2} == {"alert"}
    assert {a["alert_id"] for a in active2} == {"host_cpu_high", "container_prod_login_api"}

    # Repeated bad state does not spam duplicate alert events
    events3, _ = ev.evaluate(host_bad, docker_bad, svc_ok)
    assert events3 == []

    # Recovery emits recovery transitions and clears active alerts
    events4, active4 = ev.evaluate(host_ok, docker_ok, svc_ok)
    assert {e["event"] for e in events4} == {"recovery"}
    assert active4 == []


def test_publish_snapshot_uses_expected_topics_and_retain_flags():
    mock_client = MagicMock()
    host = {"cpu": {"percent": 12.3}, "memory": {"percent": 45.6}}
    docker = {"prod_login_api": {"status": "running", "health": "healthy"}}
    services = {"api": {"status": "healthy"}}
    events = [{"event": "alert", "alert_id": "test_1", "message": "Test alert"}]
    active = [{"alert_id": "test_1", "message": "Test alert"}]

    agent.publish_snapshot(mock_client, host, docker, services, events, active)
    calls = {call.args[0]: (json.loads(call.args[1]), call.kwargs.get("retain")) for call in mock_client.publish.call_args_list}

    assert calls["system/monitoring/host/cpu"][1] is True
    assert calls["system/monitoring/host/memory"][1] is True
    assert calls["system/monitoring/docker/prod_login_api"][1] is True
    assert calls["system/monitoring/services/api"][1] is True
    assert calls["system/monitoring/alerts/active"][1] is True
    assert calls["system/monitoring/alerts"][1] is False


def test_write_redis_snapshot_uses_setex_and_handles_errors():
    ok_proc = MagicMock(returncode=0)
    mock_runner = MagicMock(return_value=ok_proc)
    assert agent.write_redis_snapshot(
        {"cpu": {"percent": 11.1}},
        {"prod_login_api": {"status": "running", "health": "healthy", "restarts": 0}},
        {"api": {"status": "healthy"}},
        [],
        redis_container="prod_login_redis",
        redis_key="system:monitoring:host_snapshot",
        ttl_seconds=90,
        runner=mock_runner,
    ) is True
    cmd = mock_runner.call_args.args[0]
    assert cmd == ["docker", "exec", "-i", "prod_login_redis", "redis-cli", "-x", "SETEX", "system:monitoring:host_snapshot", "90"]
    payload = json.loads(mock_runner.call_args.kwargs["input"])
    assert payload["host"]["cpu"]["percent"] == 11.1
    assert "updated_at" in payload

    fail_runner = MagicMock(return_value=MagicMock(returncode=1))
    assert agent.write_redis_snapshot({}, {}, {}, [], runner=fail_runner) is False
