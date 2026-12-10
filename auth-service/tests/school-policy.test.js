// Pure school setup rules (auth-service/src/school-policy.js). The values are
// the ones in docs/specs/2026-12-10-phase1-school-data-model-design.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STATUS_BY_CODE, allocationByGrade, brokenAssignments, buildRequirements, cleanName, defaultBellPeriods, isEligible,
  overAllocatedGrades, overAllocationMessage, sectionList, summarize, validateBellPeriods, validateBook, validateCurriculumRow,
  validateEligibilityItems, validateGrade, validateSection, validateSubject, validateTeacher, validateTerm, validateWeekDays,
  validateYear, validateYearStatusChange, weekTooShortMessage, weeklyLessonSlots,
} from '../src/school-policy.js';

const year = { id: 'y1', name: '2026-27', startsOn: '2026-08-01', endsOn: '2027-05-31', status: 'draft' };
const regular = { id: 'regular', name: 'Regular day', periods: defaultBellPeriods() };
const regularWeek = [1, 2, 3, 4, 5].map((weekday) => ({ weekday, templateId: 'regular' }));
const grade6 = { id: 'g6', name: 'Grade 6', level: 6 };
const grade8 = { id: 'g8', name: 'Grade 8', level: 8 };
const sixRows = ['English', 'Urdu', 'Maths', 'Science', 'Social Studies', 'Islamiyat'].map((name, index) => ({
  id: `c${index}`, yearId: 'y1', gradeId: 'g6', subjectId: `s${index}`, periodsPerWeek: 5, doublePeriodsPerWeek: 0, distribution: 'spread', books: [],
}));
const subjects = ['English', 'Urdu', 'Maths', 'Science', 'Social Studies', 'Islamiyat'].map((name, index) => ({ id: `s${index}`, name, code: name.slice(0, 3).toUpperCase() }));

test('cleanName trims, collapses spaces and refuses empty or over-long text', () => {
  assert.equal(cleanName('  Grade   6 '), 'Grade 6');
  assert.equal(cleanName('   '), null);
  assert.equal(cleanName(''), null);
  assert.equal(cleanName(null), null);
  assert.equal(cleanName(42), null);
  assert.equal(cleanName('x'.repeat(81)), null);
  assert.equal(cleanName('x'.repeat(81), 200), 'x'.repeat(81));
});

test('every error code has the HTTP status of the contract', () => {
  assert.deepEqual(STATUS_BY_CODE, {
    invalid: 400, forbidden: 403, not_found: 404, duplicate: 409, in_use: 409, year_closed: 409,
    overlap: 422, over_allocated: 422, not_eligible: 422, mismatch: 422, rule: 422,
  });
});

test('validateYear: adjacent years are accepted, one shared day is an overlap', () => {
  const adjacent = validateYear({ name: ' 2027-28 ', startsOn: '2027-06-01', endsOn: '2028-05-31' }, [year]);
  assert.deepEqual(adjacent, { ok: true, value: { name: '2027-28', startsOn: '2027-06-01', endsOn: '2028-05-31' } });

  const overlapping = validateYear({ name: '2027-28', startsOn: '2027-05-31', endsOn: '2028-05-31' }, [year]);
  assert.equal(overlapping.ok, false);
  assert.equal(overlapping.code, 'overlap');
  assert.match(overlapping.message, /2026-27/);

  assert.equal(validateYear({ name: '2025-26', startsOn: '2025-08-01', endsOn: '2026-08-01' }, [year]).code, 'overlap');
  assert.equal(validateYear({ name: '2025-26', startsOn: '2025-08-01', endsOn: '2026-07-31' }, [year]).ok, true);
});

