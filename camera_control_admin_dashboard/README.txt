CAMERA CONTROL — ADMIN DASHBOARD MATCHES SUPER ADMIN (CREATE RESTRICTED)

This update gives the Admin account the same management navigation and screens as Super Admin, with one explicit exception: Admin cannot create a new global parameter definition.

Admin can:
- Allocate cameras to users.
- Allocate existing parameter definitions to cameras.
- Configure camera parameter values when the Admin role policy permits it.
- Open Parameter Library, view all existing definitions (including inactive definitions), edit existing definitions, and activate/deactivate existing definitions.
- Manage the Admin role access policy only. User role policy is not exposed in this screen.
- Manage User Parameter Permissions by selecting a normal user, then only one of that user's allocated cameras, then parameters already assigned to that camera. Normal users have only View only or No access choices.

Admin cannot:
- Create a new parameter definition. The Create New Parameter button is hidden, the Admin UI rejects a create attempt, and this package does not add a POST /admin/parameters endpoint.
- Create or edit parameter types. Existing parameter types are read for the edit form only; there is no Parameter Types navigation item.

Files in this package (complete replacements):
1. frontend/src/pages/ManagementDashboard.jsx
2. frontend/src/services/apiService.js
3. app/api/parameter_allocation.py

INSTALLATION

1. Extract this ZIP into D:\login docker demo. It creates:
   D:\login docker demo\camera_control_admin_dashboard\...

2. Back up the current files:

   cd "D:\login docker demo"
   New-Item -ItemType Directory -Force ".\backup_before_admin_dashboard_update"
   Copy-Item ".\frontend\src\pages\ManagementDashboard.jsx" ".\backup_before_admin_dashboard_update\ManagementDashboard.jsx" -Force
   Copy-Item ".\frontend\src\services\apiService.js" ".\backup_before_admin_dashboard_update\apiService.js" -Force
   Copy-Item ".\app\api\parameter_allocation.py" ".\backup_before_admin_dashboard_update\parameter_allocation.py" -Force

3. Copy the updated files:

   Copy-Item ".\camera_control_admin_dashboard\frontend\src\pages\ManagementDashboard.jsx" ".\frontend\src\pages\ManagementDashboard.jsx" -Force
   Copy-Item ".\camera_control_admin_dashboard\frontend\src\services\apiService.js" ".\frontend\src\services\apiService.js" -Force
   Copy-Item ".\camera_control_admin_dashboard\app\api\parameter_allocation.py" ".\app\api\parameter_allocation.py" -Force

4. Rebuild/restart only the API service:

   docker compose build api
   docker compose up -d --no-deps api
   docker compose ps

   Confirm login_api is healthy. The existing PostgreSQL container and data must be left untouched. Do not run docker compose down -v.

5. Build the frontend:

   cd "D:\login docker demo\frontend"
   npm run build

6. Refresh http://localhost:5173 with Ctrl+F5 and sign in as Admin.

EXPECTED ADMIN NAVIGATION
- Overview
- User & Camera Allocation
- Camera Parameter Allocation
- Camera Configuration
- Parameter Library
- Role Access Policies
- User Parameter Permissions

There is no Parameter Types navigation item and no Create New Parameter button for Admin.

BACKEND NOTES
- New Admin-only route paths are added inside the existing parameter_allocation router under /api/v1/admin/.
- The current router.py already includes parameter_allocation.router from the previously installed camera-control implementation; do not replace router.py for this update.
- Admin routes use the existing get_current_admin dependency.
- Admin role policy updates are restricted to role='admin'. Normal user permissions are restricted to 'view' or 'none'.
- User permission writes validate that the camera is currently allocated to that user and the parameter is assigned to that camera.
- No database reset, volume deletion, or destructive migration is required.

IMPORTANT ACCESS NOTE
Because this request gives Admin the same Role Access Policy screen, Admin can change the Admin role's own view/edit policies. Super Admin can still manage definitions and create new parameters. If Admin should not be allowed to grant itself higher access, Role Access Policies should remain Super Admin-only instead.
