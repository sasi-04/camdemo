"""
Operational business logic for the FEDS Console Admin module.

Reuses existing Phase 2B/2C models and `fleet_service` without duplicating
schema, Route Master, Bus, Validator, Jetson, or FEDS selection implementations.
"""

from __future__ import annotations

import hashlib
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from fastapi import HTTPException
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.password_policy import validate_password_policy
from app.models.assignment_audit_log import AssignmentAuditLog
from app.models.bus import Bus
from app.models.camera import Camera
from app.models.camera_assignment import CameraAssignment
from app.models.camera_parameter import CameraParameter
from app.models.camera_parameter_permission import CameraParameterPermission
from app.models.configuration_log import ConfigurationLog
from app.models.feds_camera_selection import FedsCameraSelection
from app.models.inspector_fleet_assignment import (
    InspectorBusAssignment,
    InspectorRouteAssignment,
)
from app.models.inspector_invitation import InspectorInvitation
from app.models.jetson_device import JetsonDevice
from app.models.route import Route
from app.models.user import User
from app.models.validator_device import ValidatorDevice
from app.services import camera_health_service, fleet_service
from app.services.audit_service import record_assignment_audit
from app.services.camera_relay import camera_relay_hub
from app.services.cloudflare_stream import (
    get_cloudflare_tunnel_blockers,
    is_cloudflare_managed_streaming_ready,
)
from app.services.fleet_validation import is_camera_feds_eligible
from app.services.user_service import hash_password, revoke_user_refresh_tokens

_SUPER_ADMIN_ONLY_AUDIT_ACTIONS = frozenset({
    "admin_scope_updated",
    "parameter_created",
    "parameter_updated",
    "parameter_deleted",
    "parameter_activated",
    "parameter_deactivated",
})


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: Optional[datetime]) -> Optional[str]:
    return dt.isoformat() if dt is not None else None


def _hash_invitation_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


# ---------------------------------------------------------------------------
# 1. Inspector Fleet Outer Boundary Scope Enforcement
# ---------------------------------------------------------------------------

def check_inspector_camera_fleet_scope(
    db: Session,
    user_id: int,
    camera_id: int,
) -> tuple[bool, Optional[str]]:
    """
    Validate Inspector outer route -> bus boundary for cameras attached to a bus.

    - If `camera.bus_id IS NULL` (legacy unmapped depot/lab camera), returns `(True, None)`
      so existing pre-fleet camera_assignments continue functioning cleanly.
    - If `camera.bus_id IS NOT NULL`, the Inspector MUST hold:
      1. Active `inspector_bus_assignments` (`status='allocated'`) for that bus.
      2. If the bus currently has a route (`current_route_id`), active
         `inspector_route_assignments` (`status='allocated'`) for that route.
    When a bus moves from Route A to Route B, Inspectors assigned only to Route A
    immediately fail closed without silently gaining Route B access.
    """
    cam = db.query(Camera.id, Camera.bus_id).filter(Camera.id == camera_id).first()
    if cam is None:
        return False, "Camera not found"
    if cam.bus_id is None:
        return True, None

    bus = db.query(Bus.id, Bus.bus_id, Bus.current_route_id).filter(Bus.id == cam.bus_id).first()
    if bus is None:
        return False, "Camera references an unknown bus"

    bus_assign = (
        db.query(InspectorBusAssignment.id)
        .filter(
            InspectorBusAssignment.user_id == user_id,
            InspectorBusAssignment.bus_id == bus.id,
            InspectorBusAssignment.status == "allocated",
        )
        .first()
    )
    if bus_assign is None:
        return False, f"Inspector is not assigned to bus '{bus.bus_id}'"

    if bus.current_route_id is not None:
        route_assign = (
            db.query(InspectorRouteAssignment.id)
            .filter(
                InspectorRouteAssignment.user_id == user_id,
                InspectorRouteAssignment.route_id == bus.current_route_id,
                InspectorRouteAssignment.status == "allocated",
            )
            .first()
        )
        if route_assign is None:
            route_code = db.query(Route.route_id).filter(Route.id == bus.current_route_id).scalar()
            return False, f"Inspector is not assigned to the bus's current route '{route_code or bus.current_route_id}'"

    return True, None


# ---------------------------------------------------------------------------
# 2. Admin Operational Dashboard (real DB data only)
# ---------------------------------------------------------------------------

