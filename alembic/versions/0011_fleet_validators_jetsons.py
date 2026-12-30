"""Create validator_devices and jetson_devices with portable same-bus composite FK.

Revision ID: 0011_fleet_validators_jetsons
Revises: 0010_route_master_and_buses
Create Date: 2026-12-29

Uses ON DELETE RESTRICT on `fk_jetson_validator_same_bus` for PostgreSQL 12–18 portability.
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "0011_fleet_validators_jetsons"
down_revision = "0010_route_master_and_buses"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    tables = set(insp.get_table_names())

    if "validator_devices" not in tables:
        op.create_table(
            "validator_devices",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("mac_address", sa.String(length=17), nullable=False),
            sa.Column(
                "bus_id",
                sa.Integer(),
                sa.ForeignKey("buses.id", ondelete="RESTRICT"),
                nullable=True,
            ),
            sa.Column("serial_number", sa.String(length=100), nullable=True),
            sa.Column("status", sa.String(length=24), nullable=False, server_default="active"),
            sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column(
                "metadata_json",
                postgresql.JSONB(astext_type=sa.Text()),
                nullable=False,
                server_default=sa.text("'{}'::jsonb"),
            ),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.UniqueConstraint("id", "bus_id", name="uq_validator_devices_id_bus"),
            sa.CheckConstraint(
                "mac_address ~ '^[0-9a-f]{2}(:[0-9a-f]{2}){5}$'",
                name="ck_validator_mac_canonical",
            ),
            sa.CheckConstraint(
                "status IN ('active', 'offline', 'maintenance', 'decommissioned')",
                name="ck_validator_status",
            ),
        )
        op.create_index("ix_validator_devices_id", "validator_devices", ["id"], unique=False)
        op.create_index("ix_validator_devices_mac_address", "validator_devices", ["mac_address"], unique=True)
        op.create_index("ix_validator_devices_bus_id", "validator_devices", ["bus_id"], unique=False)
        op.create_index("ix_validator_devices_status", "validator_devices", ["status"], unique=False)
        op.create_index(
            "uq_validator_active_per_bus",
            "validator_devices",
            ["bus_id"],
            unique=True,
            postgresql_where=sa.text("is_active = TRUE AND bus_id IS NOT NULL"),
        )
        op.create_index(
            "uq_validator_serial_number",
            "validator_devices",
            ["serial_number"],
            unique=True,
            postgresql_where=sa.text("serial_number IS NOT NULL"),
        )

    if "jetson_devices" not in tables:
        op.create_table(
            "jetson_devices",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("jetson_device_id", sa.String(length=128), nullable=False),
            sa.Column(
                "bus_id",
                sa.Integer(),
                sa.ForeignKey("buses.id", ondelete="RESTRICT"),
                nullable=True,
            ),
            sa.Column("validator_device_id", sa.Integer(), nullable=True),
            sa.Column("connectivity_status", sa.String(length=24), nullable=False, server_default="unknown"),
            sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("last_heartbeat_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column(
                "metadata_json",
                postgresql.JSONB(astext_type=sa.Text()),
                nullable=False,
                server_default=sa.text("'{}'::jsonb"),
            ),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.ForeignKeyConstraint(
                ["validator_device_id", "bus_id"],
                ["validator_devices.id", "validator_devices.bus_id"],
                name="fk_jetson_validator_same_bus",
                ondelete="RESTRICT",
            ),
            sa.CheckConstraint("btrim(jetson_device_id) <> ''", name="ck_jetson_device_id_nonempty"),
            sa.CheckConstraint(
                "connectivity_status IN ('online', 'offline', 'degraded', 'unknown')",
                name="ck_jetson_connectivity_status",
            ),
        )
        op.create_index("ix_jetson_devices_id", "jetson_devices", ["id"], unique=False)
        op.create_index("ix_jetson_devices_jetson_device_id", "jetson_devices", ["jetson_device_id"], unique=True)
        op.create_index("ix_jetson_devices_bus_id", "jetson_devices", ["bus_id"], unique=False)
        op.create_index("ix_jetson_devices_validator_device_id", "jetson_devices", ["validator_device_id"], unique=False)
        op.create_index("ix_jetson_devices_connectivity_status", "jetson_devices", ["connectivity_status"], unique=False)
        op.create_index(
            "ix_jetson_connectivity_heartbeat",
            "jetson_devices",
            ["connectivity_status", "last_heartbeat_at"],
            unique=False,
        )
        op.create_index(
            "uq_jetson_active_per_bus",
            "jetson_devices",
            ["bus_id"],
            unique=True,
            postgresql_where=sa.text("is_active = TRUE AND bus_id IS NOT NULL"),
        )


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    tables = set(insp.get_table_names())

    if "jetson_devices" in tables:
        for idx in (
            "uq_jetson_active_per_bus",
            "ix_jetson_connectivity_heartbeat",
            "ix_jetson_devices_connectivity_status",
            "ix_jetson_devices_validator_device_id",
            "ix_jetson_devices_bus_id",
            "ix_jetson_devices_jetson_device_id",
            "ix_jetson_devices_id",
        ):
            op.execute(f"DROP INDEX IF EXISTS {idx}")
        op.drop_table("jetson_devices")

    if "validator_devices" in tables:
        for idx in (
            "uq_validator_serial_number",
            "uq_validator_active_per_bus",
            "ix_validator_devices_status",
            "ix_validator_devices_bus_id",
            "ix_validator_devices_mac_address",
            "ix_validator_devices_id",
        ):
            op.execute(f"DROP INDEX IF EXISTS {idx}")
        op.drop_table("validator_devices")
