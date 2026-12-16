# Camera Control implementation pack

This pack adds the selected 21 camera settings, camera-to-parameter allocation, separate Admin and Super Admin dashboards, parameter value editing, role policies, and per-user parameter permissions.

## Selected parameters

The seed script creates these 21 definitions using the parameter types already present in the database (Boolean=1, Integer=2, Decimal=3):

1. Camera Enabled
2. Frame Width
3. Frame Height
4. Frame Rate (FPS)
5. Auto Exposure
6. Camera Gain
7. Brightness
8. Contrast
9. Detection Enabled
10. Detection Confidence Threshold
11. NMS IoU Threshold
12. Person Class Detection Only
13. Passenger Tracking Enabled
14. Tracking Buffer
15. Maximum Lost Track Frames
16. Detection Zone Enabled
17. Decision Line Position
18. Minimum Passenger Waiting Time
19. BLE Association Enabled
20. BLE Event Matching Window
21. Passenger Association Confidence Threshold

The defaults and bounds are starter values from the suggested list, not certified hardware settings. Calibrate camera controls against the exact camera driver, model, detector and tracker before production use.

The two existing database definitions (Motion Detection and Detection Sensitivity) are deliberately retained. The seed script creates the selected 21 using distinct keys; it does not delete, rename, deactivate, or overwrite existing definitions or camera values. Therefore the catalog will initially contain the old two plus the selected 21 (23 active definitions total) until an administrator chooses which definitions to assign to a camera.

## Files in this pack

### Backend

- `backend/app/api/parameter_allocation.py` — new additive API router and a new `camera_parameter_assignments` table. The table is created with `CREATE TABLE IF NOT EXISTS` when the allocation/configuration endpoints are first called.
- `backend/app/api/router.py` — full router replacement; retains the existing routers and registers the new router.

### Frontend

Copy these complete files into the matching paths:

- `frontend/src/App.jsx`
- `frontend/src/services/apiService.js`
- `frontend/src/pages/ManagementDashboard.jsx`
- `frontend/src/pages/AdminDashboard.jsx`
- `frontend/src/pages/SuperAdminDashboard.jsx`
- `frontend/src/pages/UserDashboard.jsx`
- `frontend/src/styles/parameter-management.css`

The existing `AuthPage.jsx`, auth service, global stylesheet, login API and logout API are not replaced.

### Seed script

- `scripts/seed_selected_parameters.ps1` — logs in as Super Admin locally and creates only missing definitions.

## Safe installation steps

1. Stop editing the app and make a copy of the project folder or at least back up the files listed above. Do not delete PostgreSQL data and do not run `docker compose down -v`.
2. Copy `backend/app/api/parameter_allocation.py` to `D:\login docker demo\app\api\parameter_allocation.py`.
3. Replace `D:\login docker demo\app\api\router.py` with the complete router file from this pack.
4. Copy the seven frontend files to their matching locations under `D:\login docker demo\frontend\src\`.
5. From `D:\login docker demo`, rebuild and restart only the API:

   ```powershell
   docker compose build api
   docker compose up -d --no-deps api
   docker compose ps
   ```

6. Confirm the API is healthy and `/openapi.json` includes:
   - `GET /api/v1/admin/parameter-catalog`
   - `GET /api/v1/admin/cameras/{camera_id}/parameter-assignments`
   - `PUT /api/v1/admin/cameras/{camera_id}/parameter-assignments`
   - `GET /api/v1/configuration/cameras/{camera_id}/assigned-parameters`
   - `PUT /api/v1/configuration/cameras/{camera_id}/assigned-parameters/{parameter_id}`

7. Copy `scripts/seed_selected_parameters.ps1` to `D:\login docker demo\seed_selected_parameters.ps1` and run it from the project root:

   ```powershell
   .\seed_selected_parameters.ps1
   ```

   Enter the Super Admin password only in the local PowerShell prompt. Do not paste passwords or tokens into chat.

8. Run the frontend:

   ```powershell
   cd .\frontend
   npm run build
   npm run dev
   ```

9. Log in as Super Admin. Use **Parameter Allocation** to choose each camera and select the parameters to assign. Use **Parameter Library** to create or edit definitions. Use **Role Access Policies** to allow the Admin role to view/edit desired parameters. Use **User Parameter Permissions** to set per-user `view`, `edit`, or `none` access.
10. Log in as Admin and confirm the Admin sees only the Admin navigation. Admin can allocate cameras, assign existing parameters to cameras, and configure values where the Admin role policy permits. Admin cannot create or edit global parameter definitions.
11. Log in as a normal user. The user sees only cameras with allocated status, and only camera parameters allowed by both the role policy and the individual camera/parameter permission.

## Important integration notes

- The new router registers both the `/assigned-parameters` endpoints and the existing `/configuration/cameras/{camera_id}/parameters` GET/PUT paths. It is included before the old parameter-value router so the assignment-aware and permission-aware handlers take precedence on the legacy paths too. This prevents unassigned parameters from being reached through the old URL.
- Existing authentication, refresh-token logic, PostgreSQL rows, camera-to-user assignments and MQTT subscriber are not intentionally modified. Parameter value updates continue writing to the existing `camera_parameter_values` and `configuration_logs` tables.
- Super Admin bypasses role and individual parameter permissions. Admin access to parameter values requires an `admin` policy with `can_view=true`; editing also requires `can_edit=true`.
- A normal user must have an `allocated` camera assignment, a `user` role policy with view permission, and an individual camera/parameter permission. Editing requires `can_edit=true` and individual access level `edit`.
- Camera image controls and BLE/tracker settings are stored as configuration values. This API does not send device/MQTT commands. Keep device command execution separate until the actual camera/validator command contract is confirmed.
- The new assignment table is created automatically by the new endpoints and references the existing `cameras`, `camera_parameters`, and `users` tables. No destructive migration or data reset is included.

## Validation

Run these checks after copying:

```powershell
# API health
Invoke-RestMethod http://localhost:8000/health

# Confirm routes registered
$spec = Invoke-RestMethod http://localhost:8000/openapi.json
$spec.paths.PSObject.Properties.Name | Where-Object { $_ -match 'parameter-catalog|parameter-assignments|assigned-parameters' }

# Frontend production build
cd D:\login docker demo\frontend
npm run build
```

If the API does not start, restore the backed-up `router.py` and inspect `docker compose logs --tail=100 api`. Do not remove the database volume.
