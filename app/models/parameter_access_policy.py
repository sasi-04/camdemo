from sqlalchemy import (
    Column,
    Integer,
    String,
    Boolean,
    DateTime,
    ForeignKey,
    UniqueConstraint
)
from sqlalchemy.sql import func

from app.db.database import Base


class ParameterAccessPolicy(Base):
    __tablename__ = "parameter_access_policies"

    __table_args__ = (
        UniqueConstraint(
            "parameter_id",
            "role",
            name="uq_parameter_role_policy"
        ),
    )

    id = Column(
        Integer,
        primary_key=True,
        index=True
    )

    parameter_id = Column(
        Integer,
        ForeignKey("camera_parameters.id", ondelete="CASCADE"),
        nullable=False,
        index=True
    )

    role = Column(
        String(20),
        nullable=False
    )

    can_view = Column(
        Boolean,
        nullable=False,
        default=True,
        server_default="true"
    )

    can_edit = Column(
        Boolean,
        nullable=False,
        default=False,
        server_default="false"
    )

    updated_by = Column(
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
