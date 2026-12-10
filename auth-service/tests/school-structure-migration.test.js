// Migration 147 on real PostgreSQL (PGlite + every migration): the twelve
// school tables exist, carry forced row-level security, and refuse the rows
// the spec forbids (docs/specs/2026-12-10-phase1-school-data-model-design.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { attendanceDatabase } from './helpers/attendance-db.js';

const TABLES = [
  'school_years', 'school_terms', 'school_grades', 'school_sections', 'school_subjects', 'school_curriculum',
  'school_books', 'school_teacher_eligibility', 'school_teaching_assignments', 'school_bell_templates',
  'school_bell_periods', 'school_week_days',
];

async function fixture(t) {
  const { pg, query } = await attendanceDatabase();
  t.after(() => pg.close());
  await query("INSERT INTO organization(id,name) VALUES('org-a','School A'),('org-b','School B')");
  const ids = { year: randomUUID(), grade: randomUUID(), subject: randomUUID(), template: randomUUID() };
  await query("INSERT INTO school_years(id,organization_id,name,starts_on,ends_on) VALUES($1,'org-a','2026-27','2026-08-01','2027-05-31')", [ids.year]);
  await query("INSERT INTO school_grades(id,organization_id,name,level) VALUES($1,'org-a','Grade 6',6)", [ids.grade]);
  await query("INSERT INTO school_subjects(id,organization_id,name,code) VALUES($1,'org-a','Science','SCI')", [ids.subject]);
  await query("INSERT INTO school_bell_templates(id,organization_id,name) VALUES($1,'org-a','Regular day')", [ids.template]);
  return { pg, query, ids };
}

test('the twelve school tables exist with tenant columns and forced row-level security', async (t) => {
  const { query } = await fixture(t);
  const rows = (await query(
    `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
            ARRAY(SELECT p.polname::text FROM pg_policy p WHERE p.polrelid=c.oid ORDER BY p.polname) AS policies,
            ARRAY(SELECT a.attname::text FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped) AS columns
       FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind='r' AND c.relname LIKE 'school\\_%' ORDER BY c.relname`)).rows;
  assert.deepEqual(rows.map((row) => row.relname), [...TABLES].sort());
  for (const row of rows) {
    assert.equal(row.relrowsecurity, true, `${row.relname} row security`);
    assert.equal(row.relforcerowsecurity, true, `${row.relname} forced row security`);
    assert.deepEqual(row.policies, ['iridai_scope_guard', 'iridai_scoped_access'], `${row.relname} policies`);
    for (const column of ['id', 'organization_id', 'created_at', 'updated_at']) {
      assert.ok(row.columns.includes(column), `${row.relname}.${column}`);
    }
  }
  const restrictive = (await query(
    `SELECT COUNT(*)::int AS count FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid
      WHERE c.relname LIKE 'school\\_%' AND p.polname='iridai_scope_guard' AND NOT p.polpermissive`)).rows[0].count;
  assert.equal(restrictive, TABLES.length, 'the scope guard is restrictive on every table');
});

