"""Add unique message_id to passenger_validations for idempotent processing.

Revision ID: 0003_passenger_message_id
Revises: 0002_user_camera_admin_scope
Create Date: 2026-12-18
"""
from alembic import op

revision = "0003_passenger_message_id"
down_revision = "0002_user_camera_admin_scope"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE passenger_validations ADD COLUMN IF NOT EXISTS message_id VARCHAR(64)"
    )
    op.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS ix_passenger_validations_message_id "
        "ON passenger_validations (message_id)"
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS ix_passenger_validations_message_id")
    op.execute("ALTER TABLE passenger_validations DROP COLUMN IF EXISTS message_id")
