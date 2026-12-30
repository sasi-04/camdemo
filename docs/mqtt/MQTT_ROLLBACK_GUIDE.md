# MQTT Rollback Guide

> **Non-Negotiable Rule:** Never delete Docker volumes (`postgres_data`, `redis_data`, `prod_postgres_data`, `prod_redis_data`) during rollback. Preserve all backups.

## 1. Local Rollback (`D:\login docker demo`)

Pre-rebuild backup location: `backups/local_pre_rebuild_20261222T101817Z`

```powershell
# 1. Stop only Mosquitto + API + Worker (keep login_redis and login_database running!)
docker compose stop mqtt-broker api worker

# 2. Restore backed-up docker-compose.yml, .env, app/, and emqx/ from backup
$bak = "backups\local_pre_rebuild_20261222T101817Z"
Copy-Item "$bak\.env", "$bak\docker-compose.yml" . -Force
Copy-Item "$bak\config.py" "app\core\config.py" -Force
Copy-Item "$bak\mqtt_client.py" "app\services\mqtt_client.py" -Force
Copy-Item "$bak\monitoring_service.py" "app\services\monitoring_service.py" -Force
Copy-Item "$bak\main.py" "app\main.py" -Force

# 3. Rebuild and start previous emqx-edge + api + worker
docker compose build api worker
docker compose up -d --no-deps emqx-edge api worker
Invoke-RestMethod http://127.0.0.1:8000/health
```

## 2. Production EC2 Rollback (`13.60.166.237`, `/opt/camera-control`)

Pre-migration backup location: `/opt/camera-control-backups/pre_mosquitto_20261222T104342Z`

```bash
cd /opt/camera-control

# 1. Stop Mosquitto + API + Worker (keep prod_login_database and prod_login_redis running!)
docker compose --env-file .env.prod -f docker-compose.prod.yml stop mqtt-broker api worker

# 2. Restore backed-up Compose, .env.prod, emqx/, and deploy/ (requires sudo to read root-owned backup)
BAK="/opt/camera-control-backups/pre_mosquitto_20261222T104342Z"
sudo cp -a "$BAK/.env.prod" /opt/camera-control/.env.prod
sudo cp -a "$BAK/docker-compose.prod.yml" /opt/camera-control/docker-compose.prod.yml
sudo rm -rf /opt/camera-control/emqx && sudo cp -a "$BAK/emqx" /opt/camera-control/emqx
sudo chown ubuntu:ubuntu /opt/camera-control/.env.prod /opt/camera-control/docker-compose.prod.yml

# 3. Restore backed-up app/ files via git checkout on tracked backend files (if needed) or rollback.sh
# Then start previous emqx-edge + api + worker preserving all volumes:
docker compose --env-file .env.prod -f docker-compose.prod.yml build api worker
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d --no-deps emqx-edge api worker

# 4. Verify health and confirm data untouched
curl -fsS http://127.0.0.1:8000/health
```
