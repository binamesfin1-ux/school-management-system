const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const mongoose = require('mongoose');
const {
  AccountRecovery, RecoveryChallenge, Admin, Student, Parent, SuperAdmin, Registration
} = require('../models');
const {
  recoveryLimiter, resetLimiter, recoveryEmailLimiter, recoveryResendLimiter
} = require('../middleware/rateLimit');
const { logAudit } = require('../services/audit');
const mailer = require('../utils/mailer');
const { resolveOtpSecret } = require('../config/secrets');
const {
  findAccountByUsername, findRecoveryCandidates, verifyAnswer, applyNewPassword,
  actorTypeFor, actorIdFor
} = require('../services/recovery');

const CHALLENGE_TTL_MS = 15 * 60 * 1000;
const RESET_TTL_MS = 15 * 60 * 1000;
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_RESEND_COOLDOWN_MS = 30 * 1000;
const OTP_MAX_RESENDS = 3;
const OTP_MAX_ATTEMPTS = 5;
const OTP_LENGTH = 6;
const MAX_ATTEMPTS = 5;
const PASSWORD_MIN = 8;

function randomToken() {
  return crypto.randomBytes(32).toString('base64url');
}

function hashResetToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function challengeExpired(challenge) {
  return !challenge || challenge.consumedAt || new Date(challenge.expiresAt).getTime() <= Date.now();
}

// OTPs are stored as an HMAC keyed by a server secret and bound to the random
// challenge token, so a database read cannot be brute-forced offline into the
// six digits and a code from one recovery session can never verify another.
function otpSecret() {
  return resolveOtpSecret();
}

function hashOtp(challengeToken, otp) {
  return crypto.createHmac('sha256', otpSecret())
    .update(`${challengeToken}:${otp}`)
    .digest('hex');
}

function safeHashEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

function generateOtp() {
  return String(crypto.randomInt(0, 10 ** OTP_LENGTH)).padStart(OTP_LENGTH, '0');
}

async function deliverOtpEmails(deliveries) {
  for (const item of deliveries) {
    try {
      await mailer.sendOtpEmail({
        to: item.email,
        otp: item.otp,
        fullName: item.displayName,
        username: item.username,
        expiresInMinutes: Math.round(OTP_TTL_MS / 60000)
      });
    } catch (err) {
      // Never surface delivery errors through the public endpoint: a different
      // response for a working address would leak which emails exist.
      console.error('[recovery.js] OTP email delivery failed:', err.message);
    }
  }
}

function otpResponsePayload(challenge, now, message) {
  return {
    ok: true,
    sent: true,
    challengeToken: challenge.challengeToken,
    emailHints: (challenge.candidates || []).map((c) => c.emailHint).filter(Boolean),
    expiresAt: challenge.expiresAt,
    resendAvailableAt: new Date(now.getTime() + OTP_RESEND_COOLDOWN_MS),
    otpLength: OTP_LENGTH,
    message
  };
}

// The response for every username is structurally identical. An unknown name
// and an account without configured questions both get a plain "not available"
// message, so this endpoint cannot be used to enumerate accounts.
function unavailable(res) {
  return res.json({
    available: false,
    questions: [],
    message: 'Question-based recovery is not available for that account. Contact your school office for help.'
  });
}

