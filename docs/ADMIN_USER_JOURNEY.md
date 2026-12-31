# FEDS Console — Admin User Journey

**Role:** `admin` (Operational Fleet & Camera Manager — e.g. production account `admin`, ID `13`)  
**Primary Goal:** Execute daily bus/route operations, onboard and verify cameras without Linux commands, select the single FEDS camera per bus, manage authorized Inspectors, assign resources hierarchically, and monitor operations — without clutter from Super Admin-only platform settings.

## Core Journeys

### J1 — Daily Operational Check
- **Start:** Login → **Overview** (`/`).
- **Info Shown:** Active buses, readiness blockers (e.g., `BUS-01` missing validator/Jetson/camera), live Jetson agent connection status, online vs offline cameras, pending verifications, recent DLQ count, alerts.
- **Action:** Click `"Configure Camera"` / `"Review Readiness"` / `"View Alerts"`.
- **Forbidden (Not Shown):** Admin Role Policies, Global Security Settings, Admin Account Management, Permanent Camera/Inspector Delete, Worker Pause/Resume, MQTT Disconnect/Reconnect.

### J2 — Manage Operational Bus & Route Assignments
- **Start:** **Fleet → Buses** (view permanent `bus_id`, assign active Route from **Routes** read-only directory, update operational status).
- **View Read-Only:** **Validators** & **Jetson Devices** (shows private LAN IP, live agent badge, version, heartbeat, Diagnostics drawer — `Register` / `Edit` buttons hidden AND backend blocks with `405`).
- **Errors Handled:** Cannot transition bus to `ready`/`active` while missing required active route/validator/Jetson/camera/FEDS selection.

### J3 — Onboard a Physical Camera (No Linux Commands)
- **Start:** **Camera Operations** (central hub — single location for all camera work!).
- **Steps:**
  1. Choose **Add Camera** (guided flow: Bus → auto-picks paired Jetson → Method: `ONVIF Discovery`, `Manual IP / RTSP`, or `Integrated / USB`).
  2. Test connectivity via the onsite Jetson agent (never AWS EC2).
  3. Review non-secret summary → **Confirm & Register** (starts in `DRAFT`; credentials encrypted at rest, cleared from browser state).
  4. Verify bus assignment (`BUS-01`) and open **Live Status & Preview → Verify Preview** to confirm real video frames.
- **Errors Handled:** Agent offline, discovery timeout, invalid IPv4 (`999.1.1.1`), invalid camera password, unsupported ONVIF, duplicate camera name.

### J4 — Select the Single FEDS Processing Camera
- **Start:** **FEDS Operations → Camera Selection**.
- **Steps:** Select Bus → Inspect eligible cameras (`VERIFIED`, `ACTIVE`, `ASSIGNED`) & readiness snapshot → Switch/Select 1 camera → Confirm reason → Verify immutable history row.
- **Errors Handled:** `DRAFT` / `OFFLINE` / wrong-bus cameras clearly marked ineligible with exact reason.

### J5 — Create & Manage Inspectors (Policy-Gated)
- **Start:** **Inspector Management**.
- **Actions:**
  - Create Inspector + generate one-time setup invitation link (ONLY when `can_create_inspectors=true`; otherwise clearly shows read-only notice requesting Super Admin enablement).
  - Edit permitted fields, activate/deactivate Inspector.
  - **Cannot permanently delete Inspector** (hidden in UI + backend returns `403`).

### J6 — Assign Resources to an Inspector
- **Start:** **Assignments** (unified single workspace enforcing `USER → ROUTE → BUS → CAMERA → CAMERA PARAMETER PERMISSIONS`).
- **Steps:** Select Inspector → Assign Route(s) → Assign Bus(es) → Assign Camera(s) → Set granular `View` / `Edit` parameter permissions (shows hardware compatibility badges!) → Save & verify summary of everything that Inspector can access on one screen.

### J7 — Operational Monitoring & DLQ Recovery
- **Start:** **Monitoring** → Tabs: **Connectivity** (Jetson/Camera/Cloudflare status + read-only diagnostics), **Queue & DLQ** (reprocess failed passenger messages; NO Pause/Resume!), **Passenger Validations**, **System Health** (read-only; NO MQTT disconnect!), **Alerts** (acknowledge).

### J8 — Operational Reports & Audit
- **Start:** **Reports** → Fixes current Phase 0 gap where Admin `/reports` hid `ReportsHistorySection`! Gives Admin tabs for **Operational Reports** (CSV export), **Parameter History**, and **Operational Audit Logs**.
