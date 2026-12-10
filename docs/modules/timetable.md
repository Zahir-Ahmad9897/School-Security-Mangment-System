# Timetable module (`timetable/`)

Written from the code on 2026-12-10. The module was copied from the university product (SSMS).
University terms (department, semester/batch, credit hours, lecture/lab) are still in the code and
are documented here as they are. Tests were not run for this document.

## 1. Purpose

The timetable service builds a weekly timetable with Google OR-Tools CP-SAT. It takes rooms,
teachers, sections and courses, and returns one placement (day, start, room) for every required
weekly session. Generation runs as a background job in a PostgreSQL queue; a second, independent
checker must accept every result before it is returned.

It only produces drafts. Applying, versioning and publishing a timetable happen in `auth-service`
and the frontend (not covered here).

## 2. File map (`timetable/src/timetable/`)

| File | What it does |
|---|---|
| `main.py` | FastAPI app. Starts embedded queue worker threads at startup, releases leases at shutdown. Health routes. Refuses to start in production without a job database. |
| `api.py` | HTTP routes under `/timetable`, request and result models, the job runner `_run_job` (preflight, attempts, validation, warnings), search-budget rules, in-memory fallback store for development. |
| `solver.py` | The CP-SAT model. `solve()` (feasible draft, then optimise), `improve()` (optimise from a known draft), `_solve_once()` (one model build and solve). Also a CLI: `python solver.py input.json output.json`. |
| `preflight.py` | Fast arithmetic checks before solving: time geometry, weekly load per section and teacher, room capacity and supply. Prints tagged lines and exits with code 1 on errors. |
| `validator.py` | `validate_solution(data, result)`: independent re-check of all hard rules on a finished draft. Returns a list of violations. |
| `verifier.py` | Command-line wrapper around `validate_solution` for an input file and an output file. |
| `home_priority.py` | `prepare_snapshot()` (input validation and defaults) and `generate_home_first()` (the generation strategy: home rooms first, decomposition by semester or department, repair, quality pass). |
| `stability.py` | Minimal-change regeneration: keeps valid classes of the live timetable, re-solves only affected semesters, and reports kept/changed/added classes. |
| `jobs.py` | PostgreSQL queue: admission limits, claim with lease, lease renewal, fenced result updates, cancel, saved drafts. |
| `worker.py` | Dedicated solver process (`python -m timetable.worker`) that takes jobs from the same queue without serving HTTP. |
| `cancellation.py` | `interruptible(solver)`: a monitor thread polls a stop check every 0.5 s and calls `StopSearch()`. Raises `GenerationStopped`. |
| `excel_export.py` | `build_timetable_excel(snapshot, sessions)` builds an `.xlsx` workbook. No HTTP route calls it; only a test uses it. The header text is hardcoded to one university. |
| `mock_data.py` | Writes a random 10-department university `input.json` for manual solver runs. |
| `rules/__init__.py` | Rule catalog and profiles: load, validate, normalise, and write effective rules into the solver config (`apply_rule_profile`). |
| `rules/catalog.json` | 27 rules (catalog version 1) with allowed modes, parameters and locks. |
| `rules/presets/` | `uet-mardan.json` (the default preset) and `generic-university.json`. There is no school preset. |

## 3. HTTP API

All routes are in `api.py` unless noted. The service listens on `127.0.0.1:8120` and has no
authentication of its own.

| Method | Path | Purpose |
|---|---|---|
| POST | `/timetable/generate` | Start a job. Returns `202` with `job_id` and `status: "queued"`. Optional `Idempotency-Key` header. |
| GET | `/timetable/jobs/{job_id}` | Poll status, progress, queue position and the result. |
| POST | `/timetable/jobs/{job_id}/cancel` | Stop a queued or running job. |
| GET | `/timetable/drafts/{data_source}` | The owner's saved draft (`manual` or `system`). |
| PUT | `/timetable/drafts/{data_source}` | Save edited rows and the applied flag, or import a browser-saved draft. `409` if a newer draft exists. |
| DELETE | `/timetable/drafts/{data_source}` | Delete the draft. Optional `job_id` query guards against deleting a newer one. |
| GET | `/timetable/rules/catalog` | Rule catalog and presets for the rule editor. |
| POST | `/timetable/rules/validate` | Validate and normalise a rule profile. |
| GET | `/health/live` | Liveness (`main.py`). |
| GET | `/health`, `/health/ready` | Readiness: job database reachable and table present (`main.py`). |

### How the gateway reaches it

The browser never calls port 8120. It calls the backend API (port 8100) at `/timetable/...`.
`backend/api/routers/platform_gateway.py` (`timetable_gateway`) then:

