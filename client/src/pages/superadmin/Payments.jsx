import { useState, useEffect, useCallback } from 'react';
import { useAuth } from '../../context/AuthContext';
import api from '../../api';
import SuperAdminLayout from '../../components/superadmin/SuperAdminLayout';
import '../pages.css';

const STATUS_TAG = {
  active: 'tag-green',
  approaching_due: 'tag-amber',
  overdue: 'tag-red',
  suspended: 'tag-red',
  inactive: 'tag-amber'
};
const STATUS_LABEL = {
  active: 'Active',
  approaching_due: 'Due Soon',
  overdue: 'Overdue',
  suspended: 'Suspended',
  inactive: 'Inactive'
};

function fmt(n) { return n == null ? '—' : Number(n).toLocaleString(); }
function fmtMoney(n) { return n == null ? '—' : `${fmt(n)} ETB`; }
function fmtDate(d) { return d ? new Date(d).toLocaleDateString() : '—'; }

export default function SuperAdminPayments() {
  const [tab, setTab] = useState('overview');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [analytics, setAnalytics] = useState(null);
  const [providers, setProviders] = useState(null);
  const [subscriptions, setSubscriptions] = useState([]);
  const [payments, setPayments] = useState([]);
  const [plans, setPlans] = useState([]);
  const [, setSchools] = useState([]);
  const [overview, setOverview] = useState(null);

  // Each panel loads independently. This used to be a single Promise.all, so
  // one failing endpoint left all seven slices null — and since the body
  // returns `null` when analytics is missing, the tab bar rendered over an
  // empty area. That was the reported "black screen".
  const loadAll = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    const results = await Promise.allSettled([
      api.get('/superadmin/analytics'),
      api.get('/superadmin/subscriptions'),
      api.get('/superadmin/payments'),
      api.get('/superadmin/payment-plans'),
      api.get('/superadmin/schools'),
      api.get('/superadmin/overview'),
      api.get('/superadmin/providers')
    ]);
    const [a, s, p, pl, sc, ov, pr] = results;
    const failed = [];
    const take = (r, label, apply) => {
      if (r.status === 'fulfilled') { apply(r.value); return; }
      failed.push(label);
    };
    take(a, 'revenue analytics', d => setAnalytics(d.data));
    take(s, 'subscriptions', d => setSubscriptions(d.data.subscriptions || []));
    take(p, 'payments', d => setPayments(d.data.payments || []));
    take(pl, 'payment plans', d => setPlans(d.data.plans || []));
    take(sc, 'schools', d => setSchools(d.data.schools || []));
    take(ov, 'health monitor', d => setOverview(d.data));
    take(pr, 'provider status', d => setProviders(d.data));
    if (failed.length) {
      setLoadError(`Could not load: ${failed.join(', ')}. The rest of the page is still usable.`);
    }
    setLoading(false);
  }, []);
  useEffect(() => { loadAll(); }, [loadAll]);

  return (
    <SuperAdminLayout>
      <div className="sa-head">
        <div>
          <h1>Payments &amp; Subscriptions</h1>
          <p>Plans, school subscriptions, receipt verification, and the billing health monitor.</p>
        </div>
      </div>

      <div>
        <div className="flex gap-2 mb-4" style={{ flexWrap: 'wrap' }}>
          {[['overview', 'Overview'], ['subscriptions', 'Subscriptions'], ['receipts', 'Receipt Verification'], ['plans', 'Plans & Health']].map(([k, l]) => (
            <button key={k} className={`btn btn-sm ${tab === k ? 'btn-primary' : 'btn-outline'}`} onClick={() => setTab(k)}>{l}</button>
          ))}
        </div>

        {loadError && (
          <div className="glass panel mb-3" style={{ borderColor: 'var(--danger)', padding: 12 }}>
            <div style={{ color: 'var(--danger)', fontSize: 13, fontWeight: 600 }}>Some data could not be loaded</div>
            <div className="text-muted" style={{ fontSize: 13, marginTop: 4 }}>{loadError}</div>
            <button className="btn btn-outline btn-sm" style={{ marginTop: 8 }} onClick={loadAll}>Try again</button>
          </div>
        )}

        {loading ? <div className="spinner" /> : (
          <>
            {tab === 'overview' && <Overview a={analytics} providers={providers} onRefresh={loadAll} />}
            {tab === 'subscriptions' && <Subscriptions rows={subscriptions} plans={plans} onRefresh={loadAll} />}
            {tab === 'receipts' && <Receipts payments={payments} plans={plans} onRefresh={loadAll} />}
            {tab === 'plans' && <PlansAndHealth plans={plans} overview={overview} subscriptions={subscriptions} onRefresh={loadAll} />}
          </>
        )}
        </div>
    </SuperAdminLayout>
  );
}

