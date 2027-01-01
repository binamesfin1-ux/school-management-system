// School-wide analytics engine.
//
// Everything the admin Analytics Report renders is computed here so the route
// stays a thin HTTP wrapper and the maths is testable in isolation. The five
// metric families the report visualizes are:
//
//   1. pass / fail, split by sex, per grade and school-wide
//   2. subject weakness (averages + pass rates)
//   3. top performers and biggest movers between semesters
//   4. teacher effectiveness, derived from the marks of their assigned classes
//   5. attendance <-> performance correlation
//
// Mark evaluation follows the rule used across the rest of the codebase: a
// student is only "evaluated" in a subject once at least one semester has a
// score; when both semesters exist the evaluated value is their mean.

const {
  Student, Subject, Mark, PassRule, Attendance, Admin, TeacherAssignment, PracticeQuiz
} = require('../models');
// One source of truth for the platform pass-mark default so analytics, the
// student dashboard and report cards can never disagree (75 for grades 11-12).
const { defaultPassMark } = require('./reportCard');
const { getCurrentAcademicYear } = require('./academicYear');
// Attendance is pulled over a trailing window rather than all time: a school
// accumulates thousands of rows per year and an unbounded query would dominate
// the request. 90 days is long enough to smooth out a single bad week.
const ATTENDANCE_WINDOW_DAYS = 90;

// Statuses that mean "the student was not in the room". 'late' and the two
// leave states are deliberate exclusions — a late arrival is present, and an
// approved absence is not a discipline problem.
const ABSENT_STATUSES = new Set(['absent']);

const round2 = (n) => Math.round(n * 100) / 100;
const round1 = (n) => Math.round(n * 10) / 10;

function pct(numerator, denominator) {
  if (!denominator) return null;
  return round1((numerator / denominator) * 100);
}

