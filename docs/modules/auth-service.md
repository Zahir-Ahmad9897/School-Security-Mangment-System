# auth-service

Written 2026-12-10 from the code in `auth-service/src`. Where the code and older copied notes disagree, this file follows the code.

## 1. Purpose

`auth-service` is a Node.js (Express 4) service built on Better Auth and PostgreSQL. It owns accounts, sessions, roles, two-factor and SSO sign-in, and it issues the short-lived JWT that the Python backend verifies through JWKS.

It also serves the school's management data under `/api/management`: organizations, departments, people, teachers, courses, semesters, rooms, timetable versions, class sessions and attendance, gradebook, announcements, notifications, cameras (configuration only), security incidents, and invoices. It applies every SQL migration for the whole product at start-up.

It does not own:

- Face detection, recognition, liveness or any model inference (backend).
- Face vectors. They live in Qdrant and are written by the backend. The one exception is organization purge, where this service deletes an organization's vectors directly (see section 10).
- Timetable generation (the `timetable` Python service). This service only stores and applies the result.
- Recognition events and edge ingestion (backend).

Browsers do not call this service directly in normal use. The backend proxies `/api/auth/*`, `/api/management/*` and `/api/public/*` to it (`backend/api/routers/platform_gateway.py`).

## 2. File map (`src/`)

| File | What it does |
|---|---|
| `auth.js` | Better Auth configuration: email+password, two-factor, SSO, admin and organization plugins, JWT plugin with the claim payload, session gate, per-account sign-in lockout hooks. |
| `server.js` | Entry point. Checks database roles, runs migrations under an advisory lock, builds the Express app (helmet, CORS, rate limits), mounts routers, health and metrics, starts the session-expiry worker. |
| `db.js` | Two `pg` pools (runtime and control), the scoped `db` wrapper, `assertRuntimeDatabaseRole` (production role and RLS-coverage check), `withTenantTransaction`. |
| `database-scope.js` | `AsyncLocalStorage` request scope. `withDatabaseScope(org)` sets the tenant for every query; `withControlDatabase` routes to the control pool. |
| `migrations.js` | Applies `backend/migrations/*.sql` in name order and records name + SHA-256 checksum in `application_migrations`. |
| `management.js` | The `/api/management` router: authentication middleware, module gate, and most routes (about 85). Mounts the incident, academic, invoice and school routers. |
| `academic-router.js` | Active-organization switch, academic policy versions, course-offering roster, attendance report (JSON/CSV) and assessment scores. |
| `academic-policy.js` | Validates an academic policy; computes attendance summaries and evidence totals; CSV helper. |
| `academic-scheduling-policy.js` | Who may manage scheduling, the limit of 14 active semesters, semester type from level, course customization validation. |
| `attendance-lifecycle.js` | Class-session state changes inside a transaction: advisory locks, close/expire a session, next class number (max 16 per offering), room conflict lookup. |
| `attendance-session-policy.js` | Pure rules for starting a class: weekday, teaching hours, break, time window, camera choice, edge-device reachability, test mode. |
| `gradebook-policy.js` | Fixed lecture and lab component maximums, score validation, teacher edit window versus administrator correction. |
| `announcement-policy.js` | Which role may announce to which audience; 2000-character limit. |
| `camera-policy.js` | Camera purposes and source types, input validation, processing profile per purpose. |
| `camera-secrets.js` | AES-256-GCM encryption of camera credentials (`CAMERA_CREDENTIAL_KEY`). |
| `permissions.js` | Better Auth access-control statements and the role objects passed to the admin and organization plugins. |
| `modules.js` | The four module keys, subscription tiers, limit keys, entitlement and membership helpers. |
| `subscription-limits.js` | Application-side check of `maxUsers` and `maxCourses`; maps the database trigger error to a clear message. |
| `organization-lifecycle.js` | Refuses direct organization deletion; validates a suspension request. |
| `organization-offboarding.js` | Organization export, purge preconditions, tenant-row deletion, orphaned-user deletion, Qdrant vector deletion. |
| `public-signup.js` | `POST /api/public/signup`: creates a banned user plus a pending request for platform review. |
| `invoicing.js` | Pure invoice rules: input validation, totals in integer minor units, payment and void validation, invoice number format. |
| `invoice-router.js` | Invoice routes for the super admin and the read-only organization view. |
| `incident-router.js` | Security incident list, create and status change. |
| `school-policy.js` | Pure school setup rules: name, date and time validation, year and term overlap, bell periods, weekly lesson periods, period allocation per grade, teacher eligibility, the per-grade summary and the timetable requirements. No database access. |
| `school-router.js` | The `/school/*` routes: school years, terms, grades, sections, subjects, curriculum and books, bell schedules, the school week, teachers, eligibility and teaching assignments. One transaction and one audit row per write. |
| `institution-sso.js` | Parses `INSTITUTION_SSO_JSON` (Google or tenant-specific Microsoft OIDC only) and decides whether an SSO user may be linked. |
| `mfa-policy.js` | `requiresAdminMfa`: true for super admin, owner, org admin and department admin when `REQUIRE_ADMIN_MFA=true`. |
| `sign-in-lockout.js` | Per-account sign-in limit: 10 attempts per 15 minutes, cleared on success. |
| `session-expiry.js` | Worker that every 15 seconds closes finished class sessions and purges expired rate-limit rows. |
| `rate-limit-store.js` | PostgreSQL store for `express-rate-limit` (HMAC-hashed keys in `auth_rate_limit_counters`). |
| `safe-router.js` | Express router that forwards rejected async handlers, and the final error handler (maps database error codes to HTTP status). |
| `observability.js` | Request id, one JSON log line per request, in-process Prometheus metrics, `/metrics` handler, crash logging. |
| `health.js` | Readiness handler (`SELECT 1`, 503 when the database is down). |
| `runtime-config.js` | `isProductionRuntime` and the production start-up checks for secrets, HTTPS and origins. |
| `timetable-room-policy.js` | One SQL fragment: a room is eligible for a semester if its department owns it or holds an unrevoked grant. |
| `timetable-workspace-policy.js` | Size and structure limits and completeness checks for the standalone timetable workspace JSON. |
| `email.js` | Sends reset, verification and invitation emails through the Resend HTTP API. |
| `bootstrap-super-admin.js` | One-off script that creates or promotes the single super admin and revokes that user's sessions. |

