
from typing import Any, Optional, Literal

from pydantic import BaseModel, Field


# ==========================================
# 1. USER MANAGEMENT
# ==========================================

class ManagedUserCreate(BaseModel):
    username: str = Field(min_length=3, max_length=100)
    password: str = Field(min_length=4)
    full_name: str = Field(min_length=2, max_length=150)
    phone_number: str = Field(min_length=10, max_length=15)
    age: int = Field(ge=18, le=120)
    role: Literal["admin", "user"]


class ManagedUserUpdate(BaseModel):
    full_name: Optional[str] = Field(
        default=None, min_length=2, max_length=150
    )
    phone_number: Optional[str] = Field(
        default=None, min_length=10, max_length=15
    )
    age: Optional[int] = Field(default=None, ge=18, le=120)
    password: Optional[str] = Field(default=None, min_length=4)


# ==========================================
# 2. DYNAMIC PARAMETER TYPES
# ==========================================

class ParameterTypeCreate(BaseModel):
    name: str = Field(min_length=2, max_length=100)
    control_type: str = Field(min_length=2, max_length=50)
    description: Optional[str] = Field(default=None, max_length=500)
    configuration_schema: dict[str, Any] = Field(default_factory=dict)


class ParameterTypeUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=2, max_length=100)
    control_type: Optional[str] = Field(
        default=None, min_length=2, max_length=50
    )
    description: Optional[str] = Field(default=None, max_length=500)
    configuration_schema: Optional[dict[str, Any]] = None
    is_active: Optional[bool] = None


# ==========================================
# 3. CAMERA PARAMETER DEFINITIONS
# ==========================================

class CameraParameterCreate(BaseModel):
    name: str = Field(min_length=2, max_length=150)
    key: str = Field(min_length=2, max_length=150)
    description: Optional[str] = Field(default=None, max_length=500)
    parameter_type_id: int = Field(gt=0)
    default_value: Any = None
    validation_rules: dict[str, Any] = Field(default_factory=dict)
    options: list[Any] = Field(default_factory=list)


class CameraParameterUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=2, max_length=150)
    description: Optional[str] = Field(default=None, max_length=500)
    parameter_type_id: Optional[int] = Field(default=None, gt=0)
    default_value: Any = None
    validation_rules: Optional[dict[str, Any]] = None
    options: Optional[list[Any]] = None
    is_active: Optional[bool] = None


# ==========================================
# 4. ROLE-LEVEL PARAMETER POLICIES
# ==========================================

class ParameterPolicyUpdate(BaseModel):
    role: Literal["admin", "user"]
    can_view: bool
    can_edit: bool


class BulkParameterPolicyUpdate(BaseModel):
    parameter_ids: list[int] = Field(min_length=1)
    role: Literal["admin"] = "admin"
    can_view: bool = True
    can_edit: bool


class AdminEditPolicySync(BaseModel):
    editable_parameter_ids: list[int] = Field(default_factory=list)


# ==========================================
# 5. CAMERA-SPECIFIC USER PERMISSIONS
# ==========================================

class CameraParameterPermissionUpdate(BaseModel):
    user_id: int = Field(gt=0)
    camera_id: int = Field(gt=0)
    parameter_id: int = Field(gt=0)
    access_level: Literal["view", "none"]


class CameraParameterPermissionItem(BaseModel):
    parameter_id: int = Field(gt=0)
    access_level: Literal["view", "none"]


class BulkCameraParameterPermissionUpdate(BaseModel):
    user_id: int = Field(gt=0)
    camera_id: int = Field(gt=0)
    permissions: list[CameraParameterPermissionItem] = Field(min_length=1)


# ==========================================
# 6. CAMERA PARAMETER VALUES
# ==========================================

class CameraParameterValueUpdate(BaseModel):
    value: Any


# ==========================================
# 7. CAMERA MANAGEMENT
# ==========================================

class CameraCreate(BaseModel):
    camera_name: str = Field(min_length=2, max_length=50)
    is_active: bool = True
