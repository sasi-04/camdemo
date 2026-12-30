# Camera Control & Passenger Detection System

Enterprise camera parameter control, passenger MQTT validation, Redis Streams buffering, sequential worker processing, live WebSocket observability, and audit-logged monitoring platform built with **FastAPI**, **PostgreSQL 18**, **Eclipse Mosquitto 2.0.20 (`paho-mqtt`)**, **Redis Streams + Pub/Sub**, **Docker Compose**, and **React + Vite**.

---

## 1. Architecture Diagram

```text
Camera / Bus Devices
      |
      | MQTT Publish (QoS 1)
      v
Mosquitto Broker (TLS: mqtt-broker:8883)
      |
      | MQTT Subscribe (QoS 1, no DB writes in callback)
      v
FastAPI API + MQTT Subscriber (api container)
      |
      +--> Redis XADD (camera:messages)
      +--> Redis Pub/Sub (camera:events)
      |
      v
Redis 7 (redis container: AOF + RDB persistence, maxmemory 256mb, noeviction)
      |
      | Consumer Group (camera:processors, REDIS_BATCH_SIZE=1)
      v
Background Worker (worker container: app.services.message_worker)
      |
      +--> Recover pending (id="0" + XAUTOCLAIM)
      +--> Validate (201/301/username/full_name) + DB idempotency
      +--> PostgreSQL 18 Commit (db container: passenger_validations)
      +--> Redis XACK (after DB commit or safe DLQ move)
      +--> Redis Pub/Sub (camera:events)
      |
      v
FastAPI WebSocket Manager (/api/v1/ws) + REST API
      |
      v
React + Vite Enterprise UI (Light / Dark / System Themes)
```

### Failure, Retry & Dead-Letter Flow

```text
Worker picks message from camera:messages
   |
   +--> Valid (201 + matching active user) --------> DB commit (UNIQUE message_id) -> Redis XACK
   |
   +--> Business rejection / bad format -----------> Increment rejection metric ------> Redis XACK
   |     (status 301, unknown user, name mismatch, invalid UTF-8)
   |
   +--> Temporary DB / infra error ----------------> Exponential backoff (2s..60s)
          |
          +--> retry_count > MESSAGE_MAX_RETRIES (5)
                 |
                 v
               XADD to camera:messages:dlq (original payload preserved)
                 |
                 v
               Redis XACK on camera:messages
```

---

## 2. Frontend Page & Component Structure

- **Themes & Design System:**
  - `frontend/src/styles/tokens.css`, `frontend/src/styles/ui.css`, `frontend/index.html` (no-flash theme initialization supporting `light`, `dark`, and `system`)
  - `frontend/src/context/ThemeContext.jsx`, `frontend/src/context/PreferencesContext.jsx`
  - `frontend/src/components/layout/AppShell.jsx` (collapsible responsive sidebar, top status bar, WebSocket status badge, theme switcher)
  - `frontend/src/components/ui/`: `Badge.jsx`, `Button.jsx`, `DataTable.jsx`, `Dialog.jsx`, `Input.jsx`, `Select.jsx`, `StateBanner.jsx`, `ThemeSwitcher.jsx`, `Tooltip.jsx`, `index.js`
- **Role Portals:**
  - `frontend/src/pages/AuthPage.jsx` (JWT login, registration, session-expired notices)
  - `frontend/src/pages/ManagementDashboard.jsx` (Super Admin & Admin operational portal orchestrating all monitoring, management, and queue sections)
  - `frontend/src/pages/UserDashboard.jsx` (Viewer / normal user read-only & granted parameter portal)
