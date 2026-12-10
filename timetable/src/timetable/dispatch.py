"""Send a queued job to the engine that owns it.

The web process (in-memory and embedded workers) and the dedicated worker
process both run jobs through this one function.
"""
from __future__ import annotations

from typing import Any, Callable, Optional

from timetable import api
from timetable.school import runner


def run_job(job_id: str, payload: Any, persist: Optional[Callable[..., Any]] = None) -> None:
    if isinstance(payload, dict) and payload.get("kind") == "school":
        runner.run_school_job(job_id, payload, persist)
    else:
        api._run_job(job_id, payload, persist)