function mean(values) {
  if (!values.length) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function normalizeSex(value) {
  const v = String(value || '').trim().toLowerCase();
  if (v === 'f' || v === 'female') return 'F';
  return 'M';
}

// Grade pass marks, falling back to the shared platform default.
async function passMarkMap(schoolId) {
  const rules = await PassRule.find({ schoolId });
  const map = {};
  rules.forEach(r => { map[r.grade] = r.passMark; });
  return (grade) => (map[grade] != null ? map[grade] : defaultPassMark(grade));
}

// Collapse the two semester marks of one subject into a single evaluated value.
function evaluateSubject(sem1, sem2) {
  if (sem1 != null && sem2 != null) return (sem1 + sem2) / 2;
  if (sem1 != null) return sem1;
  if (sem2 != null) return sem2;
  return null;
}

// Pearson correlation. Used to answer "does attendance track performance?" —
// returns null when there is not enough spread in either series to say anything
// (fewer than 3 students, or a constant value on one axis).
function correlation(pairs) {
  const pts = pairs.filter(p => p.x != null && p.y != null);
  if (pts.length < 3) return null;
  const mx = mean(pts.map(p => p.x));
  const my = mean(pts.map(p => p.y));
  if (mx == null || my == null) return null;

  let num = 0, dx = 0, dy = 0;
  for (const p of pts) {
    const a = p.x - mx;
    const b = p.y - my;
    num += a * b;
    dx += a * a;
    dy += b * b;
  }
  if (dx === 0 || dy === 0) return null;
  return round2(num / Math.sqrt(dx * dy));
}

function strengthOf(r) {
  if (r.coefficient == null) return 'unknown';
  if (r.coefficient >= 0.6) return 'strong';
  if (r.coefficient >= 0.3) return 'moderate';
  if (r.coefficient >= 0) return 'weak';
  return 'none';
}

// Attendance rate for a set of attendance docs belonging to one student.
// 'absent' is the only status counted against them.
function attendanceRateFor(docs) {
  if (!docs.length) return null;
  const absences = docs.filter(d => ABSENT_STATUSES.has(d.status)).length;
  return round1(((docs.length - absences) / docs.length) * 100);
}

// Buckets students by attendance so the correlation can also be shown as a
// readable "each 10% more attendance moves the average by X points" band table.
const ATTENDANCE_BANDS = [
  { key: '0-49', label: 'Below 50%', min: 0, max: 49.99 },
  { key: '50-69', label: '50–69%', min: 50, max: 69.99 },
  { key: '70-84', label: '70–84%', min: 70, max: 84.99 },
  { key: '85-94', label: '85–94%', min: 85, max: 94.99 },
  { key: '95-100', label: '95–100%', min: 95, max: 100 }
];

function bandFor(rate) {
  if (rate == null) return null;
  const found = ATTENDANCE_BANDS.find(b => rate >= b.min && rate <= b.max);
  return found ? found.key : null;
}

/**
 * Compute the full school analytics bundle.
 *
 * @param {ObjectId} schoolId  tenant scope — every query is filtered by it.
 * @param {Object} opts
 * @param {string} opts.year           academic year to analyze (YYYY string)
 * @param {number} opts.topLimit       size of the top-performer list
 * @param {number} opts.moverLimit     size of the improvement/decline lists
 * @returns {Promise<Object>}
 */
async function buildSchoolAnalytics(schoolId, opts = {}) {
  const activeYear = opts.year ? null : await getCurrentAcademicYear(schoolId);
  const year = opts.year || (activeYear ? activeYear.name : '');
  const topLimit = opts.topLimit || 10;
  const moverLimit = opts.moverLimit || 8;

  const [students, marks, subjects, assignCount] = await Promise.all([
    Student.find({ schoolId }),
    Mark.find({ schoolId, academicYear: year }),
    Subject.find({ schoolId }),
    TeacherAssignment.countDocuments({ schoolId })
  ]);
  const passFor = await passMarkMap(schoolId);

  const subjectById = {};
  subjects.forEach(s => { subjectById[String(s._id)] = s; });

  // Marks indexed for the two questions we ask repeatedly: "every mark of this
  // student" and "every mark of this subject".
  const marksByStudent = {};
  marks.forEach(m => {
    (marksByStudent[m.studentId] = marksByStudent[m.studentId] || []).push(m);
  });

  const active = students.filter(s => !s.isSuspended && s.status !== 'inactive');

  // ---------- per-student evaluation ----------
  const evaluations = active.map((s) => {
    const rows = marksByStudent[s.studentId] || [];
    const bySubject = {};
    rows.forEach(m => {
      const sid = String(m.subjectId);
      const bucket = bySubject[sid] = bySubject[sid] || { sem1: null, sem2: null };
      if (m.semester === 1 && m.score != null) bucket.sem1 = m.score;
      if (m.semester === 2 && m.score != null) bucket.sem2 = m.score;
    });

    const subjectRows = Object.entries(bySubject).map(([sid, v]) => {
      const subject = subjectById[sid];
      return {
        subjectId: sid,
        name: subject ? subject.name : 'Unknown subject',
        isEes: subject ? !!subject.isEes : false,
        sem1: v.sem1,
        sem2: v.sem2,
        evaluated: evaluateSubject(v.sem1, v.sem2)
      };
    }).filter(r => r.evaluated != null);

    const passMark = passFor(s.grade);
    const average = mean(subjectRows.map(r => r.evaluated));
    const sem1Average = mean(subjectRows.map(r => r.sem1).filter(v => v != null));
    const sem2Average = mean(subjectRows.map(r => r.sem2).filter(v => v != null));

    return {
      student: s,
      studentId: s.studentId,
      fullName: `${s.firstName} ${s.lastName}`,
      grade: s.grade,
      section: s.section,
      stream: s.stream,
      sex: normalizeSex(s.sex),
      riskLevel: s.riskLevel || 'Safe',
      profileImage: s.profileImage || '',
      passMark,
      subjectRows,
      average: average == null ? null : round2(average),
      sem1Average: sem1Average == null ? null : round2(sem1Average),
      sem2Average: sem2Average == null ? null : round2(sem2Average),
      evaluated: average != null,
      passed: average != null ? average >= passMark : null,
      // Only a student with a recorded score in both semesters can show a
      // direction of travel; anything else would be a 0 that reads as a collapse.
      trend: (sem1Average != null && sem2Average != null)
        ? round2(sem2Average - sem1Average)
        : null,
      failedSubjectNames: subjectRows.filter(r => r.evaluated < passMark).map(r => r.name)
    };
  });

  const evaluated = evaluations.filter(e => e.evaluated);
  const passedOnes = evaluated.filter(e => e.passed);
  const failedOnes = evaluated.filter(e => !e.passed);

  // ---------- school-wide totals, split by sex ----------
  function splitBySex(list) {
    return {
      male: list.filter(e => e.sex === 'M').length,
      female: list.filter(e => e.sex === 'F').length
    };
  }
  const passedBySex = splitBySex(passedOnes);
  const failedBySex = splitBySex(failedOnes);

  const maleEvaluated = passedBySex.male + failedBySex.male;
  const femaleEvaluated = passedBySex.female + failedBySex.female;

  // Students are split into two buckets only. A record with a missing or
  // unrecognised sex value is counted as male, which mirrors the schema default
  // ('M') rather than silently dropping the student from the totals.
  const genderBreakdown = {
    male: {
      total: active.filter(e => e.sex !== 'F').length,
      evaluated: maleEvaluated,
      passed: passedBySex.male,
      failed: failedBySex.male,
      passRate: pct(passedBySex.male, maleEvaluated)
    },
    female: {
      total: active.filter(e => e.sex === 'F').length,
      evaluated: femaleEvaluated,
      passed: passedBySex.female,
      failed: failedBySex.female,
      passRate: pct(passedBySex.female, femaleEvaluated)
    }
  };
  genderBreakdown.gap = (genderBreakdown.male.passRate != null && genderBreakdown.female.passRate != null)
    ? round1(genderBreakdown.male.passRate - genderBreakdown.female.passRate)
    : null;

  const passedSummary = { count: passedOnes.length, ...splitBySex(passedOnes) };
  const failedSummary = { count: failedOnes.length, ...splitBySex(failedOnes) };

  // ---------- per grade ----------
  const grades = [...new Set(active.map(s => s.grade))].sort((a, b) => a - b);
  const gradeBreakdown = grades.map((grade) => {
    const inGrade = evaluations.filter(e => e.grade === grade);
    const inEvaluated = inGrade.filter(e => e.evaluated);
    const inPassed = inEvaluated.filter(e => e.passed);
    const inFailed = inEvaluated.filter(e => !e.passed);
    const passedSex = splitBySex(inPassed);
    const failedSex = splitBySex(inFailed);

    // Weakest subjects in this grade: lowest evaluated average among subjects
    // that actually have marks for the grade.
    const gradeSubjectIds = new Set(subjects.filter(s => s.gradeLevel === grade).map(s => String(s._id)));
    const subjectScores = {};
    inGrade.forEach(e => {
      e.subjectRows.forEach(r => {
        if (!gradeSubjectIds.has(r.subjectId)) return;
        (subjectScores[r.subjectId] = subjectScores[r.subjectId] || []).push(r.evaluated);
      });
    });
    const weakest = Object.entries(subjectScores)
      .map(([sid, values]) => ({
        subjectId: sid,
        name: subjectById[sid] ? subjectById[sid].name : 'Unknown subject',
        average: round2(mean(values)),
        gradedCount: values.length
      }))
      .filter(s => s.gradedCount > 0)
      .sort((a, b) => a.average - b.average);

    const passMark = passFor(grade);
    const sem1Mean = mean(inGrade.map(e => e.sem1Average).filter(v => v != null));
    const sem2Mean = mean(inGrade.map(e => e.sem2Average).filter(v => v != null));

    return {
      grade,
      passMark,
      totalStudents: inGrade.length,
      male: inGrade.filter(e => e.sex === 'M').length,
      female: inGrade.filter(e => e.sex === 'F').length,
      evaluatedStudents: inEvaluated.length,
      passedStudents: inPassed.length,
      failedStudents: inFailed.length,
      passedMale: passedSex.male,
      passedFemale: passedSex.female,
      failedMale: failedSex.male,
      failedFemale: failedSex.female,
      passRate: pct(inPassed.length, inEvaluated.length),
      failRate: pct(inFailed.length, inEvaluated.length),
      malePassRate: pct(passedSex.male, passedSex.male + failedSex.male),
      femalePassRate: pct(passedSex.female, passedSex.female + failedSex.female),
      average: inEvaluated.length ? round2(mean(inEvaluated.map(e => e.average))) : null,
      sem1Average: sem1Mean == null ? null : round2(sem1Mean),
      sem2Average: sem2Mean == null ? null : round2(sem2Mean),
      trend: (sem1Mean != null && sem2Mean != null) ? round2(sem2Mean - sem1Mean) : null,
      weakestSubjects: weakest.slice(0, 3)
    };
  });

  // ---------- school-wide subject health ----------
  const subjectAgg = {};
  evaluated.forEach(e => {
    e.subjectRows.forEach(r => {
      const bucket = subjectAgg[r.subjectId] = subjectAgg[r.subjectId] || {
        subjectId: r.subjectId,
        name: r.name,
        isEes: r.isEes,
        grades: new Set(),
        scores: [],
        // [evaluatedScore, that student's own passMark] pairs. Pass marks are set
        // per grade, so a subject spanning grade 7 and grade 12 cannot be judged
        // against one school-wide threshold.
        graded: [],
        sem1: [],
        sem2: []
      };
      bucket.grades.add(e.grade);
      bucket.scores.push(r.evaluated);
      bucket.graded.push([r.evaluated, e.passMark]);
      if (r.sem1 != null) bucket.sem1.push(r.sem1);
      if (r.sem2 != null) bucket.sem2.push(r.sem2);
    });
  });
  const subjectHealth = Object.values(subjectAgg).map(b => {
    const gradeList = [...b.grades].sort((x, y) => x - y);
    const passing = b.graded.filter(([score, passMark]) => score >= passMark).length;
    const sem1Mean = mean(b.sem1);
    const sem2Mean = mean(b.sem2);
    return {
      subjectId: b.subjectId,
      name: b.name,
      isEes: b.isEes,
      grades: gradeList,
      average: round2(mean(b.scores)),
      sem1Average: sem1Mean == null ? null : round2(sem1Mean),
      sem2Average: sem2Mean == null ? null : round2(sem2Mean),
      trend: (sem1Mean != null && sem2Mean != null) ? round2(sem2Mean - sem1Mean) : null,
      gradedCount: b.scores.length,
      passedCount: passing,
      failedCount: b.scores.length - passing,
      passRate: pct(passing, b.scores.length)
    };
  }).sort((a, b) => (a.average ?? 101) - (b.average ?? 101));

  // ---------- top performers and movers ----------
  const ranked = [...evaluated].sort((a, b) => b.average - a.average);
  const topPerformers = ranked.slice(0, topLimit).map(e => ({
    studentId: e.studentId,
    fullName: e.fullName,
    grade: e.grade,
    section: e.section,
    sex: e.sex,
    profileImage: e.profileImage,
    average: e.average,
    sem1Average: e.sem1Average,
    sem2Average: e.sem2Average,
    trend: e.trend,
    strongestSubject: [...e.subjectRows].sort((a, b) => b.evaluated - a.evaluated)[0]?.name || null,
    weakestSubject: [...e.subjectRows].sort((a, b) => a.evaluated - b.evaluated)[0]?.name || null
  }));

  const withTrend = evaluated.filter(e => e.trend != null);
  const risers = withTrend.filter(e => e.trend > 0).sort((a, b) => b.trend - a.trend);
  const decliners = withTrend.filter(e => e.trend < 0).sort((a, b) => a.trend - b.trend);
  const movers = (list) => list.slice(0, moverLimit).map(e => ({
    studentId: e.studentId,
    fullName: e.fullName,
    grade: e.grade,
    section: e.section,
    sex: e.sex,
    profileImage: e.profileImage,
    average: e.average,
    sem1Average: e.sem1Average,
    sem2Average: e.sem2Average,
    trend: e.trend
  }));

  // ---------- attendance ----------
  const since = new Date(Date.now() - ATTENDANCE_WINDOW_DAYS * 86400000)
    .toISOString().slice(0, 10);
  const attendanceDocs = await Attendance.find({ schoolId, date: { $gte: since } });

  const byStudent = {};
  attendanceDocs.forEach(d => {
    (byStudent[d.studentId] = byStudent[d.studentId] || []).push(d);
  });

  const schoolAttendanceRate = attendanceRateFor(attendanceDocs);

  // Only students who appear in BOTH datasets can be correlated.
  // `passed` travels with each point so the banded table can report a pass rate
  // against each student's own grade pass mark, not one school-wide threshold.
  const correlationPoints = evaluated
    .map(e => {
      const docs = byStudent[e.studentId] || [];
      return { x: attendanceRateFor(docs), y: e.average, passed: e.passed };
    })
    .filter(p => p.x != null && p.y != null);
  const coefficient = correlation(correlationPoints);

  const bands = ATTENDANCE_BANDS.map((b) => {
    const inBand = correlationPoints.filter(p => bandFor(p.x) === b.key);
    return {
      key: b.key,
      label: b.label,
      studentCount: inBand.length,
      average: inBand.length ? round2(mean(inBand.map(p => p.y))) : null,
      passRate: pct(inBand.filter(p => p.passed).length, inBand.length)
    };
  });

  const attendanceGrades = grades.map((grade) => {
    const inGrade = evaluated.filter(e => e.grade === grade);
    const rates = inGrade.map(e => attendanceRateFor(byStudent[e.studentId] || [])).filter(v => v != null);
    return {
      grade,
      attendanceRate: rates.length ? round1(mean(rates)) : null,
      average: inGrade.length ? round2(mean(inGrade.map(e => e.average))) : null,
      studentCount: inGrade.length
    };
  }).filter(g => g.attendanceRate != null);

  // ---------- teacher effectiveness ----------
  const assignments = await TeacherAssignment.find({ schoolId });
  const admins = await Admin.find({ schoolId, role: { $in: ['teacher', 'registrar', 'academics', 'admin', 'director', 'homeroom_teacher', 'subject_teacher'] } });
  const adminById = {};
  admins.forEach(a => { adminById[String(a._id)] = a; });

  // studentId -> the evaluated record, for looking up pass marks per student.
  const evalById = {};
  evaluated.forEach(e => { evalById[e.studentId] = e; });

  const teacherBuckets = {};
  assignments.forEach((a) => {
    const aid = String(a.adminId);
    const teacher = adminById[aid];
    if (!teacher) return;
    const bucket = teacherBuckets[aid] = teacherBuckets[aid] || {
      adminId: aid,
      fullName: teacher.fullName || `${teacher.firstName || ''} ${teacher.lastName || ''}`.trim(),
      role: teacher.role,
      email: teacher.email || '',
      subjects: new Map(),
      homeroomStudentIds: new Set(),
      assignmentCount: 0
    };
    bucket.assignmentCount++;
    if (a.assignmentType === 'homeroom') {
      evaluations.filter(e => e.grade === a.gradeLevel && (!a.section || e.section === a.section))
        .forEach(e => bucket.homeroomStudentIds.add(e.studentId));
    } else if (a.subjectId) {
      bucket.subjects.set(String(a.subjectId), {
        subjectId: String(a.subjectId),
        name: subjectById[String(a.subjectId)] ? subjectById[String(a.subjectId)].name : 'Unknown subject',
        scores: []
      });
    }
  });

  const teacherEffectiveness = Object.values(teacherBuckets).map((b) => {
    const subjectRows = [...b.subjects.values()].map((sub) => {
      marks.forEach((m) => {
        if (String(m.subjectId) !== sub.subjectId || m.score == null) return;
        sub.scores.push(m.score);
      });
      const avg = mean(sub.scores);
      return {
        subjectId: sub.subjectId,
        name: sub.name,
        average: avg == null ? null : round2(avg),
        markCount: sub.scores.length
      };
    }).filter(r => r.markCount > 0);

    const homeroomEvaluations = [...b.homeroomStudentIds].map(id => evalById[id]).filter(Boolean);
    const homeroomAverage = mean(homeroomEvaluations.map(e => e.average));
    const homeroomPassRate = pct(homeroomEvaluations.filter(e => e.passed).length, homeroomEvaluations.length);

    const allScores = subjectRows.map(r => r.average).filter(v => v != null);
    const avg = mean(allScores.length ? allScores : homeroomEvaluations.map(e => e.average));

    return {
      adminId: b.adminId,
      fullName: b.fullName,
      role: b.role,
      email: b.email,
      assignmentCount: b.assignmentCount,
      subjectCount: subjectRows.length,
      studentCount: new Set([...b.subjects.keys()].flatMap(sid =>
        marks.filter(m => String(m.subjectId) === sid).map(m => m.studentId))).size,
      homeroomStudentCount: homeroomEvaluations.length,
      average: avg == null ? null : round2(avg),
      homeroomAverage: homeroomAverage == null ? null : round2(homeroomAverage),
      homeroomPassRate,
      subjects: subjectRows
    };
  }).sort((a, b) => (b.average ?? -1) - (a.average ?? -1));

  // ---------- risk ----------
  const riskLevels = ['Safe', 'Watch', 'High Risk', 'Critical'];
  const riskDistribution = riskLevels.map(level => {
    const inLevel = evaluations.filter(e => e.riskLevel === level);
    return {
      level,
      count: inLevel.length,
      failedCount: inLevel.filter(e => e.evaluated && !e.passed).length,
      average: inLevel.filter(e => e.evaluated).length
        ? round2(mean(inLevel.filter(e => e.evaluated).map(e => e.average)))
        : null
    };
  });

  const schoolAverage = evaluated.length ? round2(mean(evaluated.map(e => e.average))) : null;

  return {
    year,
    generatedAt: new Date().toISOString(),
    totals: {
      students: students.length,
      activeStudents: active.length,
      evaluatedStudents: evaluated.length,
      teachers: teacherBuckets.length ? Object.keys(teacherBuckets).length : 0,
      subjects: subjects.length,
      assignmentCount: assignCount,
      examsRun: 0
    },
    performance: {
      schoolAverage,
      passMarkNote: 'Pass marks are set per grade.',
      passed: passedSummary,
      failed: failedSummary,
      passRate: pct(passedOnes.length, evaluated.length),
      failRate: pct(failedOnes.length, evaluated.length)
    },
    gender: genderBreakdown,
    grades: gradeBreakdown,
    subjects: subjectHealth,
    topPerformers,
    trends: {
      risers: movers(risers),
      decliners: movers(decliners),
      // Whole-school semester movement, the headline improvement number.
      sem1Average: evaluated.length ? round2(mean(evaluated.map(e => e.sem1Average).filter(v => v != null))) : null,
      sem2Average: evaluated.length ? round2(mean(evaluated.map(e => e.sem2Average).filter(v => v != null))) : null,
      gradesMoving: gradeBreakdown.filter(g => g.trend != null)
        .sort((a, b) => a.trend - b.trend)
    },
    attendance: {
      windowDays: ATTENDANCE_WINDOW_DAYS,
      schoolRate: schoolAttendanceRate,
      recordCount: attendanceDocs.length,
      studentsTracked: Object.keys(byStudent).length,
      correlation: {
        coefficient,
        strength: strengthOf({ coefficient }),
        studentCount: correlationPoints.length
      },
      bands,
      grades: attendanceGrades
    },
    teachers: teacherEffectiveness,
    risk: riskDistribution,
    // Kept for the existing report table, which renders the director-only list.
    failedStudents: failedOnes
      .sort((a, b) => a.average - b.average)
      .map(e => ({
        studentId: e.studentId,
        fullName: e.fullName,
        grade: e.grade,
        section: e.section,
        stream: e.stream,
        sex: e.sex,
        profileImage: e.profileImage,
        average: e.average,
        passMark: e.passMark,
        riskLevel: e.riskLevel,
        failedSubjectNames: e.failedSubjectNames
      }))
  };
}

// A compact, plain-text profile of one student for the AI. Built server-side so
// BnexusAI can answer "what are my marks / what should I study" from real data
// instead of guessing. Kept small so it fits in the model's context cheaply.
async function studentProfileText(schoolId, studentId) {
  const student = await Student.findOne({ schoolId, studentId })
    .select('firstName lastName grade section')
    .lean();
  if (!student) return null;

  const name = `${student.firstName} ${student.lastName}`;

  const [marks, totalDays, absentDays, passRules, quizzes] = await Promise.all([
    Mark.find({ schoolId, studentId }).populate('subjectId', 'name isEes').lean(),
    Attendance.countDocuments({
      schoolId, studentId,
      date: { $gte: new Date(Date.now() - ATTENDANCE_WINDOW_DAYS * 86400000).toISOString().slice(0, 10) }
    }),
    Attendance.countDocuments({
      schoolId, studentId,
      date: { $gte: new Date(Date.now() - ATTENDANCE_WINDOW_DAYS * 86400000).toISOString().slice(0, 10) },
      status: 'absent'
    }),
    PassRule.find({ schoolId }).lean(),
    PracticeQuiz.find({ schoolId, studentId, status: 'completed', percentage: { $ne: null } })
      .sort({ createdAt: -1 })
      .select('subject topic percentage')
      .limit(3)
      .lean()
  ]);

  const header = `Student: ${name} (ID ${studentId}), Grade ${student.grade}-${student.section}\n`;

  // Collapse the two semester marks of each subject using the same rule the
  // analytics engine uses (mean when both exist).
  const bySubject = {};
  marks.forEach(m => {
    // subjectId is populated here, so String(m.subjectId) would be
    // "[object Object]" and collapse every subject into one bucket. Use the
    // populated document's _id.
    const sid = String((m.subjectId && m.subjectId._id) || m.subjectId);
    const key = (m.subjectId && m.subjectId.name) || 'Unknown';
    const b = bySubject[sid] = bySubject[sid] || { name: key, sem1: null, sem2: null };
    if (m.semester === 1 && m.score != null) b.sem1 = m.score;
    if (m.semester === 2 && m.score != null) b.sem2 = m.score;
  });
  const rows = Object.values(bySubject).map(b => ({
    name: b.name,
    evaluated: b.sem1 != null && b.sem2 != null ? (b.sem1 + b.sem2) / 2 : (b.sem1 != null ? b.sem1 : b.sem2)
  })).filter(r => r.evaluated != null);

  let lines = header;
  if (rows.length) {
    lines += 'Subject averages: ' + rows.map(r => `${r.name} ${Math.round(r.evaluated * 10) / 10}%`).join(', ') + '\n';
    const avg = mean(rows.map(r => r.evaluated));
    const overall = round2(avg);
    lines += `Overall average: ${overall}%\n`;

    const best = rows.reduce((a, b) => (b.evaluated > a.evaluated ? b : a));
    const worst = rows.reduce((a, b) => (b.evaluated < a.evaluated ? b : a));
    lines += `Best subject: ${best.name}; weakest subject: ${worst.name}\n`;

    const passMark = passRules.find(r => r.grade === student.grade)?.passMark
      ?? defaultPassMark(student.grade);
    lines += `Pass mark (school rule): ${passMark}\n`;
    lines += `Standing: ${avg >= passMark ? 'Passing' : 'Below pass mark'}\n`;
  } else {
    lines += 'No official marks recorded yet.\n';
  }

  if (totalDays > 0) {
    lines += `Attendance (last ${ATTENDANCE_WINDOW_DAYS} days): ${Math.round(((totalDays - absentDays) / totalDays) * 100)}%\n`;
  }

  if (quizzes.length) {
    lines += 'Recent practice quizzes: ' + quizzes.map(q => `${q.subject} (${q.topic}) ${q.percentage}%`).join(', ') + '\n';
  }

  return lines;
}

module.exports = {
  buildSchoolAnalytics,
  studentProfileText,
  correlation,
  attendanceRateFor,
  bandFor,
  ATTENDANCE_BANDS,
  ATTENDANCE_WINDOW_DAYS,
  evaluateSubject,
  normalizeSex,
  passMarkMap,
  round1,
  round2,
  pct,
  mean
};