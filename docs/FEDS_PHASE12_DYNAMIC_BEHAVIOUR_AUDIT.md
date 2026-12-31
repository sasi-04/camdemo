# FEDS Console — Phase 12 Complete Dynamic Behaviour Audit

- **Date:** `2026-12-31`
- **Scope:** Full read-only audit of **Super Admin**, **Admin**, **Inspector**, **Auth/Invitation**, shared state/WS infrastructure, and **Backend WebSocket / Redis Pub/Sub** event publishing.
- **Production Changes Made:** **None** (strictly read-only audit — zero code edits, zero DB edits, zero deployments).
- **Live Baseline Audited Against:** Frontend `05b62da` (`https://camdemo.pages.dev/`) · Backend `34afa7a` + Phase 11 `preview-invitation` patch (`https://zigfeds.zusan.in`).
- **Protected Accounts Untouched:** `admin` (ID `13`), `superadmin` (ID `15`), `user01` (ID `26`).

---

## 1. Executive Summary & Audit Counts

| Metric | Verified Count |
| :--- | ---: |
| **Super Admin active views** | `9` nav hubs / **`27`** routed views (`29` incl. Add Camera sub-tabs) |
| **Admin active views** | `8` nav hubs + Settings / **`25`** routed views (`27` incl. Add Camera sub-tabs) |
| **Inspector + Auth/Invitation active screens** | **`8`** active screens + global shell chrome |
| **Orphaned / unmounted legacy files** | **`7`** (`5` Inspector + `2` SA/Admin sections — zero production imports) |
| **SA / Admin / Shared JSX interactive controls** | **`492`** (`250` buttons, `25` forms, `111` inputs/textareas, `69` selects/filters, `11` tab bars, `26` dialogs/drawers) |
| **Inspector + Auth/Invitation active control entries** | **`35`** (grouped rows covering all buttons, forms, filters, retries, and nav) |
| **Total interactive control entries audited** | **`527`** across active primary modules |
| **Backend Redis Pub/Sub event names (`camera:events`)** | **`25`** distinct event names across **`48`** `event_bus.publish_event` call sites (`15` files) |
| **`window.location.reload()` occurrences** | **`0`** across `frontend/src` |
| **`AbortController` / fetch `signal:` occurrences** | **`0`** across `frontend/src` |
| **Backend WS events emitted but ignored by `useManagementConsoleData.js`** | **`10`** events |
| **Backend mutation domains emitting zero WS events** | **`9`** major domains (Routes, Buses, Validators, Jetsons, User CRUD, Invitations, Parameter Definitions, Role Policies, Inspector Route/Bus Assign) |

### Classification Breakdown (Primary File / Active Control Level)

- **SA / Admin / Shared files (`41` audited: `39` active + `2` orphaned):**
  - `FULLY DYNAMIC`: `2` files (`ParameterLibrarySection.jsx`, `AgentUsbDiscoveryTab.jsx`)
  - `PARTIALLY DYNAMIC`: `35` files (most also carry `REAL-TIME SYNC MISSING` and/or `MANUAL REFRESH REQUIRED` — detailed in §3)
  - `MANUAL REFRESH REQUIRED` (no auto-poll/WS): `10` active screens (`SuperAdminOverviewSection` Fleet KPIs, `RouteMasterSection`, `BusManagementSection`, `ValidatorManagementSection`, `JetsonManagementSection`, `FedsCameraSelectionSection`, `AdminInspectorAssignmentsSection`, `SuperAdminAuditLogsSection`, `AdminOperationalAuditLogsSection`, `AdminParameterUpdatesSection`, plus `CloudflareTunnelPanel` on normal idle state)
  - `WORKING AS DESIGNED`: `2` files (`SettingsSection.jsx`, `AuthenticatedStreamView.jsx`)
  - `BACKEND UPDATE REQUIRED`: Fleet CRUD, User CRUD, Invitations, Parameter Definitions, Role Policies, Route/Bus Inspector assignments, Jetson/Validator live connectivity status, `ws_manager` pre-broadcast authorization drop fix
