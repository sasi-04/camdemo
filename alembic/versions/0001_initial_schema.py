"""Initial schema baseline.

Revision ID: 0001_initial_schema
Revises:
Create Date: 2026-12-17
"""
from alembic import op
import sqlalchemy as sa

from app.db.database import Base

revision = "0001_initial_schema"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    existing = set(inspector.get_table_names())
    if "users" not in existing:
        Base.metadata.create_all(bind=bind)


def downgrade() -> None:
    pass
