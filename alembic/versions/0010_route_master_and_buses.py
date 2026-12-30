"""Create unified Route Master (`routes`), `buses`, and `bus_route_assignments`.

Revision ID: 0010_route_master_and_buses
Revises: 0009_user_can_create_inspectors
Create Date: 2026-12-29

Phase 2A.1 business rule:
- `routes.route_id` represents BOTH Route ID and Agency ID as a single unified identifier.
- No separate `agencies` table or `agency_id` column is created.
- Zero synthetic/fake route or bus records are inserted.
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "0010_route_master_and_buses"
down_revision = "0009_user_can_create_inspectors"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    tables = set(insp.get_table_names())

    if "routes" not in tables:
        op.create_table(
            "routes",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("route_id", sa.String(length=64), nullable=False),
            sa.Column("route_name", sa.String(length=150), nullable=True),
            sa.Column("description", sa.String(length=500), nullable=True),
            sa.Column("origin_location", sa.String(length=150), nullable=True),
            sa.Column("destination_location", sa.String(length=150), nullable=True),
            sa.Column(
                "metadata_json",
                postgresql.JSONB(astext_type=sa.Text()),
                nullable=False,
                server_default=sa.text("'{}'::jsonb"),
            ),
            sa.Column("status", sa.String(length=20), nullable=False, server_default="active"),
            sa.Column(
                "created_by",
                sa.Integer(),
                sa.ForeignKey("users.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.CheckConstraint("btrim(route_id) <> ''", name="ck_routes_route_id_nonempty"),
            sa.CheckConstraint("status IN ('active', 'inactive', 'archived')", name="ck_routes_status"),
        )
        op.create_index("ix_routes_id", "routes", ["id"], unique=False)
        op.create_index("ix_routes_route_id", "routes", ["route_id"], unique=True)
        op.create_index("ix_routes_status", "routes", ["status"], unique=False)

    if "buses" not in tables:
        op.create_table(
            "buses",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("bus_id", sa.String(length=32), nullable=False),
            sa.Column(
                "current_route_id",
                sa.Integer(),
                sa.ForeignKey("routes.id", ondelete="RESTRICT"),
                nullable=True,
            ),
            sa.Column("registration_number", sa.String(length=64), nullable=True),
            sa.Column(
                "fleet_metadata",
                postgresql.JSONB(astext_type=sa.Text()),
                nullable=False,
                server_default=sa.text("'{}'::jsonb"),
            ),
            sa.Column("status", sa.String(length=24), nullable=False, server_default="configuring"),
            sa.Column(
                "created_by",
                sa.Integer(),
                sa.ForeignKey("users.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.CheckConstraint("btrim(bus_id) <> ''", name="ck_buses_bus_id_nonempty"),
            sa.CheckConstraint(
                "status IN ('configuring', 'ready', 'active', 'maintenance', 'inactive', 'retired')",
                name="ck_buses_status",
            ),
        )
        op.create_index("ix_buses_id", "buses", ["id"], unique=False)
        op.create_index("ix_buses_bus_id", "buses", ["bus_id"], unique=True)
        op.create_index("ix_buses_current_route_id", "buses", ["current_route_id"], unique=False)
        op.create_index("ix_buses_status", "buses", ["status"], unique=False)
        op.create_index("ix_buses_route_status", "buses", ["current_route_id", "status"], unique=False)
        op.create_index(
            "uq_buses_registration_number",
            "buses",
            ["registration_number"],
            unique=True,
            postgresql_where=sa.text("registration_number IS NOT NULL"),
        )

    if "bus_route_assignments" not in tables:
        op.create_table(
            "bus_route_assignments",
            sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
            sa.Column(
                "bus_id",
                sa.Integer(),
                sa.ForeignKey("buses.id", ondelete="RESTRICT"),
                nullable=False,
            ),
            sa.Column(
                "route_id",
                sa.Integer(),
                sa.ForeignKey("routes.id", ondelete="RESTRICT"),
                nullable=True,
            ),
            sa.Column(
                "previous_route_id",
                sa.Integer(),
                sa.ForeignKey("routes.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column("route_id_snapshot", sa.String(length=64), nullable=True),
            sa.Column(
                "assigned_by",
                sa.Integer(),
                sa.ForeignKey("users.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column("reason", sa.String(length=255), nullable=True),
            sa.Column("effective_from", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.Column("effective_to", sa.DateTime(timezone=True), nullable=True),
            sa.CheckConstraint(
                "effective_to IS NULL OR effective_to >= effective_from",
                name="ck_bus_route_assignments_dates",
            ),
        )
        op.create_index("ix_bus_route_assignments_id", "bus_route_assignments", ["id"], unique=False)
        op.create_index("ix_bus_route_assignments_bus_id", "bus_route_assignments", ["bus_id"], unique=False)
        op.create_index("ix_bus_route_assignments_route_id", "bus_route_assignments", ["route_id"], unique=False)
        op.create_index(
            "ix_bus_route_assignments_bus_effective",
            "bus_route_assignments",
            ["bus_id", "effective_from"],
            unique=False,
        )
        op.create_index(
            "uq_bus_route_open_per_bus",
            "bus_route_assignments",
            ["bus_id"],
            unique=True,
            postgresql_where=sa.text("effective_to IS NULL"),
        )


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    tables = set(insp.get_table_names())

    if "bus_route_assignments" in tables:
        for idx in (
            "uq_bus_route_open_per_bus",
            "ix_bus_route_assignments_bus_effective",
            "ix_bus_route_assignments_route_id",
            "ix_bus_route_assignments_bus_id",
            "ix_bus_route_assignments_id",
        ):
            op.execute(f"DROP INDEX IF EXISTS {idx}")
        op.drop_table("bus_route_assignments")

    if "buses" in tables:
        for idx in (
            "uq_buses_registration_number",
            "ix_buses_route_status",
            "ix_buses_status",
            "ix_buses_current_route_id",
            "ix_buses_bus_id",
            "ix_buses_id",
        ):
            op.execute(f"DROP INDEX IF EXISTS {idx}")
        op.drop_table("buses")

    if "routes" in tables:
        for idx in ("ix_routes_status", "ix_routes_route_id", "ix_routes_id"):
            op.execute(f"DROP INDEX IF EXISTS {idx}")
        op.drop_table("routes")
