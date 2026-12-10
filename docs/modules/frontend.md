# Frontend module (`frontend/`)

Checked against the code on 2026-12-10. Counts and line references are from that date.

## 1. Purpose

The frontend is the browser interface for the School Management and Security System.
Staff use it to enrol faces, run live and uploaded-image recognition, review edge-camera events and incidents, take class attendance, enter assessment marks, build timetables, and administer organizations, departments, cameras and invoices.
It is a React 18 single-page app built with Vite 6 and Tailwind CSS 3. It holds no business rules of its own: every permission and every result is decided by the servers.

There is no OBE (outcome-based education) feature in this app. No page, API call or test refers to it.

## 2. Folder map

### Top level of `frontend/`

| Path | What it is |
|---|---|
| `index.html` | Vite entry page. Loads `src/main.jsx`. Title and description still say "SSMS". |
| `package.json` | Scripts `dev`, `test`, `build`, `preview`. Package name `schoolsms-frontend`. |
| `vite.config.js` | Dev server on port 3100 and the `/api` dev proxy (section 4). |
| `tailwind.config.js`, `postcss.config.js` | Tailwind theme mapped to CSS variables (section 5). |
| `Dockerfile` | Builds with Node 22, serves `dist` with nginx 1.29. |
| `nginx.conf`, `api-proxy.conf`, `security-headers.conf` | nginx site, shared proxy settings and security headers for Docker. |
| `.env.example` | Only variable: `VITE_API_URL`. |
| `public/` | `ssms-logo.png` and two self-hosted fonts (Source Sans 3, IBM Plex Mono). |
| `qa/` | A separate "foundations" page for checking design tokens (`build.mjs` builds it to `dist/foundation-qa`). Not part of the app. |
| `tests/` | 52 Node test files (section 5). |
| `src/` | Application source (below). |

### `src/` root files

| File | Purpose |
|---|---|
| `main.jsx` | Mounts `<App />` inside a top-level `ErrorBoundary`; imports `index.css`. |
| `App.jsx` | Providers, app shell (sidebar, header, footer), all routes, page titles. Pages are lazy-loaded except Login and Landing. |
| `auth-client.js` | Better Auth client (`authClient`) with admin, organization, JWT, SSO and two-factor plugins. Also `getApiAccessToken()` / `clearApiAccessToken()`. |
| `api.js` | Client for the recognition API (FastAPI). Exports `API_URL`, enrol, recognise, logs, report, health and identity functions. Sends a Bearer token, no cookies. |
| `management-api.js` | `managementApi`: about 100 calls to `/api/management/*` (cookie session) and `/api/timetable/*` (Bearer token). Also the shared error helpers `apiError`, `networkError`, `fallbackMessage`. |
| `academic-api.js` | `academicApi`: course offerings, attendance policies, assessments, CSV export and "switch active organization", all under `/api/management/academics/*`. |
| `school-api.js` | `schoolApi`: the school setup calls (years, terms, grades, sections, subjects, curriculum, books, bell templates, school week, teachers, eligibility, assignments), all under `/api/management/school/*`. Own small `fetch` wrapper; takes only the error helpers from `management-api.js`. |
| `edge-api.js` | `edgeApi` (edge devices, camera policy, events, review) and `streamEdgeEvents` (SSE). |
| `role-access-policy.js` | `resolveEffectiveRole` (one role from session + memberships) and `roleHomePath`. |
| `schedule-policy.js` | Pure date rules for when a class can be started. |
| `timetable-capacity.js` | Pure checks that requested teaching hours fit the available slots. |
| `csv.js`, `csv.test.js` | CSV cell escaping (blocks spreadsheet formula injection) and its test. |
| `index.css` | Design tokens (light and dark), fonts, base and utility classes, print and reduced-motion rules. |
| `ledger.css` | Styles for the `ledger-*` component classes (buttons, panels, badges). |

### `src/context/`

| File | Purpose |
|---|---|
| `AuthContext.jsx` | `AuthProvider` / `useAuth`. Session, effective role, module entitlements, login, logout, 15-minute inactivity sign-out. |
| `LocaleContext.jsx` | `LocaleProvider` / `useLocale`. English/Urdu switch, sets `lang` and `dir` on `<html>`. |

