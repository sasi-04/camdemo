
from sqlalchemy import Column, Integer, String, Boolean
from sqlalchemy.orm import relationship

from app.db.database import Base


class Camera(Base):
    __tablename__ = "cameras"

    id = Column(Integer, primary_key=True, index=True)

    camera_name = Column(
        String(50),
        unique=True,
        nullable=False
    )

    ip_address = Column(
        String(45),
        nullable=True
    )

    stream_url = Column(
        String(255),
        nullable=True
    )

    is_active = Column(
        Boolean,
        nullable=False,
        default=True,
        server_default="true"
    )

    is_online = Column(
        Boolean,
        nullable=False,
        default=True,
        server_default="true"
    )

    assignments = relationship(
        "CameraAssignment",
        back_populates="camera"
    )