test('validateYear: names, dates and order', () => {
  assert.equal(validateYear({ name: '   ', startsOn: '2027-06-01', endsOn: '2028-05-31' }, []).code, 'invalid');
  assert.equal(validateYear({ name: 'Y', startsOn: '2027-02-30', endsOn: '2028-05-31' }, []).code, 'invalid');
  assert.equal(validateYear({ name: 'Y', startsOn: '01/06/2027', endsOn: '2028-05-31' }, []).code, 'invalid');
  assert.equal(validateYear({ name: 'Y', startsOn: '2028-05-31', endsOn: '2028-05-31' }, []).code, 'invalid');
  assert.equal(validateYear({ name: 'Y', startsOn: '2028-05-31', endsOn: '2027-06-01' }, []).code, 'invalid');
  assert.equal(validateYear(null, []).code, 'invalid');
  const duplicate = validateYear({ name: ' 2026-27', startsOn: '2027-06-01', endsOn: '2028-05-31' }, [year]);
  assert.equal(duplicate.code, 'duplicate');
});

test('validateYear refuses dates that would leave an existing term outside the year', () => {
  const terms = [{ id: 't1', name: 'Term 1', startsOn: '2026-08-01', endsOn: '2026-12-20' }];
  const result = validateYear({ name: '2026-27', startsOn: '2026-09-01', endsOn: '2027-05-31' }, [], terms);
  assert.equal(result.code, 'rule');
  assert.match(result.message, /Term 1/);
  assert.equal(validateYear({ name: '2026-27', startsOn: '2026-07-01', endsOn: '2027-05-31' }, [], terms).ok, true);
});

test('validateYearStatusChange allows draft to active and active to closed only', () => {
  assert.deepEqual(validateYearStatusChange('draft', 'active', []), { ok: true, value: 'active' });
  assert.deepEqual(validateYearStatusChange('active', 'closed', []), { ok: true, value: 'closed' });
  assert.deepEqual(validateYearStatusChange('draft', 'draft', []), { ok: true, value: 'draft' });
  for (const [current, next] of [['draft', 'closed'], ['active', 'draft'], ['closed', 'active'], ['closed', 'draft']]) {
    assert.equal(validateYearStatusChange(current, next, []).code, 'rule', `${current} to ${next}`);
  }
  assert.equal(validateYearStatusChange('draft', 'archived', []).code, 'invalid');
  const second = validateYearStatusChange('draft', 'active', [{ id: 'y0', name: '2025-26', status: 'active' }]);
  assert.equal(second.code, 'rule');
  assert.match(second.message, /2025-26/);
});

test('validateTerm: inside the year, no overlap with another term', () => {
  const first = { id: 't1', name: 'Term 1', startsOn: '2026-08-01', endsOn: '2026-12-20' };
  assert.deepEqual(validateTerm({ name: 'Term 2', startsOn: '2026-12-21', endsOn: '2027-05-31' }, year, [first]),
    { ok: true, value: { name: 'Term 2', startsOn: '2026-12-21', endsOn: '2027-05-31' } });

  const outside = validateTerm({ name: 'Term 2', startsOn: '2027-01-05', endsOn: '2027-06-01' }, year, [first]);
  assert.equal(outside.code, 'rule');
  assert.match(outside.message, /2026-27/);
  assert.equal(validateTerm({ name: 'Term 0', startsOn: '2026-07-31', endsOn: '2026-07-31' }, year, []).code, 'invalid');
  assert.equal(validateTerm({ name: 'Term 0', startsOn: '2026-07-01', endsOn: '2026-07-31' }, year, []).code, 'rule');

  const overlapping = validateTerm({ name: 'Term 2', startsOn: '2026-12-20', endsOn: '2027-05-31' }, year, [first]);
  assert.equal(overlapping.code, 'overlap');
  assert.match(overlapping.message, /Term 1/);
  assert.equal(validateTerm({ name: 'term 1', startsOn: '2026-12-21', endsOn: '2027-05-31' }, year, [first]).code, 'duplicate');
  assert.equal(validateTerm({ name: '', startsOn: '2026-12-21', endsOn: '2027-05-31' }, year, [first]).code, 'invalid');
});

