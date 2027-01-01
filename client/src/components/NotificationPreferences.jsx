import { useEffect, useState } from 'react';
import api from '../api';
import Icon from './Icon';
import './profile/profilePremium.css';

const CATEGORY_LABELS = {
  resources: 'Learning resources',
  absence: 'Absence & lateness',
  reports: 'Report cards',
  general: 'General announcements'
};

const CATEGORY_ICONS = {
  resources: 'bookOpen',
  absence: 'calendarOff',
  reports: 'fileText',
  general: 'megaphone'
};

// Shared by every portal's profile page. Saves to /profile/notifications, which
// works from any signed-in session (the endpoint decodes whatever token is on
// the request).
export default function NotificationPreferences() {
  const [prefs, setPrefs] = useState(null);
  const [cats, setCats] = useState([]);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get('/profile/notifications')
      .then((res) => {
        setPrefs(res.data.preferences);
        setCats(res.data.categories || []);
      })
      .catch((e) => setErr(e.response?.data?.error || 'Could not load notification settings.'));
  }, []);

  const toggle = (key) => setPrefs((p) => ({ ...p, [key]: !p[key] }));
  const toggleCat = (key) => setPrefs((p) => ({
    ...p,
    categories: { ...p.categories, [key]: !p.categories[key] }
  }));

  const save = async () => {
    setErr(''); setMsg(''); setBusy(true);
    try {
      const res = await api.put('/profile/notifications', {
        emailEnabled: prefs.emailEnabled,
        inAppEnabled: prefs.inAppEnabled,
        categories: prefs.categories
      });
      setPrefs(res.data.preferences);
      setMsg('Notification settings saved.');
    } catch (e) {
      setErr(e.response?.data?.error || 'Could not save notification settings.');
    }
    setBusy(false);
  };

  if (!prefs) {
    return (
      <section className="pm-panel" id="notifications" aria-label="Notifications">
        <div className="pm-panel-head">
          <div>
            <span className="pm-panel-kicker">Reach &amp; alerts</span>
            <h2 className="pm-panel-title">Notifications</h2>
            <p className="pm-panel-sub">Loading your notification preferences…</p>
          </div>
        </div>
        {err
          ? <div className="pf-alert is-error"><Icon name="alertCircle" size={15} /> {err}</div>
          : <div className="pf-skel" style={{ height: 96 }} />}
      </section>
    );
  }

  return (
    <section className="pm-panel" id="notifications" aria-label="Notifications">
      <div className="pm-panel-head">
        <div>
          <span className="pm-panel-kicker">Reach &amp; alerts</span>
          <h2 className="pm-panel-title">Notifications</h2>
          <p className="pm-panel-sub">
            Choose how the school reaches you. Email is sent to {prefs.email || 'the address on your account'}.
          </p>
        </div>
        <span className="pf-soft-chip">
          <Icon name="mail" size={12} /> {prefs.email ? 'Email connected' : 'In-app only'}
        </span>
      </div>

      {err && <div className="pf-alert is-error"><Icon name="alertCircle" size={15} /> {err}</div>}
      {msg && <div className="pf-alert is-ok"><Icon name="checkCircle" size={15} /> {msg}</div>}

      <div className="pf-toggle-list" style={{ marginTop: 14 }}>
        <label className="pf-toggle-row">
          <span className="pf-toggle-icon"><Icon name="bell" size={15} /></span>
          <span className="pf-toggle-copy">
            <strong>In-app notifications</strong>
            <small>Show alerts in the notification bell inside the portal.</small>
          </span>
          <span className="pf-switch">
            <input type="checkbox" checked={!!prefs.inAppEnabled} onChange={() => toggle('inAppEnabled')} />
            <span aria-hidden="true" />
          </span>
        </label>
        <label className="pf-toggle-row">
          <span className="pf-toggle-icon is-green"><Icon name="mail" size={15} /></span>
          <span className="pf-toggle-copy">
            <strong>Email notifications</strong>
            <small>Send a copy of important updates to your email address.</small>
          </span>
          <span className="pf-switch">
            <input type="checkbox" checked={!!prefs.emailEnabled} onChange={() => toggle('emailEnabled')} />
            <span aria-hidden="true" />
          </span>
        </label>
      </div>

      <div className="pf-subhead" style={{ marginTop: 18 }}>Alert me about</div>
      <div className="pf-toggle-list" style={{ marginTop: 10 }}>
        {cats.map((key) => (
          <label className="pf-toggle-row is-compact" key={key}>
            <span className={`pf-toggle-icon ${key === 'absence' ? 'is-amber' : key === 'reports' ? 'is-violet' : ''}`}>
              <Icon name={CATEGORY_ICONS[key] || 'inbox'} size={14} />
            </span>
            <span className="pf-toggle-copy">
              <strong>{CATEGORY_LABELS[key] || key}</strong>
            </span>
            <span className="pf-switch">
              <input
                type="checkbox"
                checked={prefs.categories?.[key] !== false}
                onChange={() => toggleCat(key)}
              />
              <span aria-hidden="true" />
            </span>
          </label>
        ))}
      </div>

      <div className="pf-form-actions" style={{ marginTop: 16 }}>
        <span className="pf-help">You can change these settings at any time.</span>
        <button type="button" className="btn btn-primary btn-sm" onClick={save} disabled={busy}>
          <Icon name="check" size={14} /> {busy ? 'Saving…' : 'Save notification settings'}
        </button>
      </div>
    </section>
  );
}
