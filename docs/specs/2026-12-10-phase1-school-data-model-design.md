# Phase 1 design: school data model

Date: 2026-12-10. Status: **approved on 2026-12-10 under the owner's standing instruction to proceed with the recommended option; reviewed against the code, corrections folded in (section 13)**. Covers Phase 1 of `docs/SCHOOL_PLAN.md`.

## 1. Intent

The copied code describes a university: departments, semesters, courses, credit hours. A school office thinks in school years, grades, sections, subjects and periods. Phase 1 gives the school its own setup data, so that the timetable (Phase 2) and the dated lessons with attendance (Phase 3) are built on school terms from the start.

**Acceptance condition (from the plan):** an admin configures one grade with six subjects and another with eight, each with six lessons per day. Two books for one subject do not create two timetable requirements.

## 2. Goals, non-goals, anti-goals

**Goals**

- Store and edit: school year, terms, grades, sections, subjects, books, the curriculum of each grade (periods per week per subject), teacher eligibility, teaching assignments, bell-period templates and the school week.
- Reject wrong setup at the moment it is saved, with a message that says what to change.
- Give Phase 2 one read-only list of timetable requirements derived from this data.
- An admin screen for all of the above.

**Non-goals (later phases)**

- Generating, editing or publishing a timetable (Phase 2).
- Holidays, shortened dates, dated lessons, attendance on the new model (Phase 3).
- Placing students into sections (Phase 3, with attendance).
- Rooms and home rooms on the new model (Phase 2, with rule 10).
- Elective groups that split a section (Phase 2, with rule 6).
- Copying one school year into the next.
- Renaming "SSMS" in the interface, and removing the university screens. They stay as they are until their replacement exists.

**Anti-goals (would make this a failure even if it works)**

- A book, or a second book, changing how many lessons a subject gets.
- A second place that stores periods per week (for example on the subject and again on the section).
- University words (semester, department, course, credit hours) in any new table, route, message or screen.
- A rule checked in the screen but not on the server.

## 3. Constraints

- The school database is empty, so no data migration is needed.
- New tables carry `organization_id` and the same forced row-level security policies as migration `140_timetable_versions.sql`; the auth service refuses to start otherwise in production.
- Migrations live in `backend/migrations`, are applied by the auth service, and are never edited after they are applied. The next free number is 147.
- The existing `teachers` table requires a `department_id`, and `people` requires one for students. (Cameras and incidents accept none.) These tables are kept, because face enrolment and security depend on them.
- Only the server decides access. Roles come from the membership, not from the browser.
- No OBE. No change to `D:\FaceRecognition`.

## 4. Approaches considered

| | Approach | Trade-off |
|---|---|---|
| A | Reuse the university tables with school meaning (semester = grade in a year, course = subject). | Fastest; attendance keeps working end to end. University names and limits (14 semesters, 1–7 sessions a week, credit hours) stay for good, and "a subject across grades" still does not exist. |
| **B** | **New school tables beside the old ones. Later phases move onto them, then the old tables are removed.** | Clean names and rules. Until Phase 3, attendance still runs on the old screens. |
| C | Delete the university tables and rewrite attendance, gradebook and publishing now. | Cleanest end state, but Phase 1 becomes several times larger and nothing works until all of it is done. |

**Chosen: B** (picked by the project owner on 2026-12-10). Reason: the database is empty, and Phases 2 and 3 rebuild the timetable and the lesson records anyway, so building them on clean tables costs little now and a lot later.

## 5. Data model

All tables: `id uuid` primary key, `organization_id text NOT NULL` referencing `organization(id) ON DELETE CASCADE`, `created_at`, `updated_at`. Names are prefixed `school_`.

```mermaid
flowchart LR
    year["school_years"] --> term["school_terms"]
    year --> section["school_sections"]
    grade["school_grades"] --> section
    year --> curr["school_curriculum<br/>periods per week"]
    grade --> curr
    subject["school_subjects"] --> curr
    curr --> book["school_books"]
    section --> assign["school_teaching_assignments"]
    curr --> assign
    teacher["teachers (existing)"] --> assign
    teacher --> elig["school_teacher_eligibility"]
    subject --> elig
    tmpl["school_bell_templates"] --> period["school_bell_periods"]
    year --> week["school_week_days"]
    tmpl --> week
```

