// School Analytics: the metric bundle behind the Analytics Report, plus the
// rules engine that turns those metrics into recommendations.
//
// Two levels are covered:
//   - pure functions (correlation, evaluateSubject, rules) with no database
//   - the HTTP surface, to prove the endpoints are role-gated and that the
//     numbers reaching the client are internally consistent

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { startServer, closeServer, request, login } = require('./helpers');

const {
  buildSchoolAnalytics, correlation, evaluateSubject, attendanceRateFor,
  normalizeSex, bandFor
} = require('../src/services/schoolAnalytics');
const { rules, buildInsights, THRESHOLDS } = require('../src/services/analyticsInsights');

let ctx;
const YEAR = String(new Date().getFullYear());

before(async () => {
  ctx = await startServer();
});

after(async () => {
  await closeServer();
});

// ---------- pure helpers ----------

test('evaluateSubject uses the mean when both semesters exist and the single value otherwise', () => {
  assert.equal(evaluateSubject(60, 80), 70);
  assert.equal(evaluateSubject(70, null), 70);
  assert.equal(evaluateSubject(null, 90), 90);
  assert.equal(evaluateSubject(null, null), null);
});

test('correlation is null on too few points or a constant series, and 1 when perfectly linear', () => {
  assert.equal(correlation([{ x: 1, y: 1 }]), null, 'one point is not a trend');
  assert.equal(correlation([
    { x: 50, y: 55 }, { x: 50, y: 65 }, { x: 50, y: 75 }
  ]), null, 'a constant x axis has no direction to measure');
  assert.equal(correlation([
    { x: 10, y: 50 }, { x: 20, y: 60 }, { x: 30, y: 70 }, { x: 40, y: 80 }
  ]), 1);
  assert.equal(correlation([
    { x: 10, y: 80 }, { x: 20, y: 60 }, { x: 30, y: 40 }, { x: 40, y: 20 }
  ]), -1);
});

test('attendance rate counts only "absent" against a student', () => {
  assert.equal(attendanceRateFor([
    { status: 'present' }, { status: 'absent' }, { status: 'late' }
  ]), 66.7, 'late is present, so 2 of 3 attended');
  assert.equal(attendanceRateFor([{ status: 'approved_absence' }]), 100,
    'an approved absence is not an unexcused absence');
  assert.equal(attendanceRateFor([]), null);
});

test('normalizeSex falls back to male, matching the schema default', () => {
  assert.equal(normalizeSex('F'), 'F');
  assert.equal(normalizeSex('female'), 'F');
  assert.equal(normalizeSex('M'), 'M');
  assert.equal(normalizeSex(undefined), 'M');
  assert.equal(normalizeSex(''), 'M');
});

test('bandFor buckets attendance into the documented ranges', () => {
  assert.equal(bandFor(10), '0-49');
  assert.equal(bandFor(49.9), '0-49');
  assert.equal(bandFor(50), '50-69');
  assert.equal(bandFor(85), '85-94');
  assert.equal(bandFor(100), '95-100');
  assert.equal(bandFor(null), null);
});

