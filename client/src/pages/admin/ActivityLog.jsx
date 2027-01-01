import { useEffect, useMemo, useRef, useState } from 'react';
import api from '../../api';
import Icon from '../../components/Icon';
import Modal from '../../components/ui/Modal';
import './ActivityLog.css';

const PAGE_SIZES = [10, 25, 50, 100];
const DEFAULT_PERIOD = '7';
const DEFAULT_CLASSIFICATION = 'change';

const EMPTY_SUMMARY = Object.freeze({
  total: 0,
  changes: 0,
  reads: 0,
  accounts: 0,
  denied: 0,
  ai: 0
});

const CATEGORY_UI = {
  students: { label: 'Students & Registration', icon: 'users', tone: 'blue' },
  academics: { label: 'Academics & Marks', icon: 'bookOpen', tone: 'violet' },
  attendance: { label: 'Attendance', icon: 'checkCircle', tone: 'green' },
  staff: { label: 'Staff & Assignments', icon: 'briefcase', tone: 'amber' },
  accounts: { label: 'Accounts & Permissions', icon: 'key', tone: 'rose' },
  settings: { label: 'School Settings', icon: 'settings', tone: 'slate' },
  ai: { label: 'AI & Automated Actions', icon: 'sparkles', tone: 'violet' },
  security: { label: 'Security', icon: 'shield', tone: 'red' },
  read: { label: 'Read Activity', icon: 'eye', tone: 'slate' },
  system: { label: 'System Activity', icon: 'activity', tone: 'slate' },
  other: { label: 'Other Activity', icon: 'history', tone: 'slate' }
};

const CLASSIFICATION_UI = {
  change: { label: 'Change', icon: 'edit', tone: 'green' },
  read: { label: 'Read only', icon: 'eye', tone: 'slate' },
  denied: { label: 'Denied / failed', icon: 'shield', tone: 'red' }
};

// This duplicates the server's actor-type labels on purpose: the drawer must be
// able to name an actor even if a future server response omits a label. It is
// presentation metadata, not an authorisation decision.
const ACTOR_KIND_LABELS = {
  admin: 'School staff',
  director: 'Director',
  academics: 'Academic coordinator',
  homeroom_teacher: 'Homeroom teacher',
  subject_teacher: 'Subject teacher',
  registrar: 'Registrar',
  cafeteria_manager: 'Cafeteria manager',
  superadmin: 'Platform owner',
  student: 'Student',
  parent: 'Family member',
  system: 'System',
  ai: 'BnexusAI'
};

const PERIOD_OPTIONS = [
  { value: 'all', label: 'All time' },
  { value: 'today', label: 'Today' },
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 90 days' },
  { value: 'custom', label: 'Custom range' }
];

const CLASSIFICATION_TABS = [
  { value: 'all', label: 'All activity', countKey: 'total' },
  { value: 'change', label: 'Changes', countKey: 'changes' },
  { value: 'read', label: 'Read activity', countKey: 'reads' },
  { value: 'denied', label: 'Denied / failed', countKey: 'denied' }
];

function localDateValue(date = new Date()) {
  const shifted = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return shifted.toISOString().slice(0, 10);
}

function defaultCustomRange() {
  return {
    from: localDateValue(new Date(Date.now() - 6 * 86400000)),
    to: localDateValue()
  };
}

const INITIAL_CUSTOM_RANGE = defaultCustomRange();