## 3. Roles, permissions and modules

### Roles

There are two levels. The platform role is on the user (`user.role`); the organization role is on the membership (`member.role`).

| Role | Level | What it may do |
|---|---|---|
| `super_admin` | Platform | Create, suspend, export and purge organizations; set module entitlements and limits; review public sign-ups; manage external timetable clients; create and manage invoices. Has no organization membership in a request and cannot use organization routes. |
| `user` | Platform | Default for everyone else. Access comes from the membership. |
| `owner`, `org_admin` | Organization | Everything inside one organization: departments and their administrators, people, semesters, courses, rooms, timetable, cameras, incidents, announcements to department admins, read own invoices. `owner` is the Better Auth creator role; the code moves a new administrator to `org_admin`. |
| `department_admin` | Organization | The same academic work, limited to departments in `department_admin_assignments`. May not create semesters or delete departments. May configure only attendance or interior cameras in an assigned department. |
| `teacher` | Organization | Own schedule, start and end class sessions, review and finalize attendance, enter gradebook scores, file correction requests. |
| `student` | Organization | Sign in, read announcements and own notifications. No other routes exist for students yet. |
| `log_viewer` | Organization | Read security incidents. |

An account with no membership may still sign in if it has an active row in `external_timetable_subscriptions` (JWT `account_type: external_user`). It may use only the timetable workspace.

### Where it is enforced

- **Session gate** (`auth.js`, `databaseHooks.session.create.before`): a session is created only for a super admin, a member of an active organization with one of the roles above, or an active external timetable subscriber.
- **Router middleware** (`management.js`): every `/api/management` request needs a valid session (401 otherwise). When admin MFA is required and not set up, every path except `/context` returns 403. The request then runs in the tenant scope of the active organization, or in the control scope for a super admin.
- **Route guards** (`management.js` and the three sub-routers): each route checks the role and module explicitly, mostly through `academicActor`, `academicSchedulingActor`, `cameraActor`, `incidentScope` and `member()`. Department admins are checked against their assigned department ids.
- **Database**: row-level security rejects rows outside the tenant scope (section 6).
- **`permissions.js`**: defines Better Auth statements (`department`, `departmentAdmin`, `faculty`, `student`, `biometric`, `securityLog`, `customField`) per role. They govern Better Auth's own organization and admin endpoints. The custom routes do not call them; they use the explicit guards above.

Only one membership is active per request: the one chosen in `user_active_organizations`, otherwise the oldest.

### Modules (entitlements)

`modules.js` defines four keys. Each organization has one row per key in `organization_entitlements` with a status and a start and end time. A module is on when status is `active` and the current time is inside the window.

| Key | Gates |
|---|---|
| `security` | Security incidents; non-attendance cameras; directory routes. |
| `attendance_beta` | Teacher sessions, attendance review, semester activation and scheduling, attendance cameras. |
| `assessments` | Gradebook and assessment routes (any path containing `/gradebook/`, and the offering assessment routes). |
| `timetable` | Timetable workspace, day settings; also grants academic-scheduling access. |

