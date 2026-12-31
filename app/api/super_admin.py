
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pwdlib import PasswordHash
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.dependencies import get_db, get_current_admin, get_current_super_admin
from app.models.admin_camera_assignment import AdminCameraAssignment
from app.models.assignment_audit_log import AssignmentAuditLog
from app.models.camera import Camera
from app.models.refresh_token import RefreshToken
from app.models.user import User
from app.models.parameter_type import ParameterType
from app.schemas.super_admin import (
    AdminCameraAllocationRequest,
    CameraCreate,
    CameraLifecycleRequest,
    CameraStatusUpdate,
    CameraUpdate,
    ManagedUserCreate,
    ManagedUserUpdate,
    ParameterTypeCreate,
    ParameterTypeUpdate,
    RegisterDiscoveredCameraRequest,
    RtspTestRequest,
)
from app.core.crypto import build_rtsp_url, encrypt_camera_credentials, redact_rtsp_url, validate_rtsp_url
from app.services import event_bus
from app.services.audit_service import record_assignment_audit
from app.services.camera_relay import camera_relay_hub
from app.services.camera_service import (
    apply_camera_updates,
    permanently_delete_camera,
    serialize_camera,
    set_camera_active_state,
    verify_camera_record,
)
from app.services.cloudflare_stream import stream_token_store
from app.core.config import settings
from app.services.ip_camera import probe_rtsp_tcp, validate_onvif_target_ip
from app.services.user_service import (
    apply_user_updates,
    create_user_record,
    revoke_user_refresh_tokens,
    serialize_user,
)

password_hash = PasswordHash.recommended()


router = APIRouter()


# ==========================================
# 1. LIST PARAMETER TYPES
# ==========================================

@router.get("/parameter-types")
def list_parameter_types(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin)
):
    parameter_types = (
        db.query(ParameterType)
        .order_by(ParameterType.id.asc())
        .all()
    )

    return {
        "total": len(parameter_types),
        "parameter_types": [
            {
                "id": item.id,
                "name": item.name,
                "control_type": item.control_type,
                "description": item.description,
                "configuration_schema": item.configuration_schema,
                "is_active": item.is_active,
                "created_at": item.created_at,
                "updated_at": item.updated_at,
            }
            for item in parameter_types
        ]
    }


# ==========================================
# 2. CREATE PARAMETER TYPE
# ==========================================

@router.post(
    "/parameter-types",
    status_code=status.HTTP_201_CREATED
)
def create_parameter_type(
    data: ParameterTypeCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin)
):
    existing = db.query(ParameterType).filter(
        ParameterType.name == data.name
    ).first()

    if existing:
        raise HTTPException(
            status_code=409,
            detail="Parameter type name already exists"
        )

    new_type = ParameterType(
        name=data.name,
        control_type=data.control_type,
        description=data.description,
        configuration_schema=data.configuration_schema,
        is_active=True,
        created_by=current_user.id
    )

    try:
        db.add(new_type)
        db.commit()
        db.refresh(new_type)

    except Exception:
        db.rollback()
        raise HTTPException(
            status_code=500,
            detail="Unable to create parameter type"
        )

    return {
        "message": "Parameter type created successfully",
        "parameter_type": {
            "id": new_type.id,
            "name": new_type.name,
            "control_type": new_type.control_type,
            "description": new_type.description,
            "configuration_schema": new_type.configuration_schema,
            "is_active": new_type.is_active
        }
    }


# ==========================================
# 3. UPDATE PARAMETER TYPE
# ==========================================

@router.patch("/parameter-types/{type_id}")
def update_parameter_type(
    type_id: int,
    data: ParameterTypeUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin)
):
    parameter_type = db.query(ParameterType).filter(
        ParameterType.id == type_id
    ).first()

    if not parameter_type:
        raise HTTPException(
            status_code=404,
            detail="Parameter type not found"
        )

    update_data = data.dict(exclude_unset=True)

    if "name" in update_data and update_data["name"] is not None:
        duplicate = db.query(ParameterType).filter(
            ParameterType.name == update_data["name"],
            ParameterType.id != type_id
        ).first()

        if duplicate:
            raise HTTPException(
                status_code=409,
                detail="Another parameter type already uses this name"
            )

    for field, value in update_data.items():
        setattr(parameter_type, field, value)

    try:
        db.commit()
        db.refresh(parameter_type)

    except Exception:
        db.rollback()
        raise HTTPException(
            status_code=500,
            detail="Unable to update parameter type"
        )

    return {
        "message": "Parameter type updated successfully",
        "parameter_type": {
            "id": parameter_type.id,
            "name": parameter_type.name,
            "control_type": parameter_type.control_type,
            "description": parameter_type.description,
            "configuration_schema": parameter_type.configuration_schema,
            "is_active": parameter_type.is_active
        }
    }


