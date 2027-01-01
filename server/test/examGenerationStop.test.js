const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, closeServer, request, login } = require('./helpers');
const { Exam, Subject, TeacherAssignment } = require('../src/models');
const {
  beginExamGeneration,
  finishExamGeneration,
  abortExamGeneration,
  isAbortError
} = require('../src/services/examGeneration');

let ctx;
let teacherCookie;

async function createExam(title) {
  const res = await request('POST', '/api/admin/exams', {
    cookie: teacherCookie,
    body: {
      title,
      gradeLevel: 11,
      durationMinutes: 30,
      maxMarks: 10,
      semester: 1
    }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data.exam._id;
}

before(async () => {
  ctx = await startServer();
  const schoolId = ctx.seeded.schoolId;
  teacherCookie = (await login('teacher', { schoolId })).cookie;
  const subject = await Subject.create({ schoolId, name: 'Stop Test Subject', gradeLevel: 11 });
  await TeacherAssignment.create({
    schoolId,
    adminId: ctx.seeded.teacherId,
    assignmentType: 'subject',
    subjectId: subject._id,
    gradeLevel: 11
  });
});

after(async () => {
  await closeServer();
});

// ---------------------------------------------------------------------------
// Cancellation registry
// ---------------------------------------------------------------------------

test('an abort signal is handed out per job and aborted on request', () => {
  const examId = 'registry-test';
  const job = beginExamGeneration(examId);
  assert.equal(job.signal.aborted, false);

  assert.equal(abortExamGeneration(examId), true);
  assert.equal(job.signal.aborted, true);

  finishExamGeneration(examId, job.token);
  assert.equal(abortExamGeneration(examId), false, 'the finished job is gone');
});

test('an old job cannot remove the controller of a newer job for the same exam', () => {
  const examId = 'token-test';
  const first = beginExamGeneration(examId);
  const second = beginExamGeneration(examId);

  finishExamGeneration(examId, first.token);
  assert.equal(abortExamGeneration(examId), true, 'the newer job is still registered');
  assert.equal(second.signal.aborted, true);

  finishExamGeneration(examId, second.token);
});

test('isAbortError recognizes axios and fetch cancellation shapes', () => {
  assert.equal(isAbortError({ name: 'CanceledError' }), true);
  assert.equal(isAbortError({ name: 'AbortError' }), true);
  assert.equal(isAbortError({ code: 'ERR_CANCELED' }), true);
  assert.equal(isAbortError({ code: 'ECONNREFUSED' }), false);
  assert.equal(isAbortError(null), false);
});

// ---------------------------------------------------------------------------
// Stop route
// ---------------------------------------------------------------------------

test('stopping a running generation persists the cancel flag', async () => {
  const examId = await createExam('Stoppable Paper');
  await Exam.updateOne(
    { _id: examId },
    { $set: { aiGenerating: { generating: true, type: 'questions', startedAt: new Date(), count: 4 } } }
  );

  // A registrar may not author or stop papers.
  const registrarCookie = (await login('registrar', { schoolId: ctx.seeded.schoolId })).cookie;
  const forbidden = await request('POST', `/api/exams/${examId}/generation-stop`, { cookie: registrarCookie });
  assert.equal(forbidden.status, 403, JSON.stringify(forbidden.data));

  const stopped = await request('POST', `/api/exams/${examId}/generation-stop`, { cookie: teacherCookie });
  assert.equal(stopped.status, 200, JSON.stringify(stopped.data));
  assert.equal(stopped.data.stopped, true);

  const stored = await Exam.findById(examId).lean();
  assert.equal(stored.aiGenerating.generating, true, 'the worker still owns the record');
  assert.equal(stored.aiGenerating.cancelRequested, true);
  assert.ok(stored.aiGenerating.cancelledAt, 'the grace period is timed from this moment');
});

test('stopping when nothing is running is a no-op', async () => {
  const examId = await createExam('Idle Paper');
  const res = await request('POST', `/api/exams/${examId}/generation-stop`, { cookie: teacherCookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.stopped, false);

  const stored = await Exam.findById(examId).lean();
  assert.notEqual(stored.aiGenerating?.cancelRequested, true);
});

test('a cancelled job that never acknowledges is closed after the grace period', async () => {
  const examId = await createExam('Abandoned Stop');
  const staleCancel = new Date(Date.now() - 60 * 1000);
  await Exam.updateOne(
    { _id: examId },
    {
      $set: {
        aiGenerating: {
          generating: true,
          type: 'questions',
          startedAt: new Date(),
          count: 3,
          cancelRequested: true,
          cancelledAt: staleCancel
        }
      }
    }
  );

  const status = await request('GET', `/api/exams/${examId}/generation-status`, { cookie: teacherCookie });
  assert.equal(status.status, 200, JSON.stringify(status.data));
  assert.equal(status.data.aiGenerating.generating, false);
  assert.equal(status.data.aiGenerating.cancelled, true);
  assert.equal(status.data.aiGenerating.error, undefined);
  assert.equal(status.data.totalQuestions, 0);
});

test('a freshly cancelled job is reported as still stopping, not finished', async () => {
  const examId = await createExam('Stopping Now');
  await Exam.updateOne(
    { _id: examId },
    {
      $set: {
        aiGenerating: {
          generating: true,
          type: 'questions',
          startedAt: new Date(),
          count: 3,
          cancelRequested: true,
          cancelledAt: new Date()
        }
      }
    }
  );

  const status = await request('GET', `/api/exams/${examId}/generation-status`, { cookie: teacherCookie });
  assert.equal(status.status, 200, JSON.stringify(status.data));
  assert.equal(status.data.aiGenerating.generating, true);
  assert.equal(status.data.aiGenerating.cancelRequested, true);
});
