"""Add user-specific camera parameter profiles and scoped configuration audit columns

Revision ID: 0008_user_param_profiles
Revises: 0007_dynamic_camera_lifecycle
Create Date: 2026-12-28
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "0008_user_param_profiles"
down_revision = "0007_dynamic_camera_lifecycle"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    tables = set(insp.get_table_names())

    if "user_camera_parameter_values" not in tables:
        op.create_table(
            "user_camera_parameter_values",
            sa.Column("id", sa.Integer(), primary_key=True, index=True),
            sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True),
            sa.Column("camera_id", sa.Integer(), sa.ForeignKey("cameras.id", ondelete="CASCADE"), nullable=False, index=True),
            sa.Column("parameter_id", sa.Integer(), sa.ForeignKey("camera_parameters.id", ondelete="CASCADE"), nullable=False, index=True),
            sa.Column("value", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
            sa.Column("updated_by", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.UniqueConstraint("user_id", "camera_id", "parameter_id", name="uq_user_camera_parameter_value"),
        )

    log_cols = {c["name"] for c in insp.get_columns("configuration_logs")}
    if "scope" not in log_cols:
        op.add_column(
            "configuration_logs",
            sa.Column("scope", sa.String(length=20), nullable=False, server_default="default"),
        )
    if "target_user_id" not in log_cols:
        op.add_column(
            "configuration_logs",
            sa.Column("target_user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        )

    log_indexes = {idx["name"] for idx in insp.get_indexes("configuration_logs")}
    if "ix_configuration_logs_scope" not in log_indexes:
        op.create_index("ix_configuration_logs_scope", "configuration_logs", ["scope"], unique=False)
    if "ix_configuration_logs_target_user_id" not in log_indexes:
        op.create_index("ix_configuration_logs_target_user_id", "configuration_logs", ["target_user_id"], unique=False)


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    log_indexes = {idx["name"] for idx in insp.get_indexes("configuration_logs")}
    if "ix_configuration_logs_target_user_id" in log_indexes:
        op.drop_index("ix_configuration_logs_target_user_id", table_name="configuration_logs")
    if "ix_configuration_logs_scope" in log_indexes:
        op.drop_index("ix_configuration_logs_scope", table_name="configuration_logs")

    log_cols = {c["name"] for c in insp.get_columns("configuration_logs")}
    if "target_user_id" in log_cols:
        op.drop_column("configuration_logs", "target_user_id")
    if "scope" in log_cols:
        op.drop_column("configuration_logs", "scope")

    if "user_camera_parameter_values" in set(insp.get_table_names()):
        op.drop_table("user_camera_parameter_values")
