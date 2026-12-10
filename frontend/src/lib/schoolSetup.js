// Pure helpers for the school setup screens (FR-SCHOOL-010). No rule is decided
// here: the server checks every save. These only filter lists and turn stored
// values into words.

const WEEKDAY_NAMES = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const YEAR_STATUS_LABELS = { draft: 'Draft', active: 'Active', closed: 'Closed' };

const normalize = (value) => String(value ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "1 period", "2 periods". */
export function plural(count, word) {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/** "2026-08-03" as "3 Aug 2026". Anything that is not a stored date is returned unchanged. */
export function formatDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? ''));
  const month = match ? MONTH_NAMES[Number(match[2]) - 1] : undefined;
  return month ? `${Number(match[3])} ${month} ${match[1]}` : String(value ?? '');
}

/**
 * Items where every word of `text` appears in the listed keys.
 * A key is a property name or a function that returns the text to search.
 */
export function filterByText(items, text, keys) {
  const list = Array.isArray(items) ? items : [];
  const words = normalize(text).split(' ').filter(Boolean);
  if (!words.length) return list;
  return list.filter((item) => {
    const haystack = normalize(keys.map((key) => (typeof key === 'function' ? key(item) : item?.[key]) ?? '').join(' '));
    return words.every((word) => haystack.includes(word));
  });
}

function toMinutes(time) {
  const match = /^(\d{2}):(\d{2})$/.exec(String(time ?? ''));
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours > 23 || minutes > 59 ? null : hours * 60 + minutes;
}

/** Minutes from `startsAt` to `endsAt` (both `HH:MM`), or null when either is not a time. */
export function minutesBetween(startsAt, endsAt) {
  const start = toMinutes(startsAt);
  const end = toMinutes(endsAt);
  return start === null || end === null ? null : end - start;
}

export function periodsLabel(allocated, slots) {
  return `${allocated} of ${slots}`;
}

/** What a grade still needs, in words: "Complete", "2 periods free, 2 subjects unassigned", "No subjects yet". */
export function gradeStatusText(summaryGrade, slots) {
  if (summaryGrade.status === 'empty' || !summaryGrade.subjectCount) return 'No subjects yet';
  const parts = [];
  const free = slots - summaryGrade.allocatedPeriods;
  if (free > 0) parts.push(`${plural(free, 'period')} free`);
  if (free < 0) parts.push(`${plural(-free, 'period')} over the week`);
  if (!summaryGrade.sectionCount) parts.push('no sections yet');
  const unassigned = summaryGrade.requiredAssignments - summaryGrade.assignedCount;
  if (unassigned > 0) parts.push(`${plural(unassigned, 'subject')} unassigned`);
  if (!parts.length) return 'Complete';
  const text = parts.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function levelName(level, grades) {
  const grade = (grades || []).find((item) => item.level === level);
  if (!grade) return String(level);
  const numbered = /^grade\s+(.+)$/i.exec(grade.name.trim());
  return numbered ? numbered[1] : grade.name;
}

/** "Science, grades 6–8" for one eligibility row. */
export function eligibilityLabel(row, subjects, grades) {
  const subject = (subjects || []).find((item) => item.id === row.subjectId);
  const name = subject ? subject.name : 'Unknown subject';
  if (row.minLevel === row.maxLevel) return `${name}, grade ${levelName(row.minLevel, grades)}`;
  return `${name}, grades ${levelName(row.minLevel, grades)}–${levelName(row.maxLevel, grades)}`;
}

/** Teachers whose recorded range covers this subject at this grade level. The server checks again on save. */
export function eligibleTeachers(teachers, subjectId, level) {
  return (teachers || []).filter((teacher) => (teacher.eligibility || []).some(
    (row) => row.subjectId === subjectId && row.minLevel <= level && level <= row.maxLevel,
  ));
}

export function weekdayName(weekday) {
  return WEEKDAY_NAMES[weekday] || '';
}

export function yearStatusLabel(status) {
  return YEAR_STATUS_LABELS[status] || String(status ?? '');
}
