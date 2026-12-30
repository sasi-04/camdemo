"""Create inspector_route_assignments and inspector_bus_assignments tables.

Revision ID: 0013_inspector_fleet_scoping
Revises: 0012_camera_bus_feds_select
Create Date: 2026-12-29

Preserves existing `camera_assignments` table unchanged.
"""
from alembic import op
import sqlalchemy as sa

revision = "0013_inspector_fleet_scoping"
down_revision = "0012_camera_bus_feds_select"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    tables = set(insp.get_table_names())

    if "inspector_route_assignments" not in tables:
        op.create_table(
            "inspector_route_assignments",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column(
                "user_id",
                sa.Integer(),
                sa.ForeignKey("users.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column(
                "route_id",
                sa.Integer(),
                sa.ForeignKey("routes.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("status", sa.String(length=20), nullable=False, server_default="allocated"),
            sa.Column(
                "assigned_by",
                sa.Integer(),
                sa.ForeignKey("users.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column("assigned_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.UniqueConstraint("user_id", "route_id", name="uq_inspector_route_assignment"),
            sa.CheckConstraint("status IN ('allocated', 'blocked')", name="ck_inspector_route_status"),
        )
        op.create_index("ix_inspector_route_assignments_id", "inspector_route_assignments", ["id"], unique=False)
        op.create_index("ix_inspector_route_assignments_user_id", "inspector_route_assignments", ["user_id"], unique=False)
        op.create_index("ix_inspector_route_assignments_route_id", "inspector_route_assignments", ["route_id"], unique=False)

    if "inspector_bus_assignments" not in tables:
        op.create_table(
            "inspector_bus_assignments",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column(
                "user_id",
                sa.Integer(),
                sa.ForeignKey("users.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column(
                "bus_id",
                sa.Integer(),
                sa.ForeignKey("buses.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("status", sa.String(length=20), nullable=False, server_default="allocated"),
            sa.Column(
                "assigned_by",
                sa.Integer(),
                sa.ForeignKey("users.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column("assigned_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.UniqueConstraint("user_id", "bus_id", name="uq_inspector_bus_assignment"),
            sa.CheckConstraint("status IN ('allocated', 'blocked')", name="ck_inspector_bus_status"),
        )
        op.create_index("ix_inspector_bus_assignments_id", "inspector_bus_assignments", ["id"], unique=False)
        op.create_index("ix_inspector_bus_assignments_user_id", "inspector_bus_assignments", ["user_id"], unique=False)
        op.create_index("ix_inspector_bus_assignments_bus_id", "inspector_bus_assignments", ["bus_id"], unique=False)


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    tables = set(insp.get_table_names())

    if "inspector_bus_assignments" in tables:
        for idx in (
            "ix_inspector_bus_assignments_bus_id",
            "ix_inspector_bus_assignments_user_id",
            "ix_inspector_bus_assignments_id",
        ):
            op.execute(f"DROP INDEX IF EXISTS {idx}")
        op.drop_table("inspector_bus_assignments")

    if "inspector_route_assignments" in tables:
        for idx in (
            "ix_inspector_route_assignments_route_id",
            "ix_inspector_route_assignments_user_id",
            "ix_inspector_route_assignments_id",
        ):
            op.execute(f"DROP INDEX IF EXISTS {idx}")
        op.drop_table("inspector_route_assignments")
