# Local MQTT Setup Guide (Windows 11 + Docker Desktop)

> **Safety Reminder:** Never run `docker compose down -v` — `-v` permanently deletes `postgres_data` and `redis_data`.

## 1. Configuration & File Paths
- **Compose File:** [docker-compose.yml](file:///D:/login%20docker%20demo/docker-compose.yml)
- **Broker Config:** [mqtt/local/mosquitto.conf](file:///D:/login%20docker%20demo/mqtt/local/mosquitto.conf) (`eclipse-mosquitto:2.0.20`, TLS-only `8883`)
- **ACL Rules:** [mqtt/local/acl](file:///D:/login%20docker%20demo/mqtt/local/acl)
- **Generated Local Secrets & Certs (Gitignored):**
  - `mqtt/local/certs/{ca.crt, ca.key, server.crt, server.key}`
  - `mqtt/local/passwd` (PBKDF2-SHA512 hashes)
  - `mqtt/local/.credentials.env`
  - `.env` (template: [.env.example](file:///D:/login%20docker%20demo/.env.example))
- **Exported Windows Public CA:** `%USERPROFILE%\cam-mqtt-certs\cam-local-ca.crt`

## 2. Provisioning / Re-Generation Scripts (Preserving DB & Redis)
```powershell
# 1. Generate local CA & SAN server certificates
powershell -ExecutionPolicy Bypass -File scripts\mqtt\generate_local_certs.ps1

# 2. Generate 36-char random passwords, Mosquitto passwd, and update MQTT_* keys in .env
powershell -ExecutionPolicy Bypass -File scripts\mqtt\provision_local_creds.ps1

# 3. Validate Compose and start/recreate Mosquitto + API + Worker safely
docker compose config -q
docker compose up -d --no-deps --build mqtt-broker api worker
```

## 3. Required `.env` Variables
```env
MQTT_BROKER_HOST=mqtt-broker
MQTT_BROKER_PORT=8883
MQTT_TLS_ENABLED=true
MQTT_CA_CERTS=/etc/mqtt/ca.crt
MQTT_TLS_INSECURE=false
MQTT_USERNAME=mqtt_api_local
MQTT_PASSWORD=<generated-by-provision_local_creds>
MQTT_TOPIC=bus/+/passenger/validation
MQTT_CLIENT_ID=cam-api-local
MQTT_QOS=1
```

## 4. Health Checks & Automated Verification
```powershell
docker compose ps
docker logs --tail 30 mqtt_broker
docker logs --tail 30 login_api
Invoke-RestMethod http://127.0.0.1:8000/health | ConvertTo-Json -Depth 4
.\venv\Scripts\python.exe -m pytest -v
```
