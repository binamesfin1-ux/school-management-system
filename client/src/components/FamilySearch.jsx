import { useState, useEffect, useRef, useCallback } from 'react';
import api from '../api';
import { Highlight } from './MessageSearch';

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

// Family threads are a separate store from general chat, so the parent's search
// posts to /family/search. Same interaction: type, pick a hit, land on it.
export default function FamilySearch({ onPick }) {
  const [term, setTerm] = useState('');
  const [results, setResults] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [collapsed, setCollapsed] = useState(false);
  const timerRef = useRef(null);

  useEffect(() => {
    clearTimeout(timerRef.current);
    const q = term.trim();
    if (q.length < 2) { setResults([]); setError(''); return; }
    setBusy(true);
    timerRef.current = setTimeout(async () => {
      try {
        const res = await api.get(`/family/search?q=${encodeURIComponent(q)}`);
        setResults(res.data.results || []);
        setError('');
      } catch {
        setResults([]);
        setError('Search is unavailable right now.');
      }
      setBusy(false);
    }, 300);
    return () => clearTimeout(timerRef.current);
  }, [term]);

  const open = useCallback((hit) => {
    onPick?.(hit);
    setCollapsed(true);
  }, [onPick]);

  return (
    <div style={{ borderBottom: '1px solid var(--card-border)' }}>
      <div style={{ padding: '8px 0', display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ fontSize: 14, flexShrink: 0 }}>🔍</span>
        <input
          value={term}
          onChange={e => setTerm(e.target.value)}
          onFocus={() => setCollapsed(false)}
          placeholder="Search your messages with the school…"
          style={{ flex: 1, padding: '6px 10px', fontSize: 13 }}
        />
        {busy && <span className="spinner" style={{ width: 14, height: 14 }} />}
        {!busy && term.trim().length >= 2 && (
          <span className="text-muted" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>
            {results.length} {results.length === 1 ? 'result' : 'results'}
          </span>
        )}
        {term && (
          <button type="button" onClick={() => { setTerm(''); setResults([]); }}
            style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 13 }}
            aria-label="Clear search">✕</button>
        )}
        <button type="button" onClick={() => setCollapsed(c => !c)}
          style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 12 }}>
          {collapsed ? 'Show' : 'Hide'}
        </button>
      </div>

      {!collapsed && error && <div style={{ fontSize: 13, color: '#ef4444' }}>{error}</div>}
      {!collapsed && !busy && !error && term.trim().length >= 2 && results.length === 0 && (
        <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>No messages match “{term.trim()}”.</div>
      )}

      {!collapsed && results.length > 0 && (
        <div style={{ maxHeight: 220, overflowY: 'auto', paddingBottom: 6 }}>
          {results.map(hit => (
            <button key={hit._id} type="button" onClick={() => open(hit)}
              style={{
                display: 'block', width: '100%', textAlign: 'left', cursor: 'pointer',
                background: 'rgba(255,255,255,.04)', border: '1px solid var(--card-border)',
                borderRadius: 8, padding: '8px 10px', marginBottom: 6, color: 'var(--text-main)'
              }}>
              <div style={{ display: 'flex', gap: 8, fontSize: 11, color: 'var(--text-muted)', marginBottom: 3 }}>
                <span style={{ fontWeight: 700, color: 'var(--primary)' }}>{hit.studentName}</span>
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
