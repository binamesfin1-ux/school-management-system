import { Navigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { staffLanding } from '../RootRedirect';
import AppShell from '../shell/AppShell';

// Teaching staff have their own workspace under /teacher. They reuse the shared
// staff pages but no longer render the director's sidebar or live under /admin:
// the server still authorises each API call against the role matrix, so the
// split is presentation plus a shorter URL, not a new permission model.
const homeroomGroups = [
  {
    label: 'Overview',
    items: [
      { to: '/teacher/dashboard', label: 'Dashboard', icon: 'dashboard' }
    ]
  },
  {
    label: 'My class',
    items: [
      { to: '/teacher/class-list', label: 'Class List', icon: 'clipboard' },
      { to: '/teacher/marks-entry', label: 'Marks Entry', icon: 'clipboardList' },
      { to: '/teacher/report-cards', label: 'Report Cards', icon: 'scrollText' },
      { to: '/teacher/attendance', label: 'Attendance', icon: 'listChecks' },
      { to: '/teacher/absence', label: 'Leave & Absence', icon: 'calendarOff' }
    ]
  },
  {
    label: 'Teaching',
    items: [
      { to: '/teacher/my-schedule', label: 'My Schedule', icon: 'clock' },
      { to: '/teacher/exams', label: 'My Exams', icon: 'presentation' },
      { to: '/teacher/practice-quizzes', label: 'Practice Quizzes', icon: 'helpCircle' },
      { to: '/teacher/assignments', label: 'Assignments', icon: 'fileText' },
      { to: '/teacher/learning-resources', label: 'Learning Resources', icon: 'bookOpen' },
      { to: '/teacher/ai-tools', label: 'AI Tools', icon: 'bot' }
    ]
  },
  {
    label: 'Communication',
    items: [
      { to: '/teacher/chat', label: 'Messages', icon: 'chat' },
      { to: '/teacher/family-portal', label: 'Family Portal', icon: 'usersRound' },
      { to: '/teacher/events', label: 'Events', icon: 'calendar' }
    ]
  },
  {
    label: 'Account',
    items: [{ to: '/teacher/profile', label: 'Me', icon: 'user', avatar: true }]
  }
];

// Subject teachers reach question authoring from My Exams -> Questions, so the
// old bare "exam-questions" entry (which had no :examId and rendered a blank
// page) is gone.
const subjectGroups = [
  {
    label: 'Overview',
    items: [
      { to: '/teacher/dashboard', label: 'Dashboard', icon: 'dashboard' }
    ]
  },
  {
    label: 'Teaching',
    items: [
      { to: '/teacher/my-schedule', label: 'My Schedule', icon: 'clock' },
      { to: '/teacher/marks-entry', label: 'Marks Entry', icon: 'clipboardList' },
      { to: '/teacher/exams', label: 'My Exams', icon: 'presentation' },
      { to: '/teacher/practice-quizzes', label: 'Practice Quizzes', icon: 'helpCircle' },
      { to: '/teacher/assignments', label: 'Assignments', icon: 'fileText' },
      { to: '/teacher/learning-resources', label: 'Learning Resources', icon: 'bookOpen' },
      { to: '/teacher/ai-tools', label: 'AI Tools', icon: 'bot' }
    ]
  },
  {
    label: 'Communication',
    items: [
      { to: '/teacher/chat', label: 'Messages', icon: 'chat' },
      { to: '/teacher/family-portal', label: 'Family Portal', icon: 'usersRound' },
      { to: '/teacher/events', label: 'Events', icon: 'calendar' }
    ]
  },
  {
    label: 'Account',
    items: [{ to: '/teacher/profile', label: 'Me', icon: 'user', avatar: true }]
  }
];

export default function TeacherLayout() {
  const { session } = useAuth();
  if (!session || session.portal !== 'admin') return <Navigate to="/" replace />;

  const role = session.role;
  if (role !== 'homeroom_teacher' && role !== 'subject_teacher') {
    return <Navigate to={staffLanding(session)} replace />;
  }

  return (
    <AppShell
      workspace={role === 'homeroom_teacher' ? 'Homeroom' : 'Teaching'}
      groups={role === 'homeroom_teacher' ? homeroomGroups : subjectGroups}
      logo={session.school_logo}
      notification={{
        endpoint: '/notifications/admin',
        markEndpoint: '/notifications/admin/mark_read',
        to: '/teacher/notifications',
        linkBase: '/teacher'
      }}
    />
  );
}
