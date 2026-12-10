// The school setup routes on real PostgreSQL (PGlite + every migration),
// reached through the real management router, so the authentication
// middleware, the organization scope and the mount are part of every test.
//
// Two schools exist: org-a (admin-a, plus a teacher and a log viewer who must
// be refused) and org-b (admin-b). With { rls: true } the routes run as a
// non-owner role under the tenant policies, the way production does.
import assert from 'node:assert/strict';
import express from 'express';
import { attendanceDatabase } from './attendance-db.js';
import { scopedDatabase } from '../../src/database-scope.js';
import { requestErrorHandler } from '../../src/safe-router.js';

process.env.DATABASE_URL ||= 'postgresql://unused:unused@127.0.0.1:1/unused';
process.env.BETTER_AUTH_SECRET ||= 'synthetic-test-secret-at-least-32-characters';
process.env.BETTER_AUTH_URL ||= 'http://127.0.0.1:3001';
const { db } = await import('../../src/db.js');
const { auth } = await import('../../src/auth.js');
const { createManagementRouter } = await import('../../src/management.js');

const USERS = {
  'admin-a': { organization: 'org-a', role: 'org_admin' },
  'owner-a': { organization: 'org-a', role: 'owner' },
  'teacher-a': { organization: 'org-a', role: 'teacher' },
  'viewer-a': { organization: 'org-a', role: 'log_viewer' },
  'admin-b': { organization: 'org-b', role: 'org_admin' },
  'platform-admin': { organization: null, role: null, userRole: 'super_admin' },
};

export async function schoolHarness({ rls = false } = {}) {
  const { pg, query, client } = await attendanceDatabase();
  await query("INSERT INTO organization(id,name) VALUES('org-a','School A'),('org-b','School B')");
  for (const [id, user] of Object.entries(USERS)) {
    await query('INSERT INTO "user"(id,name) VALUES($1,$1)', [id]);
    if (user.organization) {
      await query('INSERT INTO member(id,"userId","organizationId",role) VALUES($1,$2,$3,$4)', [`member-${id}`, id, user.organization, user.role]);
    }
  }

  const saved = { query: db.query, connect: db.connect, getSession: auth.api.getSession };
  let connectionTail = Promise.resolve();
  if (rls) {
    await pg.exec(`CREATE ROLE school_runtime NOSUPERUSER NOBYPASSRLS;
      GRANT USAGE ON SCHEMA public TO school_runtime;
      GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO school_runtime;
      GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO school_runtime;`);
    const pool = (role) => ({ async connect() {
      const previous = connectionTail;
      let unlock;
      connectionTail = new Promise((resolve) => { unlock = resolve; });
      await previous; // PGlite has one native connection; mimic a pool of size one.
      await pg.exec(`SET ROLE ${role}`); // fixed test-owned role names only
      return { query, release() { void pg.exec('RESET ROLE').then(unlock, unlock); } };
    } });
    const scoped = scopedDatabase(pool('school_runtime'), pool('postgres'));
    db.query = scoped.query.bind(scoped);
    db.connect = scoped.connect.bind(scoped);
  } else {
    db.query = query;
    db.connect = async () => client;
  }

  let currentUser = 'admin-a';
  auth.api.getSession = async () => ({ user: { id: currentUser, role: USERS[currentUser].userRole || 'user', twoFactorEnabled: true } });
  const app = express();
  app.use(express.json());
  app.use(createManagementRouter());
  app.use(requestErrorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  /** Direct SQL as the database owner, for fixtures and for checking what was stored. */
  const sql = async (text, params = []) => {
    await connectionTail;
    return (await query(text, params)).rows;
  };
  const call = async (path, method = 'GET', body, user = 'admin-a') => {
    currentUser = user;
    const response = await fetch(base + path, {
      method, signal: AbortSignal.timeout(20000), headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let data = null;
    try { data = JSON.parse(text); } catch { data = { unparsed: text }; }
    return { status: response.status, data };
  };
  const audits = (organization = 'org-a') => sql(
    `SELECT id::int AS id, actor_user_id AS actor, action, target_type AS "targetType", target_id AS "targetId",
            department_id AS department, before_values AS before, after_values AS after
       FROM tenant_audit_events WHERE organization_id=$1 ORDER BY id`, [organization]);

  /** A write that must succeed and must add exactly one audit row carrying the acting user. */
  const write = async (path, method, body, status = 200, user = 'admin-a') => {
    const organization = USERS[user].organization;
    const before = await audits(organization);
    const result = await call(path, method, body, user);
    assert.equal(result.status, status, `${method} ${path}: ${JSON.stringify(result.data)}`);
    const after = await audits(organization);
    assert.equal(after.length, before.length + 1, `${method} ${path} writes exactly one audit row`);
    assert.equal(after.at(-1).actor, user, `${method} ${path} audit row names the acting user`);
    assert.equal(after.at(-1).department, null);
    return result.data;
  };

  /** A request that must be refused with this status and code, a message, and no audit row. */
  const refused = async (path, method, body, status, code, user = 'admin-a') => {
    const organization = USERS[user].organization || 'org-a';
    const before = (await audits(organization)).length;
    const result = await call(path, method, body, user);
    assert.equal(result.status, status, `${method} ${path}: ${JSON.stringify(result.data)}`);
    assert.equal(result.data.error?.code, code, `${method} ${path}: ${JSON.stringify(result.data)}`);
    assert.ok(typeof result.data.error.message === 'string' && result.data.error.message.length > 10, `${method} ${path} explains the refusal`);
    assert.equal((await audits(organization)).length, before, `${method} ${path} refused, so nothing is audited`);
    return result.data.error;
  };

  const close = async () => {
    await new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); });
    await connectionTail;
    db.query = saved.query;
    db.connect = saved.connect;
    auth.api.getSession = saved.getSession;
    await pg.close();
  };
  return { call, write, refused, sql, audits, close };
}

