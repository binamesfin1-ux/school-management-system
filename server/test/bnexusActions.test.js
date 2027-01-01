const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { startServer, closeServer, login, request } = require('./helpers');

// BnexusAI action layer: navigation plus the confirmation-gated write tools.
// These tests exercise the real permission matrix, school isolation, ownership
// rules, validation, confirmation lifecycle and audit trail. The deterministic
// router is used where it is the intended entry point; direct tool calls cover
// the authorization matrix without needing a model.

let seeded;
let ctxs = {};
let subjectId;
let otherClassStudentId;
let otherSchoolStudentId;
let pendingApplicationId;

function today() {
  const d = new Date();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${month}-${day}`;
}

function shiftDate(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${month}-${day}`;
}

async function buildCtx(adminId) {
  const { buildUserContext } = require('../src/services/bnexusContext');
  return buildUserContext({ portal: 'admin', school_id: seeded.schoolId, admin_id: adminId });
}

before(async () => {
  seeded = (await startServer()).seeded;
  const { buildUserContext } = require('../src/services/bnexusContext');
  const {
    Admin, Student, Subject, TeacherAssignment, School, Registration
  } = require('../src/models');

  ctxs.student = await buildUserContext({
    portal: 'student',
    school_id: seeded.schoolId,
    student_id: seeded.studentId
  });
  ctxs.teacher = await buildCtx(seeded.teacherId);
  ctxs.academics = await buildCtx(seeded.academicId);
  ctxs.registrar = await buildCtx(seeded.registrarId);
  ctxs.director = await buildCtx(seeded.directorId);
  ctxs.cafeteria = await buildCtx(seeded.cafeteriaId);

  const subjectTeacher = await Admin.create({
    schoolId: seeded.schoolId,
    username: 'subjectteacher',
    fullName: 'Subject Teacher',
    passwordHash: await bcrypt.hash('subject123', 10),
    role: 'subject_teacher'
  });
  ctxs.subjectTeacher = await buildCtx(String(subjectTeacher._id));

  // The homeroom assignment row is what decide_leave checks, and it also keeps
  // the attendance/marks tests on the same footing as the real screens.
  await TeacherAssignment.create({
    schoolId: seeded.schoolId,
    adminId: seeded.teacherId,
    assignmentType: 'homeroom',
    gradeLevel: 11,
    section: 'A'
  });

  const maths = await Subject.create({
    schoolId: seeded.schoolId,
    name: 'Mathematics',
    gradeLevel: 11,
    stream: null
  });
  subjectId = String(maths._id);
  await Subject.create({
    schoolId: seeded.schoolId,
    name: 'Physics',
    gradeLevel: 11,
    stream: null
  });
  await TeacherAssignment.create({
    schoolId: seeded.schoolId,
    adminId: subjectTeacher._id,
    assignmentType: 'subject',
    subjectId: maths._id,
    gradeLevel: 11,
    section: 'A'
  });

  const otherClass = await Student.create({
    schoolId: seeded.schoolId,
    studentId: 'STU2001',
    firstName: 'Other',
    lastName: 'Class',
    grade: 10,
    section: 'B',
    academicYear: seeded.currentYearName,
    passwordHash: await bcrypt.hash('student123', 10)
  });
  otherClassStudentId = otherClass.studentId;

  const otherSchool = await School.create({ name: 'Other Test School' });
  const outsider = await Student.create({
    schoolId: otherSchool._id,
    studentId: 'STU9001',
    firstName: 'Outside',
    lastName: 'Student',
    grade: 11,
    section: 'A',
    academicYear: seeded.currentYearName,
    passwordHash: await bcrypt.hash('student123', 10)
  });
  otherSchoolStudentId = outsider.studentId;

  const application = await Registration.create({
    schoolId: seeded.schoolId,
    applicationNumber: 'APP-TEST-1',
    studentInfo: { fullName: 'Applicant One' },
    status: 'pending'
  });
  pendingApplicationId = String(application._id);
});

after(async () => {
  await closeServer();
});

