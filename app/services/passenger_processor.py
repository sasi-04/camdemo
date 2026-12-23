import logging
from dataclasses import dataclass
from typing import Optional

from sqlalchemy.exc import DisconnectionError, IntegrityError, InterfaceError, OperationalError
from sqlalchemy.orm import Session

from app.db.database import SessionLocal
from app.models.passenger_validation import PassengerValidation
from app.models.user import User
from app.services import redis_queue

logger = logging.getLogger(__name__)

MAX_RAW_PAYLOAD_LENGTH = 4096
MAX_BUS_ID_LENGTH = 20
MAX_PASSENGER_NAME_LENGTH = 150
MAX_USERNAME_LENGTH = 100

ACCEPTED_VALIDATION_NUMBER = "201001"
REJECTED_VALIDATION_PREFIX = "301"


class TemporaryProcessingError(Exception):
    """Raised when a transient infrastructure/database error occurs and retry is safe."""


@dataclass
class ProcessingResult:
    outcome: str  # "stored", "duplicate_skipped", "rejected", "invalid_format"
    reason: str
    record_id: Optional[int] = None
    message_id: Optional[str] = None
    ticket_count: int = 1
    record: Optional[dict] = None


def _is_transient_db_error(exc: Exception) -> bool:
    return isinstance(exc, (OperationalError, DisconnectionError, InterfaceError, TimeoutError))


def _record_rejection_metric() -> None:
    redis_queue.increment_metric("validation_rejections", 1)


def _persist_validation_record(
    db: Session,
    *,
    message_id: Optional[str],
    bus_id: str,
    username: str,
    passenger_name: str,
    status_code: str,
    is_valid: bool,
    validation_reason: str,
    raw_payload: str,
    ticket_count: int = 1,
) -> ProcessingResult:
    msg_ref = message_id or "direct"
    record = PassengerValidation(
        message_id=message_id,
        bus_id=bus_id,
        username=username,
        passenger_name=passenger_name,
        status_code=status_code,
        is_valid=is_valid,
        validation_reason=validation_reason,
        raw_payload=raw_payload,
    )

    try:
        db.add(record)
        db.commit()
        db.refresh(record)
    except IntegrityError as exc:
        db.rollback()
        if message_id:
            existing = (
                db.query(PassengerValidation.id)
                .filter(PassengerValidation.message_id == message_id)
                .first()
            )
            if existing is not None:
                logger.info(
                    "DUPLICATE MESSAGE CAUGHT BY DB CONSTRAINT | message_id=%s | existing_record_id=%s",
                    message_id,
                    existing[0],
                )
                redis_queue.increment_metric("duplicates_skipped", 1)
                return ProcessingResult(
                    outcome="duplicate_skipped",
                    reason="Duplicate message prevented by unique constraint",
                    record_id=int(existing[0]),
                    message_id=message_id,
                )
        raise TemporaryProcessingError(f"Database integrity error: {exc}") from exc
    except Exception as exc:
        db.rollback()
        if _is_transient_db_error(exc):
            raise TemporaryProcessingError(f"Database commit failed: {exc}") from exc
        raise

    redis_queue.increment_metric("db_inserts", 1)
    serialized_record = {
        "id": record.id,
        "message_id": record.message_id,
        "bus_id": record.bus_id,
        "username": record.username,
        "passenger_name": record.passenger_name,
        "status_code": record.status_code,
        "is_valid": bool(record.is_valid),
        "validation_reason": record.validation_reason,
        "raw_payload": record.raw_payload,
        "ticket_count": ticket_count,
        "ticket_type": "group" if ticket_count > 1 else "single",
        "received_at": record.received_at.isoformat() if record.received_at else None,
    }
    if is_valid:
        logger.info(
            "DATABASE INSERT SUCCESSFUL | message_id=%s | bus_id=%s | username=%s | count=%s | record_id=%s | is_valid=True",
            msg_ref,
            bus_id,
            username,
            ticket_count,
            record.id,
        )
        return ProcessingResult(
            outcome="stored",
            reason=validation_reason,
            record_id=record.id,
            message_id=message_id,
            ticket_count=ticket_count,
            record=serialized_record,
        )

    _record_rejection_metric()
    logger.warning(
        "DATABASE INSERT SUCCESSFUL (INVALID) | message_id=%s | bus_id=%s | username=%s | status=%s | count=%s | record_id=%s | is_valid=False | reason=%s",
        msg_ref,
        bus_id,
        username,
        status_code,
        ticket_count,
        record.id,
        validation_reason,
    )
    return ProcessingResult(
        outcome="rejected",
        reason=validation_reason,
        record_id=record.id,
        message_id=message_id,
        ticket_count=ticket_count,
        record=serialized_record,
    )


