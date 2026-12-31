# FEDS Console — Inspector Fleet Hierarchy & FEDS Camera Presentation Report

**Date:** 2026-12-31  
**Scope:** Frontend-only Inspector portal restructuring (`Inspector → Assigned Route → Assigned Bus → A. FEDS Camera / B. Other Assigned Cameras → Camera Details`).  
**Deployment Status:** **NOT deployed** — awaiting user review and approval (zero commits, pushes, backend edits, or production DB changes made).

---

## 1. Summary of Changes

Implemented the complete `Route → Bus → Camera` hierarchy and `FEDS Camera`-first presentation across the Inspector portal using **existing live backend APIs** (zero backend changes required):

| Hierarchy Level | Behaviour Implemented |
| :--- | :--- |
| **My Routes** | Displays only assigned routes with Route/Agency ID, route name, origin/destination, assigned bus count, assignment status, and **Details** drawer trigger. |
| **Route Details** | Breadcrumb (`My Routes › Route <id>`), route metadata, and **only** assigned buses on that route showing Bus ID, Bus Status, Jetson Device/Status, Assigned Cameras count, FEDS Readiness (`FEDS Camera` name or **`FEDS camera not selected by Admin`**), and **`Open Bus`** drill-down button. |
| **Bus Details** | Clickable hierarchy breadcrumb (`Route <id> › Bus <id>`), Bus/Route/Validator/Jetson/FEDS processing metadata, and assigned cameras strictly separated into: **A. FEDS Camera** (displayed first, prominent `FEDS Camera` badge, connectivity + processing status, permitted actions only) and **B. Other Assigned Cameras** (all remaining cameras on that bus with name, ID, connectivity, compatibility, and individual View/Edit badges). When no FEDS camera is selected, displays **`FEDS camera not selected by Admin`** (never auto-selects). When Admin selected a FEDS camera not assigned to this Inspector, shows an honest RBAC notice without exposing unauthorized camera controls. |
| **Camera Details (`View parameters`)** | Hierarchy breadcrumb (`Route <id> › Bus <id> › <camera_name>`), camera identity, Route/Bus association, FEDS selection status, online/stream status, View/Edit permission counts, real hardware compatibility summary, FPS/resolution/heartbeat, and **only** authorized parameter controls (`access_level: 'none'` remains hidden). |
| **My Cameras & My Dashboard** | Consistent with the hierarchy: cameras grouped by `Route › Bus` with **`FEDS Camera`** displayed first and `FEDS camera not selected by Admin` badge on any bus group lacking a selection, plus `FEDS Cameras` filter option and `Open Bus` shortcut. |

---

## 2. API Integration & Optional Future Backend Notes

### Existing APIs Reused (No Backend Changes)
- `GET /api/v1/inspector/overview` — provides `assigned_routes`, `assigned_buses` (`current_route_id`, `jetson_device_id`, `jetson_status`, `feds_camera_id`, `feds_camera_name`, `feds_processing_status`, `processing_events_count`), and `assigned_cameras` (`bus_id`, `is_feds_selected`, `lifecycle_status`).
- `GET /api/v1/camera/my-cameras` — provides `stream_health`, `hardware_capabilities`, `stream_started_by_admin`, `transport_mode`, and `permission_summary`.
- `GET /api/v1/inspector/cameras/{camera_id}/parameters` — returns only authorized camera parameters (`view`/`edit`).
- `GET /api/v1/inspector/history`, `GET /api/v1/inspector/processing-results`, `GET /api/v1/camera/{id}/stream-ws` — reused unchanged.

### Minor Missing Fields Documented (Optional Future Backend Improvement — Not Applied)
- `GET /api/v1/camera/my-cameras` currently omits **`bus_id`**, **`bus_pk`**, **`route_id`**, and **`is_feds_selected`**.
  - **Current frontend solution:** `enrichInspectorCameras()` merges real telemetry from `my-cameras` with real fleet/selection metadata from `inspector/overview` by `camera_id` (zero hardcoded data, zero extra network calls).
  - **Optional backend proposal (requires separate approval):** Add `bus_id`, `route_id`, and `is_feds_selected` directly to `GET /api/v1/camera/my-cameras` so the endpoint is self-contained.

---

## 3. Files Modified & Added (Frontend Only — Uncommitted)

