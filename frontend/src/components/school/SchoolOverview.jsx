import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge, EmptyState, Feedback, Table } from '../ledger.jsx';
import { filterByText, gradeStatusText, periodsLabel, plural } from '../../lib/schoolSetup.js';
import { ListToolbar, NoMatches, SearchBox, SectionHeading, STACKED_TABLE } from './SchoolShared.jsx';

const NOTHING_YET = { sectionCount: 0, subjectCount: 0, allocatedPeriods: 0, status: 'empty', requiredAssignments: 0, assignedCount: 0 };
const byName = (a, b) => a.localeCompare(b, undefined, { numeric: true });

function statusTone(text) {
  if (text === 'Complete') return 'success';
  return text === 'No subjects yet' ? 'neutral' : 'warning';
}

/** FR-SCHOOL-010: per grade, allocated periods against the week and what is still missing. */
export default function SchoolOverview({ setup }) {
  const [search, setSearch] = useState('');
  const { year, grades, sections, summary } = setup;
  const slots = summary.weeklyLessonSlots;

  const rows = useMemo(() => grades.map((grade) => {
    const totals = summary.grades.find((item) => item.gradeId === grade.id) || NOTHING_YET;
    const sectionNames = sections.filter((section) => section.gradeId === grade.id).map((section) => section.name).sort(byName);
    return { grade, totals, sectionNames, status: gradeStatusText(totals, slots) };
  }), [grades, sections, summary, slots]);

  const shown = filterByText(rows, search, [(row) => row.grade.name, (row) => row.sectionNames.join(' '), 'status']);

  return (
    <section aria-labelledby="school-overview-title" className="space-y-md">
      <SectionHeading id="school-overview-title" title={`Overview · ${year.name}`}
        description={`The school week has ${plural(slots, 'lesson period')}. A grade is complete when its subjects fill the week, it has a section, and every subject has a teacher.`} />

      {slots === 0 && (
        <Feedback tone="warning">
          No weekday has a bell template, so the week has no lesson periods.{' '}
          <Link to="/school-setup/bells" className="font-semibold underline">Set the school week</Link>
        </Feedback>
      )}

      <ListToolbar>
        <SearchBox label="Search grades" value={search} onChange={setSearch} placeholder="Grade, section or status" />
      </ListToolbar>

      <Table caption={`Grades in ${year.name}`} hideCaption className={STACKED_TABLE}>
        <thead>
          <tr>
            <th scope="col">Grade</th>
            <th scope="col">Sections</th>
            <th scope="col">Subjects</th>
            <th scope="col">Periods</th>
            <th scope="col">Teachers assigned</th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {!rows.length && (
            <tr>
              <td colSpan={6}>
                <EmptyState title="No grades yet" description="Add the school's grades first, then their sections and subjects."
                  action={<Link to="/school-setup/grades" className="ledger-button ledger-button--secondary">Add grades</Link>} />
              </td>
            </tr>
          )}
          {rows.length > 0 && !shown.length && <NoMatches columns={6} search={search} />}
          {shown.map(({ grade, totals, sectionNames, status }) => (
            <tr key={grade.id}>
              <td data-label="Grade">
                <Link to={`/school-setup/curriculum/${grade.id}`} className="font-semibold text-primary underline [overflow-wrap:anywhere]">{grade.name}</Link>
              </td>
              <td data-label="Sections" className="!whitespace-normal">
                {sectionNames.length ? sectionNames.join(', ') : <span className="text-on-surface-muted">None</span>}
              </td>
              <td data-label="Subjects" className="ledger-measure">{totals.subjectCount}</td>
              <td data-label="Periods" className="ledger-measure">{periodsLabel(totals.allocatedPeriods, slots)}</td>
              <td data-label="Teachers assigned" className="ledger-measure">{periodsLabel(totals.assignedCount, totals.requiredAssignments)}</td>
              <td data-label="Status" className="!whitespace-normal"><Badge tone={statusTone(status)}>{status}</Badge></td>
            </tr>
          ))}
        </tbody>
      </Table>
    </section>
  );
}
