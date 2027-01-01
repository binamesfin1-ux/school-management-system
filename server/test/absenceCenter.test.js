const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const {
  startServer, closeServer, request, login, baseUrl
} = require('./helpers');
const {
  School, Admin, Student, TeacherAssignment, AbsenceRequest, Attendance, Notification, SchoolEvent
} = require('../src/models');

let ctx;
let studentCookie = '';
let teacherCookie = '';
let cafeteriaCookie = '';
let academicCookie = '';
let registrarCookie = '';
let explanationId = '';
let explanationDates = [];
let leaveId = '';
let leaveDates = [];
let leaveWeekdays = [];
let leaveWeekends = [];
let leavePresentDate = '';
let leaveAbsentDate = '';
let leaveHolidayDate = '';
let leaveMissingDates = [];
let uploadFile = '';
const uploadPath = path.resolve(__dirname, '..', 'uploads', 'absence');

function dateOnly(offset = 0) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

function rangeDates(startOffset, days) {
  return Array.from({ length: days }, (_, index) => dateOnly(startOffset + index));
}

function isWeekday(value) {
  const day = new Date(`${value}T00:00:00.000Z`).getUTCDay();
  return day !== 0 && day !== 6;
}

async function submit(body, cookie = studentCookie) {
  return request('POST', '/api/absence', { body, cookie });
}

function validExplanation(overrides = {}) {
  return {
    requestType: 'absence_explanation',
    reasonCategory: 'sick_medical',
    fromDate: dateOnly(-12),
    toDate: dateOnly(-10),
    reason: 'Medical appointment',
    ...overrides
  };
}

function validLeave(overrides = {}) {
  return {
    requestType: 'leave_permission',
    reasonCategory: 'family_reasons',
    fromDate: dateOnly(30),
    toDate: dateOnly(36),
    reason: 'Family commitment out of town',
    ...overrides
  };
}

async function multipart(route, fields, file, cookie = studentCookie) {
  const form = new FormData();
  Object.entries(fields).forEach(([key, value]) => form.append(key, String(value)));
  if (file) {
    form.append('document', new Blob([Buffer.from(file.bytes)], { type: file.type }), file.name);
  }
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(baseUrl() + route, { method: 'POST', headers, body: form });
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON error */ }
  return { status: res.status, data };
}

