# Phase 1 School Data Model Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a school admin store and edit school years, terms, grades, sections, subjects, books, per-grade weekly period allocation, teacher eligibility, teaching assignments and bell periods, with every rule enforced on the server.

**Architecture:** New `school_*` tables (migration 147) beside the university tables. Pure rules in `auth-service/src/school-policy.js`; routes in `auth-service/src/school-router.js` mounted in the management router; a React page at `/school-setup/*` that talks to those routes through `frontend/src/school-api.js`. The solver, the backend gateway and the university tables are not touched.

**Tech Stack:** PostgreSQL 16 (PGlite in tests), Node 20 + Express router wrappers already in `auth-service`, `node --test`, React 18 + Vite + Tailwind.

**Spec:** `docs/specs/2026-12-10-phase1-school-data-model-design.md`

## Global Constraints

- No university words (semester, department, course, credit hours) in any new table, route, message or screen text.
- Every new table: `organization_id text NOT NULL REFERENCES organization(id) ON DELETE CASCADE`, forced row-level security with policies `iridai_scope_guard` (restrictive) and `iridai_scoped_access`, exactly as in `backend/migrations/140_timetable_versions.sql`, plus the grant loop from that file (grant to every role that can write `timetable_entries`).
- Migrations are append-only. The new file is `backend/migrations/147_school_structure.sql`.
- Access: role `owner` or `org_admin` in the active organization; anything else 403. No module entitlement check.
- Every rule in the spec is enforced on the server. The screen may repeat a check for convenience only.
- Error body: `{ "error": { "message": string, "code": string, "details"?: object } }`. Codes: `invalid` (400), `forbidden` (403), `not_found` (404), `duplicate` and `in_use` and `year_closed` (409), `overlap`, `over_allocated`, `not_eligible`, `mismatch` and `rule` (422).
- Messages name the thing to change, for example "Grade 7 would need 32 periods; the week has 30."
- Every create, update and delete writes one `tenant_audit_events` row (`actor_user_id`, `action` such as `CREATE_SCHOOL_SUBJECT`, `target_type`, `target_id`, before/after values). `department_id` in that table is nullable; leave it empty.
- Never log request bodies. Never touch `D:\FaceRecognition`. Never read or write `.env` files.
- Tests: `cd auth-service; npm test` and `cd frontend; npm test; npm run build` must pass in full before a commit.
- Commits: one per task, plain-sentence subject, no trailer lines.

## API contract (fixed; both tasks 3 and 4 depend on it)

Base path `/api/management/school`. Field names are camelCase. Dates are `YYYY-MM-DD`, times `HH:MM`. Ids are UUID strings.

