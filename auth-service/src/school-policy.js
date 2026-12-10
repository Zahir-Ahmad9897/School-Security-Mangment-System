// School setup rules (FR-SCHOOL-001 to FR-SCHOOL-010). Pure functions only:
// no database, no request. The router loads the rows a rule needs inside its
// transaction and asks these functions for the verdict.
//
// A validator returns { ok: true, value } or { ok: false, code, message,
// details? }. STATUS_BY_CODE gives the HTTP status of each code.

export const STATUS_BY_CODE = Object.freeze({
  invalid: 400,
  forbidden: 403,
  not_found: 404,
  duplicate: 409,
  in_use: 409,
  year_closed: 409,
  overlap: 422,
  over_allocated: 422,
  not_eligible: 422,
  mismatch: 422,
  rule: 422,
});

export const YEAR_STATUSES = Object.freeze(['draft', 'active', 'closed']);
export const DISTRIBUTIONS = Object.freeze(['spread', 'allow_same_day']);
export const PERIOD_KINDS = Object.freeze(['lesson', 'break']);
export const MIN_LEVEL = -5;
export const MAX_LEVEL = 20;
export const MAX_BELL_PERIODS = 16;

const SUBJECT_CODE = /^[A-Za-z0-9-]{1,12}$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

const pass = (value) => ({ ok: true, value });
const fail = (code, message, details) => ({ ok: false, code, message, ...(details ? { details } : {}) });
const sameText = (left, right) => String(left).toLowerCase() === String(right).toLowerCase();
const byText = (left, right) => String(left).localeCompare(String(right), 'en', { numeric: true, sensitivity: 'base' });
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Trimmed text with single spaces, or null when it is empty, too long or not text. */
export function cleanName(text, maxLength = 80) {
  if (typeof text !== 'string') return null;
  const cleaned = text.replace(/\s+/g, ' ').trim();
  return cleaned.length >= 1 && cleaned.length <= maxLength ? cleaned : null;
}

/** A whole number, also when a form sent it as text ("7"); otherwise null. */
export function wholeNumber(value) {
  if (typeof value === 'number') return Number.isInteger(value) ? value : null;
  if (typeof value === 'string' && /^-?\d{1,6}$/.test(value.trim())) return Number(value.trim());
  return null;
}

/** "YYYY-MM-DD" naming a real calendar day, or null. */
export function cleanDate(text) {
  if (typeof text !== 'string') return null;
  const match = DATE.exec(text.trim());
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (year < 2000 || year > 2100) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return `${match[1]}-${match[2]}-${match[3]}`;
}

