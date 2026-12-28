$ErrorActionPreference = "SilentlyContinue"
Write-Host "Stopping Authenticated Dual-Camera Relay Agent..." -ForegroundColor Yellow
Get-CimInstance Win32_Process | Where-Object {
    $_.CommandLine -match "camera-streamer.*agent\.py" -or $_.CommandLine -match "agent\.py"
} | ForEach-Object {
    Stop-Process -Id $_.ProcessId -Force
    Write-Host "Stopped PID $($_.ProcessId)"
}
Write-Host "Done. Verify both camera LEDs are off." -ForegroundColor Green
