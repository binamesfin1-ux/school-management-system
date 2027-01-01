import { useState, useEffect } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { WorkspaceScopeProvider } from '../../context/WorkspaceScope';
import { OVERSIGHT_DEFAULTS, oversightAllows, oversightEndpoint, workspaceSegment } from '../../utils/oversight';
import api from '../../api';
import AppShell from '../shell/AppShell';
import { buildGroups } from '../shell/buildGroups';
import '../portal.css';
import '../../pages/pages.css';

// The admissions office. A separate workspace from Academics on purpose: the
// registrar admits students and corrects enrollment records, but never touches
// the curriculum or enters marks.
// Exported so the registrar's "Director access" panel (Overview page) can list
// exactly these entries.
export const registrarLinks = [
  { to: 'dashboard', label: 'Overview', icon: 'dashboard' },
  { to: 'admissions', label: 'Admissions Queue', icon: 'clipboardList' },
  { to: 'students', label: 'Students', icon: 'users' },
  { to: 'transfers', label: 'Transfers', icon: 'refresh' },
  { to: 'id-cards', label: 'ID Cards', icon: 'idCard' },
  { to: 'payment-settings', label: 'Payment Settings', icon: 'creditCard' },
  { to: 'chat', label: 'Messages', icon: 'chat' },
  { to: 'family-portal', label: 'Family Portal', icon: 'usersRound' },
  { to: 'polls', label: 'Polls', icon: 'poll' },
  { to: 'absence', label: 'Leave & Absence', icon: 'calendarOff' },
  { to: 'profile', label: 'Me', icon: 'user', avatar: true },
  { to: 'bnexus', label: 'BnexusAI', icon: 'bot' }
];

const SECTIONS = {
  Overview: ['dashboard', 'admissions'],
  Records: ['students', 'transfers', 'id-cards'],
  Finance: ['payment-settings'],
  Communication: ['chat', 'family-portal', 'polls', 'bnexus'],
  'Office desk': ['absence'],
  Account: ['profile']
};

export default function RegistrarLayout() {
  const { session } = useAuth();
  const location = useLocation();
  // Which pages the registrar has opened to the director. Starts at the server
  // defaults so nothing unshared flashes past the director while the real
  // answer loads; the director's role is checked inside the effect because the
  // early returns below must stay below every hook.
  const [oversight, setOversight] = useState(OVERSIGHT_DEFAULTS.registrar);

  useEffect(() => {
    if (session?.portal !== 'admin' || session?.role !== 'admin') return;
    api.get(oversightEndpoint('registrar'))
      .then((res) => { if (res.data?.pages) setOversight(res.data.pages); })
      .catch(() => {});
  }, [session?.portal, session?.role]);

  if (!session || session.portal !== 'admin') return <Navigate to="/" replace />;
  // The director may audit admissions but is read-only here.
  const isDirector = session.role === 'admin';
  if (session.role !== 'registrar' && !isDirector) {
    return <Navigate to="/" replace />;
  }

  // The director's navigation and the page itself follow the registrar's
  // oversight map. ID Cards is a separate hard stop: the server never grants the
  // director card permissions, so opening that entry would only show a
  // restricted screen.
  const directorAllowed = (segment) => segment !== 'id-cards' && oversightAllows('registrar', segment, oversight);
  const visible = registrarLinks.filter((l) => !isDirector || directorAllowed(l.to));
  const groups = buildGroups(visible, SECTIONS, '/registrar');
  const segment = workspaceSegment(location.pathname);

  return (
    <AppShell
      workspace="Registrar's office"
      groups={groups}
      logo={session.school_logo}
      className="portal-root portal-registrar"
      notification={{
        endpoint: '/notifications/admin',
        markEndpoint: '/notifications/admin/mark_read',
        to: '/registrar/notifications',
        linkBase: '/registrar'
      }}
    >
      {isDirector && (
        <div className="portal-readonly-banner">
          <strong>Read-only oversight.</strong> The registrar chooses which pages of this workspace you
          can open, and only the registrar can approve, reject or enroll.
        </div>
      )}
      {isDirector && !directorAllowed(segment) ? (
        <div className="page fade-in">
          <div className="glass panel" style={{ textAlign: 'center', padding: '40px 24px' }}>
            <div className="panel-title">Not shared with the director</div>
            <p className="text-muted" style={{ maxWidth: 460, margin: '8px auto 0', fontSize: 13 }}>
              The registrar's office decides which pages the director can open in this workspace, and
              this one is turned off. Ask the registrar to enable it from the Overview page under
              Director access.
            </p>
          </div>
        </div>
      ) : (
        <WorkspaceScopeProvider value="registrar">
          <Outlet />
        </WorkspaceScopeProvider>
      )}
    </AppShell>
  );
}
