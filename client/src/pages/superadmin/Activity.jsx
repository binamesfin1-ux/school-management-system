import { useCallback, useEffect, useMemo, useState } from 'react';
import api from '../../api';
import Icon from '../../components/Icon';
import './Activity.css';
import './superadminPages.css';

const RANGES = [
  { value: '', label: 'All time' },
  { value: '1', label: 'Last 24h' },
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 90 days' }
];

const ACTOR_LABELS = {
  superadmin: 'Platform owner',
  admin: 'School staff',
  system: 'System',
  ai: 'AI'
};

// 'school_request_approved' -> 'School request approved'
function humanize(action) {
  return String(action || '')
    .split('_')
    .filter(Boolean)
    .map((w, i) => (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(' ');
}

function detailBits(details) {
  if (!details || typeof details !== 'object') return [];
  return Object.entries(details)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .slice(0, 4)
    .map(([k, v]) => `${k.replace(/([A-Z])/g, ' $1').toLowerCase()}: ${v}`);
}

function when(iso) {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const mins = Math.round((Date.now() - then) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(then).toLocaleDateString();
}

export default function Activity() {
  const [entries, setEntries] = useState([]);
  const [actions, setActions] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [action, setAction] = useState('');
  const [actorType, setActorType] = useState('');
  const [days, setDays] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (action) params.set('action', action);
      if (actorType) params.set('actorType', actorType);
      if (days) params.set('days', days);
      params.set('limit', '200');
      // Must go through the shared api client: it carries the absolute
      // baseURL. A bare fetch('/api/...') hits the dev server, which answers
      // with index.html and fails to parse.
      const res = await api.get(`/superadmin/audit?${params.toString()}`);
      const data = res.data;
      setEntries(data.entries || []);
      setActions(data.actions || []);
      setTotal(data.total || 0);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [action, actorType, days]);

  useEffect(() => { load(); }, [load]);

  const summary = useMemo(() => {
    const byType = {};
    for (const e of entries) byType[e.actorType] = (byType[e.actorType] || 0) + 1;
    return Object.entries(byType).sort((a, b) => b[1] - a[1]);
  }, [entries]);

  return (
    <>
      <div className="sa-head">
        <div>
          <h1>Activity</h1>
          <p>
            Every change made across the platform: school and account creation,
            updates and suspensions.
          </p>
        </div>
        <button type="button" className="btn btn-outline btn-sm" onClick={load} disabled={loading}>
          <Icon name="refresh" /> {loading ? 'Loading…' : 'Refresh'}
        </button>
      </div>

      <div className="sa-toolbar act-filters">
        <select value={action} onChange={(e) => setAction(e.target.value)} aria-label="Filter by action">
          <option value="">All actions</option>
          {actions.map((a) => <option key={a} value={a}>{humanize(a)}</option>)}
        </select>
        <select value={actorType} onChange={(e) => setActorType(e.target.value)} aria-label="Filter by actor">
          <option value="">Everyone</option>
          {Object.entries(ACTOR_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <select value={days} onChange={(e) => setDays(e.target.value)} aria-label="Filter by period">
          {RANGES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
        </select>
      </div>

      {summary.length > 0 && (
        <div className="act-summary">
          {summary.map(([type, n]) => (
            <span key={type} className={`tag tag-${type}`}>
              {ACTOR_LABELS[type] || type}: {n}
            </span>
          ))}
          <span className="text-muted act-count">
            Showing {entries.length} of {total}
          </span>
        </div>
      )}

      {error && <div className="sa-alert error">{error}</div>}

      {loading && entries.length === 0 ? (
        <div className="sa-empty">Loading activity…</div>
      ) : entries.length === 0 ? (
        <div className="sa-empty">
          <Icon name="history" />
          <p>No activity matches these filters.</p>
        </div>
      ) : (
        <ol className="act-list">
          {entries.map((e, i) => {
            const bits = detailBits(e.details);
            return (
              <li key={e._id || `${e.action}-${e.createdAt}-${i}`} className="act-item">
                <span className={`act-dot ${e.actorType}`} aria-hidden="true" />
                <div className="act-body">
                  <div className="act-line">
                    <strong>{humanize(e.action)}</strong>
                    {e.schoolName && <span className="act-school">{e.schoolName}</span>}
                  </div>
                  <div className="act-meta">
                    <span className={`act-actor ${e.actorType}`}>
                      {ACTOR_LABELS[e.actorType] || e.actorType}
                    </span>
                    <time dateTime={e.createdAt} title={new Date(e.createdAt).toLocaleString()}>
                      {when(e.createdAt)}
                    </time>
                    {e.targetType && <span>on {e.targetType}</span>}
                  </div>
                  {bits.length > 0 && (
                    <ul className="act-details">
                      {bits.map((b) => <li key={b}>{b}</li>)}
                    </ul>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </>
  );
}