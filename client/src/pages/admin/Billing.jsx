import { useState, useEffect } from 'react';
import { useAuth } from '../../context/AuthContext';
import api from '../../api';
import '../pages.css';

const STATUS_TAG = { active: 'tag-green', approaching_due: 'tag-amber', overdue: 'tag-red', suspended: 'tag-red', inactive: 'tag-amber' };
const STATUS_LABEL = { active: 'Active', approaching_due: 'Due Soon', overdue: 'Overdue', suspended: 'Suspended', inactive: 'Inactive' };

function fmtMoney(n) { return n == null ? '—' : `${Number(n).toLocaleString()} ETB`; }
function fmtDate(d) { return d ? new Date(d).toLocaleDateString() : '—'; }

export default function AdminBilling() {
  useAuth();
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState(null);
  const [providers, setProviders] = useState(null);
  const [payments, setPayments] = useState([]);

  const [busy, setBusy] = useState(null);
  const [msg, setMsg] = useState('');

  const [refForm, setRefForm] = useState({ method: 'TeleBirr', reference: '', receivedAt: '' });
  const [teleBirrForm, setTeleBirrForm] = useState({ phone: '', password: '' });
  const [cbeForm, setCbeForm] = useState({ account: '', password: '' });

  const load = () => {
    setLoading(true);
    Promise.all([
      api.get('/admin/billing/status'),
      api.get('/admin/billing/payments')
    ]).then(([s, p]) => {
      setStatus(s.data.status);
      setProviders(s.data.providers);
      setPayments(p.data.payments || []);
    }).catch(e => console.error(e))
      .finally(() => setLoading(false));
  };
  useEffect(load, []);

  const payNow = async (provider, credentials = {}) => {
    setBusy(provider); setMsg('');
    try {
      const res = await api.post('/admin/billing/checkout', { provider, ...credentials });
      const d = res.data;
      if (d.configured) {
        if (d.paymentUrl) {
          window.open(d.paymentUrl, '_blank', 'noopener,noreferrer');
          setMsg('Payment opened in a new tab. After paying, your subscription is verified automatically. You can also enter your transaction reference below.');
        } else {
          setMsg('Payment initiated. Complete it in TeleBirr, then it verifies automatically.');
        }
      } else {
        setMsg(d.message || 'Checkout is not available yet. Enter your official transaction reference below to be verified.');
      }
      load();
    } catch (e) {
      setMsg(e.response?.data?.error || 'Checkout failed.');
    } finally { setBusy(null); }
  };

  const submitRef = async (e) => {
    e.preventDefault(); setBusy('ref'); setMsg('');
    try {
      await api.post('/admin/billing/reference', refForm);
      setMsg('Reference submitted. It will be verified by the platform. Your subscription resumes once confirmed.');
      setRefForm({ method: refForm.method, reference: '', receivedAt: '' });
      load();
    } catch (err) {
      setMsg(err.response?.data?.error || 'Failed to submit reference.');
    } finally { setBusy(null); }
  };

  if (loading) return <div className="spinner" />;

  const s = status;
  const teleBirrReady = providers?.teleBirr?.configured;
  const cbeReady = providers?.cbeBirr?.configured;

  return (
    <div style={{ padding: 24, maxWidth: 1000 }}>
      <h1 style={{ fontSize: 22, fontWeight: 700, marginBottom: 4, fontFamily: 'IBM Plex Sans' }}>Billing &amp; Subscription</h1>
      <p className="text-muted" style={{ fontSize: 14, marginBottom: 20 }}>Manage your school's monthly subscription.</p>

      {s?.suspended && (
        <div className="glass panel mb-4" style={{ borderColor: 'var(--danger)' }}>
          <div className="panel-title" style={{ color: 'var(--danger)' }}>⚠ School Suspended</div>
          <p style={{ margin: 0 }}>{s.suspensionReason || 'Your subscription is overdue. Pay now to restore access for all students, teachers, and admins.'}</p>
        </div>
      )}

      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(240px,1fr))', gap: 16, marginBottom: 24 }}>
        <div className="glass panel">
          <div className="text-muted" style={{ fontSize: 13 }}>Plan</div>
          <div style={{ fontSize: 20, fontWeight: 700 }}>{s?.planName || '—'}</div>
        </div>
        <div className="glass panel">
          <div className="text-muted" style={{ fontSize: 13 }}>Monthly Fee</div>
          <div style={{ fontSize: 20, fontWeight: 700 }}>{fmtMoney(s?.monthlyFee)}</div>
        </div>
        <div className="glass panel">
          <div className="text-muted" style={{ fontSize: 13 }}>Due Date</div>
          <div style={{ fontSize: 20, fontWeight: 700 }}>{fmtDate(s?.dueDate)}</div>
        </div>
        <div className="glass panel">
          <div className="text-muted" style={{ fontSize: 13 }}>Status</div>
          <div style={{ fontSize: 20, fontWeight: 700 }}><span className={`tag ${STATUS_TAG[s?.status]}`}>{STATUS_LABEL[s?.status] || s?.status}</span></div>
        </div>
      </div>

      <div className="glass panel mb-4">
        <div className="panel-title">Pay Now</div>
        <p className="text-muted" style={{ fontSize: 13, marginTop: 0 }}>
          Pay your {fmtMoney(s?.monthlyFee)} monthly subscription securely via an Ethiopian mobile-money provider. Please enter your payment credentials below.
        </p>

        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(240px,1fr))', gap: 16 }}>
          <div className="glass" style={{ padding: 16, borderRadius: 12 }}>
            <div style={{ fontWeight: 700, fontSize: 16 }}>TeleBirr</div>
            <div className="text-muted" style={{ fontSize: 12, margin: '6px 0 12px' }}>
              {s?.suspended ? 'Restore your school now.' : 'Renew / pay your monthly fee.'}
              {!teleBirrReady && <div style={{ color: 'var(--amber)' }}>Live checkout not configured — use reference method below.</div>}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 12 }}>
              <input type="text" placeholder="TeleBirr Phone Number" value={teleBirrForm.phone} onChange={e => setTeleBirrForm(f => ({ ...f, phone: e.target.value }))} />
              <input type="password" placeholder="TeleBirr PIN/Password" value={teleBirrForm.password} onChange={e => setTeleBirrForm(f => ({ ...f, password: e.target.value }))} />
            </div>
            <button className="btn btn-primary" style={{ marginTop: 14, width: '100%' }} disabled={busy || !teleBirrForm.phone.trim()} onClick={() => payNow('teleBirr', teleBirrForm)}>
              {busy === 'teleBirr' ? 'Initiating...' : (s?.suspended ? 'Pay to Restore (TeleBirr)' : 'Pay Now (TeleBirr)')}
            </button>
          </div>

          <div className="glass" style={{ padding: 16, borderRadius: 12 }}>
            <div style={{ fontWeight: 700, fontSize: 16 }}>CBE Birr</div>
            <div className="text-muted" style={{ fontSize: 12, margin: '6px 0 12px' }}>
              Pay via Commercial Bank of Ethiopia.
              {!cbeReady && <div style={{ color: 'var(--amber)' }}>Live checkout not configured — use reference method below.</div>}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 12 }}>
              <input type="text" placeholder="CBE Birr Account/Phone" value={cbeForm.account} onChange={e => setCbeForm(f => ({ ...f, account: e.target.value }))} />
              <input type="password" placeholder="CBE Birr PIN/Password" value={cbeForm.password} onChange={e => setCbeForm(f => ({ ...f, password: e.target.value }))} />
            </div>
            <button className="btn btn-outline" style={{ marginTop: 14, width: '100%' }} disabled={busy} onClick={() => payNow('cbeBirr', cbeForm)}>
              {busy === 'cbeBirr' ? 'Initiating...' : 'Pay Now (CBE Birr)'}
            </button>
          </div>
        </div>

        {msg && <div className="mt-3" style={{ fontSize: 13, color: 'var(--text-muted)' }}>{msg}</div>}
      </div>

      <div className="glass panel mb-4">
        <div className="panel-title">Already Paid? Submit Your Transaction Reference</div>
        <p className="text-muted" style={{ fontSize: 13, marginTop: 0 }}>
          If you paid through TeleBirr or your bank, enter the official transaction reference. The platform verifies it and your subscription resumes (also works while the live checkout is pending).
        </p>
        <form onSubmit={submitRef} style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div>
            <label className="lb">Method</label>
            <select value={refForm.method} onChange={e => setRefForm({ ...refForm, method: e.target.value })}>
              <option>TeleBirr</option>
              <option>CBE Birr</option>
              <option>Bank Transfer</option>
            </select>
          </div>
          <div style={{ minWidth: 220 }}>
            <label className="lb">Transaction Reference / Number</label>
            <input value={refForm.reference} onChange={e => setRefForm({ ...refForm, reference: e.target.value })} required placeholder="e.g. 8837461234" />
          </div>
          <div>
            <label className="lb">Payment Date</label>
            <input type="date" value={refForm.receivedAt} onChange={e => setRefForm({ ...refForm, receivedAt: e.target.value })} />
          </div>
          <button className="btn btn-success" disabled={busy || !teleBirrForm.phone.trim()}>{busy === 'ref' ? 'Submitting...' : 'Submit for Verification'}</button>
        </form>
      </div>

      <div className="glass panel">
        <div className="panel-title">Payment History ({payments.length})</div>
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th>Date</th><th>Method</th><th>Reference</th><th>Amount</th><th>Status</th></tr></thead>
            <tbody>
              {payments.length === 0 ? <tr><td colSpan={5} className="empty">No payments yet.</td></tr> :
                payments.map(p => (
                  <tr key={p._id}>
                    <td>{fmtDate(p.receivedAt || p.initiatedAt || p.createdAt)}</td>
                    <td>{p.method || '—'}</td>
                    <td>{p.reference || '—'}</td>
                    <td style={{ fontWeight: 600 }}>{fmtMoney(p.amount)}</td>
                    <td><span className={`tag ${p.status === 'verified' ? 'tag-green' : p.status === 'pending' ? 'tag-amber' : 'tag-red'}`}>{p.status}</span></td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
