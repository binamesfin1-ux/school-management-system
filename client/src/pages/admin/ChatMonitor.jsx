import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import api from '../../api';
import Icon from '../../components/Icon';
import Modal from '../../components/ui/Modal';
import './chatMonitor.css';

// Chat Monitor is intentionally a separate screen from the generic admin
// reports. It only ever shows direct student-to-student cases created by the
// server-side eligibility service; the browser is never asked to decide who is
// in scope. Every control calls a real endpoint and every count comes from the
// database.

const EMPTY_FILTERS = Object.freeze({
  q: '', status: '', severity: '', category: '', source: '', assignedTo: '', from: '', to: ''
});

const CARD_DEFS = [
  { key: 'open', label: 'Open alerts', hint: 'Cases awaiting first review', tone: 'blue' },
  { key: 'priority', label: 'High-priority alerts', hint: 'Unresolved high or urgent', tone: 'red' },
  { key: 'under', label: 'Under review', hint: 'Actively being investigated', tone: 'amber' },
  { key: 'resolved', label: 'Resolved cases', hint: 'Reviewed and addressed', tone: 'green' },
  { key: 'conversations', label: 'Flagged conversations', hint: 'Unique direct conversations', tone: 'violet' }
];

const EVENT_LABELS = {
  case_opened: 'Case opened',
  alert_added: 'Additional alert added',
  status_changed: 'Status changed',
  severity_changed: 'Severity changed',
  assigned: 'Reviewer assigned',
  note: 'Reviewer note',
  warning: 'Educational warning sent',
  restriction: 'Messaging restriction applied',
  restriction_revoked: 'Messaging restriction lifted',
  escalation: 'Case escalated',
  case_resolved: 'Case resolved',
  case_dismissed: 'Case dismissed'
};

const ACTION_COPY = {
  resolve: {
    title: 'Resolve this case',
    body: 'Record what was decided. The resolution is visible in the audit history; it is not shown to the other student.',
    submit: 'Resolve case',
    endpoint: 'patch'
  },
  dismiss: {
    title: 'Dismiss this case',
    body: 'Dismiss only after reviewing the context. A dismissal is recorded with your reason and remains auditable.',
    submit: 'Dismiss case',
    endpoint: 'patch'
  },
  warning: {
    title: 'Send an educational warning',
    body: 'This sends a private reminder to the reported student. It does not suspend the account or change academic standing. The reason is shown to the student.',
    submit: 'Send warning',
    endpoint: 'action'
  },
  restriction: {
    title: 'Temporarily restrict messaging',
    body: 'The student can still read conversations but cannot send messages until the restriction expires. The reason is shown to the student.',
    submit: 'Apply restriction',
    endpoint: 'action'
  },
  escalation: {
    title: 'Escalate this case',
    body: 'Escalation marks the case urgent and moves it into active review for the safety team.',
    submit: 'Escalate',
    endpoint: 'action'
  },
  revoke: {
    title: 'Lift the messaging restriction',
    body: 'Record why the restriction is ending. The student is notified and the change is audited.',
    submit: 'Lift restriction',
    endpoint: 'revoke'
  }
};

const SEVERITY_OPTIONS = [
  { value: '', label: 'All severities' },
  { value: 'high,urgent', label: 'High & urgent' },
  { value: 'urgent', label: 'Urgent' },
  { value: 'high', label: 'High' },
  { value: 'medium', label: 'Medium' },
  { value: 'low', label: 'Low' }
];

const STATUS_OPTIONS = [
  { value: '', label: 'All statuses' },
  { value: 'new', label: 'New / open alerts' },
  { value: 'under_review', label: 'Under review' },
  { value: 'awaiting_information', label: 'Awaiting information' },
  { value: 'open', label: 'All unresolved' },
  { value: 'resolved,dismissed', label: 'Resolved & dismissed' }
];

function initials(name) {
  return String(name || '?').split(' ').filter(Boolean).map((part) => part[0]).join('').slice(0, 2).toUpperCase();
}

