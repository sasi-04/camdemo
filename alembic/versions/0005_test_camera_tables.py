"""Add isolated test_camera_sessions and test_camera_frames tables

Revision ID: 0005_test_camera_tables
Revises: 0004_camera_heartbeat_fields
Create Date: 2026-12-23
"""
from alembic import op
import sqlalchemy as sa

revision = "0005_test_camera_tables"
down_revision = "0004_camera_heartbeat_fields"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "test_camera_sessions",
        sa.Column("session_id", sa.String(length=64), primary_key=True),
        sa.Column(
            "super_admin_user_id",
            sa.Integer(),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="Stream Started"),
        sa.Column("target_fps", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("resolution", sa.String(length=20), nullable=False, server_default="640x480"),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("frames_submitted", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("frames_processed", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("frames_failed", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("frames_dropped", sa.Integer(), nullable=False, server_default="0"),
    )
    op.create_index("ix_test_camera_sessions_session_id", "test_camera_sessions", ["session_id"])
    op.create_index("ix_test_camera_sessions_super_admin_user_id", "test_camera_sessions", ["super_admin_user_id"])
    op.create_index("ix_test_camera_sessions_started_at", "test_camera_sessions", ["started_at"])

    op.create_table(
        "test_camera_frames",
        sa.Column("job_id", sa.String(length=64), primary_key=True),
        sa.Column(
            "session_id",
            sa.String(length=64),
            sa.ForeignKey("test_camera_sessions.session_id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("sequence_number", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("processed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("frame_size_bytes", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("frame_format", sa.String(length=32), nullable=False, server_default=""),
        sa.Column("sha256_fingerprint", sa.String(length=64), nullable=True),
        sa.Column("queue_status", sa.String(length=32), nullable=False, server_default="queued"),
        sa.Column("worker_status", sa.String(length=32), nullable=False, server_default="pending"),
        sa.Column("processing_duration_ms", sa.Float(), nullable=True),
        sa.Column("processing_mode", sa.String(length=32), nullable=False, server_default="validation_only"),
        sa.Column("result_json", sa.JSON(), nullable=True),
        sa.Column("error_details", sa.Text(), nullable=True),
        sa.UniqueConstraint("session_id", "sequence_number", name="uq_test_camera_session_seq"),
    )
    op.create_index("ix_test_camera_frames_job_id", "test_camera_frames", ["job_id"])
    op.create_index("ix_test_camera_frames_session_id", "test_camera_frames", ["session_id"])
    op.create_index("ix_test_camera_frames_created_at", "test_camera_frames", ["created_at"])
    op.create_index("ix_test_camera_frames_session_created", "test_camera_frames", ["session_id", "created_at"])


def downgrade() -> None:
    op.drop_index("ix_test_camera_frames_session_created", table_name="test_camera_frames")
    op.drop_index("ix_test_camera_frames_created_at", table_name="test_camera_frames")
    op.drop_index("ix_test_camera_frames_session_id", table_name="test_camera_frames")
    op.drop_index("ix_test_camera_frames_job_id", table_name="test_camera_frames")
    op.drop_table("test_camera_frames")

    op.drop_index("ix_test_camera_sessions_started_at", table_name="test_camera_sessions")
    op.drop_index("ix_test_camera_sessions_super_admin_user_id", table_name="test_camera_sessions")
    op.drop_index("ix_test_camera_sessions_session_id", table_name="test_camera_sessions")
    op.drop_table("test_camera_sessions")
