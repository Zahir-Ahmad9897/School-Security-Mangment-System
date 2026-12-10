import React, { useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import { Button, EmptyState, Field, Select, Table } from '../ledger.jsx';
import { schoolApi } from '../../school-api.js';
import { filterByText, plural } from '../../lib/schoolSetup.js';
import { ConfirmAction, FormDialog, ListToolbar, NoMatches, SearchBox, SectionHeading, STACKED_TABLE, useSchoolWrite, useSubmit } from './SchoolShared.jsx';

const byName = (a, b) => a.localeCompare(b, undefined, { numeric: true });

function GradeDialog({ grade, onClose, onSaved }) {
  const [form, setForm] = useState(grade ? { name: grade.name, level: String(grade.level) } : { name: '', level: '' });
  const { busy, error, submit } = useSubmit();
  const save = async () => {
    if (await submit(() => onSaved({ name: form.name, level: Number(form.level) }))) onClose();
  };
  return (
    <FormDialog title={grade ? `Edit ${grade.name}` : 'Add grade'} submitLabel={grade ? 'Save grade' : 'Add grade'}
      onClose={onClose} onSubmit={save} busy={busy} error={error}>
      <Field label="Grade name" hint="For example Grade 6 or Nursery" value={form.name} required maxLength={80} autoComplete="off"
        onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} />
      <Field type="number" label="Level" value={form.level} required min={-5} max={20} step={1} inputMode="numeric"
        hint="A whole number that orders the grades and sets teacher grade ranges. Use 0 or below for pre-school classes."
        onChange={(event) => setForm((current) => ({ ...current, level: event.target.value }))} />
    </FormDialog>
  );
}

function SectionDialog({ section, grades, yearName, onClose, onSaved }) {
  const [form, setForm] = useState({ gradeId: section ? section.gradeId : grades[0]?.id || '', name: section ? section.name : '' });
  const { busy, error, submit } = useSubmit();
  const save = async () => {
    if (await submit(() => onSaved(form))) onClose();
  };
  return (
    <FormDialog title={section ? `Rename section ${section.name}` : `Add section to ${yearName}`} submitLabel={section ? 'Save section' : 'Add section'}
      onClose={onClose} onSubmit={save} busy={busy} error={error}>
      {!section && (
        <Select label="Grade" value={form.gradeId} required onChange={(event) => setForm((current) => ({ ...current, gradeId: event.target.value }))}>
          {grades.map((grade) => <option key={grade.id} value={grade.id}>{grade.name}</option>)}
        </Select>
      )}
      <Field label="Section name" hint="For example A or Blue" value={form.name} required maxLength={80} autoComplete="off"
        onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} />
    </FormDialog>
  );
}

