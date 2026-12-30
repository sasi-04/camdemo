from sqlalchemy import Boolean, Column, DateTime, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import relationship
from sqlalchemy.sql import func

from app.db.database import Base

# Supported camera lifecycle statuses
CAMERA_LIFECYCLE_STATUSES = (
    "DRAFT",
    "CONNECTING",
    "ONLINE_PENDING_VERIFICATION",
    "VERIFIED",
    "ACTIVE",
    "ASSIGNED",
    "OFFLINE",
    "CONNECTION_ERROR",
    "DEACTIVATED",
    "REVOKED",
)

# Lifecycle states in which an explicitly assigned Normal User may access a camera.
USER_VISIBLE_LIFECYCLE_STATUSES = ("ACTIVE", "ASSIGNED")

# Supported camera source types and connection methods
CAMERA_SOURCE_TYPES = ("integrated", "usb", "ip_rtsp", "ip_onvif")
CAMERA_CONNECTION_METHODS = ("agent_relay", "onvif", "rtsp", "http")


class Camera(Base):
    __tablename__ = "cameras"
    __table_args__ = (
        UniqueConstraint("id", "bus_id", name="uq_cameras_id_bus"),
    )

    id = Column(Integer, primary_key=True, index=True)

    # Nullable fleet bus owner; existing unmapped cameras remain NULL until client mapping is confirmed
    bus_id = Column(
        Integer,
        ForeignKey("buses.id", ondelete="RESTRICT"),
        nullable=True,
        index=True,
    )

    camera_name = Column(
        String(80),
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

    device_identifier = Column(
        String(255),
        unique=True,
        nullable=True,
        index=True
    )

    device_type = Column(
        String(40),
        nullable=True
    )

    source_type = Column(
        String(32),
        nullable=False,
        default="usb",
        server_default="usb"
    )

    connection_method = Column(
        String(32),
        nullable=False,
        default="agent_relay",
        server_default="agent_relay"
    )

    lifecycle_status = Column(
        String(40),
        nullable=False,
        default="ACTIVE",
        server_default="ACTIVE",
        index=True
    )

    transport_mode = Column(
        String(32),
        nullable=False,
        default="relay",
        server_default="relay"
    )

    network_port = Column(Integer, nullable=True)
    rtsp_path = Column(String(255), nullable=True)
    onvif_port = Column(Integer, nullable=True)

    # Fernet-encrypted JSON ({username, password, rtsp_url}); NEVER exposed via API/logs
    encrypted_credentials = Column(Text, nullable=True)

    # Managed Cloudflare Tunnel routing identifiers (cleaned up on permanent delete)
    cf_hostname = Column(String(255), nullable=True)
    cf_route_id = Column(String(255), nullable=True)

    hardware_capabilities = Column(
        JSONB,
        nullable=False,
        default=dict,
        server_default="{}"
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

    verified_at = Column(DateTime(timezone=True), nullable=True)
    verified_by = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)

    last_heartbeat_at = Column(
        DateTime(timezone=True),
        nullable=True
    )

    last_message_at = Column(
        DateTime(timezone=True),
        nullable=True
    )

    last_error = Column(
        String(255),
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

    assignments = relationship(
        "CameraAssignment",
        back_populates="camera",
        passive_deletes=True,
    )
