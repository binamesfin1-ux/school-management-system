const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { startServer, closeServer } = require('./helpers');

let ctx;

before(async () => {
  ctx = await startServer();
});

after(async () => {
  await closeServer();
});

const { Student, Subject, Mark, PassRule, ReportCard } = require('../src/models');
const { defaultPassMark, evaluate, evaluationAverage, generateForClass } = require('../src/services/reportCard');

test('default pass marks follow the grade bands', () => {
  assert.equal(defaultPassMark(1), 50);
  assert.equal(defaultPassMark(8), 50);
  assert.equal(defaultPassMark(9), 80);
  assert.equal(defaultPassMark(10), 80);
  assert.equal(defaultPassMark(11), 75);
  assert.equal(defaultPassMark(12), 75);
});

test('evaluate averages every subject that has any score, and only then the whole term', () => {
  const mk = (id) => ({ _id: new mongoose.Types.ObjectId(), name: id, stream: 'natural', isEes: false });
  const subjects = [mk('Math'), mk('Science')];
  const marks = [
    { subjectId: subjects[0]._id, semester: 1, score: 80 },
    { subjectId: subjects[0]._id, semester: 2, score: 90 },
    // Science has semester 1 only: the average falls back to that one semester.
    { subjectId: subjects[1]._id, semester: 1, score: 70 }
  ];

  const partial = evaluate(subjects, marks);
  assert.equal(partial.subjectRows[0].average, 85, 'term average is the mean of the two semesters');
  assert.equal(partial.subjectRows[1].average, 70, 'a one-semester subject uses that semester');
  assert.equal(partial.allRecorded, true, 'every subject has at least one score');
  assert.equal(partial.overallAvg, 77.5, 'a complete subject list averages across all of them');

  const withGap = evaluate(subjects, [
    { subjectId: subjects[0]._id, semester: 1, score: 80 },
    { subjectId: subjects[0]._id, semester: 2, score: 90 }
  ]);
  assert.equal(withGap.allRecorded, false, 'a subject with no score at all makes the term incomplete');
  assert.equal(withGap.overallAvg, null, 'an incomplete term reports no overall average');

  const full = evaluate(subjects, marks.concat([{ subjectId: subjects[1]._id, semester: 2, score: 50 }]));
  assert.equal(full.allRecorded, true);
  assert.equal(full.overallAvg, 72.5);
});

test('graduating grades are judged on EES subjects when they have them', () => {
  const mk = (id, isEes) => ({ _id: new mongoose.Types.ObjectId(), name: id, stream: 'natural', isEes });
  const subjects = [mk('Physics', true), mk('Maths', false)];
  const marks = [
    { subjectId: subjects[0]._id, semester: 1, score: 90 },
    { subjectId: subjects[0]._id, semester: 2, score: 80 },
    { subjectId: subjects[1]._id, semester: 1, score: 40 },
    { subjectId: subjects[1]._id, semester: 2, score: 40 }
  ];
  const ev = evaluate(subjects, marks);

  assert.equal(evaluationAverage(11, ev), ev.eesAvg, 'grade 11 with EES ranks on the EES average');
  assert.equal(evaluationAverage(10, ev), 62.5, 'a non-graduating grade uses the overall average');
});

// The cohort-rank regression: ranking used to filter the cohort by the report
// card's academicYear string. When that string was blank the cohort emptied and
// every student got a null rank. Ranks must be computed across the whole grade.
test('cohort rank is computed across the grade and survives a rerun', async () => {
  const schoolId = new mongoose.Types.ObjectId(ctx.seeded.schoolId);

  const high = await Student.create({
    schoolId, studentId: 'RC2001', firstName: 'Rank', lastName: 'High', grade: 11,
    section: 'A', stream: 'natural'
  });
  const low = await Student.create({
    schoolId, studentId: 'RC2002', firstName: 'Rank', lastName: 'Low', grade: 11,
    section: 'A', stream: 'natural'
  });

  const physics = await Subject.create({ schoolId, name: 'Physics', gradeLevel: 11, stream: 'natural', isEes: true });
  const maths = await Subject.create({ schoolId, name: 'Maths', gradeLevel: 11, stream: 'natural', isEes: false });
  // Academic years are deliberately left blank: marks are read without a year
  // filter, so this is the shape a mid-year rollup actually sees.
  await Mark.create({ schoolId, studentId: high.studentId, subjectId: physics._id, semester: 1, score: 90, academicYear: '' });
  await Mark.create({ schoolId, studentId: high.studentId, subjectId: physics._id, semester: 2, score: 80, academicYear: '' });
  await Mark.create({ schoolId, studentId: high.studentId, subjectId: maths._id, semester: 1, score: 80, academicYear: '' });
  await Mark.create({ schoolId, studentId: high.studentId, subjectId: maths._id, semester: 2, score: 80, academicYear: '' });
  await Mark.create({ schoolId, studentId: low.studentId, subjectId: physics._id, semester: 1, score: 60, academicYear: '' });
  await Mark.create({ schoolId, studentId: low.studentId, subjectId: physics._id, semester: 2, score: 70, academicYear: '' });
  await Mark.create({ schoolId, studentId: low.studentId, subjectId: maths._id, semester: 1, score: 60, academicYear: '' });
  await Mark.create({ schoolId, studentId: low.studentId, subjectId: maths._id, semester: 2, score: 70, academicYear: '' });

  const first = await generateForClass({ schoolId, grade: 11, section: 'A', academicYear: '2025/26', actor: { name: 'Tester', id: ctx.seeded.directorId } });
  assert.equal(first.generated, 3, 'every student in the section gets a card');

  const highCard = await ReportCard.findOne({ studentId: high.studentId }).lean();
  const lowCard = await ReportCard.findOne({ studentId: low.studentId }).lean();
  assert.equal(highCard.rank, 1, 'the higher scorer leads the grade cohort');
  assert.equal(lowCard.rank, 2);
  assert.equal(highCard.overallAverage, 82.5);
  // Grade 11 with an EES subject is judged on the EES average (85).
  assert.equal(highCard.result, 'Passed');
  assert.equal(lowCard.result, 'Failed', '65 is below the grade-11 pass mark of 75');

  // A director's comment written after generation must survive the rerun.
  await ReportCard.updateOne({ studentId: high.studentId }, { $set: { classTeacherComment: 'Great progress.' } });
  await generateForClass({ schoolId, grade: 11, section: 'A', academicYear: '2025/26', actor: { name: 'Tester', id: ctx.seeded.directorId } });
  const preserved = await ReportCard.findOne({ studentId: high.studentId }).lean();
  assert.equal(preserved.classTeacherComment, 'Great progress.');

  // A PassRule override is respected: raise nothing, lower the bar to 60 and the
  // second student now passes.
  await PassRule.create({ schoolId, grade: 11, passMark: 60 });
  await generateForClass({ schoolId, grade: 11, section: 'A', academicYear: '2025/26', actor: { name: 'Tester', id: ctx.seeded.directorId } });
  const retested = await ReportCard.findOne({ studentId: low.studentId }).lean();
  assert.equal(retested.result, 'Passed', 'the school pass rule overrides the grade default');
  assert.equal(retested.rank, 2, 'rank is unaffected by the pass rule');
});