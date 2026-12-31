"""
Transactional business logic for the complete Super Admin Fleet module.

Covers:
- Live platform dashboard aggregates (zero hardcoded stats, zero N+1 queries)
- Unified Route Master (`routes.route_id` = Route ID / Agency ID)
- Permanent Bus registry, route reassignment history, readiness enforcement
- Validator & Jetson device registries with portable same-bus ownership checks
- Camera-to-bus assignment/relocation history & compatibility classification
- Atomic FEDS camera selection & deletion-safe selection history
- Inspector fleet assignments overview & unified Super Admin audit log query
"""

from __future__ import annotations

from datetime import datetime, timezone
import ipaddress
import re
from typing import Any, Optional

from fastapi import HTTPException
from sqlalchemy import func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import settings
from app.services.camera_relay import camera_relay_hub

from app.models.assignment_audit_log import AssignmentAuditLog
from app.models.bus import Bus, BusRouteAssignment, OPERATIONAL_BUS_STATUSES
from app.models.camera import Camera
from app.models.camera_assignment import CameraAssignment
from app.models.camera_bus_assignment import CameraBusAssignment
from app.models.camera_parameter import CameraParameter
from app.models.camera_parameter_assignment import CameraParameterAssignment
from app.models.camera_parameter_permission import CameraParameterPermission
from app.models.camera_parameter_value import CameraParameterValue
from app.models.feds_camera_selection import (
    FedsCameraSelection,
    FedsCameraSelectionHistory,
)
from app.models.inspector_fleet_assignment import (
    InspectorBusAssignment,
    InspectorRouteAssignment,
)
from app.models.jetson_device import JetsonDevice
from app.models.parameter_type import ParameterType
from app.models.route import Route
from app.models.user import User
from app.models.user_camera_parameter_value import UserCameraParameterValue
from app.models.validator_device import ValidatorDevice
from app.core.crypto import build_rtsp_url, redact_rtsp_url
from app.models.passenger_validation import PassengerValidation
from app.services import camera_health_service, event_bus
from app.services.audit_service import record_assignment_audit
from app.services.fleet_validation import check_bus_feds_readiness, is_camera_feds_eligible


def _iso(dt: Optional[datetime]) -> Optional[str]:
    return dt.isoformat() if dt is not None else None


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _strip_secrets(value: Any) -> Any:
    """Recursively strip any accidental secret-bearing keys from metadata/audit snapshots."""
    forbidden = {"password", "password_hash", "encrypted_credentials", "token", "access_token", "refresh_token", "rtsp_url", "secret"}
    if isinstance(value, dict):
        return {k: _strip_secrets(v) for k, v in value.items() if str(k).lower() not in forbidden}
    if isinstance(value, list):
        return [_strip_secrets(v) for v in value]
    return value


def _serialize_route(route: Route, bus_count: int = 0) -> dict[str, Any]:
    return {
        "id": route.id,
        "route_id": route.route_id,
        "route_name": route.route_name,
        "description": route.description,
        "origin_location": route.origin_location,
        "destination_location": route.destination_location,
        "metadata_json": route.metadata_json or {},
        "status": route.status,
        "assigned_bus_count": bus_count,
        "created_by": route.created_by,
        "created_at": _iso(route.created_at),
        "updated_at": _iso(route.updated_at),
    }


def _serialize_validator(val: ValidatorDevice, bus_code: Optional[str] = None) -> dict[str, Any]:
    return {
        "id": val.id,
        "mac_address": val.mac_address,
        "bus_pk": val.bus_id,
        "bus_id": bus_code,
        "serial_number": val.serial_number,
        "status": val.status,
        "is_active": bool(val.is_active),
        "last_seen_at": _iso(val.last_seen_at),
        "metadata_json": _strip_secrets(val.metadata_json or {}),
        "created_at": _iso(val.created_at),
        "updated_at": _iso(val.updated_at),
    }


_HOSTNAME_RE = re.compile(
    r"^(?=.{1,253}$)(?!-)[A-Za-z0-9-]{1,63}(?<!-)(\.(?!-)[A-Za-z0-9-]{1,63}(?<!-))*$"
)


def validate_optional_lan_host(raw: Any) -> Optional[str]:
    """Validate optional private Jetson LAN IP (IPv4) or hostname; never accept URLs or credentials."""
    if raw is None:
        return None
    val = str(raw).strip()
    if not val:
        return None
    if any(ch in val for ch in ("/", "\\", "@", " ", "\t", "\n", "?")):
        raise HTTPException(
            status_code=422,
            detail="Jetson LAN IP must be a plain IPv4 address or hostname (no scheme, path, port, or spaces).",
        )
    if ":" in val:
        raise HTTPException(
            status_code=422,
            detail="Jetson LAN IP must be a plain IPv4 address or hostname without a port.",
        )
    try:
        return str(ipaddress.IPv4Address(val))
    except ipaddress.AddressValueError:
        pass
    # Reject numeric dotted quads with out-of-range octets such as 999.1.1.1
    if all(part.isdigit() for part in val.split(".")):
        raise HTTPException(status_code=422, detail="Invalid IPv4 address format for Jetson LAN IP.")
    if not _HOSTNAME_RE.fullmatch(val):
        raise HTTPException(status_code=422, detail="Invalid hostname format for Jetson LAN IP.")
    return val.lower()


def _sanitize_jetson_metadata(raw: Optional[dict[str, Any]]) -> dict[str, Any]:
    cleaned = _strip_secrets(raw or {})
    if "lan_ip" in cleaned:
        lan_ip = validate_optional_lan_host(cleaned.get("lan_ip"))
        if lan_ip:
            cleaned["lan_ip"] = lan_ip
        else:
            cleaned.pop("lan_ip", None)
    if "notes" in cleaned and cleaned.get("notes") is not None:
        notes = str(cleaned["notes"]).strip()[:300]
        if notes:
            cleaned["notes"] = notes
        else:
            cleaned.pop("notes", None)
    return cleaned


def _serialize_jetson(
    jet: JetsonDevice,
    bus_code: Optional[str] = None,
    route_code: Optional[str] = None,
    validator_mac: Optional[str] = None,
    *,
    live_agent: Optional[dict[str, Any]] = None,
    assigned_camera_count: int = 0,
) -> dict[str, Any]:
    meta = _strip_secrets(jet.metadata_json or {})
    agent_id_live = str((live_agent or {}).get("agent_id") or "").strip()
    is_live_match = bool(
        live_agent
        and live_agent.get("connected")
        and agent_id_live
        and agent_id_live == jet.jetson_device_id
    )
    auth_configured = bool((settings.CAMERA_AGENT_TOKEN or "").strip())
    return {
        "id": jet.id,
        "jetson_device_id": jet.jetson_device_id,
        "bus_pk": jet.bus_id,
        "bus_id": bus_code,
        "route_id": route_code,  # Follows its bus's current route dynamically
        "validator_device_id": jet.validator_device_id,
        "validator_mac_address": validator_mac,
        "connectivity_status": jet.connectivity_status,
        "is_active": bool(jet.is_active),
        "last_heartbeat_at": _iso(jet.last_heartbeat_at),
        "metadata_json": meta,
        "lan_ip": meta.get("lan_ip") or None,
        "notes": meta.get("notes") or None,
        "assigned_camera_count": int(assigned_camera_count),
        "agent_auth_configured": auth_configured,
        "live_agent_connected": is_live_match,
        "live_agent_version": live_agent.get("agent_version") if is_live_match else None,
        "live_last_heartbeat_at": live_agent.get("last_heartbeat_at") if is_live_match else None,
        "agent_runtime_status": (
            "connected"
            if is_live_match
            else ("auth_missing" if not auth_configured else "awaiting_agent")
        ),
        "connectivity_integration_status": "pending_seedjetson_agent_contract",
        "created_at": _iso(jet.created_at),
        "updated_at": _iso(jet.updated_at),
    }


# ---------------------------------------------------------------------------
# 1. Super Admin Platform & Fleet Dashboard (live DB aggregates)
# ---------------------------------------------------------------------------

def get_super_admin_dashboard_summary(db: Session) -> dict[str, Any]:
    bus_rows = db.query(Bus).all()
    route_rows = db.query(Route).all()
    val_rows = db.query(ValidatorDevice).all()
    jet_rows = db.query(JetsonDevice).all()
    cam_rows = db.query(Camera).all()
    sel_rows = db.query(FedsCameraSelection).all()

    user_counts = dict(
        db.query(User.role, func.count(User.id)).group_by(User.role).all()
    )

    route_by_id = {r.id: r for r in route_rows}
    cam_by_id = {c.id: c for c in cam_rows}
    sel_by_bus = {s.bus_id: s for s in sel_rows}

    active_val_by_bus: dict[int, ValidatorDevice] = {}
    for v in val_rows:
        if v.is_active and v.bus_id is not None:
            active_val_by_bus[v.bus_id] = v

    active_jet_by_bus: dict[int, JetsonDevice] = {}
    for j in jet_rows:
        if j.is_active and j.bus_id is not None:
            active_jet_by_bus[j.bus_id] = j

    cams_by_bus: dict[int, list[Camera]] = {}
    for c in cam_rows:
        if c.bus_id is not None:
            cams_by_bus.setdefault(c.bus_id, []).append(c)

    buses_attention: list[dict[str, Any]] = []
    buses_missing_config: list[dict[str, Any]] = []
    for b in bus_rows:
        missing: list[str] = []
        route = route_by_id.get(b.current_route_id) if b.current_route_id else None
        if route is None or route.status != "active":
            missing.append("active_route_assignment")
        if b.id not in active_val_by_bus:
            missing.append("single_active_validator")
        if b.id not in active_jet_by_bus:
            missing.append("single_active_jetson")
        bus_cams = [c for c in cams_by_bus.get(b.id, []) if c.is_active]
        if not bus_cams:
            missing.append("at_least_one_active_camera")
        sel = sel_by_bus.get(b.id)
        if sel is None:
            missing.append("single_feds_selected_camera")
        else:
            sel_cam = cam_by_id.get(sel.camera_id)
            if sel_cam is None or not is_camera_feds_eligible(sel_cam):
                missing.append("eligible_feds_selected_camera")

        if missing and b.status not in ("retired", "inactive"):
            item = {
                "id": b.id,
                "bus_id": b.bus_id,
                "status": b.status,
                "route_id": route.route_id if route else None,
                "missing": missing,
            }
            buses_missing_config.append(item)
            buses_attention.append(item)

    device_issues: list[dict[str, Any]] = []
    bus_code_by_id = {b.id: b.bus_id for b in bus_rows}
    for j in jet_rows:
        if j.is_active and j.connectivity_status in ("offline", "degraded"):
            device_issues.append({
                "device_type": "jetson",
                "id": j.id,
                "identifier": j.jetson_device_id,
                "bus_id": bus_code_by_id.get(j.bus_id),
                "status": j.connectivity_status,
                "last_heartbeat_at": _iso(j.last_heartbeat_at),
            })
    for v in val_rows:
        if v.is_active and v.status in ("offline", "maintenance"):
            device_issues.append({
                "device_type": "validator",
                "id": v.id,
                "identifier": v.mac_address,
                "bus_id": bus_code_by_id.get(v.bus_id),
                "status": v.status,
                "last_seen_at": _iso(v.last_seen_at),
            })

    effective_online_by_cam: dict[int, bool] = {}
    for c in cam_rows:
        sh = camera_health_service.get_camera_stream_health(c, db=None)
        is_relay = (getattr(c, "transport_mode", "relay") or "relay") == "relay"
        effective_online_by_cam[c.id] = bool(sh.get("is_online")) if is_relay else bool(getattr(c, "is_online", False))

    camera_issues = [
        {
            "id": c.id,
            "camera_name": c.camera_name,
            "bus_id": bus_code_by_id.get(c.bus_id),
            "lifecycle_status": c.lifecycle_status,
            "is_online": effective_online_by_cam.get(c.id, False),
            "last_error": c.last_error,
        }
        for c in cam_rows
        if c.is_active and (not effective_online_by_cam.get(c.id, False) or c.lifecycle_status in ("OFFLINE", "CONNECTION_ERROR"))
    ]

    recent_logs = (
        db.query(AssignmentAuditLog)
        .order_by(AssignmentAuditLog.created_at.desc(), AssignmentAuditLog.id.desc())
        .limit(12)
        .all()
    )
    actor_ids = {l.actor_user_id for l in recent_logs if l.actor_user_id is not None}
    actor_map = (
        dict(db.query(User.id, User.username).filter(User.id.in_(actor_ids)).all())
        if actor_ids
        else {}
    )

    return {
        "metrics": {
            "total_buses": len(bus_rows),
            "ready_buses": sum(1 for b in bus_rows if b.status == "ready"),
            "configuring_buses": sum(1 for b in bus_rows if b.status == "configuring"),
            "active_buses": sum(1 for b in bus_rows if b.status == "active"),
            "total_routes": len(route_rows),
            "active_routes": sum(1 for r in route_rows if r.status == "active"),
            "total_validators": len(val_rows),
            "active_validators": sum(1 for v in val_rows if v.is_active),
            "total_jetson_devices": len(jet_rows),
            "active_jetson_devices": sum(1 for j in jet_rows if j.is_active),
            "total_cameras": len(cam_rows),
            "online_cameras": sum(1 for c in cam_rows if c.is_active and effective_online_by_cam.get(c.id, False)),
            "offline_cameras": sum(1 for c in cam_rows if c.is_active and not effective_online_by_cam.get(c.id, False)),
            "verified_cameras": sum(1 for c in cam_rows if c.lifecycle_status in ("VERIFIED", "ACTIVE", "ASSIGNED")),
            "feds_selected_cameras": len(sel_rows),
            "total_admins": int(user_counts.get("admin", 0)),
            "total_inspectors": int(user_counts.get("user", 0)),
        },
        "buses_requiring_attention": buses_attention[:10],
        "buses_missing_configuration": buses_missing_config[:10],
        "device_connection_issues": device_issues[:10],
        "camera_connectivity_issues": camera_issues[:10],
        "recent_activity": [
            {
                "id": entry.id,
                "action": entry.action,
                "actor_username": actor_map.get(entry.actor_user_id),
                "camera_id": entry.camera_id,
                "details": _strip_secrets(entry.details or {}),
                "created_at": _iso(entry.created_at),
            }
            for entry in recent_logs
        ],
    }