A super admin creating an organization gets all four active. A public sign-up gets all four `suspended` until review. Subscription limits (`maxUsers`, `maxCourses`, `maxCameras` here; the others in the backend) are stored with the entitlement configuration; `maxStorageMb` is reserved and not enforced.

## 4. HTTP API

All management paths below are under `/api/management`. "Org admin" means `owner` or `org_admin`. "Admin" means org admin or department admin (department admins within their departments). "Scheduling admin" means an admin whose organization has `attendance_beta` or `timetable`.

### Service-level

| Method | Path | Access | Purpose |
|---|---|---|---|
| GET | `/health/live` | Open | Process is alive. |
| GET | `/health`, `/health/ready` | Open | Database readiness; 503 when down. |
| GET | `/metrics` | Loopback without proxy header, or `Bearer METRICS_TOKEN` | Prometheus text; 404 otherwise. |

### Better Auth (`/api/auth/*`)

Handled by Better Auth, not by custom code. Only the points fixed in this code are listed.

| Path | Note |
|---|---|
| `POST /api/auth/sign-in/email` | Rate limited per IP (100 per 15 min) and per account (10 per 15 min). |
| `/api/auth/sign-up/email` | Disabled. Accounts are created by administrators or by public sign-up. |
| `/api/auth/token` | JWT plugin: returns the API token for the current session. |
| `/api/auth/jwks` | JWT plugin: public keys. |
| Password reset, email verification | Enabled; mail through `email.js`. Reset revokes all sessions. |
| Two-factor, SSO, admin, organization plugin endpoints | Standard Better Auth endpoints. SSO provider changes through the API are refused; providers come from `INSTITUTION_SSO_JSON`. Only a super admin may create an organization. |

All `/api/auth/*` calls share a limit of 300 per 15 minutes per IP.

### Public sign-up (`/api/public`)

| Method | Path | Access | Purpose |
|---|---|---|---|
| POST | `/signup` | Open, 10 per hour per IP | Create a pending account, either an organization administrator (with a pending organization) or an external timetable user. The user is banned until a super admin approves. |

### Management: platform (super admin)

| Method | Path | Purpose |
|---|---|---|
| GET, POST | `/organizations` | List organizations; create one with its first administrator. |
| PUT | `/organizations/:organizationId/entitlements/:moduleKey` | Turn a module on or off; set tier, limits and dates. |
| POST | `/organizations/:organizationId/suspension` | Suspend (reason and exact name required). |
| POST | `/organizations/:organizationId/export` | Recorded data export. |
| POST | `/organizations/:organizationId/purge` | Permanent deletion after 30 days of suspension and an export. |
| DELETE | `/organizations/:organizationId` | Always refused with 409; points to the suspend, export, purge path. |
| GET | `/signup-requests` | List public sign-up requests. |
| POST | `/signup-requests/:requestId/review` | Approve or reject, with plan and modules. |
| GET | `/external-timetable-clients` | List external timetable accounts. |
| PUT | `/external-timetable-clients/:userId/subscription` | Set status and plan. |

### Management: session and general

| Method | Path | Access | Purpose |
|---|---|---|---|
| GET | `/context` | Any provisioned account | Current user, active membership with module flags, all memberships. |
| PUT | `/active-organization` | Member of the target organization | Switch the active organization. |
| GET | `/notifications` | Any signed-in user | Own notifications (latest 50). |
| PATCH | `/notifications/:notificationId/read` | Owner of the notification | Mark read. |
| GET | `/announcements` | Admin, teacher, student | Announcements addressed to the caller's role. |
| POST | `/announcements` | Admin | Org admin to department admins; department admin to teachers or students of an assigned department. |
| GET, PUT | `/timetable/workspace` | `timetable` module or active external subscription | Load or save the per-account timetable draft (optimistic concurrency, 1.5 MB limit). |

### Management: organization structure and people

| Method | Path | Access | Purpose |
|---|---|---|---|
| POST | `/departments` | Org admin | Create a department with its administrator account. |
| GET | `/organization/departments` | Org admin | List departments and their administrators. |
| DELETE, PATCH `.../restore` | `/organization/departments/:departmentId` | Org admin | Archive or restore a department. |
| POST | `/organization/departments/:departmentId/deletion-request` | Org admin | Ask for permanent deletion (needs a second org admin). |
| GET | `/organization/department-deletion-requests` | Org admin | List deletion requests. |
| POST | `/organization/department-deletion-requests/:requestId/review` | Org admin | Approve or reject. |
| POST | `/organization/departments/:departmentId/administrator` | Org admin | Add a department administrator. |
| DELETE | `/organization/department-admins/:memberId` | Org admin | Remove a department administrator (reason required). |
| GET | `/department-enrollments` | Admin with `security`, `attendance_beta` or `assessments` | Search students or faculty in the directory. |
| PATCH, DELETE, PATCH `.../restore` | `/people/:personId` | Same | Edit, archive or restore a person. |
| POST | `/academic/students` | Same | Give a student a login account. |

