
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.dependencies import get_db, get_current_admin
from app.models.user import User
from app.models.camera import Camera
from app.models.camera_assignment import CameraAssignment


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
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin)
):
    users = db.query(User).order_by(User.id.desc()).all()

    return {
        "total_users": len(users),
        "users": [
            {
                "id": user.id,
                "username": user.username,
                "full_name": user.full_name,
                "phone_number": user.phone_number,
                "age": user.age,
                "role": user.role
            }
            for user in users
        ]
    }


# ==========================================
# 2. VIEW ALL CAMERAS
# ==========================================

@router.get("/cameras")
def get_all_cameras(
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin)
):
    cameras = db.query(Camera).order_by(Camera.id).all()

    return {
        "total_cameras": len(cameras),
        "cameras": [
            {
                "id": camera.id,
                "camera_name": camera.camera_name,
                "is_active": camera.is_active
            }
            for camera in cameras
        ]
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