| Method and path | Body | Success |
|---|---|---|
| `GET /setup?yearId=` | — | `200` Setup object (below). Without `yearId`: the active year, else the latest by start date, else `year: null`. |
| `GET /requirements?yearId=` | — | `200 { yearId, weeklyLessonSlots, requirements: Requirement[] }` |
| `POST /years` | `{ name, startsOn, endsOn }` | `201 { year }`, status `draft`. If the school has no bell template, also creates "Regular day" (spec section 5) and assigns it to weekdays 1–5 of this year. Otherwise copies the week days of the latest earlier year. |
| `PATCH /years/:yearId` | `{ name?, startsOn?, endsOn?, status? }` | `200 { year }`. Allowed status moves: `draft→active`, `active→closed`. A second active year is refused (`rule`). |
| `DELETE /years/:yearId` | — | `200 { deleted: true }`, only while `draft`; removes its terms, sections, curriculum, books, assignments and week days. |
| `POST /years/:yearId/terms` | `{ name, startsOn, endsOn }` | `201 { term }`; `ordinal` is assigned by start date. |
| `PATCH /terms/:termId`, `DELETE /terms/:termId` | `{ name?, startsOn?, endsOn? }` | `200 { term }` / `200 { deleted: true }` |
| `POST /grades` | `{ name, level }` | `201 { grade }` |
| `PATCH /grades/:gradeId`, `DELETE /grades/:gradeId` | `{ name?, level? }` | `200 { grade }` / `200 { deleted: true }` |
| `POST /sections` | `{ yearId, gradeId, name }` | `201 { section }` |
| `PATCH /sections/:sectionId`, `DELETE /sections/:sectionId` | `{ name }` | `200 { section }` / `200 { deleted: true }` (its teaching assignments go with it) |
| `POST /subjects` | `{ name, code }` | `201 { subject }` |
| `PATCH /subjects/:subjectId`, `DELETE /subjects/:subjectId` | `{ name?, code? }` | `200 { subject }` / `200 { deleted: true }` |
| `POST /curriculum` | `{ yearId, gradeId, subjectId, periodsPerWeek, doublePeriodsPerWeek?, distribution? }` | `201 { row }` |
| `PATCH /curriculum/:rowId`, `DELETE /curriculum/:rowId` | `{ periodsPerWeek?, doublePeriodsPerWeek?, distribution? }` | `200 { row }` / `200 { deleted: true }` (books go with it; refused `in_use` while a teaching assignment refers to it) |
| `POST /curriculum/:rowId/books` | `{ title, publisher? }` | `201 { book }` |
| `PATCH /books/:bookId`, `DELETE /books/:bookId` | `{ title?, publisher?, sortOrder? }` | `200 { book }` / `200 { deleted: true }` |
| `POST /bell-templates` | `{ name, periods: [{ kind, name, startsAt, endsAt }] }` | `201 { template }` |
| `PUT /bell-templates/:templateId` | same as POST | `200 { template }`; replaces all periods; `ordinal` is the position after sorting by `startsAt`. |
| `DELETE /bell-templates/:templateId` | — | `200 { deleted: true }`; refused `in_use` while a week day uses it. |
| `PUT /years/:yearId/week` | `{ days: [{ weekday, templateId }] }` (`templateId` null = no school; weekdays not listed = no school) | `200 { weekDays }` |
| `POST /teachers` | `{ name, staffNumber }` | `201 { teacher }`; creates the person and teacher rows under the school's automatic department. Duplicate staff number: `duplicate`. |
| `PATCH /teachers/:teacherId` | `{ name?, staffNumber? }` | `200 { teacher }` |
| `DELETE /teachers/:teacherId` | — | `200 { archived: true }`; refused `in_use` while the teacher holds an assignment in a year that is not closed. |
| `PUT /teachers/:teacherId/eligibility` | `{ items: [{ subjectId, minLevel, maxLevel }] }` | `200 { eligibility }`; replaces the teacher's rows. |
| `PUT /assignments` | `{ sectionId, curriculumId, teacherId }` (`teacherId` null removes) | `200 { assignment }` or `200 { removed: true }` |

A write to anything inside a `closed` year is refused with `year_closed`. Allocation checks triggered by a bell template or week change look only at `draft` and `active` years. An assignment whose teacher is archived counts as unassigned.

```
Setup = {
  year: Year | null, years: Year[],
  terms: Term[], grades: Grade[], sections: Section[], subjects: Subject[],
  curriculum: CurriculumRow[], bellTemplates: BellTemplate[], weekDays: WeekDay[],
  teachers: Teacher[], assignments: Assignment[], summary: Summary
}
Year = { id, name, startsOn, endsOn, status }                     // status: draft | active | closed
Term = { id, yearId, name, ordinal, startsOn, endsOn }
Grade = { id, name, level }                                        // sorted by level
Section = { id, yearId, gradeId, name }
Subject = { id, name, code }
CurriculumRow = { id, yearId, gradeId, subjectId, periodsPerWeek, doublePeriodsPerWeek,
                  distribution, books: Book[] }                     // distribution: spread | allow_same_day
Book = { id, title, publisher, sortOrder }
BellTemplate = { id, name, periods: BellPeriod[] }
BellPeriod = { id, ordinal, kind, name, startsAt, endsAt }         // kind: lesson | break
WeekDay = { weekday, templateId }                                  // weekday 1 (Monday) … 7; seven items always
Teacher = { id, name, staffNumber, eligibility: [{ id, subjectId, minLevel, maxLevel }] }   // non-archived teachers
Assignment = { id, sectionId, curriculumId, teacherId }
Summary = { weeklyLessonSlots, grades: [{ gradeId, sectionCount, subjectCount, allocatedPeriods,
            status, requiredAssignments, assignedCount }] }         // status: empty | incomplete | complete
Requirement = { sectionId, sectionName, gradeId, gradeName, gradeLevel, curriculumId, subjectId,
                subjectName, subjectCode, periodsPerWeek, doublePeriodsPerWeek, distribution,
                teacherId, teacherName }                            // teacher fields null when unassigned
```

