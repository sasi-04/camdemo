from sqlalchemy import (
    Column,
    Integer,
    DateTime,
    ForeignKey,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.sql import func

from app.db.database import Base


class UserCameraParameterValue(Base):
    """Per-user, per-camera override values strictly isolated from shared camera defaults."""

    __tablename__ = "user_camera_parameter_values"

    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "camera_id",
            "parameter_id",
            name="uq_user_camera_parameter_value",
        ),
    )

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    camera_id = Column(Integer, ForeignKey("cameras.id", ondelete="CASCADE"), nullable=False, index=True)
    parameter_id = Column(Integer, ForeignKey("camera_parameters.id", ondelete="CASCADE"), nullable=False, index=True)
    value = Column(JSONB, nullable=True)
    updated_by = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())
