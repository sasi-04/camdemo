# MQTT User & Credential Inventory

> **Security Policy:** Passwords are 36-character randomly generated strings hashed with PBKDF2-SHA512 inside Mosquitto `passwd` files (`chmod 600` on EC2, gitignored everywhere). **Actual secrets are never stored in documentation or Git.**

## 1. Local Environment Accounts (`D:\login docker demo`)

| Username | Role / Responsibility | Client ID Convention | Publish Allowed | Subscribe Allowed | Local Secret Storage |
|---|---|---|---|---|---|
| `mqtt_api_local` | FastAPI backend subscriber | `cam-api-local` | Denied | `bus/+/passenger/validation` | `.env` (`MQTT_PASSWORD`), `mqtt/local/.credentials.env`, `mqtt/local/passwd` |
| `mqtt_validator_local` | Local validator simulator | `cam-validator-local-001` | `bus/+/passenger/validation` | `bus/+/passenger/ack` | `mqtt/local/.credentials.env`, `mqtt/local/passwd` |
| `mqtt_monitor_local` | Read-only MQTT Explorer monitor | `cam-monitor-local` | Denied | `bus/#` | `mqtt/local/.credentials.env`, `mqtt/local/passwd` |
| `mqtt_test_local` | Dedicated synthetic test publisher | `cam-test-publisher-local` | `bus/999/passenger/validation` | Denied | `mqtt/local/.credentials.env`, `mqtt/local/passwd` |

## 2. Production EC2 Accounts (`13.60.166.237`, `/opt/camera-control`)

| Username | Role / Responsibility | Client ID Convention | Publish Allowed | Subscribe Allowed | EC2 Secret Storage (`chmod 600`) |
|---|---|---|---|---|---|
| `mqtt_api_prod` | Production FastAPI backend subscriber | `cam-api-prod` | Denied | `bus/+/passenger/validation` | `/opt/camera-control/.env.prod`, `/opt/camera-control/mqtt/prod/.credentials.env`, `passwd` |
| `mqtt_validator_prod` | General validator / fleet fallback | `cam-validator-prod-001` | `bus/+/passenger/validation` | `bus/+/passenger/ack` | `/opt/camera-control/mqtt/prod/.credentials.env`, `passwd` |
| `mqtt_validator_101` | Physical validator unit on Bus 101 | `cam-device-validator-101` | `bus/101/passenger/validation`, `bus/101/device/{heartbeat,status,error}` | `bus/101/passenger/ack` | `/opt/camera-control/mqtt/prod/.credentials.env`, `passwd` |
| `mqtt_validator_102` | Physical validator unit on Bus 102 | `cam-device-validator-102` | `bus/102/passenger/validation`, `bus/102/device/{heartbeat,status,error}` | `bus/102/passenger/ack` | `/opt/camera-control/mqtt/prod/.credentials.env`, `passwd` |
| `mqtt_monitor_prod` | Read-only production MQTT Explorer | `cam-monitor-prod` | Denied | `bus/#` | `/opt/camera-control/mqtt/prod/.credentials.env`, `passwd` |
| `mqtt_test_prod` | Controlled synthetic test publisher | `cam-test-publisher-prod` | `bus/999/passenger/validation` | Denied | `/opt/camera-control/mqtt/prod/.credentials.env`, `passwd` |

## 3. Secure Password Retrieval (No Echo to Logs)

**Local Windows (PowerShell):**
```powershell
Get-Content "D:\login docker demo\mqtt\local\.credentials.env" | Select-String "MQTT_MONITOR_|MQTT_TEST_|MQTT_VALIDATOR_"
```

**Production EC2 (over SSH — inspect interactively, never paste into shared chat/logs):**
```bash
ssh -i "C:\Users\DELL\Downloads\FEDS.pem" ubuntu@13.60.166.237 \
  "grep -E '^(MQTT_MONITOR|MQTT_TEST|MQTT_VALIDATOR)' /opt/camera-control/mqtt/prod/.credentials.env"
```

## 4. Credential Rotation Commands

- **Local:** Re-run `powershell -ExecutionPolicy Bypass -File scripts\mqtt\provision_local_creds.ps1`, recreate `mqtt-broker` & `api`.
- **EC2 Production:** Run `/opt/camera-control/deploy/mqtt/provision_prod_creds.sh`, then `sudo chmod 600 /opt/camera-control/mqtt/prod/passwd && sudo chown 1883:1883 /opt/camera-control/mqtt/prod/passwd`, then restart `prod_mqtt_broker` and `prod_login_api` only.
