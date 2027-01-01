import { useEffect, useMemo, useState } from 'react';
import Icon from '../../../components/Icon';
import Modal from '../../../components/ui/Modal';
import api from '../../../api';
import {
  EmptyState, InlineAlert, NotificationPill, PanelSkeleton, StatCard, StatusPill,
  StudentHistoryModal, dateTime, pct, shortDate
} from './attendanceShared';

const STATUS_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'awaiting', label: 'Awaiting reply' },
  { id: 'acknowledged', label: 'Acknowledged' },
  { id: 'explained', label: 'Explained' }
];

const RESPONSE_META = {
  none: { label: 'No reply', tone: 'amber' },
  acknowledged: { label: 'Acknowledged', tone: 'green' },
  explained: { label: 'Reason given', tone: 'blue' }
};

function ResponsePill({ alert }) {
  const meta = RESPONSE_META[alert.response] || RESPONSE_META.none;
  return <span className={`attw-chip attw-chip-${meta.tone}`}>{meta.label}</span>;
}

function AlertFilters({
  status, setStatus, delivery, setDelivery, search, setSearch, includeResolved, setIncludeResolved,
  onClear, hasFilters
}) {
  return (
    <div className="attw-alert-filters">
      <div className="attw-search">
        <Icon name="search" size={16} />
        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search student name or ID"
          aria-label="Search family alerts"
        />
      </div>
      <div className="attw-segmented" role="group" aria-label="Family response filter">
        {STATUS_FILTERS.map(option => (
          <button
            key={option.id}
            type="button"
            className={status === option.id ? 'is-active' : ''}
            aria-pressed={status === option.id}
            onClick={() => setStatus(option.id)}
          >
            {option.label}
          </button>
        ))}
      </div>
      <label className="attw-select-inline">
        <span>Delivery</span>
        <select value={delivery} onChange={(event) => setDelivery(event.target.value)}>
          <option value="">Any delivery state</option>
          <option value="sent">Sent to family</option>
          <option value="pending">Not attempted</option>
          <option value="failed">Delivery failed</option>
        </select>
      </label>
      <label className="attw-check">
        <input
          type="checkbox"
          checked={includeResolved}
          onChange={(event) => setIncludeResolved(event.target.checked)}
        />
        Show corrected alerts
      </label>
      {hasFilters && (
        <button type="button" className="attw-button attw-button-ghost" onClick={onClear}>
          Clear filters
        </button>
      )}
    </div>
  );
}

