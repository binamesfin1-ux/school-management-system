const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { startServer, closeServer, request, login, baseUrl } = require('./helpers');

// The attendance workspace is one set of records with three role-specific
// readings of it. These tests deliberately exercise the boundaries: the director
// is read-only, the academic coordinator validates reporting but cannot record,
// and a homeroom teacher sees only their assigned class. They also pin the rules
// that are easy to regress: missing registers are not absences, a correction is
// audited instead of overwritten, and re-saving a register does not re-notify a
// family.

let ctx;
let TeacherAssignment;
let Attendance;
let AttendanceNotice;
let Student;
let Parent;
let teacherCookie;
let directorCookie;
let academicCookie;

const DAY = '2026-04-06';
const RANGE = { from: '2026-04-01', to: '2026-04-10' };

before(async () => {
  ctx = await startServer();
  ({
    TeacherAssignment, Attendance, AttendanceNotice, Student, Parent
  } = require('../src/models'));

  await TeacherAssignment.create({
    schoolId: ctx.seeded.schoolId,
    adminId: ctx.seeded.teacherId,
    assignmentType: 'homeroom',
    gradeLevel: 11,
    section: 'A'
  });

  await Student.create({
    schoolId: ctx.seeded.schoolId,
    studentId: 'ATTW02',
    firstName: 'Second',
    lastName: 'Student',
    grade: 11,
    section: 'A'
  });
  await Student.create({
    schoolId: ctx.seeded.schoolId,
    studentId: 'ATTW03',
    firstName: 'Other',
    lastName: 'Class',
    grade: 12,
    section: 'B'
  });

  const parent = await Parent.create({
    schoolId: ctx.seeded.schoolId,
    username: 'attendance_parent',
    fullName: 'Attendance Parent',
    passwordHash: await bcrypt.hash('parent123', 10),
    studentIds: [ctx.seeded.studentId, 'ATTW02'],
    mustChangePassword: false
  });
  assert.ok(parent._id);

  const [teacher, director, academic] = await Promise.all([
    login('teacher', { schoolId: ctx.seeded.schoolId }),
    login('director', { schoolId: ctx.seeded.schoolId }),
    login('academics', { schoolId: ctx.seeded.schoolId })
  ]);
  assert.equal(teacher.status, 200, JSON.stringify(teacher.data));
  assert.equal(director.status, 200, JSON.stringify(director.data));
  assert.equal(academic.status, 200, JSON.stringify(academic.data));
  teacherCookie = teacher.cookie;
  directorCookie = director.cookie;
  academicCookie = academic.cookie;
});

after(async () => {
  await closeServer();
});

function overview(query = {}) {
  const params = new URLSearchParams({ date: DAY, ...RANGE, ...query });
  return request('GET', `/api/attendance/overview?${params}`, { cookie: academicCookie });
}

async function mark(cookie, records) {
  return request('POST', '/api/features/attendance/mark', {
    cookie,
    body: { date: DAY, records }
  });
}

test('the academic coordinator can read reporting but cannot record attendance', async () => {
  const res = await overview();
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.filters.date, DAY);
  assert.ok(res.data.summary.classes.total >= 2);
  assert.ok(res.data.options.grades.includes(11));
  assert.ok(res.data.options.grades.includes(12));
  assert.ok(res.data.options.sectionsByGrade['11'].includes('A'));

  const options = await request('GET', '/api/attendance/options', { cookie: academicCookie });
  assert.equal(options.status, 200, JSON.stringify(options.data));
  assert.equal(options.data.statuses.includes('approved_absence'), true);

  const write = await mark(academicCookie, [
    { studentId: ctx.seeded.studentId, status: 'present' }
  ]);
  assert.equal(write.status, 403, JSON.stringify(write.data));
  assert.equal(write.data.error.includes('attendance.record'), true);
});

test('the director reads the school register but cannot write attendance', async () => {
  const read = await request(
    'GET',
    `/api/features/attendance/class?date=${DAY}&grade=11&section=A`,
    { cookie: directorCookie }
  );
  assert.equal(read.status, 200, JSON.stringify(read.data));
  assert.equal(read.data.readOnly, true);
  assert.equal(read.data.canMark, undefined);
  assert.ok(read.data.students.every(student => student.canMark === false));

  const write = await mark(directorCookie, [
    { studentId: ctx.seeded.studentId, status: 'absent' }
  ]);
  assert.equal(write.status, 403);

  const overviewRes = await request(
    'GET',
    `/api/attendance/overview?date=${DAY}&from=${RANGE.from}&to=${RANGE.to}`,
    { cookie: directorCookie }
  );
  assert.equal(overviewRes.status, 200, JSON.stringify(overviewRes.data));
});