| Table | Columns (besides the common ones) | Rules |
|---|---|---|
| `school_years` | `name`, `starts_on`, `ends_on`, `status` (`draft`, `active`, `closed`) | `ends_on > starts_on`. Name unique per school. Years of one school do not overlap. At most one `active`. |
| `school_terms` | `school_year_id`, `name`, `ordinal`, `starts_on`, `ends_on` | Inside the year's dates. Terms of a year do not overlap. `ordinal` unique per year. |
| `school_grades` | `name`, `level` (small integer used for ordering and ranges; 0 or negative for pre-school classes) | `name` and `level` unique per school. Grades are not tied to a year. |
| `school_sections` | `school_year_id`, `grade_id`, `name` | Unique per (year, grade, name). |
| `school_subjects` | `name`, `code` | `code` and `name` unique per school (case-insensitive). Not tied to a grade. |
| `school_curriculum` | `school_year_id`, `grade_id`, `subject_id`, `periods_per_week` (1–60), `double_periods_per_week` (0 or more), `distribution` (`spread` or `allow_same_day`, default `spread`) | Unique per (year, grade, subject). `2 × double_periods_per_week ≤ periods_per_week`. This row **is** the timetable requirement. |
| `school_books` | `curriculum_id`, `title`, `publisher` (optional), `sort_order` | Any number per curriculum row, including none. Deleted with the row. |
| `school_teacher_eligibility` | `teacher_id` (existing `teachers`), `subject_id`, `min_level`, `max_level` | `min_level ≤ max_level`. One row per (teacher, subject). Reads as "Science, grades 6–8". |
| `school_teaching_assignments` | `section_id`, `curriculum_id`, `teacher_id` | Unique per (section, curriculum). The section's grade and year must equal the curriculum row's. The teacher must be eligible for that subject at that grade level. |
| `school_bell_templates` | `name` (for example "Regular day", "Friday") | Name unique per school. |
| `school_bell_periods` | `template_id`, `ordinal`, `kind` (`lesson` or `break`), `name`, `starts_at`, `ends_at` | `ends_at > starts_at`. Periods of a template do not overlap and are in time order by `ordinal`. A lesson is 20–120 minutes. |
| `school_week_days` | `school_year_id`, `weekday` (1 = Monday … 7 = Sunday), `template_id` (empty = no school) | One row per (year, weekday). |

A double period uses two of the subject's weekly periods. A subject with 6 periods and 1 double is taught as one double and four singles.

**Derived values (computed, never stored)**

- *Weekly lesson slots* of a year: the number of `lesson` periods in the template of each school weekday, added up. Regular week: 5 days × 6 = 30.
- *Allocated periods* of a grade in a year: the sum of `periods_per_week` over its curriculum rows.
- *Grade status*: `incomplete` (allocated < slots), `complete` (equal). Over-allocation cannot be saved.

**Departments.** The new tables have no department. Because existing teacher, people, camera and incident tables still need one, each school gets one automatic department named "School", created the first time school setup is opened if the organization has none. It never appears on the school setup screens.

**Default bell template.** Creating a school year for a school that has no template adds "Regular day" and assigns it to Monday–Friday. It can be edited freely:

| # | Name | From | To |
|---|---|---|---|
| 1 | Period 1 | 08:00 | 08:55 |
| 2 | Period 2 | 08:55 | 09:50 |
| 3 | Period 3 | 09:50 | 10:40 |
| 4 | Period 4 | 10:40 | 11:30 |
| 5 | Break | 11:30 | 12:00 |
| 6 | Period 5 | 12:00 | 13:00 |
| 7 | Period 6 | 13:00 | 14:00 |

## 6. Requirements

