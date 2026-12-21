
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, status
from pwdlib import PasswordHash
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.dependencies import get_db, get_current_super_admin
from app.models.admin_camera_assignment import AdminCameraAssignment
from app.models.camera import Camera
from app.models.refresh_token import RefreshToken
from app.models.user import User
from app.models.parameter_type import ParameterType
from app.schemas.super_admin import (
    AdminCameraAllocationRequest,
    CameraCreate,
    CameraStatusUpdate,
    CameraUpdate,
    ManagedUserCreate,
    ManagedUserUpdate,
    ParameterTypeCreate,
    ParameterTypeUpdate,
)
from app.services import event_bus

password_hash = PasswordHash.recommended()


router = APIRouter()


# ==========================================
# 1. LIST PARAMETER TYPES
# ==========================================

@router.get("/parameter-types")
def list_parameter_types(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin)
):
    parameter_types = (
        db.query(ParameterType)
        .order_by(ParameterType.id.asc())
        .all()
    )

    return {
        "total": len(parameter_types),
        "parameter_types": [
            {
                "id": item.id,
                "name": item.name,
                "control_type": item.control_type,
                "description": item.description,
                "configuration_schema": item.configuration_schema,
                "is_active": item.is_active,
                "created_at": item.created_at,
                "updated_at": item.updated_at,
            }
            for item in parameter_types
        ]
    }


# ==========================================
# 2. CREATE PARAMETER TYPE
# ==========================================

@router.post(
    "/parameter-types",
    status_code=status.HTTP_201_CREATED
)
def create_parameter_type(
    data: ParameterTypeCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin)
):
    existing = db.query(ParameterType).filter(
        ParameterType.name == data.name
    ).first()

    if existing:
        raise HTTPException(
            status_code=409,
            detail="Parameter type name already exists"
        )

    new_type = ParameterType(
        name=data.name,
        control_type=data.control_type,
        description=data.description,
        configuration_schema=data.configuration_schema,
        is_active=True,
        created_by=current_user.id
    )

    try:
        db.add(new_type)
        db.commit()
        db.refresh(new_type)

    except Exception:
        db.rollback()
        raise HTTPException(
            status_code=500,
            detail="Unable to create parameter type"
        )

    return {
        "message": "Parameter type created successfully",
        "parameter_type": {
            "id": new_type.id,
            "name": new_type.name,
            "control_type": new_type.control_type,
            "description": new_type.description,
            "configuration_schema": new_type.configuration_schema,
            "is_active": new_type.is_active
        }
    }


# ==========================================
# 3. UPDATE PARAMETER TYPE
# ==========================================

@router.patch("/parameter-types/{type_id}")
def update_parameter_type(
    type_id: int,
    data: ParameterTypeUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin)
):
    parameter_type = db.query(ParameterType).filter(
        ParameterType.id == type_id
    ).first()

    if not parameter_type:
        raise HTTPException(
            status_code=404,
            detail="Parameter type not found"
        )

    update_data = data.dict(exclude_unset=True)

    if "name" in update_data and update_data["name"] is not None:
        duplicate = db.query(ParameterType).filter(
            ParameterType.name == update_data["name"],
            ParameterType.id != type_id
        ).first()

        if duplicate:
            raise HTTPException(
                status_code=409,
                detail="Another parameter type already uses this name"
            )

    for field, value in update_data.items():
        setattr(parameter_type, field, value)

    try:
        db.commit()
        db.refresh(parameter_type)

    except Exception:
        db.rollback()
        raise HTTPException(
            status_code=500,
            detail="Unable to update parameter type"
        )

    return {
        "message": "Parameter type updated successfully",
        "parameter_type": {
            "id": parameter_type.id,
            "name": parameter_type.name,
            "control_type": parameter_type.control_type,
            "description": parameter_type.description,
            "configuration_schema": parameter_type.configuration_schema,
            "is_active": parameter_type.is_active
        }
    }


# ==========================================
# 4. DEACTIVATE PARAMETER TYPE
# ==========================================

@router.patch("/parameter-types/{type_id}/deactivate")
def deactivate_parameter_type(
    type_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin)
):
    parameter_type = db.query(ParameterType).filter(
        ParameterType.id == type_id
    ).first()

    if not parameter_type:
        raise HTTPException(
            status_code=404,
            detail="Parameter type not found"
        )

    parameter_type.is_active = False

    try:
        db.commit()
    except Exception:
        db.rollback()
        raise HTTPException(
            status_code=500,
            detail="Unable to deactivate parameter type"
        )

    return {
        "message": "Parameter type deactivated successfully",
        "id": parameter_type.id,
        "is_active": False
    }


# ==========================================
# 5. ACTIVATE PARAMETER TYPE
# ==========================================

@router.patch("/parameter-types/{type_id}/activate")
def activate_parameter_type(
    type_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin)
):
    parameter_type = db.query(ParameterType).filter(
        ParameterType.id == type_id
    ).first()

    if not parameter_type:
        raise HTTPException(
            status_code=404,
            detail="Parameter type not found"
        )

    parameter_type.is_active = True

    try:
        db.commit()
    except Exception:
        db.rollback()
        raise HTTPException(
            status_code=500,
            detail="Unable to activate parameter type"
        )

    return {
        "message": "Parameter type activated successfully",
        "id": parameter_type.id,
        "is_active": True
    }


