"""
Real Linux V4L2 / USB camera enumeration via sysfs (`/sys/class/video4linux`).

- Zero Windows/DirectShow imports; works on Ubuntu/JetPack ARM64 and x86_64.
- Filters out non-capture/metadata/mem2mem nodes when ioctl VIDIOC_QUERYCAP is available.
- Checks `/dev/videoN` read/write access (reports permission errors honestly).
- Produces stable hardware identifiers (VID:PID + USB path or device name + node).
- Never fabricates fake cameras.
"""

from __future__ import annotations

import logging
import os
import re
import struct
from pathlib import Path
from typing import Any, Callable, Optional

logger = logging.getLogger("jetson_agent.v4l2")

# Linux V4L2 constants (linux/videodev2.h)
_VIDIOC_QUERYCAP = 0x80685600
_V4L2_CAP_VIDEO_CAPTURE = 0x00000001
_V4L2_CAP_DEVICE_CAPS = 0x80000000
_QUERYCAP_FMT = "16s32s32sIIIII"  # driver, card, bus_info, version, capabilities, device_caps, reserved[3]

_SKIP_NAME_HINTS = ("metadata", "codec", "isp", "nvdec", "nvenc", "vic", "virtual", "loopback")


def _read_text(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8", errors="ignore").strip()
    except OSError:
        return ""


def _parse_vid_pid(sys_entry: Path) -> tuple[Optional[str], Optional[str], str]:
    """Walk up to 4 parent directories under `/sys/class/video4linux/videoN/device` to find USB VID:PID."""
    cur = sys_entry / "device"
    bus_path = ""
    try:
        resolved = cur.resolve()
        bus_path = resolved.name
        candidates = [resolved, *list(resolved.parents)[:4]]
    except OSError:
        candidates = [cur]
    for cand in candidates:
        vid = _read_text(cand / "idVendor").upper()
        pid = _read_text(cand / "idProduct").upper()
        if re.fullmatch(r"[0-9A-F]{4}", vid) and re.fullmatch(r"[0-9A-F]{4}", pid):
            return vid, pid, cand.name or bus_path
    return None, None, bus_path


def _is_video_capture_node(dev_path: str) -> tuple[bool, Optional[str]]:
    """
    Use Linux ioctl(VIDIOC_QUERYCAP) when available to skip metadata/mem2mem nodes.
    Returns `(is_capture, error_message)`. On non-Linux hosts returns `(True, None)`.
    """
    if os.name != "posix":
        return True, None
    try:
        import fcntl
    except ImportError:
        return True, None
    fd = -1
    try:
        fd = os.open(dev_path, os.O_RDWR | os.O_NONBLOCK)
        buf = bytearray(struct.calcsize(_QUERYCAP_FMT) + 12)  # safe padding for reserved[3]
        fcntl.ioctl(fd, _VIDIOC_QUERYCAP, buf)
        # capabilities @ offset 84 (16+32+32+4), device_caps @ offset 88
        caps, dev_caps = struct.unpack_from("<II", buf, 84)
        eff = dev_caps if (caps & _V4L2_CAP_DEVICE_CAPS) else caps
        return bool(eff & _V4L2_CAP_VIDEO_CAPTURE), None
    except PermissionError:
        return False, f"Permission denied accessing {dev_path} (add user to 'video' group)"
    except OSError as exc:
        return False, f"Unable to query {dev_path} ({exc.__class__.__name__})"
    finally:
        if fd >= 0:
            try:
                os.close(fd)
            except OSError:
                pass


def _infer_source_type(name: str) -> str:
    low = (name or "").lower()
    if any(k in low for k in ("integrated", "built-in", "internal", "csi", "imx", "ov5647")):
        return "integrated"
    return "usb"


def enumerate_v4l2_cameras(
    *,
    sysfs_root: str = "/sys/class/video4linux",
    dev_root: str = "/dev",
    querycap_fn: Optional[Callable[[str], tuple[bool, Optional[str]]]] = None,
    access_fn: Optional[Callable[[str, int], bool]] = None,
) -> list[dict[str, Any]]:
    """
    Enumerate real physical Linux video capture devices from sysfs.
    Accepts injectable hooks strictly for isolated unit testing.
    """
    root = Path(sysfs_root)
    if not root.exists():
        return []

    check_cap = querycap_fn or _is_video_capture_node
    check_access = access_fn or os.access
    devices: list[dict[str, Any]] = []
    seen_ids: set[str] = set()

    entries = sorted(
        (p for p in root.iterdir() if re.fullmatch(r"video\d+", p.name)),
        key=lambda p: int(p.name[5:]),
    )
    for entry in entries:
        node = entry.name
        dev_path = f"{dev_root.rstrip('/')}/{node}"
        friendly = _read_text(entry / "name") or f"Linux Camera ({node})"
        if any(hint in friendly.lower() for hint in _SKIP_NAME_HINTS):
            continue

        index = int(node[5:])
        vid, pid, usb_bus = _parse_vid_pid(entry)
        accessible = bool(check_access(dev_path, os.R_OK | os.W_OK))
        access_err: Optional[str] = None
        is_capture = True
        if accessible:
            is_capture, access_err = check_cap(dev_path)
            if not is_capture and not access_err:
                continue  # metadata/codec node, not a video capture stream
        else:
            access_err = f"Permission denied accessing {dev_path} (add user to 'video' group)"

        if vid and pid:
            dev_id = f"v4l2:{vid.lower()}:{pid.lower()}:{(usb_bus or node).lower()}"
        else:
            slug = re.sub(r"[^a-z0-9]+", "-", friendly.lower()).strip("-")[:48] or node
            dev_id = f"v4l2:{slug}:{node}"
        dev_id = dev_id[:255]
        if dev_id in seen_ids:
            continue
        seen_ids.add(dev_id)

        source_type = _infer_source_type(friendly)
        devices.append({
            "device_identifier": dev_id,
            "friendly_name": friendly[:80],
            "device_path": dev_path,
            "video_index": index,
            "source_type": source_type,
            "device_type": "integrated_v4l2" if source_type == "integrated" else "external_usb_v4l2",
            "vid": vid,
            "pid": pid,
            "camera_connected": bool(accessible and is_capture),
            "access_error": access_err,
            "capabilities": {
                "source_type": source_type,
                "vid": vid,
                "pid": pid,
                "control_backend": "v4l2+opencv",
                "device_path": dev_path,
                "discrete_modes": ["640x480", "1280x720"],
                "controls": {
                    "frame_rate": {"supported": True, "type": "integer", "min": 1, "max": 30},
                    "resolution_width": {"supported": True, "type": "integer", "min": 160, "max": 1920},
                    "resolution_height": {"supported": True, "type": "integer", "min": 120, "max": 1080},
                    "brightness": {"supported": False, "backend": "v4l2", "note": "Verify per-device V4L2 control support"},
                    "contrast": {"supported": False, "backend": "v4l2", "note": "Verify per-device V4L2 control support"},
                },
            },
        })
    return devices
