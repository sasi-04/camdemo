
import ipaddress
from typing import Any, Optional, Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from app.core.password_policy import PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH


# ==========================================
# 1. USER MANAGEMENT
# ==========================================

class ManagedUserCreate(BaseModel):
    username: str = Field(min_length=3, max_length=100)
    password: str = Field(min_length=PASSWORD_MIN_LENGTH, max_length=PASSWORD_MAX_LENGTH)
    full_name: str = Field(min_length=2, max_length=150)
    phone_number: str = Field(min_length=10, max_length=15)
    age: int = Field(ge=18, le=120)
    role: Literal["admin", "user"]
    can_create_inspectors: bool = False


class ManagedUserUpdate(BaseModel):
    full_name: Optional[str] = Field(
        default=None, min_length=2, max_length=150
    )
    phone_number: Optional[str] = Field(
        default=None, min_length=10, max_length=15
    )
    age: Optional[int] = Field(default=None, ge=18, le=120)
    password: Optional[str] = Field(default=None, min_length=PASSWORD_MIN_LENGTH, max_length=PASSWORD_MAX_LENGTH)
    can_create_inspectors: Optional[bool] = None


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
    access_level: Literal["edit", "view", "none"]


class CameraParameterPermissionItem(BaseModel):
    parameter_id: int = Field(gt=0)
    access_level: Literal["edit", "view", "none"]


class BulkCameraParameterPermissionUpdate(BaseModel):
    user_id: int = Field(gt=0)
    camera_id: int = Field(gt=0)
    permissions: list[CameraParameterPermissionItem] = Field(default_factory=list)
    replace_all: bool = False

    @model_validator(mode="after")
    def validate_permissions_non_empty_unless_replace(self) -> "BulkCameraParameterPermissionUpdate":
        if not self.replace_all and len(self.permissions) == 0:
            raise ValueError("permissions must contain at least 1 item unless replace_all is true")
        return self


# ==========================================
# 6. CAMERA PARAMETER VALUES
# ==========================================

class CameraParameterValueUpdate(BaseModel):
    value: Any


# ==========================================
# 7. CAMERA MANAGEMENT
# ==========================================

def _validate_ip(v: Optional[str]) -> Optional[str]:
    if v is None:
        return None
    cleaned = v.strip()
    if not cleaned:
        return None
    ipaddress.ip_address(cleaned)
    return cleaned


def _validate_stream_url(v: Optional[str]) -> Optional[str]:
    if v is None:
        return None
    cleaned = v.strip()
    if not cleaned:
        return None
    if not cleaned.startswith(("rtsp://", "rtsps://", "http://", "https://")) or len(cleaned) < 10:
        raise ValueError("Stream URL must start with rtsp://, rtsps://, http://, or https://")
    return cleaned


