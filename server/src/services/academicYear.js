// One authoritative academic-year service.
//
// Before this module the "current year" was looked up as
// `AcademicYear.findOne({ isCurrent: true })` in some files and inferred from
// student rows or today's date in others. That made it possible for attendance,
// marks and the registration form to disagree about which year was current.
// Every new caller must come through here.
//
// `isCurrent` is retained for compatibility with existing queries, but the
// lifecycle status is the source of truth: a year is only usable for new
// registration while it is both `status: 'current'` and `isCurrent: true`.

const {
  AcademicYear, StudentEnrollment, Class, Subject, GradeScale, Student
} = require('../models');

const CURRENT_STATUSES = ['current', 'ending'];

function idOf(value) {
  return value && value._id ? value._id : value;
}

async function getCurrentAcademicYear(schoolId) {
  if (!schoolId) return null;
  return AcademicYear.findOne({
    schoolId,
    isCurrent: true,
    status: { $in: CURRENT_STATUSES }
  }).lean();
}

// Registration is deliberately stricter than reporting: a year that is in the
// middle of its year-end review is not open for new enrollments.
async function getRegistrationAcademicYear(schoolId) {
  if (!schoolId) return null;
  return AcademicYear.findOne({ schoolId, isCurrent: true, status: 'current' }).lean();
}

function registrationClosedMessage() {
  return 'No current academic year is configured. Student registration is temporarily unavailable. Please contact the Academics team to create and activate an academic year.';
}

function currentYearName(year) {
  return year && year.name ? String(year.name) : '';
}

function dateOnly(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function validateYearDates(startDate, endDate) {
  const start = dateOnly(startDate);
  const end = dateOnly(endDate);
  if (!start) return { error: 'A valid start date is required.' };
  if (!end) return { error: 'A valid end date is required.' };
  if (end <= start) return { error: 'The end date must be after the start date.' };
  return { start, end };
}

function isDuplicateKey(err) {
  return !!(err && (err.code === 11000 || err.code === 11001));
}

// Make a draft the one current year. Returns { year } or { error, status }.
// The partial unique index on isCurrent is the final guard against two requests
// winning at the same time.
async function setCurrentAcademicYear({ schoolId, academicYearId, actorId, actorName }) {
  const target = await AcademicYear.findOne({ _id: academicYearId, schoolId });
  if (!target) return { error: 'Academic year not found.', status: 404 };
  if (target.status === 'ended') {
    return { error: 'An ended academic year cannot be made current again.', status: 409 };
  }
  if (target.status === 'ending') {
    return { error: 'This academic year is already in its year-end process.', status: 409 };
  }
  if (target.isCurrent && target.status === 'current') {
    return { year: target, unchanged: true };
  }

  const existing = await AcademicYear.findOne({
    schoolId, isCurrent: true, _id: { $ne: target._id }
  }).select('_id name status').lean();
  if (existing) {
    return {
      error: `"${existing.name}" is already the current academic year. End it before making another year current.`,
      status: 409,
      conflict: { academicYearId: String(existing._id), name: existing.name }
    };
  }

  try {
    const year = await AcademicYear.findOneAndUpdate(
      { _id: target._id, schoolId, isCurrent: { $ne: true } },
      { $set: { status: 'current', isCurrent: true, updatedAt: new Date() } },
      { returnDocument: 'after' }
    );
    if (!year) return { error: 'The academic year changed while it was being activated. Refresh and try again.', status: 409 };
    return { year };
  } catch (err) {
    if (isDuplicateKey(err)) {
      return { error: 'Another academic year is already current. Refresh the workspace before trying again.', status: 409 };
    }
    throw err;
  }
}

async function markYearEnding({ schoolId, academicYearId, actorId, actorName }) {
  const year = await AcademicYear.findOne({ _id: academicYearId, schoolId });
  if (!year) return { error: 'Academic year not found.', status: 404 };
  if (year.status === 'ended') return { error: 'This academic year has already ended.', status: 409 };
  if (year.status === 'draft' || !year.isCurrent) {
    return { error: 'Only the current academic year can be ended.', status: 409 };
  }
  if (year.status !== 'ending') {
    year.status = 'ending';
    year.updatedAt = new Date();
    await year.save();
  }
  return { year };
}

// List of grades the school has actually configured. Used by promotion so the
// highest grade follows the school's own structure instead of a hardcoded 12.
// Student rows are deliberately not evidence of a configured grade: a school
// with only Grade 9 students has not thereby declared Grade 9 to be its leaving
// class. When nothing is configured the caller falls back to Grade 12.
async function configuredGrades(schoolId) {
  const [classGrades, scaleGrades, subjectGrades] = await Promise.all([
    Class.distinct('gradeLevel', { schoolId, isActive: true }),
    GradeScale.distinct('gradeLevel', { schoolId }),
    Subject.distinct('gradeLevel', { schoolId })
  ]);
  return [...new Set([
    ...classGrades, ...scaleGrades, ...subjectGrades
  ].map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 20))].sort((a, b) => a - b);
}

