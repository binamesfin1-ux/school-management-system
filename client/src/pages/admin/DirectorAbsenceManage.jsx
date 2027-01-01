import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import api, { assetUrl } from '../../api';
import Icon from '../../components/Icon';
import Modal from '../../components/ui/Modal';
import DirectorLeaveRequestDrawer from '../../components/leave/DirectorLeaveRequestDrawer';
import {
  DIRECTOR_SORT_OPTIONS,
  addDaysKey,
  calendarEventTone,
  countActiveFilters,
  dateRangeLabel,
  durationLabel,
  filterDirectorRequests,
  formatDate,
  formatDateTime,
  groupCalendarEvents,
  initials,
  monthGrid,
  monthKeyFor,
  monthLabel,
  roleLabel,
  shiftMonth,
  statusMeta,
  todayKey,
  typeMeta
} from '../../utils/directorLeave';
import './DirectorAbsenceManage.css';

const STATUS_TABS = [
  { key: 'pending_approval', label: 'Pending', tone: 'warning' },
  { key: 'approved', label: 'Approved', tone: 'success' },
  { key: 'rejected', label: 'Rejected', tone: 'danger' },
  { key: 'all', label: 'All', tone: 'neutral' }
];

const TYPE_FILTERS = [
  { value: 'all', label: 'All leave types' },
  { value: 'leave', label: 'Leave' },
  { value: 'reason', label: 'Absence reason' },
  { value: 'sick_card', label: 'Sick card' }
];

function StatusBadge({ status }) {
  const meta = statusMeta(status);
  return <span className={`da-badge da-badge-${meta.tone}`}>{meta.label}</span>;
}

function TypeBadge({ type }) {
  const meta = typeMeta(type);
  return (
    <span className={`da-type-badge da-type-${meta.tone}`}>
      <Icon name={meta.icon} size={13} />
      {meta.label}
    </span>
  );
}

function StaffIdentity({ request, compact = false }) {
  const name = request.studentName || request.requestedByName || 'Staff member';
  const role = roleLabel(request.requesterRole);
  return (
    <div className={`da-staff${compact ? ' is-compact' : ''}`}>
      <span className="da-avatar" aria-hidden="true">{initials(name)}</span>
      <span className="da-staff-copy">
        <strong>{name}</strong>
        <small>
          {role}
          {request.requesterDepartment ? ` · ${request.requesterDepartment}` : ''}
        </small>
      </span>
    </div>
  );
}

function MetricCard({ metric, loading, onClick }) {
  const disabled = loading || typeof onClick !== 'function';
  return (
    <button
      type="button"
      className={`da-metric da-metric-${metric.tone}`}
      onClick={onClick}
      disabled={disabled}
      aria-label={`${metric.label}: ${loading ? 'loading' : (metric.value ?? 'unavailable')}. ${metric.hint}`}
    >
      <span className="da-metric-icon" aria-hidden="true"><Icon name={metric.icon} size={18} /></span>
      <span className="da-metric-copy">
        <span className="da-metric-label">{metric.label}</span>
        <strong>{loading ? <span className="da-metric-skeleton" aria-hidden="true" /> : (metric.value ?? '—')}</strong>
        <small>{metric.hint}</small>
      </span>
      {typeof onClick === 'function' && !loading && (
        <Icon name="chevronRight" size={15} className="da-metric-arrow" />
      )}
    </button>
  );
}

function AttachmentPreview({ request }) {
  const [failed, setFailed] = useState(false);
  if (!request.fileUrl) return null;
  if (failed) {
    return (
      <div className="da-attachment-error" role="status">
        <Icon name="alertCircle" size={17} />
        <p>The attachment could not be previewed. It may no longer be available.</p>
      </div>
    );
  }
  return (
    <div className="da-attachment">
      <img
        src={assetUrl(request.fileUrl)}
        alt={`Attachment for ${request.studentName || request.requestedByName || 'this request'}`}
        loading="lazy"
        onError={() => setFailed(true)}
      />
    </div>
  );
}

