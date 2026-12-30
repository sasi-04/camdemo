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
from sqlalchemy.sql import func

from app.db.database import Base


class CameraBusAssignment(Base):
    """Append-only history tracking camera-to-bus mappings and physical relocations."""

    __tablename__ = "camera_bus_assignments"
    __table_args__ = (
        CheckConstraint("camera_id_snapshot > 0", name="ck_cam_bus_hist_camera_id_pos"),
        CheckConstraint(
            "effective_to IS NULL OR effective_to >= effective_from",
            name="ck_camera_bus_assignments_dates",
        ),
        Index(
            "uq_camera_bus_open_per_camera",
            "camera_id",
            unique=True,
            postgresql_where=text("effective_to IS NULL AND camera_id IS NOT NULL"),
        ),
        Index("ix_camera_bus_assignments_bus_effective", "bus_id", "effective_from"),
        Index("ix_camera_bus_assignments_cam_snap", "camera_id_snapshot", "effective_from"),
    )

    id = Column(BigInteger().with_variant(Integer, "sqlite"), primary_key=True, index=True)

    camera_id = Column(
        Integer,
        ForeignKey("cameras.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )

    # Immutable snapshots so camera identity remains traceable even after deletion
    camera_id_snapshot = Column(Integer, nullable=False)
    camera_name_snapshot = Column(String(80), nullable=False)
    device_identifier_snapshot = Column(String(255), nullable=True)

    bus_id = Column(
        Integer,
        ForeignKey("buses.id", ondelete="RESTRICT"),
        nullable=True,
        index=True,
    )

    previous_bus_id = Column(
        Integer,
        ForeignKey("buses.id", ondelete="SET NULL"),
        nullable=True,
    )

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
