from sqlalchemy import (
    Column,
    Integer,
    String,
    Boolean,
    DateTime,
    ForeignKey
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.sql import func

from app.db.database import Base


class CameraParameter(Base):
    __tablename__ = "camera_parameters"

    id = Column(Integer, primary_key=True, index=True)

    name = Column(String(150), nullable=False)

    key = Column(String(150), unique=True, nullable=False, index=True)

    description = Column(String(500), nullable=True)

    parameter_type_id = Column(
        Integer,
        ForeignKey("parameter_types.id", ondelete="RESTRICT"),
        nullable=False,
        index=True
    )

    default_value = Column(JSONB, nullable=True)

    validation_rules = Column(
        JSONB,
        nullable=False,
        default=dict,
        server_default="{}"
    )

    options = Column(
        JSONB,
        nullable=False,
        default=list,
        server_default="[]"
    )

    is_active = Column(
        Boolean,
        nullable=False,
        default=True,
        server_default="true"
    )

    created_by = Column(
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
