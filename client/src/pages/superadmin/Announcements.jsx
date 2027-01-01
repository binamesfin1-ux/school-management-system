import { useState } from 'react';
import api from '../../api';
import Icon from '../../components/Icon';
import RowMenu from '../../components/ui/RowMenu';
import { PageHead, Alert, Modal, StatusTag, useResource, useFlash, Loading, Empty, fmtDate } from '../../components/superadmin/ownerKit';
import '../pages.css';
import './superadminPages.css';

const AUDIENCES = ['all_schools', 'directors', 'staff', 'students'];
const AUDIENCE_LABEL = { all_schools: 'All schools', directors: 'Directors', staff: 'Staff', students: 'Students' };

export default function Announcements() {
  const { flash, node: flashNode } = useFlash();
  const { data, loading, error, reload } = useResource(() => api.get('/superadmin/announcements').then((r) => r.data), []);
  const [form, setForm] = useState(null);
  const [tab, setTab] = useState('all');

  const all = data?.announcements || [];
  const list = tab === 'all' ? all : all.filter((a) => a.status === tab);

  const patch = async (a, body, msg) => {
    try {
      await api.patch(`/superadmin/announcements/${a._id}`, body);
      flash('success', msg);
      reload();
    } catch (err) {
      flash('error', err.response?.data?.error || 'Could not update that announcement.');
    }
  };

  const remove = async (a) => {
    try {
      await api.delete(`/superadmin/announcements/${a._id}`);
      flash('success', 'Announcement deleted.');
      reload();
    } catch (err) {
      flash('error', err.response?.data?.error || 'Could not delete that announcement.');
    }
  };

  return (
    <>
      <PageHead title="Announcements" subtitle="Platform-wide notices shown across schools. Draft now, publish when ready.">
        <button className="btn btn-primary btn-sm" onClick={() => setForm({})}><Icon name="megaphone" size={14} /> New announcement</button>
      </PageHead>

      {flashNode}
      {error && <Alert tone="error" onRetry={reload}>{error}</Alert>}

      <section className="glass panel">
        <div className="sa-toolbar">
          <div className="seg">
            {['all', 'draft', 'published', 'archived'].map((t) => (
              <button key={t} className={`seg-btn${tab === t ? ' active' : ''}`} onClick={() => setTab(t)}>
                {t.charAt(0).toUpperCase() + t.slice(1)}
              </button>
            ))}
          </div>
        </div>

        {loading && !data ? <Loading /> : list.length === 0 ? (
          <Empty icon="megaphone">No announcements here yet.</Empty>
        ) : (
          <ul className="announce-list">
            {list.map((a) => (
              <li key={a._id} className="announce-row">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="flex" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    {a.pinned && <Icon name="star" size={13} />}
                    <strong>{a.title}</strong>
                    <StatusTag status={a.status} />
                    <span className="tag tag-blue">{AUDIENCE_LABEL[a.audience] || a.audience}</span>
                  </div>
                  {a.body && <p className="text-muted" style={{ fontSize: 13, marginTop: 6, whiteSpace: 'pre-wrap' }}>{a.body}</p>}
                  <div className="text-muted" style={{ fontSize: 11.5, marginTop: 6 }}>
                    {a.status === 'published' && a.publishedAt ? `Published ${fmtDate(a.publishedAt)}` : `Created ${fmtDate(a.createdAt)}`}
                    {a.expiresAt ? ` A� expires ${fmtDate(a.expiresAt)}` : ''}
                  </div>
                  {(a.replies || []).length > 0 && (
                    <details style={{ marginTop: 10, padding: '8px 10px', border: '1px solid var(--card-border)', borderRadius: 10, background: 'var(--surface)' }}>
                      <summary style={{ fontSize: 12.5, fontWeight: 600, cursor: 'pointer' }}>
                        {a.replies.length} {a.replies.length === 1 ? 'director reply' : 'director replies'}
                      </summary>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
                        {a.replies.map(r => (
                          <div key={r._id || `${r.createdAt}-${r.body}`}>
                            <div className="text-muted" style={{ fontSize: 11, marginBottom: 2 }}>
                              {r.authorName}{r.schoolName ? ` - ${r.schoolName}` : ''}{r.authorRole ? ` (${String(r.authorRole).replace(/_/g, ' ')})` : ''} - {fmtDate(r.createdAt)}
                            </div>
                            <div style={{ fontSize: 13, whiteSpace: 'pre-wrap' }}>{r.body}</div>
                          </div>
                        ))}
                      </div>
                    </details>
                  )}
                </div>
                <RowMenu items={[
                  { label: 'Edit', onClick: () => setForm({ announcement: a }) },
                  a.status === 'published'
                    ? { label: 'Move to draft', onClick: () => patch(a, { status: 'draft' }, 'Moved to draft.') }
                    : { label: 'Publish', onClick: () => patch(a, { status: 'published' }, 'Announcement published.') },
                  { label: a.pinned ? 'Unpin' : 'Pin to top', onClick: () => patch(a, { pinned: !a.pinned }, a.pinned ? 'Unpinned.' : 'Pinned.') },
                  { label: 'Delete', onClick: () => remove(a) }
                ]} />
              </li>
            ))}
          </ul>
        )}
      </section>

      {form && (
        <AnnouncementForm
          announcement={form.announcement}
          onClose={() => setForm(null)}
          onDone={(msg) => { setForm(null); flash('success', msg); reload(); }}
          onError={(msg) => flash('error', msg)}
        />
      )}
    </>
  );
}

