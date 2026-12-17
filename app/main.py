
import logging

from fastapi import FastAPI, Depends
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.orm import Session
from sqlalchemy import text

from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded
from slowapi.middleware import SlowAPIMiddleware

from app.api.router import api_router
from app.dependencies import get_db, get_current_user, get_current_admin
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
from app.models.parameter_access_policy import ParameterAccessPolicy
from app.models.camera_parameter_permission import CameraParameterPermission
from app.models.configuration_log import ConfigurationLog

from app.core.config import settings
from app.core.logging_config import setup_logging
from app.core.rate_limiter import limiter
from app.services.mqtt_client import start_mqtt, stop_mqtt


# Configure logging
setup_logging()
logger = logging.getLogger(__name__)


def ensure_schema_columns() -> None:
    """Safely ensure new optional columns exist on pre-existing databases."""
    statements = [
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE",
        "ALTER TABLE cameras ADD COLUMN IF NOT EXISTS ip_address VARCHAR(45)",
        "ALTER TABLE cameras ADD COLUMN IF NOT EXISTS stream_url VARCHAR(255)",
        "ALTER TABLE cameras ADD COLUMN IF NOT EXISTS is_online BOOLEAN NOT NULL DEFAULT TRUE",
    ]
    with engine.begin() as conn:
        for stmt in statements:
            conn.execute(text(stmt))


# Register all database models and create missing tables
Base.metadata.create_all(bind=engine)
ensure_schema_columns()


# Create FastAPI application
app = FastAPI(
    title="Login API + Passenger Validation + Camera Parameters",
    description="FastAPI + PostgreSQL + JWT + MQTT Passenger Validation + Dynamic Camera Parameter Management",
    version="3.0.0"
)

allowed_origins = [origin.strip() for origin in settings.CORS_ORIGINS.split(",") if origin.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# Connect rate limiter to FastAPI
app.state.limiter = limiter

app.add_exception_handler(
    RateLimitExceeded,
    _rate_limit_exceeded_handler
)

app.add_middleware(SlowAPIMiddleware)


# Register API routes
app.include_router(api_router, prefix="/api/v1")


# Startup event
@app.on_event("startup")
async def startup_event():
    logger.info("Login API started successfully")
    start_mqtt()


# Shutdown event
@app.on_event("shutdown")
async def shutdown_event():
    logger.info("Login API shutting down")
    stop_mqtt()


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

        return {
            "status": "healthy",
            "database": "connected"
        }

    except Exception:
        logger.exception("Database health check failed")

        return {
            "status": "unhealthy",
            "database": "disconnected"
        }


# Protected users endpoint (Admin / Super Admin only)
@app.get("/users")
def get_users(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_admin)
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
