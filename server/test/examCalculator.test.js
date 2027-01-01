const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { startServer, closeServer, request, login } = require('./helpers');
const { Exam, ExamSession } = require('../src/models');

// Covers the whole path a calculator takes: a creator turns it on with their own
// password, students must prove knowledge of that password before the panel
// opens, and the password can never be read back out of the API.

let ctx;
let teacher;
let student;
let teacherCookie;
let studentCookie;

const CALC_PASSWORD = 'maths2026';

async function createExam(extra = {}) {
  const res = await request('POST', '/api/admin/exams', {
    cookie: teacherCookie,
    body: {
      title: 'Algebra Test',
      gradeLevel: 11,
      durationMinutes: 30,
      maxMarks: 10,
      semester: 1,
      ...extra
    }
  });
  assert.equal(res.status, 200, `exam create failed: ${JSON.stringify(res.data)}`);
  // New exams start pending, and a student cannot open a session on a pending
  // exam, so every calculator test needs the exam activated first.
  await request('PUT', `/api/admin/exams/${res.data.exam._id}`, {
    cookie: teacherCookie, body: { status: 'active' }
  });
  return res.data.exam;
}

// Start an in-progress session for a given exam, via the real student endpoint,
// so the tests exercise the same path the exam page uses.
async function startSession(examId) {
  const res = await request('GET', `/api/exams/${examId}/session`, { cookie: studentCookie });
  assert.equal(res.status, 200, `session start failed: ${JSON.stringify(res.data)}`);
  return res.data.session;
}

before(async () => {
  ctx = await startServer();
  const schoolId = ctx.seeded.schoolId;
  teacher = await login('teacher', { schoolId });
  student = await login('student', { schoolId });
  teacherCookie = teacher.cookie;
  studentCookie = student.cookie;
  // Creating a paper is gated on the author having a subject assigned. The
  // seeded homeroom teacher is not a subject teacher, so register one before
  // any exam is authored, mirroring examMarks.test.js.
  const { Subject, TeacherAssignment } = require('../src/models');
  const subject = await Subject.create({ schoolId, name: 'Exam Calculator Subject', gradeLevel: 11 });
  await TeacherAssignment.create({
    schoolId, adminId: ctx.seeded.teacherId, assignmentType: 'subject',
    subjectId: subject._id, gradeLevel: 11
  });
});

after(async () => {
  await closeServer();
});

