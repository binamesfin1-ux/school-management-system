import { useState, useEffect, useRef, useCallback } from 'react';
import api from '../api';

// Highlights every case-insensitive occurrence of `term` inside `text`.
export function Highlight({ text, term }) {
  const value = String(text || '');
  const needle = String(term || '').trim();
  if (!needle) return value;
  const parts = [];
  const lower = value.toLowerCase();
  const target = needle.toLowerCase();
  let at = 0;
  let i = 0;
  while (i < value.length) {
    const found = lower.indexOf(target, i);
    if (found === -1) break;
    if (found > at) parts.push(value.slice(at, found));
    parts.push(<mark key={parts.length} style={{ background: 'rgba(250,204,21,.35)', color: 'inherit', borderRadius: 3, padding: '0 1px' }}>{value.slice(found, found + needle.length)}</mark>);
    at = found + needle.length;
    i = at;
  }
  if (at < value.length) parts.push(value.slice(at));
  return parts;
}

function relative(date) {
  if (!date) return '';
  const diff = Date.now() - new Date(date).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(date).toLocaleDateString();
}

// Search box plus result list. Searching is deliberately server-side: the
// client only holds the messages of the conversation currently on screen, so
// filtering in the browser could never find an older message.
export default function MessageSearch({ roomId, onPick, placeholder }) {
  const [term, setTerm] = useState('');
  const [results, setResults] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [collapsed, setCollapsed] = useState(false);
  const timerRef = useRef(null);

  const run = useCallback(async (q, room) => {
    if (q.trim().length < 2) { setResults([]); setError(''); return; }
    setBusy(true);
    try {
      const params = new URLSearchParams({ q: q.trim() });
      if (room) params.set('roomId', room);
      const res = await api.get(`/chat/search?${params.toString()}`);
      setResults(res.data.results || []);
      setError('');
    } catch {
      setResults([]);
      setError('Search is unavailable right now.');
    }
    setBusy(false);
  }, []);

  useEffect(() => {
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => run(term, roomId), 300);
    return () => clearTimeout(timerRef.current);
  }, [term, roomId, run]);

  useEffect(() => { clearTimeout(timerRef.current); }, []);

  const open = (hit) => {
    onPick?.(hit);
    setCollapsed(true);
  };

  return (
    <div style={{ borderBottom: '1px solid var(--card-border)', background: 'rgba(15,23,42,.5)' }}>
      <div style={{ padding: '8px 16px', display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ fontSize: 14, flexShrink: 0 }}>🔍</span>
        <input
          value={term}
          onChange={e => setTerm(e.target.value)}
          onFocus={() => setCollapsed(false)}
          placeholder={placeholder || 'Search messages…'}
          style={{ flex: 1, padding: '6px 10px', fontSize: 13 }}
        />
        {busy && <span className="spinner" style={{ width: 14, height: 14 }} />}
        {!busy && term.trim().length >= 2 && (
          <span className="text-muted" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>
            {results.length} {results.length === 1 ? 'result' : 'results'}
          </span>
        )}
        {term && (
          <button
            type="button"
            onClick={() => { setTerm(''); setResults([]); }}
            style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 13 }}
            aria-label="Clear search"
          >
            ✕
          </button>
        )}
        <button
          type="button"
          onClick={() => setCollapsed(c => !c)}
          style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 12 }}
        >
          {collapsed ? 'Show' : 'Hide'}
        </button>
      </div>

      {!collapsed && (error || (term.trim().length >= 2 && !busy && results.length === 0 && !error)) && (
        <div style={{ padding: '10px 16px', fontSize: 13, color: error ? '#ef4444' : 'var(--text-muted)' }}>
          {error || `No messages match “${term.trim()}”.`}
        </div>
      )}

      {!collapsed && results.length > 0 && (
        <div style={{ maxHeight: 260, overflowY: 'auto', padding: '0 8px 10px' }}>
          {results.map(hit => (
            <button
              key={hit._id}
              type="button"
              onClick={() => open(hit)}
              style={{
                display: 'block', width: '100%', textAlign: 'left', cursor: 'pointer',
                background: 'rgba(255,255,255,.04)', border: '1px solid var(--card-border)',
                borderRadius: 8, padding: '8px 10px', marginBottom: 6, color: 'var(--text-main)'
              }}
            >
              <div style={{ display: 'flex', gap: 8, fontSize: 11, color: 'var(--text-muted)', marginBottom: 3 }}>
                <span style={{ fontWeight: 700, color: 'var(--primary)' }}>{hit.roomName}</span>
                <span>{hit.senderName}</span>
                <span style={{ marginLeft: 'auto' }}>{relative(hit.createdAt)}</span>
              </div>
              <div style={{ fontSize: 13, lineHeight: 1.4 }}>
                <Highlight text={hit.snippet} term={term} />
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
