"""Centralized password policy enforced across user creation, resets, invitations, and changes."""

from __future__ import annotations

from fastapi import HTTPException

PASSWORD_MIN_LENGTH = 12
PASSWORD_MAX_LENGTH = 128
PASSWORD_POLICY_MESSAGE = (
    f"Password must be between {PASSWORD_MIN_LENGTH} and {PASSWORD_MAX_LENGTH} characters."
)


def validate_password_policy(password: str | None, *, field_name: str = "Password") -> str:
    """Validate newly created or changed passwords without logging or echoing secret values."""
    if password is None or not isinstance(password, str):
        raise HTTPException(
            status_code=422,
            detail=f"{field_name} must be between {PASSWORD_MIN_LENGTH} and {PASSWORD_MAX_LENGTH} characters.",
        )
    if len(password) < PASSWORD_MIN_LENGTH or len(password) > PASSWORD_MAX_LENGTH:
        raise HTTPException(
            status_code=422,
            detail=f"{field_name} must be between {PASSWORD_MIN_LENGTH} and {PASSWORD_MAX_LENGTH} characters.",
        )
    return password