- **Dashboard Sections (`frontend/src/pages/sections/`):**
  - `OverviewSection.jsx` — KPI summary, live health grid, queue/message counters, active alerts, recent operational activity
  - `LiveCameraStatusSection.jsx` — Real-time camera status (`online`/`offline`/`inactive`), heartbeat age, last message timestamp, latest error
  - `PassengerValidationSection.jsx` — Paginated passenger validation records + quick queue metrics
  - `MessageExplorerSection.jsx` — Server-side paginated/filtered stream & DLQ payload inspector with detail dialog
  - `QueueManagementSection.jsx` — Queue depth, pending/processing/DLQ counts, Pause/Resume Worker (with confirmation & audit), DLQ Replay
  - `SystemMonitoringSection.jsx` — Dedicated health & runtime cards for API, EMQX, Redis (memory, policy, AOF/RDB), Worker, and PostgreSQL (pool metrics)
  - `AlertsSection.jsx` — Threshold-driven active/resolved alerts (`critical`, `warning`, `info`), auditable Acknowledge action, configurable thresholds form
  - `ReportsHistorySection.jsx` — Searchable/filtered operational reports with CSV export
  - `SettingsSection.jsx` — Theme preference, table density, date/time format, and profile settings
- **Services:**
  - `frontend/src/services/apiService.js` — Authenticated REST client with automatic refresh-token retry
  - `frontend/src/services/wsService.js` — Singleton authenticated WebSocket client with ping/pong heartbeat and exponential reconnect backoff

---

## 3. Backend Module Structure

```text
app/
├── api/
│   ├── auth.py                   # Register, login, token refresh, logout
│   ├── camera.py                 # User camera views & granted parameter reads
│   ├── admin.py                  # Admin camera/parameter/permission & dashboard summary
│   ├── super_admin.py            # Full user, camera, parameter, policy & role management
│   ├── parameter_management.py   # Dynamic parameter type & definition library
│   ├── parameter_allocation.py   # Camera-parameter assignments
│   ├── camera_permissions.py     # Granular user camera-parameter grants
│   ├── access_policy.py          # Admin edit policy configuration
│   ├── passenger.py              # Passenger validation list, /paged explorer & bus lookup
│   ├── queue.py                  # Queue status, /messages, /dlq, reprocess, worker pause/resume, audit
│   ├── monitoring.py             # System telemetry, alerts, alert acknowledge, alert thresholds
│   ├── ws.py                     # Authenticated WebSocket endpoint (/api/v1/ws)
│   └── router.py                 # Central API v1 router registration
├── core/
│   ├── config.py                 # Pydantic settings (.env)
│   ├── logging_config.py         # Structured logging
│   ├── rate_limiter.py           # SlowAPI rate limiting
│   └── security.py               # JWT creation & verification helpers
├── db/
│   └── database.py               # SQLAlchemy engine & SessionLocal
├── models/                       # ORM models (User, Camera, CameraParameter*, PassengerValidation, RefreshToken, ConfigurationLog, ...)
└── services/
    ├── mqtt_client.py            # Paho MQTT subscriber -> immediate Redis XADD + Pub/Sub
    ├── redis_queue.py            # Redis client, Consumer Groups, XAUTOCLAIM, retry, DLQ, pause, audit, thresholds
    ├── passenger_processor.py    # Business validation logic (201/301, user/name match) & DB idempotency
    ├── message_worker.py         # Sequential worker loop, exponential backoff & container --healthcheck
    ├── event_bus.py              # Cross-process Redis Pub/Sub publisher (camera:events)
    ├── ws_manager.py             # FastAPI WebSocket connection manager + Redis Pub/Sub listener
    ├── monitoring_service.py     # API, EMQX, Redis, Worker & PostgreSQL runtime collection
    └── alert_service.py          # Threshold alert computation & acknowledgement tracking
```

---

## 4. API & WebSocket Documentation

### Operational, Queue & Monitoring Endpoints

