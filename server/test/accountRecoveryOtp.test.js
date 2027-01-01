const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const mailer = require('../src/utils/mailer');
const { __resetAllLimiters } = require('../src/middleware/rateLimit');
const { startServer, closeServer, request } = require('./helpers');
const {
  Student, Admin, Parent, SuperAdmin, Registration, RecoveryChallenge
} = require('../src/models');

let ctx;
let outbox = [];
const originalSendOtpEmail = mailer.sendOtpEmail;

before(async () => {
  // Never hit a real SMTP server from tests; capture what the route sends.
  mailer.sendOtpEmail = async (message) => {
    outbox.push(message);
    return { sent: true };
  };
  ctx = await startServer();
});

after(async () => {
  mailer.sendOtpEmail = originalSendOtpEmail;
  await closeServer();
});

beforeEach(() => {
  outbox = [];
  __resetAllLimiters();
});

async function createStudent({ id, first, last, email = '', loginUsername = '', password = 'OldPass123' }) {
  return Student.create({
    schoolId: ctx.seeded.schoolId,
    studentId: id,
    loginUsername,
    firstName: first,
    lastName: last,
    grade: 11,
    section: 'A',
    email,
    passwordHash: await bcrypt.hash(password, 10),
    mustChangePassword: false
  });
}

async function startOtp(body) {
  return request('POST', '/api/auth/recovery/email/start', {
    body: { schoolId: ctx.seeded.schoolId, ...body }
  });
}

async function verifyOtp(challengeToken, otp) {
  return request('POST', '/api/auth/recovery/email/verify', { body: { challengeToken, otp } });
}

function wrongCodeFor(otp) {
  return otp === '000000' ? '111111' : '000000';
}

test('username lookup emails a hashed six-digit code, verifies it, then resets the password', async () => {
  await createStudent({ id: 'STU4001', first: 'Sara', last: 'Bekele', email: 'sara.bekele@example.com' });

  const start = await startOtp({ username: 'STU4001' });
  assert.equal(start.status, 200, JSON.stringify(start.data));
  assert.equal(start.data.ok, true);
  assert.equal(start.data.otpLength, 6);
  assert.equal(start.data.emailHints.length, 1);
  assert.match(start.data.emailHints[0], /^sa•+@example\.com$/);
  assert.ok(start.data.challengeToken);
  assert.ok(new Date(start.data.expiresAt) > new Date());
  assert.equal(start.data.emailHints[0].includes('sara.bekele'), false);
  assert.equal(JSON.stringify(start.data).includes('sara.bekele@example.com'), false);

  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].to, 'sara.bekele@example.com');
  const otp = outbox[0].otp;
  assert.match(otp, /^\d{6}$/);
  assert.equal(JSON.stringify(start.data).includes(otp), false);

  const stored = await RecoveryChallenge.findOne({ challengeToken: start.data.challengeToken });
  assert.ok(stored);
  assert.notEqual(stored.candidates[0].otpHash, otp);
  assert.equal(stored.candidates[0].otpHash.length, 64);

  // An email challenge can never be driven through the questions endpoint.
  const answersGone = await request('POST', '/api/auth/recovery/answer', {
    body: { challengeToken: start.data.challengeToken, answer: 'anything' }
  });
  assert.equal(answersGone.status, 400);
  assert.equal(answersGone.data.code, 'challenge_expired');
  const untouched = await RecoveryChallenge.findOne({ challengeToken: start.data.challengeToken });
  assert.equal(untouched.failedAttempts, 0);

  // A wrong code gets no grant and keeps the same entry boxes in the UI.
  const wrong = await verifyOtp(start.data.challengeToken, wrongCodeFor(otp));
  assert.equal(wrong.status, 401);
  assert.equal(wrong.data.code, 'otp_incorrect');
  assert.equal(wrong.data.attemptsRemaining, 4);
  assert.equal(wrong.data.resetToken, undefined);

  // A malformed code is rejected without spending an attempt.
  const malformed = await verifyOtp(start.data.challengeToken, '123');
  assert.equal(malformed.status, 400);
  assert.equal(malformed.data.code, 'otp_format');

  const verified = await verifyOtp(start.data.challengeToken, otp);
  assert.equal(verified.status, 200, JSON.stringify(verified.data));
  assert.equal(verified.data.verified, true);
  assert.equal(verified.data.username, 'STU4001');
  assert.ok(verified.data.resetToken);

  // The emailed code is single-use and erased once verified.
  const replayCode = await verifyOtp(start.data.challengeToken, otp);
  assert.equal(replayCode.status, 400);
  assert.equal(replayCode.data.code, 'otp_already_used');
  const afterVerify = await RecoveryChallenge.findOne({ challengeToken: start.data.challengeToken });
  assert.equal(afterVerify.candidates.length, 0);
  assert.notEqual(afterVerify.resetToken, verified.data.resetToken);

  const short = await request('POST', '/api/auth/recovery/reset', {
    body: { resetToken: verified.data.resetToken, password: 'short', confirmPassword: 'short' }
  });
  assert.equal(short.status, 400);

  const reset = await request('POST', '/api/auth/recovery/reset', {
    body: { resetToken: verified.data.resetToken, password: 'NewPass1234', confirmPassword: 'NewPass1234' }
  });
  assert.equal(reset.status, 200, JSON.stringify(reset.data));
  assert.equal(reset.data.username, 'STU4001');

  const reused = await request('POST', '/api/auth/recovery/reset', {
    body: { resetToken: verified.data.resetToken, password: 'AnotherPass1234', confirmPassword: 'AnotherPass1234' }
  });
  assert.equal(reused.status, 400);

  const oldLogin = await request('POST', '/api/auth/login', {
    body: { schoolId: ctx.seeded.schoolId, username: 'STU4001', password: 'OldPass123' }
  });
  assert.equal(oldLogin.status, 400);
  const newLogin = await request('POST', '/api/auth/login', {
    body: { schoolId: ctx.seeded.schoolId, username: 'STU4001', password: 'NewPass1234' }
  });
  assert.equal(newLogin.status, 200, JSON.stringify(newLogin.data));
  assert.equal(newLogin.data.portal, 'student');
});

