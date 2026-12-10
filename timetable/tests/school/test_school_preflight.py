"""Preflight: arithmetic reasons for an impossible week, one test per code (contract 6.4)."""
from school_factory import (BREAK, MONDAY, P1, P2, P4, TUESDAY, acceptance_school, add_section, codes,
                            default_periods, empty_school, one_section_school, snap)
from timetable.school.preflight import preflight


def reasons_of(school):
    reasons = preflight(snap(school))
    for reason in reasons:
        assert reason.message.endswith(".") and not reason.message[0].islower(), reason.message
    return reasons


def only(school, code):
    reasons = reasons_of(school)
    assert codes(reasons) == [code], [reason.message for reason in reasons]
    return reasons[0]


def all_taught_by_ayesha(school, **limits):
    school["teachers"].append({"id": "ayesha", "name": "Ayesha Khan", "unavailable": [],
                               "eligibility": [{"subject_id": subject["id"], "min_level": 1, "max_level": 12}
                                               for subject in school["subjects"]],
                               "max_periods_per_day": limits.get("day"),
                               "max_consecutive_periods": limits.get("consecutive"),
                               "max_periods_per_week": limits.get("week")})
    for row in school["requirements"]:
        row["teacher_id"] = "ayesha"
    return school


def test_a_week_that_adds_up_has_no_reasons():
    assert reasons_of(acceptance_school()) == []


def test_no_school_days():
    school = acceptance_school()
    school["days"] = []
    reason = only(school, "no_school_days")
    assert reason.message == "No weekday has a bell schedule."


def test_no_school_days_when_every_period_is_a_break():
    school = acceptance_school()
    school["days"] = [{"weekday": 1, "periods": [default_periods()[4]]}]
    only(school, "no_school_days")


def test_over_allocated_32_periods_in_a_30_period_week():
    school = acceptance_school()
    school["requirements"][0]["periods_per_week"] = 7      # 6-A: 30 + 2
    reason = only(school, "over_allocated")
    assert reason.message == "6-A needs 32 periods; its week has 30."
    assert (reason.section_id, reason.needed, reason.available) == ("s6a", 32, 30)


def test_under_allocated():
    school = acceptance_school()
    school["requirements"][0]["periods_per_week"] = 3
    reason = only(school, "under_allocated")
    assert reason.message == "6-A has 28 of 30 periods filled. Add 2 periods to its subjects."
    assert (reason.section_id, reason.needed, reason.available) == ("s6a", 28, 30)


def test_under_allocated_says_period_for_one():
    school = acceptance_school()
    school["requirements"][0]["periods_per_week"] = 4
    assert only(school, "under_allocated").message == "6-A has 29 of 30 periods filled. Add 1 period to its subjects."


def test_an_activity_shortens_the_week_of_its_sections():
    school = acceptance_school()
    school["activities"] = [{"id": "a1", "name": "Assembly", "weekday": MONDAY, "ordinal": P1,
                             "section_ids": ["s6a"], "teacher_ids": [], "room_id": None}]
    reason = only(school, "over_allocated")
    assert reason.message == "6-A needs 30 periods; its week has 29."


def test_section_without_subjects():
    school = acceptance_school()
    school["sections"].append({"id": "s8c", "name": "8-C", "grade_id": "g8", "home_room_id": None})
    reason = only(school, "section_without_subjects")
    assert reason.message == "8-C has no subjects." and reason.section_id == "s8c"


def test_teacher_missing():
    school = acceptance_school()
    school["requirements"][3]["teacher_id"] = None
    reason = only(school, "teacher_missing")
    assert reason.message == "Science for 6-A has no teacher."
    assert (reason.section_id, reason.subject_id) == ("s6a", "science")


def test_teacher_not_eligible():
    school = acceptance_school()
    science_teacher = next(item for item in school["teachers"] if item["id"] == "t_science_s6a")
    science_teacher.update(name="Bilal Ahmed",
                           eligibility=[{"subject_id": "science", "min_level": 7, "max_level": 10}])
    reason = only(school, "teacher_not_eligible")
    assert reason.message == "Bilal Ahmed is not approved for Science in Grade 6."
    assert (reason.teacher_id, reason.subject_id, reason.section_id) == ("t_science_s6a", "science", "s6a")


