from sqlalchemy import (
    BigInteger,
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
from sqlalchemy.sql import func

from app.db.database import Base

# Verified against Camera.lifecycle_status and admin allocation behavior (ACTIVE -> ASSIGNED).
FEDS_ELIGIBLE_LIFECYCLE_STATUSES = ("VERIFIED", "ACTIVE", "ASSIGNED")


class FedsCameraSelection(Base):
    """
    Current active FEDS processing camera per bus (zero or one row per bus).

    Invariants enforced by PostgreSQL:
    - PK (bus_id): max one selected camera per bus.
    - UNIQUE (camera_id): a camera cannot be selected for two buses simultaneously.
    - Composite FK (camera_id, bus_id) -> cameras(id, bus_id) ON DELETE/UPDATE RESTRICT:
      selected camera MUST belong to that bus and cannot be moved/deleted while selected.
    """

    __tablename__ = "feds_camera_selections"
    __table_args__ = (
        ForeignKeyConstraint(
            ["camera_id", "bus_id"],
            ["cameras.id", "cameras.bus_id"],
            name="fk_feds_selection_camera_same_bus",
            ondelete="RESTRICT",
            onupdate="RESTRICT",
        ),
    )

    bus_id = Column(
        Integer,
        ForeignKey("buses.id", ondelete="RESTRICT"),
        primary_key=True,
    )

    camera_id = Column(Integer, unique=True, nullable=False, index=True)

    selected_by = Column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )

    selected_at = Column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )

    reason = Column(String(255), nullable=True)


class FedsCameraSelectionHistory(Base):
    """
    Immutable append-only history of FEDS camera selections.

    Stores live nullable FKs plus immutable snapshot columns so selected and
    previous camera IDs, names, and hardware identifiers stay traceable even
    after a camera is permanently deleted (post-deselection).
    """

    __tablename__ = "feds_camera_selection_history"
    __table_args__ = (
        CheckConstraint(
            "selected_camera_id_snapshot > 0",
            name="ck_feds_sel_hist_selected_id_pos",
        ),
        CheckConstraint(
            "previous_camera_id_snapshot IS NULL OR previous_camera_id_snapshot > 0",
            name="ck_feds_sel_hist_prev_id_pos",
        ),
        CheckConstraint(
            "effective_to IS NULL OR effective_to >= effective_from",
            name="ck_feds_sel_hist_dates",
        ),
        Index(
            "uq_feds_sel_hist_open_per_bus",
            "bus_id",
            unique=True,
            postgresql_where=text("effective_to IS NULL"),
        ),
        Index("ix_feds_sel_hist_bus_effective", "bus_id", "effective_from"),
        Index("ix_feds_sel_hist_cam_snap", "selected_camera_id_snapshot"),
    )

    id = Column(BigInteger().with_variant(Integer, "sqlite"), primary_key=True, index=True)

    bus_id = Column(
        Integer,
        ForeignKey("buses.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )

    selected_camera_id = Column(
        Integer,
        ForeignKey("cameras.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    selected_camera_id_snapshot = Column(Integer, nullable=False)
    selected_camera_name_snapshot = Column(String(80), nullable=False)
    selected_device_id_snapshot = Column(String(255), nullable=True)

    previous_camera_id = Column(
        Integer,
        ForeignKey("cameras.id", ondelete="SET NULL"),
        nullable=True,
    )
    previous_camera_id_snapshot = Column(Integer, nullable=True)
    previous_camera_name_snapshot = Column(String(80), nullable=True)

    changed_by = Column(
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