# ==========================================
# 6. CAMERA MANAGEMENT (CREATE / STATUS)
# ==========================================

@router.post(
    "/cameras",
    status_code=status.HTTP_201_CREATED
)
def create_camera(
    data: CameraCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin)
):
    clean_name = data.camera_name.strip()
    if len(clean_name) < 2:
        raise HTTPException(
            status_code=422,
            detail="Camera name must be at least 2 characters"
        )

    duplicate = db.query(Camera).filter(
        func.lower(Camera.camera_name) == clean_name.lower()
    ).first()
    if duplicate:
        raise HTTPException(
            status_code=409,
            detail="Camera name already exists"
        )

    new_camera = Camera(
        camera_name=clean_name,
        ip_address=data.ip_address,
        stream_url=data.stream_url,
        is_active=data.is_active,
        is_online=data.is_online,
    )

    try:
        db.add(new_camera)
        db.commit()
        db.refresh(new_camera)
    except Exception:
        db.rollback()
        raise HTTPException(
            status_code=500,
            detail="Unable to create camera"
        )

    return {
        "message": f"Camera '{new_camera.camera_name}' created successfully",
        "camera": {
            "id": new_camera.id,
            "camera_name": new_camera.camera_name,
            "ip_address": new_camera.ip_address,
            "stream_url": new_camera.stream_url,
            "is_active": new_camera.is_active,
            "is_online": new_camera.is_online,
        }
    }


@router.patch("/cameras/{camera_id}")
def update_camera(
    camera_id: int,
    data: CameraUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    camera = db.query(Camera).filter(Camera.id == camera_id).first()
    if not camera:
        raise HTTPException(status_code=404, detail="Camera not found")

    update_data = data.model_dump(exclude_unset=True)
    if "camera_name" in update_data and update_data["camera_name"] is not None:
        clean_name = update_data["camera_name"].strip()
        if len(clean_name) < 2:
            raise HTTPException(status_code=422, detail="Camera name must be at least 2 characters")
        dup = db.query(Camera).filter(
            func.lower(Camera.camera_name) == clean_name.lower(),
            Camera.id != camera_id,
        ).first()
        if dup:
            raise HTTPException(status_code=409, detail="Camera name already exists")
        update_data["camera_name"] = clean_name

    for field, value in update_data.items():
        setattr(camera, field, value)

    try:
        db.commit()
        db.refresh(camera)
    except Exception:
        db.rollback()
        raise HTTPException(status_code=500, detail="Unable to update camera")

    return {
        "message": f"Camera '{camera.camera_name}' updated successfully",
        "camera": {
            "id": camera.id,
            "camera_name": camera.camera_name,
            "ip_address": camera.ip_address,
            "stream_url": camera.stream_url,
            "is_active": camera.is_active,
            "is_online": camera.is_online,
        },
    }


@router.patch("/cameras/{camera_id}/status")
def set_camera_online_status(
    camera_id: int,
    data: CameraStatusUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    camera = db.query(Camera).filter(Camera.id == camera_id).first()
    if not camera:
        raise HTTPException(status_code=404, detail="Camera not found")
    camera.is_online = data.is_online
    db.commit()
    event_bus.publish_event(
        "camera.status",
        {"camera_id": camera.id, "camera_name": camera.camera_name, "is_online": camera.is_online, "is_active": camera.is_active},
        roles=["admin", "super_admin", "user"],
    )
    return {
        "message": f"Camera '{camera.camera_name}' is now {'online' if data.is_online else 'offline'}",
        "id": camera.id,
        "is_online": camera.is_online,
    }


@router.patch("/cameras/{camera_id}/activate")
def activate_camera(
    camera_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin)
):
    camera = db.query(Camera).filter(Camera.id == camera_id).first()
    if not camera:
        raise HTTPException(status_code=404, detail="Camera not found")

    camera.is_active = True
    try:
        db.commit()
    except Exception:
        db.rollback()
        raise HTTPException(status_code=500, detail="Unable to activate camera")

    event_bus.publish_event(
        "camera.status",
        {"camera_id": camera.id, "camera_name": camera.camera_name, "is_online": getattr(camera, "is_online", True), "is_active": True},
        roles=["admin", "super_admin", "user"],
    )

    return {
        "message": f"Camera '{camera.camera_name}' activated successfully",
        "id": camera.id,
        "is_active": True
    }


@router.patch("/cameras/{camera_id}/deactivate")
def deactivate_camera(
    camera_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin)
):
    camera = db.query(Camera).filter(Camera.id == camera_id).first()
    if not camera:
        raise HTTPException(status_code=404, detail="Camera not found")

    camera.is_active = False
    try:
        db.commit()
    except Exception:
        db.rollback()
        raise HTTPException(status_code=500, detail="Unable to deactivate camera")

    event_bus.publish_event(
        "camera.status",
        {"camera_id": camera.id, "camera_name": camera.camera_name, "is_online": getattr(camera, "is_online", True), "is_active": False},
        roles=["admin", "super_admin", "user"],
    )

    return {
        "message": f"Camera '{camera.camera_name}' deactivated successfully",
        "id": camera.id,
        "is_active": False
    }


