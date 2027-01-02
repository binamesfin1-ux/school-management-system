import { useAuth } from '../../context/AuthContext';
import SiteFooter from '../../components/SiteFooter';
import '../../pages/pages.css';

export default function Suspended() {
  const { session, logout } = useAuth();
  const reason = session?.suspension_reason || 'Your account has been suspended due to a violation of school policies.';

  return (
    <div className="public-route">
      <div className="page" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '32px 16px' }}>
        <div className="glass panel" style={{ maxWidth: 480, width: '100%', textAlign: 'center' }}>
          <div style={{ fontSize: 48, marginBottom: 12 }}>🚫</div>
          <h2 style={{ color: 'var(--danger)', fontFamily: 'IBM Plex Sans', marginBottom: 12 }}>
            Account Suspended
          </h2>
          <p style={{ color: 'var(--text-muted)', fontSize: 14, lineHeight: 1.6, marginBottom: 24 }}>
            {reason}
          </p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, alignItems: 'center' }}>
            <p style={{ fontSize: 13, color: 'var(--text-muted)' }}>
              If you believe this is an error, contact your school administrator.
            </p>
            <button className="btn btn-danger" onClick={logout} style={{ marginTop: 8 }}>
              Sign Out
            </button>
          </div>
        </div>
      </div>
      <SiteFooter variant="app" workspace="Student portal" />
    </div>
  );
}
