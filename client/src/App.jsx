import { lazy, Suspense, useEffect, useState } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from './context/AuthContext';
import { activeExamRedirect, getActiveExamPath, onActiveExamChange } from './utils/examShell';
import { trackAppLoading } from './utils/appLoading';

import Welcome from './pages/Welcome';
import Developer from './pages/Developer';
import UnifiedLogin from './pages/Login';
import ForgotPassword from './pages/ForgotPassword';
const SuperAdminChangePassword = lazy(() => import('./pages/superadmin/ChangePassword'));
import Register from './pages/public/Register';
const ApplicantPortal = lazy(() => import('./pages/applicant/Portal'));
const AccountSecurity = lazy(() => import('./pages/Security'));

import RootRedirect, { staffLanding } from './components/RootRedirect';
const StudentDashboard = lazy(() => import('./pages/student/Dashboard'));
const StudentConnect = lazy(() => import('./pages/student/Connect'));
const StudentChangePassword = lazy(() => import('./pages/student/ChangePassword'));
const StudentExams = lazy(() => import('./pages/student/Exams'));
const StudentExamSession = lazy(() => import('./pages/student/ExamSession'));
const StudentExamResult = lazy(() => import('./pages/student/ExamResult'));
const StudentLearning = lazy(() => import('./pages/student/Learning'));
const StudentAcademicPlanner = lazy(() => import('./pages/student/planner/AcademicPlanner'));
const StudentPracticeQuiz = lazy(() => import('./pages/student/PracticeQuiz'));
const StudentDiscussion = lazy(() => import('./pages/student/Discussion'));
const StudentRatings = lazy(() => import('./pages/student/Ratings'));
const StudentBehavior = lazy(() => import('./pages/student/Behavior'));
const StudentProfile = lazy(() => import('./pages/student/Profile'));
const StudentReportCard = lazy(() => import('./pages/student/ReportCard'));
const StudentAttendance = lazy(() => import('./pages/student/Attendance'));
const StudentTimetable = lazy(() => import('./pages/student/Timetable'));
const StudentAssignments = lazy(() => import('./pages/student/Assignments'));
const StudentCalendar = lazy(() => import('./pages/student/Calendar'));
const StudentAnalytics = lazy(() => import('./pages/student/Analytics'));
const StudentSubjectAnalytics = lazy(() => import('./pages/student/SubjectAnalytics'));
const StudentNewLeave = lazy(() => import('./pages/student/NewLeave'));
const StudentAiTutor = lazy(() => import('./pages/student/AiTutor'));
const StudentCommunityPolicy = lazy(() => import('./pages/student/CommunityPolicy'));
const StudentSuspended = lazy(() => import('./pages/student/Suspended'));
const PublicReportVerify = lazy(() => import('./pages/PublicReportVerify'));
import StudentLayout from './components/student/StudentLayout';

// Shared Profile page for every portal that does not ship its own (students
// keep the fuller pages/student/Profile).
const StaffProfile = lazy(() => import('./pages/Profile'));

