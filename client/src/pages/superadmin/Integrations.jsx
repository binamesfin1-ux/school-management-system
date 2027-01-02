import api from '../../api';
import Icon from '../../components/Icon';
import { PageHead, Alert, StatusTag, useResource, Loading } from '../../components/superadmin/ownerKit';
import '../pages.css';
import './superadminPages.css';

export default function Integrations() {
  const { data, loading, error, reload } = useResource(() => api.get('/superadmin/integrations').then((r) => r.data), []);

  if (loading && !data) return <Loading />;

  const ai = data?.ai;
  const email = data?.email;

  return (
    <>
      <PageHead title="Integration Status" subtitle="The external services the platform depends on. Read-only — configuration lives in the server environment.">
        <button className="btn btn-outline btn-sm" onClick={reload}><Icon name="refresh" size={14} /> Refresh</button>
      </PageHead>

      {error && <Alert tone="error" onRetry={reload}>{error}</Alert>}

      {data && (
        <section className="sa-stats">
          <Integration
            icon="bot" label="BnexusAI"
            status={ai.reachable && ai.hasModel ? 'operational' : ai.reachable ? 'degraded' : 'unavailable'}
            rows={[
              ['Provider', ai.provider],
              ['Model', ai.model || '—'],
              ['Reachable', ai.reachable ? 'Yes' : 'No'],
              ['Model present', ai.hasModel ? 'Yes' : 'No'],
              ['Version', ai.version || '—']
            ]}
            note={ai.message}
          />
          <Integration
            icon="bell" label="Email Delivery"
            status={email.status || (email.configured ? 'operational' : 'not_configured')}
            rows={[
              ['Configured', email.configured ? 'Yes' : 'No'],
              ['Provider', email.provider ? (email.provider === 'smtp' ? 'SMTP' : email.provider === 'resend' ? 'Resend API' : 'Brevo API') : '—'],
              ['From address', email.from || '—']
            ]}
            note={email.message || (email.configured ? 'Email delivery is verified on the System Health page.' : 'No email provider configured; mail is printed to the server console.')}
          />
          <Integration
            icon="layers" label="Database"
            status="operational"
            rows={[['Engine', data.database.engine]]}
            note="Live connectivity is verified on the System Health page."
          />
        </section>
      )}
    </>
  );
}

function Integration({ icon, label, status, rows, note }) {
  return (
    <div className="glass panel">
      <div className="flex" style={{ alignItems: 'center', gap: 10, marginBottom: 12 }}>
        <Icon name={icon} size={18} />
        <strong>{label}</strong>
        <StatusTag status={status} />
      </div>
      <dl className="health-details">
        {rows.map(([k, v]) => (
          <div key={k} className="health-detail"><dt>{k}</dt><dd>{v}</dd></div>
        ))}
      </dl>
      {note && <p className="text-muted" style={{ fontSize: 12.5, marginTop: 10 }}>{note}</p>}
    </div>
  );
}
