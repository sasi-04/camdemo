#!/usr/bin/env python3
"""
Lightweight Host + Docker + Service MQTT Monitoring Agent for Camera Control Production.

Publishes real system metrics, container health, service checks, and alert/recovery events
under `system/monitoring/#` over verified TLS (port 8883) using `mqtt_monitor_prod` with
unique client ID `cam-system-monitor-prod`.

No secrets are ever logged or published.
"""

from __future__ import annotations

import json
import logging
import os
import shutil
import signal
import socket
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from threading import Event
from typing import Any, Callable, Optional

import paho.mqtt.client as mqtt

logger = logging.getLogger("cam_system_monitor")

MONITORED_CONTAINERS = (
    "prod_login_api",
    "prod_login_worker",
    "prod_mqtt_broker",
    "prod_login_database",
    "prod_login_redis",
)

TOPIC_PREFIX = "system/monitoring"


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def load_credentials(path: str) -> dict[str, str]:
    values: dict[str, str] = {}
    with open(path, "r", encoding="utf-8") as fh:
        for raw in fh:
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, val = line.split("=", 1)
            values[key.strip()] = val.strip().strip('"').strip("'")
    return values


def _read_cpu_totals(proc_stat_path: str = "/proc/stat") -> tuple[int, int]:
    with open(proc_stat_path, "r", encoding="utf-8") as fh:
        first = fh.readline().split()
    nums = [int(x) for x in first[1:]]
    idle = nums[3] + (nums[4] if len(nums) > 4 else 0)
    total = sum(nums)
    return idle, total


def parse_meminfo(text: str) -> dict[str, Any]:
    fields: dict[str, int] = {}
    for line in text.splitlines():
        if ":" not in line:
            continue
        k, v = line.split(":", 1)
        parts = v.strip().split()
        if parts and parts[0].isdigit():
            fields[k.strip()] = int(parts[0])  # KiB
    total_kb = fields.get("MemTotal", 0)
    avail_kb = fields.get("MemAvailable", fields.get("MemFree", 0))
    used_kb = max(0, total_kb - avail_kb)
    pct = round((used_kb / total_kb) * 100.0, 2) if total_kb > 0 else 0.0
    return {
        "total_mb": round(total_kb / 1024.0, 1),
        "used_mb": round(used_kb / 1024.0, 1),
        "available_mb": round(avail_kb / 1024.0, 1),
        "percent": pct,
    }


def parse_net_dev(text: str) -> dict[str, Any]:
    rx_total = 0
    tx_total = 0
    for line in text.splitlines()[2:]:
        if ":" not in line:
            continue
        iface, data = line.split(":", 1)
        if iface.strip() == "lo":
            continue
        cols = data.split()
        if len(cols) >= 9:
            rx_total += int(cols[0])
            tx_total += int(cols[8])
    return {
        "rx_bytes": rx_total,
        "tx_bytes": tx_total,
        "rx_mb": round(rx_total / (1024.0 * 1024.0), 2),
        "tx_mb": round(tx_total / (1024.0 * 1024.0), 2),
    }


def format_uptime(seconds: float) -> str:
    secs = int(max(0, seconds))
    days, rem = divmod(secs, 86400)
    hours, rem = divmod(rem, 3600)
    mins, _ = divmod(rem, 60)
    return f"{days}d {hours}h {mins}m"


