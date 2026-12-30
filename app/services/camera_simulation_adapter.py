"""
Explicit local-demonstration camera simulation acknowledgement adapter.

SAFETY GUARANTEES:
- Strictly disabled unless `settings.DEMO_SIMULATION_ENABLED` is explicitly `True`.
- Strictly restricted to cameras with `transport_mode == 'simulation'` AND
  `device_identifier` starting with `'demo-sim:'`.
- NEVER runs for real physical/relay/RTSP/ONVIF cameras.
- Every response clearly sets `simulated=True`, `hardware_applied=False`, and
  `status='simulated_ack'` so simulated ACKs are never misrepresented as real telemetry.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from app.core.config import settings

DEMO_SIM_PREFIX = "demo-sim:"


def is_simulation_camera(
    *,
    transport_mode: str | None,
    device_identifier: str | None,
) -> bool:
    mode = (transport_mode or "").strip().lower()
    dev = (device_identifier or "").strip().lower()
    return mode == "simulation" and dev.startswith(DEMO_SIM_PREFIX)


def send_simulated_parameter_command(
    camera_id: int,
    *,
    transport_mode: str | None,
    device_identifier: str | None,
    key: str,
    value: Any,
) -> dict[str, Any]:
    """Return an explicitly labelled simulated ACK for local demo cameras only."""
    if not is_simulation_camera(
        transport_mode=transport_mode,
        device_identifier=device_identifier,
    ):
        return {
            "ok": False,
            "simulated": False,
            "status": "not_simulation_camera",
            "error": "Simulation adapter only supports demo-sim: simulation cameras.",
        }

    if not getattr(settings, "DEMO_SIMULATION_ENABLED", False):
        return {
            "ok": False,
            "simulated": True,
            "status": "simulation_disabled",
            "error": (
                "Local demo simulation adapter is disabled. "
                "Set DEMO_SIMULATION_ENABLED=true only in a local demo environment."
            ),
        }

    return {
        "ok": True,
        "simulated": True,
        "hardware_applied": False,
        "status": "simulated_ack",
        "ack_source": "local_demo_simulation_adapter",
        "camera_id": int(camera_id),
        "parameter_key": str(key),
        "applied_value": value,
        "ack_timestamp": datetime.now(timezone.utc).isoformat(),
        "message": "SIMULATED ACK — DEMO ONLY (no physical hardware connected).",
        "error": None,
    }
