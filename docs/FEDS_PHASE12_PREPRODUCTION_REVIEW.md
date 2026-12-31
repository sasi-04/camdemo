# FEDS Console — Phase 12 Pre-Production Review & Hardening Verification

- **Date:** `2026-12-31`
- **Review Mode:** Initial review was **READ-ONLY**; subsequently updated after completing the approved local hardening pass (zero commits, zero pushes, zero production deploys, zero DB changes, zero protected account edits).
- **Scope Reviewed:** All `42` modified tracked files (`28` frontend + `14` backend, `+1186 / -238`) + `2` new test files (`phase12DynamicSync.test.jsx`, `test_phase12_ws_events_and_sync.py`) + all `7` unmounted legacy files.
- **Recommendation:** **READY FOR PRODUCTION DEPLOYMENT (pending explicit approval)** — all **1 `CRITICAL`**, **4 `HIGH`**, and all safe **`MEDIUM`** findings are **`FIXED & VERIFIED`** locally with passing automated tests, Vite production build, and Oxlint (`0` errors). Remaining low-priority and architectural items are non-blocking and documented below.

---

## 1. Twelve-Point Verification Checklist

| # | Requirement | Status | Summary |
| :---: | :--- | :---: | :--- |
| 1 | Every newly added WS event matches backend payload & frontend consumer | **VERIFIED** | Dead listeners removed (`alert.created`, `alert.fired`, `camera.created` in `UserDashboard`), `cf_hostname` switched from `camera.bus_assigned` → `camera.updated`, `camera.status` sets `statusReceived: true`, and stale `manually_disconnected` clears on MQTT reconnect. |
| 2 | Events delivered only to authorized users | **VERIFIED** | `ws_manager` now enforces `_notify_user_ids` even when `camera_id is None`. `fleet_service._publish_scoped_fleet_event()` and `camera_relay` (import fixed to `inspector_fleet_assignment`) strictly scope `route.updated`, `bus.updated`, `validator.updated`, `jetson.updated`, and `feds.selection.updated` to assigned Inspectors only (omitting `"user"` from `_roles` when 0 assigned). |
| 3 | Camera deletion, revocation & permission changes cannot leak to unrelated users | **VERIFIED** | `camera.deleted`, `camera.assignment_changed` (`blocked`/`revoked`), `camera.permissions_updated`, `camera.bus_assigned` (`fleet_service.py`), `camera.updated` (verify), and `inspector.assignment_changed` are strictly scoped via `target_user_id` / `_notify_user_ids` / `CameraAssignment` DB check. Internal routing keys (`_notify_user_ids`, `_roles`) are stripped before send. |
| 4 | FEDS camera selection remains based on authoritative backend relationship | **VERIFIED** | `inspectorHelpers.js:186-229` and `FedsCameraSelectionSection.jsx` strictly read `is_feds_selected` / `feds_camera_id` from backend (never inferred from ID, order, name, or online status). |
| 5 | Inspector route → bus → camera hierarchy & access permissions remain intact | **VERIFIED** | Zero RBAC weakening, zero route bypasses; `camera.py` / `inspector.py` non-relay `is_online` `None → True` coercion bug is fixed; wrong current password `401` on `changeInspectorPassword()` now uses `skipAuthRefresh: true` (no forced logout). |
| 6 | Jetson online/offline status based on genuine registered-agent connectivity | **PASS (tracked risk)** | `_sync_matching_jetson_connectivity()` updates only real registered `JetsonDevice` rows matching `agent_id` (`"online"`/`"offline"` matches DB `CHECK` constraint), now offloaded via `run_in_executor(None, ...)` on connect/disconnect and `create_task` in heartbeat (import fixed to `inspector_fleet_assignment`). Tracked architectural risk: single shared `CAMERA_AGENT_TOKEN` trusts client-supplied `agent_id`. |
| 7 | Validator status not fabricated or inferred without authoritative source | **VERIFIED** | `ValidatorDevice.status` remains DB-authoritative; zero synthetic MQTT status inference added (`mqtt_last_telemetry_at` surfaced separately as raw timestamp). |
| 8 | WebSocket reconnection does not create duplicate subscriptions | **VERIFIED** | `wsService.eventListeners` is a `Set`; `ws.onclose` ignores stale sockets (`this.socket !== ws`); `reconnectWithToken()` guards `OPEN` & `CONNECTING` and sets `_forceReconnectEvent = true`; both dashboards listen for `ws-auth-failed` and call `refreshAccessTokenForWs()`. |
| 9 | Polling fallback does not produce excessive API requests | **VERIFIED** | Adaptive polling relaxed to `30s` when `wsStatus === 'connected'` (`3s` fallback when disconnected); MQTT/queue events coalesce at `2000ms` (`1500ms` for Inspector `passenger.validation.created`), structural events at `250–300ms`; `1000ms` focus/visibility guard; duplicate `visibilitychange` listener removed from `LiveCameraStatusSection`. |
| 10 | All modified files compatible with existing production deployment architecture | **VERIFIED** | `27/27` backend hardening pytest tests PASSED (incl. `6/6` Phase 12 tests), `28/28` Vitest (`139/139`) PASSED, Vite build `BUILD_EXIT=0`, Oxlint `0` errors (`45` warnings); zero DB migrations; zero new env vars; zero changes to Docker Compose, Apache, Mosquitto, or Redis config. *(Note: **both** `api` and `worker` must be rebuilt because `app/services/message_worker.py` changed.)* |
| 11 | All 7 unmounted legacy files remain untouched | **VERIFIED** | Confirmed `0` diffs across `InspectorOverviewView.jsx`, `InspectorRoutesView.jsx`, `InspectorBusesView.jsx`, `InspectorCamerasView.jsx`, `InspectorFedsStatusView.jsx`, `InspectorAssignmentsSection.jsx`, `TestCameraSection.jsx`. |
| 12 | 42-file diff contains no unrelated or accidental changes | **VERIFIED** | `window.location.reload`: `0`, `console.log`: `0`, `TODO`/`FIXME`: `0`, wildcard origins: `0`; every edit ties directly to Phase 12. |

