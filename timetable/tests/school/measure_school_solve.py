"""Measure one school solve outside the test suite.

    cd timetable
    ..\\.venv\\Scripts\\python.exe tests\\school\\measure_school_solve.py --sections 40 --workers 4 --seconds 30

Prints the size of the school, the time to the first complete week, the total
time and whether the independent validator accepts the result. The figures in
``docs/modules/timetable.md`` section 10 come from this script.
"""
import argparse
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

from school_factory import shared_school, snap  # noqa: E402
from timetable.school.preflight import preflight  # noqa: E402
from timetable.school.solver import solve, worker_count  # noqa: E402
from timetable.school.validator import validate  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--sections", type=int, default=40)
    parser.add_argument("--sections-per-teacher", type=int, default=4)
    parser.add_argument("--labs", type=int, default=4)
    parser.add_argument("--workers", type=int, default=None)
    parser.add_argument("--seconds", type=int, default=30)
    parser.add_argument("--seed", type=int, default=0)
    args = parser.parse_args()

    school = shared_school(args.sections, sections_per_teacher=args.sections_per_teacher, labs=args.labs)
    school["options"] = {"seed": args.seed, "search_seconds": args.seconds}
    snapshot = snap(school)
    periods = sum(requirement.periods_per_week for requirement in snapshot.requirements)
    print(f"sections={len(snapshot.sections)} weekly_periods={periods} teachers={len(snapshot.teachers)} "
          f"rooms={len(snapshot.rooms)} threads={worker_count(args.workers)} search_seconds={args.seconds}")
    reasons = preflight(snapshot)
    if reasons:
        print("preflight:", [reason.message for reason in reasons])
        return 1
    started = time.monotonic()
    result = solve(snapshot, workers=args.workers)
    elapsed = time.monotonic() - started
    print(f"status={result.status} total_seconds={elapsed:.1f} first_week_seconds={result.first_solution_seconds}")
    if result.status == "solved":
        started = time.monotonic()
        violations = validate(snapshot, result.lessons, complete=True)
        print(f"lessons={len(result.lessons)} violations={len(violations)} "
              f"validate_seconds={time.monotonic() - started:.2f}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
