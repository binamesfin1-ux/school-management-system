const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { __resetAllLimiters } = require('../src/middleware/rateLimit');
const {
  startServer, closeServer, request, login
} = require('./helpers');

let ctx;

const QUESTIONS = [
  { question: 'What was the name of your first school?', answer: 'Blue Nile' },
  { question: 'What was the name of the street you grew up on?', answer: 'Kebena 5' },
  { question: 'What was the first book that made an impression on you?', answer: 'The Hobbit' }
];

before(async () => {
  ctx = await startServer();
  __resetAllLimiters();
});
after(async () => { await closeServer(); });

test('a student can set recovery questions, change username/password and reset without losing the student ID', async () => {
  const schoolId = ctx.seeded.schoolId;
  const signedIn = await login('student', { schoolId });
  assert.equal(signedIn.status, 200, JSON.stringify(signedIn.data));
  const cookie = signedIn.cookie;

  const security = await request('GET', '/api/account/security', { cookie });
  assert.equal(security.status, 200);
  assert.equal(security.data.studentId, 'STU1001');
  assert.equal(security.data.recovery.configured, false);
  assert.ok(security.data.availableQuestions.length >= 8);

  // Recovery setup requires the current password.
  const badSetup = await request('PUT', '/api/account/recovery', {
    cookie,
    body: { currentPassword: 'wrong', questions: QUESTIONS }
  });
  assert.equal(badSetup.status, 400);

  const setup = await request('PUT', '/api/account/recovery', {
    cookie,
    body: { currentPassword: 'student123', questions: QUESTIONS }
  });
  assert.equal(setup.status, 200, JSON.stringify(setup.data));
  assert.equal(setup.data.recovery.configured, true);

  const duplicate = await request('PUT', '/api/account/recovery', {
    cookie,
    body: {
      currentPassword: 'student123',
      questions: [QUESTIONS[0], QUESTIONS[0], QUESTIONS[2]]
    }
  });
  assert.equal(duplicate.status, 400);

  const username = await request('PUT', '/api/account/username', {
    cookie,
    body: { username: 'Meron.Alias', currentPassword: 'student123' }
  });
  assert.equal(username.status, 200, JSON.stringify(username.data));
  assert.equal(username.data.studentId, 'STU1001');

  const byAlias = await request('POST', '/api/auth/login', {
    body: { schoolId, username: 'Meron.Alias', password: 'student123' }
  });
  assert.equal(byAlias.status, 200);
  assert.equal(byAlias.data.portal, 'student');

  // The immutable student ID remains a valid sign-in name.
  const byStudentId = await request('POST', '/api/auth/login', {
    body: { schoolId, username: 'STU1001', password: 'student123' }
  });
  assert.equal(byStudentId.status, 200);
  assert.equal(byStudentId.data.student.student_id, 'STU1001');

  const start = await request('POST', '/api/auth/recovery/start', {
    body: { schoolId, username: 'Meron.Alias' }
  });
  assert.equal(start.status, 200, JSON.stringify(start.data));
  assert.equal(start.data.available, true);
  assert.equal(start.data.questions.length, 3);
  assert.equal(start.data.questions[0], QUESTIONS[0].question);

  let challengeToken = start.data.challengeToken;
  let question = start.data.questions[0];

  const wrong = await request('POST', '/api/auth/recovery/answer', {
    body: { challengeToken, answer: 'not the answer' }
  });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.data.attemptsRemaining, 4);

  let resetToken = null;
  for (let index = 0; index < 3; index += 1) {
    const answer = QUESTIONS.find((q) => q.question === question).answer;
    const step = await request('POST', '/api/auth/recovery/answer', {
      body: { challengeToken, answer }
    });
    assert.equal(step.status, 200, JSON.stringify(step.data));
    if (step.data.complete) {
      resetToken = step.data.resetToken;
      assert.ok(resetToken);
    } else {
      assert.equal(step.data.complete, false);
      challengeToken = step.data.challengeToken;
      question = step.data.question;
    }
  }
  assert.ok(resetToken, 'all three answers grant a reset token');

  const tooShort = await request('POST', '/api/auth/recovery/reset', {
    body: { resetToken, password: 'short', confirmPassword: 'short' }
  });
  assert.equal(tooShort.status, 400);

  const reset = await request('POST', '/api/auth/recovery/reset', {
    body: { resetToken, password: 'NewStudentPass1', confirmPassword: 'NewStudentPass1' }
  });
  assert.equal(reset.status, 200, JSON.stringify(reset.data));

  // A reset token is single use.
  const reused = await request('POST', '/api/auth/recovery/reset', {
    body: { resetToken, password: 'AnotherPass1', confirmPassword: 'AnotherPass1' }
  });
  assert.equal(reused.status, 400);

  const oldPassword = await request('POST', '/api/auth/login', {
    body: { schoolId, username: 'Meron.Alias', password: 'student123' }
  });
  assert.equal(oldPassword.status, 400);

  const newPassword = await request('POST', '/api/auth/login', {
    body: { schoolId, username: 'Meron.Alias', password: 'NewStudentPass1' }
  });
  assert.equal(newPassword.status, 200, JSON.stringify(newPassword.data));
  assert.equal(newPassword.data.portal, 'student');

  // Changing the password from Account Security also works after recovery.
  const changed = await request('PUT', '/api/account/password', {
    cookie: newPassword.cookie,
    body: {
      currentPassword: 'NewStudentPass1',
      newPassword: 'EvenNewerPass2',
      confirmPassword: 'EvenNewerPass2'
    }
  });
  assert.equal(changed.status, 200, JSON.stringify(changed.data));

  const finalLogin = await request('POST', '/api/auth/login', {
    body: { schoolId, username: 'STU1001', password: 'EvenNewerPass2' }
  });
  assert.equal(finalLogin.status, 200, JSON.stringify(finalLogin.data));
  assert.equal(finalLogin.data.portal, 'student');
});

