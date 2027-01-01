const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..', '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

const dashboard = read('client/src/pages/admin/Dashboard.jsx');
const directorPage = read('client/src/pages/admin/DirectorDashboard.jsx');
const teacherPage = read('client/src/pages/teacher/Dashboard.jsx');
const css = read('client/src/pages/admin/DirectorDashboard.css');
const adminRoute = read('server/src/routes/admin.js');
const app = read('client/src/App.jsx');

describe('Director dashboard UI contracts', () => {
  it('keeps the existing /admin/dashboard route and splits director from teacher work', () => {
    assert.match(app, /const AdminDashboard = lazy\(\(\) => import\('\.\/pages\/admin\/Dashboard'\)\)/);
    assert.match(app, /<Route path="dashboard" element=\{<RoleRoute roles=\{\['admin', 'director'\]\}><AdminDashboard \/><\/RoleRoute>\} \/>/);
    // The teacher dashboard lives once, under its own /teacher workspace. The
    // admin dashboard is director-only, so the legacy copy has no way back.
    assert.match(dashboard, /import DirectorDashboard from '\.\/DirectorDashboard';/);
    assert.match(dashboard, /<DirectorDashboard \/>/);
    assert.doesNotMatch(dashboard, /TeacherDashboard/);
    assert.ok(!app.includes('pages/admin/TeacherDashboard'));
    assert.match(app, /<Route path="dashboard" element=\{<TeacherDashboard \/>\} \/>/);
  });

  it('loads the real director dashboard endpoint and renders only returned data', () => {
    assert.match(directorPage, /api\.get\('\/admin\/dashboard'\)/);
    assert.match(directorPage, /const overview = data\.director;/);
    assert.match(directorPage, /const \{ metrics, attendance, queues, recentActivity, upcomingExams, enrollmentByGrade, staffByRole \} = overview;/);
    assert.match(directorPage, /metrics\.students/);
    assert.match(directorPage, /attendance\.recorded/);
    assert.match(directorPage, /queues\.total/);
    assert.match(directorPage, /recentActivity\.length/);
    assert.match(directorPage, /upcomingExams\.length/);
    assert.match(directorPage, /enrollmentByGrade\.length/);
    assert.match(directorPage, /staffRoles\.length/);
    assert.doesNotMatch(directorPage, /Math\.random|mockData|fakeData|sampleData/i);
    assert.match(directorPage, /analysis\?\.subjectAverages/);
    assert.match(directorPage, /analysis\?\.topSchool/);
    assert.match(directorPage, /analysis\?\.markCount/);
    // Date-only leave values must stay on the local calendar rather than shift
    // a day through UTC parsing.
    assert.match(directorPage, /function parseDate/);
    assert.match(directorPage, /\^\\d\{4\}-\\d\{2\}-\\d\{2\}\$/);
    // "Today" comes from the server's school day, not the browser clock.
    assert.match(directorPage, /todayLabel\(overview\.schoolDay\)/);
  });

  it('shows loading, refresh, error, empty and success states', () => {
    assert.match(directorPage, /function LoadingSkeleton/);
    assert.match(directorPage, /aria-busy="true"/);
    assert.match(directorPage, /role="alert"/);
    assert.match(directorPage, /Try again/);
    assert.match(directorPage, /Could not refresh the overview/);
    assert.match(directorPage, /Nothing waiting\./);
    assert.match(directorPage, /No exams scheduled/);
    assert.match(directorPage, /No enrolled students yet/);
    assert.match(directorPage, /No active staff accounts/);
    assert.match(directorPage, /No marks recorded yet/);
    assert.match(directorPage, /Academic analysis unavailable/);
    assert.match(directorPage, /No activity recorded yet/);
    assert.match(directorPage, /Register not marked yet/);
  });

  it('links every queue and action to the real existing screen', () => {
    for (const route of [
      '/admin/absence',
      '/admin/transfers',
      '/admin/report-cards',
      '/admin/students',
      '/admin/teachers',
      '/admin/analytics-report',
      '/admin/exams',
      '/admin/activity',
      '/admin/attendance',
      '/admin/teacher-add'
    ]) {
      assert.ok(directorPage.includes(route), `missing link to ${route}`);
    }
    // The director can read the roster but enrollment belongs to the registrar.
    assert.ok(!directorPage.includes('/admin/student-add'));
  });

  it('stays read-only and never opens a second decision or upload channel', () => {
    assert.doesNotMatch(directorPage, /api\.post|api\.put|api\.patch|api\.delete/);
    assert.doesNotMatch(directorPage, /\/decide|\/approve|\/reject/);
    assert.doesNotMatch(directorPage, /filePath|\/uploads\/absence/);
    assert.doesNotMatch(directorPage, /new WebSocket|WebSocket\(/);
  });

  it('keeps the teacher dashboard intact in the /teacher workspace', () => {
    assert.match(teacherPage, /api\.get\('\/admin\/teacher-dashboard'\)/);
    assert.match(teacherPage, /const QUICK_ACTIONS =/);
    assert.match(teacherPage, /'my-schedule'/);
    assert.match(teacherPage, /'marks-entry'/);
    assert.match(teacherPage, /'absence'/);
    assert.match(teacherPage, /className="[^"]*tw-/);
    assert.match(teacherPage, /import '\.\/teacher\.css';/);
  });

  it('serves director data only after the live-role check, without changing the teacher response', () => {
    assert.match(adminRoute, /async function loadDirectorDashboard\(req/);
    assert.match(adminRoute, /if \(isDirector\(req\.session\)\)/);
    assert.match(adminRoute, /if \(director\) payload\.director = director;/);
    assert.match(adminRoute, /const payload = \{ students, subjects, marks, exams, academicYear, role: req\.session\.role, analysis \};/);
    assert.match(adminRoute, /sourceSchoolId: schoolId, status: 'pending'/);
    assert.match(adminRoute, /staffRequesterId: \{ \$ne: '' \}/);
    assert.match(adminRoute, /requestedById: \{ \$ne: directorId \}/);
    assert.match(adminRoute, /requesterId: \{ \$ne: directorId \}/);
    assert.match(adminRoute, /schoolId: schoolObjectId/);
    assert.match(adminRoute, /scheduledStart: \{ \$gt: new Date\(\) \}/);
    assert.doesNotMatch(adminRoute, /Math\.random/);
  });

  it('has responsive, keyboard and reduced-motion treatment', () => {
    assert.match(css, /@media \(max-width: 980px\)/);
    assert.match(css, /@media \(max-width: 720px\)/);
    assert.match(css, /@media \(max-width: 520px\)/);
    assert.match(css, /prefers-reduced-motion: reduce/);
    assert.match(css, /:focus-visible/);
    assert.match(css, /\.dd-grid-top/);
    assert.match(css, /\.dd-skeleton/);
    assert.doesNotMatch(css, /position:\s*fixed/);
  });
});
