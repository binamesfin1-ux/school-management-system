import api from '../../api';
import Icon from '../../components/Icon';
import { PageHead, Alert, StatusTag, useResource, Loading, fmtDateTime } from '../../components/superadmin/ownerKit';
import '../pages.css';
import './superadminPages.css';

export default function SystemHealth() {
  const { data, loading, error, reload } = useResource(() => api.get('/superadmin/health').then((r) => r.data), []);

  return (
    <>
      <PageHead title="System Health" subtitle="Live status of each part of the platform. Anything not directly observable is reported honestly as unknown.">
        <button className="btn btn-outline btn-sm" onClick={reload}><Icon name="refresh" size={14} /> Refresh</button>
      </PageHead>

      {error && <Alert tone="error" onRetry={reload}>{error}</Alert>}
      {loading && !data ? <Loading /> : data && (
        <>
          <section className="glass panel" style={{ display: 'flex', alignItems: 'center', gap: 14, marginBottom: 18 }}>
            <div style={{ fontSize: 34 }}><StatusTag status={data.overall} /></div>
            <div>
              <div style={{ fontWeight: 700 }}>Platform is {data.overall}</div>
              <div className="text-muted" style={{ fontSize: 13 }}>Checked {fmtDateTime(data.checkedAt)}</div>
            </div>
          </section>

          <section className="health-grid">
            {data.components.map((c) => (
              <div key={c.key} className="glass panel health-card">
                <div className="flex" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
                  <strong>{c.label}</strong>
                  <StatusTag status={c.status} />
                </div>
                <p className="text-muted" style={{ fontSize: 13, marginTop: 8 }}>{c.message || '—'}</p>
                {Object.keys(c.details || {}).length > 0 && (
                  <dl className="health-details">
                    {Object.entries(c.details).map(([k, v]) => (
                      <div key={k} className="health-detail">
                        <dt>{k}</dt>
                        <dd>{v === null || v === undefined ? '—' : String(v)}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </div>
            ))}
          </section>
        </>
      )}
    </>
  );
}