def get_admin_operational_dashboard(db: Session) -> dict[str, Any]:
    fleet_summary = fleet_service.get_super_admin_dashboard_summary(db)
    base_metrics = dict(fleet_summary["metrics"])

    buses = db.query(Bus).order_by(Bus.bus_id.asc()).all()
    bus_summaries = fleet_service._build_bus_summary_rows(db, buses)

    cameras = db.query(Camera).order_by(Camera.id.asc()).all()
    bus_code_by_pk = {b.id: b.bus_id for b in buses}

    pending_verification = 0
    connection_failures = 0
    camera_connectivity: list[dict[str, Any]] = []
    online_count = 0
    offline_count = 0
    for cam in cameras:
        sh = camera_health_service.get_camera_stream_health(cam, db=None)
        is_relay = (getattr(cam, "transport_mode", "relay") or "relay") == "relay"
        is_online = bool(sh.get("is_online")) if is_relay else bool(getattr(cam, "is_online", False))
        if cam.is_active and is_online:
            online_count += 1
        elif cam.is_active:
            offline_count += 1
        lifecycle = (getattr(cam, "lifecycle_status", "ACTIVE") or "ACTIVE").upper()
        if lifecycle in ("DRAFT", "CONNECTING", "ONLINE_PENDING_VERIFICATION"):
            pending_verification += 1
        if lifecycle == "CONNECTION_ERROR" or (cam.is_active and not is_online and bool(cam.last_error)):
            connection_failures += 1
        camera_connectivity.append({
            "id": cam.id,
            "camera_name": cam.camera_name,
            "bus_id": bus_code_by_pk.get(cam.bus_id),
            "source_type": cam.source_type,
            "connection_method": cam.connection_method,
            "lifecycle_status": lifecycle,
            "is_active": bool(cam.is_active),
            "is_online": is_online,
            "last_heartbeat_at": sh.get("last_heartbeat_at") or _iso(cam.last_heartbeat_at),
            "last_error": sh.get("error") or cam.last_error,
        })

    inspector_overview = fleet_service.get_inspector_assignments_overview(db)["inspectors"]
    active_inspectors = sum(1 for u in inspector_overview if u["is_active"])
    inspectors_with_assignments = sum(
        1
        for u in inspector_overview
        if u["assigned_routes"] or u["assigned_buses"] or u["assigned_cameras"]
    )
    unassigned_inspectors = [
        {"id": u["id"], "username": u["username"], "full_name": u["full_name"]}
        for u in inspector_overview
        if u["is_active"] and not (u["assigned_routes"] or u["assigned_buses"] or u["assigned_cameras"])
    ]

    cf_blockers = get_cloudflare_tunnel_blockers()

    return {
        "metrics": {
            "total_buses": base_metrics["total_buses"],
            "ready_buses": base_metrics["ready_buses"],
            "configuring_buses": base_metrics["configuring_buses"],
            "active_buses": base_metrics["active_buses"],
            "total_routes": base_metrics["total_routes"],
            "active_routes": base_metrics["active_routes"],
            "total_cameras": len(cameras),
            "online_cameras": online_count,
            "offline_cameras": offline_count,
            "cameras_requiring_verification": pending_verification,
            "cameras_selected_for_feds": base_metrics["feds_selected_cameras"],
            "active_validators": base_metrics["active_validators"],
            "active_jetson_devices": base_metrics["active_jetson_devices"],
            "total_inspectors": len(inspector_overview),
            "active_inspectors": active_inspectors,
            "inspectors_with_assignments": inspectors_with_assignments,
            "buses_requiring_attention": len(fleet_summary["buses_requiring_attention"]),
            "connection_failures": connection_failures,
        },
        "agent_connected": camera_relay_hub.agent_connected,
        "cloudflare": {
            "managed_tunnel_ready": is_cloudflare_managed_streaming_ready(),
            "blockers": cf_blockers,
            "preview_mode": "authenticated_relay_or_local",
        },
        "fleet_overview": bus_summaries[:25],
        "camera_connectivity": camera_connectivity[:25],
        "inspector_overview": [
            {
                "id": u["id"],
                "username": u["username"],
                "full_name": u["full_name"],
                "is_active": u["is_active"],
                "assigned_routes_count": len(u["assigned_routes"]),
                "assigned_buses_count": len(u["assigned_buses"]),
                "assigned_cameras_count": len(u["assigned_cameras"]),
                "granted_parameter_permissions": u["granted_parameter_permissions"],
            }
            for u in inspector_overview[:25]
        ],
        "attention_required": {
            "buses": fleet_summary["buses_requiring_attention"],
            "camera_failures": [c for c in camera_connectivity if c["lifecycle_status"] == "CONNECTION_ERROR" or (c["is_active"] and not c["is_online"])][:15],
            "cameras_pending_verification": [c for c in camera_connectivity if c["lifecycle_status"] in ("DRAFT", "CONNECTING", "ONLINE_PENDING_VERIFICATION")][:15],
            "unassigned_inspectors": unassigned_inspectors[:15],
        },
    }


# ---------------------------------------------------------------------------
# 3. Inspector Invitations (CSPRNG + SHA-256 at rest, one-time use)
# ---------------------------------------------------------------------------

def create_inspector_invitation(
    db: Session,
    *,
    user_id: int,
    actor_user_id: int,
    expire_hours: Optional[int] = None,
) -> dict[str, Any]:
    target = db.query(User).filter(User.id == user_id).first()
    if not target:
        raise HTTPException(status_code=404, detail="Inspector account not found")
    if target.role != "user":
        raise HTTPException(status_code=403, detail="Invitations can only be generated for Inspector ('user') accounts")
    if not bool(getattr(target, "is_active", True)):
        raise HTTPException(status_code=409, detail="Cannot generate an invitation for a deactivated Inspector account")

    now = _utcnow()
    hours = max(1, min(168, int(expire_hours or settings.INSPECTOR_INVITATION_EXPIRE_HOURS)))
    expires_at = now + timedelta(hours=hours)

    # Revoke any previously unused active invitations for this Inspector so only the newest token works.
    (
        db.query(InspectorInvitation)
        .filter(
            InspectorInvitation.user_id == target.id,
            InspectorInvitation.used_at.is_(None),
            InspectorInvitation.revoked_at.is_(None),
        )
        .update({"revoked_at": now})
    )

    raw_token = secrets.token_urlsafe(32)
    invite = InspectorInvitation(
        user_id=target.id,
        token_hash=_hash_invitation_token(raw_token),
        created_by=actor_user_id,
        expires_at=expires_at,
    )
    db.add(invite)
    db.flush()

    record_assignment_audit(
        db,
        actor_user_id=actor_user_id,
        target_user_id=target.id,
        action="inspector_invitation_created",
        details={
            "resource_type": "inspector_invitation",
            "resource_id": invite.id,
            "username": target.username,
            "expires_at": expires_at.isoformat(),
            "delivery_mode": "manual_secure_handoff",
        },
    )
    db.commit()
    db.refresh(invite)
    from app.services import event_bus

    event_bus.publish_event(
        "invitation.updated",
        {"user_id": target.id, "username": target.username, "invitation_id": invite.id, "status": "created"},
        roles=["super_admin", "admin"],
    )

    return {
        "invitation_id": invite.id,
        "user_id": target.id,
        "username": target.username,
        "expires_at": _iso(invite.expires_at),
        "expire_hours": hours,
        # Returned ONCE only; never stored in plaintext or logged.
        "invitation_token": raw_token,
        "email_sent": False,
        "email_delivery_status": "no_email_provider_configured",
        "message": "One-time invitation token generated. No email provider is configured; share this token securely with the Inspector before expiry.",
    }