# ---------------------------------------------------------------------------
# 2. Route Master (unified Route ID / Agency ID)
# ---------------------------------------------------------------------------

def list_routes(
    db: Session,
    *,
    search: Optional[str] = None,
    status_filter: Optional[str] = None,
    page: int = 1,
    limit: int = 50,
) -> dict[str, Any]:
    q = db.query(Route)
    if status_filter and status_filter != "all":
        q = q.filter(Route.status == status_filter)
    if search:
        term = f"%{search.strip().lower()}%"
        q = q.filter(
            or_(
                func.lower(Route.route_id).like(term),
                func.lower(func.coalesce(Route.route_name, "")).like(term),
                func.lower(func.coalesce(Route.origin_location, "")).like(term),
                func.lower(func.coalesce(Route.destination_location, "")).like(term),
            )
        )
    total = q.count()
    routes = q.order_by(Route.route_id.asc()).offset((page - 1) * limit).limit(limit).all()
    route_ids = [r.id for r in routes]
    bus_counts = (
        dict(
            db.query(Bus.current_route_id, func.count(Bus.id))
            .filter(Bus.current_route_id.in_(route_ids))
            .group_by(Bus.current_route_id)
            .all()
        )
        if route_ids
        else {}
    )
    return {
        "total": total,
        "page": page,
        "limit": limit,
        "routes": [_serialize_route(r, int(bus_counts.get(r.id, 0))) for r in routes],
    }


def _publish_scoped_fleet_event(
    db: Session,
    event: str,
    data: dict[str, Any],
    *,
    route_pk: Optional[int] = None,
    bus_pk: Optional[int] = None,
) -> None:
    """Emit fleet WS event to SA/Admin plus strictly assigned Inspectors only (zero cross-user leak)."""
    assigned_uids: list[int] = []
    try:
        if bus_pk is not None:
            assigned_uids = [
                int(row.user_id)
                for row in db.query(InspectorBusAssignment.user_id)
                .filter(
                    InspectorBusAssignment.bus_id == int(bus_pk),
                    InspectorBusAssignment.status == "allocated",
                )
                .all()
            ]
        elif route_pk is not None:
            assigned_uids = [
                int(row.user_id)
                for row in db.query(InspectorRouteAssignment.user_id)
                .filter(
                    InspectorRouteAssignment.route_id == int(route_pk),
                    InspectorRouteAssignment.status == "allocated",
                )
                .all()
            ]
    except Exception:
        # Fail closed: do not broadcast to any Inspector if scoping lookup fails.
        assigned_uids = []
    event_bus.publish_event(
        event,
        data,
        roles=["super_admin", "admin", "user"] if assigned_uids else ["super_admin", "admin"],
        notify_user_ids=assigned_uids or None,
    )


def create_route(db: Session, payload: dict[str, Any], *, actor_user_id: int) -> dict[str, Any]:
    dup = db.query(Route.id).filter(Route.route_id == payload["route_id"]).first()
    if dup:
        raise HTTPException(status_code=409, detail=f"Route ID '{payload['route_id']}' already exists")
    route = Route(
        route_id=payload["route_id"],
        route_name=payload.get("route_name"),
        description=payload.get("description"),
        origin_location=payload.get("origin_location"),
        destination_location=payload.get("destination_location"),
        metadata_json=_strip_secrets(payload.get("metadata_json") or {}),
        status="active",
        created_by=actor_user_id,
    )
    try:
        db.add(route)
        db.flush()
        record_assignment_audit(
            db,
            actor_user_id=actor_user_id,
            action="route_created",
            details={"resource_type": "route", "resource_id": route.id, "route_id": route.route_id, "new_value": {"route_id": route.route_id, "route_name": route.route_name, "status": route.status}},
        )
        db.commit()
        db.refresh(route)
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail=f"Route ID '{payload['route_id']}' already exists")
    _publish_scoped_fleet_event(
        db,
        "route.updated",
        {"route_pk": route.id, "route_id": route.route_id, "status": route.status, "action": "created"},
        route_pk=route.id,
    )
    return _serialize_route(route, 0)


def update_route(db: Session, route_pk: int, updates: dict[str, Any], *, actor_user_id: int) -> dict[str, Any]:
    route = db.query(Route).filter(Route.id == route_pk).first()
    if not route:
        raise HTTPException(status_code=404, detail="Route not found")
    if not updates:
        raise HTTPException(status_code=400, detail="No update fields provided")
    prev = {k: getattr(route, k) for k in updates.keys() if hasattr(route, k)}
    for k, v in updates.items():
        if k == "metadata_json" and v is not None:
            v = _strip_secrets(v)
        setattr(route, k, v)
    record_assignment_audit(
        db,
        actor_user_id=actor_user_id,
        action="route_updated",
        details={"resource_type": "route", "resource_id": route.id, "route_id": route.route_id, "previous_value": prev, "new_value": _strip_secrets(updates)},
    )
    db.commit()
    db.refresh(route)
    count = db.query(Bus.id).filter(Bus.current_route_id == route.id).count()
    _publish_scoped_fleet_event(
        db,
        "route.updated",
        {"route_pk": route.id, "route_id": route.route_id, "status": route.status, "action": "updated"},
        route_pk=route.id,
    )
    return _serialize_route(route, count)


def set_route_status(db: Session, route_pk: int, status_value: str, *, actor_user_id: int) -> dict[str, Any]:
    route = db.query(Route).filter(Route.id == route_pk).first()
    if not route:
        raise HTTPException(status_code=404, detail="Route not found")
    prev_status = route.status
    if status_value == "archived":
        active_bus_count = db.query(Bus.id).filter(Bus.current_route_id == route.id).count()
        if active_bus_count > 0:
            raise HTTPException(
                status_code=409,
                detail=f"Cannot archive route '{route.route_id}' while {active_bus_count} bus(es) are assigned to it.",
            )
    route.status = status_value
    record_assignment_audit(
        db,
        actor_user_id=actor_user_id,
        action="route_status_changed",
        details={"resource_type": "route", "resource_id": route.id, "route_id": route.route_id, "previous_value": {"status": prev_status}, "new_value": {"status": status_value}},
    )
    db.commit()
    db.refresh(route)
    count = db.query(Bus.id).filter(Bus.current_route_id == route.id).count()
    _publish_scoped_fleet_event(
        db,
        "route.updated",
        {"route_pk": route.id, "route_id": route.route_id, "status": route.status, "action": "updated"},
        route_pk=route.id,
    )
    return _serialize_route(route, count)


def get_route_history(db: Session, route_pk: int) -> list[dict[str, Any]]:
    route = db.query(Route).filter(Route.id == route_pk).first()
    if not route:
        raise HTTPException(status_code=404, detail="Route not found")
    rows = (
        db.query(BusRouteAssignment, Bus.bus_id)
        .join(Bus, Bus.id == BusRouteAssignment.bus_id)
        .filter(
            or_(
                BusRouteAssignment.route_id == route_pk,
                BusRouteAssignment.previous_route_id == route_pk,
            )
        )
        .order_by(BusRouteAssignment.effective_from.desc(), BusRouteAssignment.id.desc())
        .limit(100)
        .all()
    )
    actor_ids = {r.assigned_by for r, _ in rows if r.assigned_by is not None}
    actor_map = dict(db.query(User.id, User.username).filter(User.id.in_(actor_ids)).all()) if actor_ids else {}
    return [
        {
            "id": row.id,
            "bus_pk": row.bus_id,
            "bus_id": bus_code,
            "route_pk": row.route_id,
            "route_id_snapshot": row.route_id_snapshot,
            "previous_route_pk": row.previous_route_id,
            "assigned_by_username": actor_map.get(row.assigned_by),
            "reason": row.reason,
            "effective_from": _iso(row.effective_from),
            "effective_to": _iso(row.effective_to),
        }
        for row, bus_code in rows
    ]


# ---------------------------------------------------------------------------
# 3. Bus Management & Readiness
# ---------------------------------------------------------------------------

