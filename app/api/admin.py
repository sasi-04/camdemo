
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from pwdlib import PasswordHash
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.dependencies import get_db, get_current_admin
from app.models.admin_camera_assignment import AdminCameraAssignment
from app.models.assignment_audit_log import AssignmentAuditLog
from app.models.configuration_log import ConfigurationLog
from app.models.refresh_token import RefreshToken
from app.models.user import User
from app.models.camera import Camera
from app.models.camera_assignment import CameraAssignment
from app.models.camera_parameter import CameraParameter
from app.models.camera_parameter_permission import CameraParameterPermission
from app.services import alert_service, camera_health_service, event_bus, mqtt_client
from app.services.audit_service import record_assignment_audit
from app.services.camera_relay import camera_relay_hub
from app.services.cloudflare_stream import stream_token_store

_password_hash = PasswordHash.recommended()


router = APIRouter()


def _get_admin_scoped_camera_ids(db: Session, admin: User) -> set[int] | None:
    """Centralized default RBAC: both Super Admin and Admin receive full operational
    access to all registered cameras by default (no manual per-camera scope needed)."""
    if admin.role in ("super_admin", "admin"):
        return None
    return set()


def _require_admin_camera_access(db: Session, admin: User, camera_id: int) -> None:
    """Authorized Admin / Super Admin accounts have full operational camera access."""
    if admin.role in ("super_admin", "admin"):
        return
    raise HTTPException(status_code=403, detail="Administrator access required")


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
    # Strict RBAC: Admin manages Normal Users only; never expose Admin or Super Admin accounts.
    if admin.role != "super_admin":
        query = query.filter(User.role == "user")
    if search:
        term = f"%{search.strip().lower()}%"
        query = query.filter(
            func.lower(User.username).like(term) | func.lower(User.full_name).like(term)
        )
    if role:
        if admin.role != "super_admin" and role != "user":
            return {"total_users": 0, "page": page or 1, "limit": limit or 0, "users": []}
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


# ==========================================
# 8. ADMIN OVERVIEW, SCOPED USER CRUD, CAMERA OPS & IMMUTABLE AUDIT HISTORY
# ==========================================

class AdminManagedUserCreate(BaseModel):
    username: str = Field(min_length=3, max_length=50)
    password: str = Field(min_length=6, max_length=128)
    full_name: str = Field(min_length=2, max_length=100)
    phone_number: str = Field(min_length=7, max_length=20)
    age: int = Field(ge=1, le=120)
    role: str = Field(default="user")


class AdminManagedUserUpdate(BaseModel):
    full_name: Optional[str] = Field(default=None, min_length=2, max_length=100)
    phone_number: Optional[str] = Field(default=None, min_length=7, max_length=20)
    age: Optional[int] = Field(default=None, ge=1, le=120)
    password: Optional[str] = Field(default=None, min_length=6, max_length=128)


class AdminUserActiveUpdate(BaseModel):
    is_active: bool


class AdminCameraUpdate(BaseModel):
    camera_name: Optional[str] = Field(default=None, min_length=2, max_length=80)
    ip_address: Optional[str] = Field(default=None, max_length=45)


class AdminCameraActiveUpdate(BaseModel):
    is_active: bool


