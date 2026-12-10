import React, { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Plus } from 'lucide-react';
import { Badge, Button, EmptyState, Feedback, Field, Select, Table } from '../ledger.jsx';
import { Dialog } from '../ui.jsx';
import { schoolApi } from '../../school-api.js';
import { filterByText, periodsLabel, plural } from '../../lib/schoolSetup.js';
import { ConfirmAction, FormDialog, ListToolbar, NoMatches, SearchBox, SectionHeading, STACKED_TABLE, useSchoolWrite, useSubmit } from './SchoolShared.jsx';

const SPREAD_LABELS = { spread: 'Across week', allow_same_day: 'Same day ok' };

const allocated = (rows) => rows.reduce((total, row) => total + row.periodsPerWeek, 0);

function allocationText(used, slots) {
  if (used === slots) return 'The week is full.';
  return used < slots ? `${plural(slots - used, 'period')} free.` : `${plural(used - slots, 'period')} over the week.`;
}

function GradeList({ setup }) {
  const [search, setSearch] = useState('');
  const { year, grades, curriculum, summary } = setup;
  const slots = summary.weeklyLessonSlots;
  const rows = useMemo(() => grades.map((grade) => {
    const gradeRows = curriculum.filter((row) => row.gradeId === grade.id);
    return { grade, subjectCount: gradeRows.length, used: allocated(gradeRows) };
  }), [grades, curriculum]);
  const shown = filterByText(rows, search, [(row) => row.grade.name]);

  return (
    <section aria-labelledby="curriculum-grades-title" className="space-y-md">
      <SectionHeading id="curriculum-grades-title" title={`Curriculum · ${year.name}`}
        description={`Choose a grade to set its subjects and periods per week. The school week has ${plural(slots, 'lesson period')}.`} />
      <ListToolbar>
        <SearchBox label="Search grades" value={search} onChange={setSearch} placeholder="Grade name" />
      </ListToolbar>
      <Table caption={`Curriculum by grade in ${year.name}`} hideCaption className={STACKED_TABLE}>
        <thead>
          <tr>
            <th scope="col">Grade</th>
            <th scope="col">Subjects</th>
            <th scope="col">Periods</th>
            <th scope="col"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {!rows.length && (
            <tr>
              <td colSpan={4}>
                <EmptyState title="No grades yet" description="Add the school's grades before setting a curriculum."
                  action={<Link to="/school-setup/grades" className="ledger-button ledger-button--secondary">Add grades</Link>} />
              </td>
            </tr>
          )}
          {rows.length > 0 && !shown.length && <NoMatches columns={4} search={search} />}
          {shown.map(({ grade, subjectCount, used }) => (
            <tr key={grade.id}>
              <td data-label="Grade"><span className="font-semibold [overflow-wrap:anywhere]">{grade.name}</span></td>
              <td data-label="Subjects" className="ledger-measure">{subjectCount}</td>
              <td data-label="Periods" className="ledger-measure">{periodsLabel(used, slots)}</td>
              <td data-label="Actions">
                <Link to={`/school-setup/curriculum/${grade.id}`} className="ledger-button ledger-button--quiet"
                  aria-label={`Open curriculum of ${grade.name}`}>Open curriculum</Link>
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
    </section>
  );
}

function RowDialog({ row, subject, grade, available, onClose, onSaved }) {
  const [form, setForm] = useState(row
    ? { subjectId: row.subjectId, periodsPerWeek: String(row.periodsPerWeek), doublePeriodsPerWeek: String(row.doublePeriodsPerWeek), distribution: row.distribution }
    : { subjectId: available[0]?.id || '', periodsPerWeek: '', doublePeriodsPerWeek: '0', distribution: 'spread' });
  const { busy, error, submit } = useSubmit();
  const change = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }));
  const save = async () => {
    const body = {
      subjectId: form.subjectId,
      periodsPerWeek: Number(form.periodsPerWeek),
      doublePeriodsPerWeek: Number(form.doublePeriodsPerWeek || 0),
      distribution: form.distribution,
    };
    if (await submit(() => onSaved(body))) onClose();
  };
  const nothingToAdd = !row && !available.length;
  return (
    <FormDialog title={row ? `Edit ${subject.name} in ${grade.name}` : `Add subject to ${grade.name}`} submitLabel={row ? 'Save subject' : 'Add subject'}
      onClose={onClose} onSubmit={save} busy={busy} error={error} submitDisabled={nothingToAdd}>
      {nothingToAdd && (
        <Feedback tone="info">
          Every subject of the school is already in {grade.name}.{' '}
          <Link to="/school-setup/subjects" className="font-semibold underline">Add a subject</Link>
        </Feedback>
      )}
      {!row && !nothingToAdd && (
        <Select label="Subject" value={form.subjectId} required onChange={change('subjectId')}>
          {available.map((item) => <option key={item.id} value={item.id}>{item.name} ({item.code})</option>)}
        </Select>
      )}
      <Field type="number" label="Periods per week" value={form.periodsPerWeek} required min={1} max={60} step={1} inputMode="numeric"
        onChange={change('periodsPerWeek')} />
      <Field type="number" label="Double periods per week" value={form.doublePeriodsPerWeek} min={0} max={30} step={1} inputMode="numeric"
        hint="A double period uses two of the weekly periods. 6 periods with 1 double is one double and four singles."
        onChange={change('doublePeriodsPerWeek')} />
      <Select label="Spread over the week" value={form.distribution} onChange={change('distribution')}
        hint="Across week keeps single lessons on different days where possible.">
        <option value="spread">Across week</option>
        <option value="allow_same_day">Same day ok</option>
      </Select>
    </FormDialog>
  );
}

