const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { startServer, closeServer, login, request } = require('./helpers');

let seeded;
let studentCtx;
let teacherCtx;
let registrarCtx;
let directorCtx;
let director2Cookie;
let studentCookie;

function dateAfter(days) {
  return new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
}

async function loginAs(schoolId, username, password) {
  return request('POST', '/api/auth/login', { body: { schoolId, username, password } });
}

before(async () => {
  seeded = (await startServer()).seeded;
  const {
    Subject, TeacherAssignment, TimetableEntry, Assignment, AssignmentSubmission,
    SchoolEvent, Registration, AbsenceRequest, Attendance, ReportCard, Admin
  } = require('../src/models');
  const { buildUserContext } = require('../src/services/bnexusContext');

  const subject = await Subject.create({ schoolId: seeded.schoolId, name: 'Mathematics', gradeLevel: 11 });
  await TeacherAssignment.create({ schoolId: seeded.schoolId, adminId: seeded.teacherId, assignmentType: 'homeroom', gradeLevel: 11, section: 'A' });
  await TeacherAssignment.create({ schoolId: seeded.schoolId, adminId: seeded.teacherId, assignmentType: 'subject', subjectId: subject._id, gradeLevel: 11, section: 'A' });

  await TimetableEntry.create([
    { schoolId: seeded.schoolId, academicYearId: seeded.currentYearId, gradeLevel: 11, section: 'A', day: 1, period: 1, startTime: '08:00', endTime: '08:45', subjectId: subject._id, subjectName: 'Mathematics', teacherId: seeded.teacherId, teacherName: 'Test Teacher', room: 'R1' },
    { schoolId: seeded.schoolId, academicYearId: seeded.currentYearId, gradeLevel: 11, section: 'A', day: 2, period: 2, startTime: '08:50', endTime: '09:35', subjectId: subject._id, subjectName: 'Mathematics', teacherId: seeded.teacherId, teacherName: 'Test Teacher', room: 'R1' }
  ]);

  const pendingAssignment = await Assignment.create({
    schoolId: seeded.schoolId, title: 'Algebra worksheet', subjectId: subject._id, subjectName: 'Mathematics',
    gradeLevel: 11, section: 'A', dueDate: new Date(Date.now() + 3 * 86400000), status: 'published'
  });
  const overdueAssignment = await Assignment.create({
    schoolId: seeded.schoolId, title: 'Geometry revision', subjectId: subject._id, subjectName: 'Mathematics',
    gradeLevel: 11, section: 'A', dueDate: new Date(Date.now() - 2 * 86400000), status: 'published'
  });
  await AssignmentSubmission.create({
    schoolId: seeded.schoolId, assignmentId: overdueAssignment._id, studentId: seeded.studentId,
    studentName: 'Test Student', status: 'submitted'
  });
  void pendingAssignment;

  await SchoolEvent.create([
    { schoolId: seeded.schoolId, title: 'Student assembly', date: dateAfter(4), endDate: dateAfter(4), time: '09:00', status: 'published', audience: { roles: ['students'], grades: [], sections: [], streams: [], staffRoles: [] } },
    { schoolId: seeded.schoolId, title: 'Staff briefing', date: dateAfter(5), endDate: dateAfter(5), time: '16:00', status: 'published', audience: { roles: ['staff'], grades: [], sections: [], streams: [], staffRoles: [] } }
  ]);

  await Registration.create({
    schoolId: seeded.schoolId, status: 'pending', applicationNumber: 'APP-001',
    studentInfo: { fullName: 'Applicant One', faydaIdPath: '/docs/id.pdf', photoPath: '', previousReportCardPath: '' },
    grade: 9, section: 'A', submittedAt: new Date(), payment: { required: false, verified: false },
    outstandingRequirements: ['Fayda ID']
  });
  await Registration.create({
    schoolId: seeded.schoolId, status: 'incomplete', applicationNumber: 'APP-002',
    studentInfo: { fullName: 'Applicant Two' }, grade: 9, section: 'A'
  });

  await AbsenceRequest.create({
    schoolId: seeded.schoolId, studentId: seeded.studentId, dates: [dateAfter(2)], fromDate: dateAfter(2), toDate: dateAfter(2),
    type: 'leave', requestType: 'leave_permission', reason: 'Family event', status: 'pending_approval',
    requestedBy: 'student', approverRoles: ['homeroom_teacher', 'academics']
  });

  await Attendance.create([
    { schoolId: seeded.schoolId, studentId: seeded.studentId, date: dateAfter(-1), status: 'present' },
    { schoolId: seeded.schoolId, studentId: seeded.studentId, date: dateAfter(-2), status: 'present' },
    { schoolId: seeded.schoolId, studentId: seeded.studentId, date: dateAfter(-3), status: 'absent' }
  ]);

  await ReportCard.create({
    schoolId: seeded.schoolId, studentId: seeded.studentId, studentName: 'Test Student', grade: 11, section: 'A',
    academicYear: '2025/2026', status: 'published', overallAverage: 82, result: 'Passed', rank: 3,
    subjects: [{ subjectId: subject._id, name: 'Mathematics', sem1: 80, sem2: 84, average: 82, passMark: 75, passed: true }]
  });

  await Admin.create({
    schoolId: seeded.schoolId, username: 'director2', fullName: 'Second Director',
    passwordHash: await bcrypt.hash('director123', 10), role: 'admin'
  });

  const studentPayload = { portal: 'student', school_id: seeded.schoolId, student_id: seeded.studentId };
  const teacherPayload = { portal: 'admin', school_id: seeded.schoolId, admin_id: seeded.teacherId };
  const registrarPayload = { portal: 'admin', school_id: seeded.schoolId, admin_id: seeded.registrarId };
  const directorPayload = { portal: 'admin', school_id: seeded.schoolId, admin_id: seeded.directorId };
  studentCtx = await buildUserContext(studentPayload);
  teacherCtx = await buildUserContext(teacherPayload);
  registrarCtx = await buildUserContext(registrarPayload);
  directorCtx = await buildUserContext(directorPayload);

  studentCookie = (await login('student', { schoolId: seeded.schoolId })).cookie;
  director2Cookie = (await loginAs(seeded.schoolId, 'director2', 'director123')).cookie;
});

