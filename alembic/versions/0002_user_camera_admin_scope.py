"""Add user active flag, camera connection/status fields, and admin camera scope.

Revision ID: 0002_user_camera_admin_scope
Revises: 0001_initial_schema
Create Date: 2026-12-17
"""
from alembic import op
import sqlalchemy as sa

revision = "0002_user_camera_admin_scope"
down_revision = "0001_initial_schema"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE users ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE")
    op.execute("ALTER TABLE cameras ADD COLUMN IF NOT EXISTS ip_address VARCHAR(45)")
    op.execute("ALTER TABLE cameras ADD COLUMN IF NOT EXISTS stream_url VARCHAR(255)")
    op.execute("ALTER TABLE cameras ADD COLUMN IF NOT EXISTS is_online BOOLEAN NOT NULL DEFAULT TRUE")
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS admin_camera_assignments (
            id SERIAL PRIMARY KEY,
            admin_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            camera_id INTEGER NOT NULL REFERENCES cameras(id) ON DELETE CASCADE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT uq_admin_camera_assignment UNIQUE (admin_id, camera_id)
        )
        """
    )


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS admin_camera_assignments")
