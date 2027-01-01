import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import api from '../../api';
import Icon from '../../components/Icon';
import LeaveRequestForm from '../../components/leave/LeaveRequestForm';
import LeaveRequestCard from '../../components/leave/LeaveRequestCard';
import LeaveDetailsModal from '../../components/leave/LeaveDetailsModal';
import { useCall } from '../../components/CallSystem';
import {
  ABSENCE_EXPLANATION,
  FILTERS,
  MAX_RANGE_DAYS,
  MAX_REASON_LENGTH,
  REQUEST_TYPES,
  TYPE_FILTERS,
  buildSummary,
  dateRangeLabel,
  durationFor,
  filterCounts,
  filterRequests,
  nextApprovedLeave,
  statusMeta,
  typeMeta
} from './leaveUtils';
import './leave.css';

const META = [
  { key: 'total', label: 'Total requests', icon: 'clipboardList', tone: 'info', copy: 'All leave permissions and absence explanations on your account.' },
  { key: 'pending', label: 'Pending review', icon: 'clock', tone: 'warning', copy: 'Waiting for your school reviewer.' },
  { key: 'approved', label: 'Approved', icon: 'checkCircle', tone: 'success', copy: 'Leave granted or an absence explanation accepted.' },
  { key: 'declined', label: 'Declined', icon: 'alertCircle', tone: 'danger', copy: 'Requests the school did not approve.' }
];

function reviewerNames(context) {
  return (context?.homeroomTeachers || []).map((teacher) => teacher.name).filter(Boolean);
}