test('validateGrade: level is a whole number from -5 to 20; name and level are unique', () => {
  assert.deepEqual(validateGrade({ name: ' Grade 7 ', level: 7 }, [grade6]), { ok: true, value: { name: 'Grade 7', level: 7 } });
  assert.equal(validateGrade({ name: 'Nursery', level: -2 }, [grade6]).ok, true);
  assert.equal(validateGrade({ name: 'Kindergarten', level: 0 }, [grade6]).ok, true);
  assert.equal(validateGrade({ name: 'Grade 7', level: '7' }, []).value.level, 7, 'a form may send the number as text');
  for (const level of [21, -6, 6.5, 'seven', '', null, undefined, Number.NaN]) {
    assert.equal(validateGrade({ name: 'Grade X', level }, []).code, 'invalid', `level ${level}`);
  }
  assert.equal(validateGrade({ name: 'GRADE 6', level: 7 }, [grade6]).code, 'duplicate');
  assert.equal(validateGrade({ name: 'Grade 7', level: 6 }, [grade6]).code, 'duplicate');
  assert.equal(validateGrade({ name: ' ', level: 7 }, []).code, 'invalid');
});

test('validateSubject: " Science " and "SCIENCE" are the same subject', () => {
  const science = { id: 's1', name: 'Science', code: 'SCI' };
  assert.deepEqual(validateSubject({ name: ' Maths ', code: ' MAT ' }, [science]), { ok: true, value: { name: 'Maths', code: 'MAT' } });
  for (const name of [' Science ', 'SCIENCE', 'science']) {
    const result = validateSubject({ name, code: 'SC2' }, [science]);
    assert.equal(result.code, 'duplicate', name);
    assert.match(result.message, /Science/);
  }
  assert.equal(validateSubject({ name: 'Physics', code: 'sci' }, [science]).code, 'duplicate');
  assert.equal(validateSubject({ name: '   ', code: 'PHY' }, []).code, 'invalid');
  for (const code of ['', '   ', 'TOO-LONG-CODE1', 'A B', 'A_B', null]) {
    assert.equal(validateSubject({ name: 'Physics', code }, []).code, 'invalid', `code ${code}`);
  }
  assert.equal(validateSubject({ name: 'Physics', code: 'PHY-9' }, []).ok, true);
});

test('validateSection and validateTeacher trim and refuse duplicates', () => {
  assert.deepEqual(validateSection({ name: ' A ' }, [{ id: 'x', name: 'B' }]), { ok: true, value: { name: 'A' } });
  assert.equal(validateSection({ name: 'b' }, [{ id: 'x', name: 'B' }]).code, 'duplicate');
  assert.equal(validateSection({ name: '  ' }, []).code, 'invalid');

  assert.deepEqual(validateTeacher({ name: ' Ms  Khan ', staffNumber: ' T-01 ' }, []), { ok: true, value: { name: 'Ms Khan', staffNumber: 'T-01' } });
  assert.equal(validateTeacher({ name: 'Mr Ali', staffNumber: 't-01' }, [{ id: 'a', staffNumber: 'T-01' }]).code, 'duplicate');
  assert.equal(validateTeacher({ name: 'Mr Ali', staffNumber: 'T-02' }, [{ id: 'a', staffNumber: 'T-01' }, { id: 'b', staffNumber: null }]).ok, true);
  assert.equal(validateTeacher({ name: '', staffNumber: 'T-02' }, []).code, 'invalid');
  assert.equal(validateTeacher({ name: 'Mr Ali', staffNumber: '  ' }, []).code, 'invalid');
  assert.equal(validateTeacher({ name: 'Mr Ali', staffNumber: 'x'.repeat(31) }, []).code, 'invalid');
  assert.equal(validateTeacher({ name: 'Mr Ali', staffNumber: 'x'.repeat(30) }, []).ok, true);
});

