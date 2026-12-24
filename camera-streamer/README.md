# Windows 11 Webcam Streaming Service (Camera ID 5 – `WEB CAM`)

Runs the real physical laptop webcam capture service locally and exposes it over HTTPS via a temporary Cloudflare Quick Tunnel for Phase 1 viewing inside Camera Control (`WEB CAM`, Camera ID `5`).

> **Phase 1 Security Warning:** A Cloudflare Quick Tunnel URL is **publicly accessible without viewer authentication**. Anyone with the URL can watch the live video feed (no audio is captured). Do not expose private or confidential surroundings. Phase 2 should add viewer authentication / named tunnel access policies.

## 1. One-Time Setup (PowerShell)

```powershell
cd "D:\login docker demo\camera-streamer"
python -m venv .venv
.\.venv\Scripts\pip install -r requirements.txt
```

Verify available webcam devices:

```powershell
Get-PnpDevice -Class Camera,Image | Format-Table Status, FriendlyName, InstanceId -AutoSize
```

Check/download `cloudflared` (no admin required):

```powershell
New-Item -ItemType Directory -Force -Path ".\bin" | Out-Null
Invoke-WebRequest -Uri "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe" -OutFile ".\bin\cloudflared.exe"
.\bin\cloudflared.exe --version
```

## 2. Start Webcam Service (Terminal 1)

```powershell
cd "D:\login docker demo\camera-streamer"
.\start_webcam.ps1
```

Defaults: `1280x720`, `15` FPS, JPEG quality `78`, bound strictly to `http://127.0.0.1:8090` (never exposed directly through your router).

Test locally:

```powershell
curl.exe -sS http://127.0.0.1:8090/health
Start-Process "http://127.0.0.1:8090/stream.mjpg"
```

## 3. Start Cloudflare Quick Tunnel (Terminal 2)

```powershell
cd "D:\login docker demo\camera-streamer"
.\start_tunnel.ps1
```

Retrieve the generated HTTPS URL:

```powershell
Select-String -Path ".\logs\cloudflared.log" -Pattern "https://[a-z0-9-]+\.trycloudflare\.com" | ForEach-Object { $_.Matches.Value } | Select-Object -Unique
```

Test externally:

```powershell
$url = "https://<generated-domain>.trycloudflare.com"
curl.exe -sS "$url/health"
Start-Process "$url/stream.mjpg"
```

## 4. Connect to Existing Camera ID 5 (`WEB CAM`)

In Camera Control → **Camera Management** → Edit **`WEB CAM` (ID 5)**:
- **Stream URL:** `https://<generated-domain>.trycloudflare.com/stream.mjpg`
- **IP Address:** leave blank
- **Active:** `true`
- **Do NOT** click **Set Online** manually — online status is driven by real `/health` checks.

*(Note: A Quick Tunnel URL changes whenever `cloudflared` restarts; update Camera ID 5's Stream URL after restarting the tunnel.)*

## 5. Stop Public Stream & Release Webcam

```powershell
cd "D:\login docker demo\camera-streamer"
.\stop_all.ps1
```