def _build_bus_summary_rows(db: Session, buses: list[Bus]) -> list[dict[str, Any]]:
    if not buses:
        return []
    bus_pks = [b.id for b in buses]
    route_pks = {b.current_route_id for b in buses if b.current_route_id is not None}
    route_map = (
        {r.id: r for r in db.query(Route).filter(Route.id.in_(route_pks)).all()}
        if route_pks
        else {}
    )
    val_map = {
        v.bus_id: v
        for v in db.query(ValidatorDevice).filter(ValidatorDevice.bus_id.in_(bus_pks), ValidatorDevice.is_active.is_(True)).all()
    }
    jet_map = {
        j.bus_id: j
        for j in db.query(JetsonDevice).filter(JetsonDevice.bus_id.in_(bus_pks), JetsonDevice.is_active.is_(True)).all()
    }
    cam_rows = db.query(Camera).filter(Camera.bus_id.in_(bus_pks)).all()
    cams_by_bus: dict[int, list[Camera]] = {}
    cam_by_id: dict[int, Camera] = {}
    for c in cam_rows:
        cams_by_bus.setdefault(c.bus_id, []).append(c)
        cam_by_id[c.id] = c
    sel_map = {
        s.bus_id: s
        for s in db.query(FedsCameraSelection).filter(FedsCameraSelection.bus_id.in_(bus_pks)).all()
    }

    result: list[dict[str, Any]] = []
    for b in buses:
        route = route_map.get(b.current_route_id)
        val = val_map.get(b.id)
        jet = jet_map.get(b.id)
        cams = cams_by_bus.get(b.id, [])
        sel = sel_map.get(b.id)
        sel_cam = cam_by_id.get(sel.camera_id) if sel else None
        missing: list[str] = []
        if route is None or route.status != "active":
            missing.append("active_route_assignment")
        if val is None:
            missing.append("single_active_validator")
        if jet is None:
            missing.append("single_active_jetson")
        if not any(c.is_active for c in cams):
            missing.append("at_least_one_active_camera")
        if sel_cam is None:
            missing.append("single_feds_selected_camera")
        elif not is_camera_feds_eligible(sel_cam):
            missing.append("eligible_feds_selected_camera")

        result.append({
            "id": b.id,
            "bus_id": b.bus_id,
            "registration_number": b.registration_number,
            "current_route_pk": b.current_route_id,
            "current_route_id": route.route_id if route else None,
            "current_route_name": route.route_name if route else None,
            "current_route_status": route.status if route else None,
            "status": b.status,
            "fleet_metadata": _strip_secrets(b.fleet_metadata or {}),
            "validator": _serialize_validator(val, b.bus_id) if val else None,
            "jetson": _serialize_jetson(jet, b.bus_id, route.route_id if route else None, val.mac_address if val and jet.validator_device_id == val.id else None) if jet else None,
            "camera_count": len(cams),
            "active_camera_count": sum(1 for c in cams if c.is_active),
            "selected_feds_camera": (
                {
                    "camera_id": sel_cam.id,
                    "camera_name": sel_cam.camera_name,
                    "lifecycle_status": sel_cam.lifecycle_status,
                    "is_active": bool(sel_cam.is_active),
                    "is_online": bool(sel_cam.is_online),
                    "selected_at": _iso(sel.selected_at),
                }
                if sel_cam
                else None
            ),
            "readiness": {"ready": len(missing) == 0, "missing": missing},
            "created_at": _iso(b.created_at),
            "updated_at": _iso(b.updated_at),
        })
    return result


def list_buses(
    db: Session,
    *,
    search: Optional[str] = None,
    route_pk: Optional[int] = None,
    status_filter: Optional[str] = None,
    page: int = 1,
    limit: int = 50,
) -> dict[str, Any]:
    q = db.query(Bus)
    if route_pk is not None:
        q = q.filter(Bus.current_route_id == route_pk)
    if status_filter and status_filter != "all":
        q = q.filter(Bus.status == status_filter)
    if search:
        term = f"%{search.strip().lower()}%"
        q = q.filter(
            or_(
                func.lower(Bus.bus_id).like(term),
                func.lower(func.coalesce(Bus.registration_number, "")).like(term),
            )
        )
    total = q.count()
    buses = q.order_by(Bus.bus_id.asc()).offset((page - 1) * limit).limit(limit).all()
    return {
        "total": total,
        "page": page,
        "limit": limit,
        "buses": _build_bus_summary_rows(db, buses),
    }


def create_bus(db: Session, payload: dict[str, Any], *, actor_user_id: int) -> dict[str, Any]:
    if db.query(Bus.id).filter(Bus.bus_id == payload["bus_id"]).first():
        raise HTTPException(status_code=409, detail=f"Bus ID '{payload['bus_id']}' already exists")
    route: Optional[Route] = None
    if payload.get("current_route_id") is not None:
        route = db.query(Route).filter(Route.id == payload["current_route_id"]).first()
        if not route:
            raise HTTPException(status_code=404, detail="Selected route not found")
        if route.status != "active":
            raise HTTPException(status_code=409, detail="Cannot assign an inactive or archived route to a bus")
    bus = Bus(
        bus_id=payload["bus_id"],
        registration_number=payload.get("registration_number"),
        current_route_id=route.id if route else None,
        fleet_metadata=_strip_secrets(payload.get("fleet_metadata") or {}),
        status="configuring",
        created_by=actor_user_id,
    )
    try:
        db.add(bus)
        db.flush()
        if route is not None:
            db.add(
                BusRouteAssignment(
                    bus_id=bus.id,
                    route_id=route.id,
                    route_id_snapshot=route.route_id,
                    assigned_by=actor_user_id,
                    reason=payload.get("reason") or "Initial bus registration",
                )
            )
        record_assignment_audit(
            db,
            actor_user_id=actor_user_id,
            action="bus_created",
            details={"resource_type": "bus", "resource_id": bus.id, "bus_id": bus.bus_id, "new_value": {"bus_id": bus.bus_id, "route_id": route.route_id if route else None, "status": "configuring"}},
        )
        db.commit()
        db.refresh(bus)
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Bus ID or registration number already exists")
    _publish_scoped_fleet_event(
        db,
        "bus.updated",
        {"bus_pk": bus.id, "bus_id": bus.bus_id, "route_pk": bus.current_route_id, "action": "created"},
        bus_pk=bus.id,
    )
    return _build_bus_summary_rows(db, [bus])[0]


def update_bus(db: Session, bus_pk: int, updates: dict[str, Any], *, actor_user_id: int) -> dict[str, Any]:
    bus = db.query(Bus).filter(Bus.id == bus_pk).with_for_update().first()
    if not bus:
        raise HTTPException(status_code=404, detail="Bus not found")
    if not updates:
        raise HTTPException(status_code=400, detail="No update fields provided")
    prev = {k: getattr(bus, k) for k in updates.keys() if hasattr(bus, k)}
    for k, v in updates.items():
        if k == "fleet_metadata" and v is not None:
            v = _strip_secrets(v)
        setattr(bus, k, v)
    record_assignment_audit(
        db,
        actor_user_id=actor_user_id,
        action="bus_updated",
        details={"resource_type": "bus", "resource_id": bus.id, "bus_id": bus.bus_id, "previous_value": prev, "new_value": _strip_secrets(updates)},
    )
    try:
        db.commit()
        db.refresh(bus)
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Registration number already exists on another bus")
    _publish_scoped_fleet_event(
        db,
        "bus.updated",
        {"bus_pk": bus.id, "bus_id": bus.bus_id, "route_pk": bus.current_route_id, "action": "updated"},
        bus_pk=bus.id,
    )
    return _build_bus_summary_rows(db, [bus])[0]


def reassign_bus_route(
    db: Session,
    bus_pk: int,
    route_pk: Optional[int],
    *,
    reason: Optional[str],
    actor_user_id: int,
) -> dict[str, Any]:
    bus = db.query(Bus).filter(Bus.id == bus_pk).with_for_update().first()
    if not bus:
        raise HTTPException(status_code=404, detail="Bus not found")
    prev_route_pk = bus.current_route_id
    prev_route = db.query(Route).filter(Route.id == prev_route_pk).first() if prev_route_pk else None
    new_route: Optional[Route] = None
    if route_pk is not None:
        new_route = db.query(Route).filter(Route.id == route_pk).first()
        if not new_route:
            raise HTTPException(status_code=404, detail="Route not found")
        if new_route.status != "active":
            raise HTTPException(status_code=409, detail="Cannot assign an inactive or archived route")
    elif bus.status in OPERATIONAL_BUS_STATUSES:
        raise HTTPException(
            status_code=409,
            detail="Cannot remove route from a ready/active bus; transition bus status first.",
        )

    now = _utcnow()
    open_row = (
        db.query(BusRouteAssignment)
        .filter(BusRouteAssignment.bus_id == bus.id, BusRouteAssignment.effective_to.is_(None))
        .first()
    )
    if open_row is not None:
        open_row.effective_to = now

    bus.current_route_id = new_route.id if new_route else None
    db.add(
        BusRouteAssignment(
            bus_id=bus.id,
            route_id=new_route.id if new_route else None,
            previous_route_id=prev_route_pk,
            route_id_snapshot=new_route.route_id if new_route else None,
            assigned_by=actor_user_id,
            reason=reason,
            effective_from=now,
        )
    )
    record_assignment_audit(
        db,
        actor_user_id=actor_user_id,
        action="bus_route_reassigned",
        details={
            "resource_type": "bus",
            "resource_id": bus.id,
            "bus_id": bus.bus_id,
            "previous_value": {"route_id": prev_route.route_id if prev_route else None},
            "new_value": {"route_id": new_route.route_id if new_route else None},
            "reason": reason,
        },
    )
    db.commit()
    db.refresh(bus)
    _publish_scoped_fleet_event(
        db,
        "bus.updated",
        {"bus_pk": bus.id, "bus_id": bus.bus_id, "route_pk": bus.current_route_id, "status": bus.status, "action": "updated"},
        bus_pk=bus.id,
    )
    return _build_bus_summary_rows(db, [bus])[0]


def update_bus_status(
    db: Session,
    bus_pk: int,
    new_status: str,
    *,
    reason: Optional[str],
    actor_user_id: int,
) -> dict[str, Any]:
    bus = db.query(Bus).filter(Bus.id == bus_pk).with_for_update().first()
    if not bus:
        raise HTTPException(status_code=404, detail="Bus not found")
    prev_status = bus.status
    if new_status in OPERATIONAL_BUS_STATUSES:
        readiness = check_bus_feds_readiness(db, bus.id)
        if not readiness["ready"]:
            raise HTTPException(
                status_code=409,
                detail=f"Bus '{bus.bus_id}' is not ready for status '{new_status}'. Missing: {', '.join(readiness['missing'])}",
            )
    bus.status = new_status
    record_assignment_audit(
        db,
        actor_user_id=actor_user_id,
        action="bus_status_changed",
        details={
            "resource_type": "bus",
            "resource_id": bus.id,
            "bus_id": bus.bus_id,
            "previous_value": {"status": prev_status},
            "new_value": {"status": new_status},
            "reason": reason,
        },
    )
    db.commit()
    db.refresh(bus)
    _publish_scoped_fleet_event(
        db,
        "bus.updated",
        {"bus_pk": bus.id, "bus_id": bus.bus_id, "route_pk": bus.current_route_id, "status": bus.status, "action": "updated"},
        bus_pk=bus.id,
    )
    return _build_bus_summary_rows(db, [bus])[0]


