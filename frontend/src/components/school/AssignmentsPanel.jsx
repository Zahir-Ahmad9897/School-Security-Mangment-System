import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Button, EmptyState, Feedback, Select, Table } from '../ledger.jsx';
import { useToast } from '../ui.jsx';
import { schoolApi } from '../../school-api.js';
import { eligibleTeachers, filterByText, periodsLabel } from '../../lib/schoolSetup.js';
import { ListToolbar, NoMatches, SearchBox, SectionHeading, STACKED_TABLE } from './SchoolShared.jsx';

const byName = (a, b) => a.localeCompare(b, undefined, { numeric: true });
const rowKey = (sectionId, curriculumId) => `${sectionId}:${curriculumId}`;

/** FR-SCHOOL-007: one teacher for each subject of each section. The server checks eligibility on save. */
export default function AssignmentsPanel({ setup, readOnly, onChanged }) {
  const toast = useToast();
  const [search, setSearch] = useState('');
  const [onlyUnassigned, setOnlyUnassigned] = useState(false);
  const [drafts, setDrafts] = useState({}); // row key -> chosen teacher id ('' = unassigned), only while different from saved
  const [saving, setSaving] = useState('');
  const [errors, setErrors] = useState({});
  const { year, sections, grades, subjects, curriculum, teachers, assignments } = setup;

  const rows = useMemo(() => sections.flatMap((section) => {
    const grade = grades.find((item) => item.id === section.gradeId);
    if (!grade) return [];
    return curriculum.filter((row) => row.gradeId === grade.id).flatMap((row) => {
      const subject = subjects.find((item) => item.id === row.subjectId);
      if (!subject) return [];
      const assignment = assignments.find((item) => item.sectionId === section.id && item.curriculumId === row.id);
      // An assignment whose teacher was archived comes back with no teacher: it counts as unassigned.
      const teacher = assignment?.teacherId ? teachers.find((item) => item.id === assignment.teacherId) : undefined;
      return [{
        key: rowKey(section.id, row.id), section, grade, row, subject,
        teacherId: teacher ? teacher.id : '',
        teacherName: teacher ? teacher.name : '',
        options: eligibleTeachers(teachers, subject.id, grade.level).sort((a, b) => a.name.localeCompare(b.name)),
      }];
    });
  }).sort((a, b) => a.grade.level - b.grade.level || byName(a.section.name, b.section.name) || a.subject.name.localeCompare(b.subject.name)),
  [sections, grades, subjects, curriculum, teachers, assignments]);

  const assignedCount = rows.filter((row) => row.teacherId).length;
  const filtered = filterByText(rows, search, [
    (row) => row.grade.name, (row) => `section ${row.section.name}`, (row) => row.subject.name, (row) => row.subject.code,
    (row) => row.teacherName || 'Unassigned',
  ]);
  const shown = onlyUnassigned ? filtered.filter((row) => !row.teacherId) : filtered;

  const choose = (row, teacherId) => {
    setErrors((current) => ({ ...current, [row.key]: '' }));
    setDrafts((current) => {
      const next = { ...current };
      if (teacherId === row.teacherId) delete next[row.key];
      else next[row.key] = teacherId;
      return next;
    });
  };

  const save = async (row) => {
    const teacherId = drafts[row.key];
    setSaving(row.key);
    setErrors((current) => ({ ...current, [row.key]: '' }));
    try {
      await schoolApi.saveAssignment({ sectionId: row.section.id, curriculumId: row.row.id, teacherId: teacherId || null });
      const chosen = teachers.find((teacher) => teacher.id === teacherId);
      const where = `${row.subject.name} in ${row.grade.name} section ${row.section.name}`;
      toast.success(chosen ? `${chosen.name} now teaches ${where}.` : `${where} is now unassigned.`);
      await onChanged();
      setDrafts((current) => {
        const next = { ...current };
        delete next[row.key];
        return next;
      });
    } catch (cause) {
      setErrors((current) => ({ ...current, [row.key]: cause.message || 'The assignment could not be saved. Try again.' }));
    } finally {
      setSaving('');
    }
  };

  return (
    <section aria-labelledby="school-assignments-title" className="space-y-md">
      <SectionHeading id="school-assignments-title" title={`Teaching assignments · ${year.name}`}
        description="Choose the teacher of each subject in each section, then save that row. Only teachers eligible for the subject at that grade are listed." />

      <p className="text-body-sm text-on-surface">
        <span className="font-semibold">{periodsLabel(assignedCount, rows.length)} subjects have a teacher.</span>
      </p>

      <ListToolbar>
        <SearchBox label="Search assignments" value={search} onChange={setSearch} placeholder="Grade, section, subject or teacher" />
        <label className="flex min-h-[44px] items-center gap-sm text-body-sm text-on-surface">
          <input type="checkbox" className="h-4 w-4 accent-[var(--accent-primary)]" checked={onlyUnassigned}
            onChange={(event) => setOnlyUnassigned(event.target.checked)} />
          Show only unassigned
        </label>
      </ListToolbar>

      <Table caption={`Teaching assignments in ${year.name}`} hideCaption className={STACKED_TABLE}>
        <thead>
          <tr>
            <th scope="col">Grade</th>
            <th scope="col">Section</th>
            <th scope="col">Subject</th>
            <th scope="col">Periods/week</th>
            <th scope="col">Status</th>
            <th scope="col">Teacher</th>
          </tr>
        </thead>
        <tbody>
          {!rows.length && (
            <tr>
              <td colSpan={6}>
                <EmptyState title="Nothing to assign yet"
                  description={`A row appears here for each subject of each section. ${sections.length ? 'Add subjects to the curriculum of a grade that has sections.' : `Add sections to ${year.name} first.`}`}
                  action={sections.length
                    ? <Link to="/school-setup/curriculum" className="ledger-button ledger-button--secondary">Open curriculum</Link>
                    : <Link to="/school-setup/grades" className="ledger-button ledger-button--secondary">Add sections</Link>} />
              </td>
            </tr>
          )}
          {rows.length > 0 && !shown.length && (search.trim()
            ? <NoMatches columns={6} search={search} />
            : <tr><td colSpan={6} className="!whitespace-normal text-on-surface-variant">Every subject has a teacher.</td></tr>)}
          {shown.map((row) => {
            const value = row.key in drafts ? drafts[row.key] : row.teacherId;
            const changed = row.key in drafts;
            const where = `${row.subject.name} in ${row.grade.name} section ${row.section.name}`;
            return (
              <tr key={row.key}>
                <td data-label="Grade">{row.grade.name}</td>
                <td data-label="Section">{row.section.name}</td>
                <td data-label="Subject">
                  <span className="font-semibold [overflow-wrap:anywhere]">{row.subject.name}</span>{' '}
                  <span className="font-mono text-caption text-on-surface-muted">{row.subject.code}</span>
                </td>
                <td data-label="Periods/week" className="ledger-measure">{row.row.periodsPerWeek}</td>
                <td data-label="Status">
                  {row.teacherId ? <Badge tone="success">Assigned</Badge> : <Badge tone="warning">Unassigned</Badge>}
                </td>
                <td data-label="Teacher" className="!whitespace-normal">
                  <span className="flex min-w-0 flex-wrap items-start gap-xs sm:min-w-[14rem]">
                    <Select label={`Teacher for ${where}`} hideLabel className="min-w-[7rem] flex-1" value={value}
                      disabled={readOnly || saving === row.key} aria-invalid={errors[row.key] ? true : undefined}
                      hint={!row.options.length && !readOnly ? 'No teacher is eligible for this subject at this grade yet.' : undefined}
                      onChange={(event) => choose(row, event.target.value)}>
                      <option value="">Unassigned</option>
                      {row.options.map((teacher) => <option key={teacher.id} value={teacher.id}>{teacher.name}</option>)}
                      {row.teacherId && !row.options.some((teacher) => teacher.id === row.teacherId) && (
                        <option value={row.teacherId}>{row.teacherName} (no longer eligible)</option>
                      )}
                    </Select>
                    {changed && (
                      <Button variant="secondary" busy={saving === row.key} disabled={readOnly || (Boolean(saving) && saving !== row.key)}
                        onClick={() => save(row)} aria-label={`Save the teacher for ${where}`}>Save</Button>
                    )}
                  </span>
                  {errors[row.key] && <div className="mt-xs max-w-[28rem]"><Feedback tone="error">{errors[row.key]}</Feedback></div>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </Table>

      {rows.some((row) => !row.options.length) && !readOnly && (
        <p className="text-body-sm text-on-surface-variant">
          A subject with no eligible teacher needs a teacher whose subjects cover it.{' '}
          <Link to="/school-setup/teachers" className="font-semibold text-primary underline">Record what teachers may teach</Link>
        </p>
      )}
    </section>
  );
}