/** Minutes after midnight of an "HH:MM" time, or null. */
export function minutesOfDay(text) {
  if (typeof text !== 'string') return null;
  const match = TIME.exec(text.trim());
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

// ISO dates compare correctly as text. Both ends are part of the range.
const datesOverlap = (left, right) => left.startsOn <= right.endsOn && right.startsOn <= left.endsOn;

function dateRange(input, thing) {
  const startsOn = cleanDate(input.startsOn);
  const endsOn = cleanDate(input.endsOn);
  if (!startsOn || !endsOn) return fail('invalid', `Enter the first and last day of the ${thing} as dates (YYYY-MM-DD).`);
  if (endsOn <= startsOn) return fail('invalid', `The ${thing} must end after it starts.`);
  return pass({ startsOn, endsOn });
}

/**
 * input: { name, startsOn, endsOn }. otherYears: the school's other years.
 * terms: the terms this year already has, which must stay inside its dates.
 */
export function validateYear(input, otherYears = [], terms = []) {
  if (!isRecord(input)) return fail('invalid', 'Send the name and dates of the school year.');
  const name = cleanName(input.name);
  if (!name) return fail('invalid', 'Give the school year a name of 1 to 80 characters.');
  const range = dateRange(input, 'school year');
  if (!range.ok) return range;
  const { startsOn, endsOn } = range.value;
  const twin = otherYears.find((year) => sameText(year.name, name));
  if (twin) return fail('duplicate', `A school year named "${twin.name}" already exists. Choose another name.`, { yearId: twin.id });
  const clash = otherYears.find((year) => datesOverlap(year, { startsOn, endsOn }));
  if (clash) {
    return fail('overlap', `These dates overlap the school year ${clash.name} (${clash.startsOn} to ${clash.endsOn}). Change the dates so the years do not share a day.`,
      { yearId: clash.id, name: clash.name });
  }
  const outside = terms.filter((term) => term.startsOn < startsOn || term.endsOn > endsOn);
  if (outside.length) {
    return fail('rule', `${outside.map((term) => `${term.name} (${term.startsOn} to ${term.endsOn})`).join(', ')} would fall outside the school year. Change the term dates first.`,
      { terms: outside.map((term) => ({ termId: term.id, name: term.name })) });
  }
  return pass({ name, startsOn, endsOn });
}

/** Allowed moves: draft to active, active to closed. A closed year stays closed. */
export function validateYearStatusChange(current, next, otherYears = []) {
  if (!YEAR_STATUSES.includes(next)) return fail('invalid', 'Status must be draft, active or closed.');
  if (current === next) return pass(next);
  if (current === 'draft' && next === 'active') {
    const active = otherYears.find((year) => year.status === 'active');
    if (active) {
      return fail('rule', `${active.name} is the active school year. Close it before making another year active.`, { yearId: active.id, name: active.name });
    }
    return pass(next);
  }
  if (current === 'active' && next === 'closed') return pass(next);
  if (current === 'closed') return fail('rule', 'A closed school year cannot be reopened.');
  if (current === 'draft') return fail('rule', 'A draft school year must be made active before it can be closed.');
  return fail('rule', 'An active school year cannot go back to draft. It can only be closed.');
}

/** input: { name, startsOn, endsOn }; year: the term's school year; otherTerms: its other terms. */
export function validateTerm(input, year, otherTerms = []) {
  if (!isRecord(input)) return fail('invalid', 'Send the name and dates of the term.');
  const name = cleanName(input.name);
  if (!name) return fail('invalid', 'Give the term a name of 1 to 80 characters.');
  const range = dateRange(input, 'term');
  if (!range.ok) return range;
  const { startsOn, endsOn } = range.value;
  if (startsOn < year.startsOn || endsOn > year.endsOn) {
    return fail('rule', `The term must lie inside the school year ${year.name} (${year.startsOn} to ${year.endsOn}).`);
  }
  const twin = otherTerms.find((term) => sameText(term.name, name));
  if (twin) return fail('duplicate', `This school year already has a term named "${twin.name}". Choose another name.`, { termId: twin.id });
  const clash = otherTerms.find((term) => datesOverlap(term, { startsOn, endsOn }));
  if (clash) {
    return fail('overlap', `These dates overlap ${clash.name} (${clash.startsOn} to ${clash.endsOn}). Change the dates so the terms do not share a day.`,
      { termId: clash.id, name: clash.name });
  }
  return pass({ name, startsOn, endsOn });
}

/** input: { name, level }; level is a whole number from -5 to 20 used for ordering and ranges. */
export function validateGrade(input, otherGrades = []) {
  if (!isRecord(input)) return fail('invalid', 'Send the name and level of the grade.');
  const name = cleanName(input.name);
  if (!name) return fail('invalid', 'Give the grade a name of 1 to 80 characters.');
  const level = wholeNumber(input.level);
  if (level === null || level < MIN_LEVEL || level > MAX_LEVEL) {
    return fail('invalid', `The level must be a whole number from ${MIN_LEVEL} to ${MAX_LEVEL}.`);
  }
  const twin = otherGrades.find((grade) => sameText(grade.name, name));
  if (twin) return fail('duplicate', `A grade named "${twin.name}" already exists. Choose another name.`, { gradeId: twin.id });
  const sameLevel = otherGrades.find((grade) => grade.level === level);
  if (sameLevel) return fail('duplicate', `${sameLevel.name} already uses level ${level}. Choose another level.`, { gradeId: sameLevel.id });
  return pass({ name, level });
}

/** input: { name }; otherSections: the other sections of the same grade and year. */
export function validateSection(input, otherSections = []) {
  if (!isRecord(input)) return fail('invalid', 'Send the name of the section.');
  const name = cleanName(input.name);
  if (!name) return fail('invalid', 'Give the section a name of 1 to 80 characters.');
  const twin = otherSections.find((section) => sameText(section.name, name));
  if (twin) return fail('duplicate', `This grade already has a section named "${twin.name}". Choose another name.`, { sectionId: twin.id });
  return pass({ name });
}

/** input: { name, code }; code is 1 to 12 letters, digits or hyphens. */
export function validateSubject(input, otherSubjects = []) {
  if (!isRecord(input)) return fail('invalid', 'Send the name and code of the subject.');
  const name = cleanName(input.name);
  if (!name) return fail('invalid', 'Give the subject a name of 1 to 80 characters.');
  const code = typeof input.code === 'string' ? input.code.trim() : '';
  if (!SUBJECT_CODE.test(code)) return fail('invalid', 'The subject code must be 1 to 12 letters, digits or hyphens, for example SCI.');
  const twin = otherSubjects.find((subject) => sameText(subject.name, name));
  if (twin) return fail('duplicate', `A subject named "${twin.name}" already exists. Choose another name.`, { subjectId: twin.id });
  const sameCode = otherSubjects.find((subject) => sameText(subject.code, code));
  if (sameCode) return fail('duplicate', `${sameCode.name} already uses the code ${sameCode.code}. Choose another code.`, { subjectId: sameCode.id });
  return pass({ name, code });
}

/** input: { name, staffNumber }; otherTeachers: every other staff number in the school. */
export function validateTeacher(input, otherTeachers = []) {
  if (!isRecord(input)) return fail('invalid', 'Send the name and staff number of the teacher.');
  const name = cleanName(input.name);
  if (!name) return fail('invalid', 'Give the teacher a name of 1 to 80 characters.');
  const staffNumber = typeof input.staffNumber === 'number' ? String(input.staffNumber)
    : typeof input.staffNumber === 'string' ? input.staffNumber.trim() : '';
  if (staffNumber.length < 1 || staffNumber.length > 30) return fail('invalid', 'The staff number must be 1 to 30 characters.');
  const twin = otherTeachers.find((teacher) => teacher.staffNumber && sameText(teacher.staffNumber, staffNumber));
  if (twin) return fail('duplicate', `The staff number ${twin.staffNumber} is already in use in this school. Choose another one.`);
  return pass({ name, staffNumber });
}

/** input: { periodsPerWeek, doublePeriodsPerWeek?, distribution? }. A double uses two of the weekly periods. */
export function validateCurriculumRow(input) {
  if (!isRecord(input)) return fail('invalid', 'Send the periods per week of the subject.');
  const periodsPerWeek = wholeNumber(input.periodsPerWeek);
  if (periodsPerWeek === null || periodsPerWeek < 1 || periodsPerWeek > 60) {
    return fail('invalid', 'Periods per week must be a whole number from 1 to 60.');
  }
  const doublePeriodsPerWeek = input.doublePeriodsPerWeek === undefined || input.doublePeriodsPerWeek === null
    ? 0 : wholeNumber(input.doublePeriodsPerWeek);
  if (doublePeriodsPerWeek === null || doublePeriodsPerWeek < 0) return fail('invalid', 'Double periods per week must be a whole number, 0 or more.');
  const distribution = input.distribution === undefined || input.distribution === null ? 'spread' : input.distribution;
  if (!DISTRIBUTIONS.includes(distribution)) return fail('invalid', 'Distribution must be spread or allow_same_day.');
  if (2 * doublePeriodsPerWeek > periodsPerWeek) {
    const most = Math.floor(periodsPerWeek / 2);
    return fail('rule', `${doublePeriodsPerWeek} double periods need ${2 * doublePeriodsPerWeek} periods, but the subject has ${periodsPerWeek} a week. Use at most ${most} double ${most === 1 ? 'period' : 'periods'}.`);
  }
  return pass({ periodsPerWeek, doublePeriodsPerWeek, distribution });
}

/** input: { title, publisher?, sortOrder? }. A book never changes the periods of its subject. */
export function validateBook(input) {
  if (!isRecord(input)) return fail('invalid', 'Send the title of the book.');
  const title = cleanName(input.title, 200);
  if (!title) return fail('invalid', 'Give the book a title of 1 to 200 characters.');
  let publisher = null;
  if (typeof input.publisher === 'string' && input.publisher.trim()) {
    publisher = cleanName(input.publisher, 120);
    if (!publisher) return fail('invalid', 'The publisher must be at most 120 characters.');
  } else if (input.publisher !== undefined && input.publisher !== null && typeof input.publisher !== 'string') {
    return fail('invalid', 'The publisher must be text.');
  }
  let sortOrder = null;
  if (input.sortOrder !== undefined && input.sortOrder !== null) {
    sortOrder = wholeNumber(input.sortOrder);
    if (sortOrder === null || sortOrder < 0 || sortOrder > 9999) return fail('invalid', 'The position must be a whole number from 0 to 9999.');
  }
  return pass({ title, publisher, sortOrder });
}

/**
 * periods: [{ kind, name, startsAt, endsAt }]. The value is the list sorted
 * by start time with ordinal 1..n. A period may start the minute the one
 * before it ends. Lessons last 20 to 120 minutes, breaks 5 to 120.
 */
export function validateBellPeriods(periods) {
  if (!Array.isArray(periods) || periods.length < 1) return fail('invalid', 'Send at least one period.');
  if (periods.length > MAX_BELL_PERIODS) return fail('invalid', `A day can have at most ${MAX_BELL_PERIODS} periods.`);
  const cleaned = [];
  for (const [index, period] of periods.entries()) {
    const label = `Period ${index + 1} in the list`;
    if (!isRecord(period)) return fail('invalid', `${label} is not valid.`);
    if (!PERIOD_KINDS.includes(period.kind)) return fail('invalid', `${label}: kind must be lesson or break.`);
    const name = cleanName(period.name);
    if (!name) return fail('invalid', `${label} needs a name of 1 to 80 characters.`);
    const start = minutesOfDay(period.startsAt);
    const end = minutesOfDay(period.endsAt);
    if (start === null || end === null) return fail('invalid', `${name}: enter the start and end as times (HH:MM).`);
    if (end <= start) return fail('invalid', `${name} must end after it starts.`);
    const length = end - start;
    const shortest = period.kind === 'lesson' ? 20 : 5;
    if (length < shortest || length > 120) {
      return fail('rule', `${name} lasts ${length} minutes. A ${period.kind} must last ${shortest} to 120 minutes.`);
    }
    cleaned.push({ kind: period.kind, name, startsAt: period.startsAt.trim(), endsAt: period.endsAt.trim(), start, end });
  }
  cleaned.sort((left, right) => left.start - right.start || left.end - right.end);
  for (let index = 1; index < cleaned.length; index += 1) {
    const before = cleaned[index - 1];
    const after = cleaned[index];
    if (after.start < before.end) {
      return fail('overlap', `${before.name} (${before.startsAt} to ${before.endsAt}) and ${after.name} (${after.startsAt} to ${after.endsAt}) overlap. Change the times so one ends before the other starts.`);
    }
  }
  if (!cleaned.some((period) => period.kind === 'lesson')) return fail('rule', 'A day needs at least one lesson period.');
  return pass(cleaned.map((period, index) => ({
    ordinal: index + 1, kind: period.kind, name: period.name, startsAt: period.startsAt, endsAt: period.endsAt,
  })));
}

/** days: [{ weekday, templateId }]. The value always has seven items; a day that is not listed has no school. */
export function validateWeekDays(days) {
  if (!Array.isArray(days) || days.length > 7) return fail('invalid', 'Send the days of the week as a list of at most seven items.');
  const chosen = new Map();
  for (const day of days) {
    const weekday = isRecord(day) ? wholeNumber(day.weekday) : null;
    if (weekday === null || weekday < 1 || weekday > 7) return fail('invalid', 'A weekday must be a number from 1 (Monday) to 7 (Sunday).');
    if (chosen.has(weekday)) return fail('invalid', 'Each weekday may be listed only once.');
    const templateId = day.templateId === undefined || day.templateId === null || day.templateId === '' ? null : day.templateId;
    if (templateId !== null && typeof templateId !== 'string') return fail('invalid', 'Choose a bell template for the day, or none.');
    chosen.set(weekday, templateId);
  }
  return pass([1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, templateId: chosen.get(weekday) ?? null })));
}

