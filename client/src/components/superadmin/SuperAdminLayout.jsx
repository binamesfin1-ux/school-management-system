import { Navigate, Outlet } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import AppShell from '../shell/AppShell';
import OwnerTopbar from './OwnerTopbar';

// Navigation grouped the way an owner works: who is on the platform, how the
// platform itself is running, who is allowed in, and how it is configured.
// There is deliberately no student, marks, attendance or exam entry here — the
// owner administers the platform, not a school's academic records.
const groups = [
  {
    label: 'Overview',
    items: [
      { to: '/superadmin/dashboard', label: 'Console', icon: 'dashboard' }
    ]
  },
  {
    label: 'School administration',
    items: [
      { to: '/superadmin/schools', label: 'School Registry', icon: 'building' },
      { to: '/superadmin/directors', label: 'Director Assignment', icon: 'award' }
      // The owner payments console is still routed at /superadmin/payments.
      // It is hidden from navigation for the competition build and comes back
      // here when billing is switched on.
    ]
  },
  {
    label: 'Platform operations',
    items: [
      { to: '/superadmin/health', label: 'System Health', icon: 'activity' },
      { to: '/superadmin/incidents', label: 'Incidents', icon: 'alertTriangle' },
      { to: '/superadmin/integrations', label: 'Integrations', icon: 'layers' },
      { to: '/superadmin/announcements', label: 'Announcements', icon: 'megaphone' }
    ]
  },
  {
    label: 'Security',
    items: [
      { to: '/superadmin/security', label: 'Security & Audit', icon: 'shield' },
      { to: '/superadmin/accounts', label: 'Platform Accounts', icon: 'users' },
      { to: '/superadmin/activity', label: 'Activity Log', icon: 'clipboardList' }
    ]
  },
  {
    label: 'Configuration',
    items: [
      { to: '/superadmin/settings', label: 'Platform Settings', icon: 'settings' },
      { to: '/superadmin/config-history', label: 'Configuration History', icon: 'history' }
    ]
  },
  {
    label: 'Account',
    items: [
      { to: '/superadmin/profile', label: 'Me', icon: 'user', avatar: true },
      { to: '/superadmin/change-password', label: 'Password', icon: 'lock' }
    ]
  },
  {
    label: 'Site',
    items: [
      { to: '/welcome', label: 'Public site', icon: 'bookOpen', external: true }
    ]
  }
];

// Shortcuts inside the account menu, one click from anywhere in the console.
const ACCOUNT_LINKS = [
  { to: '/superadmin/settings', label: 'Platform settings', icon: 'settings' },
  { to: '/superadmin/security', label: 'Security & audit', icon: 'shield' }
];

// Wraps every /superadmin route now (dashboard, payments, activity, profile and
// password used to render their own copy of this shell), so the platform owner
// sees the same navigation wherever they stand.
export default function SuperAdminLayout() {
  const { session } = useAuth();
  if (!session || session.portal !== 'superadmin') return <Navigate to="/" replace />;

  return (
    <AppShell
      workspace="Owner Console"
      groups={groups}
      badge={<OwnerTopbar />}
      accountLinks={ACCOUNT_LINKS}
    >
      <Outlet />
    </AppShell>
  );
}
