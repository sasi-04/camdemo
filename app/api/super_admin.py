
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.dependencies import get_db, get_current_super_admin
from app.models.camera import Camera
from app.models.user import User
from app.models.parameter_type import ParameterType
from app.schemas.super_admin import (
    CameraCreate,
    ParameterTypeCreate,
    ParameterTypeUpdate,
)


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
        is_active=data.is_active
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
            "is_active": new_camera.is_active
        }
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

    return {
        "message": f"Camera '{camera.camera_name}' deactivated successfully",
        "id": camera.id,
        "is_active": False
    }
