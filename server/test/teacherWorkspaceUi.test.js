const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..', '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

const app = read('client/src/App.jsx');
const teacherLayout = read('client/src/components/teacher/TeacherLayout.jsx');
const adminLayout = read('client/src/components/admin/AdminLayout.jsx');
const rootRedirect = read('client/src/components/RootRedirect.jsx');
const portal = read('client/src/utils/portal.js');
const serverAuth = read('server/src/routes/auth.js');
const profile = read('client/src/pages/Profile.jsx');
const security = read('client/src/pages/Security.jsx');
const teacherDashboard = read('client/src/pages/teacher/Dashboard.jsx');
const teacherSchedule = read('client/src/pages/teacher/Schedule.jsx');
const teacherAbsence = read('client/src/pages/teacher/Absence.jsx');
const teacherExams = read('client/src/pages/teacher/Exams.jsx');
const teacherAssignments = read('client/src/pages/teacher/Assignments.jsx');
const teacherCss = read('client/src/pages/teacher/teacher.css');
const adminDashboard = read('client/src/pages/admin/Dashboard.jsx');

describe('Teacher workspace contract', () => {
  it('routes every teaching role to /teacher from every entry point', () => {
    assert.ok(rootRedirect.includes("case 'homeroom_teacher': return '/teacher';"));
    assert.ok(rootRedirect.includes("case 'subject_teacher': return '/teacher';"));
    assert.ok(portal.includes("if (session?.role === 'homeroom_teacher' || session?.role === 'subject_teacher') return '/teacher';"));
    assert.ok(serverAuth.includes("case 'homeroom_teacher': return '/teacher';"));
    assert.ok(serverAuth.includes("case 'subject_teacher': return '/teacher';"));
    assert.ok(profile.includes("homeroom_teacher: '/teacher/dashboard'"));
    assert.ok(profile.includes("subject_teacher: '/teacher/dashboard'"));
    assert.ok(security.includes("session.role === 'homeroom_teacher' || session.role === 'subject_teacher') return '/teacher/dashboard';"));
  });

  it('keeps /admin director-only and mounts the teaching tree outside it', () => {
    assert.ok(adminLayout.includes('if (!isDirector)'));
    assert.ok(!adminLayout.includes('homeroomGroups'));
    assert.ok(!adminLayout.includes('subjectGroups'));
    assert.ok(app.includes('<Route path="/teacher"'));
    assert.ok(app.includes('<Route path="dashboard" element={<TeacherDashboard />} />'));
    assert.ok(app.includes("import TeacherLayout from './components/teacher/TeacherLayout';"));
  });

  it('has only one teacher dashboard, so the restored design cannot drift back', () => {
    // The legacy admin/TeacherDashboard was unreachable after the /teacher tree
    // landed but still looked like a file someone could "fix" by mistake.
    assert.equal(fs.existsSync(path.join(root, 'client/src/pages/admin/TeacherDashboard.jsx')), false);
    assert.ok(!app.includes('pages/admin/TeacherDashboard'));
    assert.ok(adminDashboard.includes("import DirectorDashboard from './DirectorDashboard';"));
    assert.ok(adminDashboard.includes('return <DirectorDashboard />;'));
    assert.ok(app.includes("roles={['admin', 'director']}"), 'the /admin dashboard must stay director-only');
  });

  it('renders the teacher sidebar and its pages from /teacher', () => {
    assert.ok(teacherLayout.includes("if (role !== 'homeroom_teacher' && role !== 'subject_teacher')"));
    assert.ok(teacherLayout.includes("linkBase: '/teacher'"));
    for (const route of ['class-list', 'marks-entry', 'my-schedule', 'exams', 'practice-quizzes', 'assignments', 'events', 'ai-tools', 'chat', 'profile']) {
      assert.ok(teacherLayout.includes(`'/teacher/${route}'`), `teacher sidebar is missing /teacher/${route}`);
    }
    assert.ok(app.includes('<Route path="assignments" element={<TeacherAssignments />} />'));
    assert.ok(app.includes('<Route path="absence" element={<TeacherAbsence />} />'));
    assert.ok(app.includes('<Route path="my-schedule" element={<TeacherSchedule />} />'));
    assert.ok(app.includes('<Route path="exams" element={<TeacherExams />} />'));
    assert.ok(app.includes('<Route path="events" element={<AdminEvents />} />'));
  });

  it('gives teachers teacher-only versions of the pages they used to share', () => {
    assert.ok(app.includes("const TeacherDashboard = lazy(() => import('./pages/teacher/Dashboard'));"));
    assert.ok(app.includes("const TeacherAbsence = lazy(() => import('./pages/teacher/Absence'));"));
    assert.ok(app.includes("const TeacherSchedule = lazy(() => import('./pages/teacher/Schedule'));"));
    assert.ok(app.includes("const TeacherExams = lazy(() => import('./pages/teacher/Exams'));"));
    assert.ok(app.includes("const TeacherAssignments = lazy(() => import('./pages/teacher/Assignments'));"));

    // The dashboard reads the teacher-scoped overview, never the school-wide one.
    assert.ok(teacherDashboard.includes("api.get('/admin/teacher-dashboard')"));
    assert.ok(!teacherDashboard.includes("api.get('/admin/dashboard')"));
    assert.ok(!teacherDashboard.includes('School Analysis'));
    assert.ok(teacherDashboard.includes('Grading queue'));
    assert.ok(teacherDashboard.includes('Leave decisions'));

    assert.ok(teacherSchedule.includes('/admin/timetable/teacher/${encodeURIComponent(session.admin_id)}'));
    assert.ok(teacherSchedule.includes('Weekly timetable'));

    assert.ok(teacherAbsence.includes("api.get('/absence/all', { params: { scope: 'incoming' } })"));
    assert.ok(teacherAbsence.includes("api.get('/absence/my-requests')"));
    assert.ok(teacherAbsence.includes("api.post('/absence/staff-request'"));
    assert.ok(teacherAbsence.includes('/decision`'));

    assert.ok(teacherExams.includes("api.get('/admin/exams')"));
    assert.ok(teacherExams.includes("api.get('/admin/my-subjects')"));
    assert.ok(teacherExams.includes('/results-release'));

    assert.ok(teacherAssignments.includes("api.get('/features/assignments/admin')"));
    assert.ok(teacherAssignments.includes('/submissions'));
    assert.ok(teacherAssignments.includes('/grade`'));

    // Styles are imported by every page, so an empty/missing file would ship an
    // unstyled workspace. Check a few load-bearing selectors instead.
    for (const selector of ['.tw-hero', '.tw-stat-grid', '.tw-schedule-table', '.tw-form', '.tw-exam-card', '.tw-grade-row']) {
      assert.ok(teacherCss.includes(selector), `teacher.css is missing ${selector}`);
    }
    assert.ok(teacherCss.includes('prefers-reduced-motion: reduce'));
    assert.ok(teacherCss.includes('@media print'));
  });
});
