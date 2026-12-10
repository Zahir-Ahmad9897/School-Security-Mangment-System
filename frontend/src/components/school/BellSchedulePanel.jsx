import React, { useMemo, useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Button, EmptyState, Feedback, Field, Select, Table } from '../ledger.jsx';
import { schoolApi } from '../../school-api.js';
import { filterByText, minutesBetween, plural, weekdayName } from '../../lib/schoolSetup.js';
import { ConfirmAction, FormDialog, ListToolbar, NoMatches, SearchBox, SectionHeading, STACKED_TABLE, useSchoolWrite, useSubmit } from './SchoolShared.jsx';

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7];
const MAX_PERIODS = 16;

const lessonCount = (template) => (template ? template.periods.filter((period) => period.kind === 'lesson').length : 0);
const weekKey = (weekDays) => weekDays.map((day) => `${day.weekday}:${day.templateId || ''}`).join('|');

function draftFrom(weekDays) {
  return Object.fromEntries(WEEKDAYS.map((weekday) => [weekday, weekDays.find((day) => day.weekday === weekday)?.templateId || '']));
}

function SchoolWeek({ setup, readOnly, write }) {
  const { year, weekDays, bellTemplates } = setup;
  const saved = useMemo(() => draftFrom(weekDays), [weekDays]);
  const [draft, setDraft] = useState(saved);
  const { busy, error, submit } = useSubmit();
  // Start again from the saved week when it changes (another year, or after a save), without losing focus.
  const savedKey = `${year.id}/${weekKey(weekDays)}`;
  const [basis, setBasis] = useState(savedKey);
  if (basis !== savedKey) {
    setBasis(savedKey);
    setDraft(saved);
  }

  const templateOf = (templateId) => bellTemplates.find((template) => template.id === templateId);
  const total = WEEKDAYS.reduce((sum, weekday) => sum + lessonCount(templateOf(draft[weekday])), 0);
  const changed = WEEKDAYS.some((weekday) => draft[weekday] !== saved[weekday]);

  const save = (event) => {
    event.preventDefault();
    const days = WEEKDAYS.map((weekday) => ({ weekday, templateId: draft[weekday] || null }));
    submit(() => write(() => schoolApi.saveWeek(year.id, days), `The school week of ${year.name} was saved.`));
  };

  return (
    <section aria-labelledby="school-week-title" className="space-y-md">
      <SectionHeading id="school-week-title" title={`School week of ${year.name}`}
        description="Choose the bell template of each weekday. A day with no template has no school." />
      <form className="grid gap-md" onSubmit={save}>
        <div className="grid gap-md sm:grid-cols-2 lg:grid-cols-4">
          {WEEKDAYS.map((weekday) => (
            <Select key={weekday} label={weekdayName(weekday)} value={draft[weekday]} disabled={readOnly}
              hint={draft[weekday] ? plural(lessonCount(templateOf(draft[weekday])), 'lesson period') : 'No lessons'}
              onChange={(event) => setDraft((current) => ({ ...current, [weekday]: event.target.value }))}>
              <option value="">No school</option>
              {bellTemplates.map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}
            </Select>
          ))}
        </div>
        <p className="text-body-sm text-on-surface">
          <span className="font-semibold">This week has {plural(total, 'lesson period')}.</span>{' '}
          {changed && <span className="text-on-surface-variant">Not saved yet.</span>}
        </p>
        {error && <Feedback tone="error">{error}</Feedback>}
        <div><Button type="submit" busy={busy} disabled={readOnly || !changed}>Save school week</Button></div>
      </form>
    </section>
  );
}

