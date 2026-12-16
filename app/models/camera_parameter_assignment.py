from sqlalchemy import (
    BigInteger,
    Column,
    DateTime,
    ForeignKey,
    Integer,
    UniqueConstraint,
)
from sqlalchemy.sql import func

from app.db.database import Base


class CameraParameterAssignment(Base):
    """Maps reusable parameter definitions to individual cameras."""

    __tablename__ = "camera_parameter_assignments"

    __table_args__ = (
        UniqueConstraint(
            "camera_id",
            "parameter_id",
            name="uq_camera_parameter_assignment",
        ),
    )

    id = Column(BigInteger, primary_key=True, index=True)

    camera_id = Column(
        Integer,
        ForeignKey("cameras.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )

    parameter_id = Column(
        Integer,
        ForeignKey("camera_parameters.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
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
