# Backend module (`backend/`)

Written from the code on 2026-12-10. Where a statement was not checked by running something, section 8 says so.

## 1. Purpose

The backend is a FastAPI service. It does face enrolment and face recognition for security cameras and class attendance, and it receives face crops from edge nodes.
It is also the only public HTTP entry point: it forwards account, management and timetable requests to the auth service and the timetable service, which listen on loopback only.
PostgreSQL holds people, sessions, events and audit rows. Qdrant holds the face vectors. Images are never stored.

## 2. Folder map

| Path | What it holds |
|---|---|
| `api/main.py` | Builds the app: CORS, security headers, request logging, `/metrics`, error mapping, router wiring. |
| `api/routers/` | HTTP routes: `health`, `recognition`, `enrollment`, `identities`, `logs`, `attendance`, `edge`, `platform_gateway`. Handlers stay thin. |
| `api/services/` | Business rules: recognition flow, enrolment, identity deletion and recovery, edge crop processing, edge admin, logs, background workers (enrolment reconciliation, retention, department purge). |
| `api/repositories/` | SQL only, one file per area (`identities`, `attendance`, `edge`, `cameras`, `departments`, `academics`, `logs`, `biometric_operations`). |
| `api/core/` | Shared plumbing: `.env` loading (`bootstrap`), startup/shutdown (`lifecycle`), bounded image decoding (`image_io`), inference guard (`inference`), headers and CORS parsing (`http_security`), request ids/logs/metrics (`observability`), `DomainError`, department scope helper. |
| `api/schemas.py`, `api/schemas_admin.py` | Pydantic request and response models. |
| `api/security.py` | JWT check against the auth service JWKS, plus a membership and entitlement check in PostgreSQL on every request. `require_module`, `require_role`, `require_admin`. |
| `api/deps.py` | FastAPI dependencies: role guards, tenant database context, rate-limit dependencies, access to the recogniser and the capacity limiter. |
| `api/audit_queries.py` | One query builder for identity-deletion audit rows. |
| `src/recognizer.py` | `FaceRecognizer`: SCRFD detection, ArcFace embedding, liveness, match decision, model checksum checks. |
| `src/align.py` | `align_face`: 5-point similarity warp to a 112x112 crop. |
| `src/liveness.py` | MiniFASNetV2 presentation-attack detection and the per-stream temporal vote. |
| `src/vector_store.py` | `QdrantVectorStore`: every operation carries an `organization_id` filter. |
| `src/attendance.py` | Pure class-session state rules. Imported by tests only, not by the API. |
| `src/camera_pipeline.py` | Camera-purpose policy: which cameras a browser may drive and when liveness is required. |
| `src/edge/` | Pure edge logic: `contract` (crop.v1 message), `decision` (Known/Unknown/Review), `fusion`, `tracks`, `liveness_vote`, `unknowns`, `alerts`, `broker` (in-process fan-out), `notify_listener` (PostgreSQL LISTEN). |
| `src/rate_limit.py` | PostgreSQL-backed quotas and concurrency leases for biometric routes. |
| `src/capacity.py` | `InferenceCapacity`: bounded thread pool for model work; stream-affinity check. |
| `src/db.py` | Connection pools, tenant and control scopes, enrolment state functions, `insert_log`. |
| `src/tenant_db.py` | `tenant_transaction` helper. Imported by tests only. |
| `src/retention.py` | Deletes expired logs, audit rows, recognition events and edge message ids. |
| `src/runtime_config.py` | Refuses to start in production with weak secrets or non-HTTPS CORS origins. |
| `src/access.py` | Permission lookup (`authorize`, `AccessContext`). Not imported by any route. |
| `src/config.py` | Model names, pinned checksums, thresholds, liveness and attendance settings. |
| `migrations/` | Ordered SQL files for the one PostgreSQL database. See below. |
| `run_unified.py` | Starts auth (3105), then timetable (8120), then the API (8100); stops all if one exits. |
| `Dockerfile.unified` | Image used by `docker-compose.yml`: Python + Node, runs `run_unified.py` as a non-root user. |
| `Dockerfile` | API-only image (uvicorn on 8100). Not used by `docker-compose.yml`. |
| `scripts/` | `benchmark_inference.py` (embedding latency), `enroll_batch.py` (broken, see section 8). |
| `tests/` | 49 pytest files. They use fakes and Qdrant's in-memory client; no real database or real faces. |
| `models/` | Model weights. Never read or commit. |

