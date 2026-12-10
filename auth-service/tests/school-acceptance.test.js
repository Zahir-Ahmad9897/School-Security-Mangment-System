// Phase 1 acceptance condition (docs/SCHOOL_PLAN.md): an admin configures one
// grade with six subjects and another with eight, each with six lessons per
// day; two books for one subject do not create two timetable requirements.
// The routes run as a non-owner database role under the tenant policies, the
// way production does, so the policies and grants of migration 147 are part
// of what is proved here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SIX_SUBJECTS, schoolHarness } from './helpers/school-harness.js';

const EIGHT_SUBJECTS = [
  ['English', 5], ['Urdu', 5], ['Mathematics', 4], ['Science', 4], ['Social Studies', 4], ['Islamiyat', 3], ['Computer Studies', 3], ['Art', 2],
];

test('Grade 6 with six subjects and Grade 8 with eight, 30 periods each; books never add a requirement', async () => {
  const h = await schoolHarness({ rls: true });
  try {
    const year = (await h.write('/school/years', 'POST', { name: '2026-27', startsOn: '2026-08-01', endsOn: '2027-05-31' }, 201)).year;
    let setup = (await h.call('/school/setup')).data;
    assert.equal(setup.summary.weeklyLessonSlots, 30, 'the default week: five days of six lessons');
    assert.equal(setup.bellTemplates[0].periods.filter((period) => period.kind === 'lesson').length, 6);

    const subjects = new Map();
    for (const [name, code] of [...SIX_SUBJECTS, ['Computer Studies', 'CS'], ['Art', 'ART']]) {
      subjects.set(name, (await h.write('/school/subjects', 'POST', { name, code }, 201)).subject);
    }
    const grade6 = (await h.write('/school/grades', 'POST', { name: 'Grade 6', level: 6 }, 201)).grade;
    const grade8 = (await h.write('/school/grades', 'POST', { name: 'Grade 8', level: 8 }, 201)).grade;
    const section6 = (await h.write('/school/sections', 'POST', { yearId: year.id, gradeId: grade6.id, name: 'A' }, 201)).section;
    const section8 = (await h.write('/school/sections', 'POST', { yearId: year.id, gradeId: grade8.id, name: 'A' }, 201)).section;

    const rows6 = [];
    for (const [name, , periodsPerWeek] of SIX_SUBJECTS) {
      rows6.push((await h.write('/school/curriculum', 'POST', { yearId: year.id, gradeId: grade6.id, subjectId: subjects.get(name).id, periodsPerWeek }, 201)).row);
    }
    for (const [name, periodsPerWeek] of EIGHT_SUBJECTS) {
      await h.write('/school/curriculum', 'POST', { yearId: year.id, gradeId: grade8.id, subjectId: subjects.get(name).id, periodsPerWeek }, 201);
    }

    setup = (await h.call(`/school/setup?yearId=${year.id}`)).data;
    assert.deepEqual(setup.summary, { weeklyLessonSlots: 30, grades: [
      { gradeId: grade6.id, sectionCount: 1, subjectCount: 6, allocatedPeriods: 30, status: 'complete', requiredAssignments: 6, assignedCount: 0 },
      { gradeId: grade8.id, sectionCount: 1, subjectCount: 8, allocatedPeriods: 30, status: 'complete', requiredAssignments: 8, assignedCount: 0 },
    ] });

    const requirementsOf = async () => (await h.call(`/school/requirements?yearId=${year.id}`)).data;
    const before = await requirementsOf();
    assert.equal(before.weeklyLessonSlots, 30);
    assert.equal(before.requirements.length, 6 + 8);
    assert.equal(before.requirements.filter((item) => item.sectionId === section6.id).length, 6);
    assert.equal(before.requirements.filter((item) => item.sectionId === section8.id).length, 8);
    assert.equal(before.requirements.filter((item) => item.sectionId === section8.id).reduce((total, item) => total + item.periodsPerWeek, 0), 30);

    // Two books for one subject: still one requirement for it (INV-SCHOOL-001).
    const science6 = rows6.find((row) => row.subjectId === subjects.get('Science').id);
    await h.write(`/school/curriculum/${science6.id}/books`, 'POST', { title: 'General Science 6', publisher: 'Oxford' }, 201);
    await h.write(`/school/curriculum/${science6.id}/books`, 'POST', { title: 'Science Workbook 6' }, 201);
    const after = await requirementsOf();
    assert.equal(after.requirements.length, 14);
    assert.deepEqual(after.requirements, before.requirements, 'the requirements are exactly what they were');
    assert.equal(after.requirements.filter((item) => item.curriculumId === science6.id).length, 1);
    setup = (await h.call(`/school/setup?yearId=${year.id}`)).data;
    assert.deepEqual(setup.curriculum.find((row) => row.id === science6.id).books.map((book) => book.title), ['General Science 6', 'Science Workbook 6']);
    assert.equal(setup.summary.grades[0].allocatedPeriods, 30);

    // A 31st period for Grade 6 is refused.
    const refusal = await h.refused(`/school/curriculum/${science6.id}`, 'PATCH', { periodsPerWeek: 6 }, 422, 'over_allocated');
    assert.equal(refusal.message, 'Grade 6 would need 31 periods; the week has 30.');
    const extra = (await h.write('/school/subjects', 'POST', { name: 'Drawing', code: 'DRW' }, 201)).subject;
    await h.refused('/school/curriculum', 'POST', { yearId: year.id, gradeId: grade6.id, subjectId: extra.id, periodsPerWeek: 1 }, 422, 'over_allocated');
    assert.equal((await requirementsOf()).requirements.length, 14);

    // A second school on the same database sees none of it.
    const other = (await h.call('/school/setup', 'GET', undefined, 'admin-b')).data;
    assert.deepEqual([other.year, other.years, other.grades, other.subjects, other.bellTemplates], [null, [], [], [], []]);
    assert.equal((await h.call(`/school/requirements?yearId=${year.id}`, 'GET', undefined, 'admin-b')).status, 404);
  } finally { await h.close(); }
});

