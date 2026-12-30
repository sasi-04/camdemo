import logging

from app.core.logging_config import SecretRedactionFilter, redact_log_text, setup_logging


def test_redact_log_text_scrubs_query_secrets_url_creds_and_bearer():
    raw_ws = "GET /api/v1/camera-agent/ws?token=super-secret-agent-token&st=stream123 HTTP/1.1"
    redacted_ws = redact_log_text(raw_ws)
    assert "super-secret-agent-token" not in redacted_ws
    assert "stream123" not in redacted_ws
    assert "token=***" in redacted_ws
    assert "st=***" in redacted_ws

    raw_rtsp = "Connecting to rtsp://camadmin:P@ss:word1@192.168.1.50:554/stream1"
    # Note: URL credential pattern intentionally stops before path and preserves host/port.
    raw_rtsp_simple = "Connecting to rtsp://camadmin:MySecretPass@192.168.1.50:554/stream1?password=abc"
    redacted_rtsp = redact_log_text(raw_rtsp_simple)
    assert "MySecretPass" not in redacted_rtsp
    assert "camadmin" not in redacted_rtsp
    assert "password=abc" not in redacted_rtsp
    assert "rtsp://***:***@192.168.1.50:554/stream1?password=***" in redacted_rtsp
    assert "192.168.1.50:554" in redact_log_text(raw_rtsp)

    raw_tokens = "access_token=jwt.a.b&refresh_token=jwt.c.d&api_key=k999&client_secret=cs1"
    redacted_tokens = redact_log_text("https://x.test/cb?" + raw_tokens)
    for leaked in ("jwt.a.b", "jwt.c.d", "k999", "cs1"):
        assert leaked not in redacted_tokens

    raw_bearer = "Header Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig"
    redacted_bearer = redact_log_text(raw_bearer)
    assert "eyJhbGciOiJIUzI1NiJ9" not in redacted_bearer
    assert "Bearer ***" in redacted_bearer

    safe = "GET /health HTTP/1.1 200 OK"
    assert redact_log_text(safe) == safe


def test_secret_redaction_filter_handles_uvicorn_access_args():
    flt = SecretRedactionFilter()
    record = logging.LogRecord(
        name="uvicorn.access",
        level=logging.INFO,
        pathname=__file__,
        lineno=1,
        msg='%s - "%s %s HTTP/%s" %d',
        args=("127.0.0.1:50000", "GET", "/api/v1/camera-agent/ws?token=abcdef123456", "1.1", 101),
        exc_info=None,
    )
    assert flt.filter(record) is True
    rendered = record.getMessage()
    assert "abcdef123456" not in rendered
    assert "token=***" in rendered
    assert "101" in rendered


def test_setup_logging_attaches_redaction_filter_idempotently():
    setup_logging()
    setup_logging()
    for name in ("uvicorn", "uvicorn.access", "uvicorn.error"):
        lg = logging.getLogger(name)
        matching = [f for f in lg.filters if isinstance(f, SecretRedactionFilter)]
        assert len(matching) == 1
