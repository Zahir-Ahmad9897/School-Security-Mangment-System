"""One test per rule code of the engine contract (section 6.3).

Each test starts from lessons that pass and shows that one specific breach is
reported with its code and rule number.
"""
import re
from pathlib import Path

import pytest

import timetable.school
from school_factory import (BREAK, FRIDAY, MONDAY, P1, P2, P3, P4, P5, P6, THURSDAY, TUESDAY, WEDNESDAY, WEEK,
                            acceptance_school, add_section, as_lessons, codes, empty_school, latin_week, lesson,
                            one_section_school, snap)
from timetable.school.validator import validate

RULE_OF = {
    "outside_day": 1, "in_break": 2, "section_incomplete": 3, "allocation_mismatch": 5, "section_clash": 6,
    "teacher_clash": 7, "teacher_missing": 8, "teacher_not_eligible": 8, "teacher_unavailable": 9,
    "room_missing": 10, "room_unsuitable": 10, "room_clash": 10, "activity_clash": 11, "locked_moved": 11,
    "invalid_double": 12, "teacher_overload_day": 13, "teacher_overload_week": 13, "teacher_consecutive": 13,
    "distribution": 14, "unknown_reference": None,
}
SEEN_MESSAGES: list[str] = []


def check(school, rows, complete=False):
    violations = validate(snap(school), as_lessons(rows), complete)
    for violation in violations:
        assert violation.rule == RULE_OF[violation.code], violation
        assert violation.message.endswith(".") and not violation.message[0].islower(), violation.message
        SEEN_MESSAGES.append(violation.message)
    return violations


def only(violations, code):
    assert codes(violations) == [code], [item.message for item in violations]
    return violations[0]


def shared_english_teacher(school):
    """One teacher, Ayesha Khan, takes English in both sections."""
    school["teachers"].append({"id": "ayesha", "name": "Ayesha Khan", "unavailable": [],
                               "eligibility": [{"subject_id": "english", "min_level": 6, "max_level": 8}],
                               "max_periods_per_day": None, "max_consecutive_periods": None,
                               "max_periods_per_week": None})
    for row in school["requirements"]:
        if row["subject_id"] == "english":
            row["teacher_id"] = "ayesha"
    return school


def with_lab(school, subject="science", room_for="all", labs=1):
    school["rooms"] += [{"id": f"lab{n}", "name": f"Lab {n}", "kind": "science_lab"} for n in range(1, labs + 1)]
    for row in school["requirements"]:
        if row["subject_id"] == subject:
            row.update(room_kind="science_lab", room_for=room_for)
    return school


# ---------------------------------------------------------------------------
# A valid week
# ---------------------------------------------------------------------------

def test_a_full_valid_week_has_no_violations():
    school = acceptance_school()
    rows = latin_week(school)
    assert len(rows) == 60
    assert check(school, rows, complete=True) == []
    assert check(school, rows, complete=False) == []


def test_a_partly_filled_draft_is_valid_when_not_complete():
    school = acceptance_school()
    rows = latin_week(school)[:17]
    assert check(school, rows, complete=False) == []


# ---------------------------------------------------------------------------
# Rule 1 and 2: school day, lesson period, break
# ---------------------------------------------------------------------------

def test_outside_day_when_the_weekday_is_not_a_school_day():
    school = one_section_school()
    violation = only(check(school, [lesson(school, "r_s6a_english", 6, P1)]), "outside_day")
    assert violation.message == "The English lesson for 6-A is on Saturday, which is not a school day."
    assert (violation.lesson_index, violation.section_id, violation.weekday) == (0, "s6a", 6)


def test_outside_day_when_the_period_does_not_exist():
    school = one_section_school()
    violation = only(check(school, [lesson(school, "r_s6a_english", MONDAY, 9)]), "outside_day")
    assert "period 9" in violation.message and "Monday" in violation.message


def test_in_break():
    school = one_section_school()
    assert check(school, [lesson(school, "r_s6a_english", MONDAY, P4)]) == []
    violation = only(check(school, [lesson(school, "r_s6a_english", MONDAY, BREAK)]), "in_break")
    assert violation.message == "The English lesson for 6-A is in a break: Monday, Break."


