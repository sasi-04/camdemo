# Super Admin dashboard revision

This revision contains complete replacement files for the existing project.

## What changes

1. Renames the navigation and screen heading to **Camera Parameter Allocation**.
2. Removes the separate **Parameter Types** navigation item and screen. Existing parameter types remain available in the Parameter Type selector inside Parameter Library.
3. Parameter Library now opens the create/edit form only when **Create New Parameter** is clicked or an existing definition is edited.
4. Role Access Policies now configures the **Admin** role only.
5. User Parameter Permissions now follows this sequence:
   - Select a normal user.
   - Load only cameras with `allocated` status for that user.
   - Select one allocated camera.
   - Load only parameter definitions already assigned to that camera.
   - Select multiple parameters and set each to `Edit`, `View only`, or `No access`.
   - Save selected permissions. Unselected permission records are not removed or changed.
6. Backend access checks no longer require a User-role policy. A normal user must have an allocated camera and an individual permission for that camera/parameter. Admin continues to require the Admin role policy. Super Admin continues to bypass these checks.

## Files to replace

Copy these full files into the matching paths under `D:\login docker demo`:

- `frontend\src\pages\ManagementDashboard.jsx`
- `frontend\src\styles\parameter-management.css`
- `app\api\parameter_allocation.py`

Do not replace `router.py`, authentication files, or any database data for this revision.

## Apply the revision

1. Close or leave open the Vite terminal; do not start a second Vite server.
2. Back up the three existing files before replacing them.
3. Copy the three files above from the extracted zip into the matching project locations.
4. From PowerShell at `D:\login docker demo`, rebuild and restart only the API:

   ```powershell
   docker compose build api
   docker compose up -d --no-deps api
   docker compose ps
   ```

5. In the browser at `http://localhost:5173`, press `Ctrl + F5`.
6. Sign in as Super Admin and test one workflow at a time.

Do not run `docker compose down -v`. No database reset or migration is required by this revision. Existing permissions and policy rows are retained. The previous User-role policy rows are simply no longer used by normal-user authorization.

## Important

The API still saves parameter values to PostgreSQL. This revision does not send hardware/MQTT commands to cameras or validators.
