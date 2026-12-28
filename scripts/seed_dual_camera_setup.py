"""
Local / approved setup script to:
  1. Ensure Integer & Boolean parameter types and EXACTLY 10 global reusable basic parameters.
  2. Repurpose existing Camera ID 5 -> 'Laptop Integrated Camera' (VID_1BCF&PID_2B96)
     or register it if missing (local test DB), with is_online=False and stream_url=NULL.
  3. Register 'External USB Camera' (VID_0C49&PID_636F) with is_online=False and stream_url=NULL.

SAFETY:
  - Refuses to run against a production URL unless explicitly overridden with --allow-remote.
  - Never auto-assigns cameras or parameters to users.
  - Never deletes Camera ID 5, test_camera_sessions, users, or unrelated records.
  - Idempotent: safe to run multiple times without creating duplicates.
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from app.db.database import SessionLocal  # noqa: E402
from app.models.camera import Camera  # noqa: E402
from app.services.camera_defaults import seed_ten_basic_parameters  # noqa: E402

LAPTOP_CAM_ID_STR = r"usb\vid_1bcf&pid_2b96&mi_00\6&19739746&0&0000"
EXTERNAL_CAM_ID_STR = r"usb\vid_0c49&pid_636f&mi_00\6&19c24a44&0&0000"


def ensure_physical_cameras(db) -> dict:
    results = {}

    # Camera 1: Laptop Integrated Camera (repurpose existing ID 5 when present)
    laptop = (
        db.query(Camera).filter(Camera.device_identifier == LAPTOP_CAM_ID_STR).first()
        or db.query(Camera).filter(Camera.id == 5).first()
        or db.query(Camera).filter(Camera.camera_name == "Laptop Integrated Camera").first()
    )
    if laptop is None:
        laptop = Camera(
            camera_name="Laptop Integrated Camera",
            device_identifier=LAPTOP_CAM_ID_STR,
            device_type="integrated_usb",
            transport_mode="relay",
            stream_url=None,
            is_active=True,
            is_online=False,
            last_error="Awaiting camera agent connection",
        )
        db.add(laptop)
        db.flush()
        results["laptop_camera"] = {"action": "created", "id": laptop.id}
    else:
        laptop.camera_name = "Laptop Integrated Camera"
        laptop.device_identifier = LAPTOP_CAM_ID_STR
        laptop.device_type = "integrated_usb"
        laptop.transport_mode = "relay"
        laptop.stream_url = None
        laptop.is_active = True
        laptop.is_online = False
        laptop.last_error = "Awaiting camera agent connection"
        results["laptop_camera"] = {"action": "updated", "id": laptop.id}

    # Camera 2: External USB Camera (separate record)
    ext = (
        db.query(Camera).filter(Camera.device_identifier == EXTERNAL_CAM_ID_STR).first()
        or db.query(Camera).filter(Camera.camera_name == "External USB Camera").first()
    )
    if ext is None:
        ext = Camera(
            camera_name="External USB Camera",
            device_identifier=EXTERNAL_CAM_ID_STR,
            device_type="external_usb",
            transport_mode="relay",
            stream_url=None,
            is_active=True,
            is_online=False,
            last_error="Awaiting camera agent connection",
        )
        db.add(ext)
        db.flush()
        results["external_camera"] = {"action": "created", "id": ext.id}
    else:
        ext.camera_name = "External USB Camera"
        ext.device_identifier = EXTERNAL_CAM_ID_STR
        ext.device_type = "external_usb"
        ext.transport_mode = "relay"
        ext.stream_url = None
        ext.is_active = True
        ext.is_online = False
        ext.last_error = "Awaiting camera agent connection"
        results["external_camera"] = {"action": "updated", "id": ext.id}

    db.commit()
    return results


def main() -> None:
    parser = argparse.ArgumentParser(description="Seed 10 basic parameters and 2 physical cameras (idempotent).")
    parser.add_argument("--allow-prod", action="store_true", help="Required if DATABASE_URL looks non-local.")
    args = parser.parse_args()

    db_url = os.environ.get("DATABASE_URL", "")
    if not args.allow_prod and ("prod" in db_url.lower() or "rds" in db_url.lower()):
        raise SystemExit("Refusing to run against non-local DATABASE_URL without --allow-prod.")

    db = SessionLocal()
    try:
        param_res = seed_ten_basic_parameters(db)
        cam_res = ensure_physical_cameras(db)
        print("PARAMETERS:", param_res)
        print("CAMERAS:", cam_res)
    finally:
        db.close()


if __name__ == "__main__":
    main()