test('missing registers are reported as missing, never as absence', async () => {
  // Only one of the two Grade 11 A students has a record. The class is partial.
  // Grade 12 B has no register at all and must appear as a missing register.
  const saved = await mark(teacherCookie, [
    { studentId: ctx.seeded.studentId, status: 'present' }
  ]);
  assert.equal(saved.status, 200, JSON.stringify(saved.data));

  const res = await overview();
  assert.equal(res.status, 200, JSON.stringify(res.data));

  const grade11 = res.data.classes.find(row => row.grade === 11 && row.section === 'A');
  assert.equal(grade11.expected, 2);
  assert.equal(grade11.recorded, 1);
  assert.equal(grade11.absent, 0, 'an unrecorded student is not absent');
  assert.equal(grade11.reportingStatus, 'partial');

  const grade12 = res.data.classes.find(row => row.grade === 12 && row.section === 'B');
  assert.equal(grade12.recorded, 0);
  assert.equal(grade12.reportingStatus, 'missing');
  assert.equal(grade12.absent, 0);
  assert.ok(res.data.summary.classes.missing >= 1);
  assert.ok(res.data.exceptions.missingClasses.some(row => row.grade === 12 && row.section === 'B'));

  // The trend contains only the day that actually has a register. There is no
  // zero-rate point for 7 April just because nobody recorded anything.
  assert.deepEqual(res.data.trend.daily.map(row => row.date), [DAY]);
  assert.equal(res.data.trend.daily[0].absent, 0);
});

test('a homeroom teacher is scoped to assigned classes and student history', async () => {
  const own = await request(
    'GET',
    `/api/features/attendance/class?date=${DAY}&grade=11&section=A`,
    { cookie: teacherCookie }
  );
  assert.equal(own.status, 200, JSON.stringify(own.data));
  assert.equal(own.data.readOnly, false);
  assert.equal(own.data.restricted, true);
  assert.ok(own.data.students.some(student => student.studentId === ctx.seeded.studentId));

  const other = await request(
    'GET',
    `/api/features/attendance/class?date=${DAY}&grade=12&section=B`,
    { cookie: teacherCookie }
  );
  assert.equal(other.status, 403);

  const history = await request(
    'GET',
    `/api/attendance/student/${ctx.seeded.studentId}/history?from=${RANGE.from}&to=${RANGE.to}`,
    { cookie: teacherCookie }
  );
  assert.equal(history.status, 200, JSON.stringify(history.data));
  assert.equal(history.data.records[0].date, DAY);

  const blockedHistory = await request(
    'GET',
    `/api/attendance/student/ATTW03/history?from=${RANGE.from}&to=${RANGE.to}`,
    { cookie: teacherCookie }
  );
  assert.equal(blockedHistory.status, 403);

  const academicOverview = await request(
    'GET',
    `/api/attendance/overview?date=${DAY}&from=${RANGE.from}&to=${RANGE.to}`,
    { cookie: teacherCookie }
  );
  assert.equal(academicOverview.status, 403, 'a homeroom teacher does not get school-wide oversight');
});

