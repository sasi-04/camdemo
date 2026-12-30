"""Add camera-to-bus mapping, camera movement history, FEDS camera selection & history, and passenger bus_ref_id.

Revision ID: 0012_camera_bus_feds_select
Revises: 0011_fleet_validators_jetsons
Create Date: 2026-12-29

Compatibility notes:
- Existing `cameras` remain unmapped (`bus_id = NULL`).
- Existing `passenger_validations.bus_id` is untouched; only nullable `bus_ref_id` is added.
- Immutable snapshot columns in selection/movement history keep camera identity traceable after deletion.
"""
from alembic import op
import sqlalchemy as sa

revision = "0012_camera_bus_feds_select"
down_revision = "0011_fleet_validators_jetsons"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    tables = set(insp.get_table_names())

    # 1. Additive nullable cameras.bus_id + composite unique (id, bus_id)
    cam_cols = {c["name"] for c in insp.get_columns("cameras")}
    if "bus_id" not in cam_cols:
        op.add_column("cameras", sa.Column("bus_id", sa.Integer(), nullable=True))
    cam_fks = {fk["name"] for fk in insp.get_foreign_keys("cameras")}
    if "fk_cameras_bus_id" not in cam_fks and not any(
        fk.get("referred_table") == "buses" and fk.get("constrained_columns") == ["bus_id"]
        for fk in insp.get_foreign_keys("cameras")
    ):
        op.create_foreign_key(
            "fk_cameras_bus_id",
            "cameras",
            "buses",
            ["bus_id"],
            ["id"],
            ondelete="RESTRICT",
        )
    cam_indexes = {idx["name"] for idx in insp.get_indexes("cameras")}
    if "ix_cameras_bus_id" not in cam_indexes:
        op.create_index("ix_cameras_bus_id", "cameras", ["bus_id"], unique=False)
    cam_uqs = {uq["name"] for uq in insp.get_unique_constraints("cameras")}
    if "uq_cameras_id_bus" not in cam_uqs:
        op.create_unique_constraint("uq_cameras_id_bus", "cameras", ["id", "bus_id"])

    # 2. Append-only camera-to-bus movement history
    if "camera_bus_assignments" not in tables:
        op.create_table(
            "camera_bus_assignments",
            sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
            sa.Column(
                "camera_id",
                sa.Integer(),
                sa.ForeignKey("cameras.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column("camera_id_snapshot", sa.Integer(), nullable=False),
            sa.Column("camera_name_snapshot", sa.String(length=80), nullable=False),
            sa.Column("device_identifier_snapshot", sa.String(length=255), nullable=True),
            sa.Column(
                "bus_id",
                sa.Integer(),
                sa.ForeignKey("buses.id", ondelete="RESTRICT"),
                nullable=True,
            ),
            sa.Column(
                "previous_bus_id",
                sa.Integer(),
                sa.ForeignKey("buses.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column(
                "assigned_by",
                sa.Integer(),
                sa.ForeignKey("users.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column("reason", sa.String(length=255), nullable=True),
            sa.Column("effective_from", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.Column("effective_to", sa.DateTime(timezone=True), nullable=True),
            sa.CheckConstraint("camera_id_snapshot > 0", name="ck_cam_bus_hist_camera_id_pos"),
            sa.CheckConstraint(
                "effective_to IS NULL OR effective_to >= effective_from",
                name="ck_camera_bus_assignments_dates",
            ),
        )
        op.create_index("ix_camera_bus_assignments_id", "camera_bus_assignments", ["id"], unique=False)
        op.create_index("ix_camera_bus_assignments_camera_id", "camera_bus_assignments", ["camera_id"], unique=False)
        op.create_index("ix_camera_bus_assignments_bus_id", "camera_bus_assignments", ["bus_id"], unique=False)
        op.create_index(
            "ix_camera_bus_assignments_bus_effective",
            "camera_bus_assignments",
            ["bus_id", "effective_from"],
            unique=False,
        )
        op.create_index(
            "ix_camera_bus_assignments_cam_snap",
            "camera_bus_assignments",
            ["camera_id_snapshot", "effective_from"],
            unique=False,
        )
        op.create_index(
            "uq_camera_bus_open_per_camera",
            "camera_bus_assignments",
            ["camera_id"],
            unique=True,
            postgresql_where=sa.text("effective_to IS NULL AND camera_id IS NOT NULL"),
        )

    # 3. Current FEDS camera selection pointer (max 1 per bus, owned by same bus)
    if "feds_camera_selections" not in tables:
        op.create_table(
            "feds_camera_selections",
            sa.Column(
                "bus_id",
                sa.Integer(),
                sa.ForeignKey("buses.id", ondelete="RESTRICT"),
                primary_key=True,
            ),
            sa.Column("camera_id", sa.Integer(), nullable=False, unique=True),
            sa.Column(
                "selected_by",
                sa.Integer(),
                sa.ForeignKey("users.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column("selected_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.Column("reason", sa.String(length=255), nullable=True),
            sa.ForeignKeyConstraint(
                ["camera_id", "bus_id"],
                ["cameras.id", "cameras.bus_id"],
                name="fk_feds_selection_camera_same_bus",
                ondelete="RESTRICT",
                onupdate="RESTRICT",
            ),
        )
        op.create_index("ix_feds_camera_selections_camera_id", "feds_camera_selections", ["camera_id"], unique=True)

    # 4. Deletion-safe immutable FEDS camera selection history
    if "feds_camera_selection_history" not in tables:
        op.create_table(
            "feds_camera_selection_history",
            sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
            sa.Column(
                "bus_id",
                sa.Integer(),
                sa.ForeignKey("buses.id", ondelete="RESTRICT"),
                nullable=False,
            ),
            sa.Column(
                "selected_camera_id",
                sa.Integer(),
                sa.ForeignKey("cameras.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column("selected_camera_id_snapshot", sa.Integer(), nullable=False),
            sa.Column("selected_camera_name_snapshot", sa.String(length=80), nullable=False),
            sa.Column("selected_device_id_snapshot", sa.String(length=255), nullable=True),
            sa.Column(
                "previous_camera_id",
                sa.Integer(),
                sa.ForeignKey("cameras.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column("previous_camera_id_snapshot", sa.Integer(), nullable=True),
            sa.Column("previous_camera_name_snapshot", sa.String(length=80), nullable=True),
            sa.Column(
                "changed_by",
                sa.Integer(),
                sa.ForeignKey("users.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column("reason", sa.String(length=255), nullable=True),
            sa.Column("effective_from", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.Column("effective_to", sa.DateTime(timezone=True), nullable=True),
            sa.CheckConstraint("selected_camera_id_snapshot > 0", name="ck_feds_sel_hist_selected_id_pos"),
            sa.CheckConstraint(
                "previous_camera_id_snapshot IS NULL OR previous_camera_id_snapshot > 0",
                name="ck_feds_sel_hist_prev_id_pos",
            ),
            sa.CheckConstraint(
                "effective_to IS NULL OR effective_to >= effective_from",
                name="ck_feds_sel_hist_dates",
            ),
        )
        op.create_index("ix_feds_camera_selection_history_id", "feds_camera_selection_history", ["id"], unique=False)
        op.create_index("ix_feds_camera_selection_history_bus_id", "feds_camera_selection_history", ["bus_id"], unique=False)
        op.create_index(
            "ix_feds_camera_selection_history_selected_camera_id",
            "feds_camera_selection_history",
            ["selected_camera_id"],
            unique=False,
        )
        op.create_index(
            "ix_feds_sel_hist_bus_effective",
            "feds_camera_selection_history",
            ["bus_id", "effective_from"],
            unique=False,
        )
        op.create_index(
            "ix_feds_sel_hist_cam_snap",
            "feds_camera_selection_history",
            ["selected_camera_id_snapshot"],
            unique=False,
        )
        op.create_index(
            "uq_feds_sel_hist_open_per_bus",
            "feds_camera_selection_history",
            ["bus_id"],
            unique=True,
            postgresql_where=sa.text("effective_to IS NULL"),
        )

    # 5. Additive nullable passenger_validations.bus_ref_id (existing `bus_id` untouched)
    pv_cols = {c["name"] for c in insp.get_columns("passenger_validations")}
    if "bus_ref_id" not in pv_cols:
        op.add_column("passenger_validations", sa.Column("bus_ref_id", sa.Integer(), nullable=True))
    pv_fks = insp.get_foreign_keys("passenger_validations")
    if not any(fk.get("referred_table") == "buses" and fk.get("constrained_columns") == ["bus_ref_id"] for fk in pv_fks):
        op.create_foreign_key(
            "fk_passenger_validations_bus_ref_id",
            "passenger_validations",
            "buses",
            ["bus_ref_id"],
            ["id"],
            ondelete="SET NULL",
        )
    pv_indexes = {idx["name"] for idx in insp.get_indexes("passenger_validations")}
    if "ix_passenger_validations_bus_ref_received" not in pv_indexes:
        op.create_index(
            "ix_passenger_validations_bus_ref_received",
            "passenger_validations",
            ["bus_ref_id", "received_at"],
            unique=False,
            postgresql_where=sa.text("bus_ref_id IS NOT NULL"),
        )


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    tables = set(insp.get_table_names())

    pv_indexes = {idx["name"] for idx in insp.get_indexes("passenger_validations")}
    if "ix_passenger_validations_bus_ref_received" in pv_indexes:
        op.drop_index("ix_passenger_validations_bus_ref_received", table_name="passenger_validations")
    pv_fks = {fk["name"] for fk in insp.get_foreign_keys("passenger_validations")}
    if "fk_passenger_validations_bus_ref_id" in pv_fks:
        op.drop_constraint("fk_passenger_validations_bus_ref_id", "passenger_validations", type_="foreignkey")
    pv_cols = {c["name"] for c in insp.get_columns("passenger_validations")}
    if "bus_ref_id" in pv_cols:
        op.drop_column("passenger_validations", "bus_ref_id")

    if "feds_camera_selection_history" in tables:
        for idx in (
            "uq_feds_sel_hist_open_per_bus",
            "ix_feds_sel_hist_cam_snap",
            "ix_feds_sel_hist_bus_effective",
            "ix_feds_camera_selection_history_selected_camera_id",
            "ix_feds_camera_selection_history_bus_id",
            "ix_feds_camera_selection_history_id",
        ):
            op.execute(f"DROP INDEX IF EXISTS {idx}")
        op.drop_table("feds_camera_selection_history")

    if "feds_camera_selections" in tables:
        op.execute("DROP INDEX IF EXISTS ix_feds_camera_selections_camera_id")
        op.drop_table("feds_camera_selections")

    if "camera_bus_assignments" in tables:
        for idx in (
            "uq_camera_bus_open_per_camera",
            "ix_camera_bus_assignments_cam_snap",
            "ix_camera_bus_assignments_bus_effective",
            "ix_camera_bus_assignments_bus_id",
            "ix_camera_bus_assignments_camera_id",
            "ix_camera_bus_assignments_id",
        ):
            op.execute(f"DROP INDEX IF EXISTS {idx}")
        op.drop_table("camera_bus_assignments")

    cam_uqs = {uq["name"] for uq in insp.get_unique_constraints("cameras")}
    if "uq_cameras_id_bus" in cam_uqs:
        op.drop_constraint("uq_cameras_id_bus", "cameras", type_="unique")
    cam_indexes = {idx["name"] for idx in insp.get_indexes("cameras")}
    if "ix_cameras_bus_id" in cam_indexes:
        op.drop_index("ix_cameras_bus_id", table_name="cameras")
    cam_fks = {fk["name"] for fk in insp.get_foreign_keys("cameras")}
    if "fk_cameras_bus_id" in cam_fks:
        op.drop_constraint("fk_cameras_bus_id", "cameras", type_="foreignkey")
    cam_cols = {c["name"] for c in insp.get_columns("cameras")}
    if "bus_id" in cam_cols:
        op.drop_column("cameras", "bus_id")
