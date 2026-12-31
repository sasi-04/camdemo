# FEDS Console — Inspector / Normal User Journey

**Role:** `user` (Inspector — e.g. production account `user01`, ID `26`)  
**Primary Goal:** Simple, uncluttered, distraction-free portal showing **only** assigned routes, assigned buses, permitted cameras, permitted FEDS processing status, authorized activity/reports, and own account security. Zero platform administration noise.

## Core Journeys

### J1 — Sign In & Land on Simple Dashboard
- **Start:** Login (or first-time setup via `/accept-invitation` one-time token) → **My Dashboard** (`/`).
- **Info Shown:** Compact cards strictly scoped to the logged-in Inspector: Assigned Routes count, Assigned Buses count, Permitted Cameras count, Online vs Offline, recent permitted alerts/activity.
- **Hidden / Forbidden:** All Admin & Super Admin nav items, URLs (`/routes`, `/buses`, `/jetsons`, `/users`, `/access-policies`, `/queue-monitor`, etc. blocked + backend `403`), unassigned resources, global parameter definitions.

### J2 — Review Assigned Routes & Buses
- **Start:** **My Routes** (read-only assigned routes) and **My Buses** (read-only assigned buses showing Route, current online status, and shortcut `"View Cameras"`).
- **Empty State:** Friendly message explaining no routes/buses are currently assigned and instructing to contact an Administrator.

### J3 — View Permitted Cameras & Adjust Authorized Parameters
- **Start:** **My Cameras** → Select assigned camera (live stream via authenticated WS/stream token only when Admin has started stream and camera is `ACTIVE`/`ASSIGNED`).
- **Parameters:** Inline or focused sub-view showing **only** parameters explicitly granted:
  - `VIEW` → clearly rendered as **Read-Only** (disabled control, no Save button).
  - `EDIT` → editable control respecting hardware compatibility & debounce, shows confirmed server value or reverts cleanly on hardware failure.
  - Unassigned / `No access` parameters → completely absent.
- **Real-Time Revocation:** If Admin/Super Admin blocks/deactivates the camera or revokes access while open, camera immediately clears with a clear explanation (no stale frames or edits).

### J4 — Check FEDS Processing Status
- **Start:** **FEDS Status** (dedicated simple view backed by existing `GET /api/v1/inspector/processing-results`, strictly scoped to assigned buses/cameras).
- **Info Shown:** Selected camera indicator, real processing results/timestamps when received from Jetson, honest `"No processing results received yet"` empty state (never simulated data!).

### J5 — View Authorized Reports / History
- **Start:** **Reports** (backed by `GET /api/v1/inspector/history` — Inspector's own parameter update history & authorized activity only).

### J6 — Manage Own Profile & Password
- **Start:** **My Profile**.
- **Actions:** Account summary (username, role badge, assigned scope count), theme/timezone preferences, and **Change Password** (enforcing existing password policy; revokes old sessions as supported by backend).
