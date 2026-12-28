"""Add dynamic camera source types, lifecycle workflow, encrypted IP credentials, and Cloudflare route tracking

Revision ID: 0007_dynamic_camera_lifecycle
Revises: 0006_dual_camera_relay_audit
Create Date: 2026-12-28
"""
from alembic import op
import sqlalchemy as sa

revision = "0007_dynamic_camera_lifecycle"
down_revision = "0006_dual_camera_relay_audit"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    cam_cols = {c["name"] for c in insp.get_columns("cameras")}

    # Widen camera_name to 80 chars safely
    op.alter_column(
        "cameras",
        "camera_name",
        existing_type=sa.String(length=50),
        type_=sa.String(length=80),
        existing_nullable=False,
    )

    additions = [
        ("source_type", sa.Column("source_type", sa.String(length=32), nullable=False, server_default="usb")),
        ("connection_method", sa.Column("connection_method", sa.String(length=32), nullable=False, server_default="agent_relay")),
        ("lifecycle_status", sa.Column("lifecycle_status", sa.String(length=40), nullable=False, server_default="ACTIVE")),
        ("network_port", sa.Column("network_port", sa.Integer(), nullable=True)),
        ("rtsp_path", sa.Column("rtsp_path", sa.String(length=255), nullable=True)),
        ("onvif_port", sa.Column("onvif_port", sa.Integer(), nullable=True)),
        ("encrypted_credentials", sa.Column("encrypted_credentials", sa.Text(), nullable=True)),
        ("cf_hostname", sa.Column("cf_hostname", sa.String(length=255), nullable=True)),
        ("cf_route_id", sa.Column("cf_route_id", sa.String(length=255), nullable=True)),
        ("verified_at", sa.Column("verified_at", sa.DateTime(timezone=True), nullable=True)),
        (
            "verified_by",
            sa.Column("verified_by", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        ),
        ("created_at", sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now())),
        ("updated_at", sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now())),
    ]
    for name, col in additions:
        if name not in cam_cols:
            op.add_column("cameras", col)

    cam_indexes = {idx["name"] for idx in insp.get_indexes("cameras")}
    if "ix_cameras_lifecycle_status" not in cam_indexes:
        op.create_index("ix_cameras_lifecycle_status", "cameras", ["lifecycle_status"], unique=False)


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    cam_indexes = {idx["name"] for idx in insp.get_indexes("cameras")}
    if "ix_cameras_lifecycle_status" in cam_indexes:
        op.drop_index("ix_cameras_lifecycle_status", table_name="cameras")

    cam_cols = {c["name"] for c in insp.get_columns("cameras")}
    for name in (
        "updated_at",
        "created_at",
        "verified_by",
        "verified_at",
        "cf_route_id",
        "cf_hostname",
        "encrypted_credentials",
        "onvif_port",
        "rtsp_path",
        "network_port",
        "lifecycle_status",
        "connection_method",
        "source_type",
    ):
        if name in cam_cols:
            op.drop_column("cameras", name)
