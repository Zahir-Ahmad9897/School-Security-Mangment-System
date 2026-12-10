// The school setup API (FR-SCHOOL-001 to FR-SCHOOL-010) on real PostgreSQL
// (PGlite + every migration), through the real management router. The
// contract is in docs/specs/2026-12-10-phase1-school-data-model-plan.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { FIVE_LESSONS, SIX_SUBJECTS, schoolHarness, schoolWithGrade } from './helpers/school-harness.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const setup = async (h, query = '', user = 'admin-a') => {
  const result = await h.call(`/school/setup${query}`, 'GET', undefined, user);
  assert.equal(result.status, 200, JSON.stringify(result.data));
  return result.data;
};

test('every route of the contract works, and every write is audited once with the acting user', async () => {
  const h = await schoolHarness();
  try {
    // Before anything exists.
    const empty = await setup(h);
    assert.equal(empty.year, null);
    assert.deepEqual(empty.years, []);
    assert.deepEqual([empty.terms, empty.grades, empty.sections, empty.subjects, empty.curriculum, empty.bellTemplates, empty.teachers, empty.assignments],
      [[], [], [], [], [], [], [], []]);
    assert.deepEqual(empty.weekDays, [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, templateId: null })));
    assert.deepEqual(empty.summary, { weeklyLessonSlots: 0, grades: [] });
    // The school's automatic unit for the older people and camera tables: made once, never listed.
    await setup(h);
    assert.deepEqual(await h.sql("SELECT code,name FROM departments WHERE organization_id='org-a'"), [{ code: 'SCHOOL', name: 'School' }]);
    assert.equal((await h.audits()).length, 0, 'reading the setup is not an audited change');
    const noYear = await h.call('/school/requirements');
    assert.deepEqual([noYear.status, noYear.data], [200, { yearId: null, weeklyLessonSlots: 0, requirements: [] }]);

    // Years.
    const year = (await h.write('/school/years', 'POST', { name: ' 2026-27 ', startsOn: '2026-08-01', endsOn: '2027-05-31' }, 201)).year;
    assert.match(year.id, UUID);
    assert.deepEqual(year, { id: year.id, name: '2026-27', startsOn: '2026-08-01', endsOn: '2027-05-31', status: 'draft' });
    let data = await setup(h);
    assert.deepEqual(data.year, year);
    assert.deepEqual(data.years, [year]);
    assert.equal(data.bellTemplates.length, 1);
    const regular = data.bellTemplates[0];
    assert.equal(regular.name, 'Regular day');
    assert.deepEqual(regular.periods.map((period) => [period.ordinal, period.kind, period.name, period.startsAt, period.endsAt]), [
      [1, 'lesson', 'Period 1', '08:00', '08:55'], [2, 'lesson', 'Period 2', '08:55', '09:50'], [3, 'lesson', 'Period 3', '09:50', '10:40'],
      [4, 'lesson', 'Period 4', '10:40', '11:30'], [5, 'break', 'Break', '11:30', '12:00'], [6, 'lesson', 'Period 5', '12:00', '13:00'],
      [7, 'lesson', 'Period 6', '13:00', '14:00'],
    ]);
    assert.ok(regular.periods.every((period) => UUID.test(period.id)));
    assert.deepEqual(data.weekDays, [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, templateId: weekday <= 5 ? regular.id : null })));
    assert.equal(data.summary.weeklyLessonSlots, 30);

    const renamed = (await h.write(`/school/years/${year.id}`, 'PATCH', { name: 'Session 2026-27', endsOn: '2027-06-15' })).year;
    assert.deepEqual(renamed, { ...year, name: 'Session 2026-27', endsOn: '2027-06-15' });

    // Terms: the ordinal follows the start date, whatever order they are created in.
    const second = (await h.write(`/school/years/${year.id}/terms`, 'POST', { name: 'Second term', startsOn: '2027-01-05', endsOn: '2027-06-15' }, 201)).term;
    assert.deepEqual(second, { id: second.id, yearId: year.id, name: 'Second term', ordinal: 1, startsOn: '2027-01-05', endsOn: '2027-06-15' });
    const first = (await h.write(`/school/years/${year.id}/terms`, 'POST', { name: 'First term', startsOn: '2026-08-01', endsOn: '2026-12-20' }, 201)).term;
    assert.equal(first.ordinal, 1);
    assert.deepEqual((await setup(h)).terms.map((term) => [term.ordinal, term.name]), [[1, 'First term'], [2, 'Second term']]);
    const movedTerm = (await h.write(`/school/terms/${second.id}`, 'PATCH', { name: 'Spring term', startsOn: '2027-01-10' })).term;
    assert.deepEqual(movedTerm, { ...second, name: 'Spring term', ordinal: 2, startsOn: '2027-01-10' });
    assert.deepEqual(await h.write(`/school/terms/${first.id}`, 'DELETE'), { deleted: true });
    assert.deepEqual((await setup(h)).terms.map((term) => [term.ordinal, term.name]), [[1, 'Spring term']]);

    // Grades, sorted by level.
    const grade8 = (await h.write('/school/grades', 'POST', { name: 'Grade 8', level: 8 }, 201)).grade;
    const grade6 = (await h.write('/school/grades', 'POST', { name: 'Class 6', level: 6 }, 201)).grade;
    assert.deepEqual(grade6, { id: grade6.id, name: 'Class 6', level: 6 });
    assert.deepEqual((await h.write(`/school/grades/${grade6.id}`, 'PATCH', { name: 'Grade 6' })).grade, { id: grade6.id, name: 'Grade 6', level: 6 });
    const spare = (await h.write('/school/grades', 'POST', { name: 'Nursery', level: -1 }, 201)).grade;
    assert.deepEqual((await setup(h)).grades.map((grade) => grade.name), ['Nursery', 'Grade 6', 'Grade 8']);
    assert.deepEqual(await h.write(`/school/grades/${spare.id}`, 'DELETE'), { deleted: true });

    // Sections.
    const sectionA = (await h.write('/school/sections', 'POST', { yearId: year.id, gradeId: grade8.id, name: 'A' }, 201)).section;
    assert.deepEqual(sectionA, { id: sectionA.id, yearId: year.id, gradeId: grade8.id, name: 'A' });
    const sectionB = (await h.write('/school/sections', 'POST', { yearId: year.id, gradeId: grade8.id, name: 'Bee' }, 201)).section;
    assert.equal((await h.write(`/school/sections/${sectionB.id}`, 'PATCH', { name: 'B' })).section.name, 'B');
    const spareSection = (await h.write('/school/sections', 'POST', { yearId: year.id, gradeId: grade6.id, name: 'A' }, 201)).section;
    assert.deepEqual(await h.write(`/school/sections/${spareSection.id}`, 'DELETE'), { deleted: true });

    // Subjects.
    const science = (await h.write('/school/subjects', 'POST', { name: 'Science', code: 'SCI' }, 201)).subject;
    assert.deepEqual(science, { id: science.id, name: 'Science', code: 'SCI' });
    const english = (await h.write('/school/subjects', 'POST', { name: 'Inglish', code: 'EN' }, 201)).subject;
    assert.deepEqual((await h.write(`/school/subjects/${english.id}`, 'PATCH', { name: 'English', code: 'ENG' })).subject, { id: english.id, name: 'English', code: 'ENG' });
    const spareSubject = (await h.write('/school/subjects', 'POST', { name: 'Art', code: 'ART' }, 201)).subject;
    assert.deepEqual(await h.write(`/school/subjects/${spareSubject.id}`, 'DELETE'), { deleted: true });

    // Curriculum of a grade, with books.
    const row = (await h.write('/school/curriculum', 'POST', { yearId: year.id, gradeId: grade8.id, subjectId: science.id, periodsPerWeek: 4 }, 201)).row;
    assert.deepEqual(row, { id: row.id, yearId: year.id, gradeId: grade8.id, subjectId: science.id, periodsPerWeek: 4, doublePeriodsPerWeek: 0, distribution: 'spread', books: [] });
    const changedRow = (await h.write(`/school/curriculum/${row.id}`, 'PATCH', { periodsPerWeek: 5, doublePeriodsPerWeek: 1, distribution: 'allow_same_day' })).row;
    assert.deepEqual(changedRow, { ...row, periodsPerWeek: 5, doublePeriodsPerWeek: 1, distribution: 'allow_same_day' });
    const englishRow = (await h.write('/school/curriculum', 'POST',
      { yearId: year.id, gradeId: grade8.id, subjectId: english.id, periodsPerWeek: 5, doublePeriodsPerWeek: 0, distribution: 'spread' }, 201)).row;
    const book = (await h.write(`/school/curriculum/${row.id}/books`, 'POST', { title: ' General Science 8 ', publisher: 'Oxford' }, 201)).book;
    assert.deepEqual(book, { id: book.id, title: 'General Science 8', publisher: 'Oxford', sortOrder: 1 });
    const workbook = (await h.write(`/school/curriculum/${row.id}/books`, 'POST', { title: 'Science Workbook 8' }, 201)).book;
    assert.deepEqual(workbook, { id: workbook.id, title: 'Science Workbook 8', publisher: null, sortOrder: 2 });
    assert.deepEqual((await h.write(`/school/books/${workbook.id}`, 'PATCH', { title: 'Science Workbook', publisher: 'Paramount', sortOrder: 0 })).book,
      { id: workbook.id, title: 'Science Workbook', publisher: 'Paramount', sortOrder: 0 });
    assert.deepEqual((await setup(h)).curriculum.find((item) => item.id === row.id).books.map((item) => item.title), ['Science Workbook', 'General Science 8']);
    assert.deepEqual(await h.write(`/school/books/${workbook.id}`, 'DELETE'), { deleted: true });

    // Bell templates and the school week.
    const friday = (await h.write('/school/bell-templates', 'POST', { name: 'Friday', periods: [...FIVE_LESSONS].reverse() }, 201)).template;
    assert.equal(friday.name, 'Friday');
    assert.deepEqual(friday.periods.map((period) => [period.ordinal, period.name]),
      [[1, 'Period 1'], [2, 'Period 2'], [3, 'Period 3'], [4, 'Period 4'], [5, 'Break'], [6, 'Period 5']]);
    const shortFriday = (await h.write(`/school/bell-templates/${friday.id}`, 'PUT', { name: 'Short Friday', periods: FIVE_LESSONS.slice(0, 4) })).template;
    assert.deepEqual([shortFriday.id, shortFriday.name, shortFriday.periods.length], [friday.id, 'Short Friday', 4]);
    const week = (await h.write(`/school/years/${year.id}/week`, 'PUT', { days: [
      { weekday: 1, templateId: regular.id }, { weekday: 2, templateId: regular.id }, { weekday: 3, templateId: regular.id },
      { weekday: 4, templateId: regular.id }, { weekday: 5, templateId: friday.id }, { weekday: 6, templateId: null },
    ] })).weekDays;
    assert.deepEqual(week, [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, templateId: weekday <= 4 ? regular.id : weekday === 5 ? friday.id : null })));
    assert.equal((await setup(h)).summary.weeklyLessonSlots, 28);
    const unused = (await h.write('/school/bell-templates', 'POST', { name: 'Exam day', periods: FIVE_LESSONS.slice(0, 2) }, 201)).template;
    assert.deepEqual(await h.write(`/school/bell-templates/${unused.id}`, 'DELETE'), { deleted: true });

    // Teachers, the subjects and grades they may teach, and their assignments.
    const khan = (await h.write('/school/teachers', 'POST', { name: ' Ms Khan ', staffNumber: ' T-001 ' }, 201)).teacher;
    assert.deepEqual(khan, { id: khan.id, name: 'Ms Khan', staffNumber: 'T-001', eligibility: [] });
    const ali = (await h.write('/school/teachers', 'POST', { name: 'Mr Aly', staffNumber: 'T-02' }, 201)).teacher;
    assert.deepEqual((await h.write(`/school/teachers/${ali.id}`, 'PATCH', { name: 'Mr Ali', staffNumber: 'T-002' })).teacher,
      { id: ali.id, name: 'Mr Ali', staffNumber: 'T-002', eligibility: [] });
    assert.deepEqual(await h.sql(`SELECT p.person_type AS type, p.registration_number AS number, d.code, t.user_id AS login
      FROM teachers t JOIN people p ON p.id=t.person_id JOIN departments d ON d.id=t.department_id AND d.id=p.department_id WHERE t.id=$1`, [khan.id]),
    [{ type: 'faculty', number: 'T-001', code: 'SCHOOL', login: null }]);
    const eligibility = (await h.write(`/school/teachers/${khan.id}/eligibility`, 'PUT', { items: [
      { subjectId: science.id, minLevel: 6, maxLevel: 8 }, { subjectId: english.id, minLevel: 8, maxLevel: 8 },
    ] })).eligibility;
    assert.deepEqual(eligibility.map((item) => [item.subjectId, item.minLevel, item.maxLevel]).sort(),
      [[science.id, 6, 8], [english.id, 8, 8]].sort());
    assert.ok(eligibility.every((item) => UUID.test(item.id)));
    await h.write(`/school/teachers/${ali.id}/eligibility`, 'PUT', { items: [{ subjectId: science.id, minLevel: 8, maxLevel: 10 }] });
    const assignment = (await h.write('/school/assignments', 'PUT', { sectionId: sectionA.id, curriculumId: row.id, teacherId: khan.id })).assignment;
    assert.deepEqual(assignment, { id: assignment.id, sectionId: sectionA.id, curriculumId: row.id, teacherId: khan.id });
    const reassigned = (await h.write('/school/assignments', 'PUT', { sectionId: sectionA.id, curriculumId: row.id, teacherId: ali.id })).assignment;
    assert.deepEqual(reassigned, { ...assignment, teacherId: ali.id });
    await h.write('/school/assignments', 'PUT', { sectionId: sectionB.id, curriculumId: row.id, teacherId: khan.id });
    assert.deepEqual(await h.write('/school/assignments', 'PUT', { sectionId: sectionB.id, curriculumId: row.id, teacherId: null }), { removed: true });
    const again = await h.call('/school/assignments', 'PUT', { sectionId: sectionB.id, curriculumId: row.id, teacherId: null });
    assert.deepEqual([again.status, again.data], [200, { removed: true }], 'removing what is not there is not an error');

    // The whole setup of the year, and the requirements derived from it.
    data = await setup(h, `?yearId=${year.id}`);
    assert.deepEqual(Object.keys(data).sort(), ['assignments', 'bellTemplates', 'curriculum', 'grades', 'sections', 'subjects', 'summary', 'teachers', 'terms', 'weekDays', 'year', 'years']);
    assert.deepEqual(data.teachers.map((teacher) => [teacher.name, teacher.staffNumber, teacher.eligibility.length]), [['Mr Ali', 'T-002', 1], ['Ms Khan', 'T-001', 2]]);
    assert.deepEqual(data.assignments, [reassigned]);
    assert.deepEqual(data.summary, { weeklyLessonSlots: 28, grades: [
      { gradeId: grade6.id, sectionCount: 0, subjectCount: 0, allocatedPeriods: 0, status: 'empty', requiredAssignments: 0, assignedCount: 0 },
      { gradeId: grade8.id, sectionCount: 2, subjectCount: 2, allocatedPeriods: 10, status: 'incomplete', requiredAssignments: 4, assignedCount: 1 },
    ] });
    const requirements = await h.call(`/school/requirements?yearId=${year.id}`);
    assert.equal(requirements.status, 200);
    assert.deepEqual([requirements.data.yearId, requirements.data.weeklyLessonSlots], [year.id, 28]);
    assert.deepEqual(requirements.data.requirements, [
      { sectionId: sectionA.id, sectionName: 'A', gradeId: grade8.id, gradeName: 'Grade 8', gradeLevel: 8, curriculumId: englishRow.id, subjectId: english.id,
        subjectName: 'English', subjectCode: 'ENG', periodsPerWeek: 5, doublePeriodsPerWeek: 0, distribution: 'spread', teacherId: null, teacherName: null },
      { sectionId: sectionA.id, sectionName: 'A', gradeId: grade8.id, gradeName: 'Grade 8', gradeLevel: 8, curriculumId: row.id, subjectId: science.id,
        subjectName: 'Science', subjectCode: 'SCI', periodsPerWeek: 5, doublePeriodsPerWeek: 1, distribution: 'allow_same_day', teacherId: ali.id, teacherName: 'Mr Ali' },
      { sectionId: sectionB.id, sectionName: 'B', gradeId: grade8.id, gradeName: 'Grade 8', gradeLevel: 8, curriculumId: englishRow.id, subjectId: english.id,
        subjectName: 'English', subjectCode: 'ENG', periodsPerWeek: 5, doublePeriodsPerWeek: 0, distribution: 'spread', teacherId: null, teacherName: null },
      { sectionId: sectionB.id, sectionName: 'B', gradeId: grade8.id, gradeName: 'Grade 8', gradeLevel: 8, curriculumId: row.id, subjectId: science.id,
        subjectName: 'Science', subjectCode: 'SCI', periodsPerWeek: 5, doublePeriodsPerWeek: 1, distribution: 'allow_same_day', teacherId: null, teacherName: null },
    ]);

    // Status moves, and which year the setup opens on.
    const active = (await h.write(`/school/years/${year.id}`, 'PATCH', { status: 'active' })).year;
    assert.equal(active.status, 'active');
    const next = (await h.write('/school/years', 'POST', { name: '2027-28', startsOn: '2027-08-01', endsOn: '2028-05-31' }, 201, 'owner-a')).year;
    assert.equal((await setup(h)).year.id, year.id, 'without yearId the active year is shown');
    const nextSetup = await setup(h, `?yearId=${next.id}`);
    assert.equal(nextSetup.year.id, next.id);
    assert.deepEqual(nextSetup.weekDays, week, 'a new year starts with the week of the latest earlier year');
    assert.equal(nextSetup.bellTemplates.length, 2, 'no second "Regular day" is made');
    assert.deepEqual([nextSetup.sections, nextSetup.curriculum, nextSetup.assignments, nextSetup.terms], [[], [], [], []]);
    assert.equal(nextSetup.grades.length, 2, 'grades, subjects and teachers belong to the school, not to a year');

    // A draft year is deleted with everything inside it.
    const nextSection = (await h.write('/school/sections', 'POST', { yearId: next.id, gradeId: grade8.id, name: 'A' }, 201)).section;
    const nextRow = (await h.write('/school/curriculum', 'POST', { yearId: next.id, gradeId: grade8.id, subjectId: science.id, periodsPerWeek: 4 }, 201)).row;
    await h.write(`/school/curriculum/${nextRow.id}/books`, 'POST', { title: 'General Science 8' }, 201);
    await h.write(`/school/years/${next.id}/terms`, 'POST', { name: 'First term', startsOn: '2027-08-01', endsOn: '2027-12-20' }, 201);
    await h.write('/school/assignments', 'PUT', { sectionId: nextSection.id, curriculumId: nextRow.id, teacherId: ali.id });
    assert.deepEqual(await h.write(`/school/years/${next.id}`, 'DELETE'), { deleted: true });
    for (const table of ['school_terms', 'school_sections', 'school_curriculum', 'school_books', 'school_teaching_assignments', 'school_week_days']) {
      const column = table === 'school_books' || table === 'school_teaching_assignments' ? null : 'school_year_id';
      const left = column ? await h.sql(`SELECT 1 FROM ${table} WHERE ${column}=$1`, [next.id])
        : await h.sql(`SELECT 1 FROM ${table} WHERE ${table === 'school_books' ? 'curriculum_id' : 'curriculum_id'}=$1`, [nextRow.id]);
      assert.deepEqual(left, [], `${table} of the deleted year`);
    }
    assert.equal((await setup(h)).years.length, 1);

    // Archiving a teacher keeps the rows.
    assert.deepEqual(await h.write(`/school/teachers/${khan.id}`, 'DELETE'), { archived: true });
    assert.deepEqual((await setup(h)).teachers.map((teacher) => teacher.name), ['Mr Ali']);
    const stored = await h.sql(`SELECT t.archived_at IS NOT NULL AS teacher, p.archived_at IS NOT NULL AS person, p.enrollment_status AS status
      FROM teachers t JOIN people p ON p.id=t.person_id WHERE t.id=$1`, [khan.id]);
    assert.deepEqual(stored, [{ teacher: true, person: true, status: 'not_enrolled' }]);

    const closed = (await h.write(`/school/years/${year.id}`, 'PATCH', { status: 'closed' })).year;
    assert.equal(closed.status, 'closed');

    const actions = new Set((await h.audits()).map((item) => item.action));
    for (const action of ['CREATE_SCHOOL_YEAR', 'UPDATE_SCHOOL_YEAR', 'DELETE_SCHOOL_YEAR', 'CREATE_SCHOOL_TERM', 'UPDATE_SCHOOL_TERM', 'DELETE_SCHOOL_TERM',
      'CREATE_SCHOOL_GRADE', 'UPDATE_SCHOOL_GRADE', 'DELETE_SCHOOL_GRADE', 'CREATE_SCHOOL_SECTION', 'UPDATE_SCHOOL_SECTION', 'DELETE_SCHOOL_SECTION',
      'CREATE_SCHOOL_SUBJECT', 'UPDATE_SCHOOL_SUBJECT', 'DELETE_SCHOOL_SUBJECT', 'CREATE_SCHOOL_CURRICULUM_ROW', 'UPDATE_SCHOOL_CURRICULUM_ROW',
      'CREATE_SCHOOL_BOOK', 'UPDATE_SCHOOL_BOOK', 'DELETE_SCHOOL_BOOK', 'CREATE_SCHOOL_BELL_TEMPLATE', 'UPDATE_SCHOOL_BELL_TEMPLATE',
      'DELETE_SCHOOL_BELL_TEMPLATE', 'UPDATE_SCHOOL_WEEK', 'CREATE_SCHOOL_TEACHER', 'UPDATE_SCHOOL_TEACHER', 'ARCHIVE_SCHOOL_TEACHER',
      'UPDATE_SCHOOL_TEACHER_ELIGIBILITY', 'SET_SCHOOL_TEACHING_ASSIGNMENT', 'REMOVE_SCHOOL_TEACHING_ASSIGNMENT']) {
      assert.ok(actions.has(action), `audit action ${action}`);
    }
    const subjectAudit = (await h.audits()).find((item) => item.action === 'UPDATE_SCHOOL_SUBJECT');
    assert.deepEqual([subjectAudit.targetType, subjectAudit.targetId, subjectAudit.before, subjectAudit.after],
      ['school_subject', english.id, { name: 'Inglish', code: 'EN' }, { name: 'English', code: 'ENG' }]);
  } finally { await h.close(); }
});

