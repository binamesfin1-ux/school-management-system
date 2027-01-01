import { useEffect, useMemo, useRef, useState } from 'react';
import api from '../../api';
import Icon from '../../components/Icon';
import { ErrorState } from '../../components/ui/States';
import AttendanceCalendar from '../../components/attendance/AttendanceCalendar';
import AttendanceHistory from '../../components/attendance/AttendanceHistory';
import AttendanceInsights from '../../components/attendance/AttendanceInsights';
import AttendancePrintReport from '../../components/attendance/AttendancePrintReport';
import {
  availableRangePresets, daysBetweenYmd, endOfMonth, formatRange,
  formatShortDate, parseYmd, rangeForPreset, startOfMonth, ymd
} from '../../components/attendance/attendanceUtils';
import '../../components/attendance/attendance.css';
import '../pages.css';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function messageFrom(error) {
  return error?.response?.data?.error
    || 'Your attendance could not be loaded. Check your connection and try again.';
}

function RateRing({ value }) {
  const radius = 27;
  const circumference = 2 * Math.PI * radius;
  const filled = value == null ? 0 : (Math.min(100, Math.max(0, value)) / 100) * circumference;
  return (
    <div className="att-ring" aria-hidden="true">
      <svg viewBox="0 0 64 64">
        <circle className="att-ring-track" cx="32" cy="32" r={radius} />
        <circle
          className="att-ring-value-arc"
          cx="32" cy="32" r={radius}
          strokeDasharray={`${filled} ${circumference - filled}`}
          strokeDashoffset="0"
        />
      </svg>
      <span className="att-ring-label">{value != null ? `${value}%` : '—'}</span>
    </div>
  );
}

function Delta({ delta }) {
  if (delta == null) {
    return <span className="att-delta att-tone-muted"><Icon name="helpCircle" size={12} /> No previous comparison</span>;
  }
  if (delta === 0) {
    return <span className="att-delta att-tone-muted"><Icon name="activity" size={12} /> Same as previous period</span>;
  }
  return (
    <span className={`att-delta att-tone-${delta > 0 ? 'green' : 'amber'}`}>
      <Icon name={delta > 0 ? 'trend' : 'activity'} size={12} />
      {Math.abs(delta)} pt{Math.abs(delta) === 1 ? '' : 's'} {delta > 0 ? 'higher' : 'lower'} than previous
    </span>
  );
}

function PageSkeleton() {
  return (
    <div className="page fade-in att-page" role="status" aria-live="polite">
      <div className="att-hero att-skeleton-hero">
        <div className="att-sk-stack">
          <span className="att-sk att-sk-line" style={{ width: 110 }} />
          <span className="att-sk att-sk-title" />
          <span className="att-sk att-sk-line" style={{ width: 260 }} />
        </div>
        <span className="att-sk att-sk-chip" />
      </div>
      <div className="att-stat-grid">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="att-stat att-sk-stat">
            <span className="att-sk att-sk-line" style={{ width: '45%' }} />
            <span className="att-sk att-sk-number" />
            <span className="att-sk att-sk-line" style={{ width: '65%' }} />
          </div>
        ))}
      </div>
      <div className="att-layout">
        <div className="att-panel att-sk-panel" />
        <div className="att-panel att-sk-panel is-tall" />
      </div>
      <span className="sr-only">Loading your attendance</span>
    </div>
  );
}

