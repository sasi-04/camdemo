"""Admin operational fleet, inspector, assignment, Cloudflare status, and audit API router.

Mounted under /api/v1/admin alongside existing `app/api/admin.py`.
Every endpoint enforces `get_current_admin` (permits 'admin' and 'super_admin'; blocks 'user' and anon).
Super Admin-only mutations (Route Master CRUD, Bus/Validator/Jetson registry CRUD, global parameters,
Admin account management, permanent camera deletion) intentionally stay excluded from this router.
"""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.dependencies import get_current_admin, get_db
from app.models.bus import Bus
from app.models.route import Route
from app.models.user import User
from app.schemas.fleet import (
    BusRouteAssignRequest,
    BusStatusUpdate,
    CameraBusAssignRequest,
    FedsCameraSelectRequest,
)
from app.services import admin_operations_service, fleet_service
from app.services.cloudflare_stream import (
    get_cloudflare_tunnel_overview,
    run_cloudflare_diagnostics,
    validate_cloudflare_hostname,
)

router = APIRouter()


class InspectorInvitationCreate(BaseModel):
    expire_hours: Optional[int] = Field(default=None, ge=1, le=168)


class InspectorRouteAssignRequest(BaseModel):
    user_id: int = Field(ge=1)
    route_pk: int = Field(ge=1)


class InspectorBusAssignRequest(BaseModel):
    user_id: int = Field(ge=1)
    bus_pk: int = Field(ge=1)


# ---------------------------------------------------------------------------
# Operational Dashboard & Fleet Summary
# ---------------------------------------------------------------------------