test('a curriculum row is deleted with its books', async () => {
  const h = await schoolHarness();
  try {
    const { rows } = await schoolWithGrade(h, { subjects: [['Science', 'SCI', 5]] });
    await h.write(`/school/curriculum/${rows[0].id}/books`, 'POST', { title: 'General Science 7' }, 201);
    assert.deepEqual(await h.write(`/school/curriculum/${rows[0].id}`, 'DELETE'), { deleted: true });
    assert.deepEqual(await h.sql('SELECT 1 FROM school_books'), []);
    assert.equal((await h.audits()).at(-1).action, 'DELETE_SCHOOL_CURRICULUM_ROW');
  } finally { await h.close(); }
});

test('only an owner or organization admin of the school may read or write the setup', async () => {
  const h = await schoolHarness();
  try {
    const { year, grade } = await schoolWithGrade(h);
    for (const user of ['teacher-a', 'viewer-a', 'platform-admin']) {
      await h.refused('/school/setup', 'GET', undefined, 403, 'forbidden', user);
      await h.refused(`/school/requirements?yearId=${year.id}`, 'GET', undefined, 403, 'forbidden', user);
      await h.refused('/school/subjects', 'POST', { name: 'Science', code: 'SCI' }, 403, 'forbidden', user);
      await h.refused(`/school/grades/${grade.id}`, 'PATCH', { name: 'Changed' }, 403, 'forbidden', user);
      await h.refused(`/school/years/${year.id}`, 'DELETE', undefined, 403, 'forbidden', user);
      await h.refused('/school/teachers', 'POST', { name: 'Ms Khan', staffNumber: 'T-1' }, 403, 'forbidden', user);
    }
    assert.deepEqual(await h.sql('SELECT name FROM school_grades'), [{ name: 'Grade 7' }]);
    assert.deepEqual(await h.sql('SELECT 1 FROM school_subjects'), []);
    assert.equal((await setup(h, '', 'owner-a')).year.id, year.id, 'an owner is an admin');
  } finally { await h.close(); }
});