function fmtDate(value, withTime = true) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
    + (withTime ? ` · ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '');
}

function timeAgo(value) {
  if (!value) return '—';
  const mins = Math.floor((Date.now() - new Date(value).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function toneForSeverity(value) {
  return `cm-tone-${['low', 'medium', 'high', 'urgent'].includes(value) ? value : 'low'}`;
}

function humanAction(action) {
  return EVENT_LABELS[action] || String(action || '').replace(/_/g, ' ');
}

function StudentAvatar({ name, src }) {
  return (
    <span className="cm-avatar" aria-hidden="true">
      {src ? <img src={src} alt="" /> : initials(name)}
    </span>
  );
}

function Badge({ children, className = '' }) {
  return <span className={`cm-badge ${className}`}>{children}</span>;
}

export default function ChatMonitor() {
  const location = useLocation();
  const navigate = useNavigate();
  const queryCase = new URLSearchParams(location.search).get('case');

  const [meta, setMeta] = useState(null);
  const [overview, setOverview] = useState(null);
  const [activity, setActivity] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [tab, setTab] = useState('cases');
  const [filters, setFilters] = useState({ ...EMPTY_FILTERS });
  const [page, setPage] = useState(1);
  const [queue, setQueue] = useState({ items: [], total: 0, pages: 1, page: 1 });
  const [queueLoading, setQueueLoading] = useState(false);
  const [queueError, setQueueError] = useState('');

  const [selectedCaseId, setSelectedCaseId] = useState(queryCase || '');
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [note, setNote] = useState('');
  const [noteBusy, setNoteBusy] = useState(false);
  const [assignBusy, setAssignBusy] = useState(false);

  const [toast, setToast] = useState(null);
  const toastTimer = useRef(null);

  const [actionDialog, setActionDialog] = useState(null);
  const [actionReason, setActionReason] = useState('');
  const [actionDuration, setActionDuration] = useState(24);
  const [actionStudentId, setActionStudentId] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState('');

  const [guidelinesOpen, setGuidelinesOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsDraft, setSettingsDraft] = useState(null);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [settingsError, setSettingsError] = useState('');

  const notify = useCallback((message, tone = 'success') => {
    setToast({ message, tone });
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4200);
  }, []);

  useEffect(() => () => clearTimeout(toastTimer.current), []);

  const loadShell = useCallback(async (background = false) => {
    if (!background) setLoading(true);
    setError('');
    try {
      const [metaRes, overviewRes, activityRes] = await Promise.all([
        api.get('/admin/chat-monitor/meta'),
        api.get('/admin/chat-monitor/overview'),
        api.get('/admin/chat-monitor/activity', { params: { limit: 10 } })
      ]);
      setMeta(metaRes.data);
      setOverview(overviewRes.data);
      setActivity(activityRes.data.items || []);
    } catch (err) {
      setError(err?.response?.data?.error || 'Could not load the Chat Monitor. Check your connection and try again.');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadQueue = useCallback(async () => {
    setQueueLoading(true);
    setQueueError('');
    try {
      const params = { page, limit: 20 };
      Object.entries(filters).forEach(([key, value]) => { if (value) params[key] = value; });
      const endpoint = tab === 'conversations' ? '/admin/chat-monitor/conversations' : '/admin/chat-monitor/cases';
      const res = await api.get(endpoint, { params });
      setQueue({
        items: res.data.items || [],
        total: res.data.total || 0,
        pages: res.data.pages || 1,
        page: res.data.page || 1
      });
    } catch (err) {
      setQueue({ items: [], total: 0, pages: 1, page: 1 });
      setQueueError(err?.response?.data?.error || 'Could not load the queue.');
    } finally {
      setQueueLoading(false);
    }
  }, [filters, page, tab]);

  const loadDetail = useCallback(async (caseId) => {
    if (!caseId) { setDetail(null); return; }
    setDetailLoading(true);
    setDetailError('');
    try {
      const res = await api.get(`/admin/chat-monitor/cases/${caseId}`);
      setDetail(res.data);
    } catch (err) {
      setDetail(null);
      setDetailError(err?.response?.data?.error || 'Could not load this case.');
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => { loadShell(); }, [loadShell]);
  useEffect(() => { loadQueue(); }, [loadQueue]);
  useEffect(() => { loadDetail(selectedCaseId); }, [loadDetail, selectedCaseId]);

  useEffect(() => {
    if (!selectedCaseId) return undefined;
    const onKey = (event) => { if (event.key === 'Escape') closeCase(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCaseId]);

  const refreshAll = useCallback(async (keepDetail = true) => {
    await loadShell(true);
    await loadQueue();
    if (keepDetail && selectedCaseId) await loadDetail(selectedCaseId);
  }, [loadShell, loadQueue, loadDetail, selectedCaseId]);

  const openCase = (caseId) => {
    if (!caseId) return;
    setSelectedCaseId(String(caseId));
    const next = new URLSearchParams(location.search);
    next.set('case', String(caseId));
    navigate({ pathname: location.pathname, search: next.toString() }, { replace: true });
  };

  const closeCase = () => {
    setSelectedCaseId('');
    setDetail(null);
    const next = new URLSearchParams(location.search);
    next.delete('case');
    navigate({ pathname: location.pathname, search: next.toString() }, { replace: true });
  };

  const setFilter = (key, value) => {
    setFilters((current) => ({ ...current, [key]: value }));
    setPage(1);
  };

  const clearFilters = () => {
    setFilters({ ...EMPTY_FILTERS });
    setPage(1);
    setTab('cases');
  };

  const clickCard = (key) => {
    setPage(1);
    if (key === 'conversations') {
      setTab('conversations');
      setFilters({ ...EMPTY_FILTERS });
      return;
    }
    setTab('cases');
    if (key === 'open') setFilters({ ...EMPTY_FILTERS, status: 'new' });
    if (key === 'priority') setFilters({ ...EMPTY_FILTERS, status: 'open', severity: 'high,urgent' });
    if (key === 'under') setFilters({ ...EMPTY_FILTERS, status: 'under_review' });
    if (key === 'resolved') setFilters({ ...EMPTY_FILTERS, status: 'resolved' });
  };

  const activeCard = useMemo(() => {
    if (tab === 'conversations') return 'conversations';
    if (filters.status === 'new' && !filters.severity) return 'open';
    if (filters.status === 'open' && filters.severity === 'high,urgent') return 'priority';
    if (filters.status === 'under_review') return 'under';
    if (filters.status === 'resolved') return 'resolved';
    return '';
  }, [filters, tab]);

  const cardValue = (key) => {
    if (!overview) return '—';
    if (key === 'open') return overview.openAlerts;
    if (key === 'priority') return overview.highPriorityAlerts;
    if (key === 'under') return overview.underReview;
    if (key === 'resolved') return overview.resolvedCases;
    return overview.flaggedConversations;
  };

  const openAction = (mode, extra = {}) => {
    setActionError('');
    setActionReason('');
    setActionDuration(24);
    setActionStudentId(String(extra.studentId || detail?.case?.reportedStudentIds?.[0] || ''));
    setActionDialog({ mode, ...extra });
  };

  const submitAction = async () => {
    if (!actionDialog || !detail?.case?._id) return;
    const reason = actionReason.trim();
    if (reason.length < 3) { setActionError('Add a short reason (at least 3 characters).'); return; }
    setActionBusy(true);
    setActionError('');
    try {
      const caseId = detail.case._id;
      if (actionDialog.mode === 'resolve' || actionDialog.mode === 'dismiss') {
        await api.patch(`/admin/chat-monitor/cases/${caseId}`, {
          status: actionDialog.mode === 'resolve' ? 'resolved' : 'dismissed',
          reason
        });
      } else if (actionDialog.mode === 'revoke') {
        await api.post(`/admin/chat-monitor/restrictions/${actionDialog.restrictionId}/revoke`, { reason });
      } else {
        await api.post(`/admin/chat-monitor/cases/${caseId}/actions`, {
          type: actionDialog.mode,
          reason,
          ...(['warning', 'restriction'].includes(actionDialog.mode) && actionStudentId ? { studentId: actionStudentId } : {}),
          ...(actionDialog.mode === 'restriction' ? { durationHours: actionDuration } : {})
        });
      }
      setActionDialog(null);
      notify('Case updated. The action is recorded in the audit history.');
      await refreshAll(true);
    } catch (err) {
      setActionError(err?.response?.data?.error || 'Could not complete that action.');
    } finally {
      setActionBusy(false);
    }
  };

  const startReview = async () => {
    if (!detail?.case?._id) return;
    try {
      await api.patch(`/admin/chat-monitor/cases/${detail.case._id}`, {
        status: 'under_review',
        reason: 'Review started'
      });
      notify('Case moved into review.');
      await refreshAll(true);
    } catch (err) {
      notify(err?.response?.data?.error || 'Could not move the case into review.', 'error');
    }
  };

  const reopenCase = async () => {
    if (!detail?.case?._id) return;
    try {
      await api.patch(`/admin/chat-monitor/cases/${detail.case._id}`, {
        status: 'under_review',
        reason: 'Case reopened for further review'
      });
      notify('Case reopened.');
      await refreshAll(true);
    } catch (err) {
      notify(err?.response?.data?.error || 'Could not reopen the case.', 'error');
    }
  };

  const assignCase = async (assignedTo) => {
    if (!detail?.case?._id) return;
    setAssignBusy(true);
    try {
      await api.patch(`/admin/chat-monitor/cases/${detail.case._id}`, { assignedTo });
      notify(assignedTo ? 'Reviewer assigned.' : 'Case unassigned.');
      await refreshAll(true);
    } catch (err) {
      notify(err?.response?.data?.error || 'Could not assign the case.', 'error');
    } finally {
      setAssignBusy(false);
    }
  };

  const addNote = async () => {
    const text = note.trim();
    if (!detail?.case?._id || text.length < 2) return;
    setNoteBusy(true);
    try {
      await api.post(`/admin/chat-monitor/cases/${detail.case._id}/notes`, { note: text });
      setNote('');
      notify('Private reviewer note saved.');
      await loadDetail(detail.case._id);
      await loadShell(true);
    } catch (err) {
      notify(err?.response?.data?.error || 'Could not save the note.', 'error');
    } finally {
      setNoteBusy(false);
    }
  };

  const openSettings = () => {
    const fallbackCategories = (meta?.categories || []).filter((category) => category.enabled).map((category) => category.value);
    setSettingsDraft({
      ...meta?.settings,
      enabledCategories: meta?.settings?.enabledCategories || fallbackCategories
    });
    setSettingsError('');
    setSettingsOpen(true);
  };

  const toggleCategory = (value) => {
    setSettingsDraft((current) => {
      if (!current) return current;
      const selected = new Set(current.enabledCategories || []);
      if (selected.has(value)) selected.delete(value);
      else selected.add(value);
      return { ...current, enabledCategories: [...selected] };
    });
  };

  const saveSettings = async () => {
    if (!settingsDraft) return;
    setSettingsBusy(true);
    setSettingsError('');
    try {
      const res = await api.patch('/admin/chat-monitor/settings', settingsDraft);
      setMeta((current) => ({ ...current, settings: res.data.settings }));
      setSettingsDraft({ ...res.data.settings });
      setSettingsOpen(false);
      notify('Detection settings saved.');
    } catch (err) {
      setSettingsError(err?.response?.data?.error || 'Could not save detection settings.');
    } finally {
      setSettingsBusy(false);
    }
  };

  const openThatCase = detail?.case ? detail.case : null;
  const activeRestrictions = detail?.activeRestrictions || {};
  const primaryRestriction = openThatCase
    ? activeRestrictions[openThatCase.reportedStudentIds?.[0]]
    : null;
  const activeRestriction = actionDialog
    ? activeRestrictions[actionStudentId || openThatCase?.reportedStudentIds?.[0]]
    : primaryRestriction;

  if (loading && !meta) {
    return (
      <div className="page cm-page">
        <div className="cm-loading-shell">
          <div className="cm-skeleton cm-skeleton-head" />
          <div className="cm-skeleton-grid">{[0, 1, 2, 3, 4].map((n) => <div className="cm-skeleton cm-skeleton-card" key={n} />)}</div>
          <div className="cm-skeleton cm-skeleton-table" />
        </div>
      </div>
    );
  }

  if (error && !meta) {
    return (
      <div className="page cm-page">
        <div className="glass cm-error-card" role="alert">
          <div className="cm-error-icon"><Icon name="alertTriangle" size={24} /></div>
          <h1>Chat Monitor could not load</h1>
          <p>{error}</p>
          <button className="btn btn-primary" onClick={() => loadShell()}><Icon name="refresh" size={15} /> Try again</button>
        </div>
      </div>
    );
  }

  return (
    <div className="page cm-page">
      <header className="cm-header">
        <div className="cm-header-mark"><Icon name="shield" size={26} /></div>
        <div className="cm-header-copy">
          <div className="cm-eyebrow">Student safety</div>
          <h1>Chat Monitor</h1>
          <p>Monitor student-to-student conversations, review safety alerts, and maintain a respectful school community.</p>
          <div className="cm-scope"><Icon name="lock" size={13} /> Direct student-to-student conversations only. Groups, channels and mixed-role chats are excluded.</div>
        </div>
        <div className="cm-header-actions">
          <button className="btn btn-ghost" onClick={() => setGuidelinesOpen(true)}><Icon name="helpCircle" size={15} /> Guidelines</button>
          {meta?.canConfigure && (
            <button className="btn btn-ghost" onClick={openSettings}><Icon name="settings" size={15} /> Detection</button>
          )}
          <button className="btn btn-outline" onClick={() => refreshAll(false)} disabled={queueLoading || loading}>
            <Icon name="refresh" size={15} /> Refresh
          </button>
        </div>
      </header>

      <section className="cm-cards" aria-label="Alert overview">
        {CARD_DEFS.map((card) => (
          <button
            key={card.key}
            type="button"
            className={`cm-card cm-tone-${card.tone} ${activeCard === card.key ? 'is-active' : ''}`}
            onClick={() => clickCard(card.key)}
            aria-pressed={activeCard === card.key}
          >
            <span className="cm-card-top">
              <span className="cm-card-label">{card.label}</span>
              <span className="cm-card-arrow"><Icon name="chevronRight" size={14} /></span>
            </span>
            <span className="cm-card-value">{cardValue(card.key)}</span>
            <span className="cm-card-hint">{card.hint}</span>
          </button>
        ))}
      </section>

      <div className="cm-workspace">
        <section className="glass cm-queue" aria-label="Moderation queue">
          <div className="cm-queue-top">
            <div className="cm-tabs" role="tablist" aria-label="Queue view">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'cases'}
                className={tab === 'cases' ? 'is-active' : ''}
                onClick={() => { setTab('cases'); setPage(1); }}
              >
                Review queue <span>{overview?.totalCases || 0}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'conversations'}
                className={tab === 'conversations' ? 'is-active' : ''}
                onClick={() => { setTab('conversations'); setPage(1); }}
              >
                Conversations <span>{overview?.flaggedConversations || 0}</span>
              </button>
            </div>
            <div className="cm-queue-summary">
              {queueLoading ? 'Loading…' : `${queue.total} ${tab === 'cases' ? 'case' : 'conversation'}${queue.total === 1 ? '' : 's'}`}
            </div>
          </div>

          <div className="cm-filters">
            <label className="cm-search">
              <Icon name="search" size={15} />
              <input
                type="search"
                value={filters.q}
                onChange={(event) => setFilter('q', event.target.value)}
                placeholder="Search case, student or reviewer"
                aria-label="Search cases"
              />
            </label>
            <label className="cm-select">
              <span className="cm-sr-only">Status</span>
              <select value={filters.status} onChange={(event) => setFilter('status', event.target.value)}>
                {STATUS_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </label>
            <label className="cm-select">
              <span className="cm-sr-only">Severity</span>
              <select value={filters.severity} onChange={(event) => setFilter('severity', event.target.value)}>
                {SEVERITY_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </label>
            <label className="cm-select">
              <span className="cm-sr-only">Category</span>
              <select value={filters.category} onChange={(event) => setFilter('category', event.target.value)}>
                <option value="">All categories</option>
                {(meta?.categories || []).map((category) => <option key={category.value} value={category.value}>{category.label}</option>)}
              </select>
            </label>
            <label className="cm-select">
              <span className="cm-sr-only">Source</span>
              <select value={filters.source} onChange={(event) => setFilter('source', event.target.value)}>
                <option value="">All sources</option>
                {(meta?.sources || []).map((source) => <option key={source.value} value={source.value}>{source.label}</option>)}
              </select>
            </label>
            <label className="cm-select">
              <span className="cm-sr-only">Reviewer</span>
              <select value={filters.assignedTo} onChange={(event) => setFilter('assignedTo', event.target.value)}>
                <option value="">All reviewers</option>
                <option value="unassigned">Unassigned</option>
                {(meta?.reviewers || []).map((reviewer) => <option key={reviewer.id} value={reviewer.id}>{reviewer.name}</option>)}
              </select>
            </label>
            {(filters.q || filters.status || filters.severity || filters.category || filters.source || filters.assignedTo || filters.from || filters.to) && (
              <button className="btn btn-ghost btn-sm cm-clear" onClick={clearFilters}><Icon name="x" size={13} /> Clear</button>
            )}
          </div>

          <div className="cm-date-row">
            <label>From <input type="date" value={filters.from} onChange={(event) => setFilter('from', event.target.value)} /></label>
            <label>To <input type="date" value={filters.to} onChange={(event) => setFilter('to', event.target.value)} /></label>
          </div>

          {queueError ? (
            <div className="cm-inline-error" role="alert">
              <Icon name="alertCircle" size={18} />
              <div><b>The queue could not load.</b><span>{queueError}</span></div>
              <button className="btn btn-ghost btn-sm" onClick={loadQueue}>Retry</button>
            </div>
          ) : queueLoading ? (
            <div className="cm-table-skeleton" aria-label="Loading queue">
              {[0, 1, 2, 3, 4].map((n) => <div className="cm-skeleton cm-skeleton-row" key={n} />)}
            </div>
          ) : queue.items.length === 0 ? (
            <div className="cm-empty">
              <div className="cm-empty-icon"><Icon name={tab === 'cases' ? 'shield' : 'chat'} size={26} /></div>
              <h2>{tab === 'cases' ? 'No active alerts' : 'No flagged conversations'}</h2>
              <p>
                {filters.q || filters.status || filters.severity || filters.category || filters.source || filters.assignedTo
                  ? 'No cases match these filters. Clear the filters to see the full queue.'
                  : 'Student-to-student conversations are quiet. New reports and advisory signals will appear here for human review.'}
              </p>
              {(filters.q || filters.status || filters.severity || filters.category || filters.source || filters.assignedTo) && (
                <button className="btn btn-outline btn-sm" onClick={clearFilters}>Clear filters</button>
              )}
            </div>
          ) : tab === 'cases' ? (
            <div className="cm-table-wrap">
              <table className="cm-table">
                <thead>
                  <tr>
                    <th>Case</th>
                    <th>Students</th>
                    <th>Category</th>
                    <th>Severity</th>
                    <th>Status</th>
                    <th>Source</th>
                    <th>Reviewer</th>
                    <th>Updated</th>
                  </tr>
                </thead>
                <tbody>
                  {queue.items.map((item) => (
                    <tr
                      key={item._id}
                      className="cm-row"
                      tabIndex={0}
                      onClick={() => openCase(item._id)}
                      onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openCase(item._id); } }}
                      aria-label={`Open case ${item.caseRef}`}
                    >
                      <td>
                        <div className="cm-case-ref">{item.caseRef}</div>
                        <div className="cm-case-sub">{item.reportCount} alert{item.reportCount === 1 ? '' : 's'}</div>
                      </td>
                      <td>
                        <div className="cm-student-cell">
                          <span className="cm-avatar cm-avatar-sm">{initials(item.participantNames?.[0])}</span>
                          <span>{item.participantNames?.join(' & ') || 'Student conversation'}</span>
                        </div>
                      </td>
                      <td>{item.categoryLabel}</td>
                      <td><Badge className={toneForSeverity(item.severity)}>{item.severityLabel}</Badge></td>
                      <td><Badge className={`cm-status-${item.status}`}>{item.statusLabel}</Badge></td>
                      <td>{item.sourceLabel}</td>
                      <td>{item.assignedToName || <span className="cm-muted">Unassigned</span>}</td>
                      <td title={fmtDate(item.lastActivityAt)}>{timeAgo(item.lastActivityAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="cm-table-wrap">
              <table className="cm-table">
                <thead>
                  <tr>
                    <th>Conversation</th>
                    <th>Students</th>
                    <th>Open</th>
                    <th>Latest concern</th>
                    <th>Severity</th>
                    <th>Latest status</th>
                    <th>Updated</th>
                  </tr>
                </thead>
                <tbody>
                  {queue.items.map((item) => (
                    <tr
                      key={String(item.roomId)}
                      className="cm-row"
                      tabIndex={0}
                      onClick={() => openCase(item.latestCaseId)}
                      onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openCase(item.latestCaseId); } }}
                      aria-label={`Open latest case in conversation with ${item.participantNames?.join(' and ')}`}
                    >
                      <td>
                        <div className="cm-case-ref">{item.latestCaseRef}</div>
                        <div className="cm-case-sub">{item.caseCount} case{item.caseCount === 1 ? '' : 's'} in thread</div>
                      </td>
                      <td>{item.participantNames?.join(' & ') || 'Conversation'}</td>
                      <td>{item.openCount}</td>
                      <td>{item.categoryLabel}</td>
                      <td><Badge className={toneForSeverity(item.severity)}>{item.severityLabel}</Badge></td>
                      <td><Badge className={`cm-status-${item.status}`}>{item.statusLabel}</Badge></td>
                      <td title={fmtDate(item.latestAt)}>{timeAgo(item.latestAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {queue.pages > 1 && (
            <div className="cm-pagination">
              <button className="btn btn-ghost btn-sm" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
                <Icon name="chevronLeft" size={14} /> Previous
              </button>
              <span>Page {queue.page} of {queue.pages}</span>
              <button className="btn btn-ghost btn-sm" disabled={page >= queue.pages} onClick={() => setPage((p) => Math.min(queue.pages, p + 1))}>
                Next <Icon name="chevronRight" size={14} />
              </button>
            </div>
          )}
        </section>

        <aside className="glass cm-activity" aria-label="Recent moderation activity">
          <div className="cm-side-head">
            <div>
              <h2>Recent activity</h2>
              <p>Actions and review decisions, newest first.</p>
            </div>
            <Icon name="clock" size={17} />
          </div>
          {activity.length === 0 ? (
            <div className="cm-side-empty">No moderation activity yet. Case reviews and notes will appear here.</div>
          ) : (
            <ol className="cm-activity-list">
              {activity.map((event) => (
                <li key={event._id}>
                  <span className="cm-activity-dot" />
                  <div className="cm-activity-body">
                    <b>{humanAction(event.action)}</b>
                    <span>{event.caseRef} · {event.categoryLabel}</span>
                    <small>{event.actorName} · {timeAgo(event.createdAt)}</small>
                  </div>
                  {event.caseId && <button className="cm-link-btn" onClick={() => openCase(event.caseId)}>Open</button>}
                </li>
              ))}
            </ol>
          )}
        </aside>
      </div>

      {selectedCaseId && (
        <div className="cm-drawer-layer">
          <button className="cm-drawer-scrim" onClick={closeCase} aria-label="Close case details" />
          <aside className="cm-drawer" role="dialog" aria-modal="true" aria-labelledby="cm-drawer-title">
            <div className="cm-drawer-head">
              <div>
                <div className="cm-eyebrow">Investigation workspace</div>
                <h2 id="cm-drawer-title">{detail?.case?.caseRef || 'Case details'}</h2>
              </div>
              <button className="cm-icon-btn" onClick={closeCase} aria-label="Close case details"><Icon name="x" size={18} /></button>
            </div>

            {detailLoading ? (
              <div className="cm-drawer-loading"><div className="spinner" /></div>
            ) : detailError ? (
              <div className="cm-drawer-error">
                <Icon name="alertCircle" size={22} />
                <p>{detailError}</p>
                <button className="btn btn-outline btn-sm" onClick={() => loadDetail(selectedCaseId)}>Try again</button>
              </div>
            ) : detail?.case ? (
              <div className="cm-drawer-scroll">
                <div className="cm-detail-badges">
                  <Badge className={toneForSeverity(detail.case.severity)}>{detail.case.severityLabel}</Badge>
                  <Badge className={`cm-status-${detail.case.status}`}>{detail.case.statusLabel}</Badge>
                  <Badge className="cm-badge-neutral">{detail.case.categoryLabel}</Badge>
                  <Badge className="cm-badge-neutral">{detail.case.sourceLabel}</Badge>
                </div>

                <div className="cm-privacy-note"><Icon name="lock" size={14} /> Only relevant context is shown. Reviewer notes stay inside this workspace.</div>

                <div className="cm-participants">
                  {detail.case.participantProfiles.map((student) => (
                    <div className="cm-participant" key={student.studentId}>
                      <StudentAvatar name={student.name} src={student.profileImage} />
                      <div>
                        <b>{student.name}</b>
                        <span>Grade {student.grade ?? '—'}{student.section ? ` ${student.section}` : ''}{student.isReported ? ' · reported student' : ''}</span>
                      </div>
                      {activeRestrictions[student.studentId] && <Badge className="cm-tone-amber">Restricted</Badge>}
                      {student.isSuspended && <Badge className="cm-tone-red">Suspended</Badge>}
                    </div>
                  ))}
                </div>

                <div className="cm-detail-grid">
                  <div><span>Alerts</span><b>{detail.case.reportCount}</b></div>
                  <div><span>Occurrences</span><b>{detail.case.occurrenceCount}</b></div>
                  <div><span>First seen</span><b>{fmtDate(detail.case.createdAt, false)}</b></div>
                  <div><span>Last activity</span><b>{fmtDate(detail.case.lastActivityAt, false)}</b></div>
                </div>

                <div className="cm-assign-row">
                  <label htmlFor="cm-assign">Assigned reviewer</label>
                  <select
                    id="cm-assign"
                    value={detail.case.assignedTo || ''}
                    onChange={(event) => assignCase(event.target.value)}
                    disabled={!detail.canManage || assignBusy}
                  >
                    <option value="">Unassigned</option>
                    {(meta?.reviewers || []).map((reviewer) => (
                      <option key={reviewer.id} value={reviewer.id}>{reviewer.name}</option>
                    ))}
                  </select>
                  {assignBusy && <span className="spinner spinner-sm" />}
                </div>

                <section className="cm-section">
                  <div className="cm-section-head"><h3>Why this case opened</h3></div>
                  <p className="cm-summary">{detail.case.summary || 'A student report or advisory signal opened this case.'}</p>
                  {(detail.case.resolution || detail.case.resolvedByName) && (
                    <div className="cm-resolution">
                      <b>{detail.case.status === 'dismissed' ? 'Dismissed' : 'Resolved'} by {detail.case.resolvedByName || 'staff'}</b>
                      <p>{detail.case.resolution || 'No reason recorded.'}</p>
                      <span>{fmtDate(detail.case.resolvedAt)}</span>
                    </div>
                  )}
                </section>

                {activeRestriction && (
                  <div className="cm-restriction-banner">
                    <Icon name="lock" size={18} />
                    <div>
                      <b>Messaging is restricted</b>
                      <span>Until {fmtDate(activeRestriction.expiresAt)}. {activeRestriction.reason}</span>
                    </div>
                    {detail.canManage && (
                      <button className="btn btn-ghost btn-sm" onClick={() => openAction('revoke', { restrictionId: activeRestriction._id })}>Lift</button>
                    )}
                  </div>
                )}

                <section className="cm-section">
                  <div className="cm-section-head">
                    <h3>Conversation context</h3>
                    <span>{detail.context.length} message{detail.context.length === 1 ? '' : 's'} around the alert</span>
                  </div>
                  {detail.context.length === 0 ? (
                    <div className="cm-mini-empty">The reported message is no longer available. The case record is preserved.</div>
                  ) : (
                    <div className="cm-context">
                      {detail.context.map((message) => (
                        <div key={message._id} className={`cm-context-msg ${message.isReported ? 'is-reported' : ''}`}>
                          <div className="cm-context-meta">
                            <b>{message.senderName}</b>
                            <span>{fmtDate(message.createdAt)}</span>
                            {message.isReported && <Badge className="cm-tone-red">Flagged</Badge>}
                            {message.isFlagged && !message.isReported && <Badge className="cm-tone-amber">Advisory</Badge>}
                          </div>
                          <p>{message.isDeleted ? 'This message was deleted.' : message.content || (message.messageType === 'voice' ? 'Voice message' : 'Attachment')}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                <section className="cm-section">
                  <div className="cm-section-head"><h3>Reports and signals</h3><span>{detail.reports.length}</span></div>
                  {detail.reports.length === 0 ? (
                    <div className="cm-mini-empty">No alert records were attached to this case.</div>
                  ) : (
                    <ul className="cm-report-list">
                      {detail.reports.map((report) => (
                        <li key={report._id}>
                          <div className="cm-report-top">
                            <Badge className="cm-badge-neutral">{report.sourceLabel || report.source}</Badge>
                            <span>{fmtDate(report.createdAt)}</span>
                          </div>
                          {report.confidential && <div className="cm-confidential">Reporter identity is confidential to authorized reviewers.</div>}
                          {report.explanation && <p>{report.explanation}</p>}
                          {report.messagePreview && <blockquote>{report.messagePreview}</blockquote>}
                          {report.ongoing && <span className="cm-ongoing">Student marked this as ongoing</span>}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                {detail.canManage && (
                  <section className="cm-section">
                    <div className="cm-section-head"><h3>Proportionate actions</h3><span>Human decision required</span></div>
                    <div className="cm-action-grid">
                      {detail.case.status === 'new' && (
                        <button className="btn btn-outline btn-sm" onClick={startReview}><Icon name="eye" size={14} /> Start review</button>
                      )}
                      {!['resolved', 'dismissed'].includes(detail.case.status) && (
                        <>
                          <button className="btn btn-ghost btn-sm" onClick={() => openAction('warning')}><Icon name="info" size={14} /> Send warning</button>
                          <button className="btn btn-ghost btn-sm" onClick={() => openAction('restriction')} disabled={!!activeRestriction}><Icon name="lock" size={14} /> Restrict messaging</button>
                          <button className="btn btn-ghost btn-sm" onClick={() => openAction('escalation')}><Icon name="alertTriangle" size={14} /> Escalate</button>
                          <button className="btn btn-outline btn-sm" onClick={() => openAction('resolve')}><Icon name="checkCircle" size={14} /> Resolve</button>
                          <button className="btn btn-ghost btn-sm cm-danger-text" onClick={() => openAction('dismiss')}><Icon name="x" size={14} /> Dismiss</button>
                        </>
                      )}
                      {['resolved', 'dismissed'].includes(detail.case.status) && (
                        <button className="btn btn-outline btn-sm" onClick={reopenCase}><Icon name="refresh" size={14} /> Reopen case</button>
                      )}
                    </div>
                    <p className="cm-action-footnote">Automated flags never apply discipline on their own. A reviewer must choose any action, with a reason.</p>
                  </section>
                )}

                <section className="cm-section">
                  <div className="cm-section-head"><h3>Reviewer notes</h3><span>Private to the safety team</span></div>
                  <div className="cm-note-box">
                    <textarea
                      rows={3}
                      value={note}
                      onChange={(event) => setNote(event.target.value)}
                      placeholder="Add context for the next reviewer…"
                      maxLength={4000}
                      disabled={!detail.canManage}
                    />
                    <div className="cm-note-actions">
                      <span>{note.length}/4000</span>
                      <button className="btn btn-primary btn-sm" onClick={addNote} disabled={!detail.canManage || noteBusy || note.trim().length < 2}>
                        {noteBusy ? 'Saving…' : 'Add note'}
                      </button>
                    </div>
                  </div>
                </section>

                <section className="cm-section">
                  <div className="cm-section-head"><h3>Audit history</h3><span>{detail.events.length} event{detail.events.length === 1 ? '' : 's'}</span></div>
                  {detail.events.length === 0 ? (
                    <div className="cm-mini-empty">No events recorded.</div>
                  ) : (
                    <ol className="cm-history">
                      {detail.events.map((event) => (
                        <li key={event._id}>
                          <span className="cm-history-dot" />
                          <div>
                            <b>{humanAction(event.action)}</b>
                            <span>{event.actorName || 'System'} · {fmtDate(event.createdAt)}</span>
                            {event.from || event.to ? <small>{event.from ? `${event.from} → ` : ''}{event.to}</small> : null}
                            {event.note && <p className="cm-history-note">{event.note}</p>}
                            {event.reason && <p className="cm-history-reason">Reason: {event.reason}</p>}
                          </div>
                        </li>
                      ))}
                    </ol>
                  )}
                </section>
              </div>
            ) : null}
          </aside>
        </div>
      )}

      <Modal open={guidelinesOpen} onClose={() => setGuidelinesOpen(false)} title="Community guidelines and review principles" maxWidth={620}>
        <div className="cm-guidelines">
          <p className="cm-guidelines-intro">
            These principles guide student messaging and human review. Your school’s own code of conduct also applies.
          </p>
          {(meta?.guidelines || []).map((item, index) => (
            <div className="cm-guideline" key={item.title}>
              <span>{index + 1}</span>
              <div><b>{item.title}</b><p>{item.body}</p></div>
            </div>
          ))}
          <div className="cm-scope"><Icon name="lock" size={13} /> Scope: {meta?.scope}</div>
        </div>
      </Modal>

      <Modal open={settingsOpen} onClose={() => setSettingsOpen(false)} title="Detection settings" maxWidth={520}>
        {settingsDraft && (
          <div className="cm-settings">
            <p className="cm-guidelines-intro">
              These thresholds decide when a conversation is suggested for human review. They never impose discipline automatically.
            </p>
            <label>
              <span>Flooding window</span>
              <input type="number" min="1" max="60" value={settingsDraft.spamWindowMinutes ?? 1}
                onChange={(event) => setSettingsDraft({ ...settingsDraft, spamWindowMinutes: event.target.value })} />
              <small>Minutes used to count a student’s recent messages.</small>
            </label>
            <label>
              <span>Message limit in that window</span>
              <input type="number" min="3" max="50" value={settingsDraft.spamMessageLimit ?? 8}
                onChange={(event) => setSettingsDraft({ ...settingsDraft, spamMessageLimit: event.target.value })} />
              <small>At or above this count, one advisory case is opened.</small>
            </label>
            <label>
              <span>Merge repeat alerts for</span>
              <input type="number" min="1" max="168" value={settingsDraft.repeatAlertWindowHours ?? 24}
                onChange={(event) => setSettingsDraft({ ...settingsDraft, repeatAlertWindowHours: event.target.value })} />
              <small>Hours before a new case is opened instead of merging into an open one.</small>
            </label>
            <div className="cm-category-field">
              <span>Report categories shown to students</span>
              <div className="cm-category-grid">
                {(meta?.categories || []).map((category) => (
                  <label className="cm-category-option" key={category.value}>
                    <input
                      type="checkbox"
                      checked={(settingsDraft.enabledCategories || []).includes(category.value)}
                      onChange={() => toggleCategory(category.value)}
                    />
                    <span>{category.label}</span>
                  </label>
                ))}
              </div>
              <small>Turning a report reason off does not disable threat or rate detection.</small>
            </div>
            <label className="cm-switch">
              <input type="checkbox" checked={settingsDraft.rulesEnabled !== false}
                onChange={(event) => setSettingsDraft({ ...settingsDraft, rulesEnabled: event.target.checked })} />
              <span>Clear-violation and rate rules</span>
            </label>
            <label className="cm-switch">
              <input type="checkbox" checked={settingsDraft.aiEnabled !== false}
                onChange={(event) => setSettingsDraft({ ...settingsDraft, aiEnabled: event.target.checked })} />
              <span>BnexusAI advisory review</span>
            </label>
            {settingsError && <div className="cm-form-error" role="alert">{settingsError}</div>}
            <div className="cm-modal-actions">
              <button className="btn btn-ghost" onClick={() => setSettingsOpen(false)}>Cancel</button>
              <button className="btn btn-primary" onClick={saveSettings} disabled={settingsBusy || !(settingsDraft.enabledCategories || []).length}>{settingsBusy ? 'Saving…' : 'Save settings'}</button>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={!!actionDialog}
        onClose={() => !actionBusy && setActionDialog(null)}
        title={actionDialog ? ACTION_COPY[actionDialog.mode]?.title : 'Moderation action'}
        maxWidth={500}
      >
        {actionDialog && (
          <div className="cm-action-dialog">
            <p className="cm-guidelines-intro">{ACTION_COPY[actionDialog.mode]?.body}</p>
            {['warning', 'restriction'].includes(actionDialog.mode) && (detail.case.reportedStudentIds || []).length > 1 && (
              <label className="cm-field">
                <span>Student</span>
                <select value={actionStudentId} onChange={(event) => setActionStudentId(event.target.value)}>
                  {detail.case.participantProfiles
                    .filter((student) => (detail.case.reportedStudentIds || []).map(String).includes(String(student.studentId)))
                    .map((student) => (
                      <option key={student.studentId} value={student.studentId}>{student.name}</option>
                    ))}
                </select>
              </label>
            )}
            {activeRestriction && actionDialog.mode === 'restriction' && (
              <div className="cm-restriction-banner">
                <Icon name="lock" size={16} />
                <div>
                  <b>This student is already restricted</b>
                  <span>Until {fmtDate(activeRestriction.expiresAt)}. Lift the existing restriction before applying another.</span>
                </div>
              </div>
            )}
            {actionDialog.mode === 'restriction' && (
              <label className="cm-field">
                <span>Duration</span>
                <select value={actionDuration} onChange={(event) => setActionDuration(Number(event.target.value))}>
                  <option value={24}>24 hours</option>
                  <option value={72}>3 days</option>
                  <option value={168}>7 days</option>
                </select>
              </label>
            )}
            <label className="cm-field">
              <span>Reason {['warning', 'restriction'].includes(actionDialog.mode) ? '(shown to the student)' : '(recorded in the audit history)'}</span>
              <textarea
                rows={4}
                value={actionReason}
                onChange={(event) => setActionReason(event.target.value)}
                maxLength={1000}
                placeholder="Be specific, factual and proportionate…"
                autoFocus
              />
            </label>
            {actionError && <div className="cm-form-error" role="alert">{actionError}</div>}
            <div className="cm-modal-actions">
              <button className="btn btn-ghost" onClick={() => setActionDialog(null)} disabled={actionBusy}>Cancel</button>
              <button className="btn btn-primary" onClick={submitAction} disabled={actionBusy || actionReason.trim().length < 3 || (!!activeRestriction && actionDialog.mode === 'restriction')}>
                {actionBusy ? 'Saving…' : ACTION_COPY[actionDialog.mode]?.submit || 'Save'}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {toast && (
        <div className={`cm-toast cm-toast-${toast.tone}`} role="status" aria-live="polite">
          <Icon name={toast.tone === 'error' ? 'alertCircle' : 'checkCircle'} size={17} />
          {toast.message}
        </div>
      )}
    </div>
  );
}
