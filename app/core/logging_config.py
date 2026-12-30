
import logging
import re
import sys

_SECRET_QUERY_RE = re.compile(
    r"([?&](?:st|token|access_token|refresh_token|password|api_key|client_secret)=)[^&\s\"']+",
    re.IGNORECASE,
)
_URL_CRED_RE = re.compile(
    r"(rtsps?|https?)://[^/\s:@]+:[^/\s@]+@",
    re.IGNORECASE,
)
_BEARER_RE = re.compile(
    r"(Bearer\s+)[A-Za-z0-9._\-+=]+",
    re.IGNORECASE,
)


def redact_log_text(text: str) -> str:
    """Scrub URL credentials, bearer tokens, and sensitive query parameters."""
    out = _URL_CRED_RE.sub(r"\1://***:***@", text)
    out = _SECRET_QUERY_RE.sub(r"\1***", out)
    out = _BEARER_RE.sub(r"\1***", out)
    return out


class SecretRedactionFilter(logging.Filter):
    """Ensure access/error logs never emit plaintext JWTs, stream tokens, or camera passwords."""

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            rendered = record.getMessage()
            redacted = redact_log_text(rendered)
            if redacted != rendered:
                record.msg = redacted
                record.args = ()
        except Exception:
            pass
        return True


def setup_logging():
    redactor = SecretRedactionFilter()
    handler = logging.StreamHandler(sys.stdout)
    handler.addFilter(redactor)
    logging.basicConfig(
        level=logging.INFO,
        format=(
            "%(asctime)s | "
            "%(levelname)s | "
            "%(name)s | "
            "%(message)s"
        ),
        handlers=[handler],
        force=True,
    )
    for name in ("uvicorn", "uvicorn.access", "uvicorn.error"):
        lg = logging.getLogger(name)
        if not any(isinstance(f, SecretRedactionFilter) for f in lg.filters):
            lg.addFilter(redactor)
        for h in lg.handlers:
            if not any(isinstance(f, SecretRedactionFilter) for f in h.filters):
                h.addFilter(redactor)
