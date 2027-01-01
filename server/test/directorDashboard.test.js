const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { startServer, closeServer, request, login } = require('./helpers');

let ctx;
let models;
let director;
let teacher;
let destinationSchoolId;
let otherSchoolId;

function dateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function daysFromToday(offset) {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return date;
}

before(async () => {
  ctx = await startServer();
  models = require('../src/models');
  const {
    School, Admin, Student, Attendance, AbsenceRequest,
    TransferRequest, ReportCardPrintRequest, Exam, AuditLog
  } = models;

  const schoolId = ctx.seeded.schoolId;
  const {
    directorId, teacherId, academicId, registrarId, cafeteriaId
  } = ctx.seeded;

  director = await login('admin', { schoolId });
  teacher = await login('teacher', { schoolId });
  assert.equal(director.status, 200, JSON.stringify(director.data));
  assert.equal(teacher.status, 200, JSON.stringify(teacher.data));

  const destination = await School.create({ name: 'Northfield Academy' });
  destinationSchoolId = String(destination._id);
  const otherSchool = await School.create({ name: 'Elsewhere High' });
  otherSchoolId = String(otherSchool._id);

  await Admin.create({
    schoolId: destination._id,
    username: 'director',
    fullName: 'Northfield Director',
    passwordHash: await bcrypt.hash('director123', 10),
    role: 'admin'
  });
  await Admin.create({
    schoolId: otherSchool._id,
    username: 'director',
    fullName: 'Other Director',
    passwordHash: await bcrypt.hash('director123', 10),
    role: 'admin'
  });

  // Five enrolled students in the current school, including one suspended
  // student and one high-risk student. A sixth student belongs to another school.
  await Student.create({
    schoolId,
    studentId: 'STU2001',
    firstName: 'Hana',
    lastName: 'Bekele',
    grade: 10,
    section: 'A'
  });
  await Student.create({
    schoolId,
    studentId: 'STU2002',
    firstName: 'Mika',
    lastName: 'Tesfaye',
    grade: 10,
    section: 'B',
    status: 'suspended',
    isSuspended: true
  });
  await Student.create({
    schoolId,
    studentId: 'STU2003',
    firstName: 'Nahom',
    lastName: 'Girma',
    grade: 10,
    section: 'A',
    riskLevel: 'High Risk'
  });
  await Student.create({
    schoolId,
    studentId: 'STU2004',
    firstName: 'Sara',
    lastName: 'Kebede',
    grade: 12,
    section: 'A'
  });
  await Student.create({
    schoolId: otherSchool._id,
    studentId: 'STU2005',
    firstName: 'Other',
    lastName: 'Student',
    grade: 12,
    section: 'A'
  });

  const today = dateKey();
  const yesterday = dateKey(daysFromToday(-1));

  // Today's register is complete enough to exercise every status bucket. The
  // yesterday row and the other-school row must not affect today's counts.
  await Attendance.create({ schoolId, studentId: 'STU1001', date: today, status: 'present' });
  await Attendance.create({ schoolId, studentId: 'STU2001', date: today, status: 'late' });
  await Attendance.create({ schoolId, studentId: 'STU2002', date: today, status: 'absent' });
  await Attendance.create({ schoolId, studentId: 'STU2003', date: today, status: 'excused' });
  await Attendance.create({ schoolId, studentId: 'STU2004', date: today, status: 'granted_leave' });
  await Attendance.create({ schoolId, studentId: 'STU1001', date: yesterday, status: 'absent' });
  await Attendance.create({ schoolId: otherSchool._id, studentId: 'STU2005', date: today, status: 'present' });

  // Actionable staff leave, a director's own request (never self-approved), an
  // already-decided request and another school's request.
  await AbsenceRequest.create({
    schoolId,
    studentId: '',
    dates: [today],
    fromDate: today,
    toDate: today,
    type: 'leave',
    reason: 'Medical appointment',
    status: 'pending_approval',
    requestedBy: 'registrar',
    requestedById: registrarId,
    requestedByName: 'Test Registrar',
    staffRequesterId: registrarId,
    approverRoles: ['academics', 'admin']
  });
  await AbsenceRequest.create({
    schoolId,
    studentId: '',
    dates: [today],
    fromDate: today,
    toDate: today,
    type: 'leave',
    reason: 'Director personal day',
    status: 'pending_approval',
    requestedBy: 'admin',
    requestedById: directorId,
    requestedByName: 'Test Director',
    staffRequesterId: directorId,
    approverRoles: ['academics', 'admin']
  });
  await AbsenceRequest.create({
    schoolId,
    studentId: '',
    dates: [today],
    fromDate: today,
    toDate: today,
    type: 'leave',
    reason: 'Already handled',
    status: 'approved',
    requestedBy: 'academics',
    requestedById: academicId,
    requestedByName: 'Test Academics',
    staffRequesterId: academicId,
    approverRoles: ['admin']
  });
  await AbsenceRequest.create({
    schoolId: otherSchool._id,
    studentId: '',
    dates: [today],
    fromDate: today,
    toDate: today,
    type: 'leave',
    reason: 'Other school leave',
    status: 'pending_approval',
    requestedBy: 'registrar',
    requestedById: 'other-registrar',
    requestedByName: 'Other Registrar',
    staffRequesterId: 'other-registrar',
    approverRoles: ['admin']
  });

  // One pending release for this school, one already released row, and one
  // pending row where this school is only the destination.
  await TransferRequest.create({
    sourceSchoolId: schoolId,
    destinationSchoolId,
    studentId: 'STU2001',
    studentName: 'Hana Bekele',
    grade: 10,
    reason: 'Family relocation',
    status: 'pending',
    requestedBy: 'registrar',
    requestedByName: 'Test Registrar'
  });
  await TransferRequest.create({
    sourceSchoolId: schoolId,
    destinationSchoolId,
    studentId: 'STU2004',
    studentName: 'Sara Kebede',
    grade: 12,
    reason: 'Completed release',
    status: 'released',
    requestedBy: 'registrar',
    requestedByName: 'Test Registrar'
  });
  await TransferRequest.create({
    sourceSchoolId: otherSchool._id,
    destinationSchoolId: schoolId,
    studentId: 'STU2005',
    studentName: 'Other Student',
    grade: 12,
    reason: 'Incoming only',
    status: 'pending',
    requestedBy: 'registrar',
    requestedByName: 'Other Registrar'
  });

  // One pending print request, one filed by the director (which must not be
  // counted as self-approval), and one already approved.
  await ReportCardPrintRequest.create({
    schoolId,
    requesterId: registrarId,
    requesterName: 'Test Registrar',
    requesterRole: 'registrar',
    scope: 'class',
    grade: 10,
    section: 'A',
    academicYear: '2025/26',
    reason: 'Parent conference copies',
    status: 'pending'
  });
  await ReportCardPrintRequest.create({
    schoolId,
    requesterId: directorId,
    requesterName: 'Test Director',
    requesterRole: 'admin',
    scope: 'card',
    grade: 10,
    reason: 'Director copy',
    status: 'pending'
  });
  await ReportCardPrintRequest.create({
    schoolId,
    requesterId: cafeteriaId,
    requesterName: 'Test Cafeteria',
    requesterRole: 'cafeteria_manager',
    scope: 'class',
    grade: 11,
    section: 'A',
    reason: 'Already approved',
    status: 'approved'
  });

  // Upcoming exams only: a future exam, a past exam and a closed future exam.
  await Exam.create({
    schoolId,
    title: 'Biology Midterm',
    gradeLevel: 10,
    status: 'pending',
    createdBy: directorId,
    scheduledStart: daysFromToday(2)
  });
  await Exam.create({
    schoolId,
    title: 'Past Mathematics Paper',
    gradeLevel: 11,
    status: 'closed',
    createdBy: directorId,
    scheduledStart: daysFromToday(-2)
  });
  await Exam.create({
    schoolId,
    title: 'Closed Future Paper',
    gradeLevel: 12,
    status: 'closed',
    createdBy: directorId,
    scheduledStart: daysFromToday(3)
  });

  for (let index = 0; index < 7; index += 1) {
    await AuditLog.create({
      schoolId,
      actorType: index === 0 ? 'admin' : 'system',
      actorId: index === 0 ? directorId : '',
      action: `director_test_event_${index}`,
      targetType: 'student',
      targetId: 'STU2001',
      createdAt: new Date(Date.now() - index * 1000)
    });
  }
  await AuditLog.create({
    schoolId: otherSchool._id,
    actorType: 'admin',
    action: 'other_school_event',
    targetType: 'student',
    targetId: 'STU2005',
    createdAt: new Date()
  });

  assert.ok(ctx, 'test server started');
});

