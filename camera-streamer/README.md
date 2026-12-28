# Authenticated Windows Dual-Camera Relay Agent

Streams **two independent physical USB webcams** to the Camera Control FastAPI backend over an **outbound-only authenticated WSS connection** (`CAMERA_AGENT_WS_URL`).

- **No public stream URLs**, **no Cloudflare Quick Tunnel**, **no inbound laptop ports**.
- Discovers physical devices strictly by DirectShow `DevicePath` (`VID:PID` + PnP `InstanceId`) — explicitly excludes `OBS Virtual Camera`.
- Independent capture, start/stop, heartbeat/FPS telemetry, and hardware parameter control (`IAMVideoProcAmp` / `IAMCameraControl` + OpenCV) per camera.
- On-demand JPEG streaming: sends frames only while at least one authorized viewer is connected.

## Setup

1. Copy `.env.agent.example` to `.env.agent` (gitignored) and set `CAMERA_AGENT_TOKEN` to match the backend's `CAMERA_AGENT_TOKEN`.
2. Start the agent:
   ```powershell
   .\start_agent.ps1
   ```
3. Stop cleanly and release both cameras:
   ```powershell
   Ctrl+C
   # or:
   .\stop_agent.ps1
   ```
