
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.dependencies import get_db, get_current_super_admin
from app.models.user import User
from app.models.parameter_type import ParameterType
from app.models.camera_parameter import CameraParameter
from app.schemas.super_admin import (
    CameraParameterCreate,
    CameraParameterUpdate,
)

router = APIRouter()


def validate_parameter_value(value, parameter_type, rules=None, options=None):
    schema = parameter_type.configuration_schema or {}
    rules = rules or {}

    data_type = schema.get("data_type")

    if data_type == "boolean":
        if not isinstance(value, bool):
            raise HTTPException(422, "Value must be true or false")

    elif data_type == "integer":
        if isinstance(value, bool) or not isinstance(value, int):
            raise HTTPException(422, "Value must be an integer")

    elif data_type == "number":
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise HTTPException(422, "Value must be numeric")

    elif data_type == "string":
        if not isinstance(value, str):
            raise HTTPException(422, "Value must be text")

        max_length = rules.get("max_length", schema.get("max_length"))
        if max_length is not None and len(value) > int(max_length):
            raise HTTPException(422, "Text exceeds maximum length")

    minimum = rules.get("min", rules.get("minimum", schema.get("minimum")))
    maximum = rules.get("max", rules.get("maximum", schema.get("maximum")))

    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if minimum is not None and value < minimum:
            raise HTTPException(422, "Value is below the minimum")

        if maximum is not None and value > maximum:
            raise HTTPException(422, "Value exceeds the maximum")

    allowed_values = options or rules.get("allowed_values") or schema.get("allowed_values")

    if allowed_values and value not in allowed_values:
        raise HTTPException(422, "Value is not in the allowed options")


def parameter_response(item, parameter_type=None):
    data = {
        "id": item.id,
        "name": item.name,
        "key": item.key,
        "description": item.description,
        "parameter_type_id": item.parameter_type_id,
        "default_value": item.default_value,
        "validation_rules": item.validation_rules,
        "options": item.options,
        "is_active": item.is_active,
        "created_at": item.created_at,
        "updated_at": item.updated_at,
    }
    if parameter_type is not None:
        data["type_name"] = parameter_type.name
        data["control_type"] = parameter_type.control_type
        data["configuration_schema"] = parameter_type.configuration_schema
    return data


# CREATE PARAMETER DEFINITION

@router.post("/parameters", status_code=status.HTTP_201_CREATED)
def create_parameter(
    data: CameraParameterCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    duplicate = db.query(CameraParameter).filter(
        CameraParameter.key == data.key
    ).first()

    if duplicate:
        raise HTTPException(409, "Parameter key already exists")

    parameter_type = db.query(ParameterType).filter(
        ParameterType.id == data.parameter_type_id,
        ParameterType.is_active == True,
    ).first()

    if not parameter_type:
        raise HTTPException(404, "Active parameter type not found")

    validate_parameter_value(
        data.default_value,
        parameter_type,
        data.validation_rules,
        data.options,
    )

    parameter = CameraParameter(
        name=data.name,
        key=data.key,
        description=data.description,
        parameter_type_id=data.parameter_type_id,
        default_value=data.default_value,
        validation_rules=data.validation_rules,
        options=data.options,
        is_active=True,
        created_by=current_user.id,
    )

    try:
        db.add(parameter)
        db.commit()
        db.refresh(parameter)
    except Exception:
        db.rollback()
        raise HTTPException(500, "Unable to create parameter")

    return {
        "message": "Camera parameter created successfully",
        "parameter": parameter_response(parameter, parameter_type),
    }


# LIST ALL PARAMETERS

@router.get("/parameters")
def list_parameters(
    page: Optional[int] = Query(default=None, ge=1),
    limit: Optional[int] = Query(default=None, ge=1, le=200),
    search: Optional[str] = Query(default=None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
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


# GET ONE PARAMETER

@router.get("/parameters/{parameter_id}")
def get_parameter(
    parameter_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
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


# UPDATE PARAMETER

@router.patch("/parameters/{parameter_id}")
def update_parameter(
    parameter_id: int,
    data: CameraParameterUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    parameter = db.query(CameraParameter).filter(
        CameraParameter.id == parameter_id
    ).first()

    if not parameter:
        raise HTTPException(404, "Parameter not found")

    updates = data.dict(exclude_unset=True)

    if not updates:
        raise HTTPException(400, "No update fields provided")

    if "parameter_type_id" in updates:
        parameter_type_id = updates["parameter_type_id"]
    else:
        parameter_type_id = parameter.parameter_type_id

    parameter_type = db.query(ParameterType).filter(
        ParameterType.id == parameter_type_id,
        ParameterType.is_active == True,
    ).first()

    if not parameter_type:
        raise HTTPException(404, "Active parameter type not found")

    new_value = updates.get(
        "default_value",
        parameter.default_value,
    )

    new_rules = updates.get(
        "validation_rules",
        parameter.validation_rules,
    )

    new_options = updates.get(
        "options",
        parameter.options,
    )

    validate_parameter_value(
        new_value,
        parameter_type,
        new_rules,
        new_options,
    )

    for field, value in updates.items():
        setattr(parameter, field, value)

    try:
        db.commit()
        db.refresh(parameter)
    except Exception:
        db.rollback()
        raise HTTPException(500, "Unable to update parameter")

    return {
        "message": "Camera parameter updated successfully",
        "parameter": parameter_response(parameter, parameter_type),
    }


# DEACTIVATE PARAMETER

@router.patch("/parameters/{parameter_id}/deactivate")
def deactivate_parameter(
    parameter_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    parameter = db.query(CameraParameter).filter(
        CameraParameter.id == parameter_id
    ).first()

    if not parameter:
        raise HTTPException(404, "Parameter not found")

    parameter.is_active = False

    try:
        db.commit()
    except Exception:
        db.rollback()
        raise HTTPException(500, "Unable to deactivate parameter")

    return {
        "message": "Parameter deactivated successfully",
        "id": parameter.id,
        "is_active": False,
    }


# ACTIVATE PARAMETER

@router.patch("/parameters/{parameter_id}/activate")
def activate_parameter(
    parameter_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    parameter = db.query(CameraParameter).filter(
        CameraParameter.id == parameter_id
    ).first()

    if not parameter:
        raise HTTPException(404, "Parameter not found")

    parameter_type = db.query(ParameterType).filter(
        ParameterType.id == parameter.parameter_type_id,
        ParameterType.is_active == True,
    ).first()

    if not parameter_type:
        raise HTTPException(
            400,
            "Cannot activate parameter because its parameter type is inactive",
        )

    validate_parameter_value(
        parameter.default_value,
        parameter_type,
        parameter.validation_rules,
        parameter.options,
    )

    parameter.is_active = True

    try:
        db.commit()
    except Exception:
        db.rollback()
        raise HTTPException(500, "Unable to activate parameter")

    return {
        "message": "Parameter activated successfully",
        "id": parameter.id,
        "is_active": True,
    }


# DELETE PARAMETER

@router.delete("/parameters/{parameter_id}")
def delete_parameter(
    parameter_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    parameter = db.query(CameraParameter).filter(
        CameraParameter.id == parameter_id
    ).first()

    if not parameter:
        raise HTTPException(404, "Parameter not found")

    deleted_name = parameter.name

    try:
        db.delete(parameter)
        db.commit()
    except Exception:
        db.rollback()
        raise HTTPException(500, "Unable to delete parameter")

    return {
        "message": f"Parameter '{deleted_name}' deleted successfully",
        "id": parameter_id,
    }