test('rules flags a weak grade and names the weakest subject', () => {
  const findings = rules({
    year: YEAR,
    totals: { evaluatedStudents: 20 },
    performance: { passRate: 45, schoolAverage: 48, passed: { count: 9, male: 5, female: 4 }, failed: { count: 11, male: 6, female: 5 } },
    grades: [{
      grade: 11, passRate: 45, passMark: 80, evaluatedStudents: 20,
      passedStudents: 9, failedStudents: 11, failedMale: 6, failedFemale: 5,
      malePassRate: 45, femalePassRate: 45, trend: 0,
      weakestSubjects: [{ name: 'Physics', average: 40 }]
    }],
    subjects: [{
      subjectId: 's1', name: 'Physics', average: 40, passRate: 25, failedCount: 15,
      gradedCount: 20, grades: [11], trend: -2
    }],
    attendance: { schoolRate: 90, windowDays: 90, recordCount: 100, correlation: { coefficient: 0.5, studentCount: 20 } },
    risk: [], trends: {}, teachers: []
  });

  const atRisk = findings.filter(f => f.category === 'at-risk-grades');
  assert.equal(atRisk.length, 1, 'one grade below the pass-rate threshold');
  assert.match(atRisk[0].title, /Grade 11 pass rate is 45%/);
  assert.match(atRisk[0].recommendation, /Physics/, 'recommendation names the weakest subject');

  const weak = findings.filter(f => f.category === 'subject-weakness');
  assert.equal(weak.length, 1);
  assert.equal(weak[0].severity, 'critical', 'a subject under 50% pass rate is critical');

  // Most severe first.
  const order = { critical: 0, warning: 1, info: 2 };
  for (let i = 1; i < findings.length; i++) {
    assert.ok(order[findings[i - 1].severity] <= order[findings[i].severity],
      'findings are ordered most-severe first');
  }
});

test('rules stays silent when the numbers are healthy', () => {
  const findings = rules({
    year: YEAR,
    totals: { evaluatedStudents: 30 },
    performance: { passRate: 95, schoolAverage: 82, passed: { count: 28, male: 14, female: 14 }, failed: { count: 2, male: 1, female: 1 } },
    grades: [{
      grade: 9, passRate: 95, passMark: 50, evaluatedStudents: 30,
      passedStudents: 28, failedStudents: 2, failedMale: 1, failedFemale: 1,
      malePassRate: 93, femalePassRate: 97, trend: 1,
      weakestSubjects: [{ name: 'English', average: 72 }]
    }],
    subjects: [{ subjectId: 's1', name: 'English', average: 72, passRate: 93, failedCount: 2, gradedCount: 30, grades: [9], trend: 1 }],
    attendance: { schoolRate: 95, windowDays: 90, recordCount: 300, correlation: { coefficient: 0.55, studentCount: 30 } },
    risk: [{ level: 'Safe', count: 26, failedCount: 1, average: 84 }],
    trends: { sem1Average: 78, sem2Average: 82 },
    teachers: [{ adminId: 'a', fullName: 'T', average: 80, subjectCount: 2 }]
  });

  assert.equal(findings.filter(f => f.category === 'at-risk-grades').length, 0);
  assert.equal(findings.filter(f => f.category === 'subject-weakness').length, 0);
  assert.equal(findings.filter(f => f.category === 'gender-gap').length, 0,
    'a 4-point gender gap is not worth flagging');
  assert.ok(findings.length > 0, 'the summary is always produced');
});

test('buildInsights returns rule findings with no AI when the model is unreachable', async () => {
  const bundle = {
    year: YEAR,
    totals: { evaluatedStudents: 5, activeStudents: 5 },
    performance: { passRate: 40, schoolAverage: 45, passed: { count: 2, male: 1, female: 1 }, failed: { count: 3, male: 2, female: 1 } },
    grades: [{
      grade: 7, passRate: 40, passMark: 50, evaluatedStudents: 5,
      passedStudents: 2, failedStudents: 3, failedMale: 2, failedFemale: 1,
      malePassRate: 33, femalePassRate: 50, trend: -1,
      weakestSubjects: [{ name: 'Math', average: 38 }]
    }],
    subjects: [{ subjectId: 's', name: 'Math', average: 38, passRate: 20, failedCount: 4, gradedCount: 5, grades: [7], trend: null }],
    attendance: { schoolRate: 70, windowDays: 90, recordCount: 20, studentsTracked: 5, correlation: { coefficient: 0.1, strength: 'weak', studentCount: 5 } },
    risk: [], trends: { sem1Average: 50, sem2Average: 49 }, teachers: []
  };

  // ai:false skips the model entirely — the deterministic path the report
  // falls back to whenever Ollama is down.
  const insights = await buildInsights(bundle, { ai: false });
  assert.equal(insights.aiUsed, false);
  assert.equal(insights.narrative, null);
  assert.ok(insights.total > 0, 'rules still produce findings without the model');
  assert.ok(insights.categories.length > 0);
  assert.equal(insights.thresholds.weakPassRate, THRESHOLDS.weakPassRate);
});

