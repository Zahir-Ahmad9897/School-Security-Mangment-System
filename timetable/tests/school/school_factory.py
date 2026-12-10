"""Builders for school snapshots used by the school engine tests.

Everything is a plain dictionary in the wire format of the engine contract, so
the tests exercise the same parsing as the HTTP routes.
"""
from copy import deepcopy

from timetable.school.model import Lesson, Snapshot

MONDAY, TUESDAY, WEDNESDAY, THURSDAY, FRIDAY = 1, 2, 3, 4, 5
WEEK = (MONDAY, TUESDAY, WEDNESDAY, THURSDAY, FRIDAY)
# Ordinals of the default day. The break is ordinal 5, so "Period 5" is ordinal 6.
P1, P2, P3, P4, BREAK, P5, P6 = 1, 2, 3, 4, 5, 6, 7
LESSON_ORDINALS = (P1, P2, P3, P4, P5, P6)


def default_periods():
    return [
        {"ordinal": 1, "kind": "lesson", "name": "Period 1", "starts_at": "08:00", "ends_at": "08:55"},
        {"ordinal": 2, "kind": "lesson", "name": "Period 2", "starts_at": "08:55", "ends_at": "09:50"},
        {"ordinal": 3, "kind": "lesson", "name": "Period 3", "starts_at": "09:50", "ends_at": "10:40"},
        {"ordinal": 4, "kind": "lesson", "name": "Period 4", "starts_at": "10:40", "ends_at": "11:30"},
        {"ordinal": 5, "kind": "break", "name": "Break", "starts_at": "11:30", "ends_at": "12:00"},
        {"ordinal": 6, "kind": "lesson", "name": "Period 5", "starts_at": "12:00", "ends_at": "13:00"},
        {"ordinal": 7, "kind": "lesson", "name": "Period 6", "starts_at": "13:00", "ends_at": "14:00"},
    ]


def default_days(weekdays=WEEK):
    return [{"weekday": weekday, "periods": default_periods()} for weekday in weekdays]


def teacher(identifier, name, subjects=(), levels=(1, 12), **limits):
    return {
        "id": identifier, "name": name,
        "eligibility": [{"subject_id": subject, "min_level": levels[0], "max_level": levels[1]}
                        for subject in subjects],
        "unavailable": [],
        "max_periods_per_day": limits.get("day"),
        "max_consecutive_periods": limits.get("consecutive"),
        "max_periods_per_week": limits.get("week"),
    }


def requirement(identifier, section, subject, teacher_id, periods, doubles=0,
                distribution="spread", room_kind=None, room_for="all"):
    return {"id": identifier, "section_id": section, "subject_id": subject, "teacher_id": teacher_id,
            "periods_per_week": periods, "double_periods_per_week": doubles,
            "distribution": distribution, "room_kind": room_kind, "room_for": room_for}


def empty_school(weekdays=WEEK):
    return {
        "version": 1,
        "year": {"id": "y1", "name": "2026-27"},
        "days": default_days(weekdays),
        "grades": [], "sections": [], "subjects": [], "teachers": [], "rooms": [],
        "requirements": [], "activities": [], "locked": [],
        "options": {"seed": 0, "search_seconds": 10},
    }


def add_section(school, section_id, name, level, allocation, teacher_prefix=None, home_room=None):
    """Add a section whose subjects are ``allocation`` (subject name -> weekly periods).

    Each subject gets its own teacher (named after the subject and the section)
    unless the caller wires teachers itself.
    """
    grade_id = f"g{level}"
    if all(grade["id"] != grade_id for grade in school["grades"]):
        school["grades"].append({"id": grade_id, "name": f"Grade {level}", "level": level})
    school["sections"].append({"id": section_id, "name": name, "grade_id": grade_id, "home_room_id": home_room})
    for subject_name, periods in allocation.items():
        subject_id = subject_name.lower().replace(" ", "_")
        if all(subject["id"] != subject_id for subject in school["subjects"]):
            school["subjects"].append({"id": subject_id, "name": subject_name, "code": subject_id[:4].upper()})
        teacher_id = f"t_{subject_id}_{teacher_prefix or section_id}"
        if all(item["id"] != teacher_id for item in school["teachers"]):
            school["teachers"].append(teacher(teacher_id, f"{subject_name} Teacher {teacher_prefix or name}",
                                              [subject_id]))
        school["requirements"].append(
            requirement(f"r_{section_id}_{subject_id}", section_id, subject_id, teacher_id, periods))
    return school


GRADE_6 = {"English": 5, "Urdu": 5, "Maths": 5, "Science": 5, "Social Studies": 5, "Islamiat": 5}
GRADE_8 = {"English": 5, "Urdu": 5, "Maths": 4, "Science": 4, "Social Studies": 4,
           "Islamiat": 3, "Computer": 3, "Art": 2}


def acceptance_school():
    """The phase acceptance: Grade 6 with six subjects and Grade 8 with eight, 30 periods each."""
    school = empty_school()
    add_section(school, "s6a", "6-A", 6, GRADE_6)
    add_section(school, "s8a", "8-A", 8, GRADE_8)
    return school


def one_section_school():
    """6-A with six subjects of five periods and one teacher per subject."""
    school = empty_school()
    add_section(school, "s6a", "6-A", 6, GRADE_6)
    return school


def snap(school):
    return Snapshot.model_validate(deepcopy(school))


