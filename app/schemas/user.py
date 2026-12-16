
from pydantic import BaseModel, Field


class UserRegister(BaseModel):
    username: str = Field(min_length=3, max_length=100)

    password: str = Field(min_length=4)

    full_name: str = Field(min_length=2, max_length=150)

    phone_number: str = Field(
        min_length=10,
        max_length=15
    )

    age: int = Field(ge=18, le=120)


class UserLogin(BaseModel):
    username: str
    password: str


class RefreshRequest(BaseModel):
    refresh_token: str
