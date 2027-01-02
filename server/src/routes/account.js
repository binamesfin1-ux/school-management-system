const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const {
  Admin, Student, Parent, SuperAdmin, Registration
} = require('../models');
const { requireAnyAuthenticated, signToken } = require('../middleware/auth');
const { passwordChangeLimiter } = require('../middleware/rateLimit');
const { logAudit } = require('../services/audit');
const { authCookieOptions } = require('../config/cookies');
const {
  RECOVERY_QUESTIONS, validateQuestions, hashAnswer
} = require('../services/recovery');

const PASSWORD_MIN = 8;
const PASSWORD_HASH_ROUNDS = 12;
const USERNAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{2,39}$/;

// Mirrors routes/auth.js exactly: a refreshed token must replace the httpOnly
// cookie with the same flags, or the browser keeps the stale one.
function refreshCookie(res, payload) {
  const token = signToken(payload);
  res.cookie('token', token, {
    ...authCookieOptions(process.env, res.req),
    maxAge: 7 * 24 * 60 * 60 * 1000
  });
  return token;
}

async function resolveAccount(session) {
  if (session.portal === 'student') {
    const doc = await Student.findOne({ schoolId: session.school_id, studentId: session.student_id });
    return doc ? { userType: 'student', doc, username: doc.studentId } : null;
  }
  if (session.portal === 'parent') {
    const doc = await Parent.findOne({ schoolId: session.school_id, username: session.username });
    return doc ? { userType: 'parent', doc, username: doc.username } : null;
  }
  if (session.portal === 'admin') {
    const doc = await Admin.findOne({ _id: session.admin_id, schoolId: session.school_id });
    return doc ? { userType: 'admin', doc, username: doc.username } : null;
  }
  if (session.portal === 'applicant') {
    const doc = await Registration.findOne({ _id: session.registration_id, schoolId: session.school_id });
    return doc ? { userType: 'applicant', doc, username: doc.applicantUsername } : null;
  }
  if (session.portal === 'superadmin') {
    const doc = await SuperAdmin.findById(session.super_admin_id);
    return doc ? { userType: 'superadmin', doc, username: doc.username } : null;
  }
  return null;
}

function usernameOf(account) {
  if (account.userType === 'student') return account.doc.studentId;
  if (account.userType === 'applicant') return account.doc.applicantUsername;
  return account.doc.username;
}

async function usernameTaken(account, candidate) {
  const schoolId = account.doc.schoolId;
  const selfId = account.doc._id;
  if (!schoolId) {
    const other = await SuperAdmin.exists({ username: candidate, _id: { $ne: selfId } });
    return !!other;
  }
  const [admin, student, parent, applicant] = await Promise.all([
    Admin.exists({ schoolId, username: candidate }),
    Student.exists({
      schoolId,
      _id: { $ne: selfId },
      $or: [{ studentId: candidate }, { loginUsername: candidate }]
    }),
    Parent.exists({ schoolId, username: candidate, _id: { $ne: selfId } }),
    Registration.exists({
      schoolId,
      _id: { $ne: selfId },
      applicantUsername: candidate
    })
  ]);
  return !!(admin || student || parent || applicant);
}

function usernamePayload(account, nextUsername) {
  const doc = account.doc;
  if (account.userType === 'student') {
    return {
      portal: 'student', school_id: doc.schoolId, student_id: doc.studentId,
      first_name: doc.firstName, last_name: doc.lastName,
      ws_token: account.session.ws_token, is_suspended: doc.isSuspended,
      must_change_password: doc.mustChangePassword !== false
    };
  }
  if (account.userType === 'parent') {
    return {
      portal: 'parent', school_id: doc.schoolId, username: nextUsername,
      full_name: doc.fullName, must_change_password: doc.mustChangePassword
    };
  }
  if (account.userType === 'admin') {
    return {
      portal: 'admin', school_id: doc.schoolId, admin_id: doc._id,
      username: nextUsername, full_name: doc.fullName, role: doc.role,
      homeroom_grade: doc.homeroomGrade, homeroom_section: doc.homeroomSection,
      higher_exam_creator: doc.higherExamCreator === true
    };
  }
  if (account.userType === 'applicant') {
    return {
      portal: 'applicant', school_id: doc.schoolId, registration_id: doc._id,
      applicant_username: nextUsername, must_change_password: false
    };
  }
  return { portal: 'superadmin', super_admin_id: doc._id, username: nextUsername, must_change_password: doc.mustChangePassword };
}

