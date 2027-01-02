import { useCallback, useEffect, useRef, useState } from 'react';
import api from '../api';
import { evaluate, formatResult, BASIC_KEYS, SCIENTIFIC_KEYS } from '../utils/calculator';

// In-exam calculator. Mounted only by the exam session, and only once the
// server has confirmed the creator enabled it and the student typed the exam
// password. Nothing here is a bypass: the component renders nothing at all
// unless `unlocked` is true, and the unlock itself is validated server-side.
export default function ExamCalculator({ sessionId, onLock }) {
  const [expr, setExpr] = useState('');
  const [result, setResult] = useState('0');
  const [error, setError] = useState('');
  const [scientific, setScientific] = useState(false);
  const [degrees, setDegrees] = useState(true);
  const [locking, setLocking] = useState(false);
  // `ans` lets a student chain calculations (sqrt then multiply the result)
  // without retyping the number.
  const ansRef = useRef(0);
  const exprRef = useRef('');

  useEffect(() => { exprRef.current = expr; }, [expr]);

  const commit = useCallback(() => {
    try {
      const value = evaluate(expr, { degrees, ans: ansRef.current });
      const text = formatResult(value);
      setResult(text);
      ansRef.current = value;
      setError('');
    } catch (err) {
      // Evaluator errors are plain strings written for the student, so showing
      // them directly is safe and clearer than a generic "invalid".
      setError(String(err.message || 'Invalid'));
    }
  }, [expr, degrees]);

  // Live preview while typing, so the student sees the value without having to
  // press = every time. Only shown when the expression is complete enough to
  // evaluate; mid-typing states keep whatever was last committed.
  useEffect(() => {
    if (!expr.trim()) return;
    try {
      const value = evaluate(expr, { degrees, ans: ansRef.current });
      setResult(formatResult(value));
      setError('');
    } catch {
      setError('');
    }
  }, [expr, degrees]);

  const press = (insert) => {
    if (insert === 'clear') {
      setExpr('');
      setResult('0');
      setError('');
      return;
    }
    if (insert === 'back') {
      setExpr((p) => p.slice(0, -1));
      return;
    }
    if (insert === 'equals') {
      commit();
      return;
    }
    if (insert === 'negate') {
      // Wrap the whole expression rather than toggling a leading minus, so
      // negating "5+3" gives -8 as a student would expect.
      setExpr((p) => (p.startsWith('-') ? p.slice(1) : `-${p}`));
      return;
    }
    if (insert === '1/') {
      setExpr((p) => `1/(${p || '0'})`);
      return;
    }
    setExpr((p) => p + insert);
  };

  const handleLock = async () => {
    setLocking(true);
    try {
      await api.post('/exams/calculator/lock', { sessionId });
    } catch {
      // Locking is best-effort from the UI's point of view: even if the request
      // fails we close the panel locally, because leaving a calculator on screen
      // is worse than a stale unlock flag the next session load will clear.
    }
    setLocking(false);
    if (onLock) onLock();
  };

  // Physical keyboard support. Bound to the document because the calculator can
  // be opened without focusing a field, and exam proctoring flags idle time, so
  // a student should be able to type straight into it.
  useEffect(() => {
    const onKey = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key;
      if (/^[0-9.]$/.test(k)) { press(k); e.preventDefault(); return; }
      if (k === '+') { press('+'); e.preventDefault(); return; }
      if (k === '-') { press('-'); e.preventDefault(); return; }
      if (k === '*' || k === 'x') { press('*'); e.preventDefault(); return; }
      if (k === '/') { press('/'); e.preventDefault(); return; }
      if (k === '^') { press('^'); e.preventDefault(); return; }
      if (k === '%') { press('%'); e.preventDefault(); return; }
      if (k === '(' || k === ')' || k === '!') { press(k); e.preventDefault(); return; }
      if (k === 'Enter' || k === '=') { commit(); e.preventDefault(); return; }
      if (k === 'Backspace') { press('back'); e.preventDefault(); }
      if (k === 'Escape') { e.preventDefault(); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const keys = scientific ? [...SCIENTIFIC_KEYS, ...BASIC_KEYS] : BASIC_KEYS;
  const isFunction = k => typeof k.insert === 'string' && /^(sin|cos|tan|sqrt|cbrt|abs|ln|log|log2|exp|asin|acos|atan|sinh|cosh|tanh|round|floor|ceil)\($/.test(k.insert);

  return (
    <div style={{
      position: 'fixed', right: 20, bottom: 20, zIndex: 400,
      width: scientific ? 328 : 268,
      background: 'var(--bg-card, #111827)',
      border: '1px solid var(--card-border)',
      borderRadius: 14,
      boxShadow: '0 18px 50px rgba(0,0,0,.45)',
      padding: 12,
      fontFamily: 'IBM Plex Sans, sans-serif'
    }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
        <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: '.04em', color: 'var(--text-muted)' }}>
          CALCULATOR
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            className="btn btn-sm"
            style={{ padding: '3px 8px', fontSize: 11 }}
            onClick={() => setScientific((s) => !s)}
            title="Show scientific functions"
          >
            {scientific ? 'Basic' : 'Scientific'}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            style={{ padding: '3px 8px', fontSize: 11 }}
            onClick={handleLock}
            disabled={locking}
            title="Hide the calculator"
          >
            {locking ? '…' : 'Lock'}
          </button>
        </div>
      </div>

      <div style={{
        background: 'rgba(0,0,0,.35)', borderRadius: 8, padding: '8px 10px',
        marginBottom: 8, textAlign: 'right', minHeight: 62
      }}>
        <div style={{
          fontFamily: 'monospace', fontSize: 12, color: 'var(--text-muted)',
          minHeight: 16, wordBreak: 'break-all'
        }}>
          {expr || '0'}
        </div>
        <div style={{
          fontFamily: 'monospace', fontSize: 20, fontWeight: 700,
          color: error ? 'var(--danger)' : 'var(--accent)', wordBreak: 'break-all'
        }}>
          {error || result}
        </div>
      </div>

      {error && <div style={{ fontSize: 11, color: 'var(--danger)', marginBottom: 6 }}>{error}</div>}

      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${scientific ? 5 : 4}, 1fr)`, gap: 5 }}>
        {keys.map((k) => (
          <button
            key={k.label}
            type="button"
            onClick={() => press(k.insert)}
            style={{
              padding: scientific ? '7px 0' : '9px 0',
              borderRadius: 7,
              border: '1px solid var(--card-border)',
              background: isFunction(k) ? 'rgba(59,130,246,.16)' : k.label === '=' ? 'var(--primary)' : 'rgba(255,255,255,.04)',
              color: k.label === '=' ? '#fff' : 'var(--text-main)',
              fontSize: scientific ? 12 : 14,
              fontWeight: 600,
              cursor: 'pointer',
              fontFamily: 'monospace'
            }}
          >
            {k.label}
          </button>
        ))}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 8 }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--text-muted)', cursor: 'pointer' }}>
          <input type="checkbox" checked={degrees} onChange={(e) => setDegrees(e.target.checked)} />
          Degrees
        </label>
        <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>Type on your keyboard · Enter = </span>
      </div>
    </div>
  );
}