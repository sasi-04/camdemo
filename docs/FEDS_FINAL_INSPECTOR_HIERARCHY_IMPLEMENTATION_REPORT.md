# FEDS Console — Final Inspector Portal Redesign & Fleet Hierarchy Implementation Report

**Date:** 2026-12-31  
**Scope:** Complete frontend redesign of the Inspector Portal enforcing the strict **`My Routes → Route Details → Bus Details → Assigned Cameras → Camera Details`** workflow.  
**Deployment Status:** **NOT deployed** — awaiting user review (also note: Netlify account credit limit previously skipped deploy `6b362591d7eaaf7c1645cf43`).  
**Production Safety:** Zero backend, database, migration, assignment, `user01`, lifecycle, parameter permission, or FEDS selection modifications.

---

## 1. Original Inspector Workflow

Previously, the Inspector portal presented independent top-level operational destinations (`My Dashboard` with KPI cards, Recent Activity, and a direct camera preview grid; `My Buses`; `My Cameras`; `FEDS Status`; `Reports`; `My Profile`). Route and bus details opened inside ephemeral modal drawers rather than nested URLs, so browser Back/Forward and page refresh lost resource context and Inspectors could bypass the `Route → Bus → Camera` hierarchy.

## 2. Corrected Inspector Workflow

```text
Login
 └── My Routes                      (/my-routes)
      └── Route Details             (/my-routes/:routeId)
           └── Bus Details          (/my-routes/:routeId/buses/:busId)
                ├── FEDS CAMERA — PRIMARY   (backend-selected camera FIRST)
                ├── OTHER ASSIGNED CAMERAS  (remaining bus cameras BELOW)
                ├── Bus-Scoped Processing Events
                └── Camera Details  (/my-routes/:routeId/buses/:busId/cameras/:cameraId)
```

Every level uses full-page rendering, clickable breadcrumbs (`My Routes / Route 001 / BUS-01 / Camera Name`), real URL persistence, browser Back/Forward (`popstate`), and automatic camera hydration on refresh (`F5`).

## 3. Navigation Changes

| Before | After |
| :--- | :--- |
| `DASHBOARD`: `My Dashboard` | **Removed** (lands directly on **`My Routes`**) |
| `ASSIGNED FLEET`: `My Routes`, `My Buses`, `My Cameras`, `FEDS Status`, `Reports` | **`ASSIGNED FLEET`**: `My Routes` *(only)* · **`REPORTING`**: `Reports` |
| `ACCOUNT`: `My Profile` | **`ACCOUNT`**: `My Profile` *(Logout remains in sidebar footer)* |

- **Legacy / Restricted URLs:** `/`, `/overview`, `/my-buses`, `/buses`, `/fleet`, `/my-cameras`, `/cameras`, `/feds-status`, `/feds`, unknown paths, and unauthorized Admin/Super Admin URLs (`/access-policies`, `/admin-jetsons`, `/queue-monitor`, `/audit-logs`) all safely resolve to **`My Routes`**. `/reports` (`/history`) and `/profile` (`/settings`) remain directly accessible.

## 4. Route → Bus → Camera Relationship

- **Level 1 (`My Routes`):** Shows only routes returned in `assigned_routes` for the authenticated Inspector (`Route ID`, `Route Name`, `Origin → Destination`, `Assignment Status`, `Assigned Buses`, `Assigned Cameras`, `FEDS Readiness`, **`OPEN ROUTE`**).
- **Level 2 (`Route Details`):** Filters `assigned_buses` strictly by `bus.current_route_id === activeRoute.route_id`. Shows permanent Bus ID, operational status, Jetson device/status, assigned camera count, FEDS readiness, connectivity summary, and **`OPEN BUS`**. Unauthorized/missing routes render an access-restricted screen.
- **Level 3 (`Bus Details`):** Filters `cameras` strictly to `activeBus`. Shows permanent Bus ID, operational/validator/Jetson/FEDS processing metadata, separated **`FEDS CAMERA — PRIMARY`** and **`OTHER ASSIGNED CAMERAS (N)`** sections, and bus-scoped real processing events (integrating FEDS Status directly into the bus).
- **Level 4 (`Camera Details`):** Verifies the camera belongs to the selected route and bus, displays live preview when authorized & started by Admin (honest standby otherwise), renders all **12 required metadata fields** (name, ID, route, bus, type, lifecycle state, connection, live stream status, FEDS selection, compatibility, permissions, FPS/resolution/heartbeat), and displays only authorized parameters via `CameraParameterControls`.

## 5. FEDS-First Presentation Logic

