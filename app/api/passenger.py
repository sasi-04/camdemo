from datetime import datetime
from typing import Literal, Optional

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.dependencies import get_db, get_current_admin
from app.models.user import User
from app.models.passenger_validation import PassengerValidation

router = APIRouter()


def _serialize_validation(record: PassengerValidation) -> dict:
    return {
        "id": record.id,
        "message_id": record.message_id,
        "bus_id": record.bus_id,
        "username": record.username,
        "passenger_name": record.passenger_name,
        "status_code": record.status_code,
        "is_valid": record.is_valid,
        "validation_reason": record.validation_reason,
        "raw_payload": record.raw_payload,
        "received_at": record.received_at,
    }


def _apply_validation_filters(
    query,
    *,
    search: Optional[str] = None,
    bus_id: Optional[str] = None,
    is_valid: Optional[bool] = None,
    date_from: Optional[datetime] = None,
    date_to: Optional[datetime] = None,
):
    if search:
        term = f"%{search.strip().lower()}%"
        query = query.filter(
            func.lower(PassengerValidation.username).like(term)
            | func.lower(PassengerValidation.passenger_name).like(term)
            | func.lower(PassengerValidation.bus_id).like(term)
            | func.lower(func.coalesce(PassengerValidation.message_id, "")).like(term)
        )
    if bus_id:
        query = query.filter(PassengerValidation.bus_id == bus_id.strip())
    if is_valid is not None:
        query = query.filter(PassengerValidation.is_valid == is_valid)
    if date_from is not None:
        query = query.filter(PassengerValidation.received_at >= date_from)
    if date_to is not None:
        query = query.filter(PassengerValidation.received_at <= date_to)
    return query


@router.get("/validations")
def get_passenger_validations(
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    search: Optional[str] = Query(default=None),
    bus_id: Optional[str] = Query(default=None),
    is_valid: Optional[bool] = Query(default=None),
    date_from: Optional[datetime] = Query(default=None),
    date_to: Optional[datetime] = Query(default=None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    query = _apply_validation_filters(
        db.query(PassengerValidation),
        search=search,
        bus_id=bus_id,
        is_valid=is_valid,
        date_from=date_from,
        date_to=date_to,
    )
    records = (
        query.order_by(PassengerValidation.received_at.desc())
        .offset(offset)
        .limit(limit)
        .all()
    )
    return [_serialize_validation(record) for record in records]


@router.get("/validations/paged")
def get_passenger_validations_paged(
    page: int = Query(default=1, ge=1),
    limit: int = Query(default=25, ge=1, le=200),
    search: Optional[str] = Query(default=None),
    bus_id: Optional[str] = Query(default=None),
    is_valid: Optional[bool] = Query(default=None),
    date_from: Optional[datetime] = Query(default=None),
    date_to: Optional[datetime] = Query(default=None),
    sort_by: Literal["received_at", "id", "bus_id", "username", "passenger_name"] = Query(default="received_at"),
    sort_dir: Literal["asc", "desc"] = Query(default="desc"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    """Server-side paginated and filtered passenger validations for Explorer & Reports."""
    query = _apply_validation_filters(
        db.query(PassengerValidation),
        search=search,
        bus_id=bus_id,
        is_valid=is_valid,
        date_from=date_from,
        date_to=date_to,
    )
    sort_columns = {
        "received_at": PassengerValidation.received_at,
        "id": PassengerValidation.id,
        "bus_id": PassengerValidation.bus_id,
        "username": PassengerValidation.username,
        "passenger_name": PassengerValidation.passenger_name,
    }
    order_col = sort_columns[sort_by]
    order_expr = order_col.asc() if sort_dir == "asc" else order_col.desc()
    total = query.count()
    records = (
        query.order_by(order_expr)
        .offset((page - 1) * limit)
        .limit(limit)
        .all()
    )
    return {
        "total": total,
        "page": page,
        "limit": limit,
        "items": [_serialize_validation(record) for record in records],
    }