class HostMetricsCollector:
    def __init__(self) -> None:
        self._prev_cpu: Optional[tuple[int, int]] = None

    def collect(self) -> dict[str, dict[str, Any]]:
        now = utc_now_iso()
        # CPU
        idle, total = _read_cpu_totals()
        cpu_pct = 0.0
        if self._prev_cpu is not None:
            d_idle = idle - self._prev_cpu[0]
            d_total = total - self._prev_cpu[1]
            if d_total > 0:
                cpu_pct = round((1.0 - (d_idle / d_total)) * 100.0, 2)
        self._prev_cpu = (idle, total)
        load1, load5, load15 = os.getloadavg()
        cpu = {
            "percent": cpu_pct,
            "cores": os.cpu_count() or 1,
            "load_1m": round(load1, 2),
            "load_5m": round(load5, 2),
            "load_15m": round(load15, 2),
            "updated_at": now,
        }

        # Memory
        with open("/proc/meminfo", "r", encoding="utf-8") as fh:
            mem = {**parse_meminfo(fh.read()), "updated_at": now}

        # Disk
        usage = shutil.disk_usage("/")
        disk_pct = round((usage.used / usage.total) * 100.0, 2) if usage.total > 0 else 0.0
        disk = {
            "path": "/",
            "total_gb": round(usage.total / (1024.0 ** 3), 2),
            "used_gb": round(usage.used / (1024.0 ** 3), 2),
            "free_gb": round(usage.free / (1024.0 ** 3), 2),
            "percent": disk_pct,
            "updated_at": now,
        }

        # Network
        with open("/proc/net/dev", "r", encoding="utf-8") as fh:
            net = {**parse_net_dev(fh.read()), "updated_at": now}

        # Uptime
        with open("/proc/uptime", "r", encoding="utf-8") as fh:
            up_secs = float(fh.read().split()[0])
        uptime = {
            "uptime_seconds": int(up_secs),
            "uptime_human": format_uptime(up_secs),
            "hostname": socket.gethostname(),
            "updated_at": now,
        }

        return {
            "cpu": cpu,
            "memory": mem,
            "disk": disk,
            "network": net,
            "uptime": uptime,
        }


def parse_docker_stats_lines(stdout: str) -> dict[str, dict[str, str]]:
    out: dict[str, dict[str, str]] = {}
    for line in stdout.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            obj = json.loads(line)
            name = str(obj.get("Name", "")).lstrip("/")
            if name:
                out[name] = {
                    "cpu_percent": str(obj.get("CPUPerc", "")).replace("%", "").strip(),
                    "mem_usage": str(obj.get("MemUsage", "")).strip(),
                    "mem_percent": str(obj.get("MemPerc", "")).replace("%", "").strip(),
                }
        except Exception:
            continue
    return out


def collect_docker_metrics(
    containers: tuple[str, ...] = MONITORED_CONTAINERS,
    runner: Callable[..., subprocess.CompletedProcess] = subprocess.run,
) -> dict[str, dict[str, Any]]:
    now = utc_now_iso()
    stats_map: dict[str, dict[str, str]] = {}
    try:
        st_res = runner(
            ["docker", "stats", "--no-stream", "--format", "{{json .}}", *containers],
            capture_output=True, text=True, timeout=15,
        )
        if st_res.returncode == 0:
            stats_map = parse_docker_stats_lines(st_res.stdout)
    except Exception:
        logger.debug("docker stats failed", exc_info=True)

    results: dict[str, dict[str, Any]] = {}
    for name in containers:
        info: dict[str, Any] = {
            "name": name,
            "status": "unknown",
            "health": "unknown",
            "restarts": 0,
            "cpu_percent": None,
            "mem_usage": None,
            "mem_percent": None,
            "updated_at": now,
        }
        try:
            ins = runner(
                [
                    "docker", "inspect",
                    "--format", "{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}|{{.RestartCount}}",
                    name,
                ],
                capture_output=True, text=True, timeout=10,
            )
            if ins.returncode == 0:
                parts = ins.stdout.strip().split("|")
                if len(parts) == 3:
                    info["status"] = parts[0]
                    info["health"] = parts[1]
                    info["restarts"] = int(parts[2]) if parts[2].isdigit() else 0
            else:
                info["status"] = "missing"
                info["health"] = "missing"
        except Exception:
            logger.debug("docker inspect failed for %s", name, exc_info=True)

        st = stats_map.get(name)
        if st:
            try:
                info["cpu_percent"] = float(st["cpu_percent"])
            except ValueError:
                info["cpu_percent"] = st["cpu_percent"] or None
            info["mem_usage"] = st["mem_usage"] or None
            try:
                info["mem_percent"] = float(st["mem_percent"])
            except ValueError:
                info["mem_percent"] = st["mem_percent"] or None
        results[name] = info
    return results