def list_inspector_invitations(db: Session, user_id: int) -> dict[str, Any]:
    target = db.query(User).filter(User.id == user_id).first()
    if not target:
        raise HTTPException(status_code=404, detail="Inspector account not found")
    if target.role != "user":
        raise HTTPException(status_code=403, detail="Only Inspector ('user') invitation history may be viewed")
    rows = (
        db.query(InspectorInvitation)
        .filter(InspectorInvitation.user_id == user_id)
        .order_by(InspectorInvitation.created_at.desc(), InspectorInvitation.id.desc())
        .limit(50)
        .all()
    )
    now = _utcnow()
    items = []
    for r in rows:
        exp = r.expires_at if r.expires_at.tzinfo else r.expires_at.replace(tzinfo=timezone.utc)
        if r.used_at is not None:
            state = "accepted"
        elif r.revoked_at is not None:
            state = "revoked"
        elif exp <= now:
            state = "expired"
        else:
            state = "pending"
        items.append({
            "id": r.id,
            "status": state,
            "created_by": r.created_by,
            "expires_at": _iso(r.expires_at),
            "used_at": _iso(r.used_at),
            "revoked_at": _iso(r.revoked_at),
            "created_at": _iso(r.created_at),
        })
    return {"user_id": user_id, "username": target.username, "invitations": items}


def preview_inspector_invitation(db: Session, *, raw_token: str) -> dict[str, Any]:
    """Read-only validation of a one-time Inspector invitation token for pre-submit username display."""
    if not raw_token or len(raw_token.strip()) < 16:
        raise HTTPException(status_code=400, detail="Invalid invitation token")

    digest = _hash_invitation_token(raw_token.strip())
    invite = (
        db.query(InspectorInvitation)
        .filter(InspectorInvitation.token_hash == digest)
        .first()
    )
    if invite is None:
        raise HTTPException(status_code=404, detail="Invitation token not found")
    if invite.used_at is not None:
        raise HTTPException(status_code=409, detail="Invitation token has already been used")
    if invite.revoked_at is not None:
        raise HTTPException(status_code=409, detail="Invitation token has been revoked")

    now = _utcnow()
    exp = invite.expires_at if invite.expires_at.tzinfo else invite.expires_at.replace(tzinfo=timezone.utc)
    if exp <= now:
        raise HTTPException(status_code=410, detail="Invitation token has expired")

    user = db.query(User).filter(User.id == invite.user_id).first()
    if user is None or user.role != "user":
        raise HTTPException(status_code=404, detail="Target Inspector account not found")
    if not bool(getattr(user, "is_active", True)):
        raise HTTPException(status_code=403, detail="Target Inspector account is deactivated")

    # Minimal disclosure: never expose phone, user ID, password hash, assignments, or raw token.
    return {
        "username": user.username,
        "role_label": "Inspector",
        "expires_at": _iso(invite.expires_at),
    }


def accept_inspector_invitation(db: Session, *, raw_token: str, new_password: str) -> dict[str, Any]:
    if not raw_token or len(raw_token.strip()) < 16:
        raise HTTPException(status_code=400, detail="Invalid invitation token")
    validate_password_policy(new_password, field_name="Password")

    digest = _hash_invitation_token(raw_token.strip())
    invite = (
        db.query(InspectorInvitation)
        .filter(InspectorInvitation.token_hash == digest)
        .with_for_update()
        .first()
    )
    if invite is None:
        raise HTTPException(status_code=404, detail="Invitation token not found")
    if invite.used_at is not None:
        raise HTTPException(status_code=409, detail="Invitation token has already been used")
    if invite.revoked_at is not None:
        raise HTTPException(status_code=409, detail="Invitation token has been revoked")

    now = _utcnow()
    exp = invite.expires_at if invite.expires_at.tzinfo else invite.expires_at.replace(tzinfo=timezone.utc)
    if exp <= now:
        record_assignment_audit(
            db,
            actor_user_id=None,
            target_user_id=invite.user_id,
            action="inspector_invitation_expired",
            details={"resource_type": "inspector_invitation", "resource_id": invite.id, "result": "failed"},
        )
        db.commit()
        raise HTTPException(status_code=410, detail="Invitation token has expired")

    user = db.query(User).filter(User.id == invite.user_id).with_for_update().first()
    if user is None or user.role != "user":
        raise HTTPException(status_code=404, detail="Target Inspector account not found")
    if not bool(getattr(user, "is_active", True)):
        raise HTTPException(status_code=403, detail="Target Inspector account is deactivated")

    user.password_hash = hash_password(new_password)
    invite.used_at = now
    revoke_user_refresh_tokens(db, user.id)
    record_assignment_audit(
        db,
        actor_user_id=user.id,
        target_user_id=user.id,
        action="inspector_invitation_accepted",
        details={"resource_type": "inspector_invitation", "resource_id": invite.id, "username": user.username},
    )
    db.commit()
    from app.services import event_bus

    event_bus.publish_event(
        "invitation.updated",
        {"user_id": user.id, "username": user.username, "invitation_id": invite.id, "status": "accepted"},
        roles=["super_admin", "admin"],
    )
    return {
        "message": "Password configured successfully. You may now sign in.",
        "username": user.username,
    }


