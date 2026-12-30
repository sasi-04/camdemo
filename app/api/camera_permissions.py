from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.dependencies import get_db, get_current_super_admin
from app.models.user import User
from app.models.camera import Camera
from app.models.camera_assignment import CameraAssignment
from app.models.camera_parameter import CameraParameter
from app.models.camera_parameter_assignment import CameraParameterAssignment
from app.models.camera_parameter_permission import CameraParameterPermission
from app.models.parameter_type import ParameterType
from app.schemas.super_admin import (
    BulkCameraParameterPermissionUpdate,
    CameraParameterPermissionItem,
    CameraParameterPermissionUpdate,
)
from app.services import event_bus
from app.services.audit_service import record_assignment_audit

router = APIRouter()


def upsert_user_camera_permissions(
    db: Session,
    user_id: int,
    camera_id: int,
    items: list[CameraParameterPermissionItem],
    granted_by: int,
    replace_all: bool = False,
) -> list[CameraParameterPermission]:
    """Validate and upsert per-user, per-camera, per-parameter permissions.

    Individual user permissions are independent of role-level policies and
    support 'edit', 'view', and 'none'. When replace_all is True, any omitted
    parameter permissions for this user and camera are removed (resetting them
    to default No access). Every change is recorded in assignment_audit_logs.
    """
    user = db.query(User).filter(User.id == user_id).first()
    if not user or user.role != "user":
        raise HTTPException(404, "Normal user not found")

    camera = db.query(Camera).filter(Camera.id == camera_id).first()
    if not camera:
        raise HTTPException(404, "Camera not found")
    if not camera.is_active:
        raise HTTPException(403, "Camera is inactive")

    camera_allocation = (
        db.query(CameraAssignment)
        .filter(
            CameraAssignment.user_id == user_id,
            CameraAssignment.camera_id == camera_id,
            CameraAssignment.status == "allocated",
        )
        .first()
    )
    if not camera_allocation:
        raise HTTPException(403, "This camera is not allocated to the selected user")

    if getattr(camera, "bus_id", None) is not None:
        from app.services import admin_operations_service

        scope_ok, scope_reason = admin_operations_service.check_inspector_camera_fleet_scope(
            db, user_id, camera_id
        )
        if not scope_ok:
            raise HTTPException(403, scope_reason or "Camera is outside the user's assigned route/bus hierarchy")

    # Deduplicate parameter entries, keeping the last supplied access_level.
    deduped: dict[int, str] = {}
    for item in items:
        if item.access_level not in ("edit", "view", "none"):
            raise HTTPException(422, "Normal user access must be edit, view, or none")
        deduped[item.parameter_id] = item.access_level

    param_ids = list(deduped.keys())
    saved_records: list[CameraParameterPermission] = []

    if param_ids:
        active_params = (
            db.query(CameraParameter.id)
            .join(ParameterType, ParameterType.id == CameraParameter.parameter_type_id)
            .filter(
                CameraParameter.id.in_(param_ids),
                CameraParameter.is_active.is_(True),
                ParameterType.is_active.is_(True),
            )
            .all()
        )
        active_param_ids = {row.id for row in active_params}
        if active_param_ids != set(param_ids):
            raise HTTPException(404, "One or more active parameters were not found")

        assigned_rows = (
            db.query(CameraParameterAssignment.parameter_id)
            .filter(
                CameraParameterAssignment.camera_id == camera_id,
                CameraParameterAssignment.parameter_id.in_(param_ids),
            )
            .all()
        )
        assigned_param_ids = {row.parameter_id for row in assigned_rows}
        if assigned_param_ids != set(param_ids):
            raise HTTPException(
                403,
                "One or more parameters are not assigned to the selected camera",
            )

        existing = (
            db.query(CameraParameterPermission)
            .filter(
                CameraParameterPermission.user_id == user_id,
                CameraParameterPermission.camera_id == camera_id,
                CameraParameterPermission.parameter_id.in_(param_ids),
            )
            .all()
        )
        existing_by_param = {perm.parameter_id: perm for perm in existing}

        for parameter_id, access_level in deduped.items():
            permission = existing_by_param.get(parameter_id)
            if permission:
                permission.access_level = access_level
                permission.granted_by = granted_by
            else:
                permission = CameraParameterPermission(
                    user_id=user_id,
                    camera_id=camera_id,
                    parameter_id=parameter_id,
                    access_level=access_level,
                    granted_by=granted_by,
                )
                db.add(permission)
            saved_records.append(permission)

    if replace_all:
        delete_query = db.query(CameraParameterPermission).filter(
            CameraParameterPermission.user_id == user_id,
            CameraParameterPermission.camera_id == camera_id,
        )
        if param_ids:
            delete_query = delete_query.filter(
                ~CameraParameterPermission.parameter_id.in_(param_ids)
            )
        delete_query.delete(synchronize_session=False)

    record_assignment_audit(
        db,
        actor_user_id=granted_by,
        target_user_id=user_id,
        camera_id=camera_id,
        action="permission_cleared" if (replace_all and not param_ids) else "permission_updated",
        parameter_ids=param_ids,
        details={
            "permissions": {str(pid): lvl for pid, lvl in deduped.items()},
            "replace_all": bool(replace_all),
        },
    )

    try:
        db.commit()
        for record in saved_records:
            db.refresh(record)
    except Exception:
        db.rollback()
        raise HTTPException(500, "Unable to save camera permission")

    event_bus.publish_event(
        "camera.permissions_updated",
        {
            "user_id": user_id,
            "camera_id": camera_id,
            "parameter_ids": param_ids,
        },
        roles=["super_admin", "admin", "user"],
        target_user_id=user_id,
    )

    return saved_records


