const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, closeServer } = require('./helpers');
const {
  Parent, Subject, Mark, Attendance, AttendanceNotice, FamilyAttentionReport
} = require('../src/models');
const { generateForSchool } = require('../src/services/familyAttention');

let ctx;
let subject;

function dayString(daysAgo) {
  return new Date(Date.now() - daysAgo * 86400000).toISOString().slice(0, 10);
}

before(async () => {
  ctx = await startServer();
  const schoolId = ctx.seeded.schoolId;
  await Parent.create({
    schoolId,
    username: 'attention-parent',
    fullName: 'Attention Parent',
    passwordHash: 'not-used',
    studentIds: [ctx.seeded.studentId]
  });
  subject = await Subject.create({
    schoolId,
    name: 'Attention Mathematics',
    gradeLevel: 11,
    isEes: true
  });
  await Mark.create({
    schoolId,
    studentId: ctx.seeded.studentId,
    subjectId: subject._id,
    semester: 1,
    score: 20,
    manualScore: 20,
    scoreSource: 'manual'
  });
  await Attendance.insertMany([0, 1, 2].map((days) => ({
    schoolId,
    studentId: ctx.seeded.studentId,
    date: dayString(days),
    status: 'absent'
  })));
  await AttendanceNotice.create({
    schoolId,
    studentId: ctx.seeded.studentId,
    date: dayString(1),
    status: 'absent',
    acknowledged: false,
    resolvedAt: null
  });
});

after(async () => {
  await closeServer();
});

test('attention generation flags absence, low marks and an unanswered alert', async () => {
  const generated = await generateForSchool(ctx.seeded.schoolId, '2026', 1);
  const types = generated.map((report) => report.type).sort();
  assert.deepEqual(types, ['frequent_absence', 'low_marks', 'unacknowledged_absence']);
  assert.equal(generated.find((report) => report.type === 'low_marks').severity, 'critical');
  assert.equal(generated.find((report) => report.type === 'frequent_absence').severity, 'watch');
});

test('a second run refreshes in place and preserves an acknowledgement', async () => {
  const before = await FamilyAttentionReport.countDocuments({
    schoolId: ctx.seeded.schoolId,
    studentId: ctx.seeded.studentId,
    semester: 1,
    academicYear: '2026'
  });
  assert.equal(before, 3);

  const lowMarks = await FamilyAttentionReport.findOne({
    schoolId: ctx.seeded.schoolId,
    studentId: ctx.seeded.studentId,
    type: 'low_marks',
    semester: 1,
    academicYear: '2026'
  });
  lowMarks.status = 'acknowledged';
  await lowMarks.save();

  await generateForSchool(ctx.seeded.schoolId, '2026', 1);

  const after = await FamilyAttentionReport.countDocuments({
    schoolId: ctx.seeded.schoolId,
    studentId: ctx.seeded.studentId,
    semester: 1,
    academicYear: '2026'
  });
  assert.equal(after, 3);
  const refreshed = await FamilyAttentionReport.findById(lowMarks._id).lean();
  assert.equal(refreshed.status, 'acknowledged');
});

test('an issue that is fixed is resolved on the next run', async () => {
  await Attendance.deleteMany({ schoolId: ctx.seeded.schoolId, studentId: ctx.seeded.studentId });
  await generateForSchool(ctx.seeded.schoolId, '2026', 1);
  const absence = await FamilyAttentionReport.findOne({
    schoolId: ctx.seeded.schoolId,
    studentId: ctx.seeded.studentId,
    type: 'frequent_absence',
    semester: 1,
    academicYear: '2026'
  }).lean();
  assert.equal(absence.status, 'resolved');
  assert.ok(absence.resolvedAt);
});
