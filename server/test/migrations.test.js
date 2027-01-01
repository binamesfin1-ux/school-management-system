const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { startServer, closeServer } = require('./helpers');

const { runMigrations, rollbackLast, status, COLLECTION } = require('../src/migrations');

let ctx;
let subject;

before(async () => {
  ctx = await startServer();
  const { Subject } = require('../src/models');
  subject = await Subject.create({ schoolId: ctx.seeded.schoolId, name: 'Migration Fixture Subject', gradeLevel: 11 });
});

after(async () => {
  if (subject) await subject.deleteOne({ _id: subject._id });
  await closeServer();
});

const quiet = { log() {}, error() {} };

async function forgetMigration(id) {
  await mongoose.connection.collection(COLLECTION).deleteOne({ id });
}

// The mark provenance backfill is the one data repair the project shipped with.
// It previously lived in index.js wrapped in a try/catch that hid a Mongoose 9
// error, so it had never actually run. These tests pin the behaviour it intended.
test('the mark provenance backfill folds score into manualScore exactly once', async () => {
  const { Mark } = require('../src/models');
  const legacy = await Mark.create({
    schoolId: ctx.seeded.schoolId,
    studentId: ctx.seeded.studentId,
    subjectId: subject._id,
    score: 77,
    semester: 1,
    academicYear: '2024/2025'
  });
  // A freshly created mark carries the schema default, which is exactly the state
  // the repair is meant to detect.
  assert.equal(legacy.scoreSource, 'none');

  await forgetMigration('001-mark-provenance');
  const first = await runMigrations({ mongoose, logger: quiet });
  assert.ok(first.applied.includes('001-mark-provenance'), 'migration should report itself applied');

  const fixed = await Mark.findById(legacy._id);
  assert.equal(fixed.manualScore, 77, 'score must be preserved as manualScore');
  assert.equal(fixed.scoreSource, 'manual');

  // Second pass must be a no-op, not a double application.
  const second = await runMigrations({ mongoose, logger: quiet });
  assert.ok(!second.applied.includes('001-mark-provenance'), 'an applied migration must not re-run');
  assert.ok(second.alreadyApplied.includes('001-mark-provenance'));

  const untouched = await Mark.findById(legacy._id);
  assert.equal(untouched.manualScore, 77, 're-running must not disturb the value');
  assert.equal(untouched.scoreSource, 'manual');

  await Mark.deleteOne({ _id: legacy._id });
});

test('the backfill leaves an exam-sourced mark alone', async () => {
  const { Mark } = require('../src/models');
  const examMark = await Mark.create({
    schoolId: ctx.seeded.schoolId,
    studentId: ctx.seeded.studentId,
    subjectId: subject._id,
    score: 64,
    manualScore: null,
    examScore: 64,
    scoreSource: 'exam',
    semester: 2,
    academicYear: '2024/2025'
  });

  await forgetMigration('001-mark-provenance');
  await runMigrations({ mongoose, logger: quiet });

  const after_ = await Mark.findById(examMark._id);
  assert.equal(after_.scoreSource, 'exam', 'an exam-sourced mark must keep its provenance');
  assert.equal(after_.manualScore, null);

  await Mark.deleteOne({ _id: examMark._id });
});

test('rollbackLast restores the pre-migration shape', async () => {
  const { Mark } = require('../src/models');
  const legacy = await Mark.create({
    schoolId: ctx.seeded.schoolId,
    studentId: ctx.seeded.studentId,
    subjectId: subject._id,
    score: 55,
    semester: 1,
    academicYear: '2024/2025'
  });

  await forgetMigration('001-mark-provenance');
  await runMigrations({ mongoose, logger: quiet });
  assert.equal((await Mark.findById(legacy._id)).scoreSource, 'manual');

  const rolledBack = await rollbackLast({ mongoose, logger: quiet });
  assert.equal(rolledBack, '001-mark-provenance');

  const restored = await Mark.findById(legacy._id);
  assert.equal(restored.score, 55, 'the original score must survive the round trip');
  assert.equal(restored.manualScore, null);
  assert.equal(restored.scoreSource, 'none');

  const recorded = await mongoose.connection.collection(COLLECTION).findOne({ id: '001-mark-provenance' });
  assert.equal(recorded, null, 'a rolled-back migration must no longer be recorded as applied');

  await Mark.deleteOne({ _id: legacy._id });
});

