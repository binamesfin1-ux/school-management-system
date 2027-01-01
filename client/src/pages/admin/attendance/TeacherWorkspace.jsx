import { useEffect, useMemo, useState } from 'react';
import Icon from '../../../components/Icon';
import Modal from '../../../components/ui/Modal';
import api from '../../../api';
import {
  formatLongDate, statusMeta, ymd
} from '../../../components/attendance/attendanceUtils';
import {
  EmptyState, InlineAlert, NotificationPill, PanelSkeleton, ReportingPill, StatCard,
  StatusPill, StudentHistoryModal, TEACHER_STATUSES, dateTime, pct
} from './attendanceShared';

const STATUS_BUTTONS = [
  { id: 'present', label: 'Present', short: 'P' },
  { id: 'absent', label: 'Absent', short: 'A' },
  { id: 'late', label: 'Late', short: 'L' },
  { id: 'excused', label: 'Excused', short: 'E' }
];

function teacherStatusMeta(status) {
  return statusMeta(status);
}

function RegisterRow({
  student, status, reason, locked, onStatus, onReason, onHistory, allowOverride, onOverride
}) {
  const meta = status ? teacherStatusMeta(status) : null;
  return (
    <div className={`attw-register-row${status === 'absent' || status === 'late' ? ' is-exception' : ''}`}>
      <div className="attw-register-student">
        <span className="attw-avatar attw-avatar-sm">
          {`${student.firstName?.charAt(0) || ''}${student.lastName?.charAt(0) || ''}`.toUpperCase() || '?'}
        </span>
        <span>
          <strong>{student.firstName} {student.lastName}</strong>
          <small>{student.studentId}{student.stream ? ` · ${student.stream}` : ''}</small>
        </span>
        {status && <span className={`attw-status-dot attw-status-dot-${meta?.tone || 'gray'}`} aria-label={meta?.label} />}
      </div>

      <div className="attw-register-status">
        {locked && !allowOverride ? (
          <div className="attw-locked-status">
            <StatusPill status={status} />
            <small>Set by absence review</small>
            <button type="button" className="attw-link-button" onClick={onOverride}>Correct record</button>
          </div>
        ) : (
          <div className="attw-status-buttons" role="group" aria-label={`Attendance status for ${student.firstName} ${student.lastName}`}>
            {STATUS_BUTTONS.map(option => (
              <button
                key={option.id}
                type="button"
                className={`attw-status-button attw-status-${option.id}${status === option.id ? ' is-active' : ''}`}
                aria-pressed={status === option.id}
                onClick={() => onStatus(option.id)}
              >
                <span className="attw-status-letter" aria-hidden="true">{option.short}</span>
                <span>{option.label}</span>
              </button>
            ))}
            {!status && <span className="attw-register-warning">No status yet</span>}
          </div>
        )}
      </div>

      <div className="attw-register-reason">
        {(status === 'absent' || status === 'late') ? (
          <input
            type="text"
            value={reason || ''}
            onChange={(event) => onReason(event.target.value)}
            placeholder={status === 'late' ? 'Reason for lateness (optional)' : 'Reason for absence (optional)'}
            aria-label={`Reason for ${student.firstName} ${student.lastName}`}
            maxLength={300}
          />
        ) : (
          <span className="attw-reason-placeholder">Reason appears for absent or late</span>
        )}
      </div>

      <button type="button" className="attw-icon-button" onClick={onHistory}
        aria-label={`View attendance history for ${student.firstName} ${student.lastName}`}>
        <Icon name="history" size={16} />
      </button>
    </div>
  );
}

function SaveConfirm({ open, onClose, onConfirm, saving, error, counts, corrections, date, className }) {
  return (
    <Modal
      open={open}
      onClose={saving ? undefined : onClose}
      title="Submit this register?"
      maxWidth={560}
      footer={(
        <div className="attw-modal-actions">
          <button type="button" className="attw-button attw-button-ghost" onClick={onClose} disabled={saving}>Keep editing</button>
          <button type="button" className="attw-button attw-button-primary" onClick={onConfirm} disabled={saving}>
            {saving ? <span className="attw-spinner" /> : <Icon name="checkCircle" size={15} />}
            {saving ? 'Saving register' : 'Submit attendance'}
          </button>
        </div>
      )}
    >
      <div className="attw-confirm">
        <p>
          <strong>{className}</strong> · {formatLongDate(date)}
        </p>
        <div className="attw-confirm-counts">
          {STATUS_BUTTONS.map(option => (
            <div key={option.id} className={`attw-confirm-count attw-confirm-${option.id}`}>
              <span>{option.label}</span>
              <strong>{counts[option.id] || 0}</strong>
            </div>
          ))}
        </div>
        {corrections > 0 ? (
          <InlineAlert tone="info">
            {corrections} existing record{corrections === 1 ? '' : 's'} will be corrected.
            Every change keeps the previous status in the audit history.
          </InlineAlert>
        ) : (
          <p className="attw-muted-copy">No existing record is being overwritten.</p>
        )}
        <InlineAlert tone="info">
          Families are alerted only for new absence or lateness facts. Re-saving an unchanged register does not resend an alert.
        </InlineAlert>
        {error && <InlineAlert tone="error">{error}</InlineAlert>}
      </div>
    </Modal>
  );
}

