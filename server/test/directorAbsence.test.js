const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, closeServer, request, login } = require('./helpers');
const { School, Admin, AbsenceRequest } = require('../src/models');

let ctx;
let directorCookie = '';
let teacherCookie = '';
let academicCookie = '';
let teacherId = '';
let registrarId = '';
let directorId = '';
let pendingTeacherId = '';
let pendingRegistrarId = '';
let directorOwnId = '';
let approvedCurrentId = '';
let foreignSchoolId = '';
let foreignRequestId = '';
const createdIds = [];

function dateKey(offset = 0) {
  const date = new Date();
  date.setUTCHours(12, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

function monthKey() {
  return dateKey(0).slice(0, 7);
}

async function makeRequest(overrides = {}) {
  const fromDate = overrides.fromDate || dateKey(1);
  const toDate = overrides.toDate || fromDate;
  const requestRow = await AbsenceRequest.create({
    schoolId: ctx.seeded.schoolId,
    studentId: '',
    dates: [fromDate],
    fromDate,
    toDate,
    type: 'leave',
    reason: 'Test leave',
    status: 'pending_approval',
    requestedBy: 'subject_teacher',
    requestedByName: 'Request Snapshot Name',
    staffRequesterId: teacherId,
    approverRoles: ['academics', 'admin'],
    ...overrides
  });
  createdIds.push(String(requestRow._id));
  return requestRow;
}

describe("director Leave & Absence overview", () => {
  before(async () => {
    ctx = await startServer();
    const schoolId = ctx.seeded.schoolId;
    teacherId = ctx.seeded.teacherId;
    registrarId = ctx.seeded.registrarId;
    directorId = ctx.seeded.directorId;

    await Admin.updateOne({ _id: teacherId, schoolId }, { $set: { department: 'Science' } });

    const directorLogin = await login('director', { schoolId });
    assert.equal(directorLogin.status, 200);
    directorCookie = directorLogin.cookie;

    const teacherLogin = await login('teacher', { schoolId });
    assert.equal(teacherLogin.status, 200);
    teacherCookie = teacherLogin.cookie;

    const academicLogin = await login('academics', { schoolId });
    assert.equal(academicLogin.status, 200);
    academicCookie = academicLogin.cookie;

    const now = new Date();
    const pendingTeacher = await makeRequest({
      fromDate: dateKey(0),
      toDate: dateKey(1),
      reason: 'Science department workshop'
    });
    pendingTeacherId = String(pendingTeacher._id);

    const pendingRegistrar = await makeRequest({
      fromDate: dateKey(5),
      toDate: dateKey(6),
      requestedBy: 'registrar',
      requestedByName: 'Registrar Snapshot',
      staffRequesterId: registrarId,
      approverRoles: ['academics', 'admin'],
      reason: 'Registrar training'
    });
    pendingRegistrarId = String(pendingRegistrar._id);

    const approvedCurrent = await makeRequest({
      fromDate: dateKey(-1),
      toDate: dateKey(1),
      requestedBy: 'academics',
      requestedByName: 'Academic Snapshot',
      staffRequesterId: ctx.seeded.academicId,
      approverRoles: ['admin'],
      status: 'approved',
      approvedByName: 'Test Director',
      reviewedAt: now,
      approvedAt: now,
      reason: 'Approved current leave'
    });
    approvedCurrentId = String(approvedCurrent._id);

    await makeRequest({
      fromDate: dateKey(5),
      toDate: dateKey(7),
      requestedBy: 'registrar',
      requestedByName: 'Registrar Snapshot',
      staffRequesterId: registrarId,
      approverRoles: ['academics', 'admin'],
      status: 'approved',
      approvedByName: 'Test Director',
      reviewedAt: now,
      approvedAt: now,
      reason: 'Approved upcoming leave'
    });

    await makeRequest({
      fromDate: dateKey(2),
      toDate: dateKey(2),
      requestedBy: 'subject_teacher',
      requestedByName: 'Rejected Snapshot',
      staffRequesterId: teacherId,
      approverRoles: ['academics', 'admin'],
      status: 'rejected',
      approvedByName: 'Test Director',
      reviewedAt: now,
      approvedAt: now,
      rejectionReason: 'Coverage unavailable'
    });

    const own = await makeRequest({
      fromDate: dateKey(3),
      toDate: dateKey(3),
      requestedBy: 'admin',
      requestedByName: 'Test Director',
      staffRequesterId: directorId,
      approverRoles: ['academics'],
      reason: 'Director personal leave'
    });
    directorOwnId = String(own._id);

    await makeRequest({
      fromDate: dateKey(1),
      toDate: dateKey(1),
      studentId: ctx.seeded.studentId,
      requestedBy: 'student',
      requestedByName: 'Student Request',
      staffRequesterId: '',
      approverRoles: ['homeroom_teacher', 'academics'],
      reason: 'Student absence'
    });

    const otherSchool = await School.create({ name: 'Other Test School' });
    foreignSchoolId = String(otherSchool._id);
    const foreign = await AbsenceRequest.create({
      schoolId: otherSchool._id,
      studentId: '',
      dates: [dateKey(1)],
      fromDate: dateKey(1),
      toDate: dateKey(1),
      type: 'leave',
      reason: 'Foreign school leave',
      status: 'pending_approval',
      requestedBy: 'subject_teacher',
      requestedByName: 'Foreign Teacher',
      staffRequesterId: teacherId,
      approverRoles: ['admin']
    });
    foreignRequestId = String(foreign._id);
    createdIds.push(foreignRequestId);
  });

  after(async () => {
    if (createdIds.length) {
      await AbsenceRequest.deleteMany({ _id: { $in: createdIds } });
    }
    if (foreignSchoolId) {
      await School.deleteOne({ _id: foreignSchoolId });
    }
    if (teacherId) {
      await Admin.updateOne({ _id: teacherId }, { $unset: { department: 1 } });
    }
    await closeServer();
  });

  it('requires a director session and keeps the overview school-scoped', async () => {
    const anon = await request('GET', '/api/absence/director-overview');
    assert.equal(anon.status, 401);

    const teacher = await request('GET', '/api/absence/director-overview', { cookie: teacherCookie });
    assert.equal(teacher.status, 403);

    const academics = await request('GET', '/api/absence/director-overview', { cookie: academicCookie });
    assert.equal(academics.status, 403);

    const director = await request('GET', `/api/absence/director-overview?month=${monthKey()}`, {
      cookie: directorCookie
    });
    assert.equal(director.status, 200);
    assert.equal(director.data.summary.total, 5);
    assert.equal(director.data.summary.pendingApprovals, 2);
    assert.equal(director.data.summary.approvedThisMonth, 2);
    assert.equal(director.data.summary.rejectedThisMonth, 1);
    assert.equal(director.data.summary.currentlyOnLeave, 1);
    assert.equal(director.data.summary.upcomingAbsences, 1);
    assert.equal(director.data.today, dateKey(0));
    assert.equal(director.data.upcomingWindowDays, 14);

    const calendarIds = director.data.calendar.map((row) => row._id);
    assert.ok(calendarIds.includes(pendingTeacherId));
    assert.ok(calendarIds.includes(approvedCurrentId));
    assert.ok(!calendarIds.includes(directorOwnId), 'director must not review their own request');
    assert.ok(!calendarIds.includes(foreignRequestId), 'other schools must never leak into the overview');
    assert.ok(director.data.calendar.every((row) => row.status !== 'pending'), 'only staff requests are included');
    assert.ok(director.data.calendar.some((row) => row.status === 'pending_approval'));
    assert.ok(director.data.calendar.some((row) => row.status === 'approved'));
  });

  it('returns the same authorised staff queue with live role and department data', async () => {
    const queue = await request('GET', '/api/absence/all?scope=incoming', { cookie: directorCookie });
    assert.equal(queue.status, 200);
    assert.equal(queue.data.requests.length, 5);

    const teacherRow = queue.data.requests.find((row) => row._id === pendingTeacherId);
    assert.ok(teacherRow);
    assert.equal(teacherRow.studentName, 'Test Teacher');
    assert.equal(teacherRow.requesterRole, 'homeroom_teacher');
    assert.equal(teacherRow.requesterDepartment, 'Science');
    assert.equal(teacherRow.isStaffRequest, true);
    assert.equal(teacherRow.canDecide, true);

    assert.ok(!queue.data.requests.some((row) => row._id === directorOwnId));
    assert.ok(!queue.data.requests.some((row) => row.requestedBy === 'student'));
    assert.ok(queue.data.requests.every((row) => row.isStaffRequest === true));
  });

  it('persists a director decision and refreshes the real pending and approved counts', async () => {
    const crossSchool = await request('POST', `/api/absence/${foreignRequestId}/decision`, {
      cookie: directorCookie,
      body: { decision: 'approve', remarks: 'Cross-school decisions must be impossible.' }
    });
    assert.equal(crossSchool.status, 404);

    const denied = await request('POST', `/api/absence/${pendingRegistrarId}/decision`, {
      cookie: teacherCookie,
      body: { decision: 'approve', remarks: 'Teacher should not decide this.' }
    });
    assert.equal(denied.status, 403);

    const ownDecision = await request('POST', `/api/absence/${directorOwnId}/decision`, {
      cookie: directorCookie,
      body: { decision: 'approve', remarks: 'Self approval must be denied.' }
    });
    assert.ok([403, 404].includes(ownDecision.status));

    const decision = await request('POST', `/api/absence/${pendingTeacherId}/decision`, {
      cookie: directorCookie,
      body: { decision: 'approve', remarks: 'Cover arranged.' }
    });
    assert.equal(decision.status, 200);
    assert.equal(decision.data.request.status, 'approved');

    const duplicate = await request('POST', `/api/absence/${pendingTeacherId}/decision`, {
      cookie: directorCookie,
      body: { decision: 'reject', remarks: 'A decided request cannot be changed.' }
    });
    assert.equal(duplicate.status, 400);

    const overview = await request('GET', `/api/absence/director-overview?month=${monthKey()}`, {
      cookie: directorCookie
    });
    assert.equal(overview.status, 200);
    assert.equal(overview.data.summary.pendingApprovals, 1);
    assert.equal(overview.data.summary.approvedThisMonth, 3);
    assert.equal(overview.data.summary.approved, 3);

    const queue = await request('GET', '/api/absence/all?scope=incoming', { cookie: directorCookie });
    const decidedRow = queue.data.requests.find((row) => row._id === pendingTeacherId);
    assert.equal(decidedRow.status, 'approved');
    assert.equal(decidedRow.canDecide, false);
    assert.equal(decidedRow.approvedByName, 'Test Director');
  });
});