// ---------- fixture data ----------

// A cohort with a deliberate shape so the numbers are checkable by hand:
//   G7  pass 50 (2/4): Sem1 mean 60 -> Sem2 mean 40, so it declines.
//   G9  pass 100 (3/3): flat-to-rising.
//   attendance is high for the G9 students and poor for G7, so the
//   correlation has something real to find.
async function seedCohort() {
  const { Student, Subject, Mark, PassRule, Attendance, TeacherAssignment } = require('../src/models');
  const schoolId = new mongoose.Types.ObjectId(ctx.seeded.schoolId);
  const today = new Date();
  const day = (offset) => new Date(today.getTime() - offset * 86400000).toISOString().slice(0, 10);

  const math = await Subject.create({ schoolId, name: 'Mathematics', gradeLevel: 7 });
  const eng = await Subject.create({ schoolId, name: 'English', gradeLevel: 9 });
  await PassRule.create({ schoolId, grade: 7, passMark: 50 });
  await PassRule.create({ schoolId, grade: 9, passMark: 80 });

  // Attendance rates are multiples of 10 so they map exactly onto ten recorded
  // days and the resulting bands are predictable.
  const plan = [
    // id, grade, sex, sem1, sem2  (grade 7 pass 50, grade 9 pass 80)
    { studentId: 'AN1001', grade: 7, sex: 'M', sem1: 70, sem2: 60, attendance: 90 },
    { studentId: 'AN1002', grade: 7, sex: 'F', sem1: 60, sem2: 50, attendance: 80 },
    { studentId: 'AN1003', grade: 7, sex: 'M', sem1: 40, sem2: 30, attendance: 40 },
    { studentId: 'AN1004', grade: 7, sex: 'F', sem1: 35, sem2: 25, attendance: 30 },
    { studentId: 'AN1005', grade: 9, sex: 'F', sem1: 85, sem2: 88, attendance: 100 },
    { studentId: 'AN1006', grade: 9, sex: 'M', sem1: 82, sem2: 86, attendance: 90 },
    { studentId: 'AN1007', grade: 9, sex: 'F', sem1: 80, sem2: 84, attendance: 90 }
  ];

  for (const p of plan) {
    await Student.create({
      schoolId, studentId: p.studentId, firstName: p.studentId, lastName: 'Test',
      grade: p.grade, section: 'A', sex: p.sex, academicYear: YEAR,
      mustChangePassword: false, status: 'active'
    });
    const subject = p.grade === 7 ? math : eng;
    await Mark.create({ schoolId, studentId: p.studentId, subjectId: subject._id, semester: 1, score: p.sem1, academicYear: YEAR });
    await Mark.create({ schoolId, studentId: p.studentId, subjectId: subject._id, semester: 2, score: p.sem2, academicYear: YEAR });
    // Ten days, with the leading `p.attendance` percent marked absent, so each
    // student lands on the exact rate the plan table claims.
    for (let d = 0; d < 10; d++) {
      await Attendance.create({
        schoolId, studentId: p.studentId, date: day(d),
        status: d < Math.round(p.attendance / 10) ? 'present' : 'absent'
      });
    }
  }

  const teacher = await require('../src/models').Admin.findById(ctx.seeded.teacherId);
  await TeacherAssignment.create({
    schoolId, adminId: teacher._id, assignmentType: 'subject', subjectId: math._id, gradeLevel: 7
  });
  return { mathId: math._id, engId: eng._id };
}

