"""Shared user validation, serialization, and lifecycle helpers for Super Admin and Admin APIs."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional

from fastapi import HTTPException
from pwdlib import PasswordHash
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.core.password_policy import validate_password_policy
from app.models.refresh_token import RefreshToken
from app.models.user import User

_password_hash = PasswordHash.recommended()


def serialize_user(user: User) -> dict:
    """Return non-sensitive user account payload."""
    return {
        "id": user.id,
        "username": user.username,
        "full_name": user.full_name,
        "phone_number": user.phone_number,
        "age": user.age,
        "role": user.role,
        "is_active": getattr(user, "is_active", True),
        "can_create_inspectors": bool(getattr(user, "can_create_inspectors", False))
        if user.role == "admin"
        else False,
    }


def hash_password(raw_password: str) -> str:
    return _password_hash.hash(raw_password)


def ensure_unique_username(db: Session, username: str, *, exclude_user_id: Optional[int] = None) -> str:
    clean = username.strip()
    if len(clean) < 3:
        raise HTTPException(status_code=422, detail="Username must be at least 3 characters")
    query = db.query(User.id).filter(func.lower(User.username) == clean.lower())
    if exclude_user_id is not None:
        query = query.filter(User.id != exclude_user_id)
    if query.first() is not None:
        raise HTTPException(status_code=409, detail="Username already exists")
    return clean


def ensure_unique_phone(db: Session, phone_number: str, *, exclude_user_id: Optional[int] = None) -> str:
    clean = phone_number.strip()
    if len(clean) < 10 or len(clean) > 15:
        raise HTTPException(status_code=422, detail="Phone number must be between 10 and 15 characters")
    query = db.query(User.id).filter(User.phone_number == clean)
    if exclude_user_id is not None:
        query = query.filter(User.id != exclude_user_id)
    if query.first() is not None:
        raise HTTPException(status_code=409, detail="Phone number already registered")
    return clean


def create_user_record(
    db: Session,
    *,
    username: str,
    password: str,
    full_name: str,
    phone_number: str,
    age: int,
    role: str,
    can_create_inspectors: bool = False,
) -> User:
    clean_username = ensure_unique_username(db, username)
    clean_phone = ensure_unique_phone(db, phone_number)
    validate_password_policy(password, field_name="Password")
    effective_can_create = bool(can_create_inspectors) if role == "admin" else False
    user = User(
        username=clean_username,
        password_hash=hash_password(password),
        full_name=full_name.strip(),
        phone_number=clean_phone,
        age=int(age),
        role=role,
        is_active=True,
        can_create_inspectors=effective_can_create,
    )
    db.add(user)
    db.flush()
    return user


def apply_user_updates(
    db: Session,
    target: User,
    updates: dict,
    *,
    allow_capability_change: bool = False,
) -> list[str]:
    """Apply validated updates to an existing user and return changed field names."""
    changed_fields: list[str] = []
    if "phone_number" in updates and updates["phone_number"] is not None:
        target.phone_number = ensure_unique_phone(db, updates["phone_number"], exclude_user_id=target.id)
        changed_fields.append("phone_number")
    if "full_name" in updates and updates["full_name"] is not None:
        target.full_name = updates["full_name"].strip()
        changed_fields.append("full_name")
    if "age" in updates and updates["age"] is not None:
        target.age = int(updates["age"])
        changed_fields.append("age")
    if "password" in updates and updates["password"]:
        validate_password_policy(updates["password"], field_name="Password")
        target.password_hash = hash_password(updates["password"])
        changed_fields.append("password_reset")
    if allow_capability_change and "can_create_inspectors" in updates and updates["can_create_inspectors"] is not None:
        new_val = bool(updates["can_create_inspectors"]) if target.role == "admin" else False
        if bool(getattr(target, "can_create_inspectors", False)) != new_val:
            target.can_create_inspectors = new_val
            changed_fields.append("can_create_inspectors")
    return changed_fields


def revoke_user_refresh_tokens(db: Session, user_id: int) -> None:
    now = datetime.now(timezone.utc)
    (
        db.query(RefreshToken)
        .filter(RefreshToken.user_id == user_id, RefreshToken.revoked_at.is_(None))
        .update({"revoked_at": now})
    )
