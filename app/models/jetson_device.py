from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.sql import func

from app.db.database import Base

JETSON_CONNECTIVITY_STATUSES = ("online", "offline", "degraded", "unknown")


class JetsonDevice(Base):
    """
    Physical FEDS Jetson edge device registry. Max one active Jetson per bus.

    Portable composite FK `(validator_device_id, bus_id) -> validator_devices(id, bus_id)`
    uses ON DELETE RESTRICT so PostgreSQL 12–18 cannot pair a Jetson with a validator
    belonging to a different bus and never nulls out `jetson_devices.bus_id`.
    """

    __tablename__ = "jetson_devices"
    __table_args__ = (
        ForeignKeyConstraint(
            ["validator_device_id", "bus_id"],
            ["validator_devices.id", "validator_devices.bus_id"],
            name="fk_jetson_validator_same_bus",
            ondelete="RESTRICT",
        ),
        CheckConstraint(
            "btrim(jetson_device_id) <> ''",
            name="ck_jetson_device_id_nonempty",
        ),
        CheckConstraint(
            "connectivity_status IN ('online', 'offline', 'degraded', 'unknown')",
            name="ck_jetson_connectivity_status",
        ),
        Index(
            "uq_jetson_active_per_bus",
            "bus_id",
            unique=True,
            postgresql_where=text("is_active = TRUE AND bus_id IS NOT NULL"),
        ),
        Index("ix_jetson_connectivity_heartbeat", "connectivity_status", "last_heartbeat_at"),
    )

    id = Column(Integer, primary_key=True, index=True)

    jetson_device_id = Column(String(128), unique=True, nullable=False, index=True)

    bus_id = Column(
        Integer,
        ForeignKey("buses.id", ondelete="RESTRICT"),
        nullable=True,
        index=True,
    )

    validator_device_id = Column(Integer, nullable=True, index=True)

    connectivity_status = Column(
        String(24),
        nullable=False,
        default="unknown",
        server_default="unknown",
        index=True,
    )

    is_active = Column(
        Boolean,
        nullable=False,
        default=True,
        server_default="true",
    )

    last_heartbeat_at = Column(DateTime(timezone=True), nullable=True)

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
