"""
Isolated per-user JPEG frame transformation pipeline.

Guarantees:
- Never mutates the original shared camera frame bytes.
- Applies personal visual overrides (`brightness`, `contrast`, `saturation`, `sharpness`)
  independently per user without touching shared physical camera hardware.
- Shared hardware-only parameters (`exposure`, `gain`, `frame_rate`, `resolution_width`,
  `resolution_height`, `auto_exposure`) are strictly administrator-controlled.
"""

from __future__ import annotations

import io
import json
import logging
from typing import Any, Optional

logger = logging.getLogger(__name__)

USER_OVERRIDABLE_VISUAL_KEYS: frozenset[str] = frozenset({
    "brightness",
    "contrast",
    "saturation",
    "sharpness",
})

SHARED_HARDWARE_KEYS: frozenset[str] = frozenset({
    "exposure",
    "gain",
    "frame_rate",
    "resolution_width",
    "resolution_height",
    "auto_exposure",
})

_FALLBACK_RANGES: dict[str, tuple[float, float, float]] = {
    "brightness": (-64.0, 64.0, 0.0),
    "contrast": (0.0, 95.0, 32.0),
    "saturation": (0.0, 128.0, 64.0),
    "sharpness": (0.0, 7.0, 2.0),
}

try:
    from PIL import Image, ImageEnhance
    _PIL_AVAILABLE = True
except Exception:  # pragma: no cover - graceful fallback when Pillow missing
    Image = None  # type: ignore[assignment]
    ImageEnhance = None  # type: ignore[assignment]
    _PIL_AVAILABLE = False


def is_visual_processor_available() -> bool:
    return _PIL_AVAILABLE


def profile_signature(profile: Optional[dict[str, Any]]) -> str:
    if not profile:
        return ""
    filtered = {
        k: v
        for k, v in sorted(profile.items())
        if k in USER_OVERRIDABLE_VISUAL_KEYS and v is not None
    }
    if not filtered:
        return ""
    return json.dumps(filtered, sort_keys=True, separators=(",", ":"))


def _compute_enhancement_factor(
    key: str,
    value: Any,
    capabilities: Optional[dict[str, Any]],
) -> Optional[float]:
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None

    controls = (capabilities or {}).get("controls") if isinstance(capabilities, dict) else {}
    spec = controls.get(key) if isinstance(controls, dict) else None
    fb_min, fb_max, fb_def = _FALLBACK_RANGES.get(key, (0.0, 100.0, 50.0))

    if isinstance(spec, dict) and spec.get("min") is not None and spec.get("max") is not None:
        mn = float(spec["min"])
        mx = float(spec["max"])
        df = float(spec["default"]) if spec.get("default") is not None else (mn + mx) / 2.0
    else:
        mn, mx, df = fb_min, fb_max, fb_def

    half_span = max(1.0, (mx - mn) / 2.0)
    delta = max(-1.0, min(1.0, (num - df) / half_span))

    if key == "sharpness":
        return max(0.0, min(3.0, 1.0 + delta * 1.5))
    return max(0.1, min(2.2, 1.0 + delta * 0.85))


def transform_jpeg_for_profile(
    jpeg_bytes: bytes,
    profile: Optional[dict[str, Any]],
    capabilities: Optional[dict[str, Any]] = None,
) -> tuple[bytes, bool]:
    """
    Return `(processed_jpeg_bytes, was_transformed)` without mutating `jpeg_bytes`.
    """
    if not jpeg_bytes or not profile or not _PIL_AVAILABLE:
        return jpeg_bytes, False

    overrides = {
        k: v
        for k, v in profile.items()
        if k in USER_OVERRIDABLE_VISUAL_KEYS and v is not None
    }
    if not overrides:
        return jpeg_bytes, False

    try:
        with Image.open(io.BytesIO(jpeg_bytes)) as src:
            img = src.convert("RGB")
            changed = False

            if "brightness" in overrides:
                factor = _compute_enhancement_factor("brightness", overrides["brightness"], capabilities)
                if factor is not None and abs(factor - 1.0) > 0.01:
                    img = ImageEnhance.Brightness(img).enhance(factor)
                    changed = True

            if "contrast" in overrides:
                factor = _compute_enhancement_factor("contrast", overrides["contrast"], capabilities)
                if factor is not None and abs(factor - 1.0) > 0.01:
                    img = ImageEnhance.Contrast(img).enhance(factor)
                    changed = True

            if "saturation" in overrides:
                factor = _compute_enhancement_factor("saturation", overrides["saturation"], capabilities)
                if factor is not None and abs(factor - 1.0) > 0.01:
                    img = ImageEnhance.Color(img).enhance(factor)
                    changed = True

            if "sharpness" in overrides:
                factor = _compute_enhancement_factor("sharpness", overrides["sharpness"], capabilities)
                if factor is not None and abs(factor - 1.0) > 0.01:
                    img = ImageEnhance.Sharpness(img).enhance(factor)
                    changed = True

            if not changed:
                return jpeg_bytes, False

            out = io.BytesIO()
            img.save(out, format="JPEG", quality=78, optimize=False)
            return out.getvalue(), True
    except Exception:
        logger.debug("Per-user frame transform failed; returning untouched raw frame", exc_info=True)
        return jpeg_bytes, False
