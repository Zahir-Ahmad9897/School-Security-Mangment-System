# Phase 2 build plan: modules B, C and D

**Spec:** `docs/specs/2026-12-10-phase2-timetable-engine-design.md`. Module A (the engine) is done; its contract is section 6 of the spec and `docs/modules/timetable.md` section 10.

## Global constraints

- Same as Phase 1 (`2026-12-10-phase1-school-data-model-plan.md`): no university words in new code or text, forced row-level security with the two policies and the grant loop on every new table, `owner` or `org_admin` only, error body `{ error: { message, code, details? } }`, one `tenant_audit_events` row per write, tests pass before a commit, no trailer lines in commits.
- Period positions are stored as `weekday` (1 = Monday … 7) and `period_ordinal` (the `ordinal` of `school_bell_periods` on that weekday's template).
- A closed year is read-only.

## Tables (migration `148_school_timetable.sql`) — fixed; modules B and C both depend on it

Every table also has `id uuid PRIMARY KEY DEFAULT gen_random_uuid()` (unless noted), `organization_id text NOT NULL`, `created_at`, `updated_at`.

| Table | Columns and rules |
|---|---|
| `school_rooms` | `name text`, `kind text` in (`classroom`, `science_lab`, `computer_lab`, `library`, `hall`, `ground`, `other`), `capacity int NULL (> 0)`. Unique `(organization_id, lower(name))`. |
| `school_sections` (alter) | add `home_room_id uuid NULL REFERENCES school_rooms ON DELETE SET NULL`. Unique `(school_year_id, home_room_id)` where not null. |
| `school_curriculum` (alter) | add `room_kind text NULL` (same list as rooms), `room_for text NOT NULL DEFAULT 'all'` in (`all`, `doubles`). |
| `school_timetable_rules` | primary key `organization_id`; `max_periods_per_day int NOT NULL DEFAULT 5` (1–16), `max_consecutive_periods int NOT NULL DEFAULT 4` (1–16), `max_periods_per_week int NOT NULL DEFAULT 26` (1–112). A missing row means the defaults. |
| `school_teacher_limits` | `teacher_id uuid UNIQUE REFERENCES teachers ON DELETE CASCADE`, the same three columns, each nullable (null = school default). |
| `school_teacher_unavailability` | `teacher_id uuid REFERENCES teachers ON DELETE CASCADE`, `weekday int` (1–7), `period_ordinal int` (≥ 1), `reason text NULL`. Unique `(teacher_id, weekday, period_ordinal)`. |
| `school_activities` | `school_year_id uuid REFERENCES school_years ON DELETE CASCADE`, `name text`, `weekday int`, `period_ordinal int`, `room_id uuid NULL REFERENCES school_rooms ON DELETE SET NULL`, `all_sections boolean NOT NULL DEFAULT false`. |
| `school_activity_sections` | primary key `(activity_id, section_id)`; both `ON DELETE CASCADE`. |
| `school_activity_teachers` | primary key `(activity_id, teacher_id)`; both `ON DELETE CASCADE`. |
| `school_timetables` | `school_year_id uuid REFERENCES school_years ON DELETE CASCADE`, `name text`, `status text NOT NULL DEFAULT 'draft'` in (`draft`), `source_job_id uuid NULL`, `created_by_user_id text NULL`, `changed_at timestamptz NOT NULL DEFAULT now()`, `checked_at timestamptz NULL`, `violation_count int NULL`. Unique `(school_year_id, lower(name))`. |
| `school_timetable_lessons` | `timetable_id uuid REFERENCES school_timetables ON DELETE CASCADE`, `section_id uuid REFERENCES school_sections ON DELETE CASCADE`, `curriculum_id uuid REFERENCES school_curriculum ON DELETE CASCADE`, `teacher_id uuid REFERENCES teachers ON DELETE RESTRICT`, `room_id uuid NULL REFERENCES school_rooms ON DELETE SET NULL`, `weekday int`, `period_ordinal int`, `length int` in (1, 2), `locked boolean NOT NULL DEFAULT false`. Unique `(timetable_id, section_id, weekday, period_ordinal)`. |

## Module B: setup data (auth service and school setup screens)

Routes under `/api/management/school`, same conventions as Phase 1.

| Method and path | Body | Success |
|---|---|---|
| `POST /rooms`, `PATCH /rooms/:roomId`, `DELETE /rooms/:roomId` | `{ name, kind, capacity? }` | `201/200 { room }`, `200 { deleted: true }`. Delete is refused `in_use` while a stored timetable lesson uses the room; home-room and activity links are cleared. |
| `PATCH /sections/:sectionId` (extend) | `{ name?, homeRoomId? }` (`null` clears) | `200 { section }`; a room that is home to another section of the year: `duplicate`. |
| `PATCH /curriculum/:rowId` (extend) | adds `roomKind?` (`null` clears), `roomFor?` | `200 { row }` |
| `PUT /timetable-rules` | `{ maxPeriodsPerDay, maxConsecutivePeriods, maxPeriodsPerWeek }` | `200 { rules }` |
| `PUT /teachers/:teacherId/limits` | the same three keys, each number or `null` | `200 { limits }` |
| `PUT /teachers/:teacherId/unavailability` | `{ items: [{ weekday, periodOrdinal, reason? }] }` | `200 { unavailability }`; replaces the teacher's rows. A slot that is not a lesson period of that weekday in the selected-or-active year: `invalid`. |
| `POST /activities`, `PATCH /activities/:id`, `DELETE /activities/:id` | `{ yearId, name, weekday, periodOrdinal, allSections, sectionIds, teacherIds, roomId? }` | `201/200 { activity }`, `200 { deleted: true }`. The slot must be a lesson period of that weekday. Two activities for the same section, teacher or room in one slot: `overlap`. |

`GET /setup` gains: `rooms: [{ id, name, kind, capacity }]`, `section.homeRoomId`, `curriculumRow.roomKind` and `roomFor`, `timetableRules: { maxPeriodsPerDay, maxConsecutivePeriods, maxPeriodsPerWeek }`, `teacher.limits` (three keys, null when default), `teacher.unavailability: [{ weekday, periodOrdinal, reason }]`, `activities: [{ id, yearId, name, weekday, periodOrdinal, allSections, sectionIds, teacherIds, roomId }]`. In the allocation sum, a section's week is its lesson periods minus the periods its activities take; the summary reports per grade the smallest section week as `weeklyLessonSlots` stays the school-wide figure and a new `sectionWeeks: [{ sectionId, slots }]` lists each section's own.

Screens, new sub-routes of `/school-setup`: `rooms` (list with search, add, edit, delete; home room picker lives on the sections list), `activities` (list with search; form with weekday, period, sections or all, teachers, room), and on `teachers` two more dialogs: "Free periods" (a weekday × period grid of checkboxes for unavailability) and "Workload" (three numbers with the school default shown). `curriculum/:gradeId` gains "Needs room" (kind, all lessons or doubles only). `bells` gains the school workload defaults.

## Module C: backend routes (FastAPI)

Files: `backend/api/routers/school_timetable.py`, `backend/api/services/school_snapshot.py`, tests in `backend/tests/`.

- Routes exactly as spec section 8, mounted on the API app. Authentication and role check follow the existing protected routers; the organization comes from the verified token, never from the body. Reads and writes use the tenant-scoped connection.
- `build_snapshot(db, organization_id, year_id, locked_from=None) -> dict` reads the Phase 1 tables and the tables above into the engine snapshot (spec 6.1): days from `school_week_days` and `school_bell_periods`; one requirement per section and curriculum row (id = `"<section_id>:<curriculum_id>"`), teacher from `school_teaching_assignments` when the teacher is not archived; teacher limits = per-teacher value, else school rule, else default; an `all_sections` activity lists every section of the year.
- The engine is called through one small client (`preflight`, `validate`, `submit`, `job`, `cancel`) that stamps `x-timetable-owner` the way the gateway does. Tests replace the client with a fake; one test file runs the real engine in-process.
- Storing a draft loads the job result through the client with the caller's owner key, rebuilds the snapshot, validates in complete mode, and inserts in one transaction.
- A move: load the draft's lessons, apply the move or the swap, validate with `complete = false`; refuse with `422 { error: { code: "rule", message, details: { violations } } }` if the result has any violation that the draft did not already have; otherwise update the rows, set `changed_at`, clear `checked_at`.
- Response shapes (camelCase to the browser): `Draft = { id, yearId, name, status, changedAt, checkedAt, violationCount, lessons: [{ id, sectionId, curriculumId, subjectId, teacherId, roomId, weekday, periodOrdinal, length, locked }], week: [{ weekday, periods: [{ ordinal, kind, name, startsAt, endsAt }] }], sections, subjects, teachers, rooms (id and name each), violations: [{ code, rule, message, lessonId?, sectionId?, teacherId?, weekday?, periodOrdinal? }] }`. Job: `{ jobId, status, solverStatus, progress, reasons, lessonCount }`.
- Also in this module: make a queued school job report `kind: "school"` before a worker claims it (the engine report's open risk), with the smallest change to `timetable/src/timetable/jobs.py` or the school submit route, and a test.

## Module D: screens

`/school-timetable` (role `org_admin`), files under `frontend/src/pages/SchoolTimetablePage.jsx`, `frontend/src/components/school-timetable/`, `frontend/src/school-timetable-api.js` (Bearer transport, as `api.js`). Sub-routes: readiness and generate (reasons list, progress, cancel, "Save as draft"); drafts list; one draft as a week grid per section or per teacher with period names and times, move or swap by drag and by a keyboard-operable "Move to…" dialog, lock toggle, violations panel, "Check for publishing". Built after module C so it can be run against the real routes.