test('action tools are advertised with risk and confirmation only to allowed roles', () => {
  const { availableTools } = require('../src/services/bnexusTools');

  const teacherTools = availableTools(ctxs.teacher);
  const attendance = teacherTools.find((item) => item.tool === 'record_attendance');
  assert.ok(attendance, 'homeroom teacher should see record_attendance');
  assert.equal(attendance.risk, 'consequential');
  assert.equal(attendance.level, 2);
  assert.equal(attendance.confirmation, true);
  assert.ok(teacherTools.some((item) => item.tool === 'enter_mark'));

  const registrarTools = availableTools(ctxs.registrar).map((item) => item.tool);
  assert.ok(registrarTools.includes('update_student_contact'));
  assert.ok(registrarTools.includes('reject_application'));
  assert.ok(!registrarTools.includes('record_attendance'));
  assert.ok(!registrarTools.includes('enter_mark'));
  assert.ok(!registrarTools.includes('create_subject'));

  const directorTools = availableTools(ctxs.director).map((item) => item.tool);
  assert.ok(directorTools.includes('set_student_status'));
  assert.ok(!directorTools.includes('record_attendance'));
  assert.ok(!directorTools.includes('enter_mark'));
  assert.ok(!directorTools.includes('create_subject'));

  const academicTools = availableTools(ctxs.academics).map((item) => item.tool);
  assert.ok(academicTools.includes('create_subject'));
  assert.ok(academicTools.includes('save_timetable_slot'));
  assert.ok(academicTools.includes('enter_mark'));
  assert.ok(!academicTools.includes('record_attendance'));

  const subjectTools = availableTools(ctxs.subjectTeacher).map((item) => item.tool);
  assert.ok(subjectTools.includes('enter_mark'));
  assert.ok(!subjectTools.includes('record_attendance'));
});

test('navigation resolves only real role pages and the router reaches it deterministically', async () => {
  const { tools } = require('../src/services/bnexusTools');
  const { routeIntent } = require('../src/services/bnexusRouter');

  const studentMarks = await tools.navigate(ctxs.student, { page: 'marks' });
  assert.equal(studentMarks.ok, true);
  assert.equal(studentMarks.navigate.path, '/student/report-card');
  assert.equal(studentMarks.direct, true);

  const directorExport = await tools.navigate(ctxs.director, { page: 'export' });
  assert.equal(directorExport.ok, true);
  assert.equal(directorExport.navigate.path, '/admin/export');

  const teacherAlias = await tools.navigate(ctxs.teacher, { page: 'homework' });
  assert.equal(teacherAlias.ok, true);
  assert.equal(teacherAlias.navigate.path, '/teacher/assignments');

  const cafeteriaProfile = await tools.navigate(ctxs.cafeteria, { page: 'profile' });
  assert.equal(cafeteriaProfile.ok, true);
  assert.equal(cafeteriaProfile.navigate.path, '/cafeteria/profile');

  const registrarTimetable = await tools.navigate(ctxs.registrar, { page: 'timetable' });
  assert.equal(registrarTimetable.ok, false);
  assert.equal(registrarTimetable.reason, 'denied');

  const unknown = await tools.navigate(ctxs.student, { page: 'secret_admin_area' });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.reason, 'invalid');

  const navIntent = routeIntent('Open my marks page.', ctxs.student);
  assert.equal(navIntent.kind, 'tool');
  assert.equal(navIntent.tool, 'navigate');
  assert.equal(navIntent.args.page, 'marks');

  const registrarIntent = routeIntent('Open the timetable page.', ctxs.registrar);
  assert.equal(registrarIntent.tool, 'navigate');
  assert.equal(registrarIntent.args.page, 'timetable');
});

