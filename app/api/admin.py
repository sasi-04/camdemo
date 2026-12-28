
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.dependencies import get_db, get_current_admin
from app.models.admin_camera_assignment import AdminCameraAssignment
from app.models.user import User
from app.models.camera import Camera
from app.models.camera_assignment import CameraAssignment
from app.models.camera_parameter_permission import CameraParameterPermission
from app.services import camera_health_service, event_bus, mqtt_client
from app.services.audit_service import record_assignment_audit
from app.services.camera_relay import camera_relay_hub
from app.services.cloudflare_stream import stream_token_store


router = APIRouter()


def _get_admin_scoped_camera_ids(db: Session, admin: User) -> set[int] | None:
    """Return None for super_admin (unrestricted), or explicit set for admin (fail-closed!)."""
    if admin.role == "super_admin":
        return None
    rows = (
        db.query(AdminCameraAssignment.camera_id)
        .filter(AdminCameraAssignment.admin_id == admin.id)
        .all()
    )
    return {int(r.camera_id) for r in rows}


def _require_admin_camera_access(db: Session, admin: User, camera_id: int) -> None:
    scoped = _get_admin_scoped_camera_ids(db, admin)
    if scoped is not None and int(camera_id) not in scoped:
        raise HTTPException(status_code=403, detail="Camera is outside your assigned Admin scope")


# ==========================================
# REQUEST SCHEMA
# ==========================================

class CameraAllocationRequest(BaseModel):
    camera_ids: list[int] = Field(min_length=1)


# ==========================================
# 1. VIEW ALL REGISTERED USERS
# ==========================================

@router.get("/users")
def get_all_users(
    page: Optional[int] = Query(default=None, ge=1),
    limit: Optional[int] = Query(default=None, ge=1, le=200),
    search: Optional[str] = Query(default=None),
    role: Optional[str] = Query(default=None),
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin)
):
    query = db.query(User)
    if search:
        term = f"%{search.strip().lower()}%"
        query = query.filter(
            func.lower(User.username).like(term) | func.lower(User.full_name).like(term)
        )
    if role:
        query = query.filter(User.role == role)

    total = query.count()
    query = query.order_by(User.id.desc())
    if page is not None or limit is not None:
        eff_page = page or 1
        eff_limit = limit or 20
        query = query.offset((eff_page - 1) * eff_limit).limit(eff_limit)

    users = query.all()

    return {
        "total_users": total,
        "page": page or 1,
        "limit": limit or total,
        "users": [
            {
                "id": user.id,
                "username": user.username,
                "full_name": user.full_name,
                "phone_number": user.phone_number,
                "age": user.age,
                "role": user.role,
                "is_active": getattr(user, "is_active", True),
            }
            for user in users
        ]
    }


# ==========================================
# 2. VIEW ALL CAMERAS
# ==========================================