async function applyPassword(account, newPassword) {
  const hash = await bcrypt.hash(newPassword, PASSWORD_HASH_ROUNDS);
  const doc = account.doc;
  doc.passwordHash = hash;
  if (doc.mustChangePassword !== undefined) doc.mustChangePassword = false;
  if (doc.resetToken !== undefined) doc.resetToken = null;
  if (doc.resetTokenExpiry !== undefined) doc.resetTokenExpiry = null;
  await doc.save();

  // An applicant and the student created on approval are one person with one
  // set of credentials. Changing either keeps both in step so the original
  // username keeps working after the portal upgrade.
  if (account.userType === 'applicant') {
    await Student.updateOne(
      { schoolId: doc.schoolId, registrationId: doc._id },
      { $set: { passwordHash: hash } }
    );
  } else if (account.userType === 'student' && doc.registrationId) {
    await Registration.updateOne(
      { _id: doc.registrationId, schoolId: doc.schoolId },
      { $set: { passwordHash: hash } }
    );
  }
}

function audit(session, account, action, details = {}) {
  return logAudit({
    schoolId: account.doc.schoolId || session.school_id || null,
    actorType: session.portal === 'applicant' ? 'applicant' : session.portal,
    actorId: account.userType === 'student' ? account.doc.studentId
      : account.userType === 'applicant' ? String(account.doc._id)
        : String(account.doc._id),
    action,
    targetType: 'account',
    targetId: String(account.doc._id),
    details
  }).catch(() => {});
}

