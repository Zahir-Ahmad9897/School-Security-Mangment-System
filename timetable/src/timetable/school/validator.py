"""The one checker for school timetables.

``validate`` reads a snapshot and a list of lessons and reports every rule a
lesson breaks. Generation, manual editing and the publication check all go
through it. It is written from the rules table of the engine contract and
shares no rule code with the solver, so a mistake in the search cannot hide
behind the same mistake here.
"""
from __future__ import annotations

from collections import defaultdict
from math import ceil
from typing import Optional

from timetable.school.model import Activity, Lesson, Requirement, Snapshot, Violation
from timetable.school.periods import is_adjacent, period_name, weekday_name

# Code -> number in the school rules list (None: not one of the numbered rules).
RULES: dict[str, Optional[int]] = {
    "outside_day": 1,
    "in_break": 2,
    "section_incomplete": 3,
    "allocation_mismatch": 5,
    "section_clash": 6,
    "teacher_clash": 7,
    "teacher_missing": 8,
    "teacher_not_eligible": 8,
    "teacher_unavailable": 9,
    "room_missing": 10,
    "room_unsuitable": 10,
    "room_clash": 10,
    "activity_clash": 11,
    "locked_moved": 11,
    "invalid_double": 12,
    "teacher_overload_day": 13,
    "teacher_overload_week": 13,
    "teacher_consecutive": 13,
    "distribution": 14,
    "unknown_reference": None,
}

Cell = tuple[int, int]  # (weekday, ordinal)


def kind_label(kind: str) -> str:
    return kind.replace("_", " ").strip() or "room"


def with_article(label: str) -> str:
    return f"{'an' if label[:1].lower() in 'aeiou' else 'a'} {label}"


def _join(names: list[str]) -> str:
    unique = list(dict.fromkeys(names))
    if len(unique) == 1:
        return unique[0]
    return f"{', '.join(unique[:-1])} and {unique[-1]}"


class _Placed:
    """A lesson whose allocation is known, with the periods it occupies."""

    def __init__(self, index: int, lesson: Lesson, requirement: Requirement,
                 teacher_id: Optional[str], room_id: Optional[str], cells: list[Cell]):
        self.index = index
        self.lesson = lesson
        self.requirement = requirement
        self.section_id = requirement.section_id
        self.teacher_id = teacher_id
        self.room_id = room_id
        self.cells = cells