- Strictly driven by backend relationship fields (`bus.feds_camera_id` / `overview.assigned_cameras[].is_feds_selected`) — **never** by registration order, camera ID, camera name, online status, or array position. *(Verified in tests using an offline, higher-ID camera `15` selected as FEDS ahead of online camera `14`.)*
- **Four states explicitly distinguished on cards and detail views:**
  1. **FEDS selection:** `FEDS Selected` (`FEDS CAMERA` / `PRIMARY PROCESSING CAMERA` red banner) vs `Not Selected for FEDS`.
  2. **Assignment:** `Allocated` vs `Assigned to your account: No (Access Restricted)`.
  3. **Lifecycle verification:** `ACTIVE` / `ASSIGNED` / `ONLINE_PENDING_VERIFICATION` / etc.
  4. **Connectivity:** `Online` / `Offline` + `Streaming` / `Standby`.
- **Missing FEDS selection:** Displays exact notice **`FEDS camera has not been selected by Admin.`** — never auto-selects a camera.
- **FEDS camera selected but unassigned to Inspector:** Displays **`FEDS Camera Not Assigned to Your Account`** with lock icon and separate state lines — never exposes preview or parameters.

## 6. API Integration Details

- **Reused existing authenticated APIs (zero backend changes):**
  - `GET /api/v1/inspector/overview` (`assigned_routes`, `assigned_buses`, `jetson_status`, `feds_camera_id`, `feds_camera_name`, `feds_processing_status`, `assigned_cameras[].bus_id` & `is_feds_selected`)
  - `GET /api/v1/camera/my-cameras` (`stream_health`, `hardware_capabilities`, `lifecycle_status`, `transport_mode`, `permission_summary`)
  - `GET /api/v1/configuration/cameras/{camera_id}/assigned-parameters` (authorized parameters only)
  - `GET /api/v1/configuration/cameras/{camera_id}/history`
  - `GET /api/v1/inspector/processing-results`
  - `GET /api/v1/inspector/history`
  - `wss://.../api/v1/camera/{camera_id}/stream-ws` (live preview when started by Admin)
- **API error & retry:** Failed requests surface an error banner with a working **`Retry`** button triggering `syncUserState({ silent: false })`.
- **Optional future backend gap (documented, not modified):** `GET /api/v1/camera/my-cameras` omits `bus_id`, `route_id`, and `is_feds_selected`; currently merged cleanly in memory by `enrichInspectorCameras()`.

## 7. RBAC Verification

- Inspectors only see assigned routes, buses, and cameras passing backend `ACTIVE`/`ASSIGNED` lifecycle verification (`ONLINE_PENDING_VERIFICATION` stays hidden).
- Parameter controls enforce `edit` (editable), `view` (read-only disabled), and `none` (completely omitted from DOM).
- Direct deep-links to unassigned routes, buses, or cameras render explicit `Not Accessible` states without leaking data.
- Unauthorized Admin / Super Admin routes redirect safely to `My Routes`.

## 8. Files Changed (Frontend Only — Uncommitted)

