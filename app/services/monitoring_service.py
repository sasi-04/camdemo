import time
from threading import Lock
from typing import Any

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.db.database import engine
from app.services import mqtt_client, redis_queue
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
    return {
        "status": "healthy",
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
    try:
        db.execute(text("SELECT 1"))
        connected = True
    except Exception:
        connected = False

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

    return {
        "connected": connected,
        "status": "connected" if connected else "disconnected",
        "pool": pool_info,
    }


def collect_system_monitoring(db: Session) -> dict[str, Any]:
    queue_status = redis_queue.get_queue_status()
    mqtt_status = mqtt_client.get_mqtt_status()
    redis_runtime = get_redis_runtime_info()
    pg_metrics = get_postgres_metrics(db)

    return {
        "api": get_api_metrics(),
        "emqx": mqtt_status,
        "redis": {
            **queue_status.get("redis", {}),
            **redis_runtime,
            "stream_name": queue_status.get("stream_name"),
            "active_queue_count": queue_status.get("active_queue_count", 0),
            "pending_count": queue_status.get("pending_count", 0),
            "stream_length": queue_status.get("stream_length", 0),
            "dlq_length": queue_status.get("dlq_length", 0),
            "oldest_pending_age_ms": queue_status.get("oldest_pending_age_ms", 0),
            "alert_level": queue_status.get("alert_level", "normal"),
            "thresholds": queue_status.get("thresholds", {}),
        },
        "worker": {
            **queue_status.get("worker", {}),
            "avg_processing_ms": queue_status.get("avg_processing_ms", 0),
            "metrics": queue_status.get("metrics", {}),
        },
        "postgresql": {
            **pg_metrics,
            "committed_inserts": queue_status.get("metrics", {}).get("db_inserts", 0),
            "duplicates_skipped": queue_status.get("metrics", {}).get("duplicates_skipped", 0),
        },
    }