def get_bus_detail(db: Session, bus_pk: int) -> dict[str, Any]:
    bus = db.query(Bus).filter(Bus.id == bus_pk).first()
    if not bus:
        raise HTTPException(status_code=404, detail="Bus not found")
    summary = _build_bus_summary_rows(db, [bus])[0]
    cams = db.query(Camera).filter(Camera.bus_id == bus.id).order_by(Camera.id.asc()).all()
    sel = db.query(FedsCameraSelection).filter(FedsCameraSelection.bus_id == bus.id).first()
    selected_cam_id = sel.camera_id if sel else None

    route_hist = (
        db.query(BusRouteAssignment)
        .filter(BusRouteAssignment.bus_id == bus.id)
        .order_by(BusRouteAssignment.effective_from.desc(), BusRouteAssignment.id.desc())
        .limit(50)
        .all()
    )
    sel_hist = (
        db.query(FedsCameraSelectionHistory)
        .filter(FedsCameraSelectionHistory.bus_id == bus.id)
        .order_by(FedsCameraSelectionHistory.effective_from.desc(), FedsCameraSelectionHistory.id.desc())
        .limit(50)
        .all()
    )
    all_vals = (
        db.query(ValidatorDevice)
        .filter(ValidatorDevice.bus_id == bus.id)
        .order_by(ValidatorDevice.is_active.desc(), ValidatorDevice.id.desc())
        .all()
    )
    all_jets = (
        db.query(JetsonDevice)
        .filter(JetsonDevice.bus_id == bus.id)
        .order_by(JetsonDevice.is_active.desc(), JetsonDevice.id.desc())
        .all()
    )
    audits = (
        db.query(AssignmentAuditLog)
        .filter(AssignmentAuditLog.details["bus_id"].astext == bus.bus_id)
        .order_by(AssignmentAuditLog.created_at.desc(), AssignmentAuditLog.id.desc())
        .limit(30)
        .all()
    )
    actor_ids = (
        {r.assigned_by for r in route_hist if r.assigned_by}
        | {s.changed_by for s in sel_hist if s.changed_by}
        | {a.actor_user_id for a in audits if a.actor_user_id}
    )
    actor_map = dict(db.query(User.id, User.username).filter(User.id.in_(actor_ids)).all()) if actor_ids else {}

    summary.update({
        "cameras": [
            {
                "id": c.id,
                "camera_name": c.camera_name,
                "source_type": c.source_type,
                "connection_method": c.connection_method,
                "lifecycle_status": c.lifecycle_status,
                "is_active": bool(c.is_active),
                "is_online": bool(c.is_online),
                "is_selected_feds": c.id == selected_cam_id,
                "feds_eligible": is_camera_feds_eligible(c),
            }
            for c in cams
        ],
        "validator_history": [_serialize_validator(v, bus.bus_id) for v in all_vals],
        "jetson_history": [_serialize_jetson(j, bus.bus_id, summary["current_route_id"]) for j in all_jets],
        "route_history": [
            {
                "id": r.id,
                "route_id_snapshot": r.route_id_snapshot,
                "previous_route_pk": r.previous_route_id,
                "assigned_by_username": actor_map.get(r.assigned_by),
                "reason": r.reason,
                "effective_from": _iso(r.effective_from),
                "effective_to": _iso(r.effective_to),
            }
            for r in route_hist
        ],
        "feds_selection_history": [
            {
                "id": h.id,
                "selected_camera_id": h.selected_camera_id,
                "selected_camera_id_snapshot": h.selected_camera_id_snapshot,
                "selected_camera_name_snapshot": h.selected_camera_name_snapshot,
                "previous_camera_id_snapshot": h.previous_camera_id_snapshot,
                "previous_camera_name_snapshot": h.previous_camera_name_snapshot,
                "changed_by_username": actor_map.get(h.changed_by),
                "reason": h.reason,
                "effective_from": _iso(h.effective_from),
                "effective_to": _iso(h.effective_to),
            }
            for h in sel_hist
        ],
        "audit_logs": [
            {
                "id": a.id,
                "action": a.action,
                "actor_username": actor_map.get(a.actor_user_id),
                "details": _strip_secrets(a.details or {}),
                "created_at": _iso(a.created_at),
            }
            for a in audits
        ],
    })
    return summary


# ---------------------------------------------------------------------------
# 4. Validator Device Management
# ---------------------------------------------------------------------------

def list_validators(
    db: Session,
    *,
    search: Optional[str] = None,
    active_only: Optional[bool] = None,
    page: int = 1,
    limit: int = 50,
) -> dict[str, Any]:
    q = db.query(ValidatorDevice, Bus.bus_id).outerjoin(Bus, Bus.id == ValidatorDevice.bus_id)
    if active_only is not None:
        q = q.filter(ValidatorDevice.is_active.is_(active_only))
    if search:
        term = f"%{search.strip().lower()}%"
        q = q.filter(
            or_(
                func.lower(ValidatorDevice.mac_address).like(term),
                func.lower(func.coalesce(ValidatorDevice.serial_number, "")).like(term),
                func.lower(func.coalesce(Bus.bus_id, "")).like(term),
            )
        )
    total = q.count()
    rows = q.order_by(ValidatorDevice.id.asc()).offset((page - 1) * limit).limit(limit).all()
    return {
        "total": total,
        "page": page,
        "limit": limit,
        "validators": [_serialize_validator(v, bus_code) for v, bus_code in rows],
    }


def create_validator(db: Session, payload: dict[str, Any], *, actor_user_id: int) -> dict[str, Any]:
    if db.query(ValidatorDevice.id).filter(ValidatorDevice.mac_address == payload["mac_address"]).first():
        raise HTTPException(status_code=409, detail="Validator MAC address is already registered")
    bus: Optional[Bus] = None
    if payload.get("bus_pk") is not None:
        bus = db.query(Bus).filter(Bus.id == payload["bus_pk"]).with_for_update().first()
        if not bus:
            raise HTTPException(status_code=404, detail="Bus not found")
        if payload.get("is_active", True):
            existing = (
                db.query(ValidatorDevice.id)
                .filter(ValidatorDevice.bus_id == bus.id, ValidatorDevice.is_active.is_(True))
                .first()
            )
            if existing:
                raise HTTPException(status_code=409, detail=f"Bus '{bus.bus_id}' already has an active validator")

    val = ValidatorDevice(
        mac_address=payload["mac_address"],
        bus_id=bus.id if bus else None,
        serial_number=payload.get("serial_number"),
        status=payload.get("status", "active"),
        is_active=bool(payload.get("is_active", True)),
        metadata_json=_strip_secrets(payload.get("metadata_json") or {}),
    )
    try:
        db.add(val)
        db.flush()
        record_assignment_audit(
            db,
            actor_user_id=actor_user_id,
            action="validator_registered",
            details={
                "resource_type": "validator",
                "resource_id": val.id,
                "mac_address": val.mac_address,
                "bus_id": bus.bus_id if bus else None,
                "new_value": {"mac_address": val.mac_address, "is_active": val.is_active, "status": val.status},
            },
        )
        db.commit()
        db.refresh(val)
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Validator MAC, serial number, or active bus constraint violated")
    _publish_scoped_fleet_event(
        db,
        "validator.updated",
        {"validator_id": val.id, "bus_pk": val.bus_id, "status": val.status, "is_active": val.is_active, "action": "created"},
        bus_pk=val.bus_id,
    )
    return _serialize_validator(val, bus.bus_id if bus else None)


def update_validator(db: Session, validator_id: int, updates: dict[str, Any], *, actor_user_id: int) -> dict[str, Any]:
    val = db.query(ValidatorDevice).filter(ValidatorDevice.id == validator_id).with_for_update().first()
    if not val:
        raise HTTPException(status_code=404, detail="Validator device not found")

    clear_bus = bool(updates.pop("clear_bus", False))
    target_bus_pk = val.bus_id
    if clear_bus:
        target_bus_pk = None
    elif "bus_pk" in updates and updates["bus_pk"] is not None:
        target_bus_pk = updates["bus_pk"]

    if target_bus_pk != val.bus_id:
        paired_jet = db.query(JetsonDevice.id).filter(JetsonDevice.validator_device_id == val.id).first()
        if paired_jet:
            raise HTTPException(
                status_code=409,
                detail="Cannot move or detach a validator while a Jetson device is paired to it. Unpair the Jetson first.",
            )
        if target_bus_pk is not None:
            bus = db.query(Bus).filter(Bus.id == target_bus_pk).with_for_update().first()
            if not bus:
                raise HTTPException(status_code=404, detail="Target bus not found")
            if val.is_active:
                dup = (
                    db.query(ValidatorDevice.id)
                    .filter(
                        ValidatorDevice.bus_id == bus.id,
                        ValidatorDevice.is_active.is_(True),
                        ValidatorDevice.id != val.id,
                    )
                    .first()
                )
                if dup:
                    raise HTTPException(status_code=409, detail=f"Bus '{bus.bus_id}' already has an active validator")
        val.bus_id = target_bus_pk

    if "serial_number" in updates:
        val.serial_number = updates["serial_number"]
    if "status" in updates and updates["status"] is not None:
        val.status = updates["status"]
    if "metadata_json" in updates and updates["metadata_json"] is not None:
        val.metadata_json = _strip_secrets(updates["metadata_json"])

    bus_code = db.query(Bus.bus_id).filter(Bus.id == val.bus_id).scalar() if val.bus_id else None
    record_assignment_audit(
        db,
        actor_user_id=actor_user_id,
        action="validator_updated",
        details={"resource_type": "validator", "resource_id": val.id, "mac_address": val.mac_address, "bus_id": bus_code},
    )
    try:
        db.commit()
        db.refresh(val)
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Validator uniqueness or bus constraint violated")
    _publish_scoped_fleet_event(
        db,
        "validator.updated",
        {"validator_id": val.id, "bus_pk": val.bus_id, "status": val.status, "is_active": val.is_active, "action": "updated"},
        bus_pk=val.bus_id,
    )
    return _serialize_validator(val, bus_code)


def set_validator_active(
    db: Session,
    validator_id: int,
    *,
    is_active: bool,
    reason: Optional[str],
    actor_user_id: int,
) -> dict[str, Any]:
    val = db.query(ValidatorDevice).filter(ValidatorDevice.id == validator_id).with_for_update().first()
    if not val:
        raise HTTPException(status_code=404, detail="Validator device not found")
    bus = db.query(Bus).filter(Bus.id == val.bus_id).with_for_update().first() if val.bus_id else None
    if not is_active and bus and bus.status in OPERATIONAL_BUS_STATUSES:
        raise HTTPException(
            status_code=409,
            detail=f"Cannot deactivate the active validator on operational bus '{bus.bus_id}'.",
        )
    if is_active and bus:
        dup = (
            db.query(ValidatorDevice.id)
            .filter(
                ValidatorDevice.bus_id == bus.id,
                ValidatorDevice.is_active.is_(True),
                ValidatorDevice.id != val.id,
            )
            .first()
        )
        if dup:
            raise HTTPException(status_code=409, detail=f"Bus '{bus.bus_id}' already has an active validator")
    val.is_active = bool(is_active)
    val.status = "active" if is_active else "decommissioned"
    record_assignment_audit(
        db,
        actor_user_id=actor_user_id,
        action="validator_activated" if is_active else "validator_deactivated",
        details={"resource_type": "validator", "resource_id": val.id, "mac_address": val.mac_address, "bus_id": bus.bus_id if bus else None, "reason": reason},
    )
    db.commit()
    db.refresh(val)
    _publish_scoped_fleet_event(
        db,
        "validator.updated",
        {"validator_id": val.id, "bus_pk": val.bus_id, "status": val.status, "is_active": val.is_active, "action": "status_changed"},
        bus_pk=val.bus_id,
    )
    return _serialize_validator(val, bus.bus_id if bus else None)


