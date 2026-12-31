# FEDS Console — Phase 0 UI/UX Restructuring Audit

**Audit Date:** 2026-12-31  
**Verified Repository Branch & HEAD:** `release/admin-camera-onboarding-prep-2026-12-31` at `34afa7a79c8cda8d844fb9cd6169ffe18c16d104`  
**Verified Production State (Read-Only):** Both AWS EC2 (`https://zigfeds.zusan.in`) and Netlify (`https://feds-camera-control.netlify.app/`, deploy `6b35e98161ef585f53ab1d22`) are **already live at `34afa7a`**. *(Corrects the earlier note describing `34afa7a` as local-only.)*  
**Untracked Local Files Preserved Untouched:** `docs/LOCAL_DEMO_GUIDE.md`, `mqtt/`, `scripts/seed_local_demo.py`.  
**Protected Production Accounts (Untouched):** `admin` (ID `13`), `superadmin` (ID `15`), `user01` (ID `26`).  
**Phase 0 Scope:** Strictly read-only audit & planning documentation. **Zero application code modified.**

---

## 1. Current State Snapshot (Quantitative)

| Metric | Actual Count |
| :--- | :--- |
| Super Admin sidebar navigation items (`SUPER_ADMIN_NAV_GROUPS`) | **9 items** across 3 groups *(consolidated from 24 in Phase 2)* |
| Admin sidebar navigation items (`ADMIN_NAV_GROUPS`) | **8 items** across 3 groups *(consolidated from 22 in Phase 3)* |
| Inspector sidebar navigation items (`UserDashboard.jsx`) | **7 items** across 3 groups *(redesigned & decomposed in Phase 4)* |
| Section components under `frontend/src/pages/sections/` | **32 files** (2 completely unreferenced, 2 duplicate exports inside `AdminPanelSections.jsx`) |
| Shared UI primitives under `frontend/src/components/ui/` | **20 components** (strong foundation — reuse!) |
| Layout components under `frontend/src/components/layout/` | **6 components** (`DashboardSidebar` lacks collapsible groups) |
| Oversized frontend modules (>600 lines) | `useManagementConsoleData.js` (`1,255`), `TestCameraSection.jsx` (`641`, retained for backend `/super-admin/test-camera/*` diagnostic pipeline), `UserCameraAllocationSection.jsx` (`636`), `SystemMonitoringSection.jsx` (`601`) *(Phase 4 decomposed `UserDashboard.jsx` into 9 focused modules under `pages/inspector/`)* |
| Backend API routers (`app/api/router.py`) | **17 routers** (all preserved — zero backend rewrites needed) |

---

## 2. Complete Existing Feature Inventory

Classification key:
1. **Keep** — keep functionally unchanged.
2. **Relocate** — move to a clearer section / group.
3. **Consolidate** — merge duplicate surfaces into one source of truth.
4. **Redesign** — improve UX/layout/progressive disclosure while preserving APIs.
5. **Fix** — address real UX/dead-code/consistency defect.
6. **Advanced/Diag** — preserve inside collapsible Diagnostics / System Operations view.