test('a correction appends history and resolves the family alert instead of deleting it', async () => {
  await Attendance.deleteMany({ studentId: ctx.seeded.studentId, date: DAY });
  await AttendanceNotice.deleteMany({ studentId: ctx.seeded.studentId, date: DAY });

  const absent = await mark(teacherCookie, [
    { studentId: ctx.seeded.studentId, status: 'absent', reason: 'Family emergency' }
  ]);
  assert.equal(absent.status, 200, JSON.stringify(absent.data));
  assert.equal(absent.data.corrected, 0);

  const notice = await AttendanceNotice.findOne({
    schoolId: ctx.seeded.schoolId, studentId: ctx.seeded.studentId, date: DAY
  });
  assert.ok(notice, 'the absence creates a family alert');
  assert.equal(notice.notificationStatus, 'sent');
  assert.equal(notice.notificationAttempts, 1);
  assert.equal(notice.acknowledged, false);
  assert.equal(notice.resolvedAt, null);

  // A normal re-save of the unchanged record must not fan out another alert.
  const repeated = await mark(teacherCookie, [
    { studentId: ctx.seeded.studentId, status: 'absent', reason: 'Family emergency' }
  ]);
  assert.equal(repeated.status, 200, JSON.stringify(repeated.data));
  const afterRepeat = await AttendanceNotice.findById(notice._id);
  assert.equal(afterRepeat.notificationAttempts, 1, 'no duplicate notification on idempotent save');

  const corrected = await mark(teacherCookie, [
    { studentId: ctx.seeded.studentId, status: 'present', reason: '' }
  ]);
  assert.equal(corrected.status, 200, JSON.stringify(corrected.data));
  assert.equal(corrected.data.corrected, 1);

  const record = await Attendance.findOne({
    schoolId: ctx.seeded.schoolId, studentId: ctx.seeded.studentId, date: DAY
  }).lean();
  assert.equal(record.status, 'present');
  assert.equal(record.statusHistory.length, 2);
  assert.equal(record.statusHistory[0].status, 'absent');
  assert.equal(record.statusHistory[1].previousStatus, 'absent');
  assert.equal(record.statusHistory[1].status, 'present');
  assert.equal(record.statusHistory[1].action, 'correction');

  const resolved = await AttendanceNotice.findById(notice._id);
  assert.ok(resolved, 'the notice row is retained for audit');
  assert.ok(resolved.resolvedAt, 'the corrected row resolves the stale alert');
  assert.equal(resolved.resolvedStatus, 'present');

  const parentLogin = await request('POST', '/api/auth/login', {
    body: { schoolId: ctx.seeded.schoolId, username: 'attendance_parent', password: 'parent123' }
  });
  assert.equal(parentLogin.status, 200, JSON.stringify(parentLogin.data));
  const lateAcknowledgement = await request(
    'POST',
    `/api/absence/attendance-alerts/${notice._id}/acknowledge`,
    { cookie: parentLogin.cookie, body: { reason: 'Late reply' } }
  );
  assert.equal(lateAcknowledgement.status, 409);

  // Staff follow-up excludes the resolved row by default but can include it.
  const active = await request(
    'GET',
    `/api/absence/attendance-alerts/staff?from=${RANGE.from}&to=${RANGE.to}`,
    { cookie: academicCookie }
  );
  assert.equal(active.status, 200, JSON.stringify(active.data));
  assert.equal(active.data.alerts.some(row => String(row._id) === String(notice._id)), false);

  const all = await request(
    'GET',
    `/api/absence/attendance-alerts/staff?from=${RANGE.from}&to=${RANGE.to}&includeResolved=true`,
    { cookie: academicCookie }
  );
  assert.equal(all.status, 200, JSON.stringify(all.data));
  const retained = all.data.alerts.find(row => String(row._id) === String(notice._id));
  assert.ok(retained);
  assert.ok(retained.resolvedAt);
  assert.equal(retained.attendance.statusHistory.length, 2);
});

test('the daily register cannot grant leave or invent an approved absence', async () => {
  await Attendance.deleteMany({ studentId: 'ATTW02', date: DAY });
  await AttendanceNotice.deleteMany({ studentId: 'ATTW02', date: DAY });

  const directGrant = await mark(teacherCookie, [
    { studentId: 'ATTW02', status: 'granted_leave', reason: 'Family trip' }
  ]);
  assert.equal(directGrant.status, 400, JSON.stringify(directGrant.data));
  assert.match(directGrant.data.error, /absence review workflow/);

  // A row already granted by the absence workflow can be saved back unchanged;
  // the teacher is not forced to discard it just to submit the class register.
  await Attendance.create({
    schoolId: ctx.seeded.schoolId,
    studentId: 'ATTW02',
    date: DAY,
    status: 'granted_leave',
    reason: 'Approved leave'
  });
  const kept = await mark(teacherCookie, [
    { studentId: 'ATTW02', status: 'granted_leave', reason: 'Approved leave' }
  ]);
  assert.equal(kept.status, 200, JSON.stringify(kept.data));
  const record = await Attendance.findOne({ studentId: 'ATTW02', date: DAY }).lean();
  assert.equal(record.status, 'granted_leave');

  // An explicit correction to a teacher status is still allowed, and is kept in
  // the audit trail rather than silently replacing the approval.
  const corrected = await mark(teacherCookie, [
    { studentId: 'ATTW02', status: 'present', reason: '' }
  ]);
  assert.equal(corrected.status, 200, JSON.stringify(corrected.data));
  const correctedRecord = await Attendance.findOne({ studentId: 'ATTW02', date: DAY }).lean();
  assert.equal(correctedRecord.status, 'present');
  assert.equal(correctedRecord.statusHistory.length, 1);
});

