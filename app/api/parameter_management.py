from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.dependencies import get_db, get_current_admin, get_current_super_admin
from app.models.user import User
from app.models.parameter_type import ParameterType
from app.models.camera_parameter import CameraParameter
from app.schemas.super_admin import (
    CameraParameterCreate,
    CameraParameterUpdate,
)
from app.services.fleet_service import get_parameter_impact
from app.services.parameter_service import (
    create_parameter_definition,
    delete_parameter_definition,
    parameter_response,
    set_parameter_active_state,
    update_parameter_definition,
    validate_parameter_value,
)

router = APIRouter()

# Re-exported for compatibility with existing callers (e.g. app.api.parameter_allocation).
__all__ = ["router", "validate_parameter_value", "parameter_response"]


# CREATE PARAMETER DEFINITION (Super Admin only)

@router.post("/parameters", status_code=status.HTTP_201_CREATED)
def create_parameter(
    data: CameraParameterCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    parameter, parameter_type = create_parameter_definition(
        db,
        name=data.name,
        key=data.key,
        description=data.description,
        parameter_type_id=data.parameter_type_id,
        default_value=data.default_value,
        validation_rules=data.validation_rules,
        options=data.options,
        created_by=current_user.id,
    )
    return {
        "message": "Camera parameter created successfully",
        "parameter": parameter_response(parameter, parameter_type),
    }


# LIST ALL PARAMETERS (Read-only for Admin, full for Super Admin)

@router.get("/parameters")
def list_parameters(
    page: Optional[int] = Query(default=None, ge=1),
    limit: Optional[int] = Query(default=None, ge=1, le=200),
    search: Optional[str] = Query(default=None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    query = (
        db.query(CameraParameter, ParameterType)
        .join(ParameterType, ParameterType.id == CameraParameter.parameter_type_id)
    )
    if search:
        term = f"%{search.strip().lower()}%"
        query = query.filter(
            func.lower(CameraParameter.name).like(term) | func.lower(CameraParameter.key).like(term)
        )

    total = query.count()
    query = query.order_by(CameraParameter.id.asc())
    if page is not None or limit is not None:
        eff_page = page or 1
        eff_limit = limit or 20
        query = query.offset((eff_page - 1) * eff_limit).limit(eff_limit)

    rows = query.all()

    return {
        "total": total,
        "page": page or 1,
        "limit": limit or total,
        "parameters": [
            parameter_response(item, param_type) for item, param_type in rows
        ],
    }


# GET ONE PARAMETER (Read-only for Admin, full for Super Admin)

@router.get("/parameters/{parameter_id}")
def get_parameter(
    parameter_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    row = (
        db.query(CameraParameter, ParameterType)
        .join(ParameterType, ParameterType.id == CameraParameter.parameter_type_id)
        .filter(CameraParameter.id == parameter_id)
        .first()
    )

    if not row:
        raise HTTPException(404, "Parameter not found")

    parameter, parameter_type = row
    return parameter_response(parameter, parameter_type)


# PARAMETER DELETION IMPACT PREVIEW (Super Admin only)

@router.get("/parameters/{parameter_id}/impact")
def preview_parameter_impact(
    parameter_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    return get_parameter_impact(db, parameter_id)


# UPDATE PARAMETER (Super Admin only)

@router.patch("/parameters/{parameter_id}")
def update_parameter(
    parameter_id: int,
    data: CameraParameterUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    updates = data.model_dump(exclude_unset=True)
    parameter, parameter_type = update_parameter_definition(
        db,
        parameter_id,
        updates,
        actor_user_id=current_user.id,
    )
    return {
        "message": "Camera parameter updated successfully",
        "parameter": parameter_response(parameter, parameter_type),
    }


# DEACTIVATE PARAMETER (Super Admin only)

@router.patch("/parameters/{parameter_id}/deactivate")
def deactivate_parameter(
    parameter_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    parameter = set_parameter_active_state(
        db,
        parameter_id,
        is_active=False,
        actor_user_id=current_user.id,
    )
    return {
        "message": "Parameter deactivated successfully",
        "id": parameter.id,
        "is_active": False,
    }


# ACTIVATE PARAMETER (Super Admin only)

@router.patch("/parameters/{parameter_id}/activate")
def activate_parameter(
    parameter_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    parameter = set_parameter_active_state(
        db,
        parameter_id,
        is_active=True,
        actor_user_id=current_user.id,
    )
    return {
        "message": "Parameter activated successfully",
        "id": parameter.id,
        "is_active": True,
    }


# DELETE PARAMETER (Super Admin only)

@router.delete("/parameters/{parameter_id}")
def delete_parameter(
    parameter_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    deleted_name = delete_parameter_definition(
        db,
        parameter_id,
        actor_user_id=current_user.id,
    )
    return {
        "message": f"Parameter '{deleted_name}' deleted successfully",
        "id": parameter_id,
    }
