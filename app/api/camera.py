from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.dependencies import get_db, get_current_user
from app.models.user import User
from app.models.camera import Camera
from app.models.camera_assignment import CameraAssignment


router = APIRouter()


@router.get("/my-cameras")
def get_my_cameras(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    assignments = (
        db.query(CameraAssignment, Camera)
        .join(Camera, CameraAssignment.camera_id == Camera.id)
        .filter(
            CameraAssignment.user_id == current_user.id,
            CameraAssignment.status == "allocated",
            Camera.is_active.is_(True)
        )
        .order_by(Camera.id)
        .all()
    )

    seen_camera_ids: set[int] = set()
    cameras = []
    for assignment, camera in assignments:
        if camera.id in seen_camera_ids:
            continue
        seen_camera_ids.add(camera.id)
        cameras.append(
            {
                "assignment_id": assignment.id,
                "camera_id": camera.id,
                "camera_name": camera.camera_name,
                "stream_url": getattr(camera, "stream_url", None),
                "status": assignment.status,
                "is_online": getattr(camera, "is_online", True) is not False,
            }
        )

    return {
        "user_id": current_user.id,
        "username": current_user.username,
        "total_cameras": len(cameras),
        "cameras": cameras
    }