test('recovery answers are normalized but a challenge cannot be guessed indefinitely', async () => {
  const schoolId = ctx.seeded.schoolId;
  const bcrypt = require('bcryptjs');
  const { Student } = require('../src/models');
  await Student.create({
    schoolId,
    studentId: 'STU2002',
    firstName: 'Second',
    lastName: 'Student',
    grade: 10,
    passwordHash: await bcrypt.hash('secondPass1', 10),
    mustChangePassword: false
  });
  const signedIn = await request('POST', '/api/auth/login', {
    body: { schoolId, username: 'STU2002', password: 'secondPass1' }
  });
  assert.equal(signedIn.status, 200, JSON.stringify(signedIn.data));
  const cookie = signedIn.cookie;
  await request('PUT', '/api/account/recovery', {
    cookie,
    body: {
      currentPassword: 'secondPass1',
      questions: [
        { question: QUESTIONS[0].question, answer: '  BLUE   nile ' },
        { question: QUESTIONS[1].question, answer: 'kebena 5' },
        { question: QUESTIONS[2].question, answer: 'the hobbit' }
      ]
    }
  });

  const start = await request('POST', '/api/auth/recovery/start', {
    body: { schoolId, username: 'STU2002' }
  });
  assert.equal(start.status, 200, JSON.stringify(start.data));
  let challengeToken = start.data.challengeToken;
  const first = await request('POST', '/api/auth/recovery/answer', {
    body: { challengeToken, answer: 'blue nile' }
  });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  challengeToken = first.data.challengeToken;

  for (let i = 0; i < 5; i += 1) {
    const miss = await request('POST', '/api/auth/recovery/answer', {
      body: { challengeToken, answer: `wrong-${i}` }
    });
    assert.equal(miss.status, 401, JSON.stringify(miss.data));
    if (i === 4) {
      assert.equal(miss.data.code, 'too_many_attempts');
    }
  }
  const locked = await request('POST', '/api/auth/recovery/answer', {
    body: { challengeToken, answer: 'kebena 5' }
  });
  assert.equal(locked.status, 400);
  assert.equal(locked.data.code, 'challenge_expired');
});