async function highestConfiguredGrade(schoolId) {
  const grades = await configuredGrades(schoolId);
  return grades.length ? grades[grades.length - 1] : 12;
}

// The streams the school has configured for a grade. Falls back to the two
// senior streams only when there is no configured class or subject stream; the
// caller must still require the user to choose one explicitly.
async function availableStreams(schoolId, grade) {
  const [classStreams, subjectStreams] = await Promise.all([
    Class.distinct('stream', { schoolId, gradeLevel: grade, isActive: true, stream: { $nin: [null, ''] } }),
    Subject.distinct('stream', { schoolId, gradeLevel: grade, stream: { $nin: [null, ''] } })
  ]);
  const list = [...new Set([...classStreams, ...subjectStreams]
    .map((s) => String(s || '').trim())
    .filter(Boolean))];
  if (list.length) return list.sort();
  return ['Natural Science', 'Social Science'];
}

function resolveStreamChoice(requested, options) {
  const value = String(requested || '').trim();
  if (!value) return '';
  const match = (options || []).find((option) => String(option).toLowerCase() === value.toLowerCase());
  return match ? String(match) : '';
}

// Create/refresh the placement row for a student in a year. Never changes a
// previous year's enrollment: the unique key is (school, student, year).
async function ensureStudentEnrollment({
  schoolId, student, year, source = 'manual', outcome = 'pending', notes = '', activate = false
}) {
  if (!student || !year) return null;
  const now = new Date();
  const set = { updatedAt: now };
  if (activate) {
    set.status = 'active';
    set.outcome = outcome;
    set.grade = Number(student.grade);
    set.section = student.section || '';
    set.stream = student.stream || null;
    set.academicYear = year.name;
  }
  const insert = {
    schoolId,
    studentObjectId: student._id,
    studentId: student.studentId,
    academicYearId: year._id,
    createdAt: now
  };
  if (!activate) {
    Object.assign(insert, {
      academicYear: year.name,
      grade: Number(student.grade),
      section: student.section || '',
      stream: student.stream || null,
      status: 'active',
      outcome,
      source,
      notes
    });
  }
  const enrollment = await StudentEnrollment.findOneAndUpdate(
    { schoolId, studentId: student.studentId, academicYearId: year._id },
    {
      $setOnInsert: insert,
      $set: set
    },
    { upsert: true, returnDocument: 'after' }
  );
  if (student.currentEnrollmentId !== enrollment._id) {
    await Student.updateOne({ _id: student._id, schoolId }, { $set: { currentEnrollmentId: enrollment._id } });
    student.currentEnrollmentId = enrollment._id;
  }
  return enrollment;
}

async function closePriorActiveEnrollments({ schoolId, studentObjectId, keepAcademicYearId }) {
  await StudentEnrollment.updateMany(
    {
      schoolId,
      studentObjectId,
      academicYearId: { $ne: keepAcademicYearId },
      status: 'active'
    },
    { $set: { status: 'completed', updatedAt: new Date() } }
  );
}

module.exports = {
  CURRENT_STATUSES,
  getCurrentAcademicYear,
  getRegistrationAcademicYear,
  registrationClosedMessage,
  currentYearName,
  validateYearDates,
  setCurrentAcademicYear,
  markYearEnding,
  configuredGrades,
  highestConfiguredGrade,
  availableStreams,
  resolveStreamChoice,
  ensureStudentEnrollment,
  closePriorActiveEnrollments,
  isDuplicateKey,
  dateOnly
};
