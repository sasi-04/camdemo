$ErrorActionPreference = "SilentlyContinue"
Write-Host "Stopping Cloudflare Tunnel (cloudflared)..." -ForegroundColor Yellow
Get-Process cloudflared | Stop-Process -Force

Write-Host "Stopping local webcam_service.py..." -ForegroundColor Yellow
Get-CimInstance Win32_Process | Where-Object {
    $_.CommandLine -match "webcam_service\.py"
} | ForEach-Object {
    Stop-Process -Id $_.ProcessId -Force
    Write-Host "Stopped PID $($_.ProcessId)"
}
Write-Host "Done. Verify webcam LED is off." -ForegroundColor Green
