const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { startServer, closeServer, request, login } = require('./helpers');
const { Exam } = require('../src/models');

// The exam-entry password: every exam created from the admin form carries one,
// students must prove it before a session is created, and the hash can never be
// read back through any API response.

let ctx;
let teacherCookie;
let studentCookie;

const EXAM_PASSWORD = 'openforty2';

async function createExam(extra = {}) {
  const res = await request('POST', '/api/admin/exams', {
    cookie: teacherCookie,
    body: {
      title: 'Password Gate Test',
      gradeLevel: 11,
      durationMinutes: 30,
      maxMarks: 10,
      semester: 1,
      ...extra
    }
  });
  return res;
}

before(async () => {
  ctx = await startServer();
  const schoolId = ctx.seeded.schoolId;
  teacherCookie = (await login('teacher', { schoolId })).cookie;
  studentCookie = (await login('student', { schoolId })).cookie;
  // Creating a paper is gated on the author having a subject assigned. The
  // seeded homeroom teacher is not a subject teacher, so register one before
  // any exam is authored, mirroring examMarks.test.js.
  const { Subject, TeacherAssignment } = require('../src/models');
  const subject = await Subject.create({ schoolId, name: 'Exam Entry Subject', gradeLevel: 11 });
  await TeacherAssignment.create({
    schoolId, adminId: ctx.seeded.teacherId, assignmentType: 'subject',
    subjectId: subject._id, gradeLevel: 11
  });
});

after(async () => {
  await closeServer();
});

test('a paper going live must have a password', async () => {
  const res = await createExam({ status: 'active' });
  assert.equal(res.status, 400);
  assert.match(res.data.error, /exam password/i);
});

test('a paper going live rejects a too-short password', async () => {
  const res = await createExam({ status: 'active', examPassword: '12' });
  assert.equal(res.status, 400);
  assert.match(res.data.error, /at least 4/i);
});

test('a draft may be saved without a password yet', async () => {
  const res = await createExam({});
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.exam.status, 'pending');
});

test('the password hash is never returned in the API payload', async () => {
  const res = await createExam({ status: 'active', examPassword: EXAM_PASSWORD });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  const body = JSON.stringify(res.data);
  assert.ok(!body.includes('examPasswordHash'), 'hash key absent from created exam');
  assert.ok(!body.includes(EXAM_PASSWORD), 'plaintext password absent too');

  const stored = await Exam.findById(res.data.exam._id).lean();
  assert.ok(stored.examPasswordHash, 'hash is persisted');
  assert.notEqual(stored.examPasswordHash, EXAM_PASSWORD, 'not stored in the clear');
  assert.match(stored.examPasswordHash, /^\$2[aby]\$/, 'it is a bcrypt hash');
  assert.ok(await bcrypt.compare(EXAM_PASSWORD, stored.examPasswordHash), 'the real password verifies');
});

test('GET session on a password exam refuses to open it', async () => {
  const created = await createExam({ status: 'active', examPassword: EXAM_PASSWORD });
  const res = await request('GET', `/api/exams/${created.data.exam._id}/session`, { cookie: studentCookie });
  assert.equal(res.status, 200);
  assert.equal(res.data.needsPassword, true);
  assert.equal(res.data.started, false);
  assert.equal(res.data.session, undefined, 'no session is created by the read');
  assert.equal(res.data.questions, undefined, 'questions are not leaked behind the gate');
});

test('POST start rejects the wrong password', async () => {
  const created = await createExam({ status: 'active', examPassword: EXAM_PASSWORD });
  const res = await request('POST', `/api/exams/${created.data.exam._id}/start`, {
    cookie: studentCookie,
    body: { password: 'wrong-password' }
  });
  assert.equal(res.status, 403);
  assert.match(res.data.error, /incorrect exam password/i);
});

test('POST start with no password is a 400, not a leak', async () => {
  const created = await createExam({ status: 'active', examPassword: EXAM_PASSWORD });
  const res = await request('POST', `/api/exams/${created.data.exam._id}/start`, {
    cookie: studentCookie,
    body: {}
  });
  assert.equal(res.status, 400);
  assert.match(res.data.error, /enter the exam password/i);
});

test('POST start with the exam-center password opens the paper', async () => {
  const created = await createExam({ status: 'active', examPassword: EXAM_PASSWORD });
  const res = await request('POST', `/api/exams/${created.data.exam._id}/start`, {
    cookie: studentCookie,
    body: { password: EXAM_PASSWORD }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.started, true);
  assert.ok(res.data.session && res.data.session._id, 'a session is created');
  assert.equal(res.data.needsPassword, undefined);
});

test('resuming an already-started password exam does not re-ask', async () => {
  const created = await createExam({ status: 'active', examPassword: EXAM_PASSWORD });
  const start = await request('POST', `/api/exams/${created.data.exam._id}/start`, {
    cookie: studentCookie,
    body: { password: EXAM_PASSWORD }
  });
  assert.equal(start.status, 200);

  const res = await request('GET', `/api/exams/${created.data.exam._id}/session`, { cookie: studentCookie });
  assert.equal(res.status, 200);
  assert.equal(res.data.needsPassword, undefined, 'the gate is not shown again');
  assert.equal(String(res.data.session._id), String(start.data.session._id), 'the same session resumes');
});

test('legacy exams without a hash still auto-open for students', async () => {
  const created = await createExam({});
  await request('PUT', `/api/admin/exams/${created.data.exam._id}`, {
    cookie: teacherCookie, body: { status: 'active' }
  });
  const res = await request('GET', `/api/exams/${created.data.exam._id}/session`, { cookie: studentCookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.needsPassword, undefined, 'no gate for legacy exams');
  assert.ok(res.data.session, 'session auto-created as before');
});