describe('exam calculator configuration', () => {
  test('calculator is off by default', async () => {
    const exam = await createExam();
    assert.equal(exam.calculatorEnabled, false);
    const stored = await Exam.findById(exam._id);
    assert.equal(stored.calculatorPasswordHash, '', 'no password is stored when the feature is off');
  });

  test('enabling the calculator requires a password', async () => {
    const res = await request('POST', '/api/admin/exams', {
      cookie: teacherCookie,
      body: { title: 'No Password', gradeLevel: 11, calculatorEnabled: true }
    });
    assert.equal(res.status, 400);
    assert.match(res.data.error, /calculator password/i);
  });

  test('rejects a password that is too short to be useful', async () => {
    const res = await request('POST', '/api/admin/exams', {
      cookie: teacherCookie,
      body: { title: 'Weak', gradeLevel: 11, calculatorEnabled: true, calculatorPassword: '12' }
    });
    assert.equal(res.status, 400);
    assert.match(res.data.error, /at least 4/i);
  });

  test('stores the password as a bcrypt hash and never returns it', async () => {
    const exam = await createExam({ calculatorEnabled: true, calculatorPassword: CALC_PASSWORD });
    assert.equal(exam.calculatorEnabled, true);
    assert.equal(exam.calculatorPasswordHash, undefined, 'hash must not be in the API response');

    const stored = await Exam.findById(exam._id);
    assert.ok(stored.calculatorPasswordHash, 'hash is persisted');
    assert.notEqual(stored.calculatorPasswordHash, CALC_PASSWORD, 'password is not stored in the clear');
    assert.match(stored.calculatorPasswordHash, /^\$2[aby]\$/, 'it is a bcrypt hash');
    assert.ok(await bcrypt.compare(CALC_PASSWORD, stored.calculatorPasswordHash), 'the real password verifies');
  });

  test('the student exam-session payload never leaks the hash', async () => {
    const exam = await createExam({ calculatorEnabled: true, calculatorPassword: CALC_PASSWORD });
    const res = await request('GET', `/api/exams/${exam._id}/session`, { cookie: studentCookie });
    assert.equal(res.status, 200);
    const body = JSON.stringify(res.data);
    assert.ok(!body.includes('calculatorPasswordHash'), 'hash key absent from the session payload');
    assert.ok(!body.includes(storedHash(exam._id)), 'hash value absent from the session payload');
    assert.equal(res.data.calculator.enabled, true);
    assert.equal(res.data.calculator.unlocked, false);
    // The student is told how many tries they have, but never the password.
    assert.equal(typeof res.data.calculator.attemptsLeft, 'number');
  });

  test('disabling clears the stored password', async () => {
    const exam = await createExam({ calculatorEnabled: true, calculatorPassword: CALC_PASSWORD });
    const off = await request('PUT', `/api/admin/exams/${exam._id}`, {
      cookie: teacherCookie,
      body: { calculatorEnabled: false }
    });
    assert.equal(off.status, 200);
    const stored = await Exam.findById(exam._id);
    assert.equal(stored.calculatorEnabled, false);
    assert.equal(stored.calculatorPasswordHash, '', 'the shared secret is dropped with the feature');
  });

  test('editing an exam without touching the calculator leaves it enabled', async () => {
    const exam = await createExam({ calculatorEnabled: true, calculatorPassword: CALC_PASSWORD });
    // This PUT deliberately omits calculatorEnabled, mirroring any other editor.
    const res = await request('PUT', `/api/admin/exams/${exam._id}`, {
      cookie: teacherCookie,
      body: { title: 'Algebra Test (Renamed)' }
    });
    assert.equal(res.status, 200);
    const stored = await Exam.findById(exam._id);
    assert.equal(stored.calculatorEnabled, true, 'a title edit must not switch the calculator off');
    assert.ok(stored.calculatorPasswordHash, 'and must not clear the password');
  });

  test('a blank password on edit keeps the existing one', async () => {
    const exam = await createExam({ calculatorEnabled: true, calculatorPassword: CALC_PASSWORD });
    await request('PUT', `/api/admin/exams/${exam._id}`, {
      cookie: teacherCookie,
      body: { calculatorEnabled: true, calculatorPassword: '' }
    });
    const stored = await Exam.findById(exam._id);
    assert.ok(
      await bcrypt.compare(CALC_PASSWORD, stored.calculatorPasswordHash),
      'the original password still works'
    );
  });

  test('a new password replaces the old one', async () => {
    const exam = await createExam({ calculatorEnabled: true, calculatorPassword: CALC_PASSWORD });
    await request('PUT', `/api/admin/exams/${exam._id}`, {
      cookie: teacherCookie,
      body: { calculatorEnabled: true, calculatorPassword: 'newpass99' }
    });
    const stored = await Exam.findById(exam._id);
    assert.ok(await bcrypt.compare('newpass99', stored.calculatorPasswordHash));
    assert.ok(!(await bcrypt.compare(CALC_PASSWORD, stored.calculatorPasswordHash)), 'old password is dead');
  });

  test('the director cannot change another creator\'s calculator', async () => {
    const exam = await createExam({ calculatorEnabled: true, calculatorPassword: CALC_PASSWORD });
    const res = await request('PUT', `/api/admin/exams/${exam._id}`, {
      cookie: (await login('director', { schoolId: ctx.seeded.schoolId })).cookie,
      body: { calculatorEnabled: false }
    });
    // Directors oversee exams read-only; only the creator may edit a paper.
    assert.equal(res.status, 403);
    const stored = await Exam.findById(exam._id);
    assert.equal(stored.calculatorEnabled, true, 'the calculator setting is untouched');
  });

  test('the registrar cannot configure a calculator', async () => {
    // The registrar handles records, not exam authoring.
    const res = await request('POST', '/api/admin/exams', {
      cookie: (await login('registrar', { schoolId: ctx.seeded.schoolId })).cookie,
      body: { title: 'Nope', gradeLevel: 11, calculatorEnabled: true, calculatorPassword: CALC_PASSWORD }
    });
    assert.equal(res.status, 403);
  });
});