test('INV-SCHOOL-005: an id of another school behaves like an id that does not exist', async () => {
  const h = await schoolHarness();
  try {
    const mine = await schoolWithGrade(h, { subjects: [['Science', 'SCI', 5]] });
    const myTeacher = (await h.write('/school/teachers', 'POST', { name: 'Ms Khan', staffNumber: 'T-1' }, 201)).teacher;
    await h.write(`/school/teachers/${myTeacher.id}/eligibility`, 'PUT', { items: [{ subjectId: mine.subjects[0].id, minLevel: 1, maxLevel: 10 }] });
    const myTemplate = (await setup(h)).bellTemplates[0];

    const theirs = await schoolWithGrade(h, { user: 'admin-b', subjects: [['Science', 'SCI', 5]] });
    const theirTerm = (await h.write(`/school/years/${theirs.year.id}/terms`, 'POST', { name: 'Term 1', startsOn: '2026-08-01', endsOn: '2026-12-20' }, 201, 'admin-b')).term;
    const theirBook = (await h.write(`/school/curriculum/${theirs.rows[0].id}/books`, 'POST', { title: 'Their book' }, 201, 'admin-b')).book;
    const theirTeacher = (await h.write('/school/teachers', 'POST', { name: 'Their teacher', staffNumber: 'T-1' }, 201, 'admin-b')).teacher;
    await h.write(`/school/teachers/${theirTeacher.id}/eligibility`, 'PUT', { items: [{ subjectId: theirs.subjects[0].id, minLevel: 1, maxLevel: 10 }] }, 200, 'admin-b');
    const theirSetup = await setup(h, '', 'admin-b');
    const theirTemplate = theirSetup.bellTemplates[0];
    assert.notEqual(theirTemplate.id, myTemplate.id, 'each school has its own "Regular day"');
    assert.equal(theirSetup.teachers.length, 1);
    assert.equal((await setup(h)).teachers.length, 1, 'the same staff number in another school is not a clash and is not listed');

    const periods = FIVE_LESSONS;
    for (const [label, other] of [['another school', { year: theirs.year.id, grade: theirs.grade.id, section: theirs.section.id, subject: theirs.subjects[0].id,
      row: theirs.rows[0].id, term: theirTerm.id, book: theirBook.id, template: theirTemplate.id, teacher: theirTeacher.id }],
    ['nowhere', Object.fromEntries(['year', 'grade', 'section', 'subject', 'row', 'term', 'book', 'template', 'teacher'].map((key) => [key, randomUUID()]))],
    ['a malformed id', Object.fromEntries(['year', 'grade', 'section', 'subject', 'row', 'term', 'book', 'template', 'teacher'].map((key) => [key, 'not-an-id']))]]) {
      const attempts = [
        // Ids in the path.
        [`/school/setup?yearId=${other.year}`, 'GET'],
        [`/school/requirements?yearId=${other.year}`, 'GET'],
        [`/school/years/${other.year}`, 'PATCH', { name: 'Taken over' }],
        [`/school/years/${other.year}`, 'DELETE'],
        [`/school/years/${other.year}/terms`, 'POST', { name: 'Term 9', startsOn: '2027-01-05', endsOn: '2027-03-01' }],
        [`/school/terms/${other.term}`, 'PATCH', { name: 'Taken over' }],
        [`/school/terms/${other.term}`, 'DELETE'],
        [`/school/grades/${other.grade}`, 'PATCH', { name: 'Taken over' }],
        [`/school/grades/${other.grade}`, 'DELETE'],
        [`/school/sections/${other.section}`, 'PATCH', { name: 'Taken over' }],
        [`/school/sections/${other.section}`, 'DELETE'],
        [`/school/subjects/${other.subject}`, 'PATCH', { name: 'Taken over' }],
        [`/school/subjects/${other.subject}`, 'DELETE'],
        [`/school/curriculum/${other.row}`, 'PATCH', { periodsPerWeek: 1 }],
        [`/school/curriculum/${other.row}`, 'DELETE'],
        [`/school/curriculum/${other.row}/books`, 'POST', { title: 'Planted book' }],
        [`/school/books/${other.book}`, 'PATCH', { title: 'Taken over' }],
        [`/school/books/${other.book}`, 'DELETE'],
        [`/school/bell-templates/${other.template}`, 'PUT', { name: 'Taken over', periods }],
        [`/school/bell-templates/${other.template}`, 'DELETE'],
        [`/school/years/${other.year}/week`, 'PUT', { days: [] }],
        [`/school/teachers/${other.teacher}`, 'PATCH', { name: 'Taken over' }],
        [`/school/teachers/${other.teacher}`, 'DELETE'],
        [`/school/teachers/${other.teacher}/eligibility`, 'PUT', { items: [] }],
        // Ids in the body, each next to valid ids of this school.
        ['/school/sections', 'POST', { yearId: other.year, gradeId: mine.grade.id, name: 'Z' }],
        ['/school/sections', 'POST', { yearId: mine.year.id, gradeId: other.grade, name: 'Z' }],
        ['/school/curriculum', 'POST', { yearId: other.year, gradeId: mine.grade.id, subjectId: mine.subjects[0].id, periodsPerWeek: 1 }],
        ['/school/curriculum', 'POST', { yearId: mine.year.id, gradeId: other.grade, subjectId: mine.subjects[0].id, periodsPerWeek: 1 }],
        ['/school/curriculum', 'POST', { yearId: mine.year.id, gradeId: mine.grade.id, subjectId: other.subject, periodsPerWeek: 1 }],
        [`/school/years/${mine.year.id}/week`, 'PUT', { days: [{ weekday: 6, templateId: other.template }] }],
        [`/school/teachers/${myTeacher.id}/eligibility`, 'PUT', { items: [{ subjectId: other.subject, minLevel: 1, maxLevel: 10 }] }],
        ['/school/assignments', 'PUT', { sectionId: other.section, curriculumId: mine.rows[0].id, teacherId: myTeacher.id }],
        ['/school/assignments', 'PUT', { sectionId: mine.section.id, curriculumId: other.row, teacherId: myTeacher.id }],
        ['/school/assignments', 'PUT', { sectionId: mine.section.id, curriculumId: mine.rows[0].id, teacherId: other.teacher }],
        ['/school/assignments', 'PUT', { sectionId: other.section, curriculumId: other.row, teacherId: other.teacher }],
        ['/school/assignments', 'PUT', { sectionId: other.section, curriculumId: other.row, teacherId: null }],
      ];
      for (const [path, method, body] of attempts) {
        const error = await h.refused(path, method, body, 404, 'not_found');
        assert.ok(!/Their|School B/.test(JSON.stringify(error)), `${method} ${path} (${label}) reveals nothing`);
      }
    }
    assert.deepEqual(await setup(h, '', 'admin-b'), theirSetup, 'the other school is exactly as it was');
    const own = await setup(h);
    assert.deepEqual([own.sections.length, own.curriculum.length, own.assignments.length, own.weekDays.filter((day) => day.templateId).length], [1, 1, 0, 5]);
  } finally { await h.close(); }
});