### `src/pages/` (one file per screen)

| File | Screen |
|---|---|
| `LandingPage.jsx` | Public home page for signed-out visitors. |
| `LoginPage.jsx` | Email/password and SSO sign-in. |
| `SignupPage.jsx` | Public "request access" form. |
| `TwoFactorPage.jsx` | Two-factor code entry, and two-factor setup when used at `/account-security`. |
| `AccountRecoveryPage.jsx` | Forgot password, reset password, resend verification email, accept invitation (one component, four modes). |
| `WelcomePage.jsx` | Signed-in landing page with links for the user's role. |
| `MyTasksPage.jsx` | Per-role task list built from notifications, schedule, logs and identities. |
| `DashboardPage.jsx` | Overview counts from identities and recognition logs. |
| `LivePage.jsx` | Live browser-camera recognition with overlay and liveness status. |
| `RecognizePage.jsx` | Recognition on one uploaded image. |
| `EdgeCamerasPage.jsx` | Edge devices, live event stream and review queue. |
| `IncidentsPage.jsx` | Security incidents: list, create, change status. |
| `LogsPage.jsx` | Recognition activity log with search, paging and CSV export. |
| `ReportsPage.jsx` | Daily recognition report. |
| `EntitiesPage.jsx` | Identity directory: people, biometric samples, deletion requests. |
| `EnrollPage.jsx` | Enrol one student or teacher with a face image. |
| `BulkEnrollPage.jsx` | Enrol many people from named image files, with per-file status. |
| `CourseOfferingSelector.jsx` | Helper component used by `BulkEnrollPage` (not a route). |
| `AttendancePage.jsx` | List of attendance cameras. |
| `TeacherSchedulePage.jsx` | Teacher's classes: start a class, capture attendance by webcam, review, finalise, history. Has its own sub-routes under `/teaching/*`. |
| `AcademicWorkspace.jsx` | Assessments and attendance reports per course offering (takes a `module` prop). |
| `AnnouncementsPage.jsx` | Read and send announcements. |
| `AdministrationPage.jsx` | Hub for organizations, departments, academic setup, cameras, sign-up approvals, corrections, invoices. Content depends on role. |
| `SemesterSchedulingPage.jsx` | Thin wrapper around `AcademicAdministration` for semester setup. |
| `SchoolSetupPage.jsx` | School setup shell: loads one school year's setup, year picker, section links and the nested routes under `/school-setup/*` (section 3). |
| `TimetableProductPage.jsx` | Timetable generator, manual workspace and rule editor. |
| `InvoicePage.jsx` | One invoice, printable. |
| `NotFoundPage.jsx` | 404 page. |
| `GradebookPage.jsx` | Not routed. See section 8. |

### `src/components/`

