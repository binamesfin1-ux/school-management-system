const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, closeServer, request, login, baseUrl } = require('./helpers');

let ctx;

before(async () => {
  ctx = await startServer();
});

after(async () => {
  await closeServer();
});

test('student logs in and reaches dashboard', async () => {
  const s = await login('student', { schoolId: ctx.seeded.schoolId });
  assert.equal(s.status, 200);
  assert.equal(s.data.portal, 'student');
  assert.ok(s.cookie, 'expected a session cookie');

  const dash = await request('GET', '/api/student/dashboard', { cookie: s.cookie });
  assert.equal(dash.status, 200);
  assert.ok(Array.isArray(dash.data.upcomingExams), 'expected upcomingExams array');
  assert.ok(Array.isArray(dash.data.examProgress), 'expected examProgress array');
  assert.ok(Array.isArray(dash.data.events), 'expected events array');
  assert.equal(typeof dash.data.attendance.total, 'number');
  assert.ok('rate' in dash.data.attendance, 'expected attendance.rate');
});

test('suspended student is blocked on subsequent requests and /auth/me reflects it', async () => {
  // Grant student session first.
  const s = await login('student', { schoolId: ctx.seeded.schoolId });

  // Director suspends the student.
  const d = await login('admin', { schoolId: ctx.seeded.schoolId });
  const suspend = await request(
    'PUT',
    `/api/admin/students/${ctx.seeded.studentDocId}/suspend`,
    { cookie: d.cookie, body: { suspended: true, reason: 'Fee not paid' } }
  );
  assert.equal(suspend.status, 200);

  // Busy endpoint now returns 403 suspended.
  const blocked = await request('GET', '/api/student/dashboard', { cookie: s.cookie });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.suspended, true);
  assert.equal(blocked.data.reason, 'Fee not paid');

  // /auth/me reflects the current suspension state.
  const me = await request('GET', '/api/auth/me', { cookie: s.cookie });
  assert.equal(me.data.session.is_suspended, true);

  // Restore -> dashboard works again.
  const restore = await request(
    'PUT',
    `/api/admin/students/${ctx.seeded.studentDocId}/restore`,
    { cookie: d.cookie }
  );
  assert.equal(restore.status, 200);
  const ok = await request('GET', '/api/student/dashboard', { cookie: s.cookie });
  assert.equal(ok.status, 200);
});

test('/auth/me reports the live must-change-password flag', async () => {
  const { Student } = require('../src/models');
  const s = await login('student', { schoolId: ctx.seeded.schoolId });
  const filter = { schoolId: ctx.seeded.schoolId, studentId: ctx.seeded.studentId };

  // Seeded accounts do not need to change their password.
  const initial = await request('GET', '/api/auth/me', { cookie: s.cookie });
  assert.equal(initial.data.session.must_change_password, false);

  // An admin reset flips the stored flag; a restored session must see it
  // immediately rather than trusting the (now stale) token.
  await Student.updateOne(filter, { mustChangePassword: true });
  const forced = await request('GET', '/api/auth/me', { cookie: s.cookie });
  assert.equal(forced.data.session.must_change_password, true);

  await Student.updateOne(filter, { mustChangePassword: false });
  const cleared = await request('GET', '/api/auth/me', { cookie: s.cookie });
  assert.equal(cleared.data.session.must_change_password, false);
});

test('/auth/me restores a session from a bearer token without a cookie', async () => {
  // Cross-origin frontends cannot send the SameSite=Lax cookie on XHR, so the
  // Authorization header must be enough to restore the session after reload.
  const d = await login('admin', { schoolId: ctx.seeded.schoolId });
  const res = await fetch(`${baseUrl()}/api/auth/me`, {
    headers: { Authorization: `Bearer ${d.data.token}` }
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.loggedIn, true);
  assert.equal(body.session.portal, 'admin');
  assert.equal(body.session.school_id, ctx.seeded.schoolId);
  assert.equal(body.session.role, 'admin');
});

test('login with wrong password is rejected', async () => {
  const bad = await request('POST', '/api/auth/login', {
    body: { schoolId: ctx.seeded.schoolId, username: 'STU1001', password: 'wrongpass' }
  });
  assert.equal(bad.status, 400);
});
