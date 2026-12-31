#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
echo "=== FEDS Linux Seed Jetson Agent Installer ==="
echo "Host: $(uname -srm)"
PY_BIN="${PYTHON_BIN:-python3}"
"$PY_BIN" --version

if ! "$PY_BIN" -c "import venv" >/dev/null 2>&1; then
  echo "ERROR: python3-venv missing. Install with: sudo apt-get update && sudo apt-get install -y python3-venv"
  exit 1
fi

# Reuse JetPack/Ubuntu system python3-opencv if installed to avoid heavy ARM64 wheel builds.
VENV_ARGS=()
if "$PY_BIN" -c "import cv2" >/dev/null 2>&1; then
  echo "Detected system OpenCV; creating virtualenv with --system-site-packages"
  VENV_ARGS+=(--system-site-packages)
else
  echo "NOTE: OpenCV not detected. USB/ONVIF discovery works without it; for RTSP/video streaming run:"
  echo "  sudo apt-get install -y python3-opencv"
fi

"$PY_BIN" -m venv "${VENV_ARGS[@]}" "$APP_DIR/.venv"
"$APP_DIR/.venv/bin/pip" install --upgrade pip
"$APP_DIR/.venv/bin/pip" install -r "$APP_DIR/requirements.txt"

if [ ! -f "$APP_DIR/.env.agent" ]; then
  cp "$APP_DIR/.env.agent.example" "$APP_DIR/.env.agent"
  chmod 600 "$APP_DIR/.env.agent"
  echo "Created $APP_DIR/.env.agent (mode 600). Set CAMERA_AGENT_TOKEN and CAMERA_AGENT_ID before starting."
else
  chmod 600 "$APP_DIR/.env.agent"
fi

if ! id -nG "$USER" | tr ' ' '\n' | grep -qx "video"; then
  echo "NOTE: User '$USER' is not in 'video' group. For USB/V4L2 cameras run:"
  echo "  sudo usermod -aG video $USER   # then re-login"
fi

echo "Install complete. Run diagnostic check with:"
echo "  $APP_DIR/.venv/bin/python $APP_DIR/jetson_agent.py --diag"
echo "If running via systemd as feds-agent, ensure ownership first:"
echo "  sudo chown -R feds-agent:feds-agent $APP_DIR && sudo chmod 600 $APP_DIR/.env.agent"
