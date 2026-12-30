"""Create inspector_invitations table for hashed one-time password setup tokens.

Revision ID: 0014_inspector_invitations
Revises: 0013_inspector_fleet_scoping
Create Date: 2026-12-29
"""
from alembic import op
import sqlalchemy as sa

revision = "0014_inspector_invitations"
down_revision = "0013_inspector_fleet_scoping"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if "inspector_invitations" not in set(insp.get_table_names()):
        op.create_table(
            "inspector_invitations",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column(
                "user_id",
                sa.Integer(),
                sa.ForeignKey("users.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("token_hash", sa.String(length=64), nullable=False),
            sa.Column(
                "created_by",
                sa.Integer(),
                sa.ForeignKey("users.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column(
                "created_at",
                sa.DateTime(timezone=True),
                nullable=False,
                server_default=sa.func.now(),
            ),
            sa.UniqueConstraint("token_hash", name="uq_inspector_invitations_token_hash"),
        )
        op.create_index("ix_inspector_invitations_id", "inspector_invitations", ["id"], unique=False)
        op.create_index("ix_inspector_invitations_user_id", "inspector_invitations", ["user_id"], unique=False)
        op.create_index("ix_inspector_invitations_token_hash", "inspector_invitations", ["token_hash"], unique=True)


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if "inspector_invitations" in set(insp.get_table_names()):
        for idx in (
            "ix_inspector_invitations_token_hash",
            "ix_inspector_invitations_user_id",
            "ix_inspector_invitations_id",
        ):
            op.execute(f"DROP INDEX IF EXISTS {idx}")
        op.drop_table("inspector_invitations")
