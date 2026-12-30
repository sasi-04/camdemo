#!/usr/bin/env bash
set -euo pipefail

# Safe GitHub-to-EC2 deployment script for Camera Control & Passenger Validation System.
# Preserves .env.prod, Mosquitto MQTT config/certs, PostgreSQL/Redis Docker volumes, and Apache port 80 monitoring.

APP_DIR="/opt/camera-control"
COMPOSE_FILE="${APP_DIR}/docker-compose.prod.yml"
ENV_FILE="${APP_DIR}/.env.prod"
FRONTEND_DEST="/var/www/camera-control"
BRANCH="main"
ALLOW_DESTRUCTIVE_MIGRATION=0

for arg in "$@"; do
  case "$arg" in
    --allow-destructive-migration) ALLOW_DESTRUCTIVE_MIGRATION=1 ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 2
      ;;
  esac
done

log() {
  echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] $*"
}

fail() {
  echo "ERROR: $*" >&2
  echo "Deployment aborted. No volumes, database records, or configs were reset." >&2
  exit 1
}

# 1. Verify required directories and production-only files
[ -d "$APP_DIR" ] || fail "Missing production directory: $APP_DIR"
[ -d "${APP_DIR}/.git" ] || fail "Git is not initialized in $APP_DIR"
[ -f "$COMPOSE_FILE" ] || fail "Missing compose file: $COMPOSE_FILE"
[ -f "$ENV_FILE" ] || fail "Missing production env file: $ENV_FILE"
[ -f "${APP_DIR}/mqtt/prod/mosquitto.conf" ] || fail "Missing Mosquitto config: ${APP_DIR}/mqtt/prod/mosquitto.conf"
[ -f "${APP_DIR}/mqtt/prod/certs/server.crt" ] || fail "Missing Mosquitto TLS cert"
[ -d "$FRONTEND_DEST" ] || fail "Missing Apache frontend dir: $FRONTEND_DEST"

cd "$APP_DIR"

# 2. Verify branch
CURRENT_BRANCH="$(git rev-parse --abbrev-ref HEAD)"
[ "$CURRENT_BRANCH" = "$BRANCH" ] || fail "Expected branch '$BRANCH', found '$CURRENT_BRANCH'"

# 3. Verify working tree has no unexpected tracked modifications
if ! git diff --quiet || ! git diff --cached --quiet; then
  git status --short
  fail "Working tree has unexpected uncommitted tracked changes in $APP_DIR"
fi

# 4. Fetch from GitHub and verify incoming commit
log "Fetching origin/$BRANCH..."
git fetch origin "$BRANCH" || fail "Git authentication or fetch failed for origin/$BRANCH"

PREV_SHA="$(git rev-parse HEAD)"
TARGET_SHA="$(git rev-parse "origin/${BRANCH}")"

log "Current commit : $PREV_SHA"
log "Incoming commit: $TARGET_SHA"

if [ "$PREV_SHA" = "$TARGET_SHA" ]; then
  log "Already up to date with origin/$BRANCH."
else
  log "Incoming changes:"
  git log --oneline "${PREV_SHA}..${TARGET_SHA}"
fi

# Detect which layers changed
CHANGED_FILES=""
if [ "$PREV_SHA" != "$TARGET_SHA" ]; then
  CHANGED_FILES="$(git diff --name-only "${PREV_SHA}..${TARGET_SHA}")"
fi

# Check incoming Alembic migrations before pulling
INCOMING_MIGRATIONS="$(echo "$CHANGED_FILES" | grep -E '^alembic/versions/.*\.py$' || true)"
if [ -n "$INCOMING_MIGRATIONS" ]; then
  log "Incoming Alembic migrations detected:"
  echo "$INCOMING_MIGRATIONS"
  for mf in $INCOMING_MIGRATIONS; do
    if git show "${TARGET_SHA}:${mf}" | grep -qiE '\b(DROP\s+TABLE|DROP\s+COLUMN|TRUNCATE|DELETE\s+FROM)\b'; then
      if [ "$ALLOW_DESTRUCTIVE_MIGRATION" -ne 1 ]; then
        fail "Migration $mf contains potentially destructive SQL. Review and re-run with --allow-destructive-migration if approved."
      fi
    fi
  done
fi

# 5. Fast-forward pull (never hard-reset, never clean)
echo "$PREV_SHA" > "${APP_DIR}/.last_deploy_sha"
if [ "$PREV_SHA" != "$TARGET_SHA" ]; then
  git pull --ff-only origin "$BRANCH" || fail "Fast-forward pull failed; manual reconciliation needed"
fi

# 6. Build and deploy React frontend (preserving Apache configs & port 80)
if [ ! -d "${APP_DIR}/frontend/src" ] || [ ! -f "${APP_DIR}/frontend/package.json" ]; then
  fail "Missing frontend source under ${APP_DIR}/frontend"
fi

