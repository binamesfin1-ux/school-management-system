import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api, { fetchMe } from '../api';
import { useAuth } from '../context/AuthContext';
import Icon from './Icon';
import './account-security.css';

const PASSWORD_MIN = 8;

// Sign-in controls every profile needs: change the username you sign in with and
// rotate the password. The role is deliberately absent — it is read-only and
// managed by the school, so there is nothing here that could promote an account.
export default function AccountSecurityCard({ username: initialUsername = '', onUsernameChange }) {
  const { setSession } = useAuth();
  const [username, setUsername] = useState(initialUsername);
  const [passwordMin, setPasswordMin] = useState(PASSWORD_MIN);
  const [usernamePassword, setUsernamePassword] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let cancelled = false;
    api.get('/account/security')
      .then((res) => {
        if (cancelled) return;
        const next = res.data?.displayUsername || res.data?.username;
        if (next && !initialUsername) setUsername((current) => current || next);
        if (res.data?.passwordMinLength) setPasswordMin(res.data.passwordMinLength);
      })
      .catch(() => { /* the page still works with the values it already has */ });
    return () => { cancelled = true; };
  }, [initialUsername]);

  const begin = () => { setError(''); setNotice(''); };

  const changeUsername = async (e) => {
    e.preventDefault();
    begin();
    setBusy('username');
    try {
      const res = await api.put('/account/username', {
        username: username.trim(),
        currentPassword: usernamePassword
      });
      const next = res.data?.username || username.trim();
      setUsername(next);
      setUsernamePassword('');
      const me = await fetchMe();
      if (me.data.loggedIn) setSession(me.data.session);
      if (onUsernameChange) onUsernameChange(next);
      setNotice('Your sign-in username has been updated.');
    } catch (err) {
      setError(err.response?.data?.error || 'Could not update your username.');
    } finally {
      setBusy('');
    }
  };

  const changePassword = async (e) => {
    e.preventDefault();
    begin();
    setBusy('password');
    try {
      await api.put('/account/password', { currentPassword, newPassword, confirmPassword });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      const me = await fetchMe();
      if (me.data.loggedIn) setSession(me.data.session);
      setNotice('Your password has been changed.');
    } catch (err) {
      setError(err.response?.data?.error || 'Could not change your password.');
    } finally {
      setBusy('');
    }
  };

  return (
    <section className="acsec" aria-label="Sign-in and security">
      <header className="acsec-head">
        <span className="acsec-mark" aria-hidden="true"><Icon name="lock" size={20} /></span>
        <div className="acsec-copy">
          <span className="acsec-kicker">Account protection</span>
          <h3 className="acsec-title">Sign-in &amp; security</h3>
          <p className="acsec-sub">
            Change the username you sign in with and rotate your password. Your role is managed by
            the school and stays read-only.
          </p>
        </div>
      </header>

      {error && <div className="acsec-alert is-error"><Icon name="alertCircle" size={15} /> {error}</div>}
      {notice && <div className="acsec-alert is-ok"><Icon name="checkCircle" size={15} /> {notice}</div>}

      <div className="acsec-grid">
        <form className="acsec-panel" onSubmit={changeUsername}>
          <div className="acsec-panel-head">
            <span>Username</span>
            <span className="acsec-badge">Used to sign in</span>
          </div>
          <label className="acsec-label" htmlFor="acsec-username">Username</label>
          <input
            id="acsec-username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            maxLength={40}
            required
          />
          <span className="acsec-help">3–40 letters, numbers, dots, underscores or hyphens.</span>
          <label className="acsec-label" htmlFor="acsec-username-password">Current password</label>
          <input
            id="acsec-username-password"
            type="password"
            value={usernamePassword}
            onChange={(e) => setUsernamePassword(e.target.value)}
            autoComplete="current-password"
            required
          />
          <button className="btn btn-primary btn-sm acsec-submit" disabled={busy === 'username'}>
            {busy === 'username' ? 'Saving username…' : 'Update username'}
          </button>
        </form>

        <form className="acsec-panel" onSubmit={changePassword}>
          <div className="acsec-panel-head">
            <span>Password</span>
            <span className="acsec-badge">At least {passwordMin} characters</span>
          </div>
          <label className="acsec-label" htmlFor="acsec-current">Current password</label>
          <input
            id="acsec-current"
            type="password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            autoComplete="current-password"
            required
          />
          <div className="acsec-split">
            <div>
              <label className="acsec-label" htmlFor="acsec-new">New password</label>
              <input
                id="acsec-new"
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                autoComplete="new-password"
                minLength={passwordMin}
                required
              />
            </div>
            <div>
              <label className="acsec-label" htmlFor="acsec-confirm">Confirm new password</label>
              <input
                id="acsec-confirm"
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                autoComplete="new-password"
                minLength={passwordMin}
                required
              />
            </div>
          </div>
          <span className="acsec-help">Use a password you do not use anywhere else.</span>
          <button className="btn btn-primary btn-sm acsec-submit" disabled={busy === 'password'}>
            {busy === 'password' ? 'Changing password…' : 'Change password'}
          </button>
        </form>
      </div>

      <footer className="acsec-foot">
        <span className="acsec-note"><Icon name="shield" size={14} /> Admins never see your password.</span>
        <Link to="/security" className="acsec-link">Recovery questions &amp; account overview →</Link>
      </footer>
    </section>
  );
}