function BulkConfirm({ open, onClose, onConfirm, counts }) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Set students present?"
      maxWidth={520}
      footer={(
        <div className="attw-modal-actions">
          <button type="button" className="attw-button attw-button-ghost" onClick={onClose}>Cancel</button>
          <button type="button" className="attw-button attw-button-primary" onClick={onConfirm}>
            <Icon name="checkCircle" size={15} /> Set all present
          </button>
        </div>
      )}
    >
      <p>
        This marks {counts.total - counts.locked} of {counts.total} rows present, including {counts.existing} existing record{counts.existing === 1 ? '' : 's'}.
        Corrections are recorded in the attendance audit history and families are not re-notified for unchanged facts.
      </p>
      {counts.exceptions > 0 && (
        <InlineAlert tone="info">
          {counts.exceptions} row{counts.exceptions === 1 ? '' : 's'} currently marked absent, late or excused will be changed.
        </InlineAlert>
      )}
      {counts.locked > 0 && (
        <InlineAlert tone="info">
          {counts.locked} approved leave or approved absence row{counts.locked === 1 ? '' : 's'} will stay unchanged.
          Correct one explicitly from its row if the approval was wrong.
        </InlineAlert>
      )}
    </Modal>
  );
}

export default function TeacherWorkspace({ refreshSignal = 0, onDateChange }) {
  const [date, setDate] = useState(ymd());
  const [overview, setOverview] = useState(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [overviewError, setOverviewError] = useState('');
  const [overviewRefresh, setOverviewRefresh] = useState(0);
  const [selected, setSelected] = useState(null);
  const [classData, setClassData] = useState(null);
  const [classLoading, setClassLoading] = useState(false);
  const [classError, setClassError] = useState('');
  const [statuses, setStatuses] = useState({});
  const [reasons, setReasons] = useState({});
  const [initialSnapshot, setInitialSnapshot] = useState('{}');
  const [overrides, setOverrides] = useState(() => new Set());
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saveSuccess, setSaveSuccess] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [historyStudent, setHistoryStudent] = useState(null);
  const [classRefresh, setClassRefresh] = useState(0);

  useEffect(() => {
    let live = true;
    setOverviewLoading(true);
    setOverviewError('');
    api.get('/attendance/teacher', { params: { date } })
      .then((res) => { if (live) setOverview(res.data); })
      .catch((err) => { if (live) setOverviewError(err.response?.data?.error || 'Could not load your attendance workspace.'); })
      .finally(() => { if (live) setOverviewLoading(false); });
    return () => { live = false; };
  }, [date, overviewRefresh, refreshSignal]);

  useEffect(() => {
    onDateChange?.(date);
  }, [date, onDateChange]);

  useEffect(() => {
    if (!selected) return undefined;
    let live = true;
    setClassLoading(true);
    setClassError('');
    api.get('/features/attendance/class', {
      params: { date, grade: selected.grade, section: selected.section }
    })
      .then((res) => {
        if (!live) return;
        setClassData(res.data);
        const nextStatuses = {};
        const nextReasons = {};
        for (const student of res.data.students || []) {
          const record = res.data.records?.[student.studentId];
          nextStatuses[student.studentId] = record?.status || '';
          nextReasons[student.studentId] = record?.reason || '';
        }
        setStatuses(nextStatuses);
        setReasons(nextReasons);
        setInitialSnapshot(JSON.stringify({ statuses: nextStatuses, reasons: nextReasons }));
        setOverrides(new Set());
        setSearch('');
      })
      .catch((err) => { if (live) setClassError(err.response?.data?.error || 'Could not load this class register.'); })
      .finally(() => { if (live) setClassLoading(false); });
    return () => { live = false; };
  }, [selected, date, classRefresh]);

  const dirty = useMemo(() => JSON.stringify({ statuses, reasons }) !== initialSnapshot, [statuses, reasons, initialSnapshot]);

  useEffect(() => {
    if (!dirty) return undefined;
    const handler = (event) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  const counts = useMemo(() => {
    const next = { present: 0, absent: 0, late: 0, excused: 0, granted_leave: 0, approved_absence: 0, blank: 0 };
    for (const student of classData?.students || []) {
      const status = statuses[student.studentId];
      if (!status) next.blank += 1;
      else if (Object.prototype.hasOwnProperty.call(next, status)) next[status] += 1;
    }
    return next;
  }, [classData, statuses]);

  const correctionCount = useMemo(() => {
    if (!classData) return 0;
    return (classData.students || []).filter(student => {
      const previous = classData.records?.[student.studentId];
      if (!previous) return false;
      return previous.status !== statuses[student.studentId]
        || String(previous.reason || '') !== String(reasons[student.studentId] || '');
    }).length;
  }, [classData, statuses, reasons]);

  const bulkCounts = useMemo(() => {
    const rows = classData?.students || [];
    const locked = rows.filter(student => {
      const status = statuses[student.studentId];
      return !!status && !TEACHER_STATUSES.includes(status);
    }).length;
    const existing = rows.filter(student => {
      if (!classData?.records?.[student.studentId]?.status) return false;
      const status = statuses[student.studentId];
      return !status || TEACHER_STATUSES.includes(status);
    }).length;
    const exceptions = rows.filter(student => {
      const status = statuses[student.studentId];
      return TEACHER_STATUSES.includes(status) && status !== 'present';
    }).length;
    return { total: rows.length, existing, exceptions, locked };
  }, [classData, statuses]);

  const classRows = useMemo(() => {
    if (!classData) return [];
    return (classData.students || []).filter(student => {
      if (!search.trim()) return true;
      const haystack = `${student.firstName} ${student.lastName} ${student.studentId}`.toLowerCase();
      return haystack.includes(search.trim().toLowerCase());
    });
  }, [classData, search]);

  const resetClassState = () => {
    setClassData(null);
    setClassLoading(true);
    setStatuses({});
    setReasons({});
    setInitialSnapshot('{}');
    setOverrides(new Set());
    setClassError('');
    setSearch('');
    setSaveError('');
    setSaveSuccess('');
  };

  const switchTo = (row) => {
    if (dirty && !window.confirm('Discard unsaved attendance changes?')) return;
    resetClassState();
    setSelected({ grade: row.grade, section: row.section || '', key: row.key || `${row.grade}|${row.section || ''}`, label: row.label });
  };

  const chooseClass = (row) => {
    if (selected?.key === (row.key || `${row.grade}|${row.section || ''}`)) return;
    switchTo(row);
  };

  const changeDate = (nextDate) => {
    if (!nextDate || nextDate === date) return;
    if (dirty && !window.confirm('Discard unsaved attendance changes?')) return;
    setDate(nextDate);
    setSelected(null);
    setClassData(null);
    setStatuses({});
    setReasons({});
    setInitialSnapshot('{}');
    setSaveSuccess('');
    setSaveError('');
  };

  const clearSaveFeedback = () => {
    setSaveSuccess('');
    setSaveError('');
  };

  const setStatus = (studentId, status) => {
    clearSaveFeedback();
    setStatuses(current => ({ ...current, [studentId]: status }));
    if (status !== 'absent' && status !== 'late') {
      setReasons(current => ({ ...current, [studentId]: '' }));
    }
  };

  const markUnrecordedPresent = () => {
    clearSaveFeedback();
    setStatuses(current => {
      const next = { ...current };
      for (const student of classData?.students || []) {
        if (!next[student.studentId]) next[student.studentId] = 'present';
      }
      return next;
    });
  };

  const setAllPresent = () => {
    clearSaveFeedback();
    // Approved leave and approved-absence rows are decisions made elsewhere. A
    // bulk shortcut must not silently erase them; the teacher can still correct
    // one explicitly with “Correct record”.
    setStatuses(current => {
      const next = { ...current };
      for (const student of classData?.students || []) {
        const status = next[student.studentId];
        if (status && !TEACHER_STATUSES.includes(status)) continue;
        next[student.studentId] = 'present';
      }
      return next;
    });
    setReasons(current => {
      const next = { ...current };
      for (const student of classData?.students || []) {
        const status = statuses[student.studentId];
        if (status && !TEACHER_STATUSES.includes(status)) continue;
        next[student.studentId] = '';
      }
      return next;
    });
    setOverrides(new Set());
    setBulkOpen(false);
  };

  const openConfirm = () => {
    const blank = (classData?.students || []).filter(student => !statuses[student.studentId]).length;
    if (blank) {
      setSaveError(`${blank} student${blank === 1 ? '' : 's'} still need a status. Use “Mark unrecorded present” or choose a status for each row.`);
      return;
    }
    setSaveError('');
    setConfirmOpen(true);
  };

  const submitRegister = async () => {
    setSaving(true);
    setSaveError('');
    try {
      const records = (classData?.students || []).map(student => ({
        studentId: student.studentId,
        status: statuses[student.studentId],
        reason: reasons[student.studentId] || ''
      }));
      const res = await api.post('/features/attendance/mark', { date, records });
      const savedCount = res.data.saved ?? records.length;
      setConfirmOpen(false);
      setSaveSuccess(
        `Register submitted at ${new Date(res.data.submittedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}. `
        + `${savedCount} record${savedCount === 1 ? '' : 's'} saved`
        + (res.data.corrected ? `, ${res.data.corrected} correction${res.data.corrected === 1 ? '' : 's'} kept in audit history.` : '.')
      );
      setOverviewRefresh(key => key + 1);
      setClassRefresh(key => key + 1);
    } catch (err) {
      setSaveError(err.response?.data?.error || 'Could not save the register. Your changes are still on screen.');
    } finally {
      setSaving(false);
    }
  };

  const openFollowUp = (row) => {
    if (dirty && !window.confirm('Discard unsaved attendance changes?')) return;
    resetClassState();
    setDate(row.date);
    setSelected({
      grade: row.grade,
      section: row.section || '',
      key: `${row.grade}|${row.section || ''}`,
      label: `Grade ${row.grade}${row.section ? ` · ${row.section}` : ''}`
    });
  };

  const summary = overview?.summary || {};
  const classes = overview?.classes || [];

  return (
    <div className="attw-teacher">
      <div className="attw-teacher-toolbar">
        <div>
          <span className="attw-chip attw-chip-green">Daily homeroom register</span>
          <span className="attw-toolbar-copy">Only your assigned homeroom classes appear here.</span>
        </div>
        <div className="attw-toolbar-actions">
          <label className="attw-date-inline">
            <Icon name="calendar" size={15} />
            <input type="date" value={date} onChange={(event) => changeDate(event.target.value)} aria-label="Register date" />
          </label>
          <button type="button" className="attw-button attw-button-soft" onClick={() => setOverviewRefresh(key => key + 1)}>
            <Icon name="refresh" size={15} /> Refresh
          </button>
        </div>
      </div>

      {overviewError && <InlineAlert tone="error">{overviewError}</InlineAlert>}

      {overviewLoading && !overview ? (
        <div className="attw-stats">
          {Array.from({ length: 4 }, (_, index) => (
            <div key={index} className="attw-stat attw-stat-skeleton">
              <span className="attw-skeleton attw-skeleton-label" />
              <span className="attw-skeleton attw-skeleton-value" />
            </div>
          ))}
        </div>
      ) : overviewError && !overview ? (
        <div className="attw-panel">
          <EmptyState
            icon="alert"
            title="Your attendance workspace could not load"
            hint={overviewError}
            action={(
              <button type="button" className="attw-button" onClick={() => setOverviewRefresh(key => key + 1)}>
                Try again
              </button>
            )}
          />
        </div>
      ) : overview && classes.length === 0 ? (
        <div className="attw-panel">
          <EmptyState
            icon="grad"
            title="No homeroom class is assigned to you"
            hint="A homeroom assignment is required before you can take attendance. Ask the director or academic coordinator to assign your class."
          />
        </div>
      ) : (
        <>
          <div className="attw-stats">
            <StatCard icon="clipboard" label="Today’s classes" value={summary.classes || 0}
              detail={`${summary.expected || 0} students expected`} tone="blue" />
            <StatCard icon="checkCircle" label="Completed" value={summary.completed || 0}
              detail={`${summary.recorded || 0} students recorded`} tone="green" />
            <StatCard icon="clock" label="Still to take" value={summary.remaining || 0}
              detail="Classes without a full register" tone={summary.remaining ? 'amber' : 'green'} />
            <StatCard icon="chat" label="Family replies" value={summary.unresolvedAlerts || 0}
              detail={`${summary.acknowledgedAlerts || 0} acknowledged · last 14 days`} tone={summary.unresolvedAlerts ? 'amber' : 'green'} />
          </div>

          <div className="attw-teacher-classes">
            {classes.map(row => (
              <button
                key={row.key}
                type="button"
                className={`attw-class-card${selected?.key === row.key ? ' is-selected' : ''}`}
                onClick={() => chooseClass(row)}
              >
                <div className="attw-class-card-top">
                  <span className="attw-class-card-label">{row.label}</span>
                  <ReportingPill status={row.reportingStatus} />
                </div>
                <div className="attw-class-card-counts">
                  <span><strong>{row.recorded}</strong> recorded</span>
                  <span><strong>{row.missing}</strong> remaining</span>
                </div>
                <div className="attw-class-card-foot">
                  <span>{row.rate != null ? `${pct(row.rate)} attendance` : 'No register yet'}</span>
                  <span className="attw-class-card-action">
                    {row.reportingStatus === 'submitted' ? 'Review' : 'Take attendance'}
                    <Icon name="chevronRight" size={14} />
                  </span>
                </div>
              </button>
            ))}
          </div>

          {selected && (
            <div className="attw-panel attw-register-panel">
              <div className="attw-register-head">
                <div>
                  <div className="attw-panel-title">{selected.label}</div>
                  <div className="attw-panel-sub">
                    {formatLongDate(date)} · {classData?.students?.length || 0} students
                    {classData?.summary?.lastSubmittedAt ? ` · last saved ${dateTime(classData.summary.lastSubmittedAt)}` : ' · no register yet'}
                  </div>
                </div>
                <div className="attw-register-head-actions">
                  {dirty && <span className="attw-chip attw-chip-amber">Unsaved changes</span>}
                  <button type="button" className="attw-button attw-button-primary" onClick={openConfirm} disabled={saving || classLoading || !classData}>
                    <Icon name="checkCircle" size={15} /> Save register
                  </button>
                </div>
              </div>

              {classError && <InlineAlert tone="error">{classError}</InlineAlert>}
              {saveError && <InlineAlert tone="error">{saveError}</InlineAlert>}
              {saveSuccess && <InlineAlert tone="success">{saveSuccess}</InlineAlert>}
              {classData?.readOnly && <InlineAlert tone="info">Your account has read-only attendance access.</InlineAlert>}

              {classError && !classData && !classLoading && (
                <EmptyState
                  icon="alert"
                  title="This class register could not load"
                  hint="Your changes are safe. Try loading the class again."
                  action={(
                    <button type="button" className="attw-button" onClick={() => setClassRefresh(key => key + 1)}>
                      Try again
                    </button>
                  )}
                />
              )}

              {classLoading && !classData ? <PanelSkeleton rows={8} /> : classData && (
                <>
                  <div className="attw-register-summary">
                    <div className="attw-register-counts">
                      {STATUS_BUTTONS.map(option => (
                        <span key={option.id} className={`attw-register-count attw-register-count-${option.id}`}>
                          <strong>{counts[option.id] || 0}</strong> {option.label.toLowerCase()}
                        </span>
                      ))}
                      {counts.blank > 0 && <span className="attw-register-count attw-register-count-blank"><strong>{counts.blank}</strong> not set</span>}
                    </div>
                    <div className="attw-register-tools">
                      <div className="attw-search attw-search-sm">
                        <Icon name="search" size={15} />
                        <input type="search" value={search} onChange={(event) => setSearch(event.target.value)}
                          placeholder="Find a student" aria-label="Find a student in this register" />
                      </div>
                      {counts.blank > 0 && (
                        <button type="button" className="attw-button attw-button-soft" onClick={markUnrecordedPresent}>
                          Mark unrecorded present
                        </button>
                      )}
                      <button type="button" className="attw-button attw-button-ghost" onClick={() => setBulkOpen(true)}>
                        Set all present
                      </button>
                    </div>
                  </div>

                  {classData.students.length === 0 ? (
                    <EmptyState icon="users" title="No active students in this class" hint="Check the class assignment with the office." />
                  ) : (
                    <>
                      <div className="attw-register-columns" aria-hidden="true">
                        <span>Student</span>
                        <span>Status</span>
                        <span>Reason</span>
                        <span />
                      </div>
                      <div className="attw-register-list">
                        {classRows.map(student => {
                          const status = statuses[student.studentId];
                          const locked = status && !TEACHER_STATUSES.includes(status);
                          return (
                            <RegisterRow
                              key={student.studentId}
                              student={student}
                              status={status}
                              reason={reasons[student.studentId]}
                              locked={locked}
                              allowOverride={overrides.has(student.studentId)}
                              onOverride={() => setOverrides(current => {
                                const next = new Set(current);
                                next.add(student.studentId);
                                return next;
                              })}
                              onStatus={(nextStatus) => setStatus(student.studentId, nextStatus)}
                              onReason={(value) => {
                                clearSaveFeedback();
                                setReasons(current => ({ ...current, [student.studentId]: value }));
                              }}
                              onHistory={() => setHistoryStudent({
                                studentId: student.studentId,
                                studentName: `${student.firstName} ${student.lastName}`
                              })}
                            />
                          );
                        })}
                        {classRows.length === 0 && (
                          <EmptyState icon="search" title="No student matches that search" hint="Clear the search to see the full register." />
                        )}
                      </div>
                      <div className="attw-register-foot">
                        <span>
                          {dirty ? 'You have unsaved changes.' : 'Register matches the last saved state.'}
                          {correctionCount > 0 ? ` ${correctionCount} correction${correctionCount === 1 ? '' : 's'} pending.` : ''}
                        </span>
                        <button type="button" className="attw-button attw-button-primary" onClick={openConfirm} disabled={saving || classLoading}>
                          <Icon name="checkCircle" size={15} /> Save register
                        </button>
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          )}

          {!selected && (
            <div className="attw-teacher-lower">
              <div className="attw-panel attw-panel-flat">
                <div className="attw-panel-head">
                  <div>
                    <div className="attw-panel-title">Recent submissions</div>
                    <div className="attw-panel-sub">The last seven days in your homeroom classes.</div>
                  </div>
                </div>
                {(overview?.recent || []).length === 0 ? (
                  <EmptyState icon="history" title="No recent submissions" hint="Take today’s register to start the history." />
                ) : (
                  <div className="attw-table-wrap">
                    <table className="attw-table">
                      <thead><tr><th>Date</th><th>Class</th><th>Recorded</th><th>Absent</th><th>Late</th><th>Last saved</th></tr></thead>
                      <tbody>
                        {overview.recent.map(row => (
                          <tr key={`${row.date}-${row.grade}-${row.section}`}>
                            <td>{row.date}</td>
                            <td>{row.label}</td>
                            <td>{row.recorded}</td>
                            <td>{row.absent}</td>
                            <td>{row.late}</td>
                            <td>{dateTime(row.updatedAt)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div className="attw-panel attw-panel-flat">
                <div className="attw-panel-head">
                  <div>
                    <div className="attw-panel-title">Family follow-ups</div>
                    <div className="attw-panel-sub">Replies to alerts for students in your homeroom.</div>
                  </div>
                </div>
                {(overview?.followUps || []).length === 0 ? (
                  <EmptyState icon="chat" title="No family alerts in the last 14 days" hint="Alerts appear when a child is marked absent or late." />
                ) : (
                  <div className="attw-followup-mini-list">
                    {overview.followUps.slice(0, 8).map(row => (
                      <button key={row._id} type="button" className="attw-followup-mini" onClick={() => openFollowUp(row)}>
                        <span className="attw-followup-mini-main">
                          <strong>{row.studentName}</strong>
                          <small>{row.label || `Grade ${row.grade}${row.section ? ` · ${row.section}` : ''}`} · {row.date}</small>
                          {row.parentReason && <em>“{row.parentReason}”</em>}
                        </span>
                        <span className="attw-followup-mini-side">
                          {row.acknowledged
                            ? <span className="attw-chip attw-chip-green">Replied</span>
                            : <span className="attw-chip attw-chip-amber">Awaiting reply</span>}
                          <NotificationPill notification={row.notification} />
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}

      <SaveConfirm
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={submitRegister}
        saving={saving}
        error={saveError}
        counts={counts}
        corrections={correctionCount}
        date={date}
        className={selected?.label || 'Register'}
      />

      <BulkConfirm
        open={bulkOpen}
        onClose={() => setBulkOpen(false)}
        onConfirm={setAllPresent}
        counts={bulkCounts}
      />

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