1. Requires a signed-in user with the `timetable` module and, for organization members, the role
   `owner`, `org_admin` or `department_admin`.
2. For `POST generate`: validates scope and sizes (`_validate_timetable_scope`), replaces
   `rule_profile` with the organization's stored profile, and attaches `reference_sessions` (the
   live timetable) when `change_policy` is `minimal`.
3. Handles the organization rule profile itself (GET/PUT) and blocks direct `POST rules/validate`.
4. Forwards to `INTERNAL_TIMETABLE_URL` (default `http://127.0.0.1:8120`) with the trusted header
   `x-timetable-owner`: `member:<organization>:<user>` or `external_user:-:<user>`.

Jobs and drafts are bound to that owner key. Another owner gets `404` for a job that is not theirs.

## 4. Input model

`GenerateRequest` in `api.py`. Lists are plain dictionaries; the field names below are the ones the
solver reads.

| Part | Fields |
|---|---|
| Top level | `config`, `departments`, `teachers`, `rooms`, `batches`, `sections`, `courses`, `enforce_ownership` (default true), `data_source` (`manual` or `system`), `change_policy` (`full` or `minimal`), `rule_profile`, `reference_sessions` |
| `config` (time grid) | `tick_minutes` (must be 30), `day_start_time`, `day_end_time`, `break_start_time`, `break_end_time` (all `HH:MM`), `working_days` (1 to 7 unique names) |
| `config` (search) | `search_budget_minutes` (5 to 60 in steps of 5), `num_workers` (1 to 64, capped by the service), `generation_seed` |
| `config` (set from the rule profile) | `max_borrow_distance_m`, `walking_speed_m_per_min`, `siblings_different_days`, `teacher_once_per_section_per_day`, `min_sessions_per_active_day`, `preferred_sessions_per_active_day`, `max_section_idle_minutes`, `constraint_modes`, `weights` |
| `departments` | `id`, `name`/`code`, `x`, `y` (map position in metres; the solver requires both) |
| `teachers` | `id`, `name`, `home_dept`, `max_daily_ticks`, `preferred_start_time`, `preferred_end_time`, `preference_priority` (`low`, `medium`, `high`, `maximum`), `approved_course_ids` |
| `rooms` | `id`, `dept`, `type` (`lecture` or `lab` only), `capacity`, `allowed_departments` |
| `batches` (a semester of a department) | `id`, `dept`, `semester`/`name`, `active_days` (weekday indexes into `working_days`) |
| `sections` | `id`, `batch_id`, `name`, `student_count`. A batch without sections gets a default section `<batch>:A`. |
| `courses` (one teaching assignment) | `id`, `name`/`code`, `batch`, `teacher`, `req_room_type`, `session_hours`, `sessions_per_week`, `credit_hours`, `sections` (optional subset), `is_merged` (all listed sections in one class), `source_course_id` |

Things to know:

- **The teacher is an input, not a decision.** Each course arrives with one fixed `teacher`.
- **The rule profile wins.** `apply_rule_profile` overwrites every policy value in `config`. It also
  sets the same `max_daily_ticks` on every teacher, so a per-teacher daily limit from the client is
  lost.
- **Blocked and pinned placements are not part of the public request.** The solver understands
  `blocked_sessions`, `pinned_sessions`, `pinned_times` and `hint_sessions` (each item: `course`,
  `sections`, `occurrence`, `day`, `start_tick`, `length`, `room`, `teacher`). `GenerateRequest`
  does not declare them, so the request model drops them. Only the service's own code uses them
  (decomposition, home-first pinning, minimal-change).
- Size limits: the request model allows 200 departments, 5000 teachers, 5000 rooms, 64 batches,
  5000 sections, 20000 courses. The gateway applies smaller limits (50, 2000, 2000, 64, 1400,
  10000).

## 5. How solving works

### 5.1 Steps of one job (`api._run_job`)

1. Apply the rule profile (at submit time).
2. `prepare_snapshot`: validate references, times, room types, durations and size limits.
3. Run `preflight`. Errors end the job as `failed` with the tagged messages.
4. Run up to 6 attempts (`MAX_GENERATION_ATTEMPTS`). Each attempt uses seed `generation_seed + attempt - 1`.
5. Check each successful attempt with `validate_solution`. An invalid draft is discarded and the next attempt runs.
6. Store the result and warnings. With the database queue, a successful result is also saved as the owner's draft in the same transaction.

### 5.2 Time representation