describe('student Absence & Leave Center API', () => {
  before(async () => {
    ctx = await startServer();
    const schoolId = ctx.seeded.schoolId;

    const teacher = await Admin.findOne({ schoolId, username: 'hroom' });
    await TeacherAssignment.create({
      adminId: teacher._id,
      schoolId,
      assignmentType: 'homeroom',
      gradeLevel: 11,
      section: 'A'
    });

    const studentLogin = await login('student', { schoolId });
    assert.equal(studentLogin.status, 200);
    studentCookie = studentLogin.cookie;

    const teacherLogin = await login('teacher', { schoolId });
    assert.equal(teacherLogin.status, 200);
    teacherCookie = teacherLogin.cookie;

    const cafeteriaLogin = await login('cafeteria', { schoolId });
    assert.equal(cafeteriaLogin.status, 200);
    cafeteriaCookie = cafeteriaLogin.cookie;

    const academicLogin = await login('academics', { schoolId });
    assert.equal(academicLogin.status, 200);
    academicCookie = academicLogin.cookie;

    const registrarLogin = await login('registrar', { schoolId });
    assert.equal(registrarLogin.status, 200);
    registrarCookie = registrarLogin.cookie;
  });

  after(async () => {
    if (uploadFile) {
      try { fs.unlinkSync(path.join(uploadPath, uploadFile)); } catch { /* already removed */ }
    }
    await closeServer();
  });

  it('requires a student session for the student workspace', async () => {
    const anon = await request('GET', '/api/absence/my');
    assert.equal(anon.status, 401);

    const staff = await request('GET', '/api/absence/my', { cookie: teacherCookie });
    assert.ok([401, 403].includes(staff.status));
  });

  it('returns the student review context with both workflows and six categories', async () => {
    const res = await request('GET', '/api/absence/my', { cookie: studentCookie });
    assert.equal(res.status, 200);
    assert.deepEqual(res.data.requests, []);
    assert.equal(res.data.context.academicOfficeReviews, true);
    assert.equal(res.data.context.maxReasonLength, 2000);
    assert.equal(res.data.context.maxRangeDays, 366);
    assert.equal(res.data.context.maxFileMb, 5);
    assert.ok(res.data.context.supportedTypes.includes('absence_explanation'));
    assert.ok(res.data.context.supportedTypes.includes('leave_permission'));
    assert.deepEqual(
      res.data.context.requestTypes.map((item) => item.value),
      ['absence_explanation', 'leave_permission']
    );
    assert.deepEqual(
      res.data.context.reasonCategories.map((item) => item.value),
      ['sick_medical', 'family_emergency', 'personal_reasons', 'family_reasons', 'bereavement', 'other']
    );
    assert.equal(res.data.context.today, dateOnly());
    assert.equal(res.data.context.homeroom.grade, 11);
    assert.equal(res.data.context.homeroom.section, 'A');
    assert.equal(res.data.context.homeroomTeachers.length, 1);
    assert.equal(res.data.context.homeroomTeachers[0].name, 'Test Teacher');
    assert.equal(res.data.context.homeroomTeachers[0].role, 'homeroom_teacher');
  });

  it('submits a real past absence explanation for the authenticated student only', async () => {
    const body = validExplanation({
      // A crafted client payload must not move the request to another student,
      // school, reviewer set or status.
      studentId: 'STU9999',
      schoolId: ctx.seeded.schoolId,
      status: 'approved',
      approverRoles: ['admin'],
      approvedByName: 'Fake Reviewer'
    });
    const res = await submit(body);
    assert.equal(res.status, 200, JSON.stringify(res.data));
    explanationId = res.data.request._id;
    explanationDates = rangeDates(-12, 3);
    assert.equal(res.data.request.status, 'pending_approval');
    assert.equal(res.data.request.requestType, 'absence_explanation');
    assert.equal(res.data.request.reasonCategory, 'sick_medical');
    assert.equal(res.data.request.reasonCategoryLabel, 'Sick / Medical');
    assert.equal(res.data.request.reason, 'Medical appointment');
    assert.deepEqual(res.data.request.dates, explanationDates);

    const stored = await AbsenceRequest.findById(explanationId).lean();
    assert.equal(stored.studentId, ctx.seeded.studentId);
    assert.equal(String(stored.schoolId), ctx.seeded.schoolId);
    assert.equal(stored.status, 'pending_approval');
    assert.equal(stored.requestType, 'absence_explanation');
    assert.equal(stored.reasonCategory, 'sick_medical');
    assert.deepEqual(stored.approverRoles, ['homeroom_teacher', 'academics']);
    assert.equal(stored.requestedBy, 'student');
    assert.equal(stored.approvedByName || '', '');
  });

  it('returns safe own-request fields without internal ids or raw upload paths', async () => {
    const res = await request('GET', '/api/absence/my', { cookie: studentCookie });
    assert.equal(res.status, 200);
    assert.equal(res.data.requests.length, 1);
    const row = res.data.requests[0];
    assert.equal(row._id, explanationId);
    assert.equal(row.requestType, 'absence_explanation');
    assert.equal(row.reasonCategoryLabel, 'Sick / Medical');
    for (const hidden of ['schoolId', 'studentId', 'filePath', 'approvedBy', 'reviewedBy', 'approverRoles', 'requestedById', 'staffRequesterId']) {
      assert.equal(Object.prototype.hasOwnProperty.call(row, hidden), false, `${hidden} must not leak`);
    }
    assert.equal(row.approvedByName, '');
  });

  it('rejects bad dates, categories and staff-only types without creating rows', async () => {
    const beforeCount = await AbsenceRequest.countDocuments({ schoolId: ctx.seeded.schoolId });

    const cases = [
      [validExplanation({ requestType: 'staff_leave' }), 'staff-only type'],
      [validExplanation({ fromDate: '2026-02-31', toDate: '2026-03-01' }), 'impossible date'],
      [validExplanation({ fromDate: '2026-10-21T10:00', toDate: '2026-10-22' }), 'timestamp date'],
      [validExplanation({ fromDate: dateOnly(-9), toDate: dateOnly(-10) }), 'reversed range'],
      [validExplanation({ fromDate: '2025-01-01', toDate: '2026-01-02' }), 'range too long'],
      [validExplanation({ reason: '   ' }), 'empty reason'],
      [validExplanation({ reason: 'x'.repeat(2001) }), 'long reason'],
      [validExplanation({ reasonCategory: 'not_a_category' }), 'invalid category'],
      [validExplanation({ fromDate: dateOnly(5), toDate: dateOnly(6) }), 'future explanation'],
      [validLeave({ fromDate: dateOnly(-2), toDate: dateOnly(1) }), 'past leave']
    ];

    for (const [body, label] of cases) {
      const res = await submit(body);
      assert.equal(res.status, 400, `${label}: ${JSON.stringify(res.data)}`);
      assert.equal(typeof res.data.error, 'string');
    }

    const afterCount = await AbsenceRequest.countDocuments({ schoolId: ctx.seeded.schoolId });
    assert.equal(afterCount, beforeCount);
  });

  it('prevents an accidental duplicate pending explanation', async () => {
    const beforeNotifications = await Notification.countDocuments({
      schoolId: ctx.seeded.schoolId,
      recipientType: 'student',
      recipientId: ctx.seeded.studentId
    });
    const res = await submit(validExplanation());
    assert.equal(res.status, 409);
    assert.match(res.data.error, /already have a pending absence explanation/i);

    const rows = await AbsenceRequest.find({
      schoolId: ctx.seeded.schoolId,
      studentId: ctx.seeded.studentId,
      fromDate: dateOnly(-12),
      toDate: dateOnly(-10),
      status: { $in: ['pending', 'pending_approval'] }
    });
    assert.equal(rows.length, 1);
    const afterNotifications = await Notification.countDocuments({
      schoolId: ctx.seeded.schoolId,
      recipientType: 'student',
      recipientId: ctx.seeded.studentId
    });
    assert.equal(afterNotifications, beforeNotifications);
  });

  it('creates one persisted notification for the submission', async () => {
    const rows = await Notification.find({
      schoolId: ctx.seeded.schoolId,
      recipientType: 'student',
      recipientId: ctx.seeded.studentId
    });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].title, 'Absence explanation received');
    assert.match(rows[0].content, /Sick \/ Medical/);
    assert.equal(rows[0].link, '/student/leave');
  });

  it('stops two simultaneous identical submissions from creating two rows', async () => {
    const body = validExplanation({
      fromDate: dateOnly(-25),
      toDate: dateOnly(-24),
      reason: 'Concurrent duplicate guard'
    });
    const results = await Promise.all([submit(body), submit(body)]);
    assert.deepEqual(results.map((result) => result.status).sort(), [200, 409]);

    const rows = await AbsenceRequest.find({
      schoolId: ctx.seeded.schoolId,
      studentId: ctx.seeded.studentId,
      fromDate: dateOnly(-25),
      toDate: dateOnly(-24),
      status: { $in: ['pending', 'pending_approval'] }
    });
    assert.equal(rows.length, 1);
  });

  it('does not let unassigned staff or a homeroom teacher of another class decide', async () => {
    const cafeteriaDecision = await request('POST', `/api/absence/${explanationId}/decision`, {
      cookie: cafeteriaCookie,
      body: { decision: 'approve' }
    });
    assert.equal(cafeteriaDecision.status, 403);

    const otherStudent = await Student.create({
      schoolId: ctx.seeded.schoolId,
      studentId: 'STU9002',
      firstName: 'Other',
      lastName: 'Class',
      grade: 12,
      section: 'B',
      passwordHash: 'not-used-in-this-test',
      mustChangePassword: false
    });
    const other = await AbsenceRequest.create({
      schoolId: ctx.seeded.schoolId,
      studentId: otherStudent.studentId,
      dates: ['2026-11-02'],
      fromDate: '2026-11-02',
      toDate: '2026-11-02',
      type: 'reason',
      requestType: 'absence_explanation',
      reasonCategory: 'other',
      reason: 'Other class request',
      requestedBy: 'student',
      requestedById: otherStudent.studentId,
      requestedByName: 'Other Class',
      approverRoles: ['homeroom_teacher', 'academics'],
      status: 'pending_approval'
    });
    const decision = await request('POST', `/api/absence/${other._id}/decision`, {
      cookie: teacherCookie,
      body: { decision: 'approve' }
    });
    assert.equal(decision.status, 403);

    const ownQueue = await request('GET', '/api/absence/all?scope=incoming', { cookie: teacherCookie });
    assert.equal(ownQueue.status, 200);
    assert.equal(ownQueue.data.requests.some((row) => row._id === String(other._id)), false);
    assert.equal(ownQueue.data.requests.some((row) => row._id === explanationId), true);
  });

  it('approves an explanation without changing absence status, preserving Present', async () => {
    const [first, second, presentDate] = explanationDates;
    await Attendance.create([
      { schoolId: ctx.seeded.schoolId, studentId: ctx.seeded.studentId, date: first, status: 'absent', reason: 'Register' },
      { schoolId: ctx.seeded.schoolId, studentId: ctx.seeded.studentId, date: second, status: 'absent', reason: 'Register' },
      { schoolId: ctx.seeded.schoolId, studentId: ctx.seeded.studentId, date: presentDate, status: 'present', reason: 'Was in class' }
    ]);

    const invalid = await request('POST', `/api/absence/${explanationId}/decision`, {
      cookie: teacherCookie,
      body: { decision: 'maybe' }
    });
    assert.equal(invalid.status, 400);

    const decision = await request('POST', `/api/absence/${explanationId}/decision`, {
      cookie: teacherCookie,
      body: { decision: 'approve', remarks: 'Approved. Please catch up on missed work.' }
    });
    assert.equal(decision.status, 200, JSON.stringify(decision.data));
    assert.equal(decision.data.request.status, 'approved');
    assert.equal(decision.data.request.approvedByName, 'Test Teacher');
    assert.equal(decision.data.attendance.requestType, 'absence_explanation');
    assert.deepEqual(decision.data.attendance.appliedDates.sort(), [first, second].sort());
    assert.equal(decision.data.attendance.conflicts.length, 1);
    assert.equal(decision.data.attendance.conflicts[0].date, presentDate);

    const mine = await request('GET', '/api/absence/my', { cookie: studentCookie });
    const row = mine.data.requests.find((item) => item._id === explanationId);
    assert.ok(row);
    assert.equal(row.status, 'approved');
    assert.equal(row.approvedByName, 'Test Teacher');
    assert.equal(row.staffRemarks, 'Approved. Please catch up on missed work.');
    assert.ok(row.reviewedAt);
    assert.equal(row.attendanceSummary.appliedDates.length, 2);

    const attendance = await Attendance.find({
      schoolId: ctx.seeded.schoolId,
      studentId: ctx.seeded.studentId,
      date: { $in: explanationDates }
    }).lean();
    assert.equal(attendance.length, explanationDates.length);
    const absentRows = attendance.filter((entry) => entry.date !== presentDate);
    assert.ok(absentRows.every((entry) => entry.status === 'absent'));
    assert.ok(absentRows.every((entry) => entry.attendanceClassification === 'sick'));
    assert.ok(absentRows.every((entry) => entry.absenceReasonCategory === 'sick_medical'));
    assert.ok(absentRows.every((entry) => entry.absenceReasonLabel === 'Sick / Medical'));
    assert.ok(absentRows.every((entry) => entry.absenceRequestId === explanationId));
    assert.ok(absentRows.every((entry) => entry.statusHistory.some((item) => item.action === 'explanation_approved')));
    const present = attendance.find((entry) => entry.date === presentDate);
    assert.equal(present.status, 'present');
    assert.equal(present.attendanceClassification, '');
    assert.equal(attendance.some((entry) => entry.status === 'granted_leave'), false);
    assert.equal(attendance.some((entry) => entry.status === 'approved_absence'), false);

    const notifications = await Notification.find({
      schoolId: ctx.seeded.schoolId,
      recipientType: 'student',
      recipientId: ctx.seeded.studentId
    });
    assert.ok(notifications.some((item) => item.title === 'Absence explanation approved'));

    const again = await request('POST', `/api/absence/${explanationId}/decision`, {
      cookie: teacherCookie,
      body: { decision: 'approve' }
    });
    assert.equal(again.status, 400);
  });

  it('rejects an explanation without changing attendance or marking Present', async () => {
    const dates = rangeDates(-35, 2);
    const submitted = await submit(validExplanation({
      fromDate: dates[0],
      toDate: dates[1],
      reasonCategory: 'family_emergency',
      reason: 'Family emergency'
    }));
    assert.equal(submitted.status, 200, JSON.stringify(submitted.data));
    const id = submitted.data.request._id;

    await Attendance.create([
      { schoolId: ctx.seeded.schoolId, studentId: ctx.seeded.studentId, date: dates[0], status: 'absent' },
      { schoolId: ctx.seeded.schoolId, studentId: ctx.seeded.studentId, date: dates[1], status: 'present' }
    ]);

    const decision = await request('POST', `/api/absence/${id}/decision`, {
      cookie: teacherCookie,
      body: { decision: 'reject', remarks: 'Please add the medical note.' }
    });
    assert.equal(decision.status, 200, JSON.stringify(decision.data));
    assert.equal(decision.data.request.status, 'rejected');
    assert.equal(decision.data.request.rejectionReason, 'Please add the medical note.');

    const rows = await Attendance.find({
      schoolId: ctx.seeded.schoolId,
      studentId: ctx.seeded.studentId,
      date: { $in: dates }
    }).sort({ date: 1 }).lean();
    assert.equal(rows.length, 2);
    assert.equal(rows.find((entry) => entry.date === dates[0]).status, 'absent');
    assert.equal(rows.find((entry) => entry.date === dates[1]).status, 'present');
    assert.ok(rows.every((entry) => entry.attendanceClassification === ''));
    assert.ok(rows.every((entry) => entry.absenceRequestId === ''));

    const notifications = await Notification.find({
      schoolId: ctx.seeded.schoolId,
      recipientType: 'student',
      recipientId: ctx.seeded.studentId
    });
    assert.ok(notifications.some((item) => item.title === 'Absence explanation declined'));
  });

  it('submits a future leave permission with a duration and structured category', async () => {
    leaveDates = rangeDates(30, 7);
    leaveWeekdays = leaveDates.filter(isWeekday);
    leaveWeekends = leaveDates.filter((date) => !isWeekday(date));
    leavePresentDate = leaveWeekdays[0];
    leaveAbsentDate = leaveWeekdays[1];
    leaveHolidayDate = leaveWeekdays[2];
    leaveMissingDates = leaveWeekdays.slice(3);

    const res = await submit(validLeave());
    assert.equal(res.status, 200, JSON.stringify(res.data));
    leaveId = res.data.request._id;
    assert.equal(res.data.request.status, 'pending_approval');
    assert.equal(res.data.request.requestType, 'leave_permission');
    assert.equal(res.data.request.reasonCategory, 'family_reasons');
    assert.equal(res.data.request.reasonCategoryLabel, 'Family Reasons');
    assert.deepEqual(res.data.request.dates, leaveDates);
  });

  it('applies approved leave only to applicable school days and preserves Present', async () => {
    await Attendance.create([
      { schoolId: ctx.seeded.schoolId, studentId: ctx.seeded.studentId, date: leavePresentDate, status: 'present', reason: 'Register' },
      { schoolId: ctx.seeded.schoolId, studentId: ctx.seeded.studentId, date: leaveAbsentDate, status: 'absent', reason: 'Register' }
    ]);
    await SchoolEvent.create({
      schoolId: ctx.seeded.schoolId,
      title: 'School holiday',
      date: leaveHolidayDate,
      category: 'holiday'
    });

    const decision = await request('POST', `/api/absence/${leaveId}/decision`, {
      cookie: teacherCookie,
      body: { decision: 'approve', remarks: 'Enjoy the family event.' }
    });
    assert.equal(decision.status, 200, JSON.stringify(decision.data));
    assert.equal(decision.data.request.status, 'approved');
    assert.equal(decision.data.attendance.requestType, 'leave_permission');
    assert.ok(decision.data.attendance.appliedDates.includes(leaveAbsentDate));
    for (const date of leaveMissingDates) {
      assert.ok(decision.data.attendance.appliedDates.includes(date), `${date} should be applied`);
    }
    assert.equal(decision.data.attendance.appliedDates.includes(leavePresentDate), false);
    assert.equal(decision.data.attendance.appliedDates.includes(leaveHolidayDate), false);
    assert.deepEqual(decision.data.attendance.skippedDates.weekends.sort(), leaveWeekends.sort());
    assert.deepEqual(decision.data.attendance.skippedDates.holidays, [leaveHolidayDate]);
    assert.equal(decision.data.attendance.conflicts.length, 1);
    assert.equal(decision.data.attendance.conflicts[0].date, leavePresentDate);
    assert.equal(decision.data.attendance.conflicts[0].previousStatus, 'present');

    const present = await Attendance.findOne({
      schoolId: ctx.seeded.schoolId,
      studentId: ctx.seeded.studentId,
      date: leavePresentDate
    }).lean();
    assert.equal(present.status, 'present');
    assert.equal(present.leaveRequestId, '');

    const corrected = await Attendance.findOne({
      schoolId: ctx.seeded.schoolId,
      studentId: ctx.seeded.studentId,
      date: leaveAbsentDate
    }).lean();
    assert.equal(corrected.status, 'granted_leave');
    assert.equal(corrected.leaveRequestId, leaveId);
    assert.ok(corrected.statusHistory.some((item) => item.action === 'leave_approved' && item.previousStatus === 'absent'));

    const created = await Attendance.find({
      schoolId: ctx.seeded.schoolId,
      studentId: ctx.seeded.studentId,
      date: { $in: leaveMissingDates }
    }).lean();
    assert.equal(created.length, leaveMissingDates.length);
    assert.ok(created.every((entry) => entry.status === 'granted_leave' && entry.leaveRequestId === leaveId));

    const holiday = await Attendance.findOne({
      schoolId: ctx.seeded.schoolId,
      studentId: ctx.seeded.studentId,
      date: leaveHolidayDate
    }).lean();
    assert.equal(holiday, null);

    const weekends = await Attendance.find({
      schoolId: ctx.seeded.schoolId,
      studentId: ctx.seeded.studentId,
      date: { $in: leaveWeekends }
    }).lean();
    assert.equal(weekends.length, 0);

    const notifications = await Notification.find({
      schoolId: ctx.seeded.schoolId,
      recipientType: 'student',
      recipientId: ctx.seeded.studentId
    });
    assert.ok(notifications.some((item) => item.title === 'Leave permission approved'));
  });

  it('revokes an approved leave and restores or removes only what it changed', async () => {
    const revoke = await request('POST', `/api/absence/${leaveId}/revoke`, {
      cookie: teacherCookie,
      body: { reason: 'The family event was cancelled.' }
    });
    assert.equal(revoke.status, 200, JSON.stringify(revoke.data));
    assert.equal(revoke.data.request.status, 'revoked');
    assert.equal(revoke.data.request.revokeReason, 'The family event was cancelled.');

    const restored = await Attendance.findOne({
      schoolId: ctx.seeded.schoolId,
      studentId: ctx.seeded.studentId,
      date: leaveAbsentDate
    }).lean();
    assert.equal(restored.status, 'absent');
    assert.equal(restored.leaveRequestId, '');
    assert.ok(restored.statusHistory.some((item) => item.action === 'leave_revoked'));

    const removed = await Attendance.find({
      schoolId: ctx.seeded.schoolId,
      studentId: ctx.seeded.studentId,
      date: { $in: leaveMissingDates }
    }).lean();
    assert.equal(removed.length, 0);

    const present = await Attendance.findOne({
      schoolId: ctx.seeded.schoolId,
      studentId: ctx.seeded.studentId,
      date: leavePresentDate
    }).lean();
    assert.equal(present.status, 'present');
    assert.equal(present.leaveRequestId, '');
  });

  it('lets authorised staff submit for a student but not decide their own submission', async () => {
    const dates = rangeDates(60, 3);
    const fields = {
      studentId: ctx.seeded.studentId,
      requestType: 'leave_permission',
      reasonCategory: 'family_reasons',
      fromDate: dates[0],
      toDate: dates[2],
      reason: 'Staff-assisted family leave'
    };

    const students = await request('GET', '/api/absence/students?search=STU1001', { cookie: academicCookie });
    assert.equal(students.status, 200, JSON.stringify(students.data));
    assert.ok(students.data.students.some((student) => student.studentId === ctx.seeded.studentId));

    const history = await request('GET', `/api/absence/student-requests?studentId=${ctx.seeded.studentId}`, { cookie: academicCookie });
    assert.equal(history.status, 200, JSON.stringify(history.data));
    assert.ok(history.data.requests.some((row) => row._id === leaveId));

    const cafeteria = await request('GET', `/api/absence/student-requests?studentId=${ctx.seeded.studentId}`, { cookie: cafeteriaCookie });
    assert.ok([401, 403].includes(cafeteria.status));

    const created = await request('POST', '/api/absence/student-request', {
      cookie: academicCookie,
      body: fields
    });
    assert.equal(created.status, 200, JSON.stringify(created.data));
    const id = created.data.request._id;
    assert.equal(created.data.request.studentId, undefined);
    assert.equal(created.data.request.requestType, 'leave_permission');
    assert.equal(created.data.request.submittedByStaffName, 'Test Academics');

    const stored = await AbsenceRequest.findById(id).lean();
    assert.equal(stored.studentId, ctx.seeded.studentId);
    assert.equal(stored.staffRequesterId, ctx.seeded.academicId);
    assert.equal(stored.submittedByStaffId, ctx.seeded.academicId);
    assert.equal(stored.submittedByStaffName, 'Test Academics');
    assert.equal(stored.requestedBy, 'student');
    assert.deepEqual(stored.approverRoles, ['homeroom_teacher', 'academics']);

    const selfDecision = await request('POST', `/api/absence/${id}/decision`, {
      cookie: academicCookie,
      body: { decision: 'approve' }
    });
    assert.equal(selfDecision.status, 403);

    const studentNotification = await Notification.findOne({
      schoolId: ctx.seeded.schoolId,
      recipientType: 'student',
      recipientId: ctx.seeded.studentId,
      title: 'Leave permission submitted for you'
    });
    assert.ok(studentNotification);

    const teacherDecision = await request('POST', `/api/absence/${id}/decision`, {
      cookie: teacherCookie,
      body: { decision: 'approve' }
    });
    assert.equal(teacherDecision.status, 200, JSON.stringify(teacherDecision.data));
    assert.equal(teacherDecision.data.request.status, 'approved');
  });

  it('isolates staff student assistance to the staff member school and class', async () => {
    const otherSchool = await School.create({ name: 'Other School' });
    await Student.create({
      schoolId: otherSchool._id,
      studentId: 'STU7001',
      firstName: 'Foreign',
      lastName: 'Student',
      grade: 11,
      section: 'A',
      passwordHash: 'not-used-in-this-test',
      mustChangePassword: false
    });

    const read = await request('GET', '/api/absence/student-requests?studentId=STU7001', { cookie: academicCookie });
    assert.equal(read.status, 404);

    const write = await request('POST', '/api/absence/student-request', {
      cookie: academicCookie,
      body: {
        studentId: 'STU7001',
        requestType: 'absence_explanation',
        reasonCategory: 'other',
        fromDate: dateOnly(-50),
        toDate: dateOnly(-50),
        reason: 'Foreign school request'
      }
    });
    assert.equal(write.status, 404);

    const otherClass = await Student.create({
      schoolId: ctx.seeded.schoolId,
      studentId: 'STU7002',
      firstName: 'Other',
      lastName: 'Grade',
      grade: 12,
      section: 'B',
      passwordHash: 'not-used-in-this-test',
      mustChangePassword: false
    });
    const denied = await request('GET', `/api/absence/student-requests?studentId=${otherClass.studentId}`, { cookie: teacherCookie });
    assert.equal(denied.status, 403);
  });

  it('detects an overlap with a legacy row that only has a dates array', async () => {
    const date = dateOnly(-70);
    const legacy = await AbsenceRequest.create({
      schoolId: ctx.seeded.schoolId,
      studentId: ctx.seeded.studentId,
      dates: [date],
      type: 'reason',
      requestType: 'absence_explanation',
      reasonCategory: 'other',
      reason: 'Legacy row without bounds',
      requestedBy: 'student',
      requestedById: ctx.seeded.studentId,
      approverRoles: ['homeroom_teacher', 'academics'],
      status: 'pending_approval'
    });
    try {
      const res = await submit(validExplanation({
        fromDate: date,
        toDate: date,
        reasonCategory: 'personal_reasons',
        reason: 'Overlaps the legacy row'
      }));
      assert.equal(res.status, 409);
      assert.match(res.data.error, /pending absence explanation/i);
    } finally {
      await AbsenceRequest.deleteOne({ _id: legacy._id });
    }
  });

  it('accepts verified PDF/JPG/PNG documents and rejects forged or misplaced files', async () => {
    const beforeCount = await AbsenceRequest.countDocuments({ schoolId: ctx.seeded.schoolId });
    const fields = {
      requestType: 'absence_explanation',
      reasonCategory: 'sick_medical',
      fromDate: dateOnly(-45),
      toDate: dateOnly(-44),
      reason: 'Medical certificate attached'
    };

    const accepted = await multipart('/api/absence', fields, {
      name: 'medical-certificate.pdf',
      type: 'application/pdf',
      bytes: [0x25, 0x50, 0x44, 0x46, 0x2D, 0x31, 0x2E, 0x34]
    });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
    assert.ok(accepted.data.request.fileUrl);
    assert.equal(accepted.data.request.fileName, 'medical-certificate.pdf');
    uploadFile = accepted.data.request.fileUrl.split('/').pop();

    const ownFile = await request('GET', accepted.data.request.fileUrl, { cookie: studentCookie });
    assert.equal(ownFile.status, 200);
    try { fs.unlinkSync(path.join(uploadPath, uploadFile)); } catch { /* already removed */ }
    uploadFile = '';

    const forged = await multipart('/api/absence', {
      ...fields,
      fromDate: dateOnly(-47),
      toDate: dateOnly(-47)
    }, {
      name: 'not-a-pdf.pdf',
      type: 'application/pdf',
      bytes: [0x4D, 0x5A, 0x00, 0x00]
    });
    assert.equal(forged.status, 400);

    const misplaced = await multipart('/api/absence', {
      ...fields,
      reasonCategory: 'family_emergency',
      fromDate: dateOnly(-49),
      toDate: dateOnly(-49)
    }, {
      name: 'medical-certificate.pdf',
      type: 'application/pdf',
      bytes: [0x25, 0x50, 0x44, 0x46, 0x2D]
    });
    assert.equal(misplaced.status, 400);

    const afterCount = await AbsenceRequest.countDocuments({ schoolId: ctx.seeded.schoolId });
    assert.equal(afterCount, beforeCount + 1);
  });

  it('does not let a student decide or inspect the staff queue', async () => {
    const decision = await request('POST', `/api/absence/${explanationId}/decision`, {
      cookie: studentCookie,
      body: { decision: 'approve' }
    });
    assert.ok([401, 403].includes(decision.status));

    const queue = await request('GET', '/api/absence/all', { cookie: studentCookie });
    assert.ok([401, 403].includes(queue.status));

    const students = await request('GET', '/api/absence/students', { cookie: studentCookie });
    assert.ok([401, 403].includes(students.status));
  });

  it('filters the staff queue by workflow, status, category and search', async () => {
    const pending = await request('GET', '/api/absence/all?status=pending', { cookie: academicCookie });
    assert.equal(pending.status, 200);
    assert.ok(pending.data.requests.every((row) => ['pending', 'pending_approval'].includes(row.status)));

    const leave = await request('GET', '/api/absence/all?requestType=leave_permission', { cookie: academicCookie });
    assert.equal(leave.status, 200);
    assert.ok(leave.data.requests.every((row) => row.requestType === 'leave_permission'));

    const explanations = await request('GET', '/api/absence/all?requestType=absence_explanation', { cookie: academicCookie });
    assert.equal(explanations.status, 200);
    assert.ok(explanations.data.requests.every((row) => row.requestType === 'absence_explanation'));

    const category = await request('GET', '/api/absence/all?reasonCategory=sick_medical', { cookie: academicCookie });
    assert.equal(category.status, 200);
    assert.ok(category.data.requests.every((row) => row.reasonCategory === 'sick_medical'));

    const search = await request('GET', '/api/absence/all?search=Medical%20appointment', { cookie: academicCookie });
    assert.equal(search.status, 200);
    assert.ok(search.data.requests.some((row) => row._id === explanationId));

    const approved = await request('GET', '/api/absence/all?status=approved', { cookie: academicCookie });
    assert.equal(approved.status, 200);
    assert.ok(approved.data.requests.every((row) => row.status === 'approved'));

    const rejected = await request('GET', '/api/absence/all?status=rejected', { cookie: academicCookie });
    assert.equal(rejected.status, 200);
    assert.ok(rejected.data.requests.every((row) => row.status === 'rejected'));

    const registrarQueue = await request('GET', '/api/absence/all?scope=incoming', { cookie: registrarCookie });
    assert.equal(registrarQueue.status, 200);
    assert.ok(registrarQueue.data.requests.every((row) => !row.isStaffRequest));
  });

  it('keeps the document behind an owner-checked endpoint', async () => {
    fs.mkdirSync(uploadPath, { recursive: true });
    uploadFile = `test-privacy-${Date.now()}.png`;
    fs.writeFileSync(path.join(uploadPath, uploadFile), Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A]));

    const own = await AbsenceRequest.create({
      schoolId: ctx.seeded.schoolId,
      studentId: ctx.seeded.studentId,
      dates: ['2026-12-01'],
      fromDate: '2026-12-01',
      toDate: '2026-12-01',
      type: 'sick_card',
      requestType: 'absence_explanation',
      reasonCategory: 'sick_medical',
      reason: 'Document privacy test',
      filePath: `/uploads/absence/${uploadFile}`,
      fileName: 'card.png',
      requestedBy: 'student',
      requestedById: ctx.seeded.studentId,
      approverRoles: ['homeroom_teacher', 'academics'],
      status: 'pending_approval'
    });

    const otherStudent = await Student.create({
      schoolId: ctx.seeded.schoolId,
      studentId: 'STU9003',
      firstName: 'Another',
      lastName: 'Student',
      grade: 11,
      section: 'A',
      passwordHash: 'not-used-in-this-test',
      mustChangePassword: false
    });
    const other = await AbsenceRequest.create({
      schoolId: ctx.seeded.schoolId,
      studentId: otherStudent.studentId,
      dates: ['2026-12-02'],
      fromDate: '2026-12-02',
      toDate: '2026-12-02',
      type: 'sick_card',
      requestType: 'absence_explanation',
      reasonCategory: 'sick_medical',
      reason: 'Other file',
      filePath: `/uploads/absence/${uploadFile}`,
      fileName: 'card.png',
      requestedBy: 'student',
      requestedById: otherStudent.studentId,
      approverRoles: ['homeroom_teacher', 'academics'],
      status: 'pending_approval'
    });

    const ownFile = await request('GET', `/api/absence/${own._id}/file`, { cookie: studentCookie });
    assert.equal(ownFile.status, 200);

    const otherFile = await request('GET', `/api/absence/${other._id}/file`, { cookie: studentCookie });
    assert.equal(otherFile.status, 403);

    const teacherFile = await request('GET', `/api/absence/${own._id}/file`, { cookie: teacherCookie });
    assert.equal(teacherFile.status, 200);

    const cafeteriaFile = await request('GET', `/api/absence/${own._id}/file`, { cookie: cafeteriaCookie });
    assert.equal(cafeteriaFile.status, 403);

    const anonymous = await request('GET', `/api/absence/${own._id}/file`);
    assert.equal(anonymous.status, 401);

    const raw = await request('GET', `/uploads/absence/${uploadFile}`, { cookie: studentCookie });
    assert.equal(raw.status, 404);
  });

  it('scopes file lookup to the reader school', async () => {
    const otherSchool = await School.create({ name: 'Other School' });
    const foreign = await AbsenceRequest.create({
      schoolId: otherSchool._id,
      studentId: ctx.seeded.studentId,
      dates: ['2026-12-04'],
      fromDate: '2026-12-04',
      toDate: '2026-12-04',
      type: 'reason',
      requestType: 'absence_explanation',
      reasonCategory: 'other',
      reason: 'Foreign school request',
      filePath: '/uploads/absence/does-not-exist.png',
      requestedBy: 'student',
      requestedById: ctx.seeded.studentId,
      approverRoles: ['homeroom_teacher', 'academics'],
      status: 'pending_approval'
    });
    const res = await request('GET', `/api/absence/${foreign._id}/file`, { cookie: studentCookie });
    assert.equal(res.status, 404);
  });
});