import AdminLayout from './components/admin/AdminLayout';
const AdminDashboard = lazy(() => import('./pages/admin/Dashboard'));
const AdminStudents = lazy(() => import('./pages/admin/Students'));
const AdminStudentAdd = lazy(() => import('./pages/admin/StudentAdd'));
const AdminStudentEdit = lazy(() => import('./pages/admin/StudentEdit'));
const AdminStudentMarks = lazy(() => import('./pages/admin/StudentMarks'));
const AdminClassList = lazy(() => import('./pages/admin/ClassList'));
const AdminMarksEntry = lazy(() => import('./pages/admin/MarksEntry'));
const AdminTeachers = lazy(() => import('./pages/admin/Teachers'));
const AdminTeacherAdd = lazy(() => import('./pages/admin/TeacherAdd'));
const AdminTeacherEdit = lazy(() => import('./pages/admin/TeacherEdit'));
const AdminTeacherProfile = lazy(() => import('./pages/admin/TeacherProfile'));
const AdminStaffCategories = lazy(() => import('./pages/admin/StaffCategories'));
const AdminSubjects = lazy(() => import('./pages/admin/Subjects'));
const AdminExams = lazy(() => import('./pages/admin/Exams'));
const AdminPracticeQuizzes = lazy(() => import('./pages/admin/PracticeQuizzes'));
const AdminExamQuestions = lazy(() => import('./pages/admin/ExamQuestions'));
const AdminExamResults = lazy(() => import('./pages/admin/exams/ExamResultsPremium'));
const AdminExamLive = lazy(() => import('./pages/admin/exams/ExamCommandCenter'));
const AdminExamAnalytics = lazy(() => import('./pages/admin/ExamAnalytics'));
const AdminExamCommandCenter = lazy(() => import('./pages/admin/exams/ExamCommandCenter'));
const StudentExamHistory = lazy(() => import('./pages/student/ExamHistory'));
const AdminBehavior = lazy(() => import('./pages/admin/Behavior'));
const AdminReportCards = lazy(() => import('./pages/admin/ReportCards'));
const AdminAttendance = lazy(() => import('./pages/admin/Attendance'));
const AdminTimetable = lazy(() => import('./pages/admin/Timetable'));
const AdminMySchedule = lazy(() => import('./pages/admin/MySchedule'));
const AdminAssignments = lazy(() => import('./pages/admin/Assignments'));
const AdminEvents = lazy(() => import('./pages/admin/Events'));
const AdminSendWarning = lazy(() => import('./pages/admin/SendWarning'));
const AdminChatMonitor = lazy(() => import('./pages/admin/ChatMonitor'));
const StaffChat = lazy(() => import('./pages/admin/Chat'));
const AdminLearningResources = lazy(() => import('./pages/admin/LearningResources'));
const AdminDiscussionModeration = lazy(() => import('./pages/admin/DiscussionModeration'));
const AdminRatingCriteria = lazy(() => import('./pages/admin/RatingCriteria'));
const AdminMyRatings = lazy(() => import('./pages/admin/MyRatings'));
const AdminSettings = lazy(() => import('./pages/admin/Settings'));
const AdminExport = lazy(() => import('./pages/admin/Export'));
const AdminActivityLog = lazy(() => import('./pages/admin/ActivityLog'));
const MealStation = lazy(() => import('./pages/admin/MealStation'));
const IdCards = lazy(() => import('./pages/admin/IdCards'));
const AdminAds = lazy(() => import('./pages/admin/Ads'));
const AdminBnexus = lazy(() => import('./pages/admin/Bnexus'));
const AdminAiTools = lazy(() => import('./pages/admin/AITools'));
const AdminAnalyticsReport = lazy(() => import('./pages/admin/AnalyticsReport'));
const AdminProctorReport = lazy(() => import('./pages/admin/ProctorReport'));
const AdminPolls = lazy(() => import('./pages/admin/Polls'));
const AdminBilling = lazy(() => import('./pages/admin/Billing'));
const AdminFamilyPortal = lazy(() => import('./pages/admin/FamilyPortal'));
// Full-height family conversations workspace. The portal page links here; it
// reuses the same staff thread endpoints, so both views stay in sync.
const AdminFamilyChat = lazy(() => import('./pages/admin/FamilyChat'));
const AdminAbsence = lazy(() => import('./pages/admin/AbsenceManage'));
// Teaching workspace. The teacher tree mirrors the shared staff pages but keeps
// its own dashboard, schedule, exams, assignments and leave screens, so a
// teaching account never opens the director's school-wide versions.
import TeacherLayout from './components/teacher/TeacherLayout';
const TeacherDashboard = lazy(() => import('./pages/teacher/Dashboard'));
const TeacherAssignments = lazy(() => import('./pages/teacher/Assignments'));
const TeacherSchedule = lazy(() => import('./pages/teacher/Schedule'));
const TeacherAbsence = lazy(() => import('./pages/teacher/Absence'));
const TeacherExams = lazy(() => import('./pages/teacher/Exams'));
import AcademicsLayout from './components/academics/AcademicsLayout';
const AcademicsDashboard = lazy(() => import('./pages/academics/Dashboard'));
const AcademicStructure = lazy(() => import('./pages/academics/Structure'));
const AcademicsCoverage = lazy(() => import('./pages/academics/Coverage'));
const ExamSchedule = lazy(() => import('./pages/academics/ExamSchedule'));
import RegistrarLayout from './components/registrar/RegistrarLayout';
const RegistrarDashboard = lazy(() => import('./pages/registrar/Dashboard'));
const RegistrarAdmissions = lazy(() => import('./pages/registrar/Admissions'));
const RegistrarTransfers = lazy(() => import('./pages/registrar/Transfers'));
const RegistrarPaymentSettings = lazy(() => import('./pages/registrar/PaymentSettings'));
import CafeteriaLayout from './components/cafeteria/CafeteriaLayout';