| Current Page / Section | Route(s) | Roles | Primary Component | Backend APIs Used | Status | UX / IA Problems | Class | Target New Location |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Platform Overview | `/`, `/overview` | SA | `SuperAdminOverviewSection.jsx` (`195L`) | `/super-admin/dashboard`, `/queue/status`, `/monitoring/system` | Working | Also embeds `OverviewSection.jsx` (`467L`) — high metric density | Redesign | SA **Overview** (single scannable cockpit) |
| Operational Overview | `/`, `/overview` | Admin | `AdminPanelSections.jsx#AdminOverviewSection` | `/admin/dashboard`, `/admin/cloudflare/status` | Working | Overlaps `OverviewSection.jsx` | Consolidate / Redesign | Admin **Overview** |
| Route Master / Route Directory | `/routes`, `/admin-routes` | SA (CRUD), Admin (RO) | `RouteMasterSection.jsx` (`316L`) | `/super-admin/routes`, `/admin/routes` | Working | Separate menu IDs; lacks unified bus-count drilldown link | Keep / Relocate | SA **Fleet Management → Routes**; Admin **Fleet → Routes** |
| Bus Management / Bus & Route Mgmt | `/buses`, `/bus-routes` | SA (CRUD), Admin (assign/status) | `BusManagementSection.jsx` (`408L`) | `/super-admin/buses`, `/admin/buses` | Working | No unified **Bus Detail View** showing route + validator + Jetson + cameras + FEDS in one place | Redesign | SA **Fleet Management → Buses** (+ Detail Drawer/Page); Admin **Fleet → Buses** |
| Validator Management / Devices | `/validators`, `/admin-validators` | SA (CRUD), Admin (RO) | `ValidatorManagementSection.jsx` (`233L`) | `/super-admin/validators`, `/admin/validators` | Working | Good table; should link straight to owning Bus | Relocate | SA **Fleet Management → Validators**; Admin **Fleet → Validators** |
| Jetson Devices | `/jetsons`, `/admin-jetsons` | SA (CRUD), Admin (RO) | `JetsonManagementSection.jsx` (`379L`) | `/super-admin/jetsons`, `/admin/jetsons` | Working (HW pending) | **DUPLICATED** inside `CameraManagementSection` tab AND standalone sidebar item | Consolidate | Central: **Fleet → Jetson Devices** (contextual shortcut inside Camera Operations) |
| Camera Management | `/cameras` | SA, Admin | `CameraManagementSection.jsx` (`396L`) + `DynamicAddCameraPanel.jsx` (`1,365L`) + `RegisteredCameraCardGrid.jsx` (`411L`) | `/admin/cameras`, `/super-admin/cameras`, `/camera-agent/*`, `/admin/cameras/{id}/bus` | Working (HW pending) | Now hosts **8 tabs** embedding `JetsonManagementSection`, `FedsCameraSelectionSection`, and `CloudflareTunnelPanel` — duplicates 3 sidebar pages! `DynamicAddCameraPanel` is `1,365L` | Consolidate / Redesign | One central **Camera Operations** hub (Registered, Add/ONVIF/Manual guided flow, Preview, Compatibility, Bus Assignment) |
| Cloudflare & Connectivity | `/connectivity` | SA, Admin | `CloudflareTunnelPanel.jsx` (`272L`) | `/admin/cloudflare/status`, `/admin/cloudflare/diagnostics`, `/camera-agent/discovered-devices` | Working (CF env missing) | **DUPLICATED** as sidebar item AND tab inside `CameraManagementSection`; still shows Windows `start_agent.ps1` note alongside Linux | Relocate / Advanced | **System Operations / Monitoring → Connectivity & Tunnel Diagnostics** (linked from Camera Operations header) |
| FEDS Camera Selection | `/feds-selections`, `/admin-feds-selections` | SA, Admin | `FedsCameraSelectionSection.jsx` (`358L`) | `/{super-admin\|admin}/feds-selections`, `/buses/{id}/e2e-readiness` | Working | **DUPLICATED** as sidebar item AND tab inside `CameraManagementSection` | Consolidate | Central **FEDS Configuration** (SA) / **FEDS Operations** (Admin) |
| Live Camera Status | `/live-cameras` | SA, Admin | `LiveCameraStatusSection.jsx` (`532L`) | `/admin/cameras`, `/camera/{id}/stream-ws` | Working (HW pending) | Separate from Camera Management; Operators bounce between `/cameras` and `/live-cameras` | Consolidate | Tab inside **Camera Operations → Live Status & Preview** |
| Parameter Library | `/parameter-library` | SA (CRUD), Admin (RO) | `ParameterLibrarySection.jsx` (`279L`) | `/super-admin/parameters`, `/super-admin/parameter-types` | Working | Scattered under Configuration instead of FEDS Configuration | Relocate | SA **FEDS Configuration → Global Parameters**; Admin **Camera Operations → Reference Catalog (RO)** |
| Camera Parameter Allocation | `/parameter-allocation` | SA, Admin | `ParameterAllocationSection.jsx` (`72L`) | `/super-admin/cameras/{id}/parameter-assignments`, `/admin/...` | Working | Split across 3 separate menu items (`parameter-allocation`, `configuration`, `user-permissions`) | Consolidate | **FEDS Configuration → Camera Parameters** (tabs: Assign / Values / Compatibility) |
| Camera Configuration | `/configuration` | SA, Admin | `CameraConfigurationSection.jsx` (`191L`) | `/configuration/cameras/{id}/parameters` | Working | Fragmented from Parameter Allocation | Consolidate | Merge as tab inside **FEDS Configuration → Camera Parameters** |
| User Management | `/users` | SA (Admin+Insp), Admin (Insp) | `SuperAdminUsersSection.jsx` (`443L`), `AdminPanelSections.jsx#AdminUserManagementSection` | `/super-admin/users`, `/admin/users`, `/admin/inspectors` | Working | Two parallel implementations; invite & assignments buried in actions | Redesign | SA **User Management**; Admin **Inspector Management** |
| User Resource Allocation | `/users-cameras` | SA, Admin | `UserCameraAllocationSection.jsx` (`636L`) | `/admin/users/{id}/resource-hierarchy`, `/admin/inspector-assignments/*` | Working | Confusingly sits beside separate `/user-permissions` AND hidden `/inspector-assignments`! | Consolidate | Single **Access Management / Assignments** workspace (`USER → ROUTE → BUS → CAMERA → PARAM PERMISSIONS`) |
| User Parameter Permissions | `/user-permissions` | SA, Admin | `UserParameterPermissionsSection.jsx` (`155L`) | `/{super-admin\|admin}/camera-permissions` | Working | **DUPLICATED** with step 5 of `UserCameraAllocationSection.jsx`! | Consolidate | Step 5 inside **Access Management / Assignments** (keep direct URL alias redirecting with context) |
| Inspector Assignments (Hidden!) | `/inspector-assignments`, `/admin-inspector-assignments` | SA, Admin | `InspectorAssignmentsSection.jsx` (`78L`), `AdminInspectorAssignmentsSection.jsx` (`265L`) | `/{super-admin\|admin}/inspector-assignments` | Partially Hidden | **NOT in sidebar nav groups!** Reachable only via button/URL | Consolidate | Merge overview table into **Access Management / Assignments** tab |
| Role Access Policies | `/access-policies` | SA only | `RoleAccessPoliciesSection.jsx` (`79L`) | `/super-admin/policies` | Working | Clear SA-only feature; move under Access Management | Relocate | SA **Access Management → Admin Role Policies** |
| Passenger Validation | `/passenger-validation` | SA, Admin | `PassengerValidationSection.jsx` (`373L`) | `/passenger/validations/paged` | Working | Clear; group logically under Operations / Monitoring | Keep / Relocate | **System Operations / Monitoring → Passenger Validations** |
| Message Explorer | `/message-explorer` | SA, Admin | `MessageExplorerSection.jsx` (`306L`) | `/passenger/validations`, `/queue/dlq` | Working | Technical diagnostic tool sitting beside business ops | Advanced/Diag | **System Operations → Diagnostics → Message Explorer** |
| Queue Management | `/queue-monitor` | SA (pause/resume/DLQ), Admin (DLQ) | `QueueManagementSection.jsx` (`337L`) | `/queue/status`, `/queue/dlq`, `/queue/worker/{pause\|resume}` | Working | Good RBAC split; group cleanly under System Operations | Keep / Relocate | **System Operations / Monitoring → Queue & Worker** |
| System Health | `/system-monitoring` | SA (MQTT ctrl), Admin (RO) | `SystemMonitoringSection.jsx` (`601L`) | `/monitoring/system`, `/admin/mqtt/*` | Working | Very dense; use tabs (Host / Services / MQTT / Diagnostics) | Redesign / Advanced | **System Operations / Monitoring → System Health** |
| Alerts & Notifications | `/alerts` | SA (thresholds), Admin (ack) | `AlertsSection.jsx` (`158L`) | `/monitoring/alerts` | Working | Separate from Overview | Relocate | **Overview** banner + **Monitoring → Alerts** |
| Reports & History / Audit | `/reports` | SA (`ReportsHistorySection`), Admin (`AdminOperationalAuditLogsSection`) | `ReportsHistorySection.jsx` (`298L`), `AdminOperationalAuditLogsSection.jsx` (`100L`) | `/passenger/validations`, `/admin/audit-logs` | Partial mismatch | **Admin cannot view `ReportsHistorySection` CSV/operational reports** because `/reports` mounts audit logs instead! | Fix / Consolidate | **Reports & Audit** (Tabs: Operational Reports, Audit Logs, Parameter History) |
| Audit Logs | `/audit-logs` | SA only | `SuperAdminAuditLogsSection.jsx` (`116L`) | `/super-admin/audit-logs` | Working | Separate from `/reports` | Consolidate | SA **Reports & Audit → Audit Logs** tab |
| Parameter Update History | `/parameter-updates` | Admin | `AdminParameterUpdatesSection.jsx` (`107L`) | `/admin/parameter-updates` | Working | Fragmented from Reports & Audit | Consolidate | Admin **Reports → Parameter History** tab |
| Settings | `/settings` | SA, Admin, Inspector | `SettingsSection.jsx` (`50L`) | Client theme/preferences | Working | Very sparse for SA | Keep / Redesign | **System Settings** (SA) / **My Profile & Preferences** (Inspector) |
| Inspector Overview | `/`, `/overview` | Inspector | `UserDashboard.jsx` (`1,281L`) | `/inspector/overview`, `/camera/my-cameras` | Working | Monolithic `1,281L` file mixing state, WS, fleet, cameras, params, history, profile | Redesign (Split) | Split into clean modular Inspector views |
| Inspector Routes & Buses | `/fleet` | Inspector | `UserDashboard.jsx` | `/inspector/overview` | Working | Combines Routes & Buses; prompt asks clear `My Routes` / `My Buses` views | Redesign | Inspector **My Routes** & **My Buses** (or clean tabbed split) |
| Inspector Cameras | `/my-cameras` | Inspector | `UserDashboard.jsx` + `AuthenticatedStreamView.jsx` | `/camera/my-cameras`, `/camera/{id}/stream-ws` | Working | Mixes stream, parameters, and selection in one crowded flow | Redesign | Inspector **My Cameras** (+ contextual Parameter & FEDS Status view) |
| Inspector Processing Status | *(inline in overview/fleet)* | Inspector | `UserDashboard.jsx` | `/inspector/processing-results` | Working | No dedicated **FEDS Status** nav item | Relocate / Add | Inspector **FEDS Status** |
| Inspector History / Reports | `/history` | Inspector | `UserDashboard.jsx` | `/inspector/history` | Working | Rename/clarify as **Reports / Activity** | Relocate | Inspector **Reports** |
| Inspector Account | `/settings` | Inspector | `UserDashboard.jsx` + `SettingsSection.jsx` | `/inspector/change-password` | Working | Solid password policy & change flow | Keep / Redesign | Inspector **My Profile** |