def process_queued_passenger_message(
    db: Session,
    *,
    raw_payload: str,
    message_id: Optional[str] = None,
    payload_encoding: str = "utf-8",
    topic: str = "",
) -> ProcessingResult:
    """
    Validate and store a single queued passenger ticket message inside the given SQLAlchemy session.

    Production validation rules (in strict order):
    - Expected ticket format: VALIDATION_NUMBER#NAME#COUNT#USERNAME
      Examples: 201001#N.SASIDHARAN#1#TEST001 (single), 201001#sasi#2#TEST001 (group)
      Also accepts 3-field format VALIDATION_NUMBER#NAME#USERNAME (defaults count to 1)
      so tickets such as 301001#N.SASIDHARAN#TEST001 are parsed and rejected on
      validation number immediately.
    1. Parse ticket fields.
    2. Check the validation number FIRST:
       - Reject immediately if it starts with "301" (e.g. "301001") or is not exactly "201001".
       - Do not validate name, count, or username for rejected validation numbers.
    3. Ignore name matching completely (name is informational only and may be any value).
    4. Parse ticket count (supports both single ticket = 1 and group ticket >= 2).
    5. Validate username against existing active User records.
       Never use the name field as an alternative username.
    - Malformed, empty, non-UTF-8, and oversized payloads return outcome="invalid_format"
      without database insertion.

    Idempotency:
    - If message_id is provided and was already committed, returns "duplicate_skipped"
      without inserting a second record.
    """
    msg_ref = message_id or "direct"
    logger.info(
        "MESSAGE VALIDATION STARTED | message_id=%s | topic=%s",
        msg_ref,
        topic or "unknown",
    )

    if payload_encoding != "utf-8":
        logger.warning(
            "INVALID MESSAGE - Non-UTF-8 payload rejected | message_id=%s | encoding=%s",
            msg_ref,
            payload_encoding,
        )
        _record_rejection_metric()
        return ProcessingResult(
            outcome="invalid_format",
            reason="Payload is not valid UTF-8",
            message_id=message_id,
        )

    if raw_payload is None or not raw_payload.strip():
        logger.warning("INVALID MESSAGE - Empty payload | message_id=%s", msg_ref)
        _record_rejection_metric()
        return ProcessingResult(
            outcome="invalid_format",
            reason="Empty payload",
            message_id=message_id,
        )

    if len(raw_payload) > MAX_RAW_PAYLOAD_LENGTH:
        logger.warning(
            "INVALID MESSAGE - Payload exceeds max length (%s) | message_id=%s",
            MAX_RAW_PAYLOAD_LENGTH,
            msg_ref,
        )
        _record_rejection_metric()
        return ProcessingResult(
            outcome="invalid_format",
            reason="Payload exceeds maximum allowed length",
            message_id=message_id,
        )

    # Idempotency check before processing
    if message_id:
        try:
            existing = (
                db.query(PassengerValidation.id)
                .filter(PassengerValidation.message_id == message_id)
                .first()
            )
            if existing is not None:
                logger.info(
                    "DUPLICATE MESSAGE SKIPPED | message_id=%s | existing_record_id=%s",
                    message_id,
                    existing[0],
                )
                redis_queue.increment_metric("duplicates_skipped", 1)
                return ProcessingResult(
                    outcome="duplicate_skipped",
                    reason="Message already processed",
                    record_id=int(existing[0]),
                    message_id=message_id,
                )
        except Exception as exc:
            db.rollback()
            if _is_transient_db_error(exc):
                raise TemporaryProcessingError(f"Database error during idempotency check: {exc}") from exc
            raise

    parts = raw_payload.strip().split("#")
    if len(parts) not in (3, 4):
        logger.warning("INVALID MESSAGE - Incorrect format | message_id=%s", msg_ref)
        _record_rejection_metric()
        return ProcessingResult(
            outcome="invalid_format",
            reason="Incorrect format; expected VALIDATION_NUMBER#NAME#COUNT#USERNAME",
            message_id=message_id,
        )

    validation_number = parts[0].strip()
    passenger_name = parts[1].strip()
    if len(parts) == 4:
        count_raw = parts[2].strip()
        username = parts[3].strip()
    else:
        count_raw = "1"
        username = parts[2].strip()

    if len(validation_number) != 6:
        logger.warning("INVALID MESSAGE - Incorrect header | message_id=%s", msg_ref)
        _record_rejection_metric()
        return ProcessingResult(
            outcome="invalid_format",
            reason="Incorrect header length",
            message_id=message_id,
        )

    status_code = validation_number[:3]
    bus_id = validation_number[3:]

    # Step 3 & 4: Check validation number FIRST before any other field checks.
    # Reject immediately if it starts with "301" or is not exactly "201001".
    if validation_number.startswith(REJECTED_VALIDATION_PREFIX):
        return _persist_validation_record(
            db,
            message_id=message_id,
            bus_id=bus_id[:MAX_BUS_ID_LENGTH] or "000",
            username=username[:MAX_USERNAME_LENGTH],
            passenger_name=passenger_name[:MAX_PASSENGER_NAME_LENGTH],
            status_code=status_code,
            is_valid=False,
            validation_reason=f"Validation number {validation_number} starts with {REJECTED_VALIDATION_PREFIX} and is rejected",
            raw_payload=raw_payload,
            ticket_count=1,
        )

    if validation_number != ACCEPTED_VALIDATION_NUMBER:
        return _persist_validation_record(
            db,
            message_id=message_id,
            bus_id=bus_id[:MAX_BUS_ID_LENGTH] or "000",
            username=username[:MAX_USERNAME_LENGTH],
            passenger_name=passenger_name[:MAX_PASSENGER_NAME_LENGTH],
            status_code=status_code,
            is_valid=False,
            validation_reason=f"Status code {status_code} (validation number {validation_number}) is not eligible for validation",
            raw_payload=raw_payload,
            ticket_count=1,
        )

    # Step 5: Name field is informational only — never compare against registered full_name.
    if not passenger_name or not username or not bus_id:
        logger.warning("INVALID MESSAGE - Missing passenger details | message_id=%s", msg_ref)
        _record_rejection_metric()
        return ProcessingResult(
            outcome="invalid_format",
            reason="Missing bus_id, passenger name, or username",
            message_id=message_id,
        )

    # Parse ticket count (single ticket = 1, group ticket >= 2).
    try:
        ticket_count = int(count_raw)
    except ValueError:
        logger.warning("INVALID MESSAGE - Invalid ticket count | message_id=%s | count=%s", msg_ref, count_raw)
        _record_rejection_metric()
        return ProcessingResult(
            outcome="invalid_format",
            reason="Invalid ticket count; expected a positive integer",
            message_id=message_id,
        )

    if ticket_count < 1:
        logger.warning("INVALID MESSAGE - Ticket count must be >= 1 | message_id=%s | count=%s", msg_ref, ticket_count)
        _record_rejection_metric()
        return ProcessingResult(
            outcome="invalid_format",
            reason="Invalid ticket count; expected a positive integer",
            message_id=message_id,
        )

    if (
        len(bus_id) > MAX_BUS_ID_LENGTH
        or len(passenger_name) > MAX_PASSENGER_NAME_LENGTH
        or len(username) > MAX_USERNAME_LENGTH
    ):
        logger.warning("INVALID MESSAGE - Field length limit exceeded | message_id=%s", msg_ref)
        _record_rejection_metric()
        return ProcessingResult(
            outcome="invalid_format",
            reason="One or more fields exceed column length limits",
            message_id=message_id,
        )

    # Step 6: Validate username ONLY against existing user/account records.
    try:
        user = db.query(User).filter(User.username == username).first()
    except Exception as exc:
        db.rollback()
        if _is_transient_db_error(exc):
            raise TemporaryProcessingError(f"Database error querying user: {exc}") from exc
        raise

    if user is None:
        return _persist_validation_record(
            db,
            message_id=message_id,
            bus_id=bus_id,
            username=username,
            passenger_name=passenger_name,
            status_code=status_code,
            is_valid=False,
            validation_reason="Username not found",
            raw_payload=raw_payload,
            ticket_count=ticket_count,
        )

    if getattr(user, "is_active", True) is False:
        return _persist_validation_record(
            db,
            message_id=message_id,
            bus_id=bus_id,
            username=username,
            passenger_name=passenger_name,
            status_code=status_code,
            is_valid=False,
            validation_reason="User account is inactive",
            raw_payload=raw_payload,
            ticket_count=ticket_count,
        )

    # Step 7 & 8: Return appropriate response for single or group ticket.
    validation_reason = (
        f"Group ticket verified successfully (count={ticket_count})"
        if ticket_count > 1
        else "Ticket verified successfully"
    )
    return _persist_validation_record(
        db,
        message_id=message_id,
        bus_id=bus_id,
        username=username,
        passenger_name=passenger_name,
        status_code=status_code,
        is_valid=True,
        validation_reason=validation_reason,
        raw_payload=raw_payload,
        ticket_count=ticket_count,
    )


def process_passenger_message(
    payload: str,
    message_id: Optional[str] = None,
) -> Optional[ProcessingResult]:
    """Convenience wrapper that opens and closes its own DB session for direct calls/tests."""
    db = SessionLocal()
    try:
        return process_queued_passenger_message(
            db,
            raw_payload=payload,
            message_id=message_id,
        )
    except TemporaryProcessingError:
        logger.exception("Temporary database failure during direct passenger processing")
        return None
    except Exception:
        db.rollback()
        logger.exception("Passenger validation processing failed")
        return None
    finally:
        db.close()
