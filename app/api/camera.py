from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.dependencies import get_db, get_current_user
from app.models.user import User
from app.models.camera import Camera, USER_VISIBLE_LIFECYCLE_STATUSES
from app.models.camera_assignment import CameraAssignment
from app.models.camera_parameter_permission import CameraParameterPermission
from app.services import admin_operations_service, camera_health_service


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
            Camera.is_active.is_(True),
            Camera.lifecycle_status.in_(USER_VISIBLE_LIFECYCLE_STATUSES),
        )
        .order_by(Camera.id)
        .all()
    )

    perm_rows = (
        db.query(
            CameraParameterPermission.camera_id,
            CameraParameterPermission.access_level,
        )
        .filter(CameraParameterPermission.user_id == current_user.id)
        .all()
    )
    view_counts: dict[int, int] = {}
    edit_counts: dict[int, int] = {}
    for row in perm_rows:
        cid = int(row.camera_id)
        if row.access_level == "edit":
            edit_counts[cid] = edit_counts.get(cid, 0) + 1
            view_counts[cid] = view_counts.get(cid, 0) + 1
        elif row.access_level == "view":
            view_counts[cid] = view_counts.get(cid, 0) + 1

    seen_camera_ids: set[int] = set()
    cameras = []
    for assignment, camera in assignments:
        if camera.id in seen_camera_ids:
            continue
        if getattr(camera, "bus_id", None) is not None:
            ok, _reason = admin_operations_service.check_inspector_camera_fleet_scope(db, current_user.id, camera.id)
            if not ok:
                continue
        seen_camera_ids.add(camera.id)
        transport_mode = getattr(camera, "transport_mode", "relay") or "relay"
        stream_health = camera_health_service.get_camera_stream_health(camera, db=None)
        if transport_mode in ("relay", "simulation"):
            is_online = bool(stream_health.get("is_online"))
        else:
            is_online = bool(getattr(camera, "is_online", False))

        cameras.append(
            {
                "assignment_id": assignment.id,
                "camera_id": camera.id,
                "camera_name": camera.camera_name,
                "device_type": getattr(camera, "device_type", None),
                "source_type": getattr(camera, "source_type", "usb"),
                "connection_method": getattr(camera, "connection_method", "agent_relay"),
                "lifecycle_status": getattr(camera, "lifecycle_status", "ACTIVE"),
                "transport_mode": transport_mode,
                "simulated": bool(stream_health.get("simulated", False)) or transport_mode == "simulation",
                # Never expose raw/public RTSP/camera URLs or IP addresses to normal users.
                "stream_url": None,
                "status": assignment.status,
                "is_online": is_online,
                "last_heartbeat_at": stream_health.get("last_heartbeat_at") or getattr(camera, "last_heartbeat_at", None),
                "last_error": getattr(camera, "last_error", None),
                "stream_started_by_admin": bool(stream_health.get("stream_started_by_admin")),
                "stream_health": stream_health,
                "hardware_capabilities": getattr(camera, "hardware_capabilities", None) or {},
                "permission_summary": {
                    "view_count": view_counts.get(int(camera.id), 0),
                    "edit_count": edit_counts.get(int(camera.id), 0),
                },
            }
        )

    return {
        "user_id": current_user.id,
        "username": current_user.username,
        "total_cameras": len(cameras),
        "cameras": cameras
    }
