const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, closeServer, request, login } = require('./helpers');

// Teacher-authored practice quizzes: a teacher (or the academic coordinator)
// writes questions by hand or with AI, assigns them to a grade/section, and
// students sit them. Like the self-test they never touch a Mark.

let seeded;

before(async () => {
  ({ seeded } = await startServer());
});
after(async () => {
  await closeServer();
});

async function signIn(role) {
  const r = await login(role, { schoolId: seeded.schoolId });
  assert.equal(r.status, 200, `${role} should sign in`);
  return r;
}

const QUESTIONS = [
  { questionText: 'What is 2 + 2?', options: ['3', '4', '5'], correctIndex: 1, explanation: 'Two and two make four.' },
  { questionText: 'What is 3 x 3?', options: ['6', '9', '12'], correctIndex: 1 }
];

async function createPublishedQuiz(cookie, overrides = {}) {
  const create = await request('POST', '/api/admin/practice-quizzes', {
    cookie,
    body: {
      title: 'Algebra basics', subject: 'Maths', topic: 'Algebra', difficulty: 'easy',
      gradeLevel: 11, section: 'A', questions: QUESTIONS, ...overrides
    }
  });
  assert.equal(create.status, 201, create.data?.error);
  const id = create.data.quiz._id;
  const publish = await request('PUT', `/api/admin/practice-quizzes/${id}`, { cookie, body: { status: 'published' } });
  assert.equal(publish.status, 200);
  return id;
}

test('a teacher authors and publishes a practice quiz', async () => {
  const teacher = await signIn('teacher');
  const id = await createPublishedQuiz(teacher.cookie);

  const list = await request('GET', '/api/admin/practice-quizzes', { cookie: teacher.cookie });
  assert.equal(list.status, 200);
  assert.ok(list.data.quizzes.some(q => q._id === id));

  const found = (await request('GET', `/api/admin/practice-quizzes/${id}`, { cookie: teacher.cookie })).data.quiz;
  assert.equal(found.status, 'published');
  assert.equal(found.questions.length, 2);
});

test('a student only sees published quizzes for their grade and section', async () => {
  const teacher = await signIn('teacher');
  const student = await signIn('student');

  // Grade 11-A (mine) vs grade 11-B (other section) vs grade 9.
  await createPublishedQuiz(teacher.cookie, { title: 'Mine', section: 'A' });
  await createPublishedQuiz(teacher.cookie, { title: 'Other section', section: 'B' });
  await createPublishedQuiz(teacher.cookie, { title: 'Other grade', gradeLevel: 9, section: 'A' });

  const list = await request('GET', '/api/quiz/assigned', { cookie: student.cookie });
  assert.equal(list.status, 200);
  const titles = list.data.quizzes.map(q => q.title);
  assert.ok(titles.includes('Mine'));
  assert.ok(!titles.includes('Other section'));
  assert.ok(!titles.includes('Other grade'));

  // A draft quiz is invisible until it is published.
  const draft = await request('POST', '/api/admin/practice-quizzes', {
    cookie: teacher.cookie,
    body: { title: 'Draft', subject: 'Maths', gradeLevel: 11, section: 'A', questions: QUESTIONS }
  });
  const afterDraft = await request('GET', '/api/quiz/assigned', { cookie: student.cookie });
  assert.ok(!afterDraft.data.quizzes.some(q => q._id === draft.data.quiz._id));
});

test('a student sits an assigned quiz once and answers are redacted until then', async () => {
  const teacher = await signIn('teacher');
  const student = await signIn('student');
  const id = await createPublishedQuiz(teacher.cookie, { title: 'To sit' });

  const before = await request('GET', `/api/quiz/assigned/${id}`, { cookie: student.cookie });
  assert.equal(before.status, 200);
  assert.equal(before.data.attempt, null);
  // The correct answer must not leak before the attempt.
  for (const q of before.data.quiz.questions) {
    assert.equal(q.correctIndex, undefined);
    assert.equal(q.explanation, undefined);
  }

  const answers = before.data.quiz.questions.map((q) => ({ questionId: String(q._id), selectedIndex: 1 }));
  const submit = await request('POST', `/api/quiz/assigned/${id}/submit`, { cookie: student.cookie, body: { answers } });
  assert.equal(submit.status, 200, submit.data?.error);
  assert.equal(submit.data.attempt.score, 2);
  assert.equal(submit.data.attempt.totalPoints, 2);
  assert.equal(submit.data.attempt.percentage, 100);

  // No second attempt.
  const again = await request('POST', `/api/quiz/assigned/${id}/submit`, { cookie: student.cookie, body: { answers } });
  assert.equal(again.status, 409);

  // Now the review carries the correct answers.
  const after = await request('GET', `/api/quiz/assigned/${id}`, { cookie: student.cookie });
  assert.equal(after.data.attempt.percentage, 100);
  assert.equal(typeof after.data.quiz.questions[0].correctIndex, 'number');
});

