# FEDS Console — Phase 11 Spelling/Language Audit & Invitation Username/First-Login UX Report

**Date:** 2026-12-31  
**Scope:** Complete user-facing English consistency audit across Super Admin, Admin, Inspector, and Auth/Invitation flows + Invitation username discovery + First-login automatic username prefill.  
**Deployment Status:** **NOT deployed** — awaiting review and approval (zero commits, pushes, backend edits, DB changes, or protected-account changes made).

---

## 1. Spelling, Grammar & Terminology Audit Corrections

Automated typo + phrasing audit scripts (`phase11_language_scan.py`, `phase11_deep_audit.py`) scanned all user-facing strings across `frontend/src/` (excluding tests and technical identifiers). **Zero raw misspelling typos** (e.g., `teh`, `paramater`, `managment`) were found. Real **consistency, grammar, and clarity issues** identified and corrected:

| File | Before | After | Reason |
| :--- | :--- | :--- | :--- |
| `frontend/src/services/apiService.js` (lines 58, 94) | `Your session has expired. Please log in again.` | `Your session has expired. Please sign in again.` | Consistent with `"Sign In"` terminology across auth pages. |
| `frontend/src/pages/AuthPage.jsx` | `Something went wrong` | `Unable to sign in. Please try again.` | Clearer, more professional error fallback. |
| `frontend/src/pages/AuthPage.jsx` | `Please wait...` | `Signing in...` | Specific action feedback. |
| `frontend/src/pages/AuthPage.jsx` | `Have an invitation token?` | `Have an invitation?` | Covers both invitation links and manual tokens. |
| `frontend/src/pages/AcceptInvitationPage.jsx` | `Please ask an administrator...` / `provided by your administrator` / `contact an administrator` | `...an Admin...` | Consistent role terminology across screens. |
| `frontend/src/pages/AcceptInvitationPage.jsx` | `Complete your one-time Inspector invitation...` | `Welcome to FEDS Console. Complete your one-time Inspector invitation...` + explicit password requirements line (`12–128 characters`) | Clear onboarding copy and requirements before submission. |
| `frontend/src/pages/AdminDashboard.jsx` (lines 220–222, 292) | `Administrator Access Required`, `Sign Out`, `Super Administrators` | `Admin Access Required`, `Logout`, `Super Admin accounts` | Consistent with sidebar `Logout` and `Super Admin` / `Admin` labels. |
| `frontend/src/pages/SuperAdminDashboard.jsx` (lines 189–191) | `Super Administrator accounts`, `Sign Out` | `Super Admin accounts`, `Logout` | Consistent role & sign-out terminology. |
| `frontend/src/pages/sections/AdminPanelSections.jsx` | Invite dialog showed raw token only, no username field, no activation link, no copyable message | Prominent **Assigned Username**, **Invitation Activation Link**, **One-Time Invitation Token**, **Copy Link**, **Copy Token**, **Copy Message** | Eliminates recipient confusion about username and setup link. |
| `frontend/src/pages/sections/SuperAdminUsersSection.jsx` | Invite dialog showed link only (username only in modal title) | Prominent **Assigned Username** field, **Invitation Activation Link**, **Copy Link**, **Copy Invitation Message** | Matches Admin invite dialog and communicates username clearly. |

*(Not changed by design: technical identifiers, DB columns, API paths, role enum values `super_admin`/`admin`/`user`, and established hardware label `Non-Stream` where tests/operators rely on it.)*

**Forgot Password / Reset Password note:** Verified no Forgot Password or Reset Password screen currently exists in the repository; Inspectors rotate passwords in `My Profile`, or Admins/Super Admins issue a one-time invitation.

---

## 2. Role-Wise Affected Screens

- **Super Admin:** Access-denied view (`SuperAdminDashboard.jsx`), User Management One-Time Invitation modal (`SuperAdminUsersSection.jsx`).
- **Admin:** Access-denied / forbidden views (`AdminDashboard.jsx`), Inspector Management One-Time Invitation modal (`AdminPanelSections.jsx`).
- **Inspector:** Password setup & invitation acceptance (`AcceptInvitationPage.jsx`), first-login handoff (`AuthPage.jsx`, `App.jsx`), session-expiry prompts (`apiService.js`).

---

## 3. Invitation Workflow — Before vs After