# ---------------------------------------------------------------------------
# Rule 3 and 5: complete timetables only
# ---------------------------------------------------------------------------

def test_section_incomplete_names_the_empty_period():
    school = one_section_school()
    rows = latin_week(school)
    removed = rows.pop(8)
    violations = check(school, rows, complete=True)
    assert set(codes(violations)) == {"section_incomplete", "allocation_mismatch"}
    gap = next(item for item in violations if item.code == "section_incomplete")
    assert (gap.section_id, gap.weekday, gap.ordinal) == ("s6a", removed["weekday"], removed["ordinal"])
    assert gap.message == "6-A has no lesson on Tuesday, Period 3."
    assert check(school, rows, complete=False) == []


def test_allocation_mismatch_counts_singles_and_doubles():
    school = one_section_school()
    for row in school["requirements"]:
        row["distribution"] = "allow_same_day"
    rows = latin_week(school)
    # Give one English period to Urdu: the week is still full, the allocation is not.
    target = next(row for row in rows if row["requirement_id"] == "r_s6a_english")
    target.update(lesson(school, "r_s6a_urdu", target["weekday"], target["ordinal"]))
    violations = check(school, rows, complete=True)
    assert codes(violations) == ["allocation_mismatch", "allocation_mismatch"]
    assert violations[0].message == "English for 6-A has 4 single and 0 double periods; it needs 5 single and 0 double."
    assert violations[1].message == "Urdu for 6-A has 6 single and 0 double periods; it needs 5 single and 0 double."
    assert check(school, rows, complete=False) == []


def test_allocation_mismatch_when_a_double_is_split_into_singles():
    school = empty_school()
    add_section(school, "s7a", "7-A", 7, {"Science": 6, "English": 5, "Urdu": 5, "Maths": 5, "Social Studies": 5,
                                          "Islamiat": 4})
    school["requirements"][0]["double_periods_per_week"] = 1   # Science: one double and four singles
    rest = ["english", "urdu", "maths", "social_studies"]
    rows = [lesson(school, "r_s7a_science", MONDAY, P2, length=2)]
    rows += [lesson(school, f"r_s7a_{subject}", MONDAY, ordinal) for subject, ordinal in zip(rest, (P1, P4, P5, P6))]
    for weekday in (TUESDAY, WEDNESDAY, THURSDAY, FRIDAY):
        for subject, ordinal in zip(["science", "islamiat"] + rest, (P1, P2, P3, P4, P5, P6)):
            rows.append(lesson(school, f"r_s7a_{subject}", weekday, ordinal))
    assert check(school, rows, complete=True) == []

    rows[0] = lesson(school, "r_s7a_science", MONDAY, P2)
    rows.append(lesson(school, "r_s7a_science", MONDAY, P3))
    violations = check(school, rows, complete=True)
    assert "allocation_mismatch" in codes(violations)
    mismatch = next(item for item in violations if item.code == "allocation_mismatch")
    assert mismatch.message == "Science for 7-A has 6 single and 0 double periods; it needs 4 single and 1 double."


# ---------------------------------------------------------------------------
# Rule 6 and 7: clashes
# ---------------------------------------------------------------------------

def test_section_clash():
    school = one_section_school()
    rows = [lesson(school, "r_s6a_english", TUESDAY, P3), lesson(school, "r_s6a_urdu", TUESDAY, P4)]
    assert check(school, rows) == []
    rows[1]["ordinal"] = P3
    violation = only(check(school, rows), "section_clash")
    assert violation.message == "6-A has English and Urdu at the same time: Tuesday, Period 3."
    assert (violation.section_id, violation.weekday, violation.ordinal) == ("s6a", TUESDAY, P3)


def test_section_clash_with_the_second_half_of_a_double():
    school = one_section_school()
    school["requirements"][0]["double_periods_per_week"] = 1
    rows = [lesson(school, "r_s6a_english", MONDAY, P2, length=2), lesson(school, "r_s6a_urdu", MONDAY, P3)]
    violation = only(check(school, rows), "section_clash")
    assert violation.ordinal == P3


