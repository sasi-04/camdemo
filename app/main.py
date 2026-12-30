
import logging
import re
import time
from uuid import uuid4

from fastapi import FastAPI, Depends, Request
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.orm import Session
from sqlalchemy import text

from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded

from app.api.router import api_router
from app.dependencies import get_db, get_current_user, get_current_admin, get_current_super_admin
from app.db.database import Base, engine

# Existing database models
from app.models.user import User
from app.models.refresh_token import RefreshToken
from app.models.passenger_validation import PassengerValidation
from app.models.camera import Camera
from app.models.camera_assignment import CameraAssignment
from app.models.admin_camera_assignment import AdminCameraAssignment

# New parameter management models
from app.models.parameter_type import ParameterType
from app.models.camera_parameter import CameraParameter
from app.models.camera_parameter_assignment import CameraParameterAssignment
from app.models.camera_parameter_value import CameraParameterValue
from app.models.user_camera_parameter_value import UserCameraParameterValue
from app.models.parameter_access_policy import ParameterAccessPolicy
from app.models.camera_parameter_permission import CameraParameterPermission
from app.models.configuration_log import ConfigurationLog
from app.models.assignment_audit_log import AssignmentAuditLog

# Fleet management foundation models (Phase 2B — schema owned by Alembic)
from app.models.route import Route
from app.models.bus import Bus, BusRouteAssignment
from app.models.validator_device import ValidatorDevice
from app.models.jetson_device import JetsonDevice
from app.models.camera_bus_assignment import CameraBusAssignment
from app.models.feds_camera_selection import FedsCameraSelection, FedsCameraSelectionHistory
from app.models.inspector_fleet_assignment import (
    InspectorBusAssignment,
    InspectorRouteAssignment,
)

from app.core.config import settings
from app.core.logging_config import setup_logging
from app.core.origins import get_cors_allowed_origins
from app.core.rate_limiter import RateLimitMiddleware, limiter
from app.services.mqtt_client import start_mqtt, stop_mqtt, get_mqtt_status
from app.services.redis_queue import check_redis_health, close_redis_client
from app.services.monitoring_service import record_api_request
from app.services.ws_manager import ws_manager


# Configure logging
setup_logging()
logger = logging.getLogger(__name__)


def ensure_schema_columns() -> None:
    """Safely ensure new optional columns exist on pre-existing databases."""
    statements = [
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE",
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS can_create_inspectors BOOLEAN NOT NULL DEFAULT FALSE",
        "ALTER TABLE cameras ADD COLUMN IF NOT EXISTS ip_address VARCHAR(45)",
        "ALTER TABLE cameras ADD COLUMN IF NOT EXISTS stream_url VARCHAR(255)",
        "ALTER TABLE cameras ADD COLUMN IF NOT EXISTS is_online BOOLEAN NOT NULL DEFAULT TRUE",
        "ALTER TABLE cameras ADD COLUMN IF NOT EXISTS last_heartbeat_at TIMESTAMPTZ",
        "ALTER TABLE cameras ADD COLUMN IF NOT EXISTS last_message_at TIMESTAMPTZ",
        "ALTER TABLE cameras ADD COLUMN IF NOT EXISTS last_error VARCHAR(255)",
        "ALTER TABLE cameras ADD COLUMN IF NOT EXISTS device_identifier VARCHAR(255)",
        "ALTER TABLE cameras ADD COLUMN IF NOT EXISTS device_type VARCHAR(40)",
        "ALTER TABLE cameras ADD COLUMN IF NOT EXISTS transport_mode VARCHAR(32) NOT NULL DEFAULT 'relay'",
        "ALTER TABLE cameras ADD COLUMN IF NOT EXISTS hardware_capabilities JSONB NOT NULL DEFAULT '{}'::jsonb",
        "CREATE UNIQUE INDEX IF NOT EXISTS ix_cameras_device_identifier ON cameras (device_identifier)",
        "ALTER TABLE cameras ADD COLUMN IF NOT EXISTS source_type VARCHAR(32) NOT NULL DEFAULT 'usb'",
        "ALTER TABLE cameras ADD COLUMN IF NOT EXISTS connection_method VARCHAR(32) NOT NULL DEFAULT 'agent_relay'",
        "ALTER TABLE cameras ADD COLUMN IF NOT EXISTS lifecycle_status VARCHAR(40) NOT NULL DEFAULT 'ACTIVE'",
        "ALTER TABLE cameras ADD COLUMN IF NOT EXISTS network_port INTEGER",
        "ALTER TABLE cameras ADD COLUMN IF NOT EXISTS rtsp_path VARCHAR(255)",
        "ALTER TABLE cameras ADD COLUMN IF NOT EXISTS onvif_port INTEGER",
        "ALTER TABLE cameras ADD COLUMN IF NOT EXISTS encrypted_credentials TEXT",
        "ALTER TABLE cameras ADD COLUMN IF NOT EXISTS cf_hostname VARCHAR(255)",
        "ALTER TABLE cameras ADD COLUMN IF NOT EXISTS cf_route_id VARCHAR(255)",
        "ALTER TABLE cameras ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ",
        "ALTER TABLE cameras ADD COLUMN IF NOT EXISTS verified_by INTEGER",
        "ALTER TABLE cameras ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
        "ALTER TABLE cameras ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
        "CREATE INDEX IF NOT EXISTS ix_cameras_lifecycle_status ON cameras (lifecycle_status)",
        "ALTER TABLE passenger_validations ADD COLUMN IF NOT EXISTS message_id VARCHAR(64)",
        "CREATE UNIQUE INDEX IF NOT EXISTS ix_passenger_validations_message_id ON passenger_validations (message_id)",
        "ALTER TABLE configuration_logs ADD COLUMN IF NOT EXISTS scope VARCHAR(20) NOT NULL DEFAULT 'default'",
        "ALTER TABLE configuration_logs ADD COLUMN IF NOT EXISTS target_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL",
        "CREATE INDEX IF NOT EXISTS ix_configuration_logs_scope ON configuration_logs (scope)",
        "CREATE INDEX IF NOT EXISTS ix_configuration_logs_target_user_id ON configuration_logs (target_user_id)",
    ]
    with engine.begin() as conn:
        for stmt in statements:
            conn.execute(text(stmt))


