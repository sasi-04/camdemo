# FEDS Console — Production Readiness, Deployment & Rollback Plan

> **PLANNING DOCUMENT ONLY — DO NOT DEPLOY WITHOUT EXPLICIT APPROVAL.**
> No changes were made to Netlify (`https://feds-camera-control.netlify.app/`), AWS EC2, production databases, MQTT brokers, or Redis instances.

---

## 1. Current Frontend Deployment (Netlify)
- **Live URL:** `https://feds-camera-control.netlify.app/`
- **Repository config:** [netlify.toml](../netlify.toml)
  - `base = "frontend"`, `command = "npm run build"`, `publish = "dist"`, `NODE_VERSION = "22"`
  - SPA fallback redirect: `/* -> /index.html` (`200`) — covers `/accept-invitation`, `/routes`, `/buses`, `/configuration`, etc.
  - Security headers configured: `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(self), microphone=(), geolocation=()`.
- **Required Netlify build-time env vars** (from [frontend/.env.production.example](../frontend/.env.production.example)):
  - `VITE_API_BASE_URL=https://zigfeds.zusan.in` *(no secrets allowed in `VITE_*`)*
  - `VITE_WS_BASE_URL=wss://zigfeds.zusan.in` *(optional; derived from API URL if omitted)*

## 2. Current Backend Deployment (AWS EC2)
- **Local Git state inspected:** Branch `feat/dual-camera-relay`, HEAD `a151115` (with significant uncommitted Phase 1A–2C, Role Separation Finalization, Inspector Portal, and MQTT Mosquitto rebuild changes — **must be reviewed and merged cleanly to `main` before any EC2 deploy**).
- **Production compose:** [docker-compose.prod.yml](../docker-compose.prod.yml)
  - Services: `prod_login_api` (`127.0.0.1:8000:8000`), `prod_login_worker`, `prod_login_database`, `prod_login_redis`, `prod_mqtt_broker` (`eclipse-mosquitto:2.0.20` over TLS `8883`, volume `./mqtt/prod/`).
  - Read-only API root filesystem with `/tmp` tmpfs and `no-new-privileges:true`.
- **Apache reverse proxy:** [deploy/apache/camera-control-ssl.conf](../deploy/apache/camera-control-ssl.conf)
  - Proxies `/api/` and `/health` to `127.0.0.1:8000` and `/api/v1/ws` + `/api/v1/super-admin/test-camera/ws/` over WebSocket.
  - **NOTE — LIVE EC2 NOT PROBED:** Actual running EC2 Git commit, DB size, PostgreSQL version, and live Alembic revision could not be queried from this local session without SSH/production authorization. Confirm on EC2 before scheduling cutover.

## 3. Production Discrepancies (Fixed Locally; Verify on Live EC2 Before Deploy)
1. **Mosquitto vs EMQX mismatch — FIXED LOCALLY:**
   - [deploy/deploy.sh](../deploy/deploy.sh) and [deploy/rollback.sh](../deploy/rollback.sh) now match [docker-compose.prod.yml](../docker-compose.prod.yml) (`prod_mqtt_broker`, `./mqtt/prod/mosquitto.conf`, `./mqtt/prod/certs/server.crt`).
   - **Action before deploy:** Confirm on live EC2 whether Mosquitto or legacy EMQX is currently running before executing automated deploy.
2. **Apache WebSocket proxy rules — FIXED LOCALLY:**
   - [deploy/apache/camera-control-ssl.conf](../deploy/apache/camera-control-ssl.conf) now includes `RewriteRule` + `ProxyPass` entries for `/api/v1/camera-agent/ws` and `/api/v1/camera/([0-9]+)/stream-ws` ahead of `/api/`.
   - **Action before deploy:** Apply updated conf on EC2 and run `sudo apache2ctl configtest && sudo systemctl reload apache2`.
3. **Compose safety env passthrough — FIXED LOCALLY:**
   - [docker-compose.prod.yml](../docker-compose.prod.yml) now explicitly passes `RUN_STARTUP_DDL` (`false`), `DEMO_SIMULATION_ENABLED` (`false`), `WS_ALLOWED_ORIGINS` (`""` fallback to `CORS_ORIGINS`), and `INSPECTOR_INVITATION_EXPIRE_HOURS` (`48`).
