
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    # PostgreSQL configuration
    DATABASE_URL: str

    # JWT authentication configuration
    JWT_SECRET: str
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 15
    REFRESH_TOKEN_EXPIRE_DAYS: int = 7

    # API documentation exposure (keep disabled in production)
    ENABLE_API_DOCS: bool = False

    # Startup DDL safety guard: keep False so Alembic owns migration DDL by default.
    # Set True only for ephemeral local/dev environments without Alembic.
    RUN_STARTUP_DDL: bool = False

    # Explicit local-demo simulation ACK adapter flag (keep False in production/staging).
    # Only cameras with transport_mode='simulation' and device_identifier='demo-sim:*' use it.
    DEMO_SIMULATION_ENABLED: bool = False

    # Authenticated Windows dual-camera relay agent settings (empty token disables agent WS fail-closed)
    CAMERA_AGENT_TOKEN: str = ""
    CAMERA_FRAME_TTL_SECONDS: float = 10.0
    CAMERA_HEARTBEAT_TIMEOUT_SECONDS: float = 15.0
    CAMERA_MAX_FRAME_BYTES: int = 512000
    CAMERA_PARAMETER_ACK_TIMEOUT_SECONDS: float = 5.0

    # Dynamic IP/ONVIF/RTSP credential encryption key (Fernet base64 key; falls back to derived JWT_SECRET in dev)
    CAMERA_CREDENTIAL_KEY: str = ""

    # ONVIF PoE IP camera discovery & SSRF protection:
    # - Private RFC1918 IPv4 LAN ranges are allowed by default; optional comma-separated CIDRs extend allowlist.
    # - Keep backend direct LAN multicast OFF in cloud/EC2 deployments (discovery must run on onsite agent).
    ONVIF_ALLOWED_CIDRS: str = ""
    ONVIF_ALLOW_BACKEND_LAN_DISCOVERY: bool = False

    # Short-lived revocable camera-scoped stream authorization token TTL (seconds)
    STREAM_TOKEN_TTL_SECONDS: int = 300

    # One-time Inspector password-setup invitation expiry (hours)
    INSPECTOR_INVITATION_EXPIRE_HOURS: int = 48

    # Managed Cloudflare Tunnel & Access settings (backend-only; NEVER expose in frontend VITE_* vars)
    CLOUDFLARE_API_TOKEN: str = ""
    CLOUDFLARE_ACCOUNT_ID: str = ""
    CLOUDFLARE_ZONE_ID: str = ""
    CLOUDFLARE_TUNNEL_ID: str = ""
    CLOUDFLARE_STREAM_DOMAIN: str = ""
    CLOUDFLARE_ACCESS_AUD: str = ""
    CLOUDFLARE_STREAM_ORIGIN_SERVICE: str = "http://127.0.0.1:8000"

    # Distributed rate limiting (Redis-backed with dedicated prefix + bounded in-memory fallback)
    RATE_LIMIT_ENABLED: bool = True
    RATE_LIMIT_KEY_PREFIX: str = "rl:"
    TRUSTED_PROXY_IPS: str = "172.18.0.1,127.0.0.1"
    RATE_LIMIT_LOGIN_IP_PER_MIN: int = 10
    RATE_LIMIT_LOGIN_USER_PER_MIN: int = 5
    RATE_LIMIT_REGISTER_PER_HOUR: int = 5
    RATE_LIMIT_REFRESH_PER_MIN: int = 20
    # Existing ManagementDashboard polls 14 endpoints every 3s (~280 req/min/tab).
    # 600 req/min/user allows 2 concurrent dashboard tabs without locking out users.
    RATE_LIMIT_USER_API_PER_MIN: int = 600
    RATE_LIMIT_ANON_API_PER_MIN: int = 120
    RATE_LIMIT_ADMIN_MUTATION_PER_MIN: int = 30
    RATE_LIMIT_STREAM_HEALTH_PER_MIN: int = 30
    RATE_LIMIT_WS_PER_MIN: int = 20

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