function AlertDetail({
  alert, onClose, onSaved, onRefresh, onOpenClass, onOpenStudent
}) {
  const [note, setNote] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [noteError, setNoteError] = useState('');
  const [confirmRetry, setConfirmRetry] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState('');
  const [retryNotice, setRetryNotice] = useState('');
  const [workingAlert, setWorkingAlert] = useState(alert);

  const history = workingAlert?.attendance?.statusHistory || [];

  const saveFollowUp = async () => {
    if (!note.trim()) {
      setNoteError('Write a short follow-up note first.');
      return;
    }
    setSavingNote(true);
    setNoteError('');
    try {
      const res = await api.post(`/absence/attendance-alerts/${workingAlert._id}/followup`, { note });
      const updated = {
        ...workingAlert,
        followUps: [...(workingAlert.followUps || []), res.data.followUp],
        lastUpdated: res.data.followUp.at
      };
      setWorkingAlert(updated);
      setNote('');
      onSaved(updated);
      onRefresh?.();
    } catch (err) {
      setNoteError(err.response?.data?.error || 'Could not save the follow-up note.');
    } finally {
      setSavingNote(false);
    }
  };

  const retryNotification = async () => {
    if (!confirmRetry) {
      setConfirmRetry(true);
      return;
    }
    setRetrying(true);
    setRetryError('');
    setRetryNotice('');
    try {
      const res = await api.post(`/absence/attendance-alerts/${workingAlert._id}/retry`);
      const updated = {
        ...workingAlert,
        notification: res.data.notification,
        notificationAttempts: (workingAlert.notificationAttempts || 0) + 1
      };
      setWorkingAlert(updated);
      setConfirmRetry(false);
      if (res.data.notification?.status === 'sent') {
        setRetryNotice('A new alert was queued to the family’s enabled channels.');
      } else {
        setRetryError(res.data.notification?.detail || 'The resend was attempted, but no channel accepted it.');
      }
      onSaved(updated);
      onRefresh?.();
    } catch (err) {
      setRetryError(err.response?.data?.error || 'Could not retry the notification.');
    } finally {
      setRetrying(false);
    }
  };

  if (!workingAlert) return null;

  return (
    <Modal
      open
      title={`Family follow-up — ${workingAlert.studentName}`}
      onClose={onClose}
      maxWidth={980}
      footer={(
        <div className="attw-modal-actions">
          <button type="button" className="attw-button attw-button-ghost" onClick={onClose}>Close</button>
          <button
            type="button"
            className="attw-button attw-button-soft"
            onClick={() => onOpenStudent(workingAlert.studentId, workingAlert.studentName)}
          >
            <Icon name="history" size={15} /> Student history
          </button>
          {workingAlert.grade != null && workingAlert.section && (
            <button
              type="button"
              className="attw-button attw-button-soft"
              onClick={() => onOpenClass(workingAlert.grade, workingAlert.section, workingAlert.date)}
            >
              <Icon name="clipboard" size={15} /> Open class register
            </button>
          )}
        </div>
      )}
    >
      <div className="attw-alert-detail">
        <div className="attw-alert-student">
          <span className="attw-avatar">{String(workingAlert.studentName || '?').split(' ').map(part => part.charAt(0)).slice(0, 2).join('')}</span>
          <div>
            <strong>{workingAlert.studentName}</strong>
            <span>ID {workingAlert.studentId} · Grade {workingAlert.grade}{workingAlert.section ? ` · ${workingAlert.section}` : ''}</span>
          </div>
          <span className="attw-spacer" />
          <StatusPill status={workingAlert.status} />
          <ResponsePill alert={workingAlert} />
          {workingAlert.resolvedAt && <span className="attw-chip attw-chip-muted">Resolved by correction</span>}
        </div>

        {workingAlert.resolvedAt && (
          <InlineAlert tone="info">
            This alert was resolved on {dateTime(workingAlert.resolvedAt)} after the register was corrected
            {workingAlert.attendance?.status ? ` to ${workingAlert.attendance.status.replace('_', ' ')}` : ''}.
            It is retained for audit and no longer counts as an active follow-up.
          </InlineAlert>
        )}

        <div className="attw-detail-grid">
          <section className="attw-detail-card">
            <h3>Attendance fact</h3>
            <div className="attw-fact-row"><span>Date</span><strong>{shortDate(workingAlert.date)}</strong></div>
            <div className="attw-fact-row"><span>Status</span><StatusPill status={workingAlert.status} /></div>
            <div className="attw-fact-row"><span>School reason</span><strong>{workingAlert.reason || 'No reason recorded'}</strong></div>
            <div className="attw-fact-row"><span>Classification</span><strong>{workingAlert.attendance?.classification || '—'}</strong></div>
            <div className="attw-fact-row"><span>Explanation review</span><strong>{workingAlert.attendance?.explanationStatus || 'Not submitted'}</strong></div>
            <div className="attw-fact-row"><span>Recorded by</span><strong>{workingAlert.recordedByName || workingAlert.attendance?.recordedByType || '—'}</strong></div>
            <div className="attw-fact-row"><span>Last change</span><strong>{dateTime(workingAlert.attendance?.updatedAt || workingAlert.lastUpdated)}</strong></div>
          </section>

          <section className="attw-detail-card">
            <h3>Family response</h3>
            {workingAlert.acknowledged ? (
              <>
                <div className="attw-fact-row"><span>State</span><ResponsePill alert={workingAlert} /></div>
                <div className="attw-fact-row"><span>Replied</span><strong>{dateTime(workingAlert.acknowledgedAt)}</strong></div>
                <div className="attw-fact-row"><span>By</span><strong>{workingAlert.acknowledgedBy || 'Family account'}</strong></div>
                {workingAlert.parentReason ? (
                  <blockquote className="attw-quote">“{workingAlert.parentReason}”</blockquote>
                ) : (
                  <p className="attw-muted-copy">The family acknowledged the alert without adding a reason.</p>
                )}
                <p className="attw-muted-copy">
                  A family reply is not an approved leave or an excused absence. Those follow the existing absence review workflow.
                </p>
              </>
            ) : (
              <>
                <div className="attw-fact-row">
                  <span>State</span>
                  {workingAlert.resolvedAt
                    ? <span className="attw-chip attw-chip-muted">Resolved before reply</span>
                    : <span className="attw-chip attw-chip-amber">Awaiting reply</span>}
                </div>
                <p className="attw-muted-copy">
                  {workingAlert.resolvedAt
                    ? 'The register was corrected before the family acknowledged this alert. No reply is outstanding, but the original alert is retained for audit.'
                    : 'No family acknowledgement has been recorded. If the alert never reached the family, check delivery below and resend explicitly.'}
                </p>
              </>
            )}
          </section>

          <section className="attw-detail-card">
            <h3>Notification delivery</h3>
            <div className="attw-fact-row"><span>State</span><NotificationPill notification={workingAlert.notification} /></div>
            <div className="attw-fact-row"><span>Channels</span><strong>{workingAlert.notification?.channels?.length ? workingAlert.notification.channels.join(' + ') : 'None'}</strong></div>
            <div className="attw-fact-row"><span>Last attempt</span><strong>{dateTime(workingAlert.notification?.lastAttemptAt)}</strong></div>
            <div className="attw-fact-row"><span>Attempts</span><strong>{workingAlert.notificationAttempts || 0}</strong></div>
            <p className="attw-muted-copy">{workingAlert.notification?.detail || 'No delivery detail recorded.'}</p>
            {!workingAlert.resolvedAt && (
              <>
                {retryNotice && <InlineAlert tone="success">{retryNotice}</InlineAlert>}
                {retryError && <InlineAlert tone="error">{retryError}</InlineAlert>}
                {confirmRetry && !retryNotice && (
                  <InlineAlert tone="info">
                    Resend this alert to the family? This is an explicit new notification, not a side effect of saving the register.
                  </InlineAlert>
                )}
                <button
                  type="button"
                  className={`attw-button ${confirmRetry ? 'attw-button-primary' : 'attw-button-soft'}`}
                  onClick={retryNotification}
                  disabled={retrying}
                >
                  {retrying ? <span className="attw-spinner" /> : <Icon name="send" size={15} />}
                  {retrying ? 'Sending' : confirmRetry ? 'Confirm resend' : 'Resend alert'}
                </button>
                {confirmRetry && !retrying && (
                  <button type="button" className="attw-button attw-button-ghost" onClick={() => setConfirmRetry(false)}>Cancel</button>
                )}
              </>
            )}
          </section>
        </div>

        {workingAlert.attendance?.statusHistory?.length ? (
          <section className="attw-detail-card">
            <h3>Register correction history</h3>
            <ul className="attw-timeline">
              {history.map((entry, index) => (
                <li key={`${entry.changedAt}-${index}`}>
                  <span className="attw-timeline-dot" />
                  <div>
                    <strong>
                      {entry.action === 'correction' ? 'Corrected' : 'Recorded'}
                      {entry.previousStatus ? ` from ${entry.previousStatus.replace('_', ' ')}` : ''}
                      {` to ${String(entry.status || '').replace('_', ' ')}`}
                    </strong>
                    <span className="attw-timeline-time">{dateTime(entry.changedAt)} · {entry.changedByType || 'staff'}</span>
                    {entry.reason && <p>{entry.reason}</p>}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <section className="attw-detail-card">
          <h3>Office follow-up</h3>
          {(workingAlert.followUps || []).length === 0 ? (
            <p className="attw-muted-copy">No office follow-up has been logged yet.</p>
          ) : (
            <ul className="attw-timeline">
              {workingAlert.followUps.map((entry, index) => (
                <li key={`${entry.at}-${index}`}>
                  <span className="attw-timeline-dot" />
                  <div>
                    <strong>{entry.byName || 'Office follow-up'}</strong>
                    <span className="attw-timeline-time">{dateTime(entry.at)}</span>
                    <p>{entry.note}</p>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {noteError && <InlineAlert tone="error">{noteError}</InlineAlert>}
          <label className="attw-field">
            <span>Add a follow-up note</span>
            <textarea
              rows={3}
              maxLength={1000}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Example: Phoned the family; they will send a medical note to the office."
            />
            <small>{note.length}/1000 · Append-only; the family’s own words are never edited.</small>
          </label>
          <button type="button" className="attw-button attw-button-primary" onClick={saveFollowUp} disabled={savingNote}>
            {savingNote ? <span className="attw-spinner" /> : <Icon name="plus" size={15} />}
            {savingNote ? 'Saving note' : 'Save follow-up'}
          </button>
        </section>
      </div>
    </Modal>
  );
}

export default function FamilyAlerts({ filters, onOpenClass, refreshSignal, onSummaryChange }) {
  const [status, setStatus] = useState('all');
  const [delivery, setDelivery] = useState('');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [includeResolved, setIncludeResolved] = useState(false);
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null);
  const [historyStudent, setHistoryStudent] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 320);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    setPage(1);
  }, [status, delivery, debouncedSearch, includeResolved, filters.from, filters.to, filters.grade, filters.section]);

  const params = useMemo(() => {
    const next = {
      from: filters.from,
      to: filters.to,
      page,
      limit: 25,
      status,
      includeResolved: includeResolved ? 'true' : 'false'
    };
    if (delivery) next.delivery = delivery;
    if (debouncedSearch) next.search = debouncedSearch;
    if (filters.grade !== '' && filters.grade != null) next.grade = filters.grade;
    if (filters.section) next.section = filters.section;
    return next;
  }, [filters.from, filters.to, filters.grade, filters.section, page, status, delivery, debouncedSearch, includeResolved]);

  useEffect(() => {
    let live = true;
    const initial = !data;
    if (initial) setLoading(true);
    setError('');
    api.get('/absence/attendance-alerts/staff', { params })
      .then((res) => {
        if (!live) return;
        setData(res.data);
        onSummaryChange?.(res.data.summary);
      })
      .catch((err) => {
        if (live) setError(err.response?.data?.error || 'Could not load family acknowledgements.');
      })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, refreshSignal, reloadKey]);

  useEffect(() => {
    const pages = data?.pagination?.pages || 1;
    if (page > pages) setPage(pages);
  }, [data, page]);

  const updateAlert = (updated) => {
    setSelected(updated);
    setData(current => current ? {
      ...current,
      alerts: current.alerts.map(row => row._id === updated._id ? updated : row)
    } : current);
  };

  const clearFilters = () => {
    setStatus('all');
    setDelivery('');
    setSearch('');
    setDebouncedSearch('');
    setIncludeResolved(false);
    setPage(1);
  };

  const hasFilters = status !== 'all' || delivery || search || includeResolved;
  const summary = data?.summary || {};

  return (
    <div className="attw-alerts">
      <div className="attw-stats attw-stats-alerts">
        <StatCard icon="chat" label="Alerts in period" value={summary.total || 0}
          detail={`${data?.window ? `${shortDate(data.window.from)} – ${shortDate(data.window.to)}` : 'Selected period'}`} tone="blue" />
        <StatCard icon="clock" label="Awaiting reply" value={summary.awaiting || 0}
          detail="No family acknowledgement yet" tone={summary.awaiting ? 'amber' : 'green'} />
        <StatCard icon="checkCircle" label="Acknowledged" value={summary.acknowledged || 0}
          detail={`${summary.explained || 0} included a family reason`} tone="green" />
        <StatCard icon="trend" label="Response rate" value={pct(summary.responseRate)}
          detail="Acknowledgements ÷ alerts in period" tone="blue" />
        <StatCard icon="alert" label="Delivery failed" value={summary.delivery?.failed || 0}
          detail="No parent account or channel disabled" tone={summary.delivery?.failed ? 'red' : 'green'} />
      </div>

      <div className="attw-panel attw-alerts-panel">
        <div className="attw-panel-head attw-panel-head-wrap">
          <div>
            <div className="attw-panel-title">Family acknowledgements</div>
            <div className="attw-panel-sub">
              Alerts raised by the register. A reply is recorded beside the attendance fact; it never rewrites it.
            </div>
          </div>
          <button type="button" className="attw-button attw-button-soft" onClick={() => setReloadKey(key => key + 1)}>
            <Icon name="refresh" size={15} /> Refresh
          </button>
        </div>

        <AlertFilters
          status={status} setStatus={setStatus}
          delivery={delivery} setDelivery={setDelivery}
          search={search} setSearch={setSearch}
          includeResolved={includeResolved} setIncludeResolved={setIncludeResolved}
          onClear={clearFilters} hasFilters={hasFilters}
        />

        {error && data && <InlineAlert tone="error">{error} Showing the last loaded alerts.</InlineAlert>}

        {loading && !data ? <PanelSkeleton rows={7} /> : error && !data ? (
          <EmptyState
            icon="alert"
            title="Family acknowledgements could not load"
            hint={error}
            action={(
              <button type="button" className="attw-button" onClick={() => setReloadKey(key => key + 1)}>
                Try again
              </button>
            )}
          />
        ) : !data || data.alerts.length === 0 ? (
          <EmptyState
            icon="chat"
            title={hasFilters ? 'No family alerts match these filters' : 'No attendance alerts in this period'}
            hint={hasFilters
              ? 'Try clearing the response or delivery filter, or widen the reporting period.'
              : 'Alerts appear here when the register marks a student absent or late. Missing registers do not create alerts.'}
            action={hasFilters ? <button type="button" className="attw-button" onClick={clearFilters}>Clear filters</button> : null}
          />
        ) : (
          <>
            <div className="attw-table-wrap">
              <table className="attw-table attw-table-clickable attw-alerts-table">
                <thead>
                  <tr>
                    <th>Student</th>
                    <th>Date</th>
                    <th>Register</th>
                    <th>School reason</th>
                    <th>Family response</th>
                    <th>Delivery</th>
                    <th>Last updated</th>
                    <th aria-label="Review alert" />
                  </tr>
                </thead>
                <tbody>
                  {data.alerts.map(alert => (
                    <tr key={alert._id} onClick={() => setSelected(alert)}>
                      <td>
                        <div className="attw-student-cell">
                          <span className="attw-avatar attw-avatar-sm">
                            {String(alert.studentName || '?').split(' ').map(part => part.charAt(0)).slice(0, 2).join('')}
                          </span>
                          <span>
                            <strong>{alert.studentName}</strong>
                            <small>Grade {alert.grade}{alert.section ? ` · ${alert.section}` : ''} · {alert.studentId}</small>
                          </span>
                        </div>
                      </td>
                      <td>{shortDate(alert.date)}</td>
                      <td>
                        <div className="attw-stack-tight">
                          <StatusPill status={alert.status} />
                          {alert.resolvedAt && <span className="attw-chip attw-chip-muted">Corrected</span>}
                        </div>
                      </td>
                      <td className="attw-reason-cell">{alert.reason || <span className="text-muted">No reason recorded</span>}</td>
                      <td>
                        <div className="attw-stack-tight">
                          <ResponsePill alert={alert} />
                          {alert.parentReason && <small className="attw-truncate" title={alert.parentReason}>{alert.parentReason}</small>}
                        </div>
                      </td>
                      <td><NotificationPill notification={alert.notification} /></td>
                      <td className="attw-nowrap">{dateTime(alert.lastUpdated)}</td>
                      <td>
                        <button type="button" className="attw-icon-button" aria-label={`Review alert for ${alert.studentName}`}
                          onClick={(event) => { event.stopPropagation(); setSelected(alert); }}>
                          <Icon name="chevronRight" size={16} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="attw-pagination">
              <span>
                Page {data.pagination.page} of {data.pagination.pages || 1} · {data.pagination.total} alert{data.pagination.total === 1 ? '' : 's'}
              </span>
              <div>
                <button type="button" className="attw-button attw-button-ghost"
                  disabled={page <= 1} onClick={() => setPage(current => Math.max(1, current - 1))}>
                  <Icon name="chevronLeft" size={15} /> Previous
                </button>
                <button type="button" className="attw-button attw-button-ghost"
                  disabled={page >= (data.pagination.pages || 1)} onClick={() => setPage(current => current + 1)}>
                  Next <Icon name="chevronRight" size={15} />
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {selected && (
        <AlertDetail
          key={selected._id}
          alert={selected}
          onClose={() => setSelected(null)}
          onSaved={updateAlert}
          onRefresh={() => setReloadKey(key => key + 1)}
          onOpenClass={(grade, section, date) => { setSelected(null); onOpenClass(grade, section, date); }}
          onOpenStudent={(studentId, studentName) => {
            setSelected(null);
            setHistoryStudent({ studentId, studentName });
          }}
        />
      )}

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