function BooksDialog({ row, subject, grade, readOnly, write, onClose }) {
  const emptyBook = { title: '', publisher: '' };
  const [form, setForm] = useState(emptyBook);
  const [editing, setEditing] = useState(null);
  const [removing, setRemoving] = useState(null);
  const { busy, error, submit } = useSubmit();
  const books = [...row.books].sort((a, b) => a.sortOrder - b.sortOrder);

  const save = async (event) => {
    event.preventDefault();
    const publisher = form.publisher.trim();
    // A new book leaves the optional publisher out; an edit sends null to clear it.
    const saved = await submit(() => (editing
      ? write(() => schoolApi.updateBook(editing.id, { title: form.title, publisher: publisher || null }), `${form.title.trim()} was saved.`)
      : write(() => schoolApi.createBook(row.id, publisher ? { title: form.title, publisher } : { title: form.title }), `${form.title.trim()} was added.`)));
    if (saved) {
      setForm(emptyBook);
      setEditing(null);
    }
  };

  return (
    <Dialog open onClose={onClose} title={`Books · ${subject.name} · ${grade.name}`} size="lg">
      <div className="grid gap-md">
        <p className="text-body-sm text-on-surface-variant">
          Books do not change the number of periods. {subject.name} keeps {plural(row.periodsPerWeek, 'period')} a week however many books are listed.
        </p>
        {books.length ? (
          <ul className="divide-y divide-border-subtle border-y border-border-subtle">
            {books.map((book) => (
              <li key={book.id} className="flex flex-wrap items-center justify-between gap-sm py-sm">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  <span className="block font-semibold text-on-surface">{book.title}</span>
                  <span className="block text-caption text-on-surface-muted">{book.publisher || 'No publisher recorded'}</span>
                </span>
                {!readOnly && (
                  <span className="flex flex-wrap items-center gap-xs">
                    <Button variant="quiet" onClick={() => { setEditing(book); setForm({ title: book.title, publisher: book.publisher || '' }); }}
                      aria-label={`Edit ${book.title}`}>Edit</Button>
                    <Button variant="quiet" onClick={() => setRemoving(book)} aria-label={`Remove ${book.title}`}>Remove</Button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        ) : <p className="text-body-sm text-on-surface-muted">No books listed for this subject.</p>}

        {!readOnly && (
          <form className="grid gap-md" onSubmit={save}>
            <div className="grid gap-md sm:grid-cols-2">
              <Field label="Book title" value={form.title} required maxLength={160} autoComplete="off"
                onChange={(event) => setForm((current) => ({ ...current, title: event.target.value }))} />
              <Field label="Publisher (optional)" value={form.publisher} maxLength={160} autoComplete="off"
                onChange={(event) => setForm((current) => ({ ...current, publisher: event.target.value }))} />
            </div>
            {error && <Feedback tone="error">{error}</Feedback>}
            <div className="flex flex-wrap gap-sm">
              <Button type="submit" variant="secondary" busy={busy}>{editing ? 'Save book' : 'Add book'}</Button>
              {editing && <Button variant="quiet" onClick={() => { setEditing(null); setForm(emptyBook); }}>Cancel edit</Button>}
            </div>
          </form>
        )}
        <div className="ledger-dialog-footer"><Button variant="secondary" onClick={onClose}>Done</Button></div>
      </div>
      {removing && (
        <ConfirmAction title={`Remove ${removing.title}?`} confirmLabel="Remove book"
          message={`${removing.title} is removed from ${subject.name} in ${grade.name}. The periods per week stay the same.`}
          onClose={() => setRemoving(null)}
          onConfirm={async () => {
            await write(() => schoolApi.deleteBook(removing.id), `${removing.title} was removed.`);
            if (editing?.id === removing.id) { setEditing(null); setForm(emptyBook); }
            setRemoving(null);
          }} />
      )}
    </Dialog>
  );
}

function GradeCurriculum({ setup, grade, readOnly, onChanged }) {
  const write = useSchoolWrite(onChanged);
  const [search, setSearch] = useState('');
  const [rowDialog, setRowDialog] = useState(null);
  const [booksRowId, setBooksRowId] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const { year, subjects, curriculum, summary } = setup;
  const slots = summary.weeklyLessonSlots;

  const rows = useMemo(() => curriculum.filter((row) => row.gradeId === grade.id)
    .map((row) => ({ row, subject: subjects.find((subject) => subject.id === row.subjectId) }))
    .filter((item) => item.subject)
    .sort((a, b) => a.subject.name.localeCompare(b.subject.name)), [curriculum, subjects, grade.id]);
  const used = allocated(rows.map((item) => item.row));
  const available = subjects.filter((subject) => !rows.some((item) => item.subject.id === subject.id))
    .sort((a, b) => a.name.localeCompare(b.name));
  const shown = filterByText(rows, search, [
    (item) => item.subject.name, (item) => item.subject.code, (item) => SPREAD_LABELS[item.row.distribution],
    (item) => item.row.books.map((book) => book.title).join(' '),
  ]);
  const booksItem = rows.find((item) => item.row.id === booksRowId);

  const saveRow = ({ subjectId, ...values }) => (rowDialog.item
    ? write(() => schoolApi.updateCurriculumRow(rowDialog.item.row.id, values), `${rowDialog.item.subject.name} was saved.`)
    : write(() => schoolApi.createCurriculumRow({ yearId: year.id, gradeId: grade.id, subjectId, ...values }), `The subject was added to ${grade.name}.`));

  const askRemove = ({ row, subject }) => setConfirm({
    title: `Remove ${subject.name} from ${grade.name}?`,
    message: `${subject.name} and its ${plural(row.books.length, 'book')} leave the curriculum of ${grade.name} in ${year.name}. A subject that still has a teacher assigned in a section is not removed; clear the assignment first.`,
    confirmLabel: 'Remove subject',
    run: () => write(() => schoolApi.deleteCurriculumRow(row.id), `${subject.name} was removed from ${grade.name}.`),
  });

  return (
    <section aria-labelledby="curriculum-grade-title" className="space-y-md">
      <Link to="/school-setup/curriculum" className="ledger-button ledger-button--quiet"><ArrowLeft aria-hidden="true" /> All grades</Link>
      <SectionHeading id="curriculum-grade-title" title={`Curriculum · ${grade.name} · ${year.name}`}
        description="Each row is one timetable requirement: a subject and its periods per week. All sections of the grade follow it.">
        <Button disabled={readOnly} onClick={() => setRowDialog({ item: null })}><Plus aria-hidden="true" /> Add subject</Button>
      </SectionHeading>

      <p className="text-body-sm text-on-surface">
        <span className="font-semibold">Allocated {periodsLabel(used, slots)} periods.</span>{' '}
        <span className="text-on-surface-variant">{allocationText(used, slots)}</span>
      </p>

      <ListToolbar>
        <SearchBox label="Search subjects in this grade" value={search} onChange={setSearch} placeholder="Subject, code or book" />
      </ListToolbar>

      <Table caption={`Curriculum of ${grade.name} in ${year.name}`} hideCaption className={STACKED_TABLE}>
        <thead>
          <tr>
            <th scope="col">Subject</th>
            <th scope="col">Periods/week</th>
            <th scope="col">Doubles</th>
            <th scope="col">Spread</th>
            <th scope="col">Books</th>
            <th scope="col"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {!rows.length && (
            <tr>
              <td colSpan={6}>
                <EmptyState title="No subjects yet" description={`Add the subjects ${grade.name} studies and how many periods a week each gets.`} />
              </td>
            </tr>
          )}
          {rows.length > 0 && !shown.length && <NoMatches columns={6} search={search} />}
          {shown.map((item) => (
            <tr key={item.row.id}>
              <td data-label="Subject">
                <span className="font-semibold [overflow-wrap:anywhere]">{item.subject.name}</span>{' '}
                <span className="font-mono text-caption text-on-surface-muted">{item.subject.code}</span>
              </td>
              <td data-label="Periods/week" className="ledger-measure">{item.row.periodsPerWeek}</td>
              <td data-label="Doubles" className="ledger-measure">{item.row.doublePeriodsPerWeek}</td>
              <td data-label="Spread"><Badge tone="neutral">{SPREAD_LABELS[item.row.distribution] || item.row.distribution}</Badge></td>
              <td data-label="Books" className="max-w-[20rem] !whitespace-normal [overflow-wrap:anywhere]">
                {item.row.books.length
                  ? [...item.row.books].sort((a, b) => a.sortOrder - b.sortOrder).map((book) => book.title).join('; ')
                  : <span className="text-on-surface-muted">None</span>}
              </td>
              <td data-label="Actions">
                <span className="flex flex-wrap items-center gap-xs">
                  <Button variant="quiet" disabled={readOnly} onClick={() => setRowDialog({ item })} aria-label={`Edit ${item.subject.name}`}>Edit</Button>
                  <Button variant="quiet" onClick={() => setBooksRowId(item.row.id)} aria-label={`Books of ${item.subject.name}`}>Books</Button>
                  <Button variant="quiet" disabled={readOnly} onClick={() => askRemove(item)} aria-label={`Remove ${item.subject.name}`}>Remove</Button>
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </Table>

      {rowDialog && (
        <RowDialog row={rowDialog.item?.row || null} subject={rowDialog.item?.subject || null} grade={grade} available={available}
          onClose={() => setRowDialog(null)} onSaved={saveRow} />
      )}
      {booksItem && (
        <BooksDialog row={booksItem.row} subject={booksItem.subject} grade={grade} readOnly={readOnly} write={write}
          onClose={() => setBooksRowId(null)} />
      )}
      {confirm && (
        <ConfirmAction title={confirm.title} message={confirm.message} confirmLabel={confirm.confirmLabel}
          onClose={() => setConfirm(null)} onConfirm={async () => { await confirm.run(); setConfirm(null); }} />
      )}
    </section>
  );
}

/** FR-SCHOOL-004 and FR-SCHOOL-005: subjects and weekly periods of one grade, with the books of each subject. */
export default function CurriculumPanel({ setup, readOnly, onChanged }) {
  const { gradeId } = useParams();
  if (!gradeId) return <GradeList setup={setup} />;
  const grade = setup.grades.find((item) => item.id === gradeId);
  if (!grade) {
    return (
      <EmptyState title="This grade was not found" description="It may have been deleted. Choose a grade from the list."
        action={<Link to="/school-setup/curriculum" className="ledger-button ledger-button--secondary">All grades</Link>} />
    );
  }
  return <GradeCurriculum key={grade.id} setup={setup} grade={grade} readOnly={readOnly} onChanged={onChanged} />;
}