function TemplateDialog({ template, onClose, onSaved }) {
  const nextKey = useRef(0);
  const withKey = (period) => ({ ...period, key: ++nextKey.current });
  const [name, setName] = useState(template ? template.name : '');
  const [periods, setPeriods] = useState(() => (template
    ? [...template.periods].sort((a, b) => a.ordinal - b.ordinal).map(({ kind, name: periodName, startsAt, endsAt }) => withKey({ kind, name: periodName, startsAt, endsAt }))
    : [withKey({ kind: 'lesson', name: 'Period 1', startsAt: '', endsAt: '' })]));
  const { busy, error, submit } = useSubmit();

  const change = (key, field) => (event) => setPeriods((current) => current.map((period) => (period.key === key ? { ...period, [field]: event.target.value } : period)));
  const addPeriod = () => setPeriods((current) => [...current, withKey({
    kind: 'lesson',
    name: `Period ${current.filter((period) => period.kind === 'lesson').length + 1}`,
    startsAt: current.at(-1)?.endsAt || '',
    endsAt: '',
  })]);
  const save = async () => {
    const body = { name, periods: periods.map(({ kind, name: periodName, startsAt, endsAt }) => ({ kind, name: periodName, startsAt, endsAt })) };
    if (await submit(() => onSaved(body))) onClose();
  };

  return (
    <FormDialog title={template ? `Edit ${template.name}` : 'Add bell template'} submitLabel={template ? 'Save template' : 'Add template'} size="lg"
      onClose={onClose} onSubmit={save} busy={busy} error={error}>
      <Field label="Template name" hint="For example Regular day or Friday" value={name} required maxLength={80} autoComplete="off"
        onChange={(event) => setName(event.target.value)} />
      <p className="text-body-sm text-on-surface-variant">
        Periods are saved in time order and may not overlap; one may start the minute another ends. A lesson is 20 to 120 minutes.
      </p>
      <ol className="grid gap-md">
        {periods.map((period, index) => {
          const length = minutesBetween(period.startsAt, period.endsAt);
          return (
            <li key={period.key}>
              <fieldset className="grid gap-sm border-t border-border-subtle pt-sm sm:grid-cols-[8rem_minmax(0,1fr)_7.5rem_7.5rem_auto] sm:items-start">
                <legend className="sr-only">Period row {index + 1}</legend>
                <Select label="Kind" value={period.kind} onChange={change(period.key, 'kind')}>
                  <option value="lesson">Lesson</option>
                  <option value="break">Break</option>
                </Select>
                <Field label="Name" value={period.name} required maxLength={80} autoComplete="off" onChange={change(period.key, 'name')} />
                <Field type="time" label="From" value={period.startsAt} required onChange={change(period.key, 'startsAt')} />
                <Field type="time" label="To" value={period.endsAt} required onChange={change(period.key, 'endsAt')}
                  hint={length === null ? undefined : `${length} min`} />
                <div className="sm:pt-lg">
                  <Button variant="quiet" disabled={periods.length === 1} aria-label={`Remove row ${index + 1}, ${period.name || 'unnamed'}`}
                    onClick={() => setPeriods((current) => current.filter((item) => item.key !== period.key))}>
                    <Trash2 aria-hidden="true" /> <span className="sm:sr-only">Remove</span>
                  </Button>
                </div>
              </fieldset>
            </li>
          );
        })}
      </ol>
      <div>
        <Button variant="secondary" disabled={periods.length >= MAX_PERIODS} onClick={addPeriod}><Plus aria-hidden="true" /> Add period</Button>
        {periods.length >= MAX_PERIODS && <p className="mt-xs text-caption text-on-surface-muted">A template holds at most {MAX_PERIODS} periods.</p>}
      </div>
    </FormDialog>
  );
}