---

## 2. Findings & Risks (Resolution Status)

### CRITICAL — `FIXED & VERIFIED`

1. **`[FIXED & VERIFIED]` Inspector wrong current password triggers JWT refresh, duplicate request, and forced logout**
   - Locations: `app/api/inspector.py:98-99`, `frontend/src/services/apiService.js:75-97`, `frontend/src/pages/UserDashboard.jsx:695`.
   - Fix applied: Added `skipAuthRefresh: true` on `changeInspectorPassword()` in `apiService.js` so HTTP `401` (`"Current password is incorrect."`) surfaces directly with zero JWT refresh, retry, WS reconnect, or logout. Verified in `phase12DynamicSync.test.jsx`.

### HIGH — All 4 `FIXED & VERIFIED`

2. **`[FIXED & VERIFIED]` Cross-user WebSocket metadata exposure on unscoped fleet events**
   - Locations: `app/services/ws_manager.py`, `app/services/fleet_service.py`, `app/services/camera_relay.py`.
   - Fix applied: Extended `ws_manager` to enforce `_notify_user_ids` even when `camera_id is None`. Added `_publish_scoped_fleet_event()` across all `15` fleet/FEDS publishes (`route.updated`, `bus.updated`, `validator.updated`, `jetson.updated`, `feds.selection.updated`), omitting `"user"` from `_roles` when `0` Inspectors are assigned. Fixed wrong `camera_relay.py` import (`app.models.inspector_bus_assignment` → `app.models.inspector_fleet_assignment`). Verified by `test_phase12_ws_events_and_sync.py` (`6/6` PASSED).

