CAMERA PERMISSION UI UPDATE

This update changes only the Super Admin User Parameter Permissions screen.

Changes:
- Adds three visible access choices: Edit, View only, and No access.
- Makes the choices disabled until the parameter row is selected.
- Shows an explicit inline Saved confirmation after the backend accepts all selected permission updates.
- Keeps the existing API endpoints and request payload unchanged.

Replace these files in D:\login docker demo:
1. frontend\src\pages\ManagementDashboard.jsx
2. frontend\src\styles\parameter-management.css

No backend rebuild, database migration, or database reset is required.

After copying, in the frontend terminal run:
  cd "D:\login docker demo\frontend"
  npm run build

Then refresh http://localhost:5173 with Ctrl+F5. The Edit, View only, and No access choices are enabled after checking a parameter.
