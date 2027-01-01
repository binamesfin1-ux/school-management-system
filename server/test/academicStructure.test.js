const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, request, login, closeServer } = require('./helpers');

let ctx;

test.before(async () => {
  ctx = await startServer();
});

// Without this the test process never exits: startServer leaves an HTTP listener
// and a WebSocket server running, and node:test waits for them to drain.
test.after(async () => {
  await closeServer();
});

function bearer(token) {
  return { Authorization: `Bearer ${token}` };
}

// The new academic-structure entities are the foundation every later stage builds
// on (promotion targets a class, the timetable allocates a room, the ID card shows
// grade/section). These tests pin the invariants the migration and the schema
// between them are responsible for.

// ---------------------------------------------------------------- access control

test('the academic structure endpoints require a signed-in staff account', async () => {
  const unauth = await request('GET', '/api/academic/classes');
  assert.equal(unauth.status, 401, 'anonymous callers must be refused');

  const student = await login('student', { schoolId: ctx.seeded.schoolId });
  const asStudent = await request('GET', '/api/academic/classes', {
    cookie: student.cookie,
    ...bearer(student.data.token)
  });
  assert.equal(asStudent.status, 403, 'a student must not read the class catalogue');
});

test('a director cannot mutate the academic structure', async () => {
  const director = await login('director', { schoolId: ctx.seeded.schoolId });
  const res = await request('POST', '/api/academic/classes', {
    body: { gradeLevel: 13, section: 'Z' },
    cookie: director.cookie,
    ...bearer(director.data.token)
  });
  // Directors are read-only across the academic area by design.
  assert.ok([403, 400].includes(res.status), `unexpected status ${res.status}`);
  if (res.status === 403) {
    assert.match(res.data.error || '', /academics/i);
  }
});

// ------------------------------------------------------------------ class CRUD

