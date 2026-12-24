from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import time
from threading import Lock
from typing import Any

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.db.database import engine
from app.services import health_monitor, mqtt_client, redis_queue
from app.services.ws_manager import ws_manager

_api_lock = Lock()
_api_requests = 0
_api_errors = 0
_api_total_ms = 0.0
_started_at = time.time()


def record_api_request(duration_ms: float, status_code: int) -> None:
    global _api_requests, _api_errors, _api_total_ms
    with _api_lock:
        _api_requests += 1
        _api_total_ms += max(0.0, duration_ms)
        if status_code >= 500:
            _api_errors += 1


def get_api_metrics() -> dict[str, Any]:
    with _api_lock:
        reqs = _api_requests
        errs = _api_errors
        avg_ms = round(_api_total_ms / reqs, 2) if reqs > 0 else 0.0
        err_rate = round((errs / reqs) * 100.0, 2) if reqs > 0 else 0.0
    api_state = health_monitor.STATUS_HEALTHY
    if err_rate >= 10.0:
        api_state = health_monitor.STATUS_CRITICAL
    elif err_rate >= 2.0 or avg_ms >= 2000.0:
        api_state = health_monitor.STATUS_WARNING
    return {
        "status": "healthy",
        "health_status": api_state,
        "uptime_seconds": int(time.time() - _started_at),
        "request_count": reqs,
        "error_count": errs,
        "error_rate_percent": err_rate,
        "avg_response_ms": avg_ms,
        "websocket_connections": ws_manager.active_count(),
    }


def get_redis_runtime_info() -> dict[str, Any]:
    info: dict[str, Any] = {
        "used_memory_human": None,
        "maxmemory_human": None,
        "maxmemory_policy": None,
        "aof_enabled": None,
        "rdb_last_bgsave_status": None,
    }
    try:
        r = redis_queue.get_redis_client()
        mem = r.info("memory") or {}
        pers = r.info("persistence") or {}
        info["used_memory_human"] = mem.get("used_memory_human")
        info["maxmemory_human"] = mem.get("maxmemory_human")
        info["maxmemory_policy"] = mem.get("maxmemory_policy")
        info["aof_enabled"] = bool(pers.get("aof_enabled", 0))
        info["rdb_last_bgsave_status"] = pers.get("rdb_last_bgsave_status")
    except Exception:
        pass
    return info


def get_postgres_metrics(db: Session) -> dict[str, Any]:
    connected = False
    response_time_ms = None
    error = None
    t0 = time.perf_counter()
    try:
        db.execute(text("SELECT 1"))
        connected = True
        response_time_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    except Exception as exc:
        connected = False
        response_time_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        error = str(exc)[:200]

    pool_info: dict[str, Any] = {}
    try:
        pool = engine.pool
        pool_info = {
            "size": pool.size() if hasattr(pool, "size") else None,
            "checked_out": pool.checkedout() if hasattr(pool, "checkedout") else None,
            "overflow": pool.overflow() if hasattr(pool, "overflow") else None,
        }
    except Exception:
        pass

    if not connected:
        health_status = health_monitor.STATUS_OFFLINE
    elif response_time_ms is not None and response_time_ms >= 500.0:
        health_status = health_monitor.STATUS_WARNING
    else:
        health_status = health_monitor.STATUS_HEALTHY

    return {
        "connected": connected,
        "status": "connected" if connected else "disconnected",
        "health_status": health_status,
        "response_time_ms": response_time_ms,
        "error": error,
        "pool": pool_info,
    }