| Method | Path | Auth Role | Purpose |
| --- | --- | --- | --- |
| `GET` | `/health` | Public | Live DB, Redis, MQTT connection status and active WebSocket count |
| `GET` | `/api/v1/queue/status` | Admin / Super Admin | Stream depth, pending count, DLQ count, oldest pending age, worker status & counters |
| `GET` | `/api/v1/queue/messages` | Admin / Super Admin | Server-side paginated Message Explorer (`stream`: `main`/`dlq`, `search`, `topic`, `limit`, `offset`) |
| `GET` | `/api/v1/queue/dlq` | Admin / Super Admin | List dead-letter entries with original payload and failure reason |
| `POST` | `/api/v1/queue/dlq/{entry_id}/reprocess` | Admin / Super Admin | Re-enqueue a DLQ entry back to `camera:messages` and record audit entry |
| `POST` | `/api/v1/queue/worker/pause` | Admin / Super Admin | Pause background worker consumption (audit logged + `worker.status` event) |
| `POST` | `/api/v1/queue/worker/resume` | Admin / Super Admin | Resume background worker consumption (audit logged + `worker.status` event) |
| `GET` | `/api/v1/queue/audit` | Admin / Super Admin | Recent auditable queue/alert operator actions |
| `GET` | `/api/v1/passenger/validations/paged` | Admin / Super Admin | Paginated validation records (`search`, `bus_id`, `status_code`, `limit`, `offset`) |
| `GET` | `/api/v1/monitoring/system` | Admin / Super Admin | Aggregated telemetry for API, EMQX, Redis, Worker & PostgreSQL |
| `GET` | `/api/v1/monitoring/alerts` | Admin / Super Admin | Active threshold/connectivity alerts with acknowledgement state |
| `POST` | `/api/v1/monitoring/alerts/{alert_id}/acknowledge` | Admin / Super Admin | Acknowledge an alert (persisted in Redis hash + audit log + `alert.resolved` WS event) |
| `GET` / `PUT` | `/api/v1/monitoring/thresholds` | Admin (GET) / Super Admin (PUT) | Read or update warning/critical queue backlog & failure alert thresholds |

### WebSocket Endpoint (`WS /api/v1/ws`)

- **Authentication:** `?token=<access_jwt>` query parameter or `Authorization: Bearer <access_jwt>` header (validated via `app/api/ws.py`; rejects invalid/inactive tokens with close code `4401` / `4403`).
- **Heartbeat:** Client sends `"ping"` or `{"type":"ping"}`; server replies with `{"event":"pong", ...}`.
- **Envelope Format:**
  ```json
  {
    "event": "queue.updated",
    "event_id": "uuid-v4",
    "timestamp": "2026-12-18T11:54:00+00:00",
    "data": {}
  }
  ```
- **Broadcast Event Types (via Redis Pub/Sub `camera:events`, filtered by user role):**
  - `system.connected`, `pong`, `system.health`
  - `mqtt.message.received`
  - `queue.updated`
  - `message.processing`, `message.processed`, `message.failed`, `message.retrying`, `message.dlq`
  - `worker.status`
  - `camera.status`
  - `alert.resolved`

---

## 5. Redis Streams & Keys

- **Main Stream:** `camera:messages`
- **Consumer Group:** `camera:processors` (default consumer `worker-1`, `REDIS_BATCH_SIZE=1`)
- **Dead-Letter Stream:** `camera:messages:dlq`
- **Live Event Pub/Sub Channel:** `camera:events`
- **State & Observability Keys:**
  - `camera:queue:metrics` (counters & processing time aggregates)
  - `camera:worker:heartbeat:<consumer>` (worker liveness TTL)
  - `camera:worker:paused` (worker pause flag)
  - `camera:queue:audit` (operator action audit list)
  - `camera:monitoring:thresholds` (alert warning/critical thresholds)
  - `camera:alerts:acknowledged` (alert acknowledgement metadata)
- **Persistence & Eviction Policy:** `redis:7-alpine` runs with `--appendonly yes --appendfsync everysec --save 60 1000 --maxmemory 256mb --maxmemory-policy noeviction` backed by persistent Docker volume `redis_data`. Under `noeviction`, Redis never drops queued camera messages silently if memory fills; producers receive OOM errors so overload is surfaced rather than hidden.

---

## 6. Database Migrations Summary