function humanizeKey(value) {
  const text = String(value || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : 'Value';
}

function safeDisplay(value) {
  if (value === null || value === undefined || value === '') return '—';
  if (Array.isArray(value)) {
    return value.length ? value.map((item) => safeDisplay(item)).join(', ') : '—';
  }
  if (typeof value === 'object') {
    const rows = Object.entries(value).slice(0, 10);
    return rows.length
      ? rows.map(([key, nested]) => `${humanizeKey(key)}: ${safeDisplay(nested)}`).join(' · ')
      : '—';
  }
  return String(value).replace(/\[object Object\]/g, 'Unsupported value');
}

function initials(name) {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0] || ''}${words[words.length - 1][0] || ''}`.toUpperCase();
}

function formatExact(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Time unavailable';
  return date.toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
}

function formatShortDate(value) {
  if (!value) return '';
  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function relativeTime(iso) {
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return 'Unknown time';
  const seconds = Math.max(0, Math.round((Date.now() - then) / 1000));
  if (seconds < 60) return 'Just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  const date = new Date(then);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(undefined, {
    month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' })
  });
}

function categoryMeta(key) {
  return CATEGORY_UI[key] || CATEGORY_UI.other;
}

function categoryTone(key) {
  return categoryMeta(key).tone;
}

function actorTone(actorType) {
  if (actorType === 'ai') return 'violet';
  if (actorType === 'system') return 'slate';
  if (actorType === 'student') return 'blue';
  if (actorType === 'parent') return 'amber';
  if (actorType === 'superadmin') return 'indigo';
  return 'green';
}

function classificationTone(value) {
  return (CLASSIFICATION_UI[value] || CLASSIFICATION_UI.change).tone;
}

function timeParams(period, custom) {
  if (period === 'all') return {};
  if (period === 'today') {
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
    return { from: start.toISOString(), to: end.toISOString() };
  }
  if (period === 'custom') {
    if (!custom.from || !custom.to) return {};
    const start = new Date(`${custom.from}T00:00:00`);
    const end = new Date(`${custom.to}T23:59:59.999`);
    return { from: start.toISOString(), to: end.toISOString() };
  }
  const days = Number(period);
  return Number.isFinite(days) && days > 0 ? { days: String(days) } : {};
}

function rangeLabel(period, custom) {
  if (period === 'today') return 'Today';
  if (period === 'all') return 'All time';
  if (period === 'custom') {
    if (!custom.from || !custom.to) return 'Custom range';
    return `${formatShortDate(custom.from)} – ${formatShortDate(custom.to)}`;
  }
  return `Last ${period} days`;
}

function periodChipLabel(period, custom) {
  if (period === '7') return '';
  return rangeLabel(period, custom);
}

function classificationLabel(value) {
  if (value === 'all') return 'All activity';
  return (CLASSIFICATION_UI[value] || CLASSIFICATION_UI.change).label;
}

function SkeletonRow() {
  return (
    <tr className="audit-skeleton-row" aria-hidden="true">
      <td><span className="audit-skeleton audit-skeleton-line-lg" /></td>
      <td><span className="audit-skeleton audit-skeleton-line-md" /></td>
      <td><span className="audit-skeleton audit-skeleton-pill" /></td>
      <td><span className="audit-skeleton audit-skeleton-line-sm" /></td>
      <td><span className="audit-skeleton audit-skeleton-line-md" /></td>
      <td><span className="audit-skeleton audit-skeleton-button" /></td>
    </tr>
  );
}

function SummaryCard({ icon, tone, value, label, hint, loading }) {
  return (
    <div className={`audit-kpi audit-tone-${tone}`}>
      <div className="audit-kpi-icon"><Icon name={icon} size={18} /></div>
      <div className="audit-kpi-copy">
        <span className="audit-kpi-label">{label}</span>
        <strong className="audit-kpi-value">
          {loading ? <span className="audit-kpi-skeleton" /> : value.toLocaleString()}
        </strong>
        <span className="audit-kpi-hint">{hint}</span>
      </div>
    </div>
  );
}

export default function AdminActivityLog() {
  const [entries, setEntries] = useState([]);
  const [total, setTotal] = useState(0);
  const [pages, setPages] = useState(1);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(25);
  const [summary, setSummary] = useState(EMPTY_SUMMARY);
  const [actions, setActions] = useState([]);
  const [actors, setActors] = useState([]);
  const [categories, setCategories] = useState([]);

  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [action, setAction] = useState('');
  const [actor, setActor] = useState('');
  const [period, setPeriod] = useState(DEFAULT_PERIOD);
  const [classification, setClassification] = useState(DEFAULT_CLASSIFICATION);
  const [customFrom, setCustomFrom] = useState(INITIAL_CUSTOM_RANGE.from);
  const [customTo, setCustomTo] = useState(INITIAL_CUSTOM_RANGE.to);
  const [appliedCustom, setAppliedCustom] = useState(INITIAL_CUSTOM_RANGE);
  const [customError, setCustomError] = useState('');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [forbidden, setForbidden] = useState(false);
  const [lastLoadedAt, setLastLoadedAt] = useState(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [statusMessage, setStatusMessage] = useState('');
  const [selected, setSelected] = useState(null);

  const requestSeq = useRef(0);
  const abortRef = useRef(null);

  // Search is debounced so typing does not fire a request per keystroke.
  useEffect(() => {
    const timer = setTimeout(() => {
      const next = query.trim();
      setSearch(next);
      setPage(1);
    }, 350);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    requestSeq.current += 1;
    const seq = requestSeq.current;
    if (abortRef.current) abortRef.current.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const params = new URLSearchParams();
    if (search) params.set('q', search);
    if (category) params.set('category', category);
    if (action) params.set('action', action);
    if (actor) params.set('actor', actor);
    // The default director view is "Changes". The API defaults to "all", so the
    // classification must always be explicit or the default tab would silently
    // show read-only events too.
    params.set('classification', classification);
    const time = timeParams(period, appliedCustom);
    if (time.from) params.set('from', time.from);
    if (time.to) params.set('to', time.to);
    if (time.days) params.set('days', time.days);
    params.set('page', String(page));
    params.set('limit', String(limit));

    setLoading(true);
    setError('');
    setForbidden(false);

    api.get(`/admin/audit?${params.toString()}`, { signal: controller.signal })
      .then((res) => {
        if (seq !== requestSeq.current) return;
        const data = res.data || {};
        setEntries(Array.isArray(data.entries) ? data.entries : []);
        setTotal(Number(data.total) || 0);
        setPages(Number(data.pages) || 1);
        setSummary({
          ...EMPTY_SUMMARY,
          ...(data.summary && typeof data.summary === 'object' ? data.summary : {}),
          total: Number(data.summary?.total) || 0,
          changes: Number(data.summary?.changes) || 0,
          reads: Number(data.summary?.reads) || 0,
          accounts: Number(data.summary?.accounts) || 0,
          denied: Number(data.summary?.denied) || 0,
          ai: Number(data.summary?.ai) || 0
        });
        setActions(Array.isArray(data.actions) ? data.actions : []);
        setActors(Array.isArray(data.actors) ? data.actors : []);
        setCategories(Array.isArray(data.categories) ? data.categories : []);
        if (data.page && Number(data.page) !== page) setPage(Number(data.page));
        setLastLoadedAt(new Date());
        setStatusMessage(`Activity loaded. ${Number(data.total) || 0} matching record${Number(data.total) === 1 ? '' : 's'}.`);
      })
      .catch((err) => {
        if (err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError' || seq !== requestSeq.current) return;
        if (err?.response?.status === 403) {
          setForbidden(true);
          setEntries([]);
          setTotal(0);
          setPages(1);
          setStatusMessage('You do not have permission to view the school audit trail.');
          return;
        }
        setError('We could not load the audit trail. Check your connection and try again.');
        setStatusMessage('Activity refresh failed.');
      })
      .finally(() => {
        if (seq === requestSeq.current) setLoading(false);
      });

    return () => controller.abort();
  }, [search, category, action, actor, classification, period, page, limit, reloadTick, appliedCustom]);

  const selectedCategoryLabel = useMemo(() => {
    const found = categories.find((row) => row.value === category);
    return found?.label || categoryMeta(category).label;
  }, [categories, category]);

  const selectedActionLabel = useMemo(() => {
    const found = actions.find((row) => row.value === action);
    return found?.label || humanizeKey(action);
  }, [actions, action]);

  const selectedActorLabel = useMemo(() => {
    const found = actors.find((row) => row.value === actor);
    if (found) return found.label;
    if (!actor) return '';
    if (actor.startsWith('type:')) return ACTOR_KIND_LABELS[actor.slice(5)] || humanizeKey(actor.slice(5));
    return 'Selected staff account';
  }, [actors, actor]);

  const actionGroups = useMemo(() => {
    const grouped = new Map();
    for (const option of actions) {
      const key = option.category || 'other';
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(option);
    }
    return [...grouped.entries()]
      .map(([key, options]) => ({
        key,
        label: categories.find((row) => row.value === key)?.label || categoryMeta(key).label,
        options: options.sort((a, b) => a.label.localeCompare(b.label))
      }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [actions, categories]);

  const activeFilterChips = useMemo(() => {
    const chips = [];
    if (search) chips.push({ key: 'search', label: `Search: “${search}”`, clear: () => { setQuery(''); setSearch(''); setPage(1); } });
    if (category) chips.push({ key: 'category', label: selectedCategoryLabel, clear: () => { setCategory(''); setPage(1); } });
    if (action) chips.push({ key: 'action', label: selectedActionLabel, clear: () => { setAction(''); setPage(1); } });
    if (actor) chips.push({ key: 'actor', label: selectedActorLabel, clear: () => { setActor(''); setPage(1); } });
    if (period !== DEFAULT_PERIOD) chips.push({ key: 'period', label: periodChipLabel(period, appliedCustom), clear: () => { setPeriod(DEFAULT_PERIOD); setPage(1); } });
    if (classification !== DEFAULT_CLASSIFICATION) chips.push({ key: 'classification', label: classificationLabel(classification), clear: () => { setClassification(DEFAULT_CLASSIFICATION); setPage(1); } });
    return chips.filter((chip) => chip.label);
  }, [search, category, action, actor, period, appliedCustom, classification, selectedCategoryLabel, selectedActionLabel, selectedActorLabel]);

  const hasFilters = activeFilterChips.length > 0;
  const hasHistory = Boolean(lastLoadedAt);
  const firstLoad = loading && !hasHistory;
  const showingStaleError = Boolean(error && entries.length);

  function applyClassification(next) {
    setClassification(next);
    setPage(1);
  }

  function applyCustomRange() {
    if (!customFrom || !customTo) {
      setCustomError('Choose both a start date and an end date.');
      return;
    }
    const start = new Date(`${customFrom}T00:00:00`);
    const end = new Date(`${customTo}T23:59:59.999`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      setCustomError('Enter two valid dates.');
      return;
    }
    if (start > end) {
      setCustomError('The start date must be before the end date.');
      return;
    }
    setCustomError('');
    setAppliedCustom({ from: customFrom, to: customTo });
    setPage(1);
  }

  function clearFilters() {
    setQuery('');
    setSearch('');
    setCategory('');
    setAction('');
    setActor('');
    setPeriod(DEFAULT_PERIOD);
    setClassification(DEFAULT_CLASSIFICATION);
    setCustomFrom(INITIAL_CUSTOM_RANGE.from);
    setCustomTo(INITIAL_CUSTOM_RANGE.to);
    setAppliedCustom(INITIAL_CUSTOM_RANGE);
    setCustomError('');
    setPage(1);
    setReloadTick((value) => value + 1);
  }

  function refresh() {
    setReloadTick((value) => value + 1);
  }

  const summaryCards = [
    { icon: 'activity', tone: 'blue', value: summary.total, label: 'Events in period', hint: 'All recorded activity' },
    { icon: 'edit', tone: 'green', value: summary.changes, label: 'Changes recorded', hint: 'Writes to school records' },
    { icon: 'eye', tone: 'slate', value: summary.reads, label: 'Read activity', hint: 'Views and exports' },
    { icon: 'key', tone: 'rose', value: summary.accounts, label: 'Account changes', hint: 'Roles and access' },
    { icon: 'shield', tone: 'red', value: summary.denied, label: 'Denied / failed', hint: 'Refused or unsuccessful' },
    { icon: 'sparkles', tone: 'violet', value: summary.ai, label: 'BnexusAI activity', hint: 'Assisted requests' }
  ];

  const start = total ? (page - 1) * limit + 1 : 0;
  const end = total ? Math.min(page * limit, total) : 0;
  const emptyIsFiltered = hasFilters || classification !== DEFAULT_CLASSIFICATION || search;
  const emptyTitle = emptyIsFiltered
    ? 'No matching activity'
    : summary.reads > 0
      ? 'No changes in this period'
      : period === 'all'
        ? 'No activity recorded yet'
        : 'No activity recorded in this period';
  const emptyMessage = emptyIsFiltered
    ? 'Try adjusting your search or filters to find the records you are looking for.'
    : summary.reads > 0
      ? 'Only read activity was recorded. Open Read activity to inspect those events.'
      : period === 'all'
        ? 'Activity will appear here as supported school operations are recorded.'
        : 'Widen the period or clear the filters to look further back.';

  const statusTone = forbidden || error ? 'is-error' : loading ? 'is-loading' : 'is-live';
  const statusText = forbidden
    ? 'Access restricted'
    : error
      ? 'Refresh failed'
      : loading
        ? 'Updating audit trail'
        : 'Audit trail connected';

  return (
    <div className="page audit-page">
      <div className="audit-visually-hidden" role="status" aria-live="polite">{statusMessage}</div>

      <section className="audit-hero">
        <div className="audit-hero-copy">
          <span className="audit-eyebrow"><Icon name="shield" size={15} /> School audit &amp; activity</span>
          <h1>School Activity Center</h1>
          <p>
            Track important changes across your school, understand who performed an action,
            and investigate events using the school&apos;s audit history.
          </p>
          <div className="audit-hero-meta">
            <span className={`audit-status-dot ${statusTone}`} aria-hidden="true" />
            <span className={`audit-status-text ${statusTone}`}>{statusText}</span>
            <span className="audit-meta-divider" aria-hidden="true" />
            <span className="audit-meta-muted">
              {lastLoadedAt ? `Refreshed ${relativeTime(lastLoadedAt.toISOString())}` : 'Historical audit trail'}
            </span>
            <span className="audit-protection-pill"><Icon name="lock" size={13} /> Sensitive values redacted</span>
          </div>
        </div>
        <div className="audit-hero-actions">
          {hasFilters && (
            <button type="button" className="btn btn-ghost btn-sm audit-reset-btn" onClick={clearFilters}>
              <Icon name="x" size={15} /> Reset view
            </button>
          )}
          <button type="button" className="btn btn-primary audit-refresh-btn" onClick={refresh} disabled={loading}>
            {loading ? <span className="audit-spinner" aria-hidden="true" /> : <Icon name="refresh" size={16} />}
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </section>

      <section className="audit-kpi-grid" aria-label="Audit period overview">
        {summaryCards.map((card) => (
          <SummaryCard key={card.label} {...card} loading={firstLoad} />
        ))}
      </section>

      <section className="audit-filter-card" aria-label="Activity filters">
        <div className="audit-filter-head">
          <div>
            <h2><Icon name="filter" size={16} /> Find an event</h2>
            <p>Filters combine with the activity list and keep their state while you investigate.</p>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={clearFilters} disabled={!hasFilters && !query}>
            Clear filters
          </button>
        </div>

        <div className="audit-search-row">
          <span className="audit-search-icon" aria-hidden="true"><Icon name="search" size={17} /></span>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search activity, person, category or target…"
            aria-label="Search audit activity"
            className="audit-search-input"
          />
          {query && (
            <button type="button" className="audit-search-clear" onClick={() => { setQuery(''); setSearch(''); setPage(1); }} aria-label="Clear search">
              <Icon name="x" size={15} />
            </button>
          )}
        </div>

        <div className="audit-filter-grid">
          <label className="audit-field">
            <span>Category</span>
            <select value={category} onChange={(event) => { setCategory(event.target.value); setPage(1); }}>
              <option value="">All activity</option>
              {categories.map((option) => (
                <option key={option.value} value={option.value}>{option.label} ({option.count})</option>
              ))}
            </select>
          </label>

          <label className="audit-field">
            <span>Activity type</span>
            <select value={action} onChange={(event) => { setAction(event.target.value); setPage(1); }}>
              <option value="">All types</option>
              {actionGroups.map((group) => (
                <optgroup key={group.key} label={group.label}>
                  {group.options.map((option) => (
                    <option key={option.value} value={option.value}>{option.label} ({option.count})</option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>

          <label className="audit-field">
            <span>Performed by</span>
            <select value={actor} onChange={(event) => { setActor(event.target.value); setPage(1); }}>
              <option value="">Everyone</option>
              {actors.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}{option.role ? ` · ${option.role}` : ''} ({option.count})
                </option>
              ))}
            </select>
          </label>

          <label className="audit-field">
            <span>Period</span>
            <select value={period} onChange={(event) => { setPeriod(event.target.value); setPage(1); }}>
              {PERIOD_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
        </div>

        {period === 'custom' && (
          <div className="audit-custom-range">
            <label className="audit-field">
              <span>From</span>
              <input type="date" value={customFrom} max={customTo || undefined} onChange={(event) => setCustomFrom(event.target.value)} />
            </label>
            <label className="audit-field">
              <span>To</span>
              <input type="date" value={customTo} min={customFrom || undefined} onChange={(event) => setCustomTo(event.target.value)} />
            </label>
            <button type="button" className="btn btn-outline btn-sm" onClick={applyCustomRange}>
              <Icon name="calendar" size={15} /> Apply dates
            </button>
            {customError && <span className="audit-inline-error" role="alert">{customError}</span>}
          </div>
        )}

        {activeFilterChips.length > 0 && (
          <div className="audit-active-filters" aria-label="Active filters">
            <span className="audit-active-label">Active</span>
            {activeFilterChips.map((chip) => (
              <span key={chip.key} className="audit-filter-chip">
                {chip.label}
                <button type="button" onClick={chip.clear} aria-label={`Remove ${chip.label} filter`}>
                  <Icon name="x" size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
      </section>

      <section className="audit-list-card" aria-label="Audit activity list" aria-busy={loading}>
        {loading && <div className="audit-progress" aria-hidden="true" />}
        <div className="audit-list-head">
          <div>
            <h2>Activity</h2>
            <p>Newest first · {total.toLocaleString()} matching record{total === 1 ? '' : 's'} · {rangeLabel(period, appliedCustom)}</p>
          </div>
          <div className="audit-tabs" role="group" aria-label="Filter by activity classification">
            {CLASSIFICATION_TABS.map((tab) => (
              <button
                key={tab.value}
                type="button"
                className={`audit-tab ${classification === tab.value ? 'is-active' : ''}`}
                onClick={() => applyClassification(tab.value)}
                aria-pressed={classification === tab.value}
              >
                {tab.label}
                {!firstLoad && <span className="audit-tab-count">{Number(summary[tab.countKey] || 0).toLocaleString()}</span>}
              </button>
            ))}
          </div>
        </div>

        {classification === DEFAULT_CLASSIFICATION && summary.reads > 0 && !forbidden && (
          <div className="audit-read-note">
            <span className="audit-read-note-icon"><Icon name="eye" size={16} /></span>
            <div>
              <strong>Read activity is hidden from the default view.</strong>
              <p>{summary.reads.toLocaleString()} read-only event{summary.reads === 1 ? '' : 's'} {summary.reads === 1 ? 'is' : 'are'} preserved and available separately.</p>
            </div>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => applyClassification('read')}>Inspect read activity</button>
          </div>
        )}

        {showingStaleError && (
          <div className="audit-stale-banner" role="alert">
            <Icon name="alertCircle" size={16} />
            <span>{error} The records below are the last successfully loaded version.</span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={refresh}>Retry</button>
          </div>
        )}

        {forbidden ? (
          <div className="audit-state">
            <span className="audit-state-icon is-error"><Icon name="lock" size={24} /></span>
            <h3>Access denied</h3>
            <p>Your account does not have permission to view the school audit trail.</p>
          </div>
        ) : firstLoad ? (
          <>
            <div className="audit-table-wrap">
              <table className="audit-table">
                <thead>
                  <tr>
                    <th>Activity</th>
                    <th>Performed by</th>
                    <th>Category</th>
                    <th>Target</th>
                    <th>Date &amp; time</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>{Array.from({ length: 6 }).map((_, index) => <SkeletonRow key={index} />)}</tbody>
              </table>
            </div>
            <div className="audit-mobile-skeletons">
              {Array.from({ length: 4 }).map((_, index) => (
                <div key={index} className="audit-mobile-skeleton" aria-hidden="true">
                  <span className="audit-skeleton audit-skeleton-line-lg" />
                  <span className="audit-skeleton audit-skeleton-line-md" />
                  <span className="audit-skeleton audit-skeleton-line-sm" />
                </div>
              ))}
            </div>
          </>
        ) : error && !entries.length ? (
          <div className="audit-state">
            <span className="audit-state-icon is-error"><Icon name="alertCircle" size={24} /></span>
            <h3>Activity could not be loaded</h3>
            <p>{error}</p>
            <button type="button" className="btn btn-primary btn-sm" onClick={refresh}>Retry</button>
          </div>
        ) : !entries.length ? (
          <div className="audit-state">
            <span className="audit-state-icon"><Icon name={emptyIsFiltered ? 'search' : 'history'} size={24} /></span>
            <h3>{emptyTitle}</h3>
            <p>{emptyMessage}</p>
            {emptyIsFiltered ? (
              <button type="button" className="btn btn-outline btn-sm" onClick={clearFilters}>Clear filters</button>
            ) : summary.reads > 0 ? (
              <button type="button" className="btn btn-outline btn-sm" onClick={() => applyClassification('read')}>Open read activity</button>
            ) : null}
          </div>
        ) : (
          <>
            <div className={`audit-table-wrap ${loading ? 'is-updating' : ''}`}>
              <table className="audit-table">
                <thead>
                  <tr>
                    <th>Activity</th>
                    <th>Performed by</th>
                    <th>Category</th>
                    <th>Target</th>
                    <th>Date &amp; time</th>
                    <th><span className="audit-visually-hidden">Action</span></th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map((entry) => {
                    const meta = categoryMeta(entry.category);
                    const tone = categoryTone(entry.category);
                    return (
                      <tr key={entry._id || `${entry.action}-${entry.createdAt}`} className="audit-row" onClick={() => setSelected(entry)}>
                        <td>
                          <div className="audit-activity-cell">
                            <span className={`audit-event-icon audit-tone-${tone}`}><Icon name={meta.icon} size={17} /></span>
                            <div className="audit-activity-copy">
                              <button type="button" className="audit-activity-title" onClick={(event) => { event.stopPropagation(); setSelected(entry); }}>
                                {entry.actionLabel}
                              </button>
                              <p>{entry.summary}</p>
                            </div>
                          </div>
                        </td>
                        <td>
                          <div className="audit-actor-cell">
                            <span className={`audit-avatar audit-tone-${actorTone(entry.actorType)}`}>{initials(entry.actorName)}</span>
                            <div>
                              <strong>{entry.actorName || 'Unknown actor'}</strong>
                              <span>{entry.actorRole || 'Role unavailable'}</span>
                            </div>
                          </div>
                        </td>
                        <td><span className={`audit-badge audit-tone-${tone}`}><Icon name={meta.icon} size={13} /> {entry.categoryLabel || meta.label}</span></td>
                        <td>
                          <span className="audit-target-label">{entry.targetLabel || 'No recorded target'}</span>
                        </td>
                        <td>
                          <time className="audit-time" dateTime={entry.createdAt} title={formatExact(entry.createdAt)}>
                            <strong>{relativeTime(entry.createdAt)}</strong>
                            <span>{formatExact(entry.createdAt)}</span>
                          </time>
                        </td>
                        <td>
                          <button
                            type="button"
                            className="btn btn-outline btn-sm audit-view-btn"
                            onClick={(event) => { event.stopPropagation(); setSelected(entry); }}
                            aria-label={`View details for ${entry.actionLabel}`}
                          >
                            <Icon name="eye" size={14} /> <span>View details</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="audit-mobile-list">
              {entries.map((entry) => {
                const meta = categoryMeta(entry.category);
                const tone = categoryTone(entry.category);
                return (
                  <button
                    key={`mobile-${entry._id || `${entry.action}-${entry.createdAt}`}`}
                    type="button"
                    className="audit-mobile-card"
                    onClick={() => setSelected(entry)}
                  >
                    <span className="audit-mobile-top">
                      <span className={`audit-event-icon audit-tone-${tone}`}><Icon name={meta.icon} size={17} /></span>
                      <span className="audit-mobile-title">{entry.actionLabel}</span>
                      <span className="audit-mobile-time">{relativeTime(entry.createdAt)}</span>
                    </span>
                    <span className="audit-mobile-summary">{entry.summary}</span>
                    <span className="audit-mobile-meta">
                      <span className={`audit-badge audit-tone-${tone}`}><Icon name={meta.icon} size={12} /> {entry.categoryLabel || meta.label}</span>
                      <span className="audit-mobile-actor">{entry.actorName || 'Unknown actor'}</span>
                      <span className="audit-mobile-target">{entry.targetLabel || 'No recorded target'}</span>
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="audit-pagination">
              <div className="audit-pagination-summary">
                {total ? `Showing ${start.toLocaleString()}–${end.toLocaleString()} of ${total.toLocaleString()}` : 'No matching records'}
              </div>
              <div className="audit-pagination-controls">
                <label className="audit-page-size">
                  <span>Rows</span>
                  <select value={limit} onChange={(event) => { setLimit(Number(event.target.value)); setPage(1); }}>
                    {PAGE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
                  </select>
                </label>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPage((value) => Math.max(1, value - 1))} disabled={page <= 1 || loading}>
                  <Icon name="chevronLeft" size={15} /> Previous
                </button>
                <span className="audit-page-number">Page {page.toLocaleString()} of {pages.toLocaleString()}</span>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPage((value) => Math.min(pages, value + 1))} disabled={page >= pages || loading}>
                  Next <Icon name="chevronRight" size={15} />
                </button>
              </div>
            </div>
          </>
        )}
      </section>

      <Modal
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        title={selected ? selected.actionLabel : 'Activity details'}
        maxWidth={760}
        label={selected ? `${selected.actionLabel} details` : 'Activity details'}
        footer={<button type="button" className="btn btn-outline" onClick={() => setSelected(null)}>Close</button>}
      >
        {selected && (
          <div className="audit-detail">
            <div className="audit-detail-badges">
              <span className={`audit-badge audit-tone-${categoryTone(selected.category)}`}>
                <Icon name={categoryMeta(selected.category).icon} size={13} /> {selected.categoryLabel || categoryMeta(selected.category).label}
              </span>
              {selected.classification !== 'change' && (
                <span className={`audit-classification audit-tone-${classificationTone(selected.classification)}`}>
                  <Icon name={CLASSIFICATION_UI[selected.classification]?.icon || 'eye'} size={13} />
                  {CLASSIFICATION_UI[selected.classification]?.label || selected.classification}
                </span>
              )}
            </div>

            <p className="audit-detail-summary">{selected.summary}</p>
            <p className="audit-detail-outcome">
              {selected.classification === 'read'
                ? 'Read-only record: the audit trail does not indicate a change to school records.'
                : selected.classification === 'denied'
                  ? 'Denied or failed record: no successful change is established by this event alone.'
                  : 'Change record: this event records a school-management action.'}
            </p>

            <div className="audit-detail-grid">
              <section className="audit-detail-panel">
                <h3>Actor</h3>
                <div className="audit-detail-person">
                  <span className={`audit-avatar audit-tone-${actorTone(selected.actorType)}`}>{initials(selected.actorName)}</span>
                  <div>
                    <strong>{selected.actorName || 'Unknown actor'}</strong>
                    <span>{selected.actorRole || 'Role unavailable'}</span>
                    <small>{ACTOR_KIND_LABELS[selected.actorType] || 'Actor type unavailable'}</small>
                  </div>
                </div>
              </section>

              <section className="audit-detail-panel">
                <h3>Target</h3>
                <strong className="audit-detail-value">{selected.targetLabel || 'No recorded target'}</strong>
                {selected.targetName && <p className="audit-detail-note">{selected.targetName}</p>}
                <p className="audit-detail-note">Raw record identifiers are not displayed in this view.</p>
              </section>

              <section className="audit-detail-panel">
                <h3>Recorded</h3>
                <strong className="audit-detail-value">{formatExact(selected.createdAt)}</strong>
                <p className="audit-detail-note">{relativeTime(selected.createdAt)} · Event {selected._id || 'identifier unavailable'}</p>
              </section>
            </div>

            <section className="audit-detail-section">
              <h3>Recorded change</h3>
              {selected.changes?.length ? (
                <div className="audit-change-wrap">
                  <table className="audit-change-table">
                    <thead>
                      <tr><th>Field</th><th>Previous</th><th>New</th></tr>
                    </thead>
                    <tbody>
                      {selected.changes.map((change, index) => (
                        <tr key={`${change.field}-${index}`}>
                          <td>{change.field}</td>
                          <td>{safeDisplay(change.before)}</td>
                          <td>{safeDisplay(change.after)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : selected.passwordReset ? (
                <p className="audit-detail-note">A password reset was recorded. No password value is stored or displayed.</p>
              ) : (
                <p className="audit-detail-note">No before-and-after values were recorded for this event. The interface does not infer a change that the audit trail did not capture.</p>
              )}
            </section>

            <details className="audit-technical">
              <summary>
                <span><Icon name="fileText" size={15} /> Technical details</span>
                <Icon name="chevronDown" size={15} />
              </summary>
              <dl className="audit-technical-list">
                <div><dt>Event type</dt><dd><code>{selected.action}</code></dd></div>
                <div><dt>Event ID</dt><dd><code>{selected._id || 'Not recorded'}</code></dd></div>
                {(selected.detailFields || []).map((field) => (
                  <div key={field.key}><dt>{field.label}</dt><dd>{safeDisplay(field.value)}</dd></div>
                ))}
                {!(selected.detailFields || []).length && (
                  <div><dt>Metadata</dt><dd>No additional technical metadata was recorded.</dd></div>
                )}
              </dl>
            </details>

            <p className="audit-detail-footnote">
              The event title and summary are generated from the recorded event type. Field values above are copied from the audit record; sensitive credentials, usernames and unnecessary identifiers are removed before they reach this screen.
            </p>
          </div>
        )}
      </Modal>
    </div>
  );
}
