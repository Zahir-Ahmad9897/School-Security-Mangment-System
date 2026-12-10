"""When no week exists, name the rule family that stands in the way."""
from school_factory import acceptance_school, one_section_school, snap
from timetable.school.diagnose import diagnose
from timetable.school.preflight import preflight
from timetable.school.solver import solve


def overloaded_teacher_school():
    """One teacher takes four subjects of 6-A (20 periods) but may never teach two periods in a row."""
    school = acceptance_school()
    busy = next(item for item in school["teachers"] if item["id"] == "t_english_s6a")
    busy["max_consecutive_periods"] = 1
    for subject in ("urdu", "maths", "science"):
        busy["eligibility"].append({"subject_id": subject, "min_level": 1, "max_level": 12})
        next(row for row in school["requirements"] if row["id"] == f"r_s6a_{subject}")["teacher_id"] = busy["id"]
    return school


def test_teacher_limits_are_named_when_they_make_the_week_impossible():
    snapshot = snap(overloaded_teacher_school())
    assert preflight(snapshot) == []
    assert solve(snapshot).status == "infeasible"
    reasons = diagnose(snapshot, seconds_per_family=5)
    assert [(reason.code, reason.family) for reason in reasons] == [("conflict", "teacher_limits")]
    assert reasons[0].message == ("The week fits when teacher workload limits are ignored. "
                                  "Raise a limit or move periods to another teacher.")


def test_the_distribution_rule_is_named():
    school = one_section_school()
    school["requirements"][3]["double_periods_per_week"] = 1
    reasons = diagnose(snap(school), seconds_per_family=5)
    assert [(reason.code, reason.family) for reason in reasons] == [("conflict", "distribution")]


def test_rule_families_the_school_does_not_use_are_not_searched(monkeypatch):
    from timetable.school import diagnose as module
    tried = []

    def record(snapshot, *, relax, **_options):
        tried.extend(relax)
        return type("Outcome", (), {"status": "infeasible"})()

    monkeypatch.setattr(module, "search", record)
    assert diagnose(snap(one_section_school())) == []      # no limits, no rooms, no locks, no duties
    assert tried == ["distribution"]