# ---------------------------------------------------------------------------
# 5. Jetson Device Management
# ---------------------------------------------------------------------------

def list_jetsons(
    db: Session,
    *,
    search: Optional[str] = None,
    active_only: Optional[bool] = None,
    page: int = 1,
    limit: int = 50,
) -> dict[str, Any]:
    q = (
        db.query(JetsonDevice, Bus.bus_id, Route.route_id, ValidatorDevice.mac_address)
        .outerjoin(Bus, Bus.id == JetsonDevice.bus_id)
        .outerjoin(Route, Route.id == Bus.current_route_id)
        .outerjoin(ValidatorDevice, ValidatorDevice.id == JetsonDevice.validator_device_id)
    )
    if active_only is not None:
        q = q.filter(JetsonDevice.is_active.is_(active_only))
    if search:
        term = f"%{search.strip().lower()}%"
        q = q.filter(
            or_(
                func.lower(JetsonDevice.jetson_device_id).like(term),
                func.lower(func.coalesce(Bus.bus_id, "")).like(term),
                func.lower(func.coalesce(ValidatorDevice.mac_address, "")).like(term),
            )
        )
    total = q.count()
    rows = q.order_by(JetsonDevice.id.asc()).offset((page - 1) * limit).limit(limit).all()
    bus_pks = {jet.bus_id for jet, _, _, _ in rows if jet.bus_id is not None}
    cam_counts: dict[int, int] = (
        dict(
            db.query(Camera.bus_id, func.count(Camera.id))
            .filter(Camera.bus_id.in_(bus_pks))
            .group_by(Camera.bus_id)
            .all()
        )
        if bus_pks
        else {}
    )
    live_agent = camera_relay_hub.get_agent_status()
    return {
        "total": total,
        "page": page,
        "limit": limit,
        "jetsons": [
            _serialize_jetson(
                jet,
                bus_code,
                route_code,
                mac,
                live_agent=live_agent,
                assigned_camera_count=int(cam_counts.get(jet.bus_id, 0)) if jet.bus_id else 0,
            )
            for jet, bus_code, route_code, mac in rows
        ],
    }


def _validate_same_bus_validator(db: Session, bus_pk: Optional[int], validator_id: Optional[int]) -> Optional[ValidatorDevice]:
    if validator_id is None:
        return None
    val = db.query(ValidatorDevice).filter(ValidatorDevice.id == validator_id).first()
    if not val:
        raise HTTPException(status_code=404, detail="Validator device not found")
    if bus_pk is None or val.bus_id != bus_pk:
        raise HTTPException(
            status_code=409,
            detail="Jetson device and associated validator must belong to the same bus",
        )
    return val


def create_jetson(db: Session, payload: dict[str, Any], *, actor_user_id: int) -> dict[str, Any]:
    if db.query(JetsonDevice.id).filter(JetsonDevice.jetson_device_id == payload["jetson_device_id"]).first():
        raise HTTPException(status_code=409, detail="Jetson Device ID is already registered")
    bus: Optional[Bus] = None
    if payload.get("bus_pk") is not None:
        bus = db.query(Bus).filter(Bus.id == payload["bus_pk"]).with_for_update().first()
        if not bus:
            raise HTTPException(status_code=404, detail="Bus not found")
        if payload.get("is_active", True):
            dup = (
                db.query(JetsonDevice.id)
                .filter(JetsonDevice.bus_id == bus.id, JetsonDevice.is_active.is_(True))
                .first()
            )
            if dup:
                raise HTTPException(status_code=409, detail=f"Bus '{bus.bus_id}' already has an active Jetson device")
    val = _validate_same_bus_validator(db, bus.id if bus else None, payload.get("validator_device_id"))

    jet = JetsonDevice(
        jetson_device_id=payload["jetson_device_id"],
        bus_id=bus.id if bus else None,
        validator_device_id=val.id if val else None,
        connectivity_status=payload.get("connectivity_status", "unknown"),
        is_active=bool(payload.get("is_active", True)),
        metadata_json=_sanitize_jetson_metadata(payload.get("metadata_json")),
    )
    try:
        db.add(jet)
        db.flush()
        record_assignment_audit(
            db,
            actor_user_id=actor_user_id,
            action="jetson_registered",
            details={
                "resource_type": "jetson",
                "resource_id": jet.id,
                "jetson_device_id": jet.jetson_device_id,
                "bus_id": bus.bus_id if bus else None,
                "validator_mac_address": val.mac_address if val else None,
            },
        )
        db.commit()
        db.refresh(jet)
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Jetson uniqueness or same-bus validator constraint violated")
    route_code = db.query(Route.route_id).filter(Route.id == bus.current_route_id).scalar() if bus and bus.current_route_id else None
    _publish_scoped_fleet_event(
        db,
        "jetson.updated",
        {"jetson_id": jet.id, "jetson_device_id": jet.jetson_device_id, "bus_pk": jet.bus_id, "connectivity_status": jet.connectivity_status, "is_active": jet.is_active},
        bus_pk=jet.bus_id,
    )
    return _serialize_jetson(jet, bus.bus_id if bus else None, route_code, val.mac_address if val else None)


def update_jetson(db: Session, jetson_id: int, updates: dict[str, Any], *, actor_user_id: int) -> dict[str, Any]:
    jet = db.query(JetsonDevice).filter(JetsonDevice.id == jetson_id).with_for_update().first()
    if not jet:
        raise HTTPException(status_code=404, detail="Jetson device not found")
    clear_bus = bool(updates.pop("clear_bus", False))
    clear_val = bool(updates.pop("clear_validator", False))

    next_bus_pk = None if clear_bus else (updates["bus_pk"] if updates.get("bus_pk") is not None else jet.bus_id)
    next_val_id = None if clear_val else (updates["validator_device_id"] if "validator_device_id" in updates and updates["validator_device_id"] is not None else jet.validator_device_id)
    if clear_bus and not clear_val and "validator_device_id" not in updates:
        next_val_id = None

    bus: Optional[Bus] = None
    if next_bus_pk is not None:
        bus = db.query(Bus).filter(Bus.id == next_bus_pk).with_for_update().first()
        if not bus:
            raise HTTPException(status_code=404, detail="Bus not found")
        if jet.is_active:
            dup = (
                db.query(JetsonDevice.id)
                .filter(
                    JetsonDevice.bus_id == bus.id,
                    JetsonDevice.is_active.is_(True),
                    JetsonDevice.id != jet.id,
                )
                .first()
            )
            if dup:
                raise HTTPException(status_code=409, detail=f"Bus '{bus.bus_id}' already has an active Jetson device")
    val = _validate_same_bus_validator(db, next_bus_pk, next_val_id)

    jet.bus_id = next_bus_pk
    jet.validator_device_id = val.id if val else None
    if updates.get("connectivity_status") is not None:
        jet.connectivity_status = updates["connectivity_status"]
    if updates.get("metadata_json") is not None:
        merged = dict(jet.metadata_json or {})
        merged.update(updates["metadata_json"])
        jet.metadata_json = _sanitize_jetson_metadata(merged)

    record_assignment_audit(
        db,
        actor_user_id=actor_user_id,
        action="jetson_updated",
        details={"resource_type": "jetson", "resource_id": jet.id, "jetson_device_id": jet.jetson_device_id, "bus_id": bus.bus_id if bus else None},
    )
    try:
        db.commit()
        db.refresh(jet)
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Jetson uniqueness or same-bus validator constraint violated")
    route_code = db.query(Route.route_id).filter(Route.id == bus.current_route_id).scalar() if bus and bus.current_route_id else None
    _publish_scoped_fleet_event(
        db,
        "jetson.updated",
        {"jetson_id": jet.id, "jetson_device_id": jet.jetson_device_id, "bus_pk": jet.bus_id, "connectivity_status": jet.connectivity_status, "is_active": jet.is_active},
        bus_pk=jet.bus_id,
    )
    return _serialize_jetson(jet, bus.bus_id if bus else None, route_code, val.mac_address if val else None)


def set_jetson_active(
    db: Session,
    jetson_id: int,
    *,
    is_active: bool,
    reason: Optional[str],
    actor_user_id: int,
) -> dict[str, Any]:
    jet = db.query(JetsonDevice).filter(JetsonDevice.id == jetson_id).with_for_update().first()
    if not jet:
        raise HTTPException(status_code=404, detail="Jetson device not found")
    bus = db.query(Bus).filter(Bus.id == jet.bus_id).with_for_update().first() if jet.bus_id else None
    if not is_active and bus and bus.status in OPERATIONAL_BUS_STATUSES:
        raise HTTPException(
            status_code=409,
            detail=f"Cannot deactivate the active Jetson on operational bus '{bus.bus_id}'.",
        )
    if is_active and bus:
        dup = (
            db.query(JetsonDevice.id)
            .filter(JetsonDevice.bus_id == bus.id, JetsonDevice.is_active.is_(True), JetsonDevice.id != jet.id)
            .first()
        )
        if dup:
            raise HTTPException(status_code=409, detail=f"Bus '{bus.bus_id}' already has an active Jetson device")
    jet.is_active = bool(is_active)
    if not is_active:
        jet.connectivity_status = "offline"
    record_assignment_audit(
        db,
        actor_user_id=actor_user_id,
        action="jetson_activated" if is_active else "jetson_deactivated",
        details={"resource_type": "jetson", "resource_id": jet.id, "jetson_device_id": jet.jetson_device_id, "bus_id": bus.bus_id if bus else None, "reason": reason},
    )
    db.commit()
    db.refresh(jet)
    route_code = db.query(Route.route_id).filter(Route.id == bus.current_route_id).scalar() if bus and bus.current_route_id else None
    val_mac = db.query(ValidatorDevice.mac_address).filter(ValidatorDevice.id == jet.validator_device_id).scalar() if jet.validator_device_id else None
    _publish_scoped_fleet_event(
        db,
        "jetson.updated",
        {"jetson_id": jet.id, "jetson_device_id": jet.jetson_device_id, "bus_pk": jet.bus_id, "connectivity_status": jet.connectivity_status, "is_active": jet.is_active},
        bus_pk=jet.bus_id,
    )
    return _serialize_jetson(jet, bus.bus_id if bus else None, route_code, val_mac)


# ---------------------------------------------------------------------------
# 6. Camera-to-Bus Mapping, Movement History & Compatibility
# ---------------------------------------------------------------------------

