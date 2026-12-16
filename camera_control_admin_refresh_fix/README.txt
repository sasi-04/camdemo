CAMERA PARAMETER ALLOCATION REFRESH FIX

This package contains a complete replacement for:
frontend/src/pages/ManagementDashboard.jsx

Fix:
After saving Camera Parameter Allocation, if the Configuration section had
already loaded the same camera, the dashboard now reloads that camera's
assigned parameters. This prevents an old/stale configuration list from
remaining visible after adding or removing parameter assignments.

Install from D:\login docker demo:

Copy-Item ".\camera_control_admin_refresh_fix\frontend\src\pages\ManagementDashboard.jsx" ".\frontend\src\pages\ManagementDashboard.jsx" -Force

Then run from D:\login docker demo\frontend:
npm run build

This package does not change the database or backend API.

IMPORTANT:
The uploaded ZIP did not contain frontend/src/pages/UserDashboard.jsx.
That file is required to remove Save/edit controls from the normal user's
view-only screen. Upload that file separately for the matching UI fix.