`requiredAssignments` of a grade = sections × curriculum rows. `status` is `empty` when the grade has no curriculum rows.

## Review Focus

1. **Shrinking the week after allocating.** Removing a lesson period from a template, or pointing a weekday at a shorter template or at none, when a grade is already at 30 of 30: the save is refused and the message lists the grades. Tested in Task 3.
2. **Changing a grade's level under an eligibility range.** Moving "Grade 8" from level 8 to level 9 while a teacher eligible for 6–8 is assigned there: refused `in_use` with the sections named. Tested in Task 3.
3. **Times that touch.** A period ending 08:55 and the next starting 08:55 is valid; one minute of overlap is not; periods sent out of order are sorted, not rejected. Tested in Task 2.
4. **Case and spaces in names.** "science", " Science " and "SCIENCE" are the same subject; names are trimmed and compared case-insensitively; an empty name after trimming is `invalid`. Tested in Tasks 2 and 3.
5. **Ids from another school.** Any id that belongs to another organization behaves exactly like an id that does not exist (`not_found`), including ids inside request bodies. Tested in Task 3.

---

### Task 1: Tables

**Files:**
- Create: `backend/migrations/147_school_structure.sql`
- Test: `auth-service/tests/school-structure-migration.test.js`

**Interfaces:**
- Produces: tables `school_years`, `school_terms`, `school_grades`, `school_sections`, `school_subjects`, `school_curriculum`, `school_books`, `school_teacher_eligibility`, `school_teaching_assignments`, `school_bell_templates`, `school_bell_periods`, `school_week_days`, with the columns and rules of spec section 5. Every table has `organization_id` (child tables too, so the policies are uniform), `created_at`, `updated_at`.

- [ ] **Step 1:** Read how an existing migration test opens PGlite and applies all migrations (search `auth-service/tests` for `PGlite`). Write `school-structure-migration.test.js` asserting: all twelve tables exist; each has `relrowsecurity` and `relforcerowsecurity` true and both policies; inserting `periods_per_week = 0`, `double_periods_per_week = 4` with `periods_per_week = 6`, a duplicate `(school_year_id, grade_id, subject_id)`, `ends_on <= starts_on` on a year, and `ends_at <= starts_at` on a bell period each fail.
- [ ] **Step 2:** Run `cd auth-service; node --test tests/school-structure-migration.test.js`. Expected: FAIL, relation does not exist.
- [ ] **Step 3:** Write the migration. Database constraints: checks above; unique indexes — `(organization_id, lower(name))` on years, grades, subjects, bell templates; `(organization_id, level)` on grades; `(organization_id, lower(code))` on subjects; `(school_year_id, grade_id, lower(name))` on sections; `(school_year_id, grade_id, subject_id)` on curriculum; `(teacher_id, subject_id)` on eligibility; `(section_id, curriculum_id)` on assignments; `(template_id, ordinal)` on bell periods; `(school_year_id, weekday)` on week days; partial unique index on `school_years (organization_id) WHERE status = 'active'`. Foreign keys: children of a year `ON DELETE CASCADE`; `school_books.curriculum_id` `ON DELETE CASCADE`; `school_bell_periods.template_id` `ON DELETE CASCADE`; everything else `ON DELETE RESTRICT`. Overlap rules stay in the policy module (PGlite may lack `btree_gist`).
- [ ] **Step 4:** Run the test. Expected: PASS. Then `npm test` in `auth-service`. Expected: all pass (the route-sweep and migration tests still pass).
- [ ] **Step 5:** Commit: "Add the school structure tables".

### Task 2: Rules

**Files:**
- Create: `auth-service/src/school-policy.js`
- Test: `auth-service/tests/school-policy.test.js`