export default function Attendance() {
  const today = useMemo(() => new Date(), []);
  const todayYmd = ymd(today);
  const [preset, setPreset] = useState('month');
  const [range, setRange] = useState(() => rangeForPreset('month'));
  const [customFrom, setCustomFrom] = useState(() => ymd(startOfMonth(today)));
  const [customTo, setCustomTo] = useState(() => ymd(endOfMonth(today)));
  const [customError, setCustomError] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [cursor, setCursor] = useState(() => startOfMonth(new Date()));
  const [selected, setSelected] = useState(todayYmd);
  const [monthRecords, setMonthRecords] = useState([]);
  const [monthLoading, setMonthLoading] = useState(true);
  const [monthError, setMonthError] = useState('');
  const [detailRecord, setDetailRecord] = useState(null);
  const monthCache = useRef(new Map());

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    api.get('/features/attendance', { params: { from: range.from, to: range.to } })
      .then((res) => { if (alive) setData(res.data); })
      .catch((err) => { if (alive) setError(messageFrom(err)); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [range.from, range.to, reloadKey]);

  useEffect(() => {
    const from = ymd(startOfMonth(cursor));
    const to = ymd(endOfMonth(cursor));
    const cacheKey = `${from}:${to}`;
    const cached = monthCache.current.get(cacheKey);
    if (cached) {
      setMonthRecords(cached);
      setMonthError('');
      setMonthLoading(false);
      return undefined;
    }

    let alive = true;
    setMonthLoading(true);
    setMonthError('');
    api.get('/features/attendance', { params: { from, to } })
      .then((res) => {
        if (!alive) return;
        const rows = res.data?.records || [];
        monthCache.current.set(cacheKey, rows);
        setMonthRecords(rows);
      })
      .catch((err) => { if (alive) setMonthError(messageFrom(err)); })
      .finally(() => { if (alive) setMonthLoading(false); });
    return () => { alive = false; };
  }, [cursor, reloadKey]);

  const meta = data?.meta || {};
  const summary = data?.summary || {};
  const records = data?.records || [];
  const student = meta.student;
  const total = summary.total || 0;
  const rate = summary.attendanceRate;
  const previousRate = data?.previous?.attendanceRate;
  const delta = rate != null && previousRate != null ? rate - previousRate : null;
  const presets = availableRangePresets(meta);
  const contextName = meta.semester?.name || meta.term?.name || '';
  const classLabel = [student?.grade, student?.section].filter(Boolean).join(' ');

  function reload() {
    monthCache.current.clear();
    setReloadKey(k => k + 1);
  }

  function anchorTo(next) {
    const anchor = todayYmd >= next.from && todayYmd <= next.to
      ? today
      : parseYmd(next.to) || today;
    setCursor(startOfMonth(anchor));
    setSelected(ymd(anchor));
  }

  function choosePreset(key) {
    if (key === 'custom') {
      setCustomFrom(range.from);
      setCustomTo(range.to);
      setCustomError('');
      setPreset('custom');
      return;
    }
    const next = rangeForPreset(key, meta);
    if (!next) return;
    setPreset(key);
    setRange(next);
    anchorTo(next);
  }

  function applyCustom(event) {
    event.preventDefault();
    if (!DATE_RE.test(customFrom) || !DATE_RE.test(customTo)) {
      setCustomError('Choose both a start and an end date.');
      return;
    }
    if (customFrom > customTo) {
      setCustomError('The start date must be on or before the end date.');
      return;
    }
    if (daysBetweenYmd(customFrom, customTo) > 3660) {
      setCustomError('Choose a range of ten years or less.');
      return;
    }
    setCustomError('');
    const next = { key: 'custom', from: customFrom, to: customTo };
    setRange(next);
    setPreset('custom');
    anchorTo(next);
  }

  function selectDate(date) {
    setSelected(ymd(date));
    if (date.getMonth() !== cursor.getMonth() || date.getFullYear() !== cursor.getFullYear()) {
      setMonthLoading(true);
      setCursor(startOfMonth(date));
    }
  }

  function shiftMonth(deltaMonths) {
    const next = new Date(cursor.getFullYear(), cursor.getMonth() + deltaMonths, 1);
    setMonthLoading(true);
    setCursor(next);
    const current = new Date();
    const isCurrent = next.getFullYear() === current.getFullYear() && next.getMonth() === current.getMonth();
    setSelected(isCurrent ? ymd(current) : ymd(next));
  }

  function jumpToToday() {
    const current = new Date();
    setMonthLoading(true);
    setCursor(startOfMonth(current));
    setSelected(ymd(current));
  }

  if (loading && !data) return <PageSkeleton />;

  if (!data) {
    return (
      <div className="page fade-in">
        <div className="att-panel">
          <ErrorState
            title="We couldn't load your attendance"
            message={error || 'The server did not return your attendance record.'}
            onRetry={reload}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="page fade-in att-page">
      <header className="att-hero">
        <div className="att-hero-main">
          <div className="att-eyebrow">
            <span className="att-eyebrow-dot" /> Student attendance
          </div>
          <h1 className="att-title">My attendance</h1>
          <p className="att-subtitle">
            Every recorded school day, with the context behind your attendance rate.
            Unrecorded days are never counted as absences.
          </p>
        </div>
        <div className="att-hero-aside">
          {student && (
            <div className="att-identity">
              <span className="att-identity-avatar" aria-hidden="true">
                {student.name ? student.name[0]?.toUpperCase() : 'S'}
              </span>
              <div>
                <strong>{student.name || 'Student'}</strong>
                <span>{student.studentId}{classLabel ? ` · ${classLabel}` : ''}</span>
              </div>
            </div>
          )}
          <div className="att-context">
            {meta.academicYear?.name && (
              <span className="att-chip"><Icon name="grad" size={13} /> {meta.academicYear.name}</span>
            )}
            {contextName && (
              <span className="att-chip"><Icon name="calendar" size={13} /> {contextName}</span>
            )}
            {meta.today && (
              <span className="att-chip is-muted">As of {formatShortDate(meta.today)}</span>
            )}
          </div>
        </div>
      </header>

      <section aria-label="Attendance summary" aria-busy={loading ? 'true' : 'false'}>
        <div className={`att-stat-grid${loading ? ' is-updating' : ''}`}>
          <article className="att-stat is-rate">
            <div className="att-stat-head">
              <span className="att-stat-label">Attendance rate</span>
              <span className="att-stat-icon att-tone-blue"><Icon name="trend" size={16} /></span>
            </div>
            <div className="att-stat-rate-body">
              <RateRing value={rate} />
              <div className="att-stat-rate-copy">
                <strong className="att-stat-value">{rate != null ? `${rate}%` : '—'}</strong>
                <span>{total} recorded session{total === 1 ? '' : 's'} in this period</span>
              </div>
            </div>
            <Delta delta={delta} />
          </article>

          <article className="att-stat">
            <div className="att-stat-head">
              <span className="att-stat-label">Present</span>
              <span className="att-stat-icon att-tone-green"><Icon name="checkCircle" size={16} /></span>
            </div>
            <strong className="att-stat-value">{summary.present || 0}</strong>
            <span className="att-stat-foot">
              {summary.attended || 0} of {total} session{total === 1 ? '' : 's'} attended
            </span>
          </article>

          <article className="att-stat">
            <div className="att-stat-head">
              <span className="att-stat-label">Absent</span>
              <span className="att-stat-icon att-tone-red"><Icon name="x" size={16} /></span>
            </div>
            <strong className="att-stat-value">{summary.absent || 0}</strong>
            <span className="att-stat-foot">
              {total > 0 ? `${Math.round(((summary.absent || 0) / total) * 100)}% of recorded sessions` : 'No recorded sessions yet'}
            </span>
          </article>

          <article className="att-stat">
            <div className="att-stat-head">
              <span className="att-stat-label">Late</span>
              <span className="att-stat-icon att-tone-amber"><Icon name="clock" size={16} /></span>
            </div>
            <strong className="att-stat-value">{summary.late || 0}</strong>
            <span className="att-stat-foot">
              Marked after the register closed
            </span>
          </article>
        </div>
      </section>

      <div className="att-toolbar">
        <div className="att-presets" role="group" aria-label="Choose an attendance period">
          {presets.map((item) => (
            <button
              key={item.key}
              type="button"
              className={`att-preset${preset === item.key ? ' is-active' : ''}`}
              onClick={() => choosePreset(item.key)}
              aria-pressed={preset === item.key}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="att-toolbar-actions">
          <button type="button" className="btn btn-ghost btn-sm" onClick={reload} aria-label="Refresh attendance">
            <Icon name="refresh" size={14} /> Refresh
          </button>
          <button type="button" className="btn btn-outline btn-sm" onClick={() => window.print()}>
            <Icon name="printer" size={14} /> Print report
          </button>
        </div>
      </div>

      {preset === 'custom' && (
        <form className="att-custom" onSubmit={applyCustom}>
          <label>
            <span>From</span>
            <input type="date" value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} />
          </label>
          <label>
            <span>To</span>
            <input type="date" value={customTo} onChange={(e) => setCustomTo(e.target.value)} />
          </label>
          <button type="submit" className="btn btn-primary btn-sm">
            <Icon name="filter" size={14} /> Apply range
          </button>
          {customError && <span className="att-custom-error" role="alert">{customError}</span>}
        </form>
      )}

      <div className="att-range-line">
        <span className="att-range-period">
          <Icon name="calendar" size={14} />
          <strong>{formatRange(range.from, range.to)}</strong>
        </span>
        {loading ? (
          <span className="att-range-loading"><span className="spinner spinner-sm" /> Updating this period…</span>
        ) : (
          <span className="att-range-meta">
            {total} recorded · {summary.attended || 0} attended · {summary.absent || 0} absent
          </span>
        )}
      </div>

      {error && (
        <div className="att-banner" role="alert">
          <span className="att-banner-icon"><Icon name="alertCircle" size={16} /></span>
          <span>Could not refresh this period. Showing the last loaded attendance. {error}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={reload}>Retry</button>
        </div>
      )}

      <div className="att-layout">
        <div className="att-layout-main">
          <AttendanceCalendar
            cursor={cursor}
            onShiftMonth={shiftMonth}
            onToday={jumpToToday}
            monthRecords={monthRecords}
            loading={monthLoading}
            error={monthError}
            onRetry={reload}
            selected={selected}
            onSelect={selectDate}
          />
          <AttendanceHistory
            records={records}
            summary={summary}
            loading={loading}
            range={range}
            detailRecord={detailRecord}
            onOpenDetail={setDetailRecord}
            onCloseDetail={() => setDetailRecord(null)}
          />
        </div>
        <aside className="att-layout-side">
          <AttendanceInsights
            summary={summary}
            previous={data.previous}
            records={records}
            range={range}
            meta={meta}
          />
        </aside>
      </div>

      <AttendancePrintReport
        meta={meta}
        summary={summary}
        previous={data.previous}
        records={records}
        range={range}
      />
    </div>
  );
}