class CameraCreate(BaseModel):
    camera_name: str = Field(min_length=2, max_length=80)
    ip_address: Optional[str] = Field(default=None, max_length=45)
    stream_url: Optional[str] = Field(default=None, max_length=255)
    device_identifier: Optional[str] = Field(default=None, max_length=255)
    device_type: Optional[str] = Field(default=None, max_length=40)
    source_type: Literal["integrated", "usb", "ip_rtsp", "ip_onvif"] = "usb"
    connection_method: Literal["agent_relay", "onvif", "rtsp", "http"] = "agent_relay"
    transport_mode: Literal["relay", "http"] = "relay"
    network_port: Optional[int] = Field(default=None, ge=1, le=65535)
    rtsp_path: Optional[str] = Field(default=None, max_length=255)
    onvif_port: Optional[int] = Field(default=None, ge=1, le=65535)
    # Write-only IP camera credentials (encrypted at rest; NEVER returned in API responses)
    username: Optional[str] = Field(default=None, max_length=128)
    password: Optional[str] = Field(default=None, max_length=256)
    rtsp_url: Optional[str] = Field(default=None, max_length=512)
    is_active: bool = True
    is_online: bool = False
    initial_lifecycle_status: Optional[
        Literal["DRAFT", "CONNECTING", "ONLINE_PENDING_VERIFICATION", "VERIFIED", "ACTIVE"]
    ] = None

    @field_validator("ip_address")
    @classmethod
    def check_ip(cls, v: Optional[str]) -> Optional[str]:
        return _validate_ip(v)

    @field_validator("stream_url")
    @classmethod
    def check_stream_url(cls, v: Optional[str]) -> Optional[str]:
        return _validate_stream_url(v)

    @field_validator("rtsp_url")
    @classmethod
    def check_rtsp_url(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        cleaned = v.strip()
        if not cleaned:
            return None
        if not cleaned.startswith(("rtsp://", "rtsps://")):
            raise ValueError("IP RTSP URL must start with rtsp:// or rtsps://")
        return cleaned

    @field_validator("device_identifier")
    @classmethod
    def normalize_device_identifier(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        cleaned = v.strip().lower()
        return cleaned or None


class CameraUpdate(BaseModel):
    camera_name: Optional[str] = Field(default=None, min_length=2, max_length=80)
    ip_address: Optional[str] = Field(default=None, max_length=45)
    stream_url: Optional[str] = Field(default=None, max_length=255)
    device_identifier: Optional[str] = Field(default=None, max_length=255)
    device_type: Optional[str] = Field(default=None, max_length=40)
    source_type: Optional[Literal["integrated", "usb", "ip_rtsp", "ip_onvif"]] = None
    connection_method: Optional[Literal["agent_relay", "onvif", "rtsp", "http"]] = None
    transport_mode: Optional[Literal["relay", "http"]] = None
    network_port: Optional[int] = Field(default=None, ge=1, le=65535)
    rtsp_path: Optional[str] = Field(default=None, max_length=255)
    onvif_port: Optional[int] = Field(default=None, ge=1, le=65535)
    username: Optional[str] = Field(default=None, max_length=128)
    password: Optional[str] = Field(default=None, max_length=256)
    rtsp_url: Optional[str] = Field(default=None, max_length=512)
    is_active: Optional[bool] = None
    is_online: Optional[bool] = None

    @field_validator("ip_address")
    @classmethod
    def check_ip(cls, v: Optional[str]) -> Optional[str]:
        return _validate_ip(v)

    @field_validator("stream_url")
    @classmethod
    def check_stream_url(cls, v: Optional[str]) -> Optional[str]:
        return _validate_stream_url(v)

    @field_validator("device_identifier")
    @classmethod
    def normalize_device_identifier(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        cleaned = v.strip().lower()
        return cleaned or None


class CameraStatusUpdate(BaseModel):
    is_online: bool


class CameraLifecycleRequest(BaseModel):
    lifecycle_status: Literal[
        "DRAFT",
        "CONNECTING",
        "ONLINE_PENDING_VERIFICATION",
        "VERIFIED",
        "ACTIVE",
        "ASSIGNED",
        "OFFLINE",
        "CONNECTION_ERROR",
        "DEACTIVATED",
        "REVOKED",
    ]
    note: Optional[str] = Field(default=None, max_length=250)


class RtspTestRequest(BaseModel):
    ip_address: Optional[str] = Field(default=None, max_length=45)
    network_port: int = Field(default=554, ge=1, le=65535)
    rtsp_path: str = Field(default="/stream1", max_length=255)
    username: Optional[str] = Field(default=None, max_length=128)
    password: Optional[str] = Field(default=None, max_length=256)
    rtsp_url: Optional[str] = Field(default=None, max_length=512)
    camera_id: Optional[int] = Field(default=None, gt=0)

    @field_validator("ip_address")
    @classmethod
    def check_ip(cls, v: Optional[str]) -> Optional[str]:
        return _validate_ip(v)


class RegisterDiscoveredCameraRequest(BaseModel):
    camera_name: str = Field(min_length=2, max_length=80)
    device_identifier: str = Field(min_length=3, max_length=255)
    source_type: Literal["integrated", "usb", "ip_onvif"] = "usb"
    device_type: Optional[str] = Field(default=None, max_length=40)
    ip_address: Optional[str] = Field(default=None, max_length=45)
    onvif_port: Optional[int] = Field(default=None, ge=1, le=65535)
    rtsp_path: Optional[str] = Field(default=None, max_length=255)
    username: Optional[str] = Field(default=None, max_length=128)
    password: Optional[str] = Field(default=None, max_length=256)

    @field_validator("device_identifier")
    @classmethod
    def norm_id(cls, v: str) -> str:
        return v.strip().lower()


class AdminCameraAllocationRequest(BaseModel):
    camera_ids: list[int] = Field(default_factory=list)
