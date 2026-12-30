# MQTT Topic Namespace & ACL Guide

## 1. Active & Reserved Topic Namespace

| Topic / Filter | Purpose | Direction | Active Now? |
|---|---|---|---|
| `bus/{bus_id}/passenger/validation` | Concrete publish topic for ticket validation (`201<bus_id>#<name>#<user>` / `301...`) | Device -> Broker -> API | **YES (Active)** |
| `bus/+/passenger/validation` | API subscription filter (`+` wildcard for **SUBSCRIBE only**) | API Subscribe | **YES (Active)** |
| `bus/#` | Monitoring read-only subscription filter | Monitor Subscribe | **YES (Active)** |
| `bus/{bus_id}/device/heartbeat` | Reserved per-device periodic heartbeat telemetry | Device Publish | **ACL Ready** (DB columns `0004` exist; backend writer TBD) |
| `bus/{bus_id}/device/status` | Reserved online/offline/LWT status | Device Publish | **ACL Ready** (Backend subscriber TBD) |
| `bus/{bus_id}/device/error` | Reserved hardware/sensor error reporting | Device Publish | **ACL Ready** (Backend subscriber TBD) |
| `bus/{bus_id}/passenger/ack` | Reserved application validation ACK/response | Device Subscribe | **ACL Ready** (Not yet published by backend) |

> **Critical Rule:** `+` and `#` are strictly **forbidden** in MQTT `PUBLISH` topics. Mosquitto disconnects any client publishing to `bus/+/passenger/validation` (`Protocol error`). Always publish to a concrete topic such as `bus/101/passenger/validation` or `bus/999/passenger/validation`.

## 2. Exact ACL Policies

- **Local ACL File:** [mqtt/local/acl](file:///D:/login%20docker%20demo/mqtt/local/acl)
- **Production ACL Template / Host File:** [deploy/mqtt/acl.prod](file:///D:/login%20docker%20demo/deploy/mqtt/acl.prod) -> `/opt/camera-control/mqtt/prod/acl` (`0600`, `1883:1883`)

### Enforcement Notes in Mosquitto 2.0
- `allow_anonymous false` + `acl_file` enforces **default deny**.
- Any client without a matching `topic read` or `topic write` rule is blocked from publishing (`write`) and blocked from receiving messages (`read`, including `$SYS/#` and cross-bus topics).
- Monitoring users (`mqtt_monitor_local`, `mqtt_monitor_prod`) have `topic read bus/#` only — zero publish permissions and zero `$SYS/#` visibility.
- Test users (`mqtt_test_local`, `mqtt_test_prod`) are scoped strictly to `topic write bus/999/passenger/validation`.
