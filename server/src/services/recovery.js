const bcrypt = require('bcryptjs');
const { Admin, Student, Parent, SuperAdmin, Registration } = require('../models');

// A full-name lookup may match several people (common names across classes or
// roles). Cap the fan-out so one request can never email an unbounded list.
const MAX_NAME_CANDIDATES = 5;


// Predefined recovery questions. Kept server-side so the client cannot submit
// arbitrary questions and so every stored question has a stable meaning.
const RECOVERY_QUESTIONS = [
  'What was the name of your first school?',
  'What was the name of a teacher you remember well?',
  'What was the name of the first town or city you lived in?',
  'What was the first book that made an impression on you?',
  'What is the name of a childhood friend you still remember?',
  'What was the name of your favourite childhood pet?',
  'What was your favourite subject at school?',
  'What was the name of the street you grew up on?'
];

const MIN_ANSWER = 2;
const MAX_ANSWER = 120;
const HASH_ROUNDS = 12;

// Answers are compared after a documented, conservative normalization: trim
// accidental leading/trailing spaces, collapse runs of whitespace, and treat
// letter case consistently. Nothing else is changed, so a user is not surprised
// by punctuation being silently discarded.
function normalizeAnswer(value) {
  return String(value == null ? '' : value)
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function validateQuestions(input) {
  if (!Array.isArray(input) || input.length !== 3) {
    return { error: 'Choose exactly three recovery questions.' };
  }
  const questions = [];
  for (const item of input) {
    const question = String((item && item.question) || '').trim();
    const answer = normalizeAnswer(item && item.answer);
    if (!RECOVERY_QUESTIONS.includes(question)) {
      return { error: 'Choose each recovery question from the provided list.' };
    }
    if (answer.length < MIN_ANSWER) {
      return { error: 'Each recovery answer needs at least 2 characters.' };
    }
    if (answer.length > MAX_ANSWER) {
      return { error: `Recovery answers must be ${MAX_ANSWER} characters or fewer.` };
    }
    questions.push({ question, answer });
  }
  if (new Set(questions.map((q) => q.question)).size !== 3) {
    return { error: 'Choose three different recovery questions.' };
  }
  return { questions };
}

async function hashAnswer(answer) {
  return bcrypt.hash(normalizeAnswer(answer), HASH_ROUNDS);
}

async function verifyAnswer(answer, hash) {
  if (!hash) return false;
  return bcrypt.compare(normalizeAnswer(answer), hash);
}

function accountKeyFor(type, doc) {
  if (!doc || !doc._id) return '';
  return String(doc._id);
}

// Resolve a username exactly the way the unified login does, so a credential a
// user signs in with is also the one recovery accepts. Every lookup is scoped to
// the selected school; the platform owner is only found when no school is given.
async function findAccountByUsername({ schoolId, username }) {
  const name = String(username || '').trim();
  if (!name) return null;

  if (!schoolId) {
    const superadmin = await SuperAdmin.findOne({ username: name });
    if (superadmin) return { userType: 'superadmin', doc: superadmin, schoolId: null };
    return null;
  }

  const admin = await Admin.findOne({ schoolId, username: name });
  if (admin) return { userType: 'admin', doc: admin, schoolId };

  const student = await Student.findOne({
    schoolId,
    $or: [{ studentId: name }, { loginUsername: name }]
  });
  if (student) return { userType: 'student', doc: student, schoolId };

  const parent = await Parent.findOne({ schoolId, username: name });
  if (parent) return { userType: 'parent', doc: parent, schoolId };

  const applicant = await Registration.findOne({
    schoolId,
    applicantUsername: name,
    submittedAt: { $ne: null }
  });
  if (applicant) return { userType: 'applicant', doc: applicant, schoolId };

  return null;
}

function normalizeName(value) {
  return String(value == null ? '' : value)
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function isValidEmail(value) {
  const email = String(value || '').trim();
  return email.length >= 5 && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

// What the visitor is shown so they know which inbox to check, without ever
// returning the full address from the API.
function maskEmail(value) {
  const email = String(value || '').trim();
  const at = email.lastIndexOf('@');
  if (at <= 0 || at === email.length - 1) return '•••';
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const visible = local.length <= 2 ? 1 : 2;
  const dots = '•'.repeat(Math.max(3, local.length - visible));
  return `${local.slice(0, visible)}${dots}@${domain}`;
}

function accountEmail(userType, doc) {
  if (!doc) return '';
  if (userType === 'applicant') {
    return String((doc.studentInfo && doc.studentInfo.email) || '').trim();
  }
  return String(doc.email || '').trim();
}

function accountDisplayName(userType, doc) {
  if (!doc) return '';
  if (userType === 'student') {
    return `${doc.firstName || ''} ${doc.lastName || ''}`.trim();
  }
  if (userType === 'applicant') {
    return String((doc.studentInfo && doc.studentInfo.fullName) || '').trim();
  }
  return String(doc.fullName || doc.username || '').trim();
}

function accountUsername(userType, doc) {
  if (!doc) return '';
  if (userType === 'student') return String(doc.loginUsername || doc.studentId || '').trim();
  if (userType === 'applicant') return String(doc.applicantUsername || '').trim();
  return String(doc.username || '').trim();
}

function toRecoveryCandidate(userType, doc, schoolId) {
  if (!doc) return null;
  const email = accountEmail(userType, doc);
  const username = accountUsername(userType, doc);
  if (!username || !isValidEmail(email)) return null;
  return {
    userType,
    userId: doc._id,
    schoolId: schoolId || null,
    username,
    studentId: userType === 'student' ? String(doc.studentId || '') : '',
    displayName: accountDisplayName(userType, doc),
    email,
    emailHint: maskEmail(email)
  };
}

// One person generally has one inbox; when an applicant's pending record and
// their already-promoted student record share an email, keep the first
// (Student is checked before Registration) so only one code is sent there.
function dedupeCandidates(list) {
  const seenEmails = new Set();
  const out = [];
  for (const candidate of list) {
    if (!candidate) continue;
    const emailKey = candidate.email.toLowerCase();
    if (seenEmails.has(emailKey)) continue;
    seenEmails.add(emailKey);
    out.push(candidate);
    if (out.length >= MAX_NAME_CANDIDATES) break;
  }
  return out;
}

// Locate the account(s) a visitor can recover. Supplying a username mirrors
// the unified login (Admin, Student ID/login alias, Parent, pending applicant,
// platform owner); supplying a full name searches every account type in the
// selected school. Only accounts with a usable email on file are returned.
async function findRecoveryCandidates({ schoolId, username, fullName }) {
  const name = String(username || '').trim();
  if (name) {
    const account = await findAccountByUsername({ schoolId, username: name });
    if (!account) return [];
    const candidate = toRecoveryCandidate(account.userType, account.doc, schoolId);
    return candidate ? [candidate] : [];
  }

  const target = normalizeName(fullName);
  if (!target) return [];

  if (!schoolId) {
    const supers = await SuperAdmin.find({}).select('username fullName email').lean();
    return dedupeCandidates(
      supers
        .filter((doc) => normalizeName(doc.fullName) === target)
        .map((doc) => toRecoveryCandidate('superadmin', doc, null))
    );
  }

  const [admins, students, parents, applicants] = await Promise.all([
    Admin.find({ schoolId }).select('username fullName email').lean(),
    Student.find({ schoolId }).select('studentId loginUsername firstName lastName email').lean(),
    Parent.find({ schoolId }).select('username fullName email').lean(),
    Registration.find({
      schoolId,
      submittedAt: { $ne: null },
      accountsDeletedAt: null,
      applicantUsername: { $ne: '' },
      passwordHash: { $ne: '' }
    }).select('applicantUsername studentInfo.fullName studentInfo.email').lean()
  ]);

  const matches = [];
  for (const doc of admins) {
    if (normalizeName(doc.fullName) === target) matches.push(toRecoveryCandidate('admin', doc, schoolId));
  }
  for (const doc of students) {
    if (normalizeName(accountDisplayName('student', doc)) === target) matches.push(toRecoveryCandidate('student', doc, schoolId));
  }
  for (const doc of parents) {
    if (normalizeName(doc.fullName) === target) matches.push(toRecoveryCandidate('parent', doc, schoolId));
  }
  for (const doc of applicants) {
    if (normalizeName(accountDisplayName('applicant', doc)) === target) matches.push(toRecoveryCandidate('applicant', doc, schoolId));
  }
  return dedupeCandidates(matches);
}

function passwordHashOf(account) {
  return account && account.doc ? account.doc.passwordHash : '';
}

function actorTypeFor(userType) {
  if (userType === 'applicant') return 'applicant';
  return userType;
}

function actorIdFor(account) {
  if (!account || !account.doc) return '';
  if (account.userType === 'student') return account.doc.studentId;
  if (account.userType === 'parent') return account.doc.username;
  return String(account.doc._id);
}

async function applyNewPassword(account, passwordHash) {
  const doc = account.doc;
  doc.passwordHash = passwordHash;
  if (doc.mustChangePassword !== undefined) doc.mustChangePassword = false;
  if (doc.resetToken !== undefined) doc.resetToken = null;
  if (doc.resetTokenExpiry !== undefined) doc.resetTokenExpiry = null;
  await doc.save();

  // The applicant account and the student account created on approval are the
  // same person. Resetting either credentials pair keeps both usable, so the
  // username issued at submission never stops working after promotion.
  if (account.userType === 'applicant') {
    await Student.updateOne(
      { schoolId: doc.schoolId, registrationId: doc._id },
      { $set: { passwordHash } }
    );
  } else if (account.userType === 'student' && doc.registrationId) {
    await Registration.updateOne(
      { _id: doc.registrationId, schoolId: doc.schoolId },
      { $set: { passwordHash } }
    );
  }
}

module.exports = {
  RECOVERY_QUESTIONS,
  MIN_ANSWER,
  MAX_ANSWER,
  normalizeAnswer,
  validateQuestions,
  hashAnswer,
  verifyAnswer,
  findAccountByUsername,
  findRecoveryCandidates,
  normalizeName,
  isValidEmail,
  maskEmail,
  accountEmail,
  accountDisplayName,
  accountUsername,
  passwordHashOf,
  accountKeyFor,
  actorTypeFor,
  actorIdFor,
  applyNewPassword
};