test('an assigned attempt autosaves, resumes, and only completed rows reach the teacher', async () => {
  const teacher = await signIn('teacher');
  const student = await signIn('student');
  const id = await createPublishedQuiz(teacher.cookie, { title: 'Autosave me' });

  const opened = await request('GET', `/api/quiz/assigned/${id}`, { cookie: student.cookie });
  assert.equal(opened.status, 200);
  const first = opened.data.quiz.questions[0];
  const save = await request('PATCH', `/api/quiz/assigned/${id}/draft`, {
    cookie: student.cookie,
    body: { answers: [{ questionId: String(first._id), selectedIndex: 1 }], markedQuestionIds: [String(first._id)] }
  });
  assert.equal(save.status, 200, JSON.stringify(save.data));
  assert.equal(save.data.answeredCount, 1);

  const resumed = await request('GET', `/api/quiz/assigned/${id}`, { cookie: student.cookie });
  assert.equal(resumed.data.attempt.status, 'in_progress');
  assert.equal(resumed.data.attempt.draftAnswers[0].selectedIndex, 1);
  assert.equal(resumed.data.quiz.questions[0].correctIndex, undefined);

  const beforeSubmit = await request('GET', `/api/admin/practice-quizzes/${id}/attempts`, { cookie: teacher.cookie });
  assert.equal(beforeSubmit.data.attempts.length, 0, 'a draft is not a result');

  const answers = resumed.data.quiz.questions.map((q, i) => ({ questionId: String(q._id), selectedIndex: i === 0 ? 1 : 0 }));
  const submit = await request('POST', `/api/quiz/assigned/${id}/submit`, { cookie: student.cookie, body: { answers } });
  assert.equal(submit.status, 200, submit.data?.error);
  assert.equal(submit.data.attempt.status, 'completed');
  assert.equal(submit.data.attempt.draftAnswers.length, 0);

  const afterSubmit = await request('GET', `/api/admin/practice-quizzes/${id}/attempts`, { cookie: teacher.cookie });
  assert.equal(afterSubmit.data.attempts.length, 1);
});

test('the teacher can read attempts, and directors may read but not author', async () => {
  const teacher = await signIn('teacher');
  const student = await signIn('student');
  const director = await signIn('director');
  const id = await createPublishedQuiz(teacher.cookie, { title: 'Results seen' });

  const before = await request('GET', `/api/quiz/assigned/${id}`, { cookie: student.cookie });
  const answers = before.data.quiz.questions.map((q) => ({ questionId: String(q._id), selectedIndex: 0 }));
  await request('POST', `/api/quiz/assigned/${id}/submit`, { cookie: student.cookie, body: { answers } });

  const attempts = await request('GET', `/api/admin/practice-quizzes/${id}/attempts`, { cookie: teacher.cookie });
  assert.equal(attempts.status, 200);
  assert.equal(attempts.data.attempts.length, 1);
  assert.equal(attempts.data.attempts[0].studentId, 'STU1001');

  const directorList = await request('GET', '/api/admin/practice-quizzes', { cookie: director.cookie });
  assert.equal(directorList.status, 200);

  const directorCreate = await request('POST', '/api/admin/practice-quizzes', {
    cookie: director.cookie, body: { title: 'Nope', subject: 'Maths', gradeLevel: 11, questions: QUESTIONS }
  });
  assert.equal(directorCreate.status, 403);
});

test('publishing an empty quiz is refused and the registrar stays out', async () => {
  const teacher = await signIn('teacher');
  const registrar = await signIn('registrar');

  const draft = await request('POST', '/api/admin/practice-quizzes', {
    cookie: teacher.cookie, body: { title: 'Empty', subject: 'Maths', gradeLevel: 11, section: 'A', questions: [] }
  });
  assert.equal(draft.status, 201);
  const publish = await request('PUT', `/api/admin/practice-quizzes/${draft.data.quiz._id}`, {
    cookie: teacher.cookie, body: { status: 'published' }
  });
  assert.equal(publish.status, 400);

  const registrarList = await request('GET', '/api/admin/practice-quizzes', { cookie: registrar.cookie });
  assert.equal(registrarList.status, 403);
  const registrarCreate = await request('POST', '/api/admin/practice-quizzes', {
    cookie: registrar.cookie, body: { title: 'Nope', subject: 'Maths', gradeLevel: 11, questions: QUESTIONS }
  });
  assert.equal(registrarCreate.status, 403);
});