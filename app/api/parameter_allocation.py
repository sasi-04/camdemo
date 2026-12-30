from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.camera_permissions import upsert_user_camera_permissions
from app.dependencies import get_current_admin, get_current_super_admin, get_current_user, get_db
from app.services.parameter_service import (
    set_parameter_active_state,
    update_parameter_definition,
)
from app.models.camera_parameter import CameraParameter
from app.models.parameter_type import ParameterType
from app.schemas.super_admin import (
    BulkCameraParameterPermissionUpdate,
    CameraParameterPermissionItem,
)
from app.services import admin_operations_service, event_bus
from app.services.audit_service import record_assignment_audit
from app.services.camera_defaults import get_hardware_support_info, validate_value_for_camera
from app.services.camera_relay import camera_relay_hub
from app.services.camera_simulation_adapter import is_simulation_camera, send_simulated_parameter_command
from app.services.frame_processor import USER_OVERRIDABLE_VISUAL_KEYS, SHARED_HARDWARE_KEYS, is_visual_processor_available

# Explicit simulation-only demo keys allowed for Inspector per-user editing ONLY on `demo-sim:` simulation cameras.
_SIMULATION_ONLY_EDITABLE_KEYS: frozenset[str] = frozenset({"demo_brightness_level"})

router = APIRouter(tags=["Camera Parameter Allocation"])


class CameraParameterAssignmentUpdate(BaseModel):
    parameter_ids: list[int] = Field(default_factory=list)


class AssignedParameterValueUpdate(BaseModel):
    value: Any


class ResolutionPairUpdate(BaseModel):
    width: int = Field(gt=0)
    height: int = Field(gt=0)


def ensure_assignment_table(db: Session) -> None:
    """Retained for compatibility; table lifecycle is managed via SQLAlchemy."""
    return None


def _row_dict(row: Any) -> dict[str, Any]:
    return dict(row._mapping)


def _check_admin_camera_scope(db: Session, current_user: Any, camera_id: int) -> None:
    """Centralized default RBAC: Admin and Super Admin have full operational camera access."""
    if getattr(current_user, "role", "") in ("super_admin", "admin"):
        return
    raise HTTPException(status_code=403, detail="Administrator access required")


