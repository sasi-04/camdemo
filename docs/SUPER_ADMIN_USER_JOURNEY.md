# FEDS Console — Super Admin User Journey

**Role:** `super_admin` (Platform Owner — e.g. production account `superadmin`, ID `15`)  
**Primary Goal:** Govern fleet master data, hardware ownership, global parameters, admin/inspector accounts, platform security policies, system health, and auditability with zero hunting across duplicated pages.

## Core Journeys

### J1 — Morning Platform Health Check
- **Start:** Login → **Overview** (`/`).
- **Info Shown:** Live counts from API (`routes`, `buses`, `validators`, `jetsons`, `cameras`, `online/offline`, `admins/inspectors`, `MQTT TLS`, `Redis/Worker`, active alerts, recent audit events).
- **Action:** Click any warning badge (e.g., *Offline Jetson*, *DLQ > 0*, *Bus missing FEDS camera*) → navigates directly to the filtered target page.
- **Success:** Clear green/warning/error readiness state in < 5 seconds; zero hardcoded data.

### J2 — Register New Route, Bus, Validator & Jetson (Permanent Identity)
- **Start:** **Fleet Management → Routes** → Create Route (`route_id` = unified Route/Agency ID).
- **Next:** **Fleet Management → Buses** → Create Bus (permanent `bus_id`, link Route) → opens **Bus Detail View**.
- **Next:** From Bus Detail View contextual links (not duplicated forms!), register/pair **Validator** (canonical lowercase MAC) and **Jetson** (`jetson_device_id`, optional private `lan_ip`, optional `notes`).
- **Errors Handled:** Duplicate IDs (`409`), cross-bus validator pairing (`409`), malformed IPv4 (`422`), archiving route with active buses (`409`).
- **Completion:** Bus Detail View shows Route + Validator + Jetson + `"0 Cameras — Add Camera"` shortcut.

### J3 — Onboard & Verify Bus Camera
- **Start:** Bus Detail shortcut or **Camera Management → Add Camera**.
- **Steps:** Select Bus → Paired Jetson → Method (`ONVIF Discovery` / `Manual IP & RTSP` / `Integrated & USB`) → Test Connection → Review & Confirm → Registers in **`DRAFT`** (never auto-selected for FEDS).
- **Verify:** Open **Live Status & Preview** tab → Verify real frame → promote lifecycle to `VERIFIED` / `ACTIVE`.
- **Errors Handled:** Agent offline, discovery timeout, invalid credentials, duplicate name/device ID, SSRF blocked.

### J4 — Configure FEDS Processing Camera & Global Parameters
- **Start:** **FEDS Configuration → Camera Selection** → Pick Bus → Select exactly 1 eligible camera (`VERIFIED`/`ACTIVE`/`ASSIGNED`) → Confirm atomically → Inspect **E2E Readiness** panel.
- **Parameters:** **FEDS Configuration → Global Parameters** (CRUD definitions, check deletion impact before deleting) → **Camera Parameters** tab (assign supported params to camera & inspect hardware compatibility: `SUPPORTED` / `UNSUPPORTED` / `UNKNOWN`).
- **Completion:** Immutable selection history recorded; `agent_push_status` honestly displays `pending_seedjetson_agent_contract` until lead confirms push command.

### J5 — Provision Admin & Control Inspector Creation Rights
- **Start:** **User Management → Admins**.
- **Actions:** Create/edit/activate/deactivate Admin; toggle `can_create_inspectors`; review **Access Management → Admin Role Policies** for Admin parameter edit rights.
- **Completion:** Protected accounts remain safe; every action recorded in immutable audit log.

### J6 — Assign Access Hierarchy (`USER → ROUTE → BUS → CAMERA → PARAM PERMISSIONS`)
- **Start:** **Access Management → Assignments** (single unified workspace — no jumping between 3 pages!).
- **Steps:** Select User → Tick Routes → Tick Buses (filtered to assigned routes) → Tick Cameras (filtered to assigned buses) → Set granular `No access` / `View` / `Edit` parameter permissions → Save.
- **Errors Handled:** Cannot assign camera without parent bus/route; revoking bus cascades cleanly.

### J7 — Incident Triage & Diagnostics
- **Start:** **System Operations** → Tabs: **System Health** (host/API/DB/Redis/MQTT manual disconnect & reconnect), **Queue & Worker** (pause/resume, DLQ reprocess), **Passenger Validations**, **Diagnostics** (Message Explorer, Cloudflare & Tunnel prerequisites).
- **Completion:** Root cause isolated & remediated without exposing tokens or camera passwords.

### J8 — Compliance & Reporting
- **Start:** **Reports & Audit** → Tabs: **Operational Reports** (CSV export with formula-injection protection), **Audit Logs** (searchable immutable trail), **Parameter History**.
