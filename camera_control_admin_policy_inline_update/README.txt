CAMERA CONTROL – ADMIN POLICY VISIBILITY & INLINE PARAMETER EDITOR

This update fixes two requested UI/access issues:

1) Role Access Policies is Super Admin-only.
   - Super Admin continues to see and manage the Admin role access policy.
   - Admin no longer sees Role Access Policies in the sidebar.
   - Admin cannot reach that screen by manipulating dashboard section state.
   - Legacy /api/v1/admin/policies GET/PUT endpoints now return HTTP 403 to Admin accounts.
   - Super Admin continues to use /api/v1/super-admin/policies.

2) Parameter Library edit forms now open directly beneath the selected parameter row.
   - Applies to both Admin and Super Admin.
   - Clicking Edit expands the editor below that specific parameter.
   - Clicking Close editor or Cancel closes it.
   - Super Admin's Create New Parameter form remains a separate form below the list.
   - Admin still has no Create New Parameter button and cannot create global definitions.

FILES INCLUDED (complete replacements):
- frontend/src/pages/ManagementDashboard.jsx
- frontend/src/services/apiService.js
- frontend/src/styles/parameter-management.css
- app/api/parameter_allocation.py

INSTALLATION

1. Extract this ZIP into:
   D:\login docker demo

   It creates:
   D:\login docker demo\camera_control_admin_policy_inline_update\...

2. Back up the four current files:

   cd "D:\login docker demo"
   New-Item -ItemType Directory -Force ".\backup_admin_policy_inline_update"
   Copy-Item ".\frontend\src\pages\ManagementDashboard.jsx" ".\backup_admin_policy_inline_update\ManagementDashboard.jsx" -Force
   Copy-Item ".\frontend\src\services\apiService.js" ".\backup_admin_policy_inline_update\apiService.js" -Force
   Copy-Item ".\frontend\src\styles\parameter-management.css" ".\backup_admin_policy_inline_update\parameter-management.css" -Force
   Copy-Item ".\app\api\parameter_allocation.py" ".\backup_admin_policy_inline_update\parameter_allocation.py" -Force

3. Copy the four updated files:

   Copy-Item ".\camera_control_admin_policy_inline_update\frontend\src\pages\ManagementDashboard.jsx" ".\frontend\src\pages\ManagementDashboard.jsx" -Force
   Copy-Item ".\camera_control_admin_policy_inline_update\frontend\src\services\apiService.js" ".\frontend\src\services\apiService.js" -Force
   Copy-Item ".\camera_control_admin_policy_inline_update\frontend\src\styles\parameter-management.css" ".\frontend\src\styles\parameter-management.css" -Force
   Copy-Item ".\camera_control_admin_policy_inline_update\app\api\parameter_allocation.py" ".\app\api\parameter_allocation.py" -Force

4. Rebuild and restart only the API service:

   docker compose build api
   docker compose up -d --no-deps api
   docker compose ps

   Wait until login_api reports healthy. The PostgreSQL container and its data are not changed.

5. Build frontend:

   cd "D:\login docker demo\frontend"
   npm run build

6. Refresh http://localhost:5173 with Ctrl+F5.

EXPECTED RESULT
- Admin sidebar: Overview, User & Camera Allocation, Camera Parameter Allocation, Camera Configuration, Parameter Library, User Parameter Permissions.
- Admin has no Role Access Policies item and cannot use the legacy Admin policy endpoints.
- Super Admin still has Role Access Policies.
- In Parameter Library, Edit expands below the selected parameter row for both roles.
- Only Super Admin sees Create New Parameter.

SAFETY
- No database schema changes.
- No parameter definitions, camera values, user permissions, or camera allocations are deleted.
- Do not run docker compose down -v.
