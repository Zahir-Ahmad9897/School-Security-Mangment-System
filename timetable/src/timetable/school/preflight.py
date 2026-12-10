"""Arithmetic checks that explain an impossible week before any search.

Every reason names the section, teacher, subject or room kind and gives the
numbers, so an administrator knows what to change.
"""
from __future__ import annotations

from collections import defaultdict

from timetable.school.model import Lesson, Reason, Snapshot
from timetable.school.periods import is_adjacent, lesson_periods, period_name, section_week_size
from timetable.school.validator import kind_label, validate, with_article

Cell = tuple[int, int]


def _plural(count: int, word: str) -> str:
    return f"{count} {word}" if count == 1 else f"{count} {word}s"


def _plural_label(label: str) -> str:
    if label.endswith("y") and label[-2:-1] not in "aeiou":
        return f"{label[:-1]}ies"
    if label.endswith(("s", "x", "ch", "sh")):
        return f"{label}es"
    return f"{label}s"


def _disjoint_pairs(day) -> int:
    """How many double periods fit in one room on this day without overlapping."""
    count, skip = 0, None
    for period in day.periods:
        if period.ordinal == skip:
            continue
        if is_adjacent(day, period.ordinal):
            count += 1
            skip = period.ordinal + 1
    return count


def preflight(snapshot: Snapshot) -> list[Reason]:
    lesson_cells: list[Cell] = [(day.weekday, period.ordinal)
                                for day in snapshot.days for period in lesson_periods(day)]
    if not lesson_cells:
        return [Reason(code="no_school_days", message="No weekday has a bell schedule.")]

    reasons: list[Reason] = []
    open_cells = set(lesson_cells)
    grades = {grade.id: grade for grade in snapshot.grades}
    sections = {section.id: section for section in snapshot.sections}
    subjects = {subject.id: subject for subject in snapshot.subjects}
    teachers = {teacher.id: teacher for teacher in snapshot.teachers}
    requirements = {requirement.id: requirement for requirement in snapshot.requirements}

    def label(requirement) -> str:
        return f"{subjects[requirement.subject_id].name} for {sections[requirement.section_id].name}"

    # Each section's subjects must fill its week exactly.
    needed_by_section: dict[str, int] = defaultdict(int)
    has_subjects: set[str] = set()
    for requirement in snapshot.requirements:
        needed_by_section[requirement.section_id] += requirement.periods_per_week
        has_subjects.add(requirement.section_id)
    for section in snapshot.sections:
        if section.id not in has_subjects:
            reasons.append(Reason(code="section_without_subjects", message=f"{section.name} has no subjects.",
                                  section_id=section.id))
            continue
        week = section_week_size(snapshot, section.id)
        needed = needed_by_section[section.id]
        if needed > week:
            reasons.append(Reason(code="over_allocated", section_id=section.id, needed=needed, available=week,
                                  message=f"{section.name} needs {_plural(needed, 'period')}; its week has {week}."))
        elif needed < week:
            reasons.append(Reason(code="under_allocated", section_id=section.id, needed=needed, available=week,
                                  message=f"{section.name} has {needed} of {week} periods filled. "
                                          f"Add {_plural(week - needed, 'period')} to its subjects."))

    # Every allocation has a teacher approved for the subject at that grade.
    assigned: dict[str, int] = defaultdict(int)
    for requirement in snapshot.requirements:
        section = sections[requirement.section_id]
        subject = subjects[requirement.subject_id]
        if requirement.teacher_id is None:
            reasons.append(Reason(code="teacher_missing", message=f"{label(requirement)} has no teacher.",
                                  section_id=section.id, subject_id=subject.id))
            continue
        teacher = teachers[requirement.teacher_id]
        assigned[teacher.id] += requirement.periods_per_week
        grade = grades[section.grade_id]
        if not any(entry.subject_id == subject.id and entry.min_level <= grade.level <= entry.max_level
                   for entry in teacher.eligibility):
            reasons.append(Reason(code="teacher_not_eligible", teacher_id=teacher.id, subject_id=subject.id,
                                  section_id=section.id,
                                  message=f"{teacher.name} is not approved for {subject.name} in {grade.name}."))

    # A teacher's assigned periods against the weekly limit, the periods the
    # teacher is free, and what the daily limit allows.
    busy: dict[str, set[Cell]] = defaultdict(set)
    for teacher in snapshot.teachers:
        busy[teacher.id].update((slot.weekday, slot.ordinal) for slot in teacher.unavailable)
    for activity in snapshot.activities:
        for teacher_id in activity.teacher_ids:
            busy[teacher_id].add((activity.weekday, activity.ordinal))
    for teacher in snapshot.teachers:
        load = assigned.get(teacher.id, 0)
        if not load:
            continue
        free = open_cells - busy[teacher.id]
        if teacher.max_periods_per_week is not None and load > teacher.max_periods_per_week:
            reasons.append(Reason(
                code="teacher_overbooked", teacher_id=teacher.id, needed=load,
                available=teacher.max_periods_per_week,
                message=f"{teacher.name} is assigned {_plural(load, 'period')}; the limit is "
                        f"{teacher.max_periods_per_week} a week."))
            continue
        if load > len(free):
            reasons.append(Reason(
                code="teacher_overbooked", teacher_id=teacher.id, needed=load, available=len(free),
                message=f"{teacher.name} is assigned {_plural(load, 'period')} but is free for only "
                        f"{_plural(len(free), 'period')} in the week."))
            continue
        if teacher.max_periods_per_day is not None:
            allowed = sum(min(teacher.max_periods_per_day, sum(1 for cell in free if cell[0] == day.weekday))
                          for day in snapshot.days)
            if load > allowed:
                reasons.append(Reason(
                    code="teacher_overbooked", teacher_id=teacher.id, needed=load, available=allowed,
                    message=f"{teacher.name} is assigned {_plural(load, 'period')}; a limit of "
                            f"{teacher.max_periods_per_day} a day allows {allowed} in the week."))

    # Double periods need two periods that touch.
    if not any(is_adjacent(day, period.ordinal) for day in snapshot.days for period in day.periods):
        for requirement in snapshot.requirements:
            if requirement.double_periods_per_week:
                reasons.append(Reason(
                    code="double_impossible", section_id=requirement.section_id, subject_id=requirement.subject_id,
                    message=f"{label(requirement)} needs a double period, but no two periods are next to each "
                            "other on any school day."))

    reasons.extend(_room_reasons(snapshot, subjects, open_cells))
    reasons.extend(_lock_reasons(snapshot, requirements, subjects, sections, label))
    return reasons