test('an OTP expires on time and locks after five wrong attempts', async () => {
  await createStudent({ id: 'STU4002', first: 'Expiry', last: 'Tester', email: 'expiry.tester@example.com' });
  const start = await startOtp({ username: 'STU4002' });
  assert.equal(start.status, 200, JSON.stringify(start.data));
  const otp = outbox[0].otp;

  await RecoveryChallenge.updateOne(
    { challengeToken: start.data.challengeToken },
    { $set: { expiresAt: new Date(Date.now() - 1000) } }
  );
  const expired = await verifyOtp(start.data.challengeToken, otp);
  assert.equal(expired.status, 400);
  assert.equal(expired.data.code, 'otp_expired');
  assert.equal(expired.data.resetToken, undefined);

  __resetAllLimiters();
  const second = await startOtp({ username: 'STU4002' });
  assert.equal(second.status, 200, JSON.stringify(second.data));
  const secondOtp = outbox[1].otp;

  for (let i = 0; i < 5; i += 1) {
    const miss = await verifyOtp(second.data.challengeToken, wrongCodeFor(secondOtp));
    assert.equal(miss.status, 401, JSON.stringify(miss.data));
    if (i < 4) {
      assert.equal(miss.data.code, 'otp_incorrect');
      assert.equal(miss.data.attemptsRemaining, 4 - i);
    } else {
      assert.equal(miss.data.code, 'too_many_attempts');
      assert.equal(miss.data.attemptsRemaining, 0);
    }
  }
  const afterLock = await verifyOtp(second.data.challengeToken, secondOtp);
  assert.equal(afterLock.status, 400);
  assert.equal(afterLock.data.code, 'otp_expired');
});

test('full-name lookup finds an account and recovers a forgotten username', async () => {
  await createStudent({
    id: 'STU4003', first: 'Hana', last: 'Tadesse',
    email: 'hana.tadesse@example.com', loginUsername: 'hana.private'
  });

  const start = await startOtp({ fullName: '  hana   TADESSE  ' });
  assert.equal(start.status, 200, JSON.stringify(start.data));
  assert.equal(start.data.emailHints.length, 1);
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].to, 'hana.tadesse@example.com');

  const verified = await verifyOtp(start.data.challengeToken, outbox[0].otp);
  assert.equal(verified.status, 200, JSON.stringify(verified.data));
  assert.equal(verified.data.username, 'hana.private');
  assert.equal(verified.data.studentId, 'STU4003');
});