test('a changed absence status clears the family acknowledgement of the old fact', async () => {
  await Attendance.deleteMany({ studentId: 'ATTW02', date: DAY });
  await AttendanceNotice.deleteMany({ studentId: 'ATTW02', date: DAY });

  const absent = await mark(teacherCookie, [
    { studentId: 'ATTW02', status: 'absent', reason: 'Unwell' }
  ]);
  assert.equal(absent.status, 200, JSON.stringify(absent.data));
  const notice = await AttendanceNotice.findOne({ studentId: 'ATTW02', date: DAY });
  assert.ok(notice);

  const parentLogin = await request('POST', '/api/auth/login', {
    body: { schoolId: ctx.seeded.schoolId, username: 'attendance_parent', password: 'parent123' }
  });
  assert.equal(parentLogin.status, 200, JSON.stringify(parentLogin.data));
  const acknowledged = await request(
    'POST',
    `/api/absence/attendance-alerts/${notice._id}/acknowledge`,
    { cookie: parentLogin.cookie, body: { reason: 'He had a fever.' } }
  );
  assert.equal(acknowledged.status, 200, JSON.stringify(acknowledged.data));
  const ackedNotice = await AttendanceNotice.findById(notice._id).lean();
  assert.equal(ackedNotice.acknowledged, true);
  assert.equal(ackedNotice.parentReason, 'He had a fever.');

  // The same day is now a lateness fact, not the absence the family answered.
  // It must become an unacknowledged alert again rather than inheriting a stale
  // acknowledgement.
  const changed = await mark(teacherCookie, [
    { studentId: 'ATTW02', status: 'late', reason: 'Arrived at 09:10' }
  ]);
  assert.equal(changed.status, 200, JSON.stringify(changed.data));
  const refreshed = await AttendanceNotice.findById(notice._id).lean();
  assert.equal(refreshed.status, 'late');
  assert.equal(refreshed.acknowledged, false);
  assert.equal(refreshed.parentReason, '');
  assert.equal(refreshed.notificationAttempts, 2);
});

test('staff follow-up and explicit notification retry are academic/director only', async () => {
  await Attendance.deleteMany({ studentId: 'ATTW02', date: DAY });
  await AttendanceNotice.deleteMany({ studentId: 'ATTW02', date: DAY });
  await mark(teacherCookie, [
    { studentId: 'ATTW02', status: 'late', reason: 'Traffic' }
  ]);
  const notice = await AttendanceNotice.findOne({ studentId: 'ATTW02', date: DAY });
  assert.ok(notice);
  assert.equal(notice.notificationAttempts, 1);

  const teacherRead = await request(
    'GET',
    `/api/absence/attendance-alerts/staff?from=${RANGE.from}&to=${RANGE.to}`,
    { cookie: teacherCookie }
  );
  assert.equal(teacherRead.status, 403);

  const teacherRetry = await request(
    'POST',
    `/api/absence/attendance-alerts/${notice._id}/retry`,
    { cookie: teacherCookie }
  );
  assert.equal(teacherRetry.status, 403);

  const retried = await request(
    'POST',
    `/api/absence/attendance-alerts/${notice._id}/retry`,
    { cookie: academicCookie }
  );
  assert.equal(retried.status, 200, JSON.stringify(retried.data));
  assert.equal(retried.data.notification.status, 'sent');
  const retriedNotice = await AttendanceNotice.findById(notice._id).lean();
  assert.equal(retriedNotice.notificationAttempts, 2);

  const note = await request(
    'POST',
    `/api/absence/attendance-alerts/${notice._id}/followup`,
    { cookie: directorCookie, body: { note: 'Phoned the family; they will send a note.' } }
  );
  assert.equal(note.status, 200, JSON.stringify(note.data));
  assert.equal(note.data.followUp.note, 'Phoned the family; they will send a note.');

  const summary = await request(
    'GET',
    `/api/absence/attendance-alerts/staff?from=${RANGE.from}&to=${RANGE.to}&status=awaiting`,
    { cookie: academicCookie }
  );
  assert.equal(summary.status, 200, JSON.stringify(summary.data));
  assert.ok(summary.data.summary.total >= 1);
  assert.ok(summary.data.alerts.every(row => row.acknowledged === false));
  assert.ok(summary.data.summary.delivery.sent >= 1);
});

test('CSV export includes recorded rows and states that missing registers are not absences', async () => {
  const res = await fetch(
    `${baseUrl()}/api/attendance/export?from=${RANGE.from}&to=${RANGE.to}&grade=11&section=A`,
    { headers: { Cookie: academicCookie } }
  );
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.match(text, /Only recorded attendance is exported; missing registers are not treated as absences/);
  assert.match(text, new RegExp(ctx.seeded.studentId));
  assert.match(text, /ATTW02/);
  assert.doesNotMatch(text, new RegExp(`Alice.*${ctx.seeded.schoolId}`), 'not a cross-school export');

  const teacherExport = await request(
    'GET',
    `/api/attendance/export?from=${RANGE.from}&to=${RANGE.to}`,
    { cookie: teacherCookie }
  );
  assert.equal(teacherExport.status, 403);
});