### Management: academic setup and timetable

| Method | Path | Access | Purpose |
|---|---|---|---|
| GET | `/academic/catalog` | Scheduling admin | Departments, semesters, sections, courses, teachers, rooms, timetable. |
| POST | `/academic/resources` | Scheduling admin (a new semester: org admin with `attendance_beta`) | Create a room, semester, course or timetable entry (`kind`). |
| POST, PATCH | `/academic/teachers`, `/academic/teachers/:teacherId` | Scheduling admin | Create or update a teacher, course and section assignments, time preference. |
| PUT | `/academic/day-settings` | Org admin with `timetable` | Day start, end and break. |
| PATCH, DELETE | `/academic/semesters/:semesterId` | Org admin with `attendance_beta` | Edit or delete a semester. |
| PATCH | `/academic/semesters/:semesterId/active` | Org admin with `attendance_beta` | Activate or deactivate (limit 14 active). |
| PATCH | `/academic/semesters/:semesterId/active-days` | Scheduling admin | Set teaching days. |
| GET, POST | `/academic/semester-change-requests`, `/academic/semesters/:semesterId/change-request` | Scheduling admin; request by department admin only | List and file semester change requests. |
| POST | `/academic/semester-change-requests/:requestId/review` | Org admin | Decide a change request. |
| POST | `/academic/sections` | Scheduling admin | Create a section. |
| PATCH, DELETE | `/academic/rooms/:roomId` | Scheduling admin | Edit or delete a room. |
| PATCH, DELETE | `/academic/courses/:courseId` | Scheduling admin | Department course customization; delete. |
| PATCH | `/academic/courses/:courseId/activation` | Scheduling admin | Activate a course for a semester. |
| GET, POST | `/academic/resource-sharing`, `.../requests`, `.../requests/:requestId/review` | Scheduling admin; request and review by department admin only | Borrow rooms across departments. |
| POST | `/academic/timetable/apply` | Scheduling admin | Apply a generated timetable atomically and record a version. |
| GET | `/academic/timetable/versions` | Scheduling admin | List timetable versions. |
| POST | `/academic/timetable/versions/:versionId/restore` | Scheduling admin | Restore an earlier version. |

### Management: attendance and gradebook

| Method | Path | Access | Purpose |
|---|---|---|---|
| GET | `/teacher/schedule` | Teacher, `attendance_beta` | Own timetable and sessions. |
| POST | `/teacher/sessions/start` | Teacher, `attendance_beta` | Start a class session. |
| POST | `/teacher/sessions/:sessionId/end`, `.../finalize`, `.../reject` | Teacher, `attendance_beta` | End, finalize or reject a session. |
| GET, PUT, DELETE | `/teacher/sessions/:sessionId/attendance` | Teacher, `attendance_beta` | Read, review or delete the session's attendance. |
| PUT | `/academic/sessions/:sessionId/attendance` | Admin, `attendance_beta` | Administrator correction of attendance. |
| POST | `/teacher/correction-requests` | Teacher, module of the request kind | Ask for an attendance or mark correction. |
| GET, POST | `/academic/correction-requests`, `.../:requestId/review` | Admin | List and decide correction requests. |
| GET, PUT, POST `.../submit` | `/teacher/gradebook/:offeringId`, `.../scores` | Teacher, `assessments` | Read, save and submit scores. |
| GET, PUT | `/academic/gradebook/:offeringId`, `.../scores` | Admin, `assessments` | Read; correct after the edit window (reason required). |
| GET | `/academics/offerings` | Admin or teacher, `attendance_beta` or `assessments` | Course offerings in scope. |
| GET, POST | `/academics/policies` | Read: admin or teacher. Publish: admin with an academic module | Academic policy versions. |
| PUT | `/academics/offerings/:id/policy` | Admin | Assign a policy to an offering. |
| POST | `/academics/offerings/:id/students` | Admin | Enroll students in an offering. |
| GET | `/academics/offerings/:id/attendance` | Admin or teacher, `attendance_beta` | Attendance report; `?format=csv` for CSV. |
| GET, PUT, POST `.../submit` | `/academics/offerings/:id/assessments` | Admin or teacher, `assessments` | Policy-based assessment scores. |

### Management: cameras, incidents, invoices

