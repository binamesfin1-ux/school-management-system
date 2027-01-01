import { Navigate, Outlet } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import AppShell from '../shell/AppShell';

const groups = [
  {
    label: 'Overview',
    items: [
      { to: '/parent/dashboard', label: 'Dashboard', icon: 'dashboard' },
      { to: '/parent/analytics', label: 'Subject Analytics', icon: 'trend' },
      { to: '/parent/attention-reports', label: 'Attention Reports', icon: 'alert' },
      { to: '/parent/reports', label: 'Report Cards', icon: 'award' }
    ]
  },
  {
    label: 'Family',
    items: [
      { to: '/parent/messages', label: 'Messages', icon: 'chat' },
      { to: '/parent/absence', label: 'Leave & Absence', icon: 'checkCircle' }
    ]
  },
  {
    label: 'Account',
    items: [
      { to: '/parent/profile', label: 'Me', icon: 'user', avatar: true },
      { to: '/parent/change-password', label: 'Change Password', icon: 'lock' }
    ]
  }
];

export default function ParentLayout() {
  const { session } = useAuth();
  if (!session || session.portal !== 'parent') return <Navigate to="/" replace />;

  return (
    <AppShell
      workspace="Family portal"
      groups={groups}
      logo={session.school_logo}
      notification={{
        endpoint: '/notifications/parent',
        markEndpoint: '/notifications/parent/mark_read',
        to: '/parent/messages',
        linkBase: '/parent'
      }}
    >
      <Outlet />
    </AppShell>
  );
}