after(async () => {
  await closeServer();
});

test('the director receives real school-wide counts, queues and today\'s register', async () => {
  const response = await request('GET', '/api/admin/dashboard', { cookie: director.cookie });
  assert.equal(response.status, 200, JSON.stringify(response.data));
  assert.ok(response.data.director, 'director block is present');

  const overview = response.data.director;
  assert.equal(overview.schoolDay, dateKey());
  assert.equal(response.data.students, 5);
  assert.equal(response.data.subjects, 0);
  assert.equal(response.data.marks, 0);
  assert.equal(response.data.exams, 3);
  assert.equal(response.data.role, 'admin');
  assert.equal(overview.metrics.students, 5);
  assert.equal(overview.metrics.suspendedStudents, 1);
  assert.equal(overview.metrics.atRiskStudents, 1);
  assert.equal(overview.metrics.staff, 5);

  assert.equal(overview.attendance.recorded, 5);
  assert.equal(overview.attendance.present, 1);
  assert.equal(overview.attendance.late, 1);
  assert.equal(overview.attendance.absent, 1);
  assert.equal(overview.attendance.excused, 1);
  assert.equal(overview.attendance.leave, 1);
  assert.equal(overview.attendance.rate, 40);

  assert.deepEqual(overview.enrollmentByGrade, [
    { grade: 10, students: 3 },
    { grade: 11, students: 1 },
    { grade: 12, students: 1 }
  ]);

  assert.equal(overview.queues.total, 3);
  assert.equal(overview.queues.leave.count, 1);
  assert.equal(overview.queues.leave.items[0].name, 'Test Registrar');
  assert.equal(overview.queues.leave.items[0].type, 'leave');
  assert.equal(overview.queues.transfers.count, 1);
  assert.equal(overview.queues.transfers.items[0].studentName, 'Hana Bekele');
  assert.equal(overview.queues.transfers.items[0].destinationName, 'Northfield Academy');
  assert.equal(overview.queues.printRequests.count, 1);
  assert.equal(overview.queues.printRequests.items[0].requesterName, 'Test Registrar');

  assert.equal(overview.upcomingExams.length, 1);
  assert.equal(overview.upcomingExams[0].title, 'Biology Midterm');

  assert.ok(overview.recentActivity.length <= 6);
  assert.equal(overview.recentActivity.length, 6);
  assert.equal(overview.recentActivity[0].action, 'director_test_event_0');
  assert.equal(overview.recentActivity[0].actorName, 'Test Director');
  assert.equal(overview.recentActivity[0].details, undefined);
  assert.ok(!overview.recentActivity.some((entry) => entry.action === 'other_school_event'));
  assert.equal(response.data.analysis.markCount, 0);
  assert.deepEqual(response.data.analysis.topSchool, []);
});