@router.get("/cameras")
def get_all_cameras(
    page: Optional[int] = Query(default=None, ge=1),
    limit: Optional[int] = Query(default=None, ge=1, le=200),
    search: Optional[str] = Query(default=None),
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin)
):
    query = db.query(Camera)
    scoped_ids = _get_admin_scoped_camera_ids(db, admin)
    if scoped_ids is not None:
        if not scoped_ids:
            return {"total_cameras": 0, "page": page or 1, "limit": limit or 0, "cameras": []}
        query = query.filter(Camera.id.in_(list(scoped_ids)))

    if search:
        term = f"%{search.strip().lower()}%"
        query = query.filter(func.lower(Camera.camera_name).like(term))

    total = query.count()
    query = query.order_by(Camera.id)
    if page is not None or limit is not None:
        eff_page = page or 1
        eff_limit = limit or 20
        query = query.offset((eff_page - 1) * eff_limit).limit(eff_limit)

    cameras = query.all()
    camera_rows = []
    for camera in cameras:
        transport_mode = getattr(camera, "transport_mode", "relay") or "relay"
        stream_health = camera_health_service.get_camera_stream_health(camera, db=db)
        # Never report a relay camera as Online when no heartbeat has ever been received or heartbeat is stale.
        if transport_mode == "relay":
            effective_online = bool(stream_health.get("is_online"))
        else:
            effective_online = bool(getattr(camera, "is_online", False))
        camera_rows.append(
            {
                "id": camera.id,
                "camera_name": camera.camera_name,
                "ip_address": getattr(camera, "ip_address", None),
                "stream_url": None if transport_mode == "relay" else getattr(camera, "stream_url", None),
                "device_identifier": getattr(camera, "device_identifier", None),
                "device_type": getattr(camera, "device_type", None),
                "source_type": getattr(camera, "source_type", "usb"),
                "connection_method": getattr(camera, "connection_method", "agent_relay"),
                "lifecycle_status": getattr(camera, "lifecycle_status", "ACTIVE"),
                "network_port": getattr(camera, "network_port", None),
                "rtsp_path": getattr(camera, "rtsp_path", None),
                "onvif_port": getattr(camera, "onvif_port", None),
                "has_credentials": bool(getattr(camera, "encrypted_credentials", None)),
                "cf_hostname": getattr(camera, "cf_hostname", None),
                "verified_at": getattr(camera, "verified_at", None),
                "verified_by": getattr(camera, "verified_by", None),
                "active_viewers": len(camera_relay_hub.get_camera_viewers(camera.id)),
                "stream_started_by_admin": bool(stream_health.get("stream_started_by_admin")),
                "transport_mode": transport_mode,
                "hardware_capabilities": getattr(camera, "hardware_capabilities", None) or {},
                "is_active": camera.is_active,
                "is_online": effective_online,
                "last_heartbeat_at": stream_health.get("last_heartbeat_at") or getattr(camera, "last_heartbeat_at", None),
                "last_message_at": getattr(camera, "last_message_at", None),
                "last_error": stream_health.get("error") or getattr(camera, "last_error", None),
                "stream_health": stream_health,
            }
        )

    return {
        "total_cameras": total,
        "page": page or 1,
        "limit": limit or total,
        "cameras": camera_rows,
    }


@router.get("/cameras/{camera_id}/stream-health")
def get_camera_stream_health_endpoint(
    camera_id: int,
    force: bool = Query(default=False),
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    """Run a live health check against the registered camera's HTTP(S) stream endpoint."""
    camera = db.query(Camera).filter(Camera.id == camera_id).first()
    if not camera:
        raise HTTPException(status_code=404, detail="Camera not found")
    _require_admin_camera_access(db, admin, camera.id)
    health = camera_health_service.get_camera_stream_health(camera, db=db, force=force)
    transport_mode = getattr(camera, "transport_mode", "relay") or "relay"
    return {
        "camera_id": camera.id,
        "camera_name": camera.camera_name,
        "is_active": camera.is_active,
        "is_online": camera.is_online,
        "transport_mode": transport_mode,
        "stream_url": None if transport_mode == "relay" else camera.stream_url,
        "stream_health": health,
    }


# ==========================================
# 3. VIEW A USER'S CAMERA ASSIGNMENTS
# ==========================================

@router.get("/users/{user_id}/cameras")
def get_user_cameras(
    user_id: int,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin)
):
    user = db.query(User).filter(
        User.id == user_id
    ).first()

    if not user:
        raise HTTPException(
            status_code=404,
            detail="User not found"
        )

    assignments_q = db.query(CameraAssignment).filter(
        CameraAssignment.user_id == user_id
    )
    scoped_ids = _get_admin_scoped_camera_ids(db, admin)
    if scoped_ids is not None:
        if not scoped_ids:
            return {"user_id": user.id, "username": user.username, "assignments": []}
        assignments_q = assignments_q.filter(CameraAssignment.camera_id.in_(list(scoped_ids)))
    assignments = assignments_q.order_by(CameraAssignment.camera_id).all()

    return {
        "user_id": user.id,
        "username": user.username,
        "assignments": [
            {
                "assignment_id": assignment.id,
                "camera_id": assignment.camera_id,
                "camera_name": assignment.camera.camera_name,
                "is_active": assignment.camera.is_active,
                "status": assignment.status,
                "assigned_at": assignment.assigned_at,
                "updated_at": assignment.updated_at
            }
            for assignment in assignments
        ]
    }