- **Inspector + Auth/Invitation (`35` active rows):**
  - `FULLY DYNAMIC`: `15`
  - `PARTIALLY DYNAMIC`: `6`
  - `WORKING AS DESIGNED`: `14`
  - `MANUAL REFRESH REQUIRED`: `0` (currently masked by 3s REST polling when tab is visible)
  - `BUTTON NOT FUNCTIONAL`: `0` in active views (`InspectorBusesView.jsx` & `InspectorCamerasView.jsx` have broken legacy prop names `onSelect`/`onViewParameters`, but both files are **unmounted**)
  - `STATIC / HARDCODED` (backend data columns): `JetsonDevice.connectivity_status`, `JetsonDevice.last_heartbeat_at`, `ValidatorDevice.status` (`BACKEND UPDATE REQUIRED`)

---

## 2. Top Critical & High-Impact Defects Found

| Severity | Defect | Exact Location | Classification | Impact |
| :---: | :--- | :--- | :--- | :--- |
| **CRITICAL** | **Refetch / infinite-loop risk on error:** inline `setError` arrow prop is in `loadStatus` `useCallback` deps, causing `/admin/cloudflare/status` to re-fetch every 3s poll — and endlessly loop if the API returns an error | `CloudflareTunnelPanel.jsx:24-34`, `SuperAdminDashboard.jsx:201`, `AdminDashboard.jsx:377,540` | `PARTIALLY DYNAMIC`, `REAL-TIME SYNC MISSING` | Spams backend API on error; breaks clean diagnostics refresh |
| **CRITICAL** | **Pre-broadcast DB mutation silently drops WS revocation/deletion events for Inspectors:** `ws_manager._filter_camera_authorized_targets` checks `CameraAssignment.status == "allocated"` *after* DB already marked it deleted/blocked/revoked | `app/services/ws_manager.py:78-87,114-126`; `camera_service.py:274-278`; `admin.py:424-438,554-567`; `admin_fleet.py:497,540` | `BACKEND UPDATE REQUIRED`, `REAL-TIME SYNC MISSING` | Immediate WS UI revocation & stream teardown never reach the affected Inspector |
| **HIGH** | **Stale Inspector table after create/edit/toggle in Admin panel:** prefers local `inspectors` state over `users` prop, only reloads when `users.length` changes; `handleCreate`/`handleEdit`/`toggleActive` never call `loadInspectors()` | `AdminPanelSections.jsx:324,335-336,387,410,424` | `PARTIALLY DYNAMIC`, `MANUAL REFRESH REQUIRED` | Admin edits/deactivates Inspector and still sees stale row until manual refresh |
| **HIGH** | **Post-mutation refresh silently dropped:** `if (syncInFlightRef.current && silent) return` discards explicit `await loadDashboard({ silent: true })` calls if a 3s poll happens to be in flight | `useManagementConsoleData.js:201` | `PARTIALLY DYNAMIC` | Save appears to finish without refreshing sibling screens or KPI counts |
| **HIGH** | **No WS reconnection with refreshed JWT:** when `apiService.js` silently refreshes an expired access token, `wsService` keeps the old token; close codes `4401`/`4403` stop reconnect silently | `apiService.js:12-44`, `wsService.js:153-156`, `UserDashboard.jsx:403-405` | `PARTIALLY DYNAMIC`, `REAL-TIME SYNC MISSING` | Real-time updates die silently after access token expiry (15 min) |
| **HIGH** | **Jetson & Validator connectivity columns are static/manual:** zero code updates `JetsonDevice.connectivity_status`, `JetsonDevice.last_heartbeat_at`, or `ValidatorDevice.status` from agent WS, relay telemetry, or MQTT | `app/models/jetson_device.py:68`, `fleet_service.py:1054,1104,1213,1274-1275,1324`, `inspector.py:209,211` | `STATIC / HARDCODED`, `BACKEND UPDATE REQUIRED` | Fleet & Inspector screens show stale manual Jetson/Validator status |
| **HIGH** | **Missing `feds.selection.updated` handling on both Admin/SA & Inspector:** backend emits it, **neither** `useManagementConsoleData.js` nor `UserDashboard.jsx` nor `FedsCameraSelectionSection.jsx` subscribes | `fleet_service.py:1602,1659`, `useManagementConsoleData.js:454`, `UserDashboard.jsx:391-400`, `FedsCameraSelectionSection.jsx` | `REAL-TIME SYNC MISSING` | Changing selected FEDS camera does not push live across roles/tabs |
| **MEDIUM** | **Misleading partial CSV export:** `Export CSV` exports only current page (`rows`, max `25`), not full filtered dataset (`totalCount`) | `ReportsHistorySection.jsx:146` | `PARTIALLY DYNAMIC` | Operators think they exported full report when rows are truncated |
| **MEDIUM** | **Bus-assignment failure shown inside green success banner:** `handleRegisterIpCamera` calls `assignAdminCameraToBus` even for Super Admin and embeds error text inside `setOk(...)` | `DynamicAddCameraPanel.jsx:565-569` | `PARTIALLY DYNAMIC` | False-positive green success notification |
| **MEDIUM** | **False optimistic clipboard success:** catches/ignores failure and still prints `'...copied to clipboard.'` | `AdminPanelSections.jsx:598,608,623`, `SuperAdminUsersSection.jsx:426,442` | `PARTIALLY DYNAMIC` | User thinks link/username was copied when clipboard API failed |
| **MEDIUM** | **Inspector password change doesn't refresh/logout session:** backend revokes all refresh tokens & streams (`inspector.py:106,115-116`) while UI stays signed in with dead refresh token | `UserDashboard.jsx:669-672` | `PARTIALLY DYNAMIC` | Subsequent token refresh unexpectedly fails later |
| **MEDIUM** | **Initial `cameraOnline: false` masks REST `is_online: true`:** `streamMap[camId]?.cameraOnline ?? isCameraTrulyOnline(cam)` treats default `false` as authoritative | `InspectorCameraCard.jsx:26`, `InspectorHierarchyView.jsx:316,450,579`, `cameraStreamManager.js:46` | `PARTIALLY DYNAMIC` | Online camera can flash Offline before `stream.status` arrives |
| **MEDIUM** | **Eager background JPEG viewer WS:** `CameraStreamContext` attaches live viewer WebSockets on `camera.stream.started` even when Inspector is on `/profile` or `/reports` | `CameraStreamContext.jsx:23-26`, `cameraStreamManager.js:615-626` | `PARTIALLY DYNAMIC` | Unnecessary bandwidth/relay load on non-video screens |
| **MEDIUM** | **Non-relay `is_online` bug:** `getattr(camera, "is_online", False) is not False` evaluates `None` as **`True` (Online)**; `/camera/my-cameras` returns stale DB `camera.last_heartbeat_at` instead of `stream_health.last_heartbeat_at` | `app/api/camera.py:66,82`, `app/api/inspector.py:258` | `BACKEND UPDATE REQUIRED` | Potential false `Online` badge / stale heartbeat |
| **MEDIUM** | **Destructive actions without confirm dialog / dialogs closed before `await`:** cascading route/bus revoke (`AdminInspectorAssignmentsSection.jsx:217,242`), Revoke camera (`RegisteredCameraCardGrid.jsx:355`), `SuperAdminDashboard.jsx:704`, `AdminDashboard.jsx:667`, `QueueManagementSection.jsx:320,346` | Listed paths | `PARTIALLY DYNAMIC` | Accidental destructive action; lost spinner during async execution |
| **MEDIUM** | **Excessive / stacked polling & duplicate API calls:** 3s global poll fires `14–19` endpoints on every tab (even `settings`/`fleet`/`audit`), stacked with 10s (`AdminOverviewSection`, `LiveCameraStatusSection`), 15s (`SystemMonitoringSection`), unpaused 8s retry (`LiveCameraStatusSection`), and duplicate `getSuperAdminParameters()` (`:235-236`) + double `/monitoring/system` | `useManagementConsoleData.js:44,235-236,298,439`, `SuperAdminDashboard.jsx:522,526`, `AdminDashboard.jsx:549,553` | `PARTIALLY DYNAMIC` | Unnecessary EC2/DB load and race contention |
| **LOW-MED** | **Inconsistent Online/Streaming KPI formulas across 4 screens** | `OverviewSection.jsx:226`, `CameraManagementSection.jsx:81`, `LiveCameraStatusSection.jsx:42-50`, `RegisteredCameraCardGrid.jsx:146` | `PARTIALLY DYNAMIC` | Same camera counts differently across tabs |
| **LOW-MED** | **Unlocked controls during save / missing `requestSeq` / zero `AbortController`** | `UserParameterPermissionsSection.jsx`, `RoleAccessPoliciesSection.jsx`, `UserDashboard.jsx:560-589`, Fleet/Audit/Allocation screens | `PARTIALLY DYNAMIC` | Race conditions & stale responses overwriting newer saves |
| **LOW** | **Missing pagination (`limit=50`/`200` caps), raw timestamps, URL tab sync, duplicate Close button** | Fleet sections, `AdminInspectorAssignmentsSection.jsx`, `CameraManagementSection.jsx:62,155`, `CameraConfigurationSection.jsx:181`, `UserCameraAllocationSection.jsx:276,344,650`, `VerifyPreviewModal.jsx:63` | `PARTIALLY DYNAMIC` | Truncation risk beyond 50 rows; minor UX inconsistency |

