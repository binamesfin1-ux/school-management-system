import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../../api';
import Icon from '../../components/Icon';
import { useAuth } from '../../context/AuthContext';
import '../pages.css';
import '../../components/premium.css';
import './familyPortal.css';

export default function ParentChangePassword() {
  const { session, setSession } = useAuth();
  const navigate = useNavigate();
  // Same forced-first-login rule as the student page. The old `pw_required`
  // session key was never written anywhere, so the hint was always shown.
  const forced = session?.must_change_password === true;
  const [form, setForm] = useState({ currentPassword: '', newPassword: '', confirm: '' });
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    setMsg('');
    if (form.newPassword.length < 6) return setErr('New password must be at least 6 characters.');
    if (form.newPassword !== form.confirm) return setErr('Passwords do not match.');
    setBusy(true);
    try {
      const payload = forced
        ? { newPassword: form.newPassword }
        : { currentPassword: form.currentPassword, newPassword: form.newPassword };
      await api.post('/auth/parent/change-password', payload);
      setMsg('Password updated successfully.');
      setForm({ currentPassword: '', newPassword: '', confirm: '' });
      // The server clears the flag in the database; mirror that here so the
      // restore redirect does not keep sending this parent back to this page.
      setSession({ ...session, must_change_password: false });
      setTimeout(() => navigate('/parent/dashboard'), 1200);
    } catch (e) {
      setErr(e.response?.data?.error || 'Failed to update password.');
    }
    setBusy(false);
  };

  return (
    <div className="pm-page fade-in" style={{ maxWidth: 980 }}>
      <section className="pm-hero">
        <div className="pm-hero-copy">
          <span className="pm-kicker"><span className="pm-kicker-dot" />Account security</span>
          <h1 className="pm-title">Change password</h1>
          <p className="pm-subtitle">
            Use a password only you know. Changing it signs you back in with the new password
            the next time you open the family portal.
          </p>
          <div className="pm-chips">
            <span className="pm-chip"><Icon name="user" size={13} />{session?.full_name || session?.username || 'Parent'}</span>
            <span className={`pm-chip ${forced ? 'is-warning' : 'is-ok'}`}>
              <Icon name={forced ? 'alertCircle' : 'shield'} size={13} />
              {forced ? 'Temporary password must be changed' : 'Account secured'}
            </span>
          </div>
        </div>
      </section>

      {err && <div className="pm-alert"><Icon name="alertCircle" size={16} /><span>{err}</span></div>}
      {msg && <div className="pm-alert is-success"><Icon name="checkCircle" size={16} /><span>{msg}</span></div>}

      <div className="pm-grid ratio-1-2">
        <section className="pm-panel">
          <div className="pm-panel-head">
            <div>
              <span className="pm-panel-kicker">Good to know</span>
              <h2 className="pm-panel-title">A safe password</h2>
            </div>
          </div>
          <div className="pm-timeline">
            <div className="pm-timeline-item">
              <span className="pm-timeline-dot" />
              <div className="pm-timeline-copy">
                <strong>At least 6 characters</strong>
                <span>Longer is better. Mix letters and numbers.</span>
              </div>
            </div>
            <div className="pm-timeline-item">
              <span className="pm-timeline-dot" />
              <div className="pm-timeline-copy">
                <strong>Only for this account</strong>
                <span>Do not reuse a password from another website.</span>
              </div>
            </div>
            <div className="pm-timeline-item">
              <span className="pm-timeline-dot" />
              <div className="pm-timeline-copy">
                <strong>Keep it private</strong>
                <span>The school will never ask you to share it by message.</span>
              </div>
            </div>
          </div>
        </section>

        <section className="pm-panel">
          <div className="pm-panel-head">
            <div>
              <span className="pm-panel-kicker">Update</span>
              <h2 className="pm-panel-title">New password</h2>
              <p className="pm-panel-sub">
                {forced
                  ? 'Your school created a temporary password. Choose your own to continue.'
                  : 'Enter your current password, then choose a new one.'}
              </p>
            </div>
            <span className="pm-badge blue"><Icon name="lock" size={11} />Private</span>
          </div>

          <form onSubmit={submit} className="pm-form-card">
            {!forced && (
              <label className="pm-field">
                <span className="pm-field-label">Current password</span>
                <input
                  type="password"
                  value={form.currentPassword}
                  onChange={e => setForm({ ...form, currentPassword: e.target.value })}
                  autoComplete="current-password"
                  required
                />
              </label>
            )}
            <div className="pm-form-grid">
              <label className="pm-field">
                <span className="pm-field-label">New password</span>
                <input
                  type="password"
                  value={form.newPassword}
                  onChange={e => setForm({ ...form, newPassword: e.target.value })}
                  autoComplete="new-password"
                  required
                />
              </label>
              <label className="pm-field">
                <span className="pm-field-label">Confirm new password</span>
                <input
                  type="password"
                  value={form.confirm}
                  onChange={e => setForm({ ...form, confirm: e.target.value })}
                  autoComplete="new-password"
                  required
                />
              </label>
            </div>
            <div className="pm-form-actions">
              <button className="btn btn-primary" disabled={busy}>
                <Icon name="check" size={15} /> {busy ? 'Saving...' : 'Update password'}
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => navigate('/parent/dashboard')}>
                Cancel
              </button>
            </div>
          </form>
        </section>
      </div>
    </div>
  );
}
