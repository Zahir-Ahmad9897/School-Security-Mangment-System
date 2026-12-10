# School Management and Security System — project map

School edition: period timetables, attendance by face recognition, gradebook, teacher substitution and automatic bells.
Independent product, started as a copy of selected SSMS modules; it shares no code path, database or deployment with SSMS.

## Layout

```
auth-service/        Node + Better Auth: accounts, roles, sessions, attendance, gradebook, timetable versions, invoicing
  src/               routers and policies; migrations.js applies backend/migrations
  tests/             node --test; PGlite runs every migration
backend/             FastAPI: recognition, enrolment, edge ingestion, gateway to auth and timetable
  api/               routers, services, schemas, security (JWT/JWKS check)
  src/               recogniser, liveness, vector store, tenant database access
  migrations/        ordered SQL for the one PostgreSQL database
  run_unified.py     starts auth, timetable and API together
  Dockerfile.unified image that runs all three
frontend/            React 18 + Vite + Tailwind operator interface
timetable/           Python solver (OR-Tools): preflight, solver, verifier, job queue
edge-node/           camera edge service (package ssms_edge); pattern for the bell controller
docs/SCHOOL_PLAN.md  phases, the 15 school rules, status — update when a phase changes
docs/ORIGIN.md       what was copied from SSMS, what was left out, what was renamed
RUNNING.md           setup, start and test commands
docker-compose.yml   project "schoolsms": postgres, qdrant, backend, frontend
```

## Never read

`.venv/`, `node_modules/`, `frontend/dist/`, `.pytest_tmp/`, `__pycache__/`, `edge-node/models/`, `backend/models/`,
any `.env`, `package-lock.json`, `pnpm-lock.yaml`, database or vector data, logs.

## Remote state

Code: https://github.com/Zahir-Ahmad9897/School-Security-Mangment-System (public, branch `main`). No hosted database or deployment yet.
Status check: `git status -sb` and `docs/SCHOOL_PLAN.md`.

## Run and test

See `RUNNING.md`. Short form (PowerShell, from the repository root):

```powershell
cd backend; ..\.venv\Scripts\python.exe run_unified.py        # API 8100, auth 3105, timetable 8120
cd frontend; npm run dev                                       # http://localhost:3100
cd auth-service; npm test
cd frontend; npm test; npm run build
cd backend; $env:DATABASE_URL = "postgresql://test:test@localhost/test"; ..\.venv\Scripts\python.exe -m pytest -q -p no:cacheprovider --basetemp=..\.pytest_tmp tests
cd timetable; ..\.venv\Scripts\python.exe -m pytest -q -p no:cacheprovider --basetemp=..\.pytest_tmp tests
```

## Conventions

- Never edit `D:\FaceRecognition` (SSMS) for school work, and never point this project at the SSMS database, Qdrant collection or ports. To reuse more SSMS code, copy it in and record it in `docs/ORIGIN.md`.
- No OBE. Do not reintroduce outcome-based-education code, tables or the `obe` module key.
- Ports are SSMS ports plus 100 (3100, 3105, 8100, 8120) so both products run on one machine.
- Internal PostgreSQL names still start with `iridai_` (inherited); do not rename them piecemeal.
- The weekly published timetable and dated lesson occurrences are separate things (see `docs/SCHOOL_PLAN.md`).
- Face images are processed in memory and never stored. Never log images, embeddings, tokens or passwords.
- Roles are enforced on the server; a similarity score is never described as certainty.
- Requirements use identifiers such as `FR-TIMETABLE-001`; critical rules get a test.
- Keep status, plans and results in `docs/`, so both Claude Code and Codex see them. `AGENTS.md` and `CLAUDE.md` must stay identical.