test('names are trimmed and compared without regard to case; duplicates and overlaps are refused', async () => {
  const h = await schoolHarness();
  try {
    const { year, grade, section } = await schoolWithGrade(h, { subjects: [['Science', 'SCI', 5]] });

    // Subjects.
    assert.match((await h.refused('/school/subjects', 'POST', { name: 'Physics', code: 'sci' }, 409, 'duplicate')).message, /SCI/);
    for (const name of ['science', ' Science ', 'SCIENCE']) await h.refused('/school/subjects', 'POST', { name, code: 'SC2' }, 409, 'duplicate');
    await h.refused('/school/subjects', 'POST', { name: '   ', code: 'PHY' }, 400, 'invalid');
    await h.refused('/school/subjects', 'POST', { name: 'Physics', code: 'P H Y' }, 400, 'invalid');
    await h.refused('/school/subjects', 'POST', { name: 'Physics' }, 400, 'invalid');
    const maths = (await h.write('/school/subjects', 'POST', { name: 'Mathematics', code: 'MAT' }, 201)).subject;
    await h.refused(`/school/subjects/${maths.id}`, 'PATCH', { name: 'science' }, 409, 'duplicate');
    await h.refused(`/school/subjects/${maths.id}`, 'PATCH', { code: 'Sci' }, 409, 'duplicate');
    await h.refused(`/school/subjects/${maths.id}`, 'PATCH', { name: '  ' }, 400, 'invalid');
    assert.equal((await h.write(`/school/subjects/${maths.id}`, 'PATCH', { name: 'MATHEMATICS' })).subject.name, 'MATHEMATICS', 'a subject may change the case of its own name');

    // Grades and sections.
    await h.refused('/school/grades', 'POST', { name: 'grade 7', level: 9 }, 409, 'duplicate');
    await h.refused('/school/grades', 'POST', { name: 'Grade 9', level: 7 }, 409, 'duplicate');
    await h.refused('/school/grades', 'POST', { name: 'Grade 9', level: 21 }, 400, 'invalid');
    await h.refused('/school/grades', 'POST', { name: '', level: 9 }, 400, 'invalid');
    await h.refused('/school/sections', 'POST', { yearId: year.id, gradeId: grade.id, name: ' a ' }, 409, 'duplicate');
    await h.refused('/school/sections', 'POST', { yearId: year.id, gradeId: grade.id, name: ' ' }, 400, 'invalid');
    await h.refused('/school/sections', 'POST', { gradeId: grade.id, name: 'B' }, 400, 'invalid');
    const sectionB = (await h.write('/school/sections', 'POST', { yearId: year.id, gradeId: grade.id, name: 'B' }, 201)).section;
    await h.refused(`/school/sections/${sectionB.id}`, 'PATCH', { name: 'A' }, 409, 'duplicate');
    assert.equal(section.name, 'A');

    // Curriculum: one row per subject of a grade in a year.
    await h.refused('/school/curriculum', 'POST', { yearId: year.id, gradeId: grade.id, subjectId: (await setup(h)).subjects.find((item) => item.code === 'SCI').id, periodsPerWeek: 2 }, 409, 'duplicate');

    // Years: names, dates, overlap, one active year.
    await h.refused('/school/years', 'POST', { name: '2026-27', startsOn: '2027-06-01', endsOn: '2028-05-31' }, 409, 'duplicate');
    await h.refused('/school/years', 'POST', { name: '2027-28', startsOn: '2027-05-31', endsOn: '2028-05-31' }, 422, 'overlap');
    await h.refused('/school/years', 'POST', { name: '2027-28', startsOn: '2028-05-31', endsOn: '2027-06-01' }, 400, 'invalid');
    await h.refused('/school/years', 'POST', { name: '2027-28', startsOn: 'next June', endsOn: '2028-05-31' }, 400, 'invalid');
    const next = (await h.write('/school/years', 'POST', { name: '2027-28', startsOn: '2027-06-01', endsOn: '2028-05-31' }, 201)).year;
    assert.match((await h.refused(`/school/years/${next.id}`, 'PATCH', { startsOn: '2027-05-01' }, 422, 'overlap')).message, /2026-27/);
    await h.write(`/school/years/${year.id}`, 'PATCH', { status: 'active' });
    assert.match((await h.refused(`/school/years/${next.id}`, 'PATCH', { status: 'active' }, 422, 'rule')).message, /2026-27/);
    await h.refused(`/school/years/${next.id}`, 'PATCH', { status: 'closed' }, 422, 'rule');
    await h.refused(`/school/years/${year.id}`, 'PATCH', { status: 'draft' }, 422, 'rule');
    await h.refused(`/school/years/${year.id}`, 'PATCH', { status: 'finished' }, 400, 'invalid');
    assert.match((await h.refused(`/school/years/${year.id}`, 'DELETE', undefined, 422, 'rule')).message, /draft/);

    // Terms: inside the year, no overlap (INV-SCHOOL-004).
    const term = (await h.write(`/school/years/${year.id}/terms`, 'POST', { name: 'Term 1', startsOn: '2026-08-01', endsOn: '2026-12-20' }, 201)).term;
    assert.match((await h.refused(`/school/years/${year.id}/terms`, 'POST', { name: 'Term 2', startsOn: '2026-12-20', endsOn: '2027-05-31' }, 422, 'overlap')).message, /Term 1/);
    await h.refused(`/school/years/${year.id}/terms`, 'POST', { name: 'Term 2', startsOn: '2027-01-05', endsOn: '2027-06-01' }, 422, 'rule');
    await h.refused(`/school/years/${year.id}/terms`, 'POST', { name: 'term 1', startsOn: '2027-01-05', endsOn: '2027-05-31' }, 409, 'duplicate');
    await h.refused(`/school/years/${year.id}/terms`, 'POST', { name: 'Term 2', startsOn: '2027-01-05' }, 400, 'invalid');
    const term2 = (await h.write(`/school/years/${year.id}/terms`, 'POST', { name: 'Term 2', startsOn: '2026-12-21', endsOn: '2027-05-31' }, 201)).term;
    await h.refused(`/school/terms/${term2.id}`, 'PATCH', { startsOn: '2026-12-01' }, 422, 'overlap');
    await h.refused(`/school/terms/${term2.id}`, 'PATCH', { endsOn: '2027-06-30' }, 422, 'rule');
    assert.match((await h.refused(`/school/years/${year.id}`, 'PATCH', { startsOn: '2026-09-01' }, 422, 'rule')).message, /Term 1/);
    assert.equal(term.ordinal, 1);

    // Bell templates (INV-SCHOOL-004).
    await h.refused('/school/bell-templates', 'POST', { name: 'regular DAY', periods: FIVE_LESSONS }, 409, 'duplicate');
    const overlapping = [{ kind: 'lesson', name: 'Period 1', startsAt: '08:00', endsAt: '08:55' }, { kind: 'lesson', name: 'Period 2', startsAt: '08:54', endsAt: '09:50' }];
    assert.match((await h.refused('/school/bell-templates', 'POST', { name: 'Clash', periods: overlapping }, 422, 'overlap')).message, /Period 1.*Period 2/);
    await h.refused('/school/bell-templates', 'POST', { name: 'Short', periods: [{ kind: 'lesson', name: 'Period 1', startsAt: '08:00', endsAt: '08:10' }] }, 422, 'rule');
    await h.refused('/school/bell-templates', 'POST', { name: 'Empty', periods: [] }, 400, 'invalid');
    await h.refused('/school/bell-templates', 'POST', { name: '  ', periods: FIVE_LESSONS }, 400, 'invalid');
    const regular = (await setup(h)).bellTemplates[0];
    await h.refused(`/school/bell-templates/${regular.id}`, 'PUT', { name: 'Regular day', periods: overlapping }, 422, 'overlap');
    assert.equal((await setup(h)).bellTemplates[0].periods.length, 7, 'a refused save leaves the template as it was');

    // Teachers.
    const teacher = (await h.write('/school/teachers', 'POST', { name: 'Ms Khan', staffNumber: 'T-1' }, 201)).teacher;
    await h.refused('/school/teachers', 'POST', { name: 'Mr Ali', staffNumber: ' t-1 ' }, 409, 'duplicate');
    await h.refused('/school/teachers', 'POST', { name: 'Mr Ali', staffNumber: '' }, 400, 'invalid');
    await h.refused('/school/teachers', 'POST', { name: ' ', staffNumber: 'T-2' }, 400, 'invalid');
    const other = (await h.write('/school/teachers', 'POST', { name: 'Mr Ali', staffNumber: 'T-2' }, 201)).teacher;
    await h.refused(`/school/teachers/${other.id}`, 'PATCH', { staffNumber: 'T-1' }, 409, 'duplicate');
    assert.equal((await h.write(`/school/teachers/${teacher.id}`, 'PATCH', { name: 'Mrs Khan' })).teacher.staffNumber, 'T-1');
    await h.refused(`/school/teachers/${teacher.id}/eligibility`, 'PUT', { items: [{ subjectId: maths.id, minLevel: 8, maxLevel: 6 }] }, 400, 'invalid');
  } finally { await h.close(); }
});