| File | Purpose |
|---|---|
| `Sidebar.jsx` | Left navigation. Exports `NAV_GROUPS`; filters items by role and module; active-organization switcher; language switch; mobile drawer. |
| `AppHeader.jsx` | Top bar: menus, back button, notifications, light/dark toggle. |
| `AppFooter.jsx`, `PublicSiteChrome.jsx` | Footer for signed-in users; header and footer for public pages. |
| `BrandMark.jsx` | Logo and the `BRAND_NAME` / `BRAND_FULL_NAME` constants. |
| `ProtectedRoute.jsx` | Route guard: session, then role, then module. |
| `ErrorBoundary.jsx` | Catches render errors per page; offers reload when a lazy chunk fails. |
| `ui.jsx` | Toasts (`ToastProvider`), `NetworkBanner`, dialog and other shared primitives. |
| `ledger.jsx` | Shared buttons, panels, badges, fields in the "ledger" style. |
| `StatusBanner.jsx`, `LatestItems.jsx`, `DataGrid.jsx`, `StepWizard.jsx` | Inline feedback, "show more" list, paged table with CSV export, step-by-step wizard. |
| `UploadZone.jsx`, `WebcamCapture.jsx`, `WebcamPreflight.jsx`, `DeviceSettingsModal.jsx` | Image upload and camera selection/capture. |
| `BoundingBoxOverlay.jsx`, `BiometricFeedback.jsx`, `LivenessStatus.jsx` | Face boxes on an image, recovery advice for recognition errors, liveness badge. |
| `AttendanceWebcamPanel.jsx`, `ClassAttendanceHistory.jsx` | Teacher attendance capture loop and past sessions. |
| `AcademicAdministration.jsx`, `TeacherCourseSelector.jsx`, `ResourceSharingPanel.jsx` | Semesters, sections, courses, rooms, teachers; room sharing between departments. |
| `TimetableGenerator.jsx`, `ManualTimetableWorkspace.jsx`, `TimetableRulesPanel.jsx` | Timetable wizard with job polling and Excel import/export; manual data entry draft; rule profile editor. |
| `CameraAdministration.jsx` | Create, enable/disable and archive cameras. |
| `OrganizationDirectory.jsx`, `OrganizationDepartmentDirectory.jsx`, `DepartmentEnrollmentDirectory.jsx`, `ExternalTimetableDirectory.jsx` | Lists for organizations (entitlements, suspend, export, purge), departments, enrolled people, standalone timetable clients. |
| `SignupApprovalQueue.jsx`, `AcademicCorrectionQueue.jsx` | Review queues for sign-up requests and mark/attendance corrections. |
| `InvoiceAdministration.jsx`, `OrganizationBilling.jsx` | Super-admin invoicing; read-only invoices for an organization. |
| `AnnouncementsForm.jsx`, `CredentialPasswordField.jsx` | Send an announcement; initial-password field. |
| `CourseGradebook.jsx`, `AdministrativeGradebook.jsx`, `MarkCorrectionRequestForm.jsx` | Used only by the unrouted `GradebookPage.jsx`. |
| `school/SchoolOverview.jsx`, `school/YearTermsPanel.jsx`, `school/GradesSectionsPanel.jsx`, `school/SubjectsPanel.jsx` | School setup screens: per-grade status, school years and terms (start and close a year), grades and sections, subjects. |
| `school/CurriculumPanel.jsx`, `school/BellSchedulePanel.jsx`, `school/TeacherEligibilityPanel.jsx`, `school/AssignmentsPanel.jsx` | Subjects and weekly periods per grade with books; bell templates and the school week; teachers and what they may teach; one teacher per subject per section. |
| `school/SchoolShared.jsx` | Shared pieces of those screens: `SearchBox`, `FormDialog`, `ConfirmAction`, `useSchoolWrite`, `useSubmit`, and `STACKED_TABLE` (the table class that stacks rows below 640 px). |
| `edge/EdgeDevices.jsx`, `edge/EdgeRegisterDialog.jsx`, `edge/EdgePolicyDialog.jsx` | Edge device list, registration (secret shown once), per-camera thresholds. |
| `edge/EdgeLiveEvents.jsx`, `edge/EdgeReviewQueue.jsx`, `edge/IdentityPicker.jsx`, `edge/EdgeShared.jsx` | Live event table, review queue (confirm/reject/reassign), person picker, shared badges. |

### `src/hooks/` and `src/lib/`

| File | Purpose |
|---|---|
| `hooks/useCamera.js` | `getUserMedia` stream, device list, start/stop, error messages. |
| `hooks/useEdgeEventStream.js` | SSE connection state, reconnect with backoff, REST backfill, batching. |
| `hooks/useStickyState.js` | State kept in `sessionStorage`. |
| `hooks/useUndoRedo.js` | Undo/redo history. Not imported anywhere. |
| `lib/tokenCache.js` | Caches the API JWT until 30 seconds before it expires. |
| `lib/sse.js` | Server-Sent Events parser for `fetch` streams, and reconnect delay. |
| `lib/imagePipeline.js` | Resizes images to 1280 px, re-encodes as JPEG under 2.8 MB before upload. |
| `lib/attendanceCapture.js`, `lib/attendanceReview.js` | Capture-loop timing and stop rules; review labels and the camera-sightings fetch. |
| `lib/edgeEvents.js` | Merge rule for event revisions, policy validation. |
| `lib/timetableRules.js`, `lib/teacherSchedule.js` | Rule-profile draft helpers; schedule search and short list. |
| `lib/bulkEnrollment.js`, `lib/identityDirectory.js`, `lib/studentProgression.js` | Filename parsing for bulk enrolment; merging identities with teachers; expected completion year. |
| `lib/invoiceFormat.js`, `lib/organizationOffboarding.js` | Money formatting in minor units; purge grace period (30 days). |
| `lib/schoolSetup.js` | Pure helpers for the school setup screens: list search, period counts, grade status in words, eligibility labels, eligible teachers, dates and weekday names. |
| `lib/latestItems.js`, `lib/liveCamera.js`, `lib/accountNavigation.js`, `lib/chunk-error.js` | Preview counts; camera filter for the live page; post-login destination; lazy-chunk error detection. |

