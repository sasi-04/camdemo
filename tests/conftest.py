import os
from pathlib import Path
from unittest.mock import patch

import psycopg
import pytest
from fastapi.testclient import TestClient
from pwdlib import PasswordHash
from sqlalchemy import text

TEST_DB_NAME = "camera_control_test"


def _load_env_file() -> dict[str, str]:
    env_path = Path(__file__).resolve().parent.parent / ".env"
    values: dict[str, str] = {}
    if not env_path.exists():
        return values
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        values[key.strip()] = val.strip().strip('"').strip("'")
    return values


def _configure_test_env() -> tuple[str, str, str]:
    env_vals = _load_env_file()
    pg_user = os.environ.get("POSTGRES_USER") or env_vals.get("POSTGRES_USER", "postgres")
    pg_pass = os.environ.get("POSTGRES_PASSWORD") or env_vals.get("POSTGRES_PASSWORD", "")
    jwt_secret = os.environ.get("JWT_SECRET") or env_vals.get("JWT_SECRET", "test-jwt-secret-key-for-ci-only")

    prod_db = env_vals.get("POSTGRES_DB", "")
    assert TEST_DB_NAME != prod_db, "Test DB must never match production DB"

    test_db_url = f"postgresql+psycopg://{pg_user}:{pg_pass}@localhost:5433/{TEST_DB_NAME}"
    os.environ["DATABASE_URL"] = test_db_url
    os.environ["JWT_SECRET"] = jwt_secret
    os.environ.setdefault("REDIS_SOCKET_CONNECT_TIMEOUT", "0.2")
    os.environ.setdefault("REDIS_SOCKET_TIMEOUT", "0.5")
    os.environ.setdefault("RUN_STARTUP_DDL", "false")
    return pg_user, pg_pass, test_db_url


PG_USER, PG_PASS, TEST_DB_URL = _configure_test_env()

# Ensure the isolated test database exists before importing app.main.
with psycopg.connect(
    host="localhost",
    port=5433,
    user=PG_USER,
    password=PG_PASS,
    dbname="postgres",
    autocommit=True,
) as conn:
    with conn.cursor() as cur:
        cur.execute("SELECT 1 FROM pg_database WHERE datname = %s", (TEST_DB_NAME,))
        if not cur.fetchone():
            cur.execute(f'CREATE DATABASE "{TEST_DB_NAME}"')

from urllib.parse import urlparse

from app.core.rate_limiter import clear_fallback_buckets, limiter  # noqa: E402
from app.core.config import settings  # noqa: E402
from app.db.database import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models.camera import Camera  # noqa: E402
from app.models.parameter_type import ParameterType  # noqa: E402
from app.models.camera_parameter import CameraParameter  # noqa: E402
from app.models.user import User  # noqa: E402
from app.services import redis_queue  # noqa: E402

assert engine.url.database == TEST_DB_NAME

password_hash = PasswordHash.recommended()


def clear_test_rate_limits() -> None:
    """Clear slowapi, in-memory fallback, and isolated local test Redis `rl:*` keys."""
    limiter.reset()
    clear_fallback_buckets()
    redis_url = os.environ.get("REDIS_URL", "")
    if not redis_url:
        return
    parsed = urlparse(redis_url)
    # Never flush non-local hosts or the separate local demo Redis (port 6391).
    if parsed.hostname not in ("127.0.0.1", "localhost") or parsed.port == 6391:
        return
    try:
        rc = redis_queue.get_redis_client()
        prefix = getattr(settings, "RATE_LIMIT_KEY_PREFIX", "rl:") or "rl:"
        keys = list(rc.scan_iter(match=f"{prefix}*", count=200))
        if keys:
            rc.delete(*keys)
    except Exception:
        pass


@pytest.fixture()
def db_session():
    Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)

    db = SessionLocal()
    try:
        super_admin = User(
            username="superadmin_test",
            password_hash=password_hash.hash("Super@123"),
            full_name="Super Admin Test",
            phone_number="9000000001",
            age=35,
            role="super_admin",
        )
        admin_user = User(
            username="admin_test",
            password_hash=password_hash.hash("Admin@123"),
            full_name="Admin Test",
            phone_number="9000000002",
            age=30,
            role="admin",
        )
        normal_user = User(
            username="sasi_test",
            password_hash=password_hash.hash("User@123"),
            full_name="Sasi Kumar",
            phone_number="9000000003",
            age=25,
            role="user",
        )
        other_user = User(
            username="other_test",
            password_hash=password_hash.hash("User@123"),
            full_name="Other User",
            phone_number="9000000004",
            age=26,
            role="user",
        )
        db.add_all([super_admin, admin_user, normal_user, other_user])

        cam1 = Camera(camera_name="CAM 1", is_active=True)
        cam2 = Camera(camera_name="CAM 2", is_active=True)
        cam3_inactive = Camera(camera_name="CAM 3", is_active=False)
        db.add_all([cam1, cam2, cam3_inactive])

        t_bool = ParameterType(
            name="Boolean",
            control_type="toggle",
            configuration_schema={"data_type": "boolean", "allowed_values": [True, False]},
            is_active=True,
        )
        t_int = ParameterType(
            name="Integer",
            control_type="number",
            configuration_schema={"data_type": "integer", "minimum": 0, "maximum": 30000},
            is_active=True,
        )
        t_dec = ParameterType(
            name="Decimal",
            control_type="number",
            configuration_schema={"data_type": "number", "minimum": 0, "maximum": 1000},
            is_active=True,
        )
        t_str = ParameterType(
            name="Text",
            control_type="text",
            configuration_schema={"data_type": "string", "max_length": 100},
            is_active=True,
        )
        db.add_all([t_bool, t_int, t_dec, t_str])
        db.flush()

        params = [
            CameraParameter(name="Motion Detection", key="motion_detection", parameter_type_id=t_bool.id, default_value=True, is_active=True),
            CameraParameter(name="Sensitivity", key="sensitivity", parameter_type_id=t_int.id, default_value=50, validation_rules={"min": 0, "max": 100}, is_active=True),
            CameraParameter(name="Frame Width", key="frame_width", parameter_type_id=t_int.id, default_value=640, validation_rules={"min": 160, "max": 3840}, is_active=True),
            CameraParameter(name="Frame Height", key="frame_height", parameter_type_id=t_int.id, default_value=480, validation_rules={"min": 120, "max": 2160}, is_active=True),
            CameraParameter(name="Confidence", key="confidence", parameter_type_id=t_dec.id, default_value=0.5, validation_rules={"min": 0.0, "max": 1.0}, is_active=True),
            CameraParameter(name="Mode", key="camera_mode", parameter_type_id=t_str.id, default_value="auto", options=["auto", "manual"], is_active=True),
        ]
        db.add_all(params)
        db.commit()
        yield db
    finally:
        db.close()


@pytest.fixture()
def client(db_session):
    clear_test_rate_limits()
    with patch("app.main.start_mqtt"), patch("app.main.stop_mqtt"):
        with TestClient(app) as test_client:
            yield test_client
