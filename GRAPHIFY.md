# School Management and Security System — graphs

Diagrams of how the parts fit together. GitHub renders them. Each one was drawn from the code, not from older documents; the detail behind every box is in `docs/modules/`.

Update this file in the same change whenever a service, port, cross-service call or table group changes.

## 1. Services and ports

```mermaid
flowchart LR
    browser["Browser"]
    edge["Edge node<br/>camera box (ssms_edge)"]

    subgraph app["One machine or one container"]
        fe["Frontend<br/>React + Vite / nginx<br/>:3100"]
        api["Backend API<br/>FastAPI<br/>:8100"]
        auth["Auth service<br/>Node + Better Auth<br/>:3105 (internal)"]
        tt["Timetable service<br/>FastAPI + OR-Tools<br/>:8120 (internal)"]
    end

    pg[("PostgreSQL<br/>database schoolsms<br/>local :5433")]
    qd[("Qdrant<br/>collection schoolsms_arcface_v1")]
    hf["Hugging Face Hub<br/>model download, first start only"]
    mail["Resend<br/>email, optional"]

    browser --> fe
    fe -- "/api/*" --> api
    edge -- "POST /edge/v1/crops, /edge/v1/heartbeat<br/>device secret" --> api
    api -- "/api/auth, /api/management, /api/public" --> auth
    api -- "GET /api/auth/jwks" --> auth
    api -- "/timetable/*" --> tt
    api --> pg
    api --> qd
    api -.-> hf
    auth --> pg
    auth -. "organization purge only" .-> qd
    auth -.-> mail
    tt --> pg
```

Only ports 3100 and 8100 are meant to be reached from outside. The auth and timetable services listen on 127.0.0.1 and are reached through the backend gateway (`backend/api/routers/platform_gateway.py`). `backend/run_unified.py` starts auth, then timetable, then the API.

## 2. Who owns what

```mermaid
flowchart TB
    subgraph auth["Auth service owns"]
        a1["Accounts, sessions, roles, MFA"]
        a2["JWT and JWKS"]
        a3["Organizations, modules, invoices"]
        a4["Academic setup, attendance, gradebook"]
        a5["Timetable versions and publishing"]
        a6["Applying every SQL migration"]
    end
    subgraph api["Backend API owns"]
        b1["Face detection, alignment, embedding"]
        b2["Liveness check"]
        b3["Enrolment and biometric deletion"]
        b4["Recognition events and logs"]
        b5["Edge ingestion and camera policy"]
        b6["Gateway to auth and timetable"]
    end
    subgraph tt["Timetable service owns"]
        t1["Preflight checks"]
        t2["CP-SAT solving"]
        t3["Validation of a solution"]
        t4["Generation job queue and drafts"]
    end
    subgraph fe["Frontend owns"]
        f1["Screens and navigation"]
        f2["Camera capture in the browser"]
        f3["No authority: roles are checked on the server"]
    end
```

## 3. Signing in and calling a protected route

```mermaid
sequenceDiagram
    participant B as Browser
    participant API as Backend API :8100
    participant AUTH as Auth service :3105
    participant PG as PostgreSQL

    B->>API: POST /api/auth/sign-in/email
    API->>AUTH: same path (proxy)
    AUTH->>PG: check user, create session
    AUTH-->>B: session cookie (prefix schoolsms)
    B->>API: GET /api/auth/token
    API->>AUTH: same path (proxy)
    AUTH-->>B: short-lived JWT, audience schoolsms-api
    B->>API: GET /identities with Bearer JWT
    API->>AUTH: GET /api/auth/jwks (cached one hour)
    API->>PG: read membership and role, set tenant context
    API-->>B: rows of this organization only
```

Management routes (`/api/management/*`) use the session cookie and end at the auth service. Recognition, enrolment, logs and edge routes use the Bearer JWT and end at the backend.

## 4. Recognising a face