function AnnouncementForm({ announcement, onClose, onDone, onError }) {
  const editing = Boolean(announcement);
  const [values, setValues] = useState(editing ? {
    title: announcement.title || '', body: announcement.body || '',
    audience: announcement.audience || 'directors', pinned: !!announcement.pinned,
    status: announcement.status || 'draft',
    expiresAt: announcement.expiresAt ? new Date(announcement.expiresAt).toISOString().slice(0, 10) : ''
  } : { title: '', body: '', audience: 'directors', pinned: false, status: 'draft', expiresAt: '' });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setValues((v) => ({ ...v, [k]: e.target.value }));

  const save = async (status) => {
    if (!values.title.trim() || busy) return;
    setBusy(true);
    const payload = { ...values, status, expiresAt: values.expiresAt || null };
    try {
      if (editing) await api.patch(`/superadmin/announcements/${announcement._id}`, payload);
      else await api.post('/superadmin/announcements', payload);
      await onDone(status === 'published' ? 'Announcement published.' : 'Draft saved.');
    } catch (err) {
      onError(err.response?.data?.error || 'Could not save that announcement.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={editing ? 'Edit announcement' : 'New announcement'} onClose={onClose} width={560}>
      <form className="sa-form-row" onSubmit={(e) => { e.preventDefault(); save(values.status); }}>
        <div><label className="lb" htmlFor="an-title">Title</label><input id="an-title" value={values.title} onChange={set('title')} required autoFocus /></div>
        <div><label className="lb" htmlFor="an-body">Message</label><textarea id="an-body" rows={5} value={values.body} onChange={set('body')} /></div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <div>
            <label className="lb" htmlFor="an-aud">Audience</label>
            <select id="an-aud" value={values.audience} onChange={set('audience')}>
              {AUDIENCES.map((a) => <option key={a} value={a}>{AUDIENCE_LABEL[a]}</option>)}
            </select>
          </div>
          <div>
            <label className="lb" htmlFor="an-exp">Expires (optional)</label>
            <input id="an-exp" type="date" value={values.expiresAt} onChange={set('expiresAt')} />
          </div>
        </div>
        <label className="switch-row"><input type="checkbox" checked={values.pinned} onChange={(e) => setValues((v) => ({ ...v, pinned: e.target.checked }))} /><span>Pin to top</span></label>
        <div className="flex gap-2" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn btn-outline btn-sm" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => save('draft')}>Save draft</button>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>{busy ? 'Saving…' : (editing ? 'Save & publish' : 'Publish')}</button>
        </div>
      </form>
    </Modal>
  );
}
