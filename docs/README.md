# Documentation index

Start with the project map (`AGENTS.md` or `CLAUDE.md` at the root; they are identical), then open only what the task needs.

| Document | What it answers |
|---|---|
| [`../AGENTS.md`](../AGENTS.md) / [`../CLAUDE.md`](../CLAUDE.md) | Project map: layout, never-read list, remote state, commands, conventions. |
| [`../GRAPHIFY.md`](../GRAPHIFY.md) | Diagrams: services and ports, request flows, module dependencies, table groups. |
| [`../RUNNING.md`](../RUNNING.md) | Setup, local database, start and test commands. |
| [`SCHOOL_PLAN.md`](SCHOOL_PLAN.md) | Phases 0–6, the 15 school rules, current status, open decisions. |
| [`ORIGIN.md`](ORIGIN.md) | What was copied from SSMS, what was left out, what was renamed. |
| [`KNOWN_ISSUES.md`](KNOWN_ISSUES.md) | Defects and leftovers found while documenting, with file paths. |
| [`specs/`](specs/) | One design and one build plan per phase, written before the code. Phase 1: [`design`](specs/2026-12-10-phase1-school-data-model-design.md), [`plan`](specs/2026-12-10-phase1-school-data-model-plan.md). Phase 2: [`design`](specs/2026-12-10-phase2-timetable-engine-design.md). |
| [`modules/backend.md`](modules/backend.md) | FastAPI service: routes, recognition pipeline, security, configuration. |
| [`modules/auth-service.md`](modules/auth-service.md) | Node service: roles, routes, token contract, migrations, tables. |
| [`modules/frontend.md`](modules/frontend.md) | React app: routes, API layers, state, tests, wording to rename. |
| [`modules/timetable.md`](modules/timetable.md) | Solver: input model, constraints, job queue, gaps for the school rules. |
| [`modules/edge-node.md`](modules/edge-node.md) | Camera edge service, and what the bell controller can reuse. |

## Keeping the documents true

- A change to a route, port, environment variable, table or cross-service call updates the module document in the same commit.
- A change to the layout, run commands or remote resources updates `AGENTS.md` and `CLAUDE.md` together, and `GRAPHIFY.md` if a diagram is affected.
- A phase that starts or finishes updates the Status column in `SCHOOL_PLAN.md`.
- An issue that is fixed is removed from `KNOWN_ISSUES.md` in the fixing commit.
- The module documents were written on 2026-12-10 by reading the code. Where a statement was not checked, the document says so.