test('the director block never includes another school\'s records', async () => {
  const response = await request('GET', '/api/admin/dashboard', { cookie: director.cookie });
  const overview = response.data.director;
  const serialized = JSON.stringify(overview);

  assert.ok(!serialized.includes('Other Student'));
  assert.ok(!serialized.includes('Other Registrar'));
  assert.ok(!serialized.includes('other_school_event'));
  assert.ok(!serialized.includes('Other Director'));
});

test('the director never sees their own leave or print request as an actionable item', async () => {
  const response = await request('GET', '/api/admin/dashboard', { cookie: director.cookie });
  const { queues } = response.data.director;

  assert.ok(!queues.leave.items.some((item) => item.name === 'Test Director'));
  assert.ok(!queues.printRequests.items.some((item) => item.requesterName === 'Test Director'));
  assert.equal(queues.leave.count, 1);
  assert.equal(queues.printRequests.count, 1);
});

test('a homeroom teacher still gets the original dashboard without director data', async () => {
  const response = await request('GET', '/api/admin/dashboard', { cookie: teacher.cookie });
  assert.equal(response.status, 200, JSON.stringify(response.data));
  assert.equal(response.data.director, undefined);
  assert.equal(response.data.students, 5);
  assert.equal(response.data.role, 'homeroom_teacher');
});