after(async () => {
  await closeServer();
});

test('deterministic router understands the new student and staff intents', () => {
  const { routeIntent } = require('../src/services/bnexusRouter');
  assert.equal(routeIntent('Show my timetable.', studentCtx).tool, 'self_timetable');
  assert.equal(routeIntent('What assignments do I still need to do?', studentCtx).tool, 'self_assignments');
  assert.equal(routeIntent('Show my published report card.', studentCtx).tool, 'self_report_card');
  assert.equal(routeIntent('Show the applications waiting for review and missing documents.', registrarCtx).tool, 'pending_applications');
  assert.equal(routeIntent('Are we ready to promote students this year?', directorCtx).tool, 'promotion_readiness');
  assert.equal(routeIntent('What is the status of the current academic year?', directorCtx).tool, 'academic_year_status');
});

test('student timetable and assignments use the real class data', async () => {
  const { tools } = require('../src/services/bnexusTools');
  const timetable = await tools.self_timetable(studentCtx);
  assert.equal(timetable.ok, true);
  assert.match(timetable.summary, /2 lessons this week/i);

  const assignments = await tools.self_assignments(studentCtx);
  assert.equal(assignments.ok, true);
  assert.match(assignments.summary, /1 overdue/i);
  const table = assignments.blocks.find((b) => b.type === 'table');
  assert.ok(table.rows.some((row) => row[0] === 'Geometry revision' && row[3] === 'Overdue'));
});

test('upcoming events respect the audience for students and staff', async () => {
  const { tools } = require('../src/services/bnexusTools');
  const studentEvents = await tools.upcoming_events(studentCtx);
  assert.match(studentEvents.summary, /Student assembly/);
  const studentTable = studentEvents.blocks.find((b) => b.type === 'table');
  assert.ok(studentTable.rows.some((row) => row[2] === 'Student assembly'));
  assert.ok(!studentTable.rows.some((row) => row[2] === 'Staff briefing'));

  const directorEvents = await tools.upcoming_events(directorCtx);
  const directorTable = directorEvents.blocks.find((b) => b.type === 'table');
  assert.ok(directorTable.rows.some((row) => row[2] === 'Staff briefing'));
});

test('homeroom teacher sees the class leave queue they own', async () => {
  const { tools } = require('../src/services/bnexusTools');
  const leave = await tools.leave_requests(teacherCtx);
  assert.equal(leave.ok, true);
  assert.match(leave.summary, /1 request\(s\) waiting for your decision/i);
  const table = leave.blocks.find((b) => b.type === 'table');
  assert.ok(table.rows.some((row) => row[0] === 'Test Student'));
});

