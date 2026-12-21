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


class TemporaryProcessingError(Exception):
    """Raised when a transient infrastructure/database error occurs and retry is safe."""


@dataclass
class ProcessingResult:
    outcome: str  # "stored", "duplicate_skipped", "rejected", "invalid_format"
    reason: str
    record_id: Optional[int] = None
    message_id: Optional[str] = None


def _is_transient_db_error(exc: Exception) -> bool:
    return isinstance(exc, (OperationalError, DisconnectionError, InterfaceError, TimeoutError))


def _record_rejection_metric() -> None:
    redis_queue.increment_metric("validation_rejections", 1)


def process_queued_passenger_message(
    db: Session,
    *,
    raw_payload: str,
    message_id: Optional[str] = None,
    payload_encoding: str = "utf-8",
    topic: str = "",
) -> ProcessingResult:
    """
    Validate and store a single queued passenger message inside the given SQLAlchemy session.

    Business rules preserved:
    - Expected format: <3-char status><3-char bus_id>#<passenger_name>#<username>
      Example: 201001#Arun Kumar#user01
    - Only status_code == "201" is eligible for database validation.
    - Username must exist in users table.
    - Passenger name must match users.full_name (case-insensitive).
    - Only valid passengers are stored in passenger_validations.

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
    if len(parts) != 3:
        logger.warning("INVALID MESSAGE - Incorrect format | message_id=%s", msg_ref)
        _record_rejection_metric()
        return ProcessingResult(
            outcome="invalid_format",
            reason="Incorrect format; expected 3 '#'-delimited fields",
            message_id=message_id,
        )

    header = parts[0].strip()
    passenger_name = parts[1].strip()
    username = parts[2].strip()

    if len(header) != 6:
        logger.warning("INVALID MESSAGE - Incorrect header | message_id=%s", msg_ref)
        _record_rejection_metric()
        return ProcessingResult(
            outcome="invalid_format",
            reason="Incorrect header length",
            message_id=message_id,
        )

    status_code = header[:3]
    bus_id = header[3:]

    if not passenger_name or not username or not bus_id:
        logger.warning("INVALID MESSAGE - Missing passenger details | message_id=%s", msg_ref)
        _record_rejection_metric()
        return ProcessingResult(
            outcome="invalid_format",
            reason="Missing bus_id, passenger name, or username",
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

    # Only status 201 is eligible for database validation.
    if status_code != "201":
        logger.warning(
            "PASSENGER REJECTED - Bus: %s, Username: %s, Status: %s | message_id=%s",
            bus_id,
            username,
            status_code,
            msg_ref,
        )
        _record_rejection_metric()
        return ProcessingResult(
            outcome="rejected",
            reason=f"Status code {status_code} is not eligible for validation",
            message_id=message_id,
        )

    try:
        user = db.query(User).filter(User.username == username).first()
    except Exception as exc:
        db.rollback()
        if _is_transient_db_error(exc):
            raise TemporaryProcessingError(f"Database error querying user: {exc}") from exc
        raise

    if user is None:
        logger.warning(
            "PASSENGER REJECTED - Username not found: %s | message_id=%s",
            username,
            msg_ref,
        )
        _record_rejection_metric()
        return ProcessingResult(
            outcome="rejected",
            reason="Username not found",
            message_id=message_id,
        )

    database_name = (user.full_name or "").strip()
    if database_name.casefold() != passenger_name.casefold():
        logger.warning(
            "PASSENGER REJECTED - Name mismatch for username: %s | message_id=%s",
            username,
            msg_ref,
        )
        _record_rejection_metric()
        return ProcessingResult(
            outcome="rejected",
            reason="Passenger name mismatch",
            message_id=message_id,
        )

    record = PassengerValidation(
        message_id=message_id,
        bus_id=bus_id,
        username=username,
        passenger_name=passenger_name,
        status_code=status_code,
        is_valid=True,
        validation_reason="Passenger verified successfully",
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
    logger.info(
        "DATABASE INSERT SUCCESSFUL | message_id=%s | bus_id=%s | username=%s | record_id=%s",
        msg_ref,
        bus_id,
        username,
        record.id,
    )
    return ProcessingResult(
        outcome="stored",
        reason="Passenger verified successfully",
        record_id=record.id,
        message_id=message_id,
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