test('the deterministic router reaches explicit action intents without the model', () => {
  const { routeIntent } = require('../src/services/bnexusRouter');
  const future = shiftDate(3);

  const attendance = routeIntent('Mark STU1001 absent today because sick', ctxs.teacher);
  assert.equal(attendance.kind, 'tool');
  assert.equal(attendance.tool, 'record_attendance');
  assert.equal(attendance.args.q, 'STU1001');
  assert.equal(attendance.args.status, 'absent');
  assert.equal(attendance.args.date, today());

  const mark = routeIntent('Enter a mark of 85 for STU1001 in Mathematics semester 1', ctxs.teacher);
  assert.equal(mark.tool, 'enter_mark');
  assert.equal(mark.args.score, 85);
  assert.equal(mark.args.semester, 1);
  assert.match(mark.args.subjectName, /Mathematics/);

  const leave = routeIntent(`Request leave from ${future} to ${future} because of a medical appointment`, ctxs.student);
  assert.equal(leave.tool, 'request_leave');
  assert.equal(leave.args.requestType, 'leave_permission');
  assert.equal(leave.args.reasonCategory, 'sick_medical');

  const event = routeIntent('Create a school event titled "Science Fair" on 2026-12-20', ctxs.teacher);
  assert.equal(event.tool, 'create_event');
  assert.match(event.args.title, /Science Fair/);
  assert.equal(event.args.date, '2026-12-20');

  // A request without a reason is not turned into a write by the router.
  const noReason = routeIntent(`Request leave from ${future} to ${future}`, ctxs.student);
  assert.notEqual(noReason.tool, 'request_leave');

  // A page/report name is not a student, so this must not become a register write.
  const reportQuestion = routeIntent('Mark the attendance report as absent', ctxs.teacher);
  assert.notEqual(reportQuestion.tool, 'record_attendance');
});

test('homeroom attendance is confirmation-gated, commits, and is audited', async () => {
  const { Attendance, AuditLog } = require('../src/models');
  const loginResult = await login('teacher', { schoolId: seeded.schoolId });
  assert.equal(loginResult.status, 200);

  const message = 'Mark STU1001 absent today because sick';
  const first = await request('POST', '/api/bnexus', {
    cookie: loginResult.cookie,
    body: { action: 'chat', message }
  });
  assert.equal(first.status, 200);
  assert.equal(first.data.tool, 'record_attendance');
  assert.equal(first.data.level, 2);
  assert.ok(first.data.pendingConfirmation && first.data.pendingConfirmation.id, 'confirmation id expected');

  const before = await Attendance.findOne({
    schoolId: seeded.schoolId,
    studentId: 'STU1001',
    date: today()
  }).lean();
  assert.equal(before, null, 'nothing may be written before confirmation');

  const confirmed = await request('POST', '/api/bnexus', {
    cookie: loginResult.cookie,
    body: { action: 'chat', message, confirmId: first.data.pendingConfirmation.id }
  });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.data.tool, 'record_attendance');
  assert.match(confirmed.data.reply, /marked absent/i);
  // Audit metadata is server-side only and must not be serialised to the client.
  assert.equal(confirmed.data.audit, undefined);

  const row = await Attendance.findOne({
    schoolId: seeded.schoolId,
    studentId: 'STU1001',
    date: today()
  }).lean();
  assert.ok(row, 'attendance row should exist after confirmation');
  assert.equal(row.status, 'absent');
  assert.equal(row.recordedByType, 'homeroom_teacher');
  assert.ok(Array.isArray(row.statusHistory) && row.statusHistory.length >= 1);

  const auditRow = await AuditLog.findOne({
    schoolId: seeded.schoolId,
    action: 'bnexusai.attendance_mark.confirmed'
  }).sort({ createdAt: -1 }).lean();
  assert.ok(auditRow, 'confirmed action must be audited with its real action name');
  assert.equal(auditRow.actorType, 'ai');
  assert.equal(auditRow.actorId, seeded.teacherId);
  assert.equal(auditRow.targetType, 'attendance');
  assert.match(auditRow.targetId, /^STU1001:/);
  assert.equal(auditRow.details.role, 'homeroom_teacher');
  assert.equal(auditRow.details.confirmed, true);
  assert.equal(auditRow.details.actionDetails.status, 'absent');
});

test('attendance writes are denied outside the homeroom teacher role', async () => {
  const { tools } = require('../src/services/bnexusTools');
  const deniedRoles = [
    ['director', ctxs.director],
    ['registrar', ctxs.registrar],
    ['academics', ctxs.academics],
    ['subject teacher', ctxs.subjectTeacher]
  ];

  for (const [label, ctx] of deniedRoles) {
    const result = await tools.record_attendance(ctx, {
      studentId: 'STU1001',
      date: today(),
      status: 'present'
    });
    assert.equal(result.ok, false, `${label} must not mark attendance`);
    assert.equal(result.reason, 'denied', `${label} must be denied`);
    assert.equal(result.direct, true);
  }
});

