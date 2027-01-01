// Academic-year lifecycle and year-end promotion.
//
// These tests deliberately use the real HTTP routes and the same models the
// application uses. They cover the guarantees that must hold even if the wizard
// is bypassed: one current year, no registration without one, server-assigned
// registration years, Grade 10 stream validation, idempotent promotion and
// preservation of the year that was left behind.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const {
  startServer, closeServer, request, login
} = require('./helpers');
const {
  AcademicYear, Class, Subject, Student, Mark, StudentEnrollment,
  PromotionBatch, AuditLog, School, Admin
} = require('../src/models');
const bcrypt = require('bcryptjs');
const { restoreFromSnapshot } = require('../src/services/promotion');

let ctx;
let schoolId;
let academics;
let director;
let teacher;
let sourceYear;
let targetYear;
let subjects = {};
const students = {};
const S = () => String(ctx.seeded.schoolId);
const CURRENT = () => ctx.seeded.currentYearName;
const END_MESSAGE = 'No current academic year is configured. Student registration is temporarily unavailable. Please contact the Academics team to create and activate an academic year.';

function as(who) {
  return { cookie: who.cookie };
}

async function mark(studentId, subjectId, score, year = CURRENT()) {
  await Mark.create([
    { schoolId: S(), studentId, subjectId, semester: 1, score, manualScore: score, scoreSource: 'manual', academicYear: year },
    { schoolId: S(), studentId, subjectId, semester: 2, score, manualScore: score, scoreSource: 'manual', academicYear: year }
  ]);
}

before(async () => {
  ctx = await startServer();
  schoolId = ctx.seeded.schoolId;
  academics = await login('academics', { schoolId });
  director = await login('director', { schoolId });
  teacher = await login('teacher', { schoolId });
  sourceYear = await AcademicYear.findById(ctx.seeded.currentYearId);
  assert.ok(sourceYear, 'test seed has a current academic year');

  // The school teaches Grades 9-12 and offers both senior streams. This is what
  // makes Grade 12, not a hardcoded number or a student's own grade, the leaving
  // class for this test.
  await Class.create([
    { schoolId, gradeLevel: 9, section: 'A' },
    { schoolId, gradeLevel: 10, section: 'A' },
    { schoolId, gradeLevel: 11, section: 'A', stream: 'Natural Science' },
    { schoolId, gradeLevel: 11, section: 'B', stream: 'Social Science' },
    { schoolId, gradeLevel: 12, section: 'A', stream: 'Natural Science' },
    { schoolId, gradeLevel: 12, section: 'B', stream: 'Social Science' }
  ]);

  subjects.g9 = await Subject.create({ schoolId, name: 'Grade 9 Integrated', gradeLevel: 9 });
  subjects.g10 = await Subject.create({ schoolId, name: 'Grade 10 Physics', gradeLevel: 10 });
  subjects.g11ns = await Subject.create({ schoolId, name: 'Grade 11 Physics NS', gradeLevel: 11, stream: 'Natural Science', isEes: true });
  subjects.g11ss = await Subject.create({ schoolId, name: 'Grade 11 History SS', gradeLevel: 11, stream: 'Social Science', isEes: true });
  subjects.g12ns = await Subject.create({ schoolId, name: 'Grade 12 Physics NS', gradeLevel: 12, stream: 'Natural Science', isEes: true });
  subjects.g12ss = await Subject.create({ schoolId, name: 'Grade 12 History SS', gradeLevel: 12, stream: 'Social Science', isEes: true });

  const make = async (studentId, grade, section, stream) => {
    const row = await Student.create({
      schoolId, studentId, firstName: 'Lifecycle', lastName: studentId,
      grade, section, stream: stream || null, academicYear: CURRENT(), status: 'active'
    });
    students[studentId] = row;
    return row;
  };

  await make('LIFE9P', 9, 'A');
  await make('LIFE10P', 10, 'A');
  await make('LIFE10F', 10, 'A');
  await make('LIFE12F', 12, 'A', 'Natural Science');
  await make('LIFE12P', 12, 'B', 'Social Science');

  // The seeded student is a real senior row. Give it the same complete data as
  // the others so it takes part in promotion instead of becoming a mystery
  // blocker.
  await Student.updateOne(
    { _id: ctx.seeded.studentDocId },
    { $set: { stream: 'Natural Science', section: 'A', academicYear: CURRENT(), status: 'active' } }
  );

  await mark('LIFE9P', subjects.g9._id, 90);
  await mark('LIFE10P', subjects.g10._id, 90);
  await mark('LIFE10F', subjects.g10._id, 40);
  await mark('LIFE12F', subjects.g12ns._id, 60);
  await mark('LIFE12P', subjects.g12ss._id, 90);
  await mark(ctx.seeded.studentId, subjects.g11ns._id, 90);

  // A prior year must never contaminate this year's outcome. If this row were
  // averaged in, LIFE9P would be treated as failing.
  await Mark.create({
    schoolId, studentId: 'LIFE9P', subjectId: subjects.g9._id,
    semester: 1, score: 5, manualScore: 5, scoreSource: 'manual',
    academicYear: '2025/2026'
  });
});