def latin_week(school):
    """A valid full week for a school where each section has one teacher per subject.

    Each section's subjects are laid out row by row and rotated one period per
    day, so no subject repeats in a day more often than its share.
    """
    lessons = []
    for section in school["sections"]:
        rows = [item for item in school["requirements"] if item["section_id"] == section["id"]]
        # Spread: fill the week one day at a time, cycling through the subjects
        # that still have periods left, most remaining first.
        remaining = {row["id"]: row["periods_per_week"] for row in rows}
        by_id = {row["id"]: row for row in rows}
        for day_index, weekday in enumerate(WEEK):
            days_left = len(WEEK) - day_index
            # A subject must appear today when it has as many periods left as days.
            order = sorted(remaining, key=lambda key: (-remaining[key], key))
            today = [key for key in order if remaining[key] > 0][:len(LESSON_ORDINALS)]
            assert len(today) == len(LESSON_ORDINALS), "latin_week needs six subjects available every day"
            assert all(remaining[key] <= days_left for key in remaining), "latin_week cannot spread this week"
            shift = day_index % len(LESSON_ORDINALS)
            today = today[shift:] + today[:shift]
            for ordinal, key in zip(LESSON_ORDINALS, today):
                remaining[key] -= 1
                row = by_id[key]
                lessons.append({"requirement_id": key, "section_id": section["id"],
                                "subject_id": row["subject_id"], "teacher_id": row["teacher_id"],
                                "room_id": section.get("home_room_id"), "weekday": weekday,
                                "ordinal": ordinal, "length": 1, "locked": False})
        assert not any(remaining.values())
    return lessons


def as_lessons(rows):
    return [Lesson.model_validate(row) for row in rows]


def lesson(school, requirement_id, weekday, ordinal, length=1, room=..., locked=False):
    row = next(item for item in school["requirements"] if item["id"] == requirement_id)
    section = next(item for item in school["sections"] if item["id"] == row["section_id"])
    return {"requirement_id": requirement_id, "section_id": row["section_id"], "subject_id": row["subject_id"],
            "teacher_id": row["teacher_id"], "room_id": section.get("home_room_id") if room is ... else room,
            "weekday": weekday, "ordinal": ordinal, "length": length, "locked": locked}


def codes(items):
    return [item.code for item in items]


GRADE_7 = {"English": 6, "Urdu": 5, "Maths": 6, "Science": 5, "Social Studies": 4, "Islamiat": 2, "Computer": 2}
DEFAULT_LIMITS = {"day": 5, "consecutive": 4, "week": 26}


def shared_school(section_count, allocation=None, sections_per_teacher=3, labs=1, home_rooms=True,
                  limits=DEFAULT_LIMITS, grades=(6, 7, 8, 9)):
    """A school whose teachers are shared between sections, like a real one.

    Every section takes ``allocation`` (default: seven subjects, 30 periods,
    Science with one double period in a science lab). Each subject has one
    teacher for every ``sections_per_teacher`` sections.
    """
    allocation = allocation or GRADE_7
    school = empty_school()
    school["rooms"] = [{"id": f"lab{n}", "name": f"Lab {n}", "kind": "science_lab"} for n in range(1, labs + 1)]
    per_grade = -(-section_count // len(grades))
    names = [(level, f"{level}-{chr(ord('A') + index)}") for level in grades for index in range(per_grade)]
    for number, (level, name) in enumerate(names[:section_count]):
        section_id = f"s{number}"
        home_room = None
        if home_rooms:
            home_room = f"room{number}"
            school["rooms"].append({"id": home_room, "name": f"Room {number + 1}", "kind": "classroom"})
        add_section(school, section_id, name, level, allocation,
                    teacher_prefix=f"{number // sections_per_teacher + 1}", home_room=home_room)
    for item in school["teachers"]:
        item.update(max_periods_per_day=limits.get("day"), max_consecutive_periods=limits.get("consecutive"),
                    max_periods_per_week=limits.get("week"))
    for row in school["requirements"]:
        if row["subject_id"] == "science" and labs:
            row.update(double_periods_per_week=1, room_kind="science_lab", room_for="doubles")
    return school


def random_school(rng):
    """A small school with a random mix of the things the rules care about."""
    section_count = rng.randint(2, 5)
    school = shared_school(section_count, sections_per_teacher=rng.choice((1, 2, 3)), labs=rng.choice((1, 2)),
                           home_rooms=rng.random() < 0.7,
                           limits=DEFAULT_LIMITS if rng.random() < 0.7 else {})
    if rng.random() < 0.5:
        # An assembly for everyone in Monday, Period 1; English gives up the period.
        school["activities"].append({"id": "assembly", "name": "Assembly", "weekday": MONDAY, "ordinal": P1,
                                     "section_ids": [section["id"] for section in school["sections"]],
                                     "teacher_ids": [], "room_id": None})
        for row in school["requirements"]:
            if row["subject_id"] == "english":
                row["periods_per_week"] -= 1
    for item in rng.sample(school["teachers"], k=min(3, len(school["teachers"]))):
        item["unavailable"] = [{"weekday": rng.choice(WEEK), "ordinal": rng.choice(LESSON_ORDINALS)}]
    if rng.random() < 0.5:
        busy = rng.choice(school["teachers"])
        school["activities"].append({"id": "duty", "name": "Gate duty", "weekday": rng.choice(WEEK),
                                     "ordinal": rng.choice(LESSON_ORDINALS), "section_ids": [],
                                     "teacher_ids": [busy["id"]], "room_id": None})
    for row in school["requirements"]:
        if row["subject_id"] == "computer" and rng.random() < 0.5:
            row["distribution"] = "allow_same_day"
    return school


def periods_by_section(lessons):
    """Section id -> the (weekday, ordinal) cells its lessons occupy."""
    cells = {}
    for item in lessons:
        for offset in range(item.length):
            cells.setdefault(item.section_id, []).append((item.weekday, item.ordinal + offset))
    return cells
