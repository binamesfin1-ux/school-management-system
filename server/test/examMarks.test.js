const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, closeServer, request, login } = require('./helpers');


let ctx;
let teacher;
let academics;

before(async () => {
  ctx = await startServer();
  const schoolId = ctx.seeded.schoolId;
  teacher = await login('teacher', { schoolId });
  academics = await login('academics', { schoolId });
});

after(async () => {
  await closeServer();
});

// Subject teachers may only create exams for subjects assigned to them, so the
// helper registers each new subject with the seeded homeroom teacher. Subjects
// are curriculum, so they are created by the academic coordinator — the director
// is read-only here.
async function makeSubject(name) {
  const res = await request('POST', '/api/admin/subjects', {
    cookie: academics.cookie,
    body: { name, gradeLevel: 11 }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  const { TeacherAssignment } = require('../src/models');
  await TeacherAssignment.create({
    adminId: ctx.seeded.teacherId, schoolId: ctx.seeded.schoolId,
    assignmentType: 'subject', subjectId: res.data.subject._id
  });
  return res.data.subject;
}

// The exam creator's "Include in Final Mark?" choice is stored verbatim.
test('exam creation stores includeInFinalMark as chosen', async () => {
  const subject = await makeSubject('Math');
  const yes = await request('POST', '/api/admin/exams', {
    cookie: teacher.cookie,
    body: { title: 'Math Midterm', gradeLevel: 11, durationMinutes: 20, subjectId: subject._id, maxMarks: 20, semester: 1, includeInFinalMark: true }
  });
  assert.equal(yes.status, 200, JSON.stringify(yes.data));
  assert.equal(yes.data.exam.includeInFinalMark, true);

  const no = await request('POST', '/api/admin/exams', {
    cookie: teacher.cookie,
    body: { title: 'Math Practice', gradeLevel: 11, durationMinutes: 20, subjectId: subject._id, maxMarks: 10, semester: 1, includeInFinalMark: false }
  });
  assert.equal(no.status, 200, JSON.stringify(no.data));
  assert.equal(no.data.exam.includeInFinalMark, false);
});

// Option A: contributing exams compute the mark on their own, with no manual entry.
test('graded contributing exam calculates the mark automatically', async () => {
  const { Mark, Exam, ExamSession, ExamQuestion } = require('../src/models');
  const subject = await makeSubject('AutoCalc');

  const exam = await Exam.create({
    schoolId: ctx.seeded.schoolId, title: 'Auto Exam', gradeLevel: 11,
    durationMinutes: 10, subjectId: subject._id, maxMarks: 20, semester: 1,
    includeInFinalMark: true, academicYear: '2026', createdBy: ctx.seeded.teacherId,
    status: 'active'
  });
  const question = await ExamQuestion.create({
    examId: exam._id, questionText: '2+2?', questionType: 'mcq',
    options: ['3', '4'], correctAnswer: '1', points: 1
  });
  const session = await ExamSession.create({
    examId: exam._id, studentId: ctx.seeded.studentId, schoolId: ctx.seeded.schoolId,
    endTime: new Date(Date.now() + 600000), status: 'in_progress',
    tempAnswers: { [String(question._id)]: '1' }
  });

  const { gradeExam } = require('../src/services/examGrading');
  await gradeExam(session, exam);

  const mark = await Mark.findOne({
    studentId: ctx.seeded.studentId, subjectId: subject._id, semester: 1, academicYear: '2026'
  });
  assert.ok(mark, 'expected a mark to be created automatically');
  assert.equal(mark.scoreSource, 'exam');
  assert.equal(mark.score, 100, 'a fully correct exam should score 100');
  assert.equal(mark.manualScore, null, 'nothing was typed manually');
  assert.equal(mark.examContributors.length, 1);
});

// Option B: informational exams never touch the final mark.
test('graded informational exam leaves the mark untouched', async () => {
  const { Mark, Exam, ExamSession, ExamQuestion } = require('../src/models');
  const subject = await makeSubject('Informational');

  const exam = await Exam.create({
    schoolId: ctx.seeded.schoolId, title: 'Info Exam', gradeLevel: 11,
    durationMinutes: 10, subjectId: subject._id, maxMarks: 10, semester: 1,
    includeInFinalMark: false, academicYear: '2026', createdBy: ctx.seeded.teacherId
  });
  const question = await ExamQuestion.create({
    examId: exam._id, questionText: 'Capital of Ethiopia?', questionType: 'mcq',
    options: ['Addis Ababa', 'Nairobi'], correctAnswer: '0', points: 1
  });
  const session = await ExamSession.create({
    examId: exam._id, studentId: ctx.seeded.studentId, schoolId: ctx.seeded.schoolId,
    endTime: new Date(Date.now() + 600000), status: 'in_progress',
    tempAnswers: { [String(question._id)]: '0' }
  });

  const { gradeExam } = require('../src/services/examGrading');
  await gradeExam(session, exam);

  const mark = await Mark.findOne({
    studentId: ctx.seeded.studentId, subjectId: subject._id, semester: 1, academicYear: '2026'
  });
  assert.equal(mark, null, 'an informational exam must not create a mark');
});

// A question whose key is unset (or matches no option) must never award a point.
// The key resolves to index -1, and a student answer of "-1" used to equal it.
test('an unkeyed MCQ does not award points for a -1 answer', async () => {
  const { Exam, ExamSession, ExamQuestion, ExamAnswer } = require('../src/models');
  const subject = await makeSubject('Unkeyed');

  const exam = await Exam.create({
    schoolId: ctx.seeded.schoolId, title: 'Unkeyed Exam', gradeLevel: 11,
    durationMinutes: 10, subjectId: subject._id, maxMarks: 10, semester: 1,
    includeInFinalMark: false, academicYear: '2026', createdBy: ctx.seeded.teacherId
  });
  const question = await ExamQuestion.create({
    examId: exam._id, questionText: 'No key set?', questionType: 'mcq',
    options: ['A', 'B'], correctAnswer: '', points: 5
  });
  const session = await ExamSession.create({
    examId: exam._id, studentId: ctx.seeded.studentId, schoolId: ctx.seeded.schoolId,
    endTime: new Date(Date.now() + 600000), status: 'in_progress',
    tempAnswers: { [String(question._id)]: '-1' }
  });

  const { gradeExam } = require('../src/services/examGrading');
  const result = await gradeExam(session, exam);

  assert.equal(result.score, 0, 'an unkeyed question cannot be scored correct');
  const answer = await ExamAnswer.findOne({ sessionId: session._id, questionId: question._id });
  assert.equal(answer.isCorrect, false);
  assert.equal(answer.pointsEarned, 0);
});

// The core promise: manual entry stays available and wins over the exam result.
test('manual entry is always available and overrides the auto-calculated mark', async () => {
  const { Mark, Exam, ExamSession, ExamQuestion } = require('../src/models');
  const subject = await makeSubject('Override');

  const exam = await Exam.create({
    schoolId: ctx.seeded.schoolId, title: 'Override Exam', gradeLevel: 11,
    durationMinutes: 10, subjectId: subject._id, maxMarks: 10, semester: 1,
    includeInFinalMark: true, academicYear: '2026', createdBy: ctx.seeded.teacherId
  });
  const q1 = await ExamQuestion.create({
    examId: exam._id, questionText: '1+1?', questionType: 'mcq',
    options: ['1', '2'], correctAnswer: '0', points: 1
  });
  const q2 = await ExamQuestion.create({
    examId: exam._id, questionText: 'Capital of Kenya?', questionType: 'mcq',
    options: ['Nairobi', 'Kigali'], correctAnswer: '0', points: 1
  });
  const session = await ExamSession.create({
    examId: exam._id, studentId: ctx.seeded.studentId, schoolId: ctx.seeded.schoolId,
    endTime: new Date(Date.now() + 600000), status: 'in_progress',
    // One right, one wrong -> 50%.
    tempAnswers: { [String(q1._id)]: '0', [String(q2._id)]: '1' }
  });

  const { gradeExam } = require('../src/services/examGrading');
  await gradeExam(session, exam);

  const key = {
    studentId: ctx.seeded.studentId, subjectId: subject._id, semester: 1, academicYear: '2026'
  };
  let mark = await Mark.findOne(key);
  assert.equal(mark.score, 50, 'exam scored 50% (one of two correct)');
  assert.equal(mark.scoreSource, 'exam');

  // Teacher types a different value by hand.
  const entered = await request('POST', `/api/admin/students/${ctx.seeded.studentDocId}/marks`, {
    cookie: teacher.cookie,
    body: { subjectId: subject._id, semester: 1, academicYear: '2026', score: 72 }
  });
  assert.equal(entered.status, 200, JSON.stringify(entered.data));

  mark = await Mark.findOne(key);
  assert.equal(mark.score, 72, 'manual value must win');
  assert.equal(mark.scoreSource, 'manual');
  assert.equal(mark.examScore, 50, 'exam result is preserved underneath');

  // Clearing the manual entry falls back to the automatic exam result.
  const cleared = await request('POST', `/api/admin/students/${ctx.seeded.studentDocId}/marks`, {
    cookie: teacher.cookie,
    body: { subjectId: subject._id, semester: 1, academicYear: '2026', score: null }
  });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.data));

  mark = await Mark.findOne(key);
  assert.equal(mark.score, 50, 'falls back to the exam result');
  assert.equal(mark.scoreSource, 'exam');
  assert.equal(mark.manualScore, null);
});

