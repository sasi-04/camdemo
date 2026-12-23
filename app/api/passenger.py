from datetime import datetime, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.dependencies import get_db, get_current_admin
from app.models.user import User
from app.models.passenger_validation import PassengerValidation
from app.services.time_filter import TimeRangeValue, resolve_time_range

router = APIRouter()


def _extract_ticket_count(raw_payload: Optional[str]) -> int:
    """
    Extract ticket count from 4-part payload 'VALIDATION_NUMBER#NAME#COUNT#USERNAME'.
    Defaults to 1 for 3-part legacy payloads or unparseable counts.
    """
    if not raw_payload:
        return 1
    parts = raw_payload.strip().split("#")
    if len(parts) == 4:
        try:
            count = int(parts[2].strip())
            if count >= 1:
                return count
        except ValueError:
            pass
    return 1


def _serialize_validation(record: PassengerValidation) -> dict:
    ticket_count = _extract_ticket_count(record.raw_payload)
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
        "ticket_count": ticket_count,
        "ticket_type": "group" if ticket_count > 1 else "single",
        "received_at": record.received_at,
    }


def _to_utc(dt: Optional[datetime]) -> Optional[datetime]:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _apply_validation_filters(
    query,
    *,
    search: Optional[str] = None,
    bus_id: Optional[str] = None,
    is_valid: Optional[bool] = None,
    time_range: Optional[str] = None,
    date_from: Optional[datetime] = None,
    date_to: Optional[datetime] = None,
):
    if search:
        if "\x00" in search:
            raise HTTPException(
                status_code=422,
                detail="Search filter must not contain null bytes",
            )
        term = f"%{search.strip().lower()}%"
        query = query.filter(
            func.lower(PassengerValidation.username).like(term)
            | func.lower(PassengerValidation.passenger_name).like(term)
            | func.lower(PassengerValidation.bus_id).like(term)
            | func.lower(func.coalesce(PassengerValidation.message_id, "")).like(term)
        )
    if bus_id:
        if "\x00" in bus_id:
            raise HTTPException(
                status_code=422,
                detail="bus_id filter must not contain null bytes",
            )
        query = query.filter(PassengerValidation.bus_id == bus_id.strip())
    if is_valid is not None:
        query = query.filter(PassengerValidation.is_valid == is_valid)

    range_cutoff = resolve_time_range(time_range)
    effective_from = _to_utc(date_from)
    if range_cutoff is not None:
        effective_from = max(effective_from, range_cutoff) if effective_from is not None else range_cutoff

    if effective_from is not None:
        query = query.filter(PassengerValidation.received_at >= effective_from)
    effective_to = _to_utc(date_to)
    if effective_to is not None:
        query = query.filter(PassengerValidation.received_at <= effective_to)
    return query


@router.get("/validations")
def get_passenger_validations(
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    search: Optional[str] = Query(default=None),
    bus_id: Optional[str] = Query(default=None),
    is_valid: Optional[bool] = Query(default=None),
    time_range: Optional[TimeRangeValue] = Query(default=None),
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
        time_range=time_range,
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
    ticket_type: Literal["all", "single", "group"] = Query(default="all"),
    time_range: Optional[TimeRangeValue] = Query(default=None),
    date_from: Optional[datetime] = Query(default=None),
    date_to: Optional[datetime] = Query(default=None),
    sort_by: Literal["received_at", "id", "bus_id", "username", "passenger_name"] = Query(default="received_at"),
    sort_dir: Literal["asc", "desc"] = Query(default="desc"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    """Server-side paginated and filtered passenger validations for Explorer, Reports, and History."""
    base_query = _apply_validation_filters(
        db.query(PassengerValidation),
        search=search,
        bus_id=bus_id,
        is_valid=is_valid,
        time_range=time_range,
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

    # Compute summary statistics scoped to the exact same filtered time range/search/bus criteria.
    # For single/group ticket breakdown, inspect lightweight (is_valid, raw_payload) tuples.
    summary_rows = base_query.with_entities(
        PassengerValidation.is_valid,
        PassengerValidation.raw_payload,
    ).all()

    valid_count = 0
    invalid_count = 0
    single_count = 0
    group_count = 0
    for row_valid, row_payload in summary_rows:
        if row_valid:
            valid_count += 1
        else:
            invalid_count += 1
        if _extract_ticket_count(row_payload) > 1:
            group_count += 1
        else:
            single_count += 1

    summary = {
        "total": valid_count + invalid_count,
        "valid_count": valid_count,
        "invalid_count": invalid_count,
        "single_count": single_count,
        "group_count": group_count,
    }

    if ticket_type == "all":
        total = summary["total"]
        records = (
            base_query.order_by(order_expr)
            .offset((page - 1) * limit)
            .limit(limit)
            .all()
        )
        items = [_serialize_validation(record) for record in records]
    else:
        # Filter by single/group ticket type derived from payload count field.
        all_ordered = base_query.order_by(order_expr).all()
        matched = []
        for record in all_ordered:
            count = _extract_ticket_count(record.raw_payload)
            is_group = count > 1
            if (ticket_type == "group" and is_group) or (ticket_type == "single" and not is_group):
                matched.append(record)
        total = len(matched)
        start = (page - 1) * limit
        items = [_serialize_validation(record) for record in matched[start : start + limit]]

    return {
        "total": total,
        "page": page,
        "limit": limit,
        "time_range": time_range or "all",
        "ticket_type": ticket_type,
        "summary": summary,
        "items": items,
    }
