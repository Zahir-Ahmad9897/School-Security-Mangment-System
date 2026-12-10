"""Helpers for the named periods of a school day."""
from __future__ import annotations

from typing import Optional

from timetable.school.model import Day, Period, Snapshot

WEEKDAY_NAMES = {1: "Monday", 2: "Tuesday", 3: "Wednesday", 4: "Thursday", 5: "Friday",
                 6: "Saturday", 7: "Sunday"}


def weekday_name(weekday: int) -> str:
    return WEEKDAY_NAMES.get(weekday, f"Day {weekday}")


def find_day(snapshot: Snapshot, weekday: int) -> Optional[Day]:
    return next((day for day in snapshot.days if day.weekday == weekday), None)


def find_period(day: Optional[Day], ordinal: int) -> Optional[Period]:
    if day is None:
        return None
    return next((period for period in day.periods if period.ordinal == ordinal), None)


def lesson_periods(day: Day) -> list[Period]:
    """The periods of a day in which a lesson can be taught, in order."""
    return [period for period in day.periods if period.kind == "lesson"]


def is_adjacent(day: Day, ordinal: int) -> bool:
    """True when a double period can start at ``ordinal``.

    The next ordinal must exist, be a lesson period, and start at the minute
    this one ends. A break, or a gap in the clock, separates two periods.
    """
    first, second = find_period(day, ordinal), find_period(day, ordinal + 1)
    if first is None or second is None:
        return False
    if first.kind != "lesson" or second.kind != "lesson":
        return False
    return second.start_minute == first.end_minute


def section_week_size(snapshot: Snapshot, section_id: str) -> int:
    """Lesson periods of the week minus the ones the section's activities take."""
    open_periods = {(day.weekday, period.ordinal) for day in snapshot.days for period in lesson_periods(day)}
    taken = {(activity.weekday, activity.ordinal) for activity in snapshot.activities
             if section_id in activity.section_ids}
    return len(open_periods - taken)


def period_name(snapshot: Snapshot, weekday: int, ordinal: int) -> str:
    """Display name such as "Tuesday, Period 3"."""
    period = find_period(find_day(snapshot, weekday), ordinal)
    label = period.name if period is not None else f"period {ordinal}"
    return f"{weekday_name(weekday)}, {label}"