def collect_service_health(
    docker_metrics: dict[str, dict[str, Any]],
    health_url: str = "http://127.0.0.1:8000/health",
) -> dict[str, dict[str, Any]]:
    now = utc_now_iso()
    api_info: dict[str, Any] = {
        "status": "unhealthy",
        "http_code": None,
        "database": "unknown",
        "redis": "unknown",
        "mqtt": "unknown",
        "mqtt_subscribed": False,
        "tls_verified": False,
        "updated_at": now,
    }
    try:
        with urllib.request.urlopen(health_url, timeout=5) as resp:
            api_info["http_code"] = resp.status
            body = json.loads(resp.read().decode("utf-8"))
            api_info["status"] = body.get("status", "unknown")
            api_info["database"] = body.get("database", "unknown")
            api_info["redis"] = body.get("redis", "unknown")
            api_info["mqtt"] = body.get("mqtt", "unknown")
            api_info["mqtt_subscribed"] = bool(body.get("mqtt_subscribed", False))
            api_info["tls_verified"] = bool(body.get("tls_verified", False))
    except urllib.error.HTTPError as exc:
        api_info["http_code"] = exc.code
    except Exception:
        api_info["status"] = "unreachable"

    def _svc(container: str, api_field: Optional[str] = None) -> dict[str, Any]:
        c = docker_metrics.get(container, {})
        health = c.get("health", "unknown")
        state = api_info.get(api_field) if api_field else None
        status = "healthy" if health == "healthy" and (state in (None, "connected")) else "degraded"
        if c.get("status") not in ("running",):
            status = "unhealthy"
        return {
            "status": status,
            "container_status": c.get("status", "unknown"),
            "container_health": health,
            "updated_at": now,
        }

    return {
        "api": api_info,
        "postgresql": _svc("prod_login_database", "database"),
        "redis": _svc("prod_login_redis", "redis"),
        "mqtt_broker": _svc("prod_mqtt_broker", "mqtt"),
    }


class AlertEvaluator:
    """Tracks threshold and health alerts and emits only real alert/recovery transitions."""

    def __init__(
        self,
        *,
        cpu_warn: float = 90.0,
        mem_warn: float = 90.0,
        disk_warn: float = 85.0,
    ) -> None:
        self.cpu_warn = cpu_warn
        self.mem_warn = mem_warn
        self.disk_warn = disk_warn
        self.active: dict[str, dict[str, Any]] = {}

    def evaluate(
        self,
        host: dict[str, dict[str, Any]],
        docker: dict[str, dict[str, Any]],
        services: dict[str, dict[str, Any]],
    ) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        now = utc_now_iso()
        current: dict[str, dict[str, Any]] = {}

        if host["cpu"]["percent"] >= self.cpu_warn:
            current["host_cpu_high"] = {
                "alert_id": "host_cpu_high",
                "severity": "warning",
                "message": f"Host CPU usage high: {host['cpu']['percent']}%",
                "timestamp": now,
            }
        if host["memory"]["percent"] >= self.mem_warn:
            current["host_memory_high"] = {
                "alert_id": "host_memory_high",
                "severity": "warning",
                "message": f"Host memory usage high: {host['memory']['percent']}%",
                "timestamp": now,
            }
        if host["disk"]["percent"] >= self.disk_warn:
            current["host_disk_high"] = {
                "alert_id": "host_disk_high",
                "severity": "warning",
                "message": f"Host disk usage high: {host['disk']['percent']}%",
                "timestamp": now,
            }
        for name, info in docker.items():
            if info["status"] != "running" or info["health"] == "unhealthy":
                aid = f"container_{name}"
                current[aid] = {
                    "alert_id": aid,
                    "severity": "critical",
                    "message": f"Container {name} status={info['status']} health={info['health']}",
                    "timestamp": now,
                }
        for svc, info in services.items():
            if info.get("status") not in ("healthy",):
                aid = f"service_{svc}"
                current[aid] = {
                    "alert_id": aid,
                    "severity": "critical",
                    "message": f"Service {svc} status={info.get('status')}",
                    "timestamp": now,
                }

        events: list[dict[str, Any]] = []
        for aid, alert in current.items():
            if aid not in self.active:
                events.append({"event": "alert", **alert})
        for aid, prev in list(self.active.items()):
            if aid not in current:
                events.append({
                    "event": "recovery",
                    "alert_id": aid,
                    "severity": "info",
                    "message": f"Recovered: {prev.get('message', aid)}",
                    "timestamp": now,
                })
        self.active = current
        return events, list(self.active.values())


