"""HTTP routes of the school engine.

Jobs share the queue, the owner rules and the limits of the existing
generation route; polling and stopping use ``/timetable/jobs/{job_id}``.
"""
from __future__ import annotations

import time
import uuid

from fastapi import APIRouter, BackgroundTasks, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from timetable import api as service
from timetable import dispatch, jobs
from timetable.school.model import Lesson, Snapshot
from timetable.school.preflight import preflight
from timetable.school.validator import validate

router = APIRouter(prefix="/timetable/school", tags=["school timetable"])

MAX_LESSONS = 20000


class SnapshotRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    snapshot: Snapshot


class ValidateRequest(SnapshotRequest):
    lessons: list[Lesson] = Field(default_factory=list, max_length=MAX_LESSONS)
    complete: bool = False


@router.post("/preflight", summary="Explain why a school week cannot be generated, before any search")
def school_preflight(body: SnapshotRequest) -> dict:
    return {"reasons": [reason.as_dict() for reason in preflight(body.snapshot)]}


@router.post("/validate", summary="Check lessons against every rule of the school engine")
def school_validate(body: ValidateRequest) -> dict:
    return {"violations": [violation.as_dict() for violation in validate(body.snapshot, body.lessons, body.complete)]}


@router.post("/jobs", response_model=service.GenerateAccepted, status_code=202,
             summary="Start an asynchronous school timetable job")
def submit_school_job(body: SnapshotRequest, background_tasks: BackgroundTasks,
                      request: Request) -> service.GenerateAccepted:
    owner = service._owner_key(request)
    payload = {"kind": "school", "snapshot": body.snapshot.model_dump(mode="json")}
    if jobs.database_url():
        identifier = jobs.submit(owner, request.headers.get("idempotency-key"), payload,
                                 service.MAX_QUEUED_JOBS, service.JOB_RETENTION_SECONDS, service.MAX_RETAINED_JOBS,
                                 tenant_limit=service.MAX_JOBS_PER_ORGANIZATION)
        return service.GenerateAccepted(job_id=identifier, status="queued")
    # Development store: the same admission rules as the existing generation route.
    job_id = str(uuid.uuid4())
    with service._JOBS_LOCK:
        now = time.time()
        service._expire_stale_jobs_locked(now)
        service._prune_jobs_locked(now)
        active = [job for job in service._JOBS.values() if job.get("status") in service.ACTIVE_STATUSES]
        if owner and any(job.get("owner") == owner for job in active):
            raise HTTPException(
                status_code=429,
                detail="A timetable generation is already running for your account. Wait for it to finish "
                       "or return to the page that started it before generating again.",
            )
        if len(active) >= service.MAX_CONCURRENT_JOBS:
            raise HTTPException(
                status_code=429,
                detail="The timetable service is busy with other generations. Try again in a minute.",
                headers={"Retry-After": "60"},
            )
        service._JOBS[job_id] = {"job_id": job_id, "kind": "school", "status": "queued", "owner": owner,
                                 "created_at": now, "updated_at": now}
    background_tasks.add_task(dispatch.run_job, job_id, payload)
    return service.GenerateAccepted(job_id=job_id, status="queued")
