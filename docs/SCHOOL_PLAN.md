# School edition plan

Status file for both Claude Code and Codex. Update the Status column when a phase changes.

## Core design decision

The published weekly timetable is separate from what happens on a particular date.
Grade 7B has Science every Tuesday in period 3. If the teacher is absent next Tuesday, the
school assigns a substitute to that one occurrence. The weekly timetable, the following
Tuesday's teacher and the bell times all stay correct.

## Phases

| Phase | Work | Acceptance condition | Status |
|---|---|---|---|
| 0. Independent project | Copy the needed SSMS modules, remove OBE, own database, Docker project, ports, auth audience. | Both products start side by side. Creating a school, publishing a timetable and stopping the school stack have no effect on SSMS. | Done on 2026-12-10 for a local start: both products ran together on their own ports and databases, and each stayed healthy while the other was stopped. Not yet checked: creating a school and publishing a timetable (no administrator account exists yet), and the Docker Compose start. |
| 1. School data model | School year, term, grade, section, subject, book, grade curriculum, weekly period allocation, teacher qualification, bell-period templates. School week 8:00 AM–2:00 PM, six periods, break 11:30 AM–noon. | An admin configures one grade with six subjects and another with eight, each with six lessons per day. Two books for one subject do not create two timetable requirements. | Done on 2026-12-10. Tables, rules, routes and screens are built (`docs/specs/`). The acceptance scenario ran against the local PostgreSQL through the real services: Grade 6 with six subjects and Grade 8 with eight, 30 periods each, two books on one subject, 14 timetable requirements, a 31st period refused. Not yet checked: the screens while signed in (they were exercised against a stand-in server only). |
| 2. Timetable engine | The Python service is authoritative. Lessons go into named periods with exact times. Rules 1–14 apply in generation, manual editing and publication. School-specific reasons for infeasible schedules. | A full week generates for both grades. A teacher clash, an invalid double period and a 32-slot curriculum in a 30-slot week are rejected. Dragging a lesson meets the same checks as the generator. | In progress. Module A, the engine in `timetable/src/timetable/school/`, is done (2026-12-10): rules 1–14 in one validator, school-worded reasons, a full week for 40 sections found in about 6 s. Still to build: setup data for rooms, availability and activities; the backend routes that store drafts and moves; the screens; split groups for electives. |
| 3. Publish and resolve by date | Draft and published versions, effective dates, holidays, shortened days, dated lesson occurrences. One answer to "what schedule applies on this date?" for teachers, students, admins, attendance and bells. | Next term can be previewed while users see the current timetable. A shortened Friday changes lessons and bell times together. Past attendance still points to the lesson that happened. | Not started |
| 4. Teacher substitution | Leave reporting, specialist matching, workload checks, fair allocation (rule 15), notifications, "Tomorrow's cover" screen, link to the lesson register. | Two absent teachers need the same specialist at once: the specialist is assigned once, the uncovered lesson is flagged, register access covers only the assigned lesson. | Not started |
| 5. Automatic bells | Bell simulator first, then a school-local controller for the real hardware. Downloads the dated schedule, caches it, suppresses duplicate rings, shows next ring, last result, mute and manual ring. | Break rings once at 11:30 and once at noon. A holiday is silent. An internet outage does not interrupt a cached day. A restart at 11:40 does not replay the 11:30 ring. | Not started |
| 6. Pilot | One school's real week compared with the coordinator's timetable; each role runs its own workflow; physical ringing only after the office approves the simulator log. | The school publishes a week, covers tomorrow's absences, takes the right registers and runs the bell through a normal day and an exception day. | Not started |

Phases 0–3 are the first delivery milestone.

## The 15 school rules

| # | Rule | Reuse and required change |
|---|---|---|
| 1 | School-day boundary | Reuse day start/end checks against the published template for that weekday, including shortened days. |
| 2 | Fixed break | Reuse break-overlap checks. No lesson or double period may cross 11:30–noon, including manual placements. |
| 3 | Six periods per regular day | Six named, ordered slots with explicit times. Validate full section coverage, not only a maximum of six. |
| 4 | Grade-specific subjects and books | Grade curriculum plus a separate subject-to-books relation. |
| 5 | Weekly allocation per subject | The school's period allocation is authoritative; a double period counts as two slots. No credit-hour fallback (`timetable/src/timetable/solver.py`, session calculation). |
| 6 | Section and pupil-group clashes | Reuse section overlap checks. Add split groups for electives with membership checks. |
| 7 | Teacher clashes | Reuse teacher overlap checks across regular teaching, dated substitutions and duties. |
| 8 | Subject and grade eligibility | Approved eligibility table, for example "Science, grades 6–8". |
| 9 | Absence, availability, duties | Reuse interval overlap. Add recurring unavailable periods and dated full-day or partial-day leave. A duty blocks a teacher even without a room. |
| 10 | Room suitability | Reuse capacity, type and collision checks. Home rooms, shared labs, specialist spaces. |
| 11 | Fixed activities and locked lessons | Section-wide assembly and prayer, room-free activities, admin-locked lessons that survive regeneration. |
| 12 | Double periods | Adjacency by named period: periods 2–3 allowed, periods 4–5 across lunch rejected. |
| 13 | Staff workload | Reuse daily teaching-time check. Add maximum consecutive periods and protected preparation time; substitute lessons count. |
| 14 | Subject distribution | Per-subject policy: spread English across the week, allow a Science practical two periods on one day. |
| 15 | Fair cover distribution | Cover history and ranking: qualified and free first, then recent cover load. Record why the teacher was eligible. Phase 4. |

## Open decisions

- Bell hardware: existing network controller, PA interface, or relay-operated bell. Scheduling and the simulator do not depend on it.
- Whether the school requires leave approval before cover is published.