// Reset the cohort between tests so each assertion sees a known state rather
  // than the union of what ran before it. The base fixture student is removed
  // too: it carries no marks and would sit in the grade-11 totals, making every
  // school-wide count in these tests ambiguous.
  async function clearCohort() {
  const { Student, Subject, Mark, PassRule, Attendance, TeacherAssignment } = require('../src/models');
  const schoolId = new mongoose.Types.ObjectId(ctx.seeded.schoolId);
  const ours = await Student.find({ schoolId, studentId: { $in: [/^AN10/, ctx.seeded.studentId] } }).select('studentId');
  const ids = ours.map(s => s.studentId);
  await Promise.all([
    Mark.deleteMany({ schoolId, studentId: { $in: ids } }),
    Attendance.deleteMany({ schoolId, studentId: { $in: ids } }),
    Student.deleteMany({ schoolId, studentId: { $in: ids } }),
    Subject.deleteMany({ schoolId, name: { $in: ['Mathematics', 'English'] } }),
    PassRule.deleteMany({ schoolId, grade: { $in: [7, 9] } }),
    TeacherAssignment.deleteMany({ schoolId, assignmentType: 'subject', gradeLevel: 7 })
  ]);
}

let cohort;

beforeEach(async () => {
  await clearCohort();
  cohort = await seedCohort();
});

// ---------- the bundle ----------

test('buildSchoolAnalytics counts pass/fail and splits both by sex', async () => {
  const b = await buildSchoolAnalytics(ctx.seeded.schoolId, { year: YEAR });

  // Grade 7: 70/60 and 60/50 pass (>=50); 40/30 and 35/25 fail.
  const g7 = b.grades.find(g => g.grade === 7);
  assert.equal(g7.totalStudents, 4);
  assert.equal(g7.male, 2);
  assert.equal(g7.female, 2);
  assert.equal(g7.passedStudents, 2);
  assert.equal(g7.failedStudents, 2);
  assert.equal(g7.passRate, 50);
  assert.equal(g7.passedMale, 1, 'AN1001 (M) passes');
  assert.equal(g7.passedFemale, 1, 'AN1002 (F) passes');
  assert.equal(g7.failedMale, 1);
  assert.equal(g7.failedFemale, 1);

  // Grade 9: all three are at or above 80 in both semesters.
  const g9 = b.grades.find(g => g.grade === 9);
  assert.equal(g9.totalStudents, 3);
  assert.equal(g9.passedStudents, 3);
  assert.equal(g9.failRate, 0);
  assert.equal(g9.passRate, 100);

  assert.equal(b.performance.passed.count, 5);
  assert.equal(b.performance.failed.count, 2);
  assert.equal(b.performance.passed.male, 2);
  assert.equal(b.performance.passed.female, 3);
  assert.equal(b.performance.passRate, 71.4, '5 of 7 evaluated');
  assert.equal(b.gender.male.total, 3);
  assert.equal(b.gender.female.total, 4);
});

test('buildSchoolAnalytics derives semester trends only when both semesters exist', async () => {
  const { Student, Mark, Subject } = require('../src/models');
  const schoolId = new mongoose.Types.ObjectId(ctx.seeded.schoolId);

  // A student with only a semester 1 mark has no trend to report; reporting 0
  // would read as "no change" when the truth is "not enough data".
  const lone = await Student.create({
    schoolId, studentId: 'AN1008', firstName: 'Half', lastName: 'Record',
    grade: 9, section: 'A', sex: 'M', academicYear: YEAR, mustChangePassword: false
  });
  const eng = await Subject.findOne({ schoolId, _id: cohort.engId });
  await Mark.create({
    schoolId, studentId: lone.studentId, subjectId: eng._id, semester: 1, score: 90, academicYear: YEAR
  });

  const b = await buildSchoolAnalytics(ctx.seeded.schoolId, { year: YEAR });
  const entry = b.trends.risers.concat(b.trends.decliners).find(t => t.studentId === 'AN1008');
  assert.equal(entry, undefined, 'a one-semester student is listed as neither a riser nor a decliner');
  // ...but they still count toward the averages and the pass rate.
  assert.equal(b.grades.find(g => g.grade === 9).totalStudents, 4);

  await Mark.deleteMany({ schoolId, studentId: 'AN1008' });
  await Student.deleteOne({ _id: lone._id });
});