| ID | Requirement | Failure behaviour |
|---|---|---|
| FR-SCHOOL-001 | An admin creates and edits school years and their terms. | Overlapping years or terms, a term outside its year, or a second active year: 422 with the conflicting item named. |
| FR-SCHOOL-002 | An admin creates and edits grades, and sections of a grade in a year. | Duplicate name or level: 409. |
| FR-SCHOOL-003 | An admin creates and edits subjects. | Duplicate code or name: 409. |
| FR-SCHOOL-004 | An admin sets, per grade and year, which subjects are taught and how many periods a week each gets, with optional double periods. | Total above the weekly lesson slots: 422, "Grade 7 would need 32 periods; the week has 30." More doubles than fit: 422. |
| FR-SCHOOL-005 | An admin lists any number of books under a curriculum row. Books never change the requirement. | — |
| FR-SCHOOL-006 | An admin records which subjects and grade range each teacher may teach. | Narrowing or removing a range that an assignment depends on: 409 listing the sections affected. |
| FR-SCHOOL-007 | An admin assigns one teacher to each subject of each section. | Teacher not eligible, or section and curriculum from different grades or years: 422 with the reason. |
| FR-SCHOOL-008 | An admin edits bell templates (ordered lesson and break periods with exact times) and chooses the template for each weekday. | Overlapping or out-of-order periods: 422. A change that would leave any grade over-allocated: 422 listing the grades. |
| FR-SCHOOL-009 | The system returns the timetable requirements of a year: one item per section and curriculum row, with periods, doubles, distribution, teacher (or "unassigned") and subject. | — |
| FR-SCHOOL-010 | The setup screen shows, per grade, allocated periods against weekly slots and what is still missing (no sections, unassigned subjects, incomplete allocation). | — |

**Authorization.** Every route needs a signed-in member with role `owner` or `org_admin` in the active school. Other roles get 403. No module entitlement is required: this is core structure. Teachers do not read this data in Phase 1.

**Deleting.** A row that nothing refers to is deleted. A row that is referred to is refused with 409 and a list of what refers to it, with these exceptions, where the children are part of the parent and go with it: a draft school year (its terms, sections, curriculum, books, assignments and week days), a curriculum row (its books), a section (its teaching assignments), a bell template (its periods). A school year can be deleted only while `draft`. A teacher is archived, never deleted, and only when they hold no assignment in a year that is not closed.

**Year status.** `draft` → `active` → `closed`, with no way back. Everything in a draft or active year can be edited. A closed year is a frozen record: nothing in it can be changed, and it never blocks a change elsewhere.

**Audit.** Every create, update and delete writes one `tenant_audit_events` row with the acting user, the action and the row id (INV-AUDIT-001).

## 7. Invariants

| ID | Invariant |
|---|---|
| INV-SCHOOL-001 | The number of timetable requirements for a section equals the number of curriculum rows of its grade and year. Books never add one. |
| INV-SCHOOL-002 | For every grade in a year that is not closed, allocated periods ≤ weekly lesson slots. No sequence of edits (curriculum, bell periods, week days) can break this. |
| INV-SCHOOL-003 | Every teaching assignment has a teacher who is eligible for that subject at that grade level. |
| INV-SCHOOL-004 | Bell periods of a template never overlap; terms of a year never overlap and lie inside the year. |
| INV-SCHOOL-005 | A request can read or change school rows of its own organization only (row-level security plus the route guard). |

Each invariant gets a test that tries to break it.

## 8. Where the code goes

| Part | Location | Notes |
|---|---|---|
| Tables | `backend/migrations/147_school_structure.sql` | Row-level security and grants as in migrations 138–140. Overlap rules as database constraints where PostgreSQL can express them, otherwise in the policy module. |
| Rules | `auth-service/src/school-policy.js` | Pure functions: date and time overlap, slot counting, allocation check, eligibility check, requirement building. No database access. |
| Routes | `auth-service/src/school-router.js`, mounted in `management.js` under `/api/management/school/…` | Same pattern as `incident-router.js`. One read route returns the whole setup of a year; write routes are per resource. |
| API client | `frontend/src/school-api.js` | Its own small fetch wrapper with the session cookie, as in `academic-api.js`. |
| Screens | `frontend/src/pages/SchoolSetupPage.jsx` with components in `frontend/src/components/school/` | Route `/school-setup/*`, roles `org_admin`. One sub-route per area: overview, year and terms, grades and sections, subjects, curriculum of a grade, bell schedule, teachers, assignments. Every list has a search box. |
| Navigation | `Sidebar.jsx`, `LocaleContext.jsx` | One new entry, "School setup", with an Urdu label. |
| Documents | `docs/modules/auth-service.md`, `docs/modules/frontend.md`, `GRAPHIFY.md` (table groups), `docs/SCHOOL_PLAN.md`, `AGENTS.md` and `CLAUDE.md` | In the same commits as the code. |

