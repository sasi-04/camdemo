from sqlalchemy import (
    Column,
    Integer,
    String,
    DateTime,
    ForeignKey,
    Index
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.sql import func

from app.db.database import Base


class ConfigurationLog(Base):
    __tablename__ = "configuration_logs"

    id = Column(
        Integer,
        primary_key=True,
        index=True
    )

    camera_id = Column(
        Integer,
        ForeignKey("cameras.id", ondelete="SET NULL"),
        nullable=True,
        index=True
    )

    parameter_id = Column(
        Integer,
        ForeignKey("camera_parameters.id", ondelete="SET NULL"),
        nullable=True,
        index=True
    )

    changed_by = Column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True
    )

    scope = Column(
        String(20),
        nullable=False,
        server_default="default",
        index=True
    )

    target_user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True
    )

    old_value = Column(
        JSONB,
        nullable=True
    )

    new_value = Column(
        JSONB,
        nullable=True
    )

    changed_at = Column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
        index=True
    )
