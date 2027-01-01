import { useState } from 'react';
import api from '../../api';
import Icon from '../../components/Icon';
import RowMenu from '../../components/ui/RowMenu';
import { PageHead, Alert, Modal, StatusTag, useResource, useFlash, Loading, Empty, fmtDateTime } from '../../components/superadmin/ownerKit';
import '../pages.css';
import './superadminPages.css';

const SEVERITIES = ['info', 'minor', 'major', 'critical'];
const COMPONENTS = ['database', 'ai', 'storage', 'email', 'scheduler', 'frontend', 'other'];

export default function Incidents() {
  const [filter, setFilter] = useState({ status: '', severity: '' });
  const { flash, node: flashNode } = useFlash();
  const { data, loading, error, reload } = useResource(
    () => api.get('/superadmin/incidents', { params: { status: filter.status || undefined, severity: filter.severity || undefined } }).then((r) => r.data),
    [filter]
  );
  const [form, setForm] = useState(null);

  const incidents = data?.incidents || [];

  const setStatus = async (incident, status) => {
    try {
      await api.patch(`/superadmin/incidents/${incident._id}`, { status });
      flash('success', `Incident marked ${status}.`);
      reload();
    } catch (err) {
      flash('error', err.response?.data?.error || 'Could not update that incident.');
    }
  };

  const remove = async (incident) => {
    try {
      await api.delete(`/superadmin/incidents/${incident._id}`);
      flash('success', 'Incident deleted.');
      reload();
    } catch (err) {
      flash('error', err.response?.data?.error || 'Could not delete that incident.');
    }
  };

  return (
    <>
      <PageHead title="Incidents" subtitle="A running log of platform problems, their severity and resolution. Owner-only.">
        <button className="btn btn-primary btn-sm" onClick={() => setForm({})}><Icon name="plus" size={14} /> Log incident</button>
      </PageHead>

      {flashNode}
      {error && <Alert tone="error" onRetry={reload}>{error}</Alert>}

      <section className="glass panel">
        <div className="sa-toolbar">
          <select value={filter.status} onChange={(e) => setFilter((f) => ({ ...f, status: e.target.value }))} aria-label="Filter by status">
            <option value="">All statuses</option>
            <option value="open">Open</option>
            <option value="investigating">Investigating</option>
            <option value="resolved">Resolved</option>
          </select>
          <select value={filter.severity} onChange={(e) => setFilter((f) => ({ ...f, severity: e.target.value }))} aria-label="Filter by severity">
            <option value="">All severities</option>
            {SEVERITIES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>

        {loading && !data ? <Loading /> : incidents.length === 0 ? (
          <Empty icon="alertTriangle">No incidents recorded. The platform is quiet.</Empty>
        ) : (
          <ul className="incident-list">
            {incidents.map((i) => (
              <li key={i._id} className="incident-row">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="flex" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <strong>{i.title}</strong>
                    <span className={`tag ${i.severity === 'critical' || i.severity === 'major' ? 'tag-red' : i.severity === 'minor' ? 'tag-amber' : 'tag-gray'}`}>{i.severity}</span>
                    <span className="text-muted" style={{ fontSize: 12 }}>{i.component}</span>
                    <StatusTag status={i.status} />
                  </div>
                  {i.details && <p className="text-muted" style={{ fontSize: 13, marginTop: 6 }}>{i.details}</p>}
                  <div className="text-muted" style={{ fontSize: 11.5, marginTop: 6 }}>
                    Logged {fmtDateTime(i.createdAt)}{i.createdBy ? ` by ${i.createdBy}` : ''}
                    {i.resolvedAt ? ` · resolved ${fmtDateTime(i.resolvedAt)}` : ''}
                  </div>
                </div>
                <RowMenu items={[
                  { label: 'Mark investigating', disabled: i.status === 'investigating', onClick: () => setStatus(i, 'investigating') },
                  { label: 'Mark resolved', disabled: i.status === 'resolved', onClick: () => setStatus(i, 'resolved') },
                  { label: 'Delete', onClick: () => remove(i) }
                ]} />
              </li>
            ))}
          </ul>
        )}
      </section>

      {form && (
        <IncidentForm
          onClose={() => setForm(null)}
          onDone={() => { setForm(null); flash('success', 'Incident logged.'); reload(); }}
          onError={(msg) => flash('error', msg)}
        />
      )}
    </>
  );
}

function IncidentForm({ onClose, onDone, onError }) {
  const [values, setValues] = useState({ title: '', details: '', severity: 'minor', component: 'other' });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setValues((v) => ({ ...v, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    if (!values.title.trim() || busy) return;
    setBusy(true);
    try {
      await api.post('/superadmin/incidents', values);
      await onDone();
    } catch (err) {
      onError(err.response?.data?.error || 'Could not log that incident.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Log an incident" onClose={onClose} width={520}>
      <form className="sa-form-row" onSubmit={submit}>
        <div>
          <label className="lb" htmlFor="in-title">Title</label>
          <input id="in-title" value={values.title} onChange={set('title')} required autoFocus />
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <div>
            <label className="lb" htmlFor="in-sev">Severity</label>
            <select id="in-sev" value={values.severity} onChange={set('severity')}>
              {SEVERITIES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
          <div>
            <label className="lb" htmlFor="in-comp">Component</label>
            <select id="in-comp" value={values.component} onChange={set('component')}>
              {COMPONENTS.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
        </div>
        <div>
          <label className="lb" htmlFor="in-details">Details</label>
          <textarea id="in-details" rows={4} value={values.details} onChange={set('details')} />
        </div>
        <div className="flex gap-2" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn btn-outline btn-sm" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>{busy ? 'Saving…' : 'Log incident'}</button>
        </div>
      </form>
    </Modal>
  );
}