### Migrations

- The backend does not apply migrations. The auth service does, at startup (`auth-service/src/migrations.js`, `migrateApplication`). It reads `APP_MIGRATIONS_DIR`, or `../../backend/migrations/` by default.
- Files are named `NNN_description.sql` and run in file-name order, each in its own transaction, under one advisory lock.
- Each applied file is recorded in `application_migrations` with a checksum. If an applied file later changes, startup fails.
- `run_unified.py` waits for the auth `/health` endpoint before starting the API, so the API never sees a half-migrated schema.
- Numbers are not unique or continuous: `021`, `111`, `112`, `113` and `114` each appear twice; `018`, `022`, `098`, `125`-`129` and `143` are unused; `099`-`105` are the biometric and security block.

## 3. HTTP API

All routes below are served on port 8100. "JWT" means `Authorization: Bearer <token>` checked by `require_user`. Roles are organisation roles read from PostgreSQL on each request, not from the token. A platform `super_admin` is refused on every tenant biometric route.

### `api/routers/health.py` and `api/main.py`

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/health` | none | Readiness: database and Qdrant. 503 when degraded. |
| GET | `/health/live` | none | Process is alive. |
| GET | `/metrics` | loopback caller, or `Bearer METRICS_TOKEN`; otherwise 404 | Prometheus text metrics. |

### `api/routers/recognition.py`

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/recognize` | JWT, module `security`, role owner / org_admin / department_admin | Recognise faces in an uploaded image or a video frame. |
| POST | `/recognize/base64` | same | Same, image sent as base64 JSON. |

### `api/routers/enrollment.py`

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/enroll` | JWT, module `security` or `attendance_beta`, role owner / org_admin / department_admin | Enrol one person from an image with exactly one face. Consent fields required. |
| POST | `/enroll/base64` | same | Same, base64 JSON; also takes class metadata. |

### `api/routers/identities.py`

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/people/{person_id}/biometric-samples` | as `/enroll` | Add one more face sample to an enrolled person. |
| GET | `/identities` | JWT, module `security`, owner / org_admin | List enrolled identities (id, name, sample count) from Qdrant. |
| DELETE | `/identities/{name}` | JWT, module `security`, owner / org_admin | Delete an identity by name (older endpoint). |
| GET | `/tenant-identities` | as `/enroll`, then owner / org_admin | Identities, deletion history and pending deletion requests. |
| DELETE | `/tenant-identities/{identity_id}` | as `/enroll`; a department_admin only inside own departments | Delete one identity. |
| POST | `/tenant-identities/{identity_id}/deletion-request` | as `/enroll`, department_admin only | Ask for a deletion, with a reason. |
| POST | `/identity-deletion-requests/{request_id}/review` | as `/enroll`, owner / org_admin | Approve or reject a deletion request. |
| DELETE | `/tenant-identities` | as `/enroll`, owner / org_admin, typed confirmation phrase | Remove every enrolment in the organisation. |

### `api/routers/logs.py`

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/logs` | JWT, module `security`, owner / org_admin / department_admin / log_viewer | Recognition log, filtered and paged. |
| GET | `/audit-log` | JWT, module `security`, owner / org_admin | Last 100 identity deletions. |
| GET | `/reports/recognition` | JWT, module `security` (no role check) | Counts of known and unknown events, optionally for one date. |

### `api/routers/attendance.py`

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/attendance/sessions/{session_id}/camera-sightings` | JWT, module `attendance_beta`, teacher of that session | Pending room-camera sightings for the class. No scores, no images. |
| POST | `/attendance/sessions/{session_id}/recognize` | JWT, module `attendance_beta`, teacher who owns the live session | Recognise a camera frame and mark attendance evidence. |
| POST | `/attendance/sessions/{session_id}/recognize/base64` | same | Same, base64 JSON. |

