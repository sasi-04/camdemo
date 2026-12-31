# FEDS Console — Target Information Architecture & Shared Design System

**Status:** Phase 0 Proposal (No UI code modified yet; pending Phase 1 approval)  
**Design Principle:** *Progressive disclosure — one central source of truth per resource, calm enterprise operations density, shared design system across all 3 roles, zero lost capabilities, zero duplicate APIs.*

---

## 1. Proposed Navigation Architecture (Drastically Simplified)

| Role | Current Sidebar Items | Proposed Sidebar Items | Reduction |
| :--- | :---: | :---: | :---: |
| **Super Admin** | **24 items** (6 groups) | **9 top-level items** (3 collapsible groups, tabbed sub-views) | **-62%** |
| **Admin** | **22 items** (6 groups) | **8 top-level items** (3 collapsible groups, tabbed sub-views) | **-64%** |
| **Inspector** | **6 items** (3 groups) | **7 crisp, plain-English items** (dedicated `FEDS Status`, `My Routes`, `My Buses`) | Clearer mental model |

### A. Super Admin Navigation (9 Top-Level Destinations)
- **Overview** (`/overview`) — Platform health, KPI strip, readiness alerts, recent audit feed, quick action shortcuts.
- **Fleet Management** (group / tabbed hub):
  - Routes (`/routes`)
  - Buses (`/buses` — includes **Bus Detail View / Drawer** showing Route + Validator + Jetson + Cameras + FEDS status)
  - Validators (`/validators`)
  - Jetson Devices (`/jetsons`)
- **Camera Management** (`/cameras`) — Tabs: `Registry`, `Add Camera (Guided)`, `Live Status & Preview`, `Compatibility & Bus Mapping`.
- **FEDS Configuration** (`/feds`) — Tabs: `Camera Selection & Readiness`, `Global Parameters`, `Camera Parameters (Assign & Values)`.
- **User Management** (`/users`) — Tabs: `Admins`, `Inspectors`.
- **Access Management** (`/access`) — Tabs: `Assignments Hierarchy (USER→ROUTE→BUS→CAMERA→PARAMS)`, `Admin Role Policies`.
- **System Operations** (`/operations`) — Tabs: `System Health & MQTT`, `Queue & Worker`, `Passenger Validations`, `Alerts`, `Diagnostics (Cloudflare/Tunnel, Message Explorer)`.
- **Reports & Audit** (`/reports`) — Tabs: `Operational Reports`, `Audit Logs`, `Parameter History`.
- **System Settings** (`/settings`) — Preferences & existing platform configuration.

### B. Admin Navigation (8 Top-Level Destinations)
- **Overview** (`/overview`) — Operational KPIs, readiness tasks, alerts, recent activity.
- **Fleet** (`/fleet` — tabbed: `Routes (RO)`, `Buses`, `Validators (RO)`, `Jetson Devices (RO)`).
- **Camera Operations** (`/cameras` — single central hub, tabs: `Registered Cameras`, `Add Camera (Guided: ONVIF / Manual / USB)`, `Live Status & Preview`, `Compatibility & Bus Mapping`).
- **FEDS Operations** (`/feds` — tabs: `Camera Selection & Readiness`, `Camera Parameters`).
- **Inspector Management** (`/users` — create w/ policy flag, invite link, edit, activate/deactivate).
- **Assignments** (`/access` — single workspace: `USER → ROUTE → BUS → CAMERA → PARAM PERMISSIONS` + overview table).
- **Monitoring** (`/operations` — tabs: `Connectivity & Diagnostics`, `Queue & DLQ (no pause/resume)`, `Passenger Validations`, `System Health (RO)`, `Alerts`).
- **Reports** (`/reports` — tabs: `Operational Reports`, `Parameter History`, `Audit Logs`).

*(Note: Personal preferences accessible via header profile menu → `/settings` so sidebar stays ultra-lean!)*

### C. Inspector Navigation (7 Simple Destinations)
- **My Dashboard** (`/overview`)
- **My Routes** (`/routes`)
- **My Buses** (`/buses`)
- **My Cameras** (`/my-cameras` — includes contextual authorized parameters drawer/view)
- **FEDS Status** (`/feds-status`)
- **Reports** (`/reports`)
- **My Profile** (`/profile`)

*Backward Compatibility:* Every legacy route (`/routes`, `/bus-routes`, `/admin-jetsons`, `/connectivity`, `/users-cameras`, `/user-permissions`, `/parameter-allocation`, `/configuration`, `/queue-monitor`, `/system-monitoring`, `/audit-logs`, `/history`, `/settings`) maps cleanly via `SECTION_URL_ALIASES` to the canonical destination + active tab (`?tab=...`), strictly gated by `isSectionAllowedForRole()`.

