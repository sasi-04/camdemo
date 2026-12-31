"""
Dedicated Inspector API router mounted under /api/v1/inspector.

- Internal DB role remains `user`; display role label is `Inspector`.
- Every endpoint requires `get_current_inspector` (`role == 'user'`), strictly
  preventing cross-role confusion and IDOR access.
- Reuses existing camera, fleet, and parameter-allocation business logic with
  zero duplicated persistence or permission rules.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from pwdlib import PasswordHash
from sqlalchemy import func, or_, text
from sqlalchemy.orm import Session

from app.api.parameter_allocation import (
    AssignedParameterValueUpdate,
    get_assigned_camera_parameters,
    update_assigned_camera_parameter,
)
from app.core.password_policy import PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, validate_password_policy
from app.core.rate_limiter import check_rate_limit, get_verified_client_ip, hash_identity, rate_limit_response
from app.core.config import settings
from app.dependencies import get_current_inspector, get_db
from app.models.bus import Bus
from app.models.camera import Camera, USER_VISIBLE_LIFECYCLE_STATUSES
from app.models.camera_assignment import CameraAssignment
from app.models.camera_parameter_permission import CameraParameterPermission
from app.models.feds_camera_selection import FedsCameraSelection
from app.models.inspector_fleet_assignment import (
    InspectorBusAssignment,
    InspectorRouteAssignment,
)
from app.models.jetson_device import JetsonDevice
from app.models.passenger_validation import PassengerValidation
from app.models.route import Route
from app.models.user import User
from app.models.validator_device import ValidatorDevice
from app.services import admin_operations_service, camera_health_service, fleet_service
from app.services.audit_service import record_assignment_audit
from app.services.camera_relay import camera_relay_hub
from app.services.cloudflare_stream import stream_token_store
from app.services.user_service import hash_password, revoke_user_refresh_tokens

router = APIRouter()
_password_hash = PasswordHash.recommended()


class InspectorPasswordChangeRequest(BaseModel):
    current_password: str = Field(min_length=1, max_length=PASSWORD_MAX_LENGTH)
    new_password: str = Field(min_length=PASSWORD_MIN_LENGTH, max_length=PASSWORD_MAX_LENGTH)


def _iso(dt: Any) -> str | None:
    return dt.isoformat() if dt is not None else None


@router.get("/account")
def get_inspector_account(
    current_user: User = Depends(get_current_inspector),
):
    """Return non-sensitive profile details for the authenticated Inspector."""
    return {
        "id": current_user.id,
        "username": current_user.username,
        "full_name": current_user.full_name,
        "phone_number": current_user.phone_number,
        "age": current_user.age,
        "role": current_user.role,
        "role_label": "Inspector",
        "is_active": bool(getattr(current_user, "is_active", True)),
    }


@router.post("/change-password")
async def change_inspector_password(
    request: Request,
    data: InspectorPasswordChangeRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_inspector),
):
    """Allow an Inspector to rotate their own password using Argon2id and centralized policy."""
    client_ip = get_verified_client_ip(request)
    allowed, retry_after = check_rate_limit(
        "inspector_change_pw",
        hash_identity(f"{client_ip}:{current_user.id}"),
        settings.RATE_LIMIT_LOGIN_USER_PER_MIN,
        60,
    )
    if not allowed:
        return rate_limit_response(retry_after)

    if not _password_hash.verify(data.current_password, current_user.password_hash):
        raise HTTPException(status_code=401, detail="Current password is incorrect.")

    validate_password_policy(data.new_password, field_name="New password")
    if data.current_password == data.new_password:
        raise HTTPException(status_code=422, detail="New password must be different from the current password.")

    current_user.password_hash = hash_password(data.new_password)
    revoke_user_refresh_tokens(db, current_user.id)
    record_assignment_audit(
        db,
        actor_user_id=current_user.id,
        target_user_id=current_user.id,
        action="inspector_password_changed",
        details={"username": current_user.username},
    )
    db.commit()
    stream_token_store.revoke(user_id=current_user.id)
    await camera_relay_hub.disconnect_user_camera_viewers(current_user.id)
    return {"message": "Password changed successfully. Please sign in again if prompted."}


@router.get("/overview")
def get_inspector_overview(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_inspector),
):
    """
    Return the authenticated Inspector's assigned routes, buses, cameras,
    permission summary, and recent scoped parameter update history.
    Never exposes unassigned fleet resources, camera credentials, or raw RTSP URLs.
    """
    route_rows = (
        db.query(Route, InspectorRouteAssignment)
        .join(InspectorRouteAssignment, InspectorRouteAssignment.route_id == Route.id)
        .filter(
            InspectorRouteAssignment.user_id == current_user.id,
            InspectorRouteAssignment.status == "allocated",
        )
        .order_by(Route.route_id.asc())
        .all()
    )
    assigned_routes = [
        {
            "route_pk": r.id,
            "route_id": r.route_id,
            "route_name": r.route_name,
            "origin": r.origin_location,
            "destination": r.destination_location,
            "status": r.status,
            "assigned_at": _iso(a.assigned_at),
        }
        for r, a in route_rows
    ]
    assigned_route_pks = {r.id for r, _ in route_rows}

    bus_rows = (
        db.query(Bus, InspectorBusAssignment)
        .join(InspectorBusAssignment, InspectorBusAssignment.bus_id == Bus.id)
        .filter(
            InspectorBusAssignment.user_id == current_user.id,
            InspectorBusAssignment.status == "allocated",
        )
        .order_by(Bus.bus_id.asc())
        .all()
    )
    bus_pks = [b.id for b, _ in bus_rows]
    route_map = (
        {r.id: r.route_id for r in db.query(Route.id, Route.route_id).filter(Route.id.in_({b.current_route_id for b, _ in bus_rows if b.current_route_id})).all()}
        if bus_rows
        else {}
    )
    validator_map = (
        {v.bus_id: v for v in db.query(ValidatorDevice).filter(ValidatorDevice.bus_id.in_(bus_pks), ValidatorDevice.is_active.is_(True)).all()}
        if bus_pks
        else {}
    )
    jetson_map = (
        {j.bus_id: j for j in db.query(JetsonDevice).filter(JetsonDevice.bus_id.in_(bus_pks), JetsonDevice.is_active.is_(True)).all()}
        if bus_pks
        else {}
    )
    feds_map = (
        {s.bus_id: s.camera_id for s in db.query(FedsCameraSelection).filter(FedsCameraSelection.bus_id.in_(bus_pks)).all()}
        if bus_pks
        else {}
    )
    feds_cam_names = (
        dict(db.query(Camera.id, Camera.camera_name).filter(Camera.id.in_(list(feds_map.values()))).all())
        if feds_map
        else {}
    )
    assigned_buses = []
    for b, a in bus_rows:
        # Fail closed: hide buses whose current route is outside the Inspector's assigned routes.
        if b.current_route_id is not None and b.current_route_id not in assigned_route_pks:
            continue
        val = validator_map.get(b.id)
        jet = jetson_map.get(b.id)
        feds_cid = feds_map.get(b.id)
        ev_filter = or_(PassengerValidation.bus_ref_id == b.id, PassengerValidation.bus_id == b.bus_id)
        ev_count = int(db.query(func.count(PassengerValidation.id)).filter(ev_filter).scalar() or 0)
        latest_ev_at = db.query(func.max(PassengerValidation.received_at)).filter(ev_filter).scalar()
        mqtt_bus = fleet_service._read_mqtt_device_snapshot(b.bus_id)
        has_real_proc = ev_count > 0 or bool(mqtt_bus.get("last_camera_at"))
        assigned_buses.append({
            "bus_pk": b.id,
            "bus_id": b.bus_id,
            "registration_number": b.registration_number,
            "status": b.status,
            "current_route_id": route_map.get(b.current_route_id) if b.current_route_id else None,
            "validator_status": val.status if val else "missing",
            "jetson_device_id": jet.jetson_device_id if jet else None,
            "jetson_status": jet.connectivity_status if jet else "missing",
            "feds_camera_id": feds_cid,
            "feds_camera_name": feds_cam_names.get(feds_cid) if feds_cid else None,
            "feds_processing_status": "processing_events_received" if has_real_proc else "awaiting_real_events",
            "processing_events_count": ev_count,
            "latest_event_at": _iso(latest_ev_at),
            "mqtt_last_telemetry_at": mqtt_bus.get("last_telemetry_at"),
            "mqtt_last_camera_at": mqtt_bus.get("last_camera_at"),
            "assigned_at": _iso(a.assigned_at),
        })

    cam_rows = (
        db.query(CameraAssignment, Camera)
        .join(Camera, CameraAssignment.camera_id == Camera.id)
        .filter(
            CameraAssignment.user_id == current_user.id,
            CameraAssignment.status == "allocated",
            Camera.is_active.is_(True),
            Camera.lifecycle_status.in_(USER_VISIBLE_LIFECYCLE_STATUSES),
        )
        .order_by(Camera.id.asc())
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

    bus_code_by_pk = {b.id: b.bus_id for b, _ in bus_rows}
    assigned_cameras = []
    seen_cam_ids: set[int] = set()
    for assignment, camera in cam_rows:
        if camera.id in seen_cam_ids:
            continue
        if getattr(camera, "bus_id", None) is not None:
            ok, _ = admin_operations_service.check_inspector_camera_fleet_scope(db, current_user.id, camera.id)
            if not ok:
                continue
        seen_cam_ids.add(camera.id)
        t_mode = getattr(camera, "transport_mode", "relay") or "relay"
        sh = camera_health_service.get_camera_stream_health(camera, db=None)
        online = bool(sh.get("is_online")) if t_mode in ("relay", "simulation") else bool(getattr(camera, "is_online", False))
        assigned_cameras.append({
            "assignment_id": assignment.id,
            "camera_id": camera.id,
            "camera_name": camera.camera_name,
            "bus_id": bus_code_by_pk.get(camera.bus_id) if camera.bus_id else None,
            "source_type": getattr(camera, "source_type", "usb"),
            "connection_method": getattr(camera, "connection_method", "agent_relay"),
            "lifecycle_status": getattr(camera, "lifecycle_status", "ACTIVE"),
            "transport_mode": t_mode,
            "is_online": online,
            "simulated": bool(sh.get("simulated", False)) or t_mode == "simulation",
            "is_feds_selected": bool(camera.bus_id and feds_map.get(camera.bus_id) == camera.id),
            "last_heartbeat_at": sh.get("last_heartbeat_at") or _iso(camera.last_heartbeat_at),
            "permission_summary": {
                "view_count": view_counts.get(camera.id, 0),
                "edit_count": edit_counts.get(camera.id, 0),
            },
        })

    history_res = get_inspector_history(limit=15, db=db, current_user=current_user)
    return {
        "account": get_inspector_account(current_user),
        "metrics": {
            "assigned_routes": len(assigned_routes),
            "assigned_buses": len(assigned_buses),
            "assigned_cameras": len(assigned_cameras),
            "online_cameras": sum(1 for c in assigned_cameras if c["is_online"]),
            "editable_parameters": sum(c["permission_summary"]["edit_count"] for c in assigned_cameras),
            "view_only_parameters": sum(
                max(0, c["permission_summary"]["view_count"] - c["permission_summary"]["edit_count"])
                for c in assigned_cameras
            ),
        },
        "assigned_routes": assigned_routes,
        "assigned_buses": assigned_buses,
        "assigned_cameras": assigned_cameras,
        "recent_history": history_res["history"],
    }


@router.get("/cameras/{camera_id}/parameters")
def inspector_get_camera_parameters(
    camera_id: int,
    include_offline: bool = False,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_inspector),
):
    """Return strictly permitted parameters for an assigned camera (delegates to shared service)."""
    return get_assigned_camera_parameters(
        camera_id=camera_id,
        include_offline=include_offline,
        db=db,
        current_user=current_user,
    )


@router.put("/cameras/{camera_id}/parameters/{parameter_id}")
async def inspector_update_camera_parameter(
    camera_id: int,
    parameter_id: int,
    payload: AssignedParameterValueUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_inspector),
):
    """Update a specifically authorized (`edit`) parameter on an assigned camera."""
    return await update_assigned_camera_parameter(
        camera_id=camera_id,
        parameter_id=parameter_id,
        payload=payload,
        db=db,
        current_user=current_user,
    )


@router.get("/history")
def get_inspector_history(
    limit: int = Query(default=50, ge=1, le=200),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_inspector),
):
    """Return parameter update history strictly scoped to the Inspector's assigned cameras & permitted parameters."""
    rows = db.execute(
        text(
            """
            SELECT l.id, l.camera_id, c.camera_name, l.parameter_id,
                   p.name AS parameter_name, p.key AS parameter_key,
                   c.transport_mode,
                   l.changed_by, u.username AS changed_by_username,
                   COALESCE(l.scope, 'default') AS scope,
                   l.target_user_id,
                   l.old_value, l.new_value, l.changed_at
            FROM configuration_logs l
            JOIN cameras c ON c.id = l.camera_id
            JOIN camera_assignments ca
              ON ca.camera_id = l.camera_id
             AND ca.user_id = :uid
             AND ca.status = 'allocated'
            JOIN camera_parameter_permissions cpp
              ON cpp.camera_id = l.camera_id
             AND cpp.parameter_id = l.parameter_id
             AND cpp.user_id = :uid
             AND cpp.access_level IN ('view', 'edit')
            LEFT JOIN camera_parameters p ON p.id = l.parameter_id
            LEFT JOIN users u ON u.id = l.changed_by
            WHERE (COALESCE(l.scope, 'default') = 'default' OR l.target_user_id = :uid)
              AND c.is_active = TRUE
            ORDER BY l.changed_at DESC, l.id DESC
            LIMIT :limit
            """
        ),
        {"uid": current_user.id, "limit": limit},
    ).mappings().all()

    history = []
    for r in rows:
        item = dict(r)
        cam_id = int(item["camera_id"])
        ok, _ = admin_operations_service.check_inspector_camera_fleet_scope(db, current_user.id, cam_id)
        if not ok:
            continue
        item["simulated"] = (item.get("transport_mode") == "simulation")
        item["changed_at"] = _iso(item.get("changed_at"))
        history.append(item)

    return {"total": len(history), "history": history}


