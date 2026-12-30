
from pydantic import BaseModel, Field

from app.core.password_policy import PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH


class UserRegister(BaseModel):
    username: str = Field(min_length=3, max_length=100)

    password: str = Field(min_length=PASSWORD_MIN_LENGTH, max_length=PASSWORD_MAX_LENGTH)

    full_name: str = Field(min_length=2, max_length=150)

    phone_number: str = Field(
        min_length=10,
        max_length=15
    )

    age: int = Field(ge=18, le=120)


class UserLogin(BaseModel):
    username: str = Field(min_length=1, max_length=150)
    password: str = Field(min_length=1, max_length=1024)


class RefreshRequest(BaseModel):
    refresh_token: str = Field(min_length=16, max_length=4096)
