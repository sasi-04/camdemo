from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.dependencies import get_current_admin, get_current_user, get_db

router = APIRouter(tags=["Camera Parameter Allocation"])


class CameraParameterAssignmentUpdate(BaseModel):
    parameter_ids: list[int] = Field(default_factory=list)


class AssignedParameterValueUpdate(BaseModel):
    value: Any


def ensure_assignment_table(db: Session) -> None:
    """Create the additive camera-parameter assignment table when first used.

    This is intentionally additive: it does not alter or delete any existing table,
    camera parameter definition, parameter value, assignment, or log.
    """
    db.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS camera_parameter_assignments (
                id BIGSERIAL PRIMARY KEY,
                camera_id INTEGER NOT NULL REFERENCES cameras(id) ON DELETE CASCADE,
                parameter_id INTEGER NOT NULL REFERENCES camera_parameters(id) ON DELETE CASCADE,
                assigned_by INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
                assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                CONSTRAINT uq_camera_parameter_assignment UNIQUE (camera_id, parameter_id)
            )
            """
        )
    )
    db.commit()


def _row_dict(row: Any) -> dict[str, Any]:
    return dict(row._mapping)


def _check_camera(db: Session, camera_id: int) -> dict[str, Any]:
    camera = db.execute(
        text("SELECT id, camera_name, is_active FROM cameras WHERE id = :camera_id"),
        {"camera_id": camera_id},
    ).mappings().first()
    if not camera:
        raise HTTPException(status_code=404, detail="Camera not found")
    if not camera["is_active"]:
        raise HTTPException(status_code=403, detail="Camera is inactive")
    return dict(camera)


def _role_policy(db: Session, parameter_id: int, role: str) -> dict[str, Any] | None:
    row = db.execute(
        text(
            """
            SELECT can_view, can_edit
            FROM parameter_access_policies
            WHERE parameter_id = :parameter_id AND role = :role
            """
        ),
        {"parameter_id": parameter_id, "role": role},
    ).mappings().first()
    return dict(row) if row else None


def _check_configuration_access(
    db: Session,
    current_user: Any,
    camera_id: int,
    parameter_id: int,
    editing: bool,
) -> None:
    role = getattr(current_user, "role", "")
    user_id = getattr(current_user, "id", None)

    if role == "super_admin":
        return

    # Normal users are governed by their camera allocation and their own
    # per-camera/per-parameter permission. They do not use role-level policies.
    if role == "user":
        assignment = db.execute(
            text(
                """
                SELECT 1 FROM camera_assignments
                WHERE user_id = :user_id
                  AND camera_id = :camera_id
                  AND status = 'allocated'
                LIMIT 1
                """
            ),
            {"user_id": user_id, "camera_id": camera_id},
        ).first()
        if not assignment:
            raise HTTPException(status_code=403, detail="Camera is not allocated to this user")

        permission = db.execute(
            text(
                """
                SELECT access_level FROM camera_parameter_permissions
                WHERE user_id = :user_id
                  AND camera_id = :camera_id
                  AND parameter_id = :parameter_id
                """
            ),
            {
                "user_id": user_id,
                "camera_id": camera_id,
                "parameter_id": parameter_id,
            },
        ).mappings().first()
        if not permission or permission["access_level"] == "none":
            raise HTTPException(status_code=403, detail="No individual permission for this parameter")
        # Individual permissions for normal users are view-only. Editing is
        # reserved for Admin users when the Admin role policy permits it.
        if editing:
            raise HTTPException(status_code=403, detail="Normal users have view-only access to camera parameters")
        return

    # The Admin role is the only role governed by role access policies.
    if role != "admin":
        raise HTTPException(status_code=403, detail="Your account role cannot access camera parameters")

    policy = _role_policy(db, parameter_id, "admin")
    if not policy:
        raise HTTPException(status_code=403, detail="No Admin role policy exists for this parameter")

    if not policy["can_view"]:
        raise HTTPException(status_code=403, detail="Admin role cannot view this parameter")

    if editing and not policy["can_edit"]:
        raise HTTPException(status_code=403, detail="Admin role cannot edit this parameter")


def _validate_parameter_value(value: Any, parameter: dict[str, Any]) -> None:
    parameter_type = parameter.get("configuration_schema") or {}
    rules = parameter.get("validation_rules") or {}
    options = parameter.get("options") or []
    data_type = parameter_type.get("data_type")

    minimum = rules.get("min", rules.get("minimum", parameter_type.get("minimum")))
    maximum = rules.get("max", rules.get("maximum", parameter_type.get("maximum")))
    allowed_values = rules.get("allowed_values", parameter_type.get("allowed_values", options))

    if data_type == "boolean":
        if not isinstance(value, bool):
            raise HTTPException(status_code=422, detail="Value must be true or false")
    elif data_type == "integer":
        if isinstance(value, bool) or not isinstance(value, int):
            raise HTTPException(status_code=422, detail="Value must be an integer")
    elif data_type == "number":
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise HTTPException(status_code=422, detail="Value must be a number")
    elif data_type == "string":
        if not isinstance(value, str):
            raise HTTPException(status_code=422, detail="Value must be text")
        max_length = rules.get("max_length", parameter_type.get("max_length"))
        if max_length is not None and len(value) > int(max_length):
            raise HTTPException(status_code=422, detail=f"Text exceeds {max_length} characters")
    else:
        raise HTTPException(status_code=422, detail="Unsupported parameter data type")

    if minimum is not None and value < minimum:
        raise HTTPException(status_code=422, detail=f"Value is below the minimum ({minimum})")
    if maximum is not None and value > maximum:
        raise HTTPException(status_code=422, detail=f"Value exceeds the maximum ({maximum})")
    if allowed_values and value not in allowed_values:
        raise HTTPException(status_code=422, detail="Value is not in the allowed values")


@router.get("/admin/parameter-catalog")
def get_admin_parameter_catalog(
    db: Session = Depends(get_db),
    current_user: Any = Depends(get_current_admin),
):
    rows = db.execute(
        text(
            """
            SELECT p.id, p.name, p.key, p.description, p.parameter_type_id,
                   p.default_value, p.validation_rules, p.options, p.is_active,
                   t.name AS type_name, t.control_type,
                   t.configuration_schema
            FROM camera_parameters p
            JOIN parameter_types t ON t.id = p.parameter_type_id
            WHERE p.is_active = TRUE AND t.is_active = TRUE
            ORDER BY p.id
            """
        )
    ).mappings().all()
    return {"total": len(rows), "parameters": [dict(row) for row in rows]}


@router.get("/admin/cameras/{camera_id}/parameter-assignments")
def get_camera_parameter_assignments(
    camera_id: int,
    db: Session = Depends(get_db),
    current_user: Any = Depends(get_current_admin),
):
    ensure_assignment_table(db)
    camera = _check_camera(db, camera_id)
    rows = db.execute(
        text(
            """
            SELECT p.id AS parameter_id, p.name, p.key, p.description,
                   p.parameter_type_id, p.default_value, p.validation_rules,
                   p.options, t.name AS type_name, t.control_type,
                   t.configuration_schema, a.assigned_at
            FROM camera_parameter_assignments a
            JOIN camera_parameters p ON p.id = a.parameter_id
            JOIN parameter_types t ON t.id = p.parameter_type_id
            WHERE a.camera_id = :camera_id
              AND p.is_active = TRUE AND t.is_active = TRUE
            ORDER BY p.id
            """
        ),
        {"camera_id": camera_id},
    ).mappings().all()
    return {
        "camera": camera,
        "total": len(rows),
        "parameter_ids": [row["parameter_id"] for row in rows],
        "parameters": [dict(row) for row in rows],
    }


@router.put("/admin/cameras/{camera_id}/parameter-assignments")
def update_camera_parameter_assignments(
    camera_id: int,
    payload: CameraParameterAssignmentUpdate,
    db: Session = Depends(get_db),
    current_user: Any = Depends(get_current_admin),
):
    ensure_assignment_table(db)
    _check_camera(db, camera_id)

    parameter_ids = sorted(set(payload.parameter_ids))
    if any(parameter_id <= 0 for parameter_id in parameter_ids):
        raise HTTPException(status_code=422, detail="Parameter IDs must be positive integers")

    if parameter_ids:
        found = db.execute(
            text(
                """
                SELECT id FROM camera_parameters
                WHERE id = ANY(:parameter_ids) AND is_active = TRUE
                """
            ),
            {"parameter_ids": parameter_ids},
        ).scalars().all()
        if set(found) != set(parameter_ids):
            raise HTTPException(status_code=422, detail="One or more parameters do not exist or are inactive")

    db.execute(
        text("DELETE FROM camera_parameter_assignments WHERE camera_id = :camera_id"),
        {"camera_id": camera_id},
    )
    for parameter_id in parameter_ids:
        db.execute(
            text(
                """
                INSERT INTO camera_parameter_assignments
                    (camera_id, parameter_id, assigned_by)
                VALUES (:camera_id, :parameter_id, :assigned_by)
                ON CONFLICT (camera_id, parameter_id) DO NOTHING
                """
            ),
            {
                "camera_id": camera_id,
                "parameter_id": parameter_id,
                "assigned_by": getattr(current_user, "id", None),
            },
        )

    db.commit()
    return {
        "message": "Camera parameter assignments saved successfully",
        "camera_id": camera_id,
        "total": len(parameter_ids),
        "parameter_ids": parameter_ids,
    }


@router.get("/configuration/cameras/{camera_id}/parameters")
@router.get("/configuration/cameras/{camera_id}/assigned-parameters")
def get_assigned_camera_parameters(
    camera_id: int,
    db: Session = Depends(get_db),
    current_user: Any = Depends(get_current_user),
):
    ensure_assignment_table(db)
    _check_camera(db, camera_id)

    rows = db.execute(
        text(
            """
            SELECT p.id AS parameter_id, p.name, p.key, p.description,
                   p.parameter_type_id, p.default_value, p.validation_rules,
                   p.options, t.name AS type_name, t.control_type,
                   t.configuration_schema,
                   v.value AS stored_value, v.updated_at
            FROM camera_parameter_assignments a
            JOIN camera_parameters p ON p.id = a.parameter_id
            JOIN parameter_types t ON t.id = p.parameter_type_id
            LEFT JOIN camera_parameter_values v
              ON v.camera_id = a.camera_id AND v.parameter_id = p.id
            WHERE a.camera_id = :camera_id
              AND p.is_active = TRUE AND t.is_active = TRUE
            ORDER BY p.id
            """
        ),
        {"camera_id": camera_id},
    ).mappings().all()

    result = []
    for row in rows:
        parameter = dict(row)
        _check_configuration_access(
            db, current_user, camera_id, parameter["parameter_id"], editing=False
        ) if getattr(current_user, "role", "") == "super_admin" else None

        # Unauthorized parameters are hidden, rather than failing the entire list.
        try:
            if getattr(current_user, "role", "") != "super_admin":
                _check_configuration_access(
                    db, current_user, camera_id, parameter["parameter_id"], editing=False
                )
        except HTTPException as exc:
            if exc.status_code in (403, 404):
                continue
            raise

        value = parameter.pop("stored_value")
        if value is None:
            value = parameter.get("default_value")
        parameter["value"] = value
        parameter["data_type"] = (parameter.get("configuration_schema") or {}).get("data_type")
        result.append(parameter)

    return {"camera_id": camera_id, "total": len(result), "parameters": result}


@router.put("/configuration/cameras/{camera_id}/parameters/{parameter_id}")
@router.put("/configuration/cameras/{camera_id}/assigned-parameters/{parameter_id}")
def update_assigned_camera_parameter(
    camera_id: int,
    parameter_id: int,
    payload: AssignedParameterValueUpdate,
    db: Session = Depends(get_db),
    current_user: Any = Depends(get_current_user),
):
    ensure_assignment_table(db)
    _check_camera(db, camera_id)

    parameter_row = db.execute(
        text(
            """
            SELECT p.id, p.name, p.default_value, p.validation_rules, p.options,
                   t.configuration_schema
            FROM camera_parameter_assignments a
            JOIN camera_parameters p ON p.id = a.parameter_id
            JOIN parameter_types t ON t.id = p.parameter_type_id
            WHERE a.camera_id = :camera_id AND p.id = :parameter_id
              AND p.is_active = TRUE AND t.is_active = TRUE
            """
        ),
        {"camera_id": camera_id, "parameter_id": parameter_id},
    ).mappings().first()
    if not parameter_row:
        raise HTTPException(status_code=404, detail="Parameter is not assigned to this camera")

    _check_configuration_access(db, current_user, camera_id, parameter_id, editing=True)
    parameter = dict(parameter_row)
    _validate_parameter_value(payload.value, parameter)

    old_row = db.execute(
        text(
            """
            SELECT value FROM camera_parameter_values
            WHERE camera_id = :camera_id AND parameter_id = :parameter_id
            """
        ),
        {"camera_id": camera_id, "parameter_id": parameter_id},
    ).mappings().first()
    old_value = old_row["value"] if old_row else parameter.get("default_value")

    new_value_json = json.dumps(payload.value)
    old_value_json = json.dumps(old_value)

    db.execute(
        text(
            """
            INSERT INTO camera_parameter_values
                (camera_id, parameter_id, value, updated_by, created_at, updated_at)
            VALUES
                (:camera_id, :parameter_id, CAST(:value AS JSONB), :updated_by, NOW(), NOW())
            ON CONFLICT (camera_id, parameter_id)
            DO UPDATE SET value = EXCLUDED.value,
                          updated_by = EXCLUDED.updated_by,
                          updated_at = NOW()
            """
        ),
        {
            "camera_id": camera_id,
            "parameter_id": parameter_id,
            "value": new_value_json,
            "updated_by": getattr(current_user, "id", None),
        },
    )

    db.execute(
        text(
            """
            INSERT INTO configuration_logs
                (camera_id, parameter_id, changed_by, old_value, new_value, changed_at)
            VALUES
                (:camera_id, :parameter_id, :changed_by,
                 CAST(:old_value AS JSONB), CAST(:new_value AS JSONB), NOW())
            """
        ),
        {
            "camera_id": camera_id,
            "parameter_id": parameter_id,
            "changed_by": getattr(current_user, "id", None),
            "old_value": old_value_json,
            "new_value": new_value_json,
        },
    )

    db.commit()
    return {
        "message": "Camera parameter value updated successfully",
        "camera_id": camera_id,
        "parameter_id": parameter_id,
        "old_value": old_value,
        "new_value": payload.value,
    }