test('academic staff can create, list and retire a class', async () => {
  const academic = await login('academics', { schoolId: ctx.seeded.schoolId });
  const cookie = academic.cookie;
  const headers = { cookie, ...bearer(academic.data.token) };

  const created = await request('POST', '/api/academic/classes', {
    body: { gradeLevel: 12, section: 'B' },
    ...headers
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.class.name, '12B', 'the label should be derived');
  const classId = created.data.class._id;

  const list = await request('GET', '/api/academic/classes', headers);
  assert.equal(list.status, 200);
  assert.ok(
    list.data.classes.some((c) => c._id === classId),
    'a newly created class must appear in the list'
  );

  const retired = await request('DELETE', `/api/academic/classes/${classId}`, headers);
  assert.equal(retired.status, 200);

  const after = await request('GET', '/api/academic/classes', headers);
  assert.ok(
    !after.data.classes.some((c) => c._id === classId),
    'a retired class must leave the default listing'
  );
});

test('a duplicate grade/section pair is refused rather than silently duplicated', async () => {
  const academic = await login('academics', { schoolId: ctx.seeded.schoolId });
  const headers = { cookie: academic.cookie, ...bearer(academic.data.token) };

  const first = await request('POST', '/api/academic/classes', {
    body: { gradeLevel: 12, section: 'D' },
    ...headers
  });
  assert.equal(first.status, 200);

  const second = await request('POST', '/api/academic/classes', {
    body: { gradeLevel: 12, section: 'D' },
    ...headers
  });
  assert.equal(second.status, 409, 'a duplicate class must be rejected');
  assert.match(second.data.error || '', /already exists/i);

  await request('DELETE', `/api/academic/classes/${first.data.class._id}`, headers);
});

test('class input is validated', async () => {
  const academic = await login('academics', { schoolId: ctx.seeded.schoolId });
  const headers = { cookie: academic.cookie, ...bearer(academic.data.token) };

  for (const body of [
    { gradeLevel: 'eleven', section: 'A' },
    { gradeLevel: 11, section: '' },
    { gradeLevel: -3, section: 'A' },
    { gradeLevel: 999, section: 'A' },
    {}
  ]) {
    const res = await request('POST', '/api/academic/classes', { body, ...headers });
    assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(body)}, got ${res.status}`);
    assert.ok(res.data.error, 'a validation failure must explain itself');
  }
});

test('classes from another school are never visible or editable', async () => {
  const academic = await login('academics', { schoolId: ctx.seeded.schoolId });
  const headers = { cookie: academic.cookie, ...bearer(academic.data.token) };

  const mine = await request('POST', '/api/academic/classes', {
    body: { gradeLevel: 11, section: 'Q' },
    ...headers
  });
  const classId = mine.data.class._id;

  // A second school with its own staff session.
  const { School, Admin } = require('../src/models');
  const bcrypt = require('bcryptjs');
  const otherSchool = await School.create({ name: 'Other School For Isolation Test' });
  const otherAcademic = await Admin.create({
    schoolId: otherSchool._id,
    username: 'other_academic',
    fullName: 'Other Academic',
    passwordHash: await bcrypt.hash('other123', 10),
    role: 'academics'
  });
  const otherLogin = await request('POST', '/api/auth/login', {
    body: { schoolId: String(otherSchool._id), username: 'other_academic', password: 'other123' }
  });
  const otherHeaders = {
    cookie: otherLogin.cookie,
    ...bearer(otherLogin.data.token)
  };

  const theirList = await request('GET', '/api/academic/classes', otherHeaders);
  assert.equal(theirList.status, 200);
  assert.ok(
    !theirList.data.classes.some((c) => c._id === classId),
    'cross-school class leakage'
  );

  const theirDelete = await request('DELETE', `/api/academic/classes/${classId}`, otherHeaders);
  assert.equal(theirDelete.status, 404, 'a cross-school delete must look like not-found');

  await request('DELETE', `/api/academic/classes/${classId}`, headers);
  await Admin.deleteOne({ _id: otherAcademic._id });
  await School.deleteOne({ _id: otherSchool._id });
});

// --------------------------------------------------------------------- classrooms

test('classrooms are school-scoped and de-duplicated', async () => {
  const academic = await login('academics', { schoolId: ctx.seeded.schoolId });
  const headers = { cookie: academic.cookie, ...bearer(academic.data.token) };

  const created = await request('POST', '/api/academic/classrooms', {
    body: { name: 'Physics Lab', capacity: 30, kind: 'laboratory' },
    ...headers
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.classroom.kind, 'laboratory');

  const dup = await request('POST', '/api/academic/classrooms', {
    body: { name: 'Physics Lab' },
    ...headers
  });
  assert.equal(dup.status, 409);

  const badKind = await request('POST', '/api/academic/classrooms', {
    body: { name: 'Somewhere', kind: 'spaceship' },
    ...headers
  });
  assert.equal(badKind.status, 400);

  await request('DELETE', `/api/academic/classrooms/${created.data.classroom._id}`, headers);
});

// --------------------------------------------------------------------- departments

test('departments are school-scoped, unique and validated', async () => {
  const academic = await login('academics', { schoolId: ctx.seeded.schoolId });
  const headers = { cookie: academic.cookie, ...bearer(academic.data.token) };

  const created = await request('POST', '/api/academic/departments', {
    body: { name: 'Science', code: 'SCI' },
    ...headers
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));

  const dup = await request('POST', '/api/academic/departments', {
    body: { name: 'Science' },
    ...headers
  });
  assert.equal(dup.status, 409);

  const blank = await request('POST', '/api/academic/departments', { body: { name: '  ' }, ...headers });
  assert.equal(blank.status, 400);

  const list = await request('GET', '/api/academic/departments', headers);
  assert.ok(list.data.departments.some((d) => d._id === created.data.department._id));

  await request('DELETE', `/api/academic/departments/${created.data.department._id}`, headers);
});

// ------------------------------------------------------- home-room assignment history

test('reassigning a home-room teacher closes the old assignment instead of overwriting it', async () => {
  const academic = await login('academics', { schoolId: ctx.seeded.schoolId });
  const headers = { cookie: academic.cookie, ...bearer(academic.data.token) };
  const { Admin } = require('../src/models');

  const klass = await request('POST', '/api/academic/classes', {
    body: { gradeLevel: 10, section: 'H' },
    ...headers
  });
  const classId = klass.data.class._id;

  const first = await Admin.create({
    schoolId: ctx.seeded.schoolId, username: 'hr_first', fullName: 'First Teacher',
    passwordHash: 'x', role: 'homeroom_teacher'
  });
  const second = await Admin.create({
    schoolId: ctx.seeded.schoolId, username: 'hr_second', fullName: 'Second Teacher',
    passwordHash: 'x', role: 'homeroom_teacher'
  });

  const assign1 = await request('POST', `/api/academic/classes/${classId}/homeroom`, {
    body: { adminId: String(first._id) },
    ...headers
  });
  assert.equal(assign1.status, 200, JSON.stringify(assign1.data));

  const assign2 = await request('POST', `/api/academic/classes/${classId}/homeroom`, {
    body: { adminId: String(second._id), reason: 'staff change' },
    ...headers
  });
  assert.equal(assign2.status, 200, JSON.stringify(assign2.data));

  const { HomeroomAssignment } = require('../src/models');
  const all = await HomeroomAssignment.find({ classId, schoolId: ctx.seeded.schoolId }).sort({ createdAt: 1 });
  assert.equal(all.length, 2, 'the previous assignment must be preserved as history');
  assert.ok(all[0].endsOn, 'the superseded assignment must be closed');
  assert.equal(all[1].endsOn, null, 'the current assignment must be open');
  assert.equal(String(all[1].adminId), String(second._id));

  // The class mirrors only the current teacher.
  const { Class } = require('../src/models');
  const current = await Class.findById(classId);
  assert.equal(String(current.homeroomTeacherId), String(second._id));

  const history = await request('GET', `/api/academic/classes/${classId}/homeroom-history`, headers);
  assert.equal(history.status, 200);
  assert.equal(history.data.assignments.length, 2);

  await HomeroomAssignment.deleteMany({ classId });
  await request('DELETE', `/api/academic/classes/${classId}`, headers);
  await Admin.deleteMany({ _id: { $in: [first._id, second._id] } });
});

test('a teacher cannot hold two open home-room assignments', async () => {
  const academic = await login('academics', { schoolId: ctx.seeded.schoolId });
  const headers = { cookie: academic.cookie, ...bearer(academic.data.token) };
  const { Admin, HomeroomAssignment } = require('../src/models');

  const a = await request('POST', '/api/academic/classes', { body: { gradeLevel: 10, section: 'J' }, ...headers });
  const b = await request('POST', '/api/academic/classes', { body: { gradeLevel: 10, section: 'K' }, ...headers });
  const teacher = await Admin.create({
    schoolId: ctx.seeded.schoolId, username: 'hr_busy', fullName: 'Busy Teacher',
    passwordHash: 'x', role: 'homeroom_teacher'
  });

  const first = await request('POST', `/api/academic/classes/${a.data.class._id}/homeroom`, {
    body: { adminId: String(teacher._id) }, ...headers
  });
  assert.equal(first.status, 200);

  const second = await request('POST', `/api/academic/classes/${b.data.class._id}/homeroom`, {
    body: { adminId: String(teacher._id) }, ...headers
  });
  assert.equal(second.status, 409, 'a teacher already holding a class must be refused');
  assert.match(second.data.error || '', /10J/, 'the conflict must name the class already held');
  assert.equal(second.data.conflict.classId, a.data.class._id);

  // A refused request must leave the world exactly as it was.
  const { Class } = require('../src/models');
  const untouched = await Class.findById(a.data.class._id);
  assert.equal(String(untouched.homeroomTeacherId), String(teacher._id), 'a refused assign must not change state');

  // Forcing the swap is allowed and is recorded rather than hidden.
  const forced = await request('POST', `/api/academic/classes/${b.data.class._id}/homeroom`, {
    body: { adminId: String(teacher._id), force: true, reason: 'covered a sick colleague' },
    ...headers
  });
  assert.equal(forced.status, 200, JSON.stringify(forced.data));

  const displacedClass = await Class.findById(a.data.class._id);
  assert.equal(displacedClass.homeroomTeacherId, null, 'the displaced class must not keep claiming the teacher');
  const gainedClass = await Class.findById(b.data.class._id);
  assert.equal(String(gainedClass.homeroomTeacherId), String(teacher._id));

  const ended = await HomeroomAssignment.findOne({ classId: a.data.class._id });
  assert.ok(ended.endsOn, 'the displaced assignment must be closed, not deleted');
  assert.match(ended.notes, /covered a sick colleague/, 'the reason for a forced swap must be kept');

  await HomeroomAssignment.deleteMany({ classId: { $in: [a.data.class._id, b.data.class._id] } });
  await request('DELETE', `/api/academic/classes/${a.data.class._id}`, headers);
  await request('DELETE', `/api/academic/classes/${b.data.class._id}`, headers);
  await Admin.deleteOne({ _id: teacher._id });
});

test('assigning a home-room teacher to a class from another school is refused', async () => {
  const academic = await login('academics', { schoolId: ctx.seeded.schoolId });
  const headers = { cookie: academic.cookie, ...bearer(academic.data.token) };
  const { School, Admin, HomeroomAssignment } = require('../src/models');

  const other = await School.create({ name: 'Homeroom Isolation School' });
  const outsider = await Admin.create({
    schoolId: other._id, username: 'outsider_teacher', fullName: 'Outsider',
    passwordHash: 'x', role: 'homeroom_teacher'
  });
  const klass = await request('POST', '/api/academic/classes', {
    body: { gradeLevel: 10, section: 'L' }, ...headers
  });

  const res = await request('POST', `/api/academic/classes/${klass.data.class._id}/homeroom`, {
    body: { adminId: String(outsider._id) }, ...headers
  });
  assert.equal(res.status, 400, 'a teacher from another school must not be assignable');

  await HomeroomAssignment.deleteMany({ classId: klass.data.class._id });
  await request('DELETE', `/api/academic/classes/${klass.data.class._id}`, headers);
  await Admin.deleteOne({ _id: outsider._id });
  await School.deleteOne({ _id: other._id });
});