# ==========================================
# 4. DEACTIVATE PARAMETER TYPE
# ==========================================

@router.patch("/parameter-types/{type_id}/deactivate")
def deactivate_parameter_type(
    type_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin)
):
    parameter_type = db.query(ParameterType).filter(
        ParameterType.id == type_id
    ).first()

    if not parameter_type:
        raise HTTPException(
            status_code=404,
            detail="Parameter type not found"
        )

    parameter_type.is_active = False

    try:
        db.commit()
    except Exception:
        db.rollback()
        raise HTTPException(
            status_code=500,
            detail="Unable to deactivate parameter type"
        )

    return {
        "message": "Parameter type deactivated successfully",
        "id": parameter_type.id,
        "is_active": False
    }


# ==========================================
# 5. ACTIVATE PARAMETER TYPE
# ==========================================

@router.patch("/parameter-types/{type_id}/activate")
def activate_parameter_type(
    type_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin)
):
    parameter_type = db.query(ParameterType).filter(
        ParameterType.id == type_id
    ).first()

    if not parameter_type:
        raise HTTPException(
            status_code=404,
            detail="Parameter type not found"
        )

    parameter_type.is_active = True

    try:
        db.commit()
    except Exception:
        db.rollback()
        raise HTTPException(
            status_code=500,
            detail="Unable to activate parameter type"
        )

    return {
        "message": "Parameter type activated successfully",
        "id": parameter_type.id,
        "is_active": True
    }


# ==========================================
# 6. CAMERA MANAGEMENT (CREATE / STATUS)
# ==========================================

def _serialize_camera(camera: Camera) -> dict:
    """Delegate camera serialization to shared camera_service."""
    return serialize_camera(camera)


@router.post(
    "/cameras",
    status_code=status.HTTP_201_CREATED
)
def create_camera(
    data: CameraCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_admin)
):
    clean_name = data.camera_name.strip()
    if len(clean_name) < 2:
        raise HTTPException(
            status_code=422,
            detail="Camera name must be at least 2 characters"
        )

    duplicate = db.query(Camera).filter(
        func.lower(Camera.camera_name) == clean_name.lower()
    ).first()
    if duplicate:
        raise HTTPException(
            status_code=409,
            detail="Camera name already exists"
        )

    device_id = data.device_identifier
    if not device_id and data.source_type in ("ip_rtsp", "ip_onvif") and data.ip_address:
        device_id = f"{data.source_type}:{data.ip_address}:{data.network_port or 554}:{data.rtsp_path or '/stream1'}".lower()

    if device_id:
        dup_dev = db.query(Camera).filter(
            Camera.device_identifier == device_id
        ).first()
        if dup_dev:
            raise HTTPException(
                status_code=409,
                detail="Camera hardware/network device identifier is already registered"
            )

    enc_creds = None
    if data.username or data.password or data.rtsp_url:
        cred_payload: dict = {}
        if data.username:
            cred_payload["username"] = data.username
        if data.password:
            cred_payload["password"] = data.password
        if data.rtsp_url:
            cred_payload["rtsp_url"] = validate_rtsp_url(data.rtsp_url)
        enc_creds = encrypt_camera_credentials(cred_payload)

    # New cameras default to DRAFT (never visible to Normal Users before verification & activation!)
    lifecycle = data.initial_lifecycle_status or "DRAFT"

    new_camera = Camera(
        camera_name=clean_name,
        ip_address=data.ip_address,
        stream_url=None if data.transport_mode == "relay" else data.stream_url,
        device_identifier=device_id,
        device_type=data.device_type or data.source_type,
        source_type=data.source_type,
        connection_method=data.connection_method,
        lifecycle_status=lifecycle,
        network_port=data.network_port,
        rtsp_path=data.rtsp_path,
        onvif_port=data.onvif_port,
        encrypted_credentials=enc_creds,
        transport_mode=data.transport_mode,
        is_active=data.is_active,
        is_online=data.is_online,
    )

    try:
        db.add(new_camera)
        db.flush()
        record_assignment_audit(
            db,
            actor_user_id=current_user.id,
            camera_id=new_camera.id,
            action="camera_created",
            details={
                "source_type": new_camera.source_type,
                "connection_method": new_camera.connection_method,
                "lifecycle_status": new_camera.lifecycle_status,
                "has_credentials": bool(enc_creds),
            },
        )
        db.commit()
        db.refresh(new_camera)
    except Exception:
        db.rollback()
        raise HTTPException(
            status_code=500,
            detail="Unable to create camera"
        )

    # Also persist honest `camera.created` / `camera.updated` events when cameras are added/changed via standard endpoints
    # Wait: keep `create_camera` sync-compatible by returning serialized camera + checking `register_devices` on agent
    event_bus.publish_event(
        "camera.created",
        {"camera": _serialize_camera(new_camera)},
        roles=["super_admin", "admin"],
    )
    return {
        "message": f"Camera '{new_camera.camera_name}' created successfully",
        "camera": _serialize_camera(new_camera),
    }


