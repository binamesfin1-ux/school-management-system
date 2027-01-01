import api from '../../api';
import Icon from '../../components/Icon';
import { PageHead, Alert, useResource, Loading, Empty, fmt, fmtDateTime } from '../../components/superadmin/ownerKit';
import '../pages.css';
import './superadminPages.css';

export default function Security() {
  const { data, loading, error, reload } = useResource(() => api.get('/superadmin/security').then((r) => r.data), []);

  if (loading && !data) return <Loading />;

  return (
    <>
      <PageHead title="Security" subtitle="Owner accounts and the most recent platform-level actions taken by them.">
        <button className="btn btn-outline btn-sm" onClick={reload}><Icon name="refresh" size={14} /> Refresh</button>
      </PageHead>

      {error && <Alert tone="error" onRetry={reload}>{error}</Alert>}

      {data && (
        <>
          <section className="sa-stats">
            <div className="glass sa-stat">
              <span className="sa-stat-accent" />
              <div className="sa-stat-label"><Icon name="shield" size={13} />Owners</div>
              <div className="sa-stat-value">{fmt(data.ownerCount)}</div>
              <div className="sa-stat-hint">Platform administrator accounts</div>
            </div>
            <div className="glass sa-stat">
              <span className={`sa-stat-accent ${data.pendingPasswordChanges ? 'amber' : 'green'}`} />
              <div className="sa-stat-label"><Icon name="lock" size={13} />Pending changes</div>
              <div className="sa-stat-value">{fmt(data.pendingPasswordChanges)}</div>
              <div className="sa-stat-hint">Must change password at sign-in</div>
            </div>
          </section>

          <section className="glass panel" style={{ marginBottom: 18 }}>
            <div className="panel-title">Owner accounts</div>
            <div className="table-wrap">
              <table className="data-table">
                <thead><tr><th>Name</th><th>Username</th><th>Password status</th><th>Added</th></tr></thead>
                <tbody>
                  {data.owners.map((o) => (
                    <tr key={o._id}>
                      <td style={{ fontWeight: 600 }}>{o.fullName || '—'}</td>
                      <td className="text-muted">@{o.username}</td>
                      <td>{o.mustChangePassword ? <span className="tag tag-amber">change required</span> : <span className="tag tag-gray">set</span>}</td>
                      <td className="text-muted">{fmtDateTime(o.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="glass panel">
            <div className="panel-title">Recent owner activity</div>
            {data.recentActions.length === 0 ? (
              <Empty icon="shield">No owner actions recorded yet.</Empty>
            ) : (
              <ul className="security-log">
                {data.recentActions.map((a) => (
                  <li key={a._id} className="security-row">
                    <span className="tag tag-superadmin">superadmin</span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 600, fontSize: 13 }}>{a.action.replace(/_/g, ' ')}</div>
                      <div className="text-muted" style={{ fontSize: 12 }}>
                        {a.actorId || 'owner'}{a.schoolName ? ` · ${a.schoolName}` : ''} · {fmtDateTime(a.createdAt)}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </>
  );
}