- One tick is `tick_minutes` minutes. Only 30 is accepted (`preflight`, `prepare_snapshot`, catalog rule `core.slot_grid`).
- A day has `ticks_per_day = day_end - day_start` ticks. Tick 0 is the day start.
- A session start is one integer: `day * ticks_per_day + start_tick`. The day is `start // ticks_per_day`.
- There is exactly one break per day, the same on every working day. `allowed_starts(length)` in `solver.py` removes every start that would overlap the break or run past the day end.
- There are no named periods. Any tick that fits is a legal start.

### 5.3 Session count and length (credit-hour derivation)

| Value | Rule |
|---|---|
| Length in ticks | `session_hours * 60 / tick_minutes` if `session_hours` is set. Otherwise: lab = 6 ticks (3 h); 3 credit hours = 3 ticks (1.5 h); 2 credit hours = 4 ticks (2 h); anything else = 2 ticks (1 h). |
| Sessions per week | `sessions_per_week` if set. Otherwise 2 for a 3-credit lecture course, 1 for everything else. |
| Groups | One group with all sections if `is_merged`, else one group per section. Total sessions = groups x sessions per week. |

The same derivation is repeated in six places and all must change together:

| File | Location |
|---|---|
| `solver.py` | `course_len()` and the `num_sess` line inside `_solve_once` |
| `preflight.py` | `sess_len()` and the `n = ...` line |
| `validator.py` | `course_length()` and `frequency` |
| `stability.py` | `_course_length()` and `_frequency()` |
| `home_priority.py` | `_estimated_session_count()`, `department_pressure()`, `course_session_count()` |
| `home_priority.py` | `prepare_snapshot()` (also restricts `session_hours` to 0.5–3 and `sessions_per_week` to 1–7) |

The gateway already requires `session_hours` and `sessions_per_week` for manual data, so the
credit-hour branch is a fallback.

### 5.4 Hard constraints (`solver._solve_once`)

| Constraint | How |
|---|---|
| Every session placed once, inside the day, outside the break | Start variable limited to `allowed_starts` |
| Batch active days | Day variable limited to the batch's `active_days` |
| One room per session, of the right type, large enough, permitted, within borrow distance | Candidate room list, `AddExactlyOne` |
| Room, teacher and section never double-booked | `AddNoOverlap` on intervals |
| Teacher travel time between departments | Gap in ticks from department distance and walking speed |
| Teacher daily limit | Sum of session lengths per day `<= max_daily_ticks` |
| A course's weekly sessions on different days | `siblings_different_days` (can be turned off) |
| A teacher meets a section at most once per day | `teacher_once_per_section_per_day` (can be turned off) |
| Minimum sessions on a used day | Only when `constraint_modes.section_daily_minimum` is `hard` |
| Maximum idle gap for a section (break not counted) | When `max_section_idle_minutes` is set and the mode is not `off` |
| Pins and blocked intervals (internal) | Fixed start and room; fixed intervals in room and teacher no-overlap |
| Borrowing may not grow during optimisation | `max_borrowed_sessions`, `max_owner_active_borrows` |

### 5.5 Soft objectives (in priority order)

1. Fewer sessions in rooms borrowed from another department.
2. Fewer borrows on days the owning department teaches.
3. Fewer "short days" (below `preferred_sessions_per_active_day`).
4. Fewer sessions outside a teacher's preferred time window, weighted by the teacher's priority.
5. Shorter borrowed-room distance and smaller teacher idle gaps (`weights`).
6. A seeded random target start per session, so different seeds give different drafts.

Each level is multiplied so that one unit of a higher level outweighs everything below it.

### 5.6 Strategy (`home_priority.generate_home_first`)

| Input size | Plan |
|---|---|
| More than one department and 200 or more sessions | One batch at a time (`_generate_large_department`). Attempt 3 uses one department at a time (`_generate_large_organization`). |
| More than one batch and 40 or more sessions | One batch at a time. |
| Smaller | One model. If some courses need a visiting teacher or a foreign room: solve home courses first, pin them, add the rest; fall back to an unpinned solve. |

Decomposed plans solve each batch as "first feasible", pass earlier results as `blocked_sessions`,
and repair with up to three earlier batches when a batch does not fit. A batch that is infeasible
with nothing else scheduled ends the job early (`proven_infeasible`).

A school with one department and several grades will normally take the "one batch at a time" path.

### 5.7 Quality pass

After a decomposed draft is complete, `_improve_batches` re-solves one batch at a time with soft
goals, using the draft as the hint and keeping all other batches fixed. A change is kept only if its
cost is strictly lower and the whole result still passes `validate_solution`. Time allowed: at most
the time the draft took, times `TIMETABLE_IMPROVEMENT_TIME_RATIO`. The job result reports
`quality.before` and `quality.after`. `_prefer_home_rooms` also moves borrowed sessions into free
home rooms without changing times.