### `api/routers/edge.py`

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/edge/v1/crops` | `Authorization: Device <device_id>.<secret>` | Submit one aligned face crop (`crop.v1`). Returns 202. |
| POST | `/edge/v1/heartbeat` | device secret | Edge node health report. |
| GET | `/edge/devices` | JWT, module `security`, owner / org_admin / department_admin | List edge devices and health. |
| POST | `/edge/devices` | same | Register a device. The secret is shown once; only its hash is stored. |
| POST | `/edge/devices/{device_id}/revoke` | same | Revoke a device. |
| PUT | `/edge/cameras/{camera_id}/policy` | same | Set thresholds, margin, alert window, shadow mode. |
| GET | `/edge/events` | same | Recognition event history. |
| POST | `/edge/events/{event_id}/review` | same | Confirm, reject or reassign a pending event. |
| GET | `/edge/events/stream` | same | Live events as Server-Sent Events. |

### `api/routers/platform_gateway.py` (proxy routes)

| Method | Path | Auth at the gateway | Forwarded to |
|---|---|---|---|
| GET POST PUT PATCH DELETE OPTIONS | `/api/auth/{path}` | none; the auth service checks | auth service `/api/auth/{path}` |
| GET POST PUT PATCH DELETE OPTIONS | `/api/management/{path}` | none; the auth service checks | auth service `/api/management/{path}` |
| POST OPTIONS | `/api/public/{path}` | none | auth service `/api/public/{path}` |
| GET POST PUT PATCH DELETE OPTIONS | `/timetable/{path}` | JWT, module `timetable`; members need owner / org_admin / department_admin; external timetable accounts allowed | timetable service `/timetable/{path}` |

Special cases inside `/timetable/{path}`:

- `GET /timetable/rules/profile` is answered by the backend from `organization_settings`. `PUT` is for owner / org_admin; the backend validates the profile through the timetable service (`POST /timetable/rules/validate`), saves it and writes an audit row.
- `POST /timetable/rules/validate` from a client returns 404.
- `POST /timetable/generate` is checked first (`_validate_timetable_scope`): size limits, department scope, and that rooms, semesters and teacher assignments match PostgreSQL. The rule profile and, for `change_policy=minimal`, the live timetable are read from PostgreSQL and added to the body.
- The gateway sets `x-timetable-owner` from the verified user and drops any client value with that name.

## 4. Recognition pipeline

Browser and teacher path (`/recognize`, `/attendance/.../recognize`):

1. **Limits.** Rate limit and tenant concurrency lease (`api/deps.py::biometric_limit`), then an inference slot (`src/capacity.py`). No free slot gives 503.
2. **Decode.** `api/core/image_io.py::decode_image_file`: at most 10 MB, 4096x4096, 16 million pixels; the header is checked before pixels are decoded.
3. **Camera checks.** `api/services/recognition.py::recognize_faces`: a video frame needs an enabled camera in the caller's scope, or an attendance session. Attendance loads the class roster.
4. **Detect.** `FaceRecognizer.detect_faces`: InsightFace SCRFD (`buffalo_l`, 640x640) gives boxes and 5 landmarks.
5. **Liveness** (video only, when `src/camera_pipeline.py::requires_liveness` says so). `_evaluate_liveness` scores each face with MiniFASNetV2. `TemporalLivenessAggregator.update` needs at least 3 frames of a 5-frame window; "live" needs the median and two thirds of frames at or above 0.80. A face that is not "live" gets no name and no similarity.
6. **Align.** `src/align.py::align_face` warps to 112x112.
7. **Embed.** `FaceRecognizer.extract_embedding`: ArcFace (iResNet50, ONNX Runtime, CPU), 512 numbers, L2-normalised.
8. **Search.** `QdrantVectorStore.search`: cosine search, filtered by `organization_id` and `model_version`, up to 100 hits. Archived or consent-withdrawn people are skipped (`src/db.py::is_active_biometric_identity`).
9. **Decide.**
   - Security (`_identify_embedding`): match if the best eligible score is at least 0.40.
   - Attendance (`_roster_decision`): search the whole organisation, then accept only if the best person is on the roster, the score is at least 0.40, and it beats the runner-up by at least 0.05. A confident match to someone outside the class is reported as `not_in_class` and never named.
10. **Record.** Attendance: a mark is written after 2 agreeing live frames within 20 seconds (`IdentityAgreement`, `mark_live_match`). Security: one row in `system_logs`.

Edge path (`/edge/v1/crops`, `api/services/edge_ingest.py::process_crop`): the edge node has already detected and aligned the face. The backend checks freshness and the message id, embeds the crop plus its mirror (`flip_fused_embedding`), fuses the best 3 crops of the track, takes the top 2 identities (`rank_identities`) and applies `src/edge/decision.py::decide`: Known if `top1 >= t_high` and `top1 - top2 >= margin`; Unknown if `top1 < t_low`; otherwise Review. Defaults are 0.40, 0.28 and 0.05, set per camera. Attendance cameras also need a liveness vote (2 of the last 3 crops).

**What a score means.** Embeddings are L2-normalised and Qdrant uses cosine distance, so a score is a cosine similarity. It is not a probability and not a percentage of certainty. The threshold is a server setting (0.40, allowed range 0.30-0.80); the `threshold` field clients may send is ignored.

Enrolment (`api/services/enrollment.py::enroll_person`): exactly one face is required. A pending row is written to PostgreSQL, the vector is written to Qdrant and read back, then the row is made active. A background worker (`enrollment_reconciliation.py`) repairs anything left half done.

## 5. Security and privacy as implemented

| Area | What the code does |
|---|---|
| Token check | `api/security.py::require_user`. Key from `AUTH_JWKS_URL` (cached 1 hour, 5 s timeout). Algorithms EdDSA and ES256. `iss` must equal `AUTH_ISSUER`, `aud` must equal `AUTH_AUDIENCE`; `exp`, `iat`, `sub` are required. |
| Auth service down | 5 failed key fetches open a circuit for 15 s; requests get 503, never a pass. |
| Fresh membership | After the signature check, each request reads membership, role, active modules and department assignments from PostgreSQL. A banned user, a removed member or an inactive organisation gets 403. With `REQUIRE_ADMIN_MFA=true`, admin roles need two-factor enabled. |
| Roles | Checked on the server (`require_module`, `require_role`, `ensure_org_admin`). Client-side roles are not trusted. |
| Tenant scope in PostgreSQL | `tenant_database_context` sets a per-request scope; `get_db` then runs `set_config('iridai.tenant_id', ...)` so row-level-security policies apply. In production `init_db` refuses to start unless the normal role cannot bypass RLS and every tenant table has the policy. |
| Control connection | A second pool (`CONTROL_DATABASE_URL`) bypasses RLS. Only startup recovery, background workers and edge-device lookup use it. |
| Tenant scope in Qdrant | Every search, count, list and delete goes through `_tenant_filter`, which requires `organization_id`. Search also filters by `model_version`. |
| Rate limits | `src/rate_limit.py`: counters per tenant, per user and per IP, a daily image quota, and a concurrency lease, all in PostgreSQL. Keys are stored hashed with `RATE_LIMIT_HASH_PEPPER`. Refusal is 429 with `Retry-After`. Edge devices have an in-process bucket (30 per second, burst 60). |
| Images | Decoded in memory only. No code writes an image or a crop to disk or to a table. |
| Embeddings | Stored only in Qdrant. Not returned by any route and not logged. Embeddings of unknown people are kept in memory for 10 minutes. |
| Request logs | One JSON line per request: method, route pattern, status, duration, request id. No bodies, query strings, headers or tokens. Errors are logged by type name. |
| Other logs | Rate-limit refusals log tenant, user id and route. Edge events log tenant, camera, event id and outcome. |
| Stored events | `system_logs` keeps camera name, person name, known/unknown, similarity and liveness result. `recognition_events` keeps the decision, similarity and margin. Classroom sightings are not written to `system_logs`. |
| Audit | Identity deletions, sample additions, device registration and revocation, policy changes, event reviews and timetable-rule changes write `tenant_audit_events` with the acting user. |
| Consent | Enrolment needs a purpose, legal basis and policy version. People with withdrawn consent are not matched. |
| Models | ArcFace, SCRFD and MiniFASNet files must match SHA-256 values pinned in `src/config.py`, or recognition does not start. |
| HTTP | Exact CORS origins only, no cookies. Security headers on every response; HSTS in production. |
| Gateway | A new HTTP client per request, so one user's auth cookie is never replayed for another. Upstream non-JSON errors are replaced with a plain JSON error. |

## 6. Configuration

Read by backend code. "Example" is the value in `backend/.env.example` when it differs from the code default.

| Variable | Default in code | Purpose |
|---|---|---|
| `DATABASE_URL` | none, required | PostgreSQL connection for normal work. |
| `CONTROL_DATABASE_URL` | falls back to `DATABASE_URL` | RLS-bypass connection for maintenance. Required in production. |
| `DB_POOL_MIN` / `DB_POOL_MAX` | 1 / 10 | Pool size. |
| `DB_POOL_TIMEOUT_SECONDS` | 5 | Wait for a pooled connection. |
| `DB_POOL_STARTUP_TIMEOUT_SECONDS` | 10 | Wait for the pool at startup. |
| `DB_CONNECT_TIMEOUT_SECONDS` | 5 | TCP connect timeout. |
| `DB_STATEMENT_TIMEOUT_MS` | 5000 | Per-statement timeout. |
| `AUTH_JWKS_URL` | none, required (example `http://localhost:3105/api/auth/jwks`) | Where signing keys are fetched. |
| `AUTH_ISSUER` | none, required (example `http://localhost:3100`) | Expected `iss`. |
| `AUTH_AUDIENCE` | `schoolsms-api` | Expected `aud`. |
| `REQUIRE_ADMIN_MFA` | unset | `true` makes two-factor mandatory for admin roles. |
| `CORS_ORIGINS` | `http://localhost:3100,http://localhost:5174` | Allowed browser origins. |
| `ENVIRONMENT` | `development` | `production` turns on startup safety checks and HSTS. |
| `INTERNAL_AUTH_URL` | `http://127.0.0.1:3105` | Auth service for the gateway. |
| `INTERNAL_TIMETABLE_URL` | `http://127.0.0.1:8120` | Timetable service for the gateway. |
| `QDRANT_URL` | `http://qdrant:6333` (example `http://localhost:6333`) | Qdrant server. `:memory:` is accepted for tests. |
| `QDRANT_PATH` | unset | Local folder mode instead of a server. |
| `QDRANT_COLLECTION` | `schoolsms_arcface_v1` | Collection name. |
| `QDRANT_API_KEY` | unset | Qdrant key. Required strong in production. |
| `QDRANT_TIMEOUT_SECONDS` / `QDRANT_RETRY_ATTEMPTS` | 5 / 3 | Qdrant call timeout and retries. |
| `ARCFACE_MODEL_VERSION` | `iresnet50_arcface_int8.onnx` | Label stored with each vector and used as a search filter. |
| `ARCFACE_MODEL_SHA256`, `SCRFD_DET_SHA256` | unset | Checksum override for a non-pinned model file. |
| `HF_TOKEN` | unset | Hugging Face token for the model download. |
| `LIVENESS_LIVE_THRESHOLD` / `LIVENESS_SPOOF_THRESHOLD` | 0.80 / 0.20 | Liveness score limits. |
| `LIVENESS_TEMPORAL_MIN_FRAMES` / `LIVENESS_TEMPORAL_WINDOW` | 3 / 5 | Frames needed and window size. |
| `LIVENESS_TRACK_TTL_SECONDS` | 3 | How long a face track is kept. |
| `LIVENESS_TRACK_IOU_THRESHOLD` | 0.50 | Box overlap needed to continue a track. |
| `LIVENESS_MAX_STREAMS` | 256 | Streams tracked at once. |
| `PRELOAD_LIVENESS` / `WARMUP_MODELS` | `false` / `false` (example `true` / `true`) | Load and warm models at startup. |
| `ATTENDANCE_MIN_MARGIN` | 0.05 | Lead over the runner-up needed for an attendance match (0-0.3). |
| `ATTENDANCE_MIN_AGREEING_FRAMES` | 2 | Agreeing frames before a mark (at least 2). |
| `ATTENDANCE_AGREEMENT_WINDOW_SECONDS` | 20 | Window for those frames. |
| `INFERENCE_MAX_IN_FLIGHT` | 2 | Inference jobs at once (1-32). |
| `RATE_LIMIT_HASH_PEPPER` | `iridai-rate-limit-v1` (example `change-me-in-production`) | Pepper for hashed rate-limit keys. |
| `BIOMETRIC_LEASE_TTL_SECONDS` | 300 | Expiry of a concurrency lease left by a crashed worker. |
| `TRUST_PROXY_HEADERS` | `false` | Take the client IP from `X-Real-IP`. |
| `REQUIRE_STREAM_AFFINITY_HEADER` | `false` | Video requests must send `X-Recognition-Stream`. |
| `ENROLLMENT_RECONCILIATION_SECONDS` | 60 (minimum 30) | Enrolment repair interval. |
| `RETENTION_PURGE_INTERVAL_SECONDS` | 3600 (minimum 300) | Retention purge interval. |
| `EDGE_FLIP_FUSION` | `true` | Add the mirrored crop's embedding. |
| `EDGE_MIN_EMBEDDING_NORM` | 0 (off) | Reject low-quality edge crops below this norm. |
| `EDGE_SITE_TIMEZONE` | `UTC` | Time zone for the after-hours alert window. |
| `METRICS_TOKEN` | empty | Lets a remote monitor read `/metrics`. |
| `WEB_CONCURRENCY` | 1 | Only read to log an error when above 1. |
| `AUTH_DISABLED` | `false` | `true` stops startup; there is no way to turn auth off. |
| `BETTER_AUTH_SECRET`, `CAMERA_CREDENTIAL_KEY` | none | Not used by the backend, but production startup checks they are strong. |
| `PORT` | `3105` (set by `run_unified.py`) | Port passed to the auth service. |

