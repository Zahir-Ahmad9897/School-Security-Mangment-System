# Phase 2 design: period-based timetable engine

Date: 2026-12-10. Status: **approved under the owner's standing instruction to proceed with the recommended option**. Covers Phase 2 of `docs/SCHOOL_PLAN.md`. Builds on `2026-12-10-phase1-school-data-model-design.md`.

## 1. Intent

A school admin presses "Generate" and gets a full week for every section: each lesson in a named period with exact times, a teacher and, where needed, a room. When the week cannot be built, the admin is told why in school terms and what to change. When the admin moves a lesson by hand, the same checks run as in generation, and the same checks run again before a timetable can be published (Phase 3).

## 2. Goals, non-goals, anti-goals

**Goals**
- Rules 1–14 of `docs/SCHOOL_PLAN.md` hold in three places: generation, manual editing, and the publication check.
- One checker. Generation, editing and the publication check all call the same validator in the Python service.
- The input is read from the database on the server. The browser sends an id, never the curriculum.
- Reasons for an impossible week are specific: which section, teacher, subject or room, and the numbers.

**Non-goals (later phases)**
- Publishing, effective dates, holidays, shortened days as dated exceptions, dated lesson occurrences (Phase 3).
- Leave, substitution and cover fairness, rule 15 (Phase 4).
- Removing the university solver. It stays untouched until the school flow replaces it on every screen.

**Anti-goals**
- A lesson that fails a rule is never stored, whoever placed it.
- No 30-minute grid, no credit hours, no "semester" or "department" in any message a school user can see.
- The browser is never trusted for which teacher teaches what, how many periods a subject has, or what a period's times are.

## 3. What exists today (read from the code)

- The university flow lets the browser assemble the solver input. The gateway re-checks part of it against PostgreSQL. Applying a result trusts the rows the browser sends. Manual edits are stored unchecked. There is no route to move one lesson.
- Time is a 30-minute tick grid; 330 teaching minutes in six periods cannot be expressed on it.
- The job queue (`timetable/src/timetable/jobs.py`) stores an opaque JSON payload and result, with leases, limits and cancel. It has no job-kind column and sends every job to one runner. A completed result with a non-empty `sessions` list is copied into `timetable_drafts`, whose `data_source` accepts only `manual` or `system`.
- The backend gateway reads PostgreSQL directly through the tenant-scoped connection and is the only caller of the timetable service. The auth service makes no HTTP calls.
- The `rooms` table accepts only `lecture` and `lab`, requires a department, and has no link to a section.

## 4. Approaches considered

| | Approach | Trade-off |
|---|---|---|
| A | Convert the university solver: replace the tick grid with periods, change the credit-hour logic in its six places, add the missing rules. | One solver. But every one of its 189 tests assumes the old model, the six-place derivation must change together, and the university flow breaks while the work is in progress. |
| **B (chosen)** | A new school engine in its own package, `timetable/src/timetable/school/`, with its own model, solver and validator. It shares the job queue, the cancel mechanism and the service process. | Two solvers exist for a while. The new one is small because a period grid is a far simpler model than ticks, and nothing existing can regress. Matches Phase 1, which put new tables beside the old ones. |
| C | Solve in the browser or in the auth service. | Contradicts "the Python service is authoritative"; CP-SAT is only available in Python. |

## 5. Who does what

```
browser ──Bearer──▶ backend API (8100)  /school/timetable/…
                      │  reads school_* tables through the tenant-scoped connection
                      │  builds the snapshot, stores drafts and lessons, writes the audit trail
                      ▼
                    timetable service (8120, internal)  /timetable/school/…
                      solve (queued job) · validate · preflight        ← the only place rules are decided
```

- **Timetable service**: pure functions over a snapshot. It has no access to school tables.
- **Backend API**: a new router `backend/api/routers/school_timetable.py`. It owns reading the school tables into a snapshot, calling the engine, and storing drafts. Follows the existing gateway pattern (server-owned inputs are read from PostgreSQL, the owner header is stamped by the server).
- **Auth service**: keeps owning setup data. Phase 2 adds rooms, teacher availability and limits, and fixed activities to the school setup routes and screens.
- **Frontend**: a new "School timetable" page using the Bearer transport (`api.js`).

## 6. Engine contract

Everything in this section is internal to the service boundary (port 8120). Field names are snake_case.

### 6.1 Snapshot

