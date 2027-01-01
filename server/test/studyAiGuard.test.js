const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { startServer, closeServer, request, login } = require('./helpers');
const { ExamSession } = require('../src/models');
const { signToken } = require('../src/middleware/auth');
const { blockStudyAiDuringExam } = require('../src/middleware/studyAiGuard');

// A power cut must not become a BnexusAI study break. While the student still has
// an in-progress sitting, the study tools are refused everywhere -- including a
// normal browser that ignored the exam shell.

let ctx;
let studentCookie;

function studentRequest(overrides = {}) {
  const token = signToken({
    portal: 'student',
    school_id: ctx.seeded.schoolId,
    student_id: ctx.seeded.studentId
  });
  return {
    headers: { authorization: `Bearer ${token}` },
    ...overrides
  };
}

function run(req) {
  return new Promise((resolve) => {
    const result = { status: null, body: null, next: false };
    const res = {
      status(code) { result.status = code; return this; },
      json(body) { result.body = body; resolve(result); return this; }
    };
    blockStudyAiDuringExam(req, res, () => { result.next = true; resolve(result); })
      .catch(() => resolve(result));
  });
}

async function createSitting(status) {
  return ExamSession.create({
    examId: new mongoose.Types.ObjectId(),
    schoolId: ctx.seeded.schoolId,
    studentId: ctx.seeded.studentId,
    startTime: new Date(),
    endTime: new Date(Date.now() + 30 * 60 * 1000),
    status,
    activeElapsedSeconds: 0,
    tempAnswers: null
  });
}

before(async () => {
  ctx = await startServer();
  const student = await login('student', { schoolId: ctx.seeded.schoolId });
  studentCookie = student.cookie;
});

after(async () => {
  await closeServer();
});

test('an open paper blocks the study tools with a route back to the exam', async () => {
  const sitting = await createSitting('in_progress');
  const result = await run(studentRequest());

  assert.equal(result.next, false);
  assert.equal(result.status, 403);
  assert.equal(result.body.code, 'exam_in_progress');
  assert.equal(result.body.examId, String(sitting.examId));

  // The guard must actually be mounted on both study-tool routers.
  const bnexus = await request('POST', '/api/bnexus', {
    cookie: studentCookie,
    body: { message: 'Answer my exam question' }
  });
  assert.equal(bnexus.status, 403);
  assert.equal(bnexus.data.code, 'exam_in_progress');

  const aiTools = await request('POST', '/api/ai/tutor', {
    cookie: studentCookie,
    body: { prompt: 'Answer my exam question' }
  });
  assert.equal(aiTools.status, 403);
  assert.equal(aiTools.data.code, 'exam_in_progress');
});

test('submitting the paper restores the study tools', async () => {
  await ExamSession.updateMany(
    { schoolId: ctx.seeded.schoolId, studentId: ctx.seeded.studentId },
    { $set: { status: 'submitted' } }
  );

  const result = await run(studentRequest());
  assert.equal(result.next, true);
  assert.equal(result.status, null);
});

test('staff and signed-out callers are never affected', async () => {
  const adminToken = signToken({ portal: 'admin', admin_id: ctx.seeded.directorId });
  const staff = await run({ headers: { authorization: `Bearer ${adminToken}` } });
  assert.equal(staff.next, true);

  const anonymous = await run({ headers: {} });
  assert.equal(anonymous.next, true);
});