def assign_camera_to_bus(
    db: Session,
    camera_id: int,
    bus_pk: Optional[int],
    *,
    reason: Optional[str],
    actor_user_id: int,
) -> dict[str, Any]:
    cam = db.query(Camera).filter(Camera.id == camera_id).with_for_update().first()
    if not cam:
        raise HTTPException(status_code=404, detail="Camera not found")

    # Block moving or detaching while actively selected for FEDS processing
    sel = db.query(FedsCameraSelection).filter(FedsCameraSelection.camera_id == cam.id).first()
    if sel is not None and sel.bus_id != bus_pk:
        raise HTTPException(
            status_code=409,
            detail="Camera is currently selected for FEDS processing. Switch FEDS selection on its bus before moving or detaching it.",
        )

    prev_bus_pk = cam.bus_id
    prev_bus_code = db.query(Bus.bus_id).filter(Bus.id == prev_bus_pk).scalar() if prev_bus_pk else None
    new_bus: Optional[Bus] = None
    if bus_pk is not None:
        new_bus = db.query(Bus).filter(Bus.id == bus_pk).first()
        if not new_bus:
            raise HTTPException(status_code=404, detail="Bus not found")

    now = _utcnow()
    open_row = (
        db.query(CameraBusAssignment)
        .filter(CameraBusAssignment.camera_id == cam.id, CameraBusAssignment.effective_to.is_(None))
        .first()
    )
    if open_row is not None:
        open_row.effective_to = now

    cam.bus_id = new_bus.id if new_bus else None
    db.add(
        CameraBusAssignment(
            camera_id=cam.id,
            camera_id_snapshot=cam.id,
            camera_name_snapshot=cam.camera_name,
            device_identifier_snapshot=cam.device_identifier,
            bus_id=new_bus.id if new_bus else None,
            previous_bus_id=prev_bus_pk,
            assigned_by=actor_user_id,
            reason=reason,
            effective_from=now,
        )
    )
    record_assignment_audit(
        db,
        actor_user_id=actor_user_id,
        camera_id=cam.id,
        action="camera_bus_reassigned",
        details={
            "resource_type": "camera",
            "resource_id": cam.id,
            "camera_name": cam.camera_name,
            "bus_id": new_bus.bus_id if new_bus else None,
            "previous_value": {"bus_id": prev_bus_code},
            "new_value": {"bus_id": new_bus.bus_id if new_bus else None},
            "reason": reason,
        },
    )
    db.commit()
    db.refresh(cam)
    event_bus.publish_event(
        "camera.bus_assigned",
        {"camera_id": cam.id, "camera_name": cam.camera_name, "bus_pk": cam.bus_id, "bus_id": new_bus.bus_id if new_bus else None},
        roles=["super_admin", "admin", "user"],
    )
    return {
        "camera_id": cam.id,
        "camera_name": cam.camera_name,
        "bus_pk": cam.bus_id,
        "bus_id": new_bus.bus_id if new_bus else None,
    }


def get_camera_bus_history(db: Session, camera_id: int) -> list[dict[str, Any]]:
    rows = (
        db.query(CameraBusAssignment, Bus.bus_id)
        .outerjoin(Bus, Bus.id == CameraBusAssignment.bus_id)
        .filter(CameraBusAssignment.camera_id_snapshot == camera_id)
        .order_by(CameraBusAssignment.effective_from.desc(), CameraBusAssignment.id.desc())
        .limit(100)
        .all()
    )
    actor_ids = {r.assigned_by for r, _ in rows if r.assigned_by is not None}
    actor_map = dict(db.query(User.id, User.username).filter(User.id.in_(actor_ids)).all()) if actor_ids else {}
    return [
        {
            "id": r.id,
            "camera_id": r.camera_id,
            "camera_id_snapshot": r.camera_id_snapshot,
            "camera_name_snapshot": r.camera_name_snapshot,
            "bus_pk": r.bus_id,
            "bus_id": bus_code,
            "previous_bus_pk": r.previous_bus_id,
            "assigned_by_username": actor_map.get(r.assigned_by),
            "reason": r.reason,
            "effective_from": _iso(r.effective_from),
            "effective_to": _iso(r.effective_to),
        }
        for r, bus_code in rows
    ]


def get_camera_parameter_compatibility(db: Session, camera_id: int) -> dict[str, Any]:
    """
    Classify global parameter definitions against a camera's hardware_capabilities.
    Never marks a parameter UNSUPPORTED simply because detection has not reported it:
    unreported parameters remain UNKNOWN.
    """
    cam = db.query(Camera).filter(Camera.id == camera_id).first()
    if not cam:
        raise HTTPException(status_code=404, detail="Camera not found")
    caps = cam.hardware_capabilities if isinstance(cam.hardware_capabilities, dict) else {}
    controls = caps.get("controls") if isinstance(caps.get("controls"), dict) else caps

    params = (
        db.query(CameraParameter, ParameterType)
        .join(ParameterType, ParameterType.id == CameraParameter.parameter_type_id)
        .order_by(CameraParameter.id.asc())
        .all()
    )
    items: list[dict[str, Any]] = []
    for p, pt in params:
        entry = controls.get(p.key) if isinstance(controls, dict) else None
        if isinstance(entry, dict) and "supported" in entry:
            compat = "SUPPORTED" if bool(entry["supported"]) else "UNSUPPORTED"
            hw_range = {"min": entry.get("min"), "max": entry.get("max")} if entry.get("min") is not None or entry.get("max") is not None else None
        elif isinstance(entry, bool):
            compat = "SUPPORTED" if entry else "UNSUPPORTED"
            hw_range = None
        else:
            compat = "UNKNOWN"
            hw_range = None
        items.append({
            "parameter_id": p.id,
            "name": p.name,
            "key": p.key,
            "data_type": (pt.configuration_schema or {}).get("data_type"),
            "compatibility": compat,
            "hardware_range": hw_range,
            "is_active": bool(p.is_active),
        })
    return {
        "camera_id": cam.id,
        "camera_name": cam.camera_name,
        "source_type": cam.source_type,
        "capabilities_reported": bool(caps),
        "parameters": items,
    }


# ---------------------------------------------------------------------------
# 7. FEDS Camera Selection & Deletion-Safe History
# ---------------------------------------------------------------------------

def list_feds_selections(db: Session) -> list[dict[str, Any]]:
    buses = db.query(Bus).order_by(Bus.bus_id.asc()).all()
    return _build_bus_summary_rows(db, buses)


def select_feds_camera(
    db: Session,
    bus_pk: int,
    camera_id: int,
    *,
    reason: Optional[str],
    actor_user_id: int,
) -> dict[str, Any]:
    bus = db.query(Bus).filter(Bus.id == bus_pk).with_for_update().first()
    if not bus:
        raise HTTPException(status_code=404, detail="Bus not found")
    cam = db.query(Camera).filter(Camera.id == camera_id).with_for_update().first()
    if not cam:
        raise HTTPException(status_code=404, detail="Camera not found")
    if cam.bus_id != bus.id:
        raise HTTPException(status_code=409, detail="Selected camera does not belong to this bus")
    if not is_camera_feds_eligible(cam):
        raise HTTPException(
            status_code=409,
            detail=f"Camera '{cam.camera_name}' (status={cam.lifecycle_status}, is_active={cam.is_active}) is not eligible for FEDS selection. Required: active + VERIFIED/ACTIVE/ASSIGNED.",
        )

    other_sel = (
        db.query(FedsCameraSelection)
        .filter(FedsCameraSelection.camera_id == cam.id, FedsCameraSelection.bus_id != bus.id)
        .first()
    )
    if other_sel is not None:
        raise HTTPException(status_code=409, detail="Camera is already selected for another bus")

    now = _utcnow()
    current_sel = (
        db.query(FedsCameraSelection)
        .filter(FedsCameraSelection.bus_id == bus.id)
        .with_for_update()
        .first()
    )
    prev_cam: Optional[Camera] = None
    if current_sel is not None:
        if current_sel.camera_id == cam.id:
            return _build_bus_summary_rows(db, [bus])[0]
        prev_cam = db.query(Camera).filter(Camera.id == current_sel.camera_id).first()

    open_hist = (
        db.query(FedsCameraSelectionHistory)
        .filter(FedsCameraSelectionHistory.bus_id == bus.id, FedsCameraSelectionHistory.effective_to.is_(None))
        .first()
    )
    if open_hist is not None:
        open_hist.effective_to = now

    if current_sel is None:
        db.add(
            FedsCameraSelection(
                bus_id=bus.id,
                camera_id=cam.id,
                selected_by=actor_user_id,
                selected_at=now,
                reason=reason,
            )
        )
    else:
        current_sel.camera_id = cam.id
        current_sel.selected_by = actor_user_id
        current_sel.selected_at = now
        current_sel.reason = reason

    db.add(
        FedsCameraSelectionHistory(
            bus_id=bus.id,
            selected_camera_id=cam.id,
            selected_camera_id_snapshot=cam.id,
            selected_camera_name_snapshot=cam.camera_name,
            selected_device_id_snapshot=cam.device_identifier,
            previous_camera_id=prev_cam.id if prev_cam else None,
            previous_camera_id_snapshot=prev_cam.id if prev_cam else None,
            previous_camera_name_snapshot=prev_cam.camera_name if prev_cam else None,
            changed_by=actor_user_id,
            reason=reason,
            effective_from=now,
        )
    )
    record_assignment_audit(
        db,
        actor_user_id=actor_user_id,
        camera_id=cam.id,
        action="feds_camera_selected",
        details={
            "resource_type": "feds_selection",
            "resource_id": bus.id,
            "bus_id": bus.bus_id,
            "previous_value": {"camera_id": prev_cam.id if prev_cam else None, "camera_name": prev_cam.camera_name if prev_cam else None},
            "new_value": {"camera_id": cam.id, "camera_name": cam.camera_name},
            "reason": reason,
        },
    )
    db.commit()
    db.refresh(bus)
    _publish_scoped_fleet_event(
        db,
        "feds.selection.updated",
        {
            "bus_pk": bus.id,
            "bus_id": bus.bus_id,
            "selected_camera_id": cam.id,
            "selected_camera_name": cam.camera_name,
            "previous_camera_id": prev_cam.id if prev_cam else None,
            "agent_push_status": "pending_seedjetson_agent_contract",
        },
        bus_pk=bus.id,
    )
    return _build_bus_summary_rows(db, [bus])[0]


def clear_feds_camera_selection(
    db: Session,
    bus_pk: int,
    *,
    reason: Optional[str],
    actor_user_id: int,
) -> dict[str, Any]:
    bus = db.query(Bus).filter(Bus.id == bus_pk).with_for_update().first()
    if not bus:
        raise HTTPException(status_code=404, detail="Bus not found")
    if bus.status in OPERATIONAL_BUS_STATUSES:
        raise HTTPException(
            status_code=409,
            detail=f"Cannot clear FEDS selection while bus '{bus.bus_id}' is '{bus.status}'. Transition bus to 'configuring' or switch to another camera.",
        )
    sel = db.query(FedsCameraSelection).filter(FedsCameraSelection.bus_id == bus.id).first()
    if not sel:
        return _build_bus_summary_rows(db, [bus])[0]
    prev_cam = db.query(Camera).filter(Camera.id == sel.camera_id).first()
    open_hist = (
        db.query(FedsCameraSelectionHistory)
        .filter(FedsCameraSelectionHistory.bus_id == bus.id, FedsCameraSelectionHistory.effective_to.is_(None))
        .first()
    )
    if open_hist is not None:
        open_hist.effective_to = _utcnow()
    db.delete(sel)
    record_assignment_audit(
        db,
        actor_user_id=actor_user_id,
        camera_id=prev_cam.id if prev_cam else None,
        action="feds_camera_cleared",
        details={
            "resource_type": "feds_selection",
            "resource_id": bus.id,
            "bus_id": bus.bus_id,
            "previous_value": {"camera_id": prev_cam.id if prev_cam else None, "camera_name": prev_cam.camera_name if prev_cam else None},
            "reason": reason,
        },
    )
    db.commit()
    db.refresh(bus)
    _publish_scoped_fleet_event(
        db,
        "feds.selection.updated",
        {
            "bus_pk": bus.id,
            "bus_id": bus.bus_id,
            "selected_camera_id": None,
            "selected_camera_name": None,
            "previous_camera_id": prev_cam.id if prev_cam else None,
            "agent_push_status": "pending_seedjetson_agent_contract",
        },
        bus_pk=bus.id,
    )
    return _build_bus_summary_rows(db, [bus])[0]