test('the database refuses the rows the spec forbids', async (t) => {
  const { query, ids } = await fixture(t);
  const curriculum = (periods, doubles, id = randomUUID()) => query(
    `INSERT INTO school_curriculum(id,organization_id,school_year_id,grade_id,subject_id,periods_per_week,double_periods_per_week)
     VALUES($1,'org-a',$2,$3,$4,$5,$6)`, [id, ids.year, ids.grade, ids.subject, periods, doubles]);

  await assert.rejects(curriculum(0, 0), /check constraint/, 'zero periods a week');
  await assert.rejects(curriculum(61, 0), /check constraint/, 'more than 60 periods a week');
  await assert.rejects(curriculum(6, 4), /check constraint/, 'four doubles do not fit in six periods');
  await assert.rejects(curriculum(6, -1), /check constraint/, 'negative doubles');
  await curriculum(6, 3);
  await assert.rejects(curriculum(5, 0), /unique|duplicate/, 'a second row for the same year, grade and subject');

  await assert.rejects(query(
    "INSERT INTO school_years(id,organization_id,name,starts_on,ends_on) VALUES($1,'org-a','Backwards','2027-08-01','2027-08-01')", [randomUUID()]),
  /check constraint/, 'a year must end after it starts');
  await assert.rejects(query(
    "INSERT INTO school_years(id,organization_id,name,starts_on,ends_on,status) VALUES($1,'org-a','Odd','2028-08-01','2029-05-31','archived')", [randomUUID()]),
  /check constraint/, 'unknown year status');
  await assert.rejects(query(
    "INSERT INTO school_years(id,organization_id,name,starts_on,ends_on) VALUES($1,'org-a',' 2026-27 ','2030-08-01','2031-05-31')", [randomUUID()]),
  /check constraint/, 'names are stored trimmed');
  await assert.rejects(query(
    "INSERT INTO school_years(id,organization_id,name,starts_on,ends_on) VALUES($1,'org-a','2026-27','2030-08-01','2031-05-31')", [randomUUID()]),
  /unique|duplicate/, 'year name is unique per school');

  const period = (startsAt, endsAt, ordinal = 1) => query(
    `INSERT INTO school_bell_periods(id,organization_id,template_id,ordinal,kind,name,starts_at,ends_at)
     VALUES($1,'org-a',$2,$3,'lesson','Period',$4,$5)`, [randomUUID(), ids.template, ordinal, startsAt, endsAt]);
  await assert.rejects(period('08:55', '08:55'), /check constraint/, 'a period must end after it starts');
  await assert.rejects(period('08:55', '08:00'), /check constraint/, 'a period must end after it starts');
  await period('08:00', '08:55');
  await assert.rejects(period('08:55', '09:50'), /unique|duplicate/, 'ordinal is unique in a template');
});

test('names are unique without regard to case, and only one year is active', async (t) => {
  const { query, ids } = await fixture(t);
  await assert.rejects(query("INSERT INTO school_subjects(id,organization_id,name,code) VALUES($1,'org-a','SCIENCE','SC2')", [randomUUID()]), /unique|duplicate/);
  await assert.rejects(query("INSERT INTO school_subjects(id,organization_id,name,code) VALUES($1,'org-a','Physics','sci')", [randomUUID()]), /unique|duplicate/);
  await assert.rejects(query("INSERT INTO school_grades(id,organization_id,name,level) VALUES($1,'org-a','grade 6',7)", [randomUUID()]), /unique|duplicate/);
  await assert.rejects(query("INSERT INTO school_grades(id,organization_id,name,level) VALUES($1,'org-a','Grade 7',6)", [randomUUID()]), /unique|duplicate/);
  await assert.rejects(query("INSERT INTO school_bell_templates(id,organization_id,name) VALUES($1,'org-a','REGULAR DAY')", [randomUUID()]), /unique|duplicate/);
  // The same names are free in another school.
  await query("INSERT INTO school_subjects(id,organization_id,name,code) VALUES($1,'org-b','Science','SCI')", [randomUUID()]);
  await query("INSERT INTO school_grades(id,organization_id,name,level) VALUES($1,'org-b','Grade 6',6)", [randomUUID()]);

  const section = (name) => query(
    "INSERT INTO school_sections(id,organization_id,school_year_id,grade_id,name) VALUES($1,'org-a',$2,$3,$4)", [randomUUID(), ids.year, ids.grade, name]);
  await section('A');
  await assert.rejects(section('a'), /unique|duplicate/);

  await query("UPDATE school_years SET status='active' WHERE id=$1", [ids.year]);
  await assert.rejects(query(
    "INSERT INTO school_years(id,organization_id,name,starts_on,ends_on,status) VALUES($1,'org-a','2027-28','2027-08-01','2028-05-31','active')", [randomUUID()]),
  /unique|duplicate/, 'a second active year');
  await query("INSERT INTO school_years(id,organization_id,name,starts_on,ends_on,status) VALUES($1,'org-b','2026-27','2026-08-01','2027-05-31','active')", [randomUUID()]);

  await query("INSERT INTO school_week_days(id,organization_id,school_year_id,weekday,template_id) VALUES($1,'org-a',$2,1,$3)", [randomUUID(), ids.year, ids.template]);
  await assert.rejects(query("INSERT INTO school_week_days(id,organization_id,school_year_id,weekday) VALUES($1,'org-a',$2,1)", [randomUUID(), ids.year]), /unique|duplicate/);
  await assert.rejects(query("INSERT INTO school_week_days(id,organization_id,school_year_id,weekday) VALUES($1,'org-a',$2,8)", [randomUUID(), ids.year]), /check constraint/);
});