def test_teacher_clash():
    school = shared_english_teacher(acceptance_school())
    rows = [lesson(school, "r_s6a_english", TUESDAY, P3), lesson(school, "r_s8a_english", TUESDAY, P4)]
    assert check(school, rows) == []
    rows[1]["ordinal"] = P3
    violation = only(check(school, rows), "teacher_clash")
    assert violation.message == "Ayesha Khan teaches 6-A and 8-A at the same time: Tuesday, Period 3."
    assert violation.teacher_id == "ayesha"


# ---------------------------------------------------------------------------
# Rule 8: teacher and eligibility
# ---------------------------------------------------------------------------

def test_teacher_missing():
    school = one_section_school()
    school["requirements"][3]["teacher_id"] = None
    violation = only(check(school, []), "teacher_missing")
    assert violation.message == "Science for 6-A has no teacher."


def test_teacher_not_eligible_for_the_grade_level():
    school = one_section_school()
    science_teacher = next(item for item in school["teachers"] if item["id"] == "t_science_s6a")
    science_teacher["name"] = "Bilal Ahmed"
    assert check(school, []) == []
    science_teacher["eligibility"] = [{"subject_id": "science", "min_level": 7, "max_level": 8}]
    violation = only(check(school, []), "teacher_not_eligible")
    assert violation.message == "Bilal Ahmed is not approved for Science in Grade 6."
    science_teacher["eligibility"] = [{"subject_id": "maths", "min_level": 1, "max_level": 12}]
    only(check(school, []), "teacher_not_eligible")


# ---------------------------------------------------------------------------
# Rule 9: availability and duties
# ---------------------------------------------------------------------------

def test_teacher_unavailable():
    school = one_section_school()
    english = next(item for item in school["teachers"] if item["id"] == "t_english_s6a")
    english["name"] = "Ayesha Khan"
    english["unavailable"] = [{"weekday": MONDAY, "ordinal": P1}]
    assert check(school, [lesson(school, "r_s6a_english", MONDAY, P2)]) == []
    violation = only(check(school, [lesson(school, "r_s6a_english", MONDAY, P1)]), "teacher_unavailable")
    assert violation.message == "Ayesha Khan is not available on Monday, Period 1 but teaches English to 6-A then."


def test_a_duty_blocks_a_teacher_without_a_room():
    school = one_section_school()
    school["activities"] = [{"id": "duty", "name": "Gate duty", "weekday": MONDAY, "ordinal": P1,
                             "section_ids": [], "teacher_ids": ["t_english_s6a"], "room_id": None}]
    assert check(school, [lesson(school, "r_s6a_english", MONDAY, P2)]) == []
    violation = only(check(school, [lesson(school, "r_s6a_english", MONDAY, P1)]), "teacher_unavailable")
    assert "Gate duty" in violation.message and "Monday, Period 1" in violation.message
    # The duty does not take the period from the section: another teacher may teach it.
    assert check(school, [lesson(school, "r_s6a_urdu", MONDAY, P1)]) == []


# ---------------------------------------------------------------------------
# Rule 10: rooms
# ---------------------------------------------------------------------------

def test_room_missing_and_unsuitable_for_a_subject_that_needs_a_room_kind():
    school = with_lab(one_section_school())
    school["rooms"].append({"id": "c1", "name": "Room 12", "kind": "classroom"})
    assert check(school, [lesson(school, "r_s6a_science", TUESDAY, P2, room="lab1")]) == []
    missing = only(check(school, [lesson(school, "r_s6a_science", TUESDAY, P2, room=None)]), "room_missing")
    assert missing.message == "Science for 6-A on Tuesday, Period 2 needs a science lab and has no room."
    wrong = only(check(school, [lesson(school, "r_s6a_science", TUESDAY, P2, room="c1")]), "room_unsuitable")
    assert wrong.message == "Science for 6-A on Tuesday, Period 2 needs a science lab; Room 12 is a classroom."
    assert wrong.room_id == "c1"


