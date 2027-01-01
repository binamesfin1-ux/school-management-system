const express = require('express');
const router = express.Router();
const {
  Student, Subject, Mark, PassRule, Attendance, Admin, TeacherAssignment,
  SchoolEvent, ExamSession
} = require('../models');
const { requireAdmin, requireStudentOrParent, isDirector } = require('../middleware/auth');
const { buildSchoolAnalytics } = require('../services/schoolAnalytics');
const { buildInsights } = require('../services/analyticsInsights');
const { defaultPassMark, passMarkFor } = require('../services/passMark');
const { getCurrentAcademicYear } = require('../services/academicYear');

// Academic analytics belong to the academic coordinator and the teachers who
// teach the classes. Directors may read them for oversight; the registrar has
// no academic duty, so they are refused.
function academicDataOnly(req, res, next) {
  if (req.session.role === 'registrar') {
    return res.status(403).json({ error: 'The registrar does not have access to academic analytics.' });
  }
  next();
}

async function currentYearName(schoolId) {
  const year = await getCurrentAcademicYear(schoolId);
  return year ? year.name : '';
}

async function getPassRule(schoolId, grade) {
  return passMarkFor(schoolId, grade);
}

async function subjectPlan(schoolId, grade, stream) {
  const filter = { schoolId, gradeLevel: grade };
  if (grade > 10 && stream) filter.stream = stream;
  return Subject.find(filter);
}

// Marks are written both with an explicit academicYear and, for imports and
// older entries, with a blank/absent one. Matching the year alone would drop the
// blank rows and make a subject look unmarked when the report card shows a
// score, so the blank/absent rows are accepted alongside the requested year.
function marksForYear(schoolId, studentId, yearQ) {
  return {
    schoolId,
    studentId,
    $or: [
      { academicYear: yearQ },
      { academicYear: { $exists: false } },
      { academicYear: '' },
      { academicYear: null }
    ]
  };
}

// The marks that back one student's subject breakdown. The student report card
// reads every mark on the student's record, so when the caller does not pin a
// year — the student and family analytics pages — read them all here too. A mark
// saved without an academicYear, or under a different one, would otherwise show
// on the report card but disappear from analytics, and the two screens would
// disagree about the same subject.
function marksForStudent(schoolId, studentId, year) {
  if (year) return marksForYear(schoolId, studentId, year);
  return { schoolId, studentId };
}

async function computeStudentSubjectRows(schoolId, student, year, semester) {
  const passMark = await getPassRule(schoolId, student.grade);
  const subjects = await subjectPlan(schoolId, student.grade, student.stream);
  const marks = await Mark.find(marksForStudent(schoolId, student.studentId, year));
  const rows = subjects.map(subj => {
    const s1 = marks.find(m => String(m.subjectId) === String(subj._id) && m.semester === 1);
    const s2 = marks.find(m => String(m.subjectId) === String(subj._id) && m.semester === 2);
    const v1 = s1 ? s1.score : null;
    const v2 = s2 ? s2.score : null;
    let evaluated = null;
    if (semester === 1) evaluated = v1;
    else if (semester === 2) evaluated = v2;
    else if (v1 !== null && v2 !== null) evaluated = (v1 + v2) / 2;
    else if (v1 !== null) evaluated = v1;
    else if (v2 !== null) evaluated = v2;
    return { subjectId: String(subj._id), name: subj.name, isEes: !!subj.isEes, sem1: v1, sem2: v2, evaluated, passMark };
  });
  const recorded = rows.filter(r => r.evaluated !== null);
  const overallAvg = recorded.length ? Math.round(recorded.reduce((a, r) => a + r.evaluated, 0) / recorded.length * 100) / 100 : null;
  const eesRows = rows.filter(r => r.isEes);
  const eesAvg = eesRows.length && eesRows.every(r => r.evaluated !== null)
    ? Math.round(eesRows.reduce((a, r) => a + r.evaluated, 0) / eesRows.length * 100) / 100 : null;
  const evaluationAvg = (student.grade >= 11 && eesRows.length > 0) ? eesAvg : overallAvg;
  return { rows, passMark, overallAvg, eesAvg, evaluationAvg };
}