@router.get("/processing-results")
def get_inspector_processing_results(
    bus_pk: int | None = Query(default=None, ge=1),
    limit: int = Query(default=50, ge=1, le=100),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_inspector),
):
    """
    Return real persisted FEDS/validation processing results and MQTT device telemetry
    STRICTLY scoped to buses assigned to this Inspector within their assigned routes.
    Never exposes unassigned buses, fake events, credentials, or raw MQTT payloads.
    """
    assigned_route_pks = {
        int(r.route_id)
        for r in db.query(InspectorRouteAssignment.route_id)
        .filter(
            InspectorRouteAssignment.user_id == current_user.id,
            InspectorRouteAssignment.status == "allocated",
        )
        .all()
    }
    bus_rows = (
        db.query(Bus)
        .join(InspectorBusAssignment, InspectorBusAssignment.bus_id == Bus.id)
        .filter(
            InspectorBusAssignment.user_id == current_user.id,
            InspectorBusAssignment.status == "allocated",
        )
        .order_by(Bus.bus_id.asc())
        .all()
    )
    scoped_buses = [
        b for b in bus_rows
        if b.current_route_id is None or b.current_route_id in assigned_route_pks
    ]
    if bus_pk is not None:
        matched = [b for b in scoped_buses if b.id == bus_pk]
        if not matched:
            raise HTTPException(status_code=403, detail="Bus is not assigned to your Inspector account")
        scoped_buses = matched

    if not scoped_buses:
        return {"total": 0, "results": [], "bus_telemetry": []}

    bus_pks = [b.id for b in scoped_buses]
    bus_codes = [b.bus_id for b in scoped_buses]
    ev_filter = or_(
        PassengerValidation.bus_ref_id.in_(bus_pks),
        PassengerValidation.bus_id.in_(bus_codes),
    )
    total = int(db.query(func.count(PassengerValidation.id)).filter(ev_filter).scalar() or 0)
    rows = (
        db.query(PassengerValidation)
        .filter(ev_filter)
        .order_by(PassengerValidation.received_at.desc(), PassengerValidation.id.desc())
        .limit(limit)
        .all()
    )
    bus_telemetry = [
        {"bus_pk": b.id, "bus_id": b.bus_id, **fleet_service._read_mqtt_device_snapshot(b.bus_id)}
        for b in scoped_buses
    ]
    return {
        "total": total,
        "results": [
            {
                "id": r.id,
                "message_id": r.message_id,
                "bus_id": r.bus_id,
                "username": r.username,
                "passenger_name": r.passenger_name,
                "status_code": r.status_code,
                "is_valid": bool(r.is_valid),
                "validation_reason": r.validation_reason,
                "ticket_count": fleet_service._extract_safe_ticket_count(r.raw_payload),
                "received_at": _iso(r.received_at),
            }
            for r in rows
        ],
        "bus_telemetry": bus_telemetry,
    }