/** FR-SCHOOL-002: grades of the school and the sections of each grade in the year being viewed. */
export default function GradesSectionsPanel({ setup, readOnly, onChanged }) {
  const write = useSchoolWrite(onChanged);
  const [gradeSearch, setGradeSearch] = useState('');
  const [sectionSearch, setSectionSearch] = useState('');
  const [gradeDialog, setGradeDialog] = useState(null);
  const [sectionDialog, setSectionDialog] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const { year, grades, sections, assignments } = setup;

  const gradeRows = useMemo(() => grades.map((grade) => ({
    grade,
    sectionNames: sections.filter((section) => section.gradeId === grade.id).map((section) => section.name).sort(byName),
  })), [grades, sections]);

  const sectionRows = useMemo(() => sections.map((section) => ({
    section,
    grade: grades.find((grade) => grade.id === section.gradeId),
    assignmentCount: assignments.filter((assignment) => assignment.sectionId === section.id && assignment.teacherId).length,
  })).filter((row) => row.grade)
    .sort((a, b) => a.grade.level - b.grade.level || byName(a.section.name, b.section.name)), [sections, grades, assignments]);

  const shownGrades = filterByText(gradeRows, gradeSearch, [(row) => row.grade.name, (row) => `level ${row.grade.level}`, (row) => row.sectionNames.join(' ')]);
  const shownSections = filterByText(sectionRows, sectionSearch, [(row) => row.grade.name, (row) => row.section.name]);

  const saveGrade = (body) => (gradeDialog.grade
    ? write(() => schoolApi.updateGrade(gradeDialog.grade.id, body), `${body.name.trim()} was saved.`)
    : write(() => schoolApi.createGrade(body), `${body.name.trim()} was added.`));

  const saveSection = (form) => (sectionDialog.section
    ? write(() => schoolApi.updateSection(sectionDialog.section.id, { name: form.name }), `Section ${form.name.trim()} was saved.`)
    : write(() => schoolApi.createSection({ yearId: year.id, gradeId: form.gradeId, name: form.name }), `Section ${form.name.trim()} was added.`));

  const askDeleteGrade = (grade) => setConfirm({
    title: `Delete ${grade.name}?`,
    message: `${grade.name} is deleted only if nothing uses it. If a section or a subject of any year still refers to it, you are told what to remove first.`,
    confirmLabel: 'Delete grade',
    run: () => write(() => schoolApi.deleteGrade(grade.id), `${grade.name} was deleted.`),
  });

  const askDeleteSection = ({ section, grade, assignmentCount }) => setConfirm({
    title: `Delete ${grade.name} section ${section.name}?`,
    message: assignmentCount
      ? `This also removes the ${plural(assignmentCount, 'teacher assignment')} of this section. It cannot be undone.`
      : 'This section has no teacher assignments. Deleting it cannot be undone.',
    confirmLabel: 'Delete section',
    run: () => write(() => schoolApi.deleteSection(section.id), `${grade.name} section ${section.name} was deleted.`),
  });

  return (
    <div className="space-y-xl">
      <section aria-labelledby="school-grades-title" className="space-y-md">
        <SectionHeading id="school-grades-title" title="Grades"
          description="Grades belong to the school, not to one year. The level orders them and is used for teacher grade ranges.">
          <Button onClick={() => setGradeDialog({ grade: null })}><Plus aria-hidden="true" /> Add grade</Button>
        </SectionHeading>
        <ListToolbar>
          <SearchBox label="Search grades" value={gradeSearch} onChange={setGradeSearch} placeholder="Grade, level or section" />
        </ListToolbar>
        <Table caption="Grades" hideCaption className={STACKED_TABLE}>
          <thead>
            <tr>
              <th scope="col">Level</th>
              <th scope="col">Grade</th>
              <th scope="col">Sections in {year.name}</th>
              <th scope="col"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {!gradeRows.length && (
              <tr>
                <td colSpan={4}>
                  <EmptyState title="No grades yet" description="Add each grade the school teaches, for example Grade 6 with level 6." />
                </td>
              </tr>
            )}
            {gradeRows.length > 0 && !shownGrades.length && <NoMatches columns={4} search={gradeSearch} />}
            {shownGrades.map(({ grade, sectionNames }) => (
              <tr key={grade.id}>
                <td data-label="Level" className="ledger-measure">{grade.level}</td>
                <td data-label="Grade"><span className="font-semibold [overflow-wrap:anywhere]">{grade.name}</span></td>
                <td data-label={`Sections in ${year.name}`} className="!whitespace-normal">
                  {sectionNames.length ? sectionNames.join(', ') : <span className="text-on-surface-muted">None</span>}
                </td>
                <td data-label="Actions">
                  <span className="flex flex-wrap items-center gap-xs">
                    <Button variant="quiet" onClick={() => setGradeDialog({ grade })} aria-label={`Edit ${grade.name}`}>Edit</Button>
                    <Button variant="quiet" onClick={() => askDeleteGrade(grade)} aria-label={`Delete ${grade.name}`}>Delete</Button>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      </section>

      <section aria-labelledby="school-sections-title" className="space-y-md">
        <SectionHeading id="school-sections-title" title={`Sections in ${year.name}`}
          description="A section is one class group of a grade in this year. All sections of a grade study the same subjects.">
          <Button variant="secondary" disabled={readOnly || !grades.length} onClick={() => setSectionDialog({ section: null })}>
            <Plus aria-hidden="true" /> Add section
          </Button>
        </SectionHeading>
        <ListToolbar>
          <SearchBox label="Search sections" value={sectionSearch} onChange={setSectionSearch} placeholder="Grade or section" />
        </ListToolbar>
        <Table caption={`Sections in ${year.name}`} hideCaption className={STACKED_TABLE}>
          <thead>
            <tr>
              <th scope="col">Grade</th>
              <th scope="col">Section</th>
              <th scope="col">Teachers assigned</th>
              <th scope="col"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {!sectionRows.length && (
              <tr>
                <td colSpan={4}>
                  <EmptyState title={`No sections in ${year.name}`}
                    description={grades.length ? 'Add at least one section to each grade that is taught this year.' : 'Add a grade first, then its sections.'} />
                </td>
              </tr>
            )}
            {sectionRows.length > 0 && !shownSections.length && <NoMatches columns={4} search={sectionSearch} />}
            {shownSections.map((row) => (
              <tr key={row.section.id}>
                <td data-label="Grade">{row.grade.name}</td>
                <td data-label="Section"><span className="font-semibold [overflow-wrap:anywhere]">{row.section.name}</span></td>
                <td data-label="Teachers assigned" className="ledger-measure">{row.assignmentCount}</td>
                <td data-label="Actions">
                  <span className="flex flex-wrap items-center gap-xs">
                    <Button variant="quiet" disabled={readOnly} onClick={() => setSectionDialog({ section: row.section })}
                      aria-label={`Rename ${row.grade.name} section ${row.section.name}`}>Rename</Button>
                    <Button variant="quiet" disabled={readOnly} onClick={() => askDeleteSection(row)}
                      aria-label={`Delete ${row.grade.name} section ${row.section.name}`}>Delete</Button>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      </section>

      {gradeDialog && <GradeDialog grade={gradeDialog.grade} onClose={() => setGradeDialog(null)} onSaved={saveGrade} />}
      {sectionDialog && (
        <SectionDialog section={sectionDialog.section} grades={grades} yearName={year.name}
          onClose={() => setSectionDialog(null)} onSaved={saveSection} />
      )}
      {confirm && (
        <ConfirmAction title={confirm.title} message={confirm.message} confirmLabel={confirm.confirmLabel}
          onClose={() => setConfirm(null)} onConfirm={async () => { await confirm.run(); setConfirm(null); }} />
      )}
    </div>
  );
}