test('validateCurriculumRow: 1 to 60 periods, doubles must fit', () => {
  assert.deepEqual(validateCurriculumRow({ periodsPerWeek: 6, doublePeriodsPerWeek: 1 }),
    { ok: true, value: { periodsPerWeek: 6, doublePeriodsPerWeek: 1, distribution: 'spread' } });
  assert.deepEqual(validateCurriculumRow({ periodsPerWeek: 4, distribution: 'allow_same_day' }),
    { ok: true, value: { periodsPerWeek: 4, doublePeriodsPerWeek: 0, distribution: 'allow_same_day' } });
  const tooManyDoubles = validateCurriculumRow({ periodsPerWeek: 6, doublePeriodsPerWeek: 4 });
  assert.equal(tooManyDoubles.ok, false);
  assert.equal(tooManyDoubles.code, 'rule');
  assert.equal(validateCurriculumRow({ periodsPerWeek: 6, doublePeriodsPerWeek: 3 }).ok, true);
  assert.equal(validateCurriculumRow({ periodsPerWeek: '5', doublePeriodsPerWeek: '1' }).value.periodsPerWeek, 5);
  for (const periodsPerWeek of [0, 61, 2.5, 'five', null, undefined]) {
    assert.equal(validateCurriculumRow({ periodsPerWeek }).code, 'invalid', `periods ${periodsPerWeek}`);
  }
  assert.equal(validateCurriculumRow({ periodsPerWeek: 5, doublePeriodsPerWeek: -1 }).code, 'invalid');
  assert.equal(validateCurriculumRow({ periodsPerWeek: 5, doublePeriodsPerWeek: 1.5 }).code, 'invalid');
  assert.equal(validateCurriculumRow({ periodsPerWeek: 5, distribution: 'random' }).code, 'invalid');
});

test('validateBook: a title, an optional publisher and an optional position', () => {
  assert.deepEqual(validateBook({ title: ' Oxford Reading 8 ' }), { ok: true, value: { title: 'Oxford Reading 8', publisher: null, sortOrder: null } });
  assert.deepEqual(validateBook({ title: 'Grammar Workbook 8', publisher: ' Oxford ', sortOrder: 2 }),
    { ok: true, value: { title: 'Grammar Workbook 8', publisher: 'Oxford', sortOrder: 2 } });
  assert.equal(validateBook({ title: 'A', publisher: '   ' }).value.publisher, null);
  assert.equal(validateBook({ title: '  ' }).code, 'invalid');
  assert.equal(validateBook({ title: 'A', sortOrder: -1 }).code, 'invalid');
  assert.equal(validateBook({ title: 'A', publisher: 'x'.repeat(121) }).code, 'invalid');
});

test('validateBellPeriods: times that touch are valid, one minute of overlap is not', () => {
  const touching = validateBellPeriods([
    { kind: 'lesson', name: 'Period 1', startsAt: '08:00', endsAt: '08:55' },
    { kind: 'lesson', name: 'Period 2', startsAt: '08:55', endsAt: '09:50' },
  ]);
  assert.equal(touching.ok, true);
  assert.deepEqual(touching.value.map((period) => [period.ordinal, period.name]), [[1, 'Period 1'], [2, 'Period 2']]);

  const overlapping = validateBellPeriods([
    { kind: 'lesson', name: 'Period 1', startsAt: '08:00', endsAt: '08:55' },
    { kind: 'lesson', name: 'Period 2', startsAt: '08:54', endsAt: '09:50' },
  ]);
  assert.equal(overlapping.ok, false);
  assert.equal(overlapping.code, 'overlap');
  assert.match(overlapping.message, /Period 1/);
  assert.match(overlapping.message, /Period 2/);
});

test('validateBellPeriods sorts periods sent out of order', () => {
  const reversed = validateBellPeriods([...defaultBellPeriods()].reverse());
  assert.equal(reversed.ok, true);
  assert.deepEqual(reversed.value, [
    { ordinal: 1, kind: 'lesson', name: 'Period 1', startsAt: '08:00', endsAt: '08:55' },
    { ordinal: 2, kind: 'lesson', name: 'Period 2', startsAt: '08:55', endsAt: '09:50' },
    { ordinal: 3, kind: 'lesson', name: 'Period 3', startsAt: '09:50', endsAt: '10:40' },
    { ordinal: 4, kind: 'lesson', name: 'Period 4', startsAt: '10:40', endsAt: '11:30' },
    { ordinal: 5, kind: 'break', name: 'Break', startsAt: '11:30', endsAt: '12:00' },
    { ordinal: 6, kind: 'lesson', name: 'Period 5', startsAt: '12:00', endsAt: '13:00' },
    { ordinal: 7, kind: 'lesson', name: 'Period 6', startsAt: '13:00', endsAt: '14:00' },
  ]);
});