// ---------- Start ----------
// POST /api/auth/recovery/start { schoolId?, username }
router.post('/start', recoveryLimiter, async (req, res) => {
  try {
    const username = String((req.body && req.body.username) || '').trim();
    const rawSchool = req.body && req.body.schoolId;
    if (!username) return res.status(400).json({ error: 'Enter your username.' });
    if (rawSchool != null && rawSchool !== '' && rawSchool !== '__superadmin__' && !mongoose.isValidObjectId(rawSchool)) {
      return res.status(400).json({ error: 'Choose your school and try again.' });
    }
    const schoolId = rawSchool && rawSchool !== '__superadmin__' ? rawSchool : null;

    const account = await findAccountByUsername({ schoolId, username });
    if (!account) return unavailable(res);

    const recovery = await AccountRecovery.findOne({
      userType: account.userType,
      userId: account.doc._id
    });
    if (!recovery || !recovery.questions || recovery.questions.length !== 3) {
      return unavailable(res);
    }

    const challenge = await RecoveryChallenge.create({
      challengeToken: randomToken(),
      channel: 'questions',
      userType: account.userType,
      userId: account.doc._id,
      schoolId,
      username,
      eligible: true,
      recoveryVersion: recovery.updatedAt || recovery.createdAt || new Date(),
      step: 1,
      failedAttempts: 0,
      maxAttempts: MAX_ATTEMPTS,
      expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS)
    });

    res.json({
      available: true,
      challengeToken: challenge.challengeToken,
      questions: recovery.questions.map((q) => q.question),
      step: 1,
      total: 3,
      expiresAt: challenge.expiresAt
    });
  } catch (err) {
    console.error('[recovery.js] start', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Answer one question ----------
// Answers are submitted one at a time. A correct answer rotates the challenge
// token, so a token copied from a previous request cannot be replayed to skip a
// step, and a wrong answer consumes one of a small, challenge-scoped budget.
router.post('/answer', recoveryLimiter, async (req, res) => {
  try {
    const token = String((req.body && req.body.challengeToken) || '');
    const answer = String((req.body && req.body.answer) || '');
    if (!token) return res.status(400).json({ error: 'Start the recovery process again.' });
    const challenge = await RecoveryChallenge.findOne({ challengeToken: token });
    if (challengeExpired(challenge) || (challenge.channel && challenge.channel !== 'questions') || challenge.resetGranted) {
      return res.status(400).json({ error: 'This recovery session has expired. Start again.', code: 'challenge_expired' });
    }
    if (!challenge.eligible || !challenge.userId) {
      return res.status(400).json({ error: 'This recovery session is no longer valid. Start again.', code: 'challenge_expired' });
    }

    const recovery = await AccountRecovery.findOne({
      userType: challenge.userType,
      userId: challenge.userId
    });
    if (!recovery || recovery.questions.length !== 3) {
      challenge.consumedAt = new Date();
      await challenge.save();
      return res.status(400).json({ error: 'This recovery session is no longer valid. Start again.', code: 'challenge_expired' });
    }
    if (challenge.recoveryVersion
      && recovery.updatedAt
      && new Date(recovery.updatedAt).getTime() !== new Date(challenge.recoveryVersion).getTime()) {
      challenge.consumedAt = new Date();
      await challenge.save();
      return res.status(400).json({ error: 'Your recovery questions were changed. Start again.', code: 'challenge_expired' });
    }
    if (!answer.trim()) {
      return res.status(400).json({ error: 'Enter your answer.' });
    }

    const index = Math.max(0, Math.min(2, Number(challenge.step) - 1));
    const stored = recovery.questions[index];
    const ok = await verifyAnswer(answer, stored && stored.answerHash);
    if (!ok) {
      challenge.failedAttempts += 1;
      const remaining = Math.max(0, (challenge.maxAttempts || MAX_ATTEMPTS) - challenge.failedAttempts);
      if (remaining === 0) {
        challenge.consumedAt = new Date();
        await challenge.save();
        return res.status(401).json({
          error: 'Too many incorrect answers. Start the recovery process again.',
          code: 'too_many_attempts'
        });
      }
      await challenge.save();
      return res.status(401).json({
        error: `That answer is not correct. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`,
        attemptsRemaining: remaining
      });
    }

    challenge.failedAttempts = 0;
    if (challenge.step >= 3) {
      const resetToken = randomToken();
      challenge.step = 4;
      challenge.resetGranted = true;
      challenge.resetToken = hashResetToken(resetToken);
      challenge.expiresAt = new Date(Date.now() + RESET_TTL_MS);
      await challenge.save();
      await logAudit({
        schoolId: challenge.schoolId || null,
        actorType: actorTypeFor(challenge.userType),
        actorId: String(challenge.userId),
        action: 'account_recovery_verified',
        targetType: 'account',
        targetId: String(challenge.userId),
        details: { userType: challenge.userType }
      });
      return res.json({
        complete: true,
        resetToken,
        expiresAt: challenge.expiresAt
      });
    }

    challenge.step += 1;
    challenge.challengeToken = randomToken();
    challenge.expiresAt = new Date(Date.now() + CHALLENGE_TTL_MS);
    await challenge.save();
    res.json({
      complete: false,
      challengeToken: challenge.challengeToken,
      step: challenge.step,
      total: 3,
      question: recovery.questions[challenge.step - 1].question,
      expiresAt: challenge.expiresAt
    });
  } catch (err) {
    console.error('[recovery.js] answer', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Email OTP recovery ----------
// POST /api/auth/recovery/email/start { schoolId?, username? | fullName? }
// Locates the account by username OR full name, then emails a six-digit code
// to the address recorded on the matching account(s). Every lookup returns the
// same response shape and the same generic message; a masked email hint is
// only included after a match so the visitor knows which inbox to check.
router.post('/email/start', recoveryEmailLimiter, async (req, res) => {
  try {
    const body = req.body || {};
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : '';
    const rawSchool = body.schoolId;
    if (!username && !fullName) {
      return res.status(400).json({ error: 'Enter your username or your full name.' });
    }
    if (rawSchool != null && rawSchool !== '' && rawSchool !== '__superadmin__' && !mongoose.isValidObjectId(rawSchool)) {
      return res.status(400).json({ error: 'Choose your school and try again.' });
    }
    const schoolId = rawSchool && rawSchool !== '__superadmin__' ? String(rawSchool) : null;

    const candidates = await findRecoveryCandidates({ schoolId, username, fullName });
    const challengeToken = randomToken();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + OTP_TTL_MS);

    const deliveries = [];
    const storedCandidates = candidates.map((candidate) => {
      const otp = generateOtp();
      deliveries.push({
        email: candidate.email,
        displayName: candidate.displayName,
        username: candidate.username,
        otp
      });
      return {
        userType: candidate.userType,
        userId: candidate.userId,
        username: candidate.username,
        studentId: candidate.studentId,
        displayName: candidate.displayName,
        email: candidate.email,
        emailHint: candidate.emailHint,
        otpHash: hashOtp(challengeToken, otp)
      };
    });

    // Only the newest code for an account should stay usable. Starting again
    // invalidates earlier emailed codes for the same account(s).
    if (candidates.length) {
      await RecoveryChallenge.updateMany({
        channel: 'email',
        consumedAt: null,
        'candidates.userId': { $in: candidates.map((c) => c.userId) }
      }, { $set: { consumedAt: new Date(), eligible: false, candidates: [] } });
    }

    const challenge = await RecoveryChallenge.create({
      challengeToken,
      channel: 'email',
      schoolId,
      eligible: storedCandidates.length > 0,
      candidates: storedCandidates,
      failedAttempts: 0,
      maxAttempts: OTP_MAX_ATTEMPTS,
      otpLastSentAt: now,
      otpResends: 0,
      expiresAt
    });

    await deliverOtpEmails(deliveries);
    res.json(otpResponsePayload(
      challenge,
      now,
      `If those details match an account with an email on file, a ${OTP_LENGTH}-digit code is on its way. It expires in ${Math.round(OTP_TTL_MS / 60000)} minutes.`
    ));
  } catch (err) {
    console.error('[recovery.js] email/start', err);
    res.status(500).json({ error: 'Server error' });
  }
});

async function handleWrongOtp(res, challenge) {
  const maxAttempts = challenge.maxAttempts || OTP_MAX_ATTEMPTS;
  challenge.failedAttempts = (challenge.failedAttempts || 0) + 1;
  const remaining = Math.max(0, maxAttempts - challenge.failedAttempts);
  if (remaining === 0) {
    challenge.consumedAt = new Date();
    challenge.eligible = false;
    challenge.candidates = [];
    await challenge.save();
    return res.status(401).json({
      error: 'Too many incorrect codes. Request a new code and try again.',
      code: 'too_many_attempts',
      attemptsRemaining: 0
    });
  }
  await challenge.save();
  return res.status(401).json({
    error: `That code is not correct. Check the email and try again. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`,
    code: 'otp_incorrect',
    attemptsRemaining: remaining
  });
}

// POST /api/auth/recovery/email/verify { challengeToken, otp }
// A wrong/expired/locked code returns 401/400 and grants nothing. Only a
// matching code in the same session creates the one-time reset grant.
router.post('/email/verify', recoveryLimiter, async (req, res) => {
  try {
    const body = req.body || {};
    const challengeToken = typeof body.challengeToken === 'string' ? body.challengeToken : '';
    const otp = typeof body.otp === 'string' ? body.otp.trim() : '';
    if (!challengeToken) {
      return res.status(400).json({ error: 'Start the recovery process again.', code: 'otp_expired' });
    }
    if (!new RegExp(`^\\d{${OTP_LENGTH}}$`).test(otp)) {
      return res.status(400).json({ error: `Enter the ${OTP_LENGTH}-digit code from your email.`, code: 'otp_format' });
    }

    const challenge = await RecoveryChallenge.findOne({ challengeToken, channel: 'email' });
    const now = new Date();
    if (!challenge) {
      return res.status(400).json({ error: 'This code has expired or is no longer valid. Request a new code.', code: 'otp_expired' });
    }
    if (challenge.resetGranted) {
      return res.status(400).json({ error: 'This code was already verified. Choose your new password or start again.', code: 'otp_already_used' });
    }
    if (challenge.consumedAt || new Date(challenge.expiresAt).getTime() <= now.getTime()) {
      return res.status(400).json({ error: 'This code has expired or is no longer valid. Request a new code.', code: 'otp_expired' });
    }

    // A decoy challenge (no matching account/email) behaves exactly like a
    // wrong code so probing the endpoint cannot distinguish real accounts.
    const matched = (challenge.candidates || []).find((candidate) => (
      candidate.otpHash && safeHashEqual(candidate.otpHash, hashOtp(challengeToken, otp))
    ));
    if (!matched) return handleWrongOtp(res, challenge);

    const info = {
      userType: matched.userType,
      userId: matched.userId,
      username: matched.username,
      studentId: matched.studentId || '',
      displayName: matched.displayName || ''
    };
    const resetToken = randomToken();
    challenge.failedAttempts = 0;
    challenge.userType = info.userType;
    challenge.userId = info.userId;
    challenge.username = info.username;
    challenge.step = 4;
    challenge.resetGranted = true;
    challenge.resetToken = hashResetToken(resetToken);
    challenge.expiresAt = new Date(now.getTime() + RESET_TTL_MS);
    // The emailed code is single use: erase every candidate/hash right away.
    challenge.candidates = [];
    await challenge.save();

    // Consume other recovery codes for the same account, so a code requested
    // earlier can never be replayed after a successful verification.
    await RecoveryChallenge.updateMany({
      channel: 'email',
      _id: { $ne: challenge._id },
      consumedAt: null,
      'candidates.userId': info.userId
    }, { $set: { consumedAt: now, eligible: false, candidates: [] } });

    await logAudit({
      schoolId: challenge.schoolId || null,
      actorType: actorTypeFor(info.userType),
      actorId: String(info.userId),
      action: 'account_recovery_verified',
      targetType: 'account',
      targetId: String(info.userId),
      details: { userType: info.userType, method: 'email_otp' }
    });

    res.json({
      ok: true,
      verified: true,
      resetToken,
      expiresAt: challenge.expiresAt,
      username: info.username,
      studentId: info.studentId,
      userType: info.userType,
      displayName: info.displayName
    });
  } catch (err) {
    console.error('[recovery.js] email/verify', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/auth/recovery/email/resend { challengeToken }
// Issues fresh codes for the same located account(s) after a short cooldown,
// up to a small cap. Old codes stop working the moment new ones are issued.
router.post('/email/resend', recoveryResendLimiter, async (req, res) => {
  try {
    const body = req.body || {};
    const challengeToken = typeof body.challengeToken === 'string' ? body.challengeToken : '';
    if (!challengeToken) {
      return res.status(400).json({ error: 'Start the recovery process again.', code: 'otp_expired' });
    }
    const challenge = await RecoveryChallenge.findOne({ challengeToken, channel: 'email' });
    if (!challenge || challenge.consumedAt || challenge.resetGranted) {
      return res.status(400).json({ error: 'This recovery session has ended. Start again.', code: 'otp_expired' });
    }
    if ((challenge.otpResends || 0) >= OTP_MAX_RESENDS) {
      challenge.consumedAt = new Date();
      challenge.eligible = false;
      challenge.candidates = [];
      await challenge.save();
      return res.status(429).json({
        error: 'Too many codes requested for this recovery. Start again.',
        code: 'too_many_resends'
      });
    }
    const now = new Date();
    const lastSent = challenge.otpLastSentAt ? new Date(challenge.otpLastSentAt).getTime() : 0;
    const elapsed = now.getTime() - lastSent;
    if (elapsed < OTP_RESEND_COOLDOWN_MS) {
      const retryAfter = Math.ceil((OTP_RESEND_COOLDOWN_MS - elapsed) / 1000);
      res.setHeader('Retry-After', retryAfter);
      return res.status(429).json({
        error: `Please wait ${retryAfter} second${retryAfter === 1 ? '' : 's'} before requesting another code.`,
        code: 'resend_cooldown',
        retryAfter
      });
    }

    const deliveries = [];
    for (const candidate of challenge.candidates || []) {
      const otp = generateOtp();
      candidate.otpHash = hashOtp(challengeToken, otp);
      deliveries.push({
        email: candidate.email,
        displayName: candidate.displayName,
        username: candidate.username,
        otp
      });
    }
    challenge.failedAttempts = 0;
    challenge.otpResends = (challenge.otpResends || 0) + 1;
    challenge.otpLastSentAt = now;
    challenge.expiresAt = new Date(now.getTime() + OTP_TTL_MS);
    await challenge.save();

    await deliverOtpEmails(deliveries);
    res.json(otpResponsePayload(
      challenge,
      now,
      `A new ${OTP_LENGTH}-digit code is on its way. It expires in ${Math.round(OTP_TTL_MS / 60000)} minutes.`
    ));
  } catch (err) {
    console.error('[recovery.js] email/resend', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Complete the reset ----------
router.post('/reset', resetLimiter, async (req, res) => {
  try {
    const token = String((req.body && req.body.resetToken) || '');
    const password = String((req.body && req.body.password) || '');
    const confirm = req.body && req.body.confirmPassword !== undefined
      ? String(req.body.confirmPassword) : password;
    if (!token) return res.status(400).json({ error: 'This reset link is no longer valid. Start again.' });
    if (password.length < PASSWORD_MIN) {
      return res.status(400).json({ error: `Choose a password of at least ${PASSWORD_MIN} characters.` });
    }
    if (password !== confirm) {
      return res.status(400).json({ error: 'The two passwords do not match.' });
    }

    const challenge = await RecoveryChallenge.findOne({
      resetToken: hashResetToken(token),
      resetGranted: true,
      consumedAt: null,
      expiresAt: { $gt: new Date() }
    });
    if (!challenge || !challenge.userId) {
      return res.status(400).json({ error: 'This reset link has expired or was already used. Start again.', code: 'reset_expired' });
    }

    const model = {
      applicant: Registration, student: Student, parent: Parent,
      admin: Admin, superadmin: SuperAdmin
    }[challenge.userType];
    const doc = model ? await model.findById(challenge.userId) : null;
    if (!doc) {
      challenge.consumedAt = new Date();
      await challenge.save();
      return res.status(400).json({ error: 'This account is no longer available. Contact your school office.' });
    }

    const account = { userType: challenge.userType, doc, schoolId: challenge.schoolId };
    const passwordHash = await bcrypt.hash(password, 12);
    await applyNewPassword(account, passwordHash);

    // Single use: this challenge (and any sibling grants) can never reset again.
    challenge.consumedAt = new Date();
    await challenge.save();
    await RecoveryChallenge.updateMany(
      { userType: challenge.userType, userId: challenge.userId, _id: { $ne: challenge._id } },
      { $set: { consumedAt: new Date(), resetGranted: false, eligible: false } }
    );

    await logAudit({
      schoolId: challenge.schoolId || null,
      actorType: actorTypeFor(challenge.userType),
      actorId: actorIdFor(account),
      action: 'account_password_reset',
      targetType: 'account',
      targetId: String(challenge.userId),
      details: {
        userType: challenge.userType,
        method: challenge.channel === 'email' ? 'email_otp' : 'recovery_questions'
      }
    }).catch(() => {});

    res.json({ ok: true, username: challenge.username });
  } catch (err) {
    console.error('[recovery.js] reset', err);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
