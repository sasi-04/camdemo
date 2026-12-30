# FEDS Linux Seed Jetson Camera Agent

Standalone Linux camera agent compatible with the existing production FastAPI relay at:
`wss://zigfeds.zusan.in/api/v1/camera-agent/ws`

No backend, database, MQTT, or Cloudflare changes are required.

## Prerequisites on the Physical Seed Jetson
- Ubuntu / JetPack Linux (ARM64 or x86_64), Python 3.9+, `python3-venv`
- Active 4G/LTE internet connection reaching `zigfeds.zusan.in:443` (outbound TLS only; zero inbound ports)
- Optional (for live video JPEG streaming & RTSP decoding): `sudo apt-get install -y python3-opencv`
- `CAMERA_AGENT_TOKEN` matching EC2 `/opt/camera-control/.env.prod` (delivered via approved secret channel; **never** commit or print it)

## Installation
```bash
sudo mkdir -p /opt/feds-jetson-agent
# Copy camera-streamer/jetson/* into /opt/feds-jetson-agent/
cd /opt/feds-jetson-agent
chmod +x install_jetson.sh start_jetson_agent.sh stop_jetson_agent.sh
./install_jetson.sh
nano .env.agent          # set CAMERA_AGENT_TOKEN and CAMERA_AGENT_ID
chmod 600 .env.agent
```

## Diagnostics (Read-Only)
```bash
./.venv/bin/python jetson_agent.py --diag
```
Prints OS/arch/Python, token presence & 12-char SHA-256 prefix (never plaintext), OpenCV/websockets versions, enumerated `/dev/video*` cameras, and runs a read-only WSS `ping` → `pong` test.

## Manual Start / Stop
```bash
./start_jetson_agent.sh
./stop_jetson_agent.sh
```

## Production Service (`systemd`)
```bash
sudo useradd --system --no-create-home --groups video feds-agent || true
sudo chown -R feds-agent:feds-agent /opt/feds-jetson-agent
sudo chmod 600 /opt/feds-jetson-agent/.env.agent
sudo cp /opt/feds-jetson-agent/feds-jetson-agent.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now feds-jetson-agent.service
sudo journalctl -u feds-jetson-agent.service -f
```

## 4G & Hardware Troubleshooting
- **HTTP 401 / 403 on connect:** `CAMERA_AGENT_TOKEN` mismatch — compare 12-char SHA-256 prefix from `--diag` against EC2 without printing plaintext. Agent backs off 15–60s on auth rejection.
- **No `/dev/video*` devices / Permission denied:** ensure user is in `video` group (`sudo usermod -aG video <user>` and re-login) and verify camera appears under `/sys/class/video4linux/`.
- **0 ONVIF PoE cameras found:** confirm PoE switch/VLAN places the Jetson and camera on the same RFC1918 subnet (or add the subnet to `ONVIF_ALLOWED_CIDRS`). Public/loopback/link-local IPs are intentionally blocked to prevent SSRF.
- **4G reconnect:** agent automatically reconnects with exponential backoff + jitter (`2s` up to `30s`) and sends `agent_heartbeat` every `3s` (re-scanning hot-plugged USB devices every `15s`).
