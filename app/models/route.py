from sqlalchemy import (
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    Integer,
    String,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.sql import func

from app.db.database import Base

ROUTE_STATUSES = ("active", "inactive", "archived")


class Route(Base):
    """
    Unified Route Master entity.

    Business rule (Phase 2A.1): `route_id` represents BOTH the client Route ID
    and Agency ID as a single unique identifier. Do not add a separate `agencies`
    table or `agency_id` column.
    """

    __tablename__ = "routes"
    __table_args__ = (
        CheckConstraint("btrim(route_id) <> ''", name="ck_routes_route_id_nonempty"),
        CheckConstraint(
            "status IN ('active', 'inactive', 'archived')",
            name="ck_routes_status",
        ),
    )

    id = Column(Integer, primary_key=True, index=True)

    # Single client-provided identifier representing both Route ID and Agency ID
    route_id = Column(String(64), unique=True, nullable=False, index=True)

    route_name = Column(String(150), nullable=True)
    description = Column(String(500), nullable=True)
    origin_location = Column(String(150), nullable=True)
    destination_location = Column(String(150), nullable=True)

    metadata_json = Column(
        JSONB,
        nullable=False,
        default=dict,
        server_default="{}",
    )

    status = Column(
        String(20),
        nullable=False,
        default="active",
        server_default="active",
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