function RequestDetailsDrawer({ request, onClose, onAskDecision }) {
  if (!request) return null;
  const status = statusMeta(request.status);
  const pending = request.status === 'pending_approval';
  const footer = (
    <div className="da-drawer-footer">
      <button type="button" className="btn btn-ghost" onClick={onClose}>Close</button>
      {pending && request.canDecide ? (
        <div className="da-detail-actions">
          <button type="button" className="da-action is-reject" onClick={() => onAskDecision(request, 'reject')}>
            <Icon name="x" size={15} /> Reject
          </button>
          <button type="button" className="da-action is-approve" onClick={() => onAskDecision(request, 'approve')}>
            <Icon name="check" size={15} /> Approve
          </button>
        </div>
      ) : pending ? (
        <span className="da-muted-copy">Your account can view this request but cannot decide it.</span>
      ) : (
        <span className="da-muted-copy">This request is already closed.</span>
      )}
    </div>
  );

  return (
    <Modal
      open
      onClose={onClose}
      title="Leave request details"
      label="Leave request details"
      placement="right"
      maxWidth={560}
      footer={footer}
    >
      <div className="da-detail">
        <div className="da-detail-hero">
          <StaffIdentity request={request} />
          <StatusBadge status={request.status} />
        </div>

        <div className="da-detail-grid">
          <div>
            <span className="da-detail-label">Leave type</span>
            <TypeBadge type={request.type} />
          </div>
          <div>
            <span className="da-detail-label">Duration</span>
            <strong>{dateRangeLabel(request)}</strong>
            <small>{durationLabel(request)}</small>
          </div>
          <div>
            <span className="da-detail-label">Submitted</span>
            <strong>{formatDateTime(request.createdAt) || 'Not recorded'}</strong>
          </div>
          <div>
            <span className="da-detail-label">Status</span>
            <strong>{status.label}</strong>
          </div>
        </div>

        <section className="da-detail-section" aria-labelledby="da-detail-reason">
          <h3 id="da-detail-reason">Reason</h3>
          <p className="da-reason-copy">{request.reason || 'No reason was recorded with this request.'}</p>
        </section>

        {(request.reviewedAt || request.approvedByName || request.staffRemarks || request.rejectionReason) && (
          <section className="da-detail-section" aria-labelledby="da-detail-decision">
            <h3 id="da-detail-decision">Decision record</h3>
            <div className="da-decision-record">
              <div>
                <span className="da-detail-label">Reviewed by</span>
                <strong>{request.approvedByName || 'Not recorded'}</strong>
              </div>
              <div>
                <span className="da-detail-label">Decision time</span>
                <strong>{formatDateTime(request.reviewedAt) || 'Not recorded'}</strong>
              </div>
            </div>
            {(request.staffRemarks || request.rejectionReason) && (
              <div className="da-note-block">
                <Icon name="comment" size={15} />
                <p>{request.staffRemarks || request.rejectionReason}</p>
              </div>
            )}
          </section>
        )}

        {request.fileUrl && (
          <section className="da-detail-section" aria-labelledby="da-detail-attachment">
            <h3 id="da-detail-attachment">Supporting document</h3>
            <AttachmentPreview key={request._id} request={request} />
          </section>
        )}

        {pending && (
          <div className="da-callout da-callout-warning">
            <Icon name="clock" size={17} />
            <p>
              This request is still open. Approving or rejecting it records a final decision and
              notifies the staff member.
            </p>
          </div>
        )}
      </div>
    </Modal>
  );
}