3. **`[FIXED & VERIFIED]` `UserCameraAllocationSection` silent WS refresh wipes unsaved Step 5 permission drafts**
   - Locations: `frontend/src/pages/sections/UserCameraAllocationSection.jsx`.
   - Fix applied: Tracked `draftDirtyRef`, filtered WS events by `user_id`, preserved unsaved drafts across silent reloads, and added a `Discard Unsaved Changes` button. Verified in `phase12DynamicSync.test.jsx`.

4. **`[FIXED & VERIFIED]` Excessive REST polling & unthrottled WS-to-REST fan-out during healthy WS sessions**
   - Locations: `frontend/src/hooks/useManagementConsoleData.js`, `frontend/src/pages/UserDashboard.jsx`, `frontend/src/pages/sections/LiveCameraStatusSection.jsx`.
   - Fix applied: Adaptive polling (`30s` when WS connected, `3s` fallback when disconnected), `2000ms` coalescing for high-freq MQTT/queue events (`1500ms` for Inspector `passenger.validation.created`), `250–300ms` for structural events, `1000ms` focus/visibility guard, and removed duplicate `visibilitychange` listener from `LiveCameraStatusSection` (keeping its visibility-gated `10s` interval).

5. **`[FIXED & VERIFIED]` Post-unmount `loadDashboard` cascade via `queuedSilentSyncRef`**
   - Locations: `frontend/src/hooks/useManagementConsoleData.js`, `frontend/src/pages/UserDashboard.jsx`.
   - Fix applied: Added `mountedRef` and cleared `queuedSilentSyncRef.current = false` on unmount cleanup in both files.

### MEDIUM — Resolved (Except Tracked Shared-Token Risk)

6. **`[FIXED & VERIFIED]` `UserDashboard` drops mid-sync revocation/permission WS events** — Added `queuedSilentSyncRef` trailing silent sync.
7. **`[FIXED & VERIFIED]` `paramSeqRef` not scoped by `camera_id` & `handleResetOverride` skips debounce cancel/history refresh** — Scoped `paramSeqRef` by `${camId}:${pid}` and `${camId}:resolution`; `handleResetOverride` cancels pending `350ms` timer and refreshes `historyRows`/`inspectorHistory`.
8. **`[FIXED & VERIFIED]` `ReportsHistorySection` CSV export gaps** — Added `exporting` busy/disabled guard, `date_to` snapshot pin, explicit truncation notice (`>1000` rows), and honest warning banner on paged export failure.
9. **`[FIXED & VERIFIED]` `wsService` minor auth/reconnect gaps** — Added `ws-auth-failed` listeners in both dashboards calling `refreshAccessTokenForWs()`, guarded `WebSocket.CONNECTING` in `reconnectWithToken`, and ensured `ws.reconnected` emits via `_forceReconnectEvent = true`.
10. **`[FIXED & VERIFIED]` `AdminUserManagementSection` (`loadInspectors`) masks cross-admin non-count updates** — Subscribed to `user.updated`/`invitation.updated`, awaited `loadInspectors()` on create/edit/toggle, and passed `setSuccess`/`setErr` from `AdminDashboard.jsx`.
11. **`[FIXED & VERIFIED]` Event-name & `statusReceived` mismatches** — `camera.status` now sets `statusReceived: true`; stale `manually_disconnected` clears on MQTT reconnect; dead `alert.created`, `alert.fired`, and `camera.created` (user) listeners removed; `cf_hostname` switched from `camera.bus_assigned` → `camera.updated`.
12. **`[PARTIALLY FIXED — TRACKED RISK]` Async loop DB write & shared agent token trust** (`app/services/camera_relay.py`): `_sync_matching_jetson_connectivity()` is now offloaded via `run_in_executor(None, ...)` on connect/disconnect and `create_task` in `record_agent_heartbeat` (**FIXED**). Single shared `CAMERA_AGENT_TOKEN` still trusts client-supplied `agent_id` (**tracked architectural risk** — separate PR recommended for per-Jetson credentials + multi-Jetson hub).
13. **`[FIXED & VERIFIED]` `UserCameraAllocationSection` stale-clear & audit refresh** — Added `loadSeqRef` increment on `!userId` and `onLoadAuditLogs?.()` call in `runMutation()`.