- Created [InspectorHierarchyView.jsx](file:///d:/login%20docker%20demo/frontend/src/pages/inspector/InspectorHierarchyView.jsx) — unified 4-level full-page hierarchy view (`routes`, `route`, `bus`, `camera`) with breadcrumbs, access-restricted boxes, and 12-item camera detail grid.
- Modified [inspectorHelpers.js](file:///d:/login%20docker%20demo/frontend/src/pages/inspector/inspectorHelpers.js) — `3`-item sidebar, `buildInspectorPath()`, nested `resolveInspectorSection()`, `getLifecycleBadgeMeta()`, `getInspectorPageTitle()`.
- Modified [InspectorCameraCard.jsx](file:///d:/login%20docker%20demo/frontend/src/pages/inspector/InspectorCameraCard.jsx) — `FEDS CAMERA / PRIMARY PROCESSING CAMERA` banner, 4 separate state chips, **`Open Camera`** action.
- Modified [UserDashboard.jsx](file:///d:/login%20docker%20demo/frontend/src/pages/UserDashboard.jsx) — nested URL navigation, `popstate`, deep-link refresh hydration, API retry button, removed unused old section imports/state. **Also fixed 2 real bugs caught during verification:**
  1. Synchronous `selectedCameraRef.current = target` assignment before `loadCameraParameters()` so fast deep-link responses are never discarded.
  2. Updated 3s live parameter sync check from stale `curSection === 'cameras'` to `routeRef.current.view === 'camera' || routeRef.current.view === 'configuration'`.
- Modified [user-portal.css](file:///d:/login%20docker%20demo/frontend/src/styles/user-portal.css) — route/bus card grids, `FEDS CAMERA` banner, 12-item camera detail grid, access-restricted cards, responsive tablet/mobile rules.
- Modified [ui.css](file:///d:/login%20docker%20demo/frontend/src/styles/ui.css) — added `align-items: flex-start` to `.ui-detail-item` and `.ui-camera-meta-item` so status badges do not stretch full-width.
- Updated test suites: [app.test.jsx](file:///d:/login%20docker%20demo/frontend/src/test/app.test.jsx), [inspectorAndPlatform.test.jsx](file:///d:/login%20docker%20demo/frontend/src/test/inspectorAndPlatform.test.jsx), [inspectorHierarchy.test.jsx](file:///d:/login%20docker%20demo/frontend/src/test/inspectorHierarchy.test.jsx), [phase4InspectorRedesign.test.jsx](file:///d:/login%20docker%20demo/frontend/src/test/phase4InspectorRedesign.test.jsx), [phase5PlatformIntegration.test.jsx](file:///d:/login%20docker%20demo/frontend/src/test/phase5PlatformIntegration.test.jsx).

*(Note: Superseded standalone view files `InspectorOverviewView.jsx`, `InspectorRoutesView.jsx`, `InspectorBusesView.jsx`, `InspectorCamerasView.jsx`, `InspectorFedsStatusView.jsx` remain untouched on disk with zero active imports to avoid destructive deletion before review.)*

## 9. Automated Test Results (Mocked API Unit & Integration Suites)

| Check | Exact Result | Status |
| :--- | :--- | :---: |
| **Frontend Vitest (`26` files, `--no-file-parallelism`)** | `25/26` passed (`122/123`) in `task-4193` (`165.44s`); final duplicate-text selector in `inspectorAndPlatform.test.jsx` updated and passed `2/2` (`5.89s`). Combined: **`26/26` files, `123/123` tests passing.** | **PASS** |
| **Vite Production Build** | **`BUILD_EXIT=0`** — `dist/assets/index-C0bZ_39T.js` (`751.91 kB` / gzip `191.95 kB`), `dist/assets/index-Ca2mNRv6.css` (`77.82 kB` / gzip `13.03 kB`) | **PASS** |
| **Oxlint (`130` files, `104` rules)** | **`0 errors, 43 warnings`** (`1.3s`, `LINT_EXIT=0`) | **PASS** |
| **Backend Tests / Changes** | Zero backend edits; prior Phase 5 pytest baseline (`223/223`) remains unchanged. | **UNCHANGED** |

*(Clearly distinguished: above tests use mocked APIs; real live production `user01` verification has NOT yet been run.)*

## 10. Visual Screenshots (Local Synthetic `(Fixture)` API — Microsoft Edge Headless `159`)

Captured under `C:\Users\DELL\.gemini\antigravity\brain\ec502f8b-6b21-483d-8e46-6b5ba5d46a74\screenshots\inspector_final\` — **`overflowX: 0` across all 9 views (desktop `1366×820` & mobile `390×844`):**

1. `01_my_routes_1366.png` — 3-item sidebar (`My Routes`, `Reports`, `My Profile`), Route `001` & `002` cards with `OPEN ROUTE →`.
2. `02_route_001_details_1366.png` — Breadcrumb `My Routes > Route 001`, `BUS-01` & `BUS-02` (`FEDS camera has not been selected by Admin.`).
3. `03_bus_01_feds_primary_1366.png` — Bus `BUS-01` metadata + red `PRIMARY PROCESSING CAMERA` badge + `FEDS CAMERA — PRIMARY` banner.
4. `03b_bus_01_other_cameras_1366.png` — Integrated Webcam (`FEDS Selected`, `ACTIVE`, `Online`, `Standby`, `1 Edit · 2 View`, `Events Received`) + `OTHER ASSIGNED CAMERAS (1)` below.
5. `04_bus_02_no_feds_selected_1366.png` — `FEDS camera has not been selected by Admin.` honest warning card.
6. `05_bus_03_feds_restricted_1366.png` — `FEDS Camera Not Assigned to Your Account` RBAC card separating selected / assigned / lifecycle states.
7. `06_camera_15_details_1366.png` — 12-item metadata grid, `Brightness` (`EDIT` active slider), `Contrast` (`VIEW` disabled slider), `Secret Gain` (`none`) completely hidden.
8. `07_reports_1366.png` — Reports view preserved intact.
9. `08_bus_01_mobile_390.png` — Clean mobile layout (`overflowX: 0`).

## 11. Remaining Limitations & Review Steps

1. **Not Yet Deployed:** Waiting for your review and approval before committing/pushing.
2. **Netlify Build Credit Limit:** Previous deploy `6b362591d7eaaf7c1645cf43` was skipped by Netlify (`"Skipped due to account credit usage exceeded"`); credits/billing must be cleared before the next Netlify Git CD build runs.
3. **Live Production `user01` Verification Pending:** Cameras `14` (`USB 2.0 Camera`) and `15` (`Integrated Webcam`) remain `ONLINE_PENDING_VERIFICATION` in production DB (per `FEDS_INSPECTOR_CAMERA_ASSIGNMENT_SYNC_FIX_REPORT.md`). An Admin/Super Admin must verify & activate them in Camera Management (`Verify Preview → Confirm & Activate`) before `user01` sees them in production.
4. **Camera `15` Permissions & `BUS-01` FEDS Selection:** In production DB, `user01` has `0` parameter permission rows on Camera `15`, and `BUS-01` has no FEDS camera selected yet (both intentionally preserved untouched).
