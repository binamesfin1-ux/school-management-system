import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import api from '../../api';
import '../login.css';

const MIN_LENGTH = 8;

// Server contract (server/src/routes/auth.js): while mustChangePassword is set
// the old password is not required (the owner cannot know the password they were
// issued); every change afterwards must prove it. The previous page only ever
// sent newPassword, so a second password change could never succeed.
export default function SuperAdminChangePassword() {
  const { session, setSession } = useAuth();
  const navigate = useNavigate();

  const forced = session?.must_change_password === true;
  const [form, setForm] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
  const [show, setShow] = useState({ currentPassword: false, newPassword: false, confirmPassword: false });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);

  const set = (field) => (e) => setForm((prev) => ({ ...prev, [field]: e.target.value }));
  const toggle = (field) => () => setShow((prev) => ({ ...prev, [field]: !prev[field] }));

  const submit = async (e) => {
    e.preventDefault();
    if (saving) return;
    setError('');

    if (form.newPassword.length < MIN_LENGTH) {
      setError(`New password must be at least ${MIN_LENGTH} characters.`);
      return;
    }
    if (form.newPassword !== form.confirmPassword) {
      setError('New password and confirmation do not match.');
      return;
    }
    if (!forced && form.currentPassword && form.currentPassword === form.newPassword) {
      setError('New password must be different from your current password.');
      return;
    }

    setSaving(true);
    try {
      const payload = forced
        ? { newPassword: form.newPassword }
        : { currentPassword: form.currentPassword, newPassword: form.newPassword };
      const res = await api.post('/auth/superadmin/change-password', payload);

      // Keep the re-issued token: WebSocket auth reads it from localStorage.
      if (res.data?.token) localStorage.setItem('token', res.data.token);
      if (session) setSession({ ...session, must_change_password: false, token: res.data?.token || session.token });

      setDone(true);
      setForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
      setTimeout(() => navigate(res.data?.redirect || '/superadmin/dashboard', { replace: true }), 1200);
    } catch (err) {
      const status = err.response?.status;
      const message = err.response?.data?.error;
      if (status === 401) {
        setError('Your platform owner session has expired. Sign in again, then set your new password.');
      } else if (!message) {
        setError('Could not reach the server. Check your connection and try again.');
      } else {
        setError(message);
      }
    } finally {
      setSaving(false);
    }
  };

  if (done) {
    return (
      <div className="login-wrap">
        <div className="login-card">
          <h1 className="login-title">Password updated</h1>
          <p className="login-hint">Your new password is saved. Taking you to the dashboard&hellip;</p>
          <Link to="/superadmin/dashboard" className="btn btn-primary btn-block">Go to dashboard</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="login-wrap">
      <div className="login-card">
        <Link to="/superadmin/dashboard" className="login-back">&larr; Back to dashboard</Link>

        <h1 className="login-title">{forced ? 'Set your password' : 'Change password'}</h1>
        <p className="login-hint">
          {forced
            ? 'First-time sign-in: choose a password to secure your platform owner account.'
            : `Signed in as ${session?.username || 'platform owner'}. Enter your current password to confirm your identity.`}
        </p>

        <form onSubmit={submit}>
          {!forced && (
            <Field
              id="currentPassword"
              label="Current password"
              value={form.currentPassword}
              onChange={set('currentPassword')}
              visible={show.currentPassword}
              onToggle={toggle('currentPassword')}
              autoComplete="current-password"
            />
          )}

          <Field
            id="newPassword"
            label="New password"
            value={form.newPassword}
            onChange={set('newPassword')}
            visible={show.newPassword}
            onToggle={toggle('newPassword')}
            autoComplete="new-password"
            hint={`At least ${MIN_LENGTH} characters.`}
          />

          <Field
            id="confirmPassword"
            label="Re-enter new password"
            value={form.confirmPassword}
            onChange={set('confirmPassword')}
            visible={show.confirmPassword}
            onToggle={toggle('confirmPassword')}
            autoComplete="new-password"
          />

          {error && <div className="error-text" role="alert" style={{ marginBottom: 14 }}>{error}</div>}

          <button className="btn btn-primary btn-block" type="submit" disabled={saving}>
            {saving ? 'Saving...' : forced ? 'Set password and continue' : 'Update password'}
          </button>
        </form>

        <div className="login-foot">
          <Link to="/superadmin/dashboard">Back to overview</Link>
        </div>
      </div>
    </div>
  );
}

function Field({ id, label, value, onChange, visible, onToggle, autoComplete, hint }) {
  return (
    <div style={{ marginBottom: 14 }}>
      <label className="lb" htmlFor={id}>{label}</label>
      <div style={{ position: 'relative' }}>
        <input
          id={id}
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={onChange}
          autoComplete={autoComplete}
          required
          style={{ paddingRight: 62 }}
        />
        <button
          type="button"
          onClick={onToggle}
          aria-label={visible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          style={{
            position: 'absolute', right: 6, top: '50%', transform: 'translateY(-50%)',
            background: 'transparent', border: 'none', color: 'var(--text-muted)',
            fontSize: 11, fontWeight: 700, padding: '6px 8px', borderRadius: 6
          }}
        >
          {visible ? 'HIDE' : 'SHOW'}
        </button>
      </div>
      {hint && <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 6 }}>{hint}</div>}
    </div>
  );
}