## 3. Routes (`src/App.jsx`)

Roles: `super_admin`, `org_admin`, `department_admin`, `teacher`, `student`, `log_viewer`, `external_user`.
Modules: `security`, `attendance_beta`, `assessments`, `timetable`.
A guarded route needs a session, one of the listed roles, and (if a module is listed) that module enabled for the organization.

| Path | Page component | Who can see it | Purpose |
|---|---|---|---|
| `/` | `LandingPage` or redirect | Everyone | Signed out: public home. Signed in: redirect to `/welcome`. |
| `/login` | `LoginPage` | Public | Sign in. |
| `/two-factor` | `TwoFactorPage` | Public (mid sign-in) | Enter two-factor code. |
| `/account-security` | `TwoFactorPage` (`setup`) | No route guard; needs a session to work | Set up two-factor. |
| `/forgot-password` | `AccountRecoveryPage` | Public | Request a reset email. |
| `/reset-password` | `AccountRecoveryPage` (`reset`) | Public | Set a new password. |
| `/verify-email` | `AccountRecoveryPage` (`verify`) | Public | Resend verification email. |
| `/accept-invitation` | `AccountRecoveryPage` (`invitation`) | Public | Accept an organization invitation. |
| `/signup` | `SignupPage` | Public | Request access. |
| `/welcome` | `WelcomePage` | All seven roles | Role-based start page. |
| `/tasks` | `MyTasksPage` | org_admin, department_admin, teacher, log_viewer | Things to do. |
| `/dashboard` | `DashboardPage` | org_admin, department_admin | Overview. |
| `/incidents` | `IncidentsPage` | org_admin, department_admin, log_viewer + `security` | Security incidents. |
| `/logs` | `LogsPage` | org_admin, department_admin, log_viewer + `security` | Recognition activity log. |
| `/reports` | `ReportsPage` | org_admin, department_admin, log_viewer + `security` | Recognition report. |
| `/live` | `LivePage` | org_admin, department_admin + `security` | Live camera recognition. |
| `/edge` | `EdgeCamerasPage` | org_admin, department_admin + `security` | Edge cameras and events. |
| `/recognize` | `RecognizePage` | org_admin, department_admin + `security` | Check one image. |
| `/enroll` | `EnrollPage` | org_admin, department_admin | Enrol one person. |
| `/bulk-enroll` | `BulkEnrollPage` | org_admin, department_admin | Enrol many people. |
| `/entities` | `EntitiesPage` | org_admin, department_admin | Identity directory. |
| `/administration` | `AdministrationPage` | super_admin, org_admin, department_admin | Administration hub. |
| `/billing/invoices/:invoiceId` | `InvoicePage` | super_admin, org_admin | View or print an invoice. |
| `/semester-scheduling` | `SemesterSchedulingPage` | org_admin + `attendance_beta` | Semester setup. |
| `/school-setup/*` | `SchoolSetupPage` | org_admin (no module needed) | School setup. Sub-routes: index (overview), `year`, `grades`, `subjects`, `curriculum`, `curriculum/:gradeId`, `bells`, `teachers`, `assignments`. An unknown sub-route goes back to the overview. |
| `/teaching/*` | `TeacherSchedulePage` | teacher + `attendance_beta` | Teaching schedule and attendance. |
| `/gradebook` | `AcademicWorkspace` (`module="assessments"`) | teacher, department_admin, org_admin + `assessments` | Assessment marks. |
| `/attendance-reports` | `AcademicWorkspace` (`module="attendance"`) | teacher, department_admin, org_admin + `attendance_beta` | Attendance reports. |
| `/announcements` | `AnnouncementsPage` | org_admin, department_admin, teacher, student | Announcements. |
| `/attendance` | `AttendancePage` | org_admin, department_admin + `attendance_beta` | Attendance cameras. |
| `/timetable` | `TimetableProductPage` | org_admin, department_admin, external_user + `timetable` | Timetable generator. |
| `*` | `NotFoundPage` | Everyone | Not found. |