after(async () => {
  await closeServer();
});

test('registration is blocked with the exact message when no academic year is available', async () => {
  const before = await AcademicYear.findById(sourceYear._id).lean();
  try {
    await AcademicYear.updateOne(
      { _id: sourceYear._id, schoolId },
      { $set: { status: 'ended', isCurrent: false, endedAt: new Date() } }
    );

    const current = await request('GET', '/api/academic/current', as(academics));
    assert.equal(current.status, 200);
    assert.equal(current.data.academicYear, null);

    const blocked = await request('POST', '/api/registrar/registration', {
      body: { schoolId, step: 1, studentInfo: { fullName: 'Guard Test' } }
    });
    assert.equal(blocked.status, 409, JSON.stringify(blocked.data));
    assert.equal(blocked.data.error, END_MESSAGE);
    assert.equal(blocked.data.code, 'no_current_academic_year');
  } finally {
    await AcademicYear.updateOne(
      { _id: sourceYear._id, schoolId },
      {
        $set: {
          status: before.status,
          isCurrent: before.isCurrent,
          endedAt: before.endedAt || null
        }
      }
    );
  }
});

test('registration takes its year from the server and rejects a stale posted year', async () => {
  const stale = await request('POST', '/api/registrar/registration', {
    body: { schoolId, step: 1, academicYear: '1999/2000', studentInfo: { fullName: 'Stale Applicant' } }
  });
  assert.equal(stale.status, 409, JSON.stringify(stale.data));
  assert.equal(stale.data.code, 'stale_academic_year');
  assert.equal(stale.data.currentAcademicYear, CURRENT());

  const accepted = await request('POST', '/api/registrar/registration', {
    body: { schoolId, step: 1, studentInfo: { fullName: 'Assigned Year Applicant' } }
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
  assert.equal(accepted.data.registration.academicYear, CURRENT());
});

test('a second current year cannot be activated, and read-only staff cannot start one', async () => {
  const created = await request('POST', '/api/academic/years', {
    ...as(academics),
    body: { name: '2027/2028', startDate: '2027-09-01', endDate: '2028-06-30' }
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  targetYear = created.data.academicYear;
  assert.equal(targetYear.status, 'draft');
  assert.equal(targetYear.isCurrent, false);

  const conflict = await request('POST', `/api/academic/years/${targetYear._id}/set-current`, as(academics));
  assert.equal(conflict.status, 409, JSON.stringify(conflict.data));
  assert.match(conflict.data.error, /already the current academic year/i);

  const still = await AcademicYear.findById(sourceYear._id).lean();
  assert.equal(still.isCurrent, true);
  assert.equal(still.status, 'current');
  const targetStill = await AcademicYear.findById(targetYear._id).lean();
  assert.equal(targetStill.isCurrent, false);
  assert.equal(targetStill.status, 'draft');

  const forbidden = await request('POST', '/api/academic/years', {
    ...as(director),
    body: { name: '2030/2031', startDate: '2030-09-01', endDate: '2031-06-30' }
  });
  assert.equal(forbidden.status, 403, JSON.stringify(forbidden.data));

  const teacherRead = await request('GET', '/api/academic/years', as(teacher));
  assert.equal(teacherRead.status, 403, JSON.stringify(teacherRead.data));
});

test('readiness blocks an unselected Grade 10 stream and exposes real outcomes', async () => {
  const readiness = await request('GET', `/api/academic/years/${sourceYear._id}/readiness`, as(academics));
  assert.equal(readiness.status, 200, JSON.stringify(readiness.data));
  assert.equal(readiness.data.ready, false);
  assert.equal(readiness.data.counts.total, 6);
  assert.equal(readiness.data.counts.passed, 4);
  assert.equal(readiness.data.counts.failed, 2);
  assert.equal(readiness.data.counts.grade10MissingStream, 1);

  const grade10 = readiness.data.plan.find((row) => row.studentId === 'LIFE10P');
  assert.equal(grade10.outcome, 'passed');
  assert.equal(grade10.requiresStream, true);
  assert.equal(grade10.proposedGrade, 11);
  assert.equal(grade10.proposedStream, null);
  assert.deepEqual(readiness.data.availableStreams, ['Natural Science', 'Social Science']);

  const failed = readiness.data.plan.find((row) => row.studentId === 'LIFE12F');
  assert.equal(failed.outcome, 'failed');
  assert.equal(failed.action, 'retain');
  assert.equal(failed.proposedGrade, 12);
  assert.equal(failed.proposedStream, 'Natural Science');

  // The Grade 9 student's outcome came from this year's 90, not the prior 5.
  const grade9 = readiness.data.plan.find((row) => row.studentId === 'LIFE9P');
  assert.equal(grade9.average, 90);
  assert.equal(grade9.action, 'promote');
  assert.equal(grade9.proposedGrade, 10);

  const noConfirm = await request('POST', `/api/academic/years/${sourceYear._id}/end/finalize`, {
    ...as(academics),
    body: { targetAcademicYearId: targetYear._id, streams: { LIFE10P: 'Natural Science' } }
  });
  assert.equal(noConfirm.status, 400, JSON.stringify(noConfirm.data));
});

test('the preview validates the Grade 10 stream server-side', async () => {
  const preview = await request('POST', `/api/academic/years/${sourceYear._id}/promotion-preview`, {
    ...as(academics),
    body: { streams: { LIFE10P: 'Natural Science' } }
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.data));
  assert.equal(preview.data.ready, true);
  const grade10 = preview.data.plan.find((row) => row.studentId === 'LIFE10P');
  assert.equal(grade10.selectedStream, 'Natural Science');
  assert.equal(grade10.proposedGrade, 11);
  assert.equal(grade10.proposedStream, 'Natural Science');

  const wrong = await request('POST', `/api/academic/years/${sourceYear._id}/end/finalize`, {
    ...as(academics),
    body: {
      confirm: true,
      targetAcademicYearId: targetYear._id,
      streams: { LIFE10P: 'Arts and Humanities' }
    }
  });
  assert.equal(wrong.status, 409, JSON.stringify(wrong.data));
  assert.match(wrong.data.error, /unresolved|stream/i);
  const sourceAfter = await AcademicYear.findById(sourceYear._id).lean();
  assert.equal(sourceAfter.status, 'current');
  assert.equal(sourceAfter.isCurrent, true);
});

test('finalization promotes, retains and graduates while preserving history', async () => {
  const beforeHistory = await Student.findOne({ schoolId, studentId: 'LIFE9P' }).select('academicHistory').lean();

  const result = await request('POST', `/api/academic/years/${sourceYear._id}/end/finalize`, {
    ...as(academics),
    body: {
      confirm: true,
      targetAcademicYearId: targetYear._id,
      streams: { LIFE10P: 'Natural Science' },
      notes: 'End of year review'
    }
  });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal(result.data.summary.promoted, 3);
  assert.equal(result.data.summary.retained, 2);
  assert.equal(result.data.summary.graduated, 1);
  assert.equal(result.data.summary.skipped, 0);

  const source = await AcademicYear.findById(sourceYear._id).lean();
  assert.equal(source.status, 'ended');
  assert.equal(source.isCurrent, false);
  assert.ok(source.endedAt);
  assert.equal(String(source.nextAcademicYearId), String(targetYear._id));
  assert.equal(source.promotionSummary.graduated, 1);

  const target = await AcademicYear.findById(targetYear._id).lean();
  assert.equal(target.status, 'current');
  assert.equal(target.isCurrent, true);

  const placements = {};
  for (const studentId of ['LIFE9P', 'LIFE10P', 'LIFE10F', 'LIFE12F', 'LIFE12P', ctx.seeded.studentId]) {
    placements[studentId] = await Student.findOne({ schoolId, studentId }).lean();
  }
  assert.equal(placements.LIFE9P.grade, 10);
  assert.equal(placements.LIFE9P.status, 'active');
  assert.equal(placements.LIFE10P.grade, 11);
  assert.equal(placements.LIFE10P.stream, 'Natural Science');
  assert.equal(placements.LIFE10F.grade, 10);
  assert.equal(placements.LIFE10F.stream, null);
  assert.equal(placements.LIFE12F.grade, 12);
  assert.equal(placements.LIFE12F.stream, 'Natural Science');
  assert.equal(placements.LIFE12P.status, 'graduated');
  assert.ok(placements.LIFE12P.graduatedDate);
  assert.equal(placements[ctx.seeded.studentId].grade, 12);

  // The prior year is still readable, with its own grade/stream/outcome rows.
  const sourceRows = await StudentEnrollment.find({ schoolId, academicYearId: sourceYear._id }).lean();
  assert.equal(sourceRows.length, 6);
  assert.equal(sourceRows.find((row) => row.studentId === 'LIFE12P').status, 'graduated');
  assert.equal(sourceRows.find((row) => row.studentId === 'LIFE10F').status, 'retained');
  assert.equal(sourceRows.find((row) => row.studentId === 'LIFE10P').stream, null);
  assert.ok(sourceRows.every((row) => row.academicYear === CURRENT()));

  const targetRows = await StudentEnrollment.find({ schoolId, academicYearId: targetYear._id }).lean();
  assert.equal(targetRows.length, 5, 'graduates do not receive an active placement in the new year');
  assert.equal(targetRows.find((row) => row.studentId === 'LIFE10P').grade, 11);
  assert.equal(targetRows.find((row) => row.studentId === 'LIFE10P').status, 'active');
  assert.equal(targetRows.find((row) => row.studentId === 'LIFE12F').grade, 12);
  assert.equal(targetRows.some((row) => row.studentId === 'LIFE12P'), false);

  const history = await Student.findOne({ schoolId, studentId: 'LIFE9P' }).select('academicHistory').lean();
  assert.equal(history.academicHistory.length, (beforeHistory.academicHistory || []).length + 1);
  const entry = history.academicHistory[history.academicHistory.length - 1];
  assert.equal(entry.fromAcademicYear, CURRENT());
  assert.equal(entry.toAcademicYear, target.name);
  assert.equal(entry.fromGrade, 9);
  assert.equal(entry.toGrade, 10);

  const batch = await PromotionBatch.findOne({ schoolId, sourceAcademicYearId: sourceYear._id }).lean();
  assert.equal(batch.status, 'completed');
  assert.equal(batch.rollback, null);
  assert.ok(batch.plan.length === 6);

  const audit = await AuditLog.findOne({
    schoolId, action: 'academic_year_finalize', targetId: String(sourceYear._id)
  }).lean();
  assert.ok(audit, 'the successful finalization is audited');
  assert.equal(audit.details.notes, 'End of year review');

  // A repeated click is idempotent: no new history, no duplicate placements.
  const retry = await request('POST', `/api/academic/years/${sourceYear._id}/end/finalize`, {
    ...as(academics),
    body: { confirm: true, targetAcademicYearId: targetYear._id, streams: { LIFE10P: 'Natural Science' } }
  });
  assert.equal(retry.status, 200, JSON.stringify(retry.data));
  assert.equal(retry.data.idempotent, true);
  const afterRetry = await Student.findOne({ schoolId, studentId: 'LIFE9P' }).select('academicHistory').lean();
  assert.equal(afterRetry.academicHistory.length, history.academicHistory.length);
  assert.equal(
    await StudentEnrollment.countDocuments({ schoolId, academicYearId: targetYear._id }),
    5
  );
});

test('an ended year is read-only and cannot be reactivated by ordinary actions', async () => {
  const edit = await request('PUT', `/api/academic/years/${sourceYear._id}`, {
    ...as(academics),
    body: { name: 'Renamed ended year' }
  });
  assert.equal(edit.status, 409, JSON.stringify(edit.data));

  const activate = await request('POST', `/api/academic/years/${sourceYear._id}/set-current`, as(academics));
  assert.equal(activate.status, 409, JSON.stringify(activate.data));

  const initiate = await request('POST', `/api/academic/years/${sourceYear._id}/end/initiate`, as(academics));
  assert.equal(initiate.status, 409, JSON.stringify(initiate.data));

  const completed = await request('GET', `/api/academic/years/${sourceYear._id}/readiness`, as(academics));
  assert.equal(completed.status, 200, JSON.stringify(completed.data));
  assert.equal(completed.data.completed, true);
  assert.equal(completed.data.academicYear.status, 'ended');
});

test('a stored rollback snapshot restores placements and never deletes the source history', async () => {
  const rollSource = await AcademicYear.create({
    schoolId, name: '2040/2041', startDate: new Date('2040-09-01'),
    endDate: new Date('2041-06-30'), status: 'draft', isCurrent: false
  });
  const rollTarget = await AcademicYear.create({
    schoolId, name: '2041/2042', startDate: new Date('2041-09-01'),
    endDate: new Date('2042-06-30'), status: 'draft', isCurrent: false
  });
  const rollStudent = await Student.create({
    schoolId, studentId: 'ROLL1', firstName: 'Rollback', lastName: 'Student',
    grade: 10, section: 'A', stream: null, academicYear: rollSource.name, status: 'active'
  });
  const rollEnrollment = await StudentEnrollment.create({
    schoolId, studentObjectId: rollStudent._id, studentId: rollStudent.studentId,
    academicYearId: rollSource._id, academicYear: rollSource.name,
    grade: 10, section: 'A', stream: null, status: 'active', outcome: 'pending',
    source: 'manual', notes: 'Original placement'
  });
  await Student.updateOne({ _id: rollStudent._id }, { $set: { currentEnrollmentId: rollEnrollment._id } });
  const originalStudent = await Student.findById(rollStudent._id).lean();

  const batch = await PromotionBatch.create({
    schoolId,
    sourceAcademicYearId: rollSource._id,
    targetAcademicYearId: rollTarget._id,
    operationId: 'rollback-test-operation',
    status: 'in_progress',
    rollback: {
      sourceYear: {
        status: 'draft', isCurrent: false, endedAt: null,
        finalizedAt: null, nextAcademicYearId: null, promotionSummary: null
      },
      targetYear: {
        status: 'draft', isCurrent: false, endedAt: null, finalizedAt: null
      },
      sourceEnrollments: [{
        _id: String(rollEnrollment._id),
        studentObjectId: String(rollStudent._id),
        studentId: rollStudent.studentId,
        academicYearId: String(rollSource._id),
        academicYear: rollSource.name,
        grade: 10,
        section: 'A',
        stream: null,
        status: 'active',
        outcome: 'pending',
        source: 'manual',
        promotionBatchId: null,
        notes: 'Original placement',
        updatedAt: rollEnrollment.updatedAt
      }],
      targetEnrollments: [],
      students: [{
        _id: String(originalStudent._id),
        grade: originalStudent.grade,
        section: originalStudent.section,
        stream: originalStudent.stream,
        academicYear: originalStudent.academicYear,
        status: originalStudent.status,
        graduatedDate: originalStudent.graduatedDate || null,
        currentEnrollmentId: String(rollEnrollment._id),
        academicHistory: originalStudent.academicHistory || [],
        statusHistory: originalStudent.statusHistory || []
      }]
    }
  });

  // Simulate a half-written finalization: source marked promoted, a target
  // placement created and the student advanced.
  await StudentEnrollment.updateOne(
    { _id: rollEnrollment._id },
    { $set: { status: 'promoted', outcome: 'passed', promotionBatchId: batch._id } }
  );
  const leakedTarget = await StudentEnrollment.create({
    schoolId, studentObjectId: rollStudent._id, studentId: rollStudent.studentId,
    academicYearId: rollTarget._id, academicYear: rollTarget.name,
    grade: 11, section: 'A', stream: 'Natural Science', status: 'active',
    outcome: 'pending', source: 'promotion', promotionBatchId: batch._id
  });
  await Student.updateOne(
    { _id: rollStudent._id },
    { $set: { grade: 11, academicYear: rollTarget.name, currentEnrollmentId: leakedTarget._id } }
  );
  await AcademicYear.updateOne({ _id: rollSource._id }, { $set: { status: 'ended', finalizedAt: new Date() } });

  await restoreFromSnapshot({ schoolId, batch, reason: 'Simulated write failure' });

  const restoredStudent = await Student.findById(rollStudent._id).lean();
  assert.equal(restoredStudent.grade, 10);
  assert.equal(restoredStudent.academicYear, rollSource.name);
  assert.equal(String(restoredStudent.currentEnrollmentId), String(rollEnrollment._id));

  const restoredSource = await StudentEnrollment.findById(rollEnrollment._id).lean();
  assert.equal(restoredSource.status, 'active');
  assert.equal(restoredSource.outcome, 'pending');
  assert.equal(restoredSource.promotionBatchId, null);
  assert.equal(restoredSource.notes, 'Original placement');
  assert.equal(await StudentEnrollment.countDocuments({ schoolId, academicYearId: rollTarget._id }), 0);

  const restoredYear = await AcademicYear.findById(rollSource._id).lean();
  assert.equal(restoredYear.status, 'draft');
  assert.equal(restoredYear.finalizedAt, null);

  const failedBatch = await PromotionBatch.findById(batch._id).lean();
  assert.equal(failedBatch.status, 'failed');
  assert.match(failedBatch.failureReason, /Simulated write failure/);
});

test('another school never sees or ends this school’s year', async () => {
  const otherSchool = await School.create({ name: 'Other Lifecycle School' });
  const otherId = String(otherSchool._id);
  const otherAcademic = await Admin.create({
    schoolId: otherSchool._id,
    username: 'other-academic',
    fullName: 'Other Academic',
    passwordHash: await bcrypt.hash('other123', 10),
    role: 'academics'
  });
  assert.ok(otherAcademic);

  const otherLogin = await request('POST', '/api/auth/login', {
    body: { schoolId: otherId, username: 'other-academic', password: 'other123' }
  });
  assert.equal(otherLogin.status, 200, JSON.stringify(otherLogin.data));

  const denied = await request('GET', `/api/academic/years/${targetYear._id}/readiness`, {
    cookie: otherLogin.cookie
  });
  assert.equal(denied.status, 404, JSON.stringify(denied.data));

  const years = await request('GET', '/api/academic/years', { cookie: otherLogin.cookie });
  assert.equal(years.status, 200);
  assert.equal(years.data.academicYears.length, 0);
  assert.equal(years.data.currentAcademicYear, null);
});
