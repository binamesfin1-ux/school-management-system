const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const {
  Exam,
  ExamQuestion,
  ExamSession,
  ExamAnswer,
  Student,
  Admin,
  Subject,
  TeacherAssignment,
  AcademicYear,
  School
} = require('../models');
const { requireAdmin, isDirector, isAcademic, isHomeroomTeacher, isSubjectTeacher } = require('../middleware/auth');
const { requirePermission } = require('../middleware/auth');
const { PERMISSIONS } = require('../auth/permissions');
const { applyScheduleBulk } = require('../services/examSchedule');
const { getPassMark } = require('../services/recommendations');
const { defaultPassMark } = require('../services/passMark');

function isOversightRole(session) {
  return isDirector(session) || isAcademic(session);
}

function denyIfNotOversight(req, res, next) {
  if (!req.session || !isOversightRole(req.session)) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  return next();
}

function scopeFilter(req) {
  return { schoolId: req.session.school_id };
}

function parseGrade(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return n;
}

function toDateOrNull(v) {
  if (!v) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return null;
  return d;
}

function csvEscape(val) {
  const s = val == null ? '' : String(val);
  if (/[",\n\r]/.test(s)) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

function buildExamFilter(req) {
  const filter = scopeFilter(req);
  const grade = parseGrade(req.query.grade);
  if (grade != null) filter.gradeLevel = grade;
  const status = String(req.query.status || '').trim();
  if (status && ['pending', 'active', 'closed'].includes(status)) filter.status = status;
  const subjectId = String(req.query.subjectId || '').trim();
  if (mongoose.Types.ObjectId.isValid(subjectId)) {
    filter.subjectId = new mongoose.Types.ObjectId(subjectId);
  }
  const createdBy = String(req.query.createdBy || '').trim();
  if (mongoose.Types.ObjectId.isValid(createdBy)) {
    filter.createdBy = new mongoose.Types.ObjectId(createdBy);
  }
  const academicYear = String(req.query.academicYear || '').trim();
  if (academicYear) filter.academicYear = academicYear;
  const semester = req.query.semester === '' ? null : Number(req.query.semester);
  if (Number.isInteger(semester) && (semester === 1 || semester === 2)) {
    filter.semester = semester;
  }
  const q = String(req.query.q || '').trim();
  if (q) {
    filter.title = { $regex: q, $options: 'i' };
  }
  return filter;
}

async function attachSubjectStreams(exams, schoolId) {
  const subjectIds = [...new Set(exams.map(e => e.subjectId).filter(Boolean).map(id => String(id)))];
  if (subjectIds.length === 0) return new Map();
  const subjects = await Subject.find({ _id: { $in: subjectIds }, schoolId }).select('_id stream name gradeLevel').lean();
  const map = new Map();
  subjects.forEach(s => map.set(String(s._id), s));
  return map;
}

async function computeStats(exams, schoolId) {
  const now = new Date();
  let totalExams = exams.length;
  let activeNow = 0;
  let upcoming = 0;
  let awaitingResults = 0;
  let resultsReleased = 0;
  for (const exam of exams) {
    if (exam.status === 'active') activeNow += 1;
    const isScheduledFuture = exam.scheduledStart && new Date(exam.scheduledStart) > now && exam.status !== 'active' && exam.status !== 'closed';
    if (isScheduledFuture) upcoming += 1;
    const hasResultsReleased = !!(exam.resultsReleasedAt && new Date(exam.resultsReleasedAt) <= now);
    if (hasResultsReleased) {
      resultsReleased += 1;
    } else if (exam.status === 'closed') {
      awaitingResults += 1;
    }
  }
  return { totalExams, activeNow, upcoming, awaitingResults, resultsReleased };
}

router.use(requireAdmin);
router.use(denyIfNotOversight);

router.get('/options', requirePermission(PERMISSIONS.EXAMS_VIEW), async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const [subjects, creators, academicYears] = await Promise.all([
      Subject.find({ schoolId }).select('_id name gradeLevel stream').sort({ gradeLevel: 1, name: 1 }).lean(),
      Admin.find({ schoolId }).select('_id firstName lastName role').lean(),
      AcademicYear.find({ schoolId }).select('name isCurrent').sort({ startDate: -1 }).lean()
    ]);
    res.json({ subjects, creators, academicYears });
  } catch (err) {
    console.error('[exam-oversight] options error', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/overview', requirePermission(PERMISSIONS.EXAMS_VIEW), async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const filter = scopeFilter(req);
    const exams = await Exam.find(filter).lean();
    await applyScheduleBulk(exams);
    const stats = await computeStats(exams, schoolId);
    const streamMap = await attachSubjectStreams(exams, schoolId);
    const issues = [];
    const now = new Date();
    for (const exam of exams) {
      const e = exam;
      if (e.scheduledStart && e.scheduledEnd) {
        if (new Date(e.scheduledEnd) <= new Date(e.scheduledStart)) {
          issues.push({ type: 'invalid-schedule', severity: 'high', examId: e._id, title: e.title, gradeLevel: e.gradeLevel, message: 'End time is not after start time.' });
        }
      }
      if (e.status === 'pending' && e.scheduledStart && new Date(e.scheduledStart) < now) {
        issues.push({ type: 'stale-pending', severity: 'medium', examId: e._id, title: e.title, gradeLevel: e.gradeLevel, message: 'Scheduled start is in the past but exam is still pending.' });
      }
      if (e.status === 'active' && e.scheduledEnd && new Date(e.scheduledEnd) < now) {
        issues.push({ type: 'stale-active', severity: 'medium', examId: e._id, title: e.title, gradeLevel: e.gradeLevel, message: 'Scheduled end is in the past but exam is still active.' });
      }
      if (e.includeInFinalMark && !e.subjectId) {
        issues.push({ type: 'missing-subject', severity: 'medium', examId: e._id, title: e.title, gradeLevel: e.gradeLevel, message: 'Exam contributes to final mark but has no subject.' });
      }
      if (e.maxMarks == null || e.maxMarks <= 0) {
        issues.push({ type: 'invalid-maxmarks', severity: 'medium', examId: e._id, title: e.title, gradeLevel: e.gradeLevel, message: 'Max marks missing or invalid.' });
      }
      const qCount = await ExamQuestion.countDocuments({ examId: e._id });
      if (qCount === 0 && (e.status === 'active' || (e.scheduledStart && new Date(e.scheduledStart) <= now))) {
        issues.push({ type: 'no-questions', severity: 'high', examId: e._id, title: e.title, gradeLevel: e.gradeLevel, message: 'Exam has no questions but is/was scheduled to run.' });
      }
      if (!e.durationMinutes || e.durationMinutes <= 0) {
        issues.push({ type: 'invalid-duration', severity: 'low', examId: e._id, title: e.title, gradeLevel: e.gradeLevel, message: 'Duration not set.' });
      }
    }
    res.json({ stats, issues: issues.slice(0, 100) });
  } catch (err) {
    console.error('[exam-oversight] overview error', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/exams', requirePermission(PERMISSIONS.EXAMS_VIEW), async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const filter = buildExamFilter(req);
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const skip = (page - 1) * limit;
    const sortBy = String(req.query.sortBy || 'createdAt').trim();
    const sortOrder = String(req.query.sortOrder || 'desc').trim() === 'asc' ? 1 : -1;
    const allowedSort = new Set(['createdAt', 'title', 'gradeLevel', 'status', 'scheduledStart', 'scheduledEnd', 'resultsReleasedAt']);
    const sort = {};
    sort[allowedSort.has(sortBy) ? sortBy : 'createdAt'] = sortOrder;
    const [exams, total] = await Promise.all([
      Exam.find(filter).sort(sort).skip(skip).limit(limit).lean(),
      Exam.countDocuments(filter)
    ]);
    await applyScheduleBulk(exams);
    const streamMap = await attachSubjectStreams(exams, schoolId);
    const creators = await Admin.find({ schoolId }).select('_id firstName lastName').lean();
    const creatorMap = new Map(creators.map(c => [String(c._id), c]));
    const examIds = exams.map(e => e._id);
    const [questionCounts, sessionCounts, submittedCounts] = await Promise.all([
      ExamQuestion.aggregate([
        { $match: { examId: { $in: examIds } } },
        { $group: { _id: '$examId', count: { $sum: 1 } } }
      ]),
      ExamSession.aggregate([
        { $match: { examId: { $in: examIds }, schoolId } },
        { $group: { _id: '$examId', count: { $sum: 1 } } }
      ]),
      ExamSession.aggregate([
        { $match: { examId: { $in: examIds }, schoolId, status: 'submitted' } },
        { $group: { _id: '$examId', count: { $sum: 1 } } }
      ])
    ]);
    const qMap = new Map(questionCounts.map(x => [String(x._id), x.count]));
    const sessMap = new Map(sessionCounts.map(x => [String(x._id), x.count]));
    const subMap = new Map(submittedCounts.map(x => [String(x._id), x.count]));
    const result = exams.map(exam => {
      const subj = exam.subjectId ? streamMap.get(String(exam.subjectId)) : null;
      const creator = exam.createdBy ? creatorMap.get(String(exam.createdBy)) : null;
      return {
        ...exam,
        subject: subj ? { _id: subj._id, name: subj.name, stream: subj.stream, gradeLevel: subj.gradeLevel } : null,
        createdByUser: creator ? { _id: creator._id, name: [creator.firstName, creator.lastName].filter(Boolean).join(' ') } : null,
        questionCount: qMap.get(String(exam._id)) || 0,
        sessionCount: sessMap.get(String(exam._id)) || 0,
        submittedCount: subMap.get(String(exam._id)) || 0
      };
    });
    res.json({ exams: result, total, page, limit });
  } catch (err) {
    console.error('[exam-oversight] exams error', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/exams/:id', requirePermission(PERMISSIONS.EXAMS_VIEW), async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const exam = await Exam.findOne({ _id: req.params.id, schoolId }).lean();
    if (!exam) return res.status(404).json({ error: 'Not found' });
    await applyScheduleBulk([exam]);
    const [questions, sessions, subj, creator, studentCount] = await Promise.all([
      ExamQuestion.find({ examId: exam._id }).lean(),
      ExamSession.find({ examId: exam._id, schoolId }).select('studentId status score startTime endTime cheatFlags createdAt').lean(),
      exam.subjectId ? Subject.findOne({ _id: exam.subjectId, schoolId }).lean() : null,
      exam.createdBy ? Admin.findOne({ _id: exam.createdBy }).select('firstName lastName role').lean() : null,
      Student.countDocuments({ schoolId, grade: exam.gradeLevel, status: 'active' })
    ]);
    const submitted = sessions.filter(s => s.status === 'submitted');
    const scores = submitted.map(s => s.score).filter(v => v != null);
    const avgScore = scores.length ? scores.reduce((a, b) => a + Number(b), 0) / scores.length : null;
    const passMark = await getPassMark(schoolId, exam.gradeLevel);
    const passed = scores.filter(s => Number(s) >= Number(passMark)).length;
    res.json({
      exam: {
        ...exam,
        subject: subj ? { _id: subj._id, name: subj.name, stream: subj.stream } : null,
        createdByUser: creator ? { _id: creator._id, name: [creator.firstName, creator.lastName].filter(Boolean).join(' ') } : null
      },
      questions,
      sessions: sessions.map(s => ({ ...s })),
      stats: {
        questionCount: questions.length,
        eligibleStudents: studentCount,
        sessionsCount: sessions.length,
        submittedCount: submitted.length,
        gradedCount: scores.length,
        averageScore: avgScore,
        passMark,
        passedCount: passed,
        passRate: scores.length ? (passed / scores.length) * 100 : null
      }
    });
  } catch (err) {
    console.error('[exam-oversight] exam detail error', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/results', requirePermission(PERMISSIONS.EXAMS_VIEW), async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const filter = scopeFilter(req);
    const grade = parseGrade(req.query.grade);
    if (grade != null) filter.gradeLevel = grade;
    const academicYear = String(req.query.academicYear || '').trim();
    if (academicYear) filter.academicYear = academicYear;
    const q = String(req.query.q || '').trim();
    if (q) filter.title = { $regex: q, $options: 'i' };
    let exams = await Exam.find(filter).sort({ createdAt: -1 }).lean();
    await applyScheduleBulk(exams);
    const now = new Date();
    const items = exams.map(exam => {
      const released = !!(exam.resultsReleasedAt && new Date(exam.resultsReleasedAt) <= now);
      const scheduledRelease = !!(exam.resultsReleasedAt && new Date(exam.resultsReleasedAt) > now);
      let publicationStatus = 'hidden';
      if (released) publicationStatus = 'released';
      else if (scheduledRelease) publicationStatus = 'scheduled';
      else if (exam.status === 'closed') publicationStatus = 'awaiting';
      else publicationStatus = 'not-ready';
      return { exam, publicationStatus, resultsReleasedAt: exam.resultsReleasedAt };
    });
    res.json({ results: items });
  } catch (err) {
    console.error('[exam-oversight] results error', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/calendar', requirePermission(PERMISSIONS.EXAMS_VIEW), async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const from = toDateOrNull(req.query.from) || new Date(Date.now() - 7 * 24 * 3600 * 1000);
    const to = toDateOrNull(req.query.to) || new Date(Date.now() + 30 * 24 * 3600 * 1000);
    const filter = { schoolId, $or: [
      { scheduledStart: { $gte: from, $lte: to } },
      { scheduledEnd: { $gte: from, $lte: to } },
      { createdAt: { $gte: from, $lte: to }, scheduledStart: null }
    ] };
    const grade = parseGrade(req.query.grade);
    if (grade != null) filter.gradeLevel = grade;
    let exams = await Exam.find(filter).lean();
    await applyScheduleBulk(exams);
    const streamMap = await attachSubjectStreams(exams, schoolId);
    const allGradeExams = await Exam.find({ schoolId, gradeLevel: { $in: [...new Set(exams.map(e => e.gradeLevel))] } }).select('gradeLevel scheduledStart scheduledEnd status title').lean();
    const conflicts = [];
    const byGrade = {};
    allGradeExams.forEach(e => {
      if (!byGrade[e.gradeLevel]) byGrade[e.gradeLevel] = [];
      byGrade[e.gradeLevel].push(e);
    });
    for (const exam of exams) {
      const others = (byGrade[exam.gradeLevel] || []).filter(o => String(o._id) !== String(exam._id));
      const s1 = exam.scheduledStart ? new Date(exam.scheduledStart).getTime() : null;
      const e1 = exam.scheduledEnd ? new Date(exam.scheduledEnd).getTime() : (s1 ? s1 + (exam.durationMinutes || 30) * 60000 : null);
      for (const other of others) {
        const s2 = other.scheduledStart ? new Date(other.scheduledStart).getTime() : null;
        const e2 = other.scheduledEnd ? new Date(other.scheduledEnd).getTime() : (s2 ? s2 + (other.durationMinutes || 30) * 60000 : null);
        if (s1 && e1 && s2 && e2 && s1 < e2 && s2 < e1) {
          conflicts.push({ examId: exam._id, conflictingExamId: other._id, gradeLevel: exam.gradeLevel, message: `Overlaps with ${other.title}` });
          break;
        }
      }
    }
    const events = exams.map(exam => {
      const subj = exam.subjectId ? streamMap.get(String(exam.subjectId)) : null;
      return { exam, subject: subj, conflict: conflicts.some(c => String(c.examId) === String(exam._id)) };
    });
    res.json({ events, conflicts });
  } catch (err) {
    console.error('[exam-oversight] calendar error', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/insights', requirePermission(PERMISSIONS.EXAMS_VIEW), async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const filter = scopeFilter(req);
    const grade = parseGrade(req.query.grade);
    if (grade != null) filter.gradeLevel = grade;
    let exams = await Exam.find(filter).lean();
    await applyScheduleBulk(exams);
    const examIds = exams.map(e => e._id);
    const [questionCounts, submitted, results, streamMap] = await Promise.all([
      ExamQuestion.aggregate([
        { $match: { examId: { $in: examIds } } },
        { $group: { _id: '$examId', count: { $sum: 1 } } }
      ]),
      ExamSession.find({ examId: { $in: examIds }, schoolId, status: 'submitted' }).select('examId score').lean(),
      ExamSession.aggregate([
        { $match: { examId: { $in: examIds }, schoolId, status: 'submitted' } },
        { $group: { _id: '$examId', avgScore: { $avg: '$score' }, count: { $sum: 1 }, passed: { $sum: { $cond: [{ $gte: ['$score', 50] }, 1, 0] } } } }
      ]),
      attachSubjectStreams(exams, schoolId)
    ]);
    const qMap = new Map(questionCounts.map(x => [String(x._id), x.count]));
    const rMap = new Map(results.map(x => [String(x._id), x]));
    // The aggregate above used to hardcode a 50% pass threshold, which
    // contradicted the school's own pass rules (Grade 9-10 default to 80). The
    // submitted scores are already loaded, so the pass count is computed with
    // the same per-grade mark the report card uses.
    const scoresByExam = new Map();
    for (const row of submitted) {
      const key = String(row.examId);
      const list = scoresByExam.get(key) || [];
      list.push(Number(row.score));
      scoresByExam.set(key, list);
    }
    const passMarks = {};
    for (const g of [...new Set(exams.map(e => e.gradeLevel))]) {
      passMarks[g] = await getPassMark(schoolId, g);
    }
    const examSummaries = exams.map(exam => {
      const r = rMap.get(String(exam._id));
      const pm = passMarks[exam.gradeLevel] != null
        ? passMarks[exam.gradeLevel]
        : defaultPassMark(exam.gradeLevel);
      const scores = scoresByExam.get(String(exam._id)) || [];
      const count = scores.length || (r ? r.count : 0);
      const passed = scores.length
        ? scores.filter(score => score >= pm).length
        : (r ? r.passed : 0);
      const subject = exam.subjectId ? streamMap.get(String(exam.subjectId)) : null;
      return {
        examId: exam._id,
        title: exam.title,
        gradeLevel: exam.gradeLevel,
        subject: subject ? subject.name : '',
        stream: subject ? subject.stream || '' : '',
        questionCount: qMap.get(String(exam._id)) || 0,
        submittedCount: count,
        passedCount: passed,
        failedCount: Math.max(0, count - passed),
        averageScore: r ? r.avgScore : null,
        passMark: pm,
        passRate: count ? (passed / count) * 100 : null
      };
    });
    examSummaries.sort((a, b) => (a.passRate == null ? -1 : b.passRate == null ? 1 : a.passRate - b.passRate));
    const scoredExams = examSummaries.filter(x => x.passRate != null && x.submittedCount > 0);
    // "Priority support" is for papers that actually need intervention. Papers
    // at or above the healthy 80% mark belong in "Highest pass rate" instead of
    // being padded into a lowest-pass-rate list just because the list is short.
    const PRIORITY_PASS_RATE_CEILING = 80;
    res.json({
      examSummaries,
      lowestPassRate: scoredExams.filter(x => x.passRate < PRIORITY_PASS_RATE_CEILING).slice(0, 10),
      highestPassRate: [...scoredExams].reverse().slice(0, 10)
    });
  } catch (err) {
    console.error('[exam-oversight] insights error', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/export', requirePermission(PERMISSIONS.EXAMS_VIEW), async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const filter = buildExamFilter(req);
    let exams = await Exam.find(filter).sort({ createdAt: -1 }).lean();
    await applyScheduleBulk(exams);
    const streamMap = await attachSubjectStreams(exams, schoolId);
    const creators = await Admin.find({ schoolId }).select('_id firstName lastName').lean();
    const creatorMap = new Map(creators.map(c => [String(c._id), c]));
    const examIds = exams.map(e => e._id);
    const [questionCounts, submittedCounts] = await Promise.all([
      ExamQuestion.aggregate([{ $match: { examId: { $in: examIds } } }, { $group: { _id: '$examId', count: { $sum: 1 } } } ]),
      ExamSession.aggregate([{ $match: { examId: { $in: examIds }, schoolId, status: 'submitted' } }, { $group: { _id: '$examId', count: { $sum: 1 } } } ])
    ]);
    const qMap = new Map(questionCounts.map(x => [String(x._id), x.count]));
    const subMap = new Map(submittedCounts.map(x => [String(x._id), x.count]));
    const headers = ['Title', 'Grade', 'Subject', 'Stream', 'Status', 'CreatedBy', 'AcademicYear', 'Semester', 'MaxMarks', 'Weight', 'IncludeInFinalMark', 'ScheduledStart', 'ScheduledEnd', 'ResultsReleasedAt', 'Questions', 'SubmittedCount'];
    const rows = [headers.map(csvEscape).join(',')];
    for (const exam of exams) {
      const subj = exam.subjectId ? streamMap.get(String(exam.subjectId)) : null;
      const creator = exam.createdBy ? creatorMap.get(String(exam.createdBy)) : null;
      const line = [
        exam.title,
        exam.gradeLevel,
        subj ? subj.name : '',
        subj ? subj.stream || '' : '',
        exam.status,
        creator ? [creator.firstName, creator.lastName].filter(Boolean).join(' ') : '',
        exam.academicYear || '',
        exam.semester || '',
        exam.maxMarks,
        exam.weight == null ? '' : exam.weight,
        exam.includeInFinalMark ? 'yes' : 'no',
        exam.scheduledStart ? new Date(exam.scheduledStart).toISOString() : '',
        exam.scheduledEnd ? new Date(exam.scheduledEnd).toISOString() : '',
        exam.resultsReleasedAt ? new Date(exam.resultsReleasedAt).toISOString() : '',
        qMap.get(String(exam._id)) || 0,
        subMap.get(String(exam._id)) || 0
      ];
      rows.push(line.map(csvEscape).join(','));
    }
    const csv = '\ufeff' + rows.join('\r\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="exam-oversight.csv"');
    res.send(csv);
  } catch (err) {
    console.error('[exam-oversight] export error', err);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
