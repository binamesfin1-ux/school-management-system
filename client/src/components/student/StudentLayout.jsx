import { Navigate, Outlet } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import AppShell from '../shell/AppShell';
import CallSystem from '../CallSystem';
import ShellExitReporter from '../shell/ShellExitReporter';
import { examShellName, isExamShell } from '../../utils/examShell';

const groups = [
  {
    label: 'Overview',
    items: [
      { to: '/student/dashboard', label: 'Dashboard', icon: 'dashboard' },
      { to: '/student/calendar', label: 'Events', icon: 'calendar' },
      { to: '/student/timetable', label: 'Timetable', icon: 'clock' },
      { to: '/student/attendance', label: 'Attendance', icon: 'checkCircle' }
    ]
  },
  {
    label: 'Learning',
    items: [
      { to: '/student/learning', label: 'Learning', icon: 'bookOpen' },
      { to: '/student/exams', label: 'Exams', icon: 'fileText' },
      { to: '/student/academic-planner', label: 'Academic Planner', icon: 'sparkles' },
      { to: '/student/practice-quiz', label: 'Practice Quiz', icon: 'helpCircle' },
      { to: '/student/tutor', label: 'AI Tools', icon: 'bot' },
      { to: '/student/assignments', label: 'Assignments', icon: 'clipboardList' },
      { to: '/student/discussion', label: 'Discussion', icon: 'comment' }
    ]
  },
  {
    label: 'Progress',
    items: [
      { to: '/student/report-card', label: 'Report Card', icon: 'award' },
      { to: '/student/analytics', label: 'Analytics', icon: 'trend' }
    ]
  },
  {
    label: 'Campus',
    items: [
      { to: '/student/chat', label: 'Connect', icon: 'chat' },
      { to: '/student/polls', label: 'Polls', icon: 'poll' },
      { to: '/student/ratings', label: 'Vote & Rate', icon: 'star' }
    ]
  },
  {
    label: 'Leave',
    items: [
      { to: '/student/leave', label: 'Absence & Leave', icon: 'checkCircle' }
    ]
  },
  {
    label: 'Account',
    items: [{ to: '/student/profile', label: 'Me', icon: 'user', avatar: true }]
  }
];

export default function StudentLayout() {
  const { session } = useAuth();
  if (!session || session.portal !== 'student') return <Navigate to="/" replace />;

  return (
    <AppShell
      workspace={isExamShell ? examShellName : 'Student portal'}
      groups={groups}
      logo={session.school_logo}
      footer={!isExamShell}
      notification={{
        endpoint: '/notifications',
        markEndpoint: '/notifications/mark_read',
        to: '/student/notifications',
        linkBase: '/student'
      }}
    >
      <CallSystem>
        <ShellExitReporter />
        <Outlet />
      </CallSystem>
    </AppShell>
  );
}
