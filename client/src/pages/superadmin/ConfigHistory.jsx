import api from '../../api';
import { PageHead, Alert, useResource, Loading, Empty, fmtDateTime } from '../../components/superadmin/ownerKit';
import '../pages.css';
import './superadminPages.css';

export default function ConfigHistory() {
  const { data, loading, error, reload } = useResource(() => api.get('/superadmin/config-history').then((r) => r.data), []);
  const entries = data?.entries || [];

  return (
    <>
      <PageHead title="Configuration History" subtitle="An append-only record of every platform-settings change, read straight from the audit trail.">
        <button className="btn btn-outline btn-sm" onClick={reload}>Refresh</button>
      </PageHead>

      {error && <Alert tone="error" onRetry={reload}>{error}</Alert>}

      <section className="glass panel">
        {loading && !data ? <Loading /> : entries.length === 0 ? (
          <Empty icon="history">No configuration changes have been recorded yet.</Empty>
        ) : (
          <ul className="config-history">
            {entries.map((e) => (
              <li key={e._id} className="config-row">
                <div className="config-dot" />
                <div>
                  <div style={{ fontWeight: 600 }}>
                    {Array.isArray(e.details?.changed) && e.details.changed.length
                      ? `Changed: ${e.details.changed.join(', ')}`
                      : 'Platform settings updated'}
                  </div>
                  <div className="text-muted" style={{ fontSize: 12.5 }}>
                    {e.actorId || 'owner'} · {fmtDateTime(e.createdAt)}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