```mermaid
flowchart LR
    img["Image bytes<br/>(in memory only)"] --> det["Detect face<br/>SCRFD"]
    det --> al["Align to 112x112"]
    al --> live["Liveness check<br/>MiniFASNetV2"]
    al --> emb["Embed<br/>ArcFace, 512 numbers, normalised"]
    emb --> search["Search Qdrant<br/>filter: this organization"]
    search --> rule{"Similarity above<br/>threshold and margin?"}
    live --> rule
    rule -- yes --> match["Match: identity + similarity"]
    rule -- no --> none["No match / review"]
    match --> log["Recognition event<br/>(no image, no embedding)"]
    none --> log
```

The score is cosine similarity between normalised embeddings. It is not a probability, and the interface must not present it as certainty. Exact function names are in `docs/modules/backend.md`, section 4.

## 5. Generating and publishing a timetable

```mermaid
sequenceDiagram
    participant B as Browser
    participant API as Backend API
    participant TT as Timetable service
    participant PG as PostgreSQL
    participant AUTH as Auth service

    B->>API: POST /api/timetable/generate
    API->>PG: read day settings and rule profile
    API->>TT: POST /timetable/generate (owner header)
    TT->>PG: insert job (queued)
    TT-->>B: job id
    Note over TT: worker leases the job:<br/>preflight, solve, validate
    B->>API: GET /api/timetable/jobs/{id}
    API->>TT: GET /timetable/jobs/{id}
    TT-->>B: status, then rows or diagnostics
    B->>API: PUT /api/timetable/drafts/{source}
    B->>API: POST /api/management/academic/timetable/apply
    API->>AUTH: same path (proxy)
    AUTH->>PG: write timetable_entries and a new version
```

## 6. Camera edge node

```mermaid
flowchart LR
    cam["RTSP or USB camera"] --> cap["Capture"]
    cap --> mot["Motion and night gates"]
    mot --> d["Detect faces<br/>ONNX"]
    d --> tr["Track"]
    tr --> q["Quality gate and best-frame selection"]
    q --> a["Align crop"]
    a --> out["Outbox (SQLite)<br/>survives network loss"]
    out -- "HTTPS, device secret" --> api["Backend API<br/>/edge/v1/crops"]
    api --> fuse["Fusion, liveness vote, decision"]
    fuse --> ev["Edge events<br/>stream to the browser (SSE)"]
```

The edge node sends aligned crops only. Embedding and matching happen on the central backend.

## 7. Module dependencies inside each service

### Backend

```mermaid
flowchart TB
    main["api/main.py"] --> life["core/lifecycle"]
    main --> routers["routers/*"]
    routers --> deps["api/deps"]
    deps --> sec["api/security<br/>JWT + membership"]
    deps --> rl["src/rate_limit"]
    routers --> services["services/*"]
    routers --> gw["routers/platform_gateway"]
    services --> repos["repositories/*"]
    services --> rec["src/recognizer"]
    repos --> db["src/db"]
    sec --> db
    rec --> align["src/align"]
    rec --> liv["src/liveness"]
    rec --> vs["src/vector_store<br/>Qdrant"]
    services --> edge["src/edge/*<br/>fusion, tracks, decision"]
    life --> db
    life --> rec
    life --> workers["workers: enrolment reconciliation,<br/>retention, department purge"]
    gw --> sec
```

### Auth service

```mermaid
flowchart TB
    server["server.js"] --> authjs["auth.js<br/>Better Auth config"]
    server --> mig["migrations.js"]
    server --> mgmt["management.js"]
    server --> signup["public-signup.js"]
    server --> expiry["session-expiry.js"]
    mig --> sql["backend/migrations/*.sql"]
    authjs --> perms["permissions.js"]
    authjs --> mfa["mfa-policy.js"]
    authjs --> lock["sign-in-lockout.js"]
    authjs --> dbjs["db.js"]
    mgmt --> academic["academic-router.js"]
    mgmt --> invoice["invoice-router.js"]
    mgmt --> incident["incident-router.js"]
    mgmt --> policies["policy files<br/>attendance, gradebook, timetable,<br/>camera, announcement, scheduling"]
    mgmt --> modules["modules.js<br/>subscription-limits.js"]
    mgmt --> scope["database-scope.js"]
    academic --> ap["academic-policy.js"]
    dbjs --> scope
```

### Timetable service