/** The number of lesson periods in a week: the lessons of each school day's template, added up. */
export function weeklyLessonSlots(weekDays = [], bellTemplates = []) {
  const lessons = new Map(bellTemplates.map((template) => [
    template.id, (template.periods || []).filter((period) => period.kind === 'lesson').length,
  ]));
  return weekDays.reduce((total, day) => total + (day.templateId ? lessons.get(day.templateId) || 0 : 0), 0);
}

/** curriculum: the rows of one school year. Returns Map<gradeId, periods allocated>. */
export function allocationByGrade(curriculum = []) {
  const allocated = new Map();
  for (const row of curriculum) allocated.set(row.gradeId, (allocated.get(row.gradeId) || 0) + row.periodsPerWeek);
  return allocated;
}

/** The grades whose subjects need more periods than the week has, lowest level first. */
export function overAllocatedGrades(curriculum = [], grades = [], slots = 0) {
  const allocated = allocationByGrade(curriculum);
  return [...grades].sort((left, right) => left.level - right.level)
    .filter((grade) => (allocated.get(grade.id) || 0) > slots)
    .map((grade) => ({ gradeId: grade.id, gradeName: grade.name, allocated: allocated.get(grade.id) }));
}

const joinList = (items) => (items.length <= 1 ? items.join('')
  : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

/** "Grade 7 would need 32 periods; the week has 30." */
export function overAllocationMessage(overAllocated, slots) {
  return `${joinList(overAllocated.map((grade) => `${grade.gradeName} would need ${grade.allocated} periods`))}; the week has ${slots}.`;
}

/** For a change to the bell schedule or the school week that would leave grades with too few periods. */
export function weekTooShortMessage(overAllocated, slots, yearName) {
  const where = yearName ? ` in ${yearName}` : '';
  return `The week${where} would have ${slots} lesson periods, but ${joinList(overAllocated.map((grade) => `${grade.gradeName} needs ${grade.allocated}`))}. Reduce the periods of those grades first.`;
}

/** eligibilityRows: one teacher's rows [{ subjectId, minLevel, maxLevel }]. */
export function isEligible(eligibilityRows, subjectId, level) {
  return (eligibilityRows || []).some((row) => row.subjectId === subjectId && row.minLevel <= level && level <= row.maxLevel);
}

/** items: [{ subjectId, minLevel, maxLevel }], one per subject. */
export function validateEligibilityItems(items) {
  if (!Array.isArray(items) || items.length > 200) return fail('invalid', 'Send the subjects and grade ranges as a list.');
  const seen = new Set();
  const cleaned = [];
  for (const item of items) {
    if (!isRecord(item) || typeof item.subjectId !== 'string' || !item.subjectId) return fail('invalid', 'Each item needs a subject.');
    if (seen.has(item.subjectId)) return fail('invalid', 'List each subject only once, with one grade range.');
    seen.add(item.subjectId);
    const minLevel = wholeNumber(item.minLevel);
    const maxLevel = wholeNumber(item.maxLevel);
    if (minLevel === null || maxLevel === null || minLevel < MIN_LEVEL || maxLevel > MAX_LEVEL) {
      return fail('invalid', `Grade levels must be whole numbers from ${MIN_LEVEL} to ${MAX_LEVEL}.`);
    }
    if (minLevel > maxLevel) return fail('invalid', 'A grade range must run from the lower level to the higher level.');
    cleaned.push({ subjectId: item.subjectId, minLevel, maxLevel });
  }
  return pass(cleaned);
}

const eligibilityOf = (eligibilityByTeacher, teacherId) => (eligibilityByTeacher instanceof Map
  ? eligibilityByTeacher.get(teacherId) : eligibilityByTeacher?.[teacherId]) || [];

/**
 * The assignments whose teacher is not eligible for the subject at the level
 * of the section's grade (INV-SCHOOL-003), each with sectionName, gradeName
 * and subjectId. eligibilityByTeacher: Map<teacherId, rows> or a plain object.
 */
export function brokenAssignments({ assignments = [], sections = [], grades = [], curriculum = [], eligibilityByTeacher = new Map() }) {
  const sectionById = new Map(sections.map((section) => [section.id, section]));
  const gradeById = new Map(grades.map((grade) => [grade.id, grade]));
  const rowById = new Map(curriculum.map((row) => [row.id, row]));
  const broken = [];
  for (const assignment of assignments) {
    const section = sectionById.get(assignment.sectionId);
    const row = rowById.get(assignment.curriculumId);
    const grade = section && gradeById.get(section.gradeId);
    if (!section || !row || !grade) continue;
    if (!isEligible(eligibilityOf(eligibilityByTeacher, assignment.teacherId), row.subjectId, grade.level)) {
      broken.push({ ...assignment, sectionName: section.name, gradeName: grade.name, subjectId: row.subjectId });
    }
  }
  return broken;
}

/** "Grade 8 A, Grade 8 B" for messages about the sections an edit would affect. */
export function sectionList(items) {
  return [...new Set(items.map((item) => `${item.gradeName} ${item.sectionName}`))].join(', ');
}

/**
 * Per grade of one school year: sections, subjects, periods allocated against
 * the week, and how many teachers are assigned. When teachers is given, an
 * assignment to a teacher who is not in it (archived) does not count.
 */
export function summarize({ grades = [], sections = [], curriculum = [], assignments = [], slots = 0, teachers = null }) {
  const allocated = allocationByGrade(curriculum);
  const active = teachers ? new Set(teachers.map((teacher) => teacher.id)) : null;
  return {
    weeklyLessonSlots: slots,
    grades: [...grades].sort((left, right) => left.level - right.level).map((grade) => {
      const sectionIds = new Set(sections.filter((section) => section.gradeId === grade.id).map((section) => section.id));
      const rowIds = new Set(curriculum.filter((row) => row.gradeId === grade.id).map((row) => row.id));
      const allocatedPeriods = allocated.get(grade.id) || 0;
      const assignedCount = assignments.filter((assignment) => sectionIds.has(assignment.sectionId)
        && rowIds.has(assignment.curriculumId) && (!active || active.has(assignment.teacherId))).length;
      return {
        gradeId: grade.id,
        sectionCount: sectionIds.size,
        subjectCount: rowIds.size,
        allocatedPeriods,
        status: rowIds.size === 0 ? 'empty' : allocatedPeriods === slots ? 'complete' : 'incomplete',
        requiredAssignments: sectionIds.size * rowIds.size,
        assignedCount,
      };
    }),
  };
}

/**
 * The timetable requirements of one school year: one item per section and
 * curriculum row of its grade (INV-SCHOOL-001). Books play no part. The
 * teacher fields are null when nobody is assigned or the teacher is not in
 * teachers (archived). Sorted by grade level, section name, subject name.
 */
export function buildRequirements({ sections = [], grades = [], subjects = [], curriculum = [], assignments = [], teachers = [] }) {
  const gradeById = new Map(grades.map((grade) => [grade.id, grade]));
  const subjectById = new Map(subjects.map((subject) => [subject.id, subject]));
  const teacherById = new Map(teachers.map((teacher) => [teacher.id, teacher]));
  const teacherOf = new Map(assignments.map((assignment) => [`${assignment.sectionId}|${assignment.curriculumId}`, assignment.teacherId]));
  const requirements = [];
  for (const section of sections) {
    const grade = gradeById.get(section.gradeId);
    if (!grade) continue;
    for (const row of curriculum) {
      if (row.gradeId !== section.gradeId || row.yearId !== section.yearId) continue;
      const subject = subjectById.get(row.subjectId);
      if (!subject) continue;
      const teacher = teacherById.get(teacherOf.get(`${section.id}|${row.id}`)) || null;
      requirements.push({
        sectionId: section.id,
        sectionName: section.name,
        gradeId: grade.id,
        gradeName: grade.name,
        gradeLevel: grade.level,
        curriculumId: row.id,
        subjectId: subject.id,
        subjectName: subject.name,
        subjectCode: subject.code,
        periodsPerWeek: row.periodsPerWeek,
        doublePeriodsPerWeek: row.doublePeriodsPerWeek,
        distribution: row.distribution,
        teacherId: teacher ? teacher.id : null,
        teacherName: teacher ? teacher.name : null,
      });
    }
  }
  return requirements.sort((left, right) => left.gradeLevel - right.gradeLevel
    || byText(left.sectionName, right.sectionName) || byText(left.subjectName, right.subjectName));
}

/** The "Regular day" template a school starts with: six lessons and one break, 08:00 to 14:00. */
export function defaultBellPeriods() {
  return [
    { kind: 'lesson', name: 'Period 1', startsAt: '08:00', endsAt: '08:55' },
    { kind: 'lesson', name: 'Period 2', startsAt: '08:55', endsAt: '09:50' },
    { kind: 'lesson', name: 'Period 3', startsAt: '09:50', endsAt: '10:40' },
    { kind: 'lesson', name: 'Period 4', startsAt: '10:40', endsAt: '11:30' },
    { kind: 'break', name: 'Break', startsAt: '11:30', endsAt: '12:00' },
    { kind: 'lesson', name: 'Period 5', startsAt: '12:00', endsAt: '13:00' },
    { kind: 'lesson', name: 'Period 6', startsAt: '13:00', endsAt: '14:00' },
  ];
}
