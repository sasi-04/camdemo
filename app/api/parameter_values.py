
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.dependencies import get_db, get_current_user
from app.models.user import User
from app.models.camera import Camera
from app.models.camera_assignment import CameraAssignment
from app.models.camera_parameter import CameraParameter
from app.models.parameter_type import ParameterType
from app.models.camera_parameter_value import CameraParameterValue
from app.models.parameter_access_policy import ParameterAccessPolicy
from app.models.camera_parameter_permission import CameraParameterPermission
from app.models.configuration_log import ConfigurationLog
from app.schemas.super_admin import CameraParameterValueUpdate

router = APIRouter()


def check_camera_access(db, user, camera_id, parameter_id, action):
    if user.role == "super_admin":
        return

    policy = db.query(ParameterAccessPolicy).filter(
        ParameterAccessPolicy.parameter_id == parameter_id,
        ParameterAccessPolicy.role == user.role
    ).first()

    if not policy:
        raise HTTPException(403, "No role policy configured")

    if action == "view" and not policy.can_view:
        raise HTTPException(403, "Role cannot view this parameter")

    if action == "edit" and not (policy.can_view and policy.can_edit):
        raise HTTPException(403, "Role cannot edit this parameter")

    if user.role == "user":
        assignment = db.query(CameraAssignment).filter(
            CameraAssignment.user_id == user.id,
            CameraAssignment.camera_id == camera_id,
            CameraAssignment.status == "allocated"
        ).first()

        if not assignment:
            raise HTTPException(403, "Camera is not assigned or is blocked")

        permission = db.query(CameraParameterPermission).filter(
            CameraParameterPermission.user_id == user.id,
            CameraParameterPermission.camera_id == camera_id,
            CameraParameterPermission.parameter_id == parameter_id
        ).first()

        if not permission:
            raise HTTPException(403, "No camera-specific permission")

        if action == "view" and permission.access_level not in ("view", "edit"):
            raise HTTPException(403, "Parameter is not viewable")

        if action == "edit" and permission.access_level != "edit":
            raise HTTPException(403, "Parameter is not editable")

    elif user.role != "admin":
        raise HTTPException(403, "Unsupported role")


def get_camera_and_parameter(db, camera_id, parameter_id):
    camera = db.query(Camera).filter(
        Camera.id == camera_id,
        Camera.is_active == True
    ).first()

    if not camera:
        raise HTTPException(404, "Active camera not found")

    parameter = db.query(CameraParameter).filter(
        CameraParameter.id == parameter_id,
        CameraParameter.is_active == True
    ).first()

    if not parameter:
        raise HTTPException(404, "Active parameter not found")

    parameter_type = db.query(ParameterType).filter(
        ParameterType.id == parameter.parameter_type_id,
        ParameterType.is_active == True
    ).first()

    if not parameter_type:
        raise HTTPException(400, "Parameter type is inactive or missing")

    return camera, parameter, parameter_type


def validate_value(value, parameter, parameter_type):
    schema = parameter_type.configuration_schema or {}
    rules = parameter.validation_rules or {}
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

        max_length = schema.get("max_length")
        if max_length is not None and len(value) > max_length:
            raise HTTPException(422, "Text exceeds maximum length")

    else:
        raise HTTPException(422, "Unsupported parameter data type")

    minimum = rules.get("minimum", schema.get("minimum"))
    maximum = rules.get("maximum", schema.get("maximum"))

    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if minimum is not None and value < minimum:
            raise HTTPException(422, "Value is below minimum")

        if maximum is not None and value > maximum:
            raise HTTPException(422, "Value exceeds maximum")

    allowed_values = parameter.options or schema.get("allowed_values")

    if allowed_values and value not in allowed_values:
        raise HTTPException(422, "Value is not allowed")


@router.get("/cameras/{camera_id}/parameters")
def get_camera_parameters(
    camera_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    camera = db.query(Camera).filter(
        Camera.id == camera_id,
        Camera.is_active == True
    ).first()

    if not camera:
        raise HTTPException(404, "Active camera not found")

    parameters = db.query(CameraParameter).filter(
        CameraParameter.is_active == True
    ).all()

    result = []

    for parameter in parameters:
        parameter_type = db.query(ParameterType).filter(
            ParameterType.id == parameter.parameter_type_id,
            ParameterType.is_active == True
        ).first()

        if not parameter_type:
            continue

        try:
            check_camera_access(
                db, current_user, camera_id, parameter.id, "view"
            )
        except HTTPException:
            continue

        stored_value = db.query(CameraParameterValue).filter(
            CameraParameterValue.camera_id == camera_id,
            CameraParameterValue.parameter_id == parameter.id
        ).first()

        result.append({
            "parameter_id": parameter.id,
            "name": parameter.name,
            "key": parameter.key,
            "value": (
                stored_value.value
                if stored_value
                else parameter.default_value
            ),
            "updated_at": (
                stored_value.updated_at
                if stored_value
                else None
            )
        })

    return {
        "camera_id": camera_id,
        "total": len(result),
        "parameters": result
    }


@router.put("/cameras/{camera_id}/parameters/{parameter_id}")
def update_camera_parameter(
    camera_id: int,
    parameter_id: int,
    data: CameraParameterValueUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    camera, parameter, parameter_type = get_camera_and_parameter(
        db, camera_id, parameter_id
    )

    check_camera_access(
        db, current_user, camera_id, parameter_id, "edit"
    )

    validate_value(data.value, parameter, parameter_type)

    stored_value = db.query(CameraParameterValue).filter(
        CameraParameterValue.camera_id == camera_id,
        CameraParameterValue.parameter_id == parameter_id
    ).first()

    old_value = (
        stored_value.value
        if stored_value
        else parameter.default_value
    )

    if stored_value:
        stored_value.value = data.value
        stored_value.updated_by = current_user.id
    else:
        stored_value = CameraParameterValue(
            camera_id=camera_id,
            parameter_id=parameter_id,
            value=data.value,
            updated_by=current_user.id
        )
        db.add(stored_value)

    audit = ConfigurationLog(
        camera_id=camera_id,
        parameter_id=parameter_id,
        changed_by=current_user.id,
        old_value=old_value,
        new_value=data.value
    )

    try:
        db.add(audit)
        db.commit()
        db.refresh(stored_value)
    except Exception:
        db.rollback()
        raise HTTPException(
            500,
            "Unable to save camera parameter value"
        )

    return {
        "message": "Camera parameter value updated successfully",
        "camera_id": camera_id,
        "parameter_id": parameter_id,
        "old_value": old_value,
        "new_value": stored_value.value
    }