test('cafeteria manager cannot reach staff leave through chat', async () => {
  const { tools } = require('../src/services/bnexusTools');
  const future = shiftDate(2);
  const result = await tools.request_leave(ctxs.cafeteria, {
    fromDate: future,
    toDate: future,
    reason: 'Personal appointment'
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'denied');
});

test('attendance is scoped to the homeroom class and the same school', async () => {
  const { tools } = require('../src/services/bnexusTools');

  const otherClass = await tools.record_attendance(ctxs.teacher, {
    studentId: otherClassStudentId,
    date: today(),
    status: 'present'
  });
  assert.equal(otherClass.ok, false);
  assert.equal(otherClass.reason, 'denied');

  const otherSchool = await tools.record_attendance(ctxs.teacher, {
    studentId: otherSchoolStudentId,
    date: today(),
    status: 'present'
  });
  assert.equal(otherSchool.ok, false);
  assert.equal(otherSchool.reason, 'not_found');

  const future = await tools.record_attendance(ctxs.teacher, {
    studentId: 'STU1001',
    date: shiftDate(1),
    status: 'present'
  });
  assert.equal(future.ok, false);
  assert.equal(future.reason, 'invalid');

  const badStatus = await tools.record_attendance(ctxs.teacher, {
    studentId: 'STU1001',
    date: today(),
    status: 'teleported'
  });
  assert.equal(badStatus.ok, false);
  assert.equal(badStatus.reason, 'invalid');
});

test('mark entry follows class and subject ownership and validates the score', async () => {
  const { tools } = require('../src/services/bnexusTools');
  const { Mark } = require('../src/models');

  const prepared = await tools.enter_mark(ctxs.teacher, {
    studentId: 'STU1001',
    subjectName: 'Mathematics',
    score: 85,
    semester: 1
  });
  assert.equal(prepared.ok, true);
  assert.equal(prepared.requiresConfirmation, true);

  const noneYet = await Mark.findOne({
    schoolId: seeded.schoolId,
    studentId: 'STU1001',
    subjectId,
    semester: 1
  }).lean();
  assert.equal(noneYet, null, 'nothing may be written before confirmation');

  const committed = await tools.enter_mark(ctxs.teacher, {
    studentId: 'STU1001',
    subjectName: 'Mathematics',
    score: 85,
    semester: 1
  }, { confirmed: true });
  assert.equal(committed.ok, true);

  const mark = await Mark.findOne({
    schoolId: seeded.schoolId,
    studentId: 'STU1001',
    subjectId,
    semester: 1
  }).lean();
  assert.ok(mark);
  assert.equal(mark.manualScore, 85);
  assert.equal(mark.score, 85);
  assert.equal(mark.scoreSource, 'manual');

  const outOfRange = await tools.enter_mark(ctxs.teacher, {
    studentId: 'STU1001',
    subjectName: 'Mathematics',
    score: 150,
    semester: 1
  });
  assert.equal(outOfRange.ok, false);
  assert.equal(outOfRange.reason, 'invalid');

  const crossClass = await tools.enter_mark(ctxs.teacher, {
    studentId: otherClassStudentId,
    subjectId,
    score: 70,
    semester: 1
  });
  assert.equal(crossClass.ok, false);
  assert.equal(crossClass.reason, 'denied');

  const subjectOwned = await tools.enter_mark(ctxs.subjectTeacher, {
    studentId: 'STU1001',
    subjectName: 'Mathematics',
    score: 75,
    semester: 2
  });
  assert.equal(subjectOwned.ok, true);
  assert.equal(subjectOwned.requiresConfirmation, true);

  const notOwned = await tools.enter_mark(ctxs.subjectTeacher, {
    studentId: 'STU1001',
    subjectName: 'Physics',
    score: 75,
    semester: 1
  });
  assert.equal(notOwned.ok, false);
  assert.equal(notOwned.reason, 'denied');

  const academic = await tools.enter_mark(ctxs.academics, {
    studentId: 'STU1001',
    subjectName: 'Mathematics',
    score: 80,
    semester: 1
  });
  assert.equal(academic.ok, true);
  assert.equal(academic.requiresConfirmation, true);
});

test('director and registrar cannot write marks', async () => {
  const { tools } = require('../src/services/bnexusTools');
  for (const [label, ctx] of [['director', ctxs.director], ['registrar', ctxs.registrar]]) {
    const result = await tools.enter_mark(ctx, {
      studentId: 'STU1001',
      subjectName: 'Mathematics',
      score: 90,
      semester: 1
    });
    assert.equal(result.ok, false, `${label} must not enter marks`);
    assert.equal(result.reason, 'denied');
  }
});

test('student leave requests are confirmation-gated and carry the real approver route', async () => {
  const { tools } = require('../src/services/bnexusTools');
  const { AbsenceRequest } = require('../src/models');
  const future = shiftDate(2);

  const args = {
    requestType: 'leave_permission',
    fromDate: future,
    toDate: future,
    reason: 'Medical appointment',
    reasonCategory: 'sick_medical'
  };

  const prepared = await tools.request_leave(ctxs.student, args);
  assert.equal(prepared.ok, true);
  assert.equal(prepared.requiresConfirmation, true);

  const noneYet = await AbsenceRequest.findOne({
    schoolId: seeded.schoolId,
    studentId: 'STU1001',
    fromDate: future
  }).lean();
  assert.equal(noneYet, null, 'nothing may be submitted before confirmation');

  const committed = await tools.request_leave(ctxs.student, args, { confirmed: true });
  assert.equal(committed.ok, true);

  const requestRow = await AbsenceRequest.findOne({
    schoolId: seeded.schoolId,
    studentId: 'STU1001',
    fromDate: future
  }).lean();
  assert.ok(requestRow);
  assert.equal(requestRow.status, 'pending_approval');
  assert.equal(requestRow.requestType, 'leave_permission');
  assert.equal(requestRow.requestedBy, 'student');
  assert.deepEqual(
    [...requestRow.approverRoles].sort(),
    ['academics', 'homeroom_teacher']
  );

  const invalidDate = await tools.request_leave(ctxs.student, {
    ...args,
    fromDate: '2026-02-31',
    toDate: '2026-02-31'
  });
  assert.equal(invalidDate.ok, false);
  assert.equal(invalidDate.reason, 'invalid');

  const inferredDate = shiftDate(3);
  const inferred = await tools.request_leave(ctxs.student, {
    fromDate: inferredDate,
    toDate: inferredDate,
    reason: 'Family appointment',
    reasonCategory: 'family_reasons'
  });
  assert.equal(inferred.ok, true);
  assert.equal(inferred.requiresConfirmation, true);
  assert.match(inferred.summary, /Leave permission/i);
});

test('leave decisions follow the server-stamped approver roles and forbid self-decision', async () => {
  const { tools } = require('../src/services/bnexusTools');
  const { AbsenceRequest } = require('../src/models');
  const future = shiftDate(4);

  const requestRow = await AbsenceRequest.create({
    schoolId: seeded.schoolId,
    studentId: 'STU1001',
    dates: [future],
    fromDate: future,
    toDate: future,
    type: 'leave',
    requestType: 'leave_permission',
    reasonCategory: 'sick_medical',
    reason: 'Medical appointment',
    status: 'pending_approval',
    requestedBy: 'student',
    requestedById: 'STU1001',
    requestedByName: 'Test Student',
    approverRoles: ['homeroom_teacher', 'academics']
  });

  const directorDenied = await tools.decide_leave(ctxs.director, {
    requestId: String(requestRow._id),
    decision: 'approve'
  });
  assert.equal(directorDenied.ok, false);
  assert.equal(directorDenied.reason, 'denied');

  const registrarDenied = await tools.decide_leave(ctxs.registrar, {
    requestId: String(requestRow._id),
    decision: 'approve'
  });
  assert.equal(registrarDenied.ok, false);
  assert.equal(registrarDenied.reason, 'denied');

  const prepared = await tools.decide_leave(ctxs.teacher, {
    requestId: String(requestRow._id),
    decision: 'approve',
    remarks: 'Approved by homeroom teacher'
  });
  assert.equal(prepared.ok, true);
  assert.equal(prepared.requiresConfirmation, true);

  const stillPending = await AbsenceRequest.findById(requestRow._id).lean();
  assert.equal(stillPending.status, 'pending_approval');

  const committed = await tools.decide_leave(ctxs.teacher, {
    requestId: String(requestRow._id),
    decision: 'approve',
    remarks: 'Approved by homeroom teacher'
  }, { confirmed: true });
  assert.equal(committed.ok, true);

  const decided = await AbsenceRequest.findById(requestRow._id).lean();
  assert.equal(decided.status, 'approved');
  assert.equal(decided.approvedBy, seeded.teacherId);

  // A request whose stamped approvers include the requester still cannot be
  // self-approved. This is the guard, not a normal routing path.
  const selfRequest = await AbsenceRequest.create({
    schoolId: seeded.schoolId,
    studentId: '',
    dates: [future],
    fromDate: future,
    toDate: future,
    type: 'leave',
    requestType: 'staff_leave',
    reason: 'Personal',
    status: 'pending_approval',
    requestedBy: 'academics',
    requestedById: seeded.academicId,
    requestedByName: 'Test Academics',
    staffRequesterId: seeded.academicId,
    approverRoles: ['academics']
  });
  const selfDecision = await tools.decide_leave(ctxs.academics, {
    requestId: String(selfRequest._id),
    decision: 'approve'
  });
  assert.equal(selfDecision.ok, false);
  assert.equal(selfDecision.reason, 'denied');
});

test('curriculum creation is academic-only and uses the subject service', async () => {
  const { tools } = require('../src/services/bnexusTools');
  const { Subject } = require('../src/models');

  const directorDenied = await tools.create_subject(ctxs.director, {
    name: 'Civics',
    gradeLevel: 11
  });
  assert.equal(directorDenied.ok, false);
  assert.equal(directorDenied.reason, 'denied');

  const prepared = await tools.create_subject(ctxs.academics, {
    name: 'Civics',
    gradeLevel: 11
  });
  assert.equal(prepared.ok, true);
  assert.equal(prepared.requiresConfirmation, true);

  const noneYet = await Subject.findOne({ schoolId: seeded.schoolId, name: 'Civics' }).lean();
  assert.equal(noneYet, null);

  const committed = await tools.create_subject(ctxs.academics, {
    name: 'Civics',
    gradeLevel: 11
  }, { confirmed: true });
  assert.equal(committed.ok, true);

  const created = await Subject.findOne({ schoolId: seeded.schoolId, name: 'Civics' }).lean();
  assert.ok(created);
  assert.equal(created.gradeLevel, 11);
});

test('student suspension and restoration are director-only', async () => {
  const { tools } = require('../src/services/bnexusTools');
  const { Student } = require('../src/models');

  const registrarDenied = await tools.set_student_status(ctxs.registrar, {
    studentId: otherClassStudentId,
    action: 'suspend',
    reason: 'not allowed'
  });
  assert.equal(registrarDenied.ok, false);
  assert.equal(registrarDenied.reason, 'denied');

  const prepared = await tools.set_student_status(ctxs.director, {
    studentId: otherClassStudentId,
    action: 'suspend',
    reason: 'Disciplinary case'
  });
  assert.equal(prepared.ok, true);
  assert.equal(prepared.requiresConfirmation, true);

  const stillActive = await Student.findOne({
    schoolId: seeded.schoolId,
    studentId: otherClassStudentId
  }).lean();
  assert.equal(stillActive.isSuspended, false);

  const suspended = await tools.set_student_status(ctxs.director, {
    studentId: otherClassStudentId,
    action: 'suspend',
    reason: 'Disciplinary case'
  }, { confirmed: true });
  assert.equal(suspended.ok, true);

  const suspendedRow = await Student.findOne({
    schoolId: seeded.schoolId,
    studentId: otherClassStudentId
  }).lean();
  assert.equal(suspendedRow.isSuspended, true);
  assert.equal(suspendedRow.status, 'suspended');
  assert.ok(suspendedRow.statusHistory.some((entry) => entry.status === 'suspended'));

  const restored = await tools.set_student_status(ctxs.director, {
    studentId: otherClassStudentId,
    action: 'restore'
  }, { confirmed: true });
  assert.equal(restored.ok, true);

  const restoredRow = await Student.findOne({
    schoolId: seeded.schoolId,
    studentId: otherClassStudentId
  }).lean();
  assert.equal(restoredRow.isSuspended, false);
  assert.equal(restoredRow.status, 'active');
});

test('assignment creation, student submission and teacher grading stay in scope', async () => {
  const { tools } = require('../src/services/bnexusTools');
  const { Assignment, AssignmentSubmission } = require('../src/models');

  const registrarDenied = await tools.create_assignment(ctxs.registrar, {
    title: 'Registrar work',
    gradeLevel: 11,
    section: 'A'
  });
  assert.equal(registrarDenied.ok, false);
  assert.equal(registrarDenied.reason, 'denied');

  const missingTitle = await tools.create_assignment(ctxs.teacher, { gradeLevel: 11, section: 'A' });
  assert.equal(missingTitle.ok, false);
  assert.equal(missingTitle.reason, 'invalid');

  const crossClass = await tools.create_assignment(ctxs.teacher, {
    title: 'Other class work',
    gradeLevel: 10,
    section: 'B'
  });
  assert.equal(crossClass.ok, false);
  assert.equal(crossClass.reason, 'denied');

  const prepared = await tools.create_assignment(ctxs.teacher, {
    title: 'Fractions practice',
    description: 'Complete the worksheet.',
    gradeLevel: 11,
    section: 'A',
    subjectName: 'Mathematics',
    status: 'published'
  });
  assert.equal(prepared.ok, true);
  assert.equal(prepared.requiresConfirmation, true);

  const created = await tools.create_assignment(ctxs.teacher, {
    title: 'Fractions practice',
    description: 'Complete the worksheet.',
    gradeLevel: 11,
    section: 'A',
    subjectName: 'Mathematics',
    status: 'published'
  }, { confirmed: true });
  assert.equal(created.ok, true);

  const assignment = await Assignment.findOne({
    schoolId: seeded.schoolId,
    title: 'Fractions practice'
  }).lean();
  assert.ok(assignment);
  assert.equal(assignment.assignedById, seeded.teacherId);
  assert.equal(String(assignment.subjectId), subjectId);

  const submitPrepared = await tools.submit_assignment(ctxs.student, {
    assignmentId: String(assignment._id),
    content: 'My worked solution.'
  });
  assert.equal(submitPrepared.ok, true);
  assert.equal(submitPrepared.requiresConfirmation, true);

  const submitted = await tools.submit_assignment(ctxs.student, {
    assignmentId: String(assignment._id),
    content: 'My worked solution.'
  }, { confirmed: true });
  assert.equal(submitted.ok, true);

  const submission = await AssignmentSubmission.findOne({
    schoolId: seeded.schoolId,
    assignmentId: assignment._id,
    studentId: 'STU1001'
  }).lean();
  assert.ok(submission);
  assert.equal(submission.status, 'submitted');

  const gradePrepared = await tools.grade_submission(ctxs.teacher, {
    submissionId: String(submission._id),
    score: 92,
    feedback: 'Clear working.'
  });
  assert.equal(gradePrepared.ok, true);
  assert.equal(gradePrepared.requiresConfirmation, true);

  const graded = await tools.grade_submission(ctxs.teacher, {
    submissionId: String(submission._id),
    score: 92,
    feedback: 'Clear working.'
  }, { confirmed: true });
  assert.equal(graded.ok, true);

  const gradedRow = await AssignmentSubmission.findById(submission._id).lean();
  assert.equal(gradedRow.score, 92);
  assert.equal(gradedRow.status, 'graded');

  // A different teacher cannot grade work they did not author.
  const foreign = await tools.grade_submission(ctxs.subjectTeacher, {
    submissionId: String(submission._id),
    score: 50
  });
  assert.equal(foreign.ok, false);
  assert.equal(foreign.reason, 'denied');
});

test('registrar rejects only a real pending application', async () => {
  const { tools } = require('../src/services/bnexusTools');
  const { Registration } = require('../src/models');

  const directorDenied = await tools.reject_application(ctxs.director, {
    registrationId: pendingApplicationId,
    reason: 'Not the registrar'
  });
  assert.equal(directorDenied.ok, false);
  assert.equal(directorDenied.reason, 'denied');

  const noReason = await tools.reject_application(ctxs.registrar, {
    registrationId: pendingApplicationId
  });
  assert.equal(noReason.ok, false);
  assert.equal(noReason.reason, 'invalid');

  const prepared = await tools.reject_application(ctxs.registrar, {
    registrationId: pendingApplicationId,
    reason: 'Documents are missing.'
  });
  assert.equal(prepared.ok, true);
  assert.equal(prepared.requiresConfirmation, true);

  const pending = await Registration.findById(pendingApplicationId).lean();
  assert.equal(pending.status, 'pending');

  const committed = await tools.reject_application(ctxs.registrar, {
    registrationId: pendingApplicationId,
    reason: 'Documents are missing.'
  }, { confirmed: true });
  assert.equal(committed.ok, true);

  const rejected = await Registration.findById(pendingApplicationId).lean();
  assert.equal(rejected.status, 'rejected');
  assert.equal(rejected.rejectionReason, 'Documents are missing.');
});

test('profile and contact updates validate input and stay with the right role', async () => {
  const { tools } = require('../src/services/bnexusTools');
  const { Student, Admin } = require('../src/models');

  const studentPrepared = await tools.update_my_profile(ctxs.student, {
    firstName: 'Test',
    lastName: 'Student'
  });
  assert.equal(studentPrepared.ok, true);
  assert.equal(studentPrepared.requiresConfirmation, true);

  const badEmail = await tools.update_student_contact(ctxs.registrar, {
    studentId: 'STU1001',
    email: 'not-an-email'
  });
  assert.equal(badEmail.ok, false);
  assert.equal(badEmail.reason, 'invalid');

  const teacherDenied = await tools.update_student_contact(ctxs.teacher, {
    studentId: 'STU1001',
    phone: '+251911000000'
  });
  assert.equal(teacherDenied.ok, false);
  assert.equal(teacherDenied.reason, 'denied');

  const prepared = await tools.update_student_contact(ctxs.registrar, {
    studentId: 'STU1001',
    email: 'student@gmail.com'
  });
  assert.equal(prepared.ok, true);
  assert.equal(prepared.requiresConfirmation, true);

  const committed = await tools.update_student_contact(ctxs.registrar, {
    studentId: 'STU1001',
    email: 'student@gmail.com'
  }, { confirmed: true });
  assert.equal(committed.ok, true);

  const student = await Student.findOne({
    schoolId: seeded.schoolId,
    studentId: 'STU1001'
  }).lean();
  assert.equal(student.email, 'student@gmail.com');

  // A staff profile update may change only one field; it must not erase the
  // display name when the user only asked to update their phone.
  const partialProfile = await tools.update_my_profile(ctxs.teacher, {
    phone: '+251911000000'
  });
  assert.equal(partialProfile.ok, true);
  assert.equal(partialProfile.requiresConfirmation, true);

  const committedProfile = await tools.update_my_profile(ctxs.teacher, {
    phone: '+251911000000'
  }, { confirmed: true });
  assert.equal(committedProfile.ok, true);

  const teacher = await Admin.findById(seeded.teacherId).lean();
  assert.equal(teacher.fullName, 'Test Teacher');
  assert.equal(teacher.phone, '+251911000000');
});

test('read tools still work alongside the action layer', async () => {
  const { tools } = require('../src/services/bnexusTools');

  const marks = await tools.self_marks(ctxs.student);
  assert.equal(marks.ok, true);
  assert.equal(marks.tool, 'self_marks');

  const performance = await tools.school_performance(ctxs.director);
  assert.equal(performance.ok, true);
  assert.equal(performance.tool, 'school_performance');
  // A breakdown object (e.g. {count, male, female}) must never reach a stats
  // value or table cell: React cannot render it and the whole chat page crashes.
  assert.doesNotMatch(performance.summary, /\[object Object\]/);
  for (const block of performance.blocks || []) {
    if (block.type === 'stats') {
      for (const item of block.items || []) {
        assert.ok(item.value == null || ['string', 'number', 'boolean'].includes(typeof item.value),
          `stat "${item.label}" must be a primitive, got ${typeof item.value}`);
      }
    }
    if (block.type === 'table') {
      for (const row of block.rows || []) {
        for (const cell of row) {
          assert.ok(cell == null || ['string', 'number', 'boolean'].includes(typeof cell),
            `table cell must be a primitive, got ${typeof cell}`);
        }
      }
    }
  }

  const quality = await tools.data_quality(ctxs.registrar);
  assert.equal(quality.ok, true);
  assert.equal(quality.tool, 'data_quality');

  const teacherClass = await tools.my_class(ctxs.teacher);
  assert.equal(teacherClass.ok, true);
  assert.equal(teacherClass.tool, 'my_class');
});
