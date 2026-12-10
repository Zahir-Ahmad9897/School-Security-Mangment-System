"""Name the rule family that makes a week impossible.

The search is repeated with one family of rules switched off at a time, each
under a short time limit. A family whose removal lets a week exist is reported
as a conflict, with what an administrator can change.
"""
from __future__ import annotations

from typing import Callable, Optional

from timetable.school.model import Reason, Snapshot
from timetable.school.solver import FAMILIES, search

DEFAULT_SECONDS_PER_FAMILY = 5.0

MESSAGES = {
    "teacher_limits": "The week fits when teacher workload limits are ignored. "
                      "Raise a limit or move periods to another teacher.",
    "teacher_availability": "The week fits when teachers' unavailable periods and duties are ignored. "
                            "Free a teacher for more periods or move periods to another teacher.",
    "distribution": "The week fits when a subject may have more lessons on one day. "
                    "Allow the subject on the same day more than once or change its double periods.",
    "rooms": "The week fits when room needs are ignored. "
             "Add a room of the needed kind or reduce the periods that need one.",
    "locks": "The week fits when locked lessons may move. Unlock a lesson and generate again.",
}


def _present(snapshot: Snapshot, family: str) -> bool:
    """Whether the snapshot contains any rule of the family; an absent family cannot be the cause."""
    if family == "teacher_limits":
        return any(teacher.max_periods_per_day is not None or teacher.max_consecutive_periods is not None
                   or teacher.max_periods_per_week is not None for teacher in snapshot.teachers)
    if family == "teacher_availability":
        return (any(teacher.unavailable for teacher in snapshot.teachers)
                or any(activity.teacher_ids and not activity.section_ids for activity in snapshot.activities))
    if family == "distribution":
        return any(requirement.distribution == "spread" for requirement in snapshot.requirements)
    if family == "rooms":
        return (any(requirement.room_kind is not None for requirement in snapshot.requirements)
                or any(section.home_room_id is not None for section in snapshot.sections)
                or any(activity.room_id is not None for activity in snapshot.activities))
    return bool(snapshot.locked)


def diagnose(snapshot: Snapshot, seconds_per_family: float = DEFAULT_SECONDS_PER_FAMILY,
             should_stop: Optional[Callable[[], bool]] = None, workers: Optional[int] = None) -> list[Reason]:
    reasons: list[Reason] = []
    for family in FAMILIES:
        if should_stop is not None and should_stop():
            break
        if not _present(snapshot, family):
            continue
        outcome = search(snapshot, seconds=seconds_per_family, relax=frozenset({family}), optimise=False,
                         should_stop=should_stop, workers=workers)
        if outcome.status == "solved":
            reasons.append(Reason(code="conflict", family=family, message=MESSAGES[family]))
    return reasons