```
Snapshot = {
  version: 1,
  year: { id, name },
  days: [ { weekday: 1..7, periods: [ Period ] } ],        # school days only; periods sorted by time, breaks included
  grades: [ { id, name, level } ],
  sections: [ { id, name, grade_id, home_room_id | null } ],
  subjects: [ { id, name, code } ],
  teachers: [ Teacher ],
  rooms: [ { id, name, kind } ],
  requirements: [ Requirement ],
  activities: [ Activity ],
  locked: [ { requirement_id, weekday, ordinal, length, room_id | null } ],
  options: { seed: int = 0, search_seconds: int = 30 }      # 5..300
}
Period = { ordinal, kind: "lesson" | "break", name, starts_at: "HH:MM", ends_at: "HH:MM" }
Teacher = { id, name,
            eligibility: [ { subject_id, min_level, max_level } ],
            unavailable: [ { weekday, ordinal } ],
            max_periods_per_day | null, max_consecutive_periods | null, max_periods_per_week | null }
Requirement = { id, section_id, subject_id, teacher_id | null,
                periods_per_week, double_periods_per_week,
                distribution: "spread" | "allow_same_day",
                room_kind | null, room_for: "all" | "doubles" }
Activity = { id, name, weekday, ordinal, section_ids: [..], teacher_ids: [..], room_id | null }
```

One requirement is one row of Phase 1's timetable requirements list (a section and a curriculum row with its teacher). Books never appear.

### 6.2 Lesson

```
Lesson = { requirement_id, section_id, subject_id, teacher_id, room_id | null,
           weekday, ordinal, length: 1 | 2, locked: bool }
```

`ordinal` is the period's ordinal in that weekday's list. A double (`length: 2`) at ordinal *o* also occupies ordinal *o+1*.

### 6.3 Rules, as the validator states them

| # | Code(s) | Rule |
|---|---|---|
| 1 | `outside_day` | The weekday is a school day and the ordinal exists on it. |
| 2 | `in_break` | The period is a lesson period, not a break. A double never spans a break (see 12). |
| 3 | `section_incomplete` | In a complete timetable, every lesson period of every school day is filled for every section, by a lesson or an activity. |
| 5 | `allocation_mismatch` | Each requirement has exactly `double_periods_per_week` doubles and `periods_per_week − 2 × doubles` singles. |
| 6 | `section_clash` | A section has at most one lesson or activity in a period. |
| 7 | `teacher_clash` | A teacher has at most one lesson or activity in a period. |
| 8 | `teacher_missing`, `teacher_not_eligible` | Every requirement has a teacher whose eligibility covers the subject at the section's grade level. A lesson's teacher is the requirement's teacher. |
| 9 | `teacher_unavailable` | No lesson in a period the teacher has marked unavailable. A duty (an activity with teachers and no section) blocks the teacher without a room. |
| 10 | `room_missing`, `room_unsuitable`, `room_clash` | A lesson whose requirement names a room kind (`room_for: all`, or `doubles` and the lesson is a double) is in a room of that kind. Any other lesson is in the section's home room, or in no room when the section has none. A room holds one lesson or activity per period. |
| 11 | `activity_clash`, `locked_moved` | Activities occupy their period for their sections, teachers and room. A locked lesson is exactly where the lock says. |
| 12 | `invalid_double` | A double starts in a lesson period whose next ordinal is a lesson period that starts at the minute the first one ends. With the default day, 2–3 is valid and 4–5 (across the break) is not. |
| 13 | `teacher_overload_day`, `teacher_overload_week`, `teacher_consecutive` | Periods per day, periods per week, and periods in a row without a gap do not exceed the teacher's limits. A break ends a run. |
| 14 | `distribution` | `spread`: the requirement's units (a double is one unit) on one day never exceed ⌈units ÷ school days⌉. `allow_same_day`: no limit. |
| — | `unknown_reference` | Every id in a lesson exists in the snapshot and agrees with its requirement. |

Rule 4 (grade subjects and books) is satisfied by how the snapshot is built. Rule 15 is Phase 4.

Each violation is `{ code, rule, message, lesson_index?, section_id?, teacher_id?, room_id?, weekday?, ordinal? }`. Messages are full sentences with names and period names, for example "Ayesha Khan teaches 7-A and 8-B at the same time: Tuesday, Period 3."

`validate(snapshot, lessons, complete)`: with `complete = false`, rules 3 and 5 are not applied (a draft being edited may be partly filled); every other rule always applies.

### 6.4 Preflight reasons

Arithmetic checks that explain an impossible week before any search. Each reason is `{ code, message, section_id?, teacher_id?, subject_id?, needed?, available? }`.

