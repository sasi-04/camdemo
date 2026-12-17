# Camera Control & Passenger Detection System

Full-stack application built with **FastAPI**, **PostgreSQL 18**, **MQTT (paho-mqtt)**, and **React (Vite)**.

## Project Structure

```text
.
├── app/                      # FastAPI backend application
│   ├── api/                  # Route handlers (auth, admin, super_admin, camera, permissions, policies, passenger)
│   ├── core/                 # Config, logging, rate limiter, JWT security
│   ├── db/                   # SQLAlchemy engine & session setup
│   ├── models/               # SQLAlchemy ORM models
│   ├── schemas/              # Pydantic request/response schemas
│   ├── services/             # MQTT subscriber & message processor
│   ├── dependencies.py       # Auth & DB FastAPI dependencies
│   └── main.py               # App entry point, health & startup lifecycle
├── frontend/                 # React + Vite frontend
│   ├── public/               # Static assets
│   └── src/
│       ├── components/       # Shared UI components
│       ├── pages/            # AuthPage, UserDashboard, AdminDashboard, SuperAdminDashboard, ManagementDashboard
│       ├── services/         # API & auth fetch wrappers (with token refresh)
│       ├── styles/           # Auth & management stylesheets
│       └── test/             # Vitest + React Testing Library specs
├── tests/                    # Pytest integration & RBAC/validation suites
├── scripts/                  # PowerShell utility & manual smoke-test scripts
│   └── smoke_tests/          # Interactive API smoke-test scripts
├── Dockerfile
├── docker-compose.yml
└── requirements.txt
```

## Running the Project

### Backend & Database (Docker Compose)
```bash
docker compose up -d --build
```
- Backend API: `http://localhost:8000` (`GET /health`)
- PostgreSQL: `localhost:5433`

### Frontend (Vite Dev Server)
```bash
cd frontend
npm install
npm run dev -- --host 0.0.0.0 --port 5173
```
- Local UI: `http://localhost:5173`
- LAN / Wi-Fi UI: `http://<your-ip>:5173`

## Running Tests

### Backend (`pytest`)
```bash
.\venv\Scripts\python.exe -m pytest -v
```

### Frontend (`vitest`)
```bash
cd frontend
npm test
```
