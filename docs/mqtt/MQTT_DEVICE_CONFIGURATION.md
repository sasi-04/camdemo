# Physical Validator MQTT Device Configuration Guide

> **Hardware Verification Status:** Physical validator device access is currently **PENDING / BLOCKED**. Server-side preparation on EC2 (`13.60.166.237:8883`) is complete; complete the hardware steps below when devices arrive.

## 1. Per-Device Provisioning Settings (Example: Bus `101`)

| Setting | Bus `101` Device | Bus `102` Device | Notes |
|---|---|---|---|
| **Broker Host** | `13.60.166.237` | `13.60.166.237` | Public EC2 IP (included in `server.crt` IP SAN) |
| **Port / Protocol** | `8883` / MQTT 3.1.1 over TLS | `8883` / MQTT 3.1.1 over TLS | TLS 1.2 minimum; port `1883` disabled |
| **CA Certificate** | `CameraControl-Prod-CA` (`ca.crt`) | `CameraControl-Prod-CA` (`ca.crt`) | Provision **public `ca.crt` ONLY** (never `ca.key` or `server.key`) |
| **TLS Verification** | **Enabled** (`CERT_REQUIRED`) | **Enabled** (`CERT_REQUIRED`) | Ensure device RTC/NTP clock is synced (`>= Dec 2026`) |
| **Username** | `mqtt_validator_101` | `mqtt_validator_102` | Password from EC2 `/opt/camera-control/mqtt/prod/.credentials.env` |
| **Unique Client ID** | `cam-device-validator-101` | `cam-device-validator-102` | Must be unique per physical unit |
| **Validation Publish Topic** | `bus/101/passenger/validation` | `bus/102/passenger/validation` | Concrete bus ID only; never `+` |
| **QoS / Retain** | `QoS 1` / `Retain = false` | `QoS 1` / `Retain = false` | Preserves delivery order & avoids stale replays |
| **Keep Alive** | `60` seconds | `60` seconds | Balanced for cellular LTE links |

## 2. Supported Validation Payload Format

```text
<3-char status><3-char bus_id>#<passenger_name>#<username>
```
- Valid ticket example (`Bus 101`): `201101#Passenger Name#passenger_username`
- Rejected scan example (`Bus 101`): `301101#Unknown User#scan_username`

## 3. Reserved Telemetry Topics (Already Permitted in `acl.prod`)
- `bus/101/device/heartbeat` (Publish)
- `bus/101/device/status` (Publish)
- `bus/101/device/error` (Publish)
- `bus/101/passenger/ack` (Subscribe — requires future backend ACK publisher confirmation from lead)

## 4. Onboarding Checklist When Physical Device Arrives
1. Verify device RTC/NTP time and flash `CameraControl-Prod-CA` (`ca.crt`, SHA-256 `CC:5E:69:0B:...`).
2. Configure `mqtt_validator_<bus_id>` + `cam-device-validator-<bus_id>`.
3. Connect to `13.60.166.237:8883` and check `docker logs prod_mqtt_broker` for `New client connected ... as cam-device-validator-101`.
4. Scan BLE ticket on isolated test user / test bus, verify message in `CAM Production Monitor` (`bus/#`), worker log, PostgreSQL, and WebSocket UI.
5. Test LTE disconnect/reconnect offline buffering and confirm no duplicate Client ID collisions with multiple devices.