def _run_external_checks_parallel(force_refresh: bool) -> dict[str, Any]:
    with ThreadPoolExecutor(max_workers=3) as pool:
        f_web = pool.submit(health_monitor.check_website_availability, force_refresh=force_refresh)
        f_web_ssl = pool.submit(
            health_monitor.check_ssl_certificate,
            cert_id="website",
            label="Public Website SSL",
            host=health_monitor.settings.MONITOR_WEB_SSL_HOST,
            port=health_monitor.settings.MONITOR_WEB_SSL_PORT,
            termination="Apache HTTPS Reverse Proxy (port 443)",
            ca_certs=None,
            check_hostname=True,
            tls_enabled=True,
            force_refresh=force_refresh,
        )
        f_mqtt_ssl = pool.submit(
            health_monitor.check_ssl_certificate,
            cert_id="mqtt_broker",
            label="MQTT Broker TLS (Internal CA)",
            host=health_monitor.settings.MQTT_BROKER_HOST,
            port=health_monitor.settings.MQTT_BROKER_PORT,
            termination="Mosquitto MQTT Broker (port 8883)",
            ca_certs=(health_monitor.settings.MQTT_CA_CERTS.strip() or None),
            check_hostname=(not health_monitor.settings.MQTT_TLS_INSECURE),
            tls_enabled=bool(health_monitor.settings.MQTT_TLS_ENABLED),
            force_refresh=force_refresh,
        )
        return {
            "website": f_web.result(),
            "ssl_certificates": {
                "website": f_web_ssl.result(),
                "mqtt_broker": f_mqtt_ssl.result(),
            },
        }


