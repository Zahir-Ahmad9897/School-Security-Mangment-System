"""The search: full weeks that the independent validator accepts (INV-TT-002)."""
import random
import time

import pytest

from school_factory import (BREAK, FRIDAY, MONDAY, P1, P2, P3, P4, P5, P6, TUESDAY, WEEK, acceptance_school,
                            add_section, empty_school, one_section_school, periods_by_section, random_school,
                            shared_school, snap)
from timetable.school import solver as solver_module
from timetable.school.model import Violation
from timetable.school.solver import EngineFault, solve
from timetable.school.validator import validate


def solved(school, **options):
    snapshot = snap(school)
    result = solve(snapshot, **options)
    assert result.status == "solved", result.status
    assert validate(snapshot, result.lessons, complete=True) == []
    return snapshot, result


def test_one_section_gets_a_full_week():
    snapshot, result = solved(one_section_school())
    assert len(result.lessons) == 30
    assert sorted(periods_by_section(result.lessons)["s6a"]) == sorted(
        (weekday, ordinal) for weekday in WEEK for ordinal in (P1, P2, P3, P4, P5, P6))
    assert all(lesson.room_id is None and lesson.length == 1 and not lesson.locked for lesson in result.lessons)
    assert result.elapsed_seconds > 0 and result.first_solution_seconds is not None


def test_same_seed_gives_the_same_week_and_another_seed_another_week():
    weeks = {}
    for seed in (1, 1, 2, 3):
        school = acceptance_school()
        school["options"] = {"seed": seed, "search_seconds": 5}
        _snapshot, result = solved(school, workers=1)
        week = [lesson.model_dump() for lesson in result.lessons]
        if seed in weeks:
            assert weeks[seed] == week
        weeks[seed] = week
    assert len({str(week) for week in weeks.values()}) >= 2


def test_every_generated_week_validates_for_several_seeds_and_schools():
    """Property (INV-TT-002): whatever the school and the seed, a solved week passes the checker."""
    outcomes = []
    for school_number in range(4):
        rng = random.Random(1000 + school_number)
        school = random_school(rng)
        for seed in (0, 7, 91):
            school["options"] = {"seed": seed, "search_seconds": 5}
            snapshot = snap(school)
            result = solve(snapshot)
            outcomes.append(result.status)
            if result.status == "solved":
                assert validate(snapshot, result.lessons, complete=True) == []
                filled = periods_by_section(result.lessons)
                for section in snapshot.sections:
                    assert len(filled[section.id]) == len(set(filled[section.id]))
            else:
                assert result.lessons == []
    assert outcomes.count("solved") >= 9, outcomes


def test_locked_lessons_are_returned_unchanged():
    school = shared_school(2, labs=1)
    school["locked"] = [
        {"requirement_id": "r_s0_maths", "weekday": MONDAY, "ordinal": P4, "length": 1, "room_id": None},
        {"requirement_id": "r_s0_science", "weekday": TUESDAY, "ordinal": P2, "length": 2, "room_id": "lab1"},
        {"requirement_id": "r_s1_english", "weekday": FRIDAY, "ordinal": P6, "length": 1, "room_id": "room1"},
    ]
    snapshot, result = solved(school)
    kept = {(lesson.requirement_id, lesson.weekday, lesson.ordinal, lesson.length, lesson.room_id)
            for lesson in result.lessons if lesson.locked}
    assert kept == {("r_s0_maths", MONDAY, P4, 1, "room0"), ("r_s0_science", TUESDAY, P2, 2, "lab1"),
                    ("r_s1_english", FRIDAY, P6, 1, "room1")}
    assert sum(lesson.locked for lesson in result.lessons) == 3


def test_an_assembly_in_monday_period_1_leaves_29_periods():
    school = acceptance_school()
    school["activities"] = [{"id": "assembly", "name": "Assembly", "weekday": MONDAY, "ordinal": P1,
                             "section_ids": ["s6a", "s8a"], "teacher_ids": [], "room_id": None}]
    for requirement_id in ("r_s6a_english", "r_s8a_english"):
        next(row for row in school["requirements"] if row["id"] == requirement_id)["periods_per_week"] = 4
    _snapshot, result = solved(school)
    filled = periods_by_section(result.lessons)
    for section_id in ("s6a", "s8a"):
        assert len(filled[section_id]) == 29
        assert (MONDAY, P1) not in filled[section_id]


def test_a_duty_blocks_a_teacher_without_a_room():
    school = one_section_school()
    # Every Monday morning the English teacher is on gate duty; no room is involved.
    school["activities"] = [{"id": f"duty{ordinal}", "name": "Gate duty", "weekday": MONDAY, "ordinal": ordinal,
                             "section_ids": [], "teacher_ids": ["t_english_s6a"], "room_id": None}
                            for ordinal in (P1, P2, P3, P4, P5)]
    _snapshot, result = solved(school)
    monday_english = [lesson for lesson in result.lessons
                      if lesson.teacher_id == "t_english_s6a" and lesson.weekday == MONDAY]
    assert [lesson.ordinal for lesson in monday_english] == [P6]