---

## 3. Complete Screen Inventory Matrix (All 3 Roles)

### A. Super Admin & Admin & Shared Management Screens (`41` files)

| File (`frontend/src/...`) | Screen(s) | Controls (`btn/form/inp/sel/tab/dlg`) | Classification |
| :--- | :--- | :---: | :--- |
| `pages/SuperAdminDashboard.jsx` | Shell + 9 hubs (27 views) | `2/0/0/0/5/1` | `PARTIALLY DYNAMIC` |
| `pages/AdminDashboard.jsx` | Shell + 8 hubs + Settings (25 views) | `3/0/0/0/5/1` | `PARTIALLY DYNAMIC` |
| `hooks/useManagementConsoleData.js` | Shared state/sync/mutation hook | `0` (15+ mutations) | `PARTIALLY DYNAMIC`, `REAL-TIME SYNC MISSING` |
| `pages/sections/SuperAdminOverviewSection.jsx` | SA Overview KPIs | `6/0/0/0/0/0` | `PARTIALLY DYNAMIC`, `MANUAL REFRESH REQUIRED`, `REAL-TIME SYNC MISSING` |
| `pages/sections/OverviewSection.jsx` | Shared Overview body | `8/0/0/0/0/0` | `PARTIALLY DYNAMIC` |
| `pages/sections/RouteMasterSection.jsx` | Fleet → Routes | `9/2/10/1/0/2` | `PARTIALLY DYNAMIC`, `MANUAL REFRESH REQUIRED`, `REAL-TIME SYNC MISSING`, `BACKEND UPDATE REQUIRED` |
| `pages/sections/BusManagementSection.jsx` | Fleet → Buses | `17/3/5/4/0/3` | `PARTIALLY DYNAMIC`, `MANUAL REFRESH REQUIRED`, `REAL-TIME SYNC MISSING` |
| `pages/sections/ValidatorManagementSection.jsx` | Fleet → Validators | `7/2/4/5/0/1` | `PARTIALLY DYNAMIC`, `MANUAL REFRESH REQUIRED`, `REAL-TIME SYNC MISSING` |
| `pages/sections/JetsonManagementSection.jsx` | Fleet → Jetsons | `9/2/6/7/0/2` | `PARTIALLY DYNAMIC`, `MANUAL REFRESH REQUIRED`, `REAL-TIME SYNC MISSING` |
| `pages/sections/CameraManagementSection.jsx` | Cameras hub | `17/1/1/3/1/3` | `PARTIALLY DYNAMIC` |
| `pages/sections/CloudflareTunnelPanel.jsx` | Ops/Monitoring → Diagnostics | `5/1/1/1/0/0` | `PARTIALLY DYNAMIC`, `MANUAL REFRESH REQUIRED`, `REAL-TIME SYNC MISSING` |
| `pages/sections/LiveCameraStatusSection.jsx` | Cameras → Live Status | `8/0/1/2/0/1` | `PARTIALLY DYNAMIC` |
| `pages/sections/TestCameraSection.jsx` | *(Orphaned — unmounted)* | `4/0/0/2/0/0` | `PARTIALLY DYNAMIC` |
| `pages/sections/FedsCameraSelectionSection.jsx` | FEDS → Camera Selection | `7/1/1/1/0/1` | `PARTIALLY DYNAMIC`, `MANUAL REFRESH REQUIRED`, `REAL-TIME SYNC MISSING` |
| `pages/sections/ParameterLibrarySection.jsx` | FEDS → Global Parameters / Catalog | `10/2/15/3/0/0` | `FULLY DYNAMIC` (SA) / `WORKING AS DESIGNED` (Admin) |
| `pages/sections/ParameterAllocationSection.jsx` | FEDS → Camera Parameters | `3/0/1/1/0/0` | `PARTIALLY DYNAMIC`, `REAL-TIME SYNC MISSING` |
| `pages/sections/CameraConfigurationSection.jsx` | FEDS → Parameter Values | `2/0/4/2/0/0` | `PARTIALLY DYNAMIC` |
| `pages/sections/SuperAdminUsersSection.jsx` | SA → Users | `13/2/14/2/0/2` | `PARTIALLY DYNAMIC`, `REAL-TIME SYNC MISSING` |
| `pages/sections/AdminPanelSections.jsx` | Admin Overview + Inspector Mgmt | `23/2/13/1/0/4` | `PARTIALLY DYNAMIC`, `REAL-TIME SYNC MISSING` |
| `pages/sections/UserCameraAllocationSection.jsx` | Access → Resource Hierarchy | `14/0/2/5/0/0` | `PARTIALLY DYNAMIC`, `REAL-TIME SYNC MISSING` |
| `pages/sections/AdminInspectorAssignmentsSection.jsx` | Access → Inspector Overview (SA+Admin) | `8/2/1/3/0/0` | `PARTIALLY DYNAMIC`, `MANUAL REFRESH REQUIRED`, `REAL-TIME SYNC MISSING` |
| `pages/sections/InspectorAssignmentsSection.jsx` | *(Orphaned — unmounted)* | `1/0/1/0/0/0` | `MANUAL REFRESH REQUIRED`, `REAL-TIME SYNC MISSING` |
| `pages/sections/UserParameterPermissionsSection.jsx` | Access → Parameter Permissions | `7/0/1/2/0/0` | `PARTIALLY DYNAMIC`, `REAL-TIME SYNC MISSING` |
| `pages/sections/RoleAccessPoliciesSection.jsx` | Access → Admin Role Policies (SA) | `3/1/1/0/0/0` | `PARTIALLY DYNAMIC`, `REAL-TIME SYNC MISSING` |
| `pages/sections/SystemMonitoringSection.jsx` | Ops/Monitoring → Health & MQTT | `4/0/0/0/0/0` | `PARTIALLY DYNAMIC` |
| `pages/sections/QueueManagementSection.jsx` | Ops/Monitoring → Queue & Worker | `3/0/0/1/0/2` | `PARTIALLY DYNAMIC` |
| `pages/sections/PassengerValidationSection.jsx` | Ops/Monitoring → Validations | `3/0/2/3/0/0` | `PARTIALLY DYNAMIC` |
| `pages/sections/AlertsSection.jsx` | Ops/Monitoring → Alerts | `3/1/2/0/0/0` | `PARTIALLY DYNAMIC` |
| `pages/sections/ReportsHistorySection.jsx` | Reports → Operational Reports | `4/0/2/3/0/0` | `PARTIALLY DYNAMIC` |
| `pages/sections/MessageExplorerSection.jsx` | Ops/Monitoring → Message Explorer | `4/0/1/2/0/1` | `PARTIALLY DYNAMIC` |
| `pages/sections/SettingsSection.jsx` | Settings (`localStorage` prefs) | `0/0/0/2/0/0` | `WORKING AS DESIGNED` |
| `pages/sections/SuperAdminAuditLogsSection.jsx` | Reports → Audit Logs (SA) | `4/0/1/1/0/1` | `MANUAL REFRESH REQUIRED`, `REAL-TIME SYNC MISSING` |
| `pages/sections/AdminOperationalAuditLogsSection.jsx` | Reports → Audit Logs (Admin) | `3/0/1/1/0/0` | `MANUAL REFRESH REQUIRED`, `REAL-TIME SYNC MISSING` |
| `pages/sections/AdminParameterUpdatesSection.jsx` | Reports → Parameter History (Admin) | `3/0/0/2/0/0` | `MANUAL REFRESH REQUIRED`, `REAL-TIME SYNC MISSING` |
| `components/camera/DynamicAddCameraPanel.jsx` | Add Camera / ONVIF / RTSP | `5/0/0/0/0/0` | `PARTIALLY DYNAMIC` |
| `components/camera/AgentUsbDiscoveryTab.jsx` | Add Camera → Integrated/USB | `1/0/1/0/0/0` | `FULLY DYNAMIC` |
| `components/camera/OnvifDiscoveryTab.jsx` | Add Camera → ONVIF Discovery | `7/1/9/6/0/0` | `PARTIALLY DYNAMIC` |
| `components/camera/ManualIpRtspTab.jsx` | Add Camera → Manual IP/RTSP | `4/1/7/3/0/0` | `PARTIALLY DYNAMIC` |
| `components/camera/RegisteredCameraCardGrid.jsx` | Cameras → Registered Cameras | `13/1/3/0/0/0` | `PARTIALLY DYNAMIC` |
| `components/camera/VerifyPreviewModal.jsx` | Camera Verify / Preview Modal | `2/0/0/0/0/1` | `PARTIALLY DYNAMIC` |
| `components/camera/AuthenticatedStreamView.jsx` | Shared WSS live preview | `1/0/0/0/0/0` | `WORKING AS DESIGNED` |