// ---------- Account security overview ----------
router.get('/security', requireAnyAuthenticated, async (req, res) => {
  try {
    const account = await resolveAccount(req.session);
    if (!account) return res.status(401).json({ error: 'Account not found.' });
    account.session = req.session;
    const { AccountRecovery } = require('../models');
    const recovery = await AccountRecovery.findOne({
      userType: account.userType,
      userId: account.doc._id
    }).lean();
    res.json({
      username: usernameOf(account),
      displayUsername: account.userType === 'student'
        ? (account.doc.loginUsername || account.doc.studentId)
        : usernameOf(account),
      studentId: account.userType === 'student' ? account.doc.studentId : undefined,
      loginUsername: account.userType === 'student' ? (account.doc.loginUsername || '') : undefined,
      userType: account.userType,
      recovery: {
        configured: !!(recovery && recovery.questions && recovery.questions.length === 3),
        questions: recovery ? recovery.questions.map((q) => q.question) : [],
        updatedAt: recovery ? recovery.updatedAt : null
      },
      availableQuestions: RECOVERY_QUESTIONS,
      passwordMinLength: PASSWORD_MIN
    });
  } catch (err) {
    console.error('[account.js] security', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Username ----------
router.put('/username', passwordChangeLimiter, requireAnyAuthenticated, async (req, res) => {
  try {
    const account = await resolveAccount(req.session);
    if (!account) return res.status(401).json({ error: 'Account not found.' });
    account.session = req.session;
    const currentPassword = String((req.body && req.body.currentPassword) || '');
    const nextUsername = String((req.body && req.body.username) || '').trim();
    if (!currentPassword) return res.status(400).json({ error: 'Enter your current password to change your username.' });
    if (!(await bcrypt.compare(currentPassword, account.doc.passwordHash || ''))) {
      return res.status(400).json({ error: 'Your current password is not correct.' });
    }
    if (!USERNAME_RE.test(nextUsername)) {
      return res.status(400).json({
        error: 'Use 3–40 letters, numbers, dots, underscores or hyphens, starting with a letter or number.'
      });
    }
    if (account.userType === 'student' && nextUsername.toLowerCase() === String(account.doc.studentId).toLowerCase()) {
      return res.status(400).json({ error: 'Choose a username different from your student ID.' });
    }
    if (nextUsername === usernameOf(account)) {
      return res.status(400).json({ error: 'That is already your username.' });
    }
    if (await usernameTaken(account, nextUsername)) {
      return res.status(409).json({ error: 'That username is already in use. Try another one.' });
    }

    let refresh = null;
    if (account.userType === 'student') {
      account.doc.loginUsername = nextUsername;
    } else if (account.userType === 'applicant') {
      account.doc.applicantUsername = nextUsername;
    } else {
      account.doc.username = nextUsername;
    }
    await account.doc.save();

    // The old username leaves every credential surface immediately; the JWT for
    // parent/admin/applicant carries the name, so it must be reissued.
    if (account.userType !== 'student') {
      refresh = refreshCookie(res, usernamePayload(account, nextUsername));
    }

    await audit(req.session, account, 'account_username_change', { userType: account.userType });
    res.json({
      ok: true,
      username: nextUsername,
      // Students keep their immutable student ID as the primary sign-in name.
      studentId: account.userType === 'student' ? account.doc.studentId : undefined,
      token: refresh || undefined
    });
  } catch (err) {
    console.error('[account.js] username', err);
    if (err && err.code === 11000) {
      return res.status(409).json({ error: 'That username is already in use. Try another one.' });
    }
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Password ----------
router.put('/password', passwordChangeLimiter, requireAnyAuthenticated, async (req, res) => {
  try {
    const account = await resolveAccount(req.session);
    if (!account) return res.status(401).json({ error: 'Account not found.' });
    account.session = req.session;
    const currentPassword = String((req.body && req.body.currentPassword) || '');
    const newPassword = String((req.body && req.body.newPassword) || '');
    const confirmPassword = req.body && req.body.confirmPassword !== undefined
      ? String(req.body.confirmPassword) : newPassword;
    if (!currentPassword) return res.status(400).json({ error: 'Enter your current password.' });
    if (!(await bcrypt.compare(currentPassword, account.doc.passwordHash || ''))) {
      return res.status(400).json({ error: 'Your current password is not correct.' });
    }
    if (newPassword.length < PASSWORD_MIN) {
      return res.status(400).json({ error: `Your new password must be at least ${PASSWORD_MIN} characters.` });
    }
    if (newPassword !== confirmPassword) {
      return res.status(400).json({ error: 'The new password and confirmation do not match.' });
    }
    if (newPassword === currentPassword) {
      return res.status(400).json({ error: 'Choose a new password that is different from your current one.' });
    }
    await applyPassword(account, newPassword);
    await audit(req.session, account, 'account_password_change', { userType: account.userType });
    res.json({ ok: true });
  } catch (err) {
    console.error('[account.js] password', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Recovery questions ----------
router.put('/recovery', passwordChangeLimiter, requireAnyAuthenticated, async (req, res) => {
  try {
    const account = await resolveAccount(req.session);
    if (!account) return res.status(401).json({ error: 'Account not found.' });
    account.session = req.session;
    const currentPassword = String((req.body && req.body.currentPassword) || '');
    if (!currentPassword || !(await bcrypt.compare(currentPassword, account.doc.passwordHash || ''))) {
      return res.status(400).json({ error: 'Your current password is not correct.' });
    }
    const checked = validateQuestions(req.body && req.body.questions);
    if (checked.error) return res.status(400).json({ error: checked.error });

    const questions = [];
    for (const item of checked.questions) {
      questions.push({ question: item.question, answerHash: await hashAnswer(item.answer) });
    }
    const { AccountRecovery } = require('../models');
    const recovery = await AccountRecovery.findOneAndUpdate(
      { userType: account.userType, userId: account.doc._id },
      {
        $set: {
          schoolId: account.doc.schoolId || null,
          username: usernameOf(account),
          questions,
          updatedAt: new Date()
        }
      },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    );
    // A live challenge created against the old questions must not complete.
    const { RecoveryChallenge } = require('../models');
    await RecoveryChallenge.updateMany(
      { userType: account.userType, userId: account.doc._id, consumedAt: null },
      { $set: { consumedAt: new Date(), eligible: false } }
    );
    await audit(req.session, account, 'account_recovery_update', { questionCount: 3 });
    res.json({
      ok: true,
      recovery: {
        configured: true,
        questions: recovery.questions.map((q) => q.question),
        updatedAt: recovery.updatedAt
      }
    });
  } catch (err) {
    console.error('[account.js] recovery', err);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
module.exports.resolveAccount = resolveAccount;
module.exports.applyPassword = applyPassword;
module.exports.PASSWORD_MIN = PASSWORD_MIN;
