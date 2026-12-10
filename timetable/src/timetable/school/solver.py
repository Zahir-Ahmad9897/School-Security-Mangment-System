"""CP-SAT search for a full school week.

One boolean per requirement, lesson length and legal start. The single (or
double) periods of one requirement are interchangeable, so they share their
booleans instead of getting one set each; the count per requirement fixes how
many are placed. Hard constraints are the rules of the engine contract in
complete mode. Every week the search returns is passed to the independent
validator first, and a week it rejects is raised as ``EngineFault``, never
returned (INV-TT-002).
"""
from __future__ import annotations

import os
import random
import time
from collections import defaultdict
from dataclasses import dataclass, field
from math import ceil
from typing import Callable, Optional

from ortools.sat.python import cp_model

from timetable.cancellation import GenerationStopped, interruptible, probe
from timetable.school.model import Lesson, Requirement, Snapshot, SolveResult, Violation
from timetable.school.periods import is_adjacent
from timetable.school.validator import validate

Cell = tuple[int, int]            # (weekday, ordinal)
StartKey = tuple[str, int, Cell]  # (requirement id, length, first period)

# Rule families that ``diagnose`` can switch off one at a time.
FAMILIES = ("teacher_limits", "teacher_availability", "distribution", "rooms", "locks")
# A search that already has a week ends when this long passes without a better one.
MIN_STALL_SECONDS = 2.0
STALL_SHARE_OF_BUDGET = 0.15


class EngineFault(RuntimeError):
    """The search produced a week that the validator rejects. Nothing is returned."""

    def __init__(self, violations: list[Violation]):
        super().__init__("The generated week failed its own check: "
                         + " ".join(violation.message for violation in violations[:3]))
        self.violations = violations


def worker_count(requested: Optional[int]) -> int:
    """CP-SAT threads for one search, capped by ``TIMETABLE_MAX_SOLVER_WORKERS``."""
    configured = os.getenv("TIMETABLE_MAX_SOLVER_WORKERS", "").strip()
    try:
        cap = int(configured) if configured else min(8, os.cpu_count() or 1)
    except ValueError:
        cap = min(8, os.cpu_count() or 1)
    cap = max(1, cap)
    return max(1, min(requested or cap, cap))


@dataclass
class Outcome:
    """Result of one search, before the validator has seen it."""
    status: str                                   # solved, infeasible, timed_out, stopped
    lessons: list[Lesson] = field(default_factory=list)
    first_solution_seconds: Optional[float] = None


class _Progress(cp_model.CpSolverSolutionCallback):
    def __init__(self):
        super().__init__()
        self.started = time.monotonic()
        self.first: Optional[float] = None
        self.latest: Optional[float] = None

    def on_solution_callback(self):
        now = time.monotonic()
        if self.first is None:
            self.first = now
        self.latest = now