def test_other_lessons_are_in_the_home_room_or_in_no_room():
    school = with_lab(one_section_school())
    school["rooms"].append({"id": "c1", "name": "Room 12", "kind": "classroom"})
    # No home room: a lesson that needs no room kind has no room.
    assert check(school, [lesson(school, "r_s6a_english", MONDAY, P1, room=None)]) == []
    only(check(school, [lesson(school, "r_s6a_english", MONDAY, P1, room="c1")]), "room_unsuitable")
    # With a home room every such lesson is in it.
    school["sections"][0]["home_room_id"] = "c1"
    assert check(school, [lesson(school, "r_s6a_english", MONDAY, P1, room="c1")]) == []
    only(check(school, [lesson(school, "r_s6a_english", MONDAY, P1, room=None)]), "room_missing")
    only(check(school, [lesson(school, "r_s6a_english", MONDAY, P1, room="lab1")]), "room_unsuitable")


def test_room_for_doubles_only_asks_for_the_room_kind_on_doubles():
    school = with_lab(one_section_school(), room_for="doubles")
    school["requirements"][3]["double_periods_per_week"] = 1
    assert check(school, [lesson(school, "r_s6a_science", MONDAY, P1, room=None),
                          lesson(school, "r_s6a_science", TUESDAY, P2, length=2, room="lab1")]) == []
    only(check(school, [lesson(school, "r_s6a_science", TUESDAY, P2, length=2, room=None)]), "room_missing")
    only(check(school, [lesson(school, "r_s6a_science", MONDAY, P1, room="lab1")]), "room_unsuitable")


def test_room_clash():
    school = with_lab(acceptance_school())
    rows = [lesson(school, "r_s6a_science", MONDAY, P1, room="lab1"),
            lesson(school, "r_s8a_science", MONDAY, P2, room="lab1")]
    assert check(school, rows) == []
    rows[1]["ordinal"] = P1
    violation = only(check(school, rows), "room_clash")
    assert violation.message == "Lab 1 is used by 6-A and 8-A at the same time: Monday, Period 1."
    assert violation.room_id == "lab1"


# ---------------------------------------------------------------------------
# Rule 11: activities and locks
# ---------------------------------------------------------------------------

def test_activity_clash_for_a_section():
    school = one_section_school()
    school["activities"] = [{"id": "a1", "name": "Assembly", "weekday": MONDAY, "ordinal": P1,
                             "section_ids": ["s6a"], "teacher_ids": [], "room_id": None}]
    assert check(school, [lesson(school, "r_s6a_english", MONDAY, P2)]) == []
    violation = only(check(school, [lesson(school, "r_s6a_english", MONDAY, P1)]), "activity_clash")
    assert violation.message == "6-A has Assembly on Monday, Period 1 and cannot have English then."


def test_activity_clash_for_a_teacher_and_a_room():
    school = with_lab(acceptance_school())
    school["activities"] = [{"id": "a1", "name": "Science fair", "weekday": MONDAY, "ordinal": P1,
                             "section_ids": ["s8a"], "teacher_ids": ["t_english_s6a"], "room_id": "lab1"}]
    teacher_busy = only(check(school, [lesson(school, "r_s6a_english", MONDAY, P1)]), "activity_clash")
    assert teacher_busy.teacher_id == "t_english_s6a" and "Science fair" in teacher_busy.message
    room_busy = only(check(school, [lesson(school, "r_s6a_science", MONDAY, P1, room="lab1")]), "activity_clash")
    assert room_busy.room_id == "lab1" and "Lab 1" in room_busy.message


def test_an_activity_counts_as_a_filled_period_in_a_complete_week():
    school = one_section_school()
    school["requirements"][0]["periods_per_week"] = 4   # English gives Monday, Period 1 to the assembly
    school["activities"] = [{"id": "a1", "name": "Assembly", "weekday": MONDAY, "ordinal": P1,
                             "section_ids": ["s6a"], "teacher_ids": [], "room_id": None}]
    full = latin_week(one_section_school())
    rows = [row for row in full if not (row["weekday"] == MONDAY and row["ordinal"] == P1)]
    assert full[0]["requirement_id"] == "r_s6a_english" and len(rows) == 29
    assert check(school, rows, complete=True) == []