test('buildSchoolAnalytics reports grade-level decline and improvement', async () => {
  const b = await buildSchoolAnalytics(ctx.seeded.schoolId, { year: YEAR });
  const g7 = b.grades.find(g => g.grade === 7);
  const g9 = b.grades.find(g => g.grade === 9);

  // Grade 7 semester means: (70+60+40+35)/4 = 51.25 -> (60+50+30+25)/4 = 41.25
  assert.equal(g7.sem1Average, 51.25);
  assert.equal(g7.sem2Average, 41.25);
  assert.equal(g7.trend, -10);
  // Grade 9 semester means: (85+82+80)/3 = 82.33 -> (88+86+84)/3 = 86
  assert.equal(g9.sem1Average, 82.33);
  assert.equal(g9.sem2Average, 86);
  assert.equal(g9.trend, 3.67, 'grade 9 rises by ~3.7 points');
  assert.ok(g7.trend < 0 && g9.trend > 0);

  assert.ok(b.trends.decliners.length > 0, 'declining students are listed');
  assert.ok(b.trends.risers.length > 0, 'improving students are listed');
  // AN1003 and AN1004 both drop 10 points; nothing drops further.
  assert.equal(b.trends.decliners[0].trend, -10, 'worst decline first');
  // AN1006 and AN1007 each rise 4 points; AN1005 rises 3.
  assert.equal(b.trends.risers[0].trend, 4, 'biggest rise first');
});

test('buildSchoolAnalytics ranks top performers by average', async () => {
  const b = await buildSchoolAnalytics(ctx.seeded.schoolId, { year: YEAR });
  assert.ok(b.topPerformers.length > 0);
  const averages = b.topPerformers.map(t => t.average);
  for (let i = 1; i < averages.length; i++) {
    assert.ok(averages[i - 1] >= averages[i], 'top performers are sorted descending');
  }
  assert.equal(b.topPerformers[0].studentId, 'AN1005', 'AN1005 averages 86.5, the highest');
  assert.ok(b.topPerformers[0].strongestSubject, 'each entry names a strongest subject');
});

test('buildSchoolAnalytics finds the attendance/performance correlation', async () => {
  const b = await buildSchoolAnalytics(ctx.seeded.schoolId, { year: YEAR });
  const corr = b.attendance.correlation;
  assert.ok(corr.coefficient > 0.5, `expected a strong positive r, got ${corr.coefficient}`);
  assert.equal(corr.strength, 'strong');
  assert.equal(corr.studentCount, 7, 'every cohort student has both attendance and marks');

  // Ten recorded days per student resolve to rates of 90%, 80%, 40%, 30%, 100%,
  // 90% and 90%.
  const worst = b.attendance.bands.find(x => x.key === '0-49');
  assert.equal(worst.studentCount, 2, 'the two poorest attenders');
  assert.equal(worst.passRate, 0, 'nobody in the bottom attendance band passes');

  const best = b.attendance.bands.find(x => x.key === '85-94');
  assert.equal(best.studentCount, 3, 'three students sit in the 85-94 band');
  assert.equal(best.passRate, 100);

  const top = b.attendance.bands.find(x => x.key === '95-100');
  assert.equal(top.studentCount, 1);
  assert.equal(top.average > worst.average, true,
    'the top band outperforms the bottom band');
});

test('buildSchoolAnalytics scores teacher effectiveness from assigned subjects', async () => {
  const b = await buildSchoolAnalytics(ctx.seeded.schoolId, { year: YEAR });
  assert.equal(b.teachers.length, 1, 'one teacher holds a subject assignment');
  const t = b.teachers[0];
  assert.equal(t.fullName, 'Test Teacher');
  assert.equal(t.subjectCount, 1);
  assert.equal(t.studentCount, 4, 'teaches the four grade 7 students');
  // Grade 7 semester means of that one subject: 51.25 -> 41.25, so 46.25.
  assert.equal(t.average, 46.25);
  assert.ok(t.subjects[0].name === 'Mathematics');
});