@router.get("/dashboard")
def admin_operational_dashboard(
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    return admin_operations_service.get_admin_operational_dashboard(db)


@router.get("/fleet")
def admin_fleet_overview(
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    buses = fleet_service.list_buses(db, page=1, limit=200)
    routes = fleet_service.list_routes(db, page=1, limit=200)
    validators = fleet_service.list_validators(db, page=1, limit=200)
    jetsons = fleet_service.list_jetsons(db, page=1, limit=200)
    return {
        "buses": buses["buses"],
        "routes": routes["routes"],
        "validators": validators["validators"],
        "jetsons": jetsons["jetsons"],
        "counts": {
            "buses": buses["total"],
            "routes": routes["total"],
            "validators": validators["total"],
            "jetsons": jetsons["total"],
        },
    }


# ---------------------------------------------------------------------------
# Route Master (Read-Only for Admin)
# ---------------------------------------------------------------------------

@router.get("/routes")
def admin_list_routes(
    search: Optional[str] = Query(default=None),
    status_filter: Optional[str] = Query(default=None, alias="status"),
    page: int = Query(default=1, ge=1),
    limit: int = Query(default=50, ge=1, le=200),
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    return fleet_service.list_routes(db, search=search, status_filter=status_filter, page=page, limit=limit)


@router.get("/routes/{route_pk}/buses")
def admin_route_buses(
    route_pk: int,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    if not db.query(Route.id).filter(Route.id == route_pk).first():
        raise HTTPException(status_code=404, detail="Route not found")
    return fleet_service.list_buses(db, route_pk=route_pk, page=1, limit=200)


@router.get("/routes/{route_pk}/history")
def admin_route_history(
    route_pk: int,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    return {"history": fleet_service.get_route_history(db, route_pk)}


# ---------------------------------------------------------------------------
# Buses (View + Operational Route Reassignment & Readiness Status)
# ---------------------------------------------------------------------------

@router.get("/buses")
def admin_list_buses(
    search: Optional[str] = Query(default=None),
    route_pk: Optional[int] = Query(default=None, ge=1),
    status_filter: Optional[str] = Query(default=None, alias="status"),
    page: int = Query(default=1, ge=1),
    limit: int = Query(default=50, ge=1, le=200),
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    return fleet_service.list_buses(db, search=search, route_pk=route_pk, status_filter=status_filter, page=page, limit=limit)


@router.get("/buses/{bus_pk}")
def admin_get_bus_detail(
    bus_pk: int,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    return fleet_service.get_bus_detail(db, bus_pk)


@router.post("/buses/{bus_pk}/route")
def admin_reassign_bus_route(
    bus_pk: int,
    data: BusRouteAssignRequest,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    bus = fleet_service.reassign_bus_route(
        db,
        bus_pk,
        data.route_pk,
        reason=data.reason,
        actor_user_id=admin.id,
    )
    return {"message": f"Route updated for bus '{bus['bus_id']}'", "bus": bus}


@router.patch("/buses/{bus_pk}/status")
def admin_update_bus_status(
    bus_pk: int,
    data: BusStatusUpdate,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    bus = fleet_service.update_bus_status(
        db,
        bus_pk,
        data.status,
        reason=data.reason,
        actor_user_id=admin.id,
    )
    return {"message": f"Bus '{bus['bus_id']}' moved to {bus['status']}", "bus": bus}


# ---------------------------------------------------------------------------
# Validators & Jetsons (Read-Only Operational Visibility for Admin)
# ---------------------------------------------------------------------------

@router.get("/validators")
def admin_list_validators(
    search: Optional[str] = Query(default=None),
    active_only: Optional[bool] = Query(default=None),
    page: int = Query(default=1, ge=1),
    limit: int = Query(default=50, ge=1, le=200),
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    return fleet_service.list_validators(db, search=search, active_only=active_only, page=page, limit=limit)


@router.get("/jetsons")
def admin_list_jetsons(
    search: Optional[str] = Query(default=None),
    active_only: Optional[bool] = Query(default=None),
    page: int = Query(default=1, ge=1),
    limit: int = Query(default=50, ge=1, le=200),
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    return fleet_service.list_jetsons(db, search=search, active_only=active_only, page=page, limit=limit)


# ---------------------------------------------------------------------------
# Camera-to-Bus Association, Compatibility & Cloudflare Readiness Status
# ---------------------------------------------------------------------------

@router.post("/cameras/{camera_id}/bus")
def admin_assign_camera_to_bus(
    camera_id: int,
    data: CameraBusAssignRequest,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    result = fleet_service.assign_camera_to_bus(
        db,
        camera_id,
        data.bus_pk,
        reason=data.reason,
        actor_user_id=admin.id,
    )
    return {"message": "Camera bus assignment updated", **result}


@router.get("/cameras/{camera_id}/bus-history")
def admin_camera_bus_history(
    camera_id: int,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    return {"history": fleet_service.get_camera_bus_history(db, camera_id)}


@router.get("/cameras/{camera_id}/compatibility")
def admin_camera_compatibility(
    camera_id: int,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    return fleet_service.get_camera_parameter_compatibility(db, camera_id)


class CloudflareHostnameRequest(BaseModel):
    cf_hostname: Optional[str] = Field(default=None, max_length=255)


@router.get("/cloudflare/status")
def admin_cloudflare_status(
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    """Non-secret readiness status distinguishing Tunnel, Jetson Agent, Auth, WS, Discovery & Cameras."""
    return get_cloudflare_tunnel_overview(db)


@router.put("/cloudflare/cameras/{camera_id}/hostname")
def admin_update_camera_cf_hostname(
    camera_id: int,
    data: CloudflareHostnameRequest,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    """Validate and save a managed Cloudflare Tunnel hostname for a camera (never accepts tunnel tokens)."""
    from app.models.camera import Camera
    from app.services.audit_service import record_assignment_audit

    cam = db.query(Camera).filter(Camera.id == camera_id).first()
    if not cam:
        raise HTTPException(status_code=404, detail="Camera not found")

    try:
        validated = validate_cloudflare_hostname(data.cf_hostname)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))

    prev = getattr(cam, "cf_hostname", None)
    cam.cf_hostname = validated
    record_assignment_audit(
        db,
        actor_user_id=admin.id,
        camera_id=cam.id,
        action="camera_cf_hostname_updated",
        details={"previous_hostname": prev, "new_hostname": validated},
    )
    try:
        db.commit()
    except Exception:
        db.rollback()
        raise HTTPException(status_code=500, detail="Unable to save tunnel hostname")
    from app.services import event_bus

    event_bus.publish_event(
        "camera.updated",
        {"camera_id": cam.id, "cf_hostname": cam.cf_hostname},
        roles=["super_admin", "admin"],
    )
    return {
        "message": (
            f"Tunnel hostname updated to '{validated}'."
            if validated
            else "Tunnel hostname cleared."
        ),
        "camera_id": cam.id,
        "cf_hostname": cam.cf_hostname,
    }


@router.post("/cloudflare/diagnostics")
def admin_run_cloudflare_diagnostics(
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    """Run read-only connectivity diagnostics across Tunnel, Agent Auth, WS, and Discovery."""
    return run_cloudflare_diagnostics(db)


# ---------------------------------------------------------------------------
# FEDS Camera Selection
# ---------------------------------------------------------------------------

@router.get("/feds-selections")
def admin_list_feds_selections(
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    return {"buses": fleet_service.list_feds_selections(db)}


@router.get("/feds-selections/history")
def admin_list_feds_selection_history(
    bus_pk: Optional[int] = Query(default=None, ge=1),
    page: int = Query(default=1, ge=1),
    limit: int = Query(default=50, ge=1, le=200),
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    return fleet_service.list_feds_selection_history(db, bus_pk=bus_pk, page=page, limit=limit)


@router.put("/buses/{bus_pk}/feds-selection")
def admin_select_feds_camera(
    bus_pk: int,
    data: FedsCameraSelectRequest,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    bus = fleet_service.select_feds_camera(
        db,
        bus_pk,
        data.camera_id,
        reason=data.reason,
        actor_user_id=admin.id,
    )
    return {"message": f"FEDS camera updated for bus '{bus['bus_id']}'", "bus": bus}


@router.delete("/buses/{bus_pk}/feds-selection")
def admin_clear_feds_camera(
    bus_pk: int,
    reason: Optional[str] = Query(default=None, max_length=255),
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    bus = fleet_service.clear_feds_camera_selection(
        db,
        bus_pk,
        reason=reason,
        actor_user_id=admin.id,
    )
    return {"message": f"FEDS camera cleared for bus '{bus['bus_id']}'", "bus": bus}


@router.get("/buses/{bus_pk}/e2e-readiness")
def admin_get_bus_e2e_readiness(
    bus_pk: int,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    """Honest single-bus real-time validation snapshot across tunnel, agent, Jetson, streams, MQTT, and DB."""
    return fleet_service.get_bus_e2e_readiness(db, bus_pk)


@router.get("/buses/{bus_pk}/feds-processing-config")
def admin_get_bus_feds_processing_config(
    bus_pk: int,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    """Non-secret active FEDS processing camera configuration assigned to a bus/Jetson."""
    snap = fleet_service.get_bus_e2e_readiness(db, bus_pk)
    return {
        "bus": snap["bus"],
        "jetson": snap["jetson"],
        "processing_config": snap["processing_config"],
        "pipeline_statuses": snap["pipeline_statuses"],
    }


# ---------------------------------------------------------------------------
# Inspectors, Invitations & Route / Bus Scope Assignments
# ---------------------------------------------------------------------------

@router.get("/inspectors")
def admin_list_inspectors(
    search: Optional[str] = Query(default=None),
    active_only: Optional[bool] = Query(default=None),
    page: int = Query(default=1, ge=1),
    limit: int = Query(default=50, ge=1, le=200),
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    return admin_operations_service.list_inspectors_enriched(
        db,
        search=search,
        active_only=active_only,
        page=page,
        limit=limit,
    )


@router.post("/inspectors/{user_id}/invitations", status_code=status.HTTP_201_CREATED)
def admin_create_inspector_invitation(
    user_id: int,
    data: Optional[InspectorInvitationCreate] = None,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    return admin_operations_service.create_inspector_invitation(
        db,
        user_id=user_id,
        actor_user_id=admin.id,
        expire_hours=data.expire_hours if data else None,
    )


@router.get("/inspectors/{user_id}/invitations")
def admin_list_inspector_invitations(
    user_id: int,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    return admin_operations_service.list_inspector_invitations(db, user_id)


@router.get("/inspector-assignments")
def admin_inspector_assignments_overview(
    search: Optional[str] = Query(default=None),
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    return fleet_service.get_inspector_assignments_overview(db, search=search)


@router.post("/inspector-assignments/routes", status_code=status.HTTP_201_CREATED)
def admin_assign_inspector_route(
    data: InspectorRouteAssignRequest,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    from app.services import event_bus

    res = admin_operations_service.assign_inspector_route(
        db,
        user_id=data.user_id,
        route_pk=data.route_pk,
        actor_user_id=admin.id,
    )
    event_bus.publish_event(
        "inspector.assignment_changed",
        {"user_id": data.user_id, "route_pk": data.route_pk, "action": "route_assigned"},
        roles=["super_admin", "admin", "user"],
        target_user_id=data.user_id,
        notify_user_ids=[data.user_id],
    )
    return res


@router.get("/users/{user_id}/resource-hierarchy")
def admin_get_user_resource_hierarchy(
    user_id: int,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    """Return full USER -> ROUTES -> BUSES -> CAMERAS -> PARAMETER PERMISSIONS hierarchy."""
    return admin_operations_service.get_user_resource_hierarchy(db, user_id)


@router.delete("/inspector-assignments/routes/{user_id}/{route_pk}")
async def admin_revoke_inspector_route(
    user_id: int,
    route_pk: int,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    from app.services import event_bus
    from app.services.camera_relay import camera_relay_hub
    from app.services.cloudflare_stream import stream_token_store

    res = admin_operations_service.revoke_inspector_route(
        db,
        user_id=user_id,
        route_pk=route_pk,
        actor_user_id=admin.id,
    )
    for cid in res.get("revoked_camera_ids") or []:
        await camera_relay_hub.disconnect_user_camera_viewers(user_id, cid)
        stream_token_store.revoke(camera_id=cid, user_id=user_id)
        event_bus.publish_event(
            "camera.assignment_changed",
            {"camera_id": cid, "user_id": user_id, "status": "revoked"},
            roles=["super_admin", "admin", "user"],
            target_user_id=user_id,
            notify_user_ids=[user_id],
        )
    event_bus.publish_event(
        "inspector.assignment_changed",
        {"user_id": user_id, "route_pk": route_pk, "action": "route_revoked"},
        roles=["super_admin", "admin", "user"],
        target_user_id=user_id,
        notify_user_ids=[user_id],
    )
    return res


@router.post("/inspector-assignments/buses", status_code=status.HTTP_201_CREATED)
def admin_assign_inspector_bus(
    data: InspectorBusAssignRequest,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    from app.services import event_bus

    res = admin_operations_service.assign_inspector_bus(
        db,
        user_id=data.user_id,
        bus_pk=data.bus_pk,
        actor_user_id=admin.id,
    )
    event_bus.publish_event(
        "inspector.assignment_changed",
        {"user_id": data.user_id, "bus_pk": data.bus_pk, "action": "bus_assigned"},
        roles=["super_admin", "admin", "user"],
        target_user_id=data.user_id,
        notify_user_ids=[data.user_id],
    )
    return res


@router.delete("/inspector-assignments/buses/{user_id}/{bus_pk}")
async def admin_revoke_inspector_bus(
    user_id: int,
    bus_pk: int,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    from app.services import event_bus
    from app.services.camera_relay import camera_relay_hub
    from app.services.cloudflare_stream import stream_token_store

    res = admin_operations_service.revoke_inspector_bus(
        db,
        user_id=user_id,
        bus_pk=bus_pk,
        actor_user_id=admin.id,
    )
    for cid in res.get("revoked_camera_ids") or []:
        await camera_relay_hub.disconnect_user_camera_viewers(user_id, cid)
        stream_token_store.revoke(camera_id=cid, user_id=user_id)
        event_bus.publish_event(
            "camera.assignment_changed",
            {"camera_id": cid, "user_id": user_id, "status": "revoked"},
            roles=["super_admin", "admin", "user"],
            target_user_id=user_id,
            notify_user_ids=[user_id],
        )
    event_bus.publish_event(
        "inspector.assignment_changed",
        {"user_id": user_id, "bus_pk": bus_pk, "action": "bus_revoked"},
        roles=["super_admin", "admin", "user"],
        target_user_id=user_id,
        notify_user_ids=[user_id],
    )
    return res


# ---------------------------------------------------------------------------
# Parameter Update History & Operational Audit Logs (Read-Only / Immutable)
# ---------------------------------------------------------------------------

@router.get("/parameter-updates")
def admin_list_parameter_updates(
    camera_id: Optional[int] = Query(default=None, ge=1),
    result: Optional[str] = Query(default=None),
    page: int = Query(default=1, ge=1),
    limit: int = Query(default=50, ge=1, le=200),
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    return admin_operations_service.list_parameter_updates_history(
        db,
        camera_id=camera_id,
        result_filter=result,
        page=page,
        limit=limit,
    )


@router.get("/audit-logs")
def admin_list_audit_logs(
    action: Optional[str] = Query(default=None),
    search: Optional[str] = Query(default=None),
    page: int = Query(default=1, ge=1),
    limit: int = Query(default=50, ge=1, le=200),
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    return admin_operations_service.list_admin_operational_audit_logs(
        db,
        action_filter=action,
        search=search,
        page=page,
        limit=limit,
    )