class _Week:
    """The CP-SAT model of one snapshot, with some rule families optionally switched off."""

    def __init__(self, snapshot: Snapshot, relax: frozenset[str], seed: int):
        self.snapshot = snapshot
        self.relax = relax
        self.model = cp_model.CpModel()
        self.possible = True
        self.sections = {section.id: section for section in snapshot.sections}
        self.grades = {grade.id: grade for grade in snapshot.grades}
        self.teachers = {teacher.id: teacher for teacher in snapshot.teachers}
        self.starts: dict[StartKey, cp_model.IntVar] = {}
        self.room_choice: dict[StartKey, dict[str, cp_model.IntVar]] = {}
        self.fixed_room: dict[StartKey, Optional[str]] = {}
        self.locked_keys: set[StartKey] = set()
        self._grid()
        self._blocked()
        # The seed decides the order in which the model is written down, which
        # together with CP-SAT's own seed gives another week for another seed.
        order = list(snapshot.requirements)
        random.Random(seed).shuffle(order)
        self._starts(order)
        self._sections()
        self._teachers()
        self._distribution()
        self._rooms()
        self._locks()

    # -- the week grid ------------------------------------------------------

    def _grid(self) -> None:
        self.lesson_cells: list[Cell] = []
        self.day_cells: dict[int, list[Cell]] = {}
        self.next_cell: dict[Cell, Cell] = {}     # first period of a legal double -> its second period
        for day in self.snapshot.days:
            cells = [(day.weekday, period.ordinal) for period in day.periods if period.kind == "lesson"]
            self.day_cells[day.weekday] = cells
            self.lesson_cells.extend(cells)
            for weekday, ordinal in cells:
                if is_adjacent(day, ordinal):
                    self.next_cell[(weekday, ordinal)] = (weekday, ordinal + 1)

    def _blocked(self) -> None:
        self.section_blocked: dict[str, set[Cell]] = defaultdict(set)
        self.teacher_blocked: dict[str, set[Cell]] = defaultdict(set)
        self.room_blocked: dict[str, set[Cell]] = defaultdict(set)
        free_teachers = "teacher_availability" in self.relax
        for activity in self.snapshot.activities:
            cell = (activity.weekday, activity.ordinal)
            for section_id in activity.section_ids:
                self.section_blocked[section_id].add(cell)
            is_duty = not activity.section_ids
            if not (is_duty and free_teachers):
                for teacher_id in activity.teacher_ids:
                    self.teacher_blocked[teacher_id].add(cell)
            if activity.room_id is not None and "rooms" not in self.relax:
                self.room_blocked[activity.room_id].add(cell)
        if not free_teachers:
            for teacher in self.snapshot.teachers:
                self.teacher_blocked[teacher.id].update((slot.weekday, slot.ordinal) for slot in teacher.unavailable)

    def _eligible(self, requirement: Requirement) -> bool:
        if requirement.teacher_id is None:
            return False
        level = self.grades[self.sections[requirement.section_id].grade_id].level
        return any(entry.subject_id == requirement.subject_id and entry.min_level <= level <= entry.max_level
                   for entry in self.teachers[requirement.teacher_id].eligibility)

    # -- variables ----------------------------------------------------------

    def _starts(self, order: list[Requirement]) -> None:
        use_rooms = "rooms" not in self.relax
        rooms_of_kind: dict[str, list[str]] = defaultdict(list)
        for room in self.snapshot.rooms:
            rooms_of_kind[room.kind].append(room.id)
        self.section_cover: dict[tuple[str, Cell], list] = defaultdict(list)
        self.teacher_cover: dict[tuple[str, Cell], list] = defaultdict(list)   # (variable, section id)
        self.room_cover: dict[tuple[str, Cell], list] = defaultdict(list)      # (variable, section id)
        self.day_starts: dict[tuple[str, int], list] = defaultdict(list)
        self.ordinal_starts: dict[tuple[str, int], list] = defaultdict(list)
        for requirement in order:
            if not self._eligible(requirement):
                # No week can satisfy rule 8 for this requirement.
                self.possible = False
                continue
            section = self.sections[requirement.section_id]
            teacher_id = requirement.teacher_id
            for length, count in ((1, requirement.singles), (2, requirement.double_periods_per_week)):
                if not count:
                    continue
                needs_kind = use_rooms and requirement.room_kind is not None and (
                    requirement.room_for == "all" or length == 2)
                home = section.home_room_id if use_rooms and not needs_kind else None
                created = []
                for cell in self.lesson_cells:
                    covered = [cell]
                    if length == 2:
                        if cell not in self.next_cell:
                            continue
                        covered.append(self.next_cell[cell])
                    if any(item in self.section_blocked[section.id] for item in covered):
                        continue
                    if any(item in self.teacher_blocked[teacher_id] for item in covered):
                        continue
                    if home is not None and any(item in self.room_blocked[home] for item in covered):
                        continue
                    candidates: list[str] = []
                    if needs_kind:
                        candidates = [room_id for room_id in rooms_of_kind[requirement.room_kind]
                                      if not any(item in self.room_blocked[room_id] for item in covered)]
                        if not candidates:
                            continue
                    key = (requirement.id, length, cell)
                    start = self.model.NewBoolVar(f"x_{requirement.id}_{length}_{cell[0]}_{cell[1]}")
                    self.starts[key] = start
                    self.fixed_room[key] = home
                    created.append(start)
                    self.day_starts[(requirement.id, cell[0])].append(start)
                    self.ordinal_starts[(requirement.id, cell[1])].append(start)
                    for item in covered:
                        self.section_cover[(section.id, item)].append(start)
                        self.teacher_cover[(teacher_id, item)].append((start, section.id))
                    if needs_kind:
                        if len(candidates) == 1:
                            choice = {candidates[0]: start}
                        else:
                            choice = {room_id: self.model.NewBoolVar(f"z_{requirement.id}_{length}_{cell[0]}_"
                                                                     f"{cell[1]}_{room_id}")
                                      for room_id in candidates}
                            self.model.Add(sum(choice.values()) == start)
                        self.room_choice[key] = choice
                        for room_id, chosen in choice.items():
                            for item in covered:
                                self.room_cover[(room_id, item)].append((chosen, section.id))
                    elif home is not None:
                        for item in covered:
                            self.room_cover[(home, item)].append((start, section.id))
                if len(created) < count:
                    self.possible = False
                else:
                    # Rule 5: the exact number of single and double periods.
                    self.model.Add(sum(created) == count)

    # -- hard constraints ---------------------------------------------------

    def _sections(self) -> None:
        """Rules 3 and 6: every open period of a section holds exactly one lesson."""
        for section in self.snapshot.sections:
            for cell in self.lesson_cells:
                if cell in self.section_blocked[section.id]:
                    continue
                covering = self.section_cover.get((section.id, cell))
                if not covering:
                    self.possible = False
                    continue
                self.model.AddExactlyOne(covering)

    def _teachers(self) -> None:
        """Rules 7 and 13."""
        limits = "teacher_limits" not in self.relax
        assigned: dict[str, int] = defaultdict(int)
        for requirement in self.snapshot.requirements:
            if requirement.teacher_id is not None:
                assigned[requirement.teacher_id] += requirement.periods_per_week
        for teacher in self.snapshot.teachers:
            if not assigned.get(teacher.id):
                continue
            for cell in self.lesson_cells:
                covering = self.teacher_cover.get((teacher.id, cell), ())
                if len({section_id for _start, section_id in covering}) > 1:
                    self.model.AddAtMostOne([start for start, _section in covering])
            if not limits:
                continue
            if teacher.max_periods_per_week is not None and assigned[teacher.id] > teacher.max_periods_per_week:
                # Every period of every requirement is placed, so the weekly total is fixed.
                self.possible = False
            for cells in self.day_cells.values():
                usable = [cell for cell in cells if self.teacher_cover.get((teacher.id, cell))]
                if teacher.max_periods_per_day is not None and len(usable) > teacher.max_periods_per_day:
                    self.model.Add(sum(start for cell in usable for start, _section in
                                       self.teacher_cover[(teacher.id, cell)]) <= teacher.max_periods_per_day)
                run_limit = teacher.max_consecutive_periods
                if run_limit is None:
                    continue
                for run in self._runs(cells):
                    for first in range(len(run) - run_limit):
                        window = run[first:first + run_limit + 1]
                        literals = [start for cell in window
                                    for start, _section in self.teacher_cover.get((teacher.id, cell), ())]
                        if literals:
                            self.model.Add(sum(literals) <= run_limit)

    def _runs(self, cells: list[Cell]) -> list[list[Cell]]:
        """Lesson periods of a day grouped into stretches with no break or gap between them."""
        runs: list[list[Cell]] = []
        for cell in cells:
            if runs and self.next_cell.get(runs[-1][-1]) == cell:
                runs[-1].append(cell)
            else:
                runs.append([cell])
        return runs

    def _distribution(self) -> None:
        """Rule 14: a spread subject has at most its even share of lessons on a day."""
        if "distribution" in self.relax or not self.snapshot.days:
            return
        school_days = len(self.snapshot.days)
        for requirement in self.snapshot.requirements:
            if requirement.distribution != "spread":
                continue
            limit = ceil(requirement.units / school_days)
            for day in self.snapshot.days:
                today = self.day_starts.get((requirement.id, day.weekday), ())
                if len(today) > limit:
                    self.model.Add(sum(today) <= limit)

    def _rooms(self) -> None:
        """Rule 10: a room holds one lesson in a period."""
        for covering in self.room_cover.values():
            if len({section_id for _chosen, section_id in covering}) > 1:
                self.model.AddAtMostOne([chosen for chosen, _section in covering])

    def _locks(self) -> None:
        """Rule 11: a locked lesson stays exactly where the lock says."""
        if "locks" in self.relax:
            return
        for lock in self.snapshot.locked:
            key = (lock.requirement_id, lock.length, (lock.weekday, lock.ordinal))
            start = self.starts.get(key)
            if start is None:
                self.possible = False
                continue
            self.model.Add(start == 1)
            self.locked_keys.add(key)
            if lock.room_id is None or "rooms" in self.relax:
                continue
            if key in self.room_choice:
                chosen = self.room_choice[key].get(lock.room_id)
                if chosen is None:
                    self.possible = False
                else:
                    self.model.Add(chosen == 1)
            elif self.fixed_room.get(key) != lock.room_id:
                self.possible = False

    # -- soft goals ---------------------------------------------------------

    def add_goals(self) -> None:
        """First fewer free periods inside a teacher's day, then a subject not always in the same period."""
        gaps = []
        for teacher in self.snapshot.teachers:
            for cells in self.day_cells.values():
                taught = [sum(start for start, _section in self.teacher_cover[(teacher.id, cell)])
                          if self.teacher_cover.get((teacher.id, cell)) else None for cell in cells]
                usable = [index for index, expression in enumerate(taught) if expression is not None]
                if len(usable) < 3 and not (len(usable) == 2 and usable[1] - usable[0] > 1):
                    continue
                first, last = usable[0], usable[-1]
                before = after = None
                earlier: dict[int, object] = {}
                later: dict[int, object] = {}
                for index in range(first + 1, last + 1):
                    flag = self.model.NewBoolVar("")
                    if taught[index - 1] is not None:
                        self.model.Add(flag >= taught[index - 1])
                    if before is not None:
                        self.model.AddImplication(before, flag)
                    earlier[index] = before = flag
                for index in range(last - 1, first - 1, -1):
                    flag = self.model.NewBoolVar("")
                    if taught[index + 1] is not None:
                        self.model.Add(flag >= taught[index + 1])
                    if after is not None:
                        self.model.AddImplication(after, flag)
                    later[index] = after = flag
                for index in range(first + 1, last):
                    if cells[index] in self.teacher_blocked[teacher.id]:
                        continue                      # a duty or an unavailable period is not a free period
                    gap = self.model.NewBoolVar("")
                    here = taught[index] if taught[index] is not None else 0
                    self.model.Add(gap >= earlier[index] + later[index] - 1 - here)
                    gaps.append(gap)

        repeats = []
        ordinals = sorted({cell[1] for cell in self.lesson_cells})
        for requirement in self.snapshot.requirements:
            if requirement.units < 2 or not ordinals:
                continue
            share = ceil(requirement.units / len(ordinals))
            for ordinal in ordinals:
                here = self.ordinal_starts.get((requirement.id, ordinal), ())
                if len(here) <= share:
                    continue
                extra = self.model.NewIntVar(0, len(here) - share, "")
                self.model.Add(extra >= sum(here) - share)
                repeats.append(extra)

        if not gaps and not repeats:
            return
        # One free period weighs more than every repeat together, so the goals are in order.
        gap_weight = 1 + sum(requirement.units for requirement in self.snapshot.requirements)
        self.model.Minimize(gap_weight * sum(gaps) + sum(repeats))

    # -- result -------------------------------------------------------------

    def lessons(self, solver: cp_model.CpSolver) -> list[Lesson]:
        requirements = {requirement.id: requirement for requirement in self.snapshot.requirements}
        found = []
        for key, start in self.starts.items():
            if not solver.Value(start):
                continue
            requirement_id, length, (weekday, ordinal) = key
            requirement = requirements[requirement_id]
            room_id = self.fixed_room.get(key)
            if key in self.room_choice:
                room_id = next(candidate for candidate, chosen in self.room_choice[key].items()
                               if solver.Value(chosen))
            found.append(Lesson(requirement_id=requirement.id, section_id=requirement.section_id,
                                subject_id=requirement.subject_id, teacher_id=requirement.teacher_id,
                                room_id=room_id, weekday=weekday, ordinal=ordinal, length=length,
                                locked=key in self.locked_keys))
        position = {section.id: index for index, section in enumerate(self.snapshot.sections)}
        found.sort(key=lambda lesson: (position[lesson.section_id], lesson.weekday, lesson.ordinal))
        return found


