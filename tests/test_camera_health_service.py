import json
from datetime import datetime, timezone
from unittest.mock import MagicMock, patch

from app.services import camera_health_service


def test_derive_health_url():
    assert (
        camera_health_service.derive_health_url("https://demo-cam.trycloudflare.com/stream.mjpg")
        == "https://demo-cam.trycloudflare.com/health"
    )
    assert (
        camera_health_service.derive_health_url("http://127.0.0.1:8090/cam/stream.mjpg")
        == "http://127.0.0.1:8090/cam/health"
    )
    assert camera_health_service.derive_health_url("rtsp://10.0.0.2:554/stream") is None
    assert camera_health_service.derive_health_url("") is None


def test_probe_camera_stream_health_states():
    # Healthy
    resp_ok = MagicMock()
    resp_ok.status = 200
    resp_ok.read.return_value = json.dumps({
        "status": "HEALTHY",
        "camera_connected": True,
        "capture_fps": 14.9,
        "target_fps": 15,
        "resolution": "1280x720",
        "last_frame_at": datetime.now(timezone.utc).isoformat(),
        "last_frame_age_seconds": 0.1,
    }).encode("utf-8")
    resp_ok.__enter__.return_value = resp_ok
    with patch("urllib.request.urlopen", return_value=resp_ok):
        h = camera_health_service.probe_camera_stream_health("https://abc.trycloudflare.com/stream.mjpg")
    assert h["health_status"] == "HEALTHY"
    assert h["is_online"] is True
    assert h["resolution"] == "1280x720"
    assert h["capture_fps"] == 14.9

    # Warning (delayed frames)
    resp_warn = MagicMock()
    resp_warn.status = 200
    resp_warn.read.return_value = json.dumps({
        "status": "WARNING",
        "camera_connected": True,
        "capture_fps": 1.2,
        "last_frame_age_seconds": 5.2,
    }).encode("utf-8")
    resp_warn.__enter__.return_value = resp_warn
    with patch("urllib.request.urlopen", return_value=resp_warn):
        hw = camera_health_service.probe_camera_stream_health("https://abc.trycloudflare.com/stream.mjpg")
    assert hw["health_status"] == "WARNING"
    assert hw["is_online"] is True

    # Offline (unreachable tunnel)
    with patch("urllib.request.urlopen", side_effect=OSError("tunnel unreachable")):
        ho = camera_health_service.probe_camera_stream_health("https://abc.trycloudflare.com/stream.mjpg")
    assert ho["health_status"] == "OFFLINE"
    assert ho["is_online"] is False
    assert ho["stream_url_status"] == "unreachable"

    # Offline (stale frame age even if HTTP 200)
    resp_stale = MagicMock()
    resp_stale.status = 200
    resp_stale.read.return_value = json.dumps({
        "status": "HEALTHY",
        "camera_connected": True,
        "last_frame_age_seconds": 25.0,
    }).encode("utf-8")
    resp_stale.__enter__.return_value = resp_stale
    with patch("urllib.request.urlopen", return_value=resp_stale):
        hs = camera_health_service.probe_camera_stream_health("https://abc.trycloudflare.com/stream.mjpg")
    assert hs["health_status"] == "OFFLINE"
    assert hs["is_online"] is False


def test_sync_camera_db_state_emits_event_on_transition():
    camera_health_service.clear_camera_health_cache()
    cam = MagicMock()
    cam.id = 5
    cam.camera_name = "WEB CAM"
    cam.is_active = True
    cam.is_online = False
    cam.last_heartbeat_at = None
    cam.last_message_at = None
    cam.last_error = None
    cam.stream_url = "https://abc.trycloudflare.com/stream.mjpg"

    db = MagicMock()
    fake_probe = {
        "stream_url": cam.stream_url,
        "health_url": "https://abc.trycloudflare.com/health",
        "stream_url_status": "reachable",
        "health_status": "HEALTHY",
        "is_online": True,
        "camera_connected": True,
        "capture_fps": 14.5,
        "resolution": "1280x720",
        "last_frame_at": datetime.now(timezone.utc).isoformat(),
        "last_frame_age_seconds": 0.2,
        "error": None,
    }
    with patch.object(camera_health_service, "probe_camera_stream_health", return_value=fake_probe), \
         patch.object(camera_health_service.event_bus, "publish_event") as pub:
        res = camera_health_service.get_camera_stream_health(cam, db=db, force=True)

    assert res["health_status"] == "HEALTHY"
    assert cam.is_online is True
    db.commit.assert_called_once()
    pub.assert_called_once()
    assert pub.call_args.args[0] == "camera.status"
