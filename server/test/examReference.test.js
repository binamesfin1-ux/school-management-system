const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, closeServer, request, login } = require('./helpers');
const { Exam } = require('../src/models');

const PASSWORD = 'reference42';

let ctx;
let teacherCookie;
let studentCookie;

async function createExam(extra = {}) {
  const res = await request('POST', '/api/admin/exams', {
    cookie: teacherCookie,
    body: {
      title: 'Reference Material Test',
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
  const { Subject, TeacherAssignment } = require('../src/models');
  const subject = await Subject.create({ schoolId, name: 'Reference Subject', gradeLevel: 11 });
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

test('admin create and update persist reference material', async () => {
  const created = await createExam({
    referenceType: 'passage',
    referenceTitle: 'Passage A',
    referenceContent: 'The river ran through the valley.'
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.exam.referenceType, 'passage');
  assert.equal(created.data.exam.referenceTitle, 'Passage A');
  assert.equal(created.data.exam.referenceContent, 'The river ran through the valley.');

  const updated = await request('PUT', `/api/admin/exams/${created.data.exam._id}`, {
    cookie: teacherCookie,
    body: {
      referenceType: 'constants',
      referenceTitle: 'Useful constants',
      referenceContent: 'g = 9.8 m/s²\nc = 3.0 × 10⁸ m/s'
    }
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.data));
  assert.equal(updated.data.exam.referenceType, 'constants');
  assert.match(updated.data.exam.referenceContent, /9\.8/);

  const cleared = await request('PUT', `/api/admin/exams/${created.data.exam._id}`, {
    cookie: teacherCookie,
    body: { referenceType: '', referenceTitle: '', referenceContent: '' }
  });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.data));
  assert.equal(cleared.data.exam.referenceType, '');
  assert.equal(cleared.data.exam.referenceTitle, '');
  assert.equal(cleared.data.exam.referenceContent, '');

  const stored = await Exam.findById(created.data.exam._id).lean();
  assert.equal(stored.referenceContent, '');
});

test('a paper can carry a passage and a constants sheet at the same time', async () => {
  const created = await createExam({
    status: 'active',
    examPassword: PASSWORD,
    referenceType: 'reference',
    referenceTitle: 'Energy and motion',
    referenceContent: 'A ball is dropped from a tower.',
    referenceConstants: 'g = 9.8 m/s²\nv = u + at'
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.exam.referenceType, 'reference');
  assert.match(created.data.exam.referenceConstants, /9\.8/);

  const stored = await Exam.findById(created.data.exam._id).lean();
  assert.equal(stored.referenceContent, 'A ball is dropped from a tower.');
  assert.equal(stored.referenceConstants, 'g = 9.8 m/s²\nv = u + at');

  const opened = await request('POST', `/api/exams/${created.data.exam._id}/start`, {
    cookie: studentCookie,
    body: { password: PASSWORD }
  });
  assert.equal(opened.status, 200, JSON.stringify(opened.data));
  assert.deepEqual(opened.data.reference, {
    type: 'reference',
    title: 'Energy and motion',
    content: 'A ball is dropped from a tower.',
    constants: 'g = 9.8 m/s²\nv = u + at'
  });
  assert.equal(opened.data.exam.referenceConstants, undefined);

  // Clearing the constants leaves a plain passage paper, and the session payload
  // drops the field entirely instead of sending an empty block.
  const cleared = await request('PUT', `/api/admin/exams/${created.data.exam._id}`, {
    cookie: teacherCookie,
    body: { referenceType: 'passage', referenceConstants: '' }
  });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.data));
  assert.equal(cleared.data.exam.referenceConstants, '');

  const reopened = await request('GET', `/api/exams/${created.data.exam._id}/session`, { cookie: studentCookie });
  assert.equal(reopened.status, 200, JSON.stringify(reopened.data));
  assert.deepEqual(reopened.data.reference, {
    type: 'passage',
    title: 'Energy and motion',
    content: 'A ball is dropped from a tower.'
  });
});

test('constants-only papers still open with a constants reference', async () => {
  const created = await createExam({
    status: 'active',
    examPassword: PASSWORD,
    referenceType: 'constants',
    referenceTitle: 'Useful constants',
    referenceConstants: 'c = 3.0 × 10⁸ m/s'
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.exam.referenceContent, '');
  assert.equal(created.data.exam.referenceConstants, 'c = 3.0 × 10⁸ m/s');

  const list = await request('GET', '/api/exams/available', { cookie: studentCookie });
  assert.equal(list.status, 200, JSON.stringify(list.data));
  const row = list.data.exams.find((e) => String(e.exam._id) === String(created.data.exam._id));
  assert.ok(row, 'the exam appears in the student list');
  assert.equal(row.exam.hasReference, true);
  assert.equal(row.exam.referenceConstants, undefined);

  const opened = await request('POST', `/api/exams/${created.data.exam._id}/start`, {
    cookie: studentCookie,
    body: { password: PASSWORD }
  });
  assert.equal(opened.status, 200, JSON.stringify(opened.data));
  assert.deepEqual(opened.data.reference, {
    type: 'constants',
    title: 'Useful constants',
    content: '',
    constants: 'c = 3.0 × 10⁸ m/s'
  });
});

test('admin rejects an unknown reference type and oversized content', async () => {
  const badType = await createExam({ referenceType: 'poem', referenceContent: 'text' });
  assert.equal(badType.status, 400);
  assert.match(badType.data.error, /valid reference material type/i);

  const tooLong = await createExam({ referenceContent: 'x'.repeat(20001) });
  assert.equal(tooLong.status, 400);
  assert.match(tooLong.data.error, /20000 characters/i);
});

test('the student list only advertises a reference, it does not leak it', async () => {
  const created = await createExam({
    status: 'active',
    examPassword: PASSWORD,
    referenceType: 'passage',
    referenceTitle: 'Hidden until start',
    referenceContent: 'Students should only see this after opening the paper.'
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));

  const list = await request('GET', '/api/exams/available', { cookie: studentCookie });
  assert.equal(list.status, 200, JSON.stringify(list.data));
  const row = list.data.exams.find((e) => String(e.exam._id) === String(created.data.exam._id));
  assert.ok(row, 'the exam appears in the student list');
  assert.equal(row.exam.hasReference, true);
  assert.equal(row.exam.referenceContent, undefined);
  assert.equal(row.exam.referenceTitle, undefined);
  assert.equal(row.exam.referenceType, undefined);
  assert.equal(row.exam.examPasswordHash, undefined);
  assert.equal(row.exam.calculatorPasswordHash, undefined);
});

test('generation rejects oversized reference material before calling the AI', async () => {
  const created = await createExam({ title: 'Oversized Reference' });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const examId = created.data.exam._id;

  const combined = await request('POST', `/api/exams/${examId}/generate-questions`, {
    cookie: teacherCookie,
    body: { subject: 'Physics', count: 3, passage: 'p'.repeat(10000), constants: 'c'.repeat(7000) }
  });
  assert.equal(combined.status, 400, JSON.stringify(combined.data));
  assert.match(combined.data.error, /16,000 characters combined/i);

  const single = await request('POST', `/api/exams/${examId}/generate-questions`, {
    cookie: teacherCookie,
    body: { subject: 'Physics', count: 3, passage: 'p'.repeat(20001) }
  });
  assert.equal(single.status, 400, JSON.stringify(single.data));
  assert.match(single.data.error, /20,000 characters each/i);

  const longTopics = await request('POST', `/api/exams/${examId}/generate-questions`, {
    cookie: teacherCookie,
    body: { subject: 'Physics', count: 3, topics: 't'.repeat(601) }
  });
  assert.equal(longTopics.status, 400, JSON.stringify(longTopics.data));
  assert.match(longTopics.data.error, /topic list is too long/i);

  // Generation writes to the paper, so staff who cannot author exams are shut
  // out before any provider call is made.
  const registrarCookie = (await login('registrar', { schoolId: ctx.seeded.schoolId })).cookie;
  const forbidden = await request('POST', `/api/exams/${examId}/generate-questions`, {
    cookie: registrarCookie,
    body: { subject: 'Physics', count: 3, topics: 'motion' }
  });
  assert.equal(forbidden.status, 403, JSON.stringify(forbidden.data));

  // Nothing was persisted or started by a rejected request.
  const stored = await Exam.findById(examId).lean();
  assert.equal(stored.referenceContent, '');
  assert.equal(stored.referenceConstants, '');
  assert.notEqual(stored.aiGenerating?.generating, true);
});

test('the password gate hides reference material until the exam opens', async () => {
  const created = await createExam({
    status: 'active',
    examPassword: PASSWORD,
    referenceType: 'constants',
    referenceTitle: 'Physics constants',
    referenceContent: 'g = 9.8 m/s²'
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));

  const gated = await request('GET', `/api/exams/${created.data.exam._id}/session`, { cookie: studentCookie });
  assert.equal(gated.status, 200);
  assert.equal(gated.data.needsPassword, true);
  assert.equal(gated.data.reference, undefined);
  assert.equal(gated.data.exam.referenceContent, undefined);

  const opened = await request('POST', `/api/exams/${created.data.exam._id}/start`, {
    cookie: studentCookie,
    body: { password: PASSWORD }
  });
  assert.equal(opened.status, 200, JSON.stringify(opened.data));
  assert.equal(opened.data.started, true);
  assert.deepEqual(opened.data.reference, {
    type: 'constants',
    title: 'Physics constants',
    content: 'g = 9.8 m/s²'
  });
  assert.equal(opened.data.exam.referenceContent, undefined);
});