### LOW (Polish / Backlog)

- `AlertsSection.jsx:23-30`: Remote `queueStatus.thresholds` change overwrites in-progress `warnInput`/`critInput` edits.
- `CloudflareTunnelPanel.jsx:24-37`: `setErrorRef.current = setError` runs during render; lacks `loadSeqRef` guard.
- `AdminInspectorAssignmentsSection.jsx:63-75,233-264`: Uses native `window.confirm` and re-subscribes WS listener on each `search` keystroke.
- `useManagementConsoleData.js:208,275,285`: `loadSeqRef` only gates `setUsers`/`setParameterTypes`.
- `VerifyPreviewModal.jsx:63,108-120`: Single close button verified, though `Confirm & Activate` sits inside body above footer Cancel.
- `UserDashboard.jsx:97`: Unawaited `cameraStreamManager.stopStream()` promise (harmless in viewer-only mode; add `void` / `.catch()`).

---

## 3. Verified Fixes (Confirmed Solid in Diff & Tests)

- `ws_manager.py` pre-broadcast drop fix via `_notify_user_ids` (stripped before send; `test_ws_manager_delivers_revoked_and_deleted_events_only_to_affected_user` PASSED).
- `CloudflareTunnelPanel` infinite-loop fix + `useCallback` properly hoisted above early return in `SuperAdminDashboard.jsx` & `AdminDashboard.jsx` (`0` Oxlint errors).
- `DynamicAddCameraPanel.jsx` bus-assignment failure routed to `setErr`.
- Clipboard error handling in `AdminPanelSections.jsx` & `SuperAdminUsersSection.jsx` (zero false success notices).
- `RoleAccessPoliciesSection.jsx` & `UserParameterPermissionsSection.jsx` lock controls during save.
- `QueueManagementSection.jsx`, `AdminDashboard.jsx`, `SuperAdminDashboard.jsx` keep confirm dialogs open until `await` finishes.
- `useManagementConsoleData.js` deduplicates `getSuperAdminParameters()` via `paramsSharedPromise`.
- `SuperAdminDashboard.jsx` & `AdminDashboard.jsx` removed duplicate `/monitoring/system` fetches on `onRefresh`.
- `LiveCameraStatusSection.jsx` pauses `8s` HTTP stream retry when tab is hidden.
- `InspectorCameraCard.jsx` avoids initial default `cameraOnline: false` masking REST `is_online: true`.
- `app/api/camera.py` & `app/api/inspector.py` fixed non-relay `is_online` `None → True` coercion and stale `last_heartbeat_at`.
- `app/services/camera_relay.py` uses correct FK `jet.bus_id` and DB-valid statuses (`"online"`/`"offline"`).
- `app/services/fleet_service.py` uses correct FK `val.bus_id` / `jet.bus_id`.
- `app/services/message_worker.py` emits `queue.updated` on unexpected DLQ error.
- `app/services/admin_operations_service.py` `invitation.updated` excludes raw invitation token.
- All `7` unmounted legacy files untouched; final post-hardening verification PASSED: **`28/28` Vitest (`139/139` tests, incl. `9/9` in `phase12DynamicSync.test.jsx`)**, Vite production build (`BUILD_EXIT=0`, `dist/assets/index-Ct34aC-I.js`), Oxlint (**`0` errors, `45` warnings** across `133` files), and **`27/27` backend hardening pytest tests** (`test_phase12_ws_events_and_sync.py` `6/6` after the `inspector_fleet_assignment` import fix, `test_super_admin_fleet_module.py` `2/2`, `test_hierarchical_resource_allocation.py` `1/1`, `test_dual_camera_relay.py` `7/7`, `test_api_security_finalization.py` `6/6`, `test_role_separation_finalization.py` `2/2`, `test_admin_module_complete.py` `3/3`).

---

