from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.sql import func

from app.db.database import Base

BUS_STATUSES = ("configuring", "ready", "active", "maintenance", "inactive", "retired")
OPERATIONAL_BUS_STATUSES = ("ready", "active")


class Bus(Base):
    """Permanent fleet bus record. `bus_id` remains unchanged when routes change."""

    __tablename__ = "buses"
    __table_args__ = (
        CheckConstraint("btrim(bus_id) <> ''", name="ck_buses_bus_id_nonempty"),
        CheckConstraint(
            "status IN ('configuring', 'ready', 'active', 'maintenance', 'inactive', 'retired')",
            name="ck_buses_status",
        ),
        Index(
            "uq_buses_registration_number",
            "registration_number",
            unique=True,
            postgresql_where=text("registration_number IS NOT NULL"),
        ),
        Index("ix_buses_route_status", "current_route_id", "status"),
    )

    id = Column(Integer, primary_key=True, index=True)

    # Permanent unique client Bus ID (stored as text to preserve leading zeroes such as '001')
    bus_id = Column(String(32), unique=True, nullable=False, index=True)

    # Current Route Master link (nullable while in depot/unassigned)
    current_route_id = Column(
        Integer,
        ForeignKey("routes.id", ondelete="RESTRICT"),
        nullable=True,
        index=True,
    )

    registration_number = Column(String(64), nullable=True)

    fleet_metadata = Column(
        JSONB,
        nullable=False,
        default=dict,
        server_default="{}",
    )

    status = Column(
        String(24),
        nullable=False,
        default="configuring",
        server_default="configuring",
        index=True,
    )

    created_by = Column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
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


class BusRouteAssignment(Base):
    """Append-only history of bus-to-route assignments preserving Route/Agency ID snapshots."""

    __tablename__ = "bus_route_assignments"
    __table_args__ = (
        CheckConstraint(
            "effective_to IS NULL OR effective_to >= effective_from",
            name="ck_bus_route_assignments_dates",
        ),
        Index(
            "uq_bus_route_open_per_bus",
            "bus_id",
            unique=True,
            postgresql_where=text("effective_to IS NULL"),
        ),
        Index("ix_bus_route_assignments_bus_effective", "bus_id", "effective_from"),
    )

    id = Column(BigInteger().with_variant(Integer, "sqlite"), primary_key=True, index=True)

    bus_id = Column(
        Integer,
        ForeignKey("buses.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )

    route_id = Column(
        Integer,
        ForeignKey("routes.id", ondelete="RESTRICT"),
        nullable=True,
        index=True,
    )

    previous_route_id = Column(
        Integer,
        ForeignKey("routes.id", ondelete="SET NULL"),
        nullable=True,
    )

    # Immutable snapshot of client unified Route ID / Agency ID text
    route_id_snapshot = Column(String(64), nullable=True)

    assigned_by = Column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )

    reason = Column(String(255), nullable=True)

    effective_from = Column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )

    effective_to = Column(DateTime(timezone=True), nullable=True)