def test_locked_moved():
    school = one_section_school()
    school["locked"] = [{"requirement_id": "r_s6a_maths", "weekday": MONDAY, "ordinal": P4, "length": 1,
                         "room_id": None}]
    assert check(school, [lesson(school, "r_s6a_maths", MONDAY, P4, locked=True)]) == []
    violation = only(check(school, [lesson(school, "r_s6a_maths", MONDAY, P3, locked=True)]), "locked_moved")
    assert violation.message == "The locked Maths lesson for 6-A is no longer on Monday, Period 4."
    assert (violation.section_id, violation.weekday, violation.ordinal) == ("s6a", MONDAY, P4)


def test_locked_moved_when_the_room_of_a_lock_changes():
    school = with_lab(one_section_school(), labs=2)
    school["locked"] = [{"requirement_id": "r_s6a_science", "weekday": MONDAY, "ordinal": P4, "length": 1,
                         "room_id": "lab1"}]
    assert check(school, [lesson(school, "r_s6a_science", MONDAY, P4, room="lab1")]) == []
    only(check(school, [lesson(school, "r_s6a_science", MONDAY, P4, room="lab2")]), "locked_moved")


# ---------------------------------------------------------------------------
# Rule 12: double periods
# ---------------------------------------------------------------------------

def test_default_day_double_at_periods_2_and_3_is_valid_and_4_and_5_is_not():
    school = one_section_school()
    school["requirements"][0]["double_periods_per_week"] = 1
    assert check(school, [lesson(school, "r_s6a_english", MONDAY, P2, length=2)]) == []
    assert check(school, [lesson(school, "r_s6a_english", MONDAY, P5, length=2)]) == []
    violation = only(check(school, [lesson(school, "r_s6a_english", MONDAY, P4, length=2)]), "invalid_double")
    assert violation.message == ("The double English lesson for 6-A cannot start on Monday, Period 4: "
                                 "the next period does not follow it directly.")
    only(check(school, [lesson(school, "r_s6a_english", MONDAY, P6, length=2)]), "invalid_double")


def test_a_double_across_a_gap_in_the_clock_is_invalid():
    school = one_section_school()
    school["requirements"][0]["double_periods_per_week"] = 1
    for day in school["days"]:
        day["periods"] = [period for period in day["periods"] if period["kind"] == "lesson"]
        for ordinal, period in enumerate(day["periods"], start=1):
            period["ordinal"] = ordinal
    assert check(school, [lesson(school, "r_s6a_english", MONDAY, 3, length=2)]) == []
    only(check(school, [lesson(school, "r_s6a_english", MONDAY, 4, length=2)]), "invalid_double")


# ---------------------------------------------------------------------------
# Rule 13: workload
# ---------------------------------------------------------------------------

def _one_teacher_school(**limits):
    school = one_section_school()
    school["teachers"].append({"id": "ayesha", "name": "Ayesha Khan", "unavailable": [],
                               "eligibility": [{"subject_id": subject["id"], "min_level": 1, "max_level": 12}
                                               for subject in school["subjects"]],
                               "max_periods_per_day": limits.get("day"),
                               "max_consecutive_periods": limits.get("consecutive"),
                               "max_periods_per_week": limits.get("week")})
    for row in school["requirements"]:
        row["teacher_id"] = "ayesha"
    return school


def test_teacher_overload_day():
    school = _one_teacher_school(day=3)
    subjects = ["english", "urdu", "maths", "science"]
    rows = [lesson(school, f"r_s6a_{subject}", MONDAY, ordinal) for subject, ordinal in zip(subjects, (P1, P2, P5, P6))]
    assert check(school, rows[:3]) == []
    violation = only(check(school, rows), "teacher_overload_day")
    assert violation.message == "Ayesha Khan teaches 4 periods on Monday; the limit is 3 a day."
    assert (violation.teacher_id, violation.weekday) == ("ayesha", MONDAY)