def _room_reasons(snapshot: Snapshot, subjects: dict, open_cells: set[Cell]) -> list[Reason]:
    reasons: list[Reason] = []
    rooms_of_kind: dict[str, list[str]] = defaultdict(list)
    for room in snapshot.rooms:
        rooms_of_kind[room.kind].append(room.id)
    taken: dict[str, set[Cell]] = defaultdict(set)
    for activity in snapshot.activities:
        if activity.room_id is not None:
            taken[activity.room_id].add((activity.weekday, activity.ordinal))

    periods_needed: dict[str, int] = defaultdict(int)
    doubles_needed: dict[str, int] = defaultdict(int)
    reported: set[tuple[str, str]] = set()
    for requirement in snapshot.requirements:
        kind = requirement.room_kind
        if kind is None:
            continue
        if requirement.room_for == "doubles" and not requirement.double_periods_per_week:
            continue
        if not rooms_of_kind.get(kind):
            if (requirement.subject_id, kind) not in reported:
                reported.add((requirement.subject_id, kind))
                reasons.append(Reason(
                    code="room_kind_missing", subject_id=requirement.subject_id,
                    message=f"{subjects[requirement.subject_id].name} needs {with_article(kind_label(kind))}; "
                            "the school has none."))
            continue
        doubles_needed[kind] += requirement.double_periods_per_week
        periods_needed[kind] += (requirement.periods_per_week if requirement.room_for == "all"
                                 else 2 * requirement.double_periods_per_week)

    for kind, needed in periods_needed.items():
        name = _plural_label(kind_label(kind))
        name = name[:1].upper() + name[1:]
        supply = sum(len(open_cells - taken[room_id]) for room_id in rooms_of_kind[kind])
        if needed > supply:
            reasons.append(Reason(code="room_supply", needed=needed, available=supply,
                                  message=f"{name} are needed for {_plural(needed, 'period')}; {supply} "
                                          f"{'exists' if supply == 1 else 'exist'}."))
            continue
        pairs = len(rooms_of_kind[kind]) * sum(_disjoint_pairs(day) for day in snapshot.days)
        if doubles_needed[kind] > pairs:
            reasons.append(Reason(code="room_supply", needed=doubles_needed[kind], available=pairs,
                                  message=f"{name} are needed for {_plural(doubles_needed[kind], 'double period')}; "
                                          f"{pairs} {'fits' if pairs == 1 else 'fit'} in the week."))
    return reasons