# ==========================================
# 4. ALLOCATE ONE OR MULTIPLE CAMERAS
# ==========================================

@router.post("/users/{user_id}/cameras")
def allocate_cameras(
    user_id: int,
    data: CameraAllocationRequest,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin)
):
    user = db.query(User).filter(
        User.id == user_id
    ).first()

    if not user:
        raise HTTPException(
            status_code=404,
            detail="User not found"
        )

    if user.role != "user":
        raise HTTPException(
            status_code=400,
            detail="Cameras can only be allocated to normal users"
        )

    camera_ids = list(dict.fromkeys(data.camera_ids))
    scoped_ids = _get_admin_scoped_camera_ids(db, admin)
    if scoped_ids is not None and not set(camera_ids).issubset(scoped_ids):
        raise HTTPException(status_code=403, detail="One or more cameras are outside your assigned Admin scope")

    cameras = db.query(Camera).filter(
        Camera.id.in_(camera_ids)
    ).all()

    if len(cameras) != len(camera_ids):
        raise HTTPException(
            status_code=404,
            detail="One or more cameras do not exist"
        )

    inactive_cameras = [
        camera.camera_name
        for camera in cameras
        if not camera.is_active
    ]

    if inactive_cameras:
        raise HTTPException(
            status_code=400,
            detail=f"Inactive cameras cannot be allocated: {inactive_cameras}"
        )

    try:
        for camera in cameras:
            if (getattr(camera, "lifecycle_status", "ACTIVE") or "ACTIVE") == "ACTIVE":
                camera.lifecycle_status = "ASSIGNED"
        for camera_id in camera_ids:
            existing_rows = db.query(CameraAssignment).filter(
                CameraAssignment.user_id == user_id,
                CameraAssignment.camera_id == camera_id
            ).all()

            if existing_rows:
                for row in existing_rows:
                    row.status = "allocated"
            else:
                # Create a new assignment
                assignment = CameraAssignment(
                    user_id=user_id,
                    camera_id=camera_id,
                    status="allocated"
                )
                db.add(assignment)

            record_assignment_audit(
                db,
                actor_user_id=admin.id,
                target_user_id=user_id,
                camera_id=camera_id,
                action="camera_assigned",
                details={"status": "allocated"},
            )

        db.commit()

    except Exception:
        db.rollback()
        raise

    for cid in camera_ids:
        event_bus.publish_event(
            "camera.assignment_changed",
            {"camera_id": cid, "user_id": user_id, "status": "allocated"},
            roles=["super_admin", "admin", "user"],
            target_user_id=user_id,
        )

    return {
        "message": "Camera allocation completed successfully",
        "user_id": user_id,
        "camera_ids": camera_ids
    }


# ==========================================
# 5. BLOCK A CAMERA FOR ONE USER
# ==========================================

@router.patch("/users/{user_id}/cameras/{camera_id}/block")
async def block_user_camera(
    user_id: int,
    camera_id: int,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin)
):
    _require_admin_camera_access(db, admin, camera_id)
    assignments = db.query(CameraAssignment).filter(
        CameraAssignment.user_id == user_id,
        CameraAssignment.camera_id == camera_id
    ).all()

    if not assignments:
        raise HTTPException(
            status_code=404,
            detail="Camera assignment not found for this user"
        )

    for assignment in assignments:
        assignment.status = "blocked"

    record_assignment_audit(
        db,
        actor_user_id=admin.id,
        target_user_id=user_id,
        camera_id=camera_id,
        action="camera_blocked",
        details={"status": "blocked"},
    )

    try:
        db.commit()
    except Exception:
        db.rollback()
        raise

    await camera_relay_hub.disconnect_user_camera_viewers(user_id, camera_id)
    stream_token_store.revoke(camera_id=camera_id, user_id=user_id)
    event_bus.publish_event(
        "camera.assignment_changed",
        {"camera_id": camera_id, "user_id": user_id, "status": "blocked"},
        roles=["super_admin", "admin", "user"],
        target_user_id=user_id,
    )

    return {
        "message": "Camera blocked successfully for this user",
        "user_id": user_id,
        "camera_id": camera_id,
        "status": "blocked"
    }