test('registrar admissions counts are complete and use the applicant full name', async () => {
  const { tools } = require('../src/services/bnexusTools');
  const apps = await tools.pending_applications(registrarCtx);
  assert.equal(apps.ok, true);
  assert.match(apps.summary, /1 application\(s\) awaiting review/i);
  const table = apps.blocks.find((b) => b.type === 'table');
  assert.ok(table.rows.some((row) => row[0] === 'Applicant One' && row[5].includes('photo') && row[5].includes('Fayda ID')));
  assert.ok(!table.rows.some((row) => row[0] === 'Applicant One' && row[5].includes('payment')));
});

test('director school report combines performance and operations; other roles are denied', async () => {
  const { tools } = require('../src/services/bnexusTools');
  const report = await tools.school_report(directorCtx);
  assert.equal(report.ok, true);
  assert.match(report.summary, /active students/i);
  assert.match(report.summary, /1 application\(s\)/i);
  const denied = await tools.school_report(registrarCtx);
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, 'denied');
});

test('proactive insights endpoint returns role-scoped items', async () => {
  const res = await request('POST', '/api/bnexus', { cookie: studentCookie, body: { action: 'insights' } });
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.data.items));
  assert.ok(res.data.items.length >= 2);
  assert.ok(res.data.items.some((it) => it.id === 'self-assignments'));
  assert.ok(res.data.items.some((it) => it.id === 'upcoming-events'));
});

test('a confirmation prepared by one user cannot be executed by another', async () => {
  const director = await login('director', { schoolId: seeded.schoolId });
  const first = await request('POST', '/api/bnexus', {
    cookie: director.cookie,
    body: { action: 'chat', message: 'Prepare an export of all students.' }
  });
  assert.equal(first.status, 200);
  assert.ok(first.data.pendingConfirmation && first.data.pendingConfirmation.id);

  const stolen = await request('POST', '/api/bnexus', {
    cookie: director2Cookie,
    body: { action: 'chat', message: 'Prepare an export of all students.', confirmId: first.data.pendingConfirmation.id }
  });
  assert.equal(stolen.status, 200);
  assert.match(stolen.data.reply, /expired/i);
});

test('new tools are advertised only to the roles that can run them', () => {
  const { availableTools } = require('../src/services/bnexusTools');
  const studentTools = availableTools(studentCtx).map((t) => t.tool);
  assert.ok(studentTools.includes('self_timetable'));
  assert.ok(!studentTools.includes('school_report'));

  const registrarTools = availableTools(registrarCtx).map((t) => t.tool);
  assert.ok(registrarTools.includes('pending_applications'));
  assert.ok(!registrarTools.includes('promotion_readiness'));

  const directorTools = availableTools(directorCtx).map((t) => t.tool);
  assert.ok(directorTools.includes('school_report'));
  assert.ok(directorTools.includes('promotion_readiness'));
});

test('student search summaries and tables carry names, not just a count', async () => {
  const { tools } = require('../src/services/bnexusTools');
  const r = await tools.search_students(registrarCtx, { grade: 11 });
  assert.equal(r.ok, true);
  assert.match(r.summary, /Test Student/);
  const table = r.blocks.find((b) => b.type === 'table');
  assert.ok(table.rows.some((row) => row[1] === 'Test Student'));
});

test('narration data flattens table rows the UI already shows', () => {
  const { joinData, renderBlocks } = require('../src/services/bnexusEngine');
  const text = joinData('Found 1 student(s).', [{
    type: 'table', title: 'Students', columns: ['ID', 'Name'], rows: [['STU1001', 'Test Student']]
  }]);
  assert.match(text, /Found 1 student/);
  assert.match(text, /STU1001 \| Test Student/);
  assert.match(renderBlocks([{ type: 'stats', items: [{ label: 'Students', value: 1 }] }]), /Students: 1/);
});

test('user identity questions are answered from the verified session', () => {
  const { answerSelfIdentity } = require('../src/services/bnexusIdentity');
  const student = answerSelfIdentity('Who am I?', studentCtx);
  assert.match(student, /Test Student/);
  assert.match(student, /STU1001/);
  assert.match(student, /Grade 11/);
  const director = answerSelfIdentity('What is my role here?', directorCtx);
  assert.match(director, /Test Director/);
  assert.match(director, /Director/);
  assert.equal(answerSelfIdentity('Who created you?', directorCtx), null);
});
