from fastapi import APIRouter

from app.api import (
    auth,
    passenger,
    queue,
    monitoring,
    ws,
    admin,
    admin_fleet,
    camera,
    inspector,
    super_admin,
    super_admin_fleet,
    parameter_management,
    access_policy,
    camera_permissions,
    parameter_allocation,
    test_camera,
    camera_relay,
)

api_router = APIRouter()

api_router.include_router(auth.router, prefix="/auth", tags=["Authentication"])
api_router.include_router(passenger.router, prefix="/passenger", tags=["Passenger Validation"])
api_router.include_router(queue.router, prefix="/queue", tags=["Queue Monitoring"])
api_router.include_router(monitoring.router, prefix="/monitoring", tags=["System Monitoring & Alerts"])
api_router.include_router(ws.router, tags=["WebSocket Live Updates"])
api_router.include_router(admin.router, prefix="/admin", tags=["Admin Management"])
api_router.include_router(admin_fleet.router, prefix="/admin", tags=["Admin Fleet & Operations"])
api_router.include_router(inspector.router, prefix="/inspector", tags=["Inspector Portal"])
api_router.include_router(camera.router, prefix="/camera", tags=["User Cameras"])
api_router.include_router(super_admin.router, prefix="/super-admin", tags=["Super Admin Management"])
api_router.include_router(super_admin_fleet.router, prefix="/super-admin", tags=["Super Admin Fleet"])
api_router.include_router(parameter_management.router, prefix="/super-admin", tags=["Camera Parameter Management"])
api_router.include_router(access_policy.router, prefix="/super-admin", tags=["Access Policies"])
api_router.include_router(camera_permissions.router, prefix="/super-admin", tags=["Camera Permissions"])
api_router.include_router(test_camera.router, prefix="/super-admin", tags=["Test Camera"])
api_router.include_router(camera_relay.router, tags=["Authenticated Camera Relay"])
# This router owns the assignment-aware configuration GET/PUT paths.
api_router.include_router(parameter_allocation.router)