test('validateBellPeriods: lengths, kinds, counts and times', () => {
  const lesson = (startsAt, endsAt, name = 'Period') => ({ kind: 'lesson', name, startsAt, endsAt });
  assert.equal(validateBellPeriods([lesson('08:00', '08:19')]).code, 'rule', 'a 19-minute lesson');
  assert.equal(validateBellPeriods([lesson('08:00', '08:20')]).ok, true, 'a 20-minute lesson');
  assert.equal(validateBellPeriods([lesson('08:00', '10:00')]).ok, true, 'a 120-minute lesson');
  assert.equal(validateBellPeriods([lesson('08:00', '10:01')]).code, 'rule', 'a 121-minute lesson');
  assert.equal(validateBellPeriods([lesson('08:00', '08:40'), { kind: 'break', name: 'Break', startsAt: '08:40', endsAt: '08:44' }]).code, 'rule', 'a 4-minute break');
  assert.equal(validateBellPeriods([lesson('08:00', '08:40'), { kind: 'break', name: 'Break', startsAt: '08:40', endsAt: '08:45' }]).ok, true, 'a 5-minute break');
  assert.equal(validateBellPeriods([{ kind: 'break', name: 'Break', startsAt: '08:40', endsAt: '09:00' }]).code, 'rule', 'no lesson at all');
  assert.equal(validateBellPeriods([lesson('09:00', '08:00')]).code, 'invalid', 'ends before it starts');
  assert.equal(validateBellPeriods([lesson('8:00', '08:40')]).code, 'invalid');
  assert.equal(validateBellPeriods([lesson('24:00', '24:40')]).code, 'invalid');
  assert.equal(validateBellPeriods([{ kind: 'assembly', name: 'Assembly', startsAt: '08:00', endsAt: '08:40' }]).code, 'invalid');
  assert.equal(validateBellPeriods([lesson('08:00', '08:40', '  ')]).code, 'invalid');
  assert.equal(validateBellPeriods([]).code, 'invalid');
  assert.equal(validateBellPeriods('periods').code, 'invalid');
  assert.equal(validateBellPeriods([null]).code, 'invalid');
  const seventeen = Array.from({ length: 17 }, (_item, index) => {
    const start = 6 * 60 + index * 30;
    const text = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
    return lesson(text(start), text(start + 30), `Period ${index + 1}`);
  });
  assert.equal(validateBellPeriods(seventeen).code, 'invalid', 'more than 16 periods');
  assert.equal(validateBellPeriods(seventeen.slice(0, 16)).ok, true);
});

test('weeklyLessonSlots: the default template on Monday to Friday gives 30', () => {
  assert.equal(defaultBellPeriods().length, 7);
  assert.equal(weeklyLessonSlots(regularWeek, [regular]), 30);
  assert.equal(weeklyLessonSlots([...regularWeek, { weekday: 6, templateId: null }, { weekday: 7, templateId: null }], [regular]), 30);
  const friday = { id: 'friday', name: 'Friday', periods: defaultBellPeriods().slice(0, 4) };
  const shortFriday = regularWeek.map((day) => (day.weekday === 5 ? { weekday: 5, templateId: 'friday' } : day));
  assert.equal(weeklyLessonSlots(shortFriday, [regular, friday]), 28);
  assert.equal(weeklyLessonSlots(regularWeek.slice(0, 4), [regular]), 24);
  assert.equal(weeklyLessonSlots([], [regular]), 0);
  assert.equal(weeklyLessonSlots([{ weekday: 1, templateId: 'missing' }], [regular]), 0);
});

