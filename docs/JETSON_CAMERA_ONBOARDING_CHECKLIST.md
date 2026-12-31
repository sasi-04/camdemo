# FEDS Hardware Onboarding Checklist (Admin Guide)

Use this checklist as soon as the technical lead supplies the real Seed Jetson and PoE IP camera details. **Never paste passwords or `CAMERA_AGENT_TOKEN` into chat, Git, or browser notes.**

## Information Needed From the Technical Lead
- [ ] **Jetson Device ID** (must match `CAMERA_AGENT_ID`, e.g., `<JETSON_DEVICE_ID>`)
- [ ] **Jetson Ethernet Private LAN IP** (e.g., `<JETSON_LAN_IP>`, NOT a public IP)
- [ ] **Jetson OS & JetPack confirmation** (expected Ubuntu 22.04.2 LTS)
- [ ] **PoE IP Camera Private LAN IP**, manufacturer/model, ONVIF port (default `80`), RTSP port (default `554`), and stream path (default `/stream1`)
- [ ] **PoE Camera username & password** (delivered through approved secret channel only)
- [ ] **Validator MAC address** (for `BUS-01` readiness; canonical lowercase `aa:bb:cc:dd:ee:ff`)
- [ ] **FEDS processing-config push command contract** (required only for live processing config push)

## Step-by-Step Admin Onboarding (No Linux Commands Per Camera)
1. **Register / Verify Jetson (Super Admin → Jetson Devices):**
   - Confirm `BUS-01` (`Route 001`) exists.
   - Register the Jetson with its exact `Jetson Device ID`, assign it to `BUS-01`, and optionally enter its private LAN IP (leave blank until provided).
2. **Verify Live Agent Connection (Camera Management → Jetson Connectivity & Cloudflare & Connectivity):**
   - Once the Linux agent package (`feds-jetson-agent-2.1.1-linux.tar.gz`) is started on the physical Jetson with matching `CAMERA_AGENT_TOKEN` (`SHA256_12=212e9c66bcbf`), confirm:
     - **Live Agent:** `Connected (v2.1.1-linux)`
     - **Last heartbeat:** updating every ~3s
     - **Agent WS:** `Agent WS Live`
3. **Select Bus & Jetson (Camera Management → ONVIF Discovery or Manual Config):**
   - Choose `BUS-01` and its paired Jetson.
4. **Discover or Enter Camera:**
   - **ONVIF Discovery:** Click **Scan ONVIF Network** (runs strictly on the onsite Jetson, never on AWS EC2). Enter camera username/password transiently and click **Inspect** to retrieve model/media profiles.
   - **Manual Config:** Enter Camera Name, Private LAN IP, RTSP/ONVIF port, Stream Path, and optional credentials.
5. **Test Connection:** Click **Test Connection** to verify real reachability/frame decode via the onsite Jetson.
6. **Review & Register:** Click **Review & Register Camera** → verify bus/Jetson/credentials notice → click **Confirm & Register Camera**. New cameras enter **`DRAFT`** (not auto-selected for FEDS processing).
7. **Verify Camera-to-Bus & Preview Stream (Registered Cameras → Verify Preview):**
   - Confirm camera shows assigned to `BUS-01`.
   - Use **Verify Preview** to confirm real video frames before promoting lifecycle to `VERIFIED` / `ACTIVE`.
8. **Select FEDS Processing Camera (Camera Management → FEDS Selection):**
   - Select **one** eligible camera (`VERIFIED`, `ACTIVE`, or `ASSIGNED`) on `BUS-01`, confirm selection, and inspect **E2E Readiness**.
9. **Assign Inspector (Admin → Inspector Assignments / Resource Hierarchy):**
   - Enforce `USER → ROUTE (001) → BUS (BUS-01) → CAMERA → CAMERA PARAMETER PERMISSIONS` (View / Edit only as authorized).

## Status Meanings
- **Discovered ≠ Registered ≠ Online ≠ FEDS-Selected.**
- **Cloudflare Managed Tunnel** is **not** required for onsite LAN ONVIF discovery or direct `wss://zigfeds.zusan.in/api/v1/camera-agent/ws` agent connectivity.
- Raw RTSP ports must never be exposed directly to the public internet.
