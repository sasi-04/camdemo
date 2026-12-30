"""Super Admin Fleet Management API router mounted under /api/v1/super-admin."""

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session

from app.dependencies import get_current_super_admin, get_db
from app.models.bus import Bus
from app.models.route import Route
from app.models.user import User
from app.schemas.fleet import (
    BusCreate,
    BusRouteAssignRequest,
    BusStatusUpdate,
    BusUpdate,
    CameraBusAssignRequest,
    DeviceActiveUpdate,
    FedsCameraSelectRequest,
    JetsonCreate,
    JetsonUpdate,
    RouteCreate,
    RouteStatusUpdate,
    RouteUpdate,
    ValidatorCreate,
    ValidatorUpdate,
)
from app.services import fleet_service

router = APIRouter()


# ---------------------------------------------------------------------------
# Platform & Fleet Dashboard
# ---------------------------------------------------------------------------

@router.get("/dashboard")
def super_admin_dashboard(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    return fleet_service.get_super_admin_dashboard_summary(db)


# ---------------------------------------------------------------------------
# Route Master (unified Route ID / Agency ID)
# ---------------------------------------------------------------------------

@router.get("/routes")
def list_routes(
    search: Optional[str] = Query(default=None),
    status_filter: Optional[str] = Query(default=None, alias="status"),
    page: int = Query(default=1, ge=1),
    limit: int = Query(default=50, ge=1, le=200),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    return fleet_service.list_routes(db, search=search, status_filter=status_filter, page=page, limit=limit)


@router.post("/routes", status_code=status.HTTP_201_CREATED)
def create_route(
    data: RouteCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    route = fleet_service.create_route(db, data.model_dump(), actor_user_id=current_user.id)
    return {"message": f"Route '{route['route_id']}' created", "route": route}


@router.get("/routes/{route_pk}")
def get_route(
    route_pk: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    route = db.query(Route).filter(Route.id == route_pk).first()
    if not route:
        raise HTTPException(status_code=404, detail="Route not found")
    count = db.query(Bus.id).filter(Bus.current_route_id == route.id).count()
    return fleet_service._serialize_route(route, count)


@router.patch("/routes/{route_pk}")
def update_route(
    route_pk: int,
    data: RouteUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    route = fleet_service.update_route(
        db,
        route_pk,
        data.model_dump(exclude_unset=True),
        actor_user_id=current_user.id,
    )
    return {"message": f"Route '{route['route_id']}' updated", "route": route}


@router.patch("/routes/{route_pk}/status")
def set_route_status(
    route_pk: int,
    data: RouteStatusUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    route = fleet_service.set_route_status(db, route_pk, data.status, actor_user_id=current_user.id)
    return {"message": f"Route '{route['route_id']}' set to {route['status']}", "route": route}


@router.get("/routes/{route_pk}/buses")
def get_route_buses(
    route_pk: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    if not db.query(Route.id).filter(Route.id == route_pk).first():
        raise HTTPException(status_code=404, detail="Route not found")
    return fleet_service.list_buses(db, route_pk=route_pk, page=1, limit=200)


@router.get("/routes/{route_pk}/history")
def get_route_assignment_history(
    route_pk: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    return {"history": fleet_service.get_route_history(db, route_pk)}


# ---------------------------------------------------------------------------
# Bus Management
# ---------------------------------------------------------------------------

@router.get("/buses")
def list_buses(
    search: Optional[str] = Query(default=None),
    route_pk: Optional[int] = Query(default=None, ge=1),
    status_filter: Optional[str] = Query(default=None, alias="status"),
    page: int = Query(default=1, ge=1),
    limit: int = Query(default=50, ge=1, le=200),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    return fleet_service.list_buses(
        db,
        search=search,
        route_pk=route_pk,
        status_filter=status_filter,
        page=page,
        limit=limit,
    )


@router.post("/buses", status_code=status.HTTP_201_CREATED)
def create_bus(
    data: BusCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    bus = fleet_service.create_bus(db, data.model_dump(), actor_user_id=current_user.id)
    return {"message": f"Bus '{bus['bus_id']}' registered", "bus": bus}


@router.get("/buses/{bus_pk}")
def get_bus_overview(
    bus_pk: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    return fleet_service.get_bus_detail(db, bus_pk)


@router.patch("/buses/{bus_pk}")
def update_bus(
    bus_pk: int,
    data: BusUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    bus = fleet_service.update_bus(
        db,
        bus_pk,
        data.model_dump(exclude_unset=True),
        actor_user_id=current_user.id,
    )
    return {"message": f"Bus '{bus['bus_id']}' updated", "bus": bus}


@router.post("/buses/{bus_pk}/route")
def reassign_bus_route(
    bus_pk: int,
    data: BusRouteAssignRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    bus = fleet_service.reassign_bus_route(
        db,
        bus_pk,
        data.route_pk,
        reason=data.reason,
        actor_user_id=current_user.id,
    )
    return {"message": f"Route updated for bus '{bus['bus_id']}'", "bus": bus}


@router.patch("/buses/{bus_pk}/status")
def set_bus_status(
    bus_pk: int,
    data: BusStatusUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    bus = fleet_service.update_bus_status(
        db,
        bus_pk,
        data.status,
        reason=data.reason,
        actor_user_id=current_user.id,
    )
    return {"message": f"Bus '{bus['bus_id']}' moved to {bus['status']}", "bus": bus}


# ---------------------------------------------------------------------------
# Validator Device Management
# ---------------------------------------------------------------------------

@router.get("/validators")
def list_validators(
    search: Optional[str] = Query(default=None),
    active_only: Optional[bool] = Query(default=None),
    page: int = Query(default=1, ge=1),
    limit: int = Query(default=50, ge=1, le=200),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    return fleet_service.list_validators(db, search=search, active_only=active_only, page=page, limit=limit)


@router.post("/validators", status_code=status.HTTP_201_CREATED)
def create_validator(
    data: ValidatorCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    validator = fleet_service.create_validator(db, data.model_dump(), actor_user_id=current_user.id)
    return {"message": f"Validator '{validator['mac_address']}' registered", "validator": validator}


@router.patch("/validators/{validator_id}")
def update_validator(
    validator_id: int,
    data: ValidatorUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    validator = fleet_service.update_validator(
        db,
        validator_id,
        data.model_dump(exclude_unset=True),
        actor_user_id=current_user.id,
    )
    return {"message": f"Validator '{validator['mac_address']}' updated", "validator": validator}


@router.patch("/validators/{validator_id}/active")
def set_validator_active(
    validator_id: int,
    data: DeviceActiveUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    validator = fleet_service.set_validator_active(
        db,
        validator_id,
        is_active=data.is_active,
        reason=data.reason,
        actor_user_id=current_user.id,
    )
    return {
        "message": f"Validator '{validator['mac_address']}' {'activated' if validator['is_active'] else 'deactivated'}",
        "validator": validator,
    }


# ---------------------------------------------------------------------------
# Jetson Device Management
# ---------------------------------------------------------------------------

@router.get("/jetsons")
def list_jetsons(
    search: Optional[str] = Query(default=None),
    active_only: Optional[bool] = Query(default=None),
    page: int = Query(default=1, ge=1),
    limit: int = Query(default=50, ge=1, le=200),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    return fleet_service.list_jetsons(db, search=search, active_only=active_only, page=page, limit=limit)


@router.post("/jetsons", status_code=status.HTTP_201_CREATED)
def create_jetson(
    data: JetsonCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    jetson = fleet_service.create_jetson(db, data.model_dump(), actor_user_id=current_user.id)
    return {"message": f"Jetson device '{jetson['jetson_device_id']}' registered", "jetson": jetson}


@router.patch("/jetsons/{jetson_id}")
def update_jetson(
    jetson_id: int,
    data: JetsonUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    jetson = fleet_service.update_jetson(
        db,
        jetson_id,
        data.model_dump(exclude_unset=True),
        actor_user_id=current_user.id,
    )
    return {"message": f"Jetson device '{jetson['jetson_device_id']}' updated", "jetson": jetson}


@router.patch("/jetsons/{jetson_id}/active")
def set_jetson_active(
    jetson_id: int,
    data: DeviceActiveUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    jetson = fleet_service.set_jetson_active(
        db,
        jetson_id,
        is_active=data.is_active,
        reason=data.reason,
        actor_user_id=current_user.id,
    )
    return {
        "message": f"Jetson device '{jetson['jetson_device_id']}' {'activated' if jetson['is_active'] else 'deactivated'}",
        "jetson": jetson,
    }


# ---------------------------------------------------------------------------
# Camera-to-Bus Mapping & Parameter Compatibility
# ---------------------------------------------------------------------------

@router.post("/cameras/{camera_id}/bus")
def assign_camera_bus(
    camera_id: int,
    data: CameraBusAssignRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    result = fleet_service.assign_camera_to_bus(
        db,
        camera_id,
        data.bus_pk,
        reason=data.reason,
        actor_user_id=current_user.id,
    )
    return {"message": "Camera bus assignment updated", **result}


@router.get("/cameras/{camera_id}/bus-history")
def camera_bus_history(
    camera_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    return {"history": fleet_service.get_camera_bus_history(db, camera_id)}


@router.get("/cameras/{camera_id}/compatibility")
def camera_parameter_compatibility(
    camera_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    return fleet_service.get_camera_parameter_compatibility(db, camera_id)


# ---------------------------------------------------------------------------
# FEDS Camera Selection & History
# ---------------------------------------------------------------------------

@router.get("/feds-selections")
def list_feds_selections(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    return {"buses": fleet_service.list_feds_selections(db)}


@router.get("/feds-selections/history")
def list_feds_selection_history(
    bus_pk: Optional[int] = Query(default=None, ge=1),
    page: int = Query(default=1, ge=1),
    limit: int = Query(default=50, ge=1, le=200),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    return fleet_service.list_feds_selection_history(db, bus_pk=bus_pk, page=page, limit=limit)


@router.put("/buses/{bus_pk}/feds-selection")
def select_feds_camera(
    bus_pk: int,
    data: FedsCameraSelectRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    bus = fleet_service.select_feds_camera(
        db,
        bus_pk,
        data.camera_id,
        reason=data.reason,
        actor_user_id=current_user.id,
    )
    return {"message": f"FEDS camera updated for bus '{bus['bus_id']}'", "bus": bus}


@router.delete("/buses/{bus_pk}/feds-selection")
def clear_feds_camera(
    bus_pk: int,
    reason: Optional[str] = Query(default=None, max_length=255),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    bus = fleet_service.clear_feds_camera_selection(
        db,
        bus_pk,
        reason=reason,
        actor_user_id=current_user.id,
    )
    return {"message": f"FEDS camera cleared for bus '{bus['bus_id']}'", "bus": bus}


@router.get("/buses/{bus_pk}/e2e-readiness")
def get_bus_e2e_readiness(
    bus_pk: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    """Honest single-bus real-time validation snapshot across tunnel, agent, Jetson, streams, MQTT, and DB."""
    return fleet_service.get_bus_e2e_readiness(db, bus_pk)


@router.get("/buses/{bus_pk}/feds-processing-config")
def get_bus_feds_processing_config(
    bus_pk: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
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
# Inspector Fleet Assignment Overview & Unified Audit Logs
# ---------------------------------------------------------------------------

@router.get("/inspector-assignments")
def list_inspector_assignments(
    search: Optional[str] = Query(default=None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    return fleet_service.get_inspector_assignments_overview(db, search=search)


@router.get("/audit-logs")
def list_audit_logs(
    action: Optional[str] = Query(default=None),
    search: Optional[str] = Query(default=None),
    page: int = Query(default=1, ge=1),
    limit: int = Query(default=50, ge=1, le=200),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin),
):
    return fleet_service.list_super_admin_audit_logs(
        db,
        action_filter=action,
        search=search,
        page=page,
        limit=limit,
    )
