"""
Canonical 10 global reusable basic camera parameter definitions (native hardware units)
and per-camera hardware capability validation.

Guarantees:
- Exactly 10 reusable definitions total (zero duplicates, zero auto-assignments).
- Native device units (never fakes a uniform 0-100 scale across dissimilar sensors).
- Validates every parameter change against the target camera's real reported
  `hardware_capabilities` JSONB when available, rejecting unsupported controls cleanly.
"""

from __future__ import annotations

from typing import Any, Optional

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.models.camera_parameter import CameraParameter
from app.models.parameter_type import ParameterType

PARAMETER_TYPES: list[dict[str, Any]] = [
    {
        "name": "Integer",
        "control_type": "number",
        "description": "Whole integer hardware camera parameter value.",
        "configuration_schema": {
            "data_type": "integer",
            "minimum": -100,
            "maximum": 3840,
        },
    },
    {
        "name": "Boolean",
        "control_type": "toggle",
        "description": "Boolean on/off hardware camera control.",
        "configuration_schema": {
            "data_type": "boolean",
        },
    },
]

# Exactly 10 global reusable parameter definitions (NOT 10 per camera).
# Global validation_rules represent the union envelope across supported hardware;
# per-camera exact limits live in `cameras.hardware_capabilities`.
TEN_BASIC_PARAMETERS: list[dict[str, Any]] = [
    {
        "name": "Brightness",
        "key": "brightness",
        "description": "Image brightness level in native device units (validated per camera range).",
        "type_name": "Integer",
        "default_value": 0,
        "validation_rules": {"min": -64, "max": 64, "step": 1, "unit": "native"},
        "options": [],
    },
    {
        "name": "Contrast",
        "key": "contrast",
        "description": "Image contrast level in native device units (validated per camera range).",
        "type_name": "Integer",
        "default_value": 0,
        "validation_rules": {"min": 0, "max": 95, "step": 1, "unit": "native"},
        "options": [],
    },
    {
        "name": "Saturation",
        "key": "saturation",
        "description": "Color saturation level in native device units (validated per camera range).",
        "type_name": "Integer",
        "default_value": 64,
        "validation_rules": {"min": 0, "max": 128, "step": 1, "unit": "native"},
        "options": [],
    },
    {
        "name": "Sharpness",
        "key": "sharpness",
        "description": "Edge sharpness level in native device units (validated per camera range).",
        "type_name": "Integer",
        "default_value": 2,
        "validation_rules": {"min": 0, "max": 7, "step": 1, "unit": "native"},
        "options": [],
    },
    {
        "name": "Exposure",
        "key": "exposure",
        "description": "Manual exposure time on DirectShow log2-seconds scale (requires Auto Exposure disabled for lock).",
        "type_name": "Integer",
        "default_value": -6,
        "validation_rules": {"min": -13, "max": -1, "step": 1, "unit": "log2_sec"},
        "options": [],
    },
    {
        "name": "Gain",
        "key": "gain",
        "description": "Sensor gain amplification in native device units (validated per camera range).",
        "type_name": "Integer",
        "default_value": 1,
        "validation_rules": {"min": 0, "max": 100, "step": 1, "unit": "native"},
        "options": [],
    },
    {
        "name": "Frame Rate",
        "key": "frame_rate",
        "description": "Target capture/delivery frame rate in frames per second (software-paced, capped by USB bandwidth).",
        "type_name": "Integer",
        "default_value": 15,
        "validation_rules": {"min": 1, "max": 30, "step": 1, "unit": "fps"},
        "options": [],
    },
    {
        "name": "Resolution Width",
        "key": "resolution_width",
        "description": "Frame width in pixels (validated against camera's discrete supported modes).",
        "type_name": "Integer",
        "default_value": 640,
        "validation_rules": {"min": 320, "max": 1920, "step": 1, "unit": "px"},
        "options": [],
    },
    {
        "name": "Resolution Height",
        "key": "resolution_height",
        "description": "Frame height in pixels (validated against camera's discrete supported modes).",
        "type_name": "Integer",
        "default_value": 480,
        "validation_rules": {"min": 240, "max": 1080, "step": 1, "unit": "px"},
        "options": [],
    },
    {
        "name": "Auto Exposure",
        "key": "auto_exposure",
        "description": "Automatic camera exposure control (True = Auto, False = Manual).",
        "type_name": "Boolean",
        "default_value": True,
        "validation_rules": {"unit": "none"},
        "options": [],
    },
]


def get_hardware_support_info(
    param_key: str,
    capabilities: Optional[dict[str, Any]],
) -> dict[str, Any]:
    """Build honest per-camera hardware capability metadata for one parameter key."""
    caps = capabilities if isinstance(capabilities, dict) else {}
    controls = caps.get("controls") if isinstance(caps.get("controls"), dict) else {}
    ctrl = controls.get(param_key)
    if isinstance(ctrl, dict):
        return {
            "reported": True,
            "supported": bool(ctrl.get("supported", False)),
            "min": ctrl.get("min"),
            "max": ctrl.get("max"),
            "step": ctrl.get("step"),
            "default": ctrl.get("default"),
            "unit": ctrl.get("unit"),
            "control_backend": ctrl.get("backend") or caps.get("control_backend"),
            "discrete_values": ctrl.get("discrete_values"),
            "note": ctrl.get("note"),
        }
    return {
        "reported": False,
        "supported": None,  # Unknown until physical agent reports capabilities
        "min": None,
        "max": None,
        "step": None,
        "default": None,
        "unit": None,
        "control_backend": caps.get("control_backend"),
        "discrete_values": None,
        "note": "Awaiting live hardware capability report from camera agent.",
    }


