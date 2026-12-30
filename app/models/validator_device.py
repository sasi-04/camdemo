import re

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.sql import func

from app.db.database import Base

VALIDATOR_STATUSES = ("active", "offline", "maintenance", "decommissioned")
MAC_ADDRESS_REGEX = r"^[0-9a-f]{2}(:[0-9a-f]{2}){5}$"


def normalize_mac_address(raw: str) -> str:
    """Normalize a MAC address to lowercase colon-separated canonical form (xx:xx:xx:xx:xx:xx)."""
    cleaned = re.sub(r"[^0-9a-fA-F]", "", str(raw or "").strip()).lower()
    if len(cleaned) != 12 or not re.fullmatch(r"[0-9a-f]{12}", cleaned):
        raise ValueError("MAC address must contain exactly 12 hexadecimal characters")
    return ":".join(cleaned[i : i + 2] for i in range(0, 12, 2))


class ValidatorDevice(Base):
    """Physical bus validator device registry. Max one active validator per bus."""

    __tablename__ = "validator_devices"
    __table_args__ = (
        UniqueConstraint("id", "bus_id", name="uq_validator_devices_id_bus"),
        CheckConstraint(
            f"mac_address ~ '{MAC_ADDRESS_REGEX}'",
            name="ck_validator_mac_canonical",
        ),
        CheckConstraint(
            "status IN ('active', 'offline', 'maintenance', 'decommissioned')",
            name="ck_validator_status",
        ),
        Index(
            "uq_validator_active_per_bus",
            "bus_id",
            unique=True,
            postgresql_where=text("is_active = TRUE AND bus_id IS NOT NULL"),
        ),
        Index(
            "uq_validator_serial_number",
            "serial_number",
            unique=True,
            postgresql_where=text("serial_number IS NOT NULL"),
        ),
    )

    id = Column(Integer, primary_key=True, index=True)

    mac_address = Column(String(17), unique=True, nullable=False, index=True)

    bus_id = Column(
        Integer,
        ForeignKey("buses.id", ondelete="RESTRICT"),
        nullable=True,
        index=True,
    )

    serial_number = Column(String(100), nullable=True)

    status = Column(
        String(24),
        nullable=False,
        default="active",
        server_default="active",
        index=True,
    )

    is_active = Column(
        Boolean,
        nullable=False,
        default=True,
        server_default="true",
    )

    last_seen_at = Column(DateTime(timezone=True), nullable=True)

    metadata_json = Column(
        JSONB,
        nullable=False,
        default=dict,
        server_default="{}",
    )

    created_at = Column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )

    updated_at = Column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )
