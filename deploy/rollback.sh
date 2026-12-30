#!/usr/bin/env bash
set -euo pipefail

# Safe rollback script for Camera Control & Passenger Validation System.
# Restores previous application commit, rebuilds frontend + api/worker, and keeps DB/Redis volumes intact.

APP_DIR="/opt/camera-control"
COMPOSE_FILE="${APP_DIR}/docker-compose.prod.yml"
ENV_FILE="${APP_DIR}/.env.prod"
FRONTEND_DEST="/var/www/camera-control"

TARGET_SHA="${1:-}"
if [ -z "$TARGET_SHA" ] && [ -f "${APP_DIR}/.last_deploy_sha" ]; then
  TARGET_SHA="$(cat "${APP_DIR}/.last_deploy_sha")"
fi

[ -n "$TARGET_SHA" ] || { echo "Usage: $0 <commit-sha> (or ensure .last_deploy_sha exists)" >&2; exit 2; }

cd "$APP_DIR"
git cat-file -e "${TARGET_SHA}^{commit}" || { echo "Commit $TARGET_SHA not found locally" >&2; exit 1; }

echo "Rolling back application code to $TARGET_SHA (preserving .env.prod, mqtt/prod/, and Docker volumes)..."
git checkout --detach "$TARGET_SHA"

if [ -f "${APP_DIR}/frontend/package.json" ]; then
  pushd "${APP_DIR}/frontend" >/dev/null
  npm ci --no-audit --no-fund
  npm run build
  popd >/dev/null
  sudo rsync -a --delete "${APP_DIR}/frontend/dist/" "${FRONTEND_DEST}/"
  sudo chown -R www-data:www-data "${FRONTEND_DEST}"
fi

docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" build api worker
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" up -d --no-deps api worker

sleep 5
curl -fsS http://127.0.0.1:8080/health
echo ""
echo "Rollback to $TARGET_SHA completed. Database and Redis volumes were preserved."
