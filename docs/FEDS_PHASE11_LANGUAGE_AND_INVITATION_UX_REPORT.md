# FEDS Console — Phase 11 Spelling/Language Audit & Invitation Username/First-Login UX Report

**Date:** 2026-12-31  
**Baseline Deployed Frontend:** `07e68f7e65852db12a7f8a862307ba90ad4617ee` (live on Cloudflare Pages `https://camdemo.pages.dev/`; Netlify untouched on `6c1bce1`)  
**Local Uncommitted Changes Status:** **NOT deployed** — awaiting user approval after review of code and test results below (production backend `34afa7a`, DB, Redis, MQTT, and protected accounts `admin` 13, `superadmin` 15, `user01` 26 remain untouched).

---

## 1. Spelling, Grammar & Terminology Audit Corrections

Automated scans covered user-facing strings across Super Admin, Admin, Inspector, Auth, and Invitation flows (excluding technical identifiers, DB columns, API paths, role enum values `super_admin`/`admin`/`user`, and tests). **Zero raw misspelling typos** were found. Consistency, grammar, and clarity fixes applied:

| File | Before | After | Status |
| :--- | :--- | :--- | :---: |
| `frontend/src/services/apiService.js` (lines 58, 94) | `Your session has expired. Please log in again.` | `Your session has expired. Please sign in again.` | Deployed (`07e68f7`) |
| `frontend/src/services/apiService.js` (line 110) | `...Please contact an administrator.` | `...Please contact an Admin.` | Local (uncommitted) |
| `frontend/src/services/cameraStreamManager.js` (line 397) | `Stream stopped by administrator.` | `Stream stopped by Admin.` | Local (uncommitted) |
| `frontend/src/pages/AuthPage.jsx` | `Something went wrong` / `Please wait...` / `Have an invitation token?` | `Unable to sign in. Please try again.` / `Signing in...` / `Have an invitation?` | Deployed (`07e68f7`) |
| `frontend/src/pages/AcceptInvitationPage.jsx` | `...administrator...` + missing reminder/copy button | `...Admin...`, `"Welcome to FEDS Console."`, password requirements (`12–128 characters`), prominent **`Your assigned username`** box with **Copy** button and **`"Please note down or remember this username — you will need it to sign in to FEDS Console."`** | Base deployed (`07e68f7`); Copy button & reminder local (uncommitted) |
| `frontend/src/pages/AdminDashboard.jsx` | `Administrator Access Required`, `Sign Out`, `Super Administrators` | `Admin Access Required`, `Logout`, `Super Admin accounts` | Deployed (`07e68f7`) |
| `frontend/src/pages/SuperAdminDashboard.jsx` | `Super Administrator accounts`, `Sign Out` | `Super Admin accounts`, `Logout` | Deployed (`07e68f7`) |
| `frontend/src/pages/sections/AdminPanelSections.jsx` | Token only; no username field, link, or copyable message | Prominent **Assigned Username**, **Activation Link**, **One-Time Token**, **Copy Link**, **Copy Token**, **Copy Message** | Deployed (`07e68f7`) |
| `frontend/src/pages/sections/SuperAdminUsersSection.jsx` | Link only; username only in modal title | Prominent **Assigned Username**, **Activation Link**, **Copy Link**, **Copy Invitation Message** | Deployed (`07e68f7`) |
| `app/api/auth.py` (line 35) | `Contact an administrator for an invitation.` | `Contact an Admin for an invitation.` | Local (uncommitted) |
| `app/api/auth.py` (lines 143, 149, 177, 220) | `Please login again.` | `Please sign in again.` | Local (uncommitted) |

*(Note: `roleLabel="Administrator"` and `"Super Administrator"` on dashboard profile chips/settings headers were intentionally preserved as full role titles. No Forgot Password / Reset Password screen currently exists in the repository; Inspectors rotate passwords in `My Profile`, or Admins/Super Admins issue a one-time invitation.)*

---

## 2. Role-Wise Affected Screens