4. **CORS / WebSocket origin allowlist:**
   - Ensure EC2 `.env.prod` includes `https://feds-camera-control.netlify.app` (no trailing slash) in `CORS_ORIGINS` (and `WS_ALLOWED_ORIGINS` if set separately).
5. **Password policy bump (`4 → 12` chars):**
   - Existing users keep login compatibility via Argon2id. Newly created users, resets, invitations, and password changes enforce `12..128` characters. Communicate this to admins before rollout.

## 4. Database Schema & Alembic Migrations
- **Repo Alembic head:** `0014_inspector_invitations`
- **Local original DB (`logindockerdemo`):** `0004_camera_heartbeat_fields` (`8` users, `4` cameras) — untouched.
- **Local isolated demo DB (`feds_local_demo`):** `0014_inspector_invitations` (migrated from verified dump of `logindockerdemo`, cleaned to 5 users + 2 simulation cameras + demo fleet).
- **Migrations introduced between `0004` and `0014`:**
  - `0005`–`0008`: test camera tables & existing schema history *(pre-existing blank-DB bug in `0005_test_camera_tables.py` — never run against empty prod without verifying)*
  - `0009_user_can_create_inspectors` (`users.can_create_inspectors` defaults to `FALSE` — fail-closed for existing Admins)
  - `0010_route_master_and_buses` (unified `routes` table + `buses` + `bus_route_assignments` — no `agencies` table)
  - `0011_fleet_validators_jetsons` (`validator_devices` + `jetson_devices` with composite same-bus FK `ON DELETE RESTRICT`)
  - `0012_camera_bus_feds_select` (nullable `cameras.bus_id`, `camera_bus_assignments`, `feds_camera_selections`, immutable `feds_camera_selection_history`)
  - `0013_inspector_fleet_scoping` (`inspector_route_assignments`, `inspector_bus_assignments`)
  - `0014_inspector_invitations` (CSPRNG SHA-256 `inspector_invitations` table)
- **Existing production passenger validation preservation:** `passenger_validations.bus_id` remains untouched; new bus FK is additive and nullable.

## 5. Required Production Environment Variables Checklist (EC2 `.env.prod`)
- `RUN_STARTUP_DDL=false` (Alembic owns schema DDL)
- `DEMO_SIMULATION_ENABLED=false` (strictly fail-closed in production — never enable demo simulation in prod!)
- `ENABLE_API_DOCS=false`
- `CORS_ORIGINS` includes `https://feds-camera-control.netlify.app`
- `CAMERA_AGENT_TOKEN` set to strong random secret (matching site camera agents)
- `CAMERA_CREDENTIAL_KEY` set to valid Fernet key for encrypting RTSP/ONVIF credentials
- `INSPECTOR_INVITATION_EXPIRE_HOURS=48` (or client-approved TTL)
- `CLOUDFLARE_*` variables (only once client/lead supplies real tunnel credentials)
- **Never commit** `.env.prod` or `.demo-local-credentials.json`.

## 6. Build Requirements
- **Frontend:** Node.js `22`, `npm ci && npm run build` (`vite build` verified green: `3.24s`).
- **Backend:** Python `3.10+`, `Dockerfile` builds `api` & `worker` images with `psycopg[binary]` (`psycopg3`), `pwdlib` (Argon2id), `cryptography`, `redis`, `paho-mqtt`, `Pillow`.

## 7. Controlled Pre-Deploy & Backup Procedure (After Approval Only)
1. Merge reviewed changes to `main` (exclude `.demo-local-credentials.json`, `.demo-backup/`, and test-only demo scripts from prod execution).
2. Fix `deploy/deploy.sh` broker check (`prod_mqtt_broker` vs `prod_emqx_edge`) and Apache camera-relay WS proxy rules.
3. On EC2, record current commit (`git rev-parse HEAD`) and current Alembic revision (`docker exec prod_login_api alembic current`).
4. Take timestamped custom-format backup **and verify TOC**:
   ```bash
   docker exec prod_login_database pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc -f /tmp/pre_release.dump
   docker cp prod_login_database:/tmp/pre_release.dump "/opt/camera-control/backups/pre_release_$(date -u +%Y%m%dT%H%M%SZ).dump"
   docker exec prod_login_database pg_restore --list /tmp/pre_release.dump | head -n 40
   docker exec prod_login_database rm -f /tmp/pre_release.dump
   ```
