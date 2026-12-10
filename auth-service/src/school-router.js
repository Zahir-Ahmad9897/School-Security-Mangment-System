// School setup API (FR-SCHOOL-001 to FR-SCHOOL-010): school years and terms,
// grades and sections, subjects, the curriculum of each grade with its books,
// bell schedules and the school week, teachers with the subjects and grades
// they may teach, and who teaches what in each section.
//
// The rules live in school-policy.js. Every route here runs in one
// transaction: a write first takes a lock for the school, so two saves cannot
// both pass a check that only one of them may pass, then loads the rows the
// rule needs, asks the policy for the verdict, writes, and adds one audit row.
//
// Every id is looked up together with the caller's organization. An id of
// another school is answered exactly like an id that does not exist
// (INV-SCHOOL-005). Request bodies are never logged.
import { randomUUID } from 'node:crypto';
import { createSafeRouter as Router } from './safe-router.js';
import { db } from './db.js';
import {
  STATUS_BY_CODE, brokenAssignments, buildRequirements, cleanName, defaultBellPeriods, isEligible, overAllocatedGrades,
  overAllocationMessage, sectionList, summarize, validateBellPeriods, validateBook, validateCurriculumRow,
  validateEligibilityItems, validateGrade, validateSection, validateSubject, validateTeacher, validateTerm, validateWeekDays,
  validateYear, validateYearStatusChange, weekTooShortMessage, weeklyLessonSlots,
} from './school-policy.js';

const ADMIN_ROLES = new Set(['owner', 'org_admin']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WEEKDAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7];

const DAY = (column) => `to_char(${column},'YYYY-MM-DD')`;
const CLOCK = (column) => `to_char(${column},'HH24:MI')`;
const YEAR = `id::text, name, ${DAY('starts_on')} AS "startsOn", ${DAY('ends_on')} AS "endsOn", status`;
const TERM = `id::text, school_year_id::text AS "yearId", name, ordinal, ${DAY('starts_on')} AS "startsOn", ${DAY('ends_on')} AS "endsOn"`;
const GRADE = 'id::text, name, level';
const SECTION = 'id::text, school_year_id::text AS "yearId", grade_id::text AS "gradeId", name';
const SUBJECT = 'id::text, name, code';
const ROW = `id::text, school_year_id::text AS "yearId", grade_id::text AS "gradeId", subject_id::text AS "subjectId",
  periods_per_week AS "periodsPerWeek", double_periods_per_week AS "doublePeriodsPerWeek", distribution`;
const BOOK = 'id::text, title, publisher, sort_order AS "sortOrder"';
const PERIOD = `id::text, ordinal, kind, name, ${CLOCK('starts_at')} AS "startsAt", ${CLOCK('ends_at')} AS "endsAt"`;
const ASSIGNMENT = 'id::text, section_id::text AS "sectionId", curriculum_id::text AS "curriculumId", teacher_id::text AS "teacherId"';
const ELIGIBILITY = 'id::text, subject_id::text AS "subjectId", min_level AS "minLevel", max_level AS "maxLevel"';