// ---------- Student / parent subject analytics ----------
// Reachable from both portals: a student sees their own breakdown, a parent sees
// a linked child. The guard populates req.student / req.parent, which is what the
// child-selection check below relies on.
router.get('/subjects', requireStudentOrParent, async (req, res) => {
  try {
    let studentId;
    let student;
    if (req.session.portal === 'parent') {
      studentId = req.query.studentId;
      // A parent may only ever look at a child linked to them. This is the check
      // that stops one family reading another family's marks by editing the
      // studentId query parameter.
      if (!studentId || !(req.parent.studentIds || []).includes(studentId)) {
        return res.status(403).json({ error: 'That student is not linked to your account.' });
      }
    } else {
      studentId = req.session.student_id;
    }
    student = await Student.findOne({ schoolId: req.session.school_id, studentId });
    if (!student) return res.status(404).json({ error: 'Student not found' });

    const year = req.query.year;
    const data = await computeStudentSubjectRows(req.session.school_id, student, year, null);
    const { rows, passMark, overallAvg, evaluationAvg } = data;

    // Class/grade averages for comparison (same grade, honoring stream).
    const gradeFilter = { schoolId: req.session.school_id, grade: student.grade };
    if (student.grade > 10 && student.stream) gradeFilter.stream = student.stream;
    const gradeStudents = await Student.find(gradeFilter).select('studentId');
    const ids = gradeStudents.map(s => s.studentId);
    const allMarks = ids.length
      ? await Mark.find(marksForStudent(req.session.school_id, { $in: ids }, year))
      : [];
    const peerCount = gradeStudents.length;

    const enriched = rows.map(r => {
      const peers = allMarks.filter(m => String(m.subjectId) === r.subjectId && m.semester === 2);
      const subjAvg = peers.length ? Math.round(peers.reduce((a, m) => a + m.score, 0) / peers.length * 100) / 100 : null;
      // Percentile vs semester 2 peers in the same grade.
      let percentile = null;
      if (r.evaluated !== null && peers.length) {
        const below = peers.filter(m => m.score < r.evaluated).length;
        percentile = Math.round(below / peers.length * 100);
      }
      const isPassing = r.evaluated !== null ? r.evaluated >= r.passMark : null;
      return { ...r, classAverage: subjAvg, percentile, status: isPassing === null ? 'No data' : (isPassing ? 'Passing' : 'Failing') };
    });

    // Focus areas for the family / student.
    const areas = enriched.filter(r => r.evaluated !== null)
      .sort((a, b) => a.evaluated - b.evaluated)
      .slice(0, 3)
      .map(r => ({ name: r.name, score: r.evaluated, note: r.evaluated < r.passMark ? 'Needs improvement' : 'Watch closely' }));

    res.json({
      student: { studentId: student.studentId, fullName: `${student.firstName} ${student.lastName}`, grade: student.grade, section: student.section, stream: student.stream },
      year: year || student.academicYear || await currentYearName(req.session.school_id),
      subjects: enriched,
      classAverageOverall: overallAvg,
      evaluationAvg,
      passMark,
      peerCount,
      focusAreas: areas,
      eesAverage: data.eesAvg
    });
  } catch (err) {
    console.error('[analytics.js] subjects', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Admin: grade-based analytics ----------
// Returns one block per grade. Filtering rules:
//   - a grade is only emitted when it has at least one class with enrolled
//     students AND at least one subject carrying marks for the year
//   - sections (classes) with no students are dropped
//   - subjects with no marks assigned are dropped
router.get('/grades', requireAdmin, academicDataOnly, async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const year = req.query.year || req.query.academicYear || await currentYearName(req.session.school_id);

    const students = await Student.find({ schoolId })
      .select('studentId firstName lastName grade section stream isSuspended status sex');
    const marks = await Mark.find({ schoolId, academicYear: year });
    const subjects = await Subject.find({ schoolId });
    const passRules = await PassRule.find({ schoolId });
    const ruleMap = {};
    passRules.forEach(r => { ruleMap[r.grade] = r.passMark; });
    const passFor = g => (ruleMap[g] != null ? ruleMap[g] : defaultPassMark(g));

    const active = students.filter(s => !s.isSuspended && s.status !== 'inactive');

    // subjectId -> grade it belongs to (subjects carry gradeLevel, not class).
    const subjectById = {};
    subjects.forEach(s => { subjectById[String(s._id)] = s; });

    const grades = [...new Set(active.map(s => s.grade))].sort((a, b) => a - b);
    const out = [];

    for (const grade of grades) {
      const gradeStudents = active.filter(s => s.grade === grade);
      if (!gradeStudents.length) continue;

      const passMark = passFor(grade);
      // Sex split of the enrolled cohort, so the report can chart each category
      // rather than only the headline total. A missing sex counts as male, which
      // is the schema default.
      const maleEnrolled = gradeStudents.filter(s => (s.sex || 'M') === 'M').length;
      const femaleEnrolled = gradeStudents.filter(s => s.sex === 'F').length;

      // Classes (grade+section) that actually have enrolled students.
      const classMap = {};
      gradeStudents.forEach(s => {
        const key = s.section || 'A';
        (classMap[key] = classMap[key] || []).push(s.studentId);
      });
      const classEntries = Object.entries(classMap)
        .map(([section, ids]) => ({ section, studentCount: ids.length }))
        .sort((a, b) => a.section.localeCompare(b.section));
      if (!classEntries.length) continue;

      const gradeSubjectIds = new Set(
        subjects.filter(s => s.gradeLevel === grade).map(s => String(s._id))
      );
      const gradeMarks = marks.filter(m => gradeSubjectIds.has(String(m.subjectId)));

      // Subject averages: only subjects that actually have marks for this year.
      const subjectOut = [];
      const perStudentEvaluated = {};
      gradeStudents.forEach(s => { perStudentEvaluated[s.studentId] = []; });

      for (const subj of subjects.filter(s => s.gradeLevel === grade)) {
        const sid = String(subj._id);
        const subjMarks = gradeMarks.filter(m => String(m.subjectId) === sid);
        if (!subjMarks.length) continue; // subject without assigned marks

        const byStudent = {};
        subjMarks.forEach(m => {
          (byStudent[m.studentId] = byStudent[m.studentId] || {})[m.semester] = m.score;
        });
        const evaluated = [];
        Object.entries(byStudent).forEach(([studentId, sem]) => {
          let v = null;
          if (sem[1] !== undefined && sem[2] !== undefined) v = (sem[1] + sem[2]) / 2;
          else if (sem[1] !== undefined) v = sem[1];
          else if (sem[2] !== undefined) v = sem[2];
          if (v === null) return;
          evaluated.push(v);
          if (perStudentEvaluated[studentId]) {
            perStudentEvaluated[studentId].push({ subjectId: sid, name: subj.name, isEes: !!subj.isEes, evaluated: v });
          }
        });
        if (!evaluated.length) continue; // marks exist but nothing evaluable

        const avg = Math.round(evaluated.reduce((a, v) => a + v, 0) / evaluated.length * 100) / 100;
        const failed = evaluated.filter(v => v < passMark).length;
        subjectOut.push({
          subjectId: sid,
          name: subj.name,
          isEes: !!subj.isEes,
          average: avg,
          gradedCount: evaluated.length,
          passedCount: evaluated.length - failed,
          failedCount: failed,
          passPercentage: evaluated.length ? Math.round((evaluated.length - failed) / evaluated.length * 1000) / 10 : null,
          failPercentage: evaluated.length ? Math.round(failed / evaluated.length * 1000) / 10 : null
        });
      }

      if (!subjectOut.length) continue; // no subject carries marks -> skip grade

      // Student pass/fail from the average of their evaluated subjects. The
      // outcome is tallied per sex at the same time so the report can chart
      // passed/failed by gender without a second pass over the cohort.
      let evaluatedStudents = 0;
      let failedCount = 0;
      let passedMale = 0, passedFemale = 0, failedMale = 0, failedFemale = 0;
      const failedBySubject = {};
      gradeStudents.forEach(s => {
        const rows = perStudentEvaluated[s.studentId];
        if (!rows.length) return;
        evaluatedStudents++;
        const avg = rows.reduce((a, r) => a + r.evaluated, 0) / rows.length;
        const isFemale = s.sex === 'F';
        if (avg >= passMark) {
          if (isFemale) passedFemale++; else passedMale++;
          return;
        }
        failedCount++;
        if (isFemale) failedFemale++; else failedMale++;
        rows.filter(r => r.evaluated < passMark).forEach(r => {
          failedBySubject[r.name] = (failedBySubject[r.name] || 0) + 1;
        });
      });
      const passedCount = evaluatedStudents - failedCount;
      const maleEvaluated = passedMale + failedMale;
      const femaleEvaluated = passedFemale + failedFemale;

      out.push({
        grade,
        passMark,
        totalStudents: gradeStudents.length,
        male: maleEnrolled,
        female: femaleEnrolled,
        evaluatedStudents,
        classes: classEntries,
        passedStudents: passedCount,
        failedStudents: failedCount,
        passedMale,
        passedFemale,
        failedMale,
        failedFemale,
        malePassRate: maleEvaluated ? Math.round(passedMale / maleEvaluated * 1000) / 10 : null,
        femalePassRate: femaleEvaluated ? Math.round(passedFemale / femaleEvaluated * 1000) / 10 : null,
        passPercentage: evaluatedStudents ? Math.round(passedCount / evaluatedStudents * 1000) / 10 : null,
        failPercentage: evaluatedStudents ? Math.round(failedCount / evaluatedStudents * 1000) / 10 : null,
        subjects: subjectOut.sort((a, b) => a.average - b.average),
        failedBySubject: Object.entries(failedBySubject)
          .map(([name, count]) => ({ name, count }))
          .sort((a, b) => b.count - a.count)
      });
    }

    res.json({ year, grades: out });
  } catch (err) {
    console.error('[analytics.js] grades', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Admin: subject-level class analytics ----------
router.get('/class', requireAdmin, academicDataOnly, async (req, res) => {
  try {
    const grade = parseInt(req.query.grade, 10);
    const section = req.query.section || '';
    const year = req.query.year || req.query.academicYear || await currentYearName(req.session.school_id);
    if (!grade) return res.status(400).json({ error: 'Grade is required.' });
    const gradeFilter = { schoolId: req.session.school_id, grade };
    if (section) gradeFilter.section = section;
    const students = await Student.find(gradeFilter).select('studentId firstName lastName section stream isSuspended');
    const passMark = await getPassRule(req.session.school_id, grade);
    const subjects = await Subject.find({ schoolId: req.session.school_id, gradeLevel: grade });

    const out = [];
    for (const subj of subjects) {
      const marks = await Mark.find({ schoolId: req.session.school_id, subjectId: subj._id, academicYear: year });
      const sem1 = marks.filter(m => m.semester === 1);
      const sem2 = marks.filter(m => m.semester === 2);
      const avg1 = sem1.length ? Math.round(sem1.reduce((a, m) => a + m.score, 0) / sem1.length * 100) / 100 : null;
      const avg2 = sem2.length ? Math.round(sem2.reduce((a, m) => a + m.score, 0) / sem2.length * 100) / 100 : null;
      const withBoth = sem1.filter(m => sem2.some(m2 => m2.studentId === m.studentId));
      const evaluated = withBoth.map(m => (m.score + sem2.find(m2 => m2.studentId === m.studentId).score) / 2);
      const evalAvg = evaluated.length ? Math.round(evaluated.reduce((a, v) => a + v, 0) / evaluated.length * 100) / 100 : null;
      const failing = evaluated.filter(v => v < passMark).length;
      out.push({
        subjectId: String(subj._id), name: subj.name, isEes: !!subj.isEes,
        sem1Average: avg1, sem2Average: avg2, evaluatedAverage: evalAvg,
        failingCount: failing, passingRate: evaluated.length ? Math.round((evaluated.length - failing) / evaluated.length * 1000) / 10 : null
      });
    }
    res.json({
      grade, section, year, passMark,
      studentCount: students.length,
      subjects: out,
      topStudents: students.filter(s => !s.isSuspended).slice(0, 10).map(s => s.studentId)
    });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- School analytics (teachers + administrators) ----------
// The full metric bundle behind the Analytics Report: pass/fail split by sex,
// subject health, top performers, movers, teacher effectiveness and the
// attendance/performance correlation. Available to every member of staff who
// may read academic data, which excludes only the registrar.
router.get('/school', requireAdmin, academicDataOnly, async (req, res) => {
  try {
    const year = req.query.year || await currentYearName(req.session.school_id);
    const schoolId = req.session.school_id;
    const bundle = await buildSchoolAnalytics(schoolId, { year });

    const allStudents = await Student.find({ schoolId }).select('grade');
    const gradeDist = {};
    allStudents.forEach(s => { gradeDist[s.grade] = (gradeDist[s.grade] || 0) + 1; });

    const riskDist = {};
    bundle.risk.forEach(r => { riskDist[r.level] = r.count; });

    const events = await SchoolEvent.find({ schoolId, status: 'published' }).sort({ date: -1 }).limit(5).select('title date endDate category');
    const examsRun = await ExamSession.countDocuments({ schoolId });

    // The pre-existing response keys, now fed from the shared engine.
    res.json({
      ...bundle,
      // Kept for the landing cards on the report.
      totalStudents: bundle.totals.activeStudents,
      evaluatedCount: bundle.totals.evaluatedStudents,
      failedCount: bundle.performance.failed.count,
      passRate: bundle.performance.passRate,
      attendanceRate: bundle.attendance.schoolRate,
      gradeDist: Object.keys(gradeDist).sort().map(g => ({ grade: Number(g), count: gradeDist[g] })),
      riskDist,
      teacherCount: bundle.teachers.length,
      teachers: bundle.teachers,
      eesSubjectCount: (await Subject.find({ schoolId, isEes: true })).length,
      recentEvents: events,
      examsRun
    });
  } catch (err) {
    console.error('[analytics.js] school', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- AI insights over the school analytics ----------
// Rule-based findings are always produced; the BnexusAI narrative is layered on
// only when the model is reachable, so the panel is never empty.
router.get('/insights', requireAdmin, academicDataOnly, async (req, res) => {
  try {
    const year = req.query.year || await currentYearName(req.session.school_id);
    const bundle = await buildSchoolAnalytics(req.session.school_id, { year });
    const insights = await buildInsights(bundle, { ai: req.query.ai !== 'false' });
    res.json(insights);
  } catch (err) {
    console.error('[analytics.js] insights', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Legacy shape kept for the older overview panel (director-only), which reads
// gradeDist / riskDist / teachers rather than the metric bundle.
router.get('/school/legacy', requireAdmin, academicDataOnly, async (req, res) => {
  try {
    if (!isDirector(req.session)) return res.status(403).json({ error: 'Director access required.' });
    const year = req.query.year || await currentYearName(req.session.school_id);
    const schoolId = req.session.school_id;

    const students = await Student.find({ schoolId });
    const marks = await Mark.find({ schoolId, academicYear: year });
    const passRules = await PassRule.find({ schoolId });
    const ruleMap = {};
    passRules.forEach(r => { ruleMap[r.grade] = r.passMark; });
    const passFor = g => ruleMap[g] != null ? ruleMap[g] : defaultPassMark(g);

    // Pass-rate by evaluated average per student (all recorded subjects).
    const studentsEvaluated = students.map(s => {
      const m = marks.filter(x => x.studentId === s.studentId);
      const s1 = m.filter(x => x.semester === 1);
      const s2 = m.filter(x => x.semester === 2);
      const withBoth = s1.filter(a => s2.some(b => b.studentId === a.studentId));
      const evaluated = withBoth.length ? withBoth.map(a => (a.score + s2.find(b => b.studentId === a.studentId).score) / 2) : [];
      const avg = evaluated.length ? evaluated.reduce((a, v) => a + v, 0) / evaluated.length : null;
      const pass = passFor(s.grade);
      return { student: s, avg, pass, failed: avg !== null && avg < pass };
    });

    const totalStudents = students.length;
    const evaluatedCount = studentsEvaluated.filter(x => x.avg !== null).length;
    const failedCount = studentsEvaluated.filter(x => x.failed).length;

    // Attendance rate (recent 90 days, capped per student for speed).
    const attDocs = await Attendance.find({ schoolId, date: { $gte: new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10) } });
    const absences = attDocs.filter(a => a.status === 'absent').length;
    const attendanceRate = attDocs.length ? Math.round((attDocs.length - absences) / attDocs.length * 100) : null;

    // Grade distribution.
    const gradeDist = {};
    students.forEach(s => { gradeDist[s.grade] = (gradeDist[s.grade] || 0) + 1; });

    // Behavior risk distribution.
    const riskDist = {};
    students.forEach(s => { const r = s.riskLevel || 'Safe'; riskDist[r] = (riskDist[r] || 0) + 1; });

    // Teacher counts (subject + homeroom assignments unique).
    const assignments = await TeacherAssignment.find({ schoolId });
    const assignMap = {};
    assignments.forEach(a => { assignMap[String(a.adminId)] = (assignMap[String(a.adminId)] || 0) + 1; });
    const teachers = await Admin.find({ schoolId, role: { $in: ['teacher', 'registrar'] } }).select('firstName lastName email role isOnline');

    // EES overall average (grades >= 11 or any with EES subjects).
    const subjects = await Subject.find({ schoolId, isEes: true });

    // Failed students for this year.
    const failedStudents = studentsEvaluated
      .filter(x => x.failed)
      .map(x => ({ studentId: x.student.studentId, fullName: `${x.student.firstName} ${x.student.lastName}`, grade: x.student.grade, section: x.student.section, stream: x.student.stream, average: x.avg != null ? Math.round(x.avg * 100) / 100 : null, passMark: x.pass }))
      .sort((a, b) => b.grade - a.grade);

    const events = await SchoolEvent.find({ schoolId, status: 'published' }).sort({ date: -1 }).limit(5).select('title date endDate category');
    const examsRun = await ExamSession.countDocuments({ schoolId });

    res.json({
      year, totalStudents, evaluatedCount, failedCount,
      passRate: evaluatedCount ? Math.round((evaluatedCount - failedCount) / evaluatedCount * 1000) / 10 : null,
      attendanceRate,
      gradeDist: Object.keys(gradeDist).sort().map(g => ({ grade: Number(g), count: gradeDist[g] })),
      riskDist,
      teacherCount: teachers.length,
      teachers,
      eesSubjectCount: subjects.length,
      recentEvents: events,
      examsRun,
      failedStudents
    });
  } catch (err) {
    console.error('[analytics.js] school', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Failed-students report (paginated export) ----------
router.get('/failed-students', requireAdmin, academicDataOnly, async (req, res) => {
  try {
    const year = req.query.year || await currentYearName(req.session.school_id);
    const grade = req.query.grade ? parseInt(req.query.grade, 10) : null;
    const minAvg = req.query.minAvg ? parseFloat(req.query.minAvg) : null;
    const page = Math.max(1, parseInt(req.query.page || '1', 10));
    const perPage = Math.min(200, Math.max(1, parseInt(req.query.perPage || '50', 10)));
    const schoolId = req.session.school_id;

    const students = await Student.find(schoolId ? { schoolId, ...(grade ? { grade } : {}) } : {});
    const marks = await Mark.find({ schoolId, academicYear: year });
    const passRules = await PassRule.find({ schoolId });
    const ruleMap = {};
    passRules.forEach(r => { ruleMap[r.grade] = r.passMark; });
    const passFor = g => ruleMap[g] != null ? ruleMap[g] : defaultPassMark(g);

    const subjectsByGrade = {};
    const allSubjects = await Subject.find({ schoolId }).select('name isEes gradeLevel');
    allSubjects.forEach(s => { (subjectsByGrade[s.gradeLevel] = subjectsByGrade[s.gradeLevel] || []).push(s); });

    const rows = [];
    for (const s of students) {
      const m = marks.filter(x => x.studentId === s.studentId);
      if (!m.length) continue; // no marks -> nothing to report
      const s1 = m.filter(x => x.semester === 1);
      const s2 = m.filter(x => x.semester === 2);
      const subjects = subjectsByGrade[s.grade] || [];
      const subjectRows = subjects.map(subj => {
        const v1 = s1.find(x => String(x.subjectId) === String(subj._id));
        const v2 = s2.find(x => String(x.subjectId) === String(subj._id));
        const ev = (v1 && v2) ? (v1.score + v2.score) / 2 : (v1 ? v1.score : (v2 ? v2.score : null));
        return {
          subjectId: String(subj._id), name: subj.name, isEes: subj.isEes,
          sem1: v1 ? v1.score : null, sem2: v2 ? v2.score : null,
          evaluated: ev, passMark: passFor(s.grade)
        };
      });
      const withData = subjectRows.filter(r => r.evaluated !== null);
      if (!withData.length) continue;
      const avg = withData.reduce((a, r) => a + r.evaluated, 0) / withData.length;
      const pass = passFor(s.grade);
      if (avg >= pass) continue;
      if (minAvg && avg > minAvg) continue;
      const failedSubjects = withData.filter(r => r.evaluated < pass);
      rows.push({
        studentId: s.studentId, fullName: `${s.firstName} ${s.lastName}`, grade: s.grade, section: s.section, stream: s.stream,
        sex: s.sex || 'M',
        average: Math.round(avg * 100) / 100, passMark: pass, profileImage: s.profileImage,
        riskLevel: s.riskLevel || 'Safe',
        failedSubjects,
        failedSubjectNames: failedSubjects.map(r => r.name),
        failedSubjectCount: failedSubjects.length,
        weakest: [...withData].sort((a, b) => a.evaluated - b.evaluated).slice(0, 2),
        subjects: withData
      });
    }
    rows.sort((a, b) => a.average - b.average);
    const total = rows.length;
    const paged = rows.slice((page - 1) * perPage, page * perPage);
    res.json({ total, page, perPage, year, students: paged });
  } catch (err) {
    console.error('[analytics.js] failed-students', err);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
