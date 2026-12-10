import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import {
  eligibilityLabel,
  eligibleTeachers,
  filterByText,
  formatDate,
  gradeStatusText,
  minutesBetween,
  periodsLabel,
  plural,
  weekdayName,
  yearStatusLabel,
} from '../src/lib/schoolSetup.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

// ── Pure helpers (FR-SCHOOL-010 wording, search, bell period lengths) ──────────

test('filterByText keeps items where every word of the search appears in the listed keys', () => {
  const subjects = [
    { name: 'General Science', code: 'SCI' },
    { name: 'English', code: 'ENG' },
    { name: 'Social Studies', code: 'SST' },
  ];
  assert.deepEqual(filterByText(subjects, 'sci', ['name', 'code']).map((item) => item.code), ['SCI']);
  assert.deepEqual(filterByText(subjects, '  SCIENCE  general ', ['name']).map((item) => item.code), ['SCI']);
  assert.deepEqual(filterByText(subjects, 'eng', ['code']).map((item) => item.code), ['ENG']);
  assert.deepEqual(filterByText(subjects, 'history', ['name', 'code']), []);
  assert.equal(filterByText(subjects, '', ['name']).length, 3);
  assert.equal(filterByText(subjects, '   ', ['name']).length, 3);
  assert.equal(filterByText(subjects, undefined, ['name']).length, 3);
});

test('filterByText accepts a function as a key and ignores empty values', () => {
  const rows = [{ id: 1, grade: { name: 'Grade 6' }, note: null }, { id: 2, grade: { name: 'Grade 8' }, note: undefined }];
  assert.deepEqual(filterByText(rows, 'grade 8', [(row) => row.grade.name, 'note']).map((row) => row.id), [2]);
  assert.deepEqual(filterByText(rows, 'null', ['note']), []);
  assert.deepEqual(filterByText(undefined, 'x', ['name']), []);
});

test('minutesBetween gives the length of a bell period in minutes', () => {
  assert.equal(minutesBetween('08:00', '08:55'), 55);
  assert.equal(minutesBetween('11:30', '12:00'), 30);
  assert.equal(minutesBetween('12:00', '13:00'), 60);
  assert.equal(minutesBetween('08:55', '08:00'), -55);
  assert.equal(minutesBetween('', '08:00'), null);
  assert.equal(minutesBetween('8 am', '09:00'), null);
  assert.equal(minutesBetween('25:00', '26:00'), null);
});

test('periodsLabel reads as allocated of weekly slots', () => {
  assert.equal(periodsLabel(28, 30), '28 of 30');
  assert.equal(periodsLabel(30, 30), '30 of 30');
  assert.equal(periodsLabel(0, 0), '0 of 0');
});

test('gradeStatusText says in words what a grade still needs', () => {
  const grade = (values) => ({
    gradeId: 'g', sectionCount: 1, subjectCount: 8, allocatedPeriods: 30, status: 'complete',
    requiredAssignments: 8, assignedCount: 8, ...values,
  });
  assert.equal(gradeStatusText(grade({}), 30), 'Complete');
  assert.equal(
    gradeStatusText(grade({ allocatedPeriods: 28, status: 'incomplete', assignedCount: 6 }), 30),
    '2 periods free, 2 subjects unassigned',
  );
  assert.equal(
    gradeStatusText(grade({ allocatedPeriods: 29, status: 'incomplete', assignedCount: 7 }), 30),
    '1 period free, 1 subject unassigned',
  );
  assert.equal(
    gradeStatusText(grade({ subjectCount: 0, allocatedPeriods: 0, status: 'empty', requiredAssignments: 0, assignedCount: 0 }), 30),
    'No subjects yet',
  );
  assert.equal(
    gradeStatusText(grade({ sectionCount: 0, requiredAssignments: 0, assignedCount: 0 }), 30),
    'No sections yet',
  );
  assert.equal(
    gradeStatusText(grade({ sectionCount: 0, allocatedPeriods: 25, status: 'incomplete', requiredAssignments: 0, assignedCount: 0 }), 30),
    '5 periods free, no sections yet',
  );
  assert.equal(gradeStatusText(grade({ allocatedPeriods: 32 }), 30), '2 periods over the week');
});