@router.get("/camera-permissions")
def list_permissions(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin)
):
    permissions = (
        db.query(CameraParameterPermission)
        .order_by(
            CameraParameterPermission.user_id,
            CameraParameterPermission.camera_id,
            CameraParameterPermission.parameter_id,
        )
        .all()
    )

    return {
        "total": len(permissions),
        "permissions": [
            {
                "id": p.id,
                "user_id": p.user_id,
                "camera_id": p.camera_id,
                "parameter_id": p.parameter_id,
                "access_level": p.access_level
            }
            for p in permissions
        ]
    }


@router.put("/camera-permissions")
def set_permission(
    data: CameraParameterPermissionUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin)
):
    saved = upsert_user_camera_permissions(
        db=db,
        user_id=data.user_id,
        camera_id=data.camera_id,
        items=[
            CameraParameterPermissionItem(
                parameter_id=data.parameter_id,
                access_level=data.access_level,
            )
        ],
        granted_by=current_user.id,
    )
    permission = saved[0]

    return {
        "message": "Camera permission saved successfully",
        "user_id": permission.user_id,
        "camera_id": permission.camera_id,
        "parameter_id": permission.parameter_id,
        "access_level": permission.access_level
    }


@router.put("/camera-permissions/bulk")
def set_permissions_bulk(
    data: BulkCameraParameterPermissionUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin)
):
    saved = upsert_user_camera_permissions(
        db=db,
        user_id=data.user_id,
        camera_id=data.camera_id,
        items=data.permissions,
        granted_by=current_user.id,
        replace_all=data.replace_all,
    )

    msg = (
        "All user parameter permissions cleared (set to No access)"
        if len(saved) == 0 and data.replace_all
        else f"Saved {len(saved)} user parameter permission(s) successfully"
    )
    return {
        "message": msg,
        "updated_count": len(saved),
        "user_id": data.user_id,
        "camera_id": data.camera_id,
        "permissions": [
            {
                "parameter_id": p.parameter_id,
                "access_level": p.access_level,
            }
            for p in saved
        ],
    }
