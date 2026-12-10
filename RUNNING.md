# Running the School Management and Security System

Commands to start, test and check the whole project on Windows (PowerShell).
Run them from the repository root `D:\School Management and Security System` unless a step says otherwise.

## 1. One-time setup

```powershell
# Configuration: copy the examples, then fill in real values (never commit .env files)
Copy-Item .env.example .env
Copy-Item backend\.env.example backend\.env
Copy-Item auth-service\.env.example auth-service\.env
Copy-Item frontend\.env.example frontend\.env

# Python (one venv for backend and timetable)
python -m venv .venv
.\.venv\Scripts\pip install -r backend\requirements.txt -r backend\requirements-dev.txt
.\.venv\Scripts\pip install -e timetable

# Node
cd auth-service; npm install; cd ..
cd frontend; npm install; cd ..
```

PostgreSQL 16 (with pgvector) and Qdrant 1.15 must be running and match
`DATABASE_URL` / Qdrant settings in `backend\.env`. Use a database and a Qdrant
collection of this project's own (`schoolsms`, `schoolsms_arcface_v1`), never the SSMS ones.

## Local database

On this development machine the project uses its own PostgreSQL instance on port 5433
(data in `.local\pgdata`, never committed). It does not start with Windows:

```powershell
.\scripts\local-db.ps1 start     # also: stop, status
```

To create it on another machine: `initdb -D .local\pgdata -U pgadmin -A scram-sha-256 --pwfile=<file>`,
start it, then create a `schoolsms` owner role, a `schoolsms_control` role with `BYPASSRLS` that is a
member of `schoolsms`, and a `schoolsms` database owned by `schoolsms`. Put both URLs in
`backend\.env` and `auth-service\.env`. Face vectors use a local folder (`QDRANT_PATH` in `backend\.env`).

With two roles, the first start fails once: the control role applies the migrations and so owns
every table, and the runtime role cannot read them yet (the timetable service stops with
"permission denied for table timetable_generation_jobs"). After that first start, grant access
once and start again:

```powershell
& "C:\Program Files\PostgreSQLin\psql.exe" -v ON_ERROR_STOP=1 -f scripts\local-db-grants.sql "<CONTROL_DATABASE_URL>"
```

The file also sets default privileges, so tables added by later migrations need no second run.

## 2. Start everything (local, no Docker)

Two terminals:

```powershell
# Terminal 1 — backend: runs auth (applies all migrations), timetable and the API
cd backend; ..\.venv\Scripts\python.exe run_unified.py
```

```powershell
# Terminal 2 — frontend
cd frontend; npm run dev
```

Optional third terminal, for background timetable generation:

```powershell
$env:PYTHONPATH = "backend;timetable\src"; .\.venv\Scripts\python.exe -m timetable.worker
```

| Process | Address | Started by |
|---|---|---|
| Frontend (Vite) | http://localhost:3100 | `npm run dev` |
| Backend API (public) | http://localhost:8100 (`/health`) | `run_unified.py` |
| Auth + academics routes | 127.0.0.1:3105 (`/health`) | `run_unified.py` |
| Timetable service | 127.0.0.1:8120 (`/health/ready`) | `run_unified.py` |

First administrator: `cd auth-service; npm run bootstrap:super-admin`.

### A school to sign in to (local only)

A fresh database has no accounts. For local work, create a test school, its administrator and eight teachers:

```powershell
cd auth-service; npm run seed:dev
```

The sign-in details are written to `.local\dev-accounts.txt`, which git ignores. The command is safe to repeat, refuses to run in production, and refuses a database that is not on this machine. A real school is created differently: `npm run bootstrap:super-admin` makes the platform owner account, who then creates the school and its first administrator from the platform screen.

## 3. Start everything (Docker)

```powershell
docker compose up -d --build     # frontend at http://localhost:3100
docker compose ps
docker compose logs -f backend
docker compose down              # stop (keeps data volumes; never add -v unless you mean to delete data)
```

The Compose project is named `schoolsms`, so its containers and volumes
(`schoolsms_postgres_data`, `schoolsms_qdrant_data`, model caches) are separate from SSMS.

## 4. Tests

```powershell
# Auth service (PGlite runs every migration; no database needed), ~4 min
cd auth-service; npm test; cd ..

# Frontend
cd frontend; npm test; npm run build; cd ..

# Backend (a dummy DATABASE_URL is enough for collection)
cd backend; $env:DATABASE_URL = "postgresql://test:test@localhost/test"; ..\.venv\Scripts\python.exe -m pytest -q -p no:cacheprovider --basetemp=..\.pytest_tmp tests; cd ..

# Timetable solver
cd timetable; ..\.venv\Scripts\python.exe -m pytest -q -p no:cacheprovider --basetemp=..\.pytest_tmp tests; cd ..

# Edge node
cd edge-node; ..\.venv\Scripts\python.exe -m pytest -q -p no:cacheprovider --basetemp=..\.pytest_tmp tests; cd ..
```

One file at a time, for example the attendance policy tests:

```powershell
cd auth-service; node --test tests/attendance-session-policy.test.js
```

## 5. Quick health check before a commit

```powershell
cd frontend; npm run build
cd ..\auth-service; node --check src/server.js; node --check src/auth.js
cd ..; python -m compileall -q backend
docker compose config
```

## 6. Security scans

CI runs Gitleaks, OSV-Scanner, Semgrep, zizmor and Trivy on every push; the jobs and their
settings are in `.github/workflows/ci.yml`.

## Notes

- The default pytest temp folder is blocked on this machine, so keep `--basetemp=..\.pytest_tmp`.
- `npm test` in `auth-service` runs 2 test files at a time; more ran out of memory on an 8 GB machine.
- The edge node runs per camera: `python -m ssms_edge --config edge-node\config.json`. Create `config.json` from `config.example.json` first (see `docs/modules/edge-node.md`).