def build_mqtt_client(
    *,
    host: str,
    port: int,
    username: str,
    password: str,
    client_id: str,
    ca_certs: str,
) -> mqtt.Client:
    client = mqtt.Client(
        callback_api_version=mqtt.CallbackAPIVersion.VERSION2,
        client_id=client_id,
        clean_session=True,
        protocol=mqtt.MQTTv311,
    )
    client.username_pw_set(username, password)
    client.tls_set(
        ca_certs=ca_certs,
        cert_reqs=ssl.CERT_REQUIRED,
        tls_version=ssl.PROTOCOL_TLS_CLIENT,
    )
    client.tls_insecure_set(False)
    client.reconnect_delay_set(min_delay=2, max_delay=30)

    lwt_payload = json.dumps({
        "agent": "cam-system-monitor-prod",
        "status": "offline",
        "hostname": socket.gethostname(),
        "updated_at": utc_now_iso(),
    })
    client.will_set(f"{TOPIC_PREFIX}/agent/status", lwt_payload, qos=1, retain=True)

    def _on_connect(c, _userdata, _flags, reason_code, _properties):
        if reason_code == 0:
            logger.info("Connected to MQTT broker %s:%s as %s (TLS verified)", host, port, client_id)
            online = json.dumps({
                "agent": client_id,
                "status": "online",
                "hostname": socket.gethostname(),
                "updated_at": utc_now_iso(),
            })
            c.publish(f"{TOPIC_PREFIX}/agent/status", online, qos=1, retain=True)
        else:
            logger.error("MQTT connection failed: reason_code=%s", reason_code)

    def _on_disconnect(_c, _userdata, _flags, reason_code, _properties):
        logger.warning("MQTT disconnected: reason_code=%s", reason_code)

    client.on_connect = _on_connect
    client.on_disconnect = _on_disconnect
    return client


def publish_snapshot(
    client: mqtt.Client,
    host: dict[str, dict[str, Any]],
    docker: dict[str, dict[str, Any]],
    services: dict[str, dict[str, Any]],
    alert_events: list[dict[str, Any]],
    active_alerts: list[dict[str, Any]],
) -> None:
    for key, val in host.items():
        client.publish(f"{TOPIC_PREFIX}/host/{key}", json.dumps(val), qos=1, retain=True)
    for name, val in docker.items():
        client.publish(f"{TOPIC_PREFIX}/docker/{name}", json.dumps(val), qos=1, retain=True)
    for svc, val in services.items():
        client.publish(f"{TOPIC_PREFIX}/services/{svc}", json.dumps(val), qos=1, retain=True)
    client.publish(
        f"{TOPIC_PREFIX}/alerts/active",
        json.dumps({"count": len(active_alerts), "alerts": active_alerts, "updated_at": utc_now_iso()}),
        qos=1,
        retain=True,
    )
    for evt in alert_events:
        client.publish(f"{TOPIC_PREFIX}/alerts", json.dumps(evt), qos=1, retain=False)