test('a row cannot point at a parent that belongs to another school', async (t) => {
  const { query, ids } = await fixture(t);
  await assert.rejects(query(
    "INSERT INTO school_sections(id,organization_id,school_year_id,grade_id,name) VALUES($1,'org-b',$2,$3,'A')", [randomUUID(), ids.year, ids.grade]),
  /foreign key/);
  await assert.rejects(query(
    "INSERT INTO school_terms(id,organization_id,school_year_id,name,ordinal,starts_on,ends_on) VALUES($1,'org-b',$2,'Term 1',1,'2026-08-01','2026-12-20')", [randomUUID(), ids.year]),
  /foreign key/);
});

test('deleting a year removes its children; a used grade, subject or template is kept', async (t) => {
  const { query, ids } = await fixture(t);
  const section = randomUUID();
  const row = randomUUID();
  await query("INSERT INTO school_terms(id,organization_id,school_year_id,name,ordinal,starts_on,ends_on) VALUES($1,'org-a',$2,'Term 1',1,'2026-08-01','2026-12-20')", [randomUUID(), ids.year]);
  await query("INSERT INTO school_sections(id,organization_id,school_year_id,grade_id,name) VALUES($1,'org-a',$2,$3,'A')", [section, ids.year, ids.grade]);
  await query("INSERT INTO school_curriculum(id,organization_id,school_year_id,grade_id,subject_id,periods_per_week) VALUES($1,'org-a',$2,$3,$4,5)", [row, ids.year, ids.grade, ids.subject]);
  await query("INSERT INTO school_books(id,organization_id,curriculum_id,title) VALUES($1,'org-a',$2,'General Science 6')", [randomUUID(), row]);
  await query("INSERT INTO school_week_days(id,organization_id,school_year_id,weekday,template_id) VALUES($1,'org-a',$2,1,$3)", [randomUUID(), ids.year, ids.template]);

  await assert.rejects(query('DELETE FROM school_grades WHERE id=$1', [ids.grade]), /foreign key/);
  await assert.rejects(query('DELETE FROM school_subjects WHERE id=$1', [ids.subject]), /foreign key/);
  await assert.rejects(query('DELETE FROM school_bell_templates WHERE id=$1', [ids.template]), /foreign key/);

  await query('DELETE FROM school_years WHERE id=$1', [ids.year]);
  for (const table of ['school_terms', 'school_sections', 'school_curriculum', 'school_books', 'school_week_days']) {
    assert.equal((await query(`SELECT COUNT(*)::int AS count FROM ${table}`)).rows[0].count, 0, table);
  }
  await query('DELETE FROM school_grades WHERE id=$1', [ids.grade]);
  await query('DELETE FROM school_subjects WHERE id=$1', [ids.subject]);
  await query('DELETE FROM school_bell_templates WHERE id=$1', [ids.template]);
});