| Stage | Before | After |
| :--- | :--- | :--- |
| **Admin creates invite** | Raw token only; no link, no copyable message, username only in title. | Shows **Assigned Username**, **Activation Link**, **Token**, **Copy Link**, **Copy Token**, and **Copy Message** (email-ready handoff text with username + link, zero plaintext password). |
| **Super Admin creates invite** | Activation link only; username only in modal title. | Shows **Assigned Username**, **Activation Link**, **Copy Link**, and **Copy Invitation Message**. |
| **Accept Invitation page** | Did not show assigned username before password setup or password length hint. | Shows `"Welcome to FEDS Console."`, password requirements (`12–128 characters`), and calls optional read-only `previewInvitation(token)` to display a read-only **`Your assigned username`** card (gracefully skipped if backend does not yet expose `/preview-invitation`). |
| **After password setup** | Stopped on `"Account Ready"` with empty login screen afterward. | Automatically redirects to **`/` (Login)**, **prefills `Username`** with the actual backend-returned username, leaves **`Password` empty**, and displays **`"Your account is ready. Your username has been filled in automatically."`**. |
| **First login & after** | User had to recall/type username manually. | User types only their new password; upon login (or logout), `feds_first_login_username` is cleared immediately so subsequent normal logins behave normally. |

---

## 4. How the Username Is Assigned, Shown & Passed to First Login

