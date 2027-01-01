const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { startServer, closeServer, request, login } = require('./helpers');
const { __resetAllLimiters } = require('../src/middleware/rateLimit');

// The single most important guarantee of the Owner Portal: the platform owner
// administers the PLATFORM, not any school. That separation must be enforced by
// the backend, not by hiding nav links.
//
// Every case below signs in as a genuine platform owner and then calls an
// ordinary school-management endpoint directly -- exactly what someone would do
// with a forged or hand-rolled client. The owner portal is a different portal
// (portal === 'superadmin'), so the school guards (requireAdmin / requireStudent
// / requireParent) refuse it on the portal check before any role logic runs.
//
// These tests exist so a future change cannot quietly widen a school guard to
// accept `superadmin` and turn the owner into a de-facto school administrator.

let ctx;
let Assignment, TimetableEntry, Attendance, Student;

before(async () => {
  ctx = await startServer();
  ({ Assignment, TimetableEntry, Attendance, Student } = require('../src/models'));
});

after(async () => {
  await closeServer();
});

async function ownerCookie() {
  const { SuperAdmin } = require('../src/models');
  await SuperAdmin.deleteMany({});
  await SuperAdmin.create({
    username: 'owner_sep',
    passwordHash: await bcrypt.hash('ownerpass123', 10),
    mustChangePassword: false
  });
  __resetAllLimiters();
  const res = await request('POST', '/api/auth/superadmin/login', {
    body: { username: 'owner_sep', password: 'ownerpass123' }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.cookie;
}

const schoolId = () => ctx.seeded.schoolId;

// A matrix of school-management writes the owner must never reach. Each entry is
// a real endpoint a school role uses day to day.
const SCHOOL_WRITES = [
  ['POST', '/api/features/assignments', { title: 'Owner cannot set this', gradeLevel: 11 }],
  ['POST', '/api/features/timetable', { gradeLevel: 11, section: 'A', day: 1, period: 1, subjectName: 'Hack' }],
  ['POST', '/api/features/events', { title: 'Owner event', date: '2030-01-01' }],
  ['POST', '/api/features/attendance/mark', { date: '2026-03-02', records: [] }],
  ['POST', '/api/academic/years', { name: 'Owner Year' }]
];

for (const [method, route, body] of SCHOOL_WRITES) {
  test(`the platform owner cannot call ${method} ${route}`, async () => {
    const cookie = await ownerCookie();
    const res = await request(method, route, { cookie, body });
    // 403 (known identity, wrong privilege) rather than 401: the owner's session
    // is perfectly valid, they are simply not school staff.
    assert.equal(res.status, 403, `${method} ${route} answered ${res.status}: ${JSON.stringify(res.data)}`);
  });
}

test('the platform owner cannot read or write school student records', async () => {
  const cookie = await ownerCookie();

  const list = await request('GET', '/api/admin/students', { cookie });
  assert.equal(list.status, 403, JSON.stringify(list.data));

  // Nothing may have been written by any of the refused calls above.
  assert.equal(await Assignment.countDocuments({ title: 'Owner cannot set this' }), 0);
  assert.equal(await TimetableEntry.countDocuments({ subjectName: 'Hack' }), 0);
  assert.equal(await Attendance.countDocuments({}), 0);
});

test('the platform owner cannot reach the student or parent portals', async () => {
  const cookie = await ownerCookie();
  // The student/parent guards answer 401 rather than 403: they do not recognise
  // the caller as an authenticated user of that portal at all, so the session
  // must be re-established -- it is never a legitimate parent/student session.
  assert.equal((await request('GET', '/api/student/dashboard', { cookie })).status, 401);
  assert.equal((await request('GET', '/api/family/children', { cookie })).status, 401);
});

test('the platform owner cannot start an exam session or edit a student profile', async () => {
  const cookie = await ownerCookie();
  const start = await request('POST', '/api/student/not-a-real-exam/start', { cookie });
  assert.equal(start.status, 401, JSON.stringify(start.data));
  const profile = await request('PUT', '/api/student/profile', { cookie, body: { fullName: 'Hacked' } });
  assert.equal(profile.status, 401, JSON.stringify(profile.data));
});

// The reverse direction: a school role must not climb into the platform layer.

test('a school director cannot reach owner-only platform endpoints', async () => {
  const director = await login('director', { schoolId: schoolId() });
  assert.equal(director.status, 200, JSON.stringify(director.data));

  assert.equal((await request('GET', '/api/superadmin/stats', { cookie: director.cookie })).status, 403);
  assert.equal((await request('GET', '/api/superadmin/schools', { cookie: director.cookie })).status, 403);
  assert.equal((await request('POST', '/api/superadmin/school', {
    cookie: director.cookie, body: { name: 'Director-made school' }
  })).status, 403);
});

test('a student cannot reach owner-only platform endpoints', async () => {
  const student = await login('student', { schoolId: schoolId() });
  assert.equal(student.status, 200, JSON.stringify(student.data));
  assert.equal((await request('GET', '/api/superadmin/stats', { cookie: student.cookie })).status, 403);
});

test('an anonymous caller is refused on the owner endpoints', async () => {
  assert.equal((await request('GET', '/api/superadmin/schools')).status, 401);
  assert.equal((await request('POST', '/api/superadmin/school', { body: { name: 'x' } })).status, 401);
});

// And the boundary must not have broken the school layer for real school staff.

test('the school layer still works for its own roles', async () => {
  const director = await login('director', { schoolId: schoolId() });
  const assignments = await request('GET', '/api/features/assignments/admin', { cookie: director.cookie });
  assert.equal(assignments.status, 200, JSON.stringify(assignments.data));

  const registrar = await login('registrar', { schoolId: schoolId() });
  // Registrar keeps admissions but is still refused the curriculum -- the two
  // school roles remain distinct.
  const tt = await request('POST', '/api/features/timetable', {
    cookie: registrar.cookie,
    body: { gradeLevel: 11, section: 'A', day: 1, period: 1, subjectName: 'Registrar attempt' }
  });
  assert.equal(tt.status, 403);
  assert.ok(Student);
});
