from sqlalchemy import (
    Column,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    JSON,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import relationship

from app.db.database import Base


class TestCameraSessionRecord(Base):
    __tablename__ = "test_camera_sessions"

    session_id = Column(String(64), primary_key=True, index=True)
    super_admin_user_id = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True)
    status = Column(String(32), nullable=False, default="Stream Started")
    target_fps = Column(Integer, nullable=False, default=1)
    resolution = Column(String(20), nullable=False, default="640x480")
    started_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now(), index=True)
    ended_at = Column(DateTime(timezone=True), nullable=True)
    frames_submitted = Column(Integer, nullable=False, default=0)
    frames_processed = Column(Integer, nullable=False, default=0)
    frames_failed = Column(Integer, nullable=False, default=0)
    frames_dropped = Column(Integer, nullable=False, default=0)

    frames = relationship("TestCameraFrameRecord", back_populates="session", cascade="all, delete-orphan")


class TestCameraFrameRecord(Base):
    __tablename__ = "test_camera_frames"

    job_id = Column(String(64), primary_key=True, index=True)
    session_id = Column(
        String(64),
        ForeignKey("test_camera_sessions.session_id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    sequence_number = Column(Integer, nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now(), index=True)
    processed_at = Column(DateTime(timezone=True), nullable=True)
    frame_size_bytes = Column(Integer, nullable=False, default=0)
    frame_format = Column(String(32), nullable=False, default="")
    sha256_fingerprint = Column(String(64), nullable=True)
    queue_status = Column(String(32), nullable=False, default="queued")  # queued, processing, acked, dlq
    worker_status = Column(String(32), nullable=False, default="pending")  # pending, processing, processed, failed, retrying, dlq
    processing_duration_ms = Column(Float, nullable=True)
    processing_mode = Column(String(32), nullable=False, default="validation_only")
    result_json = Column(JSON, nullable=True)
    error_details = Column(Text, nullable=True)

    session = relationship("TestCameraSessionRecord", back_populates="frames")

    __table_args__ = (
        UniqueConstraint("session_id", "sequence_number", name="uq_test_camera_session_seq"),
        Index("ix_test_camera_frames_session_created", "session_id", "created_at"),
    )