test('deleting a section removes its teaching assignments; a used curriculum row or teacher is kept', async (t) => {
  const { query, ids } = await fixture(t);
  const section = randomUUID();
  const row = randomUUID();
  const unit = randomUUID();
  const person = randomUUID();
  const teacher = randomUUID();
  await query("INSERT INTO departments(id,organization_id,code,name) VALUES($1,'org-a','SCHOOL','School')", [unit]);
  await query("INSERT INTO people(id,organization_id,department_id,person_type,registration_number,name) VALUES($1,'org-a',$2,'faculty','T-1','Ms Khan')", [person, unit]);
  await query("INSERT INTO teachers(id,organization_id,department_id,person_id) VALUES($1,'org-a',$2,$3)", [teacher, unit, person]);
  await query("INSERT INTO school_sections(id,organization_id,school_year_id,grade_id,name) VALUES($1,'org-a',$2,$3,'A')", [section, ids.year, ids.grade]);
  await query("INSERT INTO school_curriculum(id,organization_id,school_year_id,grade_id,subject_id,periods_per_week) VALUES($1,'org-a',$2,$3,$4,5)", [row, ids.year, ids.grade, ids.subject]);
  await query("INSERT INTO school_teacher_eligibility(id,organization_id,teacher_id,subject_id,min_level,max_level) VALUES($1,'org-a',$2,$3,6,8)", [randomUUID(), teacher, ids.subject]);
  await assert.rejects(query("INSERT INTO school_teacher_eligibility(id,organization_id,teacher_id,subject_id,min_level,max_level) VALUES($1,'org-a',$2,$3,5,9)", [randomUUID(), teacher, ids.subject]),
    /unique|duplicate/, 'one range per teacher and subject');
  await assert.rejects(query("INSERT INTO school_teacher_eligibility(id,organization_id,teacher_id,subject_id,min_level,max_level) VALUES($1,'org-a',$2,$3,8,6)", [randomUUID(), randomUUID(), ids.subject]),
    /check constraint/, 'a range runs from low to high');
  const assign = () => query("INSERT INTO school_teaching_assignments(id,organization_id,section_id,curriculum_id,teacher_id) VALUES($1,'org-a',$2,$3,$4)", [randomUUID(), section, row, teacher]);
  await assign();
  await assert.rejects(assign(), /unique|duplicate/, 'one teacher per section and subject');
  await assert.rejects(query('DELETE FROM school_curriculum WHERE id=$1', [row]), /foreign key/);
  await assert.rejects(query('DELETE FROM teachers WHERE id=$1', [teacher]), /foreign key/);

  await query('DELETE FROM school_sections WHERE id=$1', [section]);
  assert.equal((await query('SELECT COUNT(*)::int AS count FROM school_teaching_assignments')).rows[0].count, 0);
  await query('DELETE FROM school_curriculum WHERE id=$1', [row]);
});

test('INV-SCHOOL-005: a runtime role sees and writes school rows of its own school only', async (t) => {
  const { pg, query, ids } = await fixture(t);
  const foreignGrade = randomUUID();
  await query("INSERT INTO school_grades(id,organization_id,name,level) VALUES($1,'org-b','Grade 9',9)", [foreignGrade]);
  await pg.exec(`CREATE ROLE school_runtime NOSUPERUSER NOBYPASSRLS;
    GRANT USAGE ON SCHEMA public TO school_runtime;
    GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO school_runtime;
    SET ROLE school_runtime`);
  t.after(() => pg.exec('RESET ROLE').catch(() => {}));

  assert.deepEqual((await query('SELECT id FROM school_grades')).rows, [], 'no scope, no rows');
  await pg.exec('BEGIN');
  await query("SELECT set_config('iridai.tenant_id',$1,true)", ['org-a']);
  assert.deepEqual((await query('SELECT id::text FROM school_grades')).rows, [{ id: ids.grade }]);
  assert.equal((await query("UPDATE school_grades SET name='Leak' WHERE id=$1 RETURNING id", [foreignGrade])).rowCount, 0);
  assert.equal((await query('DELETE FROM school_grades WHERE id=$1 RETURNING id', [foreignGrade])).rowCount, 0);
  await assert.rejects(query("INSERT INTO school_grades(id,organization_id,name,level) VALUES($1,'org-b','Grade 10',10)", [randomUUID()]), /row-level security/);
  await pg.exec('ROLLBACK');
  await pg.exec('RESET ROLE');
  assert.equal((await query('SELECT name FROM school_grades WHERE id=$1', [foreignGrade])).rows[0].name, 'Grade 9');
});
