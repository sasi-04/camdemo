from sqlalchemy import (
    Column,
    Integer,
    String,
    DateTime,
    ForeignKey,
    UniqueConstraint,
    CheckConstraint
)
from sqlalchemy.sql import func

from app.db.database import Base


class CameraParameterPermission(Base):
    __tablename__ = "camera_parameter_permissions"

    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "camera_id",
            "parameter_id",
            name="uq_user_camera_parameter_permission"
        ),
        CheckConstraint(
            "access_level IN ('edit', 'view', 'none')",
            name="ck_camera_parameter_access_level"
        ),
    )

    id = Column(
        Integer,
        primary_key=True,
        index=True
    )

    user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True
    )

    camera_id = Column(
        Integer,
        ForeignKey("cameras.id", ondelete="CASCADE"),
        nullable=False,
        index=True
    )

    parameter_id = Column(
        Integer,
        ForeignKey("camera_parameters.id", ondelete="CASCADE"),
        nullable=False,
        index=True
    )

    access_level = Column(
        String(20),
        nullable=False,
        default="none",
        server_default="none"
    )

    granted_by = Column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True
    )

    created_at = Column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now()
    )

    updated_at = Column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now()
    )