import ParentLayout from './components/parent/ParentLayout';
import SuperAdminLayout from './components/superadmin/SuperAdminLayout';
const ParentDashboard = lazy(() => import('./pages/parent/Dashboard'));
const ParentMessages = lazy(() => import('./pages/parent/Messages'));
const ParentAnalytics = lazy(() => import('./pages/parent/Analytics'));
const ParentReports = lazy(() => import('./pages/parent/Reports'));
const ParentAttentionReports = lazy(() => import('./pages/parent/AttentionReports'));
const ParentAbsence = lazy(() => import('./pages/parent/Absence'));
const ParentChangePassword = lazy(() => import('./pages/parent/ChangePassword'));

const StudentPolls = lazy(() => import('./pages/student/Polls'));

const SuperAdminDashboard = lazy(() => import('./pages/superadmin/Dashboard'));
const SuperAdminActivity = lazy(() => import('./pages/superadmin/Activity'));
const SuperAdminSchools = lazy(() => import('./pages/superadmin/SchoolRegistry'));
const SuperAdminDirectors = lazy(() => import('./pages/superadmin/DirectorAssignments'));
const SuperAdminHealth = lazy(() => import('./pages/superadmin/SystemHealth'));
const SuperAdminIntegrations = lazy(() => import('./pages/superadmin/Integrations'));
const SuperAdminIncidents = lazy(() => import('./pages/superadmin/Incidents'));
const SuperAdminAnnouncements = lazy(() => import('./pages/superadmin/Announcements'));
const SuperAdminSettings = lazy(() => import('./pages/superadmin/PlatformSettings'));
const SuperAdminConfigHistory = lazy(() => import('./pages/superadmin/ConfigHistory'));
const SuperAdminAccounts = lazy(() => import('./pages/superadmin/PlatformAccounts'));
const SuperAdminSecurity = lazy(() => import('./pages/superadmin/Security'));
const SuperAdminPayments = lazy(() => import('./pages/superadmin/Payments'));
import ErrorBoundary from './components/ErrorBoundary';
import NotificationCenter from './components/NotificationCenter';

function Protected({ children, allowed }) {
  const { session, loading } = useAuth();
  if (loading) return <div className="container mt-5 text-center text-muted">Loading...</div>;
  if (!session) return <Navigate to="/" replace />;
  if (allowed && !allowed.includes(session.portal)) return <Navigate to="/" replace />;
  return children;
}

// Guards a staff workspace by job role, not just by portal. The server still
// enforces the same rule, so this only avoids showing a page the user cannot use.
function RoleRoute({ children, roles }) {
  const { session } = useAuth();
  if (!session) return <Navigate to="/" replace />;
  if (roles && !roles.includes(session.role)) return <Navigate to={staffLanding(session)} replace />;
  return children;
}

// Portal pages are loaded on demand: each portal's bundle is only fetched once
// someone actually signs in to it. This keeps the initial download small.
function RouteFallback() {
  // Lazy route chunks report to the same corner indicator as API work.
  useEffect(() => trackAppLoading(), []);
  return (
    <div style={{ display: 'grid', placeItems: 'center', minHeight: '60vh' }}>
      <div className="spinner" aria-label="Loading" />
    </div>
  );
}