**Interfaces:**
- Produces (all pure, no database; each validator returns `{ ok: true, value }` or `{ ok: false, code, message, details? }` using the error codes above):
  - `cleanName(text, maxLength = 80)` → trimmed string or `null`
  - `validateYear(input, otherYears)` — `input: { name, startsOn, endsOn }`; rejects overlap with any `otherYears` item (inclusive dates)
  - `validateYearStatusChange(current, next, otherYears)` — allowed moves `draft→active`, `active→closed`
  - `validateTerm(input, year, otherTerms)`
  - `validateGrade(input, otherGrades)` — `level` integer −5…20
  - `validateTeacher(input, otherTeachers)` — `staffNumber` 1–30 characters, unique ignoring case
  - `validateSubject(input, otherSubjects)` — `code` 1–12 characters, letters, digits, hyphen
  - `validateCurriculumRow(input)` — `periodsPerWeek` integer 1–60, `doublePeriodsPerWeek` integer ≥ 0 with `2 × doubles ≤ periods`, `distribution` in `spread | allow_same_day`
  - `validateBellPeriods(periods)` → value is the list sorted by `startsAt` with `ordinal` 1…n; lesson length 20–120 minutes; break length 5–120; at least one lesson; at most 16 periods
  - `weeklyLessonSlots(weekDays, bellTemplates)` → number
  - `allocationByGrade(curriculum)` → `Map<gradeId, number>`
  - `overAllocatedGrades(curriculum, grades, slots)` → `[{ gradeId, gradeName, allocated }]`
  - `isEligible(eligibilityRows, subjectId, level)` → boolean
  - `brokenAssignments({ assignments, sections, grades, curriculum, eligibilityByTeacher })` → assignments whose teacher is no longer eligible, each with `sectionName`, `gradeName`, `subjectId`
  - `summarize({ grades, sections, curriculum, assignments, slots })` → `Summary`
  - `buildRequirements({ sections, grades, subjects, curriculum, assignments, teachers })` → `Requirement[]`, sorted by grade level, section name, subject name
  - `defaultBellPeriods()` → the seven rows of spec section 5

- [ ] **Step 1:** Write `school-policy.test.js`. Required cases, with the spec's values: year overlap by one day rejected and adjacent years accepted; term outside year rejected; bell periods `08:00–08:55` then `08:55–09:50` accepted, `08:00–08:55` then `08:54–09:50` rejected with code `overlap`, input in reverse order returned sorted; `weeklyLessonSlots` of the default template on weekdays 1–5 equals `30`; six rows of 5 periods give allocation 30 and status `complete`; adding one period makes `overAllocatedGrades` return that grade with `allocated: 31`; `validateCurriculumRow({ periodsPerWeek: 6, doublePeriodsPerWeek: 4 })` rejected; `isEligible` true at levels 6 and 8 and false at 5 and 9 for a 6–8 row; `buildRequirements` returns one item per section and curriculum row and the same count when books are added to a row (INV-SCHOOL-001); `" Science "` and `"SCIENCE"` collide in `validateSubject`; `cleanName("   ")` is `null`.
- [ ] **Step 2:** Run `node --test tests/school-policy.test.js`. Expected: FAIL, module not found.
- [ ] **Step 3:** Implement `school-policy.js`.
- [ ] **Step 4:** Run the test. Expected: PASS.
- [ ] **Step 5:** Commit: "Add the school setup rules".

### Task 3: Routes

**Files:**
- Create: `auth-service/src/school-router.js`
- Modify: `auth-service/src/management.js` (mount `createSchoolRouter()` next to the other sub-routers, about line 443)
- Test: `auth-service/tests/school-router.test.js`, `auth-service/tests/school-acceptance.test.js`
- Modify: `docs/modules/auth-service.md` (file map, API section, table groups)

**Interfaces:**
- Consumes: Task 1 tables; every function of Task 2.
- Produces: `export function createSchoolRouter()`; the API contract above.

