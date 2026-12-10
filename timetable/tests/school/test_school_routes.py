"""HTTP routes, the job runner and the dispatcher shared by the web process and the worker."""
import pytest
from fastapi.testclient import TestClient

from school_factory import MONDAY, P1, acceptance_school, as_lessons, lesson, one_section_school, snap
from test_school_diagnose import overloaded_teacher_school
from timetable import api, dispatch, jobs
from timetable.main import app
from timetable.school import runner
from timetable.school.validator import validate

OWNER = {"x-timetable-owner": "school-1:user-1"}


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(api.jobs, "database_url", lambda: None)
    with api._JOBS_LOCK:
        api._JOBS.clear()
    yield TestClient(app)
    with api._JOBS_LOCK:
        api._JOBS.clear()


def run(payload, monkeypatch):
    """Run a job the way the queue worker does and return every saved field."""
    monkeypatch.setattr(jobs, "cancel_requested", lambda _job_id: False)
    saved = {}
    runner.run_school_job("job-1", payload, lambda **fields: saved.update(fields))
    return saved


def test_preflight_route(client):
    school = acceptance_school()
    assert client.post("/timetable/school/preflight", json={"snapshot": school}).json() == {"reasons": []}
    next(row for row in school["requirements"] if row["id"] == "r_s6a_english")["periods_per_week"] = 7
    body = client.post("/timetable/school/preflight", json={"snapshot": school}).json()
    assert body == {"reasons": [{"code": "over_allocated", "message": "6-A needs 32 periods; its week has 30.",
                                 "section_id": "s6a", "needed": 32, "available": 30}]}


def test_validate_route(client):
    school = acceptance_school()
    next(row for row in school["requirements"] if row["id"] == "r_s8a_english")["teacher_id"] = "t_english_s6a"
    lessons = [lesson(school, "r_s6a_english", MONDAY, P1), lesson(school, "r_s8a_english", MONDAY, P1)]
    response = client.post("/timetable/school/validate",
                           json={"snapshot": school, "lessons": lessons, "complete": False})
    assert response.status_code == 200
    violations = response.json()["violations"]
    assert [item["code"] for item in violations] == ["teacher_clash"] and violations[0]["rule"] == 7
    assert client.post("/timetable/school/validate",
                       json={"snapshot": school, "lessons": lessons[:1], "complete": False}).json() == {"violations": []}


def test_a_malformed_snapshot_is_refused(client):
    school = acceptance_school()
    school["days"][0]["periods"][0]["kind"] = "lunch"
    for path, body in (("preflight", {"snapshot": school}), ("jobs", {"snapshot": school}),
                       ("validate", {"snapshot": school, "lessons": [], "complete": False})):
        assert client.post(f"/timetable/school/{path}", json=body, headers=OWNER).status_code == 422
    assert not api._JOBS


def test_a_submitted_job_runs_and_returns_lessons(client):
    school = acceptance_school()
    accepted = client.post("/timetable/school/jobs", json={"snapshot": school}, headers=OWNER)
    assert accepted.status_code == 202
    job_id = accepted.json()["job_id"]
    assert accepted.json() == {"job_id": job_id, "status": "queued"}
    body = client.get(f"/timetable/jobs/{job_id}", headers=OWNER).json()
    assert body["status"] == "completed" and body["solver_status"] == "solved" and body["kind"] == "school"
    assert "sessions" not in body and body["reasons"] == [] and body["progress"] == 100
    assert body["elapsed_seconds"] > 0
    snapshot = snap(school)
    lessons = as_lessons(body["lessons"])
    assert len(lessons) == 60 and validate(snapshot, lessons, complete=True) == []
    # Another owner cannot see or stop it.
    other = {"x-timetable-owner": "school-2:user-9"}
    assert client.get(f"/timetable/jobs/{job_id}", headers=other).status_code == 404
    assert client.post(f"/timetable/jobs/{job_id}/cancel", headers=other).status_code == 404
    stopped = client.post(f"/timetable/jobs/{job_id}/cancel", headers=OWNER)
    assert stopped.status_code == 200 and stopped.json()["status"] == "completed" and "lessons" in stopped.json()


def test_one_active_job_for_an_owner(client, monkeypatch):
    monkeypatch.setattr(dispatch, "run_job", lambda *_args, **_kwargs: None)     # the job stays queued
    school = one_section_school()
    assert client.post("/timetable/school/jobs", json={"snapshot": school}, headers=OWNER).status_code == 202
    assert client.post("/timetable/school/jobs", json={"snapshot": school}, headers=OWNER).status_code == 429
    queued = next(iter(api._JOBS.values()))
    assert queued["kind"] == "school" and queued["status"] == "queued"
    body = client.get(f"/timetable/jobs/{queued['job_id']}", headers=OWNER).json()
    assert body["status"] == "queued" and body["kind"] == "school" and "sessions" not in body


