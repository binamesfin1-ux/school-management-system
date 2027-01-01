import { useEffect, useMemo, useState } from 'react';
import Icon from '../../../components/Icon';
import api from '../../../api';
import { Donut, GroupedBars, HorizontalBars } from '../../../components/charts';
import '../../../components/charts.css';
import {
  formatLongDate, formatRange, parseYmd
} from '../../../components/attendance/attendanceUtils';
import {
  EmptyState, InlineAlert, OverviewSkeleton, ReportingPill, StatCard,
  pct, shortDate
} from './attendanceShared';

const CHART_VIEWS = [
  { id: 'rate', label: 'Attendance rate' },
  { id: 'counts', label: 'Present / absent' },
  { id: 'late', label: 'Late arrivals' },
  { id: 'grade', label: 'By grade' }
];

function compactDate(value) {
  const date = parseYmd(value);
  if (!date) return value;
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

function StatGrid({ mode, summary }) {
  if (!summary) return null;
  const classes = summary.classes || {};
  const alerts = summary.alerts || {};
  if (mode === 'academics') {
    return (
      <div className="attw-stats">
        <StatCard icon="clipboard" label="Classes submitted" value={`${classes.submitted || 0}/${classes.total || 0}`}
          detail={classes.total ? `${Math.round(((classes.submitted || 0) / classes.total) * 100)}% reporting complete` : 'No classes in this view'} tone="green" />
        <StatCard icon="alert" label="Missing registers" value={classes.missing || 0}
          detail={classes.missing ? 'No attendance fact for these classes' : 'Every class has a register'} tone={classes.missing ? 'red' : 'green'} />
        <StatCard icon="clock" label="Incomplete registers" value={classes.partial || 0}
          detail="Some students have no recorded status" tone={classes.partial ? 'amber' : 'green'} />
        <StatCard icon="checkCircle" label="Attendance rate" value={pct(summary.rate)}
          detail={`${summary.attended} attended of ${summary.recorded} recorded`} tone="blue" />
        <StatCard icon="fileText" label="Pending explanations" value={alerts.pendingExplanations || 0}
          detail="Absence explanations awaiting review" tone={alerts.pendingExplanations ? 'amber' : 'green'} />
        <StatCard icon="chat" label="Family replies awaited" value={alerts.awaiting || 0}
          detail={alerts.total ? `${pct(alerts.responseRate)} response rate` : 'No alerts in this period'} tone={alerts.awaiting ? 'amber' : 'green'} />
      </div>
    );
  }

  return (
    <div className="attw-stats">
      <StatCard icon="checkCircle" label="Attendance rate" value={pct(summary.rate)}
        detail={summary.previous?.rate != null
          ? `${summary.rate != null && summary.rate >= summary.previous.rate ? '+' : ''}${Math.round(((summary.rate || 0) - summary.previous.rate) * 10) / 10} pts vs ${shortDate(summary.previous.date)}`
          : 'No earlier register to compare'}
        tone="blue" />
      <StatCard icon="users" label="Present" value={summary.present}
        detail={`${summary.attended} attended of ${summary.recorded} recorded`} tone="green" />
      <StatCard icon="x" label="Absent" value={summary.absent}
        detail={`${summary.notRecorded} students not yet recorded`} tone={summary.absent ? 'red' : 'green'} />
      <StatCard icon="clock" label="Late" value={summary.late}
        detail="Arrived after the register closed" tone={summary.late ? 'amber' : 'green'} />
      <StatCard icon="clipboard" label="Classes reported" value={`${classes.submitted || 0}/${classes.total || 0}`}
        detail={`${classes.partial || 0} incomplete · ${classes.missing || 0} missing`} tone={classes.missing ? 'amber' : 'green'} />
      <StatCard icon="chat" label="Family replies awaited" value={alerts.awaiting || 0}
        detail={alerts.total ? `${pct(alerts.responseRate)} of ${alerts.total} alerts answered` : 'No alerts in this period'} tone={alerts.awaiting ? 'amber' : 'green'} />
    </div>
  );
}

function ReportingDonut({ summary }) {
  const classes = summary?.classes || {};
  const slices = [
    { key: 'submitted', label: 'Submitted', value: classes.submitted || 0, color: 'var(--success)' },
    { key: 'partial', label: 'Incomplete', value: classes.partial || 0, color: 'var(--amber)' },
    { key: 'missing', label: 'Not submitted', value: classes.missing || 0, color: 'var(--danger)' }
  ];
  const total = slices.reduce((sum, slice) => sum + slice.value, 0);
  return (
    <Donut
      slices={slices}
      size={172}
      thickness={20}
      centerValue={total ? `${classes.submitted || 0}/${total}` : '—'}
      centerLabel="classes submitted"
      caption="Reporting completeness for the selected date"
    />
  );
}

function FollowUpPanel({ summary, onOpenAlerts }) {
  const alerts = summary?.alerts || {};
  return (
    <div className="attw-panel attw-panel-flat attw-followup-panel">
      <div className="attw-panel-head">
        <div>
          <div className="attw-panel-title">Family follow-up</div>
          <div className="attw-panel-sub">Alerts raised in the selected period.</div>
        </div>
        <span className={`attw-chip ${alerts.awaiting ? 'attw-chip-amber' : 'attw-chip-green'}`}>
          {alerts.awaiting ? `${alerts.awaiting} awaiting` : 'Up to date'}
        </span>
      </div>
      <div className="attw-meter">
        <div className="attw-meter-head">
          <span>Response rate</span>
          <strong>{pct(alerts.responseRate)}</strong>
        </div>
        <div className="attw-meter-track">
          <span style={{ width: `${alerts.responseRate || 0}%` }} />
        </div>
        <div className="attw-meter-foot">
          <span>{alerts.acknowledged || 0} answered</span>
          <span>{alerts.total || 0} total alerts</span>
        </div>
      </div>
      <div className="attw-mini-list">
        <div><span>Pending explanations</span><strong>{alerts.pendingExplanations || 0}</strong></div>
        <div><span>Awaiting family reply</span><strong>{alerts.awaiting || 0}</strong></div>
        <div><span>Notifications failed</span><strong>—</strong></div>
      </div>
      <button type="button" className="attw-button attw-button-soft" onClick={onOpenAlerts}>
        <Icon name="chat" size={15} /> Review family replies
      </button>
    </div>
  );
}

function TrendPanel({ data, mode }) {
  const [view, setView] = useState(mode === 'academics' ? 'grade' : 'rate');
  const daily = data?.trend?.daily || [];
  const byGrade = data?.trend?.byGrade || [];

  const chart = useMemo(() => {
    if (view === 'grade') {
      const rows = byGrade
        .filter(row => row.rate != null)
        .map(row => ({
          key: String(row.grade),
          label: `Grade ${row.grade}`,
          value: row.rate,
          sublabel: `${row.recorded} recorded · ${row.absent} absent · ${row.late} late`,
          color: 'var(--primary)'
        }));
      return <HorizontalBars rows={rows} max={100} valueSuffix="%" />;
    }
    if (view === 'counts') {
      const max = Math.max(1, ...daily.flatMap(row => [row.present, row.absent, row.late]));
      const categories = daily.map(row => ({
        key: row.date,
        label: compactDate(row.date),
        values: [row.present, row.absent, row.late],
        meta: row
      }));
      return (
        <GroupedBars
          categories={categories}
          series={[
            { key: 'present', label: 'Present', color: 'var(--success)' },
            { key: 'absent', label: 'Absent', color: 'var(--danger)' },
            { key: 'late', label: 'Late', color: 'var(--amber)' }
          ]}
          max={max}
          height={250}
        />
      );
    }
    if (view === 'late') {
      const max = Math.max(1, ...daily.map(row => row.late));
      return (
        <GroupedBars
          categories={daily.map(row => ({
            key: row.date,
            label: compactDate(row.date),
            values: [row.late],
            meta: row
          }))}
          series={[{ key: 'late', label: 'Late arrivals', color: 'var(--amber)' }]}
          max={max}
          height={250}
        />
      );
    }
    return (
      <GroupedBars
        categories={daily.map(row => ({
          key: row.date,
          label: compactDate(row.date),
          values: [row.rate],
          meta: row
        }))}
        series={[{ key: 'rate', label: 'Attendance rate', color: 'var(--primary)' }]}
        max={100}
        valueSuffix="%"
        height={250}
      />
    );
  }, [view, daily, byGrade]);

  const hasData = view === 'grade' ? byGrade.some(row => row.rate != null) : daily.length > 0;

  return (
    <div className="attw-panel attw-chart-panel">
      <div className="attw-panel-head attw-panel-head-wrap">
        <div>
          <div className="attw-panel-title">
            {view === 'grade' ? 'Attendance by grade' : 'Attendance trend'}
          </div>
          <div className="attw-panel-sub">
            {formatRange(data.filters.from, data.filters.to)}
            {' · '}
            only days with a register are charted
          </div>
        </div>
        <div className="attw-segmented" role="group" aria-label="Chart view">
          {CHART_VIEWS.map(option => (
            <button
              key={option.id}
              type="button"
              className={view === option.id ? 'is-active' : ''}
              aria-pressed={view === option.id}
              onClick={() => setView(option.id)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>
      {!hasData ? (
        <EmptyState
          icon="trend"
          title="No register data in this period"
          hint="A missing register is not a zero. Choose another date range or record attendance for the class."
        />
      ) : (
        <>
          <div className="attw-chart">{chart}</div>
          <details className="attw-data-table">
            <summary>View the chart as a table</summary>
            {view === 'grade' ? (
              <table className="attw-table">
                <thead><tr><th>Grade</th><th>Recorded</th><th>Present</th><th>Absent</th><th>Late</th><th>Rate</th></tr></thead>
                <tbody>
                  {byGrade.map(row => (
                    <tr key={row.grade}>
                      <td>Grade {row.grade}</td>
                      <td>{row.recorded}</td>
                      <td>{row.present}</td>
                      <td>{row.absent}</td>
                      <td>{row.late}</td>
                      <td>{pct(row.rate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <table className="attw-table">
                <thead><tr><th>Date</th><th>Recorded</th><th>Present</th><th>Absent</th><th>Late</th><th>Rate</th></tr></thead>
                <tbody>
                  {daily.map(row => (
                    <tr key={row.date}>
                      <td>{shortDate(row.date)}</td>
                      <td>{row.recorded}</td>
                      <td>{row.present}</td>
                      <td>{row.absent}</td>
                      <td>{row.late}</td>
                      <td>{pct(row.rate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </details>
        </>
      )}
    </div>
  );
}

function ClassTable({ data, mode, onOpenClass }) {
  const rows = (data.classes || []).filter(row => row.expected > 0);
  return (
    <div className="attw-panel attw-class-panel">
      <div className="attw-panel-head">
        <div>
          <div className="attw-panel-title">
            {mode === 'academics' ? 'Reporting monitor' : 'Class performance'}
          </div>
          <div className="attw-panel-sub">
            {mode === 'academics'
              ? 'Which homeroom registers are complete for the selected date.'
              : 'Attendance for the selected date, with the teacher responsible for each homeroom.'}
          </div>
        </div>
        <span className="attw-chip attw-chip-muted">{formatLongDate(data.filters.date)}</span>
      </div>
      {rows.length === 0 ? (
        <EmptyState icon="users" title="No classes match these filters" hint="Try another grade or section, or clear the filters." />
      ) : (
        <div className="attw-table-wrap">
          <table className="attw-table attw-table-clickable">
            <thead>
              <tr>
                <th>Class</th>
                <th>Teacher</th>
                <th className="attw-num">Expected</th>
                <th className="attw-num">Recorded</th>
                <th className="attw-num">Present</th>
                <th className="attw-num">Absent</th>
                <th className="attw-num">Late</th>
                <th>Rate</th>
                <th>Reporting</th>
                <th aria-label="Open class" />
              </tr>
            </thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.key} onClick={() => onOpenClass(row.grade, row.section, data.filters.date)}>
                  <td>
                    <div className="attw-class-cell">
                      <strong>{row.label}</strong>
                      {row.unresolvedAlerts > 0 && (
                        <span className="attw-inline-badge">{row.unresolvedAlerts} family repl{row.unresolvedAlerts === 1 ? 'y' : 'ies'} awaited</span>
                      )}
                    </div>
                  </td>
                  <td>{row.teacher || <span className="text-muted">No homeroom teacher assigned</span>}</td>
                  <td className="attw-num">{row.expected}</td>
                  <td className="attw-num">{row.recorded}</td>
                  <td className="attw-num">{row.present}</td>
                  <td className="attw-num">{row.absent}</td>
                  <td className="attw-num">{row.late}</td>
                  <td>{pct(row.rate)}</td>
                  <td><ReportingPill status={row.reportingStatus} /></td>
                  <td>
                    <button type="button" className="attw-icon-button" aria-label={`Inspect ${row.label}`}
                      onClick={(event) => { event.stopPropagation(); onOpenClass(row.grade, row.section, data.filters.date); }}>
                      <Icon name="chevronRight" size={16} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function ExceptionPanel({ icon, title, hint, count, tone = 'amber', children }) {
  return (
    <div className={`attw-panel attw-panel-flat attw-exception attw-exception-${tone}`}>
      <div className="attw-exception-head">
        <span className="attw-exception-icon"><Icon name={icon} size={17} /></span>
        <div>
          <div className="attw-panel-title">{title}</div>
          <div className="attw-panel-sub">{hint}</div>
        </div>
        <span className={`attw-chip ${count ? `attw-chip-${tone}` : 'attw-chip-green'}`}>{count}</span>
      </div>
      <div className="attw-exception-list">{children}</div>
    </div>
  );
}

function Exceptions({ data, onOpenClass, onOpenAlerts, onOpenStudent }) {
  const exceptions = data.exceptions || {};
  const threshold = exceptions.threshold || 3;
  const missing = exceptions.missingClasses || [];
  const absences = exceptions.repeatedAbsences || [];
  const late = exceptions.repeatedLate || [];
  const pending = exceptions.pendingExplanations || [];
  const unresolved = exceptions.unresolvedAlerts || [];
  const total = missing.length + absences.length + late.length + pending.length + unresolved.length;

  if (!total) {
    return (
      <div className="attw-panel attw-all-clear">
        <span className="attw-all-clear-icon"><Icon name="checkCircle" size={24} /></span>
        <div>
          <div className="attw-panel-title">No attendance exceptions in this period</div>
          <div className="attw-panel-sub">
            Every class in view has a register, no student crosses the {threshold}-day review threshold,
            and no family reply is waiting.
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="attw-exceptions">
      <div className="attw-section-heading">
        <div>
          <h2>Needs attention</h2>
          <p>Review signals, not automatic judgements. Open a class or student to inspect the source record.</p>
        </div>
        <span className="attw-chip attw-chip-muted">Review threshold: {threshold} days</span>
      </div>

      <div className="attw-exception-grid">
        <ExceptionPanel icon="alert" title="Missing registers" count={missing.length} tone="red"
          hint="No attendance fact for the selected date.">
          {missing.length === 0 ? <div className="attw-exception-empty">All classes have a register.</div> : missing.slice(0, 8).map(row => (
            <button key={row.key} type="button" className="attw-exception-row" onClick={() => onOpenClass(row.grade, row.section, data.filters.date)}>
              <span><strong>{row.label}</strong><small>{row.teacher || 'No homeroom teacher assigned'} · {row.expected} students</small></span>
              <Icon name="chevronRight" size={15} />
            </button>
          ))}
        </ExceptionPanel>

        <ExceptionPanel icon="x" title={`Repeated absences (${threshold}+)`} count={absences.length} tone="red"
          hint="A pattern to review with the family, not a disciplinary label.">
          {absences.length === 0 ? <div className="attw-exception-empty">No student crosses the threshold.</div> : absences.slice(0, 8).map(row => (
            <button key={row.studentId} type="button" className="attw-exception-row"
              onClick={() => onOpenStudent(row.studentId, row.studentName)}>
              <span>
                <strong>{row.studentName}</strong>
                <small>Grade {row.grade}{row.section ? ` · ${row.section}` : ''} · {row.count} absences · last {shortDate(row.lastDate)}</small>
              </span>
              <Icon name="history" size={15} />
            </button>
          ))}
        </ExceptionPanel>

        <ExceptionPanel icon="clock" title={`Repeated lateness (${threshold}+)`} count={late.length} tone="amber"
          hint="Lateness within the selected period.">
          {late.length === 0 ? <div className="attw-exception-empty">No student crosses the threshold.</div> : late.slice(0, 8).map(row => (
            <button key={row.studentId} type="button" className="attw-exception-row"
              onClick={() => onOpenStudent(row.studentId, row.studentName)}>
              <span>
                <strong>{row.studentName}</strong>
                <small>Grade {row.grade}{row.section ? ` · ${row.section}` : ''} · {row.count} late arrivals · last {shortDate(row.lastDate)}</small>
              </span>
              <Icon name="history" size={15} />
            </button>
          ))}
        </ExceptionPanel>

        <ExceptionPanel icon="fileText" title="Explanations awaiting review" count={pending.length} tone="amber"
          hint="Absence facts with an unverified family or staff explanation.">
          {pending.length === 0 ? <div className="attw-exception-empty">No explanation is waiting for review.</div> : pending.slice(0, 8).map((row, index) => (
            <button key={`${row.studentId}-${row.date}-${index}`} type="button" className="attw-exception-row"
              onClick={() => onOpenClass(row.grade, row.section, row.date)}>
              <span>
                <strong>{row.studentName}</strong>
                <small>Grade {row.grade}{row.section ? ` · ${row.section}` : ''} · {shortDate(row.date)} · {row.reason || 'No reason recorded'}</small>
              </span>
              <Icon name="chevronRight" size={15} />
            </button>
          ))}
        </ExceptionPanel>

        <ExceptionPanel icon="chat" title="Family replies awaited" count={unresolved.length} tone="blue"
          hint="Absence or lateness alerts without a family acknowledgement.">
          {unresolved.length === 0 ? <div className="attw-exception-empty">Every alert has a family reply.</div> : unresolved.slice(0, 8).map(row => (
            <button key={row._id} type="button" className="attw-exception-row" onClick={onOpenAlerts}>
              <span>
                <strong>{row.studentName}</strong>
                <small>Grade {row.grade}{row.section ? ` · ${row.section}` : ''} · {shortDate(row.date)} · {row.status}</small>
              </span>
              <Icon name="chat" size={15} />
            </button>
          ))}
        </ExceptionPanel>
      </div>
    </div>
  );
}

export default function AttendanceOverview({
  mode, filters, onOpenClass, onOpenAlerts, onOpenStudent, onOptions, onLoaded, refreshSignal
}) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exportNotice, setExportNotice] = useState('');
  const [exportError, setExportError] = useState('');

  const params = useMemo(() => {
    const next = {
      date: filters.date,
      from: filters.from,
      to: filters.to
    };
    if (filters.grade !== '' && filters.grade != null) next.grade = filters.grade;
    if (filters.section) next.section = filters.section;
    return next;
  }, [filters.date, filters.from, filters.to, filters.grade, filters.section]);

  useEffect(() => {
    let live = true;
    const initial = !data;
    if (initial) setLoading(true); else setRefreshing(true);
    setError('');
    setExportNotice('');
    setExportError('');
    api.get('/attendance/overview', { params })
      .then((res) => {
        if (!live) return;
        setData(res.data);
        onOptions?.(res.data.options);
        onLoaded?.(res.data.summary);
      })
      .catch((err) => {
        if (live) setError(err.response?.data?.error || 'Could not load the attendance overview.');
      })
      .finally(() => {
        if (!live) return;
        setLoading(false);
        setRefreshing(false);
      });
    return () => { live = false; };
    // `data` is intentionally not a dependency: it is read once to decide whether
    // this is the first paint, not to trigger another request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, refreshSignal, onOptions, onLoaded]);

  const handleExport = async () => {
    setExporting(true);
    setExportNotice('');
    setExportError('');
    try {
      const res = await api.get('/attendance/export', { params, responseType: 'blob' });
      const blob = new Blob([res.data], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `attendance-${filters.from}-to-${filters.to}.csv`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      if (String(res.headers?.['x-export-truncated'] || '') === 'true') {
        setExportNotice('The export reached its 25,000-row safety limit. Narrow the filters for a complete file.');
      } else {
        setExportNotice('Export downloaded. Missing registers are not included as absences.');
      }
    } catch (err) {
      let message = err.response?.data?.error;
      if (!message && err.response?.data instanceof Blob) {
        try {
          const payload = JSON.parse(await err.response.data.text());
          message = payload.error;
        } catch {
          // The response was not JSON; fall back to the generic message.
        }
      }
      setExportError(message || 'Could not export attendance.');
    } finally {
      setExporting(false);
    }
  };

  if (loading && !data) return <OverviewSkeleton />;

  if (error && !data) {
    return (
      <div className="attw-panel">
        <EmptyState
          icon="alert"
          title="The attendance overview could not load"
          hint={error}
          action={<button type="button" className="attw-button" onClick={() => window.location.reload()}>Try again</button>}
        />
      </div>
    );
  }

  return (
    <div className={`attw-overview${refreshing ? ' is-refreshing' : ''}`} aria-busy={refreshing}>
      {error && <InlineAlert tone="error">{error} Showing the last loaded figures.</InlineAlert>}
      {exportError && <InlineAlert tone="error">{exportError}</InlineAlert>}
      {exportNotice && <InlineAlert tone="success">{exportNotice}</InlineAlert>}

      <div className="attw-overview-toolbar">
        <div>
          <span className={`attw-chip ${mode === 'academics' ? 'attw-chip-blue' : 'attw-chip-green'}`}>
            {mode === 'academics' ? 'Reporting completeness & validation' : 'School-wide oversight'}
          </span>
          <span className="attw-toolbar-copy">
            {formatLongDate(filters.date)} · {formatRange(filters.from, filters.to)}
          </span>
          {refreshing && <span className="attw-updating"><span className="attw-spinner" /> Updating</span>}
        </div>
        <div className="attw-toolbar-actions">
          <button type="button" className="attw-button" onClick={handleExport} disabled={exporting || !data}>
            {exporting ? <span className="attw-spinner" /> : <Icon name="download" size={15} />}
            {exporting ? 'Preparing export' : 'Export CSV'}
          </button>
        </div>
      </div>

      {data && <StatGrid mode={mode} summary={data.summary} />}

      {data && (
        <>
          <div className="attw-grid-main">
            <TrendPanel data={data} mode={mode} />
            <div className="attw-side-stack">
              <div className="attw-panel attw-panel-flat">
                <div className="attw-panel-head">
                  <div>
                    <div className="attw-panel-title">Reporting completeness</div>
                    <div className="attw-panel-sub">{formatLongDate(data.filters.date)}</div>
                  </div>
                </div>
                <ReportingDonut summary={data.summary} />
              </div>
              <FollowUpPanel summary={data.summary} onOpenAlerts={onOpenAlerts} />
            </div>
          </div>

          <ClassTable data={data} mode={mode} onOpenClass={onOpenClass} />
          <Exceptions data={data} onOpenClass={onOpenClass} onOpenAlerts={onOpenAlerts} onOpenStudent={onOpenStudent} />

          <div className="attw-footnote">
            <Icon name="info" size={14} />
            <span>
              A missing register is shown as “not submitted”, never as absence. Family replies are acknowledgements,
              not approved leave. Only the homeroom teacher records or corrects the register.
            </span>
          </div>
        </>
      )}
    </div>
  );
}