test('INV-SCHOOL-002: a grade can never need more periods than the week has', async () => {
  const h = await schoolHarness();
  try {
    const { year, grade, rows } = await schoolWithGrade(h, { subjects: SIX_SUBJECTS });
    let data = await setup(h);
    const regular = data.bellTemplates[0];
    assert.deepEqual(data.summary, { weeklyLessonSlots: 30, grades: [
      { gradeId: grade.id, sectionCount: 1, subjectCount: 6, allocatedPeriods: 30, status: 'complete', requiredAssignments: 6, assignedCount: 0 },
    ] });

    // One more period, by a new subject or by raising an existing one.
    const art = (await h.write('/school/subjects', 'POST', { name: 'Art', code: 'ART' }, 201)).subject;
    const over = await h.refused('/school/curriculum', 'POST', { yearId: year.id, gradeId: grade.id, subjectId: art.id, periodsPerWeek: 1 }, 422, 'over_allocated');
    assert.equal(over.message, 'Grade 7 would need 31 periods; the week has 30.');
    assert.deepEqual(over.details, { years: [{ yearId: year.id, yearName: '2026-27', weeklyLessonSlots: 30, grades: [{ gradeId: grade.id, gradeName: 'Grade 7', allocated: 31 }] }] });
    assert.equal((await h.refused(`/school/curriculum/${rows[0].id}`, 'PATCH', { periodsPerWeek: 7 }, 422, 'over_allocated')).message,
      'Grade 7 would need 32 periods; the week has 30.');
    await h.refused(`/school/curriculum/${rows[0].id}`, 'PATCH', { periodsPerWeek: 5, doublePeriodsPerWeek: 3 }, 422, 'rule');
    await h.refused(`/school/curriculum/${rows[0].id}`, 'PATCH', { periodsPerWeek: 0 }, 400, 'invalid');
    // Moving periods between subjects is fine while the total stays inside the week.
    await h.write(`/school/curriculum/${rows[0].id}`, 'PATCH', { periodsPerWeek: 4 });
    await h.write('/school/curriculum', 'POST', { yearId: year.id, gradeId: grade.id, subjectId: art.id, periodsPerWeek: 1 }, 201);
    assert.equal((await setup(h)).summary.grades[0].allocatedPeriods, 30);

    // Shrinking the week under a full grade: a lesson removed from the template.
    const shorter = await h.refused(`/school/bell-templates/${regular.id}`, 'PUT', { name: 'Regular day', periods: FIVE_LESSONS }, 422, 'over_allocated');
    assert.match(shorter.message, /Grade 7/);
    assert.match(shorter.message, /25/);
    assert.deepEqual(shorter.details, { years: [{ yearId: year.id, yearName: '2026-27', weeklyLessonSlots: 25, grades: [{ gradeId: grade.id, gradeName: 'Grade 7', allocated: 30 }] }] });
    // A lesson turned into a break is one lesson fewer as well.
    const withAssembly = regular.periods.map((period) => ({ kind: period.ordinal === 1 ? 'break' : period.kind, name: period.name, startsAt: period.startsAt, endsAt: period.endsAt }));
    await h.refused(`/school/bell-templates/${regular.id}`, 'PUT', { name: 'Regular day', periods: withAssembly }, 422, 'over_allocated');
    // Friday without school, without a row, or on a shorter template.
    const days = (friday) => [1, 2, 3, 4].map((weekday) => ({ weekday, templateId: regular.id })).concat(friday);
    assert.match((await h.refused(`/school/years/${year.id}/week`, 'PUT', { days: days([{ weekday: 5, templateId: null }]) }, 422, 'over_allocated')).message, /Grade 7.*30|24.*Grade 7/);
    await h.refused(`/school/years/${year.id}/week`, 'PUT', { days: days([]) }, 422, 'over_allocated');
    const half = (await h.write('/school/bell-templates', 'POST', { name: 'Half day', periods: FIVE_LESSONS.slice(0, 4) }, 201)).template;
    await h.refused(`/school/years/${year.id}/week`, 'PUT', { days: days([{ weekday: 5, templateId: half.id }]) }, 422, 'over_allocated');
    data = await setup(h);
    assert.equal(data.summary.weeklyLessonSlots, 30, 'every refused change left the week as it was');
    assert.equal(data.bellTemplates.find((template) => template.id === regular.id).periods.length, 7);
    // A longer week is always fine, and times may move as long as the lessons stay.
    await h.write(`/school/years/${year.id}/week`, 'PUT', { days: days([{ weekday: 5, templateId: regular.id }, { weekday: 6, templateId: half.id }]) });
    assert.equal((await setup(h)).summary.weeklyLessonSlots, 34);
    assert.equal((await setup(h)).summary.grades[0].status, 'incomplete');
    await h.write(`/school/years/${year.id}/week`, 'PUT', { days: days([{ weekday: 5, templateId: regular.id }]) });

    // An active year blocks the change in the same way.
    await h.write(`/school/years/${year.id}`, 'PATCH', { status: 'active' });
    await h.refused(`/school/bell-templates/${regular.id}`, 'PUT', { name: 'Regular day', periods: FIVE_LESSONS }, 422, 'over_allocated');
    // A closed year is a frozen record: it never blocks a change and is not written to.
    await h.write(`/school/years/${year.id}`, 'PATCH', { status: 'closed' });
    const before = await h.sql('SELECT id::text, periods_per_week, updated_at::text FROM school_curriculum ORDER BY id');
    const changed = (await h.write(`/school/bell-templates/${regular.id}`, 'PUT', { name: 'Regular day', periods: FIVE_LESSONS })).template;
    assert.equal(changed.periods.length, 6);
    assert.deepEqual(await h.sql('SELECT id::text, periods_per_week, updated_at::text FROM school_curriculum ORDER BY id'), before);
    assert.deepEqual(await h.sql('SELECT status FROM school_years'), [{ status: 'closed' }]);
  } finally { await h.close(); }
});

