import { Navigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { staffLanding } from '../RootRedirect';
import AppShell from '../shell/AppShell';

// Link groups are absolute so the shell can resolve the active item and the
// section label the same way in every portal.
const directorGroups = [
  {
    label: 'Overview',
    items: [
      { to: '/admin/dashboard', label: 'Dashboard', icon: 'dashboard' },
      { to: '/admin/analytics-report', label: 'Analytics Report', icon: 'trend' },
      { to: '/admin/activity', label: 'Activity Log', icon: 'history' },
      { to: '/admin/export', label: 'Export', icon: 'export' }
    ]
  },
  {
    label: 'People',
    items: [
      { to: '/admin/students', label: 'Students', icon: 'users' },
      { to: '/admin/transfers', label: 'Transfers', icon: 'refresh' },
      { to: '/admin/teachers', label: 'School Workers', icon: 'grad' },
      { to: '/admin/staff-categories', label: 'Staff Categories', icon: 'tag' },
      { to: '/admin/absence', label: 'Leave & Absence', icon: 'calendarOff' }
    ]
  },
  {
    label: 'Academics',
    items: [
      { to: '/admin/subjects', label: 'Subjects', icon: 'book' },
      { to: '/admin/timetable', label: 'Timetable', icon: 'clock' },
      { to: '/admin/attendance', label: 'Attendance', icon: 'listChecks' },
      { to: '/admin/exams', label: 'Exams', icon: 'presentation' },
      { to: '/admin/report-cards', label: 'Report Cards', icon: 'scrollText' },
      { to: '/admin/learning-resources', label: 'Learning Resources', icon: 'bookOpen' },
      { to: '/admin/ai-tools', label: 'AI Tools', icon: 'bot' }
    ]
  },
  {
    label: 'Campus',
    items: [
      { to: '/admin/events', label: 'Events', icon: 'calendar' },
      { to: '/admin/chat-monitor', label: 'Chat Monitor', icon: 'monitor' },
      { to: '/admin/discussion-moderation', label: 'Discussion Moderation', icon: 'comment' },
      { to: '/admin/family-portal', label: 'Family Portal', icon: 'usersRound' },
      { to: '/admin/polls', label: 'Polls', icon: 'poll' },
    ]
  },
  {
    label: 'Finance',
    items: [
      { to: '/admin/ads', label: 'Ads', icon: 'megaphone' }
      // Billing stays routed at /admin/billing but is not advertised while this
      // build is entered as a competition project; restore the link afterwards.
    ]
  },
  {
    label: 'Account',
    items: [
      { to: '/admin/settings', label: 'Settings', icon: 'settings' },
      { to: '/admin/profile', label: 'Me', icon: 'user', avatar: true }
    ]
  }
];

// The director also has oversight links into the two standalone staff
// workspaces. Those accounts get their own sidebars; this is only the director's
// way in to check on them.
//
// Cafeteria is deliberately NOT listed. Meal service is the cafeteria manager's
// own duty (server/src/auth/permissions.js keeps meals.* off the director role),
// so there is no read-only director path into /cafeteria. If that policy ever
// changes, add MEALS_VIEW to DIRECTOR_PERMISSIONS and a read-only branch in
// CafeteriaLayout together -- not the link alone.
const directorWorkspaces = {
  label: 'Workspaces',
  items: [
    { to: '/academics/dashboard', label: 'Academics Workspace', icon: 'layers', external: true },
    { to: '/registrar/dashboard', label: 'Registrar Workspace', icon: 'clipboardList', external: true }
  ]
};

export default function AdminLayout() {
  const { session } = useAuth();
  if (!session || session.portal !== 'admin') return <Navigate to="/" replace />;

  // This tree is the director's office. Academics, the registrar, the cafeteria
  // manager and teaching staff each have their own workspace, so they are sent
  // there instead of inheriting the director's sidebar.
  const isDirector = session.role === 'admin' || session.role === 'director';
  if (!isDirector) return <Navigate to={staffLanding(session)} replace />;

  // The director always gets both workspace links: which of their pages are open
  // to the director is decided inside each workspace by the academics and
  // registrar roles (see utils/oversight.js), not hidden from here.
  const groups = [...directorGroups, directorWorkspaces];

  return (
    <AppShell
      workspace="Director's office"
      groups={groups}
      logo={session.school_logo}
      notification={{
        endpoint: '/notifications/admin',
        markEndpoint: '/notifications/admin/mark_read',
        to: '/admin/notifications',
        linkBase: '/admin'
      }}
    />
  );
}