| Revision | Description |
| --- | --- |
| `0001_initial_schema` | Core users, cameras, parameters, policies, permissions, refresh tokens, logs, `passenger_validations` |
| `0002_user_camera_admin_scope` | Admin-camera scoping & ownership relationships |
| `0003_passenger_message_id` | Adds nullable unique `passenger_validations.message_id` (`ix_passenger_validations_message_id`) for idempotent worker retries |
| `0004_camera_heartbeat_fields` | Adds nullable `last_heartbeat_at`, `last_message_at`, and `last_error` columns on `cameras` |

---

## 7. Docker Compose Services & Environment Variables

- **Managed Services (`docker-compose.yml`):**
  - `mqtt-broker` (`mqtt_broker` locally / `prod_mqtt_broker` on EC2, port `8883` TLS-only) — Eclipse Mosquitto `2.0.20` with PBKDF2-SHA512 passwords, per-role ACLs, and persistent QoS 1 sessions (`mqtt_data` / `prod_mqtt_data`)
  - `api` (`login_api`, port `8000`) — FastAPI REST + WebSocket server + Paho MQTT subscriber (`clean_session=False`, `manual_ack=True`)
  - `worker` (`login_worker`) — Standalone sequential Redis consumer (`python -m app.services.message_worker`) with `--healthcheck`
  - `redis` (`login_redis`, internal `6379`) — Persistent Redis Streams & Pub/Sub (`redis_data` volume)
  - `db` (`login_database`, host port `5433` -> `5432`) — PostgreSQL 18 (`postgres_data` volume)