5. Test restoring that dump onto a **temporary staging DB** and run `alembic upgrade head` there first.
6. Confirm zero `DEMO-*` / `demo-sim:*` rows exist or will be created in production.

## 8. Deployment Steps (After Staging Sign-Off & Explicit Approval)
1. Update `.env.prod` (`DEMO_SIMULATION_ENABLED=false`, `RUN_STARTUP_DDL=false`, `CORS_ORIGINS`, `CAMERA_CREDENTIAL_KEY`, `CAMERA_AGENT_TOKEN`).
2. Update Apache SSL config for `/api/v1/camera-agent/ws` & `/api/v1/camera/*/stream-ws`, run `sudo apache2ctl configtest && sudo systemctl reload apache2`.
3. Rebuild and start `api` + `worker` (do **not** recreate `db`, `redis`, or `mqtt-broker` volumes):
   ```bash
   docker compose --env-file .env.prod -f docker-compose.prod.yml build api worker
   docker compose --env-file .env.prod -f docker-compose.prod.yml up -d --no-deps api worker
   docker exec prod_login_api alembic upgrade head
   ```
4. Deploy frontend via Netlify (`main` branch build from `netlify.toml`) — or verify Netlify env vars first (`VITE_API_BASE_URL=https://zigfeds.zusan.in`).
5. **Do NOT run `scripts/seed_local_demo.py` on EC2.**

## 9. Post-Deploy Health Checks
- `GET https://zigfeds.zusan.in/health` → `database: connected`, `redis: connected`, `mqtt: connected`, `mqtt_subscribed: true`.
- Verify `alembic current` == `0014_inspector_invitations (head)`.
- Verify Super Admin login → Route Master, Bus Management, Global Parameter Library, Audit Logs load `200`.
- Verify Admin login → `DELETE /api/v1/admin/users/{id}` returns `403`, `POST /api/v1/queue/worker/pause` returns `403`, `REVOKED` camera lifecycle returns `403`, `can_create_inspectors` enforced.
- Verify public `POST /api/v1/auth/register` returns `403`.
- Verify `/accept-invitation` loads via Netlify SPA fallback (`200`).
- Verify `DEMO_SIMULATION_ENABLED` is `false` and `passenger_validations` continues ingesting live MQTT messages.

## 10. Rollback Procedure
- **Application rollback:** Run `deploy/rollback.sh <PREV_SHA>` (after aligning broker name) — restores previous commit, rebuilds `api`/`worker`, leaves PostgreSQL/Redis/MQTT volumes intact.
- **Database rollback (only if migration corrupted state):** Do **not** blindly run `alembic downgrade` on live data containing new fleet records. Restore the verified pre-migration `.dump` into a recovery database first, inspect row counts, then swap cleanly.
- **Frontend rollback:** Roll back to the previous published deploy in Netlify UI (instant atomic switch).

## 11. Key Risks & External Blockers
- **Unresolved external inputs:**
  1. Client-approved 10 global camera parameter definitions (keys, ranges, defaults, hardware support matrix).
  2. Technical lead's SeedJetson Linux camera agent communication contract.
  3. Cloudflare Tunnel credentials (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ZONE_ID`, `CLOUDFLARE_TUNNEL_ID`, `CLOUDFLARE_STREAM_DOMAIN`).
  4. Outbound email provider for delivering Inspector invitation links automatically.
- **Live EC2 unknowns:** Exact deployed commit SHA, PostgreSQL version, live Alembic revision, and whether Mosquitto or EMQX is currently running on EC2.
- **Pre-existing `alembic/versions/0005_test_camera_tables.py`:** Blank-DB issue documented earlier (safe on existing DBs already past `0005`).
- **Pre-existing `tests/test_redis_pipeline.py::test_21`:** Tracked separately in verification report.
