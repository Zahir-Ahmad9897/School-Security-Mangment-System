import React, { useCallback, useEffect, useRef, useState } from 'react';
import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { Feedback, PageHeader, Select } from '../components/ledger.jsx';
import { schoolApi } from '../school-api.js';
import { yearStatusLabel } from '../lib/schoolSetup.js';
import SchoolOverview from '../components/school/SchoolOverview.jsx';
import YearTermsPanel, { FirstYearForm } from '../components/school/YearTermsPanel.jsx';
import GradesSectionsPanel from '../components/school/GradesSectionsPanel.jsx';
import SubjectsPanel from '../components/school/SubjectsPanel.jsx';
import CurriculumPanel from '../components/school/CurriculumPanel.jsx';
import BellSchedulePanel from '../components/school/BellSchedulePanel.jsx';
import TeacherEligibilityPanel from '../components/school/TeacherEligibilityPanel.jsx';
import AssignmentsPanel from '../components/school/AssignmentsPanel.jsx';

// FR-SCHOOL-010: each area of school setup is its own page under /school-setup.
const AREAS = [
  { to: '/school-setup', label: 'Overview', end: true },
  { to: '/school-setup/year', label: 'Year & terms' },
  { to: '/school-setup/grades', label: 'Grades & sections' },
  { to: '/school-setup/subjects', label: 'Subjects' },
  { to: '/school-setup/curriculum', label: 'Curriculum' },
  { to: '/school-setup/bells', label: 'Bell schedule' },
  { to: '/school-setup/teachers', label: 'Teachers' },
  { to: '/school-setup/assignments', label: 'Assignments' },
];

const areaLink = ({ isActive }) => `inline-flex min-h-[44px] items-center border-b-[3px] px-md text-body-sm font-semibold transition-colors ${isActive
  ? 'border-sidebar-active-border text-primary'
  : 'border-transparent text-on-surface-variant hover:bg-surface-hover hover:text-on-surface'}`;

export default function SchoolSetupPage() {
  // '' asks the server for its default: the active year, else the latest one.
  const [yearId, setYearId] = useState('');
  const [setup, setSetup] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [loading, setLoading] = useState(true);
  const latest = useRef(0);

  const load = useCallback(async (requestedYearId) => {
    const sequence = ++latest.current;
    setLoading(true);
    try {
      const data = await schoolApi.getSetup(requestedYearId || undefined);
      if (sequence !== latest.current) return;
      setSetup(data);
      setLoadError(null);
    } catch (cause) {
      if (sequence !== latest.current) return;
      // The chosen year was deleted elsewhere: fall back to the server's default year.
      if (requestedYearId && cause.status === 404) {
        setYearId('');
        return;
      }
      setLoadError(cause);
    } finally {
      if (sequence === latest.current) setLoading(false);
    }
  }, []);

  useEffect(() => { load(yearId); }, [yearId, load]);

  const reload = useCallback(() => load(yearId), [load, yearId]);
  const selectYear = useCallback((nextYearId) => {
    const next = nextYearId || '';
    if (next === yearId) load(next);
    else setYearId(next);
  }, [load, yearId]);

  const year = setup?.year || null;
  const readOnly = Boolean(year) && year.status === 'closed';
  const canRetry = loadError && loadError.status !== 401 && loadError.status !== 403;
  const panel = { setup, readOnly, onChanged: reload, onSelectYear: selectYear };

  return (
    <div className="mx-auto max-w-6xl space-y-lg" aria-busy={loading || undefined}>
      <PageHeader
        title="School setup"
        description="School years, grades, subjects, weekly periods, bell times and teachers. The timetable is built from what is saved here."
        actions={year && (
          <Select label="School year" className="min-w-[12rem]" value={year.id} onChange={(event) => selectYear(event.target.value)}>
            {setup.years.map((item) => (
              <option key={item.id} value={item.id}>{item.name} ({yearStatusLabel(item.status)})</option>
            ))}
          </Select>
        )}
      />

      {!setup && !loadError && <p role="status" className="text-body-sm text-on-surface-muted">Loading school setup…</p>}

      {loadError && (
        <Feedback tone="error">
          School setup could not be loaded: {loadError.message}{' '}
          {canRetry && <button type="button" className="font-semibold underline" onClick={reload}>Try again</button>}
        </Feedback>
      )}

      {setup && !year && <FirstYearForm onCreated={selectYear} />}

      {setup && year && (
        <>
          <nav aria-label="School setup sections" className="flex flex-wrap gap-xs border-b border-control-border">
            {AREAS.map((area) => (
              <NavLink key={area.to} to={area.to} end={area.end} className={areaLink}>{area.label}</NavLink>
            ))}
          </nav>

          {readOnly && (
            <Feedback tone="info">
              {year.name} is closed. Its terms, sections, curriculum, school week and teacher assignments can be viewed but not changed.
            </Feedback>
          )}

          <Routes>
            <Route index element={<SchoolOverview {...panel} />} />
            <Route path="year" element={<YearTermsPanel {...panel} />} />
            <Route path="grades" element={<GradesSectionsPanel {...panel} />} />
            <Route path="subjects" element={<SubjectsPanel {...panel} />} />
            <Route path="curriculum" element={<CurriculumPanel {...panel} />} />
            <Route path="curriculum/:gradeId" element={<CurriculumPanel {...panel} />} />
            <Route path="bells" element={<BellSchedulePanel {...panel} />} />
            <Route path="teachers" element={<TeacherEligibilityPanel {...panel} />} />
            <Route path="assignments" element={<AssignmentsPanel {...panel} />} />
            <Route path="*" element={<Navigate to="/school-setup" replace />} />
          </Routes>
        </>
      )}
    </div>
  );
}