def validate_value_for_camera(
    value: Any,
    param_key: str,
    param_name: str,
    data_type: Optional[str],
    global_rules: Optional[dict[str, Any]],
    capabilities: Optional[dict[str, Any]],
    paired_values: Optional[dict[str, Any]] = None,
) -> None:
    """Enforce strict type validation plus exact per-camera hardware limits when reported."""
    if data_type == "boolean":
        if not isinstance(value, bool):
            raise HTTPException(status_code=422, detail=f"{param_name} must be true or false")
    elif data_type == "integer":
        if isinstance(value, bool) or not isinstance(value, int):
            raise HTTPException(status_code=422, detail=f"{param_name} must be an integer")
    elif data_type == "number":
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise HTTPException(status_code=422, detail=f"{param_name} must be numeric")

    hw = get_hardware_support_info(param_key, capabilities)
    if hw["reported"] and hw["supported"] is False:
        raise HTTPException(
            status_code=422,
            detail=f"{param_name} is not supported by this camera's hardware",
        )

    if data_type in ("integer", "number"):
        rules = global_rules if isinstance(global_rules, dict) else {}
        minimum = hw["min"] if (hw["reported"] and hw["min"] is not None) else rules.get("min", rules.get("minimum"))
        maximum = hw["max"] if (hw["reported"] and hw["max"] is not None) else rules.get("max", rules.get("maximum"))
        discrete = hw.get("discrete_values")

        if discrete and value not in discrete:
            raise HTTPException(
                status_code=422,
                detail=f"{param_name} must be one of the camera-supported values: {discrete}",
            )
        if minimum is not None and value < minimum:
            raise HTTPException(
                status_code=422,
                detail=f"{param_name} is below this camera's minimum ({minimum})",
            )
        if maximum is not None and value > maximum:
            raise HTTPException(
                status_code=422,
                detail=f"{param_name} exceeds this camera's maximum ({maximum})",
            )

        # Validate combined (resolution_width, resolution_height) pairs against camera discrete_modes
        caps = capabilities if isinstance(capabilities, dict) else {}
        modes = caps.get("discrete_modes")
        if param_key in ("resolution_width", "resolution_height") and isinstance(modes, list) and modes:
            mode_pairs = set()
            for m in modes:
                if isinstance(m, str) and "x" in m.lower():
                    parts = m.lower().split("x", 1)
                    try:
                        mode_pairs.add((int(parts[0]), int(parts[1])))
                    except ValueError:
                        continue
            if mode_pairs and isinstance(paired_values, dict):
                w = value if param_key == "resolution_width" else paired_values.get("resolution_width")
                h = value if param_key == "resolution_height" else paired_values.get("resolution_height")
                if isinstance(w, int) and isinstance(h, int) and (w, h) not in mode_pairs:
                    valid_str = ", ".join(f"{pw}x{ph}" for pw, ph in sorted(mode_pairs))
                    raise HTTPException(
                        status_code=422,
                        detail=f"Resolution {w}x{h} is not supported by this camera. Supported pairs: {valid_str}",
                    )


def seed_ten_basic_parameters(
    db: Session,
    created_by: Optional[int] = None,
) -> dict[str, Any]:
    """
    Idempotently create Integer & Boolean parameter types and the exact 10 global
    reusable basic camera parameters. Never duplicates existing keys and never
    auto-assigns parameters to cameras or users.
    """
    type_map: dict[str, ParameterType] = {}
    created_types: list[str] = []
    for tdef in PARAMETER_TYPES:
        existing_type = db.query(ParameterType).filter(ParameterType.name == tdef["name"]).first()
        if existing_type is None:
            existing_type = ParameterType(
                name=tdef["name"],
                control_type=tdef["control_type"],
                description=tdef["description"],
                configuration_schema=tdef["configuration_schema"],
                is_active=True,
                created_by=created_by,
            )
            db.add(existing_type)
            db.flush()
            created_types.append(tdef["name"])
        type_map[tdef["name"]] = existing_type

    created_params: list[str] = []
    existing_params: list[str] = []
    for pdef in TEN_BASIC_PARAMETERS:
        existing = db.query(CameraParameter).filter(CameraParameter.key == pdef["key"]).first()
        if existing is not None:
            existing_params.append(pdef["key"])
            continue
        param = CameraParameter(
            name=pdef["name"],
            key=pdef["key"],
            description=pdef["description"],
            parameter_type_id=type_map[pdef["type_name"]].id,
            default_value=pdef["default_value"],
            validation_rules=pdef["validation_rules"],
            options=pdef["options"],
            is_active=True,
            created_by=created_by,
        )
        db.add(param)
        created_params.append(pdef["key"])

    db.commit()
    total = db.query(CameraParameter).count()
    return {
        "created_types": created_types,
        "created_parameters": created_params,
        "existing_parameters": existing_params,
        "total_parameters_in_db": total,
    }