/* --------------------- Overview / Revenue Analytics --------------------- */
function Overview({ a, providers, onRefresh }) {
  // Report what is missing instead of rendering nothing, so a failed load is
  // visible rather than looking like a blank page.
  if (!a) {
    return (
      <div className="glass panel">
        <div className="empty">
          Revenue analytics are unavailable right now.
          <div style={{ marginTop: 10 }}><button className="btn btn-outline btn-sm" onClick={onRefresh}>Retry</button></div>
        </div>
      </div>
    );
  }
  const o = a.overview || {};
  const monthly = a.monthly || [];
  const byMethod = a.byMethod || {};
  const max = Math.max(1, ...monthly.map(m => m.total));
  const cards = [
    { l: 'Total Schools', v: o.totalSchools },
    { l: 'Subscribed (MRR)', v: fmtMoney(o.mrr) },
    { l: 'Collected (all time)', v: fmtMoney(o.totalCollected) },
    { l: 'Overdue', v: o.overdue },
    { l: 'Suspended', v: o.suspended },
    { l: 'Pending Receipts', v: o.pendingPayments }
  ];
  return (
    <div>
      <div className="flex justify-between items-center mb-3">
        <h2 style={{ fontSize: 18, fontWeight: 600 }}>Revenue Overview</h2>
        <button className="btn btn-outline btn-sm" onClick={onRefresh}>Refresh</button>
      </div>
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px,1fr))', gap: 14 }}>
        {cards.map(c => (
          <div className="glass panel" key={c.l}>
            <div className="text-muted" style={{ fontSize: 12 }}>{c.l}</div>
            <div style={{ fontSize: 22, fontWeight: 700, fontFamily: 'IBM Plex Sans' }}>{c.v}</div>
          </div>
        ))}
      </div>

      <div className="glass panel mt-4">
        <div className="panel-title">Monthly Collections (last 6 months)</div>
        <div className="flex" style={{ alignItems: 'flex-end', gap: 12, height: 180, paddingTop: 20 }}>
          {monthly.length === 0 ? <div className="empty">No collections recorded yet.</div> : monthly.map(m => (
            <div key={m.label} style={{ flex: 1, textAlign: 'center' }}>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{fmt(m.total)}</div>
              <div style={{ height: Math.max(3, (m.total / max) * 130), background: 'var(--primary)', borderRadius: '6px 6px 0 0', marginTop: 4 }} />
              <div style={{ fontSize: 12, marginTop: 4 }}>{m.label}</div>
            </div>
          ))}
        </div>
      </div>

      <div className="glass panel mt-4">
        <div className="panel-title">Collected by Method</div>
        {Object.keys(byMethod).length === 0 ? <div className="empty">No verified payments yet.</div> : (
          <div className="flex gap-4" style={{ flexWrap: 'wrap' }}>
            {Object.entries(byMethod).map(([k, v]) => (
              <div key={k} className="glass" style={{ padding: '10px 14px', borderRadius: 10 }}>
                <div className="text-muted" style={{ fontSize: 12 }}>{k}</div>
                <div style={{ fontWeight: 700 }}>{fmtMoney(v)}</div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="glass panel mt-4">
        <div className="panel-title">Live Director Checkout Status</div>
        {providers ? (
          <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(280px,1fr))', gap: 14 }}>
            {[['TeleBirr', providers.teleBirr], ['CBE Birr', providers.cbeBirr]].map(([name, p]) => (
              <div key={name} className="glass" style={{ padding: 14, borderRadius: 12 }}>
                <div className="flex justify-between items-center">
                  <b>{name}</b>
                  {p.configured
                    ? <span className="tag tag-green">Live</span>
                    : <span className="tag tag-amber">Not configured</span>}
                </div>
                {p.configured && p.callback ? (
                  <div className="text-muted" style={{ fontSize: 12, marginTop: 6 }}>Callback: {p.callback}</div>
                ) : (
                  <div className="text-muted" style={{ fontSize: 12, marginTop: 6 }}>
                    Add credentials + callback URL in server .env to arm live checkout (see .env.example).
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : <div className="spinner" />}
      </div>
    </div>
  );
}

/* --------------------- Subscriptions --------------------- */
function Subscriptions({ rows, plans, onRefresh }) {
  const [config, setConfig] = useState(null);
  const save = async () => {
    try {
      await api.post(`/superadmin/subscriptions/${config.schoolId}`, { planId: config.planId, dueDate: config.dueDate || undefined, monthlyFee: Number(config.monthlyFee) || undefined });
      setConfig(null); onRefresh();
    } catch (e) { alert(e.response?.data?.error || 'Failed.'); }
  };
  const suspend = async (r, reason) => {
    if (!confirm(`Suspend ${r.schoolName}? This blocks all students, teachers and admins.`)) return;
    try { await api.post(`/superadmin/schools/${r.schoolId}/suspend`, { reason }); onRefresh(); } catch  { alert('Failed.'); }
  };
  const reactivate = async (r) => {
    if (!confirm(`Reactivate ${r.schoolName}?`)) return;
    try { await api.post(`/superadmin/schools/${r.schoolId}/reactivate`); onRefresh(); } catch  { alert('Failed.'); }
  };

  return (
    <div className="glass panel">
      <div className="flex justify-between items-center mb-2">
        <div className="panel-title">School Subscriptions ({rows.length})</div>
        <button className="btn btn-outline btn-sm" onClick={onRefresh}>Refresh</button>
      </div>
      <div className="table-wrap">
        <table className="data-table">
          <thead><tr>
            <th>School</th><th>Plan</th><th>Fee</th><th>Due Date</th><th>Status</th><th>Grace</th><th>Actions</th>
          </tr></thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.schoolId}>
                <td style={{ fontWeight: 600 }}>{r.schoolName}{r.suspended ? <span className="tag tag-red" style={{ marginLeft: 6 }}>LIVE SUSPENDED</span> : null}</td>
                <td>{r.planName}</td>
                <td>{fmtMoney(r.monthlyFee)}</td>
                <td>{fmtDate(r.dueDate)}</td>
                <td><span className={`tag ${STATUS_TAG[r.status]}`}>{STATUS_LABEL[r.status] || r.status}</span></td>
                <td className="text-muted">{r.dueDays === null ? '—' : r.dueDays >= 0 ? `${r.dueDays}d left` : `${-r.dueDays}d overdue`}</td>
                <td>
                  <div className="flex gap-2" style={{ flexWrap: 'wrap' }}>
                    <button className="btn btn-outline btn-sm" onClick={() => setConfig({ schoolId: r.schoolId, schoolName: r.schoolName, planId: r.planId || '', dueDate: r.dueDate ? new Date(r.dueDate).toISOString().slice(0, 10) : '', monthlyFee: r.monthlyFee || '' })}>Configure</button>
                    {r.suspended || r.status === 'suspended'
                      ? <button className="btn btn-success btn-sm" onClick={() => reactivate(r)}>Reactivate</button>
                      : <button className="btn btn-danger btn-sm" onClick={() => suspend(r, `Suspended manually by ${'owner'}`)}>Suspend</button>}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {config && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 50 }}>
          <div className="glass panel" style={{ width: 420, maxWidth: '90vw' }}>
            <div className="panel-title">Configure — {config.schoolName}</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <label className="lb">Plan</label>
                <select value={config.planId} onChange={e => setConfig({ ...config, planId: e.target.value })}>
                  <option value="">Custom / No plan</option>
                  {plans.map(p => <option key={p._id} value={p._id}>{p.name} — {fmt(p.monthlyFee)} ETB/mo</option>)}
                </select>
              </div>
              <div><label className="lb">Monthly fee (ETB)</label><input value={config.monthlyFee} onChange={e => setConfig({ ...config, monthlyFee: e.target.value })} /></div>
              <div><label className="lb">Next due date</label><input type="date" value={config.dueDate} onChange={e => setConfig({ ...config, dueDate: e.target.value })} /></div>
              <div className="flex gap-2 justify-end">
                <button className="btn btn-outline btn-sm" onClick={() => setConfig(null)}>Cancel</button>
                <button className="btn btn-primary btn-sm" onClick={save}>Save</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* --------------------- Receipt Verification --------------------- */
function Receipts({ payments, onRefresh }) {
  const [file, setFile] = useState(null);
  const [rawText, setRawText] = useState('');
  const [schoolId, setSchoolId] = useState('');
  const [, setWizard] = useState(null);
  useAuth();

  const [draft, setDraft] = useState(null);
  const [schools, setSchools] = useState([]);
  useEffect(() => { api.get('/superadmin/schools').then(res => setSchools(res.data.schools || [])).catch(() => {}); }, []);

  const upload = async () => {
    try {
      const fd = new FormData();
      if (file) fd.append('file', file);
      fd.append('rawText', rawText);
      if (schoolId) fd.append('schoolId', schoolId);
      const res = await api.post('/superadmin/payments/extract', fd);
      const d = res.data;
      if (d.extracted) {
        setWizard('edit');
        setDraft({ _id: d.payment._id, amount: d.extracted.amount || '', reference: d.extracted.reference, senderName: d.extracted.senderName, senderPhone: d.extracted.senderPhone, method: d.extracted.provider, receivedAt: d.extracted.date ? new Date(d.extracted.date).toISOString().slice(0, 10) : '', schoolId });
        alert('Receipt parsed. Review the extracted information before verifying.');
        onRefresh();
      } else {
        alert(d.message || 'Receipt saved; paste the receipt text to auto-fill.');
      }
    } catch (e) {
      alert(e.response?.data?.error || 'Upload failed.');
    }
  };

  const saveDraft = async () => {
    try {
      await api.put(`/superadmin/payments/${draft._id}`, draft);
      setWizard(null); setDraft(null); onRefresh();
    } catch  { alert('Save failed.'); }
  };
  const verify = async (id) => {
    if (!confirm('Verify this payment? This activates/extends the school subscription and lifts any suspension.')) return;
    try { await api.post(`/superadmin/payments/${id}/verify`); onRefresh(); } catch (e) { alert(e.response?.data?.error || 'Verify failed.'); }
  };
  const reject = async (id) => {
    try { await api.post(`/superadmin/payments/${id}/reject`); onRefresh(); } catch  { alert('Reject failed.'); }
  };

  const pending = payments.filter(p => p.status === 'pending');

  return (
    <div>
      <div className="glass panel mb-4">
        <div className="panel-title">Receive &amp; Verify a Payment</div>
        <p className="text-muted" style={{ fontSize: 13 }}>
          Upload a photo or PDF of the bank / mobile-money payment confirmation (TeleBirr, CBE Birr, etc.).
          Paste its text (or OCR output) and we’ll extract the amount, date, reference, sender and provider.
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <label className="lb">School</label>
            <select value={schoolId} onChange={e => setSchoolId(e.target.value)}>
              <option value="">Select school (if known)</option>
              {schools.map(s => <option key={s._id} value={s._id}>{s.name}</option>)}
            </select>
          </div>
          <div><label className="lb">Receipt file (photo / PDF)</label><input type="file" accept="image/*,.pdf" onChange={e => setFile(e.target.files[0])} /></div>
          <div>
            <label className="lb">Receipt text (paste from PDF / OCR)</label>
            <textarea rows={5} placeholder="Paste the payment confirmation text here... e.g. TeleBirr: Payment of 1,200.00 ETB received on 03/09/2026 Ref: 8837461234" value={rawText} onChange={e => setRawText(e.target.value)} />
          </div>
          <div><button className="btn btn-primary" onClick={upload}>Parse &amp; Save Payment</button></div>
        </div>

        {draft && (
          <div className="mt-3" style={{ borderTop: '1px solid var(--border)', paddingTop: 16 }}>
            <div className="panel-title">Extracted Information — verify / correct</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 12 }}>
              {(['amount', 'reference', 'senderName', 'senderPhone', 'method', 'receivedAt']).map(k => (
                <div key={k}>
                  <label className="lb">{k}</label>
                  <input value={draft[k] || ''} onChange={e => setDraft({ ...draft, [k]: e.target.value })} />
                </div>
              ))}
            </div>
            <div className="flex gap-2 mt-3">
              <button className="btn btn-outline btn-sm" onClick={() => { setWizard(null); setDraft(null); }}>Cancel</button>
              <button className="btn btn-success btn-sm" onClick={saveDraft}>Save &amp; Add to Pending</button>
            </div>
          </div>
        )}
      </div>

      <div className="glass panel">
        <div className="panel-title">Payments ({payments.length}) — {pending.length} pending</div>
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr>
              <th>Date</th><th>School</th><th>Method</th><th>Amount</th><th>Reference</th><th>Sender</th><th>Status</th><th>Actions</th>
            </tr></thead>
            <tbody>
              {payments.length === 0 ? <tr><td colSpan={8} className="empty">No payments recorded.</td></tr> :
                payments.map(p => (
                  <tr key={p._id}>
                    <td>{fmtDate(p.receivedAt || p.createdAt)}</td>
                    <td>{p.schoolName || (p.schoolId ? 'School #' + p.schoolId : '—')}</td>
                    <td>{p.method || '—'}</td>
                    <td style={{ fontWeight: 600 }}>{fmtMoney(p.amount)}</td>
                    <td>{p.reference || '—'}</td>
                    <td>{p.senderName || ''}{p.senderPhone ? ` (${p.senderPhone})` : ''}</td>
                    <td><span className={`tag ${STATUS_TAG[p.status === 'verified' ? 'active' : p.status === 'pending' ? 'approaching_due' : 'overdue']}`}>{p.status}</span></td>
                    <td>
                      {p.status === 'pending' ? (
                        <div className="flex gap-2">
                          <button className="btn btn-success btn-sm" onClick={() => verify(p._id)}>Verify</button>
                          <button className="btn btn-danger btn-sm" onClick={() => reject(p._id)}>Reject</button>
                        </div>
                      ) : <span className="text-muted" style={{ fontSize: 12 }}>{p.verifiedBy ? `by ${p.verifiedBy}` : ''}</span>}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

/* --------------------- Plans & Health --------------------- */
function PlansAndHealth({ plans, overview, subscriptions: _subscriptions, onRefresh }) {
  const [form, setForm] = useState({ name: '', monthlyFee: '', graceDays: 3, features: '' });
  const add = async () => {
    try {
      await api.post('/superadmin/payment-plans', {
        name: form.name, monthlyFee: Number(form.monthlyFee), graceDays: Number(form.graceDays),
        features: form.features.split(',').map(s => s.trim()).filter(Boolean)
      });
      setForm({ name: '', monthlyFee: '', graceDays: 3, features: '' });
      onRefresh();
    } catch  { alert('Failed.'); }
  };
  const del = async (id) => {
    if (!confirm('Delete this plan?')) return;
    try { await api.delete(`/superadmin/payment-plans/${id}`); onRefresh(); } catch  { alert('Failed.'); }
  };
  const bulk = async () => {
    if (!confirm('Run billing pass now (send reminders + apply suspensions for overdue accounts)?')) return;
    try { await api.post('/superadmin/payments/run-billing'); onRefresh(); } catch  { alert('Failed.'); }
  };

  return (
    <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(340px,1fr))', gap: 20 }}>
      <div className="glass panel">
        <div className="panel-title">Payment Plans</div>
        {plans.map(p => (
          <div key={p._id} className="flex justify-between items-center" style={{ borderBottom: '1px solid var(--border)', padding: '8px 0' }}>
            <div>
              <div style={{ fontWeight: 600 }}>{p.name}</div>
              <div className="text-muted" style={{ fontSize: 12 }}>{fmt(p.monthlyFee)} ETB/mo · {p.graceDays}d grace · {p.features.length} features</div>
            </div>
            <button className="btn btn-danger btn-sm" onClick={() => del(p._id)}>Delete</button>
          </div>
        ))}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 12 }}>
          <input placeholder="Plan name" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />
          <div className="flex gap-2">
            <input type="number" placeholder="Fee (ETB)" value={form.monthlyFee} onChange={e => setForm({ ...form, monthlyFee: e.target.value })} />
            <input type="number" placeholder="Grace days" value={form.graceDays} onChange={e => setForm({ ...form, graceDays: e.target.value })} />
          </div>
          <input placeholder="Features (comma separated)" value={form.features} onChange={e => setForm({ ...form, features: e.target.value })} />
          <button className="btn btn-primary" onClick={add}>Add Plan</button>
          <button className="btn btn-outline" onClick={bulk}>▶ Run Billing Pass Now</button>
        </div>
      </div>

      <div className="glass panel">
        <div className="panel-title">Payment Health Monitor</div>
        {overview ? (
          <>
            <div className="mb-2"><b>Due today:</b> {overview.dueToday.length ? overview.dueToday.join(', ') : 'none'}</div>
            <div className="mb-2"><b>Due tomorrow:</b> {overview.dueTomorrow.length ? overview.dueTomorrow.join(', ') : 'none'}</div>
            <div className="mb-2"><b>Due within 7 days:</b> {overview.dueIn7.length ? overview.dueIn7.join(', ') : 'none'}</div>
            <div className="mb-2"><b>Overdue:</b> {overview.overdue.length ? overview.overdue.join(', ') : 'none'}</div>
            <div><b>Pending receipts:</b> {overview.pendingPayments}</div>
          </>
        ) : <div className="spinner" />}
      </div>
    </div>
  );
}