### 5.8 Stability (`change_policy: "minimal"`)

Used on attempt 1 only. Tiers, in order:

1. `keep`: live classes that still pass every single-class rule are pinned; only affected batches are re-solved.
2. `semesters`: affected batches are re-solved freely, with the live timetable as a hint.
3. `full`: normal generation with the live timetable as a hint.

The result carries `stability` (tier, unchanged, changed, added, removed) and each session gets a
`change` label.

### 5.9 Cancellation and the search budget

- The administrator chooses 5 to 60 minutes in 5-minute steps (`config.search_budget_minutes`, default 5). This is a hard stop for the whole job.
- Attempts share the remaining time 200:50:50; unused time rolls over. A new attempt needs at least 10 s.
- Inside `solve()`, the first-feasible pass gets up to 80% of the attempt (max 60 s); optimisation uses the rest. If optimisation finds nothing, the feasible draft is still returned.
- CP-SAT threads: `num_workers`, capped by `TIMETABLE_MAX_SOLVER_WORKERS`.
- Cancel: a queued job stops at once. A running job is flagged; the solver sees the flag within about 0.5 s (the database flag is read at most every 2 s).
- Outcomes: stopped by the user gives `failed` with the stopped message. Budget reached gives `completed` with `timed_out: true`, `solver_status: "UNKNOWN"` and no sessions.

## 6. Job queue

Tables `timetable_generation_jobs` and `timetable_drafts` are created by backend migrations
(`backend/migrations/131_timetable_jobs.sql`, `137`–`139`). Without a database URL the service uses
an in-memory store (development only).

### States

| State | Meaning |
|---|---|
| `queued` | Waiting. `queue_position` 1 runs next. Oldest first. |
| `running` | Claimed by a worker that holds a lease. |
| `completed` | The job ran to its end. Check `solver_status`: a timetable (`OPTIMAL`/`FEASIBLE`), or none (`INFEASIBLE`, `UNKNOWN`, `INVALID_SOLUTION`) with `error`. |
| `failed` | Preflight error, bad input, stopped by the user, or the worker was interrupted three times. |

### Leases

- `claim` takes the oldest queued job, or a running job whose lease expired, with `FOR UPDATE SKIP LOCKED`. It sets a new lease token and counts the delivery.
- The worker renews the lease every third of the lease period. Every result write must match the lease token, so a worker that lost its lease cannot overwrite the result.
- A running job with an expired lease and 3 or more deliveries is marked `failed`.
- On shutdown, workers hand their jobs back at once (`release_held_leases`). The next worker restarts the job with its full search time.

### Limits

| Limit | Default |
|---|---|
| Active jobs per owner | 1 (`429`) |
| Active jobs per organization | 2 (`429`) |
| Queued plus running jobs for the service | 25 (`429`) |
| Finished jobs kept | 1 hour, at most 1000 |
| Reuse of an `Idempotency-Key` with different input | `409` |

### Worker process

Embedded threads in the API process do the solving by default. `python -m timetable.worker` adds
solver capacity from another process or machine; set `TIMETABLE_EMBEDDED_WORKERS=0` if dedicated
workers should do all of it. Docker Compose has an optional `timetable-worker` service (profile
`workers`).

### Environment variables

| Variable | Default | Used for |
|---|---|---|
| `TIMETABLE_JOB_DATABASE_URL`, else `DATABASE_URL` | none | Job and draft storage |
| `ENVIRONMENT` | empty | `production` refuses to start without a job database |
| `TIMETABLE_MAX_CONCURRENT_JOBS` | 2 | Running jobs in the in-memory store; default for the two thread counts below |
| `TIMETABLE_EMBEDDED_WORKERS` | `TIMETABLE_MAX_CONCURRENT_JOBS` | Solver threads inside the API process |
| `TIMETABLE_WORKER_THREADS` | `TIMETABLE_MAX_CONCURRENT_JOBS` | Solver slots in one dedicated worker |
| `TIMETABLE_MAX_SOLVER_WORKERS` | `min(8, CPU count)` | CP-SAT threads per job |
| `TIMETABLE_MAX_QUEUED_JOBS` | 25 | Queue size (queued plus running) |
| `TIMETABLE_MAX_JOBS_PER_ORGANIZATION` | 2 | Active jobs per organization |
| `TIMETABLE_JOB_LEASE_SECONDS` | 90 (minimum 15) | Lease length |
| `TIMETABLE_JOB_RETENTION_SECONDS` | 3600 | How long finished jobs are kept |
| `TIMETABLE_MAX_RETAINED_JOBS` | 1000 | Maximum finished jobs kept |
| `TIMETABLE_MAX_EXPANDED_SESSIONS` | 2500 | Maximum weekly sessions in one request |
| `TIMETABLE_MAX_ROOM_ASSIGNMENT_CANDIDATES` | 250000 | Maximum session x room choices |
| `TIMETABLE_IMPROVEMENT_TIME_RATIO` | 1.0 | Quality-pass time relative to draft time (0 turns it off) |
| `LOG_LEVEL` | `INFO` | Worker process logging |
| `INTERNAL_TIMETABLE_URL` (backend) | `http://127.0.0.1:8120` | Where the gateway forwards to |