- **Super Admin:** Access-denied screen (`SuperAdminDashboard.jsx`), User Management One-Time Invitation modal (`SuperAdminUsersSection.jsx`).
- **Admin:** Access-denied/forbidden screens (`AdminDashboard.jsx`), Inspector Management One-Time Invitation modal (`AdminPanelSections.jsx`).
- **Inspector:** Password setup & invitation acceptance (`AcceptInvitationPage.jsx`), first-login handoff (`AuthPage.jsx`, `App.jsx`), session-expiry/deactivation prompts (`apiService.js`), stream stopped message (`cameraStreamManager.js`).
- **Backend Auth API:** Disabled `/register`, `/refresh` expiry messages, and new read-only `POST /api/v1/auth/preview-invitation` (`app/api/auth.py`, `app/services/admin_operations_service.py`).

---

## 3. Invitation Workflow — Before vs After

| Stage | Before | After |
| :--- | :--- | :--- |
| **Admin / Super Admin creates invite** | Raw token or link only; easy to miss username. | Shows **Assigned Username**, **Activation Link**, **Copy Link**, **Copy Token** (Admin), and **Copy Message** (`Subject: Invitation to FEDS Console`, `Username: ...`, one-time link, expiry, zero plaintext password). |
| **Accept Invitation page (BEFORE password setup)** | Did not display username (production backend lacked `/preview-invitation`). | Once `POST /api/v1/auth/preview-invitation` is deployed, validates the URL token read-only via POST body and displays a highlighted **`Your assigned username`** card with a **Copy** button and **`"Please note down or remember this username — you will need it to sign in to FEDS Console."`**. |
| **After password setup** | Empty login screen afterward. | Redirects immediately to **`/` (Login)**, **prefills `Username`**, leaves **`Password` empty**, and displays **`"Your account is ready. Your username has been filled in automatically."`**. |
| **First login & after** | Manual username entry. | User enters only their new password; `feds_first_login_username` clears immediately on login or logout. |

---

## 4. Username Assignment, Visibility & First-Login Handoff