def search(snapshot: Snapshot, *, seconds: float, relax: frozenset[str] = frozenset(), optimise: bool = True,
           should_stop: Optional[Callable[[], bool]] = None, workers: Optional[int] = None) -> Outcome:
    """Build the model and run CP-SAT once.

    With ``optimise`` false the search ends at the first complete week. With it
    true the search ends when the week is proven best, when ``seconds`` pass,
    or when a week exists and no better one was found for a while.
    """
    began = time.monotonic()
    week = _Week(snapshot, relax, snapshot.options.seed)
    if not week.possible:
        return Outcome("infeasible")
    if optimise:
        week.add_goals()

    solver = cp_model.CpSolver()
    # ``seconds`` covers writing the model down as well as searching it.
    solver.parameters.max_time_in_seconds = max(1.0, float(seconds) - (time.monotonic() - began) - 0.3)
    solver.parameters.num_search_workers = worker_count(workers)
    solver.parameters.random_seed = snapshot.options.seed
    if not optimise:
        solver.parameters.stop_after_first_solution = True

    progress = _Progress()
    stall = max(MIN_STALL_SECONDS, STALL_SHARE_OF_BUDGET * float(seconds))
    stop_seen = {"value": False}

    def check() -> bool:
        if should_stop is not None and should_stop():
            stop_seen["value"] = True
            return True
        return optimise and progress.latest is not None and time.monotonic() - progress.latest > stall

    status = None
    token = probe.set(check)
    try:
        with interruptible(solver):
            status = solver.Solve(week.model, progress)
    except GenerationStopped:
        pass
    finally:
        probe.reset(token)

    if stop_seen["value"]:
        return Outcome("stopped")
    if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        first = None if progress.first is None else progress.first - progress.started
        return Outcome("solved", week.lessons(solver), first)
    if status == cp_model.INFEASIBLE:
        return Outcome("infeasible")
    if status == cp_model.MODEL_INVALID:
        raise RuntimeError("The school timetable model is not valid.")
    return Outcome("timed_out")


def solve(snapshot: Snapshot, should_stop: Optional[Callable[[], bool]] = None, *,
          workers: Optional[int] = None) -> SolveResult:
    """A full week for the snapshot, or why there is none.

    ``status`` is ``solved`` (with lessons), ``infeasible`` (no week exists),
    ``timed_out`` (none found in ``options.search_seconds``) or ``stopped``.
    """
    started = time.monotonic()
    outcome = search(snapshot, seconds=snapshot.options.search_seconds, should_stop=should_stop, workers=workers)
    if outcome.status == "solved":
        violations = validate(snapshot, outcome.lessons, complete=True)
        if violations:
            raise EngineFault(violations)
    return SolveResult(status=outcome.status, lessons=outcome.lessons,
                       elapsed_seconds=round(time.monotonic() - started, 3),
                       first_solution_seconds=(None if outcome.first_solution_seconds is None
                                               else round(outcome.first_solution_seconds, 3)))