function joinNames(names) {
  if (!names.length) return '';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

async function fetchWorkspace() {
  const response = await api.get('/absence/my');
  return {
    requests: Array.isArray(response.data?.requests) ? response.data.requests : [],
    context: response.data?.context || null
  };
}

export default function NewLeave() {
  const [requests, setRequests] = useState([]);
  const [context, setContext] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [formType, setFormType] = useState(ABSENCE_EXPLANATION);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('newest');
  const [selectedId, setSelectedId] = useState('');
  const [toast, setToast] = useState(null);
  const formRef = useRef(null);
  const { subscribe } = useCall() || {};

  const loadWorkspace = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    try {
      const data = await fetchWorkspace();
      setRequests(data.requests);
      setContext(data.context);
      setLoadError('');
    } catch (error) {
      if (silent) {
        setToast({ type: 'error', title: 'Refresh failed', text: 'Your request list could not be refreshed. Try again in a moment.' });
      } else {
        setRequests([]);
        setContext(null);
        setLoadError(error.response?.data?.error || 'Could not load your leave requests.');
      }
    } finally {
      if (!silent) setLoading(false);
      setRefreshing(false);
    }
  }, []);

  // Initial load is deliberately separate from loadWorkspace: state is applied
  // after the request resolves, and a page the student leaves mid-load cannot
  // write into an unmounted component.
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const data = await fetchWorkspace();
        if (!active) return;
        setRequests(data.requests);
        setContext(data.context);
        setLoadError('');
      } catch (error) {
        if (!active) return;
        setRequests([]);
        setContext(null);
        setLoadError(error.response?.data?.error || 'Could not load your leave requests.');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, []);

  // The student shell already owns the realtime socket. Listening through it
  // keeps one connection per student and refreshes the list when a decision is
  // recorded, without requiring a page reload.
  useEffect(() => {
    if (typeof subscribe !== 'function') return undefined;
    return subscribe((message) => {
      if (!message || message.type !== 'absence_request') return;
      loadWorkspace({ silent: true });
      if (message.status === 'approved' || message.status === 'rejected') {
        setToast({
          type: message.status === 'approved' ? 'success' : 'info',
          title: 'Request updated',
          text: message.title || 'Your request status changed.'
        });
      }
    });
  }, [subscribe, loadWorkspace]);

  useEffect(() => {
    const onFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        loadWorkspace({ silent: true });
      }
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [loadWorkspace]);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = window.setTimeout(() => setToast(null), 7000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const summary = useMemo(() => buildSummary(requests), [requests]);
  const counts = useMemo(() => filterCounts(requests), [requests]);
  const visibleRequests = useMemo(
    () => filterRequests(requests, { filter, type: typeFilter, query, sort }),
    [requests, filter, typeFilter, query, sort]
  );
  const upcoming = useMemo(() => nextApprovedLeave(requests), [requests]);
  const selectedRequest = useMemo(
    () => requests.find((request) => request._id === selectedId) || null,
    [requests, selectedId]
  );
  const names = reviewerNames(context);
  const reviewDestination = names.length
    ? `Requests are reviewed by ${joinNames(names)} and the academic office.`
    : 'No homeroom teacher is currently assigned to your class. Your request will still go to the academic office for review.';
  const maxRangeDays = Number(context?.maxRangeDays) || MAX_RANGE_DAYS;
  const maxReasonLength = Number(context?.maxReasonLength) || MAX_REASON_LENGTH;

  const refresh = async () => {
    setRefreshing(true);
    await loadWorkspace({ silent: true });
  };

  const clearFilters = () => {
    setFilter('all');
    setTypeFilter('all');
    setQuery('');
    setSort('newest');
  };

  const scrollToForm = (nextType) => {
    if (nextType) setFormType(nextType);
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    formRef.current?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
    window.setTimeout(() => {
      const selector = nextType
        ? `input[name="leave-type"][value="${nextType}"]`
        : 'input[type="radio"]';
      const first = formRef.current?.querySelector(selector);
      if (first && typeof first.focus === 'function') first.focus({ preventScroll: true });
    }, reduced ? 0 : 350);
  };

  const handleSubmitted = (request) => {
    if (!request?._id) {
      loadWorkspace({ silent: true });
      return;
    }
    setRequests((current) => [request, ...current.filter((row) => row._id !== request._id)]);
    setSelectedId('');
    const type = typeMeta(request);
    const status = statusMeta(request.status);
    setToast({
      type: 'success',
      title: 'Request submitted',
      text: `Your ${type.label.toLowerCase()} request is ${status.label.toLowerCase()}. It is now visible in My Requests.`
    });
    if (filter !== 'all' && !(filter === 'pending' && (request.status === 'pending' || request.status === 'pending_approval'))) {
      setFilter('all');
    }
    if (typeFilter !== 'all' && typeFilter !== (request.requestType || request.type)) setTypeFilter('all');
    if (query.trim()) setQuery('');
  };

  const now = new Date();
  const monthLabel = now.toLocaleDateString(undefined, { month: 'short' });
  const weekdayLabel = now.toLocaleDateString(undefined, { weekday: 'long' });

  return (
    <div className="page fade-in lv-page">
      <header className="lv-hero">
        <div className="lv-hero-copy">
          <span className="lv-eyebrow"><Icon name="calendar" size={14} /> Leave &amp; Absence Center</span>
          <h1>Absence &amp; Leave</h1>
          <p>
            Explain an absence that already happened, or ask for permission before a planned
            absence. Track every decision in one place.
          </p>
          <div className="lv-hero-notes">
            <span className="lv-hero-note">
              <Icon name="shield" size={15} />
              Only you, your family and authorised school staff can see your request.
            </span>
            {loading ? (
              <span className="lv-hero-note lv-note-loading">
                <span className="lv-skeleton lv-skeleton-dot" aria-hidden="true" />
                Confirming your review assignment...
              </span>
            ) : context ? (
              <span className={`lv-hero-note${names.length ? '' : ' is-warning'}`}>
                <Icon name={names.length ? 'user' : 'alertCircle'} size={15} />
                {names.length ? `Homeroom review: ${joinNames(names)}` : 'Homeroom teacher not currently assigned'}
              </span>
            ) : (
              <span className="lv-hero-note is-warning">
                <Icon name="alertCircle" size={15} />
                Review assignment could not be confirmed. Refresh to try again.
              </span>
            )}
          </div>
        </div>
        <div className="lv-hero-art" aria-hidden="true">
          <span className="lv-orbit lv-orbit-one" />
          <span className="lv-orbit lv-orbit-two" />
          <div className="lv-hero-calendar">
            <span>{monthLabel}</span>
            <strong>{String(now.getDate()).padStart(2, '0')}</strong>
            <small>{weekdayLabel}</small>
          </div>
          <div className="lv-hero-chip">
            <Icon name="checkCircle" size={16} />
            Decisions appear here
          </div>
        </div>
      </header>

      <section className="lv-entry-grid" aria-label="Start a request">
        {REQUEST_TYPES.map((option) => (
          <button
            key={option.value}
            type="button"
            className={`lv-entry-card${formType === option.value ? ' is-active' : ''}`}
            onClick={() => scrollToForm(option.value)}
            aria-pressed={formType === option.value}
          >
            <span className="lv-entry-icon" aria-hidden="true"><Icon name={option.icon} size={22} /></span>
            <span className="lv-entry-copy">
              <strong>{option.workflowLabel || option.label}</strong>
              <span>{option.blurb}</span>
              <small>{option.help}</small>
            </span>
            <span className="lv-entry-action">
              {formType === option.value ? 'Selected' : 'Start'}
              <Icon name="chevronRight" size={14} />
            </span>
          </button>
        ))}
      </section>

      <section className="lv-stats" aria-label="Request overview">
        {loading ? (
          META.map((item) => (
            <div key={item.key} className="lv-stat is-loading" aria-hidden="true">
              <span className="lv-skeleton lv-skeleton-icon" />
              <span className="lv-skeleton lv-skeleton-line lv-skeleton-short" />
              <span className="lv-skeleton lv-skeleton-line lv-skeleton-value" />
            </div>
          ))
        ) : (
          META.map((item) => (
            <div key={item.key} className={`lv-stat lv-stat-${item.tone}`}>
              <div className="lv-stat-top">
                <span className="lv-stat-icon" aria-hidden="true"><Icon name={item.icon} size={18} /></span>
                <span className="lv-stat-value">{summary[item.key]}</span>
              </div>
              <strong>{item.label}</strong>
              <p>{item.copy}</p>
            </div>
          ))
        )}
      </section>

      <div className="lv-main-grid">
        <section ref={formRef} id="leave-request-form" className="lv-card lv-form-card" aria-labelledby="lv-form-title">
          <div className="lv-card-head">
            <div>
              <span className="lv-eyebrow">New request</span>
              <h2 id="lv-form-title">Choose a request type</h2>
              <p>Explain a past absence or request permission for future dates. Requests cannot be edited after submission, so check the details first.</p>
            </div>
            <span className="lv-card-head-icon" aria-hidden="true"><Icon name="fileText" size={20} /></span>
          </div>
          <LeaveRequestForm
            context={context}
            onSubmitted={handleSubmitted}
            type={formType}
            onTypeChange={setFormType}
          />
        </section>

        <aside className="lv-side" aria-label="Review and policy information">
          <div className="lv-side-card">
            <div className="lv-side-head">
              <span className="lv-side-icon" aria-hidden="true"><Icon name="users" size={18} /></span>
              <div>
                <h2>How review works</h2>
                <p>Your request follows the school&apos;s existing approval process.</p>
              </div>
            </div>
            <ol className="lv-review-steps">
              <li>
                <span className="lv-step-number">1</span>
                <div>
                  <strong>You submit</strong>
                  <p>The request is attached to your student account automatically.</p>
                </div>
              </li>
              <li>
                <span className="lv-step-number">2</span>
                <div>
                  <strong>School review</strong>
                  <p>{context ? reviewDestination : 'The review assignment is being confirmed. The academic office always receives student requests.'}</p>
                </div>
              </li>
              <li>
                <span className="lv-step-number">3</span>
                <div>
                  <strong>Decision appears here</strong>
                  <p>You will see the real status and any reviewer note in My Requests.</p>
                </div>
              </li>
            </ol>
            {!loading && context && names.length === 0 && (
              <div className="lv-review-warning">
                <Icon name="alertCircle" size={16} />
                <div>
                  <strong>Homeroom teacher not assigned</strong>
                  <p>The academic office still reviews the request. Contact the school office if you need help with the assignment.</p>
                </div>
              </div>
            )}
            {!loading && !context && (
              <div className="lv-review-warning">
                <Icon name="alertCircle" size={16} />
                <div>
                  <strong>Review assignment unavailable</strong>
                  <p>Refresh to try again. Submission remains available and the academic office always receives student requests.</p>
                </div>
              </div>
            )}
          </div>

          {upcoming && (
            <div className="lv-side-card lv-upcoming">
              <span className="lv-eyebrow"><Icon name="calendar" size={13} /> Upcoming approved leave</span>
              <strong>{dateRangeLabel(upcoming)}</strong>
              <p>{durationFor(upcoming)} - {typeMeta(upcoming).label}</p>
              {upcoming.approvedByName && <small>Approved by {upcoming.approvedByName}</small>}
            </div>
          )}

          <div className="lv-side-card lv-limits">
            <span className="lv-eyebrow">Request limits</span>
            <ul>
              <li><Icon name="calendar" size={15} /><span>Up to {maxRangeDays} calendar days per request</span></li>
              <li><Icon name="fileText" size={15} /><span>Explanation up to {maxReasonLength.toLocaleString()} characters</span></li>
              <li><Icon name="lock" size={15} /><span>PDF, JPG or PNG attachments are private and checked before viewing</span></li>
            </ul>
            <p className="lv-limits-note">
              Duration is counted in calendar days. When leave is approved, weekends and school holidays are skipped and only applicable school days are marked as permitted leave.
            </p>
          </div>
        </aside>
      </div>

      <section className="lv-card lv-tracking" aria-labelledby="lv-tracking-title">
        <div className="lv-tracking-head">
          <div>
            <span className="lv-eyebrow">History</span>
            <h2 id="lv-tracking-title">My Requests</h2>
            <p>Track the progress and decisions for your leave and absence requests.</p>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm lv-refresh"
            onClick={refresh}
            disabled={refreshing || loading}
            aria-label="Refresh leave requests"
          >
            <Icon name="refresh" size={15} className={refreshing ? 'lv-spin' : ''} />
            {refreshing ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>

        {!loading && requests.length > 0 && (
          <div className="lv-toolbar">
            <div className="lv-filter-tabs" role="group" aria-label="Filter requests by status">
              {FILTERS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={`lv-filter${filter === item.key ? ' is-active' : ''}`}
                  aria-pressed={filter === item.key}
                  onClick={() => setFilter(item.key)}
                >
                  {item.label}
                  <span>{counts[item.key]}</span>
                </button>
              ))}
            </div>
            <div className="lv-filter-tabs lv-type-tabs" role="group" aria-label="Filter requests by type">
              {TYPE_FILTERS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={`lv-filter${typeFilter === item.key ? ' is-active' : ''}`}
                  aria-pressed={typeFilter === item.key}
                  onClick={() => setTypeFilter(item.key)}
                >
                  {item.label}
                  <span>{counts[item.key] ?? 0}</span>
                </button>
              ))}
            </div>
            <div className="lv-search-wrap">
              <label className="lv-sr-only" htmlFor="leave-search">Search your requests</label>
              <Icon name="search" size={15} />
              <input
                id="leave-search"
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search type, reason or date..."
              />
            </div>
            <label className="lv-sort-wrap">
              <span className="lv-sr-only">Sort requests</span>
              <select value={sort} onChange={(event) => setSort(event.target.value)} aria-label="Sort requests">
                <option value="newest">Newest first</option>
                <option value="oldest">Oldest first</option>
                <option value="start-asc">Start date: earliest</option>
                <option value="start-desc">Start date: latest</option>
              </select>
            </label>
          </div>
        )}

        {loading ? (
          <div className="lv-request-list" aria-busy="true" aria-label="Loading requests">
            {[1, 2, 3].map((item) => (
              <div key={item} className="lv-request lv-request-skeleton" aria-hidden="true">
                <span className="lv-skeleton lv-skeleton-icon" />
                <div className="lv-skeleton-stack">
                  <span className="lv-skeleton lv-skeleton-line lv-skeleton-mid" />
                  <span className="lv-skeleton lv-skeleton-line" />
                  <span className="lv-skeleton lv-skeleton-line lv-skeleton-short" />
                </div>
              </div>
            ))}
          </div>
        ) : loadError && requests.length === 0 ? (
          <div className="lv-state" role="alert">
            <span className="lv-state-icon is-danger" aria-hidden="true"><Icon name="alertCircle" size={26} /></span>
            <h3>We couldn&apos;t load your requests</h3>
            <p>{loadError}</p>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => loadWorkspace()}>
              <Icon name="refresh" size={14} /> Try again
            </button>
          </div>
        ) : requests.length === 0 ? (
          <div className="lv-state">
            <span className="lv-state-icon" aria-hidden="true"><Icon name="calendar" size={28} /></span>
            <h3>Your request history starts here</h3>
            <p>
              Explain an absence that already happened or request permission before a planned
              absence. Complete the form above and follow the decision here.
            </p>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => scrollToForm()}>
              <Icon name="plus" size={14} /> Start a request
            </button>
          </div>
        ) : visibleRequests.length === 0 ? (
          <div className="lv-state">
            <span className="lv-state-icon" aria-hidden="true"><Icon name="search" size={26} /></span>
            <h3>No requests found</h3>
            <p>There are no requests matching this status or search.</p>
            <button type="button" className="btn btn-primary btn-sm" onClick={clearFilters}>
              Clear filters
            </button>
          </div>
        ) : (
          <div className="lv-request-list">
            {visibleRequests.map((request) => (
              <LeaveRequestCard key={request._id} request={request} onOpen={(row) => setSelectedId(row._id)} />
            ))}
          </div>
        )}
      </section>

      <LeaveDetailsModal request={selectedRequest} onClose={() => setSelectedId('')} />

      {toast && (
        <div
          className={`lv-toast lv-toast-${toast.type}`}
          role={toast.type === 'error' ? 'alert' : 'status'}
          aria-live={toast.type === 'error' ? 'assertive' : 'polite'}
        >
          <span className="lv-toast-icon" aria-hidden="true">
            <Icon name={toast.type === 'success' ? 'checkCircle' : toast.type === 'error' ? 'alertCircle' : 'bell'} size={18} />
          </span>
          <div>
            <strong>{toast.title}</strong>
            <p>{toast.text}</p>
          </div>
          <button type="button" className="lv-toast-close" onClick={() => setToast(null)} aria-label="Dismiss notification">
            <Icon name="x" size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
