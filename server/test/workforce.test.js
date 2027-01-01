const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, closeServer, request, login } = require('./helpers');

// The School Workforce directory and its quick actions. These tests pin the
// contract the redesigned page depends on: a school-scoped directory, no
// credential material in any payload, employment status kept separate from live
// presence, per-record authorisation for bulk work, and a delete guard that
// protects records a worker is named by.

let ctx;
let director;
let academic;
let registrar;
const usernames = [];
const categoryIds = [];

function uniqueName(prefix) {
  const name = `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
  usernames.push(name);
  return name;
}

async function createWorker(overrides = {}) {
  const username = uniqueName('wf');
  const res = await request('POST', '/api/admin/teachers', {
    cookie: director.cookie,
    body: {
      username,
      fullName: overrides.fullName || 'Workforce Test',
      password: 'pass1234',
      role: 'subject_teacher',
      ...overrides
    }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data.teacher;
}

async function createCategory(name) {
  const res = await request('POST', '/api/admin/staff-categories', {
    cookie: director.cookie,
    body: { name }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  categoryIds.push(res.data.category._id);
  return res.data.category;
}

before(async () => {
  ctx = await startServer();
  director = await login('admin', { schoolId: ctx.seeded.schoolId });
  academic = await login('academics', { schoolId: ctx.seeded.schoolId });
  registrar = await login('registrar', { schoolId: ctx.seeded.schoolId });
});

after(async () => {
  const { Admin, Class, StaffCategory, TeacherAssignment } = require('../src/models');
  const workers = await Admin.find({ username: { $in: usernames } }).select('_id');
  const ids = workers.map((worker) => worker._id);
  if (ids.length) {
    await Class.deleteMany({ homeroomTeacherId: { $in: ids } });
    await TeacherAssignment.deleteMany({ adminId: { $in: ids } });
  }
  await Admin.deleteMany({ username: { $in: usernames } });
  await StaffCategory.deleteMany({ _id: { $in: categoryIds } });
  await closeServer();
});

test('the directory is school-scoped, searchable and never returns credentials', async () => {
  const category = await createCategory(`Science ${Math.random().toString(36).slice(2, 7)}`);
  const worker = await createWorker({
    fullName: 'Directory Worker',
    department: 'Natural Science',
    categoryId: category._id
  });

  const all = await request('GET', '/api/admin/teachers', { cookie: director.cookie });
  assert.equal(all.status, 200, JSON.stringify(all.data));
  assert.ok(Array.isArray(all.data.teachers));
  assert.ok(Array.isArray(all.data.assignments));
  assert.ok(all.data.departments.includes('Natural Science'));
  const raw = JSON.stringify(all.data);
  assert.ok(!/passwordHash|resetToken|resetTokenExpiry/.test(raw), 'the directory must not leak credentials');

  const found = all.data.teachers.find((item) => item.username === worker.username);
  assert.ok(found, 'the created worker appears in the directory');
  assert.equal(String(found.categoryId), String(category._id));

  const bySearch = await request('GET', '/api/admin/teachers?q=Directory%20Worker', { cookie: director.cookie });
  assert.equal(bySearch.status, 200, JSON.stringify(bySearch.data));
  assert.deepEqual(bySearch.data.teachers.map((item) => item.username), [worker.username]);

  const byCategory = await request('GET', `/api/admin/teachers?category=${category._id}`, { cookie: director.cookie });
  assert.equal(byCategory.status, 200, JSON.stringify(byCategory.data));
  assert.deepEqual(byCategory.data.teachers.map((item) => item.username), [worker.username]);
});

test('a worker profile carries assignments, a category and reference counts without secrets', async () => {
  const category = await createCategory(`Office ${Math.random().toString(36).slice(2, 7)}`);
  const worker = await createWorker({ categoryId: category._id, department: 'Administration' });

  const res = await request('GET', `/api/admin/teachers/${worker._id}`, { cookie: director.cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.teacher.username, worker.username);
  assert.equal(res.data.category.name, category.name);
  assert.ok(Array.isArray(res.data.assignments));
  assert.ok(Array.isArray(res.data.audit));
  assert.equal(typeof res.data.references.total, 'number');
  const raw = JSON.stringify(res.data);
  assert.ok(!/passwordHash|resetToken|resetTokenExpiry/.test(raw), 'the profile must not leak credentials');
});

test('staff passwords cannot be changed through staff management', async () => {
  const worker = await createWorker();
  const { Admin } = require('../src/models');
  const original = await Admin.findById(worker._id).select('passwordHash');

  for (const cookie of [director.cookie, academic.cookie]) {
    const refused = await request('PUT', `/api/admin/teachers/${worker._id}`, {
      cookie,
      body: { fullName: 'Should Not Apply', password: 'new-password-1' }
    });
    assert.equal(refused.status, 400, JSON.stringify(refused.data));
    assert.match(refused.data.error, /password/i);
  }

  const unchanged = await Admin.findById(worker._id);
  assert.equal(unchanged.fullName, 'Workforce Test');
  assert.equal(unchanged.passwordHash, original.passwordHash, 'the stored password hash must not change');
  const signIn = await request('POST', '/api/auth/login', {
    body: { schoolId: ctx.seeded.schoolId, username: worker.username, password: 'pass1234' }
  });
  assert.equal(signIn.status, 200, 'the worker keeps their original password');

  const normalEdit = await request('PUT', `/api/admin/teachers/${worker._id}`, {
    cookie: director.cookie,
    body: { fullName: 'Renamed Without Password' }
  });
  assert.equal(normalEdit.status, 200, JSON.stringify(normalEdit.data));
  assert.equal(normalEdit.data.teacher.fullName, 'Renamed Without Password');
});

test('employment status is separate from presence and is audited', async () => {
  const worker = await createWorker();

  const off = await request('PATCH', `/api/admin/teachers/${worker._id}/status`, {
    cookie: director.cookie,
    body: { isActive: false, reason: 'Left at the end of term' }
  });
  assert.equal(off.status, 200, JSON.stringify(off.data));
  assert.equal(off.data.teacher.isActive, false);
  assert.equal(off.data.teacher.inactiveReason, 'Left at the end of term');
  assert.equal(off.data.teacher.isOnline, false);
  assert.equal(off.data.teacher.passwordHash, undefined);

  const detail = await request('GET', `/api/admin/teachers/${worker._id}`, { cookie: director.cookie });
  const statusEntry = detail.data.audit.find((entry) => entry.action === 'teacher_status_change');
  assert.ok(statusEntry, 'the status change is written to the audit trail');
  assert.equal(statusEntry.details.to, 'inactive');

  const on = await request('PATCH', `/api/admin/teachers/${worker._id}/status`, {
    cookie: director.cookie,
    body: { isActive: true }
  });
  assert.equal(on.status, 200, JSON.stringify(on.data));
  assert.equal(on.data.teacher.isActive, true);
  assert.equal(on.data.teacher.inactiveReason, '');

  const missing = await request('PATCH', '/api/admin/teachers/000000000000000000000000/status', {
    cookie: director.cookie,
    body: { isActive: false }
  });
  assert.equal(missing.status, 404);

  const malformed = await request('PATCH', `/api/admin/teachers/${worker._id}/status`, {
    cookie: director.cookie,
    body: { isActive: 'no' }
  });
  assert.equal(malformed.status, 400);
});

test('nobody can deactivate their own account', async () => {
  const res = await request('PATCH', `/api/admin/teachers/${ctx.seeded.directorId}/status`, {
    cookie: director.cookie,
    body: { isActive: false }
  });
  assert.equal(res.status, 400);
  assert.match(res.data.error, /own account/i);
});

test('the academic coordinator can manage teachers but not other staff', async () => {
  const teacher = await createWorker();
  const self = await request('PATCH', `/api/admin/teachers/${teacher._id}/status`, {
    cookie: academic.cookie,
    body: { isActive: false, reason: 'Term ended' }
  });
  assert.equal(self.status, 200, JSON.stringify(self.data));
  assert.equal(self.data.teacher.isActive, false);

  const registrarStatus = await request('PATCH', `/api/admin/teachers/${ctx.seeded.registrarId}/status`, {
    cookie: academic.cookie,
    body: { isActive: false }
  });
  assert.equal(registrarStatus.status, 403);

  const createRegistrar = await request('POST', '/api/admin/teachers', {
    cookie: academic.cookie,
    body: { username: uniqueName('blocked'), fullName: 'Blocked', password: 'pass1234', role: 'registrar' }
  });
  assert.equal(createRegistrar.status, 403);

  const noExport = await request('GET', `/api/admin/teachers/${ctx.seeded.directorId}`, {
    cookie: registrar.cookie
  });
  assert.equal(noExport.status, 403);
});

test('bulk work is limited to department and status, with partial failures reported', async () => {
  const first = await createWorker();
  const second = await createWorker();

  const department = await request('PATCH', '/api/admin/teachers/bulk', {
    cookie: director.cookie,
    body: { ids: [first._id, second._id], action: 'department', department: 'Academic Support' }
  });
  assert.equal(department.status, 200, JSON.stringify(department.data));
  assert.equal(department.data.updated.length, 2);
  assert.equal(department.data.failed.length, 0);

  const mixed = await request('PATCH', '/api/admin/teachers/bulk', {
    cookie: director.cookie,
    body: { ids: [first._id, ctx.seeded.directorId], action: 'status', isActive: false }
  });
  assert.equal(mixed.status, 200, JSON.stringify(mixed.data));
  assert.equal(mixed.data.updated.length, 1);
  assert.equal(mixed.data.failed.length, 1);
  assert.match(mixed.data.failed[0].error, /own account/i);

  const refused = await request('PATCH', '/api/admin/teachers/bulk', {
    cookie: director.cookie,
    body: { ids: [second._id], action: 'role', role: 'admin' }
  });
  assert.equal(refused.status, 400);

  const empty = await request('PATCH', '/api/admin/teachers/bulk', {
    cookie: director.cookie,
    body: { ids: [], action: 'status', isActive: true }
  });
  assert.equal(empty.status, 400);
});

test('hard deletion is refused while school records name the worker', async () => {
  const mongoose = require('mongoose');
  const { Class } = require('../src/models');
  const worker = await createWorker();

  const cleanupClass = await Class.create({
    schoolId: new mongoose.Types.ObjectId(ctx.seeded.schoolId),
    gradeLevel: 7,
    section: `W${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
    homeroomTeacherId: worker._id
  });

  const blocked = await request('DELETE', `/api/admin/teachers/${worker._id}`, { cookie: director.cookie });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.data.code, 'worker_has_history');
  assert.ok(blocked.data.references.classes >= 1);

  await cleanupClass.deleteOne();

  const self = await request('DELETE', `/api/admin/teachers/${ctx.seeded.directorId}`, { cookie: director.cookie });
  assert.equal(self.status, 400);

  const removed = await request('DELETE', `/api/admin/teachers/${worker._id}`, { cookie: director.cookie });
  assert.equal(removed.status, 200, JSON.stringify(removed.data));
});