test('a student cannot read the staff dashboard', async () => {
  const student = await login('student', { schoolId: ctx.seeded.schoolId });
  assert.equal(student.status, 200, JSON.stringify(student.data));
  const response = await request('GET', '/api/admin/dashboard', { cookie: student.cookie });
  assert.equal(response.status, 403);
  assert.ok(!JSON.stringify(response.data).includes('Northfield Academy'));
});

test('an anonymous caller cannot read the director overview', async () => {
  const response = await request('GET', '/api/admin/dashboard');
  assert.equal(response.status, 401);
  assert.ok(!JSON.stringify(response.data).includes('Northfield Academy'));
});

test('the director response omits raw storage paths and private exam fields', async () => {
  const response = await request('GET', '/api/admin/dashboard', { cookie: director.cookie });
  const serialized = JSON.stringify(response.data);
  assert.ok(!serialized.includes('filePath'));
  assert.ok(!serialized.includes('/uploads/absence'));
  assert.ok(!serialized.includes('entryPassword'));
  assert.ok(!serialized.includes('examPassword'));
});

test('a school with no operations returns empty queues instead of invented numbers', async () => {
  const destinationDirector = await login('admin', { schoolId: destinationSchoolId });
  assert.equal(destinationDirector.status, 200, JSON.stringify(destinationDirector.data));

  const response = await request('GET', '/api/admin/dashboard', { cookie: destinationDirector.cookie });
  assert.equal(response.status, 200, JSON.stringify(response.data));
  const overview = response.data.director;

  assert.ok(overview, 'empty director block is still present');
  assert.equal(overview.schoolDay, dateKey());
  assert.equal(overview.metrics.students, 0);
  assert.equal(overview.metrics.staff, 1);
  assert.equal(overview.metrics.atRiskStudents, 0);
  assert.equal(overview.attendance.recorded, 0);
  assert.equal(overview.attendance.rate, null);
  assert.deepEqual(overview.enrollmentByGrade, []);
  assert.equal(overview.queues.total, 0);
  assert.deepEqual(overview.queues.leave.items, []);
  assert.deepEqual(overview.queues.transfers.items, []);
  assert.deepEqual(overview.queues.printRequests.items, []);
  assert.deepEqual(overview.upcomingExams, []);
  assert.deepEqual(overview.recentActivity, []);
});

test('the director block follows the live database role, not the JWT role', async () => {
  const { Admin } = models;
  try {
    await Admin.updateOne({ _id: ctx.seeded.directorId }, { role: 'homeroom_teacher' });
    const response = await request('GET', '/api/admin/dashboard', { cookie: director.cookie });
    assert.equal(response.status, 200, JSON.stringify(response.data));
    assert.equal(response.data.director, undefined);
  } finally {
    await Admin.updateOne({ _id: ctx.seeded.directorId }, { role: 'admin' });
  }
});