def write_redis_snapshot(
    host: dict[str, dict[str, Any]],
    docker: dict[str, dict[str, Any]],
    services: dict[str, dict[str, Any]],
    active_alerts: list[dict[str, Any]],
    *,
    redis_container: str = "prod_login_redis",
    redis_key: str = "system:monitoring:host_snapshot",
    ttl_seconds: int = 90,
    runner: Callable[..., subprocess.CompletedProcess] = subprocess.run,
) -> bool:
    """
    Store a sanitized host + Docker snapshot in Redis with a short TTL so the FastAPI
    monitoring dashboard can display real EC2 and container metrics without mounting
    docker.sock or altering MQTT ACLs. No secrets are ever included.
    """
    payload = json.dumps({
        "updated_at": utc_now_iso(),
        "host": host,
        "docker": docker,
        "services": services,
        "alerts": active_alerts,
    })
    try:
        res = runner(
            ["docker", "exec", "-i", redis_container, "redis-cli", "-x", "SETEX", redis_key, str(max(30, int(ttl_seconds)))],
            input=payload,
            capture_output=True,
            text=True,
            timeout=8,
        )
        if res.returncode != 0:
            logger.debug("Redis snapshot write failed: rc=%s", res.returncode)
            return False
        return True
    except Exception:
        logger.debug("Redis snapshot write error", exc_info=True)
        return False


def main() -> int:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s | %(levelname)s | %(name)s | %(message)s",
    )
    creds_path = os.environ.get("MONITOR_CREDENTIALS_FILE", "/opt/camera-control/mqtt/prod/.credentials.env")
    broker_host = os.environ.get("MONITOR_MQTT_HOST", "13.60.166.237")
    broker_port = int(os.environ.get("MONITOR_MQTT_PORT", "8883"))
    ca_certs = os.environ.get("MONITOR_CA_CERTS", "/opt/camera-control/mqtt/prod/certs/ca.crt")
    client_id = os.environ.get("MONITOR_CLIENT_ID", "cam-system-monitor-prod")
    interval = max(5, int(os.environ.get("MONITOR_INTERVAL_SECONDS", "15")))
    health_url = os.environ.get("MONITOR_API_HEALTH_URL", "http://127.0.0.1:8000/health")
    redis_snapshot_enabled = os.environ.get("MONITOR_REDIS_SNAPSHOT_ENABLED", "true").lower() in ("1", "true", "yes")
    redis_container = os.environ.get("MONITOR_REDIS_CONTAINER", "prod_login_redis")
    redis_snapshot_key = os.environ.get("MONITOR_REDIS_SNAPSHOT_KEY", "system:monitoring:host_snapshot")
    redis_snapshot_ttl = int(os.environ.get("MONITOR_REDIS_SNAPSHOT_TTL", "90"))

    creds = load_credentials(creds_path)
    username = creds.get("MQTT_MONITOR_USER", "mqtt_monitor_prod")
    password = creds.get("MQTT_MONITOR_PASSWORD", "")
    if not password:
        logger.error("MQTT_MONITOR_PASSWORD missing in credentials file")
        return 1

    stop_event = Event()

    def _stop(signum, _frame):
        logger.info("Received signal %s; shutting down cleanly", signum)
        stop_event.set()

    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGINT, _stop)

    client = build_mqtt_client(
        host=broker_host,
        port=broker_port,
        username=username,
        password=password,
        client_id=client_id,
        ca_certs=ca_certs,
    )
    client.connect_async(broker_host, broker_port, keepalive=60)
    client.loop_start()

    host_collector = HostMetricsCollector()
    evaluator = AlertEvaluator()

    # Prime CPU baseline
    host_collector.collect()
    time.sleep(0.5)

    try:
        while not stop_event.is_set():
            host = host_collector.collect()
            docker = collect_docker_metrics()
            services = collect_service_health(docker, health_url=health_url)
            events, active = evaluator.evaluate(host, docker, services)
            publish_snapshot(client, host, docker, services, events, active)
            if redis_snapshot_enabled:
                write_redis_snapshot(
                    host, docker, services, active,
                    redis_container=redis_container,
                    redis_key=redis_snapshot_key,
                    ttl_seconds=redis_snapshot_ttl,
                )
            stop_event.wait(timeout=interval)
    finally:
        offline = json.dumps({
            "agent": client_id,
            "status": "offline",
            "hostname": socket.gethostname(),
            "updated_at": utc_now_iso(),
        })
        try:
            client.publish(f"{TOPIC_PREFIX}/agent/status", offline, qos=1, retain=True)
            time.sleep(0.3)
            client.disconnect()
        except Exception:
            pass
        client.loop_stop()
    return 0


if __name__ == "__main__":
    sys.exit(main())
