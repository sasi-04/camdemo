#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$APP_DIR/.env.agent"
PYTHON_BIN="$APP_DIR/.venv/bin/python"

if [ ! -x "$PYTHON_BIN" ]; then
  echo "ERROR: Missing virtualenv at $PYTHON_BIN. Run ./install_jetson.sh first."
  exit 1
fi
if [ ! -f "$ENV_FILE" ]; then
  echo "ERROR: Missing $ENV_FILE. Copy .env.agent.example to .env.agent and set CAMERA_AGENT_TOKEN."
  exit 1
fi

echo "Starting FEDS Linux Seed Jetson Camera Agent (Ctrl+C to stop)..."
exec "$PYTHON_BIN" "$APP_DIR/jetson_agent.py" --env "$ENV_FILE"