class _Check:
    def __init__(self, snapshot: Snapshot, lessons: list[Lesson]):
        self.snapshot = snapshot
        self.lessons = lessons
        self.found: list[Violation] = []
        self.days = {day.weekday: day for day in snapshot.days}
        self.periods = {(day.weekday, period.ordinal): period for day in snapshot.days for period in day.periods}
        self.grades = {grade.id: grade for grade in snapshot.grades}
        self.sections = {section.id: section for section in snapshot.sections}
        self.subjects = {subject.id: subject for subject in snapshot.subjects}
        self.teachers = {teacher.id: teacher for teacher in snapshot.teachers}
        self.rooms = {room.id: room for room in snapshot.rooms}
        self.requirements = {requirement.id: requirement for requirement in snapshot.requirements}
        self.section_activities: dict[tuple[str, Cell], Activity] = {}
        self.teacher_activities: dict[tuple[str, Cell], Activity] = {}
        self.room_activities: dict[tuple[str, Cell], Activity] = {}
        for activity in snapshot.activities:
            cell = (activity.weekday, activity.ordinal)
            for section_id in activity.section_ids:
                self.section_activities.setdefault((section_id, cell), activity)
            for teacher_id in activity.teacher_ids:
                # A lesson collides with every activity of its teacher; keep the
                # one with sections first so it is reported as an activity clash.
                current = self.teacher_activities.get((teacher_id, cell))
                if current is None or (not current.section_ids and activity.section_ids):
                    self.teacher_activities[(teacher_id, cell)] = activity
            if activity.room_id is not None:
                self.room_activities.setdefault((activity.room_id, cell), activity)
        self.unavailable = {(teacher.id, (slot.weekday, slot.ordinal))
                            for teacher in snapshot.teachers for slot in teacher.unavailable}
        self.placed: list[_Placed] = []

    # -- helpers ------------------------------------------------------------

    def add(self, code: str, message: str, **where) -> None:
        self.found.append(Violation(code=code, rule=RULES[code], message=message, **where))

    def where(self, cell: Cell) -> str:
        return period_name(self.snapshot, cell[0], cell[1])

    def subject_name(self, requirement: Requirement) -> str:
        return self.subjects[requirement.subject_id].name

    def section_name(self, section_id: str) -> str:
        return self.sections[section_id].name

    def label(self, requirement: Requirement) -> str:
        return f"{self.subject_name(requirement)} for {self.section_name(requirement.section_id)}"

    def lesson_label(self, requirement: Requirement) -> str:
        return f"{self.subject_name(requirement)} lesson for {self.section_name(requirement.section_id)}"

    # -- rules --------------------------------------------------------------

    def run(self, complete: bool) -> list[Violation]:
        for index, lesson in enumerate(self.lessons):
            self.check_lesson(index, lesson)
        self.check_clashes()
        self.check_teachers_of_requirements()
        self.check_distribution()
        self.check_workload()
        self.check_locks()
        if complete:
            self.check_allocation()
            self.check_coverage()
        return self.found

    def check_lesson(self, index: int, lesson: Lesson) -> None:
        start = (lesson.weekday, lesson.ordinal)
        requirement = self.requirements.get(lesson.requirement_id)
        if requirement is None:
            self.add("unknown_reference",
                     f"The lesson on {self.where(start)} belongs to a subject allocation that is not in this "
                     "school year.", lesson_index=index, weekday=lesson.weekday, ordinal=lesson.ordinal)
            return
        section_id = requirement.section_id
        label = self.label(requirement)
        taught = self.lesson_label(requirement)
        at = dict(lesson_index=index, section_id=section_id, weekday=lesson.weekday, ordinal=lesson.ordinal)

        # References: every id exists and agrees with the lesson's allocation.
        if lesson.section_id != section_id:
            self.add("unknown_reference",
                     f"The {self.subject_name(requirement)} lesson on {self.where(start)} is filed under another "
                     f"section, but its allocation belongs to {self.section_name(section_id)}.", **at)
        if lesson.subject_id != requirement.subject_id:
            self.add("unknown_reference",
                     f"The lesson for {self.section_name(section_id)} on {self.where(start)} is filed under another "
                     f"subject, but its allocation is {self.subject_name(requirement)}.", **at)
        teacher_id = lesson.teacher_id if lesson.teacher_id in self.teachers else None
        if lesson.teacher_id is not None and teacher_id is None:
            self.add("unknown_reference",
                     f"The {taught} on {self.where(start)} names a teacher who is not in the school's list.",
                     **at)
        elif requirement.teacher_id is not None and lesson.teacher_id != requirement.teacher_id:
            assigned = self.teachers[requirement.teacher_id].name
            given = f"is given to {self.teachers[teacher_id].name}" if teacher_id else "has no teacher"
            self.add("unknown_reference",
                     f"The {taught} on {self.where(start)} {given}, but {label} is assigned to {assigned}.",
                     **at)
        room_known = lesson.room_id is None or lesson.room_id in self.rooms
        if not room_known:
            self.add("unknown_reference",
                     f"The {taught} on {self.where(start)} names a room that is not in the school's list.",
                     **at)

        # Rule 1: a school day and a period of that day.
        day = self.days.get(lesson.weekday)
        if day is None:
            self.add("outside_day",
                     f"The {taught} is on {weekday_name(lesson.weekday)}, which is not a school day.", **at)
            return
        period = self.periods.get(start)
        if period is None:
            self.add("outside_day",
                     f"The {taught} is in period {lesson.ordinal} on {weekday_name(lesson.weekday)}, which is "
                     "not in that day's bell schedule.", **at)
            return

        cells = [start]
        if period.kind != "lesson":
            # Rule 2.
            self.add("in_break", f"The {taught} is in a break: {self.where(start)}.", **at)
        elif lesson.length == 2:
            # Rule 12: the next ordinal is a lesson period that follows directly.
            if not is_adjacent(day, lesson.ordinal):
                self.add("invalid_double",
                         f"The double {taught} cannot start on {self.where(start)}: the next period does "
                         "not follow it directly.", **at)
        if lesson.length == 2 and (lesson.weekday, lesson.ordinal + 1) in self.periods:
            cells.append((lesson.weekday, lesson.ordinal + 1))

        room_id = lesson.room_id if room_known else None
        if room_known:
            self.check_room(lesson, requirement, label, start, at)
        placed = _Placed(index, lesson, requirement, teacher_id, room_id, cells)
        self.placed.append(placed)
        self.check_busy(placed, label, at)

    def check_room(self, lesson: Lesson, requirement: Requirement, label: str, start: Cell, at: dict) -> None:
        """Rule 10: a room of the needed kind, else the home room, else none."""
        room = self.rooms.get(lesson.room_id) if lesson.room_id is not None else None
        needs_kind = requirement.room_kind is not None and (requirement.room_for == "all" or lesson.length == 2)
        if needs_kind:
            needed = with_article(kind_label(requirement.room_kind))
            if room is None:
                self.add("room_missing", f"{label} on {self.where(start)} needs {needed} and has no room.", **at)
            elif room.kind != requirement.room_kind:
                self.add("room_unsuitable",
                         f"{label} on {self.where(start)} needs {needed}; {room.name} is "
                         f"{with_article(kind_label(room.kind))}.", room_id=room.id, **at)
            return
        home_id = self.sections[requirement.section_id].home_room_id
        if home_id is None:
            if room is not None:
                self.add("room_unsuitable",
                         f"{label} on {self.where(start)} does not need a room but is placed in {room.name}.",
                         room_id=room.id, **at)
            return
        home = self.rooms[home_id]
        if room is None:
            self.add("room_missing",
                     f"{label} on {self.where(start)} should be in the section's home room, {home.name}, and has "
                     "no room.", **at)
        elif room.id != home_id:
            self.add("room_unsuitable",
                     f"{label} on {self.where(start)} should be in the section's home room, {home.name}, not in "
                     f"{room.name}.", room_id=room.id, **at)

    def check_busy(self, placed: _Placed, label: str, at: dict) -> None:
        """Rules 9 and 11: unavailable periods, duties and fixed activities."""
        section_name = self.section_name(placed.section_id)
        subject = self.subject_name(placed.requirement)
        for cell in placed.cells:
            here = dict(at, weekday=cell[0], ordinal=cell[1])
            activity = self.section_activities.get((placed.section_id, cell))
            if activity is not None:
                self.add("activity_clash",
                         f"{section_name} has {activity.name} on {self.where(cell)} and cannot have {subject} then.",
                         **here)
            if placed.teacher_id is not None:
                teacher = self.teachers[placed.teacher_id]
                if (teacher.id, cell) in self.unavailable:
                    self.add("teacher_unavailable",
                             f"{teacher.name} is not available on {self.where(cell)} but teaches {subject} to "
                             f"{section_name} then.", teacher_id=teacher.id, **here)
                duty = self.teacher_activities.get((teacher.id, cell))
                if duty is not None and not duty.section_ids:
                    self.add("teacher_unavailable",
                             f"{teacher.name} has {duty.name} on {self.where(cell)} and cannot teach "
                             f"{section_name} then.", teacher_id=teacher.id, **here)
                elif duty is not None and duty is not activity:
                    self.add("activity_clash",
                             f"{teacher.name} is at {duty.name} on {self.where(cell)} and cannot teach "
                             f"{section_name} then.", teacher_id=teacher.id, **here)
            if placed.room_id is not None:
                used = self.room_activities.get((placed.room_id, cell))
                if used is not None and used is not activity:
                    room = self.rooms[placed.room_id]
                    self.add("activity_clash",
                             f"{room.name} is used for {used.name} on {self.where(cell)} and cannot hold {label} "
                             "then.", room_id=room.id, **here)

    def check_clashes(self) -> None:
        """Rules 6, 7 and 10: one lesson per section, teacher and room in a period."""
        by_section: dict[tuple[str, Cell], list[_Placed]] = defaultdict(list)
        by_teacher: dict[tuple[str, Cell], list[_Placed]] = defaultdict(list)
        by_room: dict[tuple[str, Cell], list[_Placed]] = defaultdict(list)
        for placed in self.placed:
            for cell in placed.cells:
                by_section[(placed.section_id, cell)].append(placed)
                if placed.teacher_id is not None:
                    by_teacher[(placed.teacher_id, cell)].append(placed)
                if placed.room_id is not None:
                    by_room[(placed.room_id, cell)].append(placed)

        for (section_id, cell), group in by_section.items():
            if len(group) > 1:
                subjects = _join([self.subject_name(item.requirement) for item in group])
                detail = (f"has {subjects} at the same time" if " and " in subjects
                          else f"has two {subjects} lessons at the same time")
                self.add("section_clash", f"{self.section_name(section_id)} {detail}: {self.where(cell)}.",
                         lesson_index=group[1].index, section_id=section_id, weekday=cell[0], ordinal=cell[1])
        for (teacher_id, cell), group in by_teacher.items():
            if len(group) > 1:
                name = self.teachers[teacher_id].name
                sections = [self.section_name(item.section_id) for item in group]
                if len(set(sections)) == 1:
                    detail = f"has two lessons with {sections[0]} at the same time"
                else:
                    detail = f"teaches {_join(sections)} at the same time"
                self.add("teacher_clash", f"{name} {detail}: {self.where(cell)}.",
                         lesson_index=group[1].index, teacher_id=teacher_id, weekday=cell[0], ordinal=cell[1])
        for (room_id, cell), group in by_room.items():
            if len(group) > 1:
                sections = [self.section_name(item.section_id) for item in group]
                if len(set(sections)) == 1:
                    detail = f"holds two lessons of {sections[0]} at the same time"
                else:
                    detail = f"is used by {_join(sections)} at the same time"
                self.add("room_clash", f"{self.rooms[room_id].name} {detail}: {self.where(cell)}.",
                         lesson_index=group[1].index, room_id=room_id, weekday=cell[0], ordinal=cell[1])

    def check_teachers_of_requirements(self) -> None:
        """Rule 8: every allocation has a teacher approved for the subject at that grade."""
        for requirement in self.snapshot.requirements:
            section = self.sections[requirement.section_id]
            if requirement.teacher_id is None:
                self.add("teacher_missing", f"{self.label(requirement)} has no teacher.", section_id=section.id)
                continue
            teacher = self.teachers[requirement.teacher_id]
            grade = self.grades[section.grade_id]
            approved = any(entry.subject_id == requirement.subject_id
                           and entry.min_level <= grade.level <= entry.max_level
                           for entry in teacher.eligibility)
            if not approved:
                self.add("teacher_not_eligible",
                         f"{teacher.name} is not approved for {self.subject_name(requirement)} in {grade.name}.",
                         section_id=section.id, teacher_id=teacher.id)

    def check_distribution(self) -> None:
        """Rule 14: a spread subject is as even across the days as the week allows."""
        school_days = len(self.snapshot.days)
        per_day: dict[tuple[str, int], int] = defaultdict(int)
        for placed in self.placed:
            per_day[(placed.requirement.id, placed.lesson.weekday)] += 1
        for (requirement_id, weekday), count in per_day.items():
            requirement = self.requirements[requirement_id]
            if requirement.distribution != "spread" or not school_days:
                continue
            limit = ceil(requirement.units / school_days)
            if count > limit:
                self.add("distribution",
                         f"{self.label(requirement)} has {count} lessons on {weekday_name(weekday)}; spread across "
                         f"the week it may have {limit} a day.",
                         section_id=requirement.section_id, weekday=weekday)

    def check_workload(self) -> None:
        """Rule 13: periods a day, periods a week and periods in a row."""
        taught: dict[str, set[Cell]] = defaultdict(set)
        for placed in self.placed:
            if placed.teacher_id is None:
                continue
            for cell in placed.cells:
                if self.periods[cell].kind == "lesson":
                    taught[placed.teacher_id].add(cell)
        for teacher in self.snapshot.teachers:
            cells = taught.get(teacher.id)
            if not cells:
                continue
            if teacher.max_periods_per_week is not None and len(cells) > teacher.max_periods_per_week:
                self.add("teacher_overload_week",
                         f"{teacher.name} teaches {len(cells)} periods in the week; the limit is "
                         f"{teacher.max_periods_per_week}.", teacher_id=teacher.id)
            for day in self.snapshot.days:
                today = [period for period in day.periods if (day.weekday, period.ordinal) in cells]
                if teacher.max_periods_per_day is not None and len(today) > teacher.max_periods_per_day:
                    self.add("teacher_overload_day",
                             f"{teacher.name} teaches {len(today)} periods on {weekday_name(day.weekday)}; the "
                             f"limit is {teacher.max_periods_per_day} a day.",
                             teacher_id=teacher.id, weekday=day.weekday)
                if teacher.max_consecutive_periods is None:
                    continue
                longest = run = 0
                previous = None
                for period in day.periods:
                    if (day.weekday, period.ordinal) not in cells:
                        # A free period or a break ends the run.
                        run, previous = 0, None
                        continue
                    follows = previous is not None and period.start_minute == previous.end_minute
                    run = run + 1 if follows else 1
                    longest = max(longest, run)
                    previous = period
                if longest > teacher.max_consecutive_periods:
                    self.add("teacher_consecutive",
                             f"{teacher.name} teaches {longest} periods in a row on {weekday_name(day.weekday)}; "
                             f"the limit is {teacher.max_consecutive_periods}.",
                             teacher_id=teacher.id, weekday=day.weekday)

    def check_locks(self) -> None:
        """Rule 11: a locked lesson is exactly where the lock says."""
        for lock in self.snapshot.locked:
            kept = any(lesson.requirement_id == lock.requirement_id and lesson.weekday == lock.weekday
                       and lesson.ordinal == lock.ordinal and lesson.length == lock.length
                       and (lock.room_id is None or lesson.room_id == lock.room_id)
                       for lesson in self.lessons)
            if kept:
                continue
            requirement = self.requirements[lock.requirement_id]
            cell = (lock.weekday, lock.ordinal)
            in_place = any(lesson.requirement_id == lock.requirement_id and lesson.weekday == lock.weekday
                           and lesson.ordinal == lock.ordinal and lesson.length == lock.length
                           for lesson in self.lessons)
            if in_place:
                message = (f"The locked {self.lesson_label(requirement)} on {self.where(cell)} is no longer in "
                           f"{self.rooms[lock.room_id].name}.")
            else:
                message = f"The locked {self.lesson_label(requirement)} is no longer on {self.where(cell)}."
            self.add("locked_moved", message, section_id=requirement.section_id,
                     weekday=lock.weekday, ordinal=lock.ordinal)

    def check_allocation(self) -> None:
        """Rule 5: the exact number of single and double periods of every allocation."""
        singles: dict[str, int] = defaultdict(int)
        doubles: dict[str, int] = defaultdict(int)
        for lesson in self.lessons:
            if lesson.length == 2:
                doubles[lesson.requirement_id] += 1
            else:
                singles[lesson.requirement_id] += 1
        for requirement in self.snapshot.requirements:
            have = (singles[requirement.id], doubles[requirement.id])
            need = (requirement.singles, requirement.double_periods_per_week)
            if have != need:
                self.add("allocation_mismatch",
                         f"{self.label(requirement)} has {have[0]} single and {have[1]} double periods; it needs "
                         f"{need[0]} single and {need[1]} double.", section_id=requirement.section_id)

    def check_coverage(self) -> None:
        """Rule 3: every lesson period of every school day is filled for every section."""
        filled = {(placed.section_id, cell) for placed in self.placed for cell in placed.cells}
        for section in self.snapshot.sections:
            for day in self.snapshot.days:
                for period in day.periods:
                    cell = (day.weekday, period.ordinal)
                    if period.kind != "lesson" or (section.id, cell) in filled:
                        continue
                    if (section.id, cell) in self.section_activities:
                        continue
                    self.add("section_incomplete", f"{section.name} has no lesson on {self.where(cell)}.",
                             section_id=section.id, weekday=cell[0], ordinal=cell[1])


def validate(snapshot: Snapshot, lessons: list[Lesson], complete: bool) -> list[Violation]:
    """Every rule the lessons break.

    With ``complete`` false, full coverage (rule 3) and the exact weekly
    allocation (rule 5) are not applied, because a draft being edited may be
    partly filled. Every other rule always applies.
    """
    return _Check(snapshot, lessons).run(complete)