- Modified [inspectorHelpers.js](file:///d:/login%20docker%20demo/frontend/src/pages/inspector/inspectorHelpers.js) — added `enrichInspectorCameras`, `getBusCameras`, `partitionBusCameras`, `sortCamerasFedsFirst`, and `getCompatibilitySummary`.
- Modified [InspectorCameraCard.jsx](file:///d:/login%20docker%20demo/frontend/src/pages/inspector/InspectorCameraCard.jsx) — prominent `FEDS Camera` badge & border highlight, Route/Bus subtitle, real compatibility chip, processing status badge for FEDS cameras.
- Modified [InspectorRoutesView.jsx](file:///d:/login%20docker%20demo/frontend/src/pages/inspector/InspectorRoutesView.jsx) — hierarchy breadcrumb, Jetson status, assigned camera count, FEDS readiness badge, `Open Bus` drill-down, external drawer trigger support.
- Modified [InspectorBusesView.jsx](file:///d:/login%20docker%20demo/frontend/src/pages/inspector/InspectorBusesView.jsx) — clickable Route breadcrumb, assigned camera count column, separated **FEDS Camera** and **Other Assigned Cameras** sections, honest missing-selection & RBAC-unassigned notices.
- Modified [InspectorCamerasView.jsx](file:///d:/login%20docker%20demo/frontend/src/pages/inspector/InspectorCamerasView.jsx) — `Route › Bus` grouped grid with FEDS-first sorting, `FEDS Cameras` filter, `Open Bus` button, and full hierarchy breadcrumb + FEDS/Route/Bus/Permissions/Compatibility metadata bar in Camera Details.
- Modified [InspectorOverviewView.jsx](file:///d:/login%20docker%20demo/frontend/src/pages/inspector/InspectorOverviewView.jsx) — `sortCamerasFedsFirst` on `My Dashboard` camera cards.
- Modified [InspectorFedsStatusView.jsx](file:///d:/login%20docker%20demo/frontend/src/pages/inspector/InspectorFedsStatusView.jsx) — consistent `'FEDS camera not selected by Admin'` copy.
- Modified [UserDashboard.jsx](file:///d:/login%20docker%20demo/frontend/src/pages/UserDashboard.jsx) — merges `enrichedCameras`, sorts `availableCameras` FEDS-first, and wires `Route ↔ Bus ↔ Camera` drill-down state.
- Modified [user-portal.css](file:///d:/login%20docker%20demo/frontend/src/styles/user-portal.css) — design-token styles for `.up-camera-card.feds-primary`, `.up-feds-preview-pill`, `.up-chip.feds`, `.up-hierarchy-crumb`, `.up-bus-group-header`, `.up-feds-missing-card`.
- Added [inspectorHierarchy.test.jsx](file:///d:/login%20docker%20demo/frontend/src/test/inspectorHierarchy.test.jsx) — `5` tests covering merging, FEDS-first sorting, no auto-selection, full `Route → Bus → FEDS / Other → Camera Details` drill-down, missing FEDS selection, unassigned FEDS camera RBAC notice, and empty states.

---

## 4. Verification Results

| Check | Result | Status |
| :--- | :--- | :---: |
| **Affected Vitest suites (`4` files)** | `4 passed (4)`, **`11 passed (11)`** (`50.47s`, `AFFECTED_EXIT=0`) | **PASS** |
| **Full Frontend Vitest (`26` files, `--no-file-parallelism`)** | **`26 passed (26)`, `124 passed (124)`** (`147.04s`, `VITEST_EXIT=0`) | **PASS** |
| **Vite Production Build** | **`BUILD_EXIT=0`** — `dist/assets/index-BR488noK.js` (`757.32 kB` / gzip `193.01 kB`), `dist/assets/index-BJQ26qcz.css` (`75.28 kB` / gzip `12.66 kB`) | **PASS** |
| **Oxlint (`129` files, `104` rules)** | **`0 errors, 43 warnings`** (`734ms`, `LINT_EXIT=0`). Note: `2` new non-blocking `react(set-state-in-effect)` warnings added at `InspectorRoutesView.jsx:24` and `InspectorBusesView.jsx:29` (drawer drill-open sync; prior baseline was `41`). | **PASS** |
| **Backend / Production DB / Assignments / `user01` / FEDS Selection** | **0 modifications** | **UNCHANGED** |
| **Live Production Deployment** | **NOT deployed** (awaiting review & approval) | **PENDING** |
| **Live Authenticated `user01` Verification** | **Blocked / Not Yet Executed** — Cameras `14` & `15` remain in `ONLINE_PENDING_VERIFICATION` in production (per prior investigation report) and this new UI is not yet deployed. | **PENDING** |

---

## 5. Safety Confirmations & Remaining Issues

- **Preserved:** production assignments, `user01` role/password, FEDS selections (`0` on `BUS-01`), camera `lifecycle_status` (`ONLINE_PENDING_VERIFICATION`), and granular parameter permissions (`14`: `2 edit / 1 view / 7 none`, `15`: `0` rows).
- **No mock camera status introduced** — all online/stream/compatibility/FEDS fields come directly from real API responses.
- **Before live `user01` verification:**
  1. Review and approve deploying these frontend changes to Netlify.
  2. Verify & activate Cameras `14` and `15` in Super Admin Camera Management (`ONLINE_PENDING_VERIFICATION → ACTIVE`) so `user01` can see them.
  3. Optionally assign parameter permissions for `user01` on Camera `15` (currently `0` rows) and select a FEDS camera on `BUS-01` if you want to verify the live **`FEDS Camera`** badge against real production data.