function DecisionDialog({ target, busy, error, onClose, onConfirm }) {
  const [note, setNote] = useState('');
  if (!target) return null;
  const { request, decision } = target;
  const approve = decision === 'approve';
  const footer = (
    <div className="da-drawer-footer">
      <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
      <button
        type="button"
        className={`btn ${approve ? 'btn-primary' : 'btn-danger'}`}
        onClick={() => onConfirm(note)}
        disabled={busy}
      >
        {busy ? <span className="spinner spinner-sm" aria-hidden="true" /> : <Icon name={approve ? 'check' : 'x'} size={15} />}
        {busy ? 'Saving...' : (approve ? 'Confirm approval' : 'Confirm rejection')}
      </button>
    </div>
  );

  return (
    <Modal
      open
      onClose={busy ? undefined : onClose}
      title={approve ? 'Approve leave request?' : 'Reject leave request?'}
      label={approve ? 'Confirm leave approval' : 'Confirm leave rejection'}
      maxWidth={520}
      zIndex={1100}
      footer={footer}
    >
      <div className="da-confirm">
        <div className={`da-confirm-icon${approve ? '' : ' is-danger'}`} aria-hidden="true">
          <Icon name={approve ? 'checkCircle' : 'x'} size={22} />
        </div>
        <p>
          {approve
            ? 'Approving records the decision immediately. The staff member will be notified.'
            : 'Rejecting closes the request. The staff member will see your note, if you add one.'}
        </p>

        <div className="da-confirm-card">
          <StaffIdentity request={request} compact />
          <dl>
            <div><dt>Type</dt><dd>{typeMeta(request.type).label}</dd></div>
            <div><dt>Dates</dt><dd>{dateRangeLabel(request)}</dd></div>
            <div><dt>Duration</dt><dd>{durationLabel(request)}</dd></div>
          </dl>
          {request.reason && <p className="da-confirm-reason">{request.reason}</p>}
        </div>

        <div className="da-field">
          <label htmlFor="da-decision-note">
            {approve ? 'Decision note (optional)' : 'Reason for rejection (optional)'}
          </label>
          <textarea
            id="da-decision-note"
            rows={3}
            value={note}
            maxLength={2000}
            onChange={(event) => setNote(event.target.value)}
            placeholder={approve ? 'Add a note for the staff member.' : 'Explain why this request is being rejected.'}
          />
        </div>

        {error && (
          <div className="da-inline-alert" role="alert">
            <Icon name="alertCircle" size={16} />
            <span>{error}</span>
          </div>
        )}
      </div>
    </Modal>
  );
}

function QueueEmpty({ summary, status, hasFilters, onClear, onReview }) {
  const totalKnown = summary?.total;
  if (totalKnown === 0) {
    return (
      <div className="da-state">
        <span className="da-state-icon" aria-hidden="true"><Icon name="inbox" size={24} /></span>
        <h3>No leave requests yet</h3>
        <p>Staff leave requests will appear here after they are submitted. There is nothing to review.</p>
      </div>
    );
  }
  if (hasFilters) {
    return (
      <div className="da-state">
        <span className="da-state-icon" aria-hidden="true"><Icon name="search" size={24} /></span>
        <h3>No requests match these filters</h3>
        <p>Try a different name, leave type or date range.</p>
        <button type="button" className="btn btn-outline btn-sm" onClick={onClear}>Clear filters</button>
      </div>
    );
  }
  if (status === 'pending_approval' && summary?.pendingApprovals === 0) {
    return (
      <div className="da-state da-state-caught-up">
        <span className="da-state-icon" aria-hidden="true"><Icon name="checkCircle" size={24} /></span>
        <h3>You&apos;re all caught up</h3>
        <p>There are no leave requests waiting for your decision.</p>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onReview}>View all requests</button>
      </div>
    );
  }
  return (
    <div className="da-state">
      <span className="da-state-icon" aria-hidden="true"><Icon name="calendar" size={24} /></span>
      <h3>No requests in this view</h3>
      <p>There are no leave requests with this status.</p>
      <button type="button" className="btn btn-ghost btn-sm" onClick={onReview}>View all requests</button>
    </div>
  );
}

