import React, { useState } from 'react';
import { Plus } from 'lucide-react';
import { Badge, Button, EmptyState, Feedback, Field, Table } from '../ledger.jsx';
import { useToast } from '../ui.jsx';
import { schoolApi } from '../../school-api.js';
import { filterByText, formatDate, yearStatusLabel } from '../../lib/schoolSetup.js';
import { ConfirmAction, FormDialog, ListToolbar, NoMatches, SearchBox, SectionHeading, STACKED_TABLE, useSchoolWrite, useSubmit } from './SchoolShared.jsx';

const STATUS_TONES = { draft: 'neutral', active: 'success', closed: 'info' };
const emptyDates = { name: '', startsOn: '', endsOn: '' };

function DateRangeFields({ form, setForm, nameLabel, nameHint }) {
  const change = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }));
  return (
    <>
      <Field label={nameLabel} hint={nameHint} value={form.name} onChange={change('name')} required maxLength={80} autoComplete="off" />
      <div className="grid gap-md sm:grid-cols-2">
        <Field type="date" label="Starts on" value={form.startsOn} onChange={change('startsOn')} required />
        <Field type="date" label="Ends on" value={form.endsOn} onChange={change('endsOn')} required min={form.startsOn || undefined} />
      </div>
    </>
  );
}

/** Shown instead of the setup areas while the school has no year at all. */
export function FirstYearForm({ onCreated }) {
  const toast = useToast();
  const [form, setForm] = useState(emptyDates);
  const { busy, error, submit } = useSubmit();
  const create = (event) => {
    event.preventDefault();
    submit(async () => {
      const { year } = await schoolApi.createYear(form);
      toast.success(`${year.name} was created as a draft.`);
      onCreated(year.id);
    });
  };
  return (
    <section aria-labelledby="first-year-title" className="flat-card max-w-xl space-y-md p-lg">
      <div>
        <h2 id="first-year-title" className="text-headline-md text-on-surface">Create the first school year</h2>
        <p className="mt-xs text-body-sm text-on-surface-variant">
          Grades, subjects and bell times are set up inside a school year. The year starts as a draft with a regular Monday to Friday bell schedule that you can change.
        </p>
      </div>
      <form className="grid gap-md" onSubmit={create}>
        <DateRangeFields form={form} setForm={setForm} nameLabel="Year name" nameHint="For example 2026–27" />
        {error && <Feedback tone="error">{error}</Feedback>}
        <div><Button type="submit" busy={busy}>Create school year</Button></div>
      </form>
    </section>
  );
}

function YearDialog({ year, onClose, onSaved }) {
  const [form, setForm] = useState(year ? { name: year.name, startsOn: year.startsOn, endsOn: year.endsOn } : emptyDates);
  const { busy, error, submit } = useSubmit();
  const save = async () => {
    if (await submit(() => onSaved(form))) onClose();
  };
  return (
    <FormDialog title={year ? `Edit ${year.name}` : 'Add school year'} submitLabel={year ? 'Save year' : 'Add year'}
      onClose={onClose} onSubmit={save} busy={busy} error={error}>
      <DateRangeFields form={form} setForm={setForm} nameLabel="Year name" nameHint="For example 2026–27" />
    </FormDialog>
  );
}

function TermDialog({ term, year, onClose, onSaved }) {
  const [form, setForm] = useState(term ? { name: term.name, startsOn: term.startsOn, endsOn: term.endsOn } : emptyDates);
  const { busy, error, submit } = useSubmit();
  const save = async () => {
    if (await submit(() => onSaved(form))) onClose();
  };
  return (
    <FormDialog title={term ? `Edit ${term.name}` : `Add term to ${year.name}`} submitLabel={term ? 'Save term' : 'Add term'}
      onClose={onClose} onSubmit={save} busy={busy} error={error}>
      <p className="text-body-sm text-on-surface-variant">
        A term lies inside {formatDate(year.startsOn)} to {formatDate(year.endsOn)} and does not overlap another term.
      </p>
      <DateRangeFields form={form} setForm={setForm} nameLabel="Term name" nameHint="For example Term 1" />
    </FormDialog>
  );
}

