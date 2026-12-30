# Production EC2 MQTT Setup Guide (`13.60.166.237`)

> **Safety Reminder:** Never run `docker compose down -v`, `FLUSHALL`, `FLUSHDB`, or modify `prod_postgres_data` / `prod_redis_data`. Never print `.credentials.env` or `.env.prod` secrets in shared logs.

## 1. Production File Paths (`/opt/camera-control`)
- **Compose File:** `/opt/camera-control/docker-compose.prod.yml` (`name: camera-control-prod`)
- **Broker Config:** `/opt/camera-control/mqtt/prod/mosquitto.conf` (template: [deploy/mqtt/mosquitto.conf](file:///D:/login%20docker%20demo/deploy/mqtt/mosquitto.conf))
- **ACL Rules:** `/opt/camera-control/mqtt/prod/acl` (`0600`, `1883:1883`, template: [deploy/mqtt/acl.prod](file:///D:/login%20docker%20demo/deploy/mqtt/acl.prod))
- **Hashed Passwords:** `/opt/camera-control/mqtt/prod/passwd` (`0600`, `1883:1883`)
- **Certificates:** `/opt/camera-control/mqtt/prod/certs/{ca.crt, ca.key, server.crt, server.key}` (`server.key` `0600` `1883:1883`)
- **Environment File:** `/opt/camera-control/.env.prod` (`0600`, template: [.env.prod.validate](file:///D:/login%20docker%20demo/.env.prod.validate))
- **Credential Reference:** `/opt/camera-control/mqtt/prod/.credentials.env` (`0600`)
- **Backups:** `/opt/camera-control-backups/` (`pre_mosquitto_20261222T104342Z` and prior backups)

## 2. EC2 Docker & Provisioning Commands
```bash
cd /opt/camera-control

# Validate production compose
docker compose --env-file .env.prod -f docker-compose.prod.yml config -q

# Check container status & ports
docker ps --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"

# Restart ONLY broker + API without touching PostgreSQL or Redis
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d --no-deps mqtt-broker api

# Health & logs
curl -fsS http://127.0.0.1:8000/health
curl -fsS -o /dev/null -w "APACHE_HTTP=%{http_code}\n" http://127.0.0.1:8080/
docker logs --tail 40 prod_mqtt_broker
docker logs --tail 40 prod_login_api
docker logs --tail 40 prod_login_worker
```

## 3. Exporting Only the Public CA to Windows
```powershell
mkdir "$HOME\cam-mqtt-certs" -Force
scp -i "C:\Users\DELL\Downloads\FEDS.pem" ubuntu@13.60.166.237:/opt/camera-control/mqtt/prod/certs/ca.crt "$HOME\cam-mqtt-certs\cam-prod-ca.crt"
Get-FileHash "$HOME\cam-mqtt-certs\cam-prod-ca.crt" -Algorithm SHA256
```
