import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import api from '../../api';
import Icon from '../../components/Icon';
import { PageHead, Alert, Modal, StatusTag, useResource, useFlash, Loading, Empty, fmt } from '../../components/superadmin/ownerKit';
import '../pages.css';
import './superadminPages.css';

export default function DirectorAssignments() {
  const { flash, node: flashNode } = useFlash();
  const { data, loading, error, reload } = useResource(
    () => api.get('/superadmin/directors').then((r) => r.data),
    []
  );
  const [target, setTarget] = useState(null); // school being assigned
  const [searchParams, setSearchParams] = useSearchParams();

  const schools = data?.schools || [];
  const summary = data?.summary;

  // Deep link from the Owner Console / registry: ?school=<id> opens the
  // assignment dialog for that school as soon as the list has loaded.
  useEffect(() => {
    const sid = searchParams.get('school');
    if (!sid || !data) return;
    const match = (data.schools || []).find((s) => s._id === sid);
    if (match) {
      setTarget(match);
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, data, setSearchParams]);

  return (
    <>
      <PageHead
        title="Director Assignment"
        subtitle="Every school must have an accountable director. Assign or replace the director here — the platform owner never manages the school's staff directly."
      />

      {flashNode}
      {error && <Alert tone="error" onRetry={reload}>{error}</Alert>}

      {summary && (
        <section className="sa-stats">
          <div className="glass sa-stat">
            <span className="sa-stat-accent" />
            <div className="sa-stat-label"><Icon name="building" size={13} />Schools</div>
            <div className="sa-stat-value">{fmt(summary.total)}</div>
            <div className="sa-stat-hint">In the active registry</div>
          </div>
          <div className="glass sa-stat">
            <span className="sa-stat-accent green" />
            <div className="sa-stat-label"><Icon name="award" size={13} />Directed</div>
            <div className="sa-stat-value">{fmt(summary.assigned)}</div>
            <div className="sa-stat-hint">Have a director</div>
          </div>
          <div className="glass sa-stat">
            <span className="sa-stat-accent amber" />
            <div className="sa-stat-label"><Icon name="alert" size={13} />Unassigned</div>
            <div className="sa-stat-value">{fmt(summary.unassigned)}</div>
            <div className="sa-stat-hint">Need a director</div>
          </div>
        </section>
      )}

      <section className="glass panel">
        {loading && !data ? <Loading /> : schools.length === 0 ? (
          <Empty icon="award">No active schools to assign.</Empty>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr><th>School</th><th>Region</th><th>Director</th><th>Status</th><th /></tr>
              </thead>
              <tbody>
                {schools.map((s) => (
                  <tr key={s._id}>
                    <td style={{ fontWeight: 600 }}>
                      {s.name}
                      {s.code && <div className="text-muted" style={{ fontSize: 11.5 }}>{s.code}</div>}
                    </td>
                    <td className="text-muted">{s.region || '—'}</td>
                    <td>
                      {s.director ? (
                        <span>{s.director.fullName} <span className="text-muted">@{s.director.username}</span></span>
                      ) : (
                        <span className="tag tag-amber">No director</span>
                      )}
                    </td>
                    <td><StatusTag status={s.status} /></td>
                    <td style={{ textAlign: 'right' }}>
                      <button className="btn btn-outline btn-sm" onClick={() => setTarget(s)}>
                        <Icon name="award" size={13} /> {s.director ? 'Change' : 'Assign'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {target && (
        <AssignDirector
          school={target}
          onClose={() => setTarget(null)}
          onDone={(msg) => { setTarget(null); flash('success', msg); reload(); }}
          onError={(msg) => flash('error', msg)}
        />
      )}
    </>
  );
}

function AssignDirector({ school, onClose, onDone, onError }) {
  const { data, loading, error } = useResource(
    () => api.get(`/superadmin/schools/${school._id}/candidates`).then((r) => r.data),
    [school._id]
  );
  const [adminId, setAdminId] = useState('');
  const [reason, setReason] = useState('');
  const [keepPrevious, setKeepPrevious] = useState(false);
  const [busy, setBusy] = useState(false);

  const candidates = data?.candidates || [];
  const hasCurrent = Boolean(school.director);

  const submit = async (e) => {
    e.preventDefault();
    if (!adminId || busy) return;
    setBusy(true);
    try {
      await api.post(`/superadmin/schools/${school._id}/director`, { adminId, reason, keepPrevious });
      await onDone(`${school.name} director updated.`);
    } catch (err) {
      onError(err.response?.data?.error || 'Could not assign that director.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`${hasCurrent ? 'Change' : 'Assign'} director — ${school.name}`} onClose={onClose} width={520}>
      {error && <Alert tone="error">{error}</Alert>}
      {loading ? <Loading /> : candidates.length === 0 ? (
        <Empty icon="users">
          This school has no director-eligible staff yet. Create a director account from the Overview page first.
        </Empty>
      ) : (
        <form className="sa-form-row" onSubmit={submit}>
          <div className="sa-form-row" style={{ gap: 8 }}>
            {candidates.map((c) => (
              <label key={c._id} className="flex" style={{ gap: 10, alignItems: 'center', padding: '10px 12px', border: '1px solid var(--card-border)', borderRadius: 10 }}>
                <input type="radio" name="candidate" value={c._id} checked={adminId === String(c._id)} onChange={() => setAdminId(String(c._id))} />
                <span>
                  <strong>{c.fullName}</strong> <span className="text-muted">@{c.username}</span>
                  {String(c._id) === String(data.current) && <span className="tag tag-green" style={{ marginLeft: 8 }}>current</span>}
                </span>
              </label>
            ))}
          </div>
          {hasCurrent && (
            <label className="flex" style={{ gap: 8, alignItems: 'center', fontSize: 13 }}>
              <input type="checkbox" checked={keepPrevious} onChange={(e) => setKeepPrevious(e.target.checked)} />
              Keep the current director active (appoint as co-director)
            </label>
          )}
          <div>
            <label className="lb" htmlFor="ad-reason">Reason (recorded in the audit trail)</label>
            <input id="ad-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Optional" />
          </div>
          <div className="flex gap-2" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn btn-outline btn-sm" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !adminId}>{busy ? 'Saving…' : 'Save director'}</button>
          </div>
        </form>
      )}
    </Modal>
  );
}
