import { useEffect, useState } from 'react';
import api from '../../api';
import Icon from '../../components/Icon';
import { useRoleFlags } from '../../utils/portal';
import '../../components/portal.css';
import '../pages.css';
import '../../components/premium.css';

const MODES = [
  { value: 'free', label: 'Free — registration never asks for payment' },
  { value: 'optional', label: 'Optional — applicants may pay, approval does not wait for it' },
  { value: 'required', label: 'Required — a verified receipt is needed before approval' }
];

const MODE_HINT = {
  free: 'No fee is shown to applicants and approval never waits on payment.',
  optional: 'Applicants can pay, but the queue can approve without a verified receipt.',
  required: 'Approval stays locked until a staff member verifies the receipt.'
};

const MODE_LABEL = { free: 'Free', optional: 'Optional', required: 'Required' };

function Stat({ icon, tone, label, value, hint }) {
  return (
    <article className={`pm-stat pm-tone-${tone}`}>
      <span className="pm-stat-icon" aria-hidden="true"><Icon name={icon} size={18} /></span>
      <div className="pm-stat-body">
        <span className="pm-stat-value">{value}</span>
        <span className="pm-stat-label">{label}</span>
        {hint && <span className="pm-stat-hint">{hint}</span>}
      </div>
    </article>
  );
}