describe('exam calculator unlock and lock', () => {
  test('the correct password opens the calculator', async () => {
    const exam = await createExam({ calculatorEnabled: true, calculatorPassword: CALC_PASSWORD });
    const session = await startSession(exam._id);
    const res = await request('POST', '/api/exams/calculator/unlock', {
      cookie: studentCookie,
      body: { sessionId: session._id, password: CALC_PASSWORD }
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.unlocked, true);
    const stored = await ExamSession.findById(session._id);
    assert.equal(stored.calculatorUnlocked, true);
  });

  test('a wrong password is refused and counted, but is not a violation', async () => {
    const exam = await createExam({ calculatorEnabled: true, calculatorPassword: CALC_PASSWORD });
    const session = await startSession(exam._id);
    const res = await request('POST', '/api/exams/calculator/unlock', {
      cookie: studentCookie,
      body: { sessionId: session._id, password: 'wrong' }
    });
    assert.equal(res.status, 401);
    assert.match(res.data.error, /incorrect/i);

    const stored = await ExamSession.findById(session._id);
    assert.equal(stored.calculatorUnlocked, false, 'still locked');
    assert.equal(stored.calculatorAttempts, 1);
    // The important part: mistyping must never risk an auto-submit.
    assert.equal(stored.cheatFlags, 0, 'a mistyped password is not cheating');
    assert.equal(stored.calculatorEvents[stored.calculatorEvents.length - 1].type, 'calculator_wrong_password');
  });

  test('the remaining-attempts hint counts down', async () => {
    const exam = await createExam({ calculatorEnabled: true, calculatorPassword: CALC_PASSWORD });
    const session = await startSession(exam._id);
    const first = await request('POST', '/api/exams/calculator/unlock', {
      cookie: studentCookie, body: { sessionId: session._id, password: 'nope' }
    });
    assert.match(first.data.error, /7 attempts left/);
    await request('POST', '/api/exams/calculator/unlock', {
      cookie: studentCookie, body: { sessionId: session._id, password: 'nope' }
    });
    const third = await request('POST', '/api/exams/calculator/unlock', {
      cookie: studentCookie, body: { sessionId: session._id, password: 'nope' }
    });
    assert.match(third.data.error, /5 attempts left/);
  });

  test('repeated wrong guesses lock the calculator out without flagging', async () => {
    const exam = await createExam({ calculatorEnabled: true, calculatorPassword: CALC_PASSWORD });
    const session = await startSession(exam._id);
    for (let i = 0; i < 8; i += 1) {
      await request('POST', '/api/exams/calculator/unlock', {
        cookie: studentCookie, body: { sessionId: session._id, password: `guess${i}` }
      });
    }
    const stored = await ExamSession.findById(session._id);
    assert.equal(stored.calculatorLockedOut, true);
    assert.equal(stored.cheatFlags, 0, 'still not a violation');

    // Even the correct password is refused once locked out.
    const res = await request('POST', '/api/exams/calculator/unlock', {
      cookie: studentCookie, body: { sessionId: session._id, password: CALC_PASSWORD }
    });
    assert.equal(res.status, 429);
    assert.equal(stored.calculatorUnlocked, false);
  });

  test('a correct password clears earlier failed attempts', async () => {
    const exam = await createExam({ calculatorEnabled: true, calculatorPassword: CALC_PASSWORD });
    const session = await startSession(exam._id);
    for (let i = 0; i < 3; i += 1) {
      await request('POST', '/api/exams/calculator/unlock', {
        cookie: studentCookie, body: { sessionId: session._id, password: 'nope' }
      });
    }
    const ok = await request('POST', '/api/exams/calculator/unlock', {
      cookie: studentCookie, body: { sessionId: session._id, password: CALC_PASSWORD }
    });
    assert.equal(ok.status, 200);
    const stored = await ExamSession.findById(session._id);
    assert.equal(stored.calculatorAttempts, 0, 'back to a clean slate');
    assert.equal(stored.calculatorUnlocks, 1);
  });

  test('unlocking is recorded as usage, not as a violation', async () => {
    const exam = await createExam({ calculatorEnabled: true, calculatorPassword: CALC_PASSWORD });
    const session = await startSession(exam._id);
    await request('POST', '/api/exams/calculator/unlock', {
      cookie: studentCookie, body: { sessionId: session._id, password: CALC_PASSWORD }
    });
    const stored = await ExamSession.findById(session._id);
    assert.equal(stored.cheatFlags, 0, 'allowed calculator use must not count towards auto-submit');
    assert.ok(
      stored.calculatorEvents.some(e => e.type === 'calculator_unlocked'),
      'but it is logged for the invigilator'
    );
  });

  test('the calculator cannot be opened when the exam has none', async () => {
    const exam = await createExam();
    const session = await startSession(exam._id);
    const res = await request('POST', '/api/exams/calculator/unlock', {
      cookie: studentCookie, body: { sessionId: session._id, password: CALC_PASSWORD }
    });
    assert.equal(res.status, 400);
    assert.match(res.data.error, /not enabled/i);
  });

  test('one exam password does not open another exam', async () => {
    const examA = await createExam({ title: 'Geo', calculatorEnabled: true, calculatorPassword: 'geo-pass' });
    await createExam({ title: 'Bio', calculatorEnabled: true, calculatorPassword: 'bio-pass' });
    const sessionA = await startSession(examA._id);
    const res = await request('POST', '/api/exams/calculator/unlock', {
      cookie: studentCookie, body: { sessionId: sessionA._id, password: 'bio-pass' }
    });
    assert.equal(res.status, 401, "exam B's password must not open exam A");
  });

  test('a student cannot unlock the calculator on someone else session', async () => {
    const exam = await createExam({ calculatorEnabled: true, calculatorPassword: CALC_PASSWORD });
    const session = await startSession(exam._id);
    // A real second student in the same school, logging in properly. This is the
    // attack that matters: a classmate who knows the password and guesses the
    // session id, rather than someone with a forged token.
    const { Student } = require('../src/models');
    await Student.create({
      schoolId: ctx.seeded.schoolId, studentId: 'STU2002', firstName: 'Other', lastName: 'Student',
      grade: 11, section: 'A',
      passwordHash: await bcrypt.hash('student123', 10), mustChangePassword: false
    });
    const otherLogin = await request('POST', '/api/auth/login', {
      body: { schoolId: ctx.seeded.schoolId, username: 'STU2002', password: 'student123' }
    });
    assert.equal(otherLogin.status, 200, `second student login failed: ${JSON.stringify(otherLogin.data)}`);

    const res = await request('POST', '/api/exams/calculator/unlock', {
      cookie: otherLogin.cookie, body: { sessionId: session._id, password: CALC_PASSWORD }
    });
    assert.equal(res.status, 404, "another student's session must not be reachable");

    const stored = await ExamSession.findById(session._id);
    assert.equal(stored.calculatorUnlocked, false, 'the real owner session is untouched');
    assert.equal(stored.calculatorUnlocks || 0, 0);
  });

  test('unlocking requires a live session', async () => {
    const exam = await createExam({ calculatorEnabled: true, calculatorPassword: CALC_PASSWORD });
    const session = await startSession(exam._id);
    await ExamSession.findByIdAndUpdate(session._id, { status: 'submitted' });
    const res = await request('POST', '/api/exams/calculator/unlock', {
      cookie: studentCookie, body: { sessionId: session._id, password: CALC_PASSWORD }
    });
    assert.equal(res.status, 400);
    assert.match(res.data.error, /ended/i);
  });

  test('unlock and lock require authentication', async () => {
    const exam = await createExam({ calculatorEnabled: true, calculatorPassword: CALC_PASSWORD });
    const session = await startSession(exam._id);
    assert.equal((await request('POST', '/api/exams/calculator/unlock', {
      body: { sessionId: session._id, password: CALC_PASSWORD }
    })).status, 401);
    assert.equal((await request('POST', '/api/exams/calculator/lock', {
      body: { sessionId: session._id }
    })).status, 401);
  });

  test('locking needs no password and closes the calculator', async () => {
    const exam = await createExam({ calculatorEnabled: true, calculatorPassword: CALC_PASSWORD });
    const session = await startSession(exam._id);
    await request('POST', '/api/exams/calculator/unlock', {
      cookie: studentCookie, body: { sessionId: session._id, password: CALC_PASSWORD }
    });
    const res = await request('POST', '/api/exams/calculator/lock', {
      cookie: studentCookie, body: { sessionId: session._id }
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.unlocked, false);
    const stored = await ExamSession.findById(session._id);
    assert.equal(stored.calculatorUnlocked, false);
    assert.ok(stored.calculatorEvents.some(e => e.type === 'calculator_locked'));
  });

  test('locking survives a page reload being treated as still unlocked', async () => {
    // After locking, re-fetching the session must report the calculator closed,
    // so a student cannot reopen it by refreshing the page.
    const exam = await createExam({ calculatorEnabled: true, calculatorPassword: CALC_PASSWORD });
    const session = await startSession(exam._id);
    await request('POST', '/api/exams/calculator/unlock', {
      cookie: studentCookie, body: { sessionId: session._id, password: CALC_PASSWORD }
    });
    await request('POST', '/api/exams/calculator/lock', {
      cookie: studentCookie, body: { sessionId: session._id }
    });
    const reloaded = await request('GET', `/api/exams/${exam._id}/session`, { cookie: studentCookie });
    assert.equal(reloaded.data.calculator.unlocked, false);
  });
});

// Small helper used above to fetch the raw hash for a leak assertion.
async function storedHash(examId) {
  const doc = await Exam.findById(examId).select('+calculatorPasswordHash');
  return doc ? doc.calculatorPasswordHash : '';
}