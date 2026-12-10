"""Run one queued school job: preflight, search, and a diagnosis when no week exists.

The saved result uses ``lessons`` and ``reasons``. It never uses the key
``sessions``, which belongs to the university engine and its saved drafts.
"""
from __future__ import annotations

import logging
import time
from typing import Any, Callable, Optional

from pydantic import ValidationError

from timetable import api as service
from timetable import jobs
from timetable.school.diagnose import diagnose
from timetable.school.model import Reason, Snapshot
from timetable.school.preflight import preflight
from timetable.school.solver import EngineFault, solve

log = logging.getLogger(__name__)

INVALID_MESSAGE = "The school timetable data is not valid. Reload the page and generate again."
FAULT_MESSAGE = "The timetable could not be generated because of a fault in the timetable service. Generate again."
NO_WEEK_MESSAGE = "No timetable satisfies every rule at once."
COMBINED_MESSAGE = ("No single group of rules explains the conflict: the rules clash in combination. "
                    "Relax a teacher limit, free a teacher for more periods, or unlock lessons, then generate again.")


def _timeout_message(seconds: int) -> str:
    return (f"No complete timetable was found in {seconds} seconds. This does not mean the timetable is "
            "impossible. Choose a longer search time and generate again.")


def run_school_job(job_id: str, payload: dict, persist: Optional[Callable[..., Any]] = None) -> None:
    def save(**fields: Any) -> None:
        fields["kind"] = "school"
        if persist is None:
            service._set_job(job_id, **fields)
        else:
            persist(**fields)

    def finish(status: str, solver_status: str, **fields: Any) -> None:
        fields.setdefault("lessons", [])
        fields.setdefault("reasons", [])
        save(status=status, solver_status=solver_status, progress=100, estimated_remaining_seconds=0, **fields)

    stop_requested = service._stop_requested_probe(job_id, persist is not None)
    try:
        try:
            snapshot = Snapshot.model_validate((payload or {}).get("snapshot"))
        except ValidationError:
            finish("failed", "invalid_input", error=INVALID_MESSAGE)
            return
        if stop_requested():
            finish("failed", "stopped", stopped=True, error=jobs.STOPPED_MESSAGE)
            return
        seconds = snapshot.options.search_seconds
        save(status="running", search_started_at=time.time(), search_budget_seconds=seconds)

        reasons = preflight(snapshot)
        if reasons:
            finish("failed", "not_started", reasons=[reason.as_dict() for reason in reasons],
                   error=reasons[0].message)
            return

        result = solve(snapshot, should_stop=stop_requested)
        elapsed = result.elapsed_seconds
        if result.status == "solved":
            finish("completed", "solved", elapsed_seconds=elapsed,
                   lessons=[lesson.model_dump(mode="json") for lesson in result.lessons])
        elif result.status == "stopped":
            finish("failed", "stopped", stopped=True, error=jobs.STOPPED_MESSAGE, elapsed_seconds=elapsed)
        elif result.status == "timed_out":
            message = _timeout_message(seconds)
            finish("completed", "timed_out", timed_out=True, error=message, elapsed_seconds=elapsed,
                   reasons=[Reason(code="timed_out", message=message).as_dict()])
        else:
            found = diagnose(snapshot, should_stop=stop_requested)
            if stop_requested():
                finish("failed", "stopped", stopped=True, error=jobs.STOPPED_MESSAGE, elapsed_seconds=elapsed)
                return
            if not found:
                found = [Reason(code="conflict", family="combined", message=COMBINED_MESSAGE)]
            finish("completed", "infeasible", error=NO_WEEK_MESSAGE, elapsed_seconds=elapsed,
                   reasons=[reason.as_dict() for reason in found])
    except EngineFault as fault:
        # INV-TT-002: a week the checker rejects is never returned. Codes only; no names in the log.
        log.error("School timetable job produced a week that failed its check: %s",
                  sorted({violation.code for violation in fault.violations}))
        finish("failed", "engine_fault", error=FAULT_MESSAGE)
    except Exception:  # noqa: BLE001 - never expose internal detail to the client
        log.exception("School timetable job failed unexpectedly.")
        finish("failed", "engine_fault", error=FAULT_MESSAGE)