def _extract_safe_ticket_count(raw_payload: Optional[str]) -> int:
    if not raw_payload:
        return 1
    parts = raw_payload.strip().split("#")
    if len(parts) == 4:
        try:
            cnt = int(parts[2].strip())
            if cnt >= 1:
                return cnt
        except ValueError:
            pass
    return 1


def _read_mqtt_device_snapshot(bus_code: str) -> dict[str, Any]:
    """Read real Redis MQTT device/telemetry/camera state for a bus without fabricating missing data."""
    try:
        from app.services import mqtt_client, redis_queue

        r = redis_queue.get_redis_client()
        data = r.hgetall(f"{mqtt_client.DEVICE_REGISTRY_PREFIX}{bus_code}") or {}
    except Exception:
        data = {}
    if not data:
        return {
            "present": False,
            "status": None,
            "status_updated_at": None,
            "last_heartbeat_at": None,
            "last_telemetry_at": None,
            "last_camera_at": None,
            "last_error": None,
            "last_error_at": None,
            "last_topic": None,
        }
    return {
        "present": True,
        "status": data.get("status"),
        "status_updated_at": data.get("status_updated_at"),
        "last_heartbeat_at": data.get("last_heartbeat_at"),
        "last_telemetry_at": data.get("last_telemetry_at"),
        "last_camera_at": data.get("last_camera_at"),
        "last_error": data.get("last_error"),
        "last_error_at": data.get("last_error_at"),
        "last_topic": data.get("last_topic"),
    }


def _safe_redacted_camera_rtsp(cam: Camera) -> Optional[str]:
    if (getattr(cam, "source_type", "") or "") not in ("ip_rtsp", "ip_onvif"):
        return None
    if not cam.ip_address:
        return None
    try:
        raw = build_rtsp_url(
            ip_address=cam.ip_address,
            port=int(getattr(cam, "network_port", None) or 554),
            rtsp_path=getattr(cam, "rtsp_path", None) or "/stream1",
        )
        return redact_rtsp_url(raw)
    except Exception:
        return None


def get_bus_e2e_readiness(db: Session, bus_pk: int) -> dict[str, Any]:
    """
    Build an honest, strictly non-secret single-bus End-to-End Real-Time Test snapshot
    combining Cloudflare Tunnel, Agent Relay, Jetson/Validator, Camera streams,
    FEDS selection, real MQTT Redis telemetry, real PostgreSQL validation events,
    and assigned Inspectors. Never fabricates online or processing states.
    """
    from app.services.cloudflare_stream import get_cloudflare_tunnel_overview

    bus = db.query(Bus).filter(Bus.id == bus_pk).first()
    if not bus:
        raise HTTPException(status_code=404, detail="Bus not found")

    route = db.query(Route).filter(Route.id == bus.current_route_id).first() if bus.current_route_id else None
    val = (
        db.query(ValidatorDevice)
        .filter(ValidatorDevice.bus_id == bus.id, ValidatorDevice.is_active.is_(True))
        .first()
    )
    jet = (
        db.query(JetsonDevice)
        .filter(JetsonDevice.bus_id == bus.id, JetsonDevice.is_active.is_(True))
        .first()
    )
    cams = db.query(Camera).filter(Camera.bus_id == bus.id).order_by(Camera.id.asc()).all()
    sel = db.query(FedsCameraSelection).filter(FedsCameraSelection.bus_id == bus.id).first()
    selected_cam_id = int(sel.camera_id) if sel else None

    ev_filter = or_(
        PassengerValidation.bus_ref_id == bus.id,
        PassengerValidation.bus_id == bus.bus_id,
    )
    total_events = db.query(func.count(PassengerValidation.id)).filter(ev_filter).scalar() or 0
    valid_events = (
        db.query(func.count(PassengerValidation.id))
        .filter(ev_filter, PassengerValidation.is_valid.is_(True))
        .scalar()
        or 0
    )
    recent_ev_rows = (
        db.query(PassengerValidation)
        .filter(ev_filter)
        .order_by(PassengerValidation.received_at.desc(), PassengerValidation.id.desc())
        .limit(10)
        .all()
    )
    latest_event_at = _iso(recent_ev_rows[0].received_at) if recent_ev_rows else None

    mqtt_snap = _read_mqtt_device_snapshot(bus.bus_id)
    cf_overview = get_cloudflare_tunnel_overview(db)

    camera_items: list[dict[str, Any]] = []
    any_cam_connected = False
    any_stream_accessible = False
    processing_config: Optional[dict[str, Any]] = None

    for c in cams:
        sh = camera_health_service.get_camera_stream_health(c, db=None)
        is_selected = selected_cam_id == c.id
        connected = bool(sh.get("is_online"))
        stream_ok = bool(sh.get("source_streaming"))
        eligible = is_camera_feds_eligible(c)
        if connected:
            any_cam_connected = True
        if stream_ok:
            any_stream_accessible = True
        hw_caps = _strip_secrets(c.hardware_capabilities or {})
        onvif_meta = hw_caps.get("onvif") if isinstance(hw_caps.get("onvif"), dict) else {}
        redacted_url = onvif_meta.get("redacted_rtsp_url") or _safe_redacted_camera_rtsp(c)
        if redacted_url:
            redacted_url = redact_rtsp_url(str(redacted_url))
        item = {
            "id": c.id,
            "camera_name": c.camera_name,
            "device_identifier": c.device_identifier,
            "source_type": c.source_type,
            "connection_method": c.connection_method,
            "lifecycle_status": c.lifecycle_status,
            "is_active": bool(c.is_active),
            "role_in_bus": "feds_processing" if is_selected else "viewing_only",
            "is_feds_selected": is_selected,
            "feds_eligible": eligible,
            "registered": True,
            "connected": connected,
            "stream_accessible": stream_ok,
            "processing_active": bool(is_selected and (total_events > 0 or bool(mqtt_snap.get("last_camera_at")))),
            "ip_address": c.ip_address,
            "onvif_port": c.onvif_port,
            "network_port": c.network_port,
            "rtsp_path": c.rtsp_path,
            "redacted_rtsp_url": redacted_url,
            "selected_profile_token": onvif_meta.get("selected_profile_token"),
            "cf_hostname": c.cf_hostname,
            "has_credentials": bool(c.encrypted_credentials),
            "capture_fps": sh.get("capture_fps"),
            "resolution": sh.get("resolution"),
            "last_heartbeat_at": sh.get("last_heartbeat_at") or _iso(c.last_heartbeat_at),
            "last_frame_at": sh.get("last_frame_at"),
            "error": sh.get("error") or c.last_error,
        }
        camera_items.append(item)
        if is_selected:
            processing_config = {
                "bus_pk": bus.id,
                "bus_id": bus.bus_id,
                "route_id": route.route_id if route else None,
                "jetson_device_id": jet.jetson_device_id if jet else None,
                "selected_camera_id": c.id,
                "selected_camera_name": c.camera_name,
                "device_identifier": c.device_identifier,
                "source_type": c.source_type,
                "connection_method": c.connection_method,
                "lifecycle_status": c.lifecycle_status,
                "ip_address": c.ip_address,
                "onvif_port": c.onvif_port,
                "network_port": c.network_port,
                "rtsp_path": c.rtsp_path,
                "redacted_rtsp_url": redacted_url,
                "selected_profile_token": onvif_meta.get("selected_profile_token"),
                "cf_hostname": c.cf_hostname,
                "has_credentials": bool(c.encrypted_credentials),
                "selected_at": _iso(sel.selected_at) if sel else None,
                "agent_push_status": "pending_seedjetson_agent_contract",
                "note": "Credentials are encrypted at rest and never exposed here. Automatic push to SeedJetson awaits lead protocol confirmation.",
            }

    bus_assign_rows = (
        db.query(User, InspectorBusAssignment)
        .join(InspectorBusAssignment, InspectorBusAssignment.user_id == User.id)
        .filter(
            InspectorBusAssignment.bus_id == bus.id,
            InspectorBusAssignment.status == "allocated",
        )
        .order_by(User.username.asc())
        .all()
    )
    assigned_inspectors: list[dict[str, Any]] = []
    cam_id_set = {c.id for c in cams}
    for u, a in bus_assign_rows:
        if bus.current_route_id is not None:
            has_route = (
                db.query(InspectorRouteAssignment.id)
                .filter(
                    InspectorRouteAssignment.user_id == u.id,
                    InspectorRouteAssignment.route_id == bus.current_route_id,
                    InspectorRouteAssignment.status == "allocated",
                )
                .first()
            )
            if not has_route:
                continue
        perm_cam_ids = (
            [
                int(r.camera_id)
                for r in db.query(CameraAssignment.camera_id)
                .filter(
                    CameraAssignment.user_id == u.id,
                    CameraAssignment.camera_id.in_(list(cam_id_set)),
                    CameraAssignment.status == "allocated",
                )
                .all()
            ]
            if cam_id_set
            else []
        )
        assigned_inspectors.append({
            "user_id": u.id,
            "username": u.username,
            "full_name": u.full_name,
            "is_active": bool(u.is_active),
            "permitted_camera_ids": sorted(perm_cam_ids),
            "assigned_at": _iso(a.assigned_at),
        })

    selected_cam_item = next((ci for ci in camera_items if ci["is_feds_selected"]), None)
    pipeline_statuses = {
        "tunnel_ready": bool(cf_overview["tunnel"]["managed_tunnel_ready"]),
        "agent_authenticated": bool(cf_overview["agent_auth"]["token_configured"] and cf_overview["jetson_agent"]["connected"]),
        "agent_connected": bool(cf_overview["jetson_agent"]["connected"]),
        "jetson_registered": jet is not None,
        "camera_registered": len(camera_items) > 0,
        "camera_connected": any_cam_connected,
        "stream_accessible": any_stream_accessible,
        "feds_camera_selected": selected_cam_item is not None,
        "inspector_assigned": len(assigned_inspectors) > 0,
        "processing_events_received": total_events > 0,
    }

    blockers: list[str] = []
    if not pipeline_statuses["tunnel_ready"]:
        blockers.append(
            f"Managed Cloudflare Tunnel incomplete ({len(cf_overview['tunnel']['blockers'])} prerequisite(s) missing; using authenticated backend WSS relay)."
        )
    if not pipeline_statuses["jetson_registered"]:
        blockers.append("No active Jetson device registered for this bus.")
    if not pipeline_statuses["agent_connected"]:
        blockers.append("No authenticated onsite camera/Jetson agent connected to /api/v1/camera-agent/ws.")
    if not pipeline_statuses["camera_registered"]:
        blockers.append("No cameras assigned to this bus.")
    elif not pipeline_statuses["camera_connected"]:
        blockers.append("No bus camera has an active heartbeat from the connected agent.")
    elif not pipeline_statuses["stream_accessible"]:
        blockers.append("No recent live video frame received from any bus camera.")
    if not pipeline_statuses["feds_camera_selected"]:
        blockers.append("No camera selected for FEDS processing on this bus.")
    elif not selected_cam_item["stream_accessible"]:
        blockers.append(f"Selected FEDS camera '{selected_cam_item['camera_name']}' does not currently have a verified live frame stream.")
    if not pipeline_statuses["inspector_assigned"]:
        blockers.append("No Inspector user assigned to this route and bus yet.")
    if not pipeline_statuses["processing_events_received"]:
        blockers.append("No real processing/validation events persisted in PostgreSQL for this bus yet.")

    return {
        "checked_at": _iso(_utcnow()),
        "bus": {
            "id": bus.id,
            "bus_id": bus.bus_id,
            "registration_number": bus.registration_number,
            "status": bus.status,
            "current_route_pk": bus.current_route_id,
            "current_route_id": route.route_id if route else None,
            "current_route_name": route.route_name if route else None,
        },
        "jetson": _serialize_jetson(jet, bus.bus_id, route.route_id if route else None, val.mac_address if val and jet.validator_device_id == val.id else None) if jet else None,
        "validator": _serialize_validator(val, bus.bus_id) if val else None,
        "cloudflare_tunnel": cf_overview["tunnel"],
        "agent_relay": {
            **cf_overview["jetson_agent"],
            "token_configured": cf_overview["agent_auth"]["token_configured"],
            "agent_ws_path": cf_overview["websocket"]["agent_ws_path"],
            "frontend_ws_connections": cf_overview["websocket"]["frontend_ws_connections"],
        },
        "cameras": camera_items,
        "processing_config": processing_config,
        "mqtt_device_telemetry": mqtt_snap,
        "processing_events": {
            "total_count": int(total_events),
            "valid_count": int(valid_events),
            "invalid_count": int(max(0, total_events - valid_events)),
            "latest_received_at": latest_event_at,
            "recent": [
                {
                    "id": ev.id,
                    "message_id": ev.message_id,
                    "bus_id": ev.bus_id,
                    "username": ev.username,
                    "passenger_name": ev.passenger_name,
                    "status_code": ev.status_code,
                    "is_valid": bool(ev.is_valid),
                    "validation_reason": ev.validation_reason,
                    "ticket_count": _extract_safe_ticket_count(ev.raw_payload),
                    "received_at": _iso(ev.received_at),
                }
                for ev in recent_ev_rows
            ],
        },
        "assigned_inspectors": assigned_inspectors,
        "pipeline_statuses": pipeline_statuses,
        "blockers": blockers,
        "e2e_verified": all([
            pipeline_statuses["jetson_registered"],
            pipeline_statuses["agent_connected"],
            pipeline_statuses["feds_camera_selected"],
            pipeline_statuses["stream_accessible"],
            pipeline_statuses["inspector_assigned"],
            pipeline_statuses["processing_events_received"],
        ]),
    }


