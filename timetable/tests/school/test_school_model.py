"""The snapshot is parsed strictly: malformed input is refused with a clear message."""
import pytest
from pydantic import ValidationError

from school_factory import (BREAK, MONDAY, P1, P2, P3, P4, P5, P6, TUESDAY, acceptance_school, default_periods,
                            empty_school, requirement, snap, teacher)
from timetable.school import periods
from timetable.school.model import Lesson, Snapshot


def _error(school):
    with pytest.raises(ValidationError) as caught:
        Snapshot.model_validate(school)
    return str(caught.value)


def test_a_well_formed_snapshot_is_accepted_with_default_options():
    school = acceptance_school()
    del school["options"]
    snapshot = Snapshot.model_validate(school)
    assert snapshot.options.seed == 0 and snapshot.options.search_seconds == 30
    assert [day.weekday for day in snapshot.days] == [1, 2, 3, 4, 5]
    assert len(snapshot.requirements) == 14


def test_unknown_period_kind_is_refused():
    school = acceptance_school()
    school["days"][0]["periods"][0]["kind"] = "assembly"
    assert "'lesson' or 'break'" in _error(school)


@pytest.mark.parametrize("value", ["8:00", "24:00", "08:60", "0800", "morning"])
def test_bad_time_format_is_refused(value):
    school = acceptance_school()
    school["days"][0]["periods"][0]["starts_at"] = value
    assert "HH:MM" in _error(school)


def test_a_period_that_ends_before_it_starts_is_refused():
    school = acceptance_school()
    school["days"][0]["periods"][0].update(starts_at="08:55", ends_at="08:00")
    assert "must end after it starts" in _error(school)


def test_periods_that_overlap_in_time_are_refused():
    school = acceptance_school()
    school["days"][0]["periods"][1]["starts_at"] = "08:30"
    assert "starts before" in _error(school)


def test_duplicate_ordinals_in_a_day_are_refused():
    school = acceptance_school()
    school["days"][1]["periods"][2]["ordinal"] = 2
    assert "ordinal 2 more than once" in _error(school)


def test_duplicate_weekdays_are_refused():
    school = acceptance_school()
    school["days"][1]["weekday"] = 1
    assert "weekday 1 more than once" in _error(school)


@pytest.mark.parametrize("collection", ["grades", "sections", "subjects", "teachers", "requirements"])
def test_duplicate_ids_are_refused(collection):
    school = acceptance_school()
    school[collection].append(dict(school[collection][0]))
    assert "more than once" in _error(school)


def test_duplicate_room_and_activity_ids_are_refused():
    school = acceptance_school()
    school["rooms"] = [{"id": "lab", "name": "Lab", "kind": "science_lab"}] * 2
    assert "Room id lab" in _error(school)
    school = acceptance_school()
    school["activities"] = [{"id": "a1", "name": "Assembly", "weekday": 1, "ordinal": 1,
                             "section_ids": ["s6a"], "teacher_ids": [], "room_id": None}] * 2
    assert "Activity id a1" in _error(school)


@pytest.mark.parametrize("seconds", [4, 301, 0, -5])
def test_search_seconds_outside_5_to_300_is_refused(seconds):
    school = acceptance_school()
    school["options"] = {"seed": 1, "search_seconds": seconds}
    assert "search_seconds" in _error(school)


def test_unsupported_version_is_refused():
    school = acceptance_school()
    school["version"] = 2
    assert "version" in _error(school)


def test_unknown_fields_are_refused():
    school = acceptance_school()
    school["teachers"][0]["max_period_per_day"] = 3  # a typo must not silently drop a limit
    assert "max_period_per_day" in _error(school)


def test_references_to_missing_records_are_refused():
    school = acceptance_school()
    school["requirements"][0]["teacher_id"] = "nobody"
    assert "teacher nobody" in _error(school)
    school = acceptance_school()
    school["sections"][0]["grade_id"] = "g99"
    assert "grade g99" in _error(school)
    school = acceptance_school()
    school["sections"][0]["home_room_id"] = "r404"
    assert "room r404" in _error(school)
    school = acceptance_school()
    school["locked"] = [{"requirement_id": "missing", "weekday": 1, "ordinal": 1, "length": 1, "room_id": None}]
    assert "requirement missing" in _error(school)


def test_more_doubles_than_periods_is_refused():
    school = acceptance_school()
    school["requirements"][0].update(periods_per_week=3, double_periods_per_week=2)
    assert "double" in _error(school)