The sidebar (`NAV_GROUPS` in `Sidebar.jsx`) repeats these role and module rules to decide which links to show. Its identity and overview links also need at least one module enabled (`anyModule`), which the routes themselves do not check.

These guards only improve the experience. The servers enforce the real permissions.

## 4. How it talks to the servers

### Processes and ports

| Process | Address | Reached by the browser? |
|---|---|---|
| Frontend (Vite dev, or nginx in Docker) | `http://localhost:3100` | Yes |
| Backend API (FastAPI, public gateway) | `http://localhost:8100` | Through the proxy, or directly if `VITE_API_URL` is set |
| Auth service (Better Auth + management routes) | `127.0.0.1:3105` | No. The backend forwards to it. |
| Timetable service | `127.0.0.1:8120` | No. The backend forwards to it. |

### Which prefix goes where

| Browser path | Client file | Auth sent | Dev proxy (Vite) | Ends at |
|---|---|---|---|---|
| `/api/auth/*` | `auth-client.js` (Better Auth) | Session cookie | To 8100, path unchanged | Backend gateway, then auth service |
| `/api/management/*` | `management-api.js`, `academic-api.js`, `school-api.js` | Session cookie (`credentials: 'include'`) | To 8100, path unchanged | Backend gateway, then auth service |
| `/api/public/*` | `SignupPage.jsx` (`POST /api/public/signup`) | None | To 8100, path unchanged | Backend gateway, then auth service |
| `/api/timetable/*` | `management-api.js` (`timetableRequest`) | `Authorization: Bearer <JWT>` | To 8100, `/api` removed | Backend `/timetable/*`, then timetable service |
| `${API_URL}/*` (enrol, recognize, logs, reports, identities, people, attendance, edge, health) | `api.js`, `edge-api.js`, `lib/attendanceReview.js` | `Authorization: Bearer <JWT>`, cookies omitted | To 8100, `/api` removed | Backend recognition API |

### Base URL logic

- `api.js`: `API_URL = import.meta.env.VITE_API_URL || '/api'`. With no variable, calls go to same-origin `/api/...` and the proxy strips `/api`. With `VITE_API_URL=http://localhost:8100` (the value in `.env.example`), these calls go straight to the backend from the browser, so the backend must allow the frontend origin by CORS.
- `auth-client.js`: `baseURL = import.meta.env.VITE_AUTH_URL || window.location.origin`.
- `management-api.js`, `academic-api.js` and `school-api.js` always use the relative paths `/api/management` and `/api/timetable`. They ignore `VITE_API_URL` and always need the proxy.

### Vite dev proxy (`vite.config.js`)

Dev server: port 3100, `host: true`. All rules target `http://127.0.0.1:8100`.

| Rule | Path rewrite |
|---|---|
| `/api/auth`, `/api/management`, `/api/public` | None |
| `/api/timetable` | `/api` removed |
| `/api` (everything else) | `/api` removed |

### nginx in Docker (`nginx.conf`)

- Serves the built app and falls back to `index.html` for client routes.
- Compose publishes it on host port 3100 (container port 80).
- `/api/auth/`, `/api/management/` and `/api/public/` go to `backend:8100` with the path unchanged (cookies passed through for the first two).
- Other `/api/` paths use `api-proxy.conf`: `/api` is removed, upload limit 11 MB, read timeout 60 s.
- Requests with an `X-Recognition-Stream` header are routed by consistent hash so all frames of one live stream reach the same backend replica.
- Rate limits per IP: `/api/recognize` 120/min, `/api/recognize/base64` 60/min, `/api/enroll` and `/api/enroll/base64` 10/min, attendance recognition 240/min. Over the limit returns a JSON 429.
- `/api/edge/events/stream` is unbuffered with a 1 hour read timeout (SSE).
- `/api/edge/v1/` (edge-node ingest) has a 400 KB body limit.
- `security-headers.conf` adds a strict Content-Security-Policy (`connect-src 'self'`), HSTS, and a Permissions-Policy that allows the camera for this origin only.