### B. Inspector Portal & Auth / Invitation (`8` active screens + shell + `5` unmounted legacy)

- **AuthPage (`/`)** & **AcceptInvitationPage (`/accept-invitation`):** Sign In, Activate Account, Preview Username (`POST /api/v1/auth/preview-invitation`), Copy Username, ThemeSwitcher, password toggles — **`FULLY DYNAMIC` / `WORKING AS DESIGNED`**.
- **UserDashboard Shell:** Sidebar nav (`My Routes`, `Reports`, `My Profile`), Logout, Error Retry/Dismiss — **`FULLY DYNAMIC`**.
- **InspectorHierarchyView (4 nested levels):**
  - Level 1 My Routes (`/my-routes`): Refresh, Search/Reset, Open Route — **`FULLY DYNAMIC`** (live reassignment relies on 3s poll).
  - Level 2 Route Details (`/my-routes/:routeId`): Breadcrumb, Refresh, Search/Reset, Open Bus — **`FULLY DYNAMIC`**.
  - Level 3 Bus Details (`/my-routes/:routeId/buses/:busId`): Breadcrumb, Refresh, Open Camera, `Retry Stream` — **`FULLY DYNAMIC`** / **`PARTIALLY DYNAMIC`** (`streamMap` default `false` bug).
  - Level 4 Camera Details (`/my-routes/:routeId/buses/:busId/cameras/:cameraId`): Refresh, slider/toggle (`PUT`, 350ms debounce), Reset Override (missing `paramSeqRef`/`pendingParamIdsRef` race guard), Resolution change (doesn't refresh `inspectorHistory`), Retry buttons — **`PARTIALLY DYNAMIC`**.
- **InspectorReportsView (`/reports`):** Refresh, Tabs, Filters, CSV export — **`PARTIALLY DYNAMIC`** (`REAL-TIME SYNC MISSING` for `passenger.validation.created`).
- **InspectorProfileView (`/profile`):** Local settings + Change Password (`POST /inspector/change-password`) — **`PARTIALLY DYNAMIC`** (must refresh/logout after backend revokes refresh tokens).
- **Unmounted legacy files (`5`):** `InspectorOverviewView.jsx`, `InspectorRoutesView.jsx`, `InspectorBusesView.jsx`, `InspectorCamerasView.jsx`, `InspectorFedsStatusView.jsx` (note `InspectorBusesView` & `InspectorCamerasView` pass invalid `onSelect`/`onViewParameters` props to `InspectorCameraCard`).

---

## 4. Backend WebSocket Event Matrix (`camera:events` Redis Pub/Sub)

### Currently Published Events (`25` event names, `48` call sites)
- **Camera & Stream:** `camera.created` (SA/Admin), `camera.updated` (SA/Admin/user on update & active; SA/Admin only on verify & ONVIF register), `camera.status` (SA/Admin/user), `camera.stream.started` / `camera.stream.stopped` (SA/Admin/user), `camera.deleted` (SA/Admin/user — **dropped for affected `user`**), `test_camera.event` (SA only).
- **Assignments & Permissions:** `camera.assignment_changed` (SA/Admin/user, scoped — **`blocked`/`revoked` dropped for affected `user`**), `camera.permissions_updated` (SA/Admin/user, scoped).
- **Parameters:** `parameter.assignment_changed` (SA/Admin/user), `parameter.updated` (SA/Admin/user), `parameter.user_updated` (target `user`).
- **FEDS & Device:** `feds.selection.updated` (SA/Admin/user — **ignored by all frontends!**), `device.updated` (SA/Admin/user).
- **System / MQTT / Worker / Alerts:** `system.health` (SA/Admin/user), `mqtt.message.received`, `queue.updated`, `worker.status`, `message.processing`, `passenger.validation.created`, `message.processed` / `message.failed`, `message.retrying`, `message.dlq`, `alert.resolved` (all SA/Admin only).
- **Direct (non-Redis) WS:** `system.connected`, `pong`, `stream.status`, `stream.started`.

### Backend Events Missing (`BACKEND UPDATE REQUIRED`)
1. `route.updated` (`create_route`, `update_route`, `set_route_status`)
2. `bus.updated` (`create_bus`, `update_bus`, `reassign_bus_route`, `update_bus_status`)
3. `validator.updated` (`create_validator`, `update_validator`, `set_validator_active`, + live update from MQTT)
4. `jetson.updated` (`create_jetson`, `update_jetson`, `set_jetson_active`, + live connectivity/heartbeat from agent WS)
5. `camera.bus_assigned` (`assign_camera_to_bus`, `admin_update_camera_cf_hostname`)
6. `inspector.assignment_changed` (`assign_inspector_route`, `assign_inspector_bus`, `revoke_inspector_route`, `revoke_inspector_bus`)
7. `parameter.definition_updated` (parameter type/definition CRUD)
8. `policy.updated` (Admin role policy CRUD & bulk updates)
9. `user.updated` (create/edit/activate/deactivate/delete/`can_create_inspectors`/password change)
10. `invitation.updated` (create/accept)
11. `alert.fired` (proactive threshold alert broadcast instead of pull-only)
12. `worker.heartbeat` timeout & camera heartbeat timeout reaper emitting `camera.status`
13. **Fix delivery order** for `camera.deleted`, `camera.assignment_changed` (`blocked`/`revoked`), and cascade revokes so affected Inspectors receive the event **before** `CameraAssignment` lookup excludes them (or pass explicit `notify_user_ids` in the envelope).

---

## 5. Cross-Role Synchronization Matrix

| Scenario | Current State | Expected Target State |
| :--- | :--- | :--- |
| **1. Fleet update (SA edits/creates Bus/Route)** | SA refreshes local table only; Admin & Inspector rely on manual refresh or ≤3s poll (if assigned) | Emit `bus.updated`/`route.updated` → SA/Admin Fleet + Overview KPIs + affected Inspector route/bus views update live |
| **2. Inspector Route/Bus assignment** | Admin refreshes local table only; Inspector relies on ≤3s poll | Emit `inspector.assignment_changed` (target user + SA/Admin) → updates assignment screens & Inspector hierarchy live |
| **3. Camera assignment / revoke / block** | `allocate` pushes; **`block`/`revoke`/`delete` dropped for affected Inspector** by `ws_manager.py` | Deliver revoke/block/delete to affected `user` via explicit target IDs → immediate UI removal + `stopStream()` |
| **4. FEDS camera selection** | Backend emits `feds.selection.updated`, **but zero frontends listen**; Jetson agent push still pending hardware contract | Subscribe in `useManagementConsoleData`, `FedsCameraSelectionSection`, and `UserDashboard` → all 3 roles update live immediately |
| **5. Camera online/offline** | Agent disconnect pushes `camera.status`; heartbeat timeout has no background reaper; `streamMap` `??` bug masks `true` REST state; Jetson/Validator status static | Fix `??` bug, non-relay `is_online` bug, add background heartbeat reaper + live Jetson/Validator status updates |
| **6. Parameter update / permission change** | Permission changes push; default value changes rely on 3s poll on SA/Admin; Inspector `handleResetOverride` lacks race guard | Wire `parameter.*` WS events into `useManagementConsoleData` + lock checkboxes during save + add `paramSeqRef` to `handleResetOverride` |

---

## 6. Recommended Phased Implementation & Deployment Plan (**REQUIRES APPROVAL**)

No code or production changes have been made. Recommended controlled sequence (local implementation & tests first, separate approval before production deploy):

1. **Group 1 — Critical Bug Fixes & Shared Frontend Sync (Frontend only, zero DB change):**
   - Stabilize `setError`/`setSuccess` callbacks in `SuperAdminDashboard.jsx` & `AdminDashboard.jsx` (fixes `CloudflareTunnelPanel` infinite-loop risk).
   - Fix `syncInFlightRef` post-mutation refresh queueing in `useManagementConsoleData.js` (queue 1 trailing refresh instead of dropping it).
   - Fix `AdminPanelSections.jsx` stale Inspector table after create/edit/toggle.
   - Reconnect `wsService` with refreshed JWT when `apiService.js` rotates access token; handle `4401`/`4403` cleanly.
   - Fix `streamMap[camId]?.cameraOnline ?? isCameraTrulyOnline(cam)` masking bug and stop eager JPEG WS attachment on non-video tabs.
   - Fix clipboard false success, `DynamicAddCameraPanel` green error banner, `VerifyPreviewModal` duplicate Close button, `ReportsHistorySection` full-dataset CSV export, `handleResetOverride` race guard, and Inspector password-change session refresh/logout.
   - Add `AbortController` / `requestSeq` guards across Fleet, Audit, Allocation, and `useManagementConsoleData.js`, plus lock checkboxes during save in `UserParameterPermissionsSection.jsx` & `RoleAccessPoliciesSection.jsx`.
   - Add confirm dialogs on cascading revokes & camera Revoke; keep confirm dialogs open until `await` completes.
2. **Group 2 — Wire Existing 10 Ignored Backend WS Events (Frontend only):**
   - Subscribe `useManagementConsoleData.js`, `FedsCameraSelectionSection.jsx`, `UserDashboard.jsx`, and `SystemMonitoringSection.jsx` to `feds.selection.updated`, `camera.assignment_changed`, `camera.permissions_updated`, `parameter.assignment_changed`, `parameter.updated`, `parameter.user_updated`, `system.health`, `mqtt.message.received`, `message.processing`, `message.retrying`.
   - Unify `isCameraTrulyOnline` / streaming KPI helper across Overview, Registered, Live Status, and Inspector cards.
   - Scope polling cleanly by active tab (stop firing 14–19 requests every 3s on unrelated tabs; remove duplicate 10s/15s child timers and duplicate `getSuperAdminParameters()` / `/monitoring/system` fetches; pause 8s HTTP retry when tab hidden).
3. **Group 3 — Backend Event Delivery & Live Device Status (Backend only, zero DB schema changes):**
   - Fix `ws_manager.py` pre-broadcast authorization drop using explicit `notify_user_ids` for `camera.deleted`, `camera.assignment_changed` (`blocked`/`revoked`), and cascade revokes.
   - Fix non-relay `is_online` `None -> True` bug (`camera.py:66`, `inspector.py:258`) and stale `last_heartbeat_at` (`camera.py:82`).
   - Emit WS events for Route/Bus/Validator/Jetson CRUD, `assign_camera_to_bus`, `inspector.assignment_changed`, `parameter.definition_updated`, `policy.updated`, `user.updated`, `invitation.updated`, and `camera.updated` (`user` role on verify activation).
   - Add `queue.updated` on unexpected DLQ error (`message_worker.py:181`), and update Jetson/Validator connectivity status from actual agent/MQTT heartbeats + background camera heartbeat-timeout reaper.
4. **Group 4 — Cross-Role Regression Tests & Live Verification:**
   - Add frontend + backend tests for all 6 cross-role scenarios, WS reconnect after token refresh, revoke push delivery, stale-response cancellation, and tab-scoped polling.
   - Run full Vitest, pytest, Vite build, and Oxlint locally.
   - **Separate Deployment Approval Gate:** Push frontend to `origin/main` (Cloudflare Pages `https://camdemo.pages.dev/`) and rebuild/recreate only `prod_login_api` (and `prod_login_worker` if `message_worker.py` changes) on EC2. Verify live with read-only two-session tests (keeping protected accounts `admin` 13, `superadmin` 15, `user01` 26 and camera assignments untouched).

---

## 7. Remaining Open Dependencies / Clarifications

- **Approval needed** to begin Group 1 + Group 2 locally (frontend-only), and/or Group 3 (backend-only, zero DB schema changes).
- **Orphaned files cleanup:** Confirm whether to leave the 7 unmounted legacy files untouched (`InspectorOverviewView`, `InspectorRoutesView`, `InspectorBusesView`, `InspectorCamerasView`, `InspectorFedsStatusView`, `InspectorAssignmentsSection`, `TestCameraSection`) during Phase 12.
- **Separate pre-existing items:** Cameras `14` & `15` remain `ONLINE_PENDING_VERIFICATION` in prod DB; Jetson FEDS push remains pending SeedJetson agent contract; no SMTP/email provider configured.
