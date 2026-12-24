param(
    [int]$Port = 8090,
    [int]$CameraIndex = 0,
    [int]$Width = 1280,
    [int]$Height = 720,
    [int]$Fps = 15,
    [int]$JpegQuality = 78
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Python = Join-Path $Root ".venv\Scripts\python.exe"
$LogDir = Join-Path $Root "logs"
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null

if (-not (Test-Path $Python)) {
    throw "Missing virtualenv at $Python. Create it with: python -m venv .venv ; .\.venv\Scripts\pip install -r requirements.txt"
}

$env:CAMERA_ID = "5"
$env:CAMERA_NAME = "WEB CAM"
$env:CAMERA_INDEX = "$CameraIndex"
$env:CAMERA_WIDTH = "$Width"
$env:CAMERA_HEIGHT = "$Height"
$env:CAMERA_FPS = "$Fps"
$env:CAMERA_JPEG_QUALITY = "$JpegQuality"
$env:CAMERA_PORT = "$Port"
$env:CAMERA_BIND_HOST = "127.0.0.1"

Write-Host "Starting Camera Control Webcam Service (Camera ID 5 - WEB CAM) on http://127.0.0.1:$Port ..." -ForegroundColor Cyan
Write-Host "Local health: http://127.0.0.1:$Port/health"
Write-Host "Local stream: http://127.0.0.1:$Port/stream.mjpg"
Write-Host "Press Ctrl+C to stop and release the webcam cleanly."
& $Python (Join-Path $Root "webcam_service.py")
