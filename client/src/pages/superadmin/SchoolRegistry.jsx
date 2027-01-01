import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import api from '../../api';
import Icon from '../../components/Icon';
import RowMenu from '../../components/ui/RowMenu';
import { PageHead, Alert, Modal, StatusTag, useResource, useFlash, Loading, Empty, fmt, fmtDate } from '../../components/superadmin/ownerKit';
import '../pages.css';
import './superadminPages.css';

const EMPTY_FORM = {
  name: '', code: '', region: '', contactName: '', contactEmail: '', contactPhone: '', address: '', notes: ''
};

export default function SchoolRegistry() {
  const [params, setParams] = useState({ q: '', status: 'all', region: '', sort: 'createdAt', order: 'desc', page: 1, pageSize: 25 });
  const [search, setSearch] = useState('');
  const { flash, node: flashNode } = useFlash();

  const { data, loading, error, reload } = useResource(
    () => api.get('/superadmin/schools', { params: { ...params, status: params.status === 'all' ? undefined : params.status, region: params.region || undefined } }).then((r) => r.data),
    [params]
  );

  const [form, setForm] = useState(null); // { mode:'create'|'edit', school }
  const [detail, setDetail] = useState(null);
  const [confirm, setConfirm] = useState(null); // { kind, school }
  const [searchParams, setSearchParams] = useSearchParams();

  const schools = data?.schools || [];
  const regions = data?.regions || [];

  // Deep links from the Owner Console: ?q prefills the search, ?id opens a
  // school's detail and ?edit opens its edit form. Each is consumed once and
  // the query string is cleared so a reload does not reopen the same dialog.
  useEffect(() => {
    const q = searchParams.get('q');
    const id = searchParams.get('id');
    const edit = searchParams.get('edit');
    if (q === null && id === null && edit === null) return;
    if (q !== null) {
      setSearch(q);
      setParams((p) => ({ ...p, q, page: 1 }));
    }
    const targetId = id || edit;
    if (targetId) {
      api.get(`/superadmin/schools/${targetId}`)
        .then((res) => {
          if (edit) setForm({ mode: 'edit', school: res.data.school });
          else setDetail(res.data.school);
        })
        .catch(() => flash('error', 'Could not open that school.'));
    }
    setSearchParams({}, { replace: true });
  }, [searchParams, setSearchParams, flash]);

  const set = (patch) => setParams((p) => ({ ...p, page: 1, ...patch }));

  const applySearch = (e) => {
    e.preventDefault();
    set({ q: search.trim() });
  };

  const action = async (label, fn) => {
    try {
      await fn();
      flash('success', label);
      await reload();
    } catch (err) {
      flash('error', err.response?.data?.error || 'That action could not be completed.');
    }
  };

  const suspend = (school) => setConfirm({ kind: 'suspend', school });
  const reactivate = (school) => action('School reactivated.', () => api.post(`/superadmin/schools/${school._id}/reactivate`));
  const archive = (school) => setConfirm({ kind: 'archive', school });
  const unarchive = (school) => action('School restored to the registry.', () => api.post(`/superadmin/schools/${school._id}/unarchive`));

  const openDetail = async (school) => {
    try {
      const res = await api.get(`/superadmin/schools/${school._id}`);
      setDetail(res.data.school);
    } catch (err) {
      flash('error', err.response?.data?.error || 'Could not open that school.');
    }
  };

  return (
    <>
      <PageHead title="School Registry" subtitle="Every school on the platform: its registration details, director and status.">
        <button className="btn btn-primary btn-sm" onClick={() => setForm({ mode: 'create' })}>
          <Icon name="plus" size={14} /> Add school
        </button>
      </PageHead>

      {flashNode}
      {error && <Alert tone="error" onRetry={reload}>{error}</Alert>}

      <section className="glass panel">
        <div className="sa-toolbar">
          <form onSubmit={applySearch} style={{ display: 'flex', gap: 8 }}>
            <input placeholder="Search name, code, region…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search schools" />
            <button type="submit" className="btn btn-outline btn-sm"><Icon name="search" size={14} /></button>
          </form>
          <select value={params.status} onChange={(e) => set({ status: e.target.value })} aria-label="Filter by status">
            <option value="all">All statuses</option>
            <option value="active">Active</option>
            <option value="unmanaged">No director</option>
            <option value="suspended">Suspended</option>
            <option value="archived">Archived</option>
          </select>
          <select value={params.region} onChange={(e) => set({ region: e.target.value })} aria-label="Filter by region">
            <option value="">All regions</option>
            {regions.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
          <select value={`${params.sort}:${params.order}`} onChange={(e) => { const [sort, order] = e.target.value.split(':'); set({ sort, order }); }} aria-label="Sort">
            <option value="createdAt:desc">Newest first</option>
            <option value="createdAt:asc">Oldest first</option>
            <option value="name:asc">Name A–Z</option>
            <option value="students:desc">Most students</option>
          </select>
          <span className="text-muted" style={{ fontSize: 12, marginLeft: 'auto' }}>
            {data ? `${data.total} school${data.total === 1 ? '' : 's'}` : ''}
          </span>
        </div>

        {loading && !data ? <Loading /> : schools.length === 0 ? (
          <Empty icon="building">No schools match these filters.</Empty>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>School</th><th>Region</th><th>Director</th><th>Students</th><th>Staff</th><th>Status</th><th>Joined</th><th />
                </tr>
              </thead>
              <tbody>
                {schools.map((s) => (
                  <tr key={s._id}>
                    <td>
                      <button className="link-button" onClick={() => openDetail(s)} style={{ fontWeight: 600 }}>{s.name}</button>
                      {s.code && <div className="text-muted" style={{ fontSize: 11.5 }}>{s.code}</div>}
                    </td>
                    <td className="text-muted">{s.region || '—'}</td>
                    <td className="text-muted" style={{ fontSize: 13 }}>{s.director ? s.director.fullName : <span className="tag tag-amber">none</span>}</td>
                    <td>{fmt(s.students)}</td>
                    <td>{fmt(s.staff)}</td>
                    <td><StatusTag status={s.status} /></td>
                    <td className="text-muted">{fmtDate(s.createdAt)}</td>
                    <td style={{ textAlign: 'right' }}>
                      <RowMenu items={[
                        { label: 'View details', onClick: () => openDetail(s) },
                        { label: 'Edit details', onClick: () => setForm({ mode: 'edit', school: s }) },
                        s.suspended
                          ? { label: 'Reactivate', onClick: () => reactivate(s) }
                          : { label: 'Suspend access', onClick: () => suspend(s) },
                        s.archived
                          ? { label: 'Restore to registry', onClick: () => unarchive(s) }
                          : { label: 'Archive', onClick: () => archive(s) }
                      ]} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {data && data.pages > 1 && (
          <div className="flex gap-2" style={{ justifyContent: 'flex-end', alignItems: 'center', marginTop: 14 }}>
            <button className="btn btn-outline btn-sm" disabled={params.page <= 1} onClick={() => setParams((p) => ({ ...p, page: p.page - 1 }))}>Previous</button>
            <span className="text-muted" style={{ fontSize: 12 }}>Page {data.page} of {data.pages}</span>
            <button className="btn btn-outline btn-sm" disabled={params.page >= data.pages} onClick={() => setParams((p) => ({ ...p, page: p.page + 1 }))}>Next</button>
          </div>
        )}
      </section>

      {form && (
        <SchoolForm
          mode={form.mode}
          school={form.school}
          onClose={() => setForm(null)}
          onDone={(name) => { setForm(null); flash('success', `${name} ${form.mode === 'create' ? 'added' : 'updated'}.`); reload(); }}
        />
      )}

      {detail && <SchoolDetail school={detail} onClose={() => setDetail(null)} />}

      {confirm && (
        <ConfirmReason
          title={confirm.kind === 'suspend' ? `Suspend ${confirm.school.name}?` : `Archive ${confirm.school.name}?`}
          hint={confirm.kind === 'suspend'
            ? 'Suspending switches the school off immediately. Its records are untouched and it can be reactivated.'
            : 'Archiving removes the school from the active registry but keeps every record. It can be restored.'}
          confirmLabel={confirm.kind === 'suspend' ? 'Suspend school' : 'Archive school'}
          onClose={() => setConfirm(null)}
          onSubmit={(reason) => {
            const school = confirm.school;
            const kind = confirm.kind;
            setConfirm(null);
            action(kind === 'suspend' ? 'School suspended.' : 'School archived.',
              () => api.post(`/superadmin/schools/${school._id}/${kind}`, { reason }));
          }}
        />
      )}
    </>
  );
}

function SchoolForm({ mode, school, onClose, onDone }) {
  const [values, setValues] = useState(mode === 'create' ? EMPTY_FORM : {
    name: school.name || '', code: school.code || '', region: school.region || '',
    contactName: school.contactName || '', contactEmail: school.contactEmail || '',
    contactPhone: school.contactPhone || '', address: school.address || '', notes: school.notes || ''
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const set = (k) => (e) => setValues((v) => ({ ...v, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    if (!values.name.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      if (mode === 'create') {
        const res = await api.post('/superadmin/schools', values);
        await onDone(res.data.school.name);
      } else {
        const res = await api.patch(`/superadmin/schools/${school._id}`, values);
        await onDone(res.data.school.name);
      }
    } catch (err) {
      setError(err.response?.data?.error || 'Could not save that school.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={mode === 'create' ? 'Add a school' : `Edit ${school.name}`} onClose={onClose} width={560}>
      <form className="sa-form-row" onSubmit={submit}>
        {error && <Alert tone="error">{error}</Alert>}
        <div>
          <label className="lb" htmlFor="sr-name">School name</label>
          <input id="sr-name" value={values.name} onChange={set('name')} required autoFocus />
        </div>
        <div className="grid-2" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <div>
            <label className="lb" htmlFor="sr-code">School code</label>
            <input id="sr-code" value={values.code} onChange={set('code')} placeholder="Auto-generated if left blank" />
          </div>
          <div>
            <label className="lb" htmlFor="sr-region">Region</label>
            <input id="sr-region" value={values.region} onChange={set('region')} />
          </div>
        </div>
        <div className="grid-2" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <div>
            <label className="lb" htmlFor="sr-cname">Contact name</label>
            <input id="sr-cname" value={values.contactName} onChange={set('contactName')} />
          </div>
          <div>
            <label className="lb" htmlFor="sr-cphone">Contact phone</label>
            <input id="sr-cphone" value={values.contactPhone} onChange={set('contactPhone')} />
          </div>
        </div>
        <div>
          <label className="lb" htmlFor="sr-cemail">Contact email</label>
          <input id="sr-cemail" type="email" value={values.contactEmail} onChange={set('contactEmail')} />
        </div>
        <div>
          <label className="lb" htmlFor="sr-addr">Address</label>
          <input id="sr-addr" value={values.address} onChange={set('address')} />
        </div>
        <div>
          <label className="lb" htmlFor="sr-notes">Internal notes</label>
          <textarea id="sr-notes" rows={3} value={values.notes} onChange={set('notes')} placeholder="Owner-only. Never shown to the school." />
        </div>
        <div className="flex gap-2" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn btn-outline btn-sm" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>{busy ? 'Saving…' : (mode === 'create' ? 'Create school' : 'Save changes')}</button>
        </div>
      </form>
    </Modal>
  );
}

function SchoolDetail({ school, onClose }) {
  return (
    <Modal title={school.name} onClose={onClose} width={620}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, fontSize: 13 }}>
        <Field label="Code" value={school.code || '—'} />
        <Field label="Status" value={<StatusTag status={school.status} />} />
        <Field label="Region" value={school.region || '—'} />
        <Field label="Joined" value={fmtDate(school.createdAt)} />
        <Field label="Students" value={fmt(school.students)} />
        <Field label="Staff" value={fmt(school.staff)} />
        <Field label="Contact" value={school.contactName || '—'} />
        <Field label="Phone" value={school.contactPhone || '—'} />
        <Field label="Email" value={school.contactEmail || '—'} />
        <Field label="Director" value={school.director ? school.director.fullName : 'No director assigned'} />
      </div>
      {school.notes && <Field label="Internal notes" value={school.notes} />}
      <div className="panel-title" style={{ marginTop: 18 }}>Director history</div>
      {(school.directorHistory || []).length === 0 ? (
        <p className="text-muted" style={{ fontSize: 13 }}>No director has been assigned to this school yet.</p>
      ) : (
        <ul style={{ listStyle: 'none', padding: 0, margin: 0, fontSize: 13 }}>
          {school.directorHistory.map((h, i) => (
            <li key={i} style={{ padding: '8px 0', borderBottom: '1px solid var(--card-border)' }}>
              <strong>{h.fullName || 'Unknown'}</strong>
              <span className="text-muted"> · assigned {fmtDate(h.assignedAt)}{h.assignedBy ? ` by ${h.assignedBy}` : ''}</span>
              {h.endedAt ? <span className="text-muted"> · ended {fmtDate(h.endedAt)}</span> : <span className="tag tag-green" style={{ marginLeft: 8 }}>current</span>}
              {h.reason ? <div className="text-muted" style={{ fontSize: 12 }}>{h.reason}</div> : null}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

function Field({ label, value }) {
  return (
    <div>
      <div className="text-muted" style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '.4px', fontWeight: 700 }}>{label}</div>
      <div style={{ marginTop: 2 }}>{value}</div>
    </div>
  );
}

function ConfirmReason({ title, hint, confirmLabel, onClose, onSubmit }) {
  const [reason, setReason] = useState('');
  return (
    <Modal title={title} onClose={onClose}>
      <p className="text-muted" style={{ fontSize: 13.5 }}>{hint}</p>
      <label className="lb" htmlFor="cr-reason">Reason (recorded in the audit trail)</label>
      <input id="cr-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Optional" />
      <div className="flex gap-2" style={{ justifyContent: 'flex-end', marginTop: 16 }}>
        <button className="btn btn-outline btn-sm" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary btn-sm" onClick={() => onSubmit(reason)}>{confirmLabel}</button>
      </div>
    </Modal>
  );
}