### Dead / Unused Components Verified (`0` Active Imports)
| File | Lines | Finding | Recommendation |
| :--- | :---: | :--- | :--- |
| `frontend/src/pages/sections/FutureFleetModules.jsx` | `70` | `0` imports anywhere in `frontend/src/` | Safe to archive/remove in Phase 2 after test grep |
| `frontend/src/pages/sections/TestCameraSection.jsx` | `641` | `0` dashboard imports, **BUT active dependencies exist**: `app/api/router.py:39` (`/super-admin/test-camera/*`), `app/api/test_camera.py`, `app/services/test_camera_queue.py`, `app/services/test_camera_service.py`, `app/services/ws_manager.py`, `apiService.js`, and `testCamera.test.jsx` | **Retain (Phase 4 verified)** — do not delete while backend test-camera pipeline remains mounted |
| `AdminPanelSections.jsx#AdminCameraManagementSection` | `~177` | Duplicate unused export (replaced by `CameraManagementSection.jsx`) | **Removed in Phase 3** (`0` refs verified) |
| `AdminPanelSections.jsx#AdminAuditReportsSection` | `~17` | Duplicate unused export | **Removed in Phase 3** (`0` refs verified) |

---

## 3. Duplicate Functionality Map

| Duplicated Area | Where It Currently Appears | Single Source of Truth | Contextual Shortcuts Allowed |
| :--- | :--- | :--- | :--- |
| **Jetson Devices** | (1) `/jetsons` / `/admin-jetsons` sidebar<br>(2) `CameraManagementSection` → `Jetson Connectivity` tab | **Fleet Management → Jetson Devices** | Bus Detail & Camera Onboarding show badge/link jumping to `/jetsons?bus=<id>` |
| **FEDS Camera Selection** | (1) `/feds-selections` / `/admin-feds-selections` sidebar<br>(2) `CameraManagementSection` → `FEDS Selection` tab | **FEDS Configuration / Operations → Camera Selection** | Camera row shows `"Selected for FEDS"` / `"Manage Selection"` shortcut |
| **Cloudflare & Connectivity** | (1) `/connectivity` sidebar<br>(2) `CameraManagementSection` → `Cloudflare & Connectivity` tab | **System Operations / Monitoring → Connectivity & Tunnel Diagnostics** | Camera Operations header shows compact status pill linking to diagnostics |
| **Inspector Assignments & Parameter Permissions** | (1) `/users-cameras` (`UserCameraAllocationSection.jsx`)<br>(2) `/user-permissions` (`UserParameterPermissionsSection.jsx`)<br>(3) Hidden `/inspector-assignments` & `/admin-inspector-assignments` | **Access Management / Assignments** (`USER → ROUTE → BUS → CAMERA → PARAM PERMISSIONS`) | User row `"Manage Access"` opens workspace pre-filtered to `?user=<id>` |
| **Camera Lists & Live Status** | (1) `/cameras` (`RegisteredCameraCardGrid`)<br>(2) `/live-cameras` (`LiveCameraStatusSection`)<br>(3) `/parameter-allocation` dropdown<br>(4) `/configuration` dropdown | **Camera Operations** (single unified hub with tabs: Registry, Onboarding, Live Status, Compatibility) | Quick jump from Bus Detail Drawer (`?bus=<id>`) |
| **Audit / Parameter History / Reports** | (1) `/reports` (different component per role!)<br>(2) `/audit-logs` (SA)<br>(3) `/parameter-updates` (Admin) | **Reports & Audit** (tabbed: Operational Reports, Audit Logs, Parameter History) | Resource Detail Drawers show compact "Recent Changes" link |
| **Overview KPIs** | (1) `OverviewSection.jsx`<br>(2) `SuperAdminOverviewSection.jsx`<br>(3) `AdminPanelSections.jsx#AdminOverviewSection` | Shared `OverviewKpiGrid` + role-specific summary cards | Cards click directly to owning section |