/** FR-SCHOOL-001: school years, their status and the terms of the year being viewed. */
export default function YearTermsPanel({ setup, readOnly, onChanged, onSelectYear }) {
  const toast = useToast();
  const write = useSchoolWrite(onChanged);
  const [yearSearch, setYearSearch] = useState('');
  const [termSearch, setTermSearch] = useState('');
  const [yearDialog, setYearDialog] = useState(null); // { year } | { year: null }
  const [termDialog, setTermDialog] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const { year: current, years, terms } = setup;

  const shownYears = filterByText(years, yearSearch, ['name', 'startsOn', 'endsOn', (year) => yearStatusLabel(year.status)]);
  const orderedTerms = [...terms].sort((a, b) => a.ordinal - b.ordinal);
  const shownTerms = filterByText(orderedTerms, termSearch, ['name', 'startsOn', 'endsOn']);

  const saveYear = async (form) => {
    if (yearDialog.year) {
      await write(() => schoolApi.updateYear(yearDialog.year.id, form), `${form.name.trim()} was saved.`);
      return;
    }
    const { year } = await schoolApi.createYear(form);
    toast.success(`${year.name} was added as a draft.`);
    onSelectYear(year.id);
  };

  const saveTerm = (form) => (termDialog.term
    ? write(() => schoolApi.updateTerm(termDialog.term.id, form), `${form.name.trim()} was saved.`)
    : write(() => schoolApi.createTerm(current.id, form), `${form.name.trim()} was added to ${current.name}.`));

  const askStart = (year) => setConfirm({
    title: `Start ${year.name}?`,
    message: `${year.name} becomes the active school year. Only one year can be active, and a started year can no longer be deleted.`,
    confirmLabel: 'Start this year',
    variant: 'primary',
    run: () => write(() => schoolApi.updateYear(year.id, { status: 'active' }), `${year.name} is now the active year.`),
  });

  const askClose = (year) => setConfirm({
    title: `Close ${year.name}?`,
    message: `Closing ${year.name} makes its terms, sections, curriculum, school week and teacher assignments read-only. It cannot be reopened.`,
    confirmLabel: 'Close this year',
    run: () => write(() => schoolApi.updateYear(year.id, { status: 'closed' }), `${year.name} is closed.`),
  });

  const askDeleteYear = (year) => setConfirm({
    title: `Delete ${year.name}?`,
    message: `This also removes the terms, sections, curriculum, books, teacher assignments and school week of ${year.name}. It cannot be undone.`,
    confirmLabel: 'Delete year',
    run: async () => {
      await schoolApi.deleteYear(year.id);
      toast.success(`${year.name} was deleted.`);
      // Reload on the server's default year when the deleted year was the one on screen.
      onSelectYear(year.id === current.id ? '' : current.id);
    },
  });

  const askDeleteTerm = (term) => setConfirm({
    title: `Delete ${term.name}?`,
    message: `${term.name} is removed from ${current.name}. It cannot be undone.`,
    confirmLabel: 'Delete term',
    run: () => write(() => schoolApi.deleteTerm(term.id), `${term.name} was deleted.`),
  });

  return (
    <div className="space-y-xl">
      <section aria-labelledby="school-years-title" className="space-y-md">
        <SectionHeading id="school-years-title" title="School years"
          description="A year starts as a draft, is started once, and is closed when it ends. Years do not overlap.">
          <Button onClick={() => setYearDialog({ year: null })}><Plus aria-hidden="true" /> Add school year</Button>
        </SectionHeading>
        <ListToolbar>
          <SearchBox label="Search school years" value={yearSearch} onChange={setYearSearch} placeholder="Name, date or status" />
        </ListToolbar>
        <Table caption="School years" hideCaption className={STACKED_TABLE}>
          <thead>
            <tr>
              <th scope="col">Year</th>
              <th scope="col">Starts</th>
              <th scope="col">Ends</th>
              <th scope="col">Status</th>
              <th scope="col"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {!shownYears.length && <NoMatches columns={5} search={yearSearch} />}
            {shownYears.map((year) => (
              <tr key={year.id}>
                <td data-label="Year">
                  <span className="font-semibold [overflow-wrap:anywhere]">{year.name}</span>
                  {year.id === current.id && <span className="ml-sm text-caption text-on-surface-muted">Shown now</span>}
                </td>
                <td data-label="Starts">{formatDate(year.startsOn)}</td>
                <td data-label="Ends">{formatDate(year.endsOn)}</td>
                <td data-label="Status"><Badge tone={STATUS_TONES[year.status] || 'neutral'}>{yearStatusLabel(year.status)}</Badge></td>
                <td data-label="Actions">
                  <span className="flex flex-wrap items-center gap-xs">
                    {year.id !== current.id && (
                      <Button variant="quiet" onClick={() => onSelectYear(year.id)} aria-label={`Show ${year.name}`}>Show</Button>
                    )}
                    {year.status !== 'closed' && (
                      <Button variant="quiet" onClick={() => setYearDialog({ year })} aria-label={`Edit ${year.name}`}>Edit</Button>
                    )}
                    {year.status === 'draft' && (
                      <Button variant="secondary" onClick={() => askStart(year)} aria-label={`Start this year: ${year.name}`}>Start this year</Button>
                    )}
                    {year.status === 'active' && (
                      <Button variant="secondary" onClick={() => askClose(year)} aria-label={`Close this year: ${year.name}`}>Close this year</Button>
                    )}
                    {year.status === 'draft' && (
                      <Button variant="quiet" onClick={() => askDeleteYear(year)} aria-label={`Delete ${year.name}`}>Delete</Button>
                    )}
                    {year.status === 'closed' && <span className="text-on-surface-muted">Read-only</span>}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      </section>

      <section aria-labelledby="school-terms-title" className="space-y-md">
        <SectionHeading id="school-terms-title" title={`Terms of ${current.name}`}
          description={`${formatDate(current.startsOn)} to ${formatDate(current.endsOn)}. Terms are numbered by their start date.`}>
          <Button variant="secondary" disabled={readOnly} onClick={() => setTermDialog({ term: null })}><Plus aria-hidden="true" /> Add term</Button>
        </SectionHeading>
        <ListToolbar>
          <SearchBox label="Search terms" value={termSearch} onChange={setTermSearch} placeholder="Name or date" />
        </ListToolbar>
        <Table caption={`Terms of ${current.name}`} hideCaption className={STACKED_TABLE}>
          <thead>
            <tr>
              <th scope="col">No.</th>
              <th scope="col">Term</th>
              <th scope="col">Starts</th>
              <th scope="col">Ends</th>
              <th scope="col"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {!orderedTerms.length && (
              <tr>
                <td colSpan={5}>
                  <EmptyState title="No terms yet" description={`Add the terms of ${current.name}, for example Term 1 and Term 2.`} />
                </td>
              </tr>
            )}
            {orderedTerms.length > 0 && !shownTerms.length && <NoMatches columns={5} search={termSearch} />}
            {shownTerms.map((term) => (
              <tr key={term.id}>
                <td data-label="No." className="ledger-measure">{term.ordinal}</td>
                <td data-label="Term"><span className="font-semibold [overflow-wrap:anywhere]">{term.name}</span></td>
                <td data-label="Starts">{formatDate(term.startsOn)}</td>
                <td data-label="Ends">{formatDate(term.endsOn)}</td>
                <td data-label="Actions">
                  <span className="flex flex-wrap items-center gap-xs">
                    <Button variant="quiet" disabled={readOnly} onClick={() => setTermDialog({ term })} aria-label={`Edit ${term.name}`}>Edit</Button>
                    <Button variant="quiet" disabled={readOnly} onClick={() => askDeleteTerm(term)} aria-label={`Delete ${term.name}`}>Delete</Button>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      </section>

      {yearDialog && <YearDialog year={yearDialog.year} onClose={() => setYearDialog(null)} onSaved={saveYear} />}
      {termDialog && <TermDialog term={termDialog.term} year={current} onClose={() => setTermDialog(null)} onSaved={saveTerm} />}
      {confirm && (
        <ConfirmAction title={confirm.title} message={confirm.message} confirmLabel={confirm.confirmLabel} variant={confirm.variant}
          onClose={() => setConfirm(null)} onConfirm={async () => { await confirm.run(); setConfirm(null); }} />
      )}
    </div>
  );
}