## 7. Verification after solving

`validator.validate_solution` rebuilds the rules from the input and the output only. It does not
reuse solver code. `verifier.py` runs the same check from the command line.

| Check | Tag in the message |
|---|---|
| Every expected session appears exactly once; no unexpected session | `[COMPLETENESS]` |
| Correct teacher, correct length | `[TEACHER]`, `[COURSE]` |
| Inside the batch's active days, inside the teaching day, not over the break | `[SEMESTER]`, `[TIME]` |
| Room exists, right type, enough seats, permitted, within borrow distance | `[ROOM]` |
| `borrowed` and `cross_dept_teacher` flags are correct | `[RESULT]` |
| No overlap for teacher, room or section (blocked intervals included) | `[TEACHER]`, `[ROOM]`, `[SECTION]` |
| Teacher travel time and daily limit | `[TEACHER]` |
| Once per section per day; a course not twice on one day (when the rules are on) | `[TEACHER]`, `[COURSE]` |
| Daily minimum (when hard); maximum idle gap (unless off or relaxed) | `[SECTION]` |
| Pinned sessions kept their day, time and room | `[PIN]` |

The validator runs on generated results only. `PUT /timetable/drafts/...` stores `edited_rows`
without checking them.

## 8. Gaps for the school edition

Target (from `docs/SCHOOL_PLAN.md`): school week 08:00–14:00, six named periods per day, break
11:30–12:00. That leaves 330 teaching minutes for six periods, so period lengths cannot be multiples
of 30 minutes. The 30-minute tick grid cannot express this timetable. This is the main change and it
affects rules 1, 2, 3, 5 and 12.

"Supports" means the code already enforces the rule in generation and in the validator.