| Method | Path | Access | Purpose |
|---|---|---|---|
| GET, POST | `/cameras` | Admin with `security` or `attendance_beta` | List; create (purpose decides which module is needed). |
| PUT, DELETE | `/cameras/:cameraId/state`, `/cameras/:cameraId` | Same | Enable or disable; delete. |
| GET | `/incidents` | Admin or `log_viewer`, `security` | Paged incident list. |
| POST, PATCH | `/incidents`, `/incidents/:incidentId/status` | Admin, `security` | Create; change status. |
| GET, POST | `/invoices` | Super admin | List (filter by status or organization); create a draft. |
| PUT | `/invoices/:invoiceId` | Super admin | Edit a draft. |
| POST | `/invoices/:invoiceId/issue`, `.../payment`, `.../void` | Super admin | Issue (assigns the next number), record payment, void. |
| GET | `/organization/invoices` | Org admin | Own non-draft invoices and overdue count. |
| GET | `/invoices/:invoiceId` | Super admin, or org admin for own non-draft invoice | One invoice; events for the super admin only. |

### Management: school setup

Routes of `school-router.js`, all under `/school`. Access: org admin of the school only (no module check; the super admin is refused). The full contract, with every request and response field, is in `docs/specs/2026-12-10-phase1-school-data-model-plan.md`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/school/setup?yearId=` | Everything the setup screens need for one school year: years, terms, grades, sections, subjects, curriculum with books, bell schedules, the week, teachers, assignments and a per-grade summary. Without `yearId`: the active year, else the latest. The first call also creates the school's automatic `departments` row (code `SCHOOL`) if the organization has none. |
| GET | `/school/requirements?yearId=` | The timetable requirements of a year: one item per section and subject of its grade, with periods per week and the teacher. Books never add an item. |
| POST, PATCH, DELETE | `/school/years`, `/school/years/:yearId` | School years. Status moves only `draft` to `active` to `closed`; one active year; only a draft year can be deleted (with everything inside it). A first year gets the "Regular day" bell schedule on Monday to Friday; later years copy the week of the year before. |
| POST, PATCH, DELETE | `/school/years/:yearId/terms`, `/school/terms/:termId` | Terms inside a year, numbered by start date. |
| POST, PATCH, DELETE | `/school/grades`, `/school/grades/:gradeId` | Grades with a numeric level. |
| POST, PATCH, DELETE | `/school/sections`, `/school/sections/:sectionId` | Sections of a grade in a year. Deleting a section removes its teaching assignments. |
| POST, PATCH, DELETE | `/school/subjects`, `/school/subjects/:subjectId` | Subjects (name and code). |
| POST, PATCH, DELETE | `/school/curriculum`, `/school/curriculum/:rowId` | The subjects of a grade in a year with periods per week, double periods and distribution. |
| POST, PATCH, DELETE | `/school/curriculum/:rowId/books`, `/school/books/:bookId` | Books of a curriculum row. |
| POST, PUT, DELETE | `/school/bell-templates`, `/school/bell-templates/:templateId` | Bell schedules: the lesson and break periods of one kind of day. PUT replaces all periods. |
| PUT | `/school/years/:yearId/week` | Which bell schedule each weekday uses (none = no school). |
| POST, PATCH, DELETE | `/school/teachers`, `/school/teachers/:teacherId` | Teachers (name and staff number), stored in `people` and `teachers` under the automatic unit. DELETE archives; no row is deleted. |
| PUT | `/school/teachers/:teacherId/eligibility` | The subjects and grade range a teacher may teach. Replaces the list. |
| PUT | `/school/assignments` | Sets or (with `teacherId: null`) removes the teacher of one subject in one section. |

Rules enforced on every write (the checks are in `school-policy.js`):

- A grade can never need more periods than the week has (INV-SCHOOL-002). This is checked when a curriculum row is added or raised, when a bell schedule loses a lesson, and when the week changes. Years that are closed are not checked and never written.
- A teacher is assigned only where their subject and grade range allows it (INV-SCHOOL-003). Narrowing the range, or moving a grade's level out of it, is refused while an assignment in a year that is not closed depends on it.
- Anything inside a closed year is refused with `year_closed`.
- A row that something refers to is not deleted; the answer names what refers to it.
- An id of another school is answered exactly like an id that does not exist (INV-SCHOOL-005).
- An assignment whose teacher is archived counts as unassigned and is left out of the lists.
- Every successful write adds one `tenant_audit_events` row (`CREATE_SCHOOL_SUBJECT`, `UPDATE_SCHOOL_WEEK`, `ARCHIVE_SCHOOL_TEACHER` and so on) with the acting user; `department_id` is left empty.

School routes answer errors as `{ "error": { "message": "...", "code": "...", "details"?: {...} } }`. Codes: `invalid` (400), `forbidden` (403), `not_found` (404), `duplicate`, `in_use`, `year_closed` (409), `overlap`, `over_allocated`, `not_eligible`, `mismatch`, `rule` (422). `in_use` carries `details.referredBy: [{ type, id, label }]`; `over_allocated` carries `details.years: [{ yearId, yearName, weeklyLessonSlots, grades: [{ gradeId, gradeName, allocated }] }]`. An unexpected failure is `500` with code `server_error`.

All other routes use `{ "error": { "message": "..." } }`. JSON bodies are limited to 2 MB. Management routes are limited to 300 requests per minute per IP.

## 5. JWT contract with the backend

Defined in `auth.js` (Better Auth `jwt` plugin) and verified in `backend/api/security.py`.

| Item | Value |
|---|---|
| Issuer (`iss`) | `BETTER_AUTH_URL`. In Docker Compose this is `http://localhost:3100`; the backend expects the same in `AUTH_ISSUER`. |
| Audience (`aud`) | `AUTH_AUDIENCE`, default `schoolsms-api`. |
| Expiry | 15 minutes. |
| JWKS URL | `<auth-service>/api/auth/jwks`. The backend reads `AUTH_JWKS_URL` (Compose: `http://127.0.0.1:3105/api/auth/jwks`). |
| Algorithm | Not set in this code; Better Auth's default key type is used. The backend accepts `EdDSA` and `ES256`. |
| Token endpoint | `/api/auth/token` (needs a valid session cookie). |