def _lock_reasons(snapshot: Snapshot, requirements: dict, subjects: dict, sections: dict, label) -> list[Reason]:
    """A locked lesson must itself pass every rule, alone and next to the other locks."""
    if not snapshot.locked:
        return []
    reasons: list[Reason] = []
    lessons: list[Lesson] = []
    room_left_open: set[int] = set()
    for index, lock in enumerate(snapshot.locked):
        requirement = requirements[lock.requirement_id]
        needs_kind = requirement.room_kind is not None and (requirement.room_for == "all" or lock.length == 2)
        room_id = lock.room_id
        if room_id is None:
            if needs_kind:
                room_left_open.add(index)      # the search picks a room of the kind
            else:
                room_id = sections[requirement.section_id].home_room_id
        lessons.append(Lesson(requirement_id=requirement.id, section_id=requirement.section_id,
                              subject_id=requirement.subject_id, teacher_id=requirement.teacher_id,
                              room_id=room_id, weekday=lock.weekday, ordinal=lock.ordinal,
                              length=lock.length, locked=True))

    def lesson_name(requirement) -> str:
        return f"{subjects[requirement.subject_id].name} lesson for {sections[requirement.section_id].name}"

    for violation in validate(snapshot, lessons, complete=False):
        if violation.code in ("teacher_missing", "teacher_not_eligible"):
            continue                           # reported once, as their own reasons
        index = violation.lesson_index
        if index is None:
            reasons.append(Reason(code="lock_invalid", section_id=violation.section_id,
                                  teacher_id=violation.teacher_id,
                                  message=f"The locked lessons break a rule: {violation.message}"))
            continue
        if violation.code == "room_missing" and index in room_left_open:
            continue
        lock = snapshot.locked[index]
        requirement = requirements[lock.requirement_id]
        where = period_name(snapshot, lock.weekday, lock.ordinal)
        reasons.append(Reason(code="lock_invalid", section_id=requirement.section_id,
                              subject_id=requirement.subject_id,
                              message=f"The locked {lesson_name(requirement)} on {where} breaks a rule: "
                                      f"{violation.message}"))

    locked_singles: dict[str, int] = defaultdict(int)
    locked_doubles: dict[str, int] = defaultdict(int)
    for lock in snapshot.locked:
        (locked_doubles if lock.length == 2 else locked_singles)[lock.requirement_id] += 1
    for requirement in snapshot.requirements:
        for count, allowed, word in ((locked_doubles[requirement.id], requirement.double_periods_per_week,
                                      "double period"),
                                     (locked_singles[requirement.id], requirement.singles, "single period")):
            if count > allowed:
                name = f"{subjects[requirement.subject_id].name} lessons for {sections[requirement.section_id].name}"
                verb = "is" if count == 1 else "are"
                reasons.append(Reason(
                    code="lock_invalid", section_id=requirement.section_id, subject_id=requirement.subject_id,
                    message=f"The locked {name} break a rule: {_plural(count, word)} {verb} locked, but "
                            f"{label(requirement)} has {allowed} a week."))
    return reasons
