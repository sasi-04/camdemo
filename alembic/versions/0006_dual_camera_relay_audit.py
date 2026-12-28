"""Add dual-camera hardware identity, capabilities, unique user-camera constraint, and assignment audit logs

Revision ID: 0006_dual_camera_relay_audit
Revises: 0005_test_camera_tables
Create Date: 2026-12-28
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "0006_dual_camera_relay_audit"
down_revision = "0005_test_camera_tables"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)

    cam_cols = {c["name"] for c in insp.get_columns("cameras")}
    if "device_identifier" not in cam_cols:
        op.add_column("cameras", sa.Column("device_identifier", sa.String(length=255), nullable=True))
    if "device_type" not in cam_cols:
        op.add_column("cameras", sa.Column("device_type", sa.String(length=40), nullable=True))
    if "transport_mode" not in cam_cols:
        op.add_column(
            "cameras",
            sa.Column("transport_mode", sa.String(length=32), nullable=False, server_default="relay"),
        )
    if "hardware_capabilities" not in cam_cols:
        op.add_column(
            "cameras",
            sa.Column(
                "hardware_capabilities",
                postgresql.JSONB(astext_type=sa.Text()),
                nullable=False,
                server_default="{}",
            ),
        )

    cam_indexes = {idx["name"] for idx in insp.get_indexes("cameras")}
    if "ix_cameras_device_identifier" not in cam_indexes:
        op.create_index("ix_cameras_device_identifier", "cameras", ["device_identifier"], unique=True)

    ca_uqs = {uq["name"] for uq in insp.get_unique_constraints("camera_assignments")}
    if "uq_camera_assignments_user_camera" not in ca_uqs:
        op.create_unique_constraint(
            "uq_camera_assignments_user_camera",
            "camera_assignments",
            ["user_id", "camera_id"],
        )

    if not insp.has_table("assignment_audit_logs"):
        op.create_table(
            "assignment_audit_logs",
            sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
            sa.Column(
                "actor_user_id",
                sa.Integer(),
                sa.ForeignKey("users.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column(
                "target_user_id",
                sa.Integer(),
                sa.ForeignKey("users.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column(
                "camera_id",
                sa.Integer(),
                sa.ForeignKey("cameras.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column("action", sa.String(length=64), nullable=False),
            sa.Column(
                "parameter_ids",
                postgresql.JSONB(astext_type=sa.Text()),
                nullable=False,
                server_default="[]",
            ),
            sa.Column(
                "details",
                postgresql.JSONB(astext_type=sa.Text()),
                nullable=False,
                server_default="{}",
            ),
            sa.Column(
                "created_at",
                sa.DateTime(timezone=True),
                nullable=False,
                server_default=sa.func.now(),
            ),
        )
        op.create_index("ix_assignment_audit_logs_actor_user_id", "assignment_audit_logs", ["actor_user_id"])
        op.create_index("ix_assignment_audit_logs_target_user_id", "assignment_audit_logs", ["target_user_id"])
        op.create_index("ix_assignment_audit_logs_camera_id", "assignment_audit_logs", ["camera_id"])
        op.create_index("ix_assignment_audit_logs_action", "assignment_audit_logs", ["action"])
        op.create_index("ix_assignment_audit_logs_created_at", "assignment_audit_logs", ["created_at"])


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)

    if insp.has_table("assignment_audit_logs"):
        existing_idx = {idx["name"] for idx in insp.get_indexes("assignment_audit_logs")}
        for idx_name in (
            "ix_assignment_audit_logs_created_at",
            "ix_assignment_audit_logs_action",
            "ix_assignment_audit_logs_camera_id",
            "ix_assignment_audit_logs_target_user_id",
            "ix_assignment_audit_logs_actor_user_id",
        ):
            if idx_name in existing_idx:
                op.drop_index(idx_name, table_name="assignment_audit_logs")
        op.drop_table("assignment_audit_logs")

    ca_uqs = {uq["name"] for uq in insp.get_unique_constraints("camera_assignments")}
    if "uq_camera_assignments_user_camera" in ca_uqs:
        op.drop_constraint("uq_camera_assignments_user_camera", "camera_assignments", type_="unique")

    cam_indexes = {idx["name"] for idx in insp.get_indexes("cameras")}
    if "ix_cameras_device_identifier" in cam_indexes:
        op.drop_index("ix_cameras_device_identifier", table_name="cameras")

    cam_cols = {c["name"] for c in insp.get_columns("cameras")}
    for col in ("hardware_capabilities", "transport_mode", "device_type", "device_identifier"):
        if col in cam_cols:
            op.drop_column("cameras", col)
