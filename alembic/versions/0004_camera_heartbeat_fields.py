"""Add nullable camera heartbeat, message timestamp, and last_error fields.

Revision ID: 0004_camera_heartbeat_fields
Revises: 0003_passenger_message_id
Create Date: 2026-12-18
"""
from alembic import op

revision = "0004_camera_heartbeat_fields"
down_revision = "0003_passenger_message_id"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE cameras ADD COLUMN IF NOT EXISTS last_heartbeat_at TIMESTAMPTZ")
    op.execute("ALTER TABLE cameras ADD COLUMN IF NOT EXISTS last_message_at TIMESTAMPTZ")
    op.execute("ALTER TABLE cameras ADD COLUMN IF NOT EXISTS last_error VARCHAR(255)")


def downgrade() -> None:
    op.execute("ALTER TABLE cameras DROP COLUMN IF EXISTS last_error")
    op.execute("ALTER TABLE cameras DROP COLUMN IF EXISTS last_message_at")
    op.execute("ALTER TABLE cameras DROP COLUMN IF EXISTS last_heartbeat_at")