test('a shared full name emails each matching account and whichever code is entered unlocks that account', async () => {
  await createStudent({ id: 'STU4004', first: 'Sam', last: 'Doe', email: 'sam.one@example.com' });
  await createStudent({ id: 'STU4005', first: 'Sam', last: 'Doe', email: 'sam.two@example.com' });

  const start = await startOtp({ fullName: 'Sam Doe' });
  assert.equal(start.status, 200, JSON.stringify(start.data));
  assert.equal(outbox.length, 2);
  assert.equal(start.data.emailHints.length, 2);
  assert.deepEqual(outbox.map((m) => m.to).sort(), ['sam.one@example.com', 'sam.two@example.com']);

  const secondMail = outbox.find((m) => m.to === 'sam.two@example.com');
  const verified = await verifyOtp(start.data.challengeToken, secondMail.otp);
  assert.equal(verified.status, 200, JSON.stringify(verified.data));
  assert.equal(verified.data.username, 'STU4005');

  // The other candidate's code was cleared with the rest of this challenge.
  const otherMail = outbox.find((m) => m.to === 'sam.one@example.com');
  const replay = await verifyOtp(start.data.challengeToken, otherMail.otp);
  assert.equal(replay.status, 400);
  assert.equal(replay.data.code, 'otp_already_used');
});

test('locates staff and guardians by their recorded full name too', async () => {
  await Admin.create({
    schoolId: ctx.seeded.schoolId,
    username: 'staff.locate',
    fullName: 'Lensa Admin',
    email: 'lensa.admin@example.com',
    role: 'subject_teacher',
    passwordHash: await bcrypt.hash('StaffOldPass1', 10)
  });
  await Parent.create({
    schoolId: ctx.seeded.schoolId,
    username: 'parent.locate',
    fullName: 'Tolosa Parent',
    email: 'tolosa.parent@example.com',
    studentIds: ['STU1001'],
    mustChangePassword: false,
    passwordHash: await bcrypt.hash('ParentOldPass1', 10)
  });

  const staffStart = await startOtp({ fullName: 'Lensa Admin' });
  assert.equal(staffStart.status, 200, JSON.stringify(staffStart.data));
  const staffVerified = await verifyOtp(staffStart.data.challengeToken, outbox.find((m) => m.to === 'lensa.admin@example.com').otp);
  assert.equal(staffVerified.status, 200, JSON.stringify(staffVerified.data));
  assert.equal(staffVerified.data.username, 'staff.locate');
  assert.equal(staffVerified.data.userType, 'admin');

  const parentStart = await startOtp({ fullName: 'Tolosa Parent' });
  assert.equal(parentStart.status, 200, JSON.stringify(parentStart.data));
  const parentVerified = await verifyOtp(parentStart.data.challengeToken, outbox.filter((m) => m.to === 'tolosa.parent@example.com').pop().otp);
  assert.equal(parentVerified.status, 200, JSON.stringify(parentVerified.data));
  assert.equal(parentVerified.data.username, 'parent.locate');
  assert.equal(parentVerified.data.userType, 'parent');
});

test('locates the platform owner and pending applicants by full name', async () => {
  const owner = await SuperAdmin.create({
    username: 'owner.otp.lookup',
    fullName: 'Platform Owner OTP',
    email: 'owner.otp@example.com',
    passwordHash: await bcrypt.hash('OwnerOldPass1', 10)
  });
  const ownerStart = await startOtp({
    schoolId: '__superadmin__',
    fullName: 'platform   owner otp'
  });
  assert.equal(ownerStart.status, 200, JSON.stringify(ownerStart.data));
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].to, 'owner.otp@example.com');
  const ownerVerified = await verifyOtp(ownerStart.data.challengeToken, outbox[0].otp);
  assert.equal(ownerVerified.status, 200, JSON.stringify(ownerVerified.data));
  assert.equal(ownerVerified.data.username, owner.username);
  assert.equal(ownerVerified.data.userType, 'superadmin');

  await Registration.create({
    schoolId: ctx.seeded.schoolId,
    status: 'pending',
    step: 4,
    applicantUsername: 'ApplicantOtp1',
    applicationNumber: 'APP-OTP-4008',
    passwordHash: await bcrypt.hash('ApplicantOldPass1', 10),
    studentInfo: { fullName: 'Applicant OTP Student', age: 15, email: 'applicant.otp@example.com' },
    grade: 9,
    section: 'A',
    submittedAt: new Date()
  });
  const applicantStart = await startOtp({ fullName: 'Applicant OTP Student' });
  assert.equal(applicantStart.status, 200, JSON.stringify(applicantStart.data));
  assert.equal(outbox.length, 2);
  assert.equal(outbox[1].to, 'applicant.otp@example.com');
  const applicantVerified = await verifyOtp(applicantStart.data.challengeToken, outbox[1].otp);
  assert.equal(applicantVerified.status, 200, JSON.stringify(applicantVerified.data));
  assert.equal(applicantVerified.data.username, 'ApplicantOtp1');
  assert.equal(applicantVerified.data.userType, 'applicant');
});