## 4. Remaining Pre-Existing Blockers / Limitations Reviewed

- **No `AbortController` anywhere** in `frontend/src` (mitigated partially by `loadSeqRef`, except as noted above).
- **Cameras `14` & `15`** remain `ONLINE_PENDING_VERIFICATION` in production DB (`user01` has `0` perms on Camera `15`; `BUS-01` has no FEDS selection).
- **Jetson FEDS push** remains `"pending_seedjetson_agent_contract"`.
- **Single global `_agent_ws` hub** (concurrent multi-Jetson agents require a separate architectural PR + per-Jetson auth tokens).
- **No SMTP / transactional email provider** configured (`email_sent: false`).
- **Untested unrelated backend test files:** `test_1000_workbook_coverage.py`, `test_exhaustive_cases.py`, `test_redis_pipeline.py` (needs live Redis), `test_mqtt_*`.

---

## 5. Exact Deployment Scope (When Approved)

- **Frontend (`28` files + `1` new test → `origin/main` → Cloudflare Pages `https://camdemo.pages.dev/`):**
  `apiService.js`, `wsService.js`, `cameraStreamManager.js`, `useManagementConsoleData.js`, `SuperAdminDashboard.jsx`, `AdminDashboard.jsx`, `UserDashboard.jsx`, `InspectorCameraCard.jsx`, `AdminPanelSections.jsx`, `SuperAdminUsersSection.jsx`, `CloudflareTunnelPanel.jsx`, `SuperAdminOverviewSection.jsx`, `FedsCameraSelectionSection.jsx`, `RouteMasterSection.jsx`, `BusManagementSection.jsx`, `ValidatorManagementSection.jsx`, `JetsonManagementSection.jsx`, `AdminInspectorAssignmentsSection.jsx`, `UserCameraAllocationSection.jsx`, `UserParameterPermissionsSection.jsx`, `RoleAccessPoliciesSection.jsx`, `LiveCameraStatusSection.jsx`, `SystemMonitoringSection.jsx`, `AlertsSection.jsx`, `QueueManagementSection.jsx`, `ReportsHistorySection.jsx`, `DynamicAddCameraPanel.jsx`, `VerifyPreviewModal.jsx`, `phase12DynamicSync.test.jsx`.
- **Backend (`14` files + `1` new test → EC2 `/opt/camera-control-release-34afa7a` → rebuild/recreate `api` AND `worker` with `--no-deps`):**
  `app/services/{event_bus,ws_manager,camera_service,camera_relay,fleet_service,admin_operations_service,parameter_service,message_worker}.py`, `app/api/{admin,admin_fleet,super_admin,access_policy,camera,inspector}.py`, `tests/test_phase12_ws_events_and_sync.py`.
- **Untouched services:** `prod_login_database`, `prod_login_redis`, `prod_mqtt_broker`, `.env.prod`, Netlify (`https://feds-camera-control.netlify.app/`), DNS, SSL, protected accounts (`admin` 13, `superadmin` 15, `user01` 26).

---

## 6. Rollback Considerations

- **Zero DB migrations / schema changes:** Rollback is a pure code/image revert with zero database risk.
- **Backend rollback:** Save timestamped backups of all `14` files under `/home/ubuntu/backups/phase12_<TS>/` before patching, plus tag the current `camera-control-prod-api:latest` / `camera-control-prod-worker:latest` images as `:pre-phase12`. If rollback is needed, restore the backups (or retag `:pre-phase12`) and run `docker compose ... up -d --no-deps --force-recreate api worker`.
- **Frontend rollback (fix-forward per Cloudflare/Git CD):** Revert the Phase 12 commit on `main` and push so Cloudflare Pages rebuilds `05b62da` cleanly (never force-push).
- **Order of deploy:** Deploy **backend first** (`api` + `worker`), verify `/health`, CORS, WS origin gate, and agent reconnect, then push **frontend** to `origin/main` so the frontend never subscribes to missing backend event scoping.
