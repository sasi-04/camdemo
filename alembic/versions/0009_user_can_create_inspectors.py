"""Add can_create_inspectors capability flag on users for Admin accounts.

Revision ID: 0009_user_can_create_inspectors
Revises: 0008_user_param_profiles
Create Date: 2026-12-29

Default decision:
- Defaults to FALSE (fail-closed, least privilege) so no existing Admin account
  silently gains Inspector-creation rights during migration.
- Existing Admins retain full access to manage existing Inspector accounts.
- Super Admin explicitly grants/revokes `can_create_inspectors` per Admin account.
"""
from alembic import op
import sqlalchemy as sa

revision = "0009_user_can_create_inspectors"
down_revision = "0008_user_param_profiles"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    cols = {c["name"] for c in insp.get_columns("users")}
    if "can_create_inspectors" not in cols:
        op.add_column(
            "users",
            sa.Column(
                "can_create_inspectors",
                sa.Boolean(),
                nullable=False,
                server_default=sa.text("false"),
            ),
        )


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    cols = {c["name"] for c in insp.get_columns("users")}
    if "can_create_inspectors" in cols:
        op.drop_column("users", "can_create_inspectors")
