const { Mark, Exam, ExamSession } = require('../models');

// Mark.score is a derived field. Two inputs can produce it:
//   - manualScore: a teacher typed it through marks entry (always available)
//   - examScore:   computed from exams the creator flagged includeInFinalMark
// A manual value always wins, so manual entry keeps working even when exams are
// auto-scoring. When there is no manual value, the exam result is used and the
// mark is calculated automatically without anyone entering anything.

const round2 = (n) => Math.round(n * 100) / 100;

function resolveScore(manualScore, examScore) {
  if (manualScore !== null && manualScore !== undefined) {
    return { score: manualScore, scoreSource: 'manual' };
  }
  if (examScore !== null && examScore !== undefined) {
    return { score: examScore, scoreSource: 'exam' };
  }
  return { score: null, scoreSource: 'none' };
}

// Weighted mean of every exam that counts toward the mark, weighted by maxMarks.
// Returns null when the student has no graded contributing exam.
async function computeExamScore({ schoolId, studentId, subjectId, semester, academicYear }) {
  if (!subjectId) return { examScore: null, contributors: [] };

  const exams = await Exam.find({
    schoolId,
    subjectId,
    semester: semester || 1,
    academicYear: academicYear || '',
    includeInFinalMark: true
  }).select('title maxMarks');

  if (!exams.length) return { examScore: null, contributors: [] };

  const sessions = await ExamSession.find({
    examId: { $in: exams.map(e => e._id) },
    studentId,
    status: 'submitted',
    score: { $ne: null }
  });

  const byExam = {};
  sessions.forEach(s => {
    // A retake supersedes the earlier attempt for the same exam.
    byExam[String(s.examId)] = s;
  });

  const contributors = [];
  let weighted = 0;
  let weight = 0;
  exams.forEach(exam => {
    const s = byExam[String(exam._id)];
    if (!s) return;
    const max = exam.maxMarks > 0 ? exam.maxMarks : 1;
    contributors.push({ examId: exam._id, title: exam.title, score: s.score, maxMarks: max });
    weighted += s.score * max;
    weight += max;
  });

  if (!weight) return { examScore: null, contributors: [] };
  return { examScore: round2(weighted / weight), contributors };
}

// Recompute examScore for one (student, subject, semester, year) and persist the
// resolved effective score. Safe to call repeatedly — it is idempotent.
async function syncExamMark({ schoolId, studentId, subjectId, semester, academicYear }) {
  const { examScore, contributors } = await computeExamScore({ schoolId, studentId, subjectId, semester, academicYear });

  const filter = {
    schoolId,
    studentId,
    subjectId,
    semester: semester || 1,
    academicYear: academicYear || ''
  };

  const existing = await Mark.findOne(filter);
  const manualScore = existing ? existing.manualScore : null;
  const { score, scoreSource } = resolveScore(manualScore, examScore);

  if (!existing) {
    if (score === null) return null; // nothing to record
    return Mark.create({
      ...filter,
      manualScore,
      examScore,
      examContributors: contributors,
      score,
      scoreSource
    });
  }

  existing.examScore = examScore;
  existing.examContributors = contributors;
  existing.score = score;
  existing.scoreSource = scoreSource;
  await existing.save();
  return existing;
}

// Manual entry. Stores the typed value in manualScore and re-resolves, so an
// auto-calculated exam score stays visible underneath as a fallback.
async function setManualMark({ schoolId, studentId, subjectId, semester, academicYear, score }) {
  const filter = {
    schoolId,
    studentId,
    subjectId,
    semester: semester || 1,
    academicYear: academicYear || ''
  };
  const parsed = score === null || score === undefined || score === '' ? null : Math.min(100, Math.max(0, parseFloat(score)));
  if (parsed !== null && Number.isNaN(parsed)) return null;

  const existing = await Mark.findOne(filter);
  const examScore = existing ? existing.examScore : null;
  const { score: effective, scoreSource } = resolveScore(parsed, examScore);

  if (!existing) {
    if (effective === null) return null;
    return Mark.create({
      ...filter,
      manualScore: parsed,
      examScore,
      examContributors: [],
      score: effective,
      scoreSource
    });
  }

  existing.manualScore = parsed;
  existing.score = effective;
  existing.scoreSource = scoreSource;
  await existing.save();
  return existing;
}

// An exam was toggled or its weighting changed: recompute every student in its
// class so auto-calculated marks follow suit.
async function resyncForExam(exam) {
  if (!exam.subjectId) return 0;
  const students = await require('../models').Student.find({
    schoolId: exam.schoolId,
    grade: exam.gradeLevel
  }).select('studentId');

  let updated = 0;
  for (const s of students) {
    const res = await syncExamMark({
      schoolId: exam.schoolId,
      studentId: s.studentId,
      subjectId: exam.subjectId,
      semester: exam.semester || 1,
      academicYear: exam.academicYear || ''
    });
    if (res) updated++;
  }
  return updated;
}

// Per-subject summary for the marks screen: is this subject auto-scoring, and
// does every exam for it contribute (so manual entry is optional)?
async function autoMarkStatus({ schoolId, grade, semester, academicYear, subjectIds }) {
  const subjects = await require('../models').Subject.find({
    schoolId,
    gradeLevel: grade,
    ...(subjectIds && subjectIds.length ? { _id: { $in: subjectIds } } : {})
  }).select('name isEes');

  const out = [];
  for (const subj of subjects) {
    const exams = await Exam.find({
      schoolId,
      subjectId: subj._id,
      semester: semester || 1,
      academicYear: academicYear || '',
      status: { $in: ['active', 'closed'] }
    }).select('title includeInFinalMark status');

    const contributing = exams.filter(e => e.includeInFinalMark);
    // "Auto" means there is at least one contributing exam and no informational
    // exam diluting the same subject/semester, so results are fully computed.
    const auto = contributing.length > 0 && contributing.length === exams.length;
    out.push({
      subjectId: String(subj._id),
      name: subj.name,
      isEes: !!subj.isEes,
      examCount: exams.length,
      contributingCount: contributing.length,
      autoCalculated: auto,
      // Manual entry is never blocked — this only tells the UI it can be skipped.
      manualEntryOptional: auto
    });
  }
  return out;
}

module.exports = { resolveScore, computeExamScore, syncExamMark, setManualMark, resyncForExam, autoMarkStatus };