def test_teacher_overbooked_against_the_weekly_limit():
    school = all_taught_by_ayesha(one_section_school(), week=26)
    reason = only(school, "teacher_overbooked")
    assert reason.message == "Ayesha Khan is assigned 30 periods; the limit is 26 a week."
    assert (reason.teacher_id, reason.needed, reason.available) == ("ayesha", 30, 26)


def test_teacher_overbooked_against_available_periods():
    school = all_taught_by_ayesha(one_section_school())
    school["teachers"][-1]["unavailable"] = [{"weekday": MONDAY, "ordinal": P1}, {"weekday": TUESDAY, "ordinal": P2},
                                             {"weekday": MONDAY, "ordinal": BREAK}]   # a break is not a loss
    reason = only(school, "teacher_overbooked")
    assert reason.message == "Ayesha Khan is assigned 30 periods but is free for only 28 periods in the week."
    assert (reason.needed, reason.available) == (30, 28)


def test_teacher_overbooked_against_the_daily_limit():
    school = all_taught_by_ayesha(one_section_school(), day=5)
    reason = only(school, "teacher_overbooked")
    assert reason.message == "Ayesha Khan is assigned 30 periods; a limit of 5 a day allows 25 in the week."
    assert (reason.needed, reason.available) == (30, 25)


def test_a_duty_takes_a_period_from_a_teacher():
    school = all_taught_by_ayesha(one_section_school())
    school["activities"] = [{"id": "duty", "name": "Gate duty", "weekday": MONDAY, "ordinal": P1,
                             "section_ids": [], "teacher_ids": ["ayesha"], "room_id": None}]
    reason = only(school, "teacher_overbooked")
    assert (reason.needed, reason.available) == (30, 29)


def test_double_impossible_when_no_two_periods_touch():
    school = one_section_school()
    lonely = [
        {"ordinal": 1, "kind": "lesson", "name": "Period 1", "starts_at": "08:00", "ends_at": "09:00"},
        {"ordinal": 2, "kind": "break", "name": "Break", "starts_at": "09:00", "ends_at": "09:30"},
        {"ordinal": 3, "kind": "lesson", "name": "Period 2", "starts_at": "09:30", "ends_at": "10:30"},
        {"ordinal": 4, "kind": "lesson", "name": "Period 3", "starts_at": "11:00", "ends_at": "12:00"},
    ]
    school["days"] = [{"weekday": weekday, "periods": lonely} for weekday in (1, 2, 3, 4, 5)]
    for row in school["requirements"]:
        row.update(periods_per_week=3, distribution="allow_same_day")
    school["requirements"] = school["requirements"][:5]      # 15 periods in a 15-period week
    assert reasons_of(school) == []
    school["requirements"][3]["double_periods_per_week"] = 1
    reason = only(school, "double_impossible")
    assert reason.message == ("Science for 6-A needs a double period, but no two periods are next to each other "
                              "on any school day.")


def test_room_kind_missing():
    school = acceptance_school()
    for row in school["requirements"]:
        if row["subject_id"] == "science":
            row["room_kind"] = "science_lab"
    reasons = reasons_of(school)
    assert codes(reasons) == ["room_kind_missing"]     # once for the subject, not once per section
    assert reasons[0].message == "Science needs a science lab; the school has none."
    assert reasons[0].subject_id == "science"


def test_room_supply():
    school = acceptance_school()
    school["rooms"] = [{"id": "lab1", "name": "Lab 1", "kind": "science_lab"}]
    for row in school["requirements"]:
        row["room_kind"] = "science_lab"
    reason = only(school, "room_supply")
    assert reason.message == "Science labs are needed for 60 periods; 30 exist."
    assert (reason.needed, reason.available) == (60, 30)
    school["rooms"].append({"id": "lab2", "name": "Lab 2", "kind": "science_lab"})
    assert reasons_of(school) == []


def test_room_supply_counts_an_activity_in_the_room():
    school = one_section_school()
    school["rooms"] = [{"id": "hall", "name": "Hall", "kind": "hall"}]
    for row in school["requirements"]:
        row["room_kind"] = "hall"
    assert reasons_of(school) == []
    school["teachers"].append({"id": "head", "name": "Head Teacher", "eligibility": [], "unavailable": [],
                               "max_periods_per_day": None, "max_consecutive_periods": None,
                               "max_periods_per_week": None})
    school["activities"] = [{"id": "a1", "name": "Staff meeting", "weekday": MONDAY, "ordinal": P1,
                             "section_ids": [], "teacher_ids": ["head"], "room_id": "hall"}]
    reason = only(school, "room_supply")
    assert reason.message == "Halls are needed for 30 periods; 29 exist."


