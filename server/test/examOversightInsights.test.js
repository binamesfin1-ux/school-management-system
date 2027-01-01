const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, closeServer, request, login } = require('./helpers');
const { ExamSession, Subject, TeacherAssignment } = require('../src/models');

let ctx;
let teacher;
let academics;
let director;
let subject;
let highExam;
let midExam;
let lowExam;

async function createExam(title) {
  const created = await request('POST', '/api/admin/exams', {
    cookie: teacher.cookie,
    body: {
      title,
      gradeLevel: 11,
      durationMinutes: 30,
      maxMarks: 10,
      semester: 1,
      subjectId: subject._id
    }
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  return created.data.exam;
}

async function addSitting(examId, studentId, score) {
  await ExamSession.create({
    examId,
    studentId,
    schoolId: ctx.seeded.schoolId,
    status: 'submitted',
    score,
    startTime: new Date(Date.now() - 600000),
    endTime: new Date()
  });
}

before(async () => {
  ctx = await startServer();
  const schoolId = ctx.seeded.schoolId;
  teacher = await login('teacher', { schoolId });
  academics = await login('academics', { schoolId });
  director = await login('director', { schoolId });

  subject = await Subject.create({ schoolId, name: 'Biology Insights', gradeLevel: 11 });
  await TeacherAssignment.create({
    schoolId,
    adminId: ctx.seeded.teacherId,
    assignmentType: 'subject',
    subjectId: subject._id,
    gradeLevel: 11
  });

  // Grade 11 defaults to a 75% pass mark in this school.
  highExam = await createExam('Biology 100 Percent');
  await addSitting(highExam._id, 'S-HIGH-1', 90);
  await addSitting(highExam._id, 'S-HIGH-2', 95);

  midExam = await createExam('Biology Half Pass');
  await addSitting(midExam._id, 'S-MID-1', 80);
  await addSitting(midExam._id, 'S-MID-2', 40);
  await addSitting(midExam._id, 'S-MID-3', 80);
  await addSitting(midExam._id, 'S-MID-4', 30);

  lowExam = await createExam('Biology Zero Pass');
  await addSitting(lowExam._id, 'S-LOW-1', 10);
  await addSitting(lowExam._id, 'S-LOW-2', 20);
});

after(async () => {
  await closeServer();
});

test('insights include subject and pass/fail counts for each paper', async () => {
  const res = await request('GET', '/api/exam-oversight/insights', { cookie: academics.cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));

  const byTitle = new Map(res.data.examSummaries.map((row) => [row.title, row]));
  for (const row of byTitle.values()) {
    assert.equal(row.subject, 'Biology Insights');
  }
  const high = byTitle.get('Biology 100 Percent');
  assert.equal(high.submittedCount, 2);
  assert.equal(high.passedCount, 2);
  assert.equal(high.failedCount, 0);
  assert.equal(high.passRate, 100);

  const mid = byTitle.get('Biology Half Pass');
  assert.equal(mid.submittedCount, 4);
  assert.equal(mid.passedCount, 2);
  assert.equal(mid.failedCount, 2);
  assert.equal(mid.passRate, 50);

  const low = byTitle.get('Biology Zero Pass');
  assert.equal(low.passedCount, 0);
  assert.equal(low.failedCount, 2);
  assert.equal(low.passRate, 0);
});

test('priority support excludes healthy papers and orders lowest pass rate first', async () => {
  for (const account of [academics, director]) {
    const res = await request('GET', '/api/exam-oversight/insights', { cookie: account.cookie });
    assert.equal(res.status, 200, JSON.stringify(res.data));

    const lowestTitles = res.data.lowestPassRate.map((row) => row.title);
    assert.deepEqual(lowestTitles, ['Biology Zero Pass', 'Biology Half Pass']);
    assert.ok(!lowestTitles.includes('Biology 100 Percent'), '100% paper is not in priority support');

    const highestTitles = res.data.highestPassRate.map((row) => row.title);
    assert.deepEqual(highestTitles, ['Biology 100 Percent', 'Biology Half Pass', 'Biology Zero Pass']);
  }
});

test('insights remain restricted to oversight roles', async () => {
  const res = await request('GET', '/api/exam-oversight/insights', { cookie: teacher.cookie });
  assert.equal(res.status, 403);
});