| # | Rule | Status | What exists | What to change, and where |
|---|---|---|---|---|
| 1 | School-day boundary | Partly | One `day_start_time`/`day_end_time` for every weekday; enforced in `solver.allowed_starts`, `validator` `[TIME]`, `stability.keepable`. | No per-weekday template and no shortened day. Replace the four time fields with a period template per weekday. Touch `solver._solve_once` (time setup, `allowed_starts`), `preflight`, `validator`, `stability.keepable`, `home_priority.prepare_snapshot`, and the gateway's day-settings check in `platform_gateway._validate_timetable_scope`. |
| 2 | Fixed break | Partly | One break per day; no generated session can overlap it (`allowed_starts`, validator `[TIME]`). | Works only on the 30-minute grid. Manual placements are not checked: `api.save_draft` stores `edited_rows` as they are. Add a validation route that runs `validate_solution` on edited rows, or validate inside `save_draft`. |
| 3 | Six periods per regular day | Lacks | No named periods. Only `min_sessions_per_active_day` and a soft preferred count. Preflight checks that weekly load is not more than the time available, never that it fills it. | Add an ordered period list with explicit times to `config`. Make one start position one period (`solver._solve_once`, `course_len`). Add a full-coverage constraint per section and day next to the section loop in `solver._solve_once`, a matching check in `validator`, and an exact-load check in `preflight` (30 required slots for 30 offered; 32 must fail with a school message). |
| 4 | Grade-specific subjects and books | Partly | A course belongs to one `batch`; a batch can stand for a grade. Books are not a solver concept. | Mostly Phase 1 data model. The code that builds the request must emit one course per subject, not per book. Rename or map `batch`/`semester` wording in messages (`preflight`, `api._DIAGNOSTIC_CARDS`, `home_priority` errors). |
| 5 | Weekly allocation per subject | Partly | `sessions_per_week` and `session_hours` are honoured when present. | Remove the credit-hour fallback in all six places listed in section 5.3 and make the allocation required. `prepare_snapshot` limits `sessions_per_week` to 1–7 and `session_hours` to 0.5–3: replace with period counts. A double period must count as two slots (see rule 12). |
| 6 | Section and pupil-group clashes | Partly | Section no-overlap in `solver` and `validator`. `is_merged` joins sections into one class. | No split groups: two electives at the same time for one section break the section no-overlap. Add a group concept (membership per course) and build no-overlap per group in `solver._solve_once` (section loop) and `validator` (`occupation['section']`). |
| 7 | Teacher clashes | Partly | Teacher no-overlap for weekly teaching in `solver` and `validator`. | Weekly only: no dated substitutions. Duties without a room are ignored by the solver, because teacher blocks are filtered by `blocked.get('room') in rooms` in `solver._solve_once`; the validator does count them. Remove that filter and skip travel-time logic when there is no room. Dated checks belong to Phase 3/4, outside this weekly solver. |
| 8 | Subject and grade eligibility | Lacks | The teacher is fixed per course. The only check is cross-department approval (`approved_course_ids` in `prepare_snapshot`). | Add an eligibility table check where the request is built (gateway or auth-service) and repeat it in `prepare_snapshot` or `preflight` with a school message. No solver change unless teacher choice becomes a decision. |
| 9 | Absence, availability, duties | Lacks | Only a soft preferred window per teacher and `active_days` per batch. | Add recurring unavailable periods per teacher as hard constraints. `blocked_sessions` is the right mechanism, but it is not accepted by `GenerateRequest` and needs a room today (see rule 7). Add a declared request field, feed it to `solver`, `validator` and `stability.keepable`. Dated leave is Phase 3/4. |
| 10 | Room suitability | Partly | Type, capacity and collisions are enforced. | Room types are limited to `lecture` and `lab` (`prepare_snapshot`, catalog `core.room_type`). "Home" means department, not a section's home room. Every session must have exactly one room (`AddExactlyOne` in `solver._solve_once`). Add room types or tags, a home room per section (hard or strong preference in the candidate list), and optional rooms. |
| 11 | Fixed activities and locked lessons | Partly | `pinned_sessions` (time and room) and `pinned_times` work in `solver`; the validator checks pins (`[PIN]`). | Pins cannot be sent through the API (not in `GenerateRequest`). No section-wide or school-wide activity, and no room-free session. Add request fields for locks and fixed activities; model an assembly as a blocked interval for a list of sections (the validator already reads `blocked['sections']`, the solver does not). |
| 12 | Double periods | Partly | A longer session is one contiguous block and can never cross the break. | No named-period adjacency ("2–3 allowed, 4–5 rejected" needs period numbers). No way to say "this subject has one double and three singles": `sessions_per_week` gives equal-length sessions. Allow a list of session lengths per course in `course_len`/`num_sess` and the five matching helpers; with rule 3's period grid, a double is length 2 and the break sits between two periods. |
| 13 | Staff workload | Partly | Daily teaching time per teacher (`max_daily_ticks`) in `solver`, `validator`, `preflight`. | `rules.apply_rule_profile` overwrites every teacher's limit with one profile value: allow a per-teacher value. Maximum consecutive periods and protected preparation time do not exist: add constraints in the teacher loop of `solver._solve_once`, checks in `validator`, and catalog rules in `rules/catalog.json`. Substitute lessons are not known to this service. |
| 14 | Subject distribution | Partly | `siblings_different_days` and `teacher_once_per_section_per_day` are global switches. | Make them per course (for example a `distribution` field: `spread` or `allow_same_day`). Change the sibling loop and the teacher-section loop in `solver._solve_once`, the matching checks in `validator` and `stability.keepable`, and the preflight check that counts sessions against active days. |
| 15 | Fair cover distribution | Lacks | Nothing. The service has no dates, absences or cover history. | Phase 4, outside the weekly solver. Do not put it in `solver.py`; a separate ranking component can reuse the overlap helpers in `validator.py`. |

Other university assumptions that will get in the way:

- `departments` with `x`/`y` coordinates are required by `solver.get_dist`. A school can send one department at (0, 0); borrowing and travel rules then do nothing.
- The default preset is `uet-mardan` (`rules.DEFAULT_PRESET`): at least 2 sessions on a used day, 60-minute idle limit, 5 teaching hours per day. A school preset is needed in `rules/presets/`.
- Error and diagnostic texts say "semester", "department", "lab" and link to university admin pages (`api._DIAGNOSTIC_CARDS`, `home_priority`, `preflight`). The plan asks for school-specific reasons.
- `excel_export.py` prints a fixed university name and a "Credit Hours" column.
- `batches` is limited to 64 per request. One batch per grade is fine; one batch per section would not be.

## 9. Run and test