---

## 2. Shared Design System Standardization (Building on `components/ui/`)

**Reuse existing 20 UI primitives** (`Badge`, `Button`, `ConnectionStatus`, `DataTable`, `DetailDrawer`, `Dialog`, `Input`, `MetricCard`, `PageHeader`, `SectionHeading`, `Select`, `StateBanner`, `StatusIndicator`, `ThemeSwitcher`, `TimeRangeFilter`, `Tooltip`, `AccessDeniedView`, `BrandLogo`, `ModulePlaceholder`) — **do NOT create a competing component library.**

Standardize & add only 4 lightweight shared primitives in Phase 1:
1. **`TabBar`** — Accessible keyboard-friendly horizontal tab bar (URL-synced via `?tab=`) replacing ad-hoc button rows across Camera, FEDS, Operations, Reports, and Access pages.
2. **`CollapsibleNavGroup`** inside `DashboardSidebar.jsx` — Clean expand/collapse state persisted per user preference (auto-expands active route's group).
3. **`FilterToolbar`** — Standardized search + select filters + active filter pills + reset + count indicator across every table.
4. **`PaginationBar`** & **`PermissionBadge`** — Consistent server/client pagination footer and `NO ACCESS` / `VIEW` / `EDIT` pill styling.

Visual tokens (preserve approved FEDS corporate identity in `tokens.css`):
- Corporate red accent (`#D71920`, restrained to primary CTA, active nav indicator, brand mark, critical alerts).
- Neutral charcoal & off-white surfaces (Light, Dark, System themes already implemented).
- Strict typography scale: Page Title (`20px/600`), Section Title (`15px/600`), Table Header (`11px/600 uppercase`), Body (`13px/400`), Monospace for IDs/IPs/MACs/timestamps.
- Zero unnecessary gradients, decorative icons, or oversized hero cards.

---

## 3. Component Decomposition Strategy (Reducing Oversized Files Safely)
- **`DynamicAddCameraPanel.jsx`** → **Split in Phase 3** into clean siblings: `AgentUsbDiscoveryTab.jsx`, `OnvifDiscoveryTab.jsx`, `ManualIpRtspTab.jsx`, `cameraValidation.js`.
- **`UserDashboard.jsx`** → **Decomposed in Phase 4** into `pages/inspector/`: `inspectorHelpers.js`, `InspectorCameraCard.jsx`, `InspectorOverviewView.jsx`, `InspectorRoutesView.jsx`, `InspectorBusesView.jsx`, `InspectorCamerasView.jsx`, `InspectorFedsStatusView.jsx`, `InspectorReportsView.jsx`, `InspectorProfileView.jsx`.
- **`useManagementConsoleData.js` (`1,255L`)** → Keep API/state contract untouched during Phases 1–4 to prevent regressions; optional modularization later.

---

## 4. Controlled Phased Implementation Plan

| Phase | Scope | Exit Gate |
| :--- | :--- | :--- |
| **Phase 0** *(Current)* | Complete audit, 7 planning docs under `docs/`, zero app code modified | User approval of IA & plan |
| **Phase 1** | Shared design foundation (`TabBar`, collapsible `DashboardSidebar`, `FilterToolbar`, `PaginationBar`, `PermissionBadge`, header profile link, breadcrumb sync) — **zero business logic changes** | Full 20/20 Vitest + build + lint green |
| **Phase 2** | Super Admin redesign (9 destinations + tabbed hubs + Bus Detail Drawer + remove unused `FutureFleetModules.jsx`) | **COMPLETE** (`refactor/ui-phase2-super-admin`, `112/112` Vitest, build & lint green) |
| **Phase 3** | Admin redesign (8 destinations + split `DynamicAddCameraPanel` + fix Admin `/reports` to expose CSV Reports + remove dead duplicates in `AdminPanelSections.jsx`) | **COMPLETE** (`refactor/ui-phase3-admin`, `115/115` Vitest, build & lint green) |
| **Phase 4** | Inspector redesign (7 destinations, split `UserDashboard.jsx` into modular views under `pages/inspector/`, dedicated `FEDS Status`, `My Routes`, `My Buses`, `Reports` CSV export, `UX-010` dependency check) | **COMPLETE** (`refactor/ui-phase4-inspector`, `117/117` Vitest, build & lint green) |
| **Phase 5** | Full platform integration (all 3 roles together, direct URL aliases, backend regression if any API touched, build, lint, Defect Register + Test Report finalized) | Zero failing tests; ready for deployment approval |