# ==========================================
# 7. MANAGED USER CRUD (SUPER ADMIN ONLY)
# ==========================================

def _user_payload(user: User) -> dict:
    return {
        "id": user.id,
        "username": user.username,
        "full_name": user.full_name,
        "phone_number": user.phone_number,
        "age": user.age,
        "role": user.role,
        "is_active": getattr(user, "is_active", True),
    }


@router.post("/users", status_code=status.HTTP_201_CREATED)
def create_managed_user(
    data: ManagedUserCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    clean_username = data.username.strip()
    if len(clean_username) < 3:
        raise HTTPException(status_code=422, detail="Username must be at least 3 characters")

    if db.query(User).filter(User.username == clean_username).first():
        raise HTTPException(status_code=409, detail="Username already exists")

    clean_phone = data.phone_number.strip()
    if db.query(User).filter(User.phone_number == clean_phone).first():
        raise HTTPException(status_code=409, detail="Phone number already registered")

    user = User(
        username=clean_username,
        password_hash=password_hash.hash(data.password),
        full_name=data.full_name.strip(),
        phone_number=clean_phone,
        age=data.age,
        role=data.role,
        is_active=True,
    )
    try:
        db.add(user)
        db.commit()
        db.refresh(user)
    except Exception:
        db.rollback()
        raise HTTPException(status_code=500, detail="Unable to create user")

    return {"message": f"User '{user.username}' created successfully", "user": _user_payload(user)}


@router.patch("/users/{user_id}")
def update_managed_user(
    user_id: int,
    data: ManagedUserUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    update_data = data.model_dump(exclude_unset=True)
    if "phone_number" in update_data and update_data["phone_number"] is not None:
        clean_phone = update_data["phone_number"].strip()
        dup_phone = db.query(User).filter(User.phone_number == clean_phone, User.id != user_id).first()
        if dup_phone:
            raise HTTPException(status_code=409, detail="Phone number already registered")
        user.phone_number = clean_phone
    if "full_name" in update_data and update_data["full_name"] is not None:
        user.full_name = update_data["full_name"].strip()
    if "age" in update_data and update_data["age"] is not None:
        user.age = update_data["age"]
    if "password" in update_data and update_data["password"]:
        user.password_hash = password_hash.hash(update_data["password"])

    try:
        db.commit()
        db.refresh(user)
    except Exception:
        db.rollback()
        raise HTTPException(status_code=500, detail="Unable to update user")

    return {"message": f"User '{user.username}' updated successfully", "user": _user_payload(user)}


@router.patch("/users/{user_id}/deactivate")
def deactivate_managed_user(
    user_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    if user_id == current_user.id:
        raise HTTPException(status_code=400, detail="Cannot deactivate your own account")
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    user.is_active = False
    now = datetime.now(timezone.utc)
    for tok in db.query(RefreshToken).filter(RefreshToken.user_id == user_id, RefreshToken.revoked_at.is_(None)).all():
        tok.revoked_at = now
    db.commit()
    return {"message": f"User '{user.username}' deactivated successfully", "id": user.id, "is_active": False}


@router.patch("/users/{user_id}/activate")
def activate_managed_user(
    user_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    user.is_active = True
    db.commit()
    return {"message": f"User '{user.username}' activated successfully", "id": user.id, "is_active": True}


# ==========================================
# 8. ADMIN CAMERA SCOPE ALLOCATION
# ==========================================

@router.get("/admins/{admin_id}/cameras")
def get_admin_camera_scope(
    admin_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    admin_user = db.query(User).filter(User.id == admin_id, User.role == "admin").first()
    if not admin_user:
        raise HTTPException(status_code=404, detail="Admin user not found")
    rows = db.query(AdminCameraAssignment).filter(AdminCameraAssignment.admin_id == admin_id).order_by(AdminCameraAssignment.camera_id).all()
    return {"admin_id": admin_id, "camera_ids": [r.camera_id for r in rows]}


@router.post("/admins/{admin_id}/cameras")
def set_admin_camera_scope(
    admin_id: int,
    data: AdminCameraAllocationRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    admin_user = db.query(User).filter(User.id == admin_id, User.role == "admin").first()
    if not admin_user:
        raise HTTPException(status_code=404, detail="Admin user not found")

    camera_ids = list(dict.fromkeys(data.camera_ids))
    if camera_ids:
        found = db.query(Camera.id).filter(Camera.id.in_(camera_ids)).all()
        if len(found) != len(camera_ids):
            raise HTTPException(status_code=404, detail="One or more cameras do not exist")

    db.query(AdminCameraAssignment).filter(AdminCameraAssignment.admin_id == admin_id).delete()
    for cid in camera_ids:
        db.add(AdminCameraAssignment(admin_id=admin_id, camera_id=cid))
    db.commit()
    return {"message": "Admin camera scope updated", "admin_id": admin_id, "camera_ids": camera_ids}