test('unknown names and accounts without an email get an identical generic response and send nothing', async () => {
  await createStudent({ id: 'STU4006', first: 'No', last: 'Email', email: '' });

  const noEmail = await startOtp({ username: 'STU4006' });
  const unknown = await startOtp({ username: 'NOBODY-HERE' });
  assert.equal(noEmail.status, 200, JSON.stringify(noEmail.data));
  assert.equal(unknown.status, 200, JSON.stringify(unknown.data));
  assert.equal(outbox.length, 0);
  assert.deepEqual(noEmail.data.emailHints, []);
  assert.deepEqual(unknown.data.emailHints, []);
  assert.equal(noEmail.data.message, unknown.data.message);
  assert.deepEqual(Object.keys(noEmail.data).sort(), Object.keys(unknown.data).sort());
  assert.ok(noEmail.data.challengeToken);
  assert.ok(unknown.data.challengeToken);

  const fake = await verifyOtp(unknown.data.challengeToken, '123456');
  assert.equal(fake.status, 401);
  assert.equal(fake.data.code, 'otp_incorrect');
  assert.equal(fake.data.attemptsRemaining, 4);
  assert.equal(fake.data.resetToken, undefined);
});

test('resend respects its cooldown, invalidates the old code, and is capped', async () => {
  await createStudent({ id: 'STU4007', first: 'Resend', last: 'Tester', email: 'resend.tester@example.com' });
  const start = await startOtp({ username: 'STU4007' });
  assert.equal(start.status, 200, JSON.stringify(start.data));
  const token = start.data.challengeToken;
  const firstOtp = outbox[0].otp;

  const early = await request('POST', '/api/auth/recovery/email/resend', { body: { challengeToken: token } });
  assert.equal(early.status, 429);
  assert.equal(early.data.code, 'resend_cooldown');
  assert.ok(early.data.retryAfter > 0);
  assert.equal(outbox.length, 1);

  await RecoveryChallenge.updateOne(
    { challengeToken: token },
    { $set: { otpLastSentAt: new Date(Date.now() - 60 * 1000) } }
  );
  const resent = await request('POST', '/api/auth/recovery/email/resend', { body: { challengeToken: token } });
  assert.equal(resent.status, 200, JSON.stringify(resent.data));
  assert.equal(outbox.length, 2);
  const secondOtp = outbox[1].otp;
  assert.equal(JSON.stringify(resent.data).includes(secondOtp), false);

  if (firstOtp !== secondOtp) {
    const stale = await verifyOtp(token, firstOtp);
    assert.equal(stale.status, 401);
    assert.equal(stale.data.code, 'otp_incorrect');
  }
  const verified = await verifyOtp(token, secondOtp);
  assert.equal(verified.status, 200, JSON.stringify(verified.data));
  assert.equal(verified.data.username, 'STU4007');

  const cappedStart = await startOtp({ username: 'STU4007' });
  assert.equal(cappedStart.status, 200, JSON.stringify(cappedStart.data));
  await RecoveryChallenge.updateOne(
    { challengeToken: cappedStart.data.challengeToken },
    { $set: { otpResends: 3, otpLastSentAt: new Date(Date.now() - 60 * 1000) } }
  );
  const capped = await request('POST', '/api/auth/recovery/email/resend', {
    body: { challengeToken: cappedStart.data.challengeToken }
  });
  assert.equal(capped.status, 429);
  assert.equal(capped.data.code, 'too_many_resends');
});

test('successful code requests still consume the email-send rate limit', async () => {
  for (let i = 0; i < 5; i += 1) {
    const allowed = await startOtp({ fullName: 'Nobody At All' });
    assert.equal(allowed.status, 200, JSON.stringify(allowed.data));
  }
  const blocked = await startOtp({ fullName: 'Nobody At All' });
  assert.equal(blocked.status, 429);
  assert.match(blocked.data.error, /Too many recovery codes/);
});

test('the old emailed reset-link endpoints are gone', async () => {
  const forgot = await request('POST', '/api/auth/forgot-password', {
    body: { email: 'parent@example.com' }
  });
  assert.equal(forgot.status, 404);
  const reset = await request('POST', '/api/auth/reset-password', {
    body: { token: 'whatever', newPassword: 'anything123' }
  });
  assert.equal(reset.status, 404);
});
