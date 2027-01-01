import { Navigate, Outlet } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import AppShell from '../shell/AppShell';
import { buildGroups } from '../shell/buildGroups';
import '../portal.css';

// The cafeteria manager's workspace: the meal station and nothing else. No
// student records, no marks, no cards -- the meal endpoints are permission-gated
// to meals.* server-side and this layout is the only route tree that renders them.
const cafeteriaLinks = [
  { to: 'meal-station', label: 'Meal Station', icon: 'utensils' },
  { to: 'profile', label: 'Me', icon: 'user', avatar: true }
];

const SECTIONS = {
  Service: ['meal-station'],
  Account: ['profile']
};

export default function CafeteriaLayout() {
  const { session } = useAuth();

  if (!session || session.portal !== 'admin') return <Navigate to="/" replace />;
  if (session.role !== 'cafeteria_manager') return <Navigate to="/" replace />;

  return (
    <AppShell
      workspace="Cafeteria"
      groups={buildGroups(cafeteriaLinks, SECTIONS, '/cafeteria')}
      logo={session.school_logo}
      className="portal-root portal-cafeteria"
      notification={{
        endpoint: '/notifications/admin',
        markEndpoint: '/notifications/admin/mark_read',
        to: '/cafeteria/notifications',
        linkBase: '/cafeteria'
      }}
    >
      <Outlet />
    </AppShell>
  );
}
