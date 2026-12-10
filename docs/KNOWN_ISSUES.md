# Known issues

Found on 2026-12-10 while documenting the code. All were read from the source; none was reproduced in a running system unless marked. Remove an entry in the commit that fixes it.

## Likely defects

| # | Where | Issue |
|---|---|---|
| 1 | `backend/api/` (`ensure_org_admin`, `ensure_department_admin`, `core/scope.department_scope`) versus `require_role` | Some role checks compare the whole role string and others split on commas. A member holding two roles can pass one kind of check and fail the other. |
| 2 | `backend/api/routers/logs.py`, `GET /reports/recognition` | Requires the `security` module but no role, unlike `/logs`. |
| 3 | `timetable/src/timetable/api.py`, `JobResult` | The job saves `diagnostics` and `stopped`, but the response model has neither field, so they appear to be dropped from `GET /timetable/jobs/{id}`. Check against the frontend before changing. |
| 4 | `timetable/src/timetable/solver.py` versus `validator.py` | A teacher-only blocked interval (no room) is skipped by the solver and counted by the validator. |
| 5 | `timetable/src/timetable/api.py`, `PUT /timetable/drafts/{source}` | Manually edited rows are stored without running `validate_solution`. |
| 6 | `backend/scripts/enroll_batch.py` | Calls `FaceRecognizer.enroll()`, which does not exist. The script cannot run. |
| 7 | `backend/run_unified.py` | The health wait hardcodes port 3105, so overriding `PORT` breaks start-up. |
| 8 | `auth-service/src/management.js` (about line 1544) | The message says semester number must be 1–8; the rule allows 1–14. |
| 9 | `auth-service/src/management.js` (about line 1729) | "Active days must be between 1 and 5" may conflict with migration `132_seven_day_teaching_week.sql`. Not checked. |
| 10 | `frontend/src/App.jsx`, `/account-security` | The route is not wrapped in `ProtectedRoute`. |
| 11 | `backend/api/core/image_io.py` | Imports Pillow, which is not listed in `backend/requirements.txt` (installed only as a dependency of another package). |
| 12 | `backend/api/services/recognition.py` (about line 111) | A comment says security cameras skip liveness; `src/camera_pipeline.requires_liveness` returns true for them. The code is the truth. |

## Configuration and examples

| # | Where | Issue |
|---|---|---|
| 13 | `auth-service/.env.example` and `docker-compose.yml` | `ATTENDANCE_TEST_MODE` defaults to `true`. It must be `false` for real use. |
| 14 | `auth-service/.env.example` | Lists `TIMETABLE_SERVICE_URL`, which no code reads, and points to `docs/operations/account-access.md`, which does not exist. `EMAIL_FROM` still shows the old product name. |
| 15 | `backend/.env.example` | Omits `QDRANT_PATH`, `ATTENDANCE_*`, `EDGE_*`, `RETENTION_PURGE_INTERVAL_SECONDS` and `REQUIRE_ADMIN_MFA`. `PRELOAD_LIVENESS` and `WARMUP_MODELS` are `true` there and `false` in code. |
| 16 | `frontend/.env.example` | With `VITE_API_URL` set, recognition and edge calls go directly to port 8100 while management and timetable calls use the proxy. |
| 17 | `backend/Dockerfile`, `auth-service/Dockerfile` | Not used by Compose, which builds `backend/Dockerfile.unified`. |
| 18 | `edge-node/README.md` | The Jetson step pins `requests==2.32.3`; `requirements.txt` pins `2.34.2`. |
| 19 | `backend/AGENTS.md` | Two lines still describe the older file-based vector index, and its bare `pytest -q` fails on this machine without `--basetemp`. |

## Dead code

- `frontend/src/pages/GradebookPage.jsx` is imported in `App.jsx` but has no route; `CourseGradebook.jsx`, `AdministrativeGradebook.jsx` and `MarkCorrectionRequestForm.jsx` are reachable only through it.
- `frontend/src/api.js`: `login`, `signup`, `fetchAuditLog`, `deleteIdentity`, `requestIdentityDeletion`, `fetchHealth` are exported and unused. `hooks/useUndoRedo.js` is imported nowhere.
- `backend/src/access.py`, `backend/src/tenant_db.py`, `backend/src/attendance.py` are imported by no route or service.
- `timetable/src/timetable/excel_export.py` is called by a test only.

## Old product name still visible

The product was copied from SSMS. These show the old name to users or operators:

- Email subjects and the `User-Agent` (`auth-service/src/email.js`).
- Invoice numbers `SSMS-YYYY-NNNN` (`auth-service/src/invoicing.js`).
- Organization export format name (`auth-service/src/organization-offboarding.js`).
- API title in `/docs` (`backend/api/main.py`); metric names starting `ssms_`.
- `frontend/index.html`, `public/ssms-logo.png` and 12 source files; storage keys `irid-theme` and `irid.timetable-*`. Many frontend tests assert these strings, so a rename must change the tests too.
- Edge node: package `ssms_edge`, environment prefix `SSMS_`, systemd description, example central URL.

Kept on purpose (do not rename piecemeal): PostgreSQL names starting `iridai_`, the tenant setting `iridai.tenant_id`, the NOTIFY channel `ssms_edge_events`, the package name `ssms_edge`. See `ORIGIN.md`.

## University assumptions to replace

These are Phase 1 and Phase 2 work in `SCHOOL_PLAN.md`, listed here so they are not mistaken for defects:

- Data model: semesters, departments, course offerings, credit hours, the `department_admin` role (`modules/auth-service.md`, section 9).
- Solver: 30-minute grid, credit-hour derivation of weekly sessions (repeated in six places), one room per session, `lecture`/`lab` room types only, default rule preset `uet-mardan` (`modules/timetable.md`, sections 5 and 8).
- Interface wording: about 103 uses of "department", 83 of "semester", 75 of "course" across about 39 files (`modules/frontend.md`, section 7).
- Module key `attendance_beta`; the Urdu locale covers only the sidebar labels.

## Not verified at all

- `docker compose config` and any container run (Docker is not available in the development shell).
- The interface in a browser beyond the landing and sign-in pages (they load without console errors; nothing was done while signed in).
- Signing in, creating a school and publishing a timetable: no administrator account exists yet.
- The GitHub CI result for the pushed commits.