# ---------------------------------------------------------------------------
# 4. Inspector Enriched List & Route / Bus Assignment Mutations
# ---------------------------------------------------------------------------

def list_inspectors_enriched(
    db: Session,
    *,
    search: Optional[str] = None,
    active_only: Optional[bool] = None,
    page: int = 1,
    limit: int = 50,
) -> dict[str, Any]:
    q = db.query(User).filter(User.role == "user")
    if active_only is not None:
        q = q.filter(User.is_active.is_(active_only))
    if search:
        term = f"%{search.strip().lower()}%"
        q = q.filter(
            or_(
                func.lower(User.username).like(term),
                func.lower(User.full_name).like(term),
                func.lower(User.phone_number).like(term),
            )
        )
    total = q.count()
    users = q.order_by(User.id.desc()).offset((page - 1) * limit).limit(limit).all()
    if not users:
        return {"total": total, "page": page, "limit": limit, "inspectors": []}

    user_ids = [u.id for u in users]
    route_assigns = (
        db.query(InspectorRouteAssignment, Route.route_id, Route.route_name)
        .join(Route, Route.id == InspectorRouteAssignment.route_id)
        .filter(InspectorRouteAssignment.user_id.in_(user_ids))
        .all()
    )
    bus_assigns = (
        db.query(InspectorBusAssignment, Bus.bus_id, Bus.current_route_id)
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
    now = _utcnow()
    pending_invites = {
        inv.user_id: inv.expires_at
        for inv in db.query(InspectorInvitation)
        .filter(
            InspectorInvitation.user_id.in_(user_ids),
            InspectorInvitation.used_at.is_(None),
            InspectorInvitation.revoked_at.is_(None),
            InspectorInvitation.expires_at > now,
        )
        .all()
    }

    routes_by_u: dict[int, list[dict[str, Any]]] = {}
    for row, r_code, r_name in route_assigns:
        routes_by_u.setdefault(row.user_id, []).append({"route_pk": row.route_id, "route_id": r_code, "route_name": r_name, "status": row.status})
    buses_by_u: dict[int, list[dict[str, Any]]] = {}
    for row, b_code, cur_route in bus_assigns:
        buses_by_u.setdefault(row.user_id, []).append({"bus_pk": row.bus_id, "bus_id": b_code, "current_route_pk": cur_route, "status": row.status})
    cams_by_u: dict[int, list[dict[str, Any]]] = {}
    for row, c_name in cam_assigns:
        cams_by_u.setdefault(row.user_id, []).append({"camera_id": row.camera_id, "camera_name": c_name, "status": row.status})

    return {
        "total": total,
        "page": page,
        "limit": limit,
        "inspectors": [
            {
                "id": u.id,
                "username": u.username,
                "full_name": u.full_name,
                "phone_number": u.phone_number,
                "age": u.age,
                "role": u.role,
                "is_active": bool(u.is_active),
                "assigned_routes": routes_by_u.get(u.id, []),
                "assigned_buses": buses_by_u.get(u.id, []),
                "assigned_cameras": cams_by_u.get(u.id, []),
                "granted_parameter_permissions": int(perm_counts.get(u.id, 0)),
                "has_pending_invitation": u.id in pending_invites,
                "pending_invitation_expires_at": _iso(pending_invites.get(u.id)),
            }
            for u in users
        ],
    }


def _require_inspector(db: Session, user_id: int, *, require_active: bool = True) -> User:
    user = db.query(User).filter(User.id == user_id).first()
    if not user or user.role != "user":
        raise HTTPException(status_code=404, detail="Inspector ('user') account not found")
    if require_active and not bool(getattr(user, "is_active", True)):
        raise HTTPException(status_code=409, detail="Cannot assign resources to a deactivated Inspector account")
    return user


def assign_inspector_route(
    db: Session,
    *,
    user_id: int,
    route_pk: int,
    actor_user_id: int,
) -> dict[str, Any]:
    inspector = _require_inspector(db, user_id)
    route = db.query(Route).filter(Route.id == route_pk).first()
    if not route:
        raise HTTPException(status_code=404, detail="Route not found")
    if route.status != "active":
        raise HTTPException(status_code=409, detail="Cannot assign an inactive or archived route to an Inspector")

    existing = (
        db.query(InspectorRouteAssignment)
        .filter(
            InspectorRouteAssignment.user_id == inspector.id,
            InspectorRouteAssignment.route_id == route.id,
        )
        .first()
    )
    if existing:
        if existing.status == "allocated":
            raise HTTPException(status_code=409, detail=f"Inspector '{inspector.username}' is already assigned to route '{route.route_id}'")
        existing.status = "allocated"
        existing.assigned_by = actor_user_id
    else:
        db.add(
            InspectorRouteAssignment(
                user_id=inspector.id,
                route_id=route.id,
                status="allocated",
                assigned_by=actor_user_id,
            )
        )

    record_assignment_audit(
        db,
        actor_user_id=actor_user_id,
        target_user_id=inspector.id,
        action="inspector_route_assigned",
        details={"resource_type": "inspector_route", "user_id": inspector.id, "username": inspector.username, "route_pk": route.id, "route_id": route.route_id},
    )
    db.commit()
    return {"message": f"Route '{route.route_id}' assigned to '{inspector.username}'", "user_id": inspector.id, "route_pk": route.id, "route_id": route.route_id}


def revoke_inspector_route(
    db: Session,
    *,
    user_id: int,
    route_pk: int,
    actor_user_id: int,
) -> dict[str, Any]:
    inspector = _require_inspector(db, user_id, require_active=False)
    row = (
        db.query(InspectorRouteAssignment)
        .filter(
            InspectorRouteAssignment.user_id == inspector.id,
            InspectorRouteAssignment.route_id == route_pk,
        )
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="Inspector route assignment not found")
    route_code = db.query(Route.route_id).filter(Route.id == route_pk).scalar()

    # Cascade revoke dependent bus, camera, and parameter permissions atomically
    route_bus_pks = [
        b_id for (b_id,) in db.query(Bus.id).filter(Bus.current_route_id == route_pk).all()
    ]
    revoked_bus_pks: list[int] = []
    revoked_camera_ids: list[int] = []
    cleared_permissions = 0

    if route_bus_pks:
        assigned_bus_rows = (
            db.query(InspectorBusAssignment)
            .filter(
                InspectorBusAssignment.user_id == inspector.id,
                InspectorBusAssignment.bus_id.in_(route_bus_pks),
            )
            .all()
        )
        revoked_bus_pks = [r.bus_id for r in assigned_bus_rows]
        for bus_row in assigned_bus_rows:
            db.delete(bus_row)

        bus_cam_ids = [
            c_id for (c_id,) in db.query(Camera.id).filter(Camera.bus_id.in_(route_bus_pks)).all()
        ]
        if bus_cam_ids:
            cam_assign_rows = (
                db.query(CameraAssignment)
                .filter(
                    CameraAssignment.user_id == inspector.id,
                    CameraAssignment.camera_id.in_(bus_cam_ids),
                )
                .all()
            )
            revoked_camera_ids = [r.camera_id for r in cam_assign_rows]
            for ca in cam_assign_rows:
                db.delete(ca)
            cleared_permissions = (
                db.query(CameraParameterPermission)
                .filter(
                    CameraParameterPermission.user_id == inspector.id,
                    CameraParameterPermission.camera_id.in_(bus_cam_ids),
                )
                .delete(synchronize_session=False)
            )

    db.delete(row)
    record_assignment_audit(
        db,
        actor_user_id=actor_user_id,
        target_user_id=inspector.id,
        action="inspector_route_revoked",
        details={
            "resource_type": "inspector_route",
            "user_id": inspector.id,
            "username": inspector.username,
            "route_pk": route_pk,
            "route_id": route_code,
            "revoked_bus_pks": revoked_bus_pks,
            "revoked_camera_ids": revoked_camera_ids,
            "cleared_permissions": int(cleared_permissions or 0),
        },
    )
    try:
        db.commit()
    except Exception:
        db.rollback()
        raise
    return {
        "message": f"Route '{route_code or route_pk}' removed from '{inspector.username}'",
        "user_id": inspector.id,
        "route_pk": route_pk,
        "revoked_bus_pks": revoked_bus_pks,
        "revoked_camera_ids": revoked_camera_ids,
        "cleared_permissions": int(cleared_permissions or 0),
    }


def assign_inspector_bus(
    db: Session,
    *,
    user_id: int,
    bus_pk: int,
    actor_user_id: int,
) -> dict[str, Any]:
    inspector = _require_inspector(db, user_id)
    bus = db.query(Bus).filter(Bus.id == bus_pk).first()
    if not bus:
        raise HTTPException(status_code=404, detail="Bus not found")
    if bus.current_route_id is None:
        raise HTTPException(
            status_code=409,
            detail=f"Bus '{bus.bus_id}' has no active route assigned. Assign a route to the bus first.",
        )
    route_assign = (
        db.query(InspectorRouteAssignment.id)
        .filter(
            InspectorRouteAssignment.user_id == inspector.id,
            InspectorRouteAssignment.route_id == bus.current_route_id,
            InspectorRouteAssignment.status == "allocated",
        )
        .first()
    )
    if route_assign is None:
        route_code = db.query(Route.route_id).filter(Route.id == bus.current_route_id).scalar()
        raise HTTPException(
            status_code=409,
            detail=f"Assign route '{route_code or bus.current_route_id}' to '{inspector.username}' before assigning bus '{bus.bus_id}'.",
        )

    existing = (
        db.query(InspectorBusAssignment)
        .filter(
            InspectorBusAssignment.user_id == inspector.id,
            InspectorBusAssignment.bus_id == bus.id,
        )
        .first()
    )
    if existing:
        if existing.status == "allocated":
            raise HTTPException(status_code=409, detail=f"Inspector '{inspector.username}' is already assigned to bus '{bus.bus_id}'")
        existing.status = "allocated"
        existing.assigned_by = actor_user_id
    else:
        db.add(
            InspectorBusAssignment(
                user_id=inspector.id,
                bus_id=bus.id,
                status="allocated",
                assigned_by=actor_user_id,
            )
        )

    record_assignment_audit(
        db,
        actor_user_id=actor_user_id,
        target_user_id=inspector.id,
        action="inspector_bus_assigned",
        details={"resource_type": "inspector_bus", "user_id": inspector.id, "username": inspector.username, "bus_pk": bus.id, "bus_id": bus.bus_id},
    )
    db.commit()
    return {"message": f"Bus '{bus.bus_id}' assigned to '{inspector.username}'", "user_id": inspector.id, "bus_pk": bus.id, "bus_id": bus.bus_id}


def revoke_inspector_bus(
    db: Session,
    *,
    user_id: int,
    bus_pk: int,
    actor_user_id: int,
) -> dict[str, Any]:
    inspector = _require_inspector(db, user_id, require_active=False)
    row = (
        db.query(InspectorBusAssignment)
        .filter(
            InspectorBusAssignment.user_id == inspector.id,
            InspectorBusAssignment.bus_id == bus_pk,
        )
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="Inspector bus assignment not found")
    bus_code = db.query(Bus.bus_id).filter(Bus.id == bus_pk).scalar()

    # Cascade revoke dependent camera assignments and parameter permissions atomically
    bus_cam_ids = [c_id for (c_id,) in db.query(Camera.id).filter(Camera.bus_id == bus_pk).all()]
    revoked_camera_ids: list[int] = []
    cleared_permissions = 0
    if bus_cam_ids:
        cam_assign_rows = (
            db.query(CameraAssignment)
            .filter(
                CameraAssignment.user_id == inspector.id,
                CameraAssignment.camera_id.in_(bus_cam_ids),
            )
            .all()
        )
        revoked_camera_ids = [r.camera_id for r in cam_assign_rows]
        for ca in cam_assign_rows:
            db.delete(ca)
        cleared_permissions = (
            db.query(CameraParameterPermission)
            .filter(
                CameraParameterPermission.user_id == inspector.id,
                CameraParameterPermission.camera_id.in_(bus_cam_ids),
            )
            .delete(synchronize_session=False)
        )

    db.delete(row)
    record_assignment_audit(
        db,
        actor_user_id=actor_user_id,
        target_user_id=inspector.id,
        action="inspector_bus_revoked",
        details={
            "resource_type": "inspector_bus",
            "user_id": inspector.id,
            "username": inspector.username,
            "bus_pk": bus_pk,
            "bus_id": bus_code,
            "revoked_camera_ids": revoked_camera_ids,
            "cleared_permissions": int(cleared_permissions or 0),
        },
    )
    try:
        db.commit()
    except Exception:
        db.rollback()
        raise
    return {
        "message": f"Bus '{bus_code or bus_pk}' removed from '{inspector.username}'",
        "user_id": inspector.id,
        "bus_pk": bus_pk,
        "revoked_camera_ids": revoked_camera_ids,
        "cleared_permissions": int(cleared_permissions or 0),
    }


def get_user_resource_hierarchy(db: Session, user_id: int) -> dict[str, Any]:
    """
    Return the complete hierarchical resource allocation snapshot for a normal user ('user'):
    USER -> ASSIGNED ROUTES -> ASSIGNED BUSES -> ASSIGNED CAMERAS -> SUPPORTED PARAMETER PERMISSIONS.
    Legacy unmapped cameras (`bus_id IS NULL`) are returned separately so existing accounts
    such as `user01` remain fully manageable without breaking hierarchy checks.
    """
    from app.models.camera_parameter_assignment import CameraParameterAssignment
    from app.models.parameter_type import ParameterType

    target = _require_inspector(db, user_id, require_active=False)

    all_routes = db.query(Route).order_by(Route.route_id.asc()).all()
    route_by_pk = {r.id: r for r in all_routes}

    assigned_route_rows = (
        db.query(InspectorRouteAssignment)
        .filter(
            InspectorRouteAssignment.user_id == target.id,
            InspectorRouteAssignment.status == "allocated",
        )
        .all()
    )
    assigned_route_pks = {r.route_id for r in assigned_route_rows}
    assigned_routes = [
        {
            "route_pk": r.route_id,
            "route_id": route_by_pk[r.route_id].route_id,
            "route_name": route_by_pk[r.route_id].route_name,
            "status": route_by_pk[r.route_id].status,
            "assigned_by": r.assigned_by,
            "assigned_at": _iso(r.assigned_at),
        }
        for r in assigned_route_rows
        if r.route_id in route_by_pk
    ]
    available_routes = [
        {
            "route_pk": r.id,
            "route_id": r.route_id,
            "route_name": r.route_name,
            "status": r.status,
        }
        for r in all_routes
        if r.status == "active" and r.id not in assigned_route_pks
    ]

    all_buses = db.query(Bus).order_by(Bus.bus_id.asc()).all()
    bus_by_pk = {b.id: b for b in all_buses}
    assigned_bus_rows = (
        db.query(InspectorBusAssignment)
        .filter(
            InspectorBusAssignment.user_id == target.id,
            InspectorBusAssignment.status == "allocated",
        )
        .all()
    )
    assigned_bus_pks = {b.bus_id for b in assigned_bus_rows}
    assigned_buses = [
        {
            "bus_pk": b.bus_id,
            "bus_id": bus_by_pk[b.bus_id].bus_id,
            "registration_number": bus_by_pk[b.bus_id].registration_number,
            "status": bus_by_pk[b.bus_id].status,
            "route_pk": bus_by_pk[b.bus_id].current_route_id,
            "route_id": route_by_pk[bus_by_pk[b.bus_id].current_route_id].route_id
            if bus_by_pk[b.bus_id].current_route_id in route_by_pk
            else None,
            "assigned_by": b.assigned_by,
            "assigned_at": _iso(b.assigned_at),
        }
        for b in assigned_bus_rows
        if b.bus_id in bus_by_pk
    ]
    # Strictly only buses belonging to the user's assigned routes
    available_buses = [
        {
            "bus_pk": b.id,
            "bus_id": b.bus_id,
            "registration_number": b.registration_number,
            "status": b.status,
            "route_pk": b.current_route_id,
            "route_id": route_by_pk[b.current_route_id].route_id
            if b.current_route_id in route_by_pk
            else None,
        }
        for b in all_buses
        if b.current_route_id in assigned_route_pks and b.id not in assigned_bus_pks
    ]

    feds_map = {
        s.bus_id: s.camera_id
        for s in db.query(FedsCameraSelection).all()
    }
    all_cams = db.query(Camera).order_by(Camera.id.asc()).all()
    cam_by_id = {c.id: c for c in all_cams}

    cam_assign_rows = (
        db.query(CameraAssignment)
        .filter(CameraAssignment.user_id == target.id)
        .order_by(CameraAssignment.camera_id.asc())
        .all()
    )
    assigned_cam_ids = [ca.camera_id for ca in cam_assign_rows]

    # Supported parameters per camera (strictly from camera_parameter_assignments + active parameter/type)
    supported_params_by_cam: dict[int, list[dict[str, Any]]] = {}
    if assigned_cam_ids:
        pa_rows = (
            db.query(CameraParameterAssignment.camera_id, CameraParameter, ParameterType.control_type)
            .join(CameraParameter, CameraParameter.id == CameraParameterAssignment.parameter_id)
            .join(ParameterType, ParameterType.id == CameraParameter.parameter_type_id)
            .filter(
                CameraParameterAssignment.camera_id.in_(assigned_cam_ids),
                CameraParameter.is_active.is_(True),
                ParameterType.is_active.is_(True),
            )
            .order_by(CameraParameter.name.asc())
            .all()
        )
        for cid, param, ctrl_type in pa_rows:
            supported_params_by_cam.setdefault(cid, []).append({
                "parameter_id": param.id,
                "name": param.name,
                "key": param.key,
                "control_type": ctrl_type,
            })

    perm_rows = (
        db.query(CameraParameterPermission)
        .filter(CameraParameterPermission.user_id == target.id)
        .all()
    )
    perm_map = {(p.camera_id, p.parameter_id): p.access_level for p in perm_rows}

    assigned_cameras = []
    for ca in cam_assign_rows:
        cam = cam_by_id.get(ca.camera_id)
        if not cam:
            continue
        bus_obj = bus_by_pk.get(cam.bus_id) if cam.bus_id else None
        params = [
            {
                **p,
                "access_level": perm_map.get((cam.id, p["parameter_id"]), "none"),
            }
            for p in supported_params_by_cam.get(cam.id, [])
        ]
        assigned_cameras.append({
            "assignment_id": ca.id,
            "camera_id": cam.id,
            "camera_name": cam.camera_name,
            "is_active": bool(cam.is_active),
            "is_online": bool(cam.is_online),
            "lifecycle_status": getattr(cam, "lifecycle_status", "ACTIVE"),
            "status": ca.status,
            "bus_pk": cam.bus_id,
            "bus_id": bus_obj.bus_id if bus_obj else None,
            "route_pk": bus_obj.current_route_id if bus_obj else None,
            "route_id": route_by_pk[bus_obj.current_route_id].route_id
            if bus_obj and bus_obj.current_route_id in route_by_pk
            else None,
            "is_feds_selected": bool(cam.bus_id and feds_map.get(cam.bus_id) == cam.id),
            "is_legacy_unmapped": cam.bus_id is None,
            "parameters": params,
            "assigned_at": _iso(ca.assigned_at),
            "updated_at": _iso(ca.updated_at),
        })

    assigned_cam_id_set = {ca.camera_id for ca in cam_assign_rows}
    available_cameras_by_bus: dict[str, list[dict[str, Any]]] = {}
    for b_pk in assigned_bus_pks:
        cams_for_bus = [
            {
                "camera_id": c.id,
                "camera_name": c.camera_name,
                "bus_pk": c.bus_id,
                "bus_id": bus_by_pk[c.bus_id].bus_id if c.bus_id in bus_by_pk else None,
                "is_online": bool(c.is_online),
                "lifecycle_status": getattr(c, "lifecycle_status", "ACTIVE"),
                "is_feds_selected": bool(feds_map.get(c.bus_id) == c.id),
            }
            for c in all_cams
            if c.bus_id == b_pk and c.is_active and c.id not in assigned_cam_id_set
        ]
        available_cameras_by_bus[str(b_pk)] = cams_for_bus

    legacy_unmapped_available = [
        {
            "camera_id": c.id,
            "camera_name": c.camera_name,
            "is_online": bool(c.is_online),
            "lifecycle_status": getattr(c, "lifecycle_status", "ACTIVE"),
        }
        for c in all_cams
        if c.bus_id is None and c.is_active and c.id not in assigned_cam_id_set
    ]

    return {
        "user": {
            "id": target.id,
            "username": target.username,
            "full_name": target.full_name,
            "role": target.role,
            "is_active": bool(target.is_active),
        },
        "assigned_routes": assigned_routes,
        "available_routes": available_routes,
        "assigned_buses": assigned_buses,
        "available_buses": available_buses,
        "assigned_cameras": assigned_cameras,
        "available_cameras_by_bus": available_cameras_by_bus,
        "legacy_unmapped_available": legacy_unmapped_available,
    }


# ---------------------------------------------------------------------------
# 5. Parameter Update History (succeeded + failed hardware attempts)
# ---------------------------------------------------------------------------

def list_parameter_updates_history(
    db: Session,
    *,
    camera_id: Optional[int] = None,
    result_filter: Optional[str] = None,
    page: int = 1,
    limit: int = 50,
) -> dict[str, Any]:
    cfg_q = db.query(ConfigurationLog).filter(ConfigurationLog.scope == "default")
    fail_q = db.query(AssignmentAuditLog).filter(
        AssignmentAuditLog.action.in_(["parameter_hardware_update_failed", "parameter_hardware_update_succeeded"])
    )
    if camera_id is not None:
        cfg_q = cfg_q.filter(ConfigurationLog.camera_id == camera_id)
        fail_q = fail_q.filter(AssignmentAuditLog.camera_id == camera_id)

    cfg_rows = cfg_q.order_by(ConfigurationLog.changed_at.desc(), ConfigurationLog.id.desc()).limit(200).all()
    audit_rows = fail_q.order_by(AssignmentAuditLog.created_at.desc(), AssignmentAuditLog.id.desc()).limit(200).all()

    user_ids = {r.changed_by for r in cfg_rows if r.changed_by} | {r.actor_user_id for r in audit_rows if r.actor_user_id}
    cam_ids = {r.camera_id for r in cfg_rows if r.camera_id} | {r.camera_id for r in audit_rows if r.camera_id}
    param_ids = {r.parameter_id for r in cfg_rows if r.parameter_id}
    for a in audit_rows:
        pid = (a.details or {}).get("parameter_id")
        if pid is not None:
            param_ids.add(int(pid))

    user_map = dict(db.query(User.id, User.username).filter(User.id.in_(user_ids)).all()) if user_ids else {}
    cam_map = dict(db.query(Camera.id, Camera.camera_name).filter(Camera.id.in_(cam_ids)).all()) if cam_ids else {}
    param_map = {
        p.id: (p.name, p.key)
        for p in db.query(CameraParameter.id, CameraParameter.name, CameraParameter.key).filter(CameraParameter.id.in_(param_ids)).all()
    } if param_ids else {}

    events: list[dict[str, Any]] = []
    # Keep track of failed attempts strictly from audit logs + succeeded hardware/default updates
    for a in audit_rows:
        d = a.details or {}
        if a.action == "parameter_hardware_update_failed":
            pid = d.get("parameter_id")
            p_name, p_key = param_map.get(int(pid), (d.get("parameter_name") or d.get("parameter_key") or "-", d.get("parameter_key") or "-")) if pid is not None else (d.get("parameter_key") or "-", d.get("parameter_key") or "-")
            events.append({
                "id": f"hw-fail-{a.id}",
                "camera_id": a.camera_id,
                "camera_name": cam_map.get(a.camera_id) or (f"Camera #{a.camera_id}" if a.camera_id else "-"),
                "parameter_id": pid,
                "parameter_name": p_name,
                "parameter_key": p_key,
                "actor_username": user_map.get(a.actor_user_id) or "-",
                "previous_value": d.get("preserved_value"),
                "requested_value": d.get("requested_value"),
                "applied_value": None,
                "result": "failed",
                "hardware_status": d.get("hardware_status") or "failed",
                "error": d.get("error"),
                "timestamp": _iso(a.created_at),
            })

    for c in cfg_rows:
        p_name, p_key = param_map.get(c.parameter_id, (f"Param #{c.parameter_id}", "-"))
        events.append({
            "id": f"cfg-{c.id}",
            "camera_id": c.camera_id,
            "camera_name": cam_map.get(c.camera_id) or (f"Camera #{c.camera_id}" if c.camera_id else "-"),
            "parameter_id": c.parameter_id,
            "parameter_name": p_name,
            "parameter_key": p_key,
            "actor_username": user_map.get(c.changed_by) or "-",
            "previous_value": c.old_value,
            "requested_value": c.new_value,
            "applied_value": c.new_value,
            "result": "success",
            "hardware_status": "saved",
            "error": None,
            "timestamp": _iso(c.changed_at),
        })

    if result_filter and result_filter != "all":
        events = [e for e in events if e["result"] == result_filter]

    events.sort(key=lambda e: str(e.get("timestamp") or ""), reverse=True)
    total = len(events)
    start = (page - 1) * limit
    return {
        "total": total,
        "page": page,
        "limit": limit,
        "updates": events[start : start + limit],
    }


# ---------------------------------------------------------------------------
# 6. Admin Operational Audit Logs (immutable, secrets stripped)
# ---------------------------------------------------------------------------

def list_admin_operational_audit_logs(
    db: Session,
    *,
    action_filter: Optional[str] = None,
    search: Optional[str] = None,
    page: int = 1,
    limit: int = 50,
) -> dict[str, Any]:
    res = fleet_service.list_super_admin_audit_logs(
        db,
        action_filter=action_filter,
        search=search,
        page=1,
        limit=200,
    )
    filtered_logs = [
        log for log in res["logs"]
        if log["action"] not in _SUPER_ADMIN_ONLY_AUDIT_ACTIONS
    ]
    available_actions = [a for a in res["available_actions"] if a not in _SUPER_ADMIN_ONLY_AUDIT_ACTIONS]
    total = len(filtered_logs)
    start = (page - 1) * limit
    return {
        "total": total,
        "page": page,
        "limit": limit,
        "available_actions": available_actions,
        "logs": filtered_logs[start : start + limit],
    }