test('INV-SCHOOL-003: a teacher is assigned only where eligible, and that cannot be undone from under an assignment', async () => {
  const h = await schoolHarness();
  try {
    const eight = await schoolWithGrade(h, { gradeName: 'Grade 8', level: 8, subjects: [['Science', 'SCI', 5], ['Mathematics', 'MAT', 5]] });
    const [science, maths] = eight.subjects;
    const [scienceRow, mathsRow] = eight.rows;
    const grade6 = (await h.write('/school/grades', 'POST', { name: 'Grade 6', level: 6 }, 201)).grade;
    const grade9 = (await h.write('/school/grades', 'POST', { name: 'Grade 9', level: 9 }, 201)).grade;
    const section6 = (await h.write('/school/sections', 'POST', { yearId: eight.year.id, gradeId: grade6.id, name: 'A' }, 201)).section;
    const row6 = (await h.write('/school/curriculum', 'POST', { yearId: eight.year.id, gradeId: grade6.id, subjectId: science.id, periodsPerWeek: 5 }, 201)).row;
    const khan = (await h.write('/school/teachers', 'POST', { name: 'Ms Khan', staffNumber: 'T-1' }, 201)).teacher;
    await h.write(`/school/teachers/${khan.id}/eligibility`, 'PUT', { items: [{ subjectId: science.id, minLevel: 6, maxLevel: 8 }] });

    // Not eligible for the subject, or for the grade.
    const wrongSubject = await h.refused('/school/assignments', 'PUT', { sectionId: eight.section.id, curriculumId: mathsRow.id, teacherId: khan.id }, 422, 'not_eligible');
    assert.match(wrongSubject.message, /Ms Khan/);
    assert.match(wrongSubject.message, /Mathematics/);
    const section9 = (await h.write('/school/sections', 'POST', { yearId: eight.year.id, gradeId: grade9.id, name: 'A' }, 201)).section;
    const row9 = (await h.write('/school/curriculum', 'POST', { yearId: eight.year.id, gradeId: grade9.id, subjectId: science.id, periodsPerWeek: 5 }, 201)).row;
    assert.match((await h.refused('/school/assignments', 'PUT', { sectionId: section9.id, curriculumId: row9.id, teacherId: khan.id }, 422, 'not_eligible')).message, /Grade 9/);
    // Section and curriculum row of different grades.
    const mismatch = await h.refused('/school/assignments', 'PUT', { sectionId: eight.section.id, curriculumId: row6.id, teacherId: khan.id }, 422, 'mismatch');
    assert.match(mismatch.message, /Grade 8/);
    assert.match(mismatch.message, /Grade 6/);
    await h.refused('/school/assignments', 'PUT', { curriculumId: row6.id, teacherId: khan.id }, 400, 'invalid');
    await h.refused('/school/assignments', 'PUT', { sectionId: eight.section.id, curriculumId: scienceRow.id }, 400, 'invalid');

    await h.write('/school/assignments', 'PUT', { sectionId: eight.section.id, curriculumId: scienceRow.id, teacherId: khan.id });
    await h.write('/school/assignments', 'PUT', { sectionId: section6.id, curriculumId: row6.id, teacherId: khan.id });

    // Narrowing or removing the range under the assignment.
    const narrowed = await h.refused(`/school/teachers/${khan.id}/eligibility`, 'PUT', { items: [{ subjectId: science.id, minLevel: 6, maxLevel: 7 }] }, 409, 'in_use');
    assert.match(narrowed.message, /Grade 8 A/);
    assert.ok(!/Grade 6 A/.test(narrowed.message), 'only the sections that would break are named');
    assert.deepEqual(narrowed.details.referredBy.map((item) => [item.type, item.label]), [['assignment', 'Grade 8 A, Science']]);
    assert.match((await h.refused(`/school/teachers/${khan.id}/eligibility`, 'PUT', { items: [] }, 409, 'in_use')).message, /Grade 6 A.*Grade 8 A/);
    assert.match((await h.refused(`/school/teachers/${khan.id}/eligibility`, 'PUT', { items: [{ subjectId: maths.id, minLevel: 6, maxLevel: 8 }] }, 409, 'in_use')).message, /Grade 8 A/);
    await h.write(`/school/teachers/${khan.id}/eligibility`, 'PUT', { items: [{ subjectId: science.id, minLevel: 5, maxLevel: 8 }, { subjectId: maths.id, minLevel: 8, maxLevel: 8 }] });

    // Moving the grade out of the range.
    const moved = await h.refused(`/school/grades/${eight.grade.id}`, 'PATCH', { level: 10 }, 409, 'in_use');
    assert.match(moved.message, /Grade 8 A/);
    assert.match(moved.message, /Ms Khan/);
    assert.equal((await h.write(`/school/grades/${eight.grade.id}`, 'PATCH', { level: 7 })).grade.level, 7, 'a move inside the range is fine');
    await h.write(`/school/grades/${eight.grade.id}`, 'PATCH', { level: 8 });

    // What an assignment refers to cannot be removed; the section can, and takes its assignments along.
    assert.match((await h.refused(`/school/curriculum/${scienceRow.id}`, 'DELETE', undefined, 409, 'in_use')).message, /Grade 8 A/);
    const held = await h.refused(`/school/teachers/${khan.id}`, 'DELETE', undefined, 409, 'in_use');
    assert.match(held.message, /Grade 6 A.*Grade 8 A/);
    assert.equal(held.details.referredBy.length, 2);
    assert.deepEqual(await h.write(`/school/sections/${eight.section.id}`, 'DELETE'), { deleted: true });
    assert.deepEqual((await setup(h)).assignments.map((item) => item.sectionId), [section6.id]);
    assert.deepEqual(await h.write(`/school/curriculum/${scienceRow.id}`, 'DELETE'), { deleted: true });

    // A teacher archived elsewhere (the older people screen) counts as unassigned.
    let data = await setup(h);
    assert.equal(data.summary.grades.find((item) => item.gradeId === grade6.id).assignedCount, 1);
    await h.sql('UPDATE teachers SET archived_at=NOW() WHERE id=$1', [khan.id]);
    await h.sql('UPDATE people SET archived_at=NOW() WHERE id=(SELECT person_id FROM teachers WHERE id=$1)', [khan.id]);
    data = await setup(h);
    assert.deepEqual(data.teachers, []);
    assert.deepEqual(data.summary.grades.find((item) => item.gradeId === grade6.id),
      { gradeId: grade6.id, sectionCount: 1, subjectCount: 1, allocatedPeriods: 5, status: 'incomplete', requiredAssignments: 1, assignedCount: 0 });
    const requirement = (await h.call(`/school/requirements?yearId=${eight.year.id}`)).data.requirements.find((item) => item.sectionId === section6.id);
    assert.deepEqual([requirement.subjectName, requirement.teacherId, requirement.teacherName], ['Science', null, null]);
    // An archived teacher cannot be edited or assigned; a new teacher can take the place.
    await h.refused(`/school/teachers/${khan.id}`, 'PATCH', { name: 'Back again' }, 404, 'not_found');
    await h.refused('/school/assignments', 'PUT', { sectionId: section6.id, curriculumId: row6.id, teacherId: khan.id }, 404, 'not_found');
    const ali = (await h.write('/school/teachers', 'POST', { name: 'Mr Ali', staffNumber: 'T-2' }, 201)).teacher;
    await h.write(`/school/teachers/${ali.id}/eligibility`, 'PUT', { items: [{ subjectId: science.id, minLevel: 6, maxLevel: 6 }] });
    await h.write('/school/assignments', 'PUT', { sectionId: section6.id, curriculumId: row6.id, teacherId: ali.id });
    assert.equal((await setup(h)).summary.grades.find((item) => item.gradeId === grade6.id).assignedCount, 1);
  } finally { await h.close(); }
});