The `TIMETABLE_*` lines in `backend/.env.example` are read by the timetable service, which `run_unified.py` starts with the same environment. Backend code does not read them.

## 7. Run and test

From `RUNNING.md`, PowerShell, repository root `D:\School Management and Security System`.

```powershell
# One-time setup
Copy-Item backend\.env.example backend\.env
python -m venv .venv
.\.venv\Scripts\pip install -r backend\requirements.txt -r backend\requirements-dev.txt
.\.venv\Scripts\pip install -e timetable
cd auth-service; npm install; cd ..

# Local PostgreSQL (port 5433 on this machine)
.\scripts\local-db.ps1 start

# Start auth (3105), timetable (8120) and the API (8100)
cd backend; ..\.venv\Scripts\python.exe run_unified.py

# Tests
cd backend; $env:DATABASE_URL = "postgresql://test:test@localhost/test"; ..\.venv\Scripts\python.exe -m pytest -q -p no:cacheprovider --basetemp=..\.pytest_tmp tests

# Docker (frontend on http://localhost:3100; the backend port is not published)
docker compose up -d --build
```

Notes:

- `run_unified.py` needs Node on the path and `auth-service\.env`. It loads `backend\.env` and `auth-service\.env`; variables already set in the shell win.
- Health: `http://localhost:8100/health`. API docs: `http://localhost:8100/docs`.
- The first start downloads the ArcFace, SCRFD and MiniFASNet models unless they are cached.
- `DATABASE_URL` must be set for tests because `src/db.py` refuses to import without it. No database is contacted.
- Starting only `uvicorn api.main:app --port 8100` gives the biometric routes, but sign-in and timetable routes return 503 and nothing applies migrations.