def test_a_stored_school_job_goes_to_the_database_queue_with_its_kind(client, monkeypatch):
    seen = {}

    def submit(owner, key, payload, *_limits, **_named):
        seen.update(owner=owner, key=key, payload=payload)
        return "stored-1"

    monkeypatch.setattr(api.jobs, "database_url", lambda: "postgresql://example")
    monkeypatch.setattr(api.jobs, "submit", submit)
    response = client.post("/timetable/school/jobs", json={"snapshot": one_section_school()},
                           headers={**OWNER, "idempotency-key": "k1"})
    assert response.status_code == 202 and response.json() == {"job_id": "stored-1", "status": "queued"}
    assert seen["owner"] == OWNER["x-timetable-owner"] and seen["key"] == "k1"
    assert set(seen["payload"]) == {"kind", "snapshot"} and seen["payload"]["kind"] == "school"
    assert snap(seen["payload"]["snapshot"]) == snap(one_section_school())


def test_preflight_reasons_fail_the_job_without_a_search(monkeypatch):
    school = acceptance_school()
    next(row for row in school["requirements"] if row["id"] == "r_s6a_english")["periods_per_week"] = 7
    monkeypatch.setattr(runner, "solve", lambda *_args, **_kwargs: pytest.fail("the search must not start"))
    saved = run({"kind": "school", "snapshot": school}, monkeypatch)
    assert saved["status"] == "failed" and saved["solver_status"] == "not_started" and saved["lessons"] == []
    assert saved["reasons"][0]["code"] == "over_allocated" and saved["kind"] == "school"
    assert saved["error"] == "6-A needs 32 periods; its week has 30."
    assert "sessions" not in saved and saved["progress"] == 100


def test_an_impossible_week_is_diagnosed(monkeypatch):
    saved = run({"kind": "school", "snapshot": overloaded_teacher_school()}, monkeypatch)
    assert saved["status"] == "completed" and saved["solver_status"] == "infeasible" and saved["lessons"] == []
    assert [(reason["code"], reason["family"]) for reason in saved["reasons"]] == [("conflict", "teacher_limits")]
    assert "sessions" not in saved


def test_a_stop_request_ends_the_job(monkeypatch):
    monkeypatch.setattr(jobs, "cancel_requested", lambda _job_id: True)
    saved = {}
    runner.run_school_job("job-1", {"kind": "school", "snapshot": acceptance_school()},
                          lambda **fields: saved.update(fields))
    assert saved["status"] == "failed" and saved["solver_status"] == "stopped" and saved["stopped"] is True
    assert saved["error"] == jobs.STOPPED_MESSAGE and saved["lessons"] == []


def test_a_broken_payload_and_an_engine_fault_fail_plainly(monkeypatch):
    saved = run({"kind": "school", "snapshot": {"version": 9}}, monkeypatch)
    assert saved["status"] == "failed" and saved["solver_status"] == "invalid_input"
    assert saved["error"] == "The school timetable data is not valid. Reload the page and generate again."

    def broken(*_args, **_kwargs):
        raise RuntimeError("secret detail")

    monkeypatch.setattr(runner, "solve", broken)
    saved = run({"kind": "school", "snapshot": one_section_school()}, monkeypatch)
    assert saved["status"] == "failed" and saved["solver_status"] == "engine_fault" and saved["lessons"] == []
    assert "secret" not in saved["error"]


def test_the_dispatcher_sends_each_kind_to_its_runner(monkeypatch):
    calls = []
    monkeypatch.setattr(api, "_run_job", lambda job_id, payload, persist=None: calls.append(("university", job_id)))
    monkeypatch.setattr(runner, "run_school_job",
                        lambda job_id, payload, persist=None: calls.append(("school", job_id)))
    dispatch.run_job("a", {"config": {}, "courses": []}, None)
    dispatch.run_job("b", {"kind": "school", "snapshot": {}}, None)
    dispatch.run_job("c", {"kind": "university"}, None)
    dispatch.run_job("d", None, None)
    assert calls == [("university", "a"), ("school", "b"), ("university", "c"), ("university", "d")]


def test_the_web_process_and_the_worker_both_use_the_dispatcher():
    import timetable.main as web
    import timetable.worker as worker
    assert web.run_job is dispatch.run_job and worker.run_job is dispatch.run_job


def test_a_university_job_is_returned_as_before(client):
    with api._JOBS_LOCK:
        api._JOBS["u1"] = {"job_id": "u1", "status": "completed", "owner": OWNER["x-timetable-owner"],
                           "sessions": [], "warnings": [], "created_at": 0, "updated_at": 9e12}
    body = client.get("/timetable/jobs/u1", headers=OWNER).json()
    assert body == api.JobResult(job_id="u1", status="completed", sessions=[], warnings=[]).model_dump(mode="json")
    assert "lessons" not in body and "kind" not in body