def collect_system_monitoring(db: Session, *, force_refresh: bool = False) -> dict[str, Any]:
    checked_at = datetime.now(timezone.utc).isoformat()
    try:
        queue_status = redis_queue.get_queue_status()
    except Exception:
        queue_status = {
            "redis": {"connected": False, "status": "disconnected"},
            "active_queue_count": 0,
            "unread_count": 0,
            "pending_count": 0,
            "stream_length": 0,
            "dlq_length": 0,
            "oldest_pending_age_ms": 0,
            "avg_processing_ms": 0,
            "alert_level": "normal",
            "thresholds": {},
            "worker": {},
            "metrics": {},
        }
    mqtt_status = mqtt_client.get_mqtt_status()
    redis_runtime = get_redis_runtime_info()
    pg_metrics = get_postgres_metrics(db)
    api_metrics = get_api_metrics()
    host_snapshot = health_monitor.read_host_snapshot()
    external = _run_external_checks_parallel(force_refresh=force_refresh)

    metrics = queue_status.get("metrics", {}) or {}
    proc_epoch_ms = int(metrics.get("last_processed_epoch_ms", 0) or 0)
    last_processed_at = (
        datetime.fromtimestamp(proc_epoch_ms / 1000.0, tz=timezone.utc).isoformat()
        if proc_epoch_ms > 0
        else None
    )
    processing_failures = int(metrics.get("validation_rejections", 0) or 0) + int(metrics.get("dlq_messages", 0) or 0)

    redis_info = queue_status.get("redis", {}) or {}
    redis_connected = bool(redis_info.get("connected"))
    alert_level = str(queue_status.get("alert_level", "normal") or "normal").lower()
    if not redis_connected:
        redis_health_status = health_monitor.STATUS_OFFLINE
    elif alert_level == "critical":
        redis_health_status = health_monitor.STATUS_CRITICAL
    elif alert_level == "warning" or int(queue_status.get("dlq_length", 0) or 0) > 0:
        redis_health_status = health_monitor.STATUS_WARNING
    else:
        redis_health_status = health_monitor.STATUS_HEALTHY

    worker_info = queue_status.get("worker", {}) or {}
    if worker_info.get("paused"):
        worker_health_status = health_monitor.STATUS_WARNING
    elif worker_info.get("alive"):
        worker_health_status = health_monitor.STATUS_HEALTHY
    elif not redis_connected:
        worker_health_status = health_monitor.STATUS_UNKNOWN
    else:
        worker_health_status = health_monitor.STATUS_OFFLINE

    mqtt_connected = bool(mqtt_status.get("connected"))
    mqtt_subscribed = mqtt_status.get("subscribed") is not False
    mqtt_manual = bool(
        mqtt_status.get("manually_disconnected")
        or mqtt_status.get("last_disconnect_reason") == "manually_disconnected"
    )
    mqtt_tls_ok = (not mqtt_status.get("tls_enabled")) or (mqtt_status.get("tls_verified") is not False)
    if not mqtt_connected:
        mqtt_broker_status = health_monitor.STATUS_WARNING if mqtt_manual else health_monitor.STATUS_OFFLINE
        mqtt_sub_status = health_monitor.STATUS_WARNING if mqtt_manual else health_monitor.STATUS_OFFLINE
    else:
        mqtt_broker_status = health_monitor.STATUS_HEALTHY if mqtt_tls_ok else health_monitor.STATUS_WARNING
        mqtt_sub_status = health_monitor.STATUS_HEALTHY if mqtt_subscribed else health_monitor.STATUS_WARNING

    ws_status_val = health_monitor.STATUS_HEALTHY

    web_ssl = external["ssl_certificates"]["website"]
    mqtt_ssl = external["ssl_certificates"]["mqtt_broker"]
    website = external["website"]

    components = [
        {
            "id": "api",
            "name": "FastAPI API",
            "status": api_metrics["health_status"],
            "summary": f"{api_metrics['avg_response_ms']} ms avg · {api_metrics['error_rate_percent']}% 5xx",
            "error": None if api_metrics["health_status"] == health_monitor.STATUS_HEALTHY else f"5xx rate {api_metrics['error_rate_percent']}%, avg {api_metrics['avg_response_ms']} ms",
        },
        {
            "id": "mqtt_broker",
            "name": "MQTT Broker & TLS",
            "status": mqtt_broker_status,
            "summary": f"{mqtt_status.get('broker_host')}:{mqtt_status.get('broker_port')}",
            "error": mqtt_status.get("last_disconnect_reason") or None,
        },
        {
            "id": "mqtt_subscriber",
            "name": "MQTT Subscriber",
            "status": mqtt_sub_status,
            "summary": "Subscribed" if (mqtt_connected and mqtt_subscribed) else ("Disconnected" if not mqtt_connected else "Not subscribed"),
            "error": None if (mqtt_connected and mqtt_subscribed) else (mqtt_status.get("last_disconnect_reason") or "Subscription inactive"),
        },
        {
            "id": "worker",
            "name": "Background Worker",
            "status": worker_health_status,
            "summary": f"{worker_info.get('consumer') or 'worker-1'} · {'Paused' if worker_info.get('paused') else ('Online' if worker_info.get('alive') else 'Offline')}",
            "error": None if worker_health_status == health_monitor.STATUS_HEALTHY else ("Paused by operator" if worker_info.get("paused") else "No live worker heartbeat"),
        },
        {
            "id": "redis",
            "name": "Redis Queue & Stream",
            "status": redis_health_status,
            "summary": f"len={queue_status.get('stream_length', 0)} · pending={queue_status.get('pending_count', 0)} · lag={queue_status.get('unread_count', 0)}",
            "error": None if redis_health_status == health_monitor.STATUS_HEALTHY else (
                "Redis disconnected" if not redis_connected else f"alert_level={alert_level}, dlq={queue_status.get('dlq_length', 0)}"
            ),
        },
        {
            "id": "postgresql",
            "name": "PostgreSQL Database",
            "status": pg_metrics["health_status"],
            "summary": f"{pg_metrics['response_time_ms']} ms ping" if pg_metrics["response_time_ms"] is not None else "Disconnected",
            "error": pg_metrics["error"],
        },
        {
            "id": "websocket",
            "name": "WebSocket Live Bus",
            "status": ws_status_val,
            "summary": f"{api_metrics['websocket_connections']} active client(s)",
            "error": None,
        },
        {
            "id": "docker",
            "name": "Docker Containers",
            "status": host_snapshot["docker_status"],
            "summary": f"{len(host_snapshot['docker'])} container(s) tracked" if host_snapshot["docker"] else "Agent snapshot unavailable",
            "error": "; ".join(host_snapshot.get("docker_errors") or []) or (None if host_snapshot["docker"] else host_snapshot.get("error")),
        },
        {
            "id": "ec2_host",
            "name": "EC2 Host Resources",
            "status": host_snapshot["status"],
            "summary": (
                f"CPU {host_snapshot['host']['cpu']['percent']}% · RAM {host_snapshot['host']['memory']['percent']}% · Disk {host_snapshot['host']['disk']['percent']}%"
                if host_snapshot.get("host") and not host_snapshot.get("stale")
                else ("Snapshot stale" if host_snapshot.get("stale") else "Agent snapshot unavailable")
            ),
            "error": "; ".join(host_snapshot.get("host_errors") or []) or (None if (host_snapshot.get("host") and not host_snapshot.get("stale")) else host_snapshot.get("error")),
        },
        {
            "id": "website",
            "name": "Frontend Website",
            "status": website["status"],
            "summary": f"HTTP {website['http_code']} · {website['response_time_ms']} ms" if website.get("http_code") else (website.get("error") or "Unreachable"),
            "error": website.get("error"),
        },
        {
            "id": "ssl_website",
            "name": "Website SSL Certificate",
            "status": web_ssl["status"],
            "summary": f"{web_ssl['days_remaining']} days remaining" if web_ssl.get("days_remaining") is not None else (web_ssl.get("error") or "Unknown"),
            "error": web_ssl.get("error"),
        },
        {
            "id": "ssl_mqtt",
            "name": "MQTT Broker TLS Certificate",
            "status": mqtt_ssl["status"],
            "summary": f"{mqtt_ssl['days_remaining']} days remaining" if mqtt_ssl.get("days_remaining") is not None else (mqtt_ssl.get("error") or "Unknown"),
            "error": mqtt_ssl.get("error"),
        },
    ]

    overall = health_monitor.rollup_overall_status([c["status"] for c in components])

    return {
        "checked_at": checked_at,
        "overall": overall,
        "components": components,
        "api": api_metrics,
        "emqx": mqtt_status,
        "mqtt": {
            **mqtt_status,
            "health_status": mqtt_broker_status,
            "subscriber_status": mqtt_sub_status,
        },
        "redis": {
            **redis_info,
            **redis_runtime,
            "health_status": redis_health_status,
            "stream_name": queue_status.get("stream_name"),
            "active_queue_count": queue_status.get("active_queue_count", 0),
            "pending_count": queue_status.get("pending_count", 0),
            "consumer_lag": queue_status.get("unread_count", 0),
            "unread_count": queue_status.get("unread_count", 0),
            "stream_length": queue_status.get("stream_length", 0),
            "dlq_length": queue_status.get("dlq_length", 0),
            "oldest_pending_age_ms": queue_status.get("oldest_pending_age_ms", 0),
            "alert_level": queue_status.get("alert_level", "normal"),
            "thresholds": queue_status.get("thresholds", {}),
        },
        "worker": {
            **worker_info,
            "health_status": worker_health_status,
            "avg_processing_ms": queue_status.get("avg_processing_ms", 0),
            "last_message_processed_at": last_processed_at,
            "processing_failures": processing_failures,
            "metrics": metrics,
        },
        "postgresql": {
            **pg_metrics,
            "committed_inserts": metrics.get("db_inserts", 0),
            "duplicates_skipped": metrics.get("duplicates_skipped", 0),
        },
        "websocket": {
            "health_status": ws_status_val,
            "active_clients": api_metrics["websocket_connections"],
            "event_channel": "camera:events",
        },
        "website": website,
        "ssl_certificates": external["ssl_certificates"],
        "host": {
            "available": host_snapshot["available"],
            "stale": host_snapshot["stale"],
            "status": host_snapshot["status"],
            "age_seconds": host_snapshot["age_seconds"],
            "updated_at": host_snapshot["updated_at"],
            "error": host_snapshot.get("error"),
            **(host_snapshot["host"] or {}),
        },
        "containers": host_snapshot["docker"],
        "containers_status": host_snapshot["docker_status"],
    }