See `RUNNING.md` at the repository root. In short (PowerShell, from the repository root):

```powershell
# Install (once, into the shared venv)
.\.venv\Scripts\pip install -e timetable

# Run with everything else (auth, timetable on 127.0.0.1:8120, API on 8100)
cd backend; ..\.venv\Scripts\python.exe run_unified.py

# Optional dedicated solver worker
$env:PYTHONPATH = "backend;timetable\src"; .\.venv\Scripts\python.exe -m timetable.worker

# Tests
cd timetable; ..\.venv\Scripts\python.exe -m pytest -q -p no:cacheprovider --basetemp=..\.pytest_tmp tests; cd ..
```

- Health: `http://127.0.0.1:8120/health/ready` returns `503` until the job table exists (backend migrations).
- The test suite has 19 files in `timetable/tests/`. `test_complex_organization_generation.py` runs real solves and is the slow one.
- Offline check of one result: `python -m timetable.verifier input.json output.json` (with `timetable\src` on `PYTHONPATH`).

## 10. School engine

A second, period-based engine for schools lives beside the university engine in the same service. It shares the job queue, the owner rules and the stop mechanism; it shares no solving code. The contract (snapshot, lesson, rules table, preflight reasons, routes) is section 6 of `docs/specs/2026-12-10-phase2-timetable-engine-design.md`; the rules table to read is 6.3 there.

### 10.1 File map (`timetable/src/timetable/school/`)

| File | Purpose |
|---|---|
| `model.py` | Pydantic models: `Snapshot` and its parts, `Lesson`, `Violation`, `Reason`, `SolveResult`. Unknown fields, duplicate ids, missing references, bad or overlapping clock times, duplicate ordinals and `search_seconds` outside 5..300 are refused. Limits: 7 days, 16 periods a day, 400 sections, 2,000 teachers, 2,000 rooms, 12,000 requirements. |
| `periods.py` | Lesson periods of a day, `is_adjacent` (the next ordinal is a lesson that starts the minute this one ends), a section's week size, and period names such as "Tuesday, Period 3". |
| `validator.py` | `validate(snapshot, lessons, complete)`: every rule of spec 6.3 with its code and rule number. Imports only `model` and `periods`, so it is independent of the search. `RULES` maps code to rule number. |
| `preflight.py` | `preflight(snapshot)`: arithmetic reasons of spec 6.4, with the numbers, before any search. |
| `solver.py` | `solve(snapshot, should_stop=None, workers=None)`: CP-SAT search; `search(...)` is the single-run form that `diagnose` uses with a rule family switched off. |
| `diagnose.py` | `diagnose(snapshot)`: repeats the search with one rule family off at a time (`teacher_limits`, `teacher_availability`, `distribution`, `rooms`, `locks`; 5 s each) and reports each family whose removal lets a week exist as `{code: "conflict", family, message}`. |
| `runner.py` | `run_school_job(job_id, payload, persist)`: preflight, search, diagnosis, saved result. |
| `api.py` | The three school routes below. |
| `../dispatch.py` | `run_job`: `payload.kind == "school"` goes to `run_school_job`; every other payload goes to `api._run_job` unchanged. `main.py` (embedded workers) and `worker.py` both hand this function to `jobs.worker`; the in-memory route uses it as its background task. |

### 10.2 Routes

| Method and path | Body | Result |
|---|---|---|
| `POST /timetable/school/preflight` | `{ snapshot }` | `200 { reasons }` |
| `POST /timetable/school/validate` | `{ snapshot, lessons, complete }` | `200 { violations }` |
| `POST /timetable/school/jobs` | `{ snapshot }`, header `x-timetable-owner`, optional `idempotency-key` | `202 { job_id, status: "queued" }`. Queue payload: `{ "kind": "school", "snapshot": ... }`. Same admission limits and `429` texts as `POST /timetable/generate`. |
| `GET /timetable/jobs/{job_id}`, `POST /timetable/jobs/{job_id}/cancel` | existing routes | A job whose stored result has `kind: "school"` is returned as `api.SchoolJobResult` without the key `sessions` and without null fields. University jobs are returned exactly as before. |

A malformed snapshot is a `422` on all three routes.

Result of a school job:

| Outcome | `status` | `solver_status` | Other fields |
|---|---|---|---|
| Week found | `completed` | `solved` | `lessons`, `reasons: []`, `elapsed_seconds` |
| Preflight found reasons | `failed` | `not_started` | `reasons`, `error` (first reason) |
| No week exists | `completed` | `infeasible` | `reasons` from `diagnose` (family `combined` when no single family explains it), `error` |
| No week found in time | `completed` | `timed_out` | `timed_out: true`, one reason with code `timed_out`, `error` |
| Stopped | `failed` | `stopped` | `stopped: true`, `error` |
| Stored payload not valid | `failed` | `invalid_input` | `error` |
| Fault, including a week the validator rejects (INV-TT-002) | `failed` | `engine_fault` | `error`; no lessons |

