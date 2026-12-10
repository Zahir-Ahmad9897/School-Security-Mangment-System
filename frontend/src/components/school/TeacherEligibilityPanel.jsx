import React, { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, Trash2 } from 'lucide-react';
import { Button, EmptyState, Feedback, Field, Select, Table } from '../ledger.jsx';
import { schoolApi } from '../../school-api.js';
import { eligibilityLabel, filterByText } from '../../lib/schoolSetup.js';
import { ConfirmAction, FormDialog, ListToolbar, NoMatches, SearchBox, SectionHeading, STACKED_TABLE, useSchoolWrite, useSubmit } from './SchoolShared.jsx';

function TeacherDialog({ teacher, onClose, onSaved }) {
  const [form, setForm] = useState(teacher ? { name: teacher.name, staffNumber: teacher.staffNumber || '' } : { name: '', staffNumber: '' });
  const { busy, error, submit } = useSubmit();
  const save = async () => {
    if (await submit(() => onSaved(form))) onClose();
  };
  return (
    <FormDialog title={teacher ? `Edit ${teacher.name}` : 'Add teacher'} submitLabel={teacher ? 'Save teacher' : 'Add teacher'}
      onClose={onClose} onSubmit={save} busy={busy} error={error}>
      <Field label="Teacher name" value={form.name} required maxLength={80} autoComplete="off"
        onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} />
      <Field label="Staff number" hint="The school's own number for this teacher. No two teachers share one." value={form.staffNumber}
        required maxLength={40} autoComplete="off"
        onChange={(event) => setForm((current) => ({ ...current, staffNumber: event.target.value }))} />
    </FormDialog>
  );
}

function EligibilityDialog({ teacher, subjects, grades, onClose, onSaved }) {
  const nextKey = useRef(0);
  const withKey = (item) => ({ ...item, key: ++nextKey.current });
  const gradeLevels = grades.map((grade) => grade.level).sort((a, b) => a - b);
  const firstLevel = gradeLevels.length ? String(gradeLevels[0]) : '';
  const lastLevel = gradeLevels.length ? String(gradeLevels.at(-1)) : '';
  const [items, setItems] = useState(() => teacher.eligibility.map((row) => withKey({
    subjectId: row.subjectId, minLevel: String(row.minLevel), maxLevel: String(row.maxLevel),
  })));
  const { busy, error, submit } = useSubmit();

  // Every grade level, plus any saved level that no grade has any more.
  const levels = useMemo(() => {
    const known = new Map(grades.map((grade) => [grade.level, grade.name]));
    for (const row of teacher.eligibility) {
      for (const level of [row.minLevel, row.maxLevel]) if (!known.has(level)) known.set(level, `Level ${level}`);
    }
    return [...known].sort((a, b) => a[0] - b[0]);
  }, [grades, teacher.eligibility]);

  const sortedSubjects = [...subjects].sort((a, b) => a.name.localeCompare(b.name));
  const change = (key, field) => (event) => setItems((current) => current.map((item) => (item.key === key ? { ...item, [field]: event.target.value } : item)));
  const addRow = () => setItems((current) => [...current, withKey({
    subjectId: sortedSubjects.find((subject) => !current.some((item) => item.subjectId === subject.id))?.id || sortedSubjects[0].id,
    minLevel: firstLevel,
    maxLevel: lastLevel,
  })]);
  const save = async () => {
    const body = items.map((item) => ({ subjectId: item.subjectId, minLevel: Number(item.minLevel), maxLevel: Number(item.maxLevel) }));
    if (await submit(() => onSaved(body))) onClose();
  };
  const missing = !subjects.length || !grades.length;

  return (
    <FormDialog title={`Subjects ${teacher.name} may teach`} submitLabel="Save subjects" size="lg"
      onClose={onClose} onSubmit={save} busy={busy} error={error} submitDisabled={missing}>
      {missing ? (
        <Feedback tone="info">
          Add at least one <Link to="/school-setup/subjects" className="font-semibold underline">subject</Link> and
          one <Link to="/school-setup/grades" className="font-semibold underline">grade</Link> before recording what a teacher may teach.
        </Feedback>
      ) : (
        <>
          <p className="text-body-sm text-on-surface-variant">
            One row per subject, with the lowest and highest grade the teacher may teach it in. A range that a teaching assignment depends on cannot be narrowed or removed.
          </p>
          {!items.length && <p className="text-body-sm text-on-surface-muted">No subjects recorded. This teacher cannot be assigned yet.</p>}
          <ol className="grid gap-md">
            {items.map((item, index) => (
              <li key={item.key}>
                <fieldset className="grid gap-sm border-t border-border-subtle pt-sm sm:grid-cols-[minmax(0,1fr)_9rem_9rem_auto] sm:items-start">
                  <legend className="sr-only">Subject row {index + 1}</legend>
                  <Select label="Subject" value={item.subjectId} onChange={change(item.key, 'subjectId')}>
                    {sortedSubjects.map((subject) => <option key={subject.id} value={subject.id}>{subject.name} ({subject.code})</option>)}
                  </Select>
                  <Select label="From grade" value={item.minLevel} onChange={change(item.key, 'minLevel')}>
                    {levels.map(([level, name]) => <option key={level} value={level}>{name}</option>)}
                  </Select>
                  <Select label="To grade" value={item.maxLevel} onChange={change(item.key, 'maxLevel')}>
                    {levels.map(([level, name]) => <option key={level} value={level}>{name}</option>)}
                  </Select>
                  <div className="sm:pt-lg">
                    <Button variant="quiet" aria-label={`Remove subject row ${index + 1}`}
                      onClick={() => setItems((current) => current.filter((row) => row.key !== item.key))}>
                      <Trash2 aria-hidden="true" /> <span className="sm:sr-only">Remove</span>
                    </Button>
                  </div>
                </fieldset>
              </li>
            ))}
          </ol>
          <div><Button variant="secondary" onClick={addRow}><Plus aria-hidden="true" /> Add subject</Button></div>
        </>
      )}
    </FormDialog>
  );
}