### Session and JWT

1. `LoginPage` calls `authClient.signIn.email` (or `signIn.sso`). Better Auth sets a session cookie under `/api/auth`.
2. `AuthContext` reads the session with `authClient.useSession()` and then loads `GET /api/management/context` for memberships and module flags.
3. For Bearer calls, `getApiAccessToken()` calls `authClient.token()` (Better Auth JWT plugin) and caches the JWT in memory through `lib/tokenCache.js`. It refreshes 30 seconds before expiry. Concurrent callers share one request.
4. The token is never written to `localStorage` or `sessionStorage`. It is cleared on login, logout, and on a 401 from the event stream.

### Server-Sent Events

Only the Edge cameras page uses SSE.

- `streamEdgeEvents` in `edge-api.js` opens `GET ${API_URL}/edge/events/stream` with `fetch`, because `EventSource` cannot send an `Authorization` header.
- `lib/sse.js` parses the stream. Only events of type `recognition` are used.
- `hooks/useEdgeEventStream.js` reconnects with backoff (1 s doubling to 30 s), backfills the latest 50 events over REST on every connect, batches updates every 200 ms, and stops on a 403 or a second 401.

Timetable generation does not use SSE. `TimetableGenerator.jsx` polls the job every 2 seconds.

## 5. State and conventions

### Auth context and entitlements

`useAuth()` returns:

| Field | Meaning |
|---|---|
| `isAuthenticated` | A session exists and a role was resolved. |
| `isPending` | First session or access check still loading. |
| `user`, `role`, `accessContext` | Better Auth user, effective role, raw response of `/api/management/context`. |
| `entitlements` | `{ security, assessments, attendance_beta, timetable }`, true if any membership has the module enabled. `timetable` is also true for standalone timetable clients. |
| `login`, `logout`, `loginError`, `loggingIn` | Sign-in actions and state. |
| `sessionExpired`, `clearSessionExpired` | Set after the inactivity sign-out. |

Role resolution (`role-access-policy.js`): `super_admin` from the user record; else `external_user` if the standalone timetable is enabled; else the highest membership role in the order owner, org_admin, department_admin, teacher, student, log_viewer. `owner` is shown as `org_admin`.

Other rules:

- No global state library. State is React context plus local component state.
- 15 minutes without pointer, key, touch or scroll activity signs the user out.
- If `/api/management/context` fails, the user is signed out.
- Drafts that must survive a reload use `localStorage` (timetable generator and manual workspace) or `sessionStorage` (`useStickyState`).

### Locale (English / Urdu)

- `LocaleContext.jsx` keeps the choice in `localStorage` under `schoolsms-locale`.
- It sets `<html lang>` and switches `dir` to `rtl` for Urdu.
- `t(message)` uses the English text as the key and returns it unchanged when there is no Urdu entry.
- The Urdu table has 26 entries, all navigation labels. Only `Sidebar.jsx` calls `useLocale()`. Every other screen is English only.

### Design tokens and Tailwind

- Tokens are CSS variables in `src/index.css`: `:root` for light, `[data-theme='dark']` for dark.
- `tailwind.config.js` maps Tailwind colours, spacing, radius, font sizes, shadows and motion durations to those variables. Use the token classes (`bg-surface-card`, `text-on-surface-muted`, `p-md`, `text-body-sm`) instead of raw values.
- `AppHeader.jsx` toggles the theme by setting `data-theme` on `<html>` and saves it in `localStorage`.
- Fonts are self-hosted from `public/fonts`. The CSP does not allow external fonts or scripts.
- Controls aim for a 44 px minimum target. `index.css` has rules for reduced motion, forced colours and print.
- Two component styles exist side by side: Tailwind utility classes with `ui.jsx`, and the `ledger-*` classes from `ledger.css` with `ledger.jsx`.