test('eligibilityLabel reads as a subject and a grade range', () => {
  const subjects = [{ id: 's1', name: 'Science', code: 'SCI' }];
  const grades = [
    { id: 'g0', name: 'Nursery', level: 0 },
    { id: 'g6', name: 'Grade 6', level: 6 },
    { id: 'g7', name: 'Grade 7', level: 7 },
    { id: 'g8', name: 'Grade 8', level: 8 },
  ];
  assert.equal(eligibilityLabel({ subjectId: 's1', minLevel: 6, maxLevel: 8 }, subjects, grades), 'Science, grades 6–8');
  assert.equal(eligibilityLabel({ subjectId: 's1', minLevel: 7, maxLevel: 7 }, subjects, grades), 'Science, grade 7');
  assert.equal(eligibilityLabel({ subjectId: 's1', minLevel: 0, maxLevel: 6 }, subjects, grades), 'Science, grades Nursery–6');
  // A level with no grade yet falls back to the number.
  assert.equal(eligibilityLabel({ subjectId: 's1', minLevel: 9, maxLevel: 10 }, subjects, grades), 'Science, grades 9–10');
  assert.equal(eligibilityLabel({ subjectId: 'gone', minLevel: 6, maxLevel: 8 }, subjects, grades), 'Unknown subject, grades 6–8');
});

test('eligibleTeachers lists the teachers who may teach a subject at a grade level', () => {
  const teachers = [
    { id: 't1', name: 'Ayesha Khan', eligibility: [{ id: 'e1', subjectId: 's1', minLevel: 6, maxLevel: 8 }] },
    { id: 't2', name: 'Bilal Ahmed', eligibility: [{ id: 'e2', subjectId: 's2', minLevel: 1, maxLevel: 10 }] },
    { id: 't3', name: 'Sana Tariq', eligibility: [] },
  ];
  assert.deepEqual(eligibleTeachers(teachers, 's1', 6).map((teacher) => teacher.id), ['t1']);
  assert.deepEqual(eligibleTeachers(teachers, 's1', 8).map((teacher) => teacher.id), ['t1']);
  assert.deepEqual(eligibleTeachers(teachers, 's1', 5), []);
  assert.deepEqual(eligibleTeachers(teachers, 's1', 9), []);
  assert.deepEqual(eligibleTeachers(undefined, 's1', 6), []);
});

test('weekdayName and yearStatusLabel give words for stored values', () => {
  assert.equal(weekdayName(1), 'Monday');
  assert.equal(weekdayName(5), 'Friday');
  assert.equal(weekdayName(7), 'Sunday');
  assert.equal(weekdayName(0), '');
  assert.equal(weekdayName(8), '');
  assert.equal(yearStatusLabel('draft'), 'Draft');
  assert.equal(yearStatusLabel('active'), 'Active');
  assert.equal(yearStatusLabel('closed'), 'Closed');
});

test('formatDate and plural turn stored values into readable text', () => {
  assert.equal(formatDate('2026-08-03'), '3 Aug 2026');
  assert.equal(formatDate('2027-12-31'), '31 Dec 2027');
  assert.equal(formatDate('2026-13-01'), '2026-13-01');
  assert.equal(formatDate(''), '');
  assert.equal(formatDate(null), '');
  assert.equal(plural(1, 'teacher assignment'), '1 teacher assignment');
  assert.equal(plural(6, 'teacher assignment'), '6 teacher assignments');
  assert.equal(plural(0, 'period'), '0 periods');
});

// ── API client: every path of the Phase 1 contract ─────────────────────────────