- [ ] **Step 1:** Read `incident-router.js` (guard and error style), `academic-router.js` lines 60–90 (audit insert), and one existing route test that drives a router against PGlite with a fake `request.actor` (search `auth-service/tests` for `createAcademicRouter` or `createIncidentRouter`). Reuse that harness.
- [ ] **Step 2:** Write `school-router.test.js`. One test per row of the contract for the success path, plus: non-admin role gets 403 on a read and a write; an id from a second organization gives 404 on path and body ids (INV-SCHOOL-005); duplicate subject code 409; over-allocation 422 `over_allocated` with the message "Grade 7 would need 31 periods; the week has 30."; removing a lesson period from the template, and setting Friday to no school, both refused with the grades listed when a grade is at 30 of 30 (Review Focus 1); changing a grade level that breaks an assignment refused `in_use` (Review Focus 2); assigning an ineligible teacher 422 `not_eligible`; assigning a curriculum row of another grade 422 `mismatch`; narrowing eligibility under an assignment 409 `in_use` listing the section; write inside a closed year 409 `year_closed`; deleting a non-draft year refused; every write adds exactly one `tenant_audit_events` row with the actor id.
- [ ] **Step 3:** Write `school-acceptance.test.js`: create a year (default template gives 30 slots); Grade 6 with six subjects × 5 periods; Grade 8 with eight subjects totalling 30 (5, 5, 4, 4, 4, 3, 3, 2); one section each; `GET /setup` summary shows both `complete`; `GET /requirements` returns 6 + 8 items; add two books to one Grade 6 row and assert the requirement count is still 14 and that row's `books` has two items; a 31st period for Grade 6 is refused.
- [ ] **Step 4:** Run both files. Expected: FAIL, module not found.
- [ ] **Step 5:** Implement the router. Writes run in one transaction that locks the school year row (`SELECT … FOR UPDATE`) before re-reading what the rule needs, so two concurrent saves cannot both pass the allocation check. Resolve every id with `organization_id = $org` in the query. On first `GET /setup`, if the organization has no row in `departments`, insert one with code `SCHOOL` and name `School`.
- [ ] **Step 6:** Run both test files, then `npm test`. Expected: all pass. If the route-sweep test counts routes, raise its floor to match.
- [ ] **Step 7:** Update `docs/modules/auth-service.md`. Commit: "Add the school setup API".

### Task 4: API client and helpers (frontend)

**Files:**
- Create: `frontend/src/school-api.js`, `frontend/src/lib/schoolSetup.js`
- Test: `frontend/tests/school-setup.test.js`

**Interfaces:**
- Consumes: the API contract; the request helper and error shape used by `frontend/src/management-api.js`.
- Produces:
  - `schoolApi`: `getSetup(yearId?)`, `getRequirements(yearId)`, `createYear`, `updateYear`, `deleteYear`, `createTerm`, `updateTerm`, `deleteTerm`, `createGrade`, `updateGrade`, `deleteGrade`, `createSection`, `updateSection`, `deleteSection`, `createSubject`, `updateSubject`, `deleteSubject`, `createCurriculumRow`, `updateCurriculumRow`, `deleteCurriculumRow`, `createBook`, `updateBook`, `deleteBook`, `createBellTemplate`, `saveBellTemplate`, `deleteBellTemplate`, `saveWeek`, `createTeacher`, `updateTeacher`, `archiveTeacher`, `saveEligibility`, `saveAssignment`
  - `lib/schoolSetup.js` (pure): `filterByText(items, text, keys)`, `minutesBetween(startsAt, endsAt)`, `periodsLabel(allocated, slots)` → `"28 of 30"`, `gradeStatusText(summaryGrade, slots)` → words such as `"Complete"`, `"2 periods free, 2 subjects unassigned"`, `"No subjects yet"`, `eligibilityLabel(row, subjects, grades)` → `"Science, grades 6–8"`, `weekdayName(weekday)`

- [ ] **Step 1:** Write `school-setup.test.js`: unit tests for every helper with the values above, and source-contract tests in the existing style that `school-api.js` calls each path of the contract under `/api/management/school`.
- [ ] **Step 2:** Run `npm test`. Expected: the new file FAILS.
- [ ] **Step 3:** Implement both files.
- [ ] **Step 4:** Run `npm test`. Expected: all pass.
- [ ] **Step 5:** Commit: "Add the school setup API client".

