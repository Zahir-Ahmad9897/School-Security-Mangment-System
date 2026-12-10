import { Router } from "express";
import { withControlDatabase } from './database-scope.js';
import { randomUUID } from "node:crypto";
import { db } from "./db.js";
import {
  validatePolicy,
  attendanceSummary,
  attendanceEvidenceTotals,
  EXCLUDED_SESSION_STATES,
  legacyMaximums,
  csv,
} from "./academic-policy.js";

const fail = (status, message) => Object.assign(new Error(message), { status });
const route = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (e) {
    if (e.status) res.status(e.status).json({ error: { message: e.message } });
    else if (e.code === "22P02")
      res
        .status(400)
        .json({ error: { message: "Invalid identifier or value." } });
    else next(e);
  }
};
const json = (value) => JSON.stringify(value);
// Used only until an approved policy version is assigned; reports label it as
// policySource "system_default". 75% is the common university eligibility rule.
export const DEFAULT_ATTENDANCE_RULES = Object.freeze({
  minimumAttendance: 75,
  basis: "session",
  lateCredit: 1,
  excused: "exclude",
  editHours: 48,
  lecture: legacyMaximums("lecture"),
  lab: legacyMaximums("lab"),
});
function member(req, module) {
  const m = req.actor.memberships[0];
  if (req.actor.user.role === "super_admin" || !m)
    throw fail(403, "Select an authorized institution.");
  if (module && !m[`${module}Enabled`])
    throw fail(403, "This module is not active.");
  if (!["owner", "org_admin", "department_admin", "teacher"].includes(m.role))
    throw fail(403, "Academic access denied.");
  return m;
}
async function offering(req, client = db, module = null, lock = false) {
  const m = member(req, module);
  const result = await client.query(
    `SELECT co.*,c.code,c.title,c.delivery_type,p.rules,t.user_id AS teacher_user_id
    FROM course_offerings co JOIN courses c ON c.id=co.course_id
    LEFT JOIN academic_policy_versions p ON p.id=co.policy_id AND p.organization_id=co.organization_id
    JOIN teachers t ON t.id=co.teacher_id
    WHERE co.id=$1 AND co.organization_id=$2 AND co.archived_at IS NULL
      AND ($3 IN ('owner','org_admin') OR ($3='teacher' AND t.user_id=$4)
       OR ($3='department_admin' AND EXISTS(SELECT 1 FROM department_admin_assignments a WHERE a.member_id=$5 AND a.department_id=co.department_id)))
    ${lock ? "FOR UPDATE OF co" : ""}`,
    [req.params.id, m.organizationId, m.role, req.actor.user.id, m.memberId],
  );
  if (!result.rowCount)
    throw fail(404, "Course offering not found in your scope.");
  return result.rows[0];
}
async function roster(co, client = db) {
  return (
    await client.query(
      `SELECT p.id,p.name,p.registration_number FROM course_enrollments ce JOIN people p ON p.id=ce.student_id
    WHERE ce.offering_id=$1 AND ce.dropped_at IS NULL AND p.organization_id=$2 AND p.archived_at IS NULL ORDER BY p.registration_number`,
      [co.id, co.organization_id],
    )
  ).rows;
}
async function audit(client, req, co, action, before, after, reason = null) {
  await client.query(
    `INSERT INTO tenant_audit_events(organization_id,department_id,actor_user_id,action,target_type,target_id,before_values,after_values,reason)
    VALUES($1,$2,$3,$4,'course_offering',$5,$6::jsonb,$7::jsonb,$8)`,
    [
      co.organization_id,
      co.department_id || null,
      req.actor.user.id,
      action,
      co.id,
      json(before),
      json(after),
      reason,
    ],
  );
}
async function transaction(fn) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const value = await fn(client);
    await client.query("COMMIT");
    return value;
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}
function parse(validator, input) {
  try {
    return validator(input);
  } catch (e) {
    throw fail(400, e.message);
  }
}

