
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.dependencies import get_db, get_current_super_admin
from app.models.user import User
from app.models.camera_parameter import CameraParameter
from app.models.parameter_access_policy import ParameterAccessPolicy
from app.schemas.super_admin import (
    AdminEditPolicySync,
    BulkParameterPolicyUpdate,
    ParameterPolicyUpdate,
)

router = APIRouter()


@router.get("/policies")
def list_policies(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin)
):
    policies = (
        db.query(ParameterAccessPolicy)
        .order_by(ParameterAccessPolicy.parameter_id.asc(), ParameterAccessPolicy.role.asc())
        .all()
    )

    return {
        "total": len(policies),
        "policies": [
            {
                "id": p.id,
                "parameter_id": p.parameter_id,
                "role": p.role,
                "can_view": p.can_view,
                "can_edit": p.can_edit
            }
            for p in policies
        ]
    }


@router.put("/policies")
def bulk_update_policies(
    data: BulkParameterPolicyUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin)
):
    parameter_ids = sorted(set(data.parameter_ids))
    if any(pid <= 0 for pid in parameter_ids):
        raise HTTPException(422, "Parameter IDs must be positive integers")

    parameters = db.query(CameraParameter).filter(
        CameraParameter.id.in_(parameter_ids)
    ).all()

    if len(parameters) != len(parameter_ids):
        raise HTTPException(404, "One or more parameters not found")

    existing_policies = db.query(ParameterAccessPolicy).filter(
        ParameterAccessPolicy.parameter_id.in_(parameter_ids),
        ParameterAccessPolicy.role == "admin",
    ).all()
    by_param_id = {policy.parameter_id: policy for policy in existing_policies}

    # Admin can always view parameters; policy controls edit access.
    for parameter_id in parameter_ids:
        policy = by_param_id.get(parameter_id)
        if policy:
            policy.can_view = True
            policy.can_edit = data.can_edit
            policy.updated_by = current_user.id
        else:
            db.add(
                ParameterAccessPolicy(
                    parameter_id=parameter_id,
                    role="admin",
                    can_view=True,
                    can_edit=data.can_edit,
                    updated_by=current_user.id,
                )
            )

    try:
        db.commit()
    except Exception:
        db.rollback()
        raise HTTPException(500, "Unable to save access policies")

    from app.services import event_bus

    event_bus.publish_event(
        "policy.updated",
        {"parameter_ids": parameter_ids, "role": "admin", "can_edit": data.can_edit},
        roles=["super_admin", "admin"],
    )
    return {
        "message": f"Admin edit policy updated for {len(parameter_ids)} parameter(s)",
        "updated_count": len(parameter_ids),
        "parameter_ids": parameter_ids,
        "role": "admin",
        "can_view": True,
        "can_edit": data.can_edit,
    }


@router.put("/policies/admin-sync")
def sync_admin_edit_policies(
    data: AdminEditPolicySync,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin)
):
    """Set Admin edit permission to True for selected parameters and False for all others."""
    editable_ids = sorted(set(data.editable_parameter_ids))
    if any(pid <= 0 for pid in editable_ids):
        raise HTTPException(422, "Parameter IDs must be positive integers")

    all_parameters = db.query(CameraParameter.id).all()
    all_param_ids = [row.id for row in all_parameters]
    if not set(editable_ids).issubset(set(all_param_ids)):
        raise HTTPException(404, "One or more parameters not found")

    editable_set = set(editable_ids)
    existing_policies = db.query(ParameterAccessPolicy).filter(
        ParameterAccessPolicy.role == "admin"
    ).all()
    by_param_id = {policy.parameter_id: policy for policy in existing_policies}

    for parameter_id in all_param_ids:
        can_edit = parameter_id in editable_set
        policy = by_param_id.get(parameter_id)
        if policy:
            policy.can_view = True
            policy.can_edit = can_edit
            policy.updated_by = current_user.id
        else:
            db.add(
                ParameterAccessPolicy(
                    parameter_id=parameter_id,
                    role="admin",
                    can_view=True,
                    can_edit=can_edit,
                    updated_by=current_user.id,
                )
            )

    try:
        db.commit()
    except Exception:
        db.rollback()
        raise HTTPException(500, "Unable to save Admin role policies")

    from app.services import event_bus

    event_bus.publish_event(
        "policy.updated",
        {"editable_parameter_ids": editable_ids, "total_editable": len(editable_ids)},
        roles=["super_admin", "admin"],
    )
    return {
        "message": f"Admin role policies updated: {len(editable_ids)} parameter(s) editable, {len(all_param_ids) - len(editable_ids)} view-only",
        "editable_parameter_ids": editable_ids,
        "total_editable": len(editable_ids),
        "total_parameters": len(all_param_ids),
    }


@router.put("/policies/{parameter_id}")
def update_policy(
    parameter_id: int,
    data: ParameterPolicyUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin)
):
    parameter = db.query(CameraParameter).filter(
        CameraParameter.id == parameter_id
    ).first()

    if not parameter:
        raise HTTPException(404, "Parameter not found")

    # Admin always has view access; only edit permission is toggled.
    effective_can_view = True if data.role == "admin" else data.can_view

    if data.can_edit and not effective_can_view:
        raise HTTPException(
            422,
            "A role cannot edit a parameter without view permission"
        )

    policy = db.query(ParameterAccessPolicy).filter(
        ParameterAccessPolicy.parameter_id == parameter_id,
        ParameterAccessPolicy.role == data.role
    ).first()

    if policy:
        policy.can_view = effective_can_view
        policy.can_edit = data.can_edit
        policy.updated_by = current_user.id
    else:
        policy = ParameterAccessPolicy(
            parameter_id=parameter_id,
            role=data.role,
            can_view=effective_can_view,
            can_edit=data.can_edit,
            updated_by=current_user.id
        )
        db.add(policy)

    try:
        db.commit()
        db.refresh(policy)
    except Exception:
        db.rollback()
        raise HTTPException(500, "Unable to save access policy")

    return {
        "message": "Access policy saved",
        "parameter_id": policy.parameter_id,
        "role": policy.role,
        "can_view": policy.can_view,
        "can_edit": policy.can_edit
    }
