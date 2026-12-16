USER PARAMETER PERMISSIONS — VIEW-ONLY UPDATE

This update removes the Edit choice from Super Admin > User Parameter Permissions.
Normal users can now be assigned only:
- View only
- No access

The screen also normalizes any older stored 'edit' permission to View only. Saving from this screen sends only 'view' or 'none'.

Backend authorization is hardened as well: a normal user cannot edit camera parameter values even if an older database row contains access_level='edit'. Admin editing remains governed by the Admin role access policy. Super Admin access remains unchanged.

Files in this package:
1. frontend/src/pages/ManagementDashboard.jsx
2. app/api/parameter_allocation.py

Install into D:\login docker demo, preserving the folder paths. Back up both existing files first.
Then rebuild and restart only the API service, and rebuild the frontend:
  docker compose build api
  docker compose up -d --no-deps api
  cd frontend
  npm run build

No database reset or migration is required. Existing permission rows and camera configuration values are not deleted.
Refresh http://localhost:5173 with Ctrl+F5 after the frontend build.