// Attendance per roster student for one offering.
async function offeringAttendance(co, client = db) {
  const attendanceRules = co.rules || DEFAULT_ATTENDANCE_RULES;
  const records = (
    await client.query(
      `SELECT ar.student_id,ar.status,ar.evidence_status,cs.state,EXTRACT(EPOCH FROM (cs.actual_end-cs.actual_start))/3600 hours
      FROM attendance_records ar JOIN class_sessions cs ON cs.id=ar.session_id JOIN timetable_entries te ON te.id=cs.timetable_entry_id
      WHERE te.offering_id=$1 AND cs.organization_id=$2 AND NOT (cs.state = ANY($3::text[]))`,
      [co.id, co.organization_id, EXCLUDED_SESSION_STATES],
    )
  ).rows;
  const students = (await roster(co, client)).map((s) => ({
    ...s,
    ...attendanceSummary(
      records.filter((r) => r.student_id === s.id),
      attendanceRules,
    ),
  }));
  return { attendanceRules, policySource: co.rules ? "approved" : "system_default", students, evidence: attendanceEvidenceTotals(students) };
}
export function createAcademicRouter() {
  const router = Router();
  router.put(
    "/active-organization",
    route(async (req, res) => {
      if (
        !req.actor.allMemberships.some(
          (m) => m.organizationId === req.body.organizationId,
        )
      )
        throw fail(403, "Institution membership required.");
      // Membership above is authoritative. Switching the user's selected tenant
      // spans two scopes and is an explicit control-plane operation.
      await withControlDatabase(() => db.query(
        "INSERT INTO user_active_organizations(user_id,organization_id) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET organization_id=EXCLUDED.organization_id",
        [req.actor.user.id, req.body.organizationId],
      ));
      res.json({ organizationId: req.body.organizationId });
    }),
  );
  router.get(
    "/academics/offerings",
    route(async (req, res) => {
      const m = member(req);
      if (!m.attendanceEnabled && !m.assessmentsEnabled)
        throw fail(403, "An academic module is required.");
      const result = await db.query(
        `SELECT co.id,c.code,c.title,s.name semester,tp.name teacher_name,co.policy_id,p.name policy_name,p.version policy_version
      FROM course_offerings co JOIN courses c ON c.id=co.course_id JOIN academic_semesters s ON s.id=co.semester_id JOIN teachers t ON t.id=co.teacher_id JOIN people tp ON tp.id=t.person_id
      LEFT JOIN academic_policy_versions p ON p.id=co.policy_id
      WHERE co.organization_id=$1 AND co.archived_at IS NULL AND ($2 IN ('owner','org_admin') OR ($2='teacher' AND t.user_id=$3) OR ($2='department_admin' AND EXISTS(SELECT 1 FROM department_admin_assignments a WHERE a.member_id=$4 AND a.department_id=co.department_id))) ORDER BY c.code`,
        [m.organizationId, m.role, req.actor.user.id, m.memberId],
      );
      res.json({ offerings: result.rows });
    }),
  );
  router.get(
    "/academics/policies",
    route(async (req, res) => {
      const m = member(req);
      res.json({
        policies: (
          await db.query(
            `SELECT * FROM academic_policy_versions WHERE organization_id=$1
              AND ($2 IN ('owner','org_admin') OR department_id IS NULL OR department_id IN
                (SELECT department_id FROM department_admin_assignments WHERE member_id=$3))
              ORDER BY created_at DESC`,
            [m.organizationId,m.role,m.memberId],
          )
        ).rows,
      });
    }),
  );
  router.post(
    "/academics/policies",
    route(async (req, res) => {
      const m = member(req);
      if (!["owner", "org_admin", "department_admin"].includes(m.role))
        throw fail(403, "An organization or department administrator publishes policy versions.");
      if (!m.attendanceEnabled && !m.assessmentsEnabled)
        throw fail(403, "An academic module is required.");
      const rules = parse(validatePolicy, req.body.rules);
      let policyDepartmentId = null;
      if (m.role === "department_admin") {
        const assigned = await db.query("SELECT department_id FROM department_admin_assignments WHERE member_id=$1 ORDER BY department_id", [m.memberId]);
        policyDepartmentId = req.body.departmentId || (assigned.rowCount === 1 ? assigned.rows[0].department_id : null);
        if (!policyDepartmentId || !assigned.rows.some((row) => String(row.department_id) === String(policyDepartmentId)))
          throw fail(403, "Select one of your assigned departments for this policy.");
      }
      if (
        typeof req.body.name !== "string" ||
        !req.body.name.trim() ||
        req.body.name.length > 160 ||
        typeof req.body.source !== "string" ||
        !req.body.source.trim() ||
        req.body.source.length > 2000
      )
        throw fail(400, "Policy name and approved source are required.");
      const result = await transaction(async (client) => {
        await client.query(
          "SELECT id FROM organization WHERE id=$1 FOR UPDATE",
          [m.organizationId],
        );
        const next = await client.query(
          "SELECT COALESCE(MAX(version),0)+1 version FROM academic_policy_versions WHERE organization_id=$1 AND name=$2",
          [m.organizationId, req.body.name.trim()],
        );
        const id = randomUUID();
        await client.query(
          "INSERT INTO academic_policy_versions(id,organization_id,department_id,name,version,rules,source,created_by) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8)",
          [
            id,
            m.organizationId,
            policyDepartmentId,
            req.body.name.trim(),
            next.rows[0].version,
            json(rules),
            req.body.source.trim(),
            req.actor.user.id,
          ],
        );
        await audit(
          client,
          req,
          { organization_id: m.organizationId, department_id: policyDepartmentId, id },
          "PUBLISH_POLICY",
          null,
          {
            name: req.body.name,
            version: next.rows[0].version,
            rules,
            source: req.body.source,
          },
        );
        return { id, version: next.rows[0].version };
      });
      res.status(201).json(result);
    }),
  );
  router.put(
    "/academics/offerings/:id/policy",
    route(async (req, res) => {
      const result = await transaction(async (client) => {
        const co = await offering(req, client, null, true);
        if (member(req).role === "teacher")
          throw fail(403, "An administrator must assign academic policy.");
        const policy = await client.query(
          "SELECT id FROM academic_policy_versions WHERE id=$1 AND organization_id=$2 AND (department_id IS NULL OR department_id=$3)",
          [req.body.policyId, co.organization_id, co.department_id],
        );
        if (!policy.rowCount) throw fail(404, "Policy not found.");
        const used = await client.query(
          `SELECT EXISTS(SELECT 1 FROM class_sessions cs JOIN timetable_entries te ON te.id=cs.timetable_entry_id WHERE te.offering_id=$1)
        OR EXISTS(SELECT 1 FROM assessment_scores WHERE offering_id=$1) OR EXISTS(SELECT 1 FROM lab_scores WHERE offering_id=$1)
        OR EXISTS(SELECT 1 FROM academic_component_scores WHERE offering_id=$1) used`,
          [co.id],
        );
        if (used.rows[0].used)
          throw fail(
            409,
            "Policy is locked once this offering has records. Create a new offering for a different policy.",
          );
        await client.query(
          "UPDATE course_offerings SET policy_id=$1 WHERE id=$2",
          [req.body.policyId, co.id],
        );
        await audit(
          client,
          req,
          co,
          "ASSIGN_POLICY",
          { policyId: co.policy_id },
          { policyId: req.body.policyId },
        );
        return { saved: true };
      });
      res.json(result);
    }),
  );
  router.post(
    "/academics/offerings/:id/students",
    route(async (req, res) => {
      const result = await transaction(async (client) => {
        const co = await offering(req, client, null, true);
        if (member(req).role === "teacher")
          throw fail(403, "An administrator enrolls students.");
        const rows = req.body.students;
        if (
          !Array.isArray(rows) ||
          !rows.length ||
          rows.length > 200 ||
          rows.some(
            (x) =>
              typeof x.name !== "string" ||
              !x.name.trim() ||
              x.name.length > 160 ||
              typeof x.registrationNumber !== "string" ||
              !x.registrationNumber.trim() ||
              x.registrationNumber.length > 80,
          )
        )
          throw fail(
            400,
            "Provide up to 200 named students with registration numbers.",
          );
        const ids = [];
        for (const row of rows) {
          const existing = await client.query(
            "SELECT id,department_id FROM people WHERE organization_id=$1 AND registration_number=$2 FOR UPDATE",
            [co.organization_id, row.registrationNumber.trim().toUpperCase()],
          );
          if (
            existing.rowCount &&
            existing.rows[0].department_id !== co.department_id
          )
            throw fail(
              409,
              "A registration number belongs to another department.",
            );
          const id = existing.rows[0]?.id || randomUUID();
          if (!existing.rowCount)
            await client.query(
              "INSERT INTO people(id,organization_id,department_id,person_type,registration_number,name,semester_id) VALUES($1,$2,$3,'student',$4,$5,$6)",
              [
                id,
                co.organization_id,
                co.department_id,
                row.registrationNumber.trim().toUpperCase(),
                row.name.trim(),
                co.semester_id,
              ],
            );
          await client.query(
            "INSERT INTO course_enrollments(offering_id,student_id) VALUES($1,$2) ON CONFLICT(offering_id,student_id) DO UPDATE SET dropped_at=NULL",
            [co.id, id],
          );
          ids.push(id);
        }
        await audit(client, req, co, "ENROLL_ACADEMIC_STUDENTS", null, {
          studentIds: ids,
        });
        return { enrolled: ids.length };
      });
      res.status(201).json(result);
    }),
  );
  router.get(
    "/academics/offerings/:id/attendance",
    route(async (req, res) => {
      const co = await offering(req, db, "attendance");
      const { attendanceRules, policySource, students, evidence } = await offeringAttendance(co);
      const pct = (value) => (value === null ? "" : value.toFixed(2));
      if (req.query.format === "csv")
        return res
          .type("text/csv")
          .attachment("attendance.csv")
          .send(
            csv([
              [
                "Registration",
                "Student",
                "Percentage",
                "Pending sessions",
                "Eligible",
                "Attended (present/late) - camera match",
                "Attended (present/late) - manual entry",
                "Policy ID",
                "Policy source",
                "Minimum attendance %",
              ],
              ...students.map((s) => [
                s.registration_number,
                s.name,
                s.percentage,
                s.pending,
                s.eligible,
                s.presentByCamera,
                s.presentByManual,
                co.policy_id,
                policySource,
                attendanceRules.minimumAttendance,
              ]),
              [],
              ["Offering summary", "Value"],
              ["Attended - camera match (all students)", evidence.presentByCamera],
              ["Attended - manual entry (all students)", evidence.presentByManual],
              ["Manual entry share of attended %", pct(evidence.manualSharePercentage)],
            ]),
          );
      res.json({ policyId: co.policy_id, policySource, rules: attendanceRules, evidence, students });
    }),
  );
  router.get(
    "/academics/offerings/:id/assessments",
    route(async (req, res) => {
      const co = await offering(req, db, "assessments");
      const students = await roster(co);
      const scores = (
        await db.query(
          `SELECT student_id,component_code,score::float,max_score::float FROM academic_component_scores WHERE offering_id=$1
      UNION ALL SELECT student_id,component_code,score::float,max_score::float FROM ${co.delivery_type === "lab" ? "lab_scores" : "assessment_scores"} old
      WHERE offering_id=$1 AND NOT EXISTS(SELECT 1 FROM academic_component_scores n WHERE n.offering_id=old.offering_id AND n.student_id=old.student_id AND n.component_code=old.component_code)`,
          [co.id],
        )
      ).rows;
      const submission =
        (
          await db.query(
            "SELECT * FROM gradebook_submissions WHERE offering_id=$1",
            [co.id],
          )
        ).rows[0] || null;
      const maximums =
        co.rules?.[co.delivery_type] || legacyMaximums(co.delivery_type);
      if (req.query.format === "csv")
        return res
          .type("text/csv")
          .attachment("assessments.csv")
          .send(
            csv([
              [
                "Registration",
                "Student",
                ...Object.keys(maximums),
                "Policy ID",
              ],
              ...students.map((s) => [
                s.registration_number,
                s.name,
                ...Object.keys(maximums).map(
                  (code) =>
                    scores.find(
                      (x) => x.student_id === s.id && x.component_code === code,
                    )?.score ?? "",
                ),
                co.policy_id || "legacy",
              ]),
            ]),
          );
      res.json({
        students,
        scores,
        maximums,
        submission,
        policyId: co.policy_id,
      });
    }),
  );
  router.put(
    "/academics/offerings/:id/assessments",
    route(async (req, res) => {
      res.json(
        await transaction(async (client) => {
          const co = await offering(req, client, "assessments", true);
          const { studentId, componentCode, score, reason } = req.body;
          const maximum = (co.rules?.[co.delivery_type] ||
            legacyMaximums(co.delivery_type))[componentCode];
          if (
            !Number.isFinite(score) ||
            !maximum ||
            score < 0 ||
            score > maximum
          )
            throw fail(400, "Score is outside the component maximum.");
          if (!(await roster(co, client)).some((s) => s.id === studentId))
            throw fail(404, "Student not enrolled.");
          const submission = (
            await client.query(
              "SELECT editable_until FROM gradebook_submissions WHERE offering_id=$1",
              [co.id],
            )
          ).rows[0];
          const expired =
            submission && new Date(submission.editable_until) <= new Date();
          if (
            expired &&
            (member(req).role === "teacher" ||
              typeof reason !== "string" ||
              !reason.trim())
          )
            throw fail(
              403,
              "The edit window closed; an administrator and correction reason are required.",
            );
          const before =
            (
              await client.query(
                "SELECT score::float FROM academic_component_scores WHERE offering_id=$1 AND student_id=$2 AND component_code=$3",
                [co.id, studentId, componentCode],
              )
            ).rows[0] || null;
          await client.query(
            `INSERT INTO academic_component_scores(offering_id,student_id,component_code,score,max_score,updated_by_user_id) VALUES($1,$2,$3,$4,$5,$6)
        ON CONFLICT(offering_id,student_id,component_code) DO UPDATE SET score=EXCLUDED.score,max_score=EXCLUDED.max_score,updated_by_user_id=EXCLUDED.updated_by_user_id,updated_at=NOW()`,
            [
              co.id,
              studentId,
              componentCode,
              score,
              maximum,
              req.actor.user.id,
            ],
          );
          await audit(
            client,
            req,
            co,
            "SAVE_ASSESSMENT",
            before,
            { studentId, componentCode, score },
            reason || null,
          );
          if (expired && member(req).role !== "teacher") {
            const student = (await roster(co, client)).find((item) => item.id === studentId);
            const message = `${co.code} · ${student?.registration_number || student?.name || studentId} · ${componentCode} was corrected to ${score}/${maximum}. Reason: ${reason.trim()}`;
            await client.query(
              `INSERT INTO user_notifications(organization_id,recipient_user_id,kind,message,target_type,target_id)
               VALUES($1,$2,'GRADE_CORRECTION',$3,'course_offering',$4)`,
              [co.organization_id, co.teacher_user_id, message, co.id],
            );
          }
          return { saved: true };
        }),
      );
    }),
  );
  router.post(
    "/academics/offerings/:id/assessments/submit",
    route(async (req, res) => {
      res.json(
        await transaction(async (client) => {
          const co = await offering(req, client, "assessments", true);
          const exists = await client.query(
            "SELECT offering_id FROM gradebook_submissions WHERE offering_id=$1",
            [co.id],
          );
          if (exists.rowCount)
            throw fail(
              409,
              "Already submitted; the editing window cannot restart.",
            );
          const students = await roster(co, client);
          if (!students.length)
            throw fail(409, "Enroll students before submitting results.");
          const maximums =
            co.rules?.[co.delivery_type] || legacyMaximums(co.delivery_type);
          const legacyTable = co.delivery_type === "lab" ? "lab_scores" : "assessment_scores";
          const entered = await client.query(
            `SELECT student_id::text,component_code FROM academic_component_scores WHERE offering_id=$1
             UNION
             SELECT student_id::text,component_code FROM ${legacyTable} legacy WHERE offering_id=$1
               AND NOT EXISTS (SELECT 1 FROM academic_component_scores current
                 WHERE current.offering_id=legacy.offering_id AND current.student_id=legacy.student_id
                   AND current.component_code=legacy.component_code)`,
            [co.id],
          );
          const keys = new Set(
            entered.rows.map((x) => `${x.student_id}:${x.component_code}`),
          );
          const missing = students.reduce(
            (count, student) =>
              count +
              Object.keys(maximums).filter(
                (code) => !keys.has(`${student.id}:${code}`),
              ).length,
            0,
          );
          if (missing)
            throw fail(409, `${missing} required assessment scores are incomplete.`);
          const hours = co.rules?.editHours ?? 24;
          await client.query(
            "INSERT INTO gradebook_submissions(offering_id,editable_until,submitted_by_user_id) VALUES($1,NOW()+$2*INTERVAL '1 hour',$3)",
            [co.id, hours, req.actor.user.id],
          );
          await audit(client, req, co, "SUBMIT_ASSESSMENTS", null, {
            editHours: hours,
          });
          return { submitted: true };
        }),
      );
    }),
  );
  return router;
}
