const { School, Student, Parent, SchoolPaymentSettings } = require('../models');

// Account-name generation, shared by the public registration wizard
// (routes/registrar.js) and the registrar's own enrollment form
// (routes/admin.js). Both paths mint student ids and parent usernames, so the
// rules live here: one implementation means a hand-enrolled student and a wizard
// applicant can never be issued the same identifier by two different code paths.

// Derive a short school ID prefix from its name against a configured override.
async function schoolPrefix(schoolId) {
  const settings = await SchoolPaymentSettings.findOne({ schoolId });
  if (settings && settings.accountPrefix) {
    // Strip characters Mongo treats as path separators ('.' / '$'): the counter
    // is stored as `idSeq.<prefix>-<year>`, so a dotted prefix becomes a nested
    // path that always reads back undefined and hands out duplicate IDs.
    const clean = settings.accountPrefix.toUpperCase().replace(/[^A-Z0-9-]/g, '');
    if (clean) return clean;
  }
  const school = await School.findById(schoolId);
  const name = (school && school.name || 'SCH').replace(/\b(Secondary|School|Academy|College|High)\b/gi, ' ').trim();
  const parts = name.split(/\s+/).filter(Boolean);
  const letters = parts.slice(0, 3).map(p => p[0]).join('').toUpperCase();
  return (letters.length >= 2 ? letters.slice(0, 3) : 'SCH') || 'SCH';
}

// SHS-2026-00125
// The counter lives on the school document and is bumped with a single atomic
// $inc, so two registrars enrolling at the same moment cannot both claim the
// same ID (an earlier version loaded every student and looped in JS, which also
// raced the unique index on studentId).
async function generateStudentId(schoolId) {
  const prefix = await schoolPrefix(schoolId);
  const year = new Date().getFullYear();
  const key = `idSeq.${prefix}-${year}`;
  const school = await School.findByIdAndUpdate(
    schoolId,
    { $inc: { [key]: 1 } },
    { returnDocument: 'after' }
  );
  const seq = (school && school.idSeq && school.idSeq[`${prefix}-${year}`]) || 1;
  let id = `${prefix}-${year}-${String(seq).padStart(5, '0')}`;
  // Extremely unlikely, but a hand-registered student may already hold the id.
  let guard = 0;
  while (guard++ < 25 && await Student.exists({ schoolId, studentId: id })) {
    const bumped = await School.findByIdAndUpdate(schoolId, { $inc: { [key]: 1 } }, { returnDocument: 'after' });
    const n = (bumped && bumped.idSeq && bumped.idSeq[`${prefix}-${year}`]) || seq + 1;
    id = `${prefix}-${year}-${String(n).padStart(5, '0')}`;
  }
  return id;
}

// AbelTesema452 — CamelCase first + last name + 3 random digits.
function generateUsername(firstName, lastName) {
  const cap = (s) => (s || '').replace(/[^a-zA-Z]/g, '');
  const f = cap(firstName);
  const l = cap(lastName);
  const base = `${f.charAt(0).toUpperCase() + f.slice(1).toLowerCase()}${l.charAt(0).toUpperCase() + l.slice(1).toLowerCase()}`;
  if (base.length < 3) return `User${Math.floor(100 + Math.random() * 900)}`;
  return `${base}${Math.floor(100 + Math.random() * 900)}`;
}

// Usernames must be unique per school or a parent cannot tell which account is
// theirs. Retries a bounded number of times before falling back to a suffix.
async function generateUniqueUsername(schoolId, firstName, lastName) {
  for (let i = 0; i < 12; i++) {
    const candidate = generateUsername(firstName, lastName);
    const clash = await Parent.exists({ schoolId, username: candidate });
    if (!clash) return candidate;
  }
  return `Parent${Math.random().toString(36).slice(2, 8)}`;
}

// "Abebe Kebede" -> { firstName: 'Abebe', lastName: 'Kebede' }. Single-name
// input puts the name in both halves rather than dropping it, which is what the
// wizard's single "Full Name" field produces.
function splitName(fullName, fallback = 'Student') {
  const parts = String(fullName || fallback).trim().split(/\s+/).filter(Boolean);
  const firstName = parts[0] || fallback;
  return { firstName, lastName: parts.slice(1).join(' ') || firstName };
}

async function generateApplicantUsername(schoolId, firstName, lastName) {
  const { Registration } = require('../models');
  for (let i = 0; i < 15; i++) {
    const candidate = generateUsername(firstName, lastName);
    const clash = await Registration.exists({ schoolId, applicantUsername: candidate });
    if (!clash) return candidate;
  }
  return `Applicant${Math.random().toString(36).slice(2, 8)}`;
}

async function generateApplicationNumber(schoolId) {
  const prefix = await schoolPrefix(schoolId);
  const year = new Date().getFullYear();
  const randomSuffix = Math.floor(10000 + Math.random() * 90000);
  return `APP-${prefix}-${year}-${randomSuffix}`;
}

module.exports = {
  schoolPrefix,
  generateStudentId,
  generateUsername,
  generateUniqueUsername,
  generateApplicantUsername,
  generateApplicationNumber,
  splitName
};