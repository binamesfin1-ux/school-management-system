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

// The academic coordinator's workspace. Deliberately its own layout and its own
// navigation: an academic account never renders the director's sidebar, and the
// /admin routes reject it server-side too.
// Exported so the coordinator's "Director access" panel (Overview page) can list
// exactly these entries.
export const academicsLinks = [
  { to: 'dashboard', label: 'Overview', icon: 'dashboard' },
  { to: 'structure', label: 'Academic Structure', icon: 'layers' },
  { to: 'subjects', label: 'Subjects', icon: 'book' },
  { to: 'coverage', label: 'Curriculum Coverage', icon: 'map' },
  { to: 'timetable', label: 'Class Timetable', icon: 'clock' },
  { to: 'exam-schedule', label: 'Exam Schedule', icon: 'calendar' },
  { to: 'students', label: 'Students', icon: 'users' },
  { to: 'teachers', label: 'School Workforce', icon: 'grad' },
  { to: 'staff-categories', label: 'Staff Categories', icon: 'tag' },
  { to: 'marks-entry', label: 'Marks Entry', icon: 'clipboardList' },
  { to: 'exams', label: 'Exams', icon: 'presentation' },
  { to: 'report-cards', label: 'Report Cards', icon: 'scrollText' },
  { to: 'practice-quizzes', label: 'Practice Quizzes', icon: 'helpCircle' },
  { to: 'analytics', label: 'Analytics', icon: 'trend' },
  { to: 'absence', label: 'Leave & Absence', icon: 'calendarOff' },
  { to: 'attendance', label: 'Attendance', icon: 'listChecks' },
  { to: 'learning-resources', label: 'Learning Resources', icon: 'bookOpen' },
  { to: 'chat', label: 'Messages', icon: 'chat' },
  { to: 'chat-monitor', label: 'Chat Monitor', icon: 'monitor' },
  { to: 'family-portal', label: 'Family Portal', icon: 'usersRound' },
  { to: 'settings', label: 'School Settings', icon: 'settings' },
  { to: 'profile', label: 'Me', icon: 'user', avatar: true },
  { to: 'bnexus', label: 'BnexusAI', icon: 'bot' }
];

const SECTIONS = {
  Overview: ['dashboard', 'analytics'],
  Curriculum: ['structure', 'subjects', 'coverage', 'timetable', 'exam-schedule'],
  People: ['students', 'teachers', 'staff-categories'],
  Grading: ['marks-entry', 'exams', 'practice-quizzes', 'report-cards'],
  Operations: ['absence', 'attendance', 'learning-resources', 'chat', 'chat-monitor', 'family-portal', 'bnexus'],
  Account: ['settings', 'profile']
};

export default function AcademicsLayout() {
  const { session } = useAuth();
  const location = useLocation();
  // Which pages the academic coordinator has opened to the director. Starts at
  // the server defaults so nothing unshared flashes past the director while the
  // real answer loads; the director's role is checked inside the effect because
  // the early returns below must stay below every hook.
  const [oversight, setOversight] = useState(OVERSIGHT_DEFAULTS.academics);

  useEffect(() => {
    if (session?.portal !== 'admin' || session?.role !== 'admin') return;
    api.get(oversightEndpoint('academics'))
      .then((res) => { if (res.data?.pages) setOversight(res.data.pages); })
      .catch(() => {});
  }, [session?.portal, session?.role]);

  if (!session || session.portal !== 'admin') return <Navigate to="/" replace />;
  // The director keeps oversight access to the academic workspace but is
  // read-only here; everyone else (teachers, registrar) is bounced to their own
  // landing page.
  const isDirector = session.role === 'admin';
  if (session.role !== 'academics' && !isDirector) {
    return <Navigate to="/" replace />;
  }

  // The director's navigation and the page itself follow the coordinator's
  // oversight map; the coordinator and the director's own tree are unaffected.
  const directorAllowed = (segment) => oversightAllows('academics', segment, oversight);
  const visible = academicsLinks.filter((l) => !isDirector || directorAllowed(l.to));
  const groups = buildGroups(visible, SECTIONS, '/academics');
  const segment = workspaceSegment(location.pathname);

  return (
    <AppShell
      workspace="Academics workspace"
      groups={groups}
      logo={session.school_logo}
      className="portal-root portal-academics"
      notification={{
        endpoint: '/notifications/admin',
        markEndpoint: '/notifications/admin/mark_read',
        to: '/academics/notifications',
        linkBase: '/academics'
      }}
    >
      {isDirector && (
        <div className="portal-readonly-banner">
          <strong>Read-only oversight.</strong> The academic coordinator chooses which pages of this
          workspace you can open, and only they can change the curriculum, grade scales or pass rules.
        </div>
      )}
      {isDirector && !directorAllowed(segment) ? (
        <div className="page fade-in">
          <div className="glass panel" style={{ textAlign: 'center', padding: '40px 24px' }}>
            <div className="panel-title">Not shared with the director</div>
            <p className="text-muted" style={{ maxWidth: 460, margin: '8px auto 0', fontSize: 13 }}>
              The academic office decides which pages the director can open in this workspace, and this
              one is turned off. Ask the academic coordinator to enable it from the Overview page under
              Director access.
            </p>
          </div>
        </div>
      ) : (
        <WorkspaceScopeProvider value="academics">
          <Outlet />
        </WorkspaceScopeProvider>
      )}
    </AppShell>
  );
}