- **Configuration & MQTT Documentation:** Defined in `.env` (see `.env.example` and `.env.prod.validate`). Complete MQTT rebuild guides live in [docs/mqtt/](file:///D:/login%20docker%20demo/docs/mqtt/MQTT_ARCHITECTURE.md).

---

## 8. Security Notes

- Every operational REST endpoint and WebSocket stream enforces backend JWT authentication and role checks (`admin` / `super_admin`); frontend permission checks only control UI visibility.
- Queue pause/resume, DLQ replay, threshold updates, and alert acknowledgements write structured entries to the queue audit log.
- Infrastructure credentials (`DATABASE_URL`, `JWT_SECRET`, `MQTT_PASSWORD`) remain server-side in `.env` and are never returned by monitoring APIs or exposed to the React client.

---

## 9. Verification & Performance Test Results

### Automated Test Suites
- **Backend (`pytest -v`):** `100 passed, 6 warnings in 314.84s` across `tests/test_camera_control.py`, `tests/test_exhaustive_cases.py`, and `tests/test_redis_pipeline.py` (using isolated test database and `FakeRedisStreamClient` for deterministic retry, crash-before-ACK, DLQ, pause/resume, alert acknowledgement, and WebSocket tests).
- **Frontend Unit/Integration (`npx vitest run --pool=threads`):** `32 passed (32)` in `src/test/app.test.jsx`.
- **Frontend Production Build (`npm run build`):** `vite build` succeeded in `852ms` (2,267 modules, 0 errors).
- **Frontend Linter (`npm run lint`):** `oxlint` completed in `2.1s` with `0 errors` and `14 warnings` (pre-existing React Compiler hints).

### Live Docker Integration & Controlled Burst Results
Verified against running `login_api`, `login_worker`, `login_redis`, `login_database`, and `emqx-edge` containers after applying migration `0004_camera_heartbeat_fields` (all test DB rows and Redis test metrics were cleaned up afterward):
- **System Health & WebSocket:** `/health` returned `healthy` (`database: connected`, `redis: connected`, `mqtt: connected`); authenticated WS ping/pong, worker pause/resume + audit logging, and cross-process Redis Pub/Sub live events (`mqtt.message.received`, `queue.updated`, `message.processing`, `message.processed`) verified end-to-end.
- **100-Message QoS 1 Burst:** MQTT publish `0.245s` (`408.0 msg/s`); sequential worker drain `11.944s` (`8.4 msg/s`, `avg_processing_ms = 61.77 ms`); Redis peak memory `1.75M`.
- **1,000-Message QoS 1 Burst:** MQTT publish `1.271s` (`786.9 msg/s`); sequential worker drain `85.688s` (`11.7 msg/s`, `avg_processing_ms = 53.73 ms`); Redis peak memory `1.92M`.
- *Note:* During the combined live burst run, 1,103 rows were recorded vs. 1,100 published calls because MQTT QoS 1 redelivery of raw legacy payloads without a client-supplied `message_id` receives a fresh broker-receipt UUID inside `on_message`.

---

## 10. Known Limitations

1. **Sequential Throughput Cap:** With `REDIS_BATCH_SIZE=1`, single-worker sequential DB commits average ~`8–12 msg/s` end-to-end (~`50–62 ms/message` including Pub/Sub publishing). Horizontal scaling via additional consumer group workers (`worker-2`, ...) can increase throughput once per-camera ordering is factored in.
2. **Legacy Payload Identity:** Camera payloads formatted strictly as `201001#Name#username` lack a device-generated UUID, so deduplication after MQTT QoS 1 broker redelivery relies on adding JSON/structured `message_id` at the publisher if strict cross-redelivery deduplication is needed.
3. **Frontend Dev vs. Production Hosting:** Docker Compose runs `mqtt-broker`, `api`, `worker`, `redis`, and `db`; `frontend` is served by Vite (`npm run dev` on port `5173`) or compiled via `npm run build` (`frontend/dist/`) behind Apache `:8080` in production.

---

## 11. Production Deployment & Rollback Checklist

### Deployment Checklist
- [ ] Confirm `.env` exists and uses strong unique secrets (never overwrite production `.env`).
- [ ] Verify `mqtt-broker` TLS port `8883` (`eclipse-mosquitto:2.0.20`) is healthy on the Compose network.
- [ ] Pull/build images and restart cleanly with `docker compose up -d --build`.
- [ ] Apply database migrations forward-only: `docker compose exec -T api alembic upgrade head`.
- [ ] Verify `/health`, `docker compose ps`, Redis `noeviction` + AOF, and Frontend `npm run build`.

### Safe Rollback Procedure (Preserving All Volumes & Data)
1. Stop only application containers (`api`, `worker`): `docker compose stop api worker`.
2. If reverting migration `0004` is required: `docker compose exec -T api alembic downgrade 0003_passenger_message_id` (while `db` stays up). **Never delete `postgres_data` or `redis_data`.**
3. Check out the previous application commit/image tag and start services: `docker compose up -d --build api worker`.

---

## 12. Windows 11 PowerShell Operations Commands

> **Warning:** Never run `docker compose down -v` — `-v` permanently deletes `postgres_data` and `redis_data`.

```powershell
# 1. Install backend & frontend dependencies (local dev / test environment)
.\venv\Scripts\python.exe -m pip install -r requirements.txt
Set-Location frontend; & npm.cmd install; Set-Location ..

# 2. Start services safely (preserving volumes) & check status
docker compose up -d --build
docker compose ps

# 3. Apply Alembic migrations & verify current revision
docker compose exec -T api alembic upgrade head
docker compose exec -T api alembic current

# 4. View service logs
docker compose logs -f api worker redis

# 5. Monitor Redis Streams, consumer group & memory
docker compose exec -T redis redis-cli XLEN camera:messages
docker compose exec -T redis redis-cli XLEN camera:messages:dlq
docker compose exec -T redis redis-cli XINFO GROUPS camera:messages
docker compose exec -T redis redis-cli XINFO CONSUMERS camera:messages camera:processors
docker compose exec -T redis redis-cli XPENDING camera:messages camera:processors - + 20
docker compose exec -T redis redis-cli XREVRANGE camera:messages:dlq + - COUNT 20
docker compose exec -T redis redis-cli INFO memory
docker compose exec -T redis redis-cli INFO persistence

# 6. Run automated backend & frontend tests
.\venv\Scripts\python.exe -m pytest -v
Set-Location frontend; & npx.cmd vitest run --pool=threads; & npm.cmd run build; & npm.cmd run lint; Set-Location ..

# 7. Stop services safely (preserves database and Redis volumes)
docker compose stop
```
