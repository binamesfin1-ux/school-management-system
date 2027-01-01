import { useState } from 'react';
import api from '../api';

// Password gate in front of the exam calculator. The password is verified by the
// server against this specific exam's hash; nothing is trusted from the client,
// so a student cannot skip this by poking at the DOM or the API directly.
export default function CalculatorUnlock({ sessionId, enabled, lockedOut, attemptsLeft, onUnlocked }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await api.post('/exams/calculator/unlock', { sessionId, password });
      setPassword('');
      onUnlocked();
    } catch (err) {
      setError(err.response?.data?.error || 'Could not open the calculator.');
      setPassword('');
    }
    setBusy(false);
  };

  if (!enabled) return null;

  return (
    <div style={{
      position: 'fixed', right: 20, bottom: 20, zIndex: 300,
      width: 280, padding: 16,
      background: 'var(--bg-card, #111827)',
      border: '1px solid var(--card-border)',
      borderRadius: 14,
      boxShadow: '0 18px 50px rgba(0,0,0,.45)'
    }}>
      <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: '.04em', color: 'var(--text-muted)', marginBottom: 4 }}>
        CALCULATOR LOCKED
      </div>
      <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 10 }}>
        Ask your invigilator for this exam's calculator password.
      </div>

      {lockedOut ? (
        <div style={{ fontSize: 13, color: 'var(--danger)', fontWeight: 600 }}>
          Too many incorrect attempts. Ask your invigilator to reset the calculator.
        </div>
      ) : (
        <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Calculator password"
            autoComplete="off"
            // Exam proctoring blocks paste, so this is typed only.
            disabled={busy}
            style={{
              padding: '9px 12px', borderRadius: 8, fontSize: 14,
              border: '1px solid var(--card-border)',
              background: 'rgba(255,255,255,.04)', color: 'var(--text-main)'
            }}
          />
          {error && <div style={{ fontSize: 12, color: 'var(--danger)' }}>{error}</div>}
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !password}>
            {busy ? 'Checking…' : 'Open calculator'}
          </button>
          {typeof attemptsLeft === 'number' && attemptsLeft <= 3 && (
            <div style={{ fontSize: 11, color: 'var(--amber)' }}>
              {attemptsLeft} {attemptsLeft === 1 ? 'attempt' : 'attempts'} left before the calculator locks.
            </div>
          )}
        </form>
      )}
    </div>
  );
}