log "Building React frontend..."
pushd "${APP_DIR}/frontend" >/dev/null
npm ci --no-audit --no-fund || fail "npm ci failed"
npm run build || fail "Frontend Vite build failed"
[ -f "${APP_DIR}/frontend/dist/index.html" ] || fail "dist/index.html missing after build"
popd >/dev/null

log "Deploying frontend dist/ to ${FRONTEND_DEST}..."
sudo rsync -a --delete "${APP_DIR}/frontend/dist/" "${FRONTEND_DEST}/" || fail "Failed to sync frontend dist"
sudo chown -R www-data:www-data "${FRONTEND_DEST}"

# 7. Rebuild and restart only API and Worker (keep db, redis, mqtt-broker & all volumes untouched)
log "Building updated API and Worker images..."
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" build api worker || fail "Docker image build failed"

# 8. Apply Alembic migrations only when pending
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

CURRENT_REV="$(docker exec prod_login_api alembic current 2>/dev/null | awk '{print $1}' | tail -n 1 || true)"
log "Current DB Alembic revision: ${CURRENT_REV:-unknown}"

if [ -n "$INCOMING_MIGRATIONS" ]; then
  BACKUP_FILE="${APP_DIR}/pre_migrate_${PREV_SHA:0:7}_$(date -u +%Y%m%dT%H%M%SZ).dump"
  log "Creating pre-migration PostgreSQL backup: $BACKUP_FILE"
  docker exec prod_login_database pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc -f /tmp/pre_migrate.dump || fail "Pre-migration backup failed"
  docker cp prod_login_database:/tmp/pre_migrate.dump "$BACKUP_FILE" || fail "Failed to copy backup out of container"
  docker exec prod_login_database rm -f /tmp/pre_migrate.dump
  chmod 600 "$BACKUP_FILE"
fi

log "Restarting API and Worker containers (db, redis, mqtt-broker preserved)..."
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" up -d --no-deps api worker || fail "Failed to restart api/worker"

if [ -n "$INCOMING_MIGRATIONS" ]; then
  log "Applying Alembic upgrade head..."
  docker exec prod_login_api alembic upgrade head || fail "Alembic migration failed"
fi

# 9. Wait for container health
log "Waiting for all production containers to report healthy..."
for container in prod_login_database prod_login_redis prod_mqtt_broker prod_login_api prod_login_worker; do
  ok=0
  for _ in $(seq 1 30); do
    status="$(docker inspect -f '{{.State.Health.Status}}' "$container" 2>/dev/null || echo missing)"
    if [ "$status" = "healthy" ]; then
      ok=1
      break
    fi
    sleep 2
  done
  [ "$ok" -eq 1 ] || fail "Container $container failed health check (status: ${status:-unknown})"
done

# 10. Verify API, Frontend, Port 80 monitoring, MQTT, and WebSocket
HEALTH_JSON="$(curl -fsS http://127.0.0.1:8080/health)" || fail "/health endpoint unreachable via Apache :8080"
echo "$HEALTH_JSON" | grep -q '"database":"connected"' || fail "Database not connected in /health: $HEALTH_JSON"
echo "$HEALTH_JSON" | grep -q '"redis":"connected"' || fail "Redis not connected in /health: $HEALTH_JSON"
echo "$HEALTH_JSON" | grep -q '"mqtt":"connected"' || fail "MQTT not connected in /health: $HEALTH_JSON"

FE_CODE="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8080/)"
[ "$FE_CODE" = "200" ] || fail "Frontend on :8080 returned HTTP $FE_CODE"

MON_CODE="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:80/)"
[ "$MON_CODE" = "200" ] || fail "Monitoring endpoint on :80 returned HTTP $MON_CODE"

# Verify WebSocket proxy handshake reaches FastAPI /api/v1/ws
WS_STATUS="$(python3 - <<'PY'
import base64, os, socket
s = socket.create_connection(("127.0.0.1", 8080), timeout=5)
key = base64.b64encode(os.urandom(16)).decode()
req = (
    f"GET /api/v1/ws HTTP/1.1\r\n"
    f"Host: 127.0.0.1:8080\r\n"
    f"Upgrade: websocket\r\n"
    f"Connection: Upgrade\r\n"
    f"Sec-WebSocket-Key: {key}\r\n"
    f"Sec-WebSocket-Version: 13\r\n\r\n"
)
s.sendall(req.encode())
resp = s.recv(512).decode(errors="replace")
s.close()
print(resp.splitlines()[0] if resp else "NONE")
PY
)"
echo "$WS_STATUS" | grep -qE 'HTTP/1\.1 (101|403)' || fail "Unexpected WebSocket proxy status: $WS_STATUS"

log "DEPLOYMENT SUCCEEDED"
log "Previous commit: $PREV_SHA"
log "Active commit  : $(git rev-parse HEAD)"
log "Health         : $HEALTH_JSON"
log "Frontend :8080 : HTTP $FE_CODE | Monitoring :80 : HTTP $MON_CODE | WS Proxy: $WS_STATUS"
