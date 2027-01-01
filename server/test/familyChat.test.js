const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { startServer, closeServer, request, login } = require('./helpers');
const { Parent, Student } = require('../src/models');

let ctx;
let teacher;
let registrar;
let academic;
let director;
let cafeteria;
let student;
let guardian;
let otherGuardian;

async function loginParent(username, password) {
  return request('POST', '/api/auth/login', {
    body: { schoolId: ctx.seeded.schoolId, username, password }
  });
}

before(async () => {
  ctx = await startServer();
  const passwordHash = await bcrypt.hash('guardian123', 10);
  await Parent.create({
    schoolId: ctx.seeded.schoolId,
    username: 'family-guardian',
    fullName: 'Family Guardian',
    passwordHash,
    studentIds: [ctx.seeded.studentId]
  });
  await Student.create({
    schoolId: ctx.seeded.schoolId,
    studentId: 'STU2002',
    firstName: 'Other',
    lastName: 'Student',
    grade: 10,
    section: 'B',
    academicYear: ctx.seeded.currentYearName,
    passwordHash
  });
  await Parent.create({
    schoolId: ctx.seeded.schoolId,
    username: 'other-guardian',
    fullName: 'Other Guardian',
    passwordHash,
    studentIds: ['STU2002']
  });

  teacher = await login('teacher', { schoolId: ctx.seeded.schoolId });
  registrar = await login('registrar', { schoolId: ctx.seeded.schoolId });
  academic = await login('academics', { schoolId: ctx.seeded.schoolId });
  director = await login('admin', { schoolId: ctx.seeded.schoolId });
  cafeteria = await login('cafeteria', { schoolId: ctx.seeded.schoolId });
  student = await login('student', { schoolId: ctx.seeded.schoolId });
  guardian = await loginParent('family-guardian', 'guardian123');
  otherGuardian = await loginParent('other-guardian', 'guardian123');
});

after(async () => {
  await closeServer();
});

test('a family sees the school authorities they may contact and only their own children', async () => {
  const res = await request('GET', '/api/family/chat/contacts', { cookie: guardian.cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));

  const roles = res.data.staff.map((member) => member.role).sort();
  assert.ok(roles.includes('homeroom_teacher'), 'teachers can be contacted');
  assert.ok(roles.includes('registrar'), 'the registrar can be contacted');
  assert.ok(roles.includes('academics'), 'the academic coordinator can be contacted');
  assert.ok(roles.includes('admin'), 'the director can be contacted');
  assert.ok(!roles.includes('cafeteria_manager'), 'the cafeteria is not a school authority here');

  assert.deepEqual(res.data.children.map((child) => child.studentId), [ctx.seeded.studentId]);
});