test('a teacher is archived unless an open year or a face enrolment still depends on them', async () => {
  const h = await schoolHarness();
  try {
    const { year, section, subjects, rows } = await schoolWithGrade(h, { subjects: [['Science', 'SCI', 5]] });
    const khan = (await h.write('/school/teachers', 'POST', { name: 'Ms Khan', staffNumber: 'T-1' }, 201)).teacher;
    await h.write(`/school/teachers/${khan.id}/eligibility`, 'PUT', { items: [{ subjectId: subjects[0].id, minLevel: 7, maxLevel: 7 }] });
    await h.write('/school/assignments', 'PUT', { sectionId: section.id, curriculumId: rows[0].id, teacherId: khan.id });
    await h.refused(`/school/teachers/${khan.id}`, 'DELETE', undefined, 409, 'in_use');
    await h.write(`/school/years/${year.id}`, 'PATCH', { status: 'active' });
    await h.refused(`/school/teachers/${khan.id}`, 'DELETE', undefined, 409, 'in_use');
    await h.write(`/school/years/${year.id}`, 'PATCH', { status: 'closed' });

    // The closed year no longer holds the teacher, but an active face enrolment does.
    const [{ person, unit }] = await h.sql('SELECT person_id::text AS person, department_id::text AS unit FROM teachers WHERE id=$1', [khan.id]);
    const record = randomUUID();
    await h.sql(`INSERT INTO biometric_identity_records(id,organization_id,department_id,person_id,gallery_name,display_name,enrolled_by_user_id)
      VALUES($1,'org-a',$2,$3,'khan','Ms Khan','admin-a')`, [record, unit, person]);
    assert.match((await h.refused(`/school/teachers/${khan.id}`, 'DELETE', undefined, 409, 'in_use')).message, /face/i);
    await h.sql('UPDATE biometric_identity_records SET archived_at=NOW() WHERE id=$1', [record]);

    assert.deepEqual(await h.write(`/school/teachers/${khan.id}`, 'DELETE'), { archived: true });
    assert.deepEqual(await h.sql('SELECT COUNT(*)::int AS kept FROM school_teaching_assignments'), [{ kept: 1 }], 'the closed year keeps its record');
    await h.refused(`/school/teachers/${khan.id}`, 'DELETE', undefined, 404, 'not_found');
    // The staff number of an archived teacher stays taken: the person row still exists.
    await h.refused('/school/teachers', 'POST', { name: 'New teacher', staffNumber: 'T-1' }, 409, 'duplicate');
  } finally { await h.close(); }
});