The solver, the backend gateway and the university tables are not touched in Phase 1.

## 9. Screens

```
School setup                                   Year: 2026–27 (active) ▾
────────────────────────────────────────────────────────────────────────
Overview | Year & terms | Grades & sections | Subjects | Curriculum |
Bell schedule | Teachers | Assignments

Grade      Sections   Subjects   Periods      Teachers assigned   Status
Grade 6    A, B       6          30 of 30     12 of 12            Complete
Grade 8    A          8          28 of 30     6 of 8              2 periods free,
                                                                  2 subjects unassigned
```

```
Curriculum · Grade 8 · 2026–27                 Allocated 28 of 30 periods
────────────────────────────────────────────────────────────────────────
Subject         Periods/week   Doubles   Spread        Books
English         5              0         Across week   Oxford Reading 8; Grammar Workbook 8
Science         4              1         Same day ok   General Science 8
…                                                      [ Add subject ]
```

Status is shown in words as well as colour. All actions work from the keyboard.

## 10. Verification

- `auth-service`: unit tests for `school-policy.js`; route tests on PGlite for every requirement and every invariant, including a cross-organization attempt (INV-SCHOOL-005) and a non-admin attempt (403).
- An acceptance test that performs the plan's condition: Grade 6 with six subjects and Grade 8 with eight, both totalling 30; a second book added to one subject leaves the requirement count unchanged; a 31st period is refused.
- `frontend`: unit tests for any pure helpers; source-contract tests for the route guard, sidebar entry and API paths, in the existing style; build passes.
- Run in the browser against the local stack: set up the two grades by hand and check the overview. This needs an administrator account (see section 12).
- The full existing suites of all modules still pass.

## 11. Left to the builder

- Exact route paths and payload shapes under `/api/management/school/`.
- Which overlap rules become database constraints and which stay in `school-policy.js`, as long as the server enforces all of them.
- Component breakdown and layout details, following the existing design tokens.
- Whether bell periods are saved one by one or as a whole template (a whole-template save makes the overlap check simpler).

## 12. Decisions made by the author

1. One bell schedule for the whole school per weekday (no different times for junior and senior grades).
2. The default period times in section 5. Replace with the school's real times if known.
3. Curriculum is per grade: all sections of a grade study the same subjects for the same number of periods.
4. Teaching assignments are part of Phase 1.
5. An automatic "School" department keeps the existing people and teacher code working. No school screen shows it. The old university screens, which stay in the product until later phases replace them, still list it.
6. Only school admins use these screens in Phase 1; no module entitlement is needed.
7. Over-allocation is refused at save time, not just flagged.
8. A real school is created the existing way: the platform owner account (`npm run bootstrap:super-admin`) creates the school and its first administrator from the platform screen (`POST /organizations`). For local checks, `npm run seed:dev` in `auth-service` creates a test school, a test administrator and eight teachers; the generated sign-in details go to the git-ignored `.local/dev-accounts.txt`.

## 13. Changes after the code review

A reviewer read this document against the code on 2026-12-10. What changed:

- **FR-SCHOOL-011, teachers are added from school setup.** The only existing way to add a teacher needs a paid module and a visible department picker. School setup therefore has its own add, rename and archive for teachers (name and staff number); the automatic department is filled in by the server. Failure: duplicate staff number, 409; archiving a teacher who still holds an assignment in an open year, 409 listing the sections.
- **Archived teachers.** If a teacher is archived from the old screen while assigned, the assignment counts as unassigned in the overview and in the timetable requirements.
- **Closed years and the bell schedule.** Bell templates belong to the school, so editing one also changes how a closed year's week would be counted. Closed years are left out of the allocation check (INV-SCHOOL-002 reworded). Phase 3 stores the period times inside each published timetable, so published history will not move when a template is edited.
- **Deleting** and **year status** are now spelled out in section 6.
- Section 3 and decisions 5 and 8 said things about the existing code that were not true; they are corrected above.