def list_feds_selection_history(
    db: Session,
    *,
    bus_pk: Optional[int] = None,
    page: int = 1,
    limit: int = 50,
) -> dict[str, Any]:
    q = db.query(FedsCameraSelectionHistory, Bus.bus_id).join(Bus, Bus.id == FedsCameraSelectionHistory.bus_id)
    if bus_pk is not None:
        q = q.filter(FedsCameraSelectionHistory.bus_id == bus_pk)
    total = q.count()
    rows = (
        q.order_by(FedsCameraSelectionHistory.effective_from.desc(), FedsCameraSelectionHistory.id.desc())
        .offset((page - 1) * limit)
        .limit(limit)
        .all()
    )
    actor_ids = {h.changed_by for h, _ in rows if h.changed_by is not None}
    actor_map = dict(db.query(User.id, User.username).filter(User.id.in_(actor_ids)).all()) if actor_ids else {}
    return {
        "total": total,
        "page": page,
        "limit": limit,
        "history": [
            {
                "id": h.id,
                "bus_pk": h.bus_id,
                "bus_id": bus_code,
                "selected_camera_id": h.selected_camera_id,
                "selected_camera_id_snapshot": h.selected_camera_id_snapshot,
                "selected_camera_name_snapshot": h.selected_camera_name_snapshot,
                "selected_device_id_snapshot": h.selected_device_id_snapshot,
                "previous_camera_id_snapshot": h.previous_camera_id_snapshot,
                "previous_camera_name_snapshot": h.previous_camera_name_snapshot,
                "changed_by_username": actor_map.get(h.changed_by),
                "reason": h.reason,
                "effective_from": _iso(h.effective_from),
                "effective_to": _iso(h.effective_to),
            }
            for h, bus_code in rows
        ],
    }


# ---------------------------------------------------------------------------
# 8. Global Parameter Deletion Impact
# ---------------------------------------------------------------------------

def get_parameter_impact(db: Session, parameter_id: int) -> dict[str, Any]:
    param = db.query(CameraParameter).filter(CameraParameter.id == parameter_id).first()
    if not param:
        raise HTTPException(status_code=404, detail="Parameter not found")
    return {
        "parameter_id": param.id,
        "name": param.name,
        "key": param.key,
        "camera_assignments": db.query(CameraParameterAssignment.id).filter(CameraParameterAssignment.parameter_id == parameter_id).count(),
        "camera_values": db.query(CameraParameterValue.id).filter(CameraParameterValue.parameter_id == parameter_id).count(),
        "user_overrides": db.query(UserCameraParameterValue.id).filter(UserCameraParameterValue.parameter_id == parameter_id).count(),
        "user_permissions": db.query(CameraParameterPermission.id).filter(CameraParameterPermission.parameter_id == parameter_id).count(),
    }


# ---------------------------------------------------------------------------
# 9. Inspector Assignments Overview (read-only across all Inspectors)
# ---------------------------------------------------------------------------

def get_inspector_assignments_overview(db: Session, *, search: Optional[str] = None) -> dict[str, Any]:
    q = db.query(User).filter(User.role == "user")
    if search:
        term = f"%{search.strip().lower()}%"
        q = q.filter(or_(func.lower(User.username).like(term), func.lower(User.full_name).like(term)))
    inspectors = q.order_by(User.id.asc()).all()
    if not inspectors:
        return {"total": 0, "inspectors": []}

    user_ids = [u.id for u in inspectors]
    route_assigns = (
        db.query(InspectorRouteAssignment, Route.route_id, Route.route_name)
        .join(Route, Route.id == InspectorRouteAssignment.route_id)
        .filter(InspectorRouteAssignment.user_id.in_(user_ids))
        .all()
    )
    bus_assigns = (
        db.query(InspectorBusAssignment, Bus.bus_id)
        .join(Bus, Bus.id == InspectorBusAssignment.bus_id)
        .filter(InspectorBusAssignment.user_id.in_(user_ids))
        .all()
    )
    cam_assigns = (
        db.query(CameraAssignment, Camera.camera_name)
        .join(Camera, Camera.id == CameraAssignment.camera_id)
        .filter(CameraAssignment.user_id.in_(user_ids))
        .all()
    )
    perm_counts = dict(
        db.query(CameraParameterPermission.user_id, func.count(CameraParameterPermission.id))
        .filter(CameraParameterPermission.user_id.in_(user_ids), CameraParameterPermission.access_level != "none")
        .group_by(CameraParameterPermission.user_id)
        .all()
    )
    recent_logs = (
        db.query(AssignmentAuditLog)
        .filter(AssignmentAuditLog.target_user_id.in_(user_ids))
        .order_by(AssignmentAuditLog.created_at.desc(), AssignmentAuditLog.id.desc())
        .limit(100)
        .all()
    )

    routes_by_user: dict[int, list[dict[str, Any]]] = {}
    for row, r_code, r_name in route_assigns:
        routes_by_user.setdefault(row.user_id, []).append({"route_pk": row.route_id, "route_id": r_code, "route_name": r_name, "status": row.status})

    buses_by_user: dict[int, list[dict[str, Any]]] = {}
    for row, b_code in bus_assigns:
        buses_by_user.setdefault(row.user_id, []).append({"bus_pk": row.bus_id, "bus_id": b_code, "status": row.status})

    cams_by_user: dict[int, list[dict[str, Any]]] = {}
    for row, c_name in cam_assigns:
        cams_by_user.setdefault(row.user_id, []).append({"camera_id": row.camera_id, "camera_name": c_name, "status": row.status})

    logs_by_user: dict[int, list[dict[str, Any]]] = {}
    for log in recent_logs:
        if len(logs_by_user.get(log.target_user_id, [])) < 5:
            logs_by_user.setdefault(log.target_user_id, []).append({"id": log.id, "action": log.action, "camera_id": log.camera_id, "created_at": _iso(log.created_at)})

    return {
        "total": len(inspectors),
        "inspectors": [
            {
                "id": u.id,
                "username": u.username,
                "full_name": u.full_name,
                "is_active": bool(u.is_active),
                "assigned_routes": routes_by_user.get(u.id, []),
                "assigned_buses": buses_by_user.get(u.id, []),
                "assigned_cameras": cams_by_user.get(u.id, []),
                "granted_parameter_permissions": int(perm_counts.get(u.id, 0)),
                "recent_history": logs_by_user.get(u.id, []),
            }
            for u in inspectors
        ],
    }


# ---------------------------------------------------------------------------
# 10. Unified Super Admin Audit Logs
# ---------------------------------------------------------------------------

def list_super_admin_audit_logs(
    db: Session,
    *,
    action_filter: Optional[str] = None,
    search: Optional[str] = None,
    page: int = 1,
    limit: int = 50,
) -> dict[str, Any]:
    q = db.query(AssignmentAuditLog)
    if action_filter and action_filter != "all":
        q = q.filter(AssignmentAuditLog.action == action_filter)
    if search:
        term = f"%{search.strip().lower()}%"
        q = q.filter(
            or_(
                func.lower(AssignmentAuditLog.action).like(term),
                func.lower(AssignmentAuditLog.details.astext).like(term),
            )
        )
    total = q.count()
    rows = (
        q.order_by(AssignmentAuditLog.created_at.desc(), AssignmentAuditLog.id.desc())
        .offset((page - 1) * limit)
        .limit(limit)
        .all()
    )
    user_ids = {r.actor_user_id for r in rows if r.actor_user_id} | {r.target_user_id for r in rows if r.target_user_id}
    cam_ids = {r.camera_id for r in rows if r.camera_id}
    user_map = dict(db.query(User.id, User.username).filter(User.id.in_(user_ids)).all()) if user_ids else {}
    cam_map = dict(db.query(Camera.id, Camera.camera_name).filter(Camera.id.in_(cam_ids)).all()) if cam_ids else {}
    distinct_actions = [a[0] for a in db.query(AssignmentAuditLog.action).distinct().order_by(AssignmentAuditLog.action.asc()).all()]

    return {
        "total": total,
        "page": page,
        "limit": limit,
        "available_actions": distinct_actions,
        "logs": [
            {
                "id": r.id,
                "actor_user_id": r.actor_user_id,
                "actor_username": user_map.get(r.actor_user_id),
                "target_user_id": r.target_user_id,
                "target_username": user_map.get(r.target_user_id),
                "camera_id": r.camera_id,
                "camera_name": cam_map.get(r.camera_id),
                "action": r.action,
                "resource_type": (r.details or {}).get("resource_type") or ("camera" if r.camera_id else "user" if r.target_user_id else "platform"),
                "resource_id": (r.details or {}).get("resource_id") or r.camera_id or r.target_user_id,
                "previous_value": _strip_secrets((r.details or {}).get("previous_value")),
                "new_value": _strip_secrets((r.details or {}).get("new_value")),
                "result": (r.details or {}).get("result", "success"),
                "details": _strip_secrets(r.details or {}),
                "created_at": _iso(r.created_at),
            }
            for r in rows
        ],
    }
