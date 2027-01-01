const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { startServer, closeServer, request } = require('./helpers');
const { __resetAllLimiters } = require('../src/middleware/rateLimit');

let School, Admin, Student, AuditLog, SuperAdmin;

before(async () => {
  await startServer();
  ({ School, Admin, Student, AuditLog, SuperAdmin } = require('../src/models'));
});

after(async () => {
  await closeServer();
});

beforeEach(async () => {
  __resetAllLimiters();
  await Promise.all([
    SuperAdmin.deleteMany({}),
    AuditLog.deleteMany({}),
    School.deleteMany({}),
    Admin.deleteMany({}),
    Student.deleteMany({})
  ]);
});

async function makeOwner(username = 'owner') {
  const owner = await SuperAdmin.create({
    username,
    passwordHash: await bcrypt.hash('ownerpass123', 10),
    mustChangePassword: false
  });
  const res = await request('POST', '/api/auth/superadmin/login', {
    body: { username, password: 'ownerpass123' }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return { owner, cookie: res.cookie };
}

async function makeSchool(name = 'Riverside Academy') {
  return School.create({ name });
}

// The audit trail was written in ~10 places but nothing could ever read it back.

test('platform owner reads the cross-school audit trail', async () => {
  const { cookie } = await makeOwner();
  await makeSchool();

  await request('POST', '/api/superadmin/school', {
    cookie,
    body: { name: 'Trail School A' }
  });

  const res = await request('GET', '/api/superadmin/audit', { cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.ok(Array.isArray(res.data.entries));
  assert.ok(res.data.entries.length >= 1, 'expected at least the school_create entry');
  assert.ok(res.data.entries.every((e) => e.schoolName !== undefined), 'schoolName must be resolved');
});

test('creating a school, director, and deleting a school are all audited', async () => {
  const { owner, cookie } = await makeOwner();

  const created = await request('POST', '/api/superadmin/school', {
    cookie,
    body: { name: 'Audited School' }
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const schoolId = created.data.school._id;

  const director = await request('POST', '/api/superadmin/director', {
    cookie,
    body: { schoolId, username: 'dir1', fullName: 'Dir One', password: 'director123' }
  });
  assert.equal(director.status, 200, JSON.stringify(director.data));

  const del = await request('DELETE', `/api/superadmin/school/${schoolId}`, { cookie, body: { confirm: true } });
  assert.equal(del.status, 200, JSON.stringify(del.data));

  const res = await request('GET', '/api/superadmin/audit', { cookie });
  const actions = res.data.entries.map((e) => e.action);
  assert.ok(actions.includes('school_create'), `missing school_create in ${actions}`);
  assert.ok(actions.includes('director_create'), `missing director_create in ${actions}`);
  assert.ok(actions.includes('school_delete'), `missing school_delete in ${actions}`);

  // Owner actions must be attributable to the owner, not to a school director.
  const deleteEntry = res.data.entries.find((e) => e.action === 'school_delete');
  assert.equal(deleteEntry.actorType, 'superadmin');
  assert.equal(String(deleteEntry.actorId), String(owner._id));
  // The name is captured before the row is gone, so the trail stays readable.
  assert.equal(deleteEntry.details.name, 'Audited School');
});

test('suspending and reactivating a school are audited', async () => {
  const { cookie } = await makeOwner();
  const school = await makeSchool();

  assert.equal((await request('POST', `/api/superadmin/schools/${school._id}/suspend`, {
    cookie, body: { reason: 'non-payment' }
  })).status, 200);

  assert.equal((await request('POST', `/api/superadmin/schools/${school._id}/reactivate`, { cookie })).status, 200);

  const res = await request('GET', '/api/superadmin/audit', { cookie });
  const actions = res.data.entries.map((e) => e.action);
  assert.ok(actions.includes('school_suspended'));
  assert.ok(actions.includes('school_reactivated'));

  const suspend = res.data.entries.find((e) => e.action === 'school_suspended');
  assert.equal(suspend.details.reason, 'non-payment');
});

test('audit trail can be filtered by action, actor and school', async () => {
  const { cookie } = await makeOwner();
  const a = await makeSchool('Alpha School');
  const b = await makeSchool('Beta School');

  await request('POST', '/api/superadmin/school', { cookie, body: { name: 'Gamma School' } });

  const byAction = await request('GET', '/api/superadmin/audit?action=school_suspended', { cookie });
  assert.equal(byAction.status, 200);
  assert.equal(byAction.data.entries.length, 0, 'nothing suspended yet');

  await request('POST', `/api/superadmin/schools/${a._id}/suspend`, { cookie, body: {} });
  await request('POST', `/api/superadmin/schools/${b._id}/suspend`, { cookie, body: {} });

  const suspended = await request('GET', '/api/superadmin/audit?action=school_suspended', { cookie });
  assert.equal(suspended.data.entries.length, 2);
  assert.ok(suspended.data.entries.every((e) => e.action === 'school_suspended'));

  const forSchool = await request('GET', `/api/superadmin/audit?schoolId=${a._id}`, { cookie });
  assert.equal(forSchool.data.entries.length, 1);
  assert.equal(forSchool.data.entries[0].schoolName, 'Alpha School');

  const byActor = await request('GET', '/api/superadmin/audit?actorType=superadmin', { cookie });
  assert.ok(byActor.data.entries.length >= 2);
  assert.ok(byActor.data.entries.every((e) => e.actorType === 'superadmin'));

  // The action vocabulary is returned so the UI can build a filter without
  // hard-coding the list.
  assert.ok(byActor.data.actions.includes('school_suspended'));
});

test('audit trail rejects unauthenticated and non-owner callers', async () => {
  assert.equal((await request('GET', '/api/superadmin/audit')).status, 401);

  // A school director must not be able to read the cross-school trail.
  const { School: S } = require('../src/models');
  const school = await makeSchool('Guarded School');
  await Admin.create({
    schoolId: school._id, username: 'dir_guard', fullName: 'Guarded Director',
    passwordHash: await bcrypt.hash('director123', 10), role: 'admin'
  });
  const login = await request('POST', '/api/auth/admin/login', {
    body: { schoolId: String(school._id), username: 'dir_guard', password: 'director123' }
  });
  assert.equal(login.status, 200, JSON.stringify(login.data));
  assert.ok(S);

  const res = await request('GET', '/api/superadmin/audit', { cookie: login.cookie });
  // Valid session, wrong privilege level: 403. Answering 401 would imply the
  // director's login had expired and send them round the re-auth loop.
  assert.equal(res.status, 403);
});

test('a director sees only their own school in /api/admin/audit', async () => {
  const mine = await makeSchool('My School');
  const other = await makeSchool('Other School');

  await AuditLog.create([
    { schoolId: mine._id, actorType: 'admin', actorId: 'someone', action: 'student_create', targetType: 'student', targetId: 's1' },
    { schoolId: other._id, actorType: 'admin', actorId: 'someone', action: 'student_create', targetType: 'student', targetId: 's2' }
  ]);

  const director = await Admin.create({
    schoolId: mine._id, username: 'dir_audit', fullName: 'Audit Director',
    passwordHash: await bcrypt.hash('director123', 10), role: 'admin'
  });
  const login = await request('POST', '/api/auth/admin/login', {
    body: { schoolId: String(mine._id), username: 'dir_audit', password: 'director123' }
  });
  assert.equal(login.status, 200, JSON.stringify(login.data));

  const res = await request('GET', '/api/admin/audit', { cookie: login.cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.entries.length, 1, 'must not leak another school');
  assert.equal(String(res.data.entries[0].schoolId), String(mine._id));
  assert.equal(res.data.entries[0].targetType, 'student');
  // A student identifier is not needed to list the event. The target remains
  // identifiable as a student record, but the raw id stays on the server.
  assert.equal(res.data.entries[0].targetId, '');
  assert.ok(director);
});

test('/api/admin/audit is not reachable by a student', async () => {
  const school = await makeSchool('Student Bound School');
  const student = await Student.create({
    schoolId: school._id, studentId: 'STU9001', firstName: 'No', lastName: 'Access',
    grade: 11, section: 'A', passwordHash: await bcrypt.hash('student123', 10),
    mustChangePassword: false
  });
  const login = await request('POST', '/api/auth/login', {
    body: { schoolId: String(school._id), username: 'STU9001', password: 'student123' }
  });
  assert.equal(login.status, 200, JSON.stringify(login.data));

  const res = await request('GET', '/api/admin/audit', { cookie: login.cookie });
  // Authenticated as a student, refused on privilege: 403 rather than 401.
  assert.equal(res.status, 403);
  assert.ok(student);
});

test('/api/superadmin/stats summarises the platform', async () => {
  const { cookie } = await makeOwner();
  const busy = await School.create({ name: 'Busy School' });
  await School.create({ name: 'Quiet School' });
  await Student.create({
    schoolId: busy._id, studentId: 'STU0001', firstName: 'A', lastName: 'B',
    grade: 11, section: 'A', passwordHash: 'x'
  });
  await Admin.create({
    schoolId: busy._id, username: 'a1', fullName: 'A One',
    passwordHash: 'x', role: 'admin'
  });
  const { SchoolRequest } = require('../src/models');
  await SchoolRequest.create({ schoolName: 'Pending One' });
  await SchoolRequest.create({ schoolName: 'Done One', status: 'approved' });

  const res = await request('GET', '/api/superadmin/stats', { cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));

  const s = res.data.stats;
  assert.equal(s.schools, 2);
  assert.equal(s.students, 1);
  assert.equal(s.staff, 1);
  assert.equal(s.pendingRequests, 1, 'only pending requests count');

  // Per-school decoration drives the dashboard table.
  const row = res.data.schools.find((x) => x._id === String(busy._id));
  assert.equal(row.students, 1);

  // The 6-month trend must be present and correctly sized.
  assert.equal(res.data.trend.length, 6);
  assert.equal(res.data.trend.reduce((n, t) => n + t.total, 0), 2);
});

test('/api/superadmin/stats never leaks request password hashes', async () => {
  const { cookie } = await makeOwner();
  const { SchoolRequest } = require('../src/models');
  await SchoolRequest.create({
    schoolName: 'Hashy School', adminPasswordHash: 'bcrypt-hash-should-not-appear'
  });

  const res = await request('GET', '/api/superadmin/stats', { cookie });
  assert.equal(res.status, 200);
  const payload = JSON.stringify(res.data);
  assert.ok(!payload.includes('bcrypt-hash-should-not-appear'), 'password hash leaked in /stats');
  assert.equal(res.data.requests[0].adminPasswordHash, undefined);
});

test('/api/superadmin/stats is closed to non-owners', async () => {
  assert.equal((await request('GET', '/api/superadmin/stats')).status, 401);
});

// Deleting a School row alone would orphan students, staff, billing and marks.

test('a school holding records cannot be deleted without confirmation', async () => {
  const { cookie } = await makeOwner();
  const school = await makeSchool('Busy School');
  await Student.create({
    schoolId: school._id, studentId: 'STU7001', firstName: 'K', lastName: 'L',
    grade: 10, section: 'B', passwordHash: 'x'
  });
  await Admin.create({
    schoolId: school._id, username: 'busy1', fullName: 'Busy Admin', passwordHash: 'x', role: 'admin'
  });

  const res = await request('DELETE', `/api/superadmin/school/${school._id}`, { cookie });
  assert.equal(res.status, 409, JSON.stringify(res.data));
  assert.equal(res.data.dependents.students, 1);
  assert.equal(res.data.dependents.staff, 1);

  // Nothing may have been destroyed by the refusal.
  assert.ok(await School.findById(school._id), 'school must survive a refused delete');
  assert.equal(await Student.countDocuments({ schoolId: school._id }), 1);
});

test('an empty school deletes without needing confirmation', async () => {
  const { cookie } = await makeOwner();
  const school = await makeSchool('Empty School');

  const res = await request('DELETE', `/api/superadmin/school/${school._id}`, { cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.cascaded, false);
  assert.equal(await School.findById(school._id), null);
});

test('confirm=true purges the school and its dependent records', async () => {
  const { cookie } = await makeOwner();
  const school = await makeSchool('Doomed School');
  await Student.create({
    schoolId: school._id, studentId: 'STU7002', firstName: 'M', lastName: 'N',
    grade: 9, section: 'A', passwordHash: 'x'
  });
  await Admin.create({
    schoolId: school._id, username: 'doomed1', fullName: 'Doomed Admin', passwordHash: 'x', role: 'admin'
  });
  const res = await request('DELETE', `/api/superadmin/school/${school._id}`, {
    cookie, body: { confirm: true }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.cascaded, true);
  assert.equal(await School.findById(school._id), null);
  assert.equal(await Student.countDocuments({ schoolId: school._id }), 0);
  assert.equal(await Admin.countDocuments({ schoolId: school._id }), 0);
});