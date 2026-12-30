"""Pydantic schemas for Super Admin fleet management APIs (Phase 2C)."""

from __future__ import annotations

from typing import Any, Literal, Optional

from pydantic import BaseModel, Field, field_validator

from app.models.validator_device import normalize_mac_address


# ---------------------------------------------------------------------------
# Route Master (unified Route ID / Agency ID)
# ---------------------------------------------------------------------------

class RouteCreate(BaseModel):
    route_id: str = Field(min_length=1, max_length=64)
    route_name: Optional[str] = Field(default=None, max_length=150)
    description: Optional[str] = Field(default=None, max_length=500)
    origin_location: Optional[str] = Field(default=None, max_length=150)
    destination_location: Optional[str] = Field(default=None, max_length=150)
    metadata_json: dict[str, Any] = Field(default_factory=dict)

    @field_validator("route_id")
    @classmethod
    def clean_route_id(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Route ID cannot be blank")
        return cleaned


class RouteUpdate(BaseModel):
    route_name: Optional[str] = Field(default=None, max_length=150)
    description: Optional[str] = Field(default=None, max_length=500)
    origin_location: Optional[str] = Field(default=None, max_length=150)
    destination_location: Optional[str] = Field(default=None, max_length=150)
    metadata_json: Optional[dict[str, Any]] = None


class RouteStatusUpdate(BaseModel):
    status: Literal["active", "inactive", "archived"]


# ---------------------------------------------------------------------------
# Bus Management
# ---------------------------------------------------------------------------

class BusCreate(BaseModel):
    bus_id: str = Field(min_length=1, max_length=32)
    registration_number: Optional[str] = Field(default=None, max_length=64)
    current_route_id: Optional[int] = Field(default=None, ge=1)
    fleet_metadata: dict[str, Any] = Field(default_factory=dict)
    reason: Optional[str] = Field(default=None, max_length=255)

    @field_validator("bus_id")
    @classmethod
    def clean_bus_id(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Bus ID cannot be blank")
        return cleaned

    @field_validator("registration_number")
    @classmethod
    def clean_reg(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


class BusUpdate(BaseModel):
    registration_number: Optional[str] = Field(default=None, max_length=64)
    fleet_metadata: Optional[dict[str, Any]] = None

    @field_validator("registration_number")
    @classmethod
    def clean_reg(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


class BusRouteAssignRequest(BaseModel):
    route_pk: Optional[int] = Field(default=None, ge=1)
    reason: Optional[str] = Field(default=None, max_length=255)


class BusStatusUpdate(BaseModel):
    status: Literal["configuring", "ready", "active", "maintenance", "inactive", "retired"]
    reason: Optional[str] = Field(default=None, max_length=255)


# ---------------------------------------------------------------------------
# Validator Devices
# ---------------------------------------------------------------------------

class ValidatorCreate(BaseModel):
    mac_address: str = Field(min_length=12, max_length=32)
    bus_pk: Optional[int] = Field(default=None, ge=1)
    serial_number: Optional[str] = Field(default=None, max_length=100)
    status: Literal["active", "offline", "maintenance", "decommissioned"] = "active"
    is_active: bool = True
    metadata_json: dict[str, Any] = Field(default_factory=dict)

    @field_validator("mac_address")
    @classmethod
    def canonical_mac(cls, value: str) -> str:
        return normalize_mac_address(value)

    @field_validator("serial_number")
    @classmethod
    def clean_serial(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


class ValidatorUpdate(BaseModel):
    bus_pk: Optional[int] = Field(default=None, ge=1)
    clear_bus: bool = False
    serial_number: Optional[str] = Field(default=None, max_length=100)
    status: Optional[Literal["active", "offline", "maintenance", "decommissioned"]] = None
    metadata_json: Optional[dict[str, Any]] = None

    @field_validator("serial_number")
    @classmethod
    def clean_serial(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


class DeviceActiveUpdate(BaseModel):
    is_active: bool
    reason: Optional[str] = Field(default=None, max_length=255)


# ---------------------------------------------------------------------------
# Jetson Devices
# ---------------------------------------------------------------------------

class JetsonCreate(BaseModel):
    jetson_device_id: str = Field(min_length=1, max_length=128)
    bus_pk: Optional[int] = Field(default=None, ge=1)
    validator_device_id: Optional[int] = Field(default=None, ge=1)
    connectivity_status: Literal["online", "offline", "degraded", "unknown"] = "unknown"
    is_active: bool = True
    metadata_json: dict[str, Any] = Field(default_factory=dict)

    @field_validator("jetson_device_id")
    @classmethod
    def clean_jetson_id(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Jetson Device ID cannot be blank")
        return cleaned


class JetsonUpdate(BaseModel):
    bus_pk: Optional[int] = Field(default=None, ge=1)
    clear_bus: bool = False
    validator_device_id: Optional[int] = Field(default=None, ge=1)
    clear_validator: bool = False
    connectivity_status: Optional[Literal["online", "offline", "degraded", "unknown"]] = None
    metadata_json: Optional[dict[str, Any]] = None


# ---------------------------------------------------------------------------
# Camera-to-Bus & FEDS Selection
# ---------------------------------------------------------------------------

class CameraBusAssignRequest(BaseModel):
    bus_pk: Optional[int] = Field(default=None, ge=1)
    reason: Optional[str] = Field(default=None, max_length=255)


class FedsCameraSelectRequest(BaseModel):
    camera_id: int = Field(ge=1)
    reason: Optional[str] = Field(default=None, max_length=255)