# ==========================================
# 6. UNBLOCK A CAMERA FOR ONE USER
# ==========================================

@router.patch("/users/{user_id}/cameras/{camera_id}/unblock")
def unblock_user_camera(
    user_id: int,
    camera_id: int,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin)
):
    _require_admin_camera_access(db, admin, camera_id)
    camera = db.query(Camera).filter(Camera.id == camera_id).first()
    if not camera:
        raise HTTPException(status_code=404, detail="Camera not found")
    if not camera.is_active:
        raise HTTPException(status_code=400, detail="Inactive cameras cannot be unblocked")

    assignments = db.query(CameraAssignment).filter(
        CameraAssignment.user_id == user_id,
        CameraAssignment.camera_id == camera_id
    ).all()

    if not assignments:
        raise HTTPException(
            status_code=404,
            detail="Camera assignment not found for this user"
        )

    for assignment in assignments:
        assignment.status = "allocated"

    record_assignment_audit(
        db,
        actor_user_id=admin.id,
        target_user_id=user_id,
        camera_id=camera_id,
        action="camera_unblocked",
        details={"status": "allocated"},
    )

    try:
        db.commit()
    except Exception:
        db.rollback()
        raise

    event_bus.publish_event(
        "camera.assignment_changed",
        {"camera_id": camera_id, "user_id": user_id, "status": "allocated"},
        roles=["super_admin", "admin", "user"],
        target_user_id=user_id,
    )

    return {
        "message": "Camera unblocked successfully for this user",
        "user_id": user_id,
        "camera_id": camera_id,
        "status": "allocated"
    }


# ==========================================
# 6b. REVOKE A CAMERA ASSIGNMENT FOR ONE USER
# ==========================================

@router.delete("/users/{user_id}/cameras/{camera_id}")
async def revoke_user_camera(
    user_id: int,
    camera_id: int,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin)
):
    _require_admin_camera_access(db, admin, camera_id)
    deleted_assignments = (
        db.query(CameraAssignment)
        .filter(
            CameraAssignment.user_id == user_id,
            CameraAssignment.camera_id == camera_id,
        )
        .delete(synchronize_session=False)
    )
    if deleted_assignments == 0:
        raise HTTPException(status_code=404, detail="Camera assignment not found for this user")

    cleared_perms = (
        db.query(CameraParameterPermission)
        .filter(
            CameraParameterPermission.user_id == user_id,
            CameraParameterPermission.camera_id == camera_id,
        )
        .delete(synchronize_session=False)
    )
    record_assignment_audit(
        db,
        actor_user_id=admin.id,
        target_user_id=user_id,
        camera_id=camera_id,
        action="camera_revoked",
        details={"cleared_permissions": int(cleared_perms)},
    )
    try:
        db.commit()
    except Exception:
        db.rollback()
        raise

    await camera_relay_hub.disconnect_user_camera_viewers(user_id, camera_id)
    stream_token_store.revoke(camera_id=camera_id, user_id=user_id)
    event_bus.publish_event(
        "camera.assignment_changed",
        {"camera_id": camera_id, "user_id": user_id, "status": "revoked"},
        roles=["super_admin", "admin", "user"],
        target_user_id=user_id,
    )

    return {
        "message": "Camera assignment revoked and associated parameter permissions cleared",
        "user_id": user_id,
        "camera_id": camera_id,
        "cleared_permissions": int(cleared_perms),
    }


# ==========================================
# 7. MANUAL MQTT DISCONNECT / RECONNECT
# ==========================================

@router.post("/mqtt/disconnect")
def manual_disconnect_mqtt(
    admin: User = Depends(get_current_admin),
):
    """Manually disconnect the MQTT subscriber and prevent automatic reconnection."""
    status = mqtt_client.disconnect_mqtt()
    return {
        "message": "MQTT client manually disconnected",
        "mqtt": status,
    }


@router.post("/mqtt/reconnect")
def manual_reconnect_mqtt(
    admin: User = Depends(get_current_admin),
):
    """Safely reconnect/restart the MQTT subscriber using existing configuration."""
    status = mqtt_client.reconnect_mqtt()
    return {
        "message": "MQTT client reconnect initiated",
        "mqtt": status,
    }