test('validateWeekDays returns seven days and refuses repeats', () => {
  const result = validateWeekDays([{ weekday: 1, templateId: 'a' }, { weekday: 5, templateId: null }]);
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, [
    { weekday: 1, templateId: 'a' }, { weekday: 2, templateId: null }, { weekday: 3, templateId: null }, { weekday: 4, templateId: null },
    { weekday: 5, templateId: null }, { weekday: 6, templateId: null }, { weekday: 7, templateId: null },
  ]);
  assert.equal(validateWeekDays([{ weekday: 1, templateId: 'a' }, { weekday: 1, templateId: 'b' }]).code, 'invalid');
  assert.equal(validateWeekDays([{ weekday: 8, templateId: 'a' }]).code, 'invalid');
  assert.equal(validateWeekDays([{ weekday: 0, templateId: 'a' }]).code, 'invalid');
  assert.equal(validateWeekDays([{ weekday: 1, templateId: 7 }]).code, 'invalid');
  assert.equal(validateWeekDays('monday').code, 'invalid');
});

test('six subjects of five periods fill a 30-period week; one more period is over-allocated', () => {
  const slots = weeklyLessonSlots(regularWeek, [regular]);
  assert.equal(allocationByGrade(sixRows).get('g6'), 30);
  assert.deepEqual(overAllocatedGrades(sixRows, [grade6, grade8], slots), []);
  const summary = summarize({ grades: [grade8, grade6], sections: [], curriculum: sixRows, assignments: [], slots });
  assert.equal(summary.weeklyLessonSlots, 30);
  assert.deepEqual(summary.grades, [
    { gradeId: 'g6', sectionCount: 0, subjectCount: 6, allocatedPeriods: 30, status: 'complete', requiredAssignments: 0, assignedCount: 0 },
    { gradeId: 'g8', sectionCount: 0, subjectCount: 0, allocatedPeriods: 0, status: 'empty', requiredAssignments: 0, assignedCount: 0 },
  ]);

  const oneMore = sixRows.map((row, index) => (index === 0 ? { ...row, periodsPerWeek: 6 } : row));
  const over = overAllocatedGrades(oneMore, [grade6, grade8], slots);
  assert.deepEqual(over, [{ gradeId: 'g6', gradeName: 'Grade 6', allocated: 31 }]);
  assert.equal(overAllocationMessage(over, slots), 'Grade 6 would need 31 periods; the week has 30.');
  assert.equal(overAllocationMessage([{ gradeId: 'g7', gradeName: 'Grade 7', allocated: 32 }], 30), 'Grade 7 would need 32 periods; the week has 30.');
  const both = [{ gradeName: 'Grade 6', allocated: 30 }, { gradeName: 'Grade 8', allocated: 30 }];
  assert.equal(weekTooShortMessage(both, 25, '2026-27'),
    'The week in 2026-27 would have 25 lesson periods, but Grade 6 needs 30 and Grade 8 needs 30. Reduce the periods of those grades first.');
  assert.equal(sectionList([{ gradeName: 'Grade 8', sectionName: 'A' }, { gradeName: 'Grade 8', sectionName: 'B' }, { gradeName: 'Grade 8', sectionName: 'A' }]), 'Grade 8 A, Grade 8 B');
});

test('summarize: incomplete allocation, sections and assignments', () => {
  const rows = sixRows.slice(0, 5);
  const sections = [{ id: 'a', yearId: 'y1', gradeId: 'g6', name: 'A' }, { id: 'b', yearId: 'y1', gradeId: 'g6', name: 'B' }];
  const assignments = [
    { id: 'x1', sectionId: 'a', curriculumId: 'c0', teacherId: 't1' },
    { id: 'x2', sectionId: 'b', curriculumId: 'c0', teacherId: 't1' },
    { id: 'x3', sectionId: 'a', curriculumId: 'c1', teacherId: 't2' },
  ];
  const summary = summarize({ grades: [grade6], sections, curriculum: rows, assignments, slots: 30 });
  assert.deepEqual(summary.grades, [
    { gradeId: 'g6', sectionCount: 2, subjectCount: 5, allocatedPeriods: 25, status: 'incomplete', requiredAssignments: 10, assignedCount: 3 },
  ]);
  // A teacher who has been archived no longer counts as assigned.
  const withTeachers = summarize({ grades: [grade6], sections, curriculum: rows, assignments, slots: 30, teachers: [{ id: 't1', name: 'Ms Khan' }] });
  assert.equal(withTeachers.grades[0].assignedCount, 2);
});

