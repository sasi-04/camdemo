from sqlalchemy import (
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    Integer,
    String,
    UniqueConstraint,
)
from sqlalchemy.sql import func

from app.db.database import Base


class InspectorRouteAssignment(Base):
    """Scopes a Bus Inspector ('user') to predefined unified Route ID / Agency ID records."""

    __tablename__ = "inspector_route_assignments"
    __table_args__ = (
        UniqueConstraint("user_id", "route_id", name="uq_inspector_route_assignment"),
        CheckConstraint("status IN ('allocated', 'blocked')", name="ck_inspector_route_status"),
    )

    id = Column(Integer, primary_key=True, index=True)

    user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )

    route_id = Column(
        Integer,
        ForeignKey("routes.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )

    status = Column(
        String(20),
        nullable=False,
        default="allocated",
        server_default="allocated",
    )

    assigned_by = Column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )

    assigned_at = Column(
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


class InspectorBusAssignment(Base):
    """Scopes a Bus Inspector ('user') to specific permanent bus records."""

    __tablename__ = "inspector_bus_assignments"
    __table_args__ = (
        UniqueConstraint("user_id", "bus_id", name="uq_inspector_bus_assignment"),
        CheckConstraint("status IN ('allocated', 'blocked')", name="ck_inspector_bus_status"),
    )

    id = Column(Integer, primary_key=True, index=True)

    user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )

    bus_id = Column(
        Integer,
        ForeignKey("buses.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )

    status = Column(
        String(20),
        nullable=False,
        default="allocated",
        server_default="allocated",
    )

    assigned_by = Column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )

    assigned_at = Column(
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