```mermaid
flowchart TB
    main["main.py"] --> api["api.py"]
    worker["worker.py"] --> api
    api --> jobs["jobs.py<br/>PostgreSQL queue"]
    api --> pre["preflight.py"]
    api --> home["home_priority.py"]
    api --> stab["stability.py"]
    api --> rules["rules/<br/>catalog and presets"]
    api --> val["validator.py"]
    home --> solver["solver.py<br/>CP-SAT"]
    home --> val
    stab --> home
    solver --> cancel["cancellation.py"]
    verifier["verifier.py"] --> home
    verifier --> val
```

### Frontend

```mermaid
flowchart TB
    main["main.jsx"] --> app["App.jsx<br/>routes"]
    app --> ctx["AuthContext, LocaleContext, Toast"]
    app --> shell["Sidebar, AppHeader, ProtectedRoute"]
    app --> pages["pages/*"]
    pages --> comps["components/*"]
    pages --> apis["api.js, management-api.js,<br/>academic-api.js, edge-api.js"]
    comps --> apis
    ctx --> client["auth-client.js<br/>Better Auth client + token cache"]
    apis --> client
    ctx --> policy["role-access-policy.js"]
    apis --> lib["lib/*<br/>image pipeline, SSE, edge events"]
```

## 8. Database table groups

One PostgreSQL database. Every table with an organization column is protected by row-level security; the tenant is set per transaction.

```mermaid
flowchart TB
    subgraph ba["Better Auth"]
        user --- session
        user --- member
        organization --- member
    end
    subgraph dir["Directory"]
        departments --- people
        departments --- teachers
    end
    subgraph ac["Academic structure"]
        academic_semesters --- academic_sections
        courses --- course_offerings
        course_offerings --- course_enrollments
        rooms
    end
    subgraph sch["School structure (school_ tables)"]
        school_years --- school_terms
        school_years --- school_sections
        school_grades --- school_sections
        school_grades --- school_curriculum
        school_subjects --- school_curriculum
        school_curriculum --- school_books
        school_curriculum --- school_teaching_assignments
        school_sections --- school_teaching_assignments
        school_subjects --- school_teacher_eligibility
        school_bell_templates --- school_bell_periods
        school_years --- school_week_days
        school_bell_templates --- school_week_days
    end
    subgraph tt["Timetable"]
        timetable_generation_jobs --> timetable_drafts
        timetable_drafts --> timetable_versions
        timetable_versions --> timetable_entries
    end
    subgraph att["Attendance"]
        class_sessions --> attendance_records
    end
    subgraph gb["Gradebook"]
        academic_policy_versions --- assessment_scores
        gradebook_submissions
    end
    subgraph bio["Biometrics and security (backend)"]
        biometric["biometric_* tables"]
        recognition_events
        edge["edge_* tables"]
        cameras --- security_incidents
    end
    subgraph plat["Platform"]
        organization_entitlements
        organization_invoices
        tenant_audit_events
    end

    organization --> dir
    organization --> ac
    organization --> sch
    teachers --> school_teacher_eligibility
    teachers --> school_teaching_assignments
    people --> biometric
    people --> course_enrollments
    teachers --> course_offerings
    academic_sections --> timetable_entries
    course_offerings --> timetable_entries
    rooms --> timetable_entries
    timetable_entries --> class_sessions
    people --> attendance_records
    recognition_events --> attendance_records
    organization --> plat
```

Face embeddings are not in PostgreSQL. They live in Qdrant, keyed by a point id and tagged with the organization.

## 9. What the school edition changes

```mermaid
flowchart LR
    subgraph now["Copied from the university product"]
        n1["Semester, department, course offering"]
        n2["Credit hours decide weekly sessions"]
        n3["30-minute time grid"]
        n4["Timetable entries are the lessons"]
    end
    subgraph next["School edition (docs/SCHOOL_PLAN.md)"]
        s1["Academic year, term, grade, section, subject"]
        s2["Periods per week set by the school"]
        s3["Named periods per weekday, with breaks"]
        s4["Weekly timetable + dated lesson occurrences"]
        s5["Cover teachers for absences"]
        s6["Bell schedule and bell controller"]
    end
    n1 --> s1
    n2 --> s2
    n3 --> s3
    n4 --> s4
    s4 --> s5
    s3 --> s6
```