test('a family thread is visible only to the staff member the family selected', async () => {
  const created = await request('POST', '/api/family/chat/threads', {
    cookie: guardian.cookie,
    body: {
      kind: 'staff',
      studentId: ctx.seeded.studentId,
      staffId: ctx.seeded.teacherId
    }
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const threadId = created.data.thread.threadId;
  assert.ok(threadId);
  assert.equal(created.data.thread.kind, 'staff');
  assert.equal(created.data.thread.staffId, ctx.seeded.teacherId);

  const mine = await request('GET', '/api/family/staff/threads', { cookie: teacher.cookie });
  assert.equal(mine.status, 200, JSON.stringify(mine.data));
  assert.ok(mine.data.threads.some((thread) => thread.threadId === threadId));

  for (const other of [registrar, academic, director, cafeteria]) {
    const theirs = await request('GET', '/api/family/staff/threads', { cookie: other.cookie });
    if (other === cafeteria) {
      assert.equal(theirs.status, 403);
    } else {
      assert.equal(theirs.status, 200, JSON.stringify(theirs.data));
      assert.ok(
        !theirs.data.threads.some((thread) => thread.threadId === threadId),
        'another school authority must not see the family thread'
      );
    }
  }

  const peek = await request('GET', `/api/family/staff/messages/${threadId}`, {
    cookie: registrar.cookie
  });
  assert.equal(peek.status, 404, 'opening another authority\'s family thread is refused');
});

test('family and selected staff can exchange messages in their thread', async () => {
  const threads = await request('GET', '/api/family/chat/threads', { cookie: guardian.cookie });
  assert.equal(threads.status, 200, JSON.stringify(threads.data));
  const thread = threads.data.threads.find((row) => row.kind === 'staff');
  assert.ok(thread, 'the family sees its staff conversation');

  const sent = await request('POST', `/api/family/chat/messages/${thread.threadId}`, {
    cookie: guardian.cookie,
    body: { content: 'Could we meet about the exam results?' }
  });
  assert.equal(sent.status, 200, JSON.stringify(sent.data));
  assert.equal(sent.data.message.senderType, 'parent');

  const inbox = await request('GET', `/api/family/staff/messages/${thread.threadId}`, {
    cookie: teacher.cookie
  });
  assert.equal(inbox.status, 200, JSON.stringify(inbox.data));
  assert.ok(inbox.data.messages.some((message) => message.content === 'Could we meet about the exam results?'));

  const reply = await request('POST', `/api/family/staff/messages/${thread.threadId}`, {
    cookie: teacher.cookie,
    body: { content: 'Of course, come by on Thursday.' }
  });
  assert.equal(reply.status, 200, JSON.stringify(reply.data));

  const back = await request('GET', `/api/family/chat/messages/${thread.threadId}`, {
    cookie: guardian.cookie
  });
  assert.equal(back.status, 200, JSON.stringify(back.data));
  assert.ok(back.data.messages.some((message) => message.content === 'Of course, come by on Thursday.'));
});

test('a family cannot open a conversation about somebody else\'s child', async () => {
  const created = await request('POST', '/api/family/chat/threads', {
    cookie: otherGuardian.cookie,
    body: { kind: 'child', studentId: 'STU2002' }
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const threadId = created.data.thread.threadId;

  const peek = await request('GET', `/api/family/chat/messages/${threadId}`, {
    cookie: guardian.cookie
  });
  assert.equal(peek.status, 404);

  const foreign = await request('POST', '/api/family/chat/threads', {
    cookie: guardian.cookie,
    body: { kind: 'child', studentId: 'STU2002' }
  });
  assert.equal(foreign.status, 403);
});

test('a family cannot start a thread with an ineligible staff member', async () => {
  const res = await request('POST', '/api/family/chat/threads', {
    cookie: guardian.cookie,
    body: {
      kind: 'staff',
      studentId: ctx.seeded.studentId,
      staffId: ctx.seeded.cafeteriaId
    }
  });
  assert.equal(res.status, 404);
});

test('a family-child conversation is private to the family and the child', async () => {
  const created = await request('POST', '/api/family/chat/threads', {
    cookie: guardian.cookie,
    body: { kind: 'child', studentId: ctx.seeded.studentId }
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const threadId = created.data.thread.threadId;

  const sent = await request('POST', `/api/family/chat/messages/${threadId}`, {
    cookie: guardian.cookie,
    body: { content: 'Remember to bring your lunch.' }
  });
  assert.equal(sent.status, 200, JSON.stringify(sent.data));

  const childView = await request('GET', '/api/family/student/chat', { cookie: student.cookie });
  assert.equal(childView.status, 200, JSON.stringify(childView.data));
  assert.equal(String(childView.data.thread._id), threadId);
  assert.ok(childView.data.messages.some((message) => message.content === 'Remember to bring your lunch.'));

  const childReply = await request('POST', '/api/family/student/chat/messages', {
    cookie: student.cookie,
    body: { content: 'Thanks, I have it.' }
  });
  assert.equal(childReply.status, 200, JSON.stringify(childReply.data));

  const familyView = await request('GET', `/api/family/chat/messages/${threadId}`, {
    cookie: guardian.cookie
  });
  assert.equal(familyView.status, 200, JSON.stringify(familyView.data));
  assert.ok(familyView.data.messages.some((message) => message.content === 'Thanks, I have it.'));

  const staffThreads = await request('GET', '/api/family/staff/threads', { cookie: teacher.cookie });
  assert.equal(staffThreads.status, 200, JSON.stringify(staffThreads.data));
  assert.ok(!staffThreads.data.threads.some((thread) => thread.threadId === threadId));

  const staffPeek = await request('GET', `/api/family/staff/messages/${threadId}`, {
    cookie: teacher.cookie
  });
  assert.equal(staffPeek.status, 404, 'staff never see a family-child conversation');
});

test('the family endpoints stay closed to anonymous and non-family callers', async () => {
  const anonymous = await request('GET', '/api/family/chat/threads');
  assert.equal(anonymous.status, 401);

  const nonFamily = await request('GET', '/api/family/chat/threads', { cookie: teacher.cookie });
  assert.equal(nonFamily.status, 401);
});
