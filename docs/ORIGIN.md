# Origin of this code

This project is an independent product. It started on 2026-12-10 as a copy of selected
modules from SSMS (`D:\FaceRecognition`), commit `3940ab35b6e3e23555043c92005ab31c91f83f77`
(branch `attendance-hardening`). Nothing here imports, links to, or shares data with SSMS.
Uncommitted SSMS work at that time (three frontend files) was not copied.

## Copied

| Module | Why the school needs it |
|---|---|
| `backend/` | Face recognition, enrolment, attendance recognition, edge ingestion, API gateway |
| `auth-service/` | Accounts, roles, sessions, attendance, gradebook, timetable versions, invoicing |
| `frontend/` | Operator web interface |
| `timetable/` | Timetable solver, preflight checks, verifier, job queue |
| `edge-node/` | Camera edge service; pattern for the future bell controller |
| Root tooling | `.gitignore`, secret-scan and dependency-scan configuration, CI workflow |

## Not copied

- `obe-agent-service/` and all OBE code (outcome-based education is not used by schools).
- `timetable-mobile/` (the school mobile client will read the server-published timetable later).
- `Research_analysis/`, `archive/`, `Uetmardan_timetable/`, `docs/`.
- `auth-service/scripts/` (one-off imports of one university's departments and timetable resources).
- All `.env` files, databases, vector data, model weights, caches, virtual environments, `node_modules`.
- The Render deploy workflow (this product has no deployment target yet).

## Changed after copying

- OBE removed from auth-service, migrations, frontend, Docker image, process supervisor and CI.
- Own identity: Compose project `schoolsms`, database and user `schoolsms`, token audience
  `schoolsms-api`, vector collection `schoolsms_arcface_v1`.
- Own ports so both products run on one machine:

| Process | SSMS | School |
|---|---|---|
| Frontend | 3000 | 3100 |
| Backend API | 8000 | 8100 |
| Auth service | 3005 | 3105 |
| Timetable service | 8020 | 8120 |
| Vite dev origin (CORS) | 5173 | 5174 |

## Deliberately kept from SSMS

- Internal PostgreSQL names such as `iridai_tenant_matches` and the `iridai.tenant_id` setting.
  They live inside this project's own database and renaming them touches over a hundred
  statements with no gain in separation.
- The edge package name `ssms_edge`.
- University terms in the data model (semester, department, course offering, credit hours).
  Phase 1 of `SCHOOL_PLAN.md` replaces them with the school model.
