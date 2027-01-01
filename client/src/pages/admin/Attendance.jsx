import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { P, can } from '../../auth/permissions';
import Icon from '../../components/Icon';
import api from '../../api';
import {
  addDays, formatLongDate, formatRange, parseYmd, ymd
} from '../../components/attendance/attendanceUtils';
import AttendanceOverview from './attendance/AttendanceOverview';
import FamilyAlerts from './attendance/FamilyAlerts';
import ClassInspector from './attendance/ClassInspector';
import TeacherWorkspace from './attendance/TeacherWorkspace';
import { EmptyState, StudentHistoryModal } from './attendance/attendanceShared';
import '../pages.css';
import './attendance/attendanceWorkspace.css';

function startOfDefaultRange() {
  return ymd(addDays(new Date(), -13));
}

function AcademicYearSelect({ value, onChange, years }) {
  return (
    <label className="attw-field">
      <span>Academic year</span>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">Rolling 14 days</option>
        {(years || []).map(year => (
          <option key={year._id} value={year._id}>{year.name}{year.isCurrent ? ' · current' : ''}</option>
        ))}
      </select>
    </label>
  );
}

export default function AdminAttendance() {
  const { session } = useAuth();
  const role = session?.role;
  const isDirector = role === 'admin' || role === 'director';
  const isAcademic = role === 'academics';
  const isTeacher = role === 'homeroom_teacher';
  const canOversee = isDirector || isAcademic;

  const [tab, setTab] = useState('overview');
  const [date, setDate] = useState(ymd());
  const [from, setFrom] = useState(startOfDefaultRange());
  const [to, setTo] = useState(ymd());
  const [grade, setGrade] = useState('');
  const [section, setSection] = useState('');
  const [yearId, setYearId] = useState('');
  const [options, setOptions] = useState({ grades: [], sectionsByGrade: {}, academicYears: [] });
  const [focus, setFocus] = useState(null);
  const [summary, setSummary] = useState(null);
  const [alertsSummary, setAlertsSummary] = useState(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [historyStudent, setHistoryStudent] = useState(null);
  const [optionsError, setOptionsError] = useState('');

  useEffect(() => {
    if (!canOversee) return undefined;
    let live = true;
    api.get('/attendance/options')
      .then((res) => { if (live) { setOptions(res.data); setOptionsError(''); } })
      .catch((err) => { if (live) setOptionsError(err.response?.data?.error || 'Could not load grade and section filters.'); });
    return () => { live = false; };
  }, [canOversee]);

  const handleOptions = useCallback((next) => {
    if (!next) return;
    setOptions(current => {
      // Keep the current objects stable when the payload has not changed; an
      // overview refetch should not reset a filter the person is editing.
      if (JSON.stringify(current) === JSON.stringify(next)) return current;
      return next;
    });
  }, []);

  const handleSummary = useCallback((next) => setSummary(next), []);

  const sections = useMemo(() => {
    if (!grade) return [];
    return options?.sectionsByGrade?.[String(grade)] || [];
  }, [options, grade]);

  const chooseGrade = (value) => {
    setGrade(value);
    const nextSections = options?.sectionsByGrade?.[String(value)] || [];
    setSection(current => (nextSections.includes(current) ? current : ''));
  };

  const changeDate = (value) => {
    if (!value) return;
    setYearId('');
    setDate(value);
    if (value < from || value > to) {
      setFrom(ymd(addDays(new Date(`${value}T12:00:00`), -13)));
      setTo(value);
    }
  };

  const changeFrom = (value) => {
    if (!value) return;
    setYearId('');
    setFrom(value);
    if (value > to) setTo(value);
    if (date < value) setDate(value);
  };

  const changeTo = (value) => {
    if (!value) return;
    setYearId('');
    setTo(value);
    if (value < from) setFrom(value);
    if (date > value) setDate(value);
    if (date < from) setDate(value);
  };

  const chooseYear = (value) => {
    setYearId(value);
    if (!value) return;
    const year = options?.academicYears?.find(row => String(row._id) === String(value));
    if (!year) return;
    const startDate = parseYmd(year.startDate);
    const endDate = parseYmd(year.endDate);
    if (!startDate || !endDate) return;
    const start = ymd(startDate);
    const end = ymd(endDate);
    const today = ymd();
    const selectedDate = end > today ? today : end;
    setFrom(start);
    setTo(end);
    setDate(selectedDate < start ? start : selectedDate);
  };

  const resetFilters = () => {
    setGrade('');
    setSection('');
    setYearId('');
    setDate(ymd());
    setFrom(startOfDefaultRange());
    setTo(ymd());
  };

  const openClass = (classGrade, classSection, classDate) => {
    setGrade(String(classGrade));
    setSection(classSection || '');
    setDate(classDate || date);
    setFocus({
      grade: classGrade,
      section: classSection,
      date: classDate || date,
      nonce: Date.now()
    });
    setTab('class');
  };

  const openAlerts = () => setTab('alerts');

  const filters = { date, from, to, grade, section, yearId };
  const academicDenied = isAcademic && !can(session, P.ATTENDANCE_REPORT);
  const teacherDenied = isTeacher && !can(session, P.ATTENDANCE_VIEW);

  if (!isDirector && !isAcademic && !isTeacher) {
    return (
      <div className="page attw-page">
        <div className="attw-panel">
          <EmptyState
            icon="shield"
            title="Attendance is outside your workspace"
            hint="Director and academic accounts receive oversight; homeroom teachers receive the daily register. This account has no attendance permission."
          />
        </div>
      </div>
    );
  }

  if (academicDenied || teacherDenied) {
    return (
      <div className="page attw-page">
        <div className="attw-panel">
          <EmptyState
            icon="shield"
            title="Attendance permission is missing"
            hint="Your session does not include the attendance capability this page needs. Ask the director to review your role, then sign in again."
          />
        </div>
      </div>
    );
  }

  const roleLabel = isDirector ? 'Director oversight' : isAcademic ? 'Academic coordination' : 'Homeroom teacher';
  const title = isDirector
    ? 'Attendance command centre'
    : isAcademic
      ? 'Attendance reporting & validation'
      : 'My homeroom attendance';
  const description = isDirector
    ? 'Read the whole school register, follow up exceptions and family acknowledgements, inspect any class, and export the period. Recording stays with the homeroom teacher.'
    : isAcademic
      ? 'Validate reporting completeness, review discrepancy signals and absence explanations, inspect a class register read-only, and export the period.'
      : 'Take today’s register for your assigned homeroom classes, review corrections within your scope, and see family responses to absences and lateness.';

  return (
    <div className="page attw-page">
      <header className="attw-hero">
        <div className="attw-hero-copy">
          <div className="attw-eyebrow">
            <Icon name="checkCircle" size={14} />
            Attendance workspace
          </div>
          <h1>{title}</h1>
          <p>{description}</p>
          <div className="attw-hero-meta">
            <span className="attw-chip attw-chip-green">{roleLabel}</span>
            <span className="attw-chip attw-chip-muted">
              <Icon name="calendar" size={12} /> {formatLongDate(date)}
            </span>
            {canOversee && (
              <span className="attw-chip attw-chip-muted">
                <Icon name="trend" size={12} /> {formatRange(from, to)}
              </span>
            )}
            {isTeacher && <span className="attw-chip attw-chip-muted"><Icon name="grad" size={12} /> Assigned classes only</span>}
          </div>
        </div>
        <div className="attw-hero-actions">
          <button type="button" className="attw-button attw-button-soft" onClick={() => setRefreshKey(key => key + 1)}>
            <Icon name="refresh" size={15} /> Refresh data
          </button>
        </div>
      </header>

      {canOversee && (
        <>
          {optionsError && (
            <div className="attw-inline-note">
              <Icon name="info" size={14} /> {optionsError} The overview still loads its own filter options.
            </div>
          )}

          <div className="attw-filterbar">
            <AcademicYearSelect value={yearId} onChange={chooseYear} years={options?.academicYears} />
            <label className="attw-field">
              <span>Register date</span>
              <input type="date" value={date} onChange={(event) => changeDate(event.target.value)} />
            </label>
            <label className="attw-field">
              <span>Period from</span>
              <input type="date" value={from} onChange={(event) => changeFrom(event.target.value)} />
            </label>
            <label className="attw-field">
              <span>Period to</span>
              <input type="date" value={to} onChange={(event) => changeTo(event.target.value)} />
            </label>
            <label className="attw-field">
              <span>Grade</span>
              <select value={grade} onChange={(event) => chooseGrade(event.target.value)}>
                <option value="">All grades</option>
                {(options?.grades || []).map(value => (
                  <option key={value} value={value}>Grade {value}</option>
                ))}
              </select>
            </label>
            <label className="attw-field">
              <span>Section</span>
              <select value={section} onChange={(event) => setSection(event.target.value)} disabled={!grade}>
                <option value="">{grade ? 'All sections' : 'Choose grade first'}</option>
                {sections.map(value => (
                  <option key={value} value={value}>Section {value}</option>
                ))}
              </select>
            </label>
            <button type="button" className="attw-button attw-button-ghost attw-filter-reset" onClick={resetFilters}>
              Reset
            </button>
          </div>

          <div className="attw-tabs" role="tablist" aria-label="Attendance workspace">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'overview'}
              className={tab === 'overview' ? 'is-active' : ''}
              onClick={() => setTab('overview')}
            >
              <Icon name="table" size={15} />
              {isAcademic ? 'Reporting monitor' : 'School overview'}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'alerts'}
              className={tab === 'alerts' ? 'is-active' : ''}
              onClick={() => setTab('alerts')}
            >
              <Icon name="chat" size={15} />
              Family acknowledgements
              {((alertsSummary?.awaiting ?? summary?.alerts?.awaiting) || 0) > 0 && (
                <span className="attw-tab-badge">{alertsSummary?.awaiting ?? summary?.alerts?.awaiting}</span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'class'}
              className={tab === 'class' ? 'is-active' : ''}
              onClick={() => setTab('class')}
            >
              <Icon name="clipboard" size={15} />
              Class inspector
            </button>
          </div>
        </>
      )}

      <div className="attw-tab-panel" role="tabpanel">
        {isTeacher ? (
          <TeacherWorkspace
            refreshSignal={refreshKey}
            onDateChange={setDate}
          />
        ) : tab === 'overview' ? (
          <AttendanceOverview
            mode={isAcademic ? 'academics' : 'director'}
            filters={filters}
            onOpenClass={openClass}
            onOpenAlerts={openAlerts}
            onOpenStudent={(studentId, studentName) => setHistoryStudent({ studentId, studentName })}
            onOptions={handleOptions}
            onLoaded={handleSummary}
            refreshSignal={refreshKey}
          />
        ) : tab === 'alerts' ? (
          <FamilyAlerts
            filters={filters}
            onOpenClass={openClass}
            refreshSignal={refreshKey}
            onSummaryChange={setAlertsSummary}
          />
        ) : (
          <ClassInspector
            options={options}
            focus={focus}
            refreshSignal={refreshKey}
            onOpenStudent={(studentId, studentName) => setHistoryStudent({ studentId, studentName })}
          />
        )}
      </div>

      {historyStudent && (
        <StudentHistoryModal
          studentId={historyStudent.studentId}
          studentName={historyStudent.studentName}
          onClose={() => setHistoryStudent(null)}
        />
      )}
    </div>
  );
}
