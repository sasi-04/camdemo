
from sqlalchemy import Boolean, Column, Integer, String

from app.db.database import Base


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True)

    username = Column(
        String(100),
        unique=True,
        nullable=False
    )

    password_hash = Column(
        String(255),
        nullable=False
    )

    full_name = Column(
        String(150),
        nullable=False
    )

    phone_number = Column(
        String(15),
        unique=True,
        nullable=False
    )

    age = Column(
        Integer,
        nullable=False
    )

    role = Column(
        String(20),
        nullable=False,
        default="user",
        server_default="user"
    )

    is_active = Column(
        Boolean,
        nullable=False,
        default=True,
        server_default="true"
    )

    # Super Admin-controlled capability allowing an Admin account to create Inspector ('user') accounts.
    # Defaults to False (fail-closed) so existing Admins do not silently gain creation privilege.
    can_create_inspectors = Column(
        Boolean,
        nullable=False,
        default=False,
        server_default="false"
    )