| Code | Example message |
|---|---|
| `no_school_days` | "No weekday has a bell schedule." |
| `over_allocated` | "7-B needs 32 periods; its week has 30." |
| `under_allocated` | "7-B has 28 of 30 periods filled. Add 2 periods to its subjects." |
| `teacher_missing` | "Science for 7-B has no teacher." |
| `teacher_not_eligible` | "Bilal Ahmed is not approved for Science in Grade 9." |
| `teacher_overbooked` | "Ayesha Khan is assigned 31 periods; her limit is 26 a week." (also against available periods and the daily limit × days) |
| `double_impossible` | "Science for 7-B needs a double period, but no two periods are next to each other on any school day." |
| `room_kind_missing`, `room_supply` | "Science needs a science lab; the school has none." / "Science labs are needed for 34 periods; 30 exist." |
| `lock_invalid` | "The locked Maths lesson for 7-B on Monday, Period 4 breaks a rule: …" |
| `section_without_subjects` | "8-C has no subjects." |

A section's week is its lesson periods minus the periods taken by its activities.

When preflight passes and the search still proves the week impossible, `diagnose` re-solves with one rule family switched off at a time (teacher limits, teacher availability, distribution, rooms, locks) under a short time limit, and reports each family whose removal makes the week fit: `{ code: "conflict", family, message }`, for example "The week fits when teacher workload limits are ignored. Raise a limit or move periods to another teacher."

### 6.5 Solver

CP-SAT over booleans `x[unit, weekday, ordinal]` for each lesson unit and each legal start. Hard constraints are exactly the rules of 6.3 in complete mode. Soft goals, in order: fewer gaps in a teacher's day; a subject not always in the same period; a seeded tie-break so another seed gives another week. Every result is checked by `validate(..., complete = true)` before it is returned; a result that fails is discarded and reported as an engine fault, never returned (INV-TT-002).

Target size: 40 sections and 1,200 weekly periods inside the default 30 seconds on the development machine. Measured, not assumed; the figure goes in the module document.

### 6.6 Routes (internal)

| Method and path | Body | Result |
|---|---|---|
| `POST /timetable/school/preflight` | `{ snapshot }` | `200 { reasons }` |
| `POST /timetable/school/validate` | `{ snapshot, lessons, complete }` | `200 { violations }` |
| `POST /timetable/school/jobs` | `{ snapshot }`, header `x-timetable-owner` | `202 { job_id, status: "queued" }`. Stored in the existing queue with `kind: "school"`. |
| `GET /timetable/jobs/{job_id}`, `POST …/cancel` | existing routes | Result fields for a school job: `status`, `solver_status`, `lessons`, `reasons`, `elapsed_seconds`. The key `sessions` is never used, so the university draft copy does not fire. |

The worker dispatches on `payload.kind`; a payload without it goes to the university runner as today.

## 7. New data (migration 148, auth service)

| Table | Holds |
|---|---|
| `school_rooms` | `name`, `kind` (`classroom`, `science_lab`, `computer_lab`, `library`, `hall`, `ground`, `other`), `capacity` (optional). |
| `school_sections.home_room_id` | The section's own classroom (optional). A room is home to at most one section per year. |
| `school_curriculum.room_kind`, `room_for` | The kind of room a subject needs at that grade, for all its lessons or only its doubles. |
| `school_timetable_rules` | One row per school: default `max_periods_per_day` 5, `max_consecutive_periods` 4, `max_periods_per_week` 26. |
| `school_teacher_limits` | Per-teacher overrides of those three numbers. |
| `school_teacher_unavailability` | `teacher_id`, `weekday`, `period_ordinal`, `reason`. |
| `school_activities`, `school_activity_sections`, `school_activity_teachers` | Assembly, prayer, duties: `school_year_id`, `name`, `weekday`, `period_ordinal`, optional room; sections and teachers it occupies. |
| `school_timetables` | `school_year_id`, `name`, `status` (`draft`; Phase 3 adds the published states), `source_job_id`, `created_by_user_id`, `checked_at`, `violation_count`. |
| `school_timetable_lessons` | `timetable_id`, `section_id`, `curriculum_id`, `teacher_id`, `room_id`, `weekday`, `period_ordinal`, `length`, `locked`. |

All follow the Phase 1 pattern: organization column, forced row-level security, grants.

Split groups for electives (rule 6, second half) need a way to say that two subjects share one slot of a section's week. That changes the Phase 1 allocation sum, so it is built last in this phase as its own module, after the main flow works end to end.

## 8. Backend routes (`/school/timetable`, Bearer token, role `owner` or `org_admin`)