Claims set by `definePayload`:

| Claim | Content |
|---|---|
| `sub` | User id. |
| `email`, `name` | From the user. |
| `role` | Platform role: `super_admin` or `user`. |
| `organization_id` | Active organization (selected one first, otherwise the oldest membership); `null` if none. |
| `organization_role` | Membership role in that organization. |
| `department_ids` | Departments assigned to a department admin; otherwise empty. |
| `modules` | Active module keys. `["timetable"]` for an active external timetable user. |
| `account_type` | `organization` or `external_user`. |

Token issuance fails with 403 when admin MFA is required and the user has not enabled two-factor. The backend re-reads the membership role and modules from the database after verifying the token, so a claim alone does not grant access.

The session itself lasts 8 hours and is refreshed after 15 minutes of age. The cookie prefix is `schoolsms`.

## 6. Database

### Migrations

- SQL files live in `backend/migrations`, not in this service. `migrations.js` finds them at `../../backend/migrations`, or at `APP_MIGRATIONS_DIR`.
- They run only when `RUN_MIGRATIONS=true`. `server.js` takes a PostgreSQL advisory lock, runs Better Auth's own migrations first (user, session, account, organization, member and plugin tables), then the application files.
- Files matching `^\d+.*\.sql` run in name order, each in its own transaction.
- The ledger is `application_migrations(name, checksum, applied_at)`. The checksum is SHA-256 of the file with LF line endings.
- An applied file whose content changed stops start-up with `Applied migration changed: <name>`. Differences in line endings or trailing blank lines are tolerated. Two files (`100_…`, `101_…`) have one known alternative checksum each.
- Tracking is by file name, so the repeated numeric prefixes (`021`, `111`–`114`) and the gaps in numbering are harmless.

### Control and runtime roles

| Pool | Variable | Used for |
|---|---|---|
| Runtime | `DATABASE_URL` | Normal requests. In production it must be a non-owner, non-superuser, `NOBYPASSRLS` role without `CREATE` on the schema. |
| Control | `CONTROL_DATABASE_URL` | Better Auth, migrations, the expiry worker, super-admin requests, public sign-up. Must be able to bypass RLS. Falls back to the runtime pool outside production. |

In production `assertRuntimeDatabaseRole` refuses to start when the control URL is missing, when either role has the wrong privileges, or when any table with an organization column lacks forced row-level security and the `iridai_scope_guard` policy.

### Row-level security and tenant context

- Migrations `026` and `134` add the tenant functions and a fail-closed policy on every tenant-keyed table, including Better Auth's organization tables.
- The policy compares the row's organization with the transaction-local setting `iridai.tenant_id`.
- `management.js` wraps each organization request in `withDatabaseScope(activeOrganizationId)`. The scoped `db` then sets `iridai.tenant_id` at the start of every transaction, wrapping single queries in their own transaction.
- A PostgreSQL permission error (`42501`) becomes HTTP 403.
- A connection released with an open transaction is destroyed, so tenant state cannot leak to the next request.

The `iridai` names are kept on purpose (see `docs/ORIGIN.md`).

### Main table groups