---

## 4. Feature Preservation & Risk Register

- **All existing backend APIs (17 routers) remain 100% intact.** No database schema or migration changes required.
- **URL backward compatibility:** All existing paths in `SECTION_URL_ALIASES` continue resolving cleanly to their new canonical section IDs (with role guards preserved!).
- **Top Restructuring Risks:**
  1. *Breaking existing Vitest assertions* (`104` tests across `20` files match exact tab/nav text like `'Camera Management'`, `'Role Access Policies'`, `'Add Camera & Discovery'`). **Mitigation:** Keep backward-compatible URL aliases and update tests deliberately per phase with documented rationale — never delete tests.
  2. *Admin losing read-only Fleet access or gaining write access during nav consolidation.* **Mitigation:** Reuse `isSectionAllowedForRole()` + backend RBAC checks; test all 4 auth levels per phase.
  3. *Monolithic `useManagementConsoleData.js` (`1,255L`) regressions.* **Mitigation:** Do **not** rewrite the hook in Phase 1–2; keep its API stable and only split UI presentation cleanly.
  4. *Over-hiding technical diagnostics needed during live bus test.* **Mitigation:** Keep ONVIF, RTSP, Cloudflare, MQTT, Queue/DLQ, and Message Explorer 1-click away under **System Operations / Monitoring** and collapsible drawers.
