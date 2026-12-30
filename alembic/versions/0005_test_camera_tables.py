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
    bind = op.get_bind()
    insp = sa.inspect(bind)

    if not insp.has_table("test_camera_sessions"):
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
    sess_idx = {idx["name"] for idx in insp.get_indexes("test_camera_sessions")}
    for name, cols in (
        ("ix_test_camera_sessions_session_id", ["session_id"]),
        ("ix_test_camera_sessions_super_admin_user_id", ["super_admin_user_id"]),
        ("ix_test_camera_sessions_started_at", ["started_at"]),
    ):
        if name not in sess_idx:
            op.create_index(name, "test_camera_sessions", cols)

    if not insp.has_table("test_camera_frames"):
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
    frame_idx = {idx["name"] for idx in insp.get_indexes("test_camera_frames")}
    for name, cols in (
        ("ix_test_camera_frames_job_id", ["job_id"]),
        ("ix_test_camera_frames_session_id", ["session_id"]),
        ("ix_test_camera_frames_created_at", ["created_at"]),
        ("ix_test_camera_frames_session_created", ["session_id", "created_at"]),
    ):
        if name not in frame_idx:
            op.create_index(name, "test_camera_frames", cols)


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if insp.has_table("test_camera_frames"):
        frame_idx = {idx["name"] for idx in insp.get_indexes("test_camera_frames")}
        for name in (
            "ix_test_camera_frames_session_created",
            "ix_test_camera_frames_created_at",
            "ix_test_camera_frames_session_id",
            "ix_test_camera_frames_job_id",
        ):
            if name in frame_idx:
                op.drop_index(name, table_name="test_camera_frames")
        op.drop_table("test_camera_frames")

    if insp.has_table("test_camera_sessions"):
        sess_idx = {idx["name"] for idx in insp.get_indexes("test_camera_sessions")}
        for name in (
            "ix_test_camera_sessions_started_at",
            "ix_test_camera_sessions_super_admin_user_id",
            "ix_test_camera_sessions_session_id",
        ):
            if name in sess_idx:
                op.drop_index(name, table_name="test_camera_sessions")
        op.drop_table("test_camera_sessions")