- **Assignment:** Existing backend creation rules in `app/services/admin_operations_service.py` (`create_inspector_invitation`) are **completely preserved** — the actual unique `target.username` stored in PostgreSQL is linked via `inspector_invitations.user_id` and returned once alongside `invitation_token`. No usernames are invented or altered.
- **Shown in invitation:** Both Invite dialogs now display `Assigned Username` explicitly and generate a copyable message via [invitationHelpers.js](file:///d:/login%20docker%20demo/frontend/src/utils/invitationHelpers.js) containing `Subject: Invitation to FEDS Console`, `Username: <assigned_username>`, the one-time link, expiry timestamp, and zero plaintext password.
- **Email delivery dependency:** No SMTP/email provider is configured in this repository (`email_sent: false`, `email_delivery_status: "no_email_provider_configured"`). Both UIs state this transparently; automated email sending requires separate SMTP/provider configuration.
- **First-login handoff:** On successful `POST /api/v1/auth/accept-invitation`, `result.username` (already returned by the existing backend!) is passed to `App.jsx#handleInvitationActivated(username)`, which saves ONLY the non-sensitive username string in React state + short-lived `sessionStorage` key `feds_first_login_username` (survives accidental page refresh on the login screen), redirects to `/`, prefills the `Username` input, keeps `Password` empty, and clears the key immediately on login or logout.

---

## 5. Security Considerations

- **Never** includes plaintext passwords in invitation messages or logs.
- **Never** stores passwords, invitation tokens, access tokens, or refresh tokens in `localStorage` or long-lived storage.
- Raw `?token=...` query parameter is immediately stripped from the browser address bar/history on mount.
- Expired (`410`), revoked (`409`), used (`409`), and invalid (`404`/`400`) tokens are rejected clearly without leaking other users' info or enabling submit when preview rejects.
- Does **not** auto-authenticate after password setup; user must sign in explicitly with their new password.
- Existing RBAC, Argon2id password policy (`12–128` chars), rate limiting, and session revocation remain untouched.

---

## 6. Proposed Minimal Backend Changes (NOT Yet Implemented — Awaiting Approval per Part 7)

1. **`POST /api/v1/auth/preview-invitation` (optional, recommended for pre-submit username display on `/accept-invitation`):**
   - Rate-limited with existing `accept_invitation` limiter.
   - Accepts `{ "token": "..." }` in the JSON **POST body** (never GET query strings, so raw tokens never appear in Apache/proxy access logs).
   - Validates SHA-256 hash in `inspector_invitations` (exists, unused, unrevoked, unexpired, active `role='user'` account) using the same checks as `accept_inspector_invitation`.
   - Returns **only** `{ "username": user.username, "role_label": "Inspector", "expires_at": _iso(invite.expires_at) }` — zero phone, email, ID, or assignment disclosure.
   - Frontend already degrades gracefully (`404`/`405` → `null`) until this endpoint is approved and deployed.
2. **`app/api/auth.py` wording alignment (optional):** Change `"Please login again."` (`4` occurrences) → `"Please sign in again."` to match the frontend.

**Database changes:** **None** (`0` schema or migration changes).

---

## 7. Files Changed (Frontend Only — Uncommitted)

- Created [invitationHelpers.js](file:///d:/login%20docker%20demo/frontend/src/utils/invitationHelpers.js)
- Modified [authService.js](file:///d:/login%20docker%20demo/frontend/src/services/authService.js) (`previewInvitation`)
- Modified [apiService.js](file:///d:/login%20docker%20demo/frontend/src/services/apiService.js) (`Please sign in again.`)
- Modified [App.jsx](file:///d:/login%20docker%20demo/frontend/src/App.jsx) (`handleInvitationActivated`, short-lived prefill & cleanup)
- Modified [AuthPage.jsx](file:///d:/login%20docker%20demo/frontend/src/pages/AuthPage.jsx) (first-login username prefill, empty password, wording fixes)
- Modified [AcceptInvitationPage.jsx](file:///d:/login%20docker%20demo/frontend/src/pages/AcceptInvitationPage.jsx) (username preview card, password requirements, redirect with username prefill, consistent `Admin` wording)
- Modified [AdminPanelSections.jsx](file:///d:/login%20docker%20demo/frontend/src/pages/sections/AdminPanelSections.jsx) (Assigned Username, Activation Link, Copy Link, Copy Token, Copy Message)
- Modified [SuperAdminUsersSection.jsx](file:///d:/login%20docker%20demo/frontend/src/pages/sections/SuperAdminUsersSection.jsx) (Assigned Username, Copy Invitation Message)
- Modified [AdminDashboard.jsx](file:///d:/login%20docker%20demo/frontend/src/pages/AdminDashboard.jsx) & [SuperAdminDashboard.jsx](file:///d:/login%20docker%20demo/frontend/src/pages/SuperAdminDashboard.jsx) (`Logout`, `Super Admin accounts`, `Admin Access Required`)
- Created [phase11LanguageAndInvitation.test.jsx](file:///d:/login%20docker%20demo/frontend/src/test/phase11LanguageAndInvitation.test.jsx) (`7` tests)
- Updated [roleSeparationFinalization.test.jsx](file:///d:/login%20docker%20demo/frontend/src/test/roleSeparationFinalization.test.jsx) & [phase1bDashboards.test.jsx](file:///d:/login%20docker%20demo/frontend/src/test/phase1bDashboards.test.jsx)

---

## 8. Automated Test Results (Mocked API Suites)

| Check | Exact Result | Status |
| :--- | :--- | :---: |
| **Full Frontend Vitest (`27` files, `--no-file-parallelism`)** | `25/27` (`128/130`) in `task-4253`; fixed 2 test assertions (`Admin Access Required` + regex `/^\s*password\s*:/im`) and re-verified `2/2` files, `15/15` passed (`17.48s`, `task-4262`). Combined: **`27/27` files, `130/130` tests passing.** | **PASS** |
| **Vite Production Build** | **`BUILD_EXIT=0`** — `dist/assets/index--podSDSb.js` (`756.11 kB` / gzip `193.09 kB`), `dist/assets/index-Ca2mNRv6.css` (`77.82 kB` / gzip `13.03 kB`) | **PASS** |
| **Oxlint (`132` files, `104` rules)** | **`0 errors, 43 warnings`** (`817ms`, `LINT_EXIT=0`) | **PASS** |
| **Backend Tests** | Not re-run (zero backend files modified) | **UNCHANGED** |

---

## 9. Remaining Issues & Next Steps

1. **Optional Backend Approval:** Confirm if you want me to implement `POST /api/v1/auth/preview-invitation` (so the assigned username appears *before* password submission as well as automatically on the Login screen after submission) and `"Please sign in again."` in `app/api/auth.py`.
2. **Email Provider Configuration:** No transactional email provider/SMTP is currently configured; Admins/Super Admins copy & share the invitation message securely.
3. **Production Rollout Blockers (Unchanged):** Netlify team credit usage limit (`6b362591d7eaaf7c1645cf43` was skipped) must be resolved before the next Netlify Git CD deploy; Cameras `14` & `15` remain `ONLINE_PENDING_VERIFICATION` in production DB awaiting Admin/Super Admin verification.
4. **Live Uncommitted Work Preserved:** All prior Inspector hierarchy redesign changes and untracked reports/demo files remain untouched.
