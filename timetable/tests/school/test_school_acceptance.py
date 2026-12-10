"""Phase acceptance: Grade 6 and Grade 8 on the default bell schedule."""
from school_factory import (MONDAY, P1, P4, TUESDAY, acceptance_school, as_lessons, codes, lesson, periods_by_section, snap)
from timetable.school.preflight import preflight
from timetable.school.solver import solve
from timetable.school.validator import validate


def test_both_grades_get_full_thirty_period_weeks():
    snapshot = snap(acceptance_school())
    assert preflight(snapshot) == []
    result = solve(snapshot)
    print(f"\nacceptance school (2 sections, 60 periods): solved in {result.elapsed_seconds:.2f} s")
    assert result.status == "solved"
    assert validate(snapshot, result.lessons, complete=True) == []
    filled = periods_by_section(result.lessons)
    assert len(set(filled["s6a"])) == 30 and len(set(filled["s8a"])) == 30
    per_subject = {}
    for item in result.lessons:
        if item.section_id == "s8a":
            per_subject[item.subject_id] = per_subject.get(item.subject_id, 0) + item.length
    assert sorted(per_subject.values(), reverse=True) == [5, 5, 4, 4, 4, 3, 3, 2]


def test_thirty_two_periods_are_refused_before_any_search():
    school = acceptance_school()
    next(row for row in school["requirements"] if row["id"] == "r_s6a_english")["periods_per_week"] = 7
    reasons = preflight(snap(school))
    assert [reason.code for reason in reasons] == ["over_allocated"]
    assert reasons[0].message == "6-A needs 32 periods; its week has 30."


def test_a_hand_placed_teacher_clash_is_rejected_in_a_draft():
    school = acceptance_school()
    next(row for row in school["requirements"] if row["id"] == "r_s8a_english")["teacher_id"] = "t_english_s6a"
    lessons = [lesson(school, "r_s6a_english", TUESDAY, P1), lesson(school, "r_s8a_english", TUESDAY, P1)]
    assert "teacher_clash" in codes(validate(snap(school), as_lessons(lessons), complete=False))


def test_a_hand_placed_double_across_the_break_is_rejected_in_a_draft():
    school = acceptance_school()
    for row in school["requirements"]:
        if row["id"] == "r_s6a_science":
            row["double_periods_per_week"] = 1
    lessons = [lesson(school, "r_s6a_science", MONDAY, P4, length=2)]
    assert codes(validate(snap(school), as_lessons(lessons), complete=False)) == ["invalid_double"]
    lessons = [lesson(school, "r_s6a_science", MONDAY, 2, length=2)]
    assert validate(snap(school), as_lessons(lessons), complete=False) == []