test('school API client uses the management session-cookie transport', () => {
  const api = read('../src/school-api.js');
  assert.match(api, /import \{ apiError, fallbackMessage, networkError \} from '\.\/management-api\.js'/);
  assert.match(api, /const BASE = '\/api\/management\/school'/);
  assert.match(api, /fetch\(`\$\{BASE\}\$\{path\}`/);
  assert.match(api, /credentials: 'include'/);
  assert.match(api, /throw apiError\(response, data, fallbackMessage\(/);
  assert.doesNotMatch(api, /Authorization|getApiAccessToken|localStorage/);
});

test('school API client calls each path of the contract', () => {
  const api = read('../src/school-api.js');
  const calls = [
    [/getSetup: \(yearId\) => request\(`\/setup\$\{yearQuery\(yearId\)\}`\)/, 'GET /setup?yearId='],
    [/getRequirements: \(yearId\) => request\(`\/requirements\$\{yearQuery\(yearId\)\}`\)/, 'GET /requirements?yearId='],
    [/createYear: \(body\) => request\('\/years', 'POST', body\)/, 'POST /years'],
    [/updateYear: \(yearId, body\) => request\(`\/years\/\$\{id\(yearId\)\}`, 'PATCH', body\)/, 'PATCH /years/:yearId'],
    [/deleteYear: \(yearId\) => request\(`\/years\/\$\{id\(yearId\)\}`, 'DELETE'\)/, 'DELETE /years/:yearId'],
    [/createTerm: \(yearId, body\) => request\(`\/years\/\$\{id\(yearId\)\}\/terms`, 'POST', body\)/, 'POST /years/:yearId/terms'],
    [/updateTerm: \(termId, body\) => request\(`\/terms\/\$\{id\(termId\)\}`, 'PATCH', body\)/, 'PATCH /terms/:termId'],
    [/deleteTerm: \(termId\) => request\(`\/terms\/\$\{id\(termId\)\}`, 'DELETE'\)/, 'DELETE /terms/:termId'],
    [/createGrade: \(body\) => request\('\/grades', 'POST', body\)/, 'POST /grades'],
    [/updateGrade: \(gradeId, body\) => request\(`\/grades\/\$\{id\(gradeId\)\}`, 'PATCH', body\)/, 'PATCH /grades/:gradeId'],
    [/deleteGrade: \(gradeId\) => request\(`\/grades\/\$\{id\(gradeId\)\}`, 'DELETE'\)/, 'DELETE /grades/:gradeId'],
    [/createSection: \(body\) => request\('\/sections', 'POST', body\)/, 'POST /sections'],
    [/updateSection: \(sectionId, body\) => request\(`\/sections\/\$\{id\(sectionId\)\}`, 'PATCH', body\)/, 'PATCH /sections/:sectionId'],
    [/deleteSection: \(sectionId\) => request\(`\/sections\/\$\{id\(sectionId\)\}`, 'DELETE'\)/, 'DELETE /sections/:sectionId'],
    [/createSubject: \(body\) => request\('\/subjects', 'POST', body\)/, 'POST /subjects'],
    [/updateSubject: \(subjectId, body\) => request\(`\/subjects\/\$\{id\(subjectId\)\}`, 'PATCH', body\)/, 'PATCH /subjects/:subjectId'],
    [/deleteSubject: \(subjectId\) => request\(`\/subjects\/\$\{id\(subjectId\)\}`, 'DELETE'\)/, 'DELETE /subjects/:subjectId'],
    [/createCurriculumRow: \(body\) => request\('\/curriculum', 'POST', body\)/, 'POST /curriculum'],
    [/updateCurriculumRow: \(rowId, body\) => request\(`\/curriculum\/\$\{id\(rowId\)\}`, 'PATCH', body\)/, 'PATCH /curriculum/:rowId'],
    [/deleteCurriculumRow: \(rowId\) => request\(`\/curriculum\/\$\{id\(rowId\)\}`, 'DELETE'\)/, 'DELETE /curriculum/:rowId'],
    [/createBook: \(rowId, body\) => request\(`\/curriculum\/\$\{id\(rowId\)\}\/books`, 'POST', body\)/, 'POST /curriculum/:rowId/books'],
    [/updateBook: \(bookId, body\) => request\(`\/books\/\$\{id\(bookId\)\}`, 'PATCH', body\)/, 'PATCH /books/:bookId'],
    [/deleteBook: \(bookId\) => request\(`\/books\/\$\{id\(bookId\)\}`, 'DELETE'\)/, 'DELETE /books/:bookId'],
    [/createBellTemplate: \(body\) => request\('\/bell-templates', 'POST', body\)/, 'POST /bell-templates'],
    [/saveBellTemplate: \(templateId, body\) => request\(`\/bell-templates\/\$\{id\(templateId\)\}`, 'PUT', body\)/, 'PUT /bell-templates/:templateId'],
    [/deleteBellTemplate: \(templateId\) => request\(`\/bell-templates\/\$\{id\(templateId\)\}`, 'DELETE'\)/, 'DELETE /bell-templates/:templateId'],
    [/saveWeek: \(yearId, days\) => request\(`\/years\/\$\{id\(yearId\)\}\/week`, 'PUT', \{ days \}\)/, 'PUT /years/:yearId/week'],
    [/createTeacher: \(body\) => request\('\/teachers', 'POST', body\)/, 'POST /teachers'],
    [/updateTeacher: \(teacherId, body\) => request\(`\/teachers\/\$\{id\(teacherId\)\}`, 'PATCH', body\)/, 'PATCH /teachers/:teacherId'],
    [/archiveTeacher: \(teacherId\) => request\(`\/teachers\/\$\{id\(teacherId\)\}`, 'DELETE'\)/, 'DELETE /teachers/:teacherId'],
    [/saveEligibility: \(teacherId, items\) => request\(`\/teachers\/\$\{id\(teacherId\)\}\/eligibility`, 'PUT', \{ items \}\)/, 'PUT /teachers/:teacherId/eligibility'],
    [/saveAssignment: \(body\) => request\('\/assignments', 'PUT', body\)/, 'PUT /assignments'],
  ];
  for (const [pattern, name] of calls) assert.match(api, pattern, `${name} is missing or changed`);
  assert.match(api, /const id = \(value\) => encodeURIComponent\(value\)/);
  assert.match(api, /yearId \? `\?yearId=\$\{id\(yearId\)\}` : ''/);
});

// ── Screens: route guard, navigation, sub-routes, search, wording ──────────────

const PANELS = [
  'SchoolOverview', 'YearTermsPanel', 'GradesSectionsPanel', 'SubjectsPanel',
  'CurriculumPanel', 'BellSchedulePanel', 'TeacherEligibilityPanel', 'AssignmentsPanel',
];
const panel = (name) => read(`../src/components/school/${name}.jsx`);

test('school setup is one admin-only route with no module requirement', () => {
  const app = read('../src/App.jsx');
  assert.match(app, /const SchoolSetupPage = lazy\(\(\) => import\('\.\/pages\/SchoolSetupPage\.jsx'\)\)/);
  assert.match(app, /<Route path="\/school-setup\/\*" element=\{<ProtectedRoute roles=\{\['org_admin'\]\}><SchoolSetupPage \/><\/ProtectedRoute>\} \/>/);
  assert.match(app, /'\/school-setup': 'School setup'/);
});

test('organization owner reaches school setup through the org_admin role', async () => {
  const { resolveEffectiveRole } = await import('../src/role-access-policy.js');
  assert.equal(resolveEffectiveRole({ user: { role: 'user' } }, { memberships: [{ role: 'owner' }] }), 'org_admin');
  assert.equal(resolveEffectiveRole({ user: { role: 'user' } }, { memberships: [{ role: 'teacher' }] }), 'teacher');
});

test('sidebar has a School setup entry for school admins with an Urdu label', () => {
  const sidebar = read('../src/components/Sidebar.jsx');
  const locale = read('../src/context/LocaleContext.jsx');
  assert.match(sidebar, /\{ to: '\/school-setup', label: 'School setup', Icon: GraduationCap, roles: \['org_admin'\] \},/);
  assert.match(locale, /'School setup': 'اسکول سیٹ اپ'/);
});

test('each area of school setup opens on its own sub-route', () => {
  const page = read('../src/pages/SchoolSetupPage.jsx');
  assert.match(page, /<Route index element=\{<SchoolOverview /);
  for (const [path, component] of [
    ['year', 'YearTermsPanel'], ['grades', 'GradesSectionsPanel'], ['subjects', 'SubjectsPanel'],
    ['curriculum', 'CurriculumPanel'], ['curriculum/:gradeId', 'CurriculumPanel'], ['bells', 'BellSchedulePanel'],
    ['teachers', 'TeacherEligibilityPanel'], ['assignments', 'AssignmentsPanel'],
  ]) {
    assert.match(page, new RegExp(`<Route path="${path}" element=\\{<${component} `), `sub-route ${path}`);
  }
  for (const to of ['', '/year', '/grades', '/subjects', '/curriculum', '/bells', '/teachers', '/assignments']) {
    assert.ok(page.includes(`to: '/school-setup${to}'`), `navigation link to /school-setup${to}`);
  }
  assert.match(page, /<nav aria-label="School setup sections"/);
  assert.match(page, /<Route path="\*" element=\{<Navigate to="\/school-setup" replace \/>\} \/>/);
});

test('the page loads the setup once, reloads after a write and covers every state', () => {
  const page = read('../src/pages/SchoolSetupPage.jsx');
  assert.match(page, /schoolApi\.getSetup\(/);
  assert.match(page, /onChanged: reload/);
  assert.match(page, /role="status"[^>]*>Loading school setup…/);
  assert.match(page, /School setup could not be loaded: \{loadError\.message\}/);
  assert.match(page, /Try again/);
  assert.match(page, /<FirstYearForm /);
  assert.match(page, /label="School year"/);
  assert.match(page, /year\.status === 'closed'/);
  assert.match(page, /is closed\. /);
  // Stale responses must not overwrite a newer one.
  assert.match(page, /sequence !== latest\.current/);
});

test('every list has a labelled search box', () => {
  const shared = read('../src/components/school/SchoolShared.jsx');
  assert.match(shared, /export function SearchBox\(/);
  assert.match(shared, /<Field type="search" label=\{label\}/);
  for (const name of PANELS) {
    const source = panel(name);
    assert.match(source, /<SearchBox\s+label="Search /, `${name} needs a search box`);
    assert.match(source, /filterByText\(/, `${name} must filter its list`);
  }
});

test('new school files avoid the old wording', () => {
  const directory = new URL('../src/components/school/', import.meta.url);
  const files = readdirSync(directory).filter((name) => name.endsWith('.jsx'));
  for (const name of [...PANELS, 'SchoolShared']) assert.ok(files.includes(`${name}.jsx`), `${name}.jsx exists`);
  const sources = [
    ...files.map((name) => [name, readFileSync(new URL(name, directory), 'utf8')]),
    ['SchoolSetupPage.jsx', read('../src/pages/SchoolSetupPage.jsx')],
    ['school-api.js', read('../src/school-api.js')],
    ['lib/schoolSetup.js', read('../src/lib/schoolSetup.js')],
  ];
  for (const [name, source] of sources) {
    assert.doesNotMatch(source, /semester|department|course|credit(?!entials)|faculty/i, `${name} uses a word from the old product`);
    assert.doesNotMatch(source, /bg-gradient|backdrop-blur/, `${name} must stay flat`);
  }
});

test('server messages are shown as returned and destructive actions ask first', () => {
  const shared = read('../src/components/school/SchoolShared.jsx');
  assert.match(shared, /setError\(cause\.message \|\| /);
  assert.match(shared, /export function ConfirmAction\(/);
  assert.match(shared, /<Dialog open /);
  for (const name of ['YearTermsPanel', 'GradesSectionsPanel', 'SubjectsPanel', 'CurriculumPanel', 'BellSchedulePanel', 'TeacherEligibilityPanel']) {
    assert.match(panel(name), /<ConfirmAction/, `${name} must confirm before deleting`);
  }
});

test('year status moves are start and close, and closing warns that it is final', () => {
  const source = panel('YearTermsPanel');
  assert.match(source, /Start this year/);
  assert.match(source, /Close this year/);
  assert.match(source, /It cannot be reopened\./);
  assert.match(source, /status: 'active'/);
  assert.match(source, /status: 'closed'/);
  assert.match(source, /year\.status === 'draft'/);
  assert.match(source, /schoolApi\.deleteYear\(/);
});

test('deleting a section says that its teacher assignments go with it', () => {
  const source = panel('GradesSectionsPanel');
  assert.match(source, /This also removes the \$\{plural\(assignmentCount, 'teacher assignment'\)\} of this section\./);
  assert.match(source, /schoolApi\.deleteSection\(/);
});

test('teachers are added, renamed and archived from school setup', () => {
  const source = panel('TeacherEligibilityPanel');
  assert.match(source, /Add teacher/);
  assert.match(source, /label="Staff number"/);
  assert.match(source, /schoolApi\.createTeacher\(/);
  assert.match(source, /schoolApi\.updateTeacher\(/);
  assert.match(source, /schoolApi\.archiveTeacher\(/);
  assert.match(source, /schoolApi\.saveEligibility\(/);
  assert.match(source, /confirmLabel="Archive teacher"/);
  assert.doesNotMatch(source, /\/administration/);
});

test('status is given in words on the overview and the assignments list', () => {
  const overview = panel('SchoolOverview');
  assert.match(overview, /gradeStatusText\(/);
  assert.match(overview, /periodsLabel\(/);
  assert.match(overview, /<Badge tone=\{/);
  const assignments = panel('AssignmentsPanel');
  assert.match(assignments, /Unassigned/);
  assert.match(assignments, /schoolApi\.saveAssignment\(\{ sectionId: [^,]+, curriculumId: [^,]+, teacherId: [^}]+ \|\| null \}\)/);
  assert.match(assignments, /eligibleTeachers\(/);
});

test('curriculum rows carry periods, doubles, spread and books, and books never change periods', () => {
  const source = panel('CurriculumPanel');
  assert.match(source, /useParams\(\)/);
  assert.match(source, /label="Periods per week"/);
  assert.match(source, /label="Double periods per week"/);
  assert.match(source, /spread: 'Across week'/);
  assert.match(source, /allow_same_day: 'Same day ok'/);
  assert.match(source, /Books do not change the number of periods\./);
  assert.match(source, /schoolApi\.createBook\(/);
  assert.match(source, /Allocated \{periodsLabel\(/);
});

test('bell templates are saved whole and the school week picks one per weekday', () => {
  const source = panel('BellSchedulePanel');
  assert.match(source, /schoolApi\.saveBellTemplate\(/);
  assert.match(source, /schoolApi\.createBellTemplate\(/);
  assert.match(source, /schoolApi\.saveWeek\(/);
  assert.match(source, /type="time"/);
  assert.match(source, /No school/);
  assert.match(source, /minutesBetween\(/);
  assert.match(source, /weekdayName\(/);
});

test('tables stack into labelled records on narrow screens', () => {
  for (const name of PANELS) {
    const source = panel(name);
    assert.match(source, /className=\{STACKED_TABLE\}/, `${name} table must reflow at 320px`);
    assert.doesNotMatch(source, /className="ledger-stack"/, `${name} must use the shared class so wrapped cells keep their height`);
    assert.match(source, /data-label="/, `${name} cells need labels when stacked`);
  }
  // The base table rule fixes the cell height; a stacked cell that wraps must grow instead of overlapping the next one.
  assert.match(panel('SchoolShared'), /export const STACKED_TABLE = 'ledger-stack max-sm:\[&_td\]:!h-auto';/);
});