def _check_camera(db: Session, camera_id: int) -> dict[str, Any]:
    camera = db.execute(
        text(
            """
            SELECT id, camera_name, is_active, COALESCE(is_online, FALSE) AS is_online,
                   COALESCE(lifecycle_status, 'ACTIVE') AS lifecycle_status,
                   device_identifier, device_type, COALESCE(transport_mode, 'relay') AS transport_mode,
                   COALESCE(hardware_capabilities, '{}'::jsonb) AS hardware_capabilities
            FROM cameras
            WHERE id = :camera_id
            """
        ),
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
        cam_status = db.execute(
            text("SELECT COALESCE(lifecycle_status, 'ACTIVE') FROM cameras WHERE id = :camera_id"),
            {"camera_id": camera_id},
        ).scalar()
        if cam_status not in ("ACTIVE", "ASSIGNED"):
            raise HTTPException(status_code=403, detail="Camera has not been verified and activated yet")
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

        scope_ok, scope_err = admin_operations_service.check_inspector_camera_fleet_scope(db, user_id, camera_id)
        if not scope_ok:
            raise HTTPException(status_code=403, detail=scope_err or "Camera is outside your assigned route or bus scope")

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
        if not permission or permission["access_level"] not in ("view", "edit"):
            raise HTTPException(status_code=403, detail="No individual permission for this parameter")
        if editing and permission["access_level"] != "edit":
            raise HTTPException(status_code=403, detail="You have view-only access to this parameter")
        return

    # Admin and Super Admin automatically have full operational access to camera-level defaults.
    if role not in ("super_admin", "admin"):
        raise HTTPException(status_code=403, detail="Your account role cannot access camera parameters")
    return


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
    _check_admin_camera_scope(db, current_user, camera_id)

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
    camera_info = _check_camera(db, camera_id)
    is_online = bool(camera_info.get("is_online", True))
    _check_admin_camera_scope(db, current_user, camera_id)

    parameter_ids = sorted(set(payload.parameter_ids))
    if any(parameter_id <= 0 for parameter_id in parameter_ids):
        raise HTTPException(status_code=422, detail="Parameter IDs must be positive integers")

    if parameter_ids:
        found = db.execute(
            text(
                """
                SELECT p.id
                FROM camera_parameters p
                JOIN parameter_types t ON t.id = p.parameter_type_id
                WHERE p.id = ANY(:parameter_ids)
                  AND p.is_active = TRUE
                  AND t.is_active = TRUE
                """
            ),
            {"parameter_ids": parameter_ids},
        ).scalars().all()
        if set(found) != set(parameter_ids):
            raise HTTPException(status_code=422, detail="One or more parameters do not exist or are inactive")

    try:
        if parameter_ids:
            db.execute(
                text(
                    """
                    DELETE FROM camera_parameter_assignments
                    WHERE camera_id = :camera_id
                      AND NOT (parameter_id = ANY(:parameter_ids))
                    """
                ),
                {"camera_id": camera_id, "parameter_ids": parameter_ids},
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
        else:
            db.execute(
                text("DELETE FROM camera_parameter_assignments WHERE camera_id = :camera_id"),
                {"camera_id": camera_id},
            )

        record_assignment_audit(
            db,
            actor_user_id=getattr(current_user, "id", None),
            camera_id=camera_id,
            action="parameter_assigned_to_camera",
            parameter_ids=parameter_ids,
            details={"total": len(parameter_ids)},
        )

        db.commit()
    except Exception:
        db.rollback()
        raise HTTPException(status_code=500, detail="Unable to save camera parameter assignments")

    event_bus.publish_event(
        "parameter.assignment_changed",
        {"camera_id": camera_id, "parameter_ids": parameter_ids},
        roles=["super_admin", "admin", "user"],
    )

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
    include_offline: bool = False,
    db: Session = Depends(get_db),
    current_user: Any = Depends(get_current_user),
):
    ensure_assignment_table(db)
    camera_info = _check_camera(db, camera_id)
    is_online = bool(camera_info.get("is_online", False))
    capabilities = camera_info.get("hardware_capabilities") or {}
    is_sim_cam = is_simulation_camera(
        transport_mode=camera_info.get("transport_mode"),
        device_identifier=camera_info.get("device_identifier"),
    )
    if is_sim_cam:
        from app.core.config import settings as _cfg
        is_online = bool(getattr(_cfg, "DEMO_SIMULATION_ENABLED", False)) and bool(camera_info.get("is_active", True))

    role = getattr(current_user, "role", "")
    user_id = getattr(current_user, "id", None)

    if role == "user":
        if camera_info.get("lifecycle_status", "ACTIVE") not in ("ACTIVE", "ASSIGNED"):
            raise HTTPException(status_code=403, detail="Camera has not been verified and activated yet")
        allocation = db.execute(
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
        if not allocation:
            raise HTTPException(status_code=403, detail="Camera is not allocated to this user")
        scope_ok, scope_err = admin_operations_service.check_inspector_camera_fleet_scope(db, user_id, camera_id)
        if not scope_ok:
            raise HTTPException(status_code=403, detail=scope_err or "Camera is outside your assigned route or bus scope")
    elif role == "admin":
        _check_admin_camera_scope(db, current_user, camera_id)
    elif role not in ("super_admin", "admin"):
        raise HTTPException(status_code=403, detail="Your account role cannot access camera parameters")

    if role == "user" and not is_online and not include_offline:
        return {"camera_id": camera_id, "is_online": False, "total": 0, "parameters": []}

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

    admin_edit_map: dict[int, bool] = {}
    if role == "admin":
        policy_rows = db.execute(
            text(
                """
                SELECT parameter_id, can_edit
                FROM parameter_access_policies
                WHERE role = 'admin'
                """
            )
        ).mappings().all()
        admin_edit_map = {int(p["parameter_id"]): bool(p["can_edit"]) for p in policy_rows}

    user_perm_map: dict[int, str] = {}
    user_override_map: dict[int, Any] = {}
    if role == "user":
        perm_rows = db.execute(
            text(
                """
                SELECT parameter_id, access_level
                FROM camera_parameter_permissions
                WHERE user_id = :user_id AND camera_id = :camera_id
                """
            ),
            {"user_id": user_id, "camera_id": camera_id},
        ).mappings().all()
        user_perm_map = {int(p["parameter_id"]): p["access_level"] for p in perm_rows}
        override_rows = db.execute(
            text(
                """
                SELECT parameter_id, value
                FROM user_camera_parameter_values
                WHERE user_id = :user_id AND camera_id = :camera_id
                """
            ),
            {"user_id": user_id, "camera_id": camera_id},
        ).mappings().all()
        user_override_map = {int(r["parameter_id"]): r["value"] for r in override_rows}

    result = []
    for row in rows:
        parameter = dict(row)
        param_id = int(parameter["parameter_id"])
        param_key = parameter.get("key") or ""
        is_visual_overridable = (
            param_key in USER_OVERRIDABLE_VISUAL_KEYS
            or (is_sim_cam and param_key in _SIMULATION_ONLY_EDITABLE_KEYS)
        )
        camera_default_val = parameter.pop("stored_value")
        if camera_default_val is None:
            camera_default_val = parameter.get("default_value")

        access_level = "edit"
        is_overridden = False
        scope = "camera_default"

        if role == "user":
            perm_level = user_perm_map.get(param_id)
            if perm_level not in ("view", "edit"):
                continue
            access_level = perm_level
            if is_visual_overridable:
                scope = "user_override"
                can_edit = (perm_level == "edit")
                if param_id in user_override_map and user_override_map[param_id] is not None:
                    value = user_override_map[param_id]
                    is_overridden = True
                else:
                    value = camera_default_val
            else:
                # Shared hardware parameters (exposure, gain, frame_rate, resolution, auto_exposure)
                # are administrator-controlled so one user never disrupts shared camera hardware.
                scope = "shared_hardware"
                can_edit = False
                value = camera_default_val
        elif role == "admin":
            # Default full operational access: Admin can view & configure all camera defaults.
            can_edit = True
            access_level = "edit"
            value = camera_default_val
        else:
            can_edit = True
            value = camera_default_val

        parameter["value"] = value
        parameter["camera_default_value"] = camera_default_val
        parameter["is_overridden"] = is_overridden
        parameter["scope"] = scope
        parameter["user_overridable"] = is_visual_overridable
        parameter["data_type"] = (parameter.get("configuration_schema") or {}).get("data_type")
        parameter["access_level"] = access_level
        parameter["can_edit"] = can_edit
        parameter["simulated"] = is_sim_cam
        parameter["hardware_support"] = get_hardware_support_info(param_key, capabilities)
        result.append(parameter)

    return {
        "camera_id": camera_id,
        "camera_name": camera_info.get("camera_name"),
        "is_online": is_online,
        "transport_mode": camera_info.get("transport_mode", "relay"),
        "simulated": is_sim_cam,
        "hardware_capabilities": capabilities,
        "visual_processor_available": is_visual_processor_available(),
        "total": len(result),
        "parameters": result,
    }


def _sync_user_profile_to_relay(db: Session, user_id: int, camera_id: int) -> dict[str, Any]:
    rows = db.execute(
        text(
            """
            SELECT p.key, u.value
            FROM user_camera_parameter_values u
            JOIN camera_parameters p ON p.id = u.parameter_id
            WHERE u.user_id = :user_id AND u.camera_id = :camera_id
              AND p.key = ANY(:visual_keys)
            """
        ),
        {
            "user_id": int(user_id),
            "camera_id": int(camera_id),
            "visual_keys": list(USER_OVERRIDABLE_VISUAL_KEYS),
        },
    ).mappings().all()
    overrides = {str(r["key"]): r["value"] for r in rows if r["value"] is not None}
    camera_relay_hub.set_user_visual_profile(int(user_id), int(camera_id), overrides)
    return overrides


@router.put("/configuration/cameras/{camera_id}/parameters/{parameter_id}")
@router.put("/configuration/cameras/{camera_id}/assigned-parameters/{parameter_id}")
async def update_assigned_camera_parameter(
    camera_id: int,
    parameter_id: int,
    payload: AssignedParameterValueUpdate,
    db: Session = Depends(get_db),
    current_user: Any = Depends(get_current_user),
):
    ensure_assignment_table(db)
    camera_info = _check_camera(db, camera_id)
    capabilities = camera_info.get("hardware_capabilities") or {}
    transport_mode = camera_info.get("transport_mode") or "relay"

    parameter_row = db.execute(
        text(
            """
            SELECT p.id, p.name, p.key, p.default_value, p.validation_rules, p.options,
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
    param_key = parameter.get("key") or ""
    caller_role = getattr(current_user, "role", "")
    caller_id = int(getattr(current_user, "id", 0) or 0)
    is_sim_cam = is_simulation_camera(
        transport_mode=transport_mode,
        device_identifier=camera_info.get("device_identifier"),
    )

    # Authorization gate first: normal users may only override visual parameters (or demo sim key on sim cameras).
    allowed_user_keys = (
        USER_OVERRIDABLE_VISUAL_KEYS | _SIMULATION_ONLY_EDITABLE_KEYS
        if is_sim_cam
        else USER_OVERRIDABLE_VISUAL_KEYS
    )
    if caller_role == "user" and param_key not in allowed_user_keys:
        raise HTTPException(
            status_code=403,
            detail=(
                f"'{parameter.get('name') or param_key}' is a shared physical hardware setting "
                "controlled by Admin or Super Admin and cannot be modified per user."
            ),
        )

    _validate_parameter_value(payload.value, parameter)
    data_type = (parameter.get("configuration_schema") or {}).get("data_type")
    paired_values: dict[str, Any] = {}
    if parameter.get("key") in ("resolution_width", "resolution_height"):
        pair_rows = db.execute(
            text(
                """
                SELECT p.key, COALESCE(v.value, p.default_value) AS eff_val
                FROM camera_parameters p
                LEFT JOIN camera_parameter_values v
                  ON v.camera_id = :camera_id AND v.parameter_id = p.id
                WHERE p.key IN ('resolution_width', 'resolution_height')
                """
            ),
            {"camera_id": camera_id},
        ).mappings().all()
        paired_values = {r["key"]: r["eff_val"] for r in pair_rows}
    validate_value_for_camera(
        payload.value,
        param_key=parameter.get("key") or "",
        param_name=parameter.get("name") or "Parameter",
        data_type=data_type,
        global_rules=parameter.get("validation_rules"),
        capabilities=capabilities,
        paired_values=paired_values,
    )

    old_row = db.execute(
        text(
            """
            SELECT value FROM camera_parameter_values
            WHERE camera_id = :camera_id AND parameter_id = :parameter_id
            """
        ),
        {"camera_id": camera_id, "parameter_id": parameter_id},
    ).mappings().first()
    camera_default_value = old_row["value"] if old_row else parameter.get("default_value")

    # =========================================================================
    # NORMAL USER PATH: Strictly isolated per-user parameter profile.
    # NEVER modifies shared physical hardware or `camera_parameter_values`.
    # =========================================================================
    if caller_role == "user":
        prev_user_row = db.execute(
            text(
                """
                SELECT value FROM user_camera_parameter_values
                WHERE user_id = :user_id AND camera_id = :camera_id AND parameter_id = :parameter_id
                """
            ),
            {"user_id": caller_id, "camera_id": camera_id, "parameter_id": parameter_id},
        ).mappings().first()
        old_user_value = prev_user_row["value"] if prev_user_row else camera_default_value
        sim_ack: dict[str, Any] | None = None
        if is_sim_cam:
            sim_ack = send_simulated_parameter_command(
                camera_id,
                transport_mode=transport_mode,
                device_identifier=camera_info.get("device_identifier"),
                key=param_key,
                value=payload.value,
            )
            if not sim_ack.get("ok"):
                record_assignment_audit(
                    db,
                    actor_user_id=caller_id,
                    camera_id=camera_id,
                    action="parameter_simulated_ack_failed",
                    parameter_ids=[parameter_id],
                    details={
                        "parameter_key": param_key,
                        "requested_value": payload.value,
                        "preserved_value": old_user_value,
                        "status": sim_ack.get("status"),
                        "error": sim_ack.get("error"),
                        "simulated": True,
                    },
                )
                db.commit()
                from fastapi.responses import JSONResponse
                return JSONResponse(
                    status_code=409,
                    content={
                        "detail": sim_ack.get("error") or "Local simulation adapter rejected update.",
                        "camera_id": camera_id,
                        "parameter_id": parameter_id,
                        "simulated": True,
                        "hardware_applied": False,
                        "hardware_status": sim_ack.get("status"),
                        "confirmed_value": old_user_value,
                    },
                )
        new_value_json = json.dumps(payload.value)
        old_value_json = json.dumps(old_user_value)
        try:
            db.execute(
                text(
                    """
                    INSERT INTO user_camera_parameter_values
                        (user_id, camera_id, parameter_id, value, updated_by, created_at, updated_at)
                    VALUES
                        (:user_id, :camera_id, :parameter_id, CAST(:value AS JSONB), :updated_by, NOW(), NOW())
                    ON CONFLICT (user_id, camera_id, parameter_id)
                    DO UPDATE SET value = EXCLUDED.value,
                                  updated_by = EXCLUDED.updated_by,
                                  updated_at = NOW()
                    """
                ),
                {
                    "user_id": caller_id,
                    "camera_id": camera_id,
                    "parameter_id": parameter_id,
                    "value": new_value_json,
                    "updated_by": caller_id,
                },
            )
            db.execute(
                text(
                    """
                    INSERT INTO configuration_logs
                        (camera_id, parameter_id, changed_by, scope, target_user_id, old_value, new_value, changed_at)
                    VALUES
                        (:camera_id, :parameter_id, :changed_by, 'user', :target_user_id,
                         CAST(:old_value AS JSONB), CAST(:new_value AS JSONB), NOW())
                    """
                ),
                {
                    "camera_id": camera_id,
                    "parameter_id": parameter_id,
                    "changed_by": caller_id,
                    "target_user_id": caller_id,
                    "old_value": old_value_json,
                    "new_value": new_value_json,
                },
            )
            if sim_ack is not None:
                record_assignment_audit(
                    db,
                    actor_user_id=caller_id,
                    target_user_id=caller_id,
                    camera_id=camera_id,
                    action="parameter_simulated_ack",
                    parameter_ids=[parameter_id],
                    details={
                        "parameter_key": param_key,
                        "old_value": old_user_value,
                        "new_value": payload.value,
                        "ack_source": sim_ack.get("ack_source"),
                        "ack_timestamp": sim_ack.get("ack_timestamp"),
                        "simulated": True,
                    },
                )
            db.commit()
        except Exception:
            db.rollback()
            raise HTTPException(status_code=500, detail="Unable to save user-specific parameter value")

        if not is_sim_cam:
            _sync_user_profile_to_relay(db, caller_id, camera_id)

        # STRICT PRIVACY: emit personal override event ONLY to this user's own connections.
        event_bus.publish_event(
            "parameter.user_updated",
            {
                "camera_id": camera_id,
                "parameter_id": parameter_id,
                "parameter_key": param_key,
                "new_value": payload.value,
                "scope": "user_override",
                "is_overridden": True,
                "simulated": bool(sim_ack),
                "hardware_status": "simulated_ack" if sim_ack else "user_stream_overlay",
                "stream_transform_applied": is_visual_processor_available(),
            },
            roles=["user"],
            target_user_id=caller_id,
        )

        return {
            "message": (
                sim_ack["message"]
                if sim_ack
                else "Personal camera parameter saved (isolated to your profile and stream)"
            ),
            "camera_id": camera_id,
            "parameter_id": parameter_id,
            "parameter_key": param_key,
            "user_id": caller_id,
            "scope": "user_override",
            "is_overridden": True,
            "camera_default_value": camera_default_value,
            "old_value": old_user_value,
            "new_value": payload.value,
            "confirmed_value": payload.value,
            "simulated": bool(sim_ack),
            "ack_source": sim_ack.get("ack_source") if sim_ack else None,
            "ack_timestamp": sim_ack.get("ack_timestamp") if sim_ack else None,
            "hardware_applied": False,
            "hardware_status": "simulated_ack" if sim_ack else "user_stream_overlay",
            "stream_transform_applied": is_visual_processor_available(),
            "applied_value": payload.value,
            "hardware_error": None,
        }

    # =========================================================================
    # ADMIN / SUPER ADMIN PATH: Shared camera-level default + hardware-first ACK
    # =========================================================================
    old_value = camera_default_value
    hw_applied = False
    hw_status = "not_relay"
    hw_error = None
    confirmed_value: Any = payload.value

    if is_sim_cam:
        sim_ack = send_simulated_parameter_command(
            camera_id,
            transport_mode=transport_mode,
            device_identifier=camera_info.get("device_identifier"),
            key=param_key,
            value=payload.value,
        )
        if not sim_ack.get("ok"):
            record_assignment_audit(
                db,
                actor_user_id=getattr(current_user, "id", None),
                camera_id=camera_id,
                action="parameter_simulated_ack_failed",
                parameter_ids=[parameter_id],
                details={
                    "parameter_key": param_key,
                    "requested_value": payload.value,
                    "preserved_value": old_value,
                    "status": sim_ack.get("status"),
                    "error": sim_ack.get("error"),
                    "simulated": True,
                },
            )
            db.commit()
            from fastapi.responses import JSONResponse
            return JSONResponse(
                status_code=409,
                content={
                    "detail": sim_ack.get("error") or "Local simulation adapter rejected update.",
                    "camera_id": camera_id,
                    "parameter_id": parameter_id,
                    "simulated": True,
                    "hardware_applied": False,
                    "hardware_status": sim_ack.get("status"),
                    "confirmed_value": old_value,
                },
            )
        hw_status = "simulated_ack"
        confirmed_value = sim_ack.get("applied_value", payload.value)
    # Hardware-first guarantee: for relay cameras with a bound physical device,
    # apply to real hardware and await readback ACK BEFORE persisting to PostgreSQL.
    elif transport_mode == "relay" and camera_info.get("device_identifier"):
        ack = await camera_relay_hub.send_parameter_command(
            camera_id,
            key=param_key,
            value=payload.value,
        )
        hw_applied = bool(ack.get("ok", False))
        hw_status = str(ack.get("status") or ("applied" if hw_applied else "failed"))
        hw_error = ack.get("error")
        if not hw_applied:
            record_assignment_audit(
                db,
                actor_user_id=getattr(current_user, "id", None),
                camera_id=camera_id,
                action="parameter_hardware_update_failed",
                parameter_ids=[parameter_id],
                details={
                    "resource_type": "camera_parameter",
                    "resource_id": parameter_id,
                    "parameter_id": parameter_id,
                    "parameter_name": parameter.get("name"),
                    "parameter_key": param_key,
                    "requested_value": payload.value,
                    "preserved_value": old_value,
                    "hardware_status": hw_status,
                    "error": hw_error,
                    "result": "failed",
                },
            )
            db.commit()
            http_status = 409 if hw_status in ("pending_agent_offline", "camera_offline", "agent_disconnected") else (
                422 if hw_status in ("unsupported", "out_of_range") else 502
            )
            from fastapi.responses import JSONResponse
            return JSONResponse(
                status_code=http_status,
                content={
                    "detail": hw_error or f"Hardware failed to apply {parameter.get('name') or param_key}",
                    "camera_id": camera_id,
                    "parameter_id": parameter_id,
                    "parameter_key": param_key,
                    "hardware_applied": False,
                    "hardware_status": hw_status,
                    "hardware_error": hw_error,
                    "confirmed_value": old_value,
                    "old_value": old_value,
                    "new_value": old_value,
                },
            )
        if "applied_value" in ack and ack["applied_value"] is not None:
            confirmed_value = ack["applied_value"]
            if data_type == "boolean":
                confirmed_value = bool(confirmed_value)
            elif data_type == "integer":
                confirmed_value = int(confirmed_value)
            elif data_type == "number":
                confirmed_value = float(confirmed_value)

    new_value_json = json.dumps(confirmed_value)
    old_value_json = json.dumps(old_value)

    try:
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
    except Exception:
        db.rollback()
        raise HTTPException(status_code=500, detail="Unable to save confirmed camera parameter value")

    event_bus.publish_event(
        "parameter.updated",
        {
            "camera_id": camera_id,
            "parameter_id": parameter_id,
            "parameter_key": param_key,
            "new_value": confirmed_value,
            "scope": "default",
            "simulated": is_sim_cam,
            "hardware_applied": hw_applied,
            "hardware_status": hw_status,
        },
        roles=["super_admin", "admin", "user"],
    )

    return {
        "message": (
            "SIMULATED ACK — DEMO ONLY (no physical hardware connected)."
            if hw_status == "simulated_ack"
            else ("Camera default parameter applied and saved" if hw_applied else "Camera default parameter updated successfully")
        ),
        "camera_id": camera_id,
        "parameter_id": parameter_id,
        "parameter_key": param_key,
        "scope": "camera_default",
        "old_value": old_value,
        "new_value": confirmed_value,
        "confirmed_value": confirmed_value,
        "camera_default_value": confirmed_value,
        "simulated": is_sim_cam,
        "hardware_applied": hw_applied,
        "hardware_status": hw_status,
        "applied_value": confirmed_value if (hw_applied or hw_status == "simulated_ack") else None,
        "hardware_error": hw_error,
    }


@router.delete("/configuration/cameras/{camera_id}/assigned-parameters/{parameter_id}/override")
def reset_user_camera_parameter_override(
    camera_id: int,
    parameter_id: int,
    db: Session = Depends(get_db),
    current_user: Any = Depends(get_current_user),
):
    """Allow a normal user to reset their personal override back to the camera default."""
    if getattr(current_user, "role", "") != "user":
        raise HTTPException(status_code=403, detail="Only normal users have personal parameter overrides to reset")
    _check_camera(db, camera_id)
    _check_configuration_access(db, current_user, camera_id, parameter_id, editing=True)
    user_id = int(getattr(current_user, "id", 0) or 0)

    param_row = db.execute(
        text(
            """
            SELECT p.key, p.default_value, v.value AS cam_default
            FROM camera_parameters p
            LEFT JOIN camera_parameter_values v
              ON v.camera_id = :camera_id AND v.parameter_id = p.id
            WHERE p.id = :parameter_id
            """
        ),
        {"camera_id": camera_id, "parameter_id": parameter_id},
    ).mappings().first()
    if not param_row:
        raise HTTPException(status_code=404, detail="Parameter not found")
    baseline = param_row["cam_default"] if param_row["cam_default"] is not None else param_row["default_value"]

    prev = db.execute(
        text(
            """
            SELECT value FROM user_camera_parameter_values
            WHERE user_id = :user_id AND camera_id = :camera_id AND parameter_id = :parameter_id
            """
        ),
        {"user_id": user_id, "camera_id": camera_id, "parameter_id": parameter_id},
    ).mappings().first()
    if prev:
        db.execute(
            text(
                """
                DELETE FROM user_camera_parameter_values
                WHERE user_id = :user_id AND camera_id = :camera_id AND parameter_id = :parameter_id
                """
            ),
            {"user_id": user_id, "camera_id": camera_id, "parameter_id": parameter_id},
        )
        db.execute(
            text(
                """
                INSERT INTO configuration_logs
                    (camera_id, parameter_id, changed_by, scope, target_user_id, old_value, new_value, changed_at)
                VALUES
                    (:camera_id, :parameter_id, :changed_by, 'user', :target_user_id,
                     CAST(:old_value AS JSONB), CAST(:new_value AS JSONB), NOW())
                """
            ),
            {
                "camera_id": camera_id,
                "parameter_id": parameter_id,
                "changed_by": user_id,
                "target_user_id": user_id,
                "old_value": json.dumps(prev["value"]),
                "new_value": json.dumps(baseline),
            },
        )
        db.commit()

    _sync_user_profile_to_relay(db, user_id, camera_id)
    event_bus.publish_event(
        "parameter.user_updated",
        {
            "camera_id": camera_id,
            "parameter_id": parameter_id,
            "parameter_key": param_row["key"],
            "new_value": baseline,
            "scope": "user_override",
            "is_overridden": False,
        },
        roles=["user"],
        target_user_id=user_id,
    )
    return {
        "message": "Personal override reset to camera default",
        "camera_id": camera_id,
        "parameter_id": parameter_id,
        "value": baseline,
        "camera_default_value": baseline,
        "is_overridden": False,
    }


@router.put("/configuration/cameras/{camera_id}/resolution")
async def update_assigned_camera_resolution_pair(
    camera_id: int,
    payload: ResolutionPairUpdate,
    db: Session = Depends(get_db),
    current_user: Any = Depends(get_current_user),
):
    """Atomically validate, apply on hardware, and persist a (width, height) resolution pair."""
    if getattr(current_user, "role", "") == "user":
        raise HTTPException(
            status_code=403,
            detail="Resolution is a shared physical hardware setting controlled by Admin or Super Admin.",
        )
    ensure_assignment_table(db)
    camera_info = _check_camera(db, camera_id)
    capabilities = camera_info.get("hardware_capabilities") or {}
    transport_mode = camera_info.get("transport_mode") or "relay"

    rows = db.execute(
        text(
            """
            SELECT p.id, p.name, p.key, p.default_value, p.validation_rules, p.options,
                   t.configuration_schema
            FROM camera_parameter_assignments a
            JOIN camera_parameters p ON p.id = a.parameter_id
            JOIN parameter_types t ON t.id = p.parameter_type_id
            WHERE a.camera_id = :camera_id
              AND p.key IN ('resolution_width', 'resolution_height')
              AND p.is_active = TRUE AND t.is_active = TRUE
            """
        ),
        {"camera_id": camera_id},
    ).mappings().all()
    by_key = {r["key"]: dict(r) for r in rows}
    if "resolution_width" not in by_key or "resolution_height" not in by_key:
        raise HTTPException(
            status_code=404,
            detail="Both resolution_width and resolution_height must be assigned to this camera",
        )

    w_param = by_key["resolution_width"]
    h_param = by_key["resolution_height"]
    _check_configuration_access(db, current_user, camera_id, int(w_param["id"]), editing=True)
    _check_configuration_access(db, current_user, camera_id, int(h_param["id"]), editing=True)

    target_w = int(payload.width)
    target_h = int(payload.height)
    validate_value_for_camera(
        target_w,
        param_key="resolution_width",
        param_name=w_param.get("name") or "Resolution Width",
        data_type="integer",
        global_rules=w_param.get("validation_rules"),
        capabilities=capabilities,
        paired_values={"resolution_width": target_w, "resolution_height": target_h},
    )
    validate_value_for_camera(
        target_h,
        param_key="resolution_height",
        param_name=h_param.get("name") or "Resolution Height",
        data_type="integer",
        global_rules=h_param.get("validation_rules"),
        capabilities=capabilities,
        paired_values={"resolution_width": target_w, "resolution_height": target_h},
    )

    old_rows = db.execute(
        text(
            """
            SELECT parameter_id, value FROM camera_parameter_values
            WHERE camera_id = :camera_id AND parameter_id = ANY(:pids)
            """
        ),
        {"camera_id": camera_id, "pids": [int(w_param["id"]), int(h_param["id"])]},
    ).mappings().all()
    old_by_id = {int(r["parameter_id"]): r["value"] for r in old_rows}
    old_w = old_by_id.get(int(w_param["id"]), w_param.get("default_value"))
    old_h = old_by_id.get(int(h_param["id"]), h_param.get("default_value"))

    hw_applied = False
    hw_status = "not_relay"
    hw_error = None
    confirmed_w, confirmed_h = target_w, target_h

    if transport_mode == "relay" and camera_info.get("device_identifier"):
        ack = await camera_relay_hub.send_parameter_command(
            camera_id,
            key="set_resolution",
            value={"width": target_w, "height": target_h},
            timeout=10.0,
        )
        hw_applied = bool(ack.get("ok", False))
        hw_status = str(ack.get("status") or ("applied" if hw_applied else "failed"))
        hw_error = ack.get("error")
        if not hw_applied:
            record_assignment_audit(
                db,
                actor_user_id=getattr(current_user, "id", None),
                camera_id=camera_id,
                action="parameter_hardware_update_failed",
                parameter_ids=[int(w_param["id"]), int(h_param["id"])],
                details={
                    "resource_type": "camera_parameter",
                    "resource_id": int(w_param["id"]),
                    "parameter_id": int(w_param["id"]),
                    "parameter_name": "Resolution",
                    "parameter_key": "resolution",
                    "requested_value": {"width": target_w, "height": target_h},
                    "preserved_value": {"width": old_w, "height": old_h},
                    "hardware_status": hw_status,
                    "error": hw_error,
                    "result": "failed",
                },
            )
            db.commit()
            http_status = 409 if hw_status in ("pending_agent_offline", "camera_offline", "agent_disconnected") else (
                422 if hw_status in ("unsupported", "out_of_range") else 502
            )
            from fastapi.responses import JSONResponse
            return JSONResponse(
                status_code=http_status,
                content={
                    "detail": hw_error or f"Hardware failed to apply resolution {target_w}x{target_h}",
                    "camera_id": camera_id,
                    "hardware_applied": False,
                    "hardware_status": hw_status,
                    "hardware_error": hw_error,
                    "confirmed_width": old_w,
                    "confirmed_height": old_h,
                    "resolution": f"{old_w}x{old_h}" if old_w and old_h else None,
                },
            )
        applied_val = ack.get("applied_value")
        if isinstance(applied_val, dict):
            if isinstance(applied_val.get("width"), int):
                confirmed_w = int(applied_val["width"])
            if isinstance(applied_val.get("height"), int):
                confirmed_h = int(applied_val["height"])

    actor_id = getattr(current_user, "id", None)
    try:
        for param_obj, old_v, new_v in (
            (w_param, old_w, confirmed_w),
            (h_param, old_h, confirmed_h),
        ):
            pid = int(param_obj["id"])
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
                    "parameter_id": pid,
                    "value": json.dumps(new_v),
                    "updated_by": actor_id,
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
                    "parameter_id": pid,
                    "changed_by": actor_id,
                    "old_value": json.dumps(old_v),
                    "new_value": json.dumps(new_v),
                },
            )
        db.commit()
    except Exception:
        db.rollback()
        raise HTTPException(status_code=500, detail="Unable to save confirmed resolution")

    for param_obj, new_v in ((w_param, confirmed_w), (h_param, confirmed_h)):
        event_bus.publish_event(
            "parameter.updated",
            {
                "camera_id": camera_id,
                "parameter_id": int(param_obj["id"]),
                "parameter_key": param_obj["key"],
                "new_value": new_v,
                "resolution": f"{confirmed_w}x{confirmed_h}",
                "hardware_applied": hw_applied,
            },
            roles=["super_admin", "admin", "user"],
        )

    return {
        "message": f"Resolution updated to {confirmed_w}x{confirmed_h}",
        "camera_id": camera_id,
        "width": confirmed_w,
        "height": confirmed_h,
        "resolution": f"{confirmed_w}x{confirmed_h}",
        "old_resolution": f"{old_w}x{old_h}" if old_w and old_h else None,
        "hardware_applied": hw_applied,
        "hardware_status": hw_status,
        "hardware_error": hw_error,
    }


@router.get("/configuration/cameras/{camera_id}/history")
def get_camera_configuration_history(
    camera_id: int,
    limit: int = 50,
    db: Session = Depends(get_db),
    current_user: Any = Depends(get_current_user),
):
    """Return parameter change history scoped strictly to the caller's authorized camera/parameters."""
    _check_camera(db, camera_id)
    role = getattr(current_user, "role", "")
    user_id = getattr(current_user, "id", None)
    eff_limit = max(1, min(200, int(limit)))

    allowed_param_ids: list[int] | None = None
    if role == "user":
        alloc = db.execute(
            text(
                """
                SELECT 1 FROM camera_assignments
                WHERE user_id = :user_id AND camera_id = :camera_id AND status = 'allocated'
                LIMIT 1
                """
            ),
            {"user_id": user_id, "camera_id": camera_id},
        ).first()
        if not alloc:
            raise HTTPException(status_code=403, detail="Camera is not allocated to this user")
        perm_rows = db.execute(
            text(
                """
                SELECT parameter_id FROM camera_parameter_permissions
                WHERE user_id = :user_id AND camera_id = :camera_id
                  AND access_level IN ('view', 'edit')
                """
            ),
            {"user_id": user_id, "camera_id": camera_id},
        ).scalars().all()
        allowed_param_ids = [int(pid) for pid in perm_rows]
        if not allowed_param_ids:
            return {"camera_id": camera_id, "total": 0, "history": []}
    elif role == "admin":
        _check_admin_camera_scope(db, current_user, camera_id)
    elif role != "super_admin":
        raise HTTPException(status_code=403, detail="Your account role cannot view camera history")

    if allowed_param_ids is not None:
        rows = db.execute(
            text(
                """
                SELECT l.id, l.camera_id, l.parameter_id, p.name AS parameter_name, p.key AS parameter_key,
                       l.changed_by, u.username AS changed_by_username,
                       COALESCE(l.scope, 'default') AS scope,
                       l.target_user_id,
                       l.old_value, l.new_value, l.changed_at
                FROM configuration_logs l
                LEFT JOIN camera_parameters p ON p.id = l.parameter_id
                LEFT JOIN users u ON u.id = l.changed_by
                WHERE l.camera_id = :camera_id
                  AND l.parameter_id = ANY(:param_ids)
                  AND (COALESCE(l.scope, 'default') = 'default' OR l.target_user_id = :caller_id)
                ORDER BY l.changed_at DESC, l.id DESC
                LIMIT :limit
                """
            ),
            {"camera_id": camera_id, "param_ids": allowed_param_ids, "caller_id": user_id, "limit": eff_limit},
        ).mappings().all()
    else:
        rows = db.execute(
            text(
                """
                SELECT l.id, l.camera_id, l.parameter_id, p.name AS parameter_name, p.key AS parameter_key,
                       l.changed_by, u.username AS changed_by_username,
                       COALESCE(l.scope, 'default') AS scope,
                       l.target_user_id,
                       l.old_value, l.new_value, l.changed_at
                FROM configuration_logs l
                LEFT JOIN camera_parameters p ON p.id = l.parameter_id
                LEFT JOIN users u ON u.id = l.changed_by
                WHERE l.camera_id = :camera_id
                  AND COALESCE(l.scope, 'default') = 'default'
                ORDER BY l.changed_at DESC, l.id DESC
                LIMIT :limit
                """
            ),
            {"camera_id": camera_id, "limit": eff_limit},
        ).mappings().all()

    return {
        "camera_id": camera_id,
        "total": len(rows),
        "history": [dict(r) for r in rows],
    }


# ---------------------------------------------------------------------------
# Admin management endpoints
# These endpoints expose the same management views as Super Admin while
# deliberately omitting parameter creation. Admin may edit existing parameter
# definitions, manage Admin role policies, and manage per-user permissions.
# ---------------------------------------------------------------------------

class AdminParameterDefinitionUpdate(BaseModel):
    name: str | None = None
    description: str | None = None
    parameter_type_id: int | None = None
    default_value: Any = None
    validation_rules: dict[str, Any] | None = None
    options: list[Any] | None = None
    is_active: bool | None = None


class AdminParameterPolicyUpdate(BaseModel):
    role: str = "admin"
    can_view: bool
    can_edit: bool


class AdminCameraPermissionUpdate(BaseModel):
    user_id: int = Field(gt=0)
    camera_id: int = Field(gt=0)
    parameter_id: int = Field(gt=0)
    access_level: str


@router.get("/admin/parameter-library")
def get_admin_parameter_library(
    db: Session = Depends(get_db),
    current_user: Any = Depends(get_current_admin),
):
    """Return all parameter definitions for Admin's read/edit library view."""
    rows = db.execute(
        text(
            """
            SELECT p.id, p.name, p.key, p.description, p.parameter_type_id,
                   p.default_value, p.validation_rules, p.options, p.is_active,
                   t.name AS type_name, t.control_type,
                   t.configuration_schema, t.is_active AS type_is_active
            FROM camera_parameters p
            JOIN parameter_types t ON t.id = p.parameter_type_id
            ORDER BY p.id
            """
        )
    ).mappings().all()
    return {"total": len(rows), "parameters": [dict(row) for row in rows]}


@router.get("/admin/parameter-types")
def get_admin_parameter_types(
    db: Session = Depends(get_db),
    current_user: Any = Depends(get_current_admin),
):
    """Read existing parameter types; Admin cannot create or modify types."""
    rows = db.execute(
        text(
            """
            SELECT id, name, control_type, description,
                   configuration_schema, is_active
            FROM parameter_types
            ORDER BY id
            """
        )
    ).mappings().all()
    return {"total": len(rows), "types": [dict(row) for row in rows]}


@router.patch("/admin/parameters/{parameter_id}")
def update_admin_parameter_definition(
    parameter_id: int,
    payload: AdminParameterDefinitionUpdate,
    db: Session = Depends(get_db),
    current_user: Any = Depends(get_current_super_admin),
):
    """Legacy compatibility alias: editing global parameter definitions is Super Admin only."""
    values = payload.model_dump(exclude_unset=True)
    update_parameter_definition(db, parameter_id, values)
    return {
        "message": "Parameter definition updated successfully",
        "parameter_id": parameter_id,
    }


@router.patch("/admin/parameters/{parameter_id}/activate")
def activate_admin_parameter_definition(
    parameter_id: int,
    db: Session = Depends(get_db),
    current_user: Any = Depends(get_current_super_admin),
):
    """Legacy compatibility alias: activating global parameter definitions is Super Admin only."""
    set_parameter_active_state(db, parameter_id, is_active=True)
    return {"message": "Parameter activated successfully", "parameter_id": parameter_id}


@router.patch("/admin/parameters/{parameter_id}/deactivate")
def deactivate_admin_parameter_definition(
    parameter_id: int,
    db: Session = Depends(get_db),
    current_user: Any = Depends(get_current_super_admin),
):
    """Legacy compatibility alias: deactivating global parameter definitions is Super Admin only."""
    set_parameter_active_state(db, parameter_id, is_active=False)
    return {"message": "Parameter deactivated successfully", "parameter_id": parameter_id}


@router.get("/admin/policies")
def get_admin_role_policies(
    db: Session = Depends(get_db),
    current_user: Any = Depends(get_current_super_admin),
):
    """Legacy route retained for compatibility; only Super Admin may read policies."""

    rows = db.execute(
        text(
            """
            SELECT parameter_id, role, can_view, can_edit
            FROM parameter_access_policies
            WHERE role = 'admin'
            ORDER BY parameter_id
            """
        )
    ).mappings().all()
    return {"total": len(rows), "policies": [dict(row) for row in rows]}


@router.put("/admin/policies/{parameter_id}")
def update_admin_role_policy(
    parameter_id: int,
    payload: AdminParameterPolicyUpdate,
    db: Session = Depends(get_db),
    current_user: Any = Depends(get_current_super_admin),
):
    if payload.role != "admin":
        raise HTTPException(status_code=403, detail="Only the Admin role policy can be managed here")

    parameter_exists = db.execute(
        text("SELECT 1 FROM camera_parameters WHERE id = :parameter_id"),
        {"parameter_id": parameter_id},
    ).first()
    if not parameter_exists:
        raise HTTPException(status_code=404, detail="Parameter definition not found")

    try:
        updated = db.execute(
            text(
                """
                UPDATE parameter_access_policies
                SET can_view = TRUE,
                    can_edit = :can_edit,
                    updated_by = :updated_by,
                    updated_at = NOW()
                WHERE parameter_id = :parameter_id AND role = 'admin'
                """
            ),
            {
                "parameter_id": parameter_id,
                "can_edit": payload.can_edit,
                "updated_by": getattr(current_user, "id", None),
            },
        )
        if updated.rowcount == 0:
            db.execute(
                text(
                    """
                    INSERT INTO parameter_access_policies
                        (parameter_id, role, can_view, can_edit, updated_by)
                    VALUES (:parameter_id, 'admin', TRUE, :can_edit, :updated_by)
                    """
                ),
                {
                    "parameter_id": parameter_id,
                    "can_edit": payload.can_edit,
                    "updated_by": getattr(current_user, "id", None),
                },
            )
        db.commit()
    except Exception:
        db.rollback()
        raise HTTPException(status_code=500, detail="Unable to save Admin role access policy")
    return {"message": "Admin role access policy saved successfully", "parameter_id": parameter_id}


@router.get("/admin/camera-permissions")
def get_admin_camera_permissions(
    db: Session = Depends(get_db),
    current_user: Any = Depends(get_current_admin),
):
    rows = db.execute(
        text(
            """
            SELECT user_id, camera_id, parameter_id, access_level
            FROM camera_parameter_permissions
            ORDER BY user_id, camera_id, parameter_id
            """
        )
    ).mappings().all()
    return {"total": len(rows), "permissions": [dict(row) for row in rows]}


@router.put("/admin/camera-permissions")
def update_admin_camera_permission(
    payload: AdminCameraPermissionUpdate,
    db: Session = Depends(get_db),
    current_user: Any = Depends(get_current_admin),
):
    _check_admin_camera_scope(db, current_user, payload.camera_id)
    if payload.access_level not in {"edit", "view", "none"}:
        raise HTTPException(status_code=422, detail="Normal user access must be edit, view, or none")

    upsert_user_camera_permissions(
        db=db,
        user_id=payload.user_id,
        camera_id=payload.camera_id,
        items=[
            CameraParameterPermissionItem(
                parameter_id=payload.parameter_id,
                access_level=payload.access_level,
            )
        ],
        granted_by=getattr(current_user, "id", None),
    )
    return {"message": "User parameter permission saved successfully"}


@router.put("/admin/camera-permissions/bulk")
def update_admin_camera_permissions_bulk(
    payload: BulkCameraParameterPermissionUpdate,
    db: Session = Depends(get_db),
    current_user: Any = Depends(get_current_admin),
):
    _check_admin_camera_scope(db, current_user, payload.camera_id)
    saved = upsert_user_camera_permissions(
        db=db,
        user_id=payload.user_id,
        camera_id=payload.camera_id,
        items=payload.permissions,
        granted_by=getattr(current_user, "id", None),
        replace_all=payload.replace_all,
    )
    msg = (
        "All user parameter permissions cleared (set to No access)"
        if len(saved) == 0 and payload.replace_all
        else f"Saved {len(saved)} user parameter permission(s) successfully"
    )
    return {
        "message": msg,
        "updated_count": len(saved),
        "user_id": payload.user_id,
        "camera_id": payload.camera_id,
    }
