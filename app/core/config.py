
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    # PostgreSQL configuration
    DATABASE_URL: str

    # JWT authentication configuration
    JWT_SECRET: str
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 15
    REFRESH_TOKEN_EXPIRE_DAYS: int = 7

    # CORS configuration (comma-separated exact allowed origins; no wildcards)
    CORS_ORIGINS: str = "http://localhost:5173,http://127.0.0.1:5173,http://192.168.0.31:5173"
    # Optional separate WebSocket Origin allowlist; falls back to CORS_ORIGINS when empty
    WS_ALLOWED_ORIGINS: str = ""

    # MQTT configuration (TLS over port 8883)
    MQTT_BROKER_HOST: str = "mqtt-broker"
    MQTT_BROKER_PORT: int = 8883
    MQTT_TLS_ENABLED: bool = True
    MQTT_CA_CERTS: str = ""
    MQTT_TLS_INSECURE: bool = False
    MQTT_USERNAME: str = "mqtt_api_local"
    MQTT_PASSWORD: str = ""
    MQTT_TOPIC: str = "bus/+/passenger/validation"
    MQTT_CLIENT_ID: str = "cam-api-prod"
    MQTT_QOS: int = 1
    MQTT_MAX_PAYLOAD_BYTES: int = 16384
    MQTT_IGNORE_RETAINED: bool = False

    # Redis & Stream Queue configuration
    REDIS_URL: str = "redis://redis:6379/0"
    REDIS_STREAM_NAME: str = "camera:messages"
    REDIS_CONSUMER_GROUP: str = "camera:processors"
    REDIS_DLQ_STREAM: str = "camera:messages:dlq"
    REDIS_CONSUMER_NAME: str = "worker-1"
    REDIS_BATCH_SIZE: int = 1
    REDIS_BLOCK_MS: int = 5000
    REDIS_PENDING_IDLE_MS: int = 30000
    REDIS_SOCKET_TIMEOUT: float = 10.0
    REDIS_SOCKET_CONNECT_TIMEOUT: float = 5.0
    QUEUE_WARNING_THRESHOLD: int = 1000
    QUEUE_CRITICAL_THRESHOLD: int = 5000

    # Retry & Dead-Letter Queue configuration
    MESSAGE_MAX_RETRIES: int = 5
    MESSAGE_RETRY_BASE_DELAY: int = 2
    MESSAGE_RETRY_MAX_DELAY: int = 60

    # Production Health & SSL Certificate Monitoring (safe defaults, read-only checks)
    MONITOR_WEBSITE_URL: str = "https://zigfeds.zusan.in/"
    MONITOR_WEB_SSL_HOST: str = "zigfeds.zusan.in"
    MONITOR_WEB_SSL_PORT: int = 443
    MONITOR_SSL_CHECK_CACHE_SECONDS: int = 300
    MONITOR_HTTP_CHECK_CACHE_SECONDS: int = 30
    MONITOR_CHECK_TIMEOUT_SECONDS: float = 5.0
    MONITOR_HOST_SNAPSHOT_KEY: str = "system:monitoring:host_snapshot"
    MONITOR_HOST_SNAPSHOT_MAX_AGE_SECONDS: int = 90
    MONITOR_AGENT_REDIS_ENABLED: bool = True

    model_config = SettingsConfigDict(
        env_file=".env",
        extra="ignore"
    )


settings = Settings()
