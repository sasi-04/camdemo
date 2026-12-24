param(
    [int]$Port = 8090
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Cloudflared = (Get-Command cloudflared -ErrorAction SilentlyContinue).Source
if (-not $Cloudflared) {
    $Cloudflared = Join-Path $Root "bin\cloudflared.exe"
}
if (-not (Test-Path $Cloudflared)) {
    throw "cloudflared not found. Download it to $Root\bin\cloudflared.exe from Cloudflare GitHub releases."
}

$LogDir = Join-Path $Root "logs"
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$LogFile = Join-Path $LogDir "cloudflared.log"
if (Test-Path $LogFile) { Remove-Item $LogFile -Force }

Write-Host "Starting Cloudflare Quick Tunnel for http://127.0.0.1:$Port ..." -ForegroundColor Cyan
Write-Host "Log file: $LogFile"
Write-Host "WARNING: A Quick Tunnel URL is publicly accessible without viewer auth (Phase 1 only)." -ForegroundColor Yellow
Write-Host "         The URL changes every time the tunnel restarts. Press Ctrl+C to stop." -ForegroundColor Yellow
& $Cloudflared tunnel --url "http://127.0.0.1:$Port" --no-autoupdate --logfile $LogFile