| Group | Tables |
|---|---|
| Better Auth | `user`, `session`, `account`, `verification`, `organization`, `member`, `invitation`, plus JWKS, two-factor and SSO tables created by Better Auth. |
| Tenancy and subscription | `organization_entitlements`, `organization_settings`, `module_catalog`, `user_active_organizations`, `platform_subscription_audit`, `platform_organization_lifecycle_audit`, `organization_retention_policies`, `public_signup_requests`, `external_timetable_subscriptions`, `external_timetable_workspaces`. |
| Directory | `departments`, `department_admin_assignments`, `department_deletion_requests`, `people`, `teachers`, `custom_field_definitions`. |
| Academic structure | `academic_semesters`, `academic_sections`, `courses`, `department_course_customizations`, `course_offerings`, `course_offering_teachers`, `course_enrollments`, `course_section_assignments`, `teacher_course_assignments`, `teacher_course_qualifications`, `rooms`, `room_department_grants`, `scheduling_resource_requests`, `semester_change_requests`. |
| School structure (migration 147) | `school_years`, `school_terms`, `school_grades`, `school_sections`, `school_subjects`, `school_curriculum`, `school_books`, `school_teacher_eligibility`, `school_teaching_assignments`, `school_bell_templates`, `school_bell_periods`, `school_week_days`. Every table carries `organization_id` and both tenant policies. Teachers are the existing `teachers` and `people` rows. |
| Timetable | `timetable_entries`, `timetable_versions`, `timetable_drafts`, `timetable_publications`, `timetable_generation_jobs`. |
| Attendance | `class_sessions`, `attendance_records`, `academic_correction_requests`. |
| Gradebook | `academic_policy_versions`, `academic_component_scores`, `assessment_scores`, `lab_scores`, `gradebook_submissions`. |
| Communication | `announcements`, `user_notifications`. |
| Security and cameras | `cameras`, `security_incidents`, `security_incident_events`. |
| Billing | `organization_invoices`, `organization_invoice_events`, `platform_invoice_counters`. |
| Audit and limits | `tenant_audit_events`, `audit_logs`, `auth_rate_limit_counters`. |
| Owned by the backend (same migrations folder) | `biometric_*`, `recognition_events`, `edge_*`, `temporary_visitor*`, `identity_deletion_requests`, `system_logs`. |

## 7. Configuration

Environment variables read by the code. `auth-service/.env.example` lists them with safe placeholders.

| Name | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | Required | Runtime PostgreSQL connection. |
| `CONTROL_DATABASE_URL` | Runtime pool | Control connection; required in production. |
| `DB_POOL_SIZE` | `10` | Runtime pool size. The control pool is fixed at 3. |
| `BETTER_AUTH_SECRET` | Required | Better Auth secret; also keys rate-limit hashes and the development camera key. At least 32 characters in production. |
| `BETTER_AUTH_URL` | Required | Public base URL and JWT issuer. HTTPS in production. |
| `TRUSTED_ORIGINS` | `http://localhost:3100,http://localhost:5174` | CORS and Better Auth trusted origins. HTTPS, non-local only in production. |
| `AUTH_AUDIENCE` | `schoolsms-api` | JWT audience. |
| `PORT` | `3105` | Listen port. |
| `RUN_MIGRATIONS` | Off | `true` applies migrations at start-up. |
| `APP_MIGRATIONS_DIR` | `../../backend/migrations` | Migration folder. |
| `NODE_ENV`, `ENVIRONMENT` | None | Either set to `production` turns on the production checks. |
| `REQUIRE_EMAIL_VERIFICATION` | `false` | Require a verified email; needs the email sender. |
| `REQUIRE_ADMIN_MFA` | `false` | Require two-factor for administrators. |
| `RESEND_API_KEY`, `EMAIL_FROM` | Empty | Account email sender. Without both, email is off. |
| `INSTITUTION_SSO_JSON` | `[]` | Reviewed SSO providers. |
| `CAMERA_CREDENTIAL_KEY` | Derived from the auth secret in development | Base64 32-byte key; required in production. |
| `ATTENDANCE_TEST_MODE` | Off | `true` relaxes weekday and hours checks. Ignored in production. |
| `QDRANT_URL` | None | Needed only for organization purge. |
| `QDRANT_COLLECTION` | `schoolsms_arcface_v1` | Collection to delete vectors from. |
| `QDRANT_API_KEY` | Empty | Qdrant key, if any. |
| `METRICS_TOKEN` | Empty | Lets a remote scraper read `/metrics`. |
| `SUPER_ADMIN_EMAIL`, `SUPER_ADMIN_PASSWORD`, `SUPER_ADMIN_NAME` | Name: `Platform Owner` | Read only by `bootstrap-super-admin.js`. |

## 8. Run and test

Full commands are in `RUNNING.md` at the repository root.