test('isEligible: a 6 to 8 range covers levels 6 and 8, not 5 or 9', () => {
  const rows = [{ subjectId: 'science', minLevel: 6, maxLevel: 8 }, { subjectId: 'maths', minLevel: 1, maxLevel: 5 }];
  assert.equal(isEligible(rows, 'science', 6), true);
  assert.equal(isEligible(rows, 'science', 7), true);
  assert.equal(isEligible(rows, 'science', 8), true);
  assert.equal(isEligible(rows, 'science', 5), false);
  assert.equal(isEligible(rows, 'science', 9), false);
  assert.equal(isEligible(rows, 'maths', 6), false);
  assert.equal(isEligible(rows, 'art', 6), false);
  assert.equal(isEligible([], 'science', 6), false);
  assert.equal(isEligible(undefined, 'science', 6), false);
});

test('validateEligibilityItems: whole levels, low to high, one row per subject', () => {
  assert.deepEqual(validateEligibilityItems([{ subjectId: 's1', minLevel: 6, maxLevel: 8 }]),
    { ok: true, value: [{ subjectId: 's1', minLevel: 6, maxLevel: 8 }] });
  assert.deepEqual(validateEligibilityItems([]), { ok: true, value: [] });
  assert.equal(validateEligibilityItems([{ subjectId: 's1', minLevel: 8, maxLevel: 6 }]).code, 'invalid');
  assert.equal(validateEligibilityItems([{ subjectId: 's1', minLevel: 6, maxLevel: 21 }]).code, 'invalid');
  assert.equal(validateEligibilityItems([{ subjectId: 's1', minLevel: 'six', maxLevel: 8 }]).code, 'invalid');
  assert.equal(validateEligibilityItems([{ subjectId: 's1', minLevel: 6, maxLevel: 8 }, { subjectId: 's1', minLevel: 1, maxLevel: 2 }]).code, 'invalid');
  assert.equal(validateEligibilityItems([{ minLevel: 6, maxLevel: 8 }]).code, 'invalid');
  assert.equal(validateEligibilityItems({}).code, 'invalid');
});

test('brokenAssignments lists the assignments whose teacher is no longer eligible (INV-SCHOOL-003)', () => {
  const sections = [{ id: 'a', yearId: 'y1', gradeId: 'g6', name: 'A' }, { id: 'h', yearId: 'y1', gradeId: 'g8', name: 'A' }];
  const curriculum = [
    { id: 'c6', yearId: 'y1', gradeId: 'g6', subjectId: 'science', periodsPerWeek: 5 },
    { id: 'c8', yearId: 'y1', gradeId: 'g8', subjectId: 'science', periodsPerWeek: 4 },
  ];
  const assignments = [
    { id: 'x1', sectionId: 'a', curriculumId: 'c6', teacherId: 't1' },
    { id: 'x2', sectionId: 'h', curriculumId: 'c8', teacherId: 't1' },
  ];
  const eligible = new Map([['t1', [{ subjectId: 'science', minLevel: 6, maxLevel: 8 }]]]);
  assert.deepEqual(brokenAssignments({ assignments, sections, grades: [grade6, grade8], curriculum, eligibilityByTeacher: eligible }), []);

  const narrowed = new Map([['t1', [{ subjectId: 'science', minLevel: 6, maxLevel: 7 }]]]);
  assert.deepEqual(brokenAssignments({ assignments, sections, grades: [grade6, grade8], curriculum, eligibilityByTeacher: narrowed }), [
    { id: 'x2', sectionId: 'h', curriculumId: 'c8', teacherId: 't1', sectionName: 'A', gradeName: 'Grade 8', subjectId: 'science' },
  ]);

  // Moving Grade 8 to level 9 takes it out of the 6 to 8 range.
  const moved = brokenAssignments({ assignments, sections, grades: [grade6, { ...grade8, level: 9 }], curriculum, eligibilityByTeacher: eligible });
  assert.deepEqual(moved.map((item) => item.id), ['x2']);
  assert.equal(brokenAssignments({ assignments, sections, grades: [grade6, grade8], curriculum, eligibilityByTeacher: new Map() }).length, 2);
});