test('status reports every migration with its applied and reversible state', async () => {
  const rows = await status({ mongoose });
  assert.ok(rows.length >= 1);
  const mark = rows.find((r) => r.id === '001-mark-provenance');
  assert.ok(mark, '001 must be listed');
  assert.equal(typeof mark.reversible, 'boolean');
});

test('002 backfills the class catalogue from the raw grade/section scalars', async () => {
  const { Class, HomeroomAssignment, Student, Subject } = require('../src/models');
  const schoolId = ctx.seeded.schoolId;

  // Add a class that only a timetable-style source knows about, so the union of
  // sources is exercised rather than just the student source.
  await Subject.create({ schoolId, name: 'Grade 9 Only Subject', gradeLevel: 9 });
  await Student.create({
    schoolId, studentId: 'STU-BACKFILL-9C', firstName: 'Back', lastName: 'Fill',
    grade: 9, section: 'C', passwordHash: 'x', mustChangePassword: false
  });

  await forgetMigration('002-class-structure');
  await runMigrations({ mongoose, logger: quiet });

  const elevenA = await Class.findOne({ schoolId, gradeLevel: 11, section: 'A' });
  assert.ok(elevenA, 'a class must exist for the seeded grade 11 section A student');
  assert.equal(elevenA.name, '11A', 'the label must be derived when not supplied');

  const nineC = await Class.findOne({ schoolId, gradeLevel: 9, section: 'C' });
  assert.ok(nineC, 'a class must exist for a grade/section only a student supplies');

  // Grade 9 has a subject but no section anywhere, so it must still be created as
  // the section-less class rather than being skipped.
  const nineBare = await Class.findOne({ schoolId, gradeLevel: 9, section: '' });
  assert.ok(nineBare, 'a subject-only grade must still produce a class');

  // The seeded home-room teacher must now have a recorded assignment.
  const assignment = await HomeroomAssignment.findOne({ schoolId, classId: elevenA._id, endsOn: null });
  assert.ok(assignment, 'the existing home-room pairing must become an assignment record');
  assert.equal(String(assignment.adminId), ctx.seeded.teacherId);

  // And the class must mirror it for single-query lookups.
  const mirrored = await Class.findById(elevenA._id);
  assert.equal(String(mirrored.homeroomTeacherId), ctx.seeded.teacherId);

  // The student's own record must be untouched: this migration only adds rows.
  const student = await Student.findOne({ schoolId, studentId: 'STU-BACKFILL-9C' });
  assert.equal(student.grade, 9);
  assert.equal(student.section, 'C');
  assert.equal(student.classId, undefined, 'classId is not backfilled by this migration');
});

test('002 is idempotent: a second pass creates no duplicates', async () => {
  const { Class } = require('../src/models');
  const before = await Class.countDocuments({ schoolId: ctx.seeded.schoolId });

  await forgetMigration('002-class-structure');
  await runMigrations({ mongoose, logger: quiet });

  const after = await Class.countDocuments({ schoolId: ctx.seeded.schoolId });
  assert.equal(after, before, 're-running must not duplicate classes');
});

test('002 rollback removes only what it created', async () => {
  const { Class, Student } = require('../src/models');
  const schoolId = ctx.seeded.schoolId;

  await forgetMigration('002-class-structure');
  await runMigrations({ mongoose, logger: quiet });
  assert.ok(await Class.countDocuments({ schoolId }) > 0);

  const rolledBack = await rollbackLast({ mongoose, logger: quiet });
  assert.equal(rolledBack, '002-class-structure');

  assert.equal(await Class.countDocuments({}), 0, 'backfilled classes should be gone');

  // The critical guarantee: student records are exactly as they were.
  const student = await Student.findOne({ schoolId, studentId: 'STU-BACKFILL-9C' });
  assert.ok(student, 'rollback must not touch student records');
  assert.equal(student.grade, 9);
  assert.equal(student.section, 'C');

  // Put the catalogue back so any later test in this file sees a normal schema.
  await runMigrations({ mongoose, logger: quiet });
});

test('an invalid migration module is rejected rather than skipped', async () => {
  const { migrations } = require('../src/migrations');
  const saved = migrations.splice(0, migrations.length);
  // Push a malformed entry, confirm the runner refuses it, then restore.
  migrations.push({ name: 'missing id and up' });
  try {
    await assert.rejects(
      () => runMigrations({ mongoose, logger: quiet }),
      /Invalid migration module/
    );
  } finally {
    migrations.length = 0;
    migrations.push(...saved);
  }
});