class SchoolError extends Error {
  constructor(code, message, details) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

// What the database itself refused, when two saves raced past a check or a row
// changed between the page loading and the save.
const DATABASE_REFUSALS = {
  23505: { code: 'duplicate', message: 'Something with that name or number already exists. Reload the page and try again.' },
  23503: { code: 'in_use', message: 'The change refers to something that no longer exists or is still in use. Reload the page and try again.' },
  23514: { code: 'invalid', message: 'One of the values is not allowed. Check the form and try again.' },
  '22P02': { code: 'invalid', message: 'One of the values is not valid. Check the form and try again.' },
  42501: { code: 'forbidden', message: 'This change is outside your school.' },
};

const refuse = (code, message, details) => { throw new SchoolError(code, message, details); };
const accept = (verdict) => (verdict.ok ? verdict.value : refuse(verdict.code, verdict.message, verdict.details));
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const has = (body, key) => body[key] !== undefined;
const without = ({ id, ...rest }) => rest;
const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const listed = (items, limit = 8) => (items.length <= limit ? items.join(', ')
  : `${items.slice(0, limit).join(', ')} and ${items.length - limit} more`);
const byText = (left, right) => String(left).localeCompare(String(right), 'en', { numeric: true, sensitivity: 'base' });
const lessonCount = (periods) => periods.filter((period) => period.kind === 'lesson').length;

function sendError(response, cause) {
  if (cause instanceof SchoolError) {
    return response.status(STATUS_BY_CODE[cause.code] || 400)
      .json({ error: { message: cause.message, code: cause.code, ...(cause.details ? { details: cause.details } : {}) } });
  }
  const known = DATABASE_REFUSALS[cause?.code];
  if (known) return response.status(STATUS_BY_CODE[known.code]).json({ error: { message: known.message, code: known.code } });
  console.error('school_setup_failed', { code: cause?.code, constraint: cause?.constraint });
  return response.status(500).json({ error: { message: 'The request could not be completed. Nothing was changed. Try again.', code: 'server_error' } });
}

/**
 * One route: the admin check, one transaction, and the error body of the
 * contract. A write also takes the school's setup lock for the transaction.
 */
function route(status, write, handler) {
  return async (request, response) => {
    let client;
    try {
      const membership = request.actor?.memberships?.find((item) => ADMIN_ROLES.has(item.role));
      if (!membership) refuse('forbidden', 'School setup is open only to the owner and the administrators of the school.');
      client = await db.connect();
      await client.query('BEGIN');
      const ctx = {
        org: membership.organizationId,
        actorId: request.actor.user.id,
        params: request.params,
        query: request.query || {},
        body: isRecord(request.body) ? request.body : {},
        q: async (text, values = []) => (await client.query(text, values)).rows,
      };
      if (write) await ctx.q('SELECT pg_advisory_xact_lock(hashtext($1))', [`school-setup:${ctx.org}`]);
      const result = await handler(ctx);
      await client.query('COMMIT');
      return response.status(status).json(result);
    } catch (cause) {
      if (client) {
        try { await client.query('ROLLBACK'); } catch { /* the connection is discarded when released */ }
      }
      return sendError(response, cause);
    } finally {
      client?.release();
    }
  };
}

function audit(ctx, action, targetType, targetId, before, after) {
  return ctx.q(
    `INSERT INTO tenant_audit_events(organization_id,actor_user_id,action,target_type,target_id,before_values,after_values)
     VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb)`,
    [ctx.org, ctx.actorId, action, targetType, targetId,
      before === null ? null : JSON.stringify(before), after === null ? null : JSON.stringify(after)],
  );
}

// ---------------------------------------------------------------- lookups

const notFound = (what) => refuse('not_found', `That ${what} was not found in this school. It may have been deleted; reload the page.`);

/** One row by id inside the caller's school; anything else is "not found". */
async function one(ctx, what, sql, id) {
  if (typeof id !== 'string' || !UUID.test(id)) notFound(what);
  const rows = await ctx.q(sql, [ctx.org, id.toLowerCase()]);
  return rows[0] || notFound(what);
}

/** An id the request body must carry. Whether it exists is decided by the lookup. */
function bodyId(body, key, what) {
  const value = body[key];
  if (value === undefined || value === null || value === '') refuse('invalid', `Choose a ${what}.`);
  if (typeof value !== 'string') refuse('invalid', `The ${what} is not valid.`);
  return value;
}

const findYear = (ctx, id, lock = false) => one(ctx, 'school year',
  `SELECT ${YEAR} FROM school_years WHERE organization_id=$1 AND id=$2${lock ? ' FOR UPDATE' : ''}`, id);
const findTerm = (ctx, id) => one(ctx, 'term', `SELECT ${TERM} FROM school_terms WHERE organization_id=$1 AND id=$2`, id);
const findGrade = (ctx, id) => one(ctx, 'grade', `SELECT ${GRADE} FROM school_grades WHERE organization_id=$1 AND id=$2`, id);
const findSection = (ctx, id) => one(ctx, 'section', `SELECT ${SECTION} FROM school_sections WHERE organization_id=$1 AND id=$2`, id);
const findSubject = (ctx, id) => one(ctx, 'subject', `SELECT ${SUBJECT} FROM school_subjects WHERE organization_id=$1 AND id=$2`, id);
const findRow = (ctx, id) => one(ctx, 'subject of the grade', `SELECT ${ROW} FROM school_curriculum WHERE organization_id=$1 AND id=$2`, id);
const findBook = (ctx, id) => one(ctx, 'book',
  `SELECT ${BOOK}, curriculum_id::text AS "rowId" FROM school_books WHERE organization_id=$1 AND id=$2`, id);
/** Teachers who are not archived. Archived teachers are out of reach of these routes. */
const findTeacher = (ctx, id) => one(ctx, 'teacher',
  `SELECT t.id::text, p.id::text AS "personId", p.name, p.registration_number AS "staffNumber"
     FROM teachers t JOIN people p ON p.id=t.person_id AND p.organization_id=t.organization_id
    WHERE t.organization_id=$1 AND t.id=$2 AND t.archived_at IS NULL AND p.archived_at IS NULL FOR UPDATE OF t`, id);

async function findTemplate(ctx, id) {
  const template = await one(ctx, 'bell schedule', 'SELECT id::text, name FROM school_bell_templates WHERE organization_id=$1 AND id=$2', id);
  template.periods = await ctx.q(`SELECT ${PERIOD} FROM school_bell_periods WHERE organization_id=$1 AND template_id=$2 ORDER BY ordinal`, [ctx.org, template.id]);
  return template;
}

/** A closed year is a frozen record (FR-SCHOOL-001): nothing inside it is written again. */
function mustBeOpen(year) {
  if (year.status === 'closed') {
    refuse('year_closed', `${year.name} is closed. A closed school year is kept as a record and can no longer be changed.`, { yearId: year.id });
  }
  return year;
}
const openYear = async (ctx, id) => mustBeOpen(await findYear(ctx, id, true));

// ---------------------------------------------------------------- lists

const yearsOf = (ctx) => ctx.q(`SELECT ${YEAR} FROM school_years WHERE organization_id=$1 ORDER BY starts_on, lower(name)`, [ctx.org]);
const termsOf = (ctx, yearId) => ctx.q(`SELECT ${TERM} FROM school_terms WHERE organization_id=$1 AND school_year_id=$2 ORDER BY ordinal, starts_on`, [ctx.org, yearId]);
const gradesOf = (ctx) => ctx.q(`SELECT ${GRADE} FROM school_grades WHERE organization_id=$1 ORDER BY level`, [ctx.org]);
const subjectsOf = (ctx) => ctx.q(`SELECT ${SUBJECT} FROM school_subjects WHERE organization_id=$1 ORDER BY lower(name)`, [ctx.org]);
const sectionsOf = (ctx, yearId) => ctx.q(`SELECT ${SECTION} FROM school_sections WHERE organization_id=$1 AND school_year_id=$2 ORDER BY lower(name)`, [ctx.org, yearId]);
const rowsOf = (ctx, yearId) => ctx.q(`SELECT ${ROW} FROM school_curriculum WHERE organization_id=$1 AND school_year_id=$2`, [ctx.org, yearId]);
const booksOf = (ctx, rowId) => ctx.q(`SELECT ${BOOK} FROM school_books WHERE organization_id=$1 AND curriculum_id=$2 ORDER BY sort_order, created_at, lower(title)`, [ctx.org, rowId]);

async function curriculumOf(ctx, yearId) {
  const rows = await rowsOf(ctx, yearId);
  const books = await ctx.q(
    `SELECT b.curriculum_id::text AS "rowId", b.id::text, b.title, b.publisher, b.sort_order AS "sortOrder"
       FROM school_books b JOIN school_curriculum c ON c.id=b.curriculum_id
      WHERE b.organization_id=$1 AND c.school_year_id=$2 ORDER BY b.sort_order, b.created_at, lower(b.title)`, [ctx.org, yearId]);
  const byRow = new Map(rows.map((row) => [row.id, []]));
  for (const { rowId, ...book } of books) byRow.get(rowId)?.push(book);
  return rows.map((row) => ({ ...row, books: byRow.get(row.id) }));
}

async function bellTemplatesOf(ctx) {
  const templates = await ctx.q('SELECT id::text, name FROM school_bell_templates WHERE organization_id=$1 ORDER BY created_at, lower(name)', [ctx.org]);
  const periods = await ctx.q(`SELECT template_id::text AS "templateId", ${PERIOD} FROM school_bell_periods WHERE organization_id=$1 ORDER BY ordinal`, [ctx.org]);
  const byTemplate = new Map(templates.map((template) => [template.id, []]));
  for (const { templateId, ...period } of periods) byTemplate.get(templateId)?.push(period);
  return templates.map((template) => ({ ...template, periods: byTemplate.get(template.id) }));
}

/** Always seven items; a weekday without a stored bell schedule has no school. */
async function weekDaysOf(ctx, yearId) {
  const rows = await ctx.q('SELECT weekday, template_id::text AS "templateId" FROM school_week_days WHERE organization_id=$1 AND school_year_id=$2', [ctx.org, yearId]);
  const chosen = new Map(rows.map((row) => [row.weekday, row.templateId]));
  return WEEKDAYS.map((weekday) => ({ weekday, templateId: chosen.get(weekday) ?? null }));
}

async function eligibilityByTeacher(ctx) {
  const rows = await ctx.q(
    `SELECT e.teacher_id::text AS "teacherId", e.id::text, e.subject_id::text AS "subjectId", e.min_level AS "minLevel", e.max_level AS "maxLevel"
       FROM school_teacher_eligibility e JOIN school_subjects s ON s.id=e.subject_id
      WHERE e.organization_id=$1 ORDER BY lower(s.name)`, [ctx.org]);
  const byTeacher = new Map();
  for (const { teacherId, ...row } of rows) byTeacher.set(teacherId, [...(byTeacher.get(teacherId) || []), row]);
  return byTeacher;
}

/** The teachers who are not archived, each with the subjects and grades they may teach. */
async function teachersOf(ctx) {
  const teachers = await ctx.q(
    `SELECT t.id::text, p.name, p.registration_number AS "staffNumber"
       FROM teachers t JOIN people p ON p.id=t.person_id AND p.organization_id=t.organization_id
      WHERE t.organization_id=$1 AND t.archived_at IS NULL AND p.archived_at IS NULL
      ORDER BY lower(p.name), p.registration_number`, [ctx.org]);
  const eligibility = await eligibilityByTeacher(ctx);
  return teachers.map((teacher) => ({ ...teacher, eligibility: eligibility.get(teacher.id) || [] }));
}

/** The assignments of one year whose teacher is not archived; the others count as unassigned. */
const assignmentsOf = (ctx, yearId) => ctx.q(
  `SELECT a.id::text, a.section_id::text AS "sectionId", a.curriculum_id::text AS "curriculumId", a.teacher_id::text AS "teacherId"
     FROM school_teaching_assignments a
     JOIN school_sections s ON s.id=a.section_id
     JOIN teachers t ON t.id=a.teacher_id
     JOIN people p ON p.id=t.person_id
    WHERE a.organization_id=$1 AND s.school_year_id=$2 AND t.archived_at IS NULL AND p.archived_at IS NULL
    ORDER BY a.created_at, a.id`, [ctx.org, yearId]);

/**
 * Assignments in years that are not closed, held by teachers who are not
 * archived: the ones an edit elsewhere must not break. `where` narrows them;
 * its parameters start at $2.
 */
const openAssignments = (ctx, where, values) => ctx.q(
  `SELECT a.id::text, a.section_id::text AS "sectionId", a.curriculum_id::text AS "curriculumId", a.teacher_id::text AS "teacherId",
          p.name AS "teacherName", s.name AS "sectionName", g.id::text AS "gradeId", g.name AS "gradeName", g.level AS "gradeLevel",
          c.subject_id::text AS "subjectId", sub.name AS "subjectName", y.name AS "yearName"
     FROM school_teaching_assignments a
     JOIN school_sections s ON s.id=a.section_id
     JOIN school_years y ON y.id=s.school_year_id
     JOIN school_grades g ON g.id=s.grade_id
     JOIN school_curriculum c ON c.id=a.curriculum_id
     JOIN school_subjects sub ON sub.id=c.subject_id
     JOIN teachers t ON t.id=a.teacher_id
     JOIN people p ON p.id=t.person_id
    WHERE a.organization_id=$1 AND y.status<>'closed' AND t.archived_at IS NULL AND p.archived_at IS NULL AND ${where}
    ORDER BY g.level, lower(s.name), lower(sub.name)`, [ctx.org, ...values]);

/** Which of these assignments the teacher would no longer be eligible for (INV-SCHOOL-003). */
function broken(held, eligibility, levelOf = (item) => item.gradeLevel) {
  return brokenAssignments({
    assignments: held,
    sections: held.map((item) => ({ id: item.sectionId, name: item.sectionName, gradeId: item.gradeId })),
    grades: held.map((item) => ({ id: item.gradeId, name: item.gradeName, level: levelOf(item) })),
    curriculum: held.map((item) => ({ id: item.curriculumId, subjectId: item.subjectId })),
    eligibilityByTeacher: eligibility,
  });
}
const assignmentReferences = (items) => ({
  referredBy: items.slice(0, 50).map((item) => ({ type: 'assignment', id: item.id, label: `${item.gradeName} ${item.sectionName}, ${item.subjectName}` })),
});

// ---------------------------------------------------------------- shared writes

/**
 * The school's automatic unit in the older directory tables, which still
 * require one for every teacher. Created once with code SCHOOL; never listed.
 */
async function ensureSchoolUnit(ctx) {
  const existing = await ctx.q('SELECT 1 FROM departments WHERE organization_id=$1 LIMIT 1', [ctx.org]);
  if (existing.length) return;
  await ctx.q(`INSERT INTO departments(id,organization_id,code,name) VALUES($1,$2,'SCHOOL','School') ON CONFLICT (organization_id,code) DO NOTHING`,
    [randomUUID(), ctx.org]);
}

async function schoolUnitId(ctx) {
  const find = () => ctx.q(
    `SELECT id::text FROM departments WHERE organization_id=$1 AND archived_at IS NULL ORDER BY (code='SCHOOL') DESC, created_at, id LIMIT 1`, [ctx.org]);
  const existing = await find();
  if (existing.length) return existing[0].id;
  await ctx.q(`INSERT INTO departments(id,organization_id,code,name) VALUES($1,$2,'SCHOOL','School')
     ON CONFLICT (organization_id,code) DO UPDATE SET archived_at=NULL, updated_at=NOW()`, [randomUUID(), ctx.org]);
  return (await find())[0].id;
}

async function insertPeriods(ctx, templateId, periods) {
  const values = [];
  const places = periods.map((period, index) => {
    values.push(randomUUID(), period.ordinal, period.kind, period.name, period.startsAt, period.endsAt);
    const at = 2 + index * 6;
    return `($${at + 1},$1,$2,$${at + 2},$${at + 3},$${at + 4},$${at + 5}::time,$${at + 6}::time)`;
  });
  await ctx.q(`INSERT INTO school_bell_periods(id,organization_id,template_id,ordinal,kind,name,starts_at,ends_at) VALUES ${places.join(',')}`,
    [ctx.org, templateId, ...values]);
}

async function saveWeek(ctx, yearId, days) {
  await ctx.q('DELETE FROM school_week_days WHERE organization_id=$1 AND school_year_id=$2', [ctx.org, yearId]);
  const values = [];
  const places = days.map((day, index) => {
    values.push(randomUUID(), day.weekday, day.templateId);
    const at = 2 + index * 3;
    return `($${at + 1},$1,$2,$${at + 2},$${at + 3})`;
  });
  await ctx.q(`INSERT INTO school_week_days(id,organization_id,school_year_id,weekday,template_id) VALUES ${places.join(',')}`, [ctx.org, yearId, ...values]);
}

/** Terms are numbered by start date, whatever order they were entered in. */
const renumberTerms = (ctx, yearId) => ctx.q(
  `UPDATE school_terms t SET ordinal=n.place
     FROM (SELECT id, (row_number() OVER (ORDER BY starts_on, id))::int AS place
             FROM school_terms WHERE organization_id=$1 AND school_year_id=$2) n
    WHERE t.id=n.id AND t.ordinal<>n.place`, [ctx.org, yearId]);

/** Refuses a bell schedule or week change that would leave a grade with too few periods (INV-SCHOOL-002). */
function refuseShortWeeks(found) {
  if (!found.length) return;
  refuse('over_allocated', found.map((item) => weekTooShortMessage(item.grades, item.slots, item.year.name)).join(' '), {
    years: found.map((item) => ({ yearId: item.year.id, yearName: item.year.name, weeklyLessonSlots: item.slots, grades: item.grades })),
  });
}

const namesTaken = (items, name, what) => {
  const twin = items.find((item) => item.name.toLowerCase() === name.toLowerCase());
  if (twin) refuse('duplicate', `A ${what} named "${twin.name}" already exists. Choose another name.`);
};

async function pickYear(ctx, requested) {
  if (typeof requested === 'string' && requested.trim()) return findYear(ctx, requested.trim());
  const rows = await ctx.q(`SELECT ${YEAR} FROM school_years WHERE organization_id=$1 ORDER BY (status='active') DESC, starts_on DESC LIMIT 1`, [ctx.org]);
  return rows[0] || null;
}

async function teacherResponse(ctx, teacherId) {
  const teacher = await findTeacher(ctx, teacherId);
  const eligibility = await ctx.q(
    `SELECT e.id::text, e.subject_id::text AS "subjectId", e.min_level AS "minLevel", e.max_level AS "maxLevel"
       FROM school_teacher_eligibility e JOIN school_subjects s ON s.id=e.subject_id
      WHERE e.organization_id=$1 AND e.teacher_id=$2 ORDER BY lower(s.name)`, [ctx.org, teacher.id]);
  return { id: teacher.id, name: teacher.name, staffNumber: teacher.staffNumber, eligibility };
}

/** The staff number as it would be stored, or null when the request did not send a usable one. */
const staffNumberOf = (value) => (typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : null);

/** People of the school who already use this number, other than the person given. Archived people keep theirs. */
const staffNumberHolders = (ctx, staffNumber, exceptPersonId = null) => (staffNumber ? ctx.q(
  `SELECT registration_number AS "staffNumber" FROM people
    WHERE organization_id=$1 AND lower(registration_number)=lower($2) AND ($3::uuid IS NULL OR id<>$3::uuid) LIMIT 1`,
  [ctx.org, staffNumber, exceptPersonId]) : []);

export function createSchoolRouter() {
  const router = Router();

  // ------------------------------------------------------------ reading

  router.get('/school/setup', route(200, false, async (ctx) => {
    await ensureSchoolUnit(ctx);
    const year = await pickYear(ctx, ctx.query.yearId);
    const years = await yearsOf(ctx);
    const grades = await gradesOf(ctx);
    const subjects = await subjectsOf(ctx);
    const bellTemplates = await bellTemplatesOf(ctx);
    const teachers = await teachersOf(ctx);
    const level = new Map(grades.map((grade) => [grade.id, grade.level]));
    const subjectName = new Map(subjects.map((subject) => [subject.id, subject.name]));
    const terms = year ? await termsOf(ctx, year.id) : [];
    const sections = (year ? await sectionsOf(ctx, year.id) : [])
      .sort((left, right) => level.get(left.gradeId) - level.get(right.gradeId) || byText(left.name, right.name));
    const curriculum = (year ? await curriculumOf(ctx, year.id) : [])
      .sort((left, right) => level.get(left.gradeId) - level.get(right.gradeId) || byText(subjectName.get(left.subjectId), subjectName.get(right.subjectId)));
    const weekDays = year ? await weekDaysOf(ctx, year.id) : WEEKDAYS.map((weekday) => ({ weekday, templateId: null }));
    const assignments = year ? await assignmentsOf(ctx, year.id) : [];
    const slots = weeklyLessonSlots(weekDays, bellTemplates);
    return {
      year, years, terms, grades, sections, subjects, curriculum, bellTemplates, weekDays, teachers, assignments,
      summary: summarize({ grades, sections, curriculum, assignments, slots, teachers }),
    };
  }));

  // One item per section and subject of its grade. Books play no part (INV-SCHOOL-001).
  router.get('/school/requirements', route(200, false, async (ctx) => {
    const year = await pickYear(ctx, ctx.query.yearId);
    if (!year) return { yearId: null, weeklyLessonSlots: 0, requirements: [] };
    const requirements = buildRequirements({
      sections: await sectionsOf(ctx, year.id),
      grades: await gradesOf(ctx),
      subjects: await subjectsOf(ctx),
      curriculum: await rowsOf(ctx, year.id),
      assignments: await assignmentsOf(ctx, year.id),
      teachers: await teachersOf(ctx),
    });
    return { yearId: year.id, weeklyLessonSlots: weeklyLessonSlots(await weekDaysOf(ctx, year.id), await bellTemplatesOf(ctx)), requirements };
  }));

  // ------------------------------------------------------------ school years

  router.post('/school/years', route(201, true, async (ctx) => {
    const value = accept(validateYear(ctx.body, await yearsOf(ctx)));
    const id = randomUUID();
    await ctx.q(`INSERT INTO school_years(id,organization_id,name,starts_on,ends_on,status) VALUES($1,$2,$3,$4::date,$5::date,'draft')`,
      [id, ctx.org, value.name, value.startsOn, value.endsOn]);
    // The week: a first year gets "Regular day" on Monday to Friday; later
    // years start with the week of the year before them.
    let days = WEEKDAYS.map((weekday) => ({ weekday, templateId: null }));
    const anyTemplate = await ctx.q('SELECT 1 FROM school_bell_templates WHERE organization_id=$1 LIMIT 1', [ctx.org]);
    if (!anyTemplate.length) {
      const templateId = randomUUID();
      await ctx.q(`INSERT INTO school_bell_templates(id,organization_id,name) VALUES($1,$2,'Regular day')`, [templateId, ctx.org]);
      await insertPeriods(ctx, templateId, accept(validateBellPeriods(defaultBellPeriods())));
      days = WEEKDAYS.map((weekday) => ({ weekday, templateId: weekday <= 5 ? templateId : null }));
    } else {
      const source = await ctx.q(
        `SELECT id::text FROM school_years WHERE organization_id=$1 AND id<>$2
          ORDER BY (starts_on < $3::date) DESC, CASE WHEN starts_on < $3::date THEN starts_on END DESC, starts_on ASC LIMIT 1`,
        [ctx.org, id, value.startsOn]);
      if (source.length) days = await weekDaysOf(ctx, source[0].id);
    }
    await saveWeek(ctx, id, days);
    const year = await findYear(ctx, id);
    await audit(ctx, 'CREATE_SCHOOL_YEAR', 'school_year', id, null, without(year));
    return { year };
  }));

  router.patch('/school/years/:yearId', route(200, true, async (ctx) => {
    const year = await openYear(ctx, ctx.params.yearId);
    const { body } = ctx;
    const editsDetails = ['name', 'startsOn', 'endsOn'].some((key) => has(body, key));
    if (!editsDetails && !has(body, 'status')) refuse('invalid', 'Send the name, dates or status to change.');
    const others = (await yearsOf(ctx)).filter((item) => item.id !== year.id);
    const value = editsDetails ? accept(validateYear({
      name: has(body, 'name') ? body.name : year.name,
      startsOn: has(body, 'startsOn') ? body.startsOn : year.startsOn,
      endsOn: has(body, 'endsOn') ? body.endsOn : year.endsOn,
    }, others, await termsOf(ctx, year.id))) : year;
    const status = has(body, 'status') ? accept(validateYearStatusChange(year.status, body.status, others)) : year.status;
    await ctx.q('UPDATE school_years SET name=$3, starts_on=$4::date, ends_on=$5::date, status=$6, updated_at=NOW() WHERE organization_id=$1 AND id=$2',
      [ctx.org, year.id, value.name, value.startsOn, value.endsOn, status]);
    const saved = await findYear(ctx, year.id);
    await audit(ctx, 'UPDATE_SCHOOL_YEAR', 'school_year', year.id, without(year), without(saved));
    return { year: saved };
  }));

  router.delete('/school/years/:yearId', route(200, true, async (ctx) => {
    const year = await openYear(ctx, ctx.params.yearId);
    if (year.status !== 'draft') {
      refuse('rule', `Only a draft school year can be deleted. ${year.name} is ${year.status}; close it when the year is over instead.`);
    }
    // Assignments first: they refer to both the sections and the curriculum of the year.
    await ctx.q(
      `DELETE FROM school_teaching_assignments WHERE organization_id=$1
          AND section_id IN (SELECT id FROM school_sections WHERE organization_id=$1 AND school_year_id=$2)`, [ctx.org, year.id]);
    await ctx.q('DELETE FROM school_years WHERE organization_id=$1 AND id=$2', [ctx.org, year.id]);
    await audit(ctx, 'DELETE_SCHOOL_YEAR', 'school_year', year.id, without(year), null);
    return { deleted: true };
  }));

  // ------------------------------------------------------------ terms

  router.post('/school/years/:yearId/terms', route(201, true, async (ctx) => {
    const year = await openYear(ctx, ctx.params.yearId);
    const terms = await termsOf(ctx, year.id);
    const value = accept(validateTerm(ctx.body, year, terms));
    const id = randomUUID();
    await ctx.q('INSERT INTO school_terms(id,organization_id,school_year_id,name,ordinal,starts_on,ends_on) VALUES($1,$2,$3,$4,$5,$6::date,$7::date)',
      [id, ctx.org, year.id, value.name, terms.length + 1, value.startsOn, value.endsOn]);
    await renumberTerms(ctx, year.id);
    const term = await findTerm(ctx, id);
    await audit(ctx, 'CREATE_SCHOOL_TERM', 'school_term', id, null, without(term));
    return { term };
  }));

  router.patch('/school/terms/:termId', route(200, true, async (ctx) => {
    const term = await findTerm(ctx, ctx.params.termId);
    const year = await openYear(ctx, term.yearId);
    const { body } = ctx;
    if (!['name', 'startsOn', 'endsOn'].some((key) => has(body, key))) refuse('invalid', 'Send the name or dates to change.');
    const others = (await termsOf(ctx, year.id)).filter((item) => item.id !== term.id);
    const value = accept(validateTerm({
      name: has(body, 'name') ? body.name : term.name,
      startsOn: has(body, 'startsOn') ? body.startsOn : term.startsOn,
      endsOn: has(body, 'endsOn') ? body.endsOn : term.endsOn,
    }, year, others));
    await ctx.q('UPDATE school_terms SET name=$3, starts_on=$4::date, ends_on=$5::date, updated_at=NOW() WHERE organization_id=$1 AND id=$2',
      [ctx.org, term.id, value.name, value.startsOn, value.endsOn]);
    await renumberTerms(ctx, year.id);
    const saved = await findTerm(ctx, term.id);
    await audit(ctx, 'UPDATE_SCHOOL_TERM', 'school_term', term.id, without(term), without(saved));
    return { term: saved };
  }));

  router.delete('/school/terms/:termId', route(200, true, async (ctx) => {
    const term = await findTerm(ctx, ctx.params.termId);
    const year = await openYear(ctx, term.yearId);
    await ctx.q('DELETE FROM school_terms WHERE organization_id=$1 AND id=$2', [ctx.org, term.id]);
    await renumberTerms(ctx, year.id);
    await audit(ctx, 'DELETE_SCHOOL_TERM', 'school_term', term.id, without(term), null);
    return { deleted: true };
  }));

  // ------------------------------------------------------------ grades

  router.post('/school/grades', route(201, true, async (ctx) => {
    const value = accept(validateGrade(ctx.body, await gradesOf(ctx)));
    const id = randomUUID();
    await ctx.q('INSERT INTO school_grades(id,organization_id,name,level) VALUES($1,$2,$3,$4)', [id, ctx.org, value.name, value.level]);
    const grade = { id, ...value };
    await audit(ctx, 'CREATE_SCHOOL_GRADE', 'school_grade', id, null, value);
    return { grade };
  }));

  router.patch('/school/grades/:gradeId', route(200, true, async (ctx) => {
    const grade = await findGrade(ctx, ctx.params.gradeId);
    const { body } = ctx;
    if (!has(body, 'name') && !has(body, 'level')) refuse('invalid', 'Send the name or level to change.');
    const others = (await gradesOf(ctx)).filter((item) => item.id !== grade.id);
    const value = accept(validateGrade({ name: has(body, 'name') ? body.name : grade.name, level: has(body, 'level') ? body.level : grade.level }, others));
    if (value.level !== grade.level) {
      // A new level must not move the grade out of the range of a teacher who teaches it (INV-SCHOOL-003).
      const held = await openAssignments(ctx, 'g.id=$2', [grade.id]);
      const lost = broken(held, await eligibilityByTeacher(ctx), () => value.level);
      if (lost.length) {
        refuse('in_use', `${grade.name} cannot move to level ${value.level}: ${listed(lost.map((item) => `${item.teacherName} teaches ${item.subjectName} in ${item.gradeName} ${item.sectionName}`))}, and level ${value.level} is outside the grades listed for ${lost.length === 1 ? 'that teacher' : 'those teachers'}. Change the teacher's grades or the assignment first.`,
        assignmentReferences(lost));
      }
    }
    await ctx.q('UPDATE school_grades SET name=$3, level=$4, updated_at=NOW() WHERE organization_id=$1 AND id=$2', [ctx.org, grade.id, value.name, value.level]);
    await audit(ctx, 'UPDATE_SCHOOL_GRADE', 'school_grade', grade.id, without(grade), value);
    return { grade: { id: grade.id, ...value } };
  }));

  router.delete('/school/grades/:gradeId', route(200, true, async (ctx) => {
    const grade = await findGrade(ctx, ctx.params.gradeId);
    const sections = await ctx.q(
      `SELECT s.id::text, s.name, y.name AS "yearName" FROM school_sections s JOIN school_years y ON y.id=s.school_year_id
        WHERE s.organization_id=$1 AND s.grade_id=$2 ORDER BY y.starts_on, lower(s.name)`, [ctx.org, grade.id]);
    const rows = await ctx.q(
      `SELECT c.id::text, sub.name, y.name AS "yearName" FROM school_curriculum c
         JOIN school_years y ON y.id=c.school_year_id JOIN school_subjects sub ON sub.id=c.subject_id
        WHERE c.organization_id=$1 AND c.grade_id=$2 ORDER BY y.starts_on, lower(sub.name)`, [ctx.org, grade.id]);
    if (sections.length || rows.length) {
      const parts = [];
      if (sections.length) parts.push(`${plural(sections.length, 'section')} (${listed(sections.map((item) => `${item.name} in ${item.yearName}`))})`);
      if (rows.length) parts.push(`${plural(rows.length, 'subject')} in its curriculum (${listed(rows.map((item) => `${item.name} in ${item.yearName}`))})`);
      refuse('in_use', `${grade.name} still has ${parts.join(' and ')}. Remove those first.`, { referredBy: [
        ...sections.map((item) => ({ type: 'section', id: item.id, label: `${item.yearName}: ${grade.name} ${item.name}` })),
        ...rows.map((item) => ({ type: 'curriculum', id: item.id, label: `${item.yearName}: ${grade.name}, ${item.name}` })),
      ].slice(0, 50) });
    }
    await ctx.q('DELETE FROM school_grades WHERE organization_id=$1 AND id=$2', [ctx.org, grade.id]);
    await audit(ctx, 'DELETE_SCHOOL_GRADE', 'school_grade', grade.id, without(grade), null);
    return { deleted: true };
  }));

  // ------------------------------------------------------------ sections

  const siblingSections = (ctx, section) => ctx.q(
    `SELECT ${SECTION} FROM school_sections WHERE organization_id=$1 AND school_year_id=$2 AND grade_id=$3 AND id<>$4`,
    [ctx.org, section.yearId, section.gradeId, section.id]);

  router.post('/school/sections', route(201, true, async (ctx) => {
    const yearId = bodyId(ctx.body, 'yearId', 'school year');
    const gradeId = bodyId(ctx.body, 'gradeId', 'grade');
    const year = await openYear(ctx, yearId);
    const grade = await findGrade(ctx, gradeId);
    const id = randomUUID();
    const value = accept(validateSection(ctx.body, await siblingSections(ctx, { id, yearId: year.id, gradeId: grade.id })));
    await ctx.q('INSERT INTO school_sections(id,organization_id,school_year_id,grade_id,name) VALUES($1,$2,$3,$4,$5)', [id, ctx.org, year.id, grade.id, value.name]);
    const section = { id, yearId: year.id, gradeId: grade.id, name: value.name };
    await audit(ctx, 'CREATE_SCHOOL_SECTION', 'school_section', id, null, without(section));
    return { section };
  }));

  router.patch('/school/sections/:sectionId', route(200, true, async (ctx) => {
    const section = await findSection(ctx, ctx.params.sectionId);
    await openYear(ctx, section.yearId);
    const value = accept(validateSection(ctx.body, await siblingSections(ctx, section)));
    await ctx.q('UPDATE school_sections SET name=$3, updated_at=NOW() WHERE organization_id=$1 AND id=$2', [ctx.org, section.id, value.name]);
    const saved = { ...section, name: value.name };
    await audit(ctx, 'UPDATE_SCHOOL_SECTION', 'school_section', section.id, without(section), without(saved));
    return { section: saved };
  }));

  // The teaching assignments of the section go with it.
  router.delete('/school/sections/:sectionId', route(200, true, async (ctx) => {
    const section = await findSection(ctx, ctx.params.sectionId);
    await openYear(ctx, section.yearId);
    const removed = await ctx.q('SELECT COUNT(*)::int AS count FROM school_teaching_assignments WHERE organization_id=$1 AND section_id=$2', [ctx.org, section.id]);
    await ctx.q('DELETE FROM school_sections WHERE organization_id=$1 AND id=$2', [ctx.org, section.id]);
    await audit(ctx, 'DELETE_SCHOOL_SECTION', 'school_section', section.id, { ...without(section), assignmentsRemoved: removed[0].count }, null);
    return { deleted: true };
  }));

  // ------------------------------------------------------------ subjects

  router.post('/school/subjects', route(201, true, async (ctx) => {
    const value = accept(validateSubject(ctx.body, await subjectsOf(ctx)));
    const id = randomUUID();
    await ctx.q('INSERT INTO school_subjects(id,organization_id,name,code) VALUES($1,$2,$3,$4)', [id, ctx.org, value.name, value.code]);
    await audit(ctx, 'CREATE_SCHOOL_SUBJECT', 'school_subject', id, null, value);
    return { subject: { id, ...value } };
  }));

  router.patch('/school/subjects/:subjectId', route(200, true, async (ctx) => {
    const subject = await findSubject(ctx, ctx.params.subjectId);
    const { body } = ctx;
    if (!has(body, 'name') && !has(body, 'code')) refuse('invalid', 'Send the name or code to change.');
    const others = (await subjectsOf(ctx)).filter((item) => item.id !== subject.id);
    const value = accept(validateSubject({ name: has(body, 'name') ? body.name : subject.name, code: has(body, 'code') ? body.code : subject.code }, others));
    await ctx.q('UPDATE school_subjects SET name=$3, code=$4, updated_at=NOW() WHERE organization_id=$1 AND id=$2', [ctx.org, subject.id, value.name, value.code]);
    await audit(ctx, 'UPDATE_SCHOOL_SUBJECT', 'school_subject', subject.id, without(subject), value);
    return { subject: { id: subject.id, ...value } };
  }));

  router.delete('/school/subjects/:subjectId', route(200, true, async (ctx) => {
    const subject = await findSubject(ctx, ctx.params.subjectId);
    const rows = await ctx.q(
      `SELECT c.id::text, g.name AS "gradeName", y.name AS "yearName" FROM school_curriculum c
         JOIN school_years y ON y.id=c.school_year_id JOIN school_grades g ON g.id=c.grade_id
        WHERE c.organization_id=$1 AND c.subject_id=$2 ORDER BY y.starts_on, g.level`, [ctx.org, subject.id]);
    const teachers = await ctx.q(
      `SELECT e.id::text, p.name FROM school_teacher_eligibility e
         JOIN teachers t ON t.id=e.teacher_id JOIN people p ON p.id=t.person_id
        WHERE e.organization_id=$1 AND e.subject_id=$2 AND t.archived_at IS NULL AND p.archived_at IS NULL ORDER BY lower(p.name)`, [ctx.org, subject.id]);
    if (rows.length || teachers.length) {
      const parts = [];
      if (rows.length) parts.push(`it is in the curriculum of ${listed(rows.map((item) => `${item.gradeName} (${item.yearName})`))}`);
      if (teachers.length) parts.push(`it is listed as a subject of ${listed(teachers.map((item) => item.name))}`);
      refuse('in_use', `${subject.name} cannot be deleted: ${parts.join(', and ')}. Remove it there first.`, { referredBy: [
        ...rows.map((item) => ({ type: 'curriculum', id: item.id, label: `${item.yearName}: ${item.gradeName}, ${subject.name}` })),
        ...teachers.map((item) => ({ type: 'eligibility', id: item.id, label: item.name })),
      ].slice(0, 50) });
    }
    // What is left can only belong to archived teachers, who are out of reach of the setup screens.
    await ctx.q('DELETE FROM school_teacher_eligibility WHERE organization_id=$1 AND subject_id=$2', [ctx.org, subject.id]);
    await ctx.q('DELETE FROM school_subjects WHERE organization_id=$1 AND id=$2', [ctx.org, subject.id]);
    await audit(ctx, 'DELETE_SCHOOL_SUBJECT', 'school_subject', subject.id, without(subject), null);
    return { deleted: true };
  }));

  // ------------------------------------------------------------ curriculum and books

  /** Refuses a curriculum change that would give the grade more periods than the week has (INV-SCHOOL-002). */
  async function refuseOverAllocation(ctx, year, grade, rows) {
    const slots = weeklyLessonSlots(await weekDaysOf(ctx, year.id), await bellTemplatesOf(ctx));
    const over = overAllocatedGrades(rows, [grade], slots);
    if (!over.length) return;
    refuse('over_allocated', `${overAllocationMessage(over, slots)}${slots === 0 ? ' Choose the bell schedule of each school day first.' : ''}`,
      { years: [{ yearId: year.id, yearName: year.name, weeklyLessonSlots: slots, grades: over }] });
  }

  router.post('/school/curriculum', route(201, true, async (ctx) => {
    const yearId = bodyId(ctx.body, 'yearId', 'school year');
    const gradeId = bodyId(ctx.body, 'gradeId', 'grade');
    const subjectId = bodyId(ctx.body, 'subjectId', 'subject');
    const year = await openYear(ctx, yearId);
    const grade = await findGrade(ctx, gradeId);
    const subject = await findSubject(ctx, subjectId);
    const value = accept(validateCurriculumRow(ctx.body));
    const rows = await rowsOf(ctx, year.id);
    if (rows.some((row) => row.gradeId === grade.id && row.subjectId === subject.id)) {
      refuse('duplicate', `${grade.name} already has ${subject.name} in ${year.name}. Change the periods of that row instead.`);
    }
    const id = randomUUID();
    const row = { id, yearId: year.id, gradeId: grade.id, subjectId: subject.id, ...value };
    await refuseOverAllocation(ctx, year, grade, [...rows, row]);
    await ctx.q(
      `INSERT INTO school_curriculum(id,organization_id,school_year_id,grade_id,subject_id,periods_per_week,double_periods_per_week,distribution)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
      [id, ctx.org, year.id, grade.id, subject.id, value.periodsPerWeek, value.doublePeriodsPerWeek, value.distribution]);
    await audit(ctx, 'CREATE_SCHOOL_CURRICULUM_ROW', 'school_curriculum_row', id, null, without(row));
    return { row: { ...row, books: [] } };
  }));

  router.patch('/school/curriculum/:rowId', route(200, true, async (ctx) => {
    const row = await findRow(ctx, ctx.params.rowId);
    const year = await openYear(ctx, row.yearId);
    const { body } = ctx;
    const keys = ['periodsPerWeek', 'doublePeriodsPerWeek', 'distribution'];
    if (!keys.some((key) => has(body, key))) refuse('invalid', 'Send the periods, double periods or distribution to change.');
    const value = accept(validateCurriculumRow(Object.fromEntries(keys.map((key) => [key, has(body, key) ? body[key] : row[key]]))));
    const saved = { ...row, ...value };
    if (value.periodsPerWeek > row.periodsPerWeek) {
      const rows = (await rowsOf(ctx, year.id)).map((item) => (item.id === row.id ? saved : item));
      await refuseOverAllocation(ctx, year, await findGrade(ctx, row.gradeId), rows);
    }
    await ctx.q(
      `UPDATE school_curriculum SET periods_per_week=$3, double_periods_per_week=$4, distribution=$5, updated_at=NOW()
        WHERE organization_id=$1 AND id=$2`, [ctx.org, row.id, value.periodsPerWeek, value.doublePeriodsPerWeek, value.distribution]);
    await audit(ctx, 'UPDATE_SCHOOL_CURRICULUM_ROW', 'school_curriculum_row', row.id, without(row), without(saved));
    return { row: { ...saved, books: await booksOf(ctx, row.id) } };
  }));

  // The books of the row go with it.
  router.delete('/school/curriculum/:rowId', route(200, true, async (ctx) => {
    const row = await findRow(ctx, ctx.params.rowId);
    await openYear(ctx, row.yearId);
    const held = await openAssignments(ctx, 'a.curriculum_id=$2', [row.id]);
    if (held.length) {
      refuse('in_use', `${held[0].subjectName} of ${held[0].gradeName} has a teacher in ${sectionList(held)}. Remove the teacher from ${held.length === 1 ? 'that section' : 'those sections'} first.`,
        assignmentReferences(held));
    }
    // Only assignments of archived teachers can be left; they count as unassigned.
    await ctx.q('DELETE FROM school_teaching_assignments WHERE organization_id=$1 AND curriculum_id=$2', [ctx.org, row.id]);
    await ctx.q('DELETE FROM school_curriculum WHERE organization_id=$1 AND id=$2', [ctx.org, row.id]);
    await audit(ctx, 'DELETE_SCHOOL_CURRICULUM_ROW', 'school_curriculum_row', row.id, without(row), null);
    return { deleted: true };
  }));

  router.post('/school/curriculum/:rowId/books', route(201, true, async (ctx) => {
    const row = await findRow(ctx, ctx.params.rowId);
    await openYear(ctx, row.yearId);
    const value = accept(validateBook(ctx.body));
    const last = await ctx.q('SELECT COALESCE(MAX(sort_order),0)::int AS last FROM school_books WHERE organization_id=$1 AND curriculum_id=$2', [ctx.org, row.id]);
    const book = { id: randomUUID(), title: value.title, publisher: value.publisher, sortOrder: value.sortOrder ?? last[0].last + 1 };
    await ctx.q('INSERT INTO school_books(id,organization_id,curriculum_id,title,publisher,sort_order) VALUES($1,$2,$3,$4,$5,$6)',
      [book.id, ctx.org, row.id, book.title, book.publisher, book.sortOrder]);
    await audit(ctx, 'CREATE_SCHOOL_BOOK', 'school_book', book.id, null, { ...without(book), curriculumId: row.id });
    return { book };
  }));

  router.patch('/school/books/:bookId', route(200, true, async (ctx) => {
    const { rowId, ...book } = await findBook(ctx, ctx.params.bookId);
    await openYear(ctx, (await findRow(ctx, rowId)).yearId);
    const { body } = ctx;
    if (!['title', 'publisher', 'sortOrder'].some((key) => has(body, key))) refuse('invalid', 'Send the title, publisher or position to change.');
    const value = accept(validateBook({
      title: has(body, 'title') ? body.title : book.title,
      publisher: has(body, 'publisher') ? body.publisher : book.publisher,
      sortOrder: has(body, 'sortOrder') ? body.sortOrder : book.sortOrder,
    }));
    const saved = { id: book.id, title: value.title, publisher: value.publisher, sortOrder: value.sortOrder ?? book.sortOrder };
    await ctx.q('UPDATE school_books SET title=$3, publisher=$4, sort_order=$5, updated_at=NOW() WHERE organization_id=$1 AND id=$2',
      [ctx.org, book.id, saved.title, saved.publisher, saved.sortOrder]);
    await audit(ctx, 'UPDATE_SCHOOL_BOOK', 'school_book', book.id, without(book), without(saved));
    return { book: saved };
  }));

  router.delete('/school/books/:bookId', route(200, true, async (ctx) => {
    const { rowId, ...book } = await findBook(ctx, ctx.params.bookId);
    await openYear(ctx, (await findRow(ctx, rowId)).yearId);
    await ctx.q('DELETE FROM school_books WHERE organization_id=$1 AND id=$2', [ctx.org, book.id]);
    await audit(ctx, 'DELETE_SCHOOL_BOOK', 'school_book', book.id, { ...without(book), curriculumId: rowId }, null);
    return { deleted: true };
  }));

  // ------------------------------------------------------------ bell schedules and the week

  function templateInput(body) {
    const name = cleanName(body.name);
    if (!name) refuse('invalid', 'Give the bell schedule a name of 1 to 80 characters.');
    return { name, periods: accept(validateBellPeriods(body.periods)) };
  }
  const otherTemplates = (ctx, exceptId) => ctx.q(
    'SELECT id::text, name FROM school_bell_templates WHERE organization_id=$1 AND ($2::uuid IS NULL OR id<>$2::uuid)', [ctx.org, exceptId]);
  const periodValues = (periods) => periods.map(({ id, ...period }) => period);

  router.post('/school/bell-templates', route(201, true, async (ctx) => {
    const value = templateInput(ctx.body);
    namesTaken(await otherTemplates(ctx, null), value.name, 'bell schedule');
    const id = randomUUID();
    await ctx.q('INSERT INTO school_bell_templates(id,organization_id,name) VALUES($1,$2,$3)', [id, ctx.org, value.name]);
    await insertPeriods(ctx, id, value.periods);
    const template = await findTemplate(ctx, id);
    await audit(ctx, 'CREATE_SCHOOL_BELL_TEMPLATE', 'school_bell_template', id, null, { name: template.name, periods: periodValues(template.periods) });
    return { template };
  }));

  router.put('/school/bell-templates/:templateId', route(200, true, async (ctx) => {
    const template = await findTemplate(ctx, ctx.params.templateId);
    const value = templateInput(ctx.body);
    namesTaken(await otherTemplates(ctx, template.id), value.name, 'bell schedule');
    if (lessonCount(value.periods) < lessonCount(template.periods)) {
      // Fewer lessons in this schedule is a shorter week wherever it is used.
      // Closed years are frozen records: they are neither checked nor written.
      const years = await ctx.q(
        `SELECT ${YEAR} FROM school_years WHERE organization_id=$1 AND status<>'closed'
            AND id IN (SELECT school_year_id FROM school_week_days WHERE organization_id=$1 AND template_id=$2)
          ORDER BY starts_on FOR UPDATE`, [ctx.org, template.id]);
      if (years.length) {
        const grades = await gradesOf(ctx);
        const templates = (await bellTemplatesOf(ctx)).map((item) => (item.id === template.id ? { ...item, periods: value.periods } : item));
        const short = [];
        for (const year of years) {
          const slots = weeklyLessonSlots(await weekDaysOf(ctx, year.id), templates);
          const over = overAllocatedGrades(await rowsOf(ctx, year.id), grades, slots);
          if (over.length) short.push({ year, slots, grades: over });
        }
        refuseShortWeeks(short);
      }
    }
    await ctx.q('UPDATE school_bell_templates SET name=$3, updated_at=NOW() WHERE organization_id=$1 AND id=$2', [ctx.org, template.id, value.name]);
    await ctx.q('DELETE FROM school_bell_periods WHERE organization_id=$1 AND template_id=$2', [ctx.org, template.id]);
    await insertPeriods(ctx, template.id, value.periods);
    const saved = await findTemplate(ctx, template.id);
    await audit(ctx, 'UPDATE_SCHOOL_BELL_TEMPLATE', 'school_bell_template', template.id,
      { name: template.name, periods: periodValues(template.periods) }, { name: saved.name, periods: periodValues(saved.periods) });
    return { template: saved };
  }));

  router.delete('/school/bell-templates/:templateId', route(200, true, async (ctx) => {
    const template = await findTemplate(ctx, ctx.params.templateId);
    const days = await ctx.q(
      `SELECT d.id::text, d.weekday, y.name AS "yearName" FROM school_week_days d JOIN school_years y ON y.id=d.school_year_id
        WHERE d.organization_id=$1 AND d.template_id=$2 ORDER BY y.starts_on, d.weekday`, [ctx.org, template.id]);
    if (days.length) {
      const byYear = new Map();
      for (const day of days) byYear.set(day.yearName, [...(byYear.get(day.yearName) || []), WEEKDAY_NAMES[day.weekday - 1]]);
      refuse('in_use', `${template.name} is the bell schedule of ${listed([...byYear].map(([yearName, names]) => `${names.join(', ')} in ${yearName}`), 4)}. Choose another bell schedule for those days first.`,
        { referredBy: days.slice(0, 50).map((day) => ({ type: 'week_day', id: day.id, label: `${day.yearName}: ${WEEKDAY_NAMES[day.weekday - 1]}` })) });
    }
    await ctx.q('DELETE FROM school_bell_templates WHERE organization_id=$1 AND id=$2', [ctx.org, template.id]);
    await audit(ctx, 'DELETE_SCHOOL_BELL_TEMPLATE', 'school_bell_template', template.id, { name: template.name, periods: periodValues(template.periods) }, null);
    return { deleted: true };
  }));

  router.put('/school/years/:yearId/week', route(200, true, async (ctx) => {
    const year = await openYear(ctx, ctx.params.yearId);
    const days = accept(validateWeekDays(ctx.body.days));
    const templates = await bellTemplatesOf(ctx);
    const known = new Set(templates.map((template) => template.id));
    for (const day of days) {
      if (day.templateId === null) continue;
      day.templateId = day.templateId.toLowerCase();
      if (!known.has(day.templateId)) notFound('bell schedule');
    }
    const slots = weeklyLessonSlots(days, templates);
    const over = overAllocatedGrades(await rowsOf(ctx, year.id), await gradesOf(ctx), slots);
    refuseShortWeeks(over.length ? [{ year, slots, grades: over }] : []);
    const before = await weekDaysOf(ctx, year.id);
    await saveWeek(ctx, year.id, days);
    await audit(ctx, 'UPDATE_SCHOOL_WEEK', 'school_year', year.id, { weekDays: before }, { weekDays: days });
    return { weekDays: days };
  }));

  // ------------------------------------------------------------ teachers

  router.post('/school/teachers', route(201, true, async (ctx) => {
    const value = accept(validateTeacher(ctx.body, await staffNumberHolders(ctx, staffNumberOf(ctx.body.staffNumber))));
    const unitId = await schoolUnitId(ctx);
    const personId = randomUUID();
    const id = randomUUID();
    await ctx.q(`INSERT INTO people(id,organization_id,department_id,person_type,registration_number,name) VALUES($1,$2,$3,'faculty',$4,$5)`,
      [personId, ctx.org, unitId, value.staffNumber, value.name]);
    await ctx.q('INSERT INTO teachers(id,organization_id,department_id,person_id) VALUES($1,$2,$3,$4)', [id, ctx.org, unitId, personId]);
    await audit(ctx, 'CREATE_SCHOOL_TEACHER', 'teacher', id, null, value);
    return { teacher: { id, ...value, eligibility: [] } };
  }));

  router.patch('/school/teachers/:teacherId', route(200, true, async (ctx) => {
    const teacher = await findTeacher(ctx, ctx.params.teacherId);
    const { body } = ctx;
    if (!has(body, 'name') && !has(body, 'staffNumber')) refuse('invalid', 'Send the name or staff number to change.');
    let value;
    if (has(body, 'staffNumber')) {
      value = accept(validateTeacher({ name: has(body, 'name') ? body.name : teacher.name, staffNumber: body.staffNumber },
        await staffNumberHolders(ctx, staffNumberOf(body.staffNumber), teacher.personId)));
    } else {
      // A teacher added on an older screen may have no staff number; the name can still be corrected.
      const name = cleanName(body.name);
      if (!name) refuse('invalid', 'Give the teacher a name of 1 to 80 characters.');
      value = { name, staffNumber: teacher.staffNumber };
    }
    await ctx.q('UPDATE people SET name=$3, registration_number=$4, updated_at=NOW() WHERE organization_id=$1 AND id=$2',
      [ctx.org, teacher.personId, value.name, value.staffNumber]);
    await audit(ctx, 'UPDATE_SCHOOL_TEACHER', 'teacher', teacher.id, { name: teacher.name, staffNumber: teacher.staffNumber }, value);
    return { teacher: await teacherResponse(ctx, teacher.id) };
  }));

  // Archives; no row is deleted. Assignments in closed years stay as the record of who taught.
  router.delete('/school/teachers/:teacherId', route(200, true, async (ctx) => {
    const teacher = await findTeacher(ctx, ctx.params.teacherId);
    const held = await openAssignments(ctx, 'a.teacher_id=$2', [teacher.id]);
    if (held.length) {
      refuse('in_use', `${teacher.name} still teaches in ${sectionList(held)}. Give those subjects to another teacher, or remove the teacher there, first.`,
        assignmentReferences(held));
    }
    const enrolled = await ctx.q('SELECT 1 FROM biometric_identity_records WHERE organization_id=$1 AND person_id=$2 AND archived_at IS NULL LIMIT 1',
      [ctx.org, teacher.personId]);
    if (enrolled.length) {
      refuse('in_use', `${teacher.name} still has an active face enrolment. Remove it on the face enrolment screen before archiving the teacher.`,
        { referredBy: [{ type: 'face_enrolment', id: teacher.personId, label: teacher.name }] });
    }
    await ctx.q('UPDATE teachers SET archived_at=NOW() WHERE organization_id=$1 AND id=$2', [ctx.org, teacher.id]);
    await ctx.q(`UPDATE people SET enrollment_status='not_enrolled', archived_at=NOW(), updated_at=NOW() WHERE organization_id=$1 AND id=$2`,
      [ctx.org, teacher.personId]);
    await audit(ctx, 'ARCHIVE_SCHOOL_TEACHER', 'teacher', teacher.id, { name: teacher.name, staffNumber: teacher.staffNumber }, null);
    return { archived: true };
  }));

  router.put('/school/teachers/:teacherId/eligibility', route(200, true, async (ctx) => {
    const teacher = await findTeacher(ctx, ctx.params.teacherId);
    const items = accept(validateEligibilityItems(ctx.body.items));
    const subjects = new Map((await subjectsOf(ctx)).map((subject) => [subject.id, subject]));
    for (const item of items) {
      item.subjectId = item.subjectId.toLowerCase();
      if (!subjects.has(item.subjectId)) notFound('subject');
    }
    // The new list must still cover what the teacher teaches in years that are not closed (INV-SCHOOL-003).
    const lost = broken(await openAssignments(ctx, 'a.teacher_id=$2', [teacher.id]), new Map([[teacher.id, items]]));
    if (lost.length) {
      refuse('in_use', `${teacher.name} teaches ${listed(lost.map((item) => `${item.subjectName} in ${item.gradeName} ${item.sectionName}`))}. Keep ${lost.length === 1 ? 'that subject and grade' : 'those subjects and grades'} in the list, or give ${lost.length === 1 ? 'that section' : 'those sections'} another teacher first.`,
        assignmentReferences(lost));
    }
    const before = await ctx.q(`SELECT ${ELIGIBILITY} FROM school_teacher_eligibility WHERE organization_id=$1 AND teacher_id=$2`, [ctx.org, teacher.id]);
    await ctx.q('DELETE FROM school_teacher_eligibility WHERE organization_id=$1 AND teacher_id=$2', [ctx.org, teacher.id]);
    for (const item of items) {
      await ctx.q('INSERT INTO school_teacher_eligibility(id,organization_id,teacher_id,subject_id,min_level,max_level) VALUES($1,$2,$3,$4,$5,$6)',
        [randomUUID(), ctx.org, teacher.id, item.subjectId, item.minLevel, item.maxLevel]);
    }
    await audit(ctx, 'UPDATE_SCHOOL_TEACHER_ELIGIBILITY', 'teacher', teacher.id, { items: before.map(without) }, { items });
    return { eligibility: (await teacherResponse(ctx, teacher.id)).eligibility };
  }));

  // ------------------------------------------------------------ who teaches what

  router.put('/school/assignments', route(200, true, async (ctx) => {
    const { body } = ctx;
    const sectionId = bodyId(body, 'sectionId', 'section');
    const curriculumId = bodyId(body, 'curriculumId', 'subject of the grade');
    if (body.teacherId === undefined) refuse('invalid', 'Choose a teacher, or send the teacher as null to leave the subject unassigned.');
    if (body.teacherId !== null && typeof body.teacherId !== 'string') refuse('invalid', 'The teacher is not valid.');
    const section = await findSection(ctx, sectionId);
    const row = await findRow(ctx, curriculumId);
    const teacher = body.teacherId === null ? null : await findTeacher(ctx, body.teacherId);
    const year = await openYear(ctx, section.yearId);
    const grade = await findGrade(ctx, section.gradeId);
    const subject = await findSubject(ctx, row.subjectId);
    if (row.gradeId !== section.gradeId) {
      const other = await findGrade(ctx, row.gradeId);
      refuse('mismatch', `Section ${section.name} is in ${grade.name}, but ${subject.name} was chosen from the curriculum of ${other.name}. Choose a subject of ${grade.name}.`);
    }
    if (row.yearId !== section.yearId) {
      refuse('mismatch', `Section ${section.name} belongs to ${year.name}, but the subject was chosen from the curriculum of another school year. Choose a subject of ${year.name}.`);
    }
    const existing = (await ctx.q(
      `SELECT ${ASSIGNMENT} FROM school_teaching_assignments WHERE organization_id=$1 AND section_id=$2 AND curriculum_id=$3 FOR UPDATE`,
      [ctx.org, section.id, row.id]))[0];
    if (!teacher) {
      if (existing) {
        await ctx.q('DELETE FROM school_teaching_assignments WHERE organization_id=$1 AND id=$2', [ctx.org, existing.id]);
        await audit(ctx, 'REMOVE_SCHOOL_TEACHING_ASSIGNMENT', 'school_teaching_assignment', existing.id, without(existing), null);
      }
      return { removed: true };
    }
    const eligibility = await ctx.q(`SELECT ${ELIGIBILITY} FROM school_teacher_eligibility WHERE organization_id=$1 AND teacher_id=$2`, [ctx.org, teacher.id]);
    if (!isEligible(eligibility, row.subjectId, grade.level)) {
      refuse('not_eligible', `${teacher.name} is not listed as a teacher of ${subject.name} for ${grade.name}. Add that subject and grade to the teacher first, or choose another teacher.`,
        { teacherId: teacher.id, subjectId: subject.id, gradeId: grade.id });
    }
    const assignment = { id: existing?.id || randomUUID(), sectionId: section.id, curriculumId: row.id, teacherId: teacher.id };
    if (existing) {
      await ctx.q('UPDATE school_teaching_assignments SET teacher_id=$3, updated_at=NOW() WHERE organization_id=$1 AND id=$2', [ctx.org, existing.id, teacher.id]);
    } else {
      await ctx.q('INSERT INTO school_teaching_assignments(id,organization_id,section_id,curriculum_id,teacher_id) VALUES($1,$2,$3,$4,$5)',
        [assignment.id, ctx.org, section.id, row.id, teacher.id]);
    }
    await audit(ctx, 'SET_SCHOOL_TEACHING_ASSIGNMENT', 'school_teaching_assignment', assignment.id, existing ? without(existing) : null, without(assignment));
    return { assignment };
  }));

  return router;
}