/** FR-SCHOOL-006: the school's teachers and the subjects and grade range each may teach. */
export default function TeacherEligibilityPanel({ setup, onChanged }) {
  const write = useSchoolWrite(onChanged);
  const [search, setSearch] = useState('');
  const [teacherDialog, setTeacherDialog] = useState(null);
  const [eligibilityFor, setEligibilityFor] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const { teachers, subjects, grades } = setup;

  const rows = useMemo(() => [...teachers].sort((a, b) => a.name.localeCompare(b.name)).map((teacher) => ({
    teacher,
    labels: teacher.eligibility.map((row) => eligibilityLabel(row, subjects, grades)).sort((a, b) => a.localeCompare(b)),
  })), [teachers, subjects, grades]);
  const shown = filterByText(rows, search, [(row) => row.teacher.name, (row) => row.teacher.staffNumber, (row) => row.labels.join(' ')]);
  const eligibilityTeacher = teachers.find((teacher) => teacher.id === eligibilityFor);

  const saveTeacher = (form) => (teacherDialog.teacher
    ? write(() => schoolApi.updateTeacher(teacherDialog.teacher.id, form), `${form.name.trim()} was saved.`)
    : write(() => schoolApi.createTeacher(form), `${form.name.trim()} was added. Record the subjects they may teach next.`));

  const askArchive = (teacher) => setConfirm({
    title: `Archive ${teacher.name}?`,
    message: `${teacher.name} leaves the teacher list and can no longer be assigned. A teacher who still holds an assignment in a year that is not closed is not archived; give those subjects to another teacher first.`,
    run: () => write(() => schoolApi.archiveTeacher(teacher.id), `${teacher.name} was archived.`),
  });

  return (
    <section aria-labelledby="school-teachers-title" className="space-y-md">
      <SectionHeading id="school-teachers-title" title="Teachers"
        description="Add the school's teachers and record which subjects, and which grades, each may teach. Only an eligible teacher can be assigned to a section.">
        <Button onClick={() => setTeacherDialog({ teacher: null })}><Plus aria-hidden="true" /> Add teacher</Button>
      </SectionHeading>
      <ListToolbar>
        <SearchBox label="Search teachers" value={search} onChange={setSearch} placeholder="Name, staff number or subject" />
      </ListToolbar>
      <Table caption="Teachers and what they may teach" hideCaption className={STACKED_TABLE}>
        <thead>
          <tr>
            <th scope="col">Teacher</th>
            <th scope="col">Staff number</th>
            <th scope="col">May teach</th>
            <th scope="col"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {!rows.length && (
            <tr>
              <td colSpan={4}>
                <EmptyState title="No teachers yet" description="Add each teacher with a name and staff number, then record their subjects."
                  action={<Button variant="secondary" onClick={() => setTeacherDialog({ teacher: null })}>Add teacher</Button>} />
              </td>
            </tr>
          )}
          {rows.length > 0 && !shown.length && <NoMatches columns={4} search={search} />}
          {shown.map(({ teacher, labels }) => (
            <tr key={teacher.id}>
              <td data-label="Teacher"><span className="font-semibold [overflow-wrap:anywhere]">{teacher.name}</span></td>
              <td data-label="Staff number"><span className="font-mono">{teacher.staffNumber || '—'}</span></td>
              <td data-label="May teach" className="max-w-[24rem] !whitespace-normal [overflow-wrap:anywhere]">
                {labels.length ? labels.join('; ') : <span className="text-on-surface-muted">Nothing recorded yet</span>}
              </td>
              <td data-label="Actions">
                <span className="flex flex-wrap items-center gap-xs">
                  <Button variant="secondary" onClick={() => setEligibilityFor(teacher.id)} aria-label={`Subjects of ${teacher.name}`}>Subjects</Button>
                  <Button variant="quiet" onClick={() => setTeacherDialog({ teacher })} aria-label={`Edit ${teacher.name}`}>Edit</Button>
                  <Button variant="quiet" onClick={() => askArchive(teacher)} aria-label={`Archive ${teacher.name}`}>Archive</Button>
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </Table>

      {teacherDialog && <TeacherDialog teacher={teacherDialog.teacher} onClose={() => setTeacherDialog(null)} onSaved={saveTeacher} />}
      {eligibilityTeacher && (
        <EligibilityDialog teacher={eligibilityTeacher} subjects={subjects} grades={grades} onClose={() => setEligibilityFor(null)}
          onSaved={(items) => write(() => schoolApi.saveEligibility(eligibilityTeacher.id, items), `The subjects of ${eligibilityTeacher.name} were saved.`)} />
      )}
      {confirm && (
        <ConfirmAction title={confirm.title} message={confirm.message} confirmLabel="Archive teacher"
          onClose={() => setConfirm(null)} onConfirm={async () => { await confirm.run(); setConfirm(null); }} />
      )}
    </section>
  );
}