| Method and path | What it does |
|---|---|
| `GET /school/timetable/readiness?yearId=` | Builds the snapshot, calls preflight, returns `{ reasons, counts }`. |
| `POST /school/timetable/generate` `{ yearId, searchSeconds?, keepLockedFrom? }` | Builds the snapshot (locks copied from the named draft), submits the job, returns `{ jobId }`. |
| `GET /school/timetable/jobs/{jobId}`, `POST …/cancel` | Owner-scoped status and cancel. |
| `POST /school/timetable/drafts` `{ jobId, name }` | Loads the job result from the engine on the server, rebuilds the snapshot, validates in complete mode, stores the timetable and its lessons. Refused if anything changed so that it no longer validates. |
| `GET /school/timetable/drafts?yearId=`, `GET …/drafts/{id}` | List; one draft with its lessons, the week's periods, and current violations (validated on read, so a later change to setup data shows up). |
| `POST …/drafts/{id}/moves` `{ lessonId, weekday, ordinal, roomId? }` | Moves a lesson, or swaps it with the same-length lesson of that section already there. Validated with `complete = false` plus "no new violation"; refused with the violations when any rule breaks. |
| `POST …/drafts/{id}/lessons/{lessonId}/lock` `{ locked }` | Locks or unlocks. |
| `POST …/drafts/{id}/check` | Complete-mode validation; stores `checked_at` and `violation_count`. Phase 3 publishes only a draft whose last check has zero violations and is newer than its last change. |
| `DELETE …/drafts/{id}` | Deletes a draft. |

Every write records a `tenant_audit_events` row with the actor.

## 9. Requirements and invariants

| Id | Requirement | Failure behaviour |
|---|---|---|
| FR-TT-001 | An admin generates a full week for a school year. | Preflight reasons or diagnosis; no partial timetable is stored. |
| FR-TT-002 | An admin sees why a week cannot be built. | — |
| FR-TT-003 | An admin stores a generated week as a named draft. | Refused when it no longer validates. |
| FR-TT-004 | An admin moves or swaps a lesson in a draft. | Refused with the violated rules; the draft is unchanged. |
| FR-TT-005 | An admin locks lessons; regeneration keeps them. | A lock that breaks a rule is reported by preflight. |
| FR-TT-006 | An admin runs the publication check on a draft. | Violations listed; the draft is not marked ready. |
| FR-TT-007 | An admin maintains rooms, home rooms, teacher availability and limits, and fixed activities. | Same style as Phase 1. |
| FR-TT-008 | Timetables are shown per section and per teacher, with period names and times. | — |

| Id | Invariant |
|---|---|
| INV-TT-001 | No lesson is stored in a draft if the validator reports a violation caused by storing it. |
| INV-TT-002 | The engine never returns a generated week that its own validator rejects. |
| INV-TT-003 | The snapshot is always built on the server from stored data for the caller's organization. |
| INV-TT-004 | A draft marked as checked with zero violations had zero violations in complete mode at `checked_at`. |
| INV-TT-005 | A school job and its result are readable only by the owner key that submitted it. |

## 10. Build order

Each module is tested on its own, then committed.

| | Module | Where | Verified by |
|---|---|---|---|
| A | Engine: model, periods, validator, preflight, solver, diagnose, routes, worker dispatch | `timetable/src/timetable/school/`, `timetable/tests/school/` | Unit tests per rule; property test that every generated week validates; the three rejections of the phase acceptance; a timing test |
| B | Setup data: migration 148, policy, routes, screens for rooms, availability, limits, activities | `backend/migrations`, `auth-service`, `frontend` | Policy and route tests as in Phase 1 |
| C | Backend router: snapshot builder, generate, drafts, moves, check | `backend/api/routers/school_timetable.py`, `backend/api/services/school_snapshot.py` | Tests with a fake engine and a real one; cross-organization tests |
| D | Screens: readiness, generate with progress and reasons, week grid per section and teacher, move and swap (pointer and keyboard), lock, check | `frontend/src/pages/SchoolTimetablePage.jsx`, `frontend/src/components/school-timetable/` | Helper tests, build, browser run of the acceptance scenario |
| E | Split groups for electives | all layers | Own tests |

## 11. Decisions made by the author

1. A new engine beside the old solver (approach B).
2. The backend API builds the snapshot and stores drafts; the auth service keeps setup data.
3. Full coverage is required: a section's week must be exactly full before generation. A school that wants a free period adds a subject such as "Library" or "Study".
4. Manual editing is move-or-swap within a section, because a complete week has no empty slot to move into.
5. Default workload limits: 5 periods a day, 4 in a row, 26 a week; each can be changed per school and per teacher.
6. `spread` means "as even as the week allows", not strictly one per day, so a six-period subject in a five-day week is still possible.
7. Rooms are a new `school_rooms` table; the university `rooms` table is not reused.
8. Split groups are built last in this phase.