def test_room_supply_for_doubles_counts_pairs_of_periods():
    # Three periods in a row, a break, one more: only one double fits in the lab on a day.
    short_day = [
        {"ordinal": 1, "kind": "lesson", "name": "Period 1", "starts_at": "08:00", "ends_at": "09:00"},
        {"ordinal": 2, "kind": "lesson", "name": "Period 2", "starts_at": "09:00", "ends_at": "10:00"},
        {"ordinal": 3, "kind": "lesson", "name": "Period 3", "starts_at": "10:00", "ends_at": "11:00"},
        {"ordinal": 4, "kind": "break", "name": "Break", "starts_at": "11:00", "ends_at": "11:30"},
        {"ordinal": 5, "kind": "lesson", "name": "Period 4", "starts_at": "11:30", "ends_at": "12:30"},
    ]
    school = empty_school()
    school["days"] = [{"weekday": MONDAY, "periods": short_day}]
    add_section(school, "s7a", "7-A", 7, {"Science": 2, "English": 2})
    school["rooms"] = [{"id": "lab1", "name": "Lab 1", "kind": "science_lab"}]

    def science_doubles():
        for row in school["requirements"]:
            row["distribution"] = "allow_same_day"
            if row["subject_id"] == "science":
                row.update(double_periods_per_week=1, room_kind="science_lab", room_for="doubles")

    science_doubles()
    assert reasons_of(school) == []
    add_section(school, "s7b", "7-B", 7, {"Science": 2, "English": 2})
    science_doubles()
    reason = only(school, "room_supply")          # four lab periods exist, but only one pair of them
    assert reason.message == "Science labs are needed for 2 double periods; 1 fits in the week."
    assert (reason.needed, reason.available) == (2, 1)


def test_lock_invalid_names_the_lesson_and_the_broken_rule():
    school = acceptance_school()
    school["locked"] = [{"requirement_id": "r_s6a_maths", "weekday": MONDAY, "ordinal": P4, "length": 1,
                         "room_id": None}]
    assert reasons_of(school) == []
    school["locked"][0]["ordinal"] = BREAK
    reason = only(school, "lock_invalid")
    assert reason.message == ("The locked Maths lesson for 6-A on Monday, Break breaks a rule: "
                              "The Maths lesson for 6-A is in a break: Monday, Break.")
    assert (reason.section_id, reason.subject_id) == ("s6a", "maths")


def test_lock_invalid_for_a_double_that_cannot_start_there():
    school = acceptance_school()
    school["requirements"][2].update(double_periods_per_week=1)
    school["locked"] = [{"requirement_id": "r_s6a_maths", "weekday": MONDAY, "ordinal": P4, "length": 2,
                         "room_id": None}]
    reason = only(school, "lock_invalid")
    assert "breaks a rule" in reason.message and "does not follow it directly" in reason.message


def test_lock_invalid_when_two_locks_clash():
    school = acceptance_school()
    school["locked"] = [
        {"requirement_id": "r_s6a_maths", "weekday": MONDAY, "ordinal": P4, "length": 1, "room_id": None},
        {"requirement_id": "r_s6a_urdu", "weekday": MONDAY, "ordinal": P4, "length": 1, "room_id": None},
    ]
    reasons = reasons_of(school)
    assert set(codes(reasons)) == {"lock_invalid"}
    assert "at the same time" in reasons[0].message


def test_lock_invalid_when_more_is_locked_than_the_subject_has():
    school = acceptance_school()
    school["locked"] = [{"requirement_id": "r_s6a_maths", "weekday": MONDAY, "ordinal": P2, "length": 2,
                         "room_id": None}]
    reason = only(school, "lock_invalid")
    assert reason.message == ("The locked Maths lessons for 6-A break a rule: 1 double period is locked, "
                              "but Maths for 6-A has 0 a week.")


def test_a_lock_without_a_room_is_accepted_for_a_subject_that_needs_a_lab():
    school = acceptance_school()
    school["rooms"] = [{"id": "lab1", "name": "Lab 1", "kind": "science_lab"}]
    for row in school["requirements"]:
        if row["subject_id"] == "science":
            row["room_kind"] = "science_lab"
    school["locked"] = [{"requirement_id": "r_s6a_science", "weekday": MONDAY, "ordinal": P2, "length": 1,
                         "room_id": None}]
    assert reasons_of(school) == []          # the search picks the lab
