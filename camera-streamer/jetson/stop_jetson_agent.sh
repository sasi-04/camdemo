#!/usr/bin/env bash
set -euo pipefail

if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet feds-jetson-agent.service 2>/dev/null; then
  sudo systemctl stop feds-jetson-agent.service
  echo "Stopped systemd service feds-jetson-agent.service"
  exit 0
fi

PIDS="$(pgrep -f "jetson_agent.py" || true)"
if [ -n "$PIDS" ]; then
  kill -TERM $PIDS
  echo "Sent SIGTERM to jetson_agent.py (PIDs: $PIDS)"
else
  echo "No running jetson_agent.py process found."
fi
