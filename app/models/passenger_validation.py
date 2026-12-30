
from sqlalchemy import (
    Column,
    Integer,
    String,
    Boolean,
    Text,
    DateTime,
    ForeignKey,
    func,
    Index,
    text,
)

from app.db.database import Base


class PassengerValidation(Base):
    __tablename__ = "passenger_validations"

    id = Column(Integer, primary_key=True, index=True)

    # Unique message identifier for idempotent queue processing (nullable for legacy rows)
    message_id = Column(String(64), nullable=True, unique=True, index=True)

    # Bus identifier, stored as text to preserve values such as 001 (preserved verbatim)
    bus_id = Column(String(20), nullable=False, index=True)

    # Additive nullable FK to permanent buses registry; never required during MQTT ingestion
    bus_ref_id = Column(
        Integer,
        ForeignKey("buses.id", ondelete="SET NULL"),
        nullable=True,
    )

    # Passenger information received through MQTT
    username = Column(String(100), nullable=False, index=True)
    passenger_name = Column(String(150), nullable=False)

    # Original message code: 201 or 301
    status_code = Column(String(3), nullable=False)

    # Final result after processing
    is_valid = Column(Boolean, nullable=False)

    validation_reason = Column(String(255), nullable=False)

    # Preserve the original MQTT message for debugging
    raw_payload = Column(Text, nullable=False)

    received_at = Column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
        index=True,
    )


Index(
    "ix_passenger_validations_bus_received",
    PassengerValidation.bus_id,
    PassengerValidation.received_at,
)
Index(
    "ix_passenger_validations_bus_ref_received",
    PassengerValidation.bus_ref_id,
    PassengerValidation.received_at,
    postgresql_where=text("bus_ref_id IS NOT NULL"),
)