def test_teacher_overload_week_counts_a_double_as_two():
    school = _one_teacher_school(week=4)
    school["requirements"][0]["double_periods_per_week"] = 1
    rows = [lesson(school, "r_s6a_english", MONDAY, P1, length=2), lesson(school, "r_s6a_urdu", TUESDAY, P1),
            lesson(school, "r_s6a_maths", WEDNESDAY, P1)]
    assert check(school, rows) == []
    rows.append(lesson(school, "r_s6a_science", THURSDAY, P1))
    violation = only(check(school, rows), "teacher_overload_week")
    assert violation.message == "Ayesha Khan teaches 5 periods in the week; the limit is 4."


def test_teacher_consecutive_and_a_break_ends_a_run():
    school = _one_teacher_school(consecutive=2)
    subjects = ["english", "urdu", "maths", "science", "social_studies", "islamiat"]
    place = lambda ordinals: [lesson(school, f"r_s6a_{subject}", MONDAY, ordinal)
                              for subject, ordinal in zip(subjects, ordinals)]
    assert check(school, place((P1, P2, P4, P5))) == []       # 4 and 5 are separated by the break
    assert check(school, place((P3, P4, P5, P6))) == []       # two runs of two around the break
    violation = only(check(school, place((P1, P2, P3))), "teacher_consecutive")
    assert violation.message == "Ayesha Khan teaches 3 periods in a row on Monday; the limit is 2."


# ---------------------------------------------------------------------------
# Rule 14: distribution
# ---------------------------------------------------------------------------

def test_distribution_spread_and_allow_same_day():
    school = one_section_school()
    rows = [lesson(school, "r_s6a_english", MONDAY, P1), lesson(school, "r_s6a_english", MONDAY, P2)]
    violation = only(check(school, rows), "distribution")
    assert violation.message == ("English for 6-A has 2 lessons on Monday; spread across the week it may have "
                                 "1 a day.")
    school["requirements"][0]["distribution"] = "allow_same_day"
    assert check(school, rows) == []


def test_spread_means_as_even_as_the_week_allows():
    school = one_section_school()
    school["requirements"][0]["periods_per_week"] = 6     # six periods in five days: two on one day is fine
    rows = [lesson(school, "r_s6a_english", MONDAY, P1), lesson(school, "r_s6a_english", MONDAY, P2)]
    assert check(school, rows) == []
    rows.append(lesson(school, "r_s6a_english", MONDAY, P3))
    only(check(school, rows), "distribution")


def test_a_double_is_one_unit_for_distribution():
    school = one_section_school()
    school["requirements"][0].update(periods_per_week=6, double_periods_per_week=1)   # five units in five days
    assert check(school, [lesson(school, "r_s6a_english", MONDAY, P2, length=2)]) == []
    only(check(school, [lesson(school, "r_s6a_english", MONDAY, P2, length=2),
                        lesson(school, "r_s6a_english", MONDAY, P5)]), "distribution")


# ---------------------------------------------------------------------------
# References
# ---------------------------------------------------------------------------

def test_unknown_reference():
    school = with_lab(acceptance_school())
    good = lesson(school, "r_s6a_english", MONDAY, P1)
    assert check(school, [good]) == []
    for change in ({"requirement_id": "gone"}, {"section_id": "s8a"}, {"subject_id": "urdu"},
                   {"teacher_id": "t_urdu_s6a"}, {"teacher_id": "nobody"}, {"room_id": "r404"}):
        violation = only(check(school, [dict(good, **change)]), "unknown_reference")
        assert violation.lesson_index == 0


# ---------------------------------------------------------------------------
# Wording
# ---------------------------------------------------------------------------

def test_messages_and_source_carry_no_words_from_the_older_solver():
    banned = re.compile(r"semester|department|course|credit", re.IGNORECASE)
    # Messages produced by the tests above (when they ran), and every message
    # template in the package source.
    assert not [message for message in SEEN_MESSAGES if banned.search(message)]
    package = Path(timetable.school.__file__).parent
    sources = sorted(package.glob("*.py"))
    assert sources
    for source in sources:
        assert not banned.search(source.read_text(encoding="utf-8")), source.name


def test_the_validator_declares_the_codes_and_rule_numbers_of_the_contract():
    from timetable.school import validator
    assert validator.RULES == RULE_OF
