import React, { useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import { Button, EmptyState, Field, Table } from '../ledger.jsx';
import { schoolApi } from '../../school-api.js';
import { filterByText } from '../../lib/schoolSetup.js';
import { ConfirmAction, FormDialog, ListToolbar, NoMatches, SearchBox, SectionHeading, STACKED_TABLE, useSchoolWrite, useSubmit } from './SchoolShared.jsx';

function SubjectDialog({ subject, onClose, onSaved }) {
  const [form, setForm] = useState(subject ? { name: subject.name, code: subject.code } : { name: '', code: '' });
  const { busy, error, submit } = useSubmit();
  const save = async () => {
    if (await submit(() => onSaved(form))) onClose();
  };
  return (
    <FormDialog title={subject ? `Edit ${subject.name}` : 'Add subject'} submitLabel={subject ? 'Save subject' : 'Add subject'}
      onClose={onClose} onSubmit={save} busy={busy} error={error}>
      <Field label="Subject name" hint="For example General Science" value={form.name} required maxLength={80} autoComplete="off"
        onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} />
      <Field label="Code" hint="1 to 12 letters, digits or hyphens, for example SCI" value={form.code} required maxLength={12}
        pattern="[A-Za-z0-9\-]+" autoComplete="off" autoCapitalize="characters"
        onChange={(event) => setForm((current) => ({ ...current, code: event.target.value }))} />
    </FormDialog>
  );
}

/** FR-SCHOOL-003: subjects of the school. A subject is not tied to a grade; the curriculum places it. */
export default function SubjectsPanel({ setup, onChanged }) {
  const write = useSchoolWrite(onChanged);
  const [search, setSearch] = useState('');
  const [dialog, setDialog] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const { year, subjects, grades, curriculum } = setup;

  const rows = useMemo(() => [...subjects].sort((a, b) => a.name.localeCompare(b.name)).map((subject) => ({
    subject,
    gradeNames: grades.filter((grade) => curriculum.some((row) => row.subjectId === subject.id && row.gradeId === grade.id)).map((grade) => grade.name),
  })), [subjects, grades, curriculum]);

  const shown = filterByText(rows, search, [(row) => row.subject.name, (row) => row.subject.code, (row) => row.gradeNames.join(' ')]);

  const save = (form) => (dialog.subject
    ? write(() => schoolApi.updateSubject(dialog.subject.id, form), `${form.name.trim()} was saved.`)
    : write(() => schoolApi.createSubject(form), `${form.name.trim()} was added.`));

  const askDelete = (subject) => setConfirm({
    title: `Delete ${subject.name}?`,
    message: `${subject.name} is deleted only if nothing uses it. If a grade's curriculum or a teacher's subjects still refer to it, you are told what to remove first.`,
    confirmLabel: 'Delete subject',
    run: () => write(() => schoolApi.deleteSubject(subject.id), `${subject.name} was deleted.`),
  });

  return (
    <section aria-labelledby="school-subjects-title" className="space-y-md">
      <SectionHeading id="school-subjects-title" title="Subjects"
        description="Each subject is listed once for the whole school. How many periods a grade gets is set under Curriculum.">
        <Button onClick={() => setDialog({ subject: null })}><Plus aria-hidden="true" /> Add subject</Button>
      </SectionHeading>
      <ListToolbar>
        <SearchBox label="Search subjects" value={search} onChange={setSearch} placeholder="Name, code or grade" />
      </ListToolbar>
      <Table caption="Subjects" hideCaption className={STACKED_TABLE}>
        <thead>
          <tr>
            <th scope="col">Code</th>
            <th scope="col">Subject</th>
            <th scope="col">Taught in {year.name}</th>
            <th scope="col"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {!rows.length && (
            <tr>
              <td colSpan={4}>
                <EmptyState title="No subjects yet" description="Add the subjects the school teaches, each with a short code." />
              </td>
            </tr>
          )}
          {rows.length > 0 && !shown.length && <NoMatches columns={4} search={search} />}
          {shown.map(({ subject, gradeNames }) => (
            <tr key={subject.id}>
              <td data-label="Code"><span className="font-mono">{subject.code}</span></td>
              <td data-label="Subject"><span className="font-semibold [overflow-wrap:anywhere]">{subject.name}</span></td>
              <td data-label={`Taught in ${year.name}`} className="!whitespace-normal">
                {gradeNames.length ? gradeNames.join(', ') : <span className="text-on-surface-muted">No grade this year</span>}
              </td>
              <td data-label="Actions">
                <span className="flex flex-wrap items-center gap-xs">
                  <Button variant="quiet" onClick={() => setDialog({ subject })} aria-label={`Edit ${subject.name}`}>Edit</Button>
                  <Button variant="quiet" onClick={() => askDelete(subject)} aria-label={`Delete ${subject.name}`}>Delete</Button>
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </Table>

      {dialog && <SubjectDialog subject={dialog.subject} onClose={() => setDialog(null)} onSaved={save} />}
      {confirm && (
        <ConfirmAction title={confirm.title} message={confirm.message} confirmLabel={confirm.confirmLabel}
          onClose={() => setConfirm(null)} onConfirm={async () => { await confirm.run(); setConfirm(null); }} />
      )}
    </section>
  );
}