export default function RegistrarPaymentSettings() {
  // The registrar sets the admission fee rules. The director can review them but
  // cannot change them.
  const { canEditAdmissions } = useRoleFlags();
  const [settings, setSettings] = useState({
    mode: 'optional', amount: 0, currency: 'ETB', accountPrefix: '', accountNumber: ''
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    api.get('/registrar/payment-settings')
      .then((res) => {
        const s = res.data.settings || {};
        setSettings({
          mode: s.mode || 'optional',
          amount: s.amount || 0,
          currency: s.currency || 'ETB',
          accountPrefix: s.accountPrefix || '',
          accountNumber: s.accountNumber || ''
        });
      })
      .catch((e) => setMsg(e.response?.data?.error || 'Failed to load payment settings.'))
      .finally(() => setLoading(false));
  }, []);

  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    setMsg('');
    try {
      const res = await api.put('/registrar/payment-settings', {
        mode: settings.mode,
        amount: Number(settings.amount) || 0,
        currency: settings.currency || 'ETB',
        accountPrefix: settings.accountPrefix || '',
        accountNumber: settings.accountNumber || ''
      });
      const s = res.data.settings || {};
      setSettings((prev) => ({ ...prev, mode: s.mode || prev.mode, amount: s.amount || 0 }));
      setMsg('Payment settings saved.');
    } catch (err) {
      setMsg(err.response?.data?.error || 'Failed to save payment settings.');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="pm-page page" aria-busy="true" aria-label="Loading payment settings">
        <div className="pm-skeleton" style={{ height: 160 }} />
        <div className="pm-stat-grid">
          {[0, 1, 2, 3].map((key) => <div className="pm-skeleton" style={{ height: 84 }} key={key} />)}
        </div>
        <div className="pm-grid ratio-1-2">
          <div className="pm-skeleton" style={{ height: 280 }} />
          <div className="pm-skeleton" style={{ height: 280 }} />
        </div>
      </div>
    );
  }

  const modeLabel = MODE_LABEL[settings.mode] || settings.mode;
  const amountLabel = settings.mode === 'free'
    ? 'No fee'
    : `${settings.amount || 0} ${settings.currency || 'ETB'}`;
  const accountReady = Boolean(settings.accountNumber || settings.accountPrefix);

  return (
    <div className="pm-page page fade-in">
      <header className="pm-hero">
        <div className="pm-hero-copy">
          <span className="pm-kicker"><span className="pm-kicker-dot" aria-hidden="true" /> Registrar workspace</span>
          <h1 className="pm-title">Payment settings</h1>
          <p className="pm-subtitle">
            These rules decide whether an applicant must settle a fee before the office can approve
            them, and what bank details families see when they do.
          </p>
          <div className="pm-chips">
            <span className="pm-chip"><Icon name="creditCard" size={13} /> {modeLabel} mode</span>
            <span className="pm-chip"><Icon name="wallet" size={13} /> {amountLabel}</span>
            <span className={`pm-chip ${settings.mode === 'required' ? 'is-warning' : 'is-ok'}`}>
              <Icon name={settings.mode === 'required' ? 'lock' : 'checkCircle'} size={13} />
              {settings.mode === 'required' ? 'Receipt verified before approval' : 'Approval not blocked by payment'}
            </span>
            {!canEditAdmissions && <span className="pm-chip is-warning"><Icon name="lock" size={13} /> Read only</span>}
          </div>
        </div>
      </header>

      <section className="pm-stat-grid" aria-label="Payment settings summary">
        <Stat icon="creditCard" tone="violet" label="Mode" value={modeLabel} hint="Applied to every new application" />
        <Stat icon="wallet" tone="green" label="Fee" value={settings.mode === 'free' ? '—' : (settings.amount || 0)} hint={settings.currency || 'ETB'} />
        <Stat
          icon={settings.mode === 'required' ? 'lock' : 'checkCircle'}
          tone={settings.mode === 'required' ? 'amber' : 'green'}
          label="Verification"
          value={settings.mode === 'required' ? 'Required' : 'Optional'}
          hint="Receipt before approval"
        />
        <Stat icon="building" tone="blue" label="Account" value={accountReady ? 'Set' : 'Missing'} hint={settings.accountNumber || 'No account number'} />
      </section>

      {msg && (
        <div className={`pm-alert ${msg.includes('Failed') ? '' : 'is-success'}`} role="status">
          <Icon name={msg.includes('Failed') ? 'alert' : 'checkCircle'} size={17} />
          <span>{msg}</span>
        </div>
      )}

      <div className="pm-grid ratio-1-2">
        <section className="pm-panel" aria-label="How payment rules work">
          <div className="pm-panel-head">
            <div>
              <span className="pm-panel-kicker">Policy</span>
              <h2 className="pm-panel-title">How this works</h2>
              <p className="pm-panel-sub">What the current rules mean for the admissions queue.</p>
            </div>
          </div>
          <div className="pm-facts">
            <div className="pm-fact"><span>Mode</span><strong>{modeLabel}</strong></div>
            <div className="pm-fact"><span>Fee</span><strong>{amountLabel}</strong></div>
            <div className="pm-fact"><span>Currency</span><strong>{settings.currency || 'ETB'}</strong></div>
            <div className="pm-fact"><span>Account</span><strong>{settings.accountNumber || 'Not set'}</strong></div>
          </div>
          <div className={`pm-alert ${settings.mode === 'required' ? 'is-warning' : 'is-info'}`} style={{ marginTop: 12 }}>
            <Icon name={settings.mode === 'required' ? 'lock' : 'checkCircle'} size={16} />
            <span>{MODE_HINT[settings.mode] || MODE_HINT.optional}</span>
          </div>
          <p className="pm-muted" style={{ marginTop: 12 }}>
            Applicants see these details on the registration form. Changing the mode does not
            rewrite receipts already verified against past applications.
          </p>
        </section>

        <section className="pm-panel" aria-label="Payment settings form">
          <div className="pm-panel-head">
            <div>
              <span className="pm-panel-kicker">{canEditAdmissions ? 'Editable' : 'Read only'}</span>
              <h2 className="pm-panel-title">Admission fee rules</h2>
              <p className="pm-panel-sub">
                {canEditAdmissions
                  ? 'Changes apply to applications submitted after you save.'
                  : 'Only the registrar can change these rules.'}
              </p>
            </div>
            {!canEditAdmissions && <span className="pm-badge blue"><Icon name="lock" size={11} /> Director view</span>}
          </div>

          <form onSubmit={save} className="pm-form-card">
            <div className="pm-field">
              <label htmlFor="payment-mode">Payment mode</label>
              <select id="payment-mode" disabled={!canEditAdmissions} value={settings.mode} onChange={(e) => setSettings({ ...settings, mode: e.target.value })}>
                {MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
            </div>
            <div className="pm-form-grid">
              <div className="pm-field">
                <label htmlFor="payment-amount">Amount</label>
                <input id="payment-amount" disabled={!canEditAdmissions || settings.mode === 'free'} type="number" min="0" value={settings.amount} onChange={(e) => setSettings({ ...settings, amount: e.target.value })} />
              </div>
              <div className="pm-field">
                <label htmlFor="payment-currency">Currency</label>
                <input id="payment-currency" disabled={!canEditAdmissions} value={settings.currency} onChange={(e) => setSettings({ ...settings, currency: e.target.value })} />
              </div>
            </div>
            <div className="pm-field">
              <label htmlFor="payment-account-prefix">Account prefix</label>
              <input
                id="payment-account-prefix"
                disabled={!canEditAdmissions}
                value={settings.accountPrefix}
                onChange={(e) => setSettings({ ...settings, accountPrefix: e.target.value })}
                placeholder="e.g. SHS"
              />
            </div>
            <div className="pm-field">
              <label htmlFor="payment-account-number">Account number (shown to applicants)</label>
              <input
                id="payment-account-number"
                disabled={!canEditAdmissions}
                value={settings.accountNumber}
                onChange={(e) => setSettings({ ...settings, accountNumber: e.target.value })}
                placeholder="e.g. 1000 2345 6789"
              />
            </div>
            {canEditAdmissions && (
              <div className="pm-form-actions">
                <button className="btn btn-primary" disabled={saving}>{saving ? 'Saving...' : 'Save settings'}</button>
              </div>
            )}
          </form>
        </section>
      </div>
    </div>
  );
}