test('a closed year is frozen: every write inside it is refused with year_closed', async () => {
  const h = await schoolHarness();
  try {
    const { year, grade, section, subjects, rows } = await schoolWithGrade(h, { subjects: [['Science', 'SCI', 5]] });
    const maths = (await h.write('/school/subjects', 'POST', { name: 'Mathematics', code: 'MAT' }, 201)).subject;
    const term = (await h.write(`/school/years/${year.id}/terms`, 'POST', { name: 'Term 1', startsOn: '2026-08-01', endsOn: '2026-12-20' }, 201)).term;
    const book = (await h.write(`/school/curriculum/${rows[0].id}/books`, 'POST', { title: 'General Science 7' }, 201)).book;
    const teacher = (await h.write('/school/teachers', 'POST', { name: 'Ms Khan', staffNumber: 'T-1' }, 201)).teacher;
    await h.write(`/school/teachers/${teacher.id}/eligibility`, 'PUT', { items: [{ subjectId: subjects[0].id, minLevel: 7, maxLevel: 7 }] });
    await h.write('/school/assignments', 'PUT', { sectionId: section.id, curriculumId: rows[0].id, teacherId: teacher.id });
    await h.write(`/school/years/${year.id}`, 'PATCH', { status: 'active' });
    await h.write(`/school/years/${year.id}`, 'PATCH', { status: 'closed' });
    const frozen = await setup(h, `?yearId=${year.id}`);
    const regular = frozen.bellTemplates[0];

    const writes = [
      [`/school/years/${year.id}`, 'PATCH', { name: 'Renamed' }],
      [`/school/years/${year.id}`, 'PATCH', { status: 'active' }],
      [`/school/years/${year.id}`, 'PATCH', { status: 'draft' }],
      [`/school/years/${year.id}`, 'DELETE'],
      [`/school/years/${year.id}/terms`, 'POST', { name: 'Term 2', startsOn: '2027-01-05', endsOn: '2027-05-31' }],
      [`/school/terms/${term.id}`, 'PATCH', { name: 'Renamed' }],
      [`/school/terms/${term.id}`, 'DELETE'],
      ['/school/sections', 'POST', { yearId: year.id, gradeId: grade.id, name: 'B' }],
      [`/school/sections/${section.id}`, 'PATCH', { name: 'Renamed' }],
      [`/school/sections/${section.id}`, 'DELETE'],
      ['/school/curriculum', 'POST', { yearId: year.id, gradeId: grade.id, subjectId: maths.id, periodsPerWeek: 5 }],
      [`/school/curriculum/${rows[0].id}`, 'PATCH', { periodsPerWeek: 4 }],
      [`/school/curriculum/${rows[0].id}`, 'DELETE'],
      [`/school/curriculum/${rows[0].id}/books`, 'POST', { title: 'Another book' }],
      [`/school/books/${book.id}`, 'PATCH', { title: 'Renamed' }],
      [`/school/books/${book.id}`, 'DELETE'],
      [`/school/years/${year.id}/week`, 'PUT', { days: [{ weekday: 1, templateId: regular.id }] }],
      ['/school/assignments', 'PUT', { sectionId: section.id, curriculumId: rows[0].id, teacherId: null }],
      ['/school/assignments', 'PUT', { sectionId: section.id, curriculumId: rows[0].id, teacherId: teacher.id }],
    ];
    for (const [path, method, body] of writes) {
      assert.match((await h.refused(path, method, body, 409, 'year_closed')).message, /2026-27/);
    }
    assert.deepEqual(await setup(h, `?yearId=${year.id}`), frozen, 'nothing in the closed year changed');
    assert.equal((await h.call(`/school/requirements?yearId=${year.id}`)).data.requirements.length, 1, 'a closed year can still be read');

    // What the school keeps across years stays editable, as long as the closed year's own rows are not touched.
    await h.write(`/school/teachers/${teacher.id}/eligibility`, 'PUT', { items: [] });
    await h.write(`/school/grades/${grade.id}`, 'PATCH', { level: 9 });
    await h.write(`/school/subjects/${subjects[0].id}`, 'PATCH', { name: 'General Science' });
    // Rows the closed year refers to can still not be deleted.
    await h.refused(`/school/grades/${grade.id}`, 'DELETE', undefined, 409, 'in_use');
    await h.refused(`/school/subjects/${subjects[0].id}`, 'DELETE', undefined, 409, 'in_use');
    await h.refused(`/school/bell-templates/${regular.id}`, 'DELETE', undefined, 409, 'in_use');
    // A new year may now be made active.
    const next = (await h.write('/school/years', 'POST', { name: '2027-28', startsOn: '2027-08-01', endsOn: '2028-05-31' }, 201)).year;
    assert.equal((await h.write(`/school/years/${next.id}`, 'PATCH', { status: 'active' })).year.status, 'active');
    assert.equal((await setup(h)).year.id, next.id);
  } finally { await h.close(); }
});

test('a row that something refers to is not deleted, and the refusal says what refers to it', async () => {
  const h = await schoolHarness();
  try {
    const { year, grade, section, subjects } = await schoolWithGrade(h, { subjects: [['Science', 'SCI', 5]] });
    const regular = (await setup(h)).bellTemplates[0];

    const gradeRefusal = await h.refused(`/school/grades/${grade.id}`, 'DELETE', undefined, 409, 'in_use');
    assert.match(gradeRefusal.message, /Grade 7/);
    assert.deepEqual(gradeRefusal.details.referredBy.map((item) => item.type).sort(), ['curriculum', 'section']);
    assert.match((await h.refused(`/school/subjects/${subjects[0].id}`, 'DELETE', undefined, 409, 'in_use')).message, /Grade 7/);
    const templateRefusal = await h.refused(`/school/bell-templates/${regular.id}`, 'DELETE', undefined, 409, 'in_use');
    assert.match(templateRefusal.message, /2026-27/);
    assert.match(templateRefusal.message, /Monday/);

    // A subject that only a teacher's range refers to.
    const art = (await h.write('/school/subjects', 'POST', { name: 'Art', code: 'ART' }, 201)).subject;
    const teacher = (await h.write('/school/teachers', 'POST', { name: 'Ms Khan', staffNumber: 'T-1' }, 201)).teacher;
    await h.write(`/school/teachers/${teacher.id}/eligibility`, 'PUT', { items: [{ subjectId: art.id, minLevel: 1, maxLevel: 5 }] });
    assert.match((await h.refused(`/school/subjects/${art.id}`, 'DELETE', undefined, 409, 'in_use')).message, /Ms Khan/);
    await h.write(`/school/teachers/${teacher.id}/eligibility`, 'PUT', { items: [] });
    await h.write(`/school/subjects/${art.id}`, 'DELETE');

    // Once nothing refers to them, they go.
    await h.write(`/school/sections/${section.id}`, 'DELETE');
    await h.write(`/school/years/${year.id}`, 'DELETE');
    await h.write(`/school/grades/${grade.id}`, 'DELETE');
    await h.write(`/school/subjects/${subjects[0].id}`, 'DELETE');
    await h.write(`/school/bell-templates/${regular.id}`, 'DELETE');
    const data = await setup(h);
    assert.deepEqual([data.year, data.years, data.grades, data.subjects, data.bellTemplates], [null, [], [], [], []]);
  } finally { await h.close(); }
});

test('malformed requests are answered with 400, never with a server error', async () => {
  const h = await schoolHarness();
  try {
    const { year, grade, section, subjects, rows } = await schoolWithGrade(h, { subjects: [['Science', 'SCI', 5]] });
    const regular = (await setup(h)).bellTemplates[0];
    const bodies = [undefined, {}, [], 'text', 7, null, { name: { $ne: null } }, { name: ['x'], level: {}, periods: 'all day', days: 'monday', items: 3 },
      { name: 'x'.repeat(5000), code: 'x'.repeat(5000), startsOn: '9999-99-99', endsOn: 12, level: 1e99, periodsPerWeek: -1, title: 9, staffNumber: {} }];
    const targets = [
      ['/school/years', 'POST'], [`/school/years/${year.id}/terms`, 'POST'], ['/school/grades', 'POST'], ['/school/sections', 'POST'],
      ['/school/subjects', 'POST'], ['/school/curriculum', 'POST'], [`/school/curriculum/${rows[0].id}/books`, 'POST'],
      ['/school/bell-templates', 'POST'], [`/school/bell-templates/${regular.id}`, 'PUT'], [`/school/years/${year.id}/week`, 'PUT'],
      ['/school/teachers', 'POST'], ['/school/assignments', 'PUT'], [`/school/sections/${section.id}`, 'PATCH'],
    ];
    for (const [path, method] of targets) {
      for (const body of bodies) {
        const result = await h.call(path, method, body);
        assert.equal(result.status, 400, `${method} ${path} ${JSON.stringify(body)?.slice(0, 60)}: ${JSON.stringify(result.data)}`);
        assert.ok(result.data.error?.message, `${method} ${path} explains the problem`);
      }
    }
    // A PATCH without usable fields changes nothing and says so.
    for (const path of [`/school/years/${year.id}`, `/school/grades/${grade.id}`, `/school/subjects/${subjects[0].id}`, `/school/curriculum/${rows[0].id}`]) {
      await h.refused(path, 'PATCH', {}, 400, 'invalid');
      await h.refused(path, 'PATCH', { name: 5, level: 'high', code: [], periodsPerWeek: 'many', startsOn: false }, 400, 'invalid');
    }
    assert.equal((await h.call('/school/setup?yearId=')).status, 200, 'an empty yearId means the default year');
    assert.equal((await h.audits()).filter((item) => item.action.startsWith('UPDATE_')).length, 0);
  } finally { await h.close(); }
});