/** The periods of the default "Regular day" template without its last lesson: five lessons a day. */
export const FIVE_LESSONS = [
  { kind: 'lesson', name: 'Period 1', startsAt: '08:00', endsAt: '08:55' },
  { kind: 'lesson', name: 'Period 2', startsAt: '08:55', endsAt: '09:50' },
  { kind: 'lesson', name: 'Period 3', startsAt: '09:50', endsAt: '10:40' },
  { kind: 'lesson', name: 'Period 4', startsAt: '10:40', endsAt: '11:30' },
  { kind: 'break', name: 'Break', startsAt: '11:30', endsAt: '12:00' },
  { kind: 'lesson', name: 'Period 5', startsAt: '12:00', endsAt: '13:00' },
];

/**
 * A school year with the default week (30 lesson periods), one grade and one
 * section, created through the routes. subjects: [[name, code, periods]].
 */
export async function schoolWithGrade(h, { user = 'admin-a', yearName = '2026-27', startsOn = '2026-08-01', endsOn = '2027-05-31',
  gradeName = 'Grade 7', level = 7, subjects = [] } = {}) {
  const year = (await h.write('/school/years', 'POST', { name: yearName, startsOn, endsOn }, 201, user)).year;
  const grade = (await h.write('/school/grades', 'POST', { name: gradeName, level }, 201, user)).grade;
  const section = (await h.write('/school/sections', 'POST', { yearId: year.id, gradeId: grade.id, name: 'A' }, 201, user)).section;
  const rows = [];
  const subjectRows = [];
  for (const [name, code, periodsPerWeek] of subjects) {
    const subject = (await h.write('/school/subjects', 'POST', { name, code }, 201, user)).subject;
    subjectRows.push(subject);
    rows.push((await h.write('/school/curriculum', 'POST', { yearId: year.id, gradeId: grade.id, subjectId: subject.id, periodsPerWeek }, 201, user)).row);
  }
  return { year, grade, section, subjects: subjectRows, rows };
}

export const SIX_SUBJECTS = [
  ['English', 'ENG', 5], ['Urdu', 'URD', 5], ['Mathematics', 'MAT', 5], ['Science', 'SCI', 5], ['Social Studies', 'SST', 5], ['Islamiyat', 'ISL', 5],
];