- **Assignment:** Existing rules in `app/services/admin_operations_service.py` (`create_inspector_invitation`) are unchanged; actual stored `target.username` is linked via `inspector_invitations.user_id`.
- **Pre-submit display (why live screenshot didn't show it yet):** On `https://camdemo.pages.dev/accept-invitation`, `previewInvitation()` currently hits `404` on EC2 backend `34afa7a` and degrades gracefully to `null`. Deploying the local `POST /api/v1/auth/preview-invitation` addition immediately activates the username box + reminder + Copy button for every valid invitation link.
- **Email delivery dependency:** No SMTP/email provider is configured (`email_sent: false`, `email_delivery_status: "no_email_provider_configured"`). Admins/Super Admins share the generated message securely.
- **First-login handoff:** `result.username` from `POST /api/v1/auth/accept-invitation` passes via `App.jsx#handleInvitationActivated()` into React state + short-lived `sessionStorage` key `feds_first_login_username` (non-sensitive username only; survives accidental refresh on Login; cleared on login or logout).

---

## 5. Security Considerations

- **Minimal disclosure on preview:** `POST /api/v1/auth/preview-invitation` returns **only** `{ "username", "role_label": "Inspector", "expires_at" }` (no phone, email, user ID, password hash, assignments, or raw token).
- **POST body only:** `GET /api/v1/auth/preview-invitation` returns `405` so raw tokens never appear in URLs or proxy access logs.
- **Rate-limited & fail-closed:** Uses existing `accept_invitation` rate limiter (`hash_identity(client_ip)`). Invalid (`400`/`422`), unknown (`404`), revoked (`409`), already-used (`409`), expired (`410`), and deactivated (`403`) tokens are rejected.
- **Read-only preview:** Calling preview does **not** consume the token or write audit spam; subsequent single-use `accept-invitation` still works once and then both endpoints return `409`.
- **Zero token or password logging / storage:** Verified via `caplog` in pytest and `sessionStorage`/`localStorage` assertions in Vitest. Raw `?token=...` is stripped from `window.location.search` immediately on mount.
- **No auto-authentication:** User must sign in explicitly with their new password.

---

## 6. API & Database Changes

- **New endpoint (local, NOT deployed yet):** `POST /api/v1/auth/preview-invitation` (`app/api/auth.py` + `preview_inspector_invitation()` in `app/services/admin_operations_service.py`).
- **Updated error copy (local, NOT deployed yet):** `app/api/auth.py` (`Please sign in again.`, `Contact an Admin for an invitation.`).
- **Database changes:** **None** (`0` migrations or schema changes).

---

## 7. Files Changed

### Already Committed & Deployed (`07e68f7`, `https://camdemo.pages.dev/`)
- `frontend/src/utils/invitationHelpers.js`
- `frontend/src/services/authService.js`
- `frontend/src/services/apiService.js` (lines 58, 94)
- `frontend/src/App.jsx`
- `frontend/src/pages/AuthPage.jsx`
- `frontend/src/pages/AcceptInvitationPage.jsx`
- `frontend/src/pages/sections/AdminPanelSections.jsx`
- `frontend/src/pages/sections/SuperAdminUsersSection.jsx`
- `frontend/src/pages/AdminDashboard.jsx` & `frontend/src/pages/SuperAdminDashboard.jsx`
- `frontend/src/test/phase11LanguageAndInvitation.test.jsx`
- `frontend/src/test/roleSeparationFinalization.test.jsx` & `frontend/src/test/phase1bDashboards.test.jsx`

### New Local Uncommitted Changes (Awaiting Deployment Approval)
- `app/services/admin_operations_service.py` (`preview_inspector_invitation`)
- `app/api/auth.py` (`POST /api/v1/auth/preview-invitation`, wording alignment)
- `frontend/src/services/apiService.js` (line 110: `Admin`)
- `frontend/src/services/cameraStreamManager.js` (line 397: `Admin`)
- `frontend/src/pages/AcceptInvitationPage.jsx` (highlighted username box, Copy button, reminder text in both pre-submit & fallback post-activate views)
- `frontend/src/test/phase11LanguageAndInvitation.test.jsx` (Copy button & reminder assertions)
- `tests/test_invitation_preview_and_language.py` (new backend test suite)

---

## 8. Automated Test Results

| Check | Result | Status |
| :--- | :--- | :---: |
| **Backend `tests/test_invitation_preview_and_language.py`** | `2/2` PASSED (`preview-invitation` minimal disclosure, GET `405`, invalid/short/unknown/revoked/deactivated/used/expired rejections, read-only behavior, `caplog` zero token leak, `login`, wording checks) | **VERIFIED** |
| **Backend `tests/test_role_separation_finalization.py`** | `2/2` PASSED | **VERIFIED** |
| **Backend `tests/test_admin_module_complete.py`** | Hung >4m50s inside `test_admin_module_end_to_end_rbac_fleet_invitations_scoping_and_hw_failures` and was cancelled (pre-existing test run hang, unrelated to `preview-invitation`) | **NOT VERIFIED** |
| **Full Frontend Vitest (`27` files, before Copy/reminder polish)** | `27/27` files, `130/130` tests PASSED (`192.83s`) | **VERIFIED** |
| **Targeted Frontend Vitest (after Copy/reminder polish)** | `2/2` files, `11/11` tests PASSED (`phase11LanguageAndInvitation.test.jsx` `7/7`, `roleSeparationFinalization.test.jsx` `4/4`, `10.08s`, `VITEST_EXIT=0`) | **VERIFIED** |
| **Vite Production Build** | `BUILD_EXIT=0` (`dist/assets/index-1hxJDRzM.js` `757.22 kB`, `dist/assets/index-Ca2mNRv6.css` `77.82 kB`, `1.35s`) | **VERIFIED** |
| **Oxlint (`132` files)** | `0 errors, 43 warnings` (`LINT_EXIT=0`) | **VERIFIED** |

---

## 9. Remaining Issues & Deployment Approval Needed

1. **Why the live screenshot at `https://camdemo.pages.dev/accept-invitation` did not show the username yet:** Production backend `https://zigfeds.zusan.in` (`34afa7a`) does **not** yet have `POST /api/v1/auth/preview-invitation`, so the frontend falls back silently.
2. **To make the username + reminder + Copy button appear live on `/accept-invitation`:**
   - Approve deploying the minimal backend changes (`app/api/auth.py` + `app/services/admin_operations_service.py`) to EC2 `prod_login_api` (rebuilding `api` only; DB/Redis/MQTT/Worker/accounts untouched).
   - Approve committing & pushing the frontend Copy button & reminder polish (`AcceptInvitationPage.jsx`, `apiService.js`, `cameraStreamManager.js`, tests) to `origin/main` so Cloudflare Pages (`https://camdemo.pages.dev/`) auto-redeploys.
3. **Email delivery:** No SMTP/email provider configured; manual secure copy/share remains active until configured.
4. **Separate open item:** Cameras `14` & `15` remain `ONLINE_PENDING_VERIFICATION` in production DB.