test('buildSchoolAnalytics reports subject health against each grade pass mark', async () => {
  const b = await buildSchoolAnalytics(ctx.seeded.schoolId, { year: YEAR });
  const math = b.subjects.find(s => s.name === 'Mathematics');
  // Grade 7 pass mark is 50, so 70/60 and 60/50 pass and 40/30, 35/25 fail.
  assert.equal(math.gradedCount, 4);
  assert.equal(math.passedCount, 2);
  assert.equal(math.failedCount, 2);
  assert.equal(math.passRate, 50);
  assert.equal(math.grades.length, 1);
  assert.equal(math.average, 46.25);
  assert.equal(math.trend, -10);

  // Weakest subject first.
  assert.ok(b.subjects[0].average <= b.subjects[b.subjects.length - 1].average);
});

test('a student with no marks is excluded from pass/fail but kept in enrolment', async () => {
  const { Student } = require('../src/models');
  const schoolId = new mongoose.Types.ObjectId(ctx.seeded.schoolId);
  await Student.create({
    schoolId, studentId: 'AN1009', firstName: 'No', lastName: 'Marks',
    grade: 9, section: 'A', sex: 'M', academicYear: YEAR, mustChangePassword: false
  });

  const b = await buildSchoolAnalytics(ctx.seeded.schoolId, { year: YEAR });
  const g9 = b.grades.find(g => g.grade === 9);
  assert.equal(g9.totalStudents, 4, 'counted as enrolled');
  assert.equal(g9.evaluatedStudents, 3, 'but not as evaluated');
  assert.equal(g9.passRate, 100, 'the pass rate is over evaluated students only');
  assert.equal(b.performance.passRate, 71.4, 'school pass rate unchanged by the unenrolled');

  await Student.deleteOne({ schoolId, studentId: 'AN1009' });
});

test('suspended students are left out of the analytics', async () => {
  const { Student } = require('../src/models');
  const schoolId = new mongoose.Types.ObjectId(ctx.seeded.schoolId);
  await Student.updateOne({ schoolId, studentId: 'AN1007' }, { isSuspended: true });

  const b = await buildSchoolAnalytics(ctx.seeded.schoolId, { year: YEAR });
  const g9 = b.grades.find(g => g.grade === 9);
  assert.equal(g9.totalStudents, 2, 'the suspended student is not in the cohort');
  assert.equal(b.totals.activeStudents, 6);
  assert.equal(b.totals.students, 7, 'but they are still on the school roll');

  await Student.updateOne({ schoolId, studentId: 'AN1007' }, { isSuspended: false });
});

// ---------- HTTP surface ----------

test('GET /analytics/school returns the bundle to a teacher', async () => {
  const { cookie } = await login('teacher', { schoolId: ctx.seeded.schoolId });
  const res = await request('GET', `/api/analytics/school?year=${YEAR}`, { cookie });

  assert.equal(res.status, 200, 'teachers are allowed to read school analytics');
  assert.equal(res.data.performance.passed.count, 5);
  assert.equal(res.data.performance.failed.count, 2);
  assert.equal(res.data.gender.female.total, 4);
  assert.equal(res.data.grades.length, 2);
  assert.equal(res.data.grades.find(g => g.grade === 7).failedMale, 1);
  assert.equal(res.data.attendance.correlation.strength, 'strong');
  assert.equal(res.data.topPerformers[0].studentId, 'AN1005');
  assert.equal(res.data.teachers[0].fullName, 'Test Teacher');
  // The keys the pre-existing overview cards read.
  assert.equal(res.data.totalStudents, 7);
  assert.equal(res.data.evaluatedCount, 7);
  assert.equal(res.data.passRate, 71.4);
});

