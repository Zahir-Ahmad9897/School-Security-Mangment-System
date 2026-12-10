"""Wire models of the school engine: snapshot, lesson, violation, reason.

Field names are snake_case and unknown fields are refused, so a misspelt limit
cannot be dropped without anyone noticing. Everything a rule needs is in the
snapshot; the engine reads no database.
"""
from __future__ import annotations

import re
from typing import Annotated, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

MAX_DAYS = 7
MAX_PERIODS_PER_DAY = 16
MAX_SECTIONS = 400
MAX_TEACHERS = 2000
MAX_ROOMS = 2000
MAX_REQUIREMENTS = 12000
MAX_WEEK_PERIODS = MAX_DAYS * MAX_PERIODS_PER_DAY
MIN_SEARCH_SECONDS = 5
MAX_SEARCH_SECONDS = 300
DEFAULT_SEARCH_SECONDS = 30

Id = Annotated[str, Field(min_length=1, max_length=64)]
Name = Annotated[str, Field(min_length=1, max_length=200)]
Weekday = Annotated[int, Field(ge=1, le=7)]
Ordinal = Annotated[int, Field(ge=1, le=99)]
Level = Annotated[int, Field(ge=-50, le=50)]

_CLOCK = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")


def clock_minutes(value: str) -> int:
    """Minutes after midnight of an ``HH:MM`` time."""
    match = _CLOCK.match(value)
    if not match:
        raise ValueError(f"'{value}' is not a time written as HH:MM, for example 08:00")
    return int(match.group(1)) * 60 + int(match.group(2))


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Period(_Strict):
    ordinal: Ordinal
    kind: Literal["lesson", "break"]
    name: Name
    starts_at: str
    ends_at: str

    @field_validator("starts_at", "ends_at")
    @classmethod
    def _clock(cls, value: str) -> str:
        clock_minutes(value)
        return value

    @model_validator(mode="after")
    def _ends_after_start(self) -> "Period":
        if clock_minutes(self.ends_at) <= clock_minutes(self.starts_at):
            raise ValueError(f"{self.name} must end after it starts ({self.starts_at} to {self.ends_at})")
        return self

    @property
    def start_minute(self) -> int:
        return clock_minutes(self.starts_at)

    @property
    def end_minute(self) -> int:
        return clock_minutes(self.ends_at)


class Day(_Strict):
    weekday: Weekday
    periods: list[Period] = Field(min_length=1, max_length=MAX_PERIODS_PER_DAY)

    @model_validator(mode="after")
    def _ordered(self) -> "Day":
        seen: set[int] = set()
        for period in self.periods:
            if period.ordinal in seen:
                raise ValueError(f"A day lists ordinal {period.ordinal} more than once")
            seen.add(period.ordinal)
        self.periods.sort(key=lambda period: period.ordinal)
        for earlier, later in zip(self.periods, self.periods[1:]):
            if later.start_minute < earlier.end_minute:
                raise ValueError(f"{later.name} starts before {earlier.name} ends")
        return self


class Year(_Strict):
    id: Id
    name: Name


class Grade(_Strict):
    id: Id
    name: Name
    level: Level


class Section(_Strict):
    id: Id
    name: Name
    grade_id: Id
    home_room_id: Optional[Id] = None


class Subject(_Strict):
    id: Id
    name: Name
    code: Optional[str] = Field(default=None, max_length=64)


class Eligibility(_Strict):
    subject_id: Id
    min_level: Level
    max_level: Level

    @model_validator(mode="after")
    def _range(self) -> "Eligibility":
        if self.max_level < self.min_level:
            raise ValueError("max_level cannot be below min_level")
        return self


class Slot(_Strict):
    weekday: Weekday
    ordinal: Ordinal


class Teacher(_Strict):
    id: Id
    name: Name
    eligibility: list[Eligibility] = Field(default_factory=list, max_length=500)
    unavailable: list[Slot] = Field(default_factory=list, max_length=MAX_WEEK_PERIODS)
    max_periods_per_day: Optional[int] = Field(default=None, ge=1, le=MAX_PERIODS_PER_DAY)
    max_consecutive_periods: Optional[int] = Field(default=None, ge=1, le=MAX_PERIODS_PER_DAY)
    max_periods_per_week: Optional[int] = Field(default=None, ge=1, le=MAX_WEEK_PERIODS)


class Room(_Strict):
    id: Id
    name: Name
    kind: Annotated[str, Field(min_length=1, max_length=64)]


class Requirement(_Strict):
    id: Id
    section_id: Id
    subject_id: Id
    teacher_id: Optional[Id] = None
    periods_per_week: int = Field(ge=1, le=MAX_WEEK_PERIODS)
    double_periods_per_week: int = Field(default=0, ge=0, le=MAX_WEEK_PERIODS // 2)
    distribution: Literal["spread", "allow_same_day"] = "spread"
    room_kind: Optional[Annotated[str, Field(min_length=1, max_length=64)]] = None
    room_for: Literal["all", "doubles"] = "all"

    @model_validator(mode="after")
    def _doubles_fit(self) -> "Requirement":
        if 2 * self.double_periods_per_week > self.periods_per_week:
            raise ValueError("double_periods_per_week counts two periods each and cannot exceed periods_per_week")
        return self

    @property
    def singles(self) -> int:
        return self.periods_per_week - 2 * self.double_periods_per_week

    @property
    def units(self) -> int:
        """Lessons in the week; a double is one unit."""
        return self.periods_per_week - self.double_periods_per_week


class Activity(_Strict):
    id: Id
    name: Name
    weekday: Weekday
    ordinal: Ordinal
    section_ids: list[Id] = Field(default_factory=list, max_length=MAX_SECTIONS)
    teacher_ids: list[Id] = Field(default_factory=list, max_length=MAX_TEACHERS)
    room_id: Optional[Id] = None


class Lock(_Strict):
    requirement_id: Id
    weekday: Weekday
    ordinal: Ordinal
    length: Literal[1, 2] = 1
    room_id: Optional[Id] = None


class Options(_Strict):
    seed: int = Field(default=0, ge=0, le=2 ** 31 - 1)
    search_seconds: int = Field(default=DEFAULT_SEARCH_SECONDS, ge=MIN_SEARCH_SECONDS, le=MAX_SEARCH_SECONDS)


def _unique(label: str, identifiers) -> set[str]:
    seen: set[str] = set()
    for identifier in identifiers:
        if identifier in seen:
            raise ValueError(f"{label} id {identifier} appears more than once")
        seen.add(identifier)
    return seen


class Snapshot(_Strict):
    version: Literal[1]
    year: Year
    days: list[Day] = Field(max_length=MAX_DAYS)
    grades: list[Grade] = Field(max_length=200)
    sections: list[Section] = Field(max_length=MAX_SECTIONS)
    subjects: list[Subject] = Field(max_length=2000)
    teachers: list[Teacher] = Field(max_length=MAX_TEACHERS)
    rooms: list[Room] = Field(default_factory=list, max_length=MAX_ROOMS)
    requirements: list[Requirement] = Field(max_length=MAX_REQUIREMENTS)
    activities: list[Activity] = Field(default_factory=list, max_length=2000)
    locked: list[Lock] = Field(default_factory=list, max_length=MAX_REQUIREMENTS * 4)
    options: Options = Field(default_factory=Options)

    @model_validator(mode="after")
    def _consistent(self) -> "Snapshot":
        weekdays: set[int] = set()
        for day in self.days:
            if day.weekday in weekdays:
                raise ValueError(f"The week lists weekday {day.weekday} more than once")
            weekdays.add(day.weekday)
        self.days.sort(key=lambda day: day.weekday)

        grades = _unique("Grade", (grade.id for grade in self.grades))
        sections = _unique("Section", (section.id for section in self.sections))
        subjects = _unique("Subject", (subject.id for subject in self.subjects))
        teachers = _unique("Teacher", (teacher.id for teacher in self.teachers))
        rooms = _unique("Room", (room.id for room in self.rooms))
        requirements = _unique("Requirement", (requirement.id for requirement in self.requirements))
        _unique("Activity", (activity.id for activity in self.activities))

        def known(owner: str, kind: str, identifier: Optional[str], pool: set[str]) -> None:
            if identifier is not None and identifier not in pool:
                raise ValueError(f"{owner} names {kind} {identifier}, which is not in the snapshot")

        for section in self.sections:
            known(f"Section {section.id}", "grade", section.grade_id, grades)
            known(f"Section {section.id}", "room", section.home_room_id, rooms)
        for requirement in self.requirements:
            owner = f"Requirement {requirement.id}"
            known(owner, "section", requirement.section_id, sections)
            known(owner, "subject", requirement.subject_id, subjects)
            known(owner, "teacher", requirement.teacher_id, teachers)
        for activity in self.activities:
            owner = f"Activity {activity.id}"
            for section_id in activity.section_ids:
                known(owner, "section", section_id, sections)
            for teacher_id in activity.teacher_ids:
                known(owner, "teacher", teacher_id, teachers)
            known(owner, "room", activity.room_id, rooms)
        placed: set[tuple[str, int, int]] = set()
        for lock in self.locked:
            known("A locked lesson", "requirement", lock.requirement_id, requirements)
            known("A locked lesson", "room", lock.room_id, rooms)
            key = (lock.requirement_id, lock.weekday, lock.ordinal)
            if key in placed:
                raise ValueError(f"Requirement {lock.requirement_id} is locked twice in the same period")
            placed.add(key)
        return self


class Lesson(_Strict):
    requirement_id: Id
    section_id: Id
    subject_id: Id
    teacher_id: Optional[Id] = None
    room_id: Optional[Id] = None
    weekday: Weekday
    ordinal: Ordinal
    length: Literal[1, 2] = 1
    locked: bool = False


class _Finding(BaseModel):
    def as_dict(self) -> dict:
        return self.model_dump(exclude_none=True)


class Violation(_Finding):
    """One broken rule. ``rule`` is the number in the school rules list."""
    code: str
    rule: Optional[int] = None
    message: str
    lesson_index: Optional[int] = None
    section_id: Optional[str] = None
    teacher_id: Optional[str] = None
    room_id: Optional[str] = None
    weekday: Optional[int] = None
    ordinal: Optional[int] = None

    def as_dict(self) -> dict:
        return {"rule": self.rule, **self.model_dump(exclude_none=True)}


class Reason(_Finding):
    """Why a week cannot be built, in words a school administrator can act on."""
    code: str
    message: str
    section_id: Optional[str] = None
    teacher_id: Optional[str] = None
    subject_id: Optional[str] = None
    needed: Optional[int] = None
    available: Optional[int] = None
    family: Optional[str] = None


SolveStatus = Literal["solved", "infeasible", "timed_out", "stopped"]


class SolveResult(BaseModel):
    status: SolveStatus
    lessons: list[Lesson] = Field(default_factory=list)
    elapsed_seconds: float = 0.0
    # When the first complete week was found; the rest of the time went into improving it.
    first_solution_seconds: Optional[float] = None