// Toggling an exam to informational must pull its contribution back out.
test('toggling includeInFinalMark off removes the auto-calculated mark', async () => {
  const { Mark, Exam, ExamSession, ExamQuestion } = require('../src/models');
  const subject = await makeSubject('ToggleOff');

  const exam = await Exam.create({
    schoolId: ctx.seeded.schoolId, title: 'Toggle Exam', gradeLevel: 11,
    durationMinutes: 10, subjectId: subject._id, maxMarks: 10, semester: 1,
    includeInFinalMark: true, academicYear: '2026', createdBy: ctx.seeded.teacherId
  });
  const question = await ExamQuestion.create({
    examId: exam._id, questionText: 'Sky colour?', questionType: 'mcq',
    options: ['Blue', 'Green'], correctAnswer: '0', points: 1
  });
  const session = await ExamSession.create({
    examId: exam._id, studentId: ctx.seeded.studentId, schoolId: ctx.seeded.schoolId,
    endTime: new Date(Date.now() + 600000), status: 'in_progress',
    tempAnswers: { [String(question._id)]: '0' }
  });

  const { gradeExam } = require('../src/services/examGrading');
  await gradeExam(session, exam);

  const key = {
    studentId: ctx.seeded.studentId, subjectId: subject._id, semester: 1, academicYear: '2026'
  };
  assert.ok(await Mark.findOne(key), 'mark exists while the exam counts');

  const updated = await request('PUT', `/api/admin/exams/${exam._id}`, {
    cookie: teacher.cookie,
    body: { includeInFinalMark: false }
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.data));

  // The resync is fire-and-forget, so give it a moment to settle.
  await new Promise((r) => setTimeout(r, 300));

  const mark = await Mark.findOne(key);
  assert.ok(!mark || mark.score === null, 'the mark should no longer be carried by this exam');
});