function BellTemplates({ setup, write }) {
  const [search, setSearch] = useState('');
  const [dialog, setDialog] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const { year, bellTemplates, weekDays } = setup;

  const rows = useMemo(() => bellTemplates.map((template) => {
    const ordered = [...template.periods].sort((a, b) => a.ordinal - b.ordinal);
    return {
      template,
      lessons: lessonCount(template),
      breaks: ordered.length - lessonCount(template),
      hours: ordered.length ? `${ordered[0].startsAt}–${ordered.at(-1).endsAt}` : '',
      usedOn: weekDays.filter((day) => day.templateId === template.id).map((day) => weekdayName(day.weekday)),
    };
  }), [bellTemplates, weekDays]);
  const shown = filterByText(rows, search, [(row) => row.template.name, (row) => row.usedOn.join(' '), 'hours']);

  const save = (body) => (dialog.template
    ? write(() => schoolApi.saveBellTemplate(dialog.template.id, body), `${body.name.trim()} was saved.`)
    : write(() => schoolApi.createBellTemplate(body), `${body.name.trim()} was added.`));

  const askDelete = (template) => setConfirm({
    title: `Delete ${template.name}?`,
    message: `${template.name} and its periods are deleted. A template that a weekday of any year still uses is not deleted; choose another template for that day first.`,
    confirmLabel: 'Delete template',
    run: () => write(() => schoolApi.deleteBellTemplate(template.id), `${template.name} was deleted.`),
  });

  return (
    <section aria-labelledby="bell-templates-title" className="space-y-md">
      <SectionHeading id="bell-templates-title" title="Bell templates"
        description="A template is one day's lessons and breaks with exact times. Changing a template changes every day that uses it.">
        <Button onClick={() => setDialog({ template: null })}><Plus aria-hidden="true" /> Add template</Button>
      </SectionHeading>
      <ListToolbar>
        <SearchBox label="Search bell templates" value={search} onChange={setSearch} placeholder="Template or weekday" />
      </ListToolbar>
      <Table caption="Bell templates" hideCaption className={STACKED_TABLE}>
        <thead>
          <tr>
            <th scope="col">Template</th>
            <th scope="col">Lessons</th>
            <th scope="col">Breaks</th>
            <th scope="col">First to last bell</th>
            <th scope="col">Used in {year.name}</th>
            <th scope="col"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {!rows.length && (
            <tr>
              <td colSpan={6}>
                <EmptyState title="No bell templates yet" description="Add a template with the lesson and break times of a school day." />
              </td>
            </tr>
          )}
          {rows.length > 0 && !shown.length && <NoMatches columns={6} search={search} />}
          {shown.map(({ template, lessons, breaks, hours, usedOn }) => (
            <tr key={template.id}>
              <td data-label="Template"><span className="font-semibold [overflow-wrap:anywhere]">{template.name}</span></td>
              <td data-label="Lessons" className="ledger-measure">{lessons}</td>
              <td data-label="Breaks" className="ledger-measure">{breaks}</td>
              <td data-label="First to last bell" className="ledger-measure">{hours || '—'}</td>
              <td data-label={`Used in ${year.name}`} className="!whitespace-normal">
                {usedOn.length ? usedOn.join(', ') : <span className="text-on-surface-muted">No weekday</span>}
              </td>
              <td data-label="Actions">
                <span className="flex flex-wrap items-center gap-xs">
                  <Button variant="quiet" onClick={() => setDialog({ template })} aria-label={`Edit ${template.name}`}>Edit</Button>
                  <Button variant="quiet" onClick={() => askDelete(template)} aria-label={`Delete ${template.name}`}>Delete</Button>
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </Table>

      {dialog && <TemplateDialog template={dialog.template} onClose={() => setDialog(null)} onSaved={save} />}
      {confirm && (
        <ConfirmAction title={confirm.title} message={confirm.message} confirmLabel={confirm.confirmLabel}
          onClose={() => setConfirm(null)} onConfirm={async () => { await confirm.run(); setConfirm(null); }} />
      )}
    </section>
  );
}

/** FR-SCHOOL-008: bell templates with exact times, and the template of each weekday. */
export default function BellSchedulePanel({ setup, readOnly, onChanged }) {
  const write = useSchoolWrite(onChanged);
  return (
    <div className="space-y-xl">
      <SchoolWeek setup={setup} readOnly={readOnly} write={write} />
      <BellTemplates setup={setup} write={write} />
    </div>
  );
}
