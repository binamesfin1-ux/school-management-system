const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { startServer, closeServer, request, login } = require('./helpers');

// Every education feature ships free, so the Pro gate is dormant by default.
// The paid-plan plumbing is still tested here with PREMIUM_GATING=on so a
// future deployment can switch it back on with confidence.
//
// The seeded school is on Pro; this suite also stands up a second, free school
// to prove the gate (when enabled) is per-school rather than global.

let seeded;

before(async () => {
  ({ seeded } = await startServer());
});
after(async () => {
  await closeServer();
});

async function withPremiumGating(fn) {
  const saved = process.env.PREMIUM_GATING;
  process.env.PREMIUM_GATING = 'on';
  try {
    return await fn();
  } finally {
    if (saved === undefined) delete process.env.PREMIUM_GATING;
    else process.env.PREMIUM_GATING = saved;
  }
}

async function makeFreeSchool() {
  const { School, Admin, Student, Exam } = require('../src/models');
  const school = await School.create({ name: 'Free School', isPremium: false, premium: { active: false } });
  const admin = await Admin.create({
    schoolId: school._id, username: 'director', fullName: 'Free Director',
    passwordHash: await bcrypt.hash('director123', 10), role: 'admin'
  });
  const student = await Student.create({
    schoolId: school._id, studentId: 'STU1001', firstName: 'Free', lastName: 'Student',
    grade: 11, section: 'A',
    passwordHash: await bcrypt.hash('student123', 10), mustChangePassword: false
  });
  const exam = await Exam.create({ schoolId: school._id, title: 'Free Exam', gradeLevel: 11, createdBy: admin._id });
  return { school, admin, student, exam };
}

test('the plan state is reported at login and on /auth/me', async () => {
  const free = await makeFreeSchool();

  const freeLogin = await login('director', { schoolId: String(free.school._id) });
  assert.equal(freeLogin.status, 200);
  assert.equal(freeLogin.data.admin.is_premium, false);
  const freeMe = await request('GET', '/api/auth/me', { cookie: freeLogin.cookie });
  assert.equal(freeMe.data.session.is_premium, false);

  const paidLogin = await login('director', { schoolId: seeded.schoolId });
  assert.equal(paidLogin.status, 200);
  assert.equal(paidLogin.data.admin.is_premium, true);
  const paidMe = await request('GET', '/api/auth/me', { cookie: paidLogin.cookie });
  assert.equal(paidMe.data.session.is_premium, true);
});

test('a free school is never asked to upgrade while gating is off', async () => {
  const free = await makeFreeSchool();

  const adminLogin = await login('director', { schoolId: String(free.school._id) });
  const studentLogin = await login('student', { schoolId: String(free.school._id) });
  assert.equal(adminLogin.status, 200);
  assert.equal(studentLogin.status, 200);

  // The model may be offline (503) in CI, but the paywall must not be what
  // stops a feature: no 402 and no premiumRequired flag.
  const quiz = await request('POST', '/api/quiz/generate', {
    cookie: studentLogin.cookie,
    body: { subject: 'Maths', topic: 'Fractions', difficulty: 'medium', count: 5 }
  });
  assert.notEqual(quiz.status, 402);
  assert.notEqual(quiz.data.premiumRequired, true);

  const chat = await request('POST', '/api/bnexus', {
    cookie: studentLogin.cookie,
    body: { action: 'chat', message: 'hello' }
  });
  assert.notEqual(chat.status, 402);
  assert.notEqual(chat.data.premiumRequired, true);

  const gen = await request('POST', `/api/exams/${free.exam._id}/generate-questions`, {
    cookie: adminLogin.cookie,
    body: { count: 3 }
  });
  assert.notEqual(gen.status, 402);
  assert.notEqual(gen.data.premiumRequired, true);
});

test('with PREMIUM_GATING=on a free school is refused with 402 again', async () => {
  const free = await makeFreeSchool();

  const adminLogin = await login('director', { schoolId: String(free.school._id) });
  const studentLogin = await login('student', { schoolId: String(free.school._id) });
  assert.equal(adminLogin.status, 200);
  assert.equal(studentLogin.status, 200);

  await withPremiumGating(async () => {
    const quiz = await request('POST', '/api/quiz/generate', {
      cookie: studentLogin.cookie,
      body: { subject: 'Maths', topic: 'Fractions', difficulty: 'medium', count: 5 }
    });
    assert.equal(quiz.status, 402);
    assert.equal(quiz.data.premiumRequired, true);

    const chat = await request('POST', '/api/bnexus', {
      cookie: studentLogin.cookie,
      body: { action: 'chat', message: 'hello' }
    });
    assert.equal(chat.status, 402);
    assert.equal(chat.data.premiumRequired, true);

    const gen = await request('POST', `/api/exams/${free.exam._id}/generate-questions`, {
      cookie: adminLogin.cookie,
      body: { count: 3 }
    });
    assert.equal(gen.status, 402);
    assert.equal(gen.data.premiumRequired, true);
  });
});

test('a Pro school is not blocked by the gate', async () => {
  const studentLogin = await login('student', { schoolId: seeded.schoolId });
  assert.equal(studentLogin.status, 200);

  // Whether the model is up (200) or not (503) is environmental; what matters is
  // that the paywall is not what stops a Pro school.
  const quiz = await request('POST', '/api/quiz/generate', {
    cookie: studentLogin.cookie,
    body: { subject: 'Maths', topic: 'Fractions', difficulty: 'medium', count: 5 }
  });
  assert.notEqual(quiz.status, 402);
});