test('GET /analytics/insights returns categorised recommendations', async () => {
  const { cookie } = await login('admin', { schoolId: ctx.seeded.schoolId });
  // ai=false keeps the test off the network; the rule path is what is asserted.
  const res = await request('GET', `/api/analytics/insights?year=${YEAR}&ai=false`, { cookie });

  assert.equal(res.status, 200);
  assert.ok(res.data.total > 0, 'recommendations are produced');
  assert.ok(Array.isArray(res.data.categories));
  const cats = res.data.categories.map(c => c.category);
  assert.ok(cats.includes('at-risk-grades'), 'grade 7 is at 50% pass rate');
  assert.ok(res.data.categories.every(c => c.findings.length > 0),
    'no category is emitted with an empty finding list');
  for (const c of res.data.categories) {
    for (const f of c.findings) {
      assert.ok(f.title && f.detail, 'every finding explains itself');
      assert.ok(['critical', 'warning', 'info'].includes(f.severity));
    }
  }
});

test('GET /analytics/grades reports gender counts per grade', async () => {
  const { cookie } = await login('admin', { schoolId: ctx.seeded.schoolId });
  const res = await request('GET', `/api/analytics/grades?year=${YEAR}`, { cookie });

  assert.equal(res.status, 200);
  const g7 = res.data.grades.find(g => g.grade === 7);
  assert.equal(g7.male, 2);
  assert.equal(g7.female, 2);
  assert.equal(g7.passedMale, 1);
  assert.equal(g7.passedFemale, 1);
  assert.equal(g7.failedMale, 1);
  assert.equal(g7.failedFemale, 1);
  assert.equal(g7.malePassRate, 50);
  assert.equal(g7.femalePassRate, 50);
});

test('the registrar is refused school analytics', async () => {
  const { cookie } = await login('registrar', { schoolId: ctx.seeded.schoolId });
  const school = await request('GET', `/api/analytics/school?year=${YEAR}`, { cookie });
  assert.equal(school.status, 403, 'the registrar has no academic duty');

  const insights = await request('GET', `/api/analytics/insights?year=${YEAR}&ai=false`, { cookie });
  assert.equal(insights.status, 403);
});

test('school analytics requires a login', async () => {
  const res = await request('GET', `/api/analytics/school?year=${YEAR}`);
  assert.equal(res.status, 401);
});

test('analytics never leak another school', async () => {
  const { School, Admin, Student, Subject, Mark } = require('../src/models');
  const bcrypt = require('bcryptjs');
  const otherSchool = await School.create({ name: 'Other School' });
  await Admin.create({
    schoolId: otherSchool._id, username: 'otherdir', fullName: 'Other Director',
    passwordHash: await bcrypt.hash('other123', 10), role: 'admin'
  });
  // A perfect score in the other school must not appear in ours.
  const subj = await Subject.create({ schoolId: otherSchool._id, name: 'Private', gradeLevel: 7 });
  await Student.create({
    schoolId: otherSchool._id, studentId: 'OTH001', firstName: 'Other', lastName: 'Student',
    grade: 7, section: 'A', sex: 'F', mustChangePassword: false
  });
  await Mark.create({ schoolId: otherSchool._id, studentId: 'OTH001', subjectId: subj._id, semester: 1, score: 100, academicYear: YEAR });

  const { cookie } = await login('admin', { schoolId: ctx.seeded.schoolId });
  const res = await request('GET', `/api/analytics/school?year=${YEAR}`, { cookie });

  assert.equal(res.status, 200);
  const blob = JSON.stringify(res.data);
  assert.ok(!blob.includes('OTH001'), 'no student from another school appears');
  assert.ok(!blob.includes('Private'), 'no subject from another school appears');
  assert.equal(res.data.grades.length, 2, 'only our two grades');

  await School.deleteOne({ _id: otherSchool._id });
});