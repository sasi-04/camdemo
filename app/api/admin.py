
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
from app.services import camera_health_service, mqtt_client


router = APIRouter()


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
    if admin.role == "admin":
        scoped_ids = [
            row.camera_id
            for row in db.query(AdminCameraAssignment.camera_id)
            .filter(AdminCameraAssignment.admin_id == admin.id)
            .all()
        ]
        if scoped_ids:
            query = query.filter(Camera.id.in_(scoped_ids))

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
        stream_health = camera_health_service.get_camera_stream_health(camera, db=db)
        camera_rows.append(
            {
                "id": camera.id,
                "camera_name": camera.camera_name,
                "ip_address": getattr(camera, "ip_address", None),
                "stream_url": getattr(camera, "stream_url", None),
                "is_active": camera.is_active,
                "is_online": getattr(camera, "is_online", True),
                "last_heartbeat_at": getattr(camera, "last_heartbeat_at", None),
                "last_message_at": getattr(camera, "last_message_at", None),
                "last_error": getattr(camera, "last_error", None),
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
    if admin.role == "admin":
        scoped_ids = [
            row.camera_id
            for row in db.query(AdminCameraAssignment.camera_id)
            .filter(AdminCameraAssignment.admin_id == admin.id)
            .all()
        ]
        if scoped_ids and camera.id not in scoped_ids:
            raise HTTPException(status_code=403, detail="Camera not in admin scope")
    health = camera_health_service.get_camera_stream_health(camera, db=db, force=force)
    return {
        "camera_id": camera.id,
        "camera_name": camera.camera_name,
        "is_active": camera.is_active,
        "is_online": camera.is_online,
        "stream_url": camera.stream_url,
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

    assignments = db.query(CameraAssignment).filter(
        CameraAssignment.user_id == user_id
    ).all()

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

        db.commit()

    except Exception:
        db.rollback()
        raise

    return {
        "message": "Camera allocation completed successfully",
        "user_id": user_id,
        "camera_ids": camera_ids
    }


# ==========================================
# 5. BLOCK A CAMERA FOR ONE USER
# ==========================================

@router.patch("/users/{user_id}/cameras/{camera_id}/block")
def block_user_camera(
    user_id: int,
    camera_id: int,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin)
):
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

    try:
        db.commit()
    except Exception:
        db.rollback()
        raise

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

    try:
        db.commit()
    except Exception:
        db.rollback()
        raise

    return {
        "message": "Camera unblocked successfully for this user",
        "user_id": user_id,
        "camera_id": camera_id,
        "status": "allocated"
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
