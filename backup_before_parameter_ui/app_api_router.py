
from fastapi import APIRouter

from app.api import (
    auth,
    passenger,
    admin,
    camera,
    super_admin,
    parameter_management,
    access_policy,
    camera_permissions,
    parameter_values,
)

api_router = APIRouter()

# Authentication
api_router.include_router(
    auth.router,
    prefix="/auth",
    tags=["Authentication"],
)

# Passenger validation
api_router.include_router(
    passenger.router,
    prefix="/passenger",
    tags=["Passenger Validation"],
)

# Admin management
api_router.include_router(
    admin.router,
    prefix="/admin",
    tags=["Admin Management"],
)

# User cameras
api_router.include_router(
    camera.router,
    prefix="/camera",
    tags=["User Cameras"],
)

# Super Admin management
api_router.include_router(
    super_admin.router,
    prefix="/super-admin",
    tags=["Super Admin Management"],
)

# Camera parameter definitions
api_router.include_router(
    parameter_management.router,
    prefix="/super-admin",
    tags=["Camera Parameter Management"],
)

# Role-based parameter policies
api_router.include_router(
    access_policy.router,
    prefix="/super-admin",
    tags=["Access Policies"],
)

# Individual camera permissions
api_router.include_router(
    camera_permissions.router,
    prefix="/super-admin",
    tags=["Camera Permissions"],
)

# Camera parameter values
api_router.include_router(
    parameter_values.router,
    prefix="/configuration",
    tags=["Camera Parameter Values"],
)