@router.post("/cameras/register-discovered", status_code=status.HTTP_201_CREATED)
async def register_discovered_camera(
    data: RegisterDiscoveredCameraRequest,
    response: Response,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    """
    Idempotently register any camera discovered by the Windows/site agent.
    - If `device_identifier` already exists, returns the existing record (HTTP 200,
      `already_registered=True`) and re-binds it to the live agent instead of creating a duplicate.
    - Starts with `is_online=False` and `last_heartbeat_at=None` until the first real
      heartbeat arrives from the mapped agent device (never fakes Online status).
    - Immediately pushes `device_mapped` to the live agent so preview/stream works right away.
    """
    existing_by_dev = db.query(Camera).filter(Camera.device_identifier == data.device_identifier).first()
    if existing_by_dev is not None:
        await camera_relay_hub.bind_device_to_camera(data.device_identifier, existing_by_dev.id)
        response.status_code = status.HTTP_200_OK
        return {
            "message": f"Device is already registered as '{existing_by_dev.camera_name}' (Camera ID {existing_by_dev.id}).",
            "already_registered": True,
            "camera": _serialize_camera(existing_by_dev),
        }

    clean_name = data.camera_name.strip()
    if db.query(Camera).filter(func.lower(Camera.camera_name) == clean_name.lower()).first():
        raise HTTPException(status_code=409, detail="Camera name already exists for a different device")

    discovered = {d["device_identifier"]: d for d in camera_relay_hub.get_discovered_devices()}.get(data.device_identifier)
    enc_creds = None
    if data.username or data.password:
        enc_creds = encrypt_camera_credentials({
            k: v for k, v in (("username", data.username), ("password", data.password)) if v
        })

    cam = Camera(
        camera_name=clean_name,
        device_identifier=data.device_identifier,
        device_type=data.device_type or (discovered.get("device_type") if discovered else data.source_type),
        source_type=data.source_type,
        connection_method="onvif" if data.source_type == "ip_onvif" else "agent_relay",
        lifecycle_status="ONLINE_PENDING_VERIFICATION" if discovered else "DRAFT",
        transport_mode="relay",
        ip_address=data.ip_address,
        onvif_port=data.onvif_port,
        rtsp_path=data.rtsp_path,
        encrypted_credentials=enc_creds,
        hardware_capabilities=(discovered.get("capabilities") if discovered else {}) or {},
        is_active=True,
        # Honest initial health: becomes Online strictly once the mapped agent sends a real heartbeat.
        is_online=False,
        last_heartbeat_at=None,
        last_error="Awaiting first heartbeat from camera agent",
    )
    db.add(cam)
    db.flush()
    record_assignment_audit(
        db,
        actor_user_id=current_user.id,
        camera_id=cam.id,
        action="camera_registered_discovered",
        details={"source_type": cam.source_type, "lifecycle_status": cam.lifecycle_status},
    )
    db.commit()
    db.refresh(cam)

    # Immediately notify live agent so heartbeat, Verify Preview, and Stream work without waiting/refreshing!
    bound = await camera_relay_hub.bind_device_to_camera(data.device_identifier, cam.id)
    serialized = _serialize_camera(cam)
    serialized["agent_bound"] = bound
    event_bus.publish_event(
        "camera.created",
        {"camera": serialized},
        roles=["super_admin", "admin"],
    )
    return {
        "message": f"Camera '{cam.camera_name}' registered pending verification",
        "already_registered": False,
        "agent_bound": bound,
        "camera": serialized,
    }


@router.post("/cameras/test-rtsp")
async def test_rtsp_camera_connection(
    data: RtspTestRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    """Test RTSP connectivity and frame retrieval via connected agent (preferred) or TCP probe."""
    rtsp_url = data.rtsp_url
    if not rtsp_url and data.camera_id:
        cam = db.query(Camera).filter(Camera.id == data.camera_id).first()
        if not cam:
            raise HTTPException(status_code=404, detail="Camera not found")
        from app.api.camera_relay import _resolve_rtsp_runtime_config
        cfg = _resolve_rtsp_runtime_config(cam)
        rtsp_url = cfg["rtsp_url"] if cfg else None
    if not rtsp_url and data.ip_address:
        rtsp_url = build_rtsp_url(
            ip_address=data.ip_address,
            port=data.network_port,
            rtsp_path=data.rtsp_path,
            username=data.username or "",
            password=data.password or "",
        )
    if not rtsp_url:
        raise HTTPException(status_code=422, detail="Provide rtsp_url, ip_address, or camera_id")
    try:
        rtsp_url = validate_rtsp_url(rtsp_url)
        from urllib.parse import urlsplit
        validate_onvif_target_ip(
            urlsplit(rtsp_url).hostname or "",
            allow_cidrs=settings.ONVIF_ALLOWED_CIDRS or "",
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))

    redacted = redact_rtsp_url(rtsp_url)
    if camera_relay_hub.agent_connected:
        res = await camera_relay_hub.send_agent_rpc("probe_rtsp", {"rtsp_url": rtsp_url}, timeout=12.0)
        return {
            **res,
            "redacted_url": redacted,
            "tested_via": "camera_agent",
        }
    if not settings.ONVIF_ALLOW_BACKEND_LAN_DISCOVERY:
        return {
            "ok": False,
            "reachable": False,
            "redacted_url": redacted,
            "tested_via": "agent_required",
            "error": "No authenticated onsite camera/Jetson agent is connected. EC2 backend does not probe private LAN RTSP cameras directly.",
        }
    tcp = probe_rtsp_tcp(rtsp_url, timeout_seconds=3.0, allow_cidrs=settings.ONVIF_ALLOWED_CIDRS or "")
    return {**tcp, "tested_via": "backend_tcp_only"}


@router.patch("/cameras/{camera_id}")
def update_camera(
    camera_id: int,
    data: CameraUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    camera = db.query(Camera).filter(Camera.id == camera_id).first()
    if not camera:
        raise HTTPException(status_code=404, detail="Camera not found")

    camera = apply_camera_updates(
        db,
        camera,
        data.model_dump(exclude_unset=True),
        actor_user_id=current_user.id,
    )
    return {
        "message": f"Camera '{camera.camera_name}' updated successfully",
        "camera": serialize_camera(camera),
    }


@router.patch("/cameras/{camera_id}/lifecycle")
async def update_camera_lifecycle(
    camera_id: int,
    data: CameraLifecycleRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    camera = db.query(Camera).filter(Camera.id == camera_id).first()
    if not camera:
        raise HTTPException(status_code=404, detail="Camera not found")
    if data.lifecycle_status == "REVOKED" and current_user.role != "super_admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only Super Admin can revoke a camera.",
        )
    prev_status = getattr(camera, "lifecycle_status", "ACTIVE")
    camera.lifecycle_status = data.lifecycle_status
    if data.lifecycle_status == "VERIFIED":
        camera.verified_at = datetime.now(timezone.utc)
        camera.verified_by = current_user.id
    elif data.lifecycle_status == "ACTIVE":
        if not camera.verified_at:
            camera.verified_at = datetime.now(timezone.utc)
            camera.verified_by = current_user.id
        camera.is_active = True
    elif data.lifecycle_status in ("DEACTIVATED", "REVOKED"):
        camera.is_active = False

    record_assignment_audit(
        db,
        actor_user_id=current_user.id,
        camera_id=camera.id,
        action="camera_lifecycle_changed",
        details={"from": prev_status, "to": data.lifecycle_status, "note": data.note},
    )
    db.commit()
    db.refresh(camera)

    if data.lifecycle_status in ("DEACTIVATED", "REVOKED"):
        stream_token_store.revoke(camera_id=camera.id)
        for v in camera_relay_hub.get_camera_viewers(camera.id):
            await camera_relay_hub.disconnect_user_camera_viewers(int(v["user_id"]), camera.id)

    event_bus.publish_event(
        "camera.status",
        {
            "camera_id": camera.id,
            "camera_name": camera.camera_name,
            "is_online": camera.is_online,
            "is_active": camera.is_active,
            "lifecycle_status": camera.lifecycle_status,
        },
        roles=["admin", "super_admin", "user"],
    )
    return {"message": f"Camera lifecycle moved to {camera.lifecycle_status}", "camera": _serialize_camera(camera)}


@router.post("/cameras/{camera_id}/verify")
def verify_camera_feed(
    camera_id: int,
    activate: bool = True,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    """Confirm physical/network feed works and mark VERIFIED (or ACTIVE when activate=true)."""
    camera = db.query(Camera).filter(Camera.id == camera_id).first()
    if not camera:
        raise HTTPException(status_code=404, detail="Camera not found")
    camera = verify_camera_record(
        db,
        camera,
        activate=activate,
        actor_user_id=current_user.id,
    )
    return {"message": f"Camera '{camera.camera_name}' verified", "camera": serialize_camera(camera)}


@router.delete("/cameras/{camera_id}")
async def delete_camera(
    camera_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    """Permanently delete a camera (Super Admin only), revoke tokens, close live viewers, and clean up Cloudflare routes."""
    camera = db.query(Camera).filter(Camera.id == camera_id).first()
    if not camera:
        raise HTTPException(status_code=404, detail="Camera not found")
    return await permanently_delete_camera(db, camera, actor_user_id=current_user.id)


@router.patch("/cameras/{camera_id}/status")
def set_camera_online_status(
    camera_id: int,
    data: CameraStatusUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    camera = db.query(Camera).filter(Camera.id == camera_id).first()
    if not camera:
        raise HTTPException(status_code=404, detail="Camera not found")
    camera.is_online = data.is_online
    db.commit()
    event_bus.publish_event(
        "camera.status",
        {"camera_id": camera.id, "camera_name": camera.camera_name, "is_online": camera.is_online, "is_active": camera.is_active},
        roles=["admin", "super_admin", "user"],
    )
    return {
        "message": f"Camera '{camera.camera_name}' is now {'online' if data.is_online else 'offline'}",
        "id": camera.id,
        "is_online": camera.is_online,
    }


@router.patch("/cameras/{camera_id}/activate")
async def activate_camera(
    camera_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_admin)
):
    camera = db.query(Camera).filter(Camera.id == camera_id).first()
    if not camera:
        raise HTTPException(status_code=404, detail="Camera not found")
    camera = await set_camera_active_state(db, camera, is_active=True, actor_user_id=current_user.id)
    return {
        "message": f"Camera '{camera.camera_name}' activated successfully",
        "id": camera.id,
        "is_active": True
    }


@router.patch("/cameras/{camera_id}/deactivate")
async def deactivate_camera(
    camera_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_admin)
):
    camera = db.query(Camera).filter(Camera.id == camera_id).first()
    if not camera:
        raise HTTPException(status_code=404, detail="Camera not found")
    camera = await set_camera_active_state(db, camera, is_active=False, actor_user_id=current_user.id)
    return {
        "message": f"Camera '{camera.camera_name}' deactivated successfully",
        "id": camera.id,
        "is_active": False
    }


# ==========================================
# 7. MANAGED USER CRUD (SUPER ADMIN ONLY)
# ==========================================

def _user_payload(user: User) -> dict:
    return serialize_user(user)


@router.post("/users", status_code=status.HTTP_201_CREATED)
def create_managed_user(
    data: ManagedUserCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    user = create_user_record(
        db,
        username=data.username,
        password=data.password,
        full_name=data.full_name,
        phone_number=data.phone_number,
        age=data.age,
        role=data.role,
        can_create_inspectors=data.can_create_inspectors,
    )
    record_assignment_audit(
        db,
        actor_user_id=current_user.id,
        target_user_id=user.id,
        action="user_created",
        details={
            "username": user.username,
            "role": user.role,
            "can_create_inspectors": bool(user.can_create_inspectors),
        },
    )
    try:
        db.commit()
        db.refresh(user)
    except Exception:
        db.rollback()
        raise HTTPException(status_code=500, detail="Unable to create user")

    event_bus.publish_event(
        "user.updated",
        {"user_id": user.id, "username": user.username, "role": user.role, "action": "created"},
        roles=["super_admin", "admin"],
    )
    return {"message": f"User '{user.username}' created successfully", "user": _user_payload(user)}


@router.patch("/users/{user_id}")
async def update_managed_user(
    user_id: int,
    data: ManagedUserUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    update_data = data.model_dump(exclude_unset=True)
    changed_fields = apply_user_updates(
        db,
        user,
        update_data,
        allow_capability_change=True,
    )
    if "password_reset" in changed_fields:
        revoke_user_refresh_tokens(db, user.id)
    if changed_fields:
        record_assignment_audit(
            db,
            actor_user_id=current_user.id,
            target_user_id=user.id,
            action="user_updated",
            details={
                "username": user.username,
                "fields": changed_fields,
                **(
                    {"can_create_inspectors": bool(user.can_create_inspectors)}
                    if "can_create_inspectors" in changed_fields
                    else {}
                ),
            },
        )
    try:
        db.commit()
        db.refresh(user)
    except Exception:
        db.rollback()
        raise HTTPException(status_code=500, detail="Unable to update user")

    if "password_reset" in changed_fields:
        stream_token_store.revoke(user_id=user.id)
        await camera_relay_hub.disconnect_user_camera_viewers(user.id)

    event_bus.publish_event(
        "user.updated",
        {"user_id": user.id, "username": user.username, "role": user.role, "fields": changed_fields, "action": "updated"},
        roles=["super_admin", "admin"],
    )
    return {"message": f"User '{user.username}' updated successfully", "user": _user_payload(user)}


@router.patch("/users/{user_id}/deactivate")
async def deactivate_managed_user(
    user_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    if user_id == current_user.id:
        raise HTTPException(status_code=400, detail="Cannot deactivate your own account")
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    user.is_active = False
    revoke_user_refresh_tokens(db, user_id)
    record_assignment_audit(
        db,
        actor_user_id=current_user.id,
        target_user_id=user.id,
        action="user_deactivated",
        details={"username": user.username},
    )
    db.commit()
    stream_token_store.revoke(user_id=user_id)
    await camera_relay_hub.disconnect_user_camera_viewers(user_id)
    event_bus.publish_event(
        "user.updated",
        {"user_id": user.id, "username": user.username, "role": user.role, "is_active": False, "action": "deactivated"},
        roles=["super_admin", "admin"],
    )
    return {"message": f"User '{user.username}' deactivated successfully", "id": user.id, "is_active": False}


@router.patch("/users/{user_id}/activate")
def activate_managed_user(
    user_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    user.is_active = True
    db.commit()
    event_bus.publish_event(
        "user.updated",
        {"user_id": user.id, "username": user.username, "role": user.role, "is_active": True, "action": "activated"},
        roles=["super_admin", "admin"],
    )
    return {"message": f"User '{user.username}' activated successfully", "id": user.id, "is_active": True}


# ==========================================
# 8. ADMIN CAMERA SCOPE ALLOCATION
# ==========================================

@router.get("/admins/{admin_id}/cameras")
def get_admin_camera_scope(
    admin_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    admin_user = db.query(User).filter(User.id == admin_id, User.role == "admin").first()
    if not admin_user:
        raise HTTPException(status_code=404, detail="Admin user not found")
    rows = db.query(AdminCameraAssignment).filter(AdminCameraAssignment.admin_id == admin_id).order_by(AdminCameraAssignment.camera_id).all()
    return {"admin_id": admin_id, "camera_ids": [r.camera_id for r in rows]}


@router.post("/admins/{admin_id}/cameras")
async def set_admin_camera_scope(
    admin_id: int,
    data: AdminCameraAllocationRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    admin_user = db.query(User).filter(User.id == admin_id, User.role == "admin").first()
    if not admin_user:
        raise HTTPException(status_code=404, detail="Admin user not found")

    camera_ids = list(dict.fromkeys(data.camera_ids))
    if camera_ids:
        found = db.query(Camera.id).filter(Camera.id.in_(camera_ids)).all()
        if len(found) != len(camera_ids):
            raise HTTPException(status_code=404, detail="One or more cameras do not exist")

    previous_ids = [
        int(r.camera_id)
        for r in db.query(AdminCameraAssignment.camera_id)
        .filter(AdminCameraAssignment.admin_id == admin_id)
        .all()
    ]
    revoked_ids = set(previous_ids) - set(camera_ids)

    db.query(AdminCameraAssignment).filter(AdminCameraAssignment.admin_id == admin_id).delete()
    for cid in camera_ids:
        db.add(AdminCameraAssignment(admin_id=admin_id, camera_id=cid))
    record_assignment_audit(
        db,
        actor_user_id=current_user.id,
        target_user_id=admin_id,
        action="admin_scope_updated",
        details={"previous_camera_ids": sorted(previous_ids), "camera_ids": camera_ids},
    )
    db.commit()
    for cid in revoked_ids:
        stream_token_store.revoke(camera_id=cid, user_id=admin_id)
        await camera_relay_hub.disconnect_user_camera_viewers(admin_id, cid)
    return {"message": "Admin camera scope updated", "admin_id": admin_id, "camera_ids": camera_ids}


# ==========================================
# 9. ASSIGNMENT & PERMISSION AUDIT LOGS
# ==========================================

@router.get("/audit/assignments")
def list_assignment_audit_logs(
    limit: int = 100,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    eff_limit = max(1, min(500, int(limit)))
    rows = (
        db.query(AssignmentAuditLog)
        .order_by(AssignmentAuditLog.created_at.desc(), AssignmentAuditLog.id.desc())
        .limit(eff_limit)
        .all()
    )
    user_ids = {r.actor_user_id for r in rows if r.actor_user_id} | {r.target_user_id for r in rows if r.target_user_id}
    cam_ids = {r.camera_id for r in rows if r.camera_id}
    users_by_id = (
        {u.id: u.username for u in db.query(User.id, User.username).filter(User.id.in_(list(user_ids))).all()}
        if user_ids else {}
    )
    cams_by_id = (
        {c.id: c.camera_name for c in db.query(Camera.id, Camera.camera_name).filter(Camera.id.in_(list(cam_ids))).all()}
        if cam_ids else {}
    )
    return {
        "total": len(rows),
        "logs": [
            {
                "id": r.id,
                "action": r.action,
                "actor_user_id": r.actor_user_id,
                "actor_username": users_by_id.get(r.actor_user_id),
                "target_user_id": r.target_user_id,
                "target_username": users_by_id.get(r.target_user_id),
                "camera_id": r.camera_id,
                "camera_name": cams_by_id.get(r.camera_id),
                "parameter_ids": r.parameter_ids or [],
                "details": r.details or {},
                "created_at": r.created_at,
            }
            for r in rows
        ],
    }


# ==========================================
# 10. SUPER ADMIN READ-ONLY AUDIT: USER PARAMETER PROFILES
# ==========================================

@router.get("/cameras/{camera_id}/user-profiles")
def get_camera_user_parameter_profiles(
    camera_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    """Read-only audit view of personal parameter overrides per user for one camera.
    Strictly separate from shared camera defaults (`camera_parameter_values`)."""
    from sqlalchemy import text
    camera = db.query(Camera).filter(Camera.id == camera_id).first()
    if not camera:
        raise HTTPException(status_code=404, detail="Camera not found")

    rows = db.execute(
        text(
            """
            SELECT upv.user_id, u.username, upv.parameter_id, p.key AS parameter_key,
                   p.name AS parameter_name, upv.value AS user_value,
                   COALESCE(cpv.value, p.default_value) AS camera_default_value,
                   upv.updated_at
            FROM user_camera_parameter_values upv
            JOIN users u ON u.id = upv.user_id
            JOIN camera_parameters p ON p.id = upv.parameter_id
            LEFT JOIN camera_parameter_values cpv
              ON cpv.camera_id = upv.camera_id AND cpv.parameter_id = upv.parameter_id
            WHERE upv.camera_id = :camera_id
            ORDER BY u.username, p.id
            """
        ),
        {"camera_id": camera_id},
    ).mappings().all()

    by_user: dict[int, dict] = {}
    for r in rows:
        uid = int(r["user_id"])
        bucket = by_user.setdefault(
            uid,
            {"user_id": uid, "username": r["username"], "overrides": []},
        )
        bucket["overrides"].append({
            "parameter_id": int(r["parameter_id"]),
            "parameter_key": r["parameter_key"],
            "parameter_name": r["parameter_name"],
            "user_value": r["user_value"],
            "camera_default_value": r["camera_default_value"],
            "updated_at": r["updated_at"],
        })

    return {
        "camera_id": camera_id,
        "camera_name": camera.camera_name,
        "total_users": len(by_user),
        "profiles": list(by_user.values()),
    }