test('buildRequirements: one item per section and curriculum row; books never add one (INV-SCHOOL-001)', () => {
  const sections = [{ id: 'b', yearId: 'y1', gradeId: 'g6', name: 'B' }, { id: 'a', yearId: 'y1', gradeId: 'g6', name: 'A' }];
  const assignments = [
    { id: 'x1', sectionId: 'a', curriculumId: 'c3', teacherId: 't1' },
    { id: 'x2', sectionId: 'b', curriculumId: 'c3', teacherId: 'gone' },
  ];
  const teachers = [{ id: 't1', name: 'Ms Khan' }];
  const input = { sections, grades: [grade6, grade8], subjects, curriculum: sixRows, assignments, teachers };
  const requirements = buildRequirements(input);
  assert.equal(requirements.length, sections.length * sixRows.length);
  assert.deepEqual(requirements.slice(0, 6).map((item) => `${item.sectionName} ${item.subjectName}`),
    ['A English', 'A Islamiyat', 'A Maths', 'A Science', 'A Social Studies', 'A Urdu']);
  assert.deepEqual(requirements.find((item) => item.sectionId === 'a' && item.subjectName === 'Science'), {
    sectionId: 'a', sectionName: 'A', gradeId: 'g6', gradeName: 'Grade 6', gradeLevel: 6, curriculumId: 'c3', subjectId: 's3',
    subjectName: 'Science', subjectCode: 'SCI', periodsPerWeek: 5, doublePeriodsPerWeek: 0, distribution: 'spread',
    teacherId: 't1', teacherName: 'Ms Khan',
  });
  const unassigned = requirements.find((item) => item.sectionId === 'a' && item.subjectName === 'English');
  assert.equal(unassigned.teacherId, null);
  assert.equal(unassigned.teacherName, null);
  // The teacher of section B has been archived: the requirement stays, without a teacher.
  const archived = requirements.find((item) => item.sectionId === 'b' && item.subjectName === 'Science');
  assert.equal(archived.teacherId, null);
  assert.equal(archived.teacherName, null);

  const withBooks = sixRows.map((row, index) => (index === 3
    ? { ...row, books: [{ id: 'b1', title: 'General Science 6' }, { id: 'b2', title: 'Science Workbook 6' }] } : row));
  assert.equal(buildRequirements({ ...input, curriculum: withBooks }).length, requirements.length);
});

test('buildRequirements sorts by grade level, then section, then subject', () => {
  const sections = [{ id: 'h', yearId: 'y1', gradeId: 'g8', name: 'A' }, { id: 'a', yearId: 'y1', gradeId: 'g6', name: 'A' }];
  const curriculum = [
    { id: 'r8', yearId: 'y1', gradeId: 'g8', subjectId: 's0', periodsPerWeek: 4, doublePeriodsPerWeek: 1, distribution: 'allow_same_day' },
    { id: 'r6', yearId: 'y1', gradeId: 'g6', subjectId: 's0', periodsPerWeek: 5, doublePeriodsPerWeek: 0, distribution: 'spread' },
  ];
  const requirements = buildRequirements({ sections, grades: [grade8, grade6], subjects, curriculum, assignments: [], teachers: [] });
  assert.deepEqual(requirements.map((item) => [item.gradeName, item.periodsPerWeek, item.doublePeriodsPerWeek, item.distribution]),
    [['Grade 6', 5, 0, 'spread'], ['Grade 8', 4, 1, 'allow_same_day']]);
});