Every save carries `kind: "school"`, `lessons` and `reasons`; `sessions` is never written, so the university draft copy in `jobs.update` does not fire. While a database job is still queued its result has no `kind` yet, so polling returns it in the university shape (`status: "queued"`, `queue_position`).

### 10.3 Snapshot in brief

`version` (1), `year`, `days[] { weekday 1..7, periods[] { ordinal, kind: lesson|break, name, starts_at, ends_at } }`, `grades[]`, `sections[] { grade_id, home_room_id }`, `subjects[]`, `teachers[] { eligibility[], unavailable[], max_periods_per_day, max_consecutive_periods, max_periods_per_week }`, `rooms[] { kind }`, `requirements[] { section_id, subject_id, teacher_id, periods_per_week, double_periods_per_week, distribution: spread|allow_same_day, room_kind, room_for: all|doubles }`, `activities[] { weekday, ordinal, section_ids, teacher_ids, room_id }`, `locked[] { requirement_id, weekday, ordinal, length, room_id }`, `options { seed, search_seconds }`. Breaks share the ordinal sequence with lessons, so on the default day "Period 5" is ordinal 6.

### 10.4 How the search works

- One boolean per requirement, lesson length and legal start. The single periods of one requirement are interchangeable, so they share their booleans and a count fixes how many are placed (the spec's `x[unit, weekday, ordinal]` without the symmetry).
- Hard constraints: exact count of single and double periods; exactly one lesson in every open period of a section; one lesson per teacher and per room in a period; no start in a break, a section activity, a teacher's unavailable period or duty; daily and consecutive limits (the weekly limit is plain arithmetic); the `spread` cap of `ceil(lessons / school days)` a day; locks fixed.
- Rooms: a lesson that needs a room kind gets a room of that kind chosen by the search; any other lesson uses the section's home room, or no room.
- Soft goals, in order: fewer free periods inside a teacher's day; a subject not always in the same period. The seed orders the model and seeds CP-SAT, so another seed gives another week; the same seed with one thread gives the same week.
- The search ends when the week is proven best, when `search_seconds` pass (model building included), on a stop request, or when a week exists and none better was found for `max(2 s, 15 % of search_seconds)`.
- Threads: at most `TIMETABLE_MAX_SOLVER_WORKERS` (read per search).

### 10.5 Measured timings

Development machine (4 cores, 8 GB RAM, other test processes running), 10 December 2026, Pakistan Standard Time. Each section has seven subjects and 30 periods, Science with one double period in a shared science lab, teachers shared between sections with limits of 5 a day, 4 in a row and 26 a week.

| School | Threads | `search_seconds` | First complete week | Search ended |
|---|---|---|---|---|
| Acceptance: Grade 6 and Grade 8, 60 periods | 2 | 10 | under 1 s | under 1 s to the first complete week; up to 9 s inside a full test run |
| 12 sections, 360 periods, 21 teachers | 2 | 20 | 1.3 to 2.5 s | 20.4 s (budget) |
| 40 sections, 1,200 periods, 70 teachers | 4 | 30 | 6.1 to 11.4 s | 30.2 s (budget) |
| 40 sections, 1,200 periods, 70 teachers | 2 | 30 | 6.1 s | 30.8 s (before model building counted inside the budget) |

A valid week for 40 sections exists well inside 30 seconds; the rest of the budget is spent improving it. Validation of the 40-section week takes under 0.1 s.

### 10.6 Tests

```powershell
cd timetable
..\.venv\Scripts\python.exe -m pytest -q -p no:cacheprovider --basetemp=..\.pytest_tmp tests/school
..\.venv\Scripts\python.exe -m pytest -q -s -p no:cacheprovider --basetemp=..\.pytest_tmp tests/school -m slow   # prints the 12-section time
..\.venv\Scripts\python.exe tests\school\measure_school_solve.py --sections 40 --workers 4 --seconds 30        # outside the suite
```

`tests/school/conftest.py` caps the search at 2 threads. `school_factory.py` builds the schools; the test files cover the model, validator (one test per rule code), preflight (one per reason code), search (including the seeded property test for INV-TT-002), acceptance, diagnosis, and routes with the runner and dispatcher. Run one pytest process at a time on an 8 GB machine.
