"""Shared camera serialization, update, verification, activation, and deletion services."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from fastapi import HTTPException
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.core.crypto import encrypt_camera_credentials, validate_rtsp_url
from app.models.admin_camera_assignment import AdminCameraAssignment
from app.models.camera import Camera
from app.models.camera_assignment import CameraAssignment
from app.models.camera_parameter_assignment import CameraParameterAssignment
from app.models.camera_parameter_permission import CameraParameterPermission
from app.models.camera_parameter_value import CameraParameterValue
from app.models.feds_camera_selection import FedsCameraSelection
from app.services import event_bus
from app.services.audit_service import record_assignment_audit
from app.services.camera_relay import camera_relay_hub
from app.services.cloudflare_stream import cleanup_cloudflare_camera_route, stream_token_store


def serialize_camera(camera: Camera) -> dict[str, Any]:
    """Serialize camera safely — NEVER returns encrypted_credentials, passwords, or raw RTSP URLs."""
    return {
        "id": camera.id,
        "camera_name": camera.camera_name,
        "ip_address": camera.ip_address,
        "stream_url": None if camera.transport_mode == "relay" else camera.stream_url,
        "device_identifier": camera.device_identifier,
        "device_type": camera.device_type,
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
        "transport_mode": camera.transport_mode,
        "hardware_capabilities": camera.hardware_capabilities or {},
        "is_active": camera.is_active,
        "is_online": camera.is_online,
        "bus_pk": getattr(camera, "bus_id", None),
        "created_at": getattr(camera, "created_at", None),
        "updated_at": getattr(camera, "updated_at", None),
    }


def apply_camera_updates(
    db: Session,
    camera: Camera,
    update_data: dict[str, Any],
    *,
    actor_user_id: int,
) -> Camera:
    """Validate and apply partial updates (including optional write-only credentials) to a camera."""
    data = dict(update_data)
    cred_fields = ("username", "password", "rtsp_url")
    touched_fields = [k for k in data.keys() if k not in ("password", "rtsp_url")]
    if any(f in data for f in cred_fields):
        cred_payload: dict[str, Any] = {}
        if data.get("username"):
            cred_payload["username"] = data.pop("username")
        else:
            data.pop("username", None)
        if data.get("password"):
            cred_payload["password"] = data.pop("password")
        else:
            data.pop("password", None)
        if data.get("rtsp_url"):
            cred_payload["rtsp_url"] = validate_rtsp_url(data.pop("rtsp_url"))
        else:
            data.pop("rtsp_url", None)
        if cred_payload:
            camera.encrypted_credentials = encrypt_camera_credentials(cred_payload)
            touched_fields.append("credentials_updated")

    if "camera_name" in data and data["camera_name"] is not None:
        clean_name = data["camera_name"].strip()
        if len(clean_name) < 2:
            raise HTTPException(status_code=422, detail="Camera name must be at least 2 characters")
        dup = (
            db.query(Camera.id)
            .filter(func.lower(Camera.camera_name) == clean_name.lower(), Camera.id != camera.id)
            .first()
        )
        if dup:
            raise HTTPException(status_code=409, detail="Camera name already exists")
        data["camera_name"] = clean_name

    if "device_identifier" in data and data["device_identifier"]:
        dup_dev = (
            db.query(Camera.id)
            .filter(Camera.device_identifier == data["device_identifier"], Camera.id != camera.id)
            .first()
        )
        if dup_dev:
            raise HTTPException(status_code=409, detail="Camera hardware device identifier is already registered")

    if "ip_address" in data and isinstance(data["ip_address"], str):
        data["ip_address"] = data["ip_address"].strip() or None

    for field, value in data.items():
        setattr(camera, field, value)

    record_assignment_audit(
        db,
        actor_user_id=actor_user_id,
        camera_id=camera.id,
        action="camera_updated",
        details={"fields": sorted(set(touched_fields))},
    )
    try:
        db.commit()
        db.refresh(camera)
    except Exception:
        db.rollback()
        raise HTTPException(status_code=500, detail="Unable to update camera")

    serialized = serialize_camera(camera)
    event_bus.publish_event(
        "camera.updated",
        {"camera_id": camera.id, "camera": serialized},
        roles=["super_admin", "admin", "user"],
    )
    return camera


async def set_camera_active_state(
    db: Session,
    camera: Camera,
    *,
    is_active: bool,
    actor_user_id: int,
) -> Camera:
    """Activate or deactivate a camera consistently, revoking active viewers/tokens on deactivate."""
    camera.is_active = bool(is_active)
    if not camera.is_active:
        camera.lifecycle_status = "DEACTIVATED"
        camera.is_online = False
    elif (getattr(camera, "lifecycle_status", "") or "").upper() == "DEACTIVATED":
        camera.lifecycle_status = "ACTIVE"

    record_assignment_audit(
        db,
        actor_user_id=actor_user_id,
        camera_id=camera.id,
        action="camera_activated" if camera.is_active else "camera_deactivated",
        details={"lifecycle_status": camera.lifecycle_status},
    )
    try:
        db.commit()
        db.refresh(camera)
    except Exception:
        db.rollback()
        raise HTTPException(status_code=500, detail="Unable to update camera active status")

    if not camera.is_active:
        stream_token_store.revoke(camera_id=camera.id)
        await camera_relay_hub.disconnect_all_viewers(camera.id, reason="Camera deactivated")

    serialized = serialize_camera(camera)
    event_bus.publish_event(
        "camera.status",
        {
            "camera_id": camera.id,
            "camera_name": camera.camera_name,
            "is_online": getattr(camera, "is_online", False),
            "is_active": camera.is_active,
            "lifecycle_status": camera.lifecycle_status,
        },
        roles=["admin", "super_admin", "user"],
    )
    event_bus.publish_event(
        "camera.updated",
        {"camera_id": camera.id, "camera": serialized},
        roles=["super_admin", "admin", "user"],
    )
    return camera


def verify_camera_record(
    db: Session,
    camera: Camera,
    *,
    activate: bool,
    actor_user_id: int,
) -> Camera:
    """Mark a camera feed as VERIFIED (or ACTIVE when activate=True) with audit trail."""
    camera.verified_at = datetime.now(timezone.utc)
    camera.verified_by = actor_user_id
    camera.lifecycle_status = "ACTIVE" if activate else "VERIFIED"
    if activate:
        camera.is_active = True

    record_assignment_audit(
        db,
        actor_user_id=actor_user_id,
        camera_id=camera.id,
        action="camera_verified_activated" if activate else "camera_verified",
        details={"activated": bool(activate), "lifecycle_status": camera.lifecycle_status},
    )
    db.commit()
    db.refresh(camera)

    serialized = serialize_camera(camera)
    event_bus.publish_event(
        "camera.updated",
        {"camera_id": camera.id, "camera": serialized},
        roles=["super_admin", "admin", "user"],
    )
    return camera


async def permanently_delete_camera(
    db: Session,
    camera: Camera,
    *,
    actor_user_id: int,
) -> dict[str, Any]:
    """Permanently delete a camera, revoke tokens, close live viewers, and clean up CF route."""
    active_feds = (
        db.query(FedsCameraSelection)
        .filter(FedsCameraSelection.camera_id == camera.id)
        .first()
    )
    if active_feds is not None:
        raise HTTPException(
            status_code=409,
            detail="Cannot delete a camera currently selected for FEDS processing. Switch FEDS selection on its bus first.",
        )

    camera_id = camera.id
    cf_hostname = getattr(camera, "cf_hostname", None)
    cf_route_id = getattr(camera, "cf_route_id", None)
    cam_name = camera.camera_name

    stream_token_store.revoke(camera_id=camera_id)
    for v in camera_relay_hub.get_camera_viewers(camera_id):
        await camera_relay_hub.disconnect_user_camera_viewers(int(v["user_id"]), camera_id)
    await camera_relay_hub.set_manual_stream_control(camera_id, "stop")
    await camera_relay_hub.unbind_camera(camera_id)

    cf_cleanup = cleanup_cloudflare_camera_route(
        camera_id=camera_id,
        cf_hostname=cf_hostname,
        cf_route_id=cf_route_id,
    )
    record_assignment_audit(
        db,
        actor_user_id=actor_user_id,
        camera_id=None,
        action="camera_deleted",
        details={"deleted_camera_id": camera_id, "camera_name": cam_name, "cf_cleanup": cf_cleanup},
    )
    db.query(CameraParameterPermission).filter(CameraParameterPermission.camera_id == camera_id).delete(
        synchronize_session=False
    )
    db.query(CameraParameterValue).filter(CameraParameterValue.camera_id == camera_id).delete(
        synchronize_session=False
    )
    db.query(CameraParameterAssignment).filter(CameraParameterAssignment.camera_id == camera_id).delete(
        synchronize_session=False
    )
    db.query(AdminCameraAssignment).filter(AdminCameraAssignment.camera_id == camera_id).delete(
        synchronize_session=False
    )
    affected_user_ids = [
        int(row.user_id)
        for row in db.query(CameraAssignment.user_id)
        .filter(CameraAssignment.camera_id == camera_id)
        .all()
    ]
    db.query(CameraAssignment).filter(CameraAssignment.camera_id == camera_id).delete(synchronize_session=False)
    db.delete(camera)
    db.commit()

    event_bus.publish_event(
        "camera.deleted",
        {"camera_id": camera_id, "camera_name": cam_name},
        roles=["super_admin", "admin", "user"],
        notify_user_ids=affected_user_ids,
    )
    return {
        "message": f"Camera '{cam_name}' deleted",
        "deleted_camera_id": camera_id,
        "cloudflare_cleanup": cf_cleanup,
    }