def test_unavailable_periods_and_limits_are_respected():
    school = shared_school(3, labs=1)
    maths = next(item for item in school["teachers"] if item["id"] == "t_maths_1")
    maths["unavailable"] = [{"weekday": weekday, "ordinal": P1} for weekday in WEEK]
    snapshot, result = solved(school)
    assert not [lesson for lesson in result.lessons if lesson.teacher_id == "t_maths_1" and lesson.ordinal == P1]
    per_day = {}
    for lesson in result.lessons:
        per_day[(lesson.teacher_id, lesson.weekday)] = per_day.get((lesson.teacher_id, lesson.weekday), 0) + lesson.length
    assert max(per_day.values()) <= 5


def test_two_sections_never_overlap_in_the_only_science_lab():
    school = shared_school(2, labs=1, sections_per_teacher=1)
    snapshot, result = solved(school)
    doubles = [lesson for lesson in result.lessons if lesson.length == 2]
    assert len(doubles) == 2 and {lesson.room_id for lesson in doubles} == {"lab1"}
    first, second = doubles
    cells = lambda lesson: {(lesson.weekday, lesson.ordinal), (lesson.weekday, lesson.ordinal + 1)}
    assert not cells(first) & cells(second)
    # Single Science periods stay in the home room.
    singles = [lesson for lesson in result.lessons if lesson.subject_id == "science" and lesson.length == 1]
    assert {lesson.room_id for lesson in singles} == {"room0", "room1"}


def test_many_sections_share_two_labs_all_day():
    """Ten doubles a week per section in two labs: the lab is the bottleneck, never double-booked."""
    school = empty_school()
    school["rooms"] = [{"id": "lab1", "name": "Lab 1", "kind": "science_lab"},
                       {"id": "lab2", "name": "Lab 2", "kind": "science_lab"}]
    for number in range(3):
        add_section(school, f"s{number}", f"7-{'ABC'[number]}", 7,
                    {"Science": 20, "English": 5, "Urdu": 5})
    for row in school["requirements"]:
        row["distribution"] = "allow_same_day"
        if row["subject_id"] == "science":
            row.update(double_periods_per_week=10, room_kind="science_lab", room_for="all")
    snapshot, result = solved(school)       # 30 doubles in 2 labs x 15 double slots
    used = {}
    for lesson in result.lessons:
        if lesson.subject_id == "science":
            for offset in range(lesson.length):
                key = (lesson.room_id, lesson.weekday, lesson.ordinal + offset)
                assert key not in used
                used[key] = lesson.section_id
    assert len(used) == 60


def test_a_week_that_cannot_exist_is_reported_as_infeasible():
    school = one_section_school()
    # Science: one double and three singles, spread; five other subjects must each meet every day.
    school["requirements"][3]["double_periods_per_week"] = 1
    result = solve(snap(school))
    assert result.status == "infeasible" and result.lessons == []


def test_stop_request_ends_the_search_without_a_week():
    result = solve(snap(acceptance_school()), should_stop=lambda: True)
    assert result.status == "stopped" and result.lessons == []


def test_stop_request_during_the_search():
    school = shared_school(6, labs=1)
    school["options"] = {"seed": 0, "search_seconds": 60}
    polls = []

    def stop_after_the_first_poll():
        polls.append(time.monotonic())
        return len(polls) > 1

    started = time.monotonic()
    result = solve(snap(school), should_stop=stop_after_the_first_poll, workers=1)
    assert result.status == "stopped" and result.lessons == []
    assert time.monotonic() - started < 30


def test_a_week_the_checker_rejects_is_never_returned(monkeypatch):
    fault = Violation(code="teacher_clash", rule=7, message="Planted for the test.")
    monkeypatch.setattr(solver_module, "validate", lambda _snapshot, _lessons, complete: [fault])
    with pytest.raises(EngineFault) as caught:
        solve(snap(one_section_school()))
    assert caught.value.violations == [fault]


def test_worker_count_is_bounded_by_the_service_setting(monkeypatch):
    monkeypatch.setenv("TIMETABLE_MAX_SOLVER_WORKERS", "3")
    assert solver_module.worker_count(None) == 3
    assert solver_module.worker_count(8) == 3
    assert solver_module.worker_count(1) == 1


@pytest.mark.slow
def test_twelve_sections_solve_inside_thirty_seconds():
    """4 grades x 3 sections, 30 periods each, 21 teachers shared between sections."""
    school = shared_school(12, sections_per_teacher=4, labs=2)
    assert len(school["teachers"]) == 21 and len(school["sections"]) == 12
    school["options"] = {"seed": 0, "search_seconds": 20}
    snapshot = snap(school)
    started = time.monotonic()
    result = solve(snapshot, workers=2)
    elapsed = time.monotonic() - started
    print(f"\n12 sections, 360 periods, 21 teachers, 2 threads: solved in {elapsed:.1f} s "
          f"(first complete week after {result.first_solution_seconds:.1f} s)")
    assert result.status == "solved"
    assert validate(snapshot, result.lessons, complete=True) == []
    assert elapsed < 30