// While a paper is open the whole app is closed except for that paper. Outside
// a sitting every portal route loads normally, in the desktop shell and in a
// browser alike.
function ActiveExamGate({ children }) {
  const location = useLocation();
  const [lockedPath, setLockedPath] = useState(() => getActiveExamPath());

  useEffect(() => onActiveExamChange(() => setLockedPath(getActiveExamPath())), []);

  useEffect(() => {
    if (!lockedPath) return undefined;
    const onClick = (event) => {
      const anchor = event.target && typeof event.target.closest === 'function'
        ? event.target.closest('a[href]')
        : null;
      if (!anchor) return;
      try {
        const url = new URL(anchor.getAttribute('href'), window.location.href);
        if (url.origin === window.location.origin && !activeExamRedirect(url.pathname)) return;
      } catch {
        /* an unparseable link is blocked below */
      }
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [lockedPath]);

  const redirect = activeExamRedirect(location.pathname);
  if (redirect) return <Navigate to={redirect} replace />;
  return children;
}

export default function App() {
  return (
    <ErrorBoundary>
      <Suspense fallback={<RouteFallback />}>
      <ActiveExamGate>
      <Routes>
      <Route path="/" element={<RootRedirect />} />
      <Route path="/welcome" element={<Welcome />} />
      <Route path="/developer" element={<Developer />} />
      <Route path="/login" element={<UnifiedLogin />} />
      <Route path="/register" element={<Register />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      {/* Old emailed reset links no longer work; send visitors to the secure
          recovery flow so they can request a fresh one-time code. */}
      <Route path="/reset-password" element={<Navigate to="/forgot-password" replace />} />
      <Route path="/applicant" element={<Protected allowed={['applicant']}><ApplicantPortal /></Protected>} />
      <Route path="/security" element={<Protected allowed={['student', 'parent', 'admin', 'applicant', 'superadmin']}><AccountSecurity /></Protected>} />

      {/* One login page for every role. The old per-role entry points are kept
          as redirects so bookmarks and the landing page CTAs still work, but
          there is no longer a choice of "student vs admin vs owner". */}
      <Route path="/student/login" element={<Navigate to="/login" replace />} />
      <Route path="/admin/login" element={<Navigate to="/login" replace />} />

      {/* Public: reached by scanning the QR on a printed report. */}
      <Route path="/verify/report/:ref" element={<PublicReportVerify />} />


      {/* Student pages */}
      <Route path="/student" element={<Protected allowed={['student']}><StudentLayout /></Protected>}>
        <Route index element={<Navigate to="dashboard" replace />} />
        <Route path="dashboard" element={<StudentDashboard />} />
        <Route path="chat" element={<StudentConnect />} />
        <Route path="exams" element={<StudentExams />} />
        <Route path="exam-history" element={<StudentExamHistory />} />
        <Route path="learning" element={<StudentLearning />} />
        <Route path="academic-planner" element={<StudentAcademicPlanner />} />
        <Route path="study-planner" element={<Navigate to="academic-planner" replace />} />
        <Route path="practice-quiz" element={<StudentPracticeQuiz />} />
        <Route path="discussion" element={<StudentDiscussion />} />
        <Route path="ratings" element={<StudentRatings />} />
        <Route path="behavior" element={<StudentBehavior />} />
        <Route path="profile" element={<StudentProfile />} />
        <Route path="change-password" element={<StudentChangePassword />} />
        <Route path="report-card" element={<StudentReportCard />} />
        <Route path="attendance" element={<StudentAttendance />} />
        <Route path="timetable" element={<StudentTimetable />} />
        {/* Older exam-schedule notifications linked here before the schedule
            became a tab on the timetable page. Keep them working. */}
        <Route path="exam-schedule" element={<Navigate to="timetable?tab=exam" replace />} />
        <Route path="assignments" element={<StudentAssignments />} />
        <Route path="calendar" element={<StudentCalendar />} />
<Route path="analytics" element={<StudentAnalytics />} />
        {/* Per-subject breakdown used by the sidebar + parent analytics. */}
        <Route path="subject-analytics" element={<StudentSubjectAnalytics />} />
        <Route path="leave" element={<StudentNewLeave />} />
<Route path="polls" element={<StudentPolls />} />
        {/* BnexusAI chat lives inside AI Tools now; old bookmarks still work. */}
        <Route path="bnexus" element={<Navigate to="tutor" replace />} />
        <Route path="tutor" element={<StudentAiTutor />} />
        <Route path="community-policy" element={<StudentCommunityPolicy />} />
        <Route path="notifications" element={<NotificationCenter />} />
      </Route>
      <Route path="/student/exam-session/:examId" element={<Protected allowed={['student']}><StudentExamSession /></Protected>} />
      <Route path="/student/exam-result/:sessionId" element={<Protected allowed={['student']}><StudentExamResult /></Protected>} />
      <Route path="/student/suspended" element={<StudentSuspended />} />

      {/* Admin pages */}
      <Route path="/admin" element={<Protected allowed={['admin']}><AdminLayout /></Protected>}>
        <Route index element={<Navigate to="dashboard" replace />} />
        {/* Each staff workspace belongs to one role; typing the URL does not
            move somebody into another role's area. */}
        <Route path="dashboard" element={<RoleRoute roles={['admin', 'director']}><AdminDashboard /></RoleRoute>} />
        <Route path="students" element={<AdminStudents />} />
        <Route path="transfers" element={<RegistrarTransfers />} />
        <Route path="student-add" element={<AdminStudentAdd />} />
        <Route path="student-edit/:id" element={<AdminStudentEdit />} />
        <Route path="student-marks/:id" element={<AdminStudentMarks />} />
        <Route path="class-list" element={<AdminClassList />} />
        <Route path="marks-entry" element={<AdminMarksEntry />} />
<Route path="teachers" element={<AdminTeachers />} />
        <Route path="staff-categories" element={<AdminStaffCategories />} />
        <Route path="teacher-add" element={<AdminTeacherAdd />} />
<Route path="teacher-edit/:id" element={<AdminTeacherEdit />} />
        <Route path="teacher/:id" element={<AdminTeacherProfile />} />
        <Route path="subjects" element={<AdminSubjects />} />
        <Route path="exams" element={<AdminExams />} />
        <Route path="practice-quizzes" element={<AdminPracticeQuizzes />} />
        <Route path="exam-questions/:examId" element={<AdminExamQuestions />} />
        <Route path="exam-results/:examId" element={<AdminExamResults />} />
        <Route path="exam-live/:examId" element={<AdminExamLive />} />
        <Route path="exam-live" element={<AdminExamCommandCenter />} />
        <Route path="exam-command-center" element={<AdminExamCommandCenter />} />
        <Route path="exam-analytics/:examId" element={<AdminExamAnalytics />} />
        <Route path="print-class-results" element={<AdminExamCommandCenter />} />
        <Route path="report-cards" element={<AdminReportCards />} />
        {/* The exam gateway was retired from the director's tree; old bookmarks
            fall back to the dashboard instead of opening a removed screen. */}
        <Route path="exam-gateway" element={<Navigate to="dashboard" replace />} />
        <Route path="behavior" element={<AdminBehavior />} />
        <Route path="send-warning" element={<AdminSendWarning />} />
        <Route path="attendance" element={<AdminAttendance />} />
        <Route path="timetable" element={<AdminTimetable />} />
        <Route path="my-schedule" element={<AdminMySchedule />} />
        <Route path="assignments" element={<AdminAssignments />} />
        <Route path="events" element={<AdminEvents />} />
        <Route path="chat" element={<StaffChat />} />
        <Route path="chat-monitor" element={<AdminChatMonitor />} />
        <Route path="learning-resources" element={<AdminLearningResources />} />
        <Route path="discussion-moderation" element={<AdminDiscussionModeration />} />
        <Route path="rating-criteria" element={<AdminRatingCriteria />} />
        <Route path="my-ratings" element={<AdminMyRatings />} />
        {/* School Settings is the director's screen; typing the URL as a teacher
            redirects to their own landing page instead of rendering it. */}
        <Route path="settings" element={<RoleRoute roles={['admin', 'director']}><AdminSettings /></RoleRoute>} />
        <Route path="export" element={<AdminExport />} />
<Route path="activity" element={<AdminActivityLog />} />
        <Route path="ads" element={<AdminAds />} />
{/* BnexusAI chat now lives inside AI Tools; old bookmarks still work. The
              standalone page remains only for the Academics and Registrar
              workspaces, which reuse AdminBnexus below. */}
        <Route path="bnexus" element={<Navigate to="ai-tools" replace />} />
        <Route path="ai-tools" element={<AdminAiTools />} />
{/* Old in-tree paths kept working; both moved to standalone workspaces. */}
        <Route path="registrar" element={<Navigate to="/registrar/dashboard" replace />} />
        <Route path="analytics-report" element={<AdminAnalyticsReport />} />
        <Route path="proctor-report" element={<AdminProctorReport />} />
        <Route path="polls" element={<AdminPolls />} />
        <Route path="family-portal" element={<AdminFamilyPortal />} />
        <Route path="billing" element={<AdminBilling />} />
        <Route path="family-portal/chat" element={<AdminFamilyChat />} />
        <Route path="absence" element={<AdminAbsence />} />
        <Route path="academics" element={<Navigate to="/academics/dashboard" replace />} />
        <Route path="notifications" element={<NotificationCenter isAdmin />} />
<Route path="profile" element={<StaffProfile />} />
      </Route>

      {/* Teaching workspace — the homeroom and subject teachers' own tree. It
          is outside /admin so the director's sidebar, school-wide counters and
          management screens are never rendered for a teaching account. */}
      <Route path="/teacher" element={<Protected allowed={['admin']}><TeacherLayout /></Protected>}>
        <Route index element={<Navigate to="dashboard" replace />} />
        <Route path="dashboard" element={<TeacherDashboard />} />
        <Route path="class-list" element={<AdminClassList />} />
        <Route path="marks-entry" element={<AdminMarksEntry />} />
        <Route path="report-cards" element={<AdminReportCards />} />
        <Route path="attendance" element={<AdminAttendance />} />
        <Route path="absence" element={<TeacherAbsence />} />
        <Route path="my-schedule" element={<TeacherSchedule />} />
        <Route path="exams" element={<TeacherExams />} />
        <Route path="exam-questions/:examId" element={<AdminExamQuestions />} />
        <Route path="exam-results/:examId" element={<AdminExamResults />} />
        <Route path="exam-live/:examId" element={<AdminExamLive />} />
        <Route path="practice-quizzes" element={<AdminPracticeQuizzes />} />
        <Route path="assignments" element={<TeacherAssignments />} />
        <Route path="learning-resources" element={<AdminLearningResources />} />
        <Route path="ai-tools" element={<AdminAiTools />} />
        <Route path="student-marks/:id" element={<AdminStudentMarks />} />
        <Route path="chat" element={<StaffChat />} />
        <Route path="family-portal" element={<AdminFamilyPortal />} />
        <Route path="family-portal/chat" element={<AdminFamilyChat />} />
        <Route path="events" element={<AdminEvents />} />
        <Route path="notifications" element={<NotificationCenter isAdmin />} />
        <Route path="profile" element={<StaffProfile />} />
      </Route>

      {/* Academics workspace — the academic coordinator's own area. It reuses the
          shared staff pages but lives outside /admin so it can never be mistaken
          for the director's tree. */}
      <Route path="/academics" element={<Protected allowed={['admin']}><AcademicsLayout /></Protected>}>
        <Route index element={<Navigate to="dashboard" replace />} />
        <Route path="dashboard" element={<AcademicsDashboard />} />
        <Route path="structure" element={<AcademicStructure />} />
        <Route path="coverage" element={<AcademicsCoverage />} />
        <Route path="exam-schedule" element={<ExamSchedule />} />
        <Route path="subjects" element={<AdminSubjects />} />
        <Route path="students" element={<AdminStudents />} />
        {/* The coordinator edits placement from the roster; the server already
            allows that through placementEditorOnly, so the route must exist in
            this tree too. See client/src/pages/admin/Students.jsx. */}
        <Route path="student-edit/:id" element={<AdminStudentEdit />} />
        <Route path="teachers" element={<AdminTeachers />} />
        <Route path="staff-categories" element={<AdminStaffCategories />} />
        <Route path="teacher-add" element={<AdminTeacherAdd />} />
        <Route path="teacher-edit/:id" element={<AdminTeacherEdit />} />
        <Route path="teacher/:id" element={<AdminTeacherProfile />} />
        <Route path="student-marks/:id" element={<AdminStudentMarks />} />
        <Route path="class-list" element={<AdminClassList />} />
        <Route path="marks-entry" element={<AdminMarksEntry />} />
        <Route path="exams" element={<AdminExams />} />
        <Route path="practice-quizzes" element={<AdminPracticeQuizzes />} />
        <Route path="exam-questions/:examId" element={<AdminExamQuestions />} />
        <Route path="exam-results/:examId" element={<AdminExamResults />} />
        <Route path="exam-live/:examId" element={<AdminExamLive />} />
        <Route path="exam-live" element={<AdminExamCommandCenter />} />
        <Route path="exam-command-center" element={<AdminExamCommandCenter />} />
        <Route path="print-class-results" element={<AdminExamCommandCenter />} />
        <Route path="exam-analytics/:examId" element={<AdminExamAnalytics />} />
        <Route path="report-cards" element={<AdminReportCards />} />
        <Route path="analytics" element={<AdminAnalyticsReport />} />
        <Route path="proctor-report" element={<AdminProctorReport />} />
        <Route path="absence" element={<AdminAbsence />} />
        <Route path="attendance" element={<AdminAttendance />} />
        <Route path="timetable" element={<AdminTimetable />} />
        <Route path="learning-resources" element={<AdminLearningResources />} />
        <Route path="chat" element={<StaffChat />} />
        <Route path="chat-monitor" element={<AdminChatMonitor />} />
        <Route path="family-portal" element={<AdminFamilyPortal />} />
        <Route path="family-portal/chat" element={<AdminFamilyChat />} />
        <Route path="settings" element={<AdminSettings />} />
        <Route path="bnexus" element={<AdminBnexus />} />
        <Route path="ai-tools" element={<AdminAiTools />} />
        <Route path="notifications" element={<NotificationCenter isAdmin />} />
        <Route path="profile" element={<StaffProfile />} />
      </Route>

      {/* Registrar workspace — admissions only. No curriculum, no marks. */}
      <Route path="/registrar" element={<Protected allowed={['admin']}><RegistrarLayout /></Protected>}>
        <Route index element={<Navigate to="dashboard" replace />} />
        <Route path="dashboard" element={<RegistrarDashboard />} />
        <Route path="admissions" element={<RegistrarAdmissions />} />
        <Route path="payment-settings" element={<RegistrarPaymentSettings />} />
        <Route path="students" element={<AdminStudents />} />
        <Route path="transfers" element={<RegistrarTransfers />} />
        <Route path="student-add" element={<AdminStudentAdd />} />
        <Route path="student-edit/:id" element={<AdminStudentEdit />} />
        <Route path="id-cards" element={<IdCards />} />
        <Route path="chat" element={<StaffChat />} />
        <Route path="family-portal" element={<AdminFamilyPortal />} />
        <Route path="family-portal/chat" element={<AdminFamilyChat />} />
        <Route path="polls" element={<AdminPolls />} />
        <Route path="absence" element={<AdminAbsence />} />
        <Route path="my-ratings" element={<AdminMyRatings />} />
        <Route path="bnexus" element={<AdminBnexus />} />
        <Route path="notifications" element={<NotificationCenter isAdmin />} />
        <Route path="profile" element={<StaffProfile />} />
      </Route>

      {/* Cafeteria workspace — the meal station. The cafeteria manager owns it;
          the director does not, so there is no oversight banner here. */}
      <Route path="/cafeteria" element={<Protected allowed={['admin']}><CafeteriaLayout /></Protected>}>
        <Route index element={<Navigate to="meal-station" replace />} />
<Route path="meal-station" element={<MealStation />} />
<Route path="notifications" element={<NotificationCenter isAdmin />} />
<Route path="profile" element={<StaffProfile />} />
      </Route>

      {/* Family / Parent pages */}
      <Route path="/parent" element={<Protected allowed={['parent']}><ParentLayout /></Protected>}>
        <Route index element={<Navigate to="dashboard" replace />} />
        <Route path="dashboard" element={<ParentDashboard />} />
        <Route path="messages" element={<ParentMessages />} />
        <Route path="analytics" element={<ParentAnalytics />} />
        <Route path="reports" element={<ParentReports />} />
        <Route path="attention-reports" element={<ParentAttentionReports />} />
        <Route path="absence" element={<ParentAbsence />} />
        <Route path="change-password" element={<ParentChangePassword />} />
<Route path="profile" element={<StaffProfile />} />
      </Route>

      {/* Superadmin — one layout so profile and password pages carry the same
          navigation the dashboard does. */}
      <Route path="/superadmin" element={<Protected allowed={['superadmin']}><SuperAdminLayout /></Protected>}>
        <Route path="payments" element={<SuperAdminPayments />} />
        <Route index element={<Navigate to="dashboard" replace />} />
        <Route path="dashboard" element={<SuperAdminDashboard />} />
        <Route path="schools" element={<SuperAdminSchools />} />
        <Route path="directors" element={<SuperAdminDirectors />} />
        <Route path="health" element={<SuperAdminHealth />} />
        <Route path="integrations" element={<SuperAdminIntegrations />} />
        <Route path="incidents" element={<SuperAdminIncidents />} />
        <Route path="announcements" element={<SuperAdminAnnouncements />} />
        <Route path="settings" element={<SuperAdminSettings />} />
        <Route path="config-history" element={<SuperAdminConfigHistory />} />
        <Route path="accounts" element={<SuperAdminAccounts />} />
        <Route path="security" element={<SuperAdminSecurity />} />
        <Route path="activity" element={<SuperAdminActivity />} />
        <Route path="profile" element={<StaffProfile />} />
        <Route path="change-password" element={<SuperAdminChangePassword />} />
      </Route>


<Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      </ActiveExamGate>
      </Suspense>
    </ErrorBoundary>
  );
}