// Manual recalculation on demand, without a new submission.
test('marks/recalculate recomputes from existing sessions', async () => {
  const { Exam, ExamSession, ExamQuestion } = require('../src/models');
  const subject = await makeSubject('Recalc');
  const exam = await Exam.create({
    schoolId: ctx.seeded.schoolId, title: 'Recalc Exam', gradeLevel: 11,
    durationMinutes: 10, subjectId: subject._id, maxMarks: 10, semester: 1,
    includeInFinalMark: true, academicYear: '2026', createdBy: ctx.seeded.teacherId
  });
  await ExamQuestion.create({
    examId: exam._id, questionText: 'Water freezes at?', questionType: 'mcq',
    options: ['0', '50'], correctAnswer: '0', points: 1
  });
  await ExamSession.create({
    examId: exam._id, studentId: ctx.seeded.studentId, schoolId: ctx.seeded.schoolId,
    endTime: new Date(Date.now() + 600000), status: 'submitted', score: 90
  });

  const res = await request('POST', '/api/admin/marks/recalculate', {
    cookie: teacher.cookie,
    body: { studentId: ctx.seeded.studentId, subjectId: subject._id, semester: 1, academicYear: '2026' }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.score, 90);
  assert.equal(res.data.scoreSource, 'exam');
  assert.equal(res.data.contributors.length, 1);
});

// The marks sheet tells the teacher which subjects are optional to fill in.
test('marks sheet reports which subjects auto-calculate', async () => {
  const res = await request('GET', '/api/admin/marks-entry/sheet?grade=11&section=A&semester=1&academicYear=2026', {
    cookie: teacher.cookie
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.ok(Array.isArray(res.data.autoStatus), 'sheet exposes autoStatus');

  const auto = res.data.autoStatus.find((a) => a.name === 'AutoCalc');
  assert.ok(auto, 'expected AutoCalc in the status list');
  assert.equal(auto.autoCalculated, true, 'a fully contributing subject is auto-calculated');
  assert.equal(auto.manualEntryOptional, true);

  const info = res.data.autoStatus.find((a) => a.name === 'Informational');
  assert.ok(info);
  assert.equal(info.autoCalculated, false, 'an informational exam does not auto-calculate');
});

// The marks grid must never mix grades or streams: the page opens the class
// picker first, and a section that is split by stream asks which stream before
// showing a roster or subject columns.
test('marks sheet is scoped to one grade, section and stream', async () => {
  const { Student } = require('../src/models');
  await Student.create([
    { schoolId: ctx.seeded.schoolId, studentId: 'STU9001', firstName: 'Ten', lastName: 'General', grade: 10, section: 'A', stream: null },
    { schoolId: ctx.seeded.schoolId, studentId: 'STU9002', firstName: 'Eleven', lastName: 'Natural', grade: 11, section: 'A', stream: 'Natural Science' },
    { schoolId: ctx.seeded.schoolId, studentId: 'STU9003', firstName: 'Eleven', lastName: 'Social', grade: 11, section: 'A', stream: 'Social Science' }
  ]);

  const makeSubjectFor = async (name, gradeLevel, stream) => {
    const res = await request('POST', '/api/admin/subjects', {
      cookie: academics.cookie,
      body: { name, gradeLevel, stream }
    });
    assert.equal(res.status, 200, JSON.stringify(res.data));
  };
  await makeSubjectFor('Grade10 General', 10, '');
  await makeSubjectFor('Grade11 Natural Only', 11, 'Natural Science');
  await makeSubjectFor('Grade11 Social Only', 11, 'Social Science');

  // No class chosen yet: the catalogue comes back without any roster or
  // subject columns from other grades.
  const catalogue = await request('GET', '/api/admin/marks-entry/sheet?semester=1&academicYear=2026', {
    cookie: academics.cookie
  });
  assert.equal(catalogue.status, 200, JSON.stringify(catalogue.data));
  assert.deepEqual(catalogue.data.students, []);
  assert.deepEqual(catalogue.data.subjects, []);
  assert.equal(catalogue.data.requireSelection, true);
  assert.ok(catalogue.data.classOptions.some((c) => c.grade === 10 && c.section === 'A'));

  // Grade 10 has no stream, so its sheet only carries grade 10 subjects.
  const grade10 = await request('GET', '/api/admin/marks-entry/sheet?grade=10&section=A&stream=&semester=1&academicYear=2026', {
    cookie: academics.cookie
  });
  assert.equal(grade10.status, 200, JSON.stringify(grade10.data));
  assert.ok(grade10.data.students.every((s) => s.grade === 10));
  assert.ok(grade10.data.subjects.some((s) => s.name === 'Grade10 General'));
  assert.ok(!grade10.data.subjects.some((s) => s.name === 'Grade11 Natural Only'));

  // 11-A is split by stream; without a choice the server refuses to guess.
  const ambiguous = await request('GET', '/api/admin/marks-entry/sheet?grade=11&section=A&semester=1&academicYear=2026', {
    cookie: academics.cookie
  });
  assert.equal(ambiguous.status, 200, JSON.stringify(ambiguous.data));
  assert.equal(ambiguous.data.requireSelection, true);
  assert.deepEqual(ambiguous.data.students, []);

  const natural = await request('GET', '/api/admin/marks-entry/sheet?grade=11&section=A&stream=Natural%20Science&semester=1&academicYear=2026', {
    cookie: academics.cookie
  });
  assert.equal(natural.status, 200, JSON.stringify(natural.data));
  assert.ok(natural.data.students.length > 0);
  assert.ok(natural.data.students.every((s) => s.stream === 'Natural Science'));
  assert.ok(natural.data.subjects.some((s) => s.name === 'Grade11 Natural Only'));
  assert.ok(!natural.data.subjects.some((s) => s.name === 'Grade11 Social Only'));

  const social = await request('GET', '/api/admin/marks-entry/sheet?grade=11&section=A&stream=Social%20Science&semester=1&academicYear=2026', {
    cookie: academics.cookie
  });
  assert.equal(social.status, 200, JSON.stringify(social.data));
  assert.ok(social.data.students.every((s) => s.stream === 'Social Science'));
  assert.ok(social.data.subjects.some((s) => s.name === 'Grade11 Social Only'));
  assert.ok(!social.data.subjects.some((s) => s.name === 'Grade11 Natural Only'));
});