## 8. Known limitations and stale pieces

Not verified:

- The test suite was not run for this document. On 2026-12-10 the repository `.venv` had no packages installed (no `pytest`, `fastapi`, `qdrant_client`). All 125 Python files in `api/`, `src/`, `tests/`, `scripts/` and `run_unified.py` parse without syntax errors; nothing more was executed.
- Docker Compose was not started.

Found in the code:

| Where | Issue |
|---|---|
| `scripts/enroll_batch.py` | Calls `recognizer.enroll(name=, image=)`. `FaceRecognizer` has no `enroll` method, so the script fails. It also has no organisation or consent input. |
| `api/main.py`, `api/__init__.py`, `src/__init__.py`, `api/routers/edge.py`, `src/edge/*.py` | Title, description and comments still say "SSMS" or "Face Recognition system". `/docs` shows "SSMS API". |
| `api/core/observability.py` | Metric names start with `ssms_`. |
| `src/edge/notify_listener.py`, `api/repositories/edge.py` | NOTIFY channel is `ssms_edge_events` and devices are tagged `sdk_provider='ssms-edge'`. Two products sharing one PostgreSQL database would share the channel. |
| `Dockerfile.unified` | Runs as user `ssms` with home `/home/ssms`. |
| `src/db.py`, `src/rate_limit.py`, `api/services/enrollment.py`, `run_unified.py` | Inherited `iridai` names: `iridai.tenant_id` setting, `iridai_scope_guard` policy, default pepper `iridai-rate-limit-v1`, vector point id seed `iridai:...`. The project map says not to rename these piecemeal. |
| `api/services/recognition.py` line 112 | Comment says security cameras skip liveness. `src/camera_pipeline.py::requires_liveness` returns `True` for them, so liveness is applied. |
| `api/services/recognition.py`, `api/core/lifecycle.py` | Liveness votes, frame agreement and edge tracks live in process memory. More than one worker splits them; startup only logs an error. A comment points to `docs/requirements/attendance-auto-hardening.md`, which is not in this repository. |
| `api/deps.py::ensure_org_admin`, `ensure_department_admin`, `api/core/scope.py`, `api/services/attendance.py` | Compare the whole role string. `require_role` splits on commas. A member with two roles (for example `org_admin,teacher`) passes one kind of check and fails the other. |
| `api/routers/logs.py` `/reports/recognition` | Needs the `security` module but has no role check, unlike `/logs`. |
| `src/access.py`, `src/tenant_db.py`, `src/attendance.py` | Not imported by any route or service. `src/db.py::insert_audit`, `withdraw_biometric_consent` and `FaceRecognizer.delete_identity` are also unused by the API. |
| `api/core/image_io.py` | Imports Pillow, which is not listed in `requirements.txt`; it arrives only as a dependency of another package. |
| `Dockerfile` | Copies `models/` (weights are git-ignored, so the folder may be empty) and creates an unused `/app/data`. Compose does not use this file. |
| `run_unified.py` | Waits on `127.0.0.1:3105` and starts 8120 and 8100 with fixed numbers; a different `PORT` breaks the wait. |
| `migrations/` | Duplicate and missing numbers (section 2). Order depends on full file names. |
| `system_logs.confidence` (`src/db.py::insert_log`) | The column holds a cosine similarity, not a confidence. |
| `backend/.env.example` | `PRELOAD_LIVENESS` and `WARMUP_MODELS` are `true` there and `false` in code; `QDRANT_PATH`, `ATTENDANCE_*`, `EDGE_*`, `RETENTION_PURGE_INTERVAL_SECONDS`, `REQUIRE_ADMIN_MFA` are read by code but not listed. |
| `backend/AGENTS.md` | Still has two FAISS-era lines that were left as they are: "write to temporary files and replace atomically" and "gallery index/name consistency". |
| `RUNNING.md` section 6 | Links to `docs/security/ci-security-scanning.md`, which does not exist. |