### Tests (`tests/` and `src/*.test.js`)

- Runner: Node's built-in test runner (`node --test`). There is no jsdom, no React Testing Library and no browser.
- 41 of the 52 files in `tests/` are "source-contract" tests. They read a source file as text with `readFileSync` and assert that a pattern is present or absent (`assert.match(source, /.../)`). They pin behaviour such as "the menu closes on Escape" or "this call uses an idempotency key" without rendering anything.
- The other 10 files, plus `src/csv.test.js`, import pure modules (`lib/*`, `role-access-policy.js`, `schedule-policy.js`, `timetable-capacity.js`) and test real behaviour.
- `tests/school-setup.test.js` does both: it tests `lib/schoolSetup.js` for real and pins the `school-api.js` paths, the `/school-setup/*` routes and the screen rules (search box on every list, confirmation before removal, no university wording) as source contracts.
- Consequence: renaming a variable or rewording a string can fail a source-contract test even when behaviour is unchanged. Update the test in the same change. Put new logic in a pure module so it can be tested for real.

## 6. Run, test, build

Full instructions for the whole project are in `RUNNING.md` at the repository root. Frontend only:

```powershell
cd frontend
npm install
npm run dev        # http://localhost:3100, needs the backend on port 8100
npm test           # node --test src/*.test.js tests/*.test.js
npm run build      # output in dist/
```

- The backend must be running first (`cd backend; ..\.venv\Scripts\python.exe run_unified.py`). It also starts the auth and timetable services.
- Docker: `docker compose up -d --build` from the repository root serves the built app at `http://localhost:3100`.
- Last test run: 2026-12-10, 223 tests passed, 0 failed, about 37 seconds. `npm run build` was not run for this document.

## 7. Old product name and university wording still in the UI

### Old product name ("SSMS", "Smart Security & Management System", "irid")

User-visible:

| File | Count | Where |
|---|---|---|
| `index.html` | 4 | Meta description, page title, logo file name (2). |
| `src/components/BrandMark.jsx` | 3 | `BRAND_NAME`, `BRAND_FULL_NAME`, logo path. Changing these updates most headers. |
| `src/App.jsx` | 1 | Browser tab title suffix and fallback. |
| `src/components/Sidebar.jsx` | 2 | `aria-label="SSMS welcome"`, mobile wordmark. |
| `src/components/PublicSiteChrome.jsx` | 2 | `aria-label="SSMS home"`, footer line. |
| `src/components/AppFooter.jsx` | 1 | Copyright line. |
| `src/pages/LoginPage.jsx` | 1 | "Sign in to SSMS". |
| `src/pages/LandingPage.jsx` | 1 | "SSMS workspace". |
| `src/pages/InvoicePage.jsx` | 1 | Invoice letterhead. |
| `src/components/OrganizationBilling.jsx` | 1 | "Invoices from the SSMS platform". |
| `src/components/InvoiceAdministration.jsx` | 1 | Placeholder text for an invoice line. |
| `src/components/TimetableGenerator.jsx` | 1 | Excel workbook creator field. |
| `src/hooks/useCamera.js` | 1 | "another SSMS tab" in a camera error. |
| `public/ssms-logo.png` | 1 file | Logo and favicon. |

Not visible, but still the old name (browser storage keys): `irid-theme` in `AppHeader.jsx` (2), `irid.timetable-*` in `TimetableGenerator.jsx` (3) and `ManualTimetableWorkspace.jsx` (1). Renaming these discards saved themes and drafts unless they are migrated.

Many tests assert these exact strings, so a rename must update `tests/` as well.

### University wording

Counts are an estimate from a text search for the word used as plain text (labels, messages, option text). Identifiers such as `semesterId` are excluded. About 39 source files are affected.

| Word | Approx. occurrences |
|---|---|
| department(s) | 103 |
| semester(s) | 83 |
| course(s) | 75 |
| faculty | 23 |
| batch(es) | 16 |
| university / universities | 9 lines in 6 files |
| credit hour(s) | 1 visible label (plus `creditHours` fields in 4 files) |

Files with the most occurrences:

| File | Approx. count |
|---|---|
| `src/components/AcademicAdministration.jsx` | 35 |
| `src/components/TimetableGenerator.jsx` | 32 |
| `src/components/ManualTimetableWorkspace.jsx` | 14 |
| `src/pages/BulkEnrollPage.jsx` | 11 |
| `src/components/TeacherCourseSelector.jsx` | 9 |
| `src/pages/TeacherSchedulePage.jsx` | 8 |
| `src/pages/EntitiesPage.jsx` | 8 |
| `src/pages/AdministrationPage.jsx` | 8 |
| `src/pages/AcademicWorkspace.jsx` | 8 |
| `src/components/OrganizationDepartmentDirectory.jsx` | 8 |
| `src/components/DepartmentEnrollmentDirectory.jsx` | 7 |
| `src/pages/TimetableProductPage.jsx` | 5 |

Also university-shaped, beyond wording:

- Route and page names: `/semester-scheduling`, `SemesterSchedulingPage`, page title "Students & faculty".
- Role names: `department_admin`.
- Enrolment payload in `api.js`: `semester_id`, `batch_number`, `enrollment_year`, `intake_term` (default `fall`), `course_offering_ids`.
- `lib/studentProgression.js` assumes a 4-year programme.
- `AcademicAdministration.jsx` caps active semesters at 14.
- `CourseGradebook.jsx` and `MarkCorrectionRequestForm.jsx` hard-code quiz 1–4, assignment 1–4, mid, final, and 16 lab tasks with lab paper and viva.
- `InvoiceAdministration.jsx`, `InvoicePage.jsx` and `OrganizationDirectory.jsx` call the customer "the university". `LoginPage.jsx` gives `name@university.edu.pk` as the example email.
- API paths under `/api/management/academic/*` use `semesters`, `courses`, `sections`, `departments`. Renaming those is a server contract change, not a text change.

## 8. Known limitations and stale pieces

| Item | Detail |
|---|---|
| `GradebookPage.jsx` is unreachable | `App.jsx` lazy-imports it but no route renders it; `/gradebook` renders `AcademicWorkspace`. `CourseGradebook.jsx`, `AdministrativeGradebook.jsx` and `MarkCorrectionRequestForm.jsx` are used only by that page. |
| Dead exports in `api.js` | `login` and `signup` call `/auth/login` and `/auth/signup`, which the Better Auth flow replaced. `fetchAuditLog`, `deleteIdentity`, `requestIdentityDeletion` and `fetchHealth` have no callers in `src/`. |
| `hooks/useUndoRedo.js` unused | No file imports it. |
| `/account-security` has no guard | It is not wrapped in `ProtectedRoute`. A signed-out visitor sees the setup form, which then fails at the server. |
| `.env.example` comment is misleading | It says "uncomment the line below", but the line is already active. Its comment also implies all API calls honour `VITE_API_URL`; management and timetable calls do not. |
| Stale message in `management-api.js` | The 404 fallback for `/academic/semesters/` tells the user to "restart the auth-service or unified backend". That is a developer message shown to end users. |
| Urdu is partial | Only sidebar labels are translated (26 strings). Pages stay in English while the layout flips to right-to-left. |
| Two parallel style systems | Tailwind utilities with `ui.jsx`, and `ledger.css` with `ledger.jsx`. `tailwind.config.js` keeps legacy aliases (`glass-border`, `accent-cyan`, `accent-violet`) that point to the same variables. |
| Very large components | `TimetableGenerator.jsx` (1077 lines), `TeacherSchedulePage.jsx` (922), `AcademicWorkspace.jsx` (548). Several files have very long single lines, which makes diffs hard to read. |
| Tests do not render the UI | Most tests check source text. They do not prove a screen works in a browser. There is no lint script and no end-to-end test. |
| Page titles incomplete | `PAGE_TITLES` in `App.jsx` has no entry for `/account-security`, `/forgot-password`, `/reset-password`, `/verify-email`, `/accept-invitation` or `/billing/...`; these show the product-name fallback. |
| Module key name | The attendance module is still keyed `attendance_beta` in routes, sidebar and entitlements. |
| Old product name and university wording | See section 7. |
