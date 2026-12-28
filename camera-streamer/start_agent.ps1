$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Python = Join-Path $Root ".venv\Scripts\python.exe"
$EnvFile = Join-Path $Root ".env.agent"

if (-not (Test-Path $Python)) {
    throw "Missing virtualenv at $Python."
}
if (-not (Test-Path $EnvFile)) {
    throw "Missing $EnvFile. Copy .env.agent.example to .env.agent and set CAMERA_AGENT_TOKEN."
}

Write-Host "Starting Authenticated Dual-Camera Relay Agent..." -ForegroundColor Cyan
Write-Host "Excludes virtual cameras (OBS Virtual Camera) and requires no inbound ports or public tunnels."
Write-Host "Press Ctrl+C to stop and release both cameras cleanly."
& $Python (Join-Path $Root "agent.py")
