"""Pure validation and readiness checks for Phase 2B fleet database foundation."""

from __future__ import annotations

from typing import Any

from sqlalchemy.orm import Session

from app.models.bus import Bus
from app.models.camera import Camera
from app.models.feds_camera_selection import (
    FEDS_ELIGIBLE_LIFECYCLE_STATUSES,
    FedsCameraSelection,
)
from app.models.jetson_device import JetsonDevice
from app.models.route import Route
from app.models.validator_device import ValidatorDevice, normalize_mac_address

__all__ = [
    "normalize_mac_address",
    "is_camera_feds_eligible",
    "check_bus_feds_readiness",
]


def is_camera_feds_eligible(camera: Camera | None) -> bool:
    """
    Return True when a camera may be newly selected for FEDS processing.

    Matches existing Camera.lifecycle_status values (`VERIFIED`, `ACTIVE`, `ASSIGNED`)
    plus `is_active = True`. Does not alter existing status names or transitions.
    """
    if camera is None or not bool(getattr(camera, "is_active", False)):
        return False
    status = str(getattr(camera, "lifecycle_status", "") or "").upper()
    return status in FEDS_ELIGIBLE_LIFECYCLE_STATUSES


def check_bus_feds_readiness(db: Session, bus_pk: int) -> dict[str, Any]:
    """
    Verify all five Phase 2A.1 / 2B readiness conditions before transitioning
    a bus out of `configuring` into `ready` or `active`.
    """
    missing: list[str] = []
    bus = db.query(Bus).filter(Bus.id == bus_pk).first()
    if bus is None:
        return {"ready": False, "missing": ["bus_not_found"]}

    # 1. Valid active Route Master assignment (unified Route ID / Agency ID)
    if bus.current_route_id is None:
        missing.append("active_route_assignment")
    else:
        route = db.query(Route).filter(Route.id == bus.current_route_id).first()
        if route is None or route.status != "active":
            missing.append("active_route_assignment")

    # 2. Exactly one active validator associated with the bus
    active_validators = (
        db.query(ValidatorDevice.id)
        .filter(ValidatorDevice.bus_id == bus.id, ValidatorDevice.is_active.is_(True))
        .all()
    )
    if len(active_validators) != 1:
        missing.append("single_active_validator")

    # 3. Exactly one active Jetson associated with the bus
    active_jetsons = (
        db.query(JetsonDevice.id)
        .filter(JetsonDevice.bus_id == bus.id, JetsonDevice.is_active.is_(True))
        .all()
    )
    if len(active_jetsons) != 1:
        missing.append("single_active_jetson")

    # 4. At least one active camera assigned to the bus
    active_camera_count = (
        db.query(Camera.id)
        .filter(Camera.bus_id == bus.id, Camera.is_active.is_(True))
        .count()
    )
    if active_camera_count < 1:
        missing.append("at_least_one_active_camera")

    # 5. Exactly one valid FEDS-selected camera owned by this bus
    selections = (
        db.query(FedsCameraSelection)
        .filter(FedsCameraSelection.bus_id == bus.id)
        .all()
    )
    if len(selections) != 1:
        missing.append("single_feds_selected_camera")
    else:
        cam = db.query(Camera).filter(Camera.id == selections[0].camera_id).first()
        if cam is None or cam.bus_id != bus.id or not is_camera_feds_eligible(cam):
            missing.append("eligible_feds_selected_camera")

    return {"ready": len(missing) == 0, "missing": missing}