# Alembic owns migration DDL by default. Set RUN_STARTUP_DDL=true only for
# ephemeral local/dev environments that intentionally bypass Alembic.
if settings.RUN_STARTUP_DDL:
    Base.metadata.create_all(bind=engine)
    ensure_schema_columns()


# Create FastAPI application (API docs disabled in production unless ENABLE_API_DOCS=true)
_docs_enabled = bool(settings.ENABLE_API_DOCS)
app = FastAPI(
    title="Login API + Passenger Validation + Camera Parameters",
    description="FastAPI + PostgreSQL + JWT + MQTT Passenger Validation + Dynamic Camera Parameter Management",
    version="3.0.0",
    docs_url="/docs" if _docs_enabled else None,
    redoc_url="/redoc" if _docs_enabled else None,
    openapi_url="/openapi.json" if _docs_enabled else None,
)

# Register RateLimitMiddleware BEFORE CORSMiddleware so CORSMiddleware wraps it
# outermost (Starlette executes middleware LIFO) and attaches CORS headers to 429 responses.
app.add_middleware(RateLimitMiddleware)

allowed_origins = get_cors_allowed_origins()
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Request-ID"],
    expose_headers=["X-Request-ID", "Retry-After"],
)


# Connect rate limiter state for compatibility
app.state.limiter = limiter

app.add_exception_handler(
    RateLimitExceeded,
    _rate_limit_exceeded_handler
)


_SAFE_REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")


@app.middleware("http")
async def record_request_metrics(request: Request, call_next):
    incoming_id = (request.headers.get("X-Request-ID") or "").strip()
    req_id = incoming_id if _SAFE_REQUEST_ID_RE.fullmatch(incoming_id) else str(uuid4())
    request.state.request_id = req_id
    t0 = time.perf_counter()
    try:
        response = await call_next(request)
        duration_ms = (time.perf_counter() - t0) * 1000.0
        record_api_request(duration_ms, response.status_code)
        response.headers["X-Request-ID"] = req_id
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        if request.url.path.startswith("/api/v1/auth/"):
            response.headers.setdefault("Cache-Control", "no-store, private")
            response.headers.setdefault("Pragma", "no-cache")
        forwarded_proto = (request.headers.get("x-forwarded-proto") or "").split(",", 1)[0].strip().lower()
        if request.url.scheme == "https" or forwarded_proto == "https":
            response.headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
        return response
    except Exception:
        duration_ms = (time.perf_counter() - t0) * 1000.0
        record_api_request(duration_ms, 500)
        raise


# Register API routes
app.include_router(api_router, prefix="/api/v1")


# Startup event
@app.on_event("startup")
async def startup_event():
    logger.info("Login API started successfully")
    ws_manager.start_pubsub_listener()
    start_mqtt()


# Shutdown event
@app.on_event("shutdown")
async def shutdown_event():
    logger.info("Login API shutting down")
    await ws_manager.stop_pubsub_listener()
    stop_mqtt()
    close_redis_client()


# Public home endpoint
@app.get("/")
def home():
    logger.info("Home endpoint accessed")

    return {
        "message": "Login API is running"
    }


# Public database health endpoint
@app.get("/health")
def health(db: Session = Depends(get_db)):
    try:
        db.execute(text("SELECT 1"))
        redis_health = check_redis_health()
        mqtt_status = get_mqtt_status()
        overall = "healthy" if redis_health.get("connected") else "degraded"

        return {
            "status": overall,
            "database": "connected",
            "redis": redis_health.get("status", "disconnected"),
            "mqtt": "connected" if mqtt_status.get("connected") else "disconnected",
            "mqtt_subscribed": bool(mqtt_status.get("subscribed")),
            "tls_enabled": bool(mqtt_status.get("tls_enabled")),
            "tls_verified": bool(mqtt_status.get("tls_verified")),
            "reconnect_count": int(mqtt_status.get("reconnect_count", 0)),
            "enqueue_failures": int(mqtt_status.get("enqueue_failures", 0)),
            "websocket_connections": ws_manager.active_count(),
        }

    except Exception:
        logger.exception("Database health check failed")

        return {
            "status": "unhealthy",
            "database": "disconnected",
            "redis": check_redis_health().get("status", "disconnected"),
        }


# Protected users endpoint (Super Admin only)
@app.get("/users")
def get_users(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_super_admin)
):
    logger.info(
        "Users endpoint accessed by user ID: %s",
        current_user.id
    )

    users = db.query(User).all()

    return [
        {
            "id": user.id,
            "username": user.username,
            "full_name": user.full_name,
            "phone_number": user.phone_number,
            "age": user.age
        }
        for user in users
    ]