### Task 5: Screens

**Files:**
- Create: `frontend/src/pages/SchoolSetupPage.jsx`; `frontend/src/components/school/` — `SchoolOverview.jsx`, `YearTermsPanel.jsx`, `GradesSectionsPanel.jsx`, `SubjectsPanel.jsx`, `CurriculumPanel.jsx`, `BellSchedulePanel.jsx`, `TeacherEligibilityPanel.jsx`, `AssignmentsPanel.jsx`
- Modify: `frontend/src/App.jsx` (lazy route `/school-setup/*`, `ProtectedRoute roles={['org_admin']}`), `frontend/src/components/Sidebar.jsx` (entry "School setup"), `frontend/src/context/LocaleContext.jsx` (Urdu label "اسکول سیٹ اپ"), `frontend/src/role-access-policy.js` if routes are listed there
- Test: extend `frontend/tests/school-setup.test.js`; update `frontend/tests/role-access-policy.test.js` if it enumerates routes
- Modify: `docs/modules/frontend.md` (pages, routes, API layer)

**Interfaces:**
- Consumes: `schoolApi` and `lib/schoolSetup.js` from Task 4.
- Produces: sub-routes `/school-setup` (overview), `/school-setup/year`, `/school-setup/grades`, `/school-setup/subjects`, `/school-setup/curriculum` and `/school-setup/curriculum/:gradeId`, `/school-setup/bells`, `/school-setup/teachers`, `/school-setup/assignments`.

- [ ] **Step 1:** Read `frontend/AGENTS.md`, `TeacherSchedulePage.jsx` (sub-route pattern under `/teaching/*`), and one administration component for the form, table, toast and confirmation patterns. Add source-contract tests: the route is guarded for `org_admin`; the sidebar has the entry; each panel renders a search input for its list; no file under `components/school/` contains the words semester, department, course or credit.
- [ ] **Step 2:** Run `npm test`. Expected: the new tests FAIL.
- [ ] **Step 3:** Build the page and panels. The page loads `getSetup(yearId)` once, keeps it in state, offers a year picker, and reloads after each successful write. States: loading, load error with retry, empty (no year yet: one form to create the first year), read-only banner for a closed year. Server error messages are shown as returned. Destructive actions ask for confirmation. The overview matches the sketch in spec section 9; status is given in words. The teachers panel adds, renames and archives teachers (name and staff number). All controls have labels and work from the keyboard; the layout reflows at 320 px.
- [ ] **Step 4:** Run `npm test` and `npm run build`. Expected: all pass, build succeeds.
- [ ] **Step 5:** Update `docs/modules/frontend.md`. Commit: "Add the school setup screens".

### Task 6: Run it for real, then record it

**Files:**
- Create: `auth-service/scripts/dev-seed.js`, run with `npm run seed:dev` (local development only: creates a test school, its administrator and eight teachers through the service's own functions, with a generated password written to the git-ignored `.local/dev-accounts.txt`; refuses to run in production or against a database on another machine)
- Modify: `RUNNING.md`, `GRAPHIFY.md` (section 8 and section 9), `docs/SCHOOL_PLAN.md` (Phase 1 status), `docs/README.md` (link the spec and plan), `AGENTS.md` and `CLAUDE.md` (layout lines for `docs/specs/` and the seed script; keep them identical)

- [ ] **Step 1:** Restart the local stack so migration 147 is applied; confirm 73 rows in `application_migrations` and that the runtime role can read `school_years`.
- [ ] **Step 2:** Sign in at `http://localhost:3100` as the seeded admin and perform the acceptance scenario by hand: Grade 6 with six subjects, Grade 8 with eight, 30 periods each, two books on one subject, one over-allocation attempt. Check the overview, the browser console and the network panel.
- [ ] **Step 3:** Run every suite: `auth-service` and `frontend` (`npm test`, build), `backend`, `timetable`, `edge-node` (pytest, see `RUNNING.md`).
- [ ] **Step 4:** Update the documents. Commit: "Record Phase 1 and document the school setup". Push to `main`.