- **Normal start**: `cd backend; ..\.venv\Scripts\python.exe run_unified.py`. This starts the auth service on `127.0.0.1:3105` (and applies migrations), the timetable service on 8120 and the API on 8100. The frontend runs on 3100.
- **Alone**: `cd auth-service; npm start` (or `npm run dev` for watch mode). Needs `DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`.
- **First administrator**: `cd auth-service; npm run bootstrap:super-admin`.
- **Docker**: Compose has no separate auth container. The `backend` image (`backend/Dockerfile.unified`) runs it. `auth-service/Dockerfile` is not used by Compose.
- **Tests**: `cd auth-service; npm test`. Uses Node's test runner, two files at a time. Database tests use PGlite (in-process PostgreSQL) and apply every file in `backend/migrations`, so no database is needed. About 4 minutes.
- **One file**: `node --test tests/attendance-session-policy.test.js`.
- **Syntax check**: `node --check src/server.js; node --check src/auth.js`.

## 9. University-era concepts still in the data model

Phase 1 of `docs/SCHOOL_PLAN.md` adds the school model (school year, term, grade, section, subject, period allocation) next to these: the `school_*` tables and the `/school/*` routes. The concepts below are not removed yet and are still live code. The school routes use only two of the older tables, `people` and `teachers`, and one automatic `departments` row per organization (code `SCHOOL`), which exists only because `teachers.department_id` is required.

| Concept | Where it lives |
|---|---|
| Semester | Table `academic_semesters` (`academic_level`, `semester_type` fall/spring); `semester_change_requests`; `academic-scheduling-policy.js` (`MAX_ACTIVE_SEMESTERS`, `semesterTypeForLevel`); the `/academic/semesters/*` routes; workspace `semesters` collection in `timetable-workspace-policy.js`. |
| Department | Tables `departments`, `department_admin_assignments`, `department_deletion_requests`, `room_department_grants`, `department_course_customizations`; the `department_admin` role; the `department_ids` JWT claim; department scoping in every guard. |
| Course offering | Tables `course_offerings`, `course_offering_teachers`, `course_enrollments`; `academic-router.js` (`/academics/offerings/*`); class numbering per offering in `attendance-lifecycle.js`. |
| Credit hours | `validateCourseCustomization` in `academic-scheduling-policy.js` derives session length and sessions per week from credit hours; course columns and course routes in `management.js`. |
| Lecture and lab grading | `gradebook-policy.js`: fixed components (four quizzes, four assignments, mid, final; sixteen lab tasks, lab paper, viva). |
| 75% attendance rule | `DEFAULT_ATTENDANCE_RULES` in `academic-router.js`. |
| Faculty | `people.person_type = 'faculty'`; the `faculty` permission statement. |
| Multi-university tenancy and billing | Organizations, entitlements, public sign-up, external timetable clients, invoices. |

## 10. Known limitations and stale pieces

- **Old product names in behaviour, not only comments.** Email subjects say "SSMS" (`email.js`). Invoice numbers are `SSMS-YYYY-NNNN` (`invoicing.js`). The export format is `ssms-organization-export`. Metrics are named `ssms_*`. The email `User-Agent` is `ssms-auth`. `.env.example` has `EMAIL_FROM=irid.ai <…>`.
- **Internal `iridai` names** (tenant setting, policy name, advisory lock keys, the `iridai-dev-only` password check) are kept deliberately; see `docs/ORIGIN.md`.
- **`runtime-config.js` still has a check for the SSMS development password** (`iridai-dev-only`). This project's Compose default (`schoolsms-dev-only`) is caught by the general `dev-only@` pattern instead, so the SSMS-specific check is a leftover.
- **`TIMETABLE_SERVICE_URL`** is in `.env.example` but no code in `src/` reads it.
- **`.env.example` points to `docs/operations/account-access.md`**, which does not exist in this repository.
- **`.env.example` sets `ATTENDANCE_TEST_MODE=true`**, and Compose defaults it to `true`. Weekday and teaching-hour rules are relaxed until it is removed (never in production).
- **Semester message mismatch.** Creating a semester rejects levels outside 1–14, but the error text says "between 1 and 8".
- **Students have almost no routes.** A student can sign in and read announcements and notifications only.
- **Two gradebook paths exist**: the fixed-component routes (`/teacher/gradebook`, `/academic/gradebook`) and the policy-based routes (`/academics/offerings/:id/assessments`).
- **This service reaches into Qdrant** during purge, although vectors belong to the backend. Purge fails with 503 if `QDRANT_URL` is not set.
- **`management.js` is about 2,570 lines** and holds most routes, SQL and guards in one file. Some sections are written in a compressed style that is hard to review.
- **Metrics are in memory** and per process; they reset on restart.
- **Start-up migrations.** Every instance may run migrations when `RUN_MIGRATIONS=true`; the advisory lock makes this safe but it is still schema change at start-up.
- **`auth-service/Dockerfile`** exists but Compose does not use it.
- **`npm run auth:migrate`** calls `npx auth@latest`, which fetches an unpinned tool from the network. Normal start-up does not need it.
