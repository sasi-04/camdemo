
from datetime import datetime, timezone

import jwt

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy.orm import Session
from pwdlib import PasswordHash

from app.dependencies import get_db, get_current_user
from app.models.user import User
from app.models.refresh_token import RefreshToken
from app.schemas.user import UserRegister, UserLogin, RefreshRequest
from app.core.config import settings
from app.core.security import (
    create_access_token,
    create_refresh_token
)
from app.core.rate_limiter import check_rate_limit, get_verified_client_ip, hash_identity, rate_limit_response


router = APIRouter()
password_hash = PasswordHash.recommended()


# ==========================================
# 1. REGISTER
# ==========================================

@router.post("/register")
def register(
    request: Request,
    data: UserRegister,
    db: Session = Depends(get_db)
):
    existing_user = db.query(User).filter(
        User.username == data.username
    ).first()

    if existing_user:
        raise HTTPException(
            status_code=409,
            detail="Username already exists"
        )

    existing_phone = db.query(User).filter(
        User.phone_number == data.phone_number
    ).first()

    if existing_phone:
        raise HTTPException(
            status_code=409,
            detail="Phone number already registered"
        )

    new_user = User(
        username=data.username,
        password_hash=password_hash.hash(data.password),
        full_name=data.full_name,
        phone_number=data.phone_number,
        age=data.age,
        role="user"
    )

    db.add(new_user)
    db.commit()
    db.refresh(new_user)

    return {
        "message": "Registration successful",
        "user": {
            "id": new_user.id,
            "username": new_user.username,
            "full_name": new_user.full_name,
            "phone_number": new_user.phone_number,
            "age": new_user.age,
            "role": new_user.role
        }
    }


# ==========================================
# 2. LOGIN
# ==========================================

@router.post("/login")
def login(
    request: Request,
    data: UserLogin,
    db: Session = Depends(get_db)
):
    client_ip = get_verified_client_ip(request)
    username_norm = (data.username or "").strip().lower()
    allowed, retry_after = check_rate_limit(
        "login_user",
        hash_identity(f"{client_ip}:{username_norm}"),
        settings.RATE_LIMIT_LOGIN_USER_PER_MIN,
        60,
    )
    if not allowed:
        return rate_limit_response(retry_after)

    user = db.query(User).filter(
        User.username == data.username
    ).first()

    if not user or not password_hash.verify(
        data.password,
        user.password_hash
    ):
        raise HTTPException(
            status_code=401,
            detail="Invalid username or password"
        )

    if getattr(user, "is_active", True) is False:
        raise HTTPException(
            status_code=403,
            detail="User account is deactivated"
        )

    access_token = create_access_token(user.id)
    refresh_token = create_refresh_token(user.id)

    try:
        payload = jwt.decode(
            refresh_token,
            settings.JWT_SECRET,
            algorithms=["HS256"],
            options={"require": ["sub", "jti", "exp", "type"]}
        )

        token_record = RefreshToken(
            user_id=user.id,
            jti=payload["jti"],
            expires_at=datetime.fromtimestamp(
                payload["exp"],
                tz=timezone.utc
            )
        )

        db.add(token_record)
        db.commit()

    except Exception:
        db.rollback()
        raise

    return {
        "message": "Login successful",
        "user_id": user.id,
        "username": user.username,
        "role": user.role,
        "token_type": "bearer",
        "access_token": access_token,
        "refresh_token": refresh_token,
        "expires_in": settings.ACCESS_TOKEN_EXPIRE_MINUTES * 60
    }


# ==========================================
# 3. REFRESH TOKEN
# ==========================================

@router.post("/refresh")
def refresh(
    request: Request,
    data: RefreshRequest,
    db: Session = Depends(get_db)
):
    # Verify refresh token
    try:
        payload = jwt.decode(
            data.refresh_token,
            settings.JWT_SECRET,
            algorithms=["HS256"],
            options={"require": ["sub", "jti", "exp", "type"]}
        )

    except jwt.ExpiredSignatureError:
        raise HTTPException(
            status_code=401,
            detail="Refresh token has expired. Please login again."
        )

    except jwt.InvalidTokenError:
        raise HTTPException(
            status_code=401,
            detail="Invalid refresh token. Please login again."
        )

    # Check token type
    if payload.get("type") != "refresh":
        raise HTTPException(
            status_code=401,
            detail="You must provide a refresh token, not an access token."
        )

    try:
        user_id = int(payload["sub"])
        token_id = payload["jti"]
    except (KeyError, TypeError, ValueError):
        raise HTTPException(
            status_code=401,
            detail="Invalid refresh token data."
        )

    # Find the refresh session in PostgreSQL
    old_token = db.query(RefreshToken).filter(
        RefreshToken.jti == token_id,
        RefreshToken.user_id == user_id
    ).with_for_update().first()

    if not old_token:
        raise HTTPException(
            status_code=401,
            detail="Refresh session not found. Please login again."
        )

    if old_token.revoked_at is not None:
        raise HTTPException(
            status_code=401,
            detail="Refresh token already used or revoked."
        )

    now = datetime.now(timezone.utc)

    old_expiry = old_token.expires_at

    if old_expiry.tzinfo is None:
        old_expiry = old_expiry.replace(tzinfo=timezone.utc)

    if old_expiry <= now:
        raise HTTPException(
            status_code=401,
            detail="Refresh session expired. Please login again."
        )

    user = db.query(User).filter(
        User.id == user_id
    ).first()

    if not user:
        raise HTTPException(
            status_code=401,
            detail="User not found."
        )

    if getattr(user, "is_active", True) is False:
        raise HTTPException(
            status_code=403,
            detail="User account is deactivated."
        )

    # Revoke old refresh token
    old_token.revoked_at = now

    # Generate new tokens
    new_access_token = create_access_token(user.id)
    new_refresh_token = create_refresh_token(user.id)

    new_payload = jwt.decode(
        new_refresh_token,
        settings.JWT_SECRET,
        algorithms=["HS256"]
    )

    new_token_record = RefreshToken(
        user_id=user.id,
        jti=new_payload["jti"],
        expires_at=datetime.fromtimestamp(
            new_payload["exp"],
            tz=timezone.utc
        )
    )

    db.add(new_token_record)

    try:
        db.commit()
    except Exception:
        db.rollback()
        raise

    return {
        "message": "Tokens refreshed successfully",
        "token_type": "bearer",
        "access_token": new_access_token,
        "refresh_token": new_refresh_token,
        "expires_in": settings.ACCESS_TOKEN_EXPIRE_MINUTES * 60
    }


# ==========================================
# 4. LOGOUT
# ==========================================

from app.services.camera_relay import camera_relay_hub
from app.services.cloudflare_stream import stream_token_store

@router.post("/logout")
async def logout(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    now = datetime.now(timezone.utc)

    active_tokens = db.query(RefreshToken).filter(
        RefreshToken.user_id == current_user.id,
        RefreshToken.revoked_at.is_(None)
    ).all()

    for token in active_tokens:
        token.revoked_at = now

    db.commit()
    stream_token_store.revoke(user_id=current_user.id)
    await camera_relay_hub.disconnect_user_camera_viewers(current_user.id)

    return {
        "message": "Logout successful",
        "detail": "All refresh sessions have been revoked"
    }