@router.get("/overview")
def get_admin_overview(
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    """Return real role-scoped operational statistics for Admin / Super Admin Overview."""
    scoped_ids = _get_admin_scoped_camera_ids(db, admin)
    cam_q = db.query(Camera)
    if scoped_ids is not None:
        cam_q = cam_q.filter(Camera.id.in_(list(scoped_ids))) if scoped_ids else cam_q.filter(Camera.id == -1)
    cameras = cam_q.all()

    online_count = 0
    offline_count = 0
    active_streams = 0
    pending_verification = 0
    cameras_being_viewed = 0
    connection_failures = 0

    for cam in cameras:
        sh = camera_health_service.get_camera_stream_health(cam, db=None)
        is_relay = (getattr(cam, "transport_mode", "relay") or "relay") == "relay"
        is_online = bool(sh.get("is_online")) if is_relay else bool(getattr(cam, "is_online", False))
        if is_online and cam.is_active:
            online_count += 1
        else:
            offline_count += 1
        if sh.get("source_streaming") or sh.get("stream_started_by_admin"):
            active_streams += 1
        lifecycle = (getattr(cam, "lifecycle_status", "ACTIVE") or "ACTIVE").upper()
        if lifecycle in ("DRAFT", "CONNECTING", "ONLINE_PENDING_VERIFICATION"):
            pending_verification += 1
        if lifecycle == "CONNECTION_ERROR" or (not is_online and bool(getattr(cam, "last_error", None))):
            connection_failures += 1
        if len(camera_relay_hub.get_camera_viewers(cam.id)) > 0:
            cameras_being_viewed += 1

    user_q = db.query(User)
    if admin.role != "super_admin":
        user_q = user_q.filter(User.role == "user")
    total_managed_users = user_q.count()
    active_users = user_q.filter(User.is_active.is_(True)).count()

    alerts_res = alert_service.evaluate_alerts(db)
    raw_alerts = alerts_res.get("alerts") or []
    if scoped_ids is not None:
        # Filter alerts to avoid exposing Super Admin-only infrastructure details unnecessarily.
        allowed_cam_tokens = {f"cam-{cid}" for cid in scoped_ids} | {f"camera {cid}" for cid in scoped_ids}
        scoped_alerts = [
            a for a in raw_alerts
            if (
                str(a.get("source") or "").lower() in ("camera", "agent", "mqtt")
                and (
                    not a.get("camera_id")
                    or int(a.get("camera_id")) in scoped_ids
                    or any(tok in str(a.get("id") or "").lower() for tok in allowed_cam_tokens)
                )
            )
        ]
    else:
        scoped_alerts = raw_alerts

    return {
        "role": admin.role,
        "total_assigned_cameras": len(cameras),
        "online_cameras": online_count,
        "offline_cameras": offline_count,
        "active_streams": active_streams,
        "pending_verification_cameras": pending_verification,
        "total_managed_users": total_managed_users,
        "active_users": active_users,
        "cameras_being_viewed": cameras_being_viewed,
        "connection_failures": connection_failures,
        "agent_connected": camera_relay_hub.agent_connected,
        "recent_alerts": scoped_alerts[:10],
        "active_alert_count": len([a for a in scoped_alerts if not a.get("acknowledged")]),
    }


@router.post("/users", status_code=status.HTTP_201_CREATED)
def create_managed_user_by_admin(
    data: AdminManagedUserCreate,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    """Allow Admin to create Normal User accounts only (never Admin or Super Admin)."""
    if admin.role != "super_admin" and data.role != "user":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin can only create Normal User accounts.",
        )
    if data.role not in ("user", "admin", "super_admin"):
        raise HTTPException(status_code=422, detail="Invalid account role")
    clean_username = data.username.strip()
    if db.query(User).filter(func.lower(User.username) == clean_username.lower()).first():
        raise HTTPException(status_code=409, detail="Username already exists")

    user = User(
        username=clean_username,
        password_hash=_password_hash.hash(data.password),
        full_name=data.full_name.strip(),
        phone_number=data.phone_number.strip(),
        age=int(data.age),
        role=data.role if admin.role == "super_admin" else "user",
        is_active=True,
    )
    db.add(user)
    db.flush()
    record_assignment_audit(
        db,
        actor_user_id=admin.id,
        target_user_id=user.id,
        action="user_created",
        details={"username": user.username, "role": user.role},
    )
    db.commit()
    db.refresh(user)
    return {
        "message": f"User '{user.username}' created successfully",
        "user": {
            "id": user.id,
            "username": user.username,
            "full_name": user.full_name,
            "phone_number": user.phone_number,
            "age": user.age,
            "role": user.role,
            "is_active": user.is_active,
        },
    }


@router.patch("/users/{user_id}")
def update_managed_user_by_admin(
    user_id: int,
    data: AdminManagedUserUpdate,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    """Allow Admin to update Normal User details (never Admin or Super Admin accounts)."""
    target = db.query(User).filter(User.id == user_id).first()
    if not target:
        raise HTTPException(status_code=404, detail="User not found")
    if admin.role != "super_admin" and target.role != "user":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin cannot modify Admin or Super Admin accounts.",
        )

    updates = data.model_dump(exclude_unset=True)
    changed_fields: list[str] = []
    if "full_name" in updates and updates["full_name"] is not None:
        target.full_name = updates["full_name"].strip()
        changed_fields.append("full_name")
    if "phone_number" in updates and updates["phone_number"] is not None:
        target.phone_number = updates["phone_number"].strip()
        changed_fields.append("phone_number")
    if "age" in updates and updates["age"] is not None:
        target.age = int(updates["age"])
        changed_fields.append("age")
    if "password" in updates and updates["password"]:
        target.password_hash = _password_hash.hash(updates["password"])
        changed_fields.append("password_reset")

    record_assignment_audit(
        db,
        actor_user_id=admin.id,
        target_user_id=target.id,
        action="user_updated",
        details={"username": target.username, "fields": changed_fields},
    )
    db.commit()
    db.refresh(target)
    return {
        "message": f"User '{target.username}' updated successfully",
        "user": {
            "id": target.id,
            "username": target.username,
            "full_name": target.full_name,
            "phone_number": target.phone_number,
            "age": target.age,
            "role": target.role,
            "is_active": target.is_active,
        },
    }


@router.patch("/users/{user_id}/active")
async def set_managed_user_active_by_admin(
    user_id: int,
    data: AdminUserActiveUpdate,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    """Allow Admin to activate/deactivate Normal Users only."""
    target = db.query(User).filter(User.id == user_id).first()
    if not target:
        raise HTTPException(status_code=404, detail="User not found")
    if admin.role != "super_admin" and target.role != "user":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin cannot activate or deactivate Admin or Super Admin accounts.",
        )

    target.is_active = bool(data.is_active)
    if not target.is_active:
        db.query(RefreshToken).filter(
            RefreshToken.user_id == target.id,
            RefreshToken.revoked_at.is_(None),
        ).update({"revoked_at": datetime.now(timezone.utc)})
    record_assignment_audit(
        db,
        actor_user_id=admin.id,
        target_user_id=target.id,
        action="user_activated" if target.is_active else "user_deactivated",
        details={"username": target.username},
    )
    db.commit()

    if not target.is_active:
        await camera_relay_hub.disconnect_user_camera_viewers(target.id)
        stream_token_store.revoke(user_id=target.id)
    return {
        "message": f"User '{target.username}' {'activated' if target.is_active else 'deactivated'} successfully",
        "user_id": target.id,
        "is_active": target.is_active,
    }


@router.delete("/users/{user_id}")
async def delete_managed_user_by_admin(
    user_id: int,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    """Allow Admin to delete Normal User accounts only (never Admin or Super Admin)."""
    target = db.query(User).filter(User.id == user_id).first()
    if not target:
        raise HTTPException(status_code=404, detail="User not found")
    if admin.role != "super_admin" and target.role != "user":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin cannot delete Admin or Super Admin accounts.",
        )
    if target.id == admin.id:
        raise HTTPException(status_code=400, detail="You cannot delete your own account.")

    deleted_username = target.username
    deleted_role = target.role
    await camera_relay_hub.disconnect_user_camera_viewers(target.id)
    stream_token_store.revoke(user_id=target.id)
    record_assignment_audit(
        db,
        actor_user_id=admin.id,
        target_user_id=None,
        action="user_deleted",
        details={"deleted_user_id": user_id, "username": deleted_username, "role": deleted_role},
    )
    db.delete(target)
    db.commit()
    return {
        "message": f"User '{deleted_username}' deleted successfully",
        "deleted_user_id": user_id,
        "username": deleted_username,
    }


@router.get("/users/{user_id}/activity")
def get_managed_user_activity(
    user_id: int,
    limit: int = Query(default=50, ge=1, le=200),
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    """Return scoped audit activity for a managed Normal User (never private parameter values)."""
    target = db.query(User).filter(User.id == user_id).first()
    if not target:
        raise HTTPException(status_code=404, detail="User not found")
    if admin.role != "super_admin" and target.role != "user":
        raise HTTPException(status_code=403, detail="Admin cannot inspect Admin or Super Admin activity.")

    scoped_ids = _get_admin_scoped_camera_ids(db, admin)
    q = db.query(AssignmentAuditLog).filter(AssignmentAuditLog.target_user_id == user_id)
    if scoped_ids is not None:
        if not scoped_ids:
            return {"user_id": user_id, "total": 0, "activity": []}
        q = q.filter(
            (AssignmentAuditLog.camera_id.is_(None))
            | (AssignmentAuditLog.camera_id.in_(list(scoped_ids)))
        )
    rows = q.order_by(AssignmentAuditLog.created_at.desc(), AssignmentAuditLog.id.desc()).limit(limit).all()
    return {
        "user_id": user_id,
        "username": target.username,
        "total": len(rows),
        "activity": [
            {
                "id": r.id,
                "action": r.action,
                "actor_user_id": r.actor_user_id,
                "camera_id": r.camera_id,
                "parameter_ids": r.parameter_ids or [],
                "details": r.details or {},
                "created_at": r.created_at,
            }
            for r in rows
        ],
    }


@router.patch("/cameras/{camera_id}")
def update_scoped_camera_by_admin(
    camera_id: int,
    data: AdminCameraUpdate,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    """Allow Admin to edit details only for cameras explicitly inside their assigned scope."""
    _require_admin_camera_access(db, admin, camera_id)
    camera = db.query(Camera).filter(Camera.id == camera_id).first()
    if not camera:
        raise HTTPException(status_code=404, detail="Camera not found")

    updates = data.model_dump(exclude_unset=True)
    if "camera_name" in updates and updates["camera_name"]:
        clean = updates["camera_name"].strip()
        dup = db.query(Camera).filter(func.lower(Camera.camera_name) == clean.lower(), Camera.id != camera_id).first()
        if dup:
            raise HTTPException(status_code=409, detail="Another camera already uses this name")
        camera.camera_name = clean
    if "ip_address" in updates:
        camera.ip_address = updates["ip_address"].strip() if updates["ip_address"] else None
    record_assignment_audit(
        db,
        actor_user_id=admin.id,
        camera_id=camera.id,
        action="camera_updated",
        details={"fields": list(updates.keys())},
    )
    db.commit()
    db.refresh(camera)
    payload = {
        "id": camera.id,
        "camera_name": camera.camera_name,
        "ip_address": camera.ip_address,
        "is_active": camera.is_active,
        "is_online": camera.is_online,
        "lifecycle_status": camera.lifecycle_status,
    }
    event_bus.publish_event("camera.updated", {"camera": payload}, roles=["super_admin", "admin", "user"])
    return {"message": f"Camera '{camera.camera_name}' updated", "camera": payload}


@router.patch("/cameras/{camera_id}/active")
async def set_scoped_camera_active_by_admin(
    camera_id: int,
    data: AdminCameraActiveUpdate,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    """Allow Admin to activate/deactivate a camera inside their assigned scope."""
    _require_admin_camera_access(db, admin, camera_id)
    camera = db.query(Camera).filter(Camera.id == camera_id).first()
    if not camera:
        raise HTTPException(status_code=404, detail="Camera not found")

    camera.is_active = bool(data.is_active)
    if not camera.is_active:
        camera.lifecycle_status = "DEACTIVATED"
        camera.is_online = False
    elif (camera.lifecycle_status or "").upper() == "DEACTIVATED":
        camera.lifecycle_status = "ACTIVE"

    record_assignment_audit(
        db,
        actor_user_id=admin.id,
        camera_id=camera.id,
        action="camera_activated" if camera.is_active else "camera_deactivated",
        details={"lifecycle_status": camera.lifecycle_status},
    )
    db.commit()
    db.refresh(camera)

    if not camera.is_active:
        await camera_relay_hub.disconnect_all_viewers(camera.id, reason="Camera deactivated")
        stream_token_store.revoke(camera_id=camera.id)

    payload = {
        "id": camera.id,
        "camera_name": camera.camera_name,
        "is_active": camera.is_active,
        "is_online": camera.is_online,
        "lifecycle_status": camera.lifecycle_status,
    }
    event_bus.publish_event("camera.updated", {"camera": payload}, roles=["super_admin", "admin", "user"])
    return {
        "message": f"Camera '{camera.camera_name}' {'activated' if camera.is_active else 'deactivated'}",
        "camera": payload,
    }


@router.post("/cameras/{camera_id}/verify")
def verify_scoped_camera_by_admin(
    camera_id: int,
    activate: bool = Query(default=True),
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    """Allow Admin to verify a camera inside their explicit assigned scope."""
    _require_admin_camera_access(db, admin, camera_id)
    camera = db.query(Camera).filter(Camera.id == camera_id).first()
    if not camera:
        raise HTTPException(status_code=404, detail="Camera not found")

    camera.verified_at = datetime.now(timezone.utc)
    camera.verified_by = admin.id
    camera.lifecycle_status = "ACTIVE" if activate else "VERIFIED"
    if activate:
        camera.is_active = True
    record_assignment_audit(
        db,
        actor_user_id=admin.id,
        camera_id=camera.id,
        action="camera_verified_activated" if activate else "camera_verified",
        details={"lifecycle_status": camera.lifecycle_status},
    )
    db.commit()
    db.refresh(camera)
    payload = {
        "id": camera.id,
        "camera_name": camera.camera_name,
        "is_active": camera.is_active,
        "is_online": camera.is_online,
        "lifecycle_status": camera.lifecycle_status,
        "verified_at": camera.verified_at,
    }
    event_bus.publish_event("camera.updated", {"camera": payload}, roles=["super_admin", "admin"])
    return {"message": f"Camera '{camera.camera_name}' verified", "camera": payload}


@router.get("/audit/history")
def get_admin_immutable_audit_history(
    limit: int = Query(default=100, ge=1, le=300),
    camera_id: Optional[int] = Query(default=None),
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    """Read-only, immutable operational audit history strictly scoped to Admin's authorized cameras.
    Never exposes private user parameter values."""
    scoped_ids = _get_admin_scoped_camera_ids(db, admin)
    if camera_id is not None:
        _require_admin_camera_access(db, admin, camera_id)

    aq = db.query(AssignmentAuditLog)
    cq = db.query(ConfigurationLog).filter(ConfigurationLog.scope == "default")

    if camera_id is not None:
        aq = aq.filter(AssignmentAuditLog.camera_id == camera_id)
        cq = cq.filter(ConfigurationLog.camera_id == camera_id)
    elif scoped_ids is not None:
        if not scoped_ids:
            return {"total": 0, "events": []}
        aq = aq.filter(AssignmentAuditLog.camera_id.in_(list(scoped_ids)))
        cq = cq.filter(ConfigurationLog.camera_id.in_(list(scoped_ids)))

    assign_rows = aq.order_by(AssignmentAuditLog.created_at.desc(), AssignmentAuditLog.id.desc()).limit(limit).all()
    cfg_rows = cq.order_by(ConfigurationLog.changed_at.desc(), ConfigurationLog.id.desc()).limit(limit).all()

    user_ids = (
        {r.actor_user_id for r in assign_rows if r.actor_user_id}
        | {r.target_user_id for r in assign_rows if r.target_user_id}
        | {r.changed_by for r in cfg_rows if r.changed_by}
    )
    cam_ids = (
        {r.camera_id for r in assign_rows if r.camera_id}
        | {r.camera_id for r in cfg_rows if r.camera_id}
    )
    param_ids = {r.parameter_id for r in cfg_rows if r.parameter_id}

    users_map = {u.id: u.username for u in db.query(User.id, User.username).filter(User.id.in_(list(user_ids))).all()} if user_ids else {}
    cams_map = {c.id: c.camera_name for c in db.query(Camera.id, Camera.camera_name).filter(Camera.id.in_(list(cam_ids))).all()} if cam_ids else {}
    params_map = {p.id: p.name for p in db.query(CameraParameter.id, CameraParameter.name).filter(CameraParameter.id.in_(list(param_ids))).all()} if param_ids else {}

    events: list[dict] = []
    for r in assign_rows:
        events.append({
            "id": f"assign-{r.id}",
            "category": "assignment",
            "action": r.action,
            "actor": users_map.get(r.actor_user_id) or f"User {r.actor_user_id}",
            "target": cams_map.get(r.camera_id) or (users_map.get(r.target_user_id) if r.target_user_id else f"Camera {r.camera_id}"),
            "camera_id": r.camera_id,
            "result": "success",
            "details": r.details or {},
            "timestamp": r.created_at,
        })
    for c in cfg_rows:
        events.append({
            "id": f"cfg-{c.id}",
            "category": "parameter_default",
            "action": "camera_default_updated",
            "actor": users_map.get(c.changed_by) or f"User {c.changed_by}",
            "target": f"{cams_map.get(c.camera_id, f'Camera {c.camera_id}')} · {params_map.get(c.parameter_id, f'Param {c.parameter_id}')}",
            "camera_id": c.camera_id,
            "result": "success",
            "details": {"old_value": c.old_value, "new_value": c.new_value},
            "timestamp": c.changed_at,
        })

    events.sort(key=lambda e: str(e.get("timestamp") or ""), reverse=True)
    return {"total": len(events[:limit]), "events": events[:limit]}