function LeaveCalendar({
  month,
  events,
  today,
  loading,
  error,
  onPrevious,
  onNext,
  onToday,
  onOpen,
  onRetry
}) {
  const days = monthGrid(month, today);
  const eventsByDay = useMemo(() => groupCalendarEvents(events), [events]);
  const ordered = useMemo(
    () => [...events].sort((a, b) => String(a.fromDate || '').localeCompare(String(b.fromDate || ''))),
    [events]
  );

  return (
    <div className="da-calendar-panel" aria-label="Staff leave calendar">
      <div className="da-calendar-toolbar">
        <div className="da-calendar-title">
          <h2>{monthLabel(month)}</h2>
          <span>{events.length === 0 ? 'No recorded leave this month' : `${events.length} recorded request${events.length === 1 ? '' : 's'}`}</span>
        </div>
        <div className="da-calendar-nav">
          <button type="button" className="da-icon-button" onClick={onPrevious} aria-label="Previous month">
            <Icon name="chevronLeft" size={17} />
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onToday}>Today</button>
          <button type="button" className="da-icon-button" onClick={onNext} aria-label="Next month">
            <Icon name="chevronRight" size={17} />
          </button>
        </div>
      </div>

      <div className="da-calendar-legend" aria-label="Calendar legend">
        <span><i className="is-approved" aria-hidden="true" /> Approved leave</span>
        <span><i className="is-pending" aria-hidden="true" /> Pending — not confirmed</span>
      </div>

      {error ? (
        <div className="da-state">
          <span className="da-state-icon" aria-hidden="true"><Icon name="alertCircle" size={24} /></span>
          <h3>Calendar unavailable</h3>
          <p>{error}</p>
          <button type="button" className="btn btn-outline btn-sm" onClick={onRetry}>Try again</button>
        </div>
      ) : loading ? (
        <div className="da-calendar-skeleton" aria-label="Loading leave calendar">
          {Array.from({ length: 35 }, (_, index) => <span key={index} />)}
        </div>
      ) : (
        <div className="da-calendar-layout">
          <div className="da-calendar-scroll">
            <div className="da-calendar-grid" role="grid" aria-label={`${monthLabel(month)} staff leave`}>
              {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((label) => (
                <div key={label} className="da-calendar-weekday" role="columnheader">{label}</div>
              ))}
              {days.map((day) => {
                const dayEvents = eventsByDay.get(day.key) || [];
                return (
                  <div
                    key={day.key}
                    role="gridcell"
                    className={`da-calendar-day${day.inMonth ? '' : ' is-outside'}${day.isToday ? ' is-today' : ''}${day.isWeekend ? ' is-weekend' : ''}`}
                    aria-label={`${formatDate(day.key)}${dayEvents.length ? `, ${dayEvents.length} leave request${dayEvents.length === 1 ? '' : 's'}` : ''}`}
                  >
                    <span className="da-calendar-day-number">{day.day}</span>
                    <div className="da-calendar-events">
                      {dayEvents.slice(0, 3).map((event) => {
                        const tone = calendarEventTone(event);
                        return (
                          <button
                            key={`${event._id}-${day.key}`}
                            type="button"
                            className={`da-calendar-event is-${tone}`}
                            onClick={() => onOpen(event)}
                            title={`${event.requestedByName} · ${typeMeta(event.type).label} · ${tone === 'approved' ? 'Approved' : 'Pending'}`}
                          >
                            <span className="da-calendar-event-dot" aria-hidden="true" />
                            <span className="da-calendar-event-name">{event.requestedByName}</span>
                            <span className="da-calendar-event-type">{typeMeta(event.type).shortLabel}</span>
                          </button>
                        );
                      })}
                      {dayEvents.length > 3 && (
                        <span className="da-calendar-more">+{dayEvents.length - 3} more</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <aside className="da-calendar-list" aria-label="Leave in this month">
            <h3>Leave in this month</h3>
            {ordered.length === 0 ? (
              <p className="da-muted-copy">No approved or pending staff leave overlaps this month.</p>
            ) : (
              <ul>
                {ordered.map((event) => (
                  <li key={event._id}>
                    <button type="button" className="da-calendar-list-item" onClick={() => onOpen(event)}>
                      <span className="da-calendar-list-top">
                        <strong>{event.requestedByName}</strong>
                        <StatusBadge status={event.status} />
                      </span>
                      <span>{typeMeta(event.type).label} · {dateRangeLabel(event)}</span>
                      <small>{durationLabel(event)}{event.requesterDepartment ? ` · ${event.requesterDepartment}` : ''}</small>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}

export default function DirectorAbsenceManage() {
  const [view, setView] = useState('queue');
  const [status, setStatus] = useState('pending_approval');
  const [query, setQuery] = useState('');
  const [type, setType] = useState('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [sort, setSort] = useState('submitted-desc');
  const [rows, setRows] = useState([]);
  const [queueLoading, setQueueLoading] = useState(true);
  const [queueError, setQueueError] = useState('');
  const [overview, setOverview] = useState(null);
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [calendarLoading, setCalendarLoading] = useState(true);
  const [overviewError, setOverviewError] = useState('');
  const [calendarMonth, setCalendarMonth] = useState(() => monthKeyFor(new Date()));
  const [selected, setSelected] = useState(null);
  const [decisionTarget, setDecisionTarget] = useState(null);
  const [decisionBusy, setDecisionBusy] = useState(false);
  const [decisionError, setDecisionError] = useState('');
  const [toast, setToast] = useState(null);
  const [personalOpen, setPersonalOpen] = useState(false);
  const searchRef = useRef(null);
  const queueRequest = useRef(0);
  const overviewRequest = useRef(0);
  const calendarMonthRef = useRef(calendarMonth);

  const loadQueue = useCallback(async ({ silent = false } = {}) => {
    const requestId = ++queueRequest.current;
    if (!silent) setQueueLoading(true);
    setQueueError('');
    try {
      const response = await api.get('/absence/all', { params: { scope: 'incoming' } });
      if (requestId !== queueRequest.current) return;
      setRows(response.data?.requests || []);
    } catch (error) {
      if (requestId !== queueRequest.current) return;
      setQueueError(error.response?.data?.error || 'The approval queue could not be loaded.');
    } finally {
      if (requestId === queueRequest.current) setQueueLoading(false);
    }
  }, []);

  const loadOverview = useCallback(async (month, { silent = false } = {}) => {
    const requestId = ++overviewRequest.current;
    if (!silent) setCalendarLoading(true);
    setOverviewError('');
    try {
      const response = await api.get('/absence/director-overview', { params: { month } });
      if (requestId !== overviewRequest.current) return;
      setOverview(response.data || null);
    } catch (error) {
      if (requestId !== overviewRequest.current) return;
      setOverviewError(error.response?.data?.error || 'Leave metrics and the calendar could not be loaded.');
    } finally {
      if (requestId === overviewRequest.current) {
        setSummaryLoading(false);
        setCalendarLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    loadQueue();
  }, [loadQueue]);

  useEffect(() => {
    calendarMonthRef.current = calendarMonth;
    loadOverview(calendarMonth);
  }, [calendarMonth, loadOverview]);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(timer);
  }, [toast]);

  const summary = overview?.summary;
  const today = overview?.today || todayKey();
  const upcomingWindowDays = overview?.upcomingWindowDays || 14;
  const hasFilters = Boolean(
    query.trim() || type !== 'all' || fromDate || toDate
  );

  const filtered = useMemo(() => filterDirectorRequests(rows, {
    status,
    query,
    type,
    fromDate,
    toDate,
    sort
  }), [rows, status, query, type, fromDate, toDate, sort]);

  const queueCounts = useMemo(() => {
    const counts = { pending_approval: 0, pending: 0, approved: 0, rejected: 0, all: 0 };
    rows.forEach((row) => {
      counts.all += 1;
      if (Object.prototype.hasOwnProperty.call(counts, row.status)) counts[row.status] += 1;
    });
    return counts;
  }, [rows]);

  const statusTabs = useMemo(() => {
    const tabs = STATUS_TABS.map((tab) => ({
      ...tab,
      count: tab.key === 'all'
        ? (summary?.total ?? queueCounts.all)
        : tab.key === 'pending_approval'
          ? (summary?.pendingApprovals ?? queueCounts.pending_approval)
          : tab.key === 'approved'
            ? (summary?.approved ?? queueCounts.approved)
            : (summary?.rejected ?? queueCounts.rejected)
    }));
    if (queueCounts.pending > 0) {
      tabs.splice(1, 0, { key: 'pending', label: 'Awaiting parent', tone: 'info', count: queueCounts.pending });
    }
    return tabs;
  }, [summary, queueCounts]);

  const clearFilters = () => {
    setQuery('');
    setType('all');
    setFromDate('');
    setToDate('');
    setStatus('all');
  };

  const reviewPending = () => {
    setView('queue');
    setStatus('pending_approval');
    setQuery('');
    setType('all');
    setFromDate('');
    setToDate('');
    requestAnimationFrame(() => searchRef.current?.focus());
  };

  const showCalendar = () => {
    setView('calendar');
    setCalendarMonth(monthKeyFor(new Date()));
  };

  const metricActions = {
    pending: reviewPending,
    onLeave: () => {
      setView('queue');
      setStatus('approved');
      setQuery('');
      setType('all');
      setFromDate(today);
      setToDate(today);
    },
    upcoming: () => {
      setView('queue');
      setStatus('approved');
      setQuery('');
      setType('all');
      setFromDate(addDaysKey(today, 1));
      setToDate(addDaysKey(today, upcomingWindowDays));
    }
  };

  const metrics = [
    {
      key: 'pending',
      label: 'Pending approvals',
      value: summary?.pendingApprovals,
      hint: 'Waiting for your decision',
      icon: 'inbox',
      tone: 'warning'
    },
    {
      key: 'approved',
      label: 'Approved this month',
      value: summary?.approvedThisMonth,
      hint: 'Decisions recorded this month',
      icon: 'checkCircle',
      tone: 'success'
    },
    {
      key: 'rejected',
      label: 'Rejected this month',
      value: summary?.rejectedThisMonth,
      hint: 'Declined this month',
      icon: 'x',
      tone: 'danger'
    },
    {
      key: 'onLeave',
      label: 'Currently on leave',
      value: summary?.currentlyOnLeave,
      hint: 'Approved leave includes today',
      icon: 'calendar',
      tone: 'info'
    },
    {
      key: 'upcoming',
      label: 'Upcoming absences',
      value: summary?.upcomingAbsences,
      hint: `Approved leave starting in the next ${upcomingWindowDays} days`,
      icon: 'clock',
      tone: 'violet'
    }
  ];

  const askDecision = (request, decision) => {
    setDecisionError('');
    setDecisionTarget({ request, decision });
  };

  const confirmDecision = async (note) => {
    if (!decisionTarget || decisionBusy) return;
    const { request, decision } = decisionTarget;
    setDecisionBusy(true);
    setDecisionError('');
    try {
      const response = await api.post(`/absence/${request._id}/decision`, {
        decision,
        remarks: note.trim()
      });
      const decided = response.data?.request || {};
      const updated = {
        ...request,
        ...decided,
        status: decision === 'approve' ? 'approved' : 'rejected',
        canDecide: false,
        reviewedAt: decided.reviewedAt || new Date().toISOString(),
        staffRemarks: note.trim(),
        rejectionReason: decision === 'reject' ? note.trim() : ''
      };
      setRows((current) => current.map((row) => (row._id === request._id ? { ...row, ...updated } : row)));
      setSelected((current) => (current && current._id === request._id ? { ...current, ...updated } : current));
      setOverview((current) => {
        if (!current?.summary) return current;
        const summary = current.summary;
        return {
          ...current,
          summary: {
            ...summary,
            pendingApprovals: Math.max(0, (summary.pendingApprovals || 0) - 1),
            approved: decision === 'approve' ? (summary.approved || 0) + 1 : summary.approved,
            rejected: decision === 'reject' ? (summary.rejected || 0) + 1 : summary.rejected,
            approvedThisMonth: decision === 'approve'
              ? (summary.approvedThisMonth || 0) + 1
              : summary.approvedThisMonth,
            rejectedThisMonth: decision === 'reject'
              ? (summary.rejectedThisMonth || 0) + 1
              : summary.rejectedThisMonth
          }
        };
      });
      setDecisionTarget(null);
      setToast({
        type: 'success',
        message: decision === 'approve' ? 'Leave request approved.' : 'Leave request rejected.'
      });
      await Promise.allSettled([
        loadQueue({ silent: true }),
        loadOverview(calendarMonthRef.current, { silent: true })
      ]);
    } catch (error) {
      setDecisionError(error.response?.data?.error || 'The decision could not be saved. Please try again.');
    } finally {
      setDecisionBusy(false);
    }
  };

  const openDetails = (request) => setSelected(request);

  const activeFilters = countActiveFilters({ query, type, fromDate, toDate });

  return (
    <div className="da-page">
      <header className="da-header">
        <div className="da-header-copy">
          <nav className="da-breadcrumb" aria-label="Breadcrumb">
            <Link to="/admin/dashboard">Dashboard</Link>
            <span aria-hidden="true">/</span>
            <span>Staff Management</span>
            <span aria-hidden="true">/</span>
            <span aria-current="page">Leave &amp; Absence</span>
          </nav>
          <h1>Leave &amp; Absence Management</h1>
          <p>Review staff leave requests, manage approvals, and monitor upcoming absences.</p>
        </div>
        <div className="da-header-actions">
          <button type="button" className="btn btn-primary da-header-primary" onClick={reviewPending}>
            <Icon name="inbox" size={16} /> Review Pending Requests
          </button>
          <button type="button" className="btn btn-outline" onClick={showCalendar}>
            <Icon name="calendar" size={16} /> View Leave Calendar
          </button>
          <button type="button" className="btn btn-ghost da-personal-button" onClick={() => setPersonalOpen(true)}>
            <Icon name="plus" size={15} /> Request my leave
          </button>
        </div>
      </header>

      {toast && (
        <div
          className={`da-toast is-${toast.type}`}
          role={toast.type === 'error' ? 'alert' : 'status'}
          aria-live={toast.type === 'error' ? 'assertive' : 'polite'}
        >
          <Icon name={toast.type === 'error' ? 'alertCircle' : 'checkCircle'} size={17} />
          <span>{toast.message}</span>
          <button type="button" onClick={() => setToast(null)} aria-label="Dismiss notification">
            <Icon name="x" size={14} />
          </button>
        </div>
      )}

      {overviewError && (
        <div className="da-inline-alert is-warning" role="alert">
          <Icon name="alertCircle" size={17} />
          <span>{overviewError} The queue is still available.</span>
          <button type="button" className="da-text-button" onClick={() => loadOverview(calendarMonth)}>Retry</button>
        </div>
      )}

      <section className="da-metrics" aria-label="Leave overview">
        {metrics.map((metric) => (
          <MetricCard
            key={metric.key}
            metric={metric}
            loading={summaryLoading}
            onClick={metricActions[metric.key]}
          />
        ))}
      </section>

      <div className="da-view-switch" role="group" aria-label="Leave view">
        <button
          type="button"
          className={view === 'queue' ? 'is-active' : ''}
          aria-pressed={view === 'queue'}
          onClick={() => setView('queue')}
        >
          <Icon name="clipboardList" size={15} /> Approval queue
        </button>
        <button
          type="button"
          className={view === 'calendar' ? 'is-active' : ''}
          aria-pressed={view === 'calendar'}
          onClick={() => setView('calendar')}
        >
          <Icon name="calendar" size={15} /> Leave calendar
        </button>
      </div>

      {view === 'calendar' ? (
        <LeaveCalendar
          month={calendarMonth}
          events={overview?.calendar || []}
          today={today}
          loading={calendarLoading}
          error={overviewError}
          onPrevious={() => setCalendarMonth((current) => shiftMonth(current, -1))}
          onNext={() => setCalendarMonth((current) => shiftMonth(current, 1))}
          onToday={() => setCalendarMonth(monthKeyFor(new Date()))}
          onOpen={openDetails}
          onRetry={() => loadOverview(calendarMonth)}
        />
      ) : (
        <section className="da-queue" aria-labelledby="da-queue-title">
          <div className="da-queue-head">
            <div>
              <h2 id="da-queue-title">Approval queue</h2>
              <p>Staff requests addressed to the director. Your own requests stay in your personal leave history.</p>
            </div>
            <button type="button" className="da-icon-button" onClick={() => loadQueue()} aria-label="Refresh approval queue" disabled={queueLoading}>
              <Icon name="refresh" size={16} />
            </button>
          </div>

          <div className="da-toolbar">
            <div className="da-search">
              <Icon name="search" size={16} aria-hidden="true" />
              <input
                ref={searchRef}
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search staff, role or reason"
                aria-label="Search leave requests"
              />
            </div>

            <div className="da-status-tabs" role="group" aria-label="Filter by status">
              {statusTabs.map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  className={`da-status-tab${status === tab.key ? ' is-active' : ''} is-${tab.tone}`}
                  aria-pressed={status === tab.key}
                  onClick={() => setStatus(tab.key)}
                >
                  {tab.label}
                  {typeof tab.count === 'number' && <span>{tab.count}</span>}
                </button>
              ))}
            </div>
          </div>

          <div className="da-filters">
            <div className="da-field da-field-inline">
              <label htmlFor="da-type-filter">Leave type</label>
              <select id="da-type-filter" value={type} onChange={(event) => setType(event.target.value)}>
                {TYPE_FILTERS.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </div>
            <div className="da-field da-field-inline">
              <label htmlFor="da-from-filter">Leave dates from</label>
              <input id="da-from-filter" type="date" value={fromDate} onChange={(event) => setFromDate(event.target.value)} />
            </div>
            <div className="da-field da-field-inline">
              <label htmlFor="da-to-filter">Leave dates to</label>
              <input id="da-to-filter" type="date" min={fromDate || undefined} value={toDate} onChange={(event) => setToDate(event.target.value)} />
            </div>
            <div className="da-field da-field-inline">
              <label htmlFor="da-sort">Sort by</label>
              <select id="da-sort" value={sort} onChange={(event) => setSort(event.target.value)}>
                {DIRECTOR_SORT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </div>
            {(activeFilters > 0 || status !== 'pending_approval') && (
              <button type="button" className="da-text-button da-clear" onClick={clearFilters}>
                <Icon name="x" size={14} /> Clear filters
              </button>
            )}
          </div>

          {queueError && rows.length > 0 && (
            <div className="da-inline-alert is-warning da-queue-alert" role="alert">
              <Icon name="alertCircle" size={16} />
              <span>{queueError} Showing the last loaded queue.</span>
              <button type="button" className="da-text-button" onClick={() => loadQueue()}>Retry</button>
            </div>
          )}

          {queueError && rows.length === 0 ? (
            <div className="da-state">
              <span className="da-state-icon" aria-hidden="true"><Icon name="alertCircle" size={24} /></span>
              <h3>The approval queue could not be loaded</h3>
              <p>{queueError}</p>
              <button type="button" className="btn btn-outline btn-sm" onClick={() => loadQueue()}>Try again</button>
            </div>
          ) : queueLoading && rows.length === 0 ? (
            <div className="da-table-skeleton" aria-label="Loading leave requests">
              {Array.from({ length: 5 }, (_, index) => <span key={index} />)}
            </div>
          ) : filtered.length === 0 ? (
            <QueueEmpty
              summary={summary}
              status={status}
              hasFilters={hasFilters}
              onClear={clearFilters}
              onReview={() => {
                setStatus('all');
                setQuery('');
                setType('all');
                setFromDate('');
                setToDate('');
              }}
            />
          ) : (
            <div className="da-table-wrap">
              <table className="da-table">
                <caption className="da-sr-only">Staff leave requests awaiting review or recently decided</caption>
                <thead>
                  <tr>
                    <th scope="col">Staff member</th>
                    <th scope="col">Leave type</th>
                    <th scope="col">Duration</th>
                    <th scope="col">Submitted</th>
                    <th scope="col">Status</th>
                    <th scope="col">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((request) => (
                    <tr key={request._id}>
                      <td data-label="Staff member"><StaffIdentity request={request} /></td>
                      <td data-label="Leave type"><TypeBadge type={request.type} /></td>
                      <td data-label="Duration">
                        <span className="da-duration">{dateRangeLabel(request)}</span>
                        <small className="da-duration-days">{durationLabel(request)}</small>
                      </td>
                      <td data-label="Submitted">{formatDate(request.createdAt) || 'Not recorded'}</td>
                      <td data-label="Status"><StatusBadge status={request.status} /></td>
                      <td data-label="Actions">
                        <div className="da-row-actions">
                          <button
                            type="button"
                            className="da-action is-view"
                            onClick={() => openDetails(request)}
                            aria-label={`View details for ${request.studentName || request.requestedByName || 'this request'}`}
                          >
                            <Icon name="eye" size={15} /> View
                          </button>
                          {request.status === 'pending_approval' && request.canDecide && (
                            <>
                              <button type="button" className="da-action is-approve" onClick={() => askDecision(request, 'approve')}>
                                <Icon name="check" size={15} /> Approve
                              </button>
                              <button type="button" className="da-action is-reject" onClick={() => askDecision(request, 'reject')}>
                                <Icon name="x" size={15} /> Reject
                              </button>
                            </>
                          )}
                          {request.status === 'pending_approval' && !request.canDecide && (
                            <span className="da-muted-copy">Read only</span>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {selected && (
        <RequestDetailsDrawer
          request={selected}
          onClose={() => setSelected(null)}
          onAskDecision={askDecision}
        />
      )}

      {decisionTarget && (
        <DecisionDialog
          target={decisionTarget}
          busy={decisionBusy}
          error={decisionError}
          onClose={() => {
            if (!decisionBusy) setDecisionTarget(null);
          }}
          onConfirm={confirmDecision}
        />
      )}

      <DirectorLeaveRequestDrawer
        open={personalOpen}
        onClose={() => setPersonalOpen(false)}
        onSubmitted={() => {
          setToast({ type: 'success', message: 'Your personal leave request was sent to the academic office.' });
        }}
      />
    </div>
  );
}
