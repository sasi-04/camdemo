
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    # PostgreSQL configuration
    DATABASE_URL: str

    # JWT authentication configuration
    JWT_SECRET: str
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 15
    REFRESH_TOKEN_EXPIRE_DAYS: int = 7

    # CORS configuration (comma-separated allowed origins)
    CORS_ORIGINS: str = "http://localhost:5173,http://127.0.0.1:5173,http://192.168.0.31:5173"

    # MQTT configuration
    MQTT_BROKER_HOST: str = "emqx-edge"
    MQTT_BROKER_PORT: int = 1883
    MQTT_USERNAME: str = "mqtt_test"
    MQTT_PASSWORD: str = ""
    MQTT_TOPIC: str = "bus/+/passenger/validation"
    MQTT_CLIENT_ID: str = "passenger-validation-api"

    model_config = SettingsConfigDict(
        env_file=".env",
        extra="ignore"
    )


settings = Settings()
