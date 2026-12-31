"""Shared global camera parameter definition validation, serialization, and CRUD helpers."""

from __future__ import annotations

from typing import Any, Optional

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.models.camera_parameter import CameraParameter
from app.models.parameter_type import ParameterType
from app.services.audit_service import record_assignment_audit


def validate_parameter_value(value: Any, parameter_type: ParameterType, rules=None, options=None) -> None:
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


def parameter_response(item: CameraParameter, parameter_type: Optional[ParameterType] = None) -> dict[str, Any]:
    data: dict[str, Any] = {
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


def _require_active_type(db: Session, type_id: int) -> ParameterType:
    parameter_type = (
        db.query(ParameterType)
        .filter(ParameterType.id == type_id, ParameterType.is_active.is_(True))
        .first()
    )
    if not parameter_type:
        raise HTTPException(404, "Active parameter type not found")
    return parameter_type


def create_parameter_definition(
    db: Session,
    *,
    name: str,
    key: str,
    description: Optional[str],
    parameter_type_id: int,
    default_value: Any,
    validation_rules: dict[str, Any],
    options: list[Any],
    created_by: Optional[int],
) -> tuple[CameraParameter, ParameterType]:
    duplicate = db.query(CameraParameter.id).filter(CameraParameter.key == key).first()
    if duplicate:
        raise HTTPException(409, "Parameter key already exists")
    parameter_type = _require_active_type(db, parameter_type_id)
    validate_parameter_value(default_value, parameter_type, validation_rules, options)

    parameter = CameraParameter(
        name=name,
        key=key,
        description=description,
        parameter_type_id=parameter_type_id,
        default_value=default_value,
        validation_rules=validation_rules,
        options=options,
        is_active=True,
        created_by=created_by,
    )
    try:
        db.add(parameter)
        db.flush()
        record_assignment_audit(
            db,
            actor_user_id=created_by,
            action="parameter_created",
            details={
                "resource_type": "camera_parameter",
                "resource_id": parameter.id,
                "key": parameter.key,
                "new_value": {"name": parameter.name, "key": parameter.key, "default_value": parameter.default_value},
            },
        )
        db.commit()
        db.refresh(parameter)
    except Exception:
        db.rollback()
        raise HTTPException(500, "Unable to create parameter")
    from app.services import event_bus

    event_bus.publish_event(
        "parameter.definition_updated",
        {"parameter_id": parameter.id, "key": parameter.key, "action": "created"},
        roles=["super_admin", "admin"],
    )
    return parameter, parameter_type


def update_parameter_definition(
    db: Session,
    parameter_id: int,
    updates: dict[str, Any],
    *,
    actor_user_id: Optional[int] = None,
) -> tuple[CameraParameter, ParameterType]:
    if not updates:
        raise HTTPException(400, "No update fields provided")
    parameter = db.query(CameraParameter).filter(CameraParameter.id == parameter_id).first()
    if not parameter:
        raise HTTPException(404, "Parameter not found")

    target_type_id = (
        updates["parameter_type_id"]
        if "parameter_type_id" in updates and updates["parameter_type_id"] is not None
        else parameter.parameter_type_id
    )
    parameter_type = _require_active_type(db, target_type_id)
    new_value = updates.get("default_value", parameter.default_value)
    new_rules = updates.get("validation_rules", parameter.validation_rules)
    new_options = updates.get("options", parameter.options)
    validate_parameter_value(new_value, parameter_type, new_rules, new_options)

    prev = {k: getattr(parameter, k) for k in updates.keys() if hasattr(parameter, k)}
    for field, value in updates.items():
        if hasattr(parameter, field):
            setattr(parameter, field, value)
    try:
        record_assignment_audit(
            db,
            actor_user_id=actor_user_id,
            action="parameter_updated",
            details={
                "resource_type": "camera_parameter",
                "resource_id": parameter.id,
                "key": parameter.key,
                "previous_value": prev,
                "new_value": updates,
            },
        )
        db.commit()
        db.refresh(parameter)
    except Exception:
        db.rollback()
        raise HTTPException(500, "Unable to update parameter")
    from app.services import event_bus

    event_bus.publish_event(
        "parameter.definition_updated",
        {"parameter_id": parameter.id, "key": parameter.key, "action": "updated"},
        roles=["super_admin", "admin"],
    )
    return parameter, parameter_type


def set_parameter_active_state(
    db: Session,
    parameter_id: int,
    *,
    is_active: bool,
    actor_user_id: Optional[int] = None,
) -> CameraParameter:
    parameter = db.query(CameraParameter).filter(CameraParameter.id == parameter_id).first()
    if not parameter:
        raise HTTPException(404, "Parameter not found")
    if is_active:
        parameter_type = (
            db.query(ParameterType)
            .filter(ParameterType.id == parameter.parameter_type_id, ParameterType.is_active.is_(True))
            .first()
        )
        if not parameter_type:
            raise HTTPException(400, "Cannot activate parameter because its parameter type is inactive")
        validate_parameter_value(
            parameter.default_value,
            parameter_type,
            parameter.validation_rules,
            parameter.options,
        )
    parameter.is_active = bool(is_active)
    try:
        record_assignment_audit(
            db,
            actor_user_id=actor_user_id,
            action="parameter_activated" if parameter.is_active else "parameter_deactivated",
            details={
                "resource_type": "camera_parameter",
                "resource_id": parameter.id,
                "key": parameter.key,
                "new_value": {"is_active": parameter.is_active},
            },
        )
        db.commit()
        db.refresh(parameter)
    except Exception:
        db.rollback()
        raise HTTPException(500, "Unable to update parameter status")
    from app.services import event_bus

    event_bus.publish_event(
        "parameter.definition_updated",
        {"parameter_id": parameter.id, "key": parameter.key, "is_active": parameter.is_active, "action": "status_changed"},
        roles=["super_admin", "admin"],
    )
    return parameter


def delete_parameter_definition(
    db: Session,
    parameter_id: int,
    *,
    actor_user_id: Optional[int] = None,
) -> str:
    parameter = db.query(CameraParameter).filter(CameraParameter.id == parameter_id).first()
    if not parameter:
        raise HTTPException(404, "Parameter not found")
    deleted_name = parameter.name
    deleted_key = parameter.key
    try:
        record_assignment_audit(
            db,
            actor_user_id=actor_user_id,
            action="parameter_deleted",
            details={
                "resource_type": "camera_parameter",
                "resource_id": parameter_id,
                "key": deleted_key,
                "previous_value": {"name": deleted_name, "key": deleted_key},
            },
        )
        db.delete(parameter)
        db.commit()
    except Exception:
        db.rollback()
        raise HTTPException(500, "Unable to delete parameter")
    from app.services import event_bus

    event_bus.publish_event(
        "parameter.definition_updated",
        {"parameter_id": parameter_id, "key": deleted_key, "action": "deleted"},
        roles=["super_admin", "admin"],
    )
    return deleted_name
