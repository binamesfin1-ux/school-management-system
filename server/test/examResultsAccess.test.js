const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { startServer, closeServer, request, login } = require('./helpers');
const {
  Admin, Exam, ExamQuestion, ExamSession, ExamAnswer, Subject, TeacherAssignment
} = require('../src/models');
const { passMarkFor } = require('../src/services/passMark');

let ctx;
let teacher;
let academics;
let director;
let registrar;
let subject;
let exam;
let question;
let session;

before(async () => {
  ctx = await startServer();
  const schoolId = ctx.seeded.schoolId;
  teacher = await login('teacher', { schoolId });
  academics = await login('academics', { schoolId });
  director = await login('director', { schoolId });
  registrar = await login('registrar', { schoolId });

  subject = await Subject.create({ schoolId, name: 'Physics Access Subject', gradeLevel: 11 });
  await TeacherAssignment.create({
    schoolId,
    adminId: ctx.seeded.teacherId,
    assignmentType: 'subject',
    subjectId: subject._id,
    gradeLevel: 11
  });

  const created = await request('POST', '/api/admin/exams', {
    cookie: teacher.cookie,
    body: {
      title: 'Physics Midterm',
      gradeLevel: 11,
      durationMinutes: 30,
      maxMarks: 10,
      semester: 1,
      subjectId: subject._id
    }
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  exam = created.data.exam;

  const added = await request('POST', `/api/admin/exams/${exam._id}/questions`, {
    cookie: teacher.cookie,
    body: {
      questionText: 'What is the SI unit of force?',
      questionType: 'mcq',
      options: ['Newton', 'Joule', 'Watt'],
      correctAnswer: '0',
      points: 2
    }
  });
  assert.equal(added.status, 200, JSON.stringify(added.data));
  question = added.data.question;

  session = await ExamSession.create({
    examId: exam._id,
    studentId: ctx.seeded.studentId,
    schoolId,
    status: 'submitted',
    score: 100,
    startTime: new Date(Date.now() - 600000),
    endTime: new Date(),
    cheatFlags: 2
  });
  await ExamAnswer.create({
    sessionId: session._id,
    questionId: question._id,
    studentAnswer: '0',
    isCorrect: true,
    pointsEarned: 2
  });
});

after(async () => {
  await closeServer();
});

test('results rows expose the flat fields the staff tables render for every role', async () => {
  const expectedPassMark = await passMarkFor(ctx.seeded.schoolId, 11);
  for (const account of [teacher, academics, director]) {
    const res = await request('GET', `/api/admin/exams/${exam._id}/results`, { cookie: account.cookie });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.passMark, expectedPassMark, 'print sheet receives the school pass mark for this grade');
    // Pass threshold is a percentage; the raw mark scales with the paper total.
    const expectedRaw = Math.round(((expectedPassMark * 10) / 100) * 100) / 100;
    assert.equal(res.data.passMarkRaw, expectedRaw, 'raw pass mark is threshold% of the paper total');
    assert.equal(res.data.maxMarks, 10);
    assert.equal(res.data.questionCount, 1);
    assert.equal(res.data.results.length, 1);
    const row = res.data.results[0];
    assert.equal(String(row.sessionId), String(session._id));
    assert.equal(row.studentId, 'STU1001');
    assert.equal(row.studentName, 'Test Student');
    assert.equal(row.grade, 11);
    assert.equal(row.section, 'A');
    assert.equal(row.status, 'submitted');
    assert.equal(row.score, 100);
    assert.equal(row.correctCount, 1, 'student shows how many questions they got right');
    assert.equal(row.questionCount, 1, 'and out of how many');
    assert.equal(row.cheatFlags, 2);
    assert.ok(row.submittedAt, 'submitted time is present');
    // The nested shape is preserved for older views.
    assert.equal(String(row.session._id), String(session._id));
    assert.equal(row.student.studentId, 'STU1001');
  }
});

test('session detail includes resolved flat answers alongside the review array', async () => {
  for (const account of [academics, director]) {
    const res = await request('GET', `/api/admin/exams/results/${session._id}`, { cookie: account.cookie });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.ok(Array.isArray(res.data.review), 'legacy review rows remain');
    assert.equal(res.data.review.length, 1);
    assert.ok(Array.isArray(res.data.answers), 'flat answers are present');
    assert.equal(res.data.answers.length, 1);
    const answer = res.data.answers[0];
    assert.equal(String(answer.questionId), String(question._id));
    assert.equal(answer.questionText, 'What is the SI unit of force?');
    assert.equal(answer.studentAnswer, 'Newton');
    assert.equal(answer.correctAnswer, 'Newton');
    assert.equal(answer.isCorrect, true);
    assert.equal(answer.pointsEarned, 2);
    assert.equal(answer.points, 2);
  }
});

test('directors and academics can see every exam and read its questions', async () => {
  for (const account of [academics, director]) {
    const list = await request('GET', '/api/admin/exams', { cookie: account.cookie });
    assert.equal(list.status, 200, JSON.stringify(list.data));
    assert.ok(list.data.exams.some(e => String(e._id) === String(exam._id)), 'exam appears in the admin list');

    const questions = await request('GET', `/api/admin/exams/${exam._id}/questions`, { cookie: account.cookie });
    assert.equal(questions.status, 200, JSON.stringify(questions.data));
    assert.equal(questions.data.questions.length, 1);

    const oversight = await request('GET', '/api/exam-oversight/exams', { cookie: account.cookie });
    assert.equal(oversight.status, 200, JSON.stringify(oversight.data));
    assert.ok(oversight.data.exams.some(e => String(e._id) === String(exam._id)), 'exam appears in oversight');
  }

  const registrarView = await request('GET', `/api/admin/exams/${exam._id}/questions`, { cookie: registrar.cookie });
  assert.equal(registrarView.status, 403);
});

test('only the creator may edit the exam or its questions', async () => {
  for (const account of [academics, director]) {
    const edit = await request('PUT', `/api/admin/exams/${exam._id}`, {
      cookie: account.cookie,
      body: { title: 'Should not save' }
    });
    assert.equal(edit.status, 403, JSON.stringify(edit.data));

    const addQuestion = await request('POST', `/api/admin/exams/${exam._id}/questions`, {
      cookie: account.cookie,
      body: { questionText: 'Blocked question', questionType: 'text', correctAnswer: 'x' }
    });
    assert.equal(addQuestion.status, 403, JSON.stringify(addQuestion.data));

    const editQuestion = await request('PUT', `/api/admin/questions/${question._id}`, {
      cookie: account.cookie,
      body: { questionText: 'Changed by oversight' }
    });
    assert.equal(editQuestion.status, 403, JSON.stringify(editQuestion.data));

    const removeQuestion = await request('DELETE', `/api/admin/questions/${question._id}`, {
      cookie: account.cookie
    });
    assert.equal(removeQuestion.status, 403, JSON.stringify(removeQuestion.data));

    const generate = await request('POST', `/api/exams/${exam._id}/generate-questions`, {
      cookie: account.cookie,
      body: { subject: 'Physics', count: 2, topics: 'motion', focusArea: 'numerical problems' }
    });
    assert.equal(generate.status, 403, JSON.stringify(generate.data));

    const stop = await request('POST', `/api/exams/${exam._id}/generation-stop`, {
      cookie: account.cookie
    });
    assert.equal(stop.status, 403, JSON.stringify(stop.data));
  }

  const creatorEdit = await request('PUT', `/api/admin/exams/${exam._id}`, {
    cookie: teacher.cookie,
    body: { title: 'Physics Midterm (Updated)' }
  });
  assert.equal(creatorEdit.status, 200, JSON.stringify(creatorEdit.data));
  assert.equal(creatorEdit.data.exam.title, 'Physics Midterm (Updated)');

  const stored = await Exam.findById(exam._id).lean();
  assert.equal(stored.title, 'Physics Midterm (Updated)');

  const creatorQuestion = await request('POST', `/api/admin/exams/${exam._id}/questions`, {
    cookie: teacher.cookie,
    body: { questionText: 'Creator question', questionType: 'text', correctAnswer: 'ok', points: 1 }
  });
  assert.equal(creatorQuestion.status, 200, JSON.stringify(creatorQuestion.data));
  const storedQuestion = await ExamQuestion.findById(question._id).lean();
  assert.equal(storedQuestion.questionText, 'What is the SI unit of force?');
});


test('a teacher assigned to the exam subject can manage a shared exam; an unrelated teacher cannot', async () => {
  const passwordHash = await bcrypt.hash('teacher123', 10);
  const coTeacher = await Admin.create({
    schoolId: ctx.seeded.schoolId, username: 'coteacher', fullName: 'Co Teacher',
    passwordHash, role: 'subject_teacher'
  });
  const otherTeacher = await Admin.create({
    schoolId: ctx.seeded.schoolId, username: 'otherteacher', fullName: 'Other Teacher',
    passwordHash, role: 'subject_teacher'
  });
  await TeacherAssignment.create({
    schoolId: ctx.seeded.schoolId, adminId: coTeacher._id,
    assignmentType: 'subject', subjectId: subject._id, gradeLevel: 11
  });
  const otherSubject = await Subject.create({
    schoolId: ctx.seeded.schoolId, name: 'Unrelated Access Subject', gradeLevel: 11
  });
  await TeacherAssignment.create({
    schoolId: ctx.seeded.schoolId, adminId: otherTeacher._id,
    assignmentType: 'subject', subjectId: otherSubject._id, gradeLevel: 11
  });

  const coLogin = await request('POST', '/api/auth/login', {
    body: { schoolId: ctx.seeded.schoolId, username: 'coteacher', password: 'teacher123' }
  });
  const otherLogin = await request('POST', '/api/auth/login', {
    body: { schoolId: ctx.seeded.schoolId, username: 'otherteacher', password: 'teacher123' }
  });
  assert.equal(coLogin.status, 200, JSON.stringify(coLogin.data));
  assert.equal(otherLogin.status, 200, JSON.stringify(otherLogin.data));

  const coEdit = await request('PUT', `/api/admin/exams/${exam._id}`, {
    cookie: coLogin.cookie,
    body: { title: 'Shared exam managed by subject teacher' }
  });
  assert.equal(coEdit.status, 200, JSON.stringify(coEdit.data));
  assert.equal(coEdit.data.exam.title, 'Shared exam managed by subject teacher');

  const coAdd = await request('POST', `/api/admin/exams/${exam._id}/questions`, {
    cookie: coLogin.cookie,
    body: { questionText: 'Shared question', questionType: 'text', correctAnswer: 'ok', points: 1 }
  });
  assert.equal(coAdd.status, 200, JSON.stringify(coAdd.data));

  const otherEdit = await request('PUT', `/api/admin/exams/${exam._id}`, {
    cookie: otherLogin.cookie,
    body: { title: 'Should not save' }
  });
  assert.equal(otherEdit.status, 403, JSON.stringify(otherEdit.data));

  const otherAdd = await request('POST', `/api/admin/exams/${exam._id}/questions`, {
    cookie: otherLogin.cookie,
    body: { questionText: 'Blocked', questionType: 'text', correctAnswer: 'x' }
  });
  assert.equal(otherAdd.status, 403, JSON.stringify(otherAdd.data));
});