def test_size_limits():
    school = empty_school()
    school["days"] = [{"weekday": 1, "periods": [
        {"ordinal": n, "kind": "lesson", "name": f"Period {n}", "starts_at": f"{7 + n // 2:02d}:{30 * (n % 2):02d}",
         "ends_at": f"{7 + (n + 1) // 2:02d}:{30 * ((n + 1) % 2):02d}"} for n in range(1, 18)]}]
    assert "at most 16" in _error(school)

    school = empty_school()
    school["grades"] = [{"id": "g1", "name": "Grade 1", "level": 1}]
    school["sections"] = [{"id": f"s{n}", "name": f"1-{n}", "grade_id": "g1", "home_room_id": None}
                          for n in range(401)]
    assert "at most 400" in _error(school)

    school = empty_school()
    school["teachers"] = [teacher(f"t{n}", f"Teacher {n}") for n in range(2001)]
    assert "at most 2000" in _error(school)

    school = empty_school()
    school["rooms"] = [{"id": f"r{n}", "name": f"Room {n}", "kind": "classroom"} for n in range(2001)]
    assert "at most 2000" in _error(school)

    school = acceptance_school()
    school["requirements"] = [requirement(f"r{n}", "s6a", "maths", None, 1) for n in range(12001)]
    assert "at most 12000" in _error(school)

    school = empty_school()
    school["days"] = [{"weekday": 1, "periods": default_periods()}] * 8
    assert "at most 7" in _error(school)


def test_a_lesson_length_other_than_one_or_two_is_refused():
    with pytest.raises(ValidationError):
        Lesson.model_validate({"requirement_id": "r", "section_id": "s", "subject_id": "x", "teacher_id": "t",
                               "room_id": None, "weekday": 1, "ordinal": 1, "length": 3, "locked": False})


# ---------------------------------------------------------------------------
# Period helpers
# ---------------------------------------------------------------------------

def test_lesson_periods_of_the_default_day_skip_the_break():
    snapshot = snap(acceptance_school())
    day = snapshot.days[0]
    assert [period.ordinal for period in periods.lesson_periods(day)] == [P1, P2, P3, P4, P5, P6]


def test_adjacency_follows_the_clock_and_stops_at_the_break():
    day = snap(acceptance_school()).days[0]
    assert periods.is_adjacent(day, P1)
    assert periods.is_adjacent(day, P2)          # 2-3 is a legal double
    assert periods.is_adjacent(day, P3)
    assert not periods.is_adjacent(day, P4)      # the next ordinal is the break
    assert not periods.is_adjacent(day, BREAK)   # a break is not a lesson period
    assert periods.is_adjacent(day, P5)
    assert not periods.is_adjacent(day, P6)      # nothing follows the last period
    assert not periods.is_adjacent(day, 99)


def test_adjacency_needs_the_next_period_to_start_when_this_one_ends():
    school = acceptance_school()
    # A day whose break is only a gap in the clock: Period 4 ends 11:30, Period 5 starts 12:00.
    school["days"][0]["periods"] = [period for period in default_periods() if period["kind"] == "lesson"]
    for ordinal, period in enumerate(school["days"][0]["periods"], start=1):
        period["ordinal"] = ordinal
    day = snap(school).days[0]
    assert periods.is_adjacent(day, 3)
    assert not periods.is_adjacent(day, 4)
    assert periods.is_adjacent(day, 5)


def test_section_week_size_subtracts_activity_periods():
    school = acceptance_school()
    snapshot = snap(school)
    assert periods.section_week_size(snapshot, "s6a") == 30
    school["activities"] = [
        {"id": "a1", "name": "Assembly", "weekday": MONDAY, "ordinal": P1, "section_ids": ["s6a", "s8a"],
         "teacher_ids": [], "room_id": None},
        {"id": "a2", "name": "Prayer", "weekday": TUESDAY, "ordinal": P6, "section_ids": ["s6a"],
         "teacher_ids": [], "room_id": None},
        # Not a lesson period and not a school day: neither takes anything from the week.
        {"id": "a3", "name": "Break club", "weekday": MONDAY, "ordinal": BREAK, "section_ids": ["s6a"],
         "teacher_ids": [], "room_id": None},
        {"id": "a4", "name": "Saturday club", "weekday": 6, "ordinal": P1, "section_ids": ["s6a"],
         "teacher_ids": [], "room_id": None},
    ]
    snapshot = snap(school)
    assert periods.section_week_size(snapshot, "s6a") == 28
    assert periods.section_week_size(snapshot, "s8a") == 29


def test_period_display_name():
    snapshot = snap(acceptance_school())
    assert periods.period_name(snapshot, TUESDAY, P3) == "Tuesday, Period 3"
    assert periods.period_name(snapshot, MONDAY, P5) == "Monday, Period 5"
    assert periods.period_name(snapshot, MONDAY, BREAK) == "Monday, Break"
    # A period that does not exist is still named so a message can point at it.
    assert periods.period_name(snapshot, 6, 1) == "Saturday, period 1"
    assert periods.period_name(snapshot, MONDAY, 12) == "Monday, period 12"