test('under the tenant policies a teacher can be added, made eligible, assigned and archived', async () => {
  const h = await schoolHarness({ rls: true });
  try {
    const year = (await h.write('/school/years', 'POST', { name: '2026-27', startsOn: '2026-08-01', endsOn: '2027-05-31' }, 201)).year;
    const grade = (await h.write('/school/grades', 'POST', { name: 'Grade 6', level: 6 }, 201)).grade;
    const section = (await h.write('/school/sections', 'POST', { yearId: year.id, gradeId: grade.id, name: 'A' }, 201)).section;
    const subject = (await h.write('/school/subjects', 'POST', { name: 'Science', code: 'SCI' }, 201)).subject;
    const row = (await h.write('/school/curriculum', 'POST', { yearId: year.id, gradeId: grade.id, subjectId: subject.id, periodsPerWeek: 5, doublePeriodsPerWeek: 1 }, 201)).row;
    const teacher = (await h.write('/school/teachers', 'POST', { name: 'Ms Khan', staffNumber: 'T-1' }, 201)).teacher;
    await h.write(`/school/teachers/${teacher.id}/eligibility`, 'PUT', { items: [{ subjectId: subject.id, minLevel: 6, maxLevel: 8 }] });
    await h.write('/school/assignments', 'PUT', { sectionId: section.id, curriculumId: row.id, teacherId: teacher.id });
    const term = (await h.write(`/school/years/${year.id}/terms`, 'POST', { name: 'Term 1', startsOn: '2026-08-01', endsOn: '2026-12-20' }, 201)).term;
    await h.write(`/school/terms/${term.id}`, 'PATCH', { endsOn: '2026-12-22' });

    const requirements = (await h.call(`/school/requirements?yearId=${year.id}`)).data.requirements;
    assert.deepEqual(requirements.map((item) => [item.gradeName, item.sectionName, item.subjectName, item.periodsPerWeek, item.doublePeriodsPerWeek, item.teacherName]),
      [['Grade 6', 'A', 'Science', 5, 1, 'Ms Khan']]);
    await h.refused(`/school/teachers/${teacher.id}`, 'DELETE', undefined, 409, 'in_use');
    await h.write('/school/assignments', 'PUT', { sectionId: section.id, curriculumId: row.id, teacherId: null });
    assert.deepEqual(await h.write(`/school/teachers/${teacher.id}`, 'DELETE'), { archived: true });
    assert.deepEqual(await h.write(`/school/years/${year.id}`, 'DELETE'), { deleted: true });
    assert.deepEqual(await h.sql("SELECT code FROM departments WHERE organization_id='org-a'"), [{ code: 'SCHOOL' }]);
    assert.deepEqual(await h.sql("SELECT 1 FROM departments WHERE organization_id='org-b'"), []);
  } finally { await h.close(); }
});
