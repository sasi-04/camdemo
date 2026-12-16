
from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.dependencies import get_db, get_current_admin
from app.models.user import User
from app.models.passenger_validation import PassengerValidation


router = APIRouter()


@router.get("/validations")
def get_passenger_validations(
    limit: int = Query(default=50, ge=1, le=200),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    records = (
        db.query(PassengerValidation)
        .order_by(PassengerValidation.received_at.desc())
        .limit(limit)
        .all()
    )

    return [
        {
            "id": record.id,
            "bus_id": record.bus_id,
            "username": record.username,
            "passenger_name": record.passenger_name,
            "status_code": record.status_code,
            "is_valid": record.is_valid,
            "validation_reason": record.validation_reason,
            "raw_payload": record.raw_payload,
            "received_at": record.received_at,
        }
        for record in records
    ]
