from logging.config import fileConfig
import os

from alembic import context
from sqlalchemy import engine_from_config, pool

from app.core.config import settings
from app.db.database import Base

# Import all models so Base.metadata registers every table
from app.models.user import User  # noqa: F401
from app.models.refresh_token import RefreshToken  # noqa: F401
from app.models.passenger_validation import PassengerValidation  # noqa: F401
from app.models.camera import Camera  # noqa: F401
from app.models.camera_assignment import CameraAssignment  # noqa: F401
from app.models.admin_camera_assignment import AdminCameraAssignment  # noqa: F401
from app.models.parameter_type import ParameterType  # noqa: F401
from app.models.camera_parameter import CameraParameter  # noqa: F401
from app.models.camera_parameter_assignment import CameraParameterAssignment  # noqa: F401
from app.models.camera_parameter_value import CameraParameterValue  # noqa: F401
from app.models.user_camera_parameter_value import UserCameraParameterValue  # noqa: F401
from app.models.parameter_access_policy import ParameterAccessPolicy  # noqa: F401
from app.models.camera_parameter_permission import CameraParameterPermission  # noqa: F401
from app.models.configuration_log import ConfigurationLog  # noqa: F401
from app.models.assignment_audit_log import AssignmentAuditLog  # noqa: F401
from app.models.test_camera import TestCameraSessionRecord, TestCameraFrameRecord  # noqa: F401
from app.models.route import Route  # noqa: F401
from app.models.bus import Bus, BusRouteAssignment  # noqa: F401
from app.models.validator_device import ValidatorDevice  # noqa: F401
from app.models.jetson_device import JetsonDevice  # noqa: F401
from app.models.camera_bus_assignment import CameraBusAssignment  # noqa: F401
from app.models.feds_camera_selection import (  # noqa: F401
    FedsCameraSelection,
    FedsCameraSelectionHistory,
)
from app.models.inspector_fleet_assignment import (  # noqa: F401
    InspectorBusAssignment,
    InspectorRouteAssignment,
)
from app.models.inspector_invitation import InspectorInvitation  # noqa: F401

config = context.config
if config.config_file_name is not None:
    fileConfig(config.config_file_name)

target_metadata = Base.metadata


def get_url() -> str:
    return os.environ.get("DATABASE_URL") or settings.DATABASE_URL


def run_migrations_offline() -> None:
    context.configure(
        url=get_url(),
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    configuration = config.get_section(config.config_ini_section, {})
    configuration["sqlalchemy.url"] = get_url()
    connectable = engine_from_config(
        configuration,
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )
    with connectable.connect() as connection:
        context.configure(connection=connection, target_metadata=target_metadata)
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
