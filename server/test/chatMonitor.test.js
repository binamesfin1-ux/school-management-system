// Focused functional/security coverage for student-to-student Chat Monitor.
//
// The suite deliberately creates a second student, because the seeded fixture
// only has one. It proves the full path: direct-room eligibility, student
// reporting, duplicate suppression, deterministic detection, human workflow,
// temporary restrictions, audit events and cross-school isolation.

process.env.CHAT_AI_REVIEW = 'off';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const {
  startServer, closeServer, request, login
} = require('./helpers');
const {
  School, Student, Room, RoomParticipant, Message, Report,
  ModerationCase, ChatRestriction, Notification, StudentWarning, BehaviorEvent
} = require('../src/models');

let ctx;
let schoolId;
let director;
let academic;
let teacher;
let studentA;
let studentB;
let studentAId = 'STU1001';
let studentBId = 'STU1002';
let studentRoomId;
let threatCaseId;

async function createStudent(id, first, last, password = 'student123') {
  return Student.create({
    schoolId,
    studentId: id,
    firstName: first,
    lastName: last,
    grade: 11,
    section: 'A',
    passwordHash: await bcrypt.hash(password, 10),
    mustChangePassword: false
  });
}

async function loginStudent(id, password = 'student123') {
  return request('POST', '/api/auth/login', {
    body: { schoolId, username: id, password }
  });
}

async function sendAs(session, roomId, content) {
  return request('POST', '/api/chat/message', {
    cookie: session.cookie,
    body: { roomId, content }
  });
}

before(async () => {
  ctx = await startServer();
  schoolId = ctx.seeded.schoolId;
  await createStudent(studentBId, 'Second', 'Student');

  director = await login('director', { schoolId });
  academic = await login('academics', { schoolId });
  teacher = await login('teacher', { schoolId });
  studentA = await login('student', { schoolId });
  studentB = await loginStudent(studentBId);
  assert.equal(director.status, 200);
  assert.equal(academic.status, 200);
  assert.equal(teacher.status, 200);
  assert.equal(studentA.status, 200);
  assert.equal(studentB.status, 200);
});

after(async () => {
  await closeServer();
});

test('a student can open a direct classmate conversation and message', async () => {
  const created = await request('POST', '/api/chat/room/create', {
    cookie: studentA.cookie,
    body: { targetUserType: 'student', targetId: studentBId }
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  studentRoomId = created.data.roomId;
  assert.ok(studentRoomId);

  const room = await Room.findById(studentRoomId);
  assert.equal(room.type, 'direct');
  assert.equal(await RoomParticipant.countDocuments({ roomId: studentRoomId }), 2);

  const sent = await sendAs(studentA, studentRoomId, 'Hello, can we study for the test?');
  assert.equal(sent.status, 200, JSON.stringify(sent.data));
  assert.equal(sent.data.message.content, 'Hello, can we study for the test?');
});

test('a student report creates a confidential case for authorized reviewers', async () => {
  const messages = await request('GET', `/api/chat/messages?roomId=${studentRoomId}`, {
    cookie: studentB.cookie
  });
  assert.equal(messages.status, 200);
  const target = messages.data.messages.find((m) => m.content.includes('study for the test'));
  assert.ok(target?._id);

  const report = await request('POST', '/api/chat/reports', {
    cookie: studentB.cookie,
    body: {
      roomId: studentRoomId,
      msgId: target._id,
      category: 'bullying',
      explanation: 'The message felt targeted.',
      ongoing: false
    }
  });
  assert.equal(report.status, 201, JSON.stringify(report.data));
  assert.equal(report.data.received, true);

  const duplicate = await request('POST', '/api/chat/reports', {
    cookie: studentB.cookie,
    body: { roomId: studentRoomId, msgId: target._id, category: 'bullying' }
  });
  assert.equal(duplicate.status, 409);

  const stored = await Report.findOne({ schoolId, type: 'chat_report', msgId: target._id });
  assert.ok(stored);
  assert.equal(await Report.countDocuments({ schoolId, type: 'chat_report', msgId: target._id }), 1);
  assert.ok(stored.caseId);
});

test('report categories are configurable without disabling threat detection', async () => {
  const hidden = await request('PATCH', '/api/admin/chat-monitor/settings', {
    cookie: director.cookie,
    body: { enabledCategories: ['bullying', 'threats'] }
  });
  assert.equal(hidden.status, 200, JSON.stringify(hidden.data));
  assert.deepEqual(hidden.data.settings.enabledCategories.sort(), ['bullying', 'threats']);

  const empty = await request('PATCH', '/api/admin/chat-monitor/settings', {
    cookie: director.cookie,
    body: { enabledCategories: [] }
  });
  assert.equal(empty.status, 400);

  const community = await request('GET', '/api/chat/community', { cookie: studentB.cookie });
  assert.equal(community.status, 200);
  assert.deepEqual(community.data.categories.map((c) => c.value).sort(), ['bullying', 'threats']);

  const messages = await request('GET', `/api/chat/messages?roomId=${studentRoomId}`, { cookie: studentB.cookie });
  const target = messages.data.messages.find((m) => m.content.includes('study for the test'));
  const rejected = await request('POST', '/api/chat/reports', {
    cookie: studentB.cookie,
    body: { roomId: studentRoomId, msgId: target._id, category: 'other' }
  });
  assert.equal(rejected.status, 400);

  const restored = await request('PATCH', '/api/admin/chat-monitor/settings', {
    cookie: director.cookie,
    body: { enabledCategories: ['bullying', 'threats', 'hate', 'unwanted_contact', 'spam', 'privacy', 'impersonation', 'harmful', 'other'] }
  });
  assert.equal(restored.status, 200);
});

test('monitor endpoints refuse students and teachers, and accept the academic coordinator', async () => {
  const asStudent = await request('GET', '/api/admin/chat-monitor/overview', { cookie: studentB.cookie });
  assert.equal(asStudent.status, 403);

  const asTeacher = await request('GET', '/api/admin/chat-monitor/overview', { cookie: teacher.cookie });
  assert.equal(asTeacher.status, 403);

  const asAcademic = await request('GET', '/api/admin/chat-monitor/overview', { cookie: academic.cookie });
  assert.equal(asAcademic.status, 200, JSON.stringify(asAcademic.data));

  const asDirector = await request('GET', '/api/admin/chat-monitor/overview', { cookie: director.cookie });
  assert.equal(asDirector.status, 200);
  assert.equal(asDirector.data.openAlerts, 1);
  assert.equal(asDirector.data.flaggedConversations, 1);
});

test('the case detail limits context, preserves confidentiality and includes real audit history', async () => {
  const list = await request('GET', '/api/admin/chat-monitor/cases', { cookie: director.cookie });
  assert.equal(list.status, 200);
  assert.equal(list.data.items.length, 1);
  const caseId = list.data.items[0]._id;

  const detail = await request('GET', `/api/admin/chat-monitor/cases/${caseId}`, { cookie: director.cookie });
  assert.equal(detail.status, 200, JSON.stringify(detail.data));
  assert.equal(detail.data.case.participantProfiles.length, 2);
  assert.ok(detail.data.context.length <= 11);
  assert.ok(detail.data.context.some((m) => m.content.includes('study for the test')));
  assert.equal(detail.data.reports.length, 1);
  assert.equal(detail.data.reports[0].confidential, true);
  assert.equal(detail.data.reports[0].reporterName, 'Second Student');
  assert.ok(detail.data.events.some((e) => e.action === 'case_opened'));
});

test('teacher-student and mixed group conversations are never opened as cases', async () => {
  const mixed = await Room.create({ schoolId, type: 'direct', createdBy: studentAId });
  await RoomParticipant.create([
    { roomId: mixed._id, userType: 'student', userIdentifier: studentAId },
    { roomId: mixed._id, userType: 'admin', userIdentifier: ctx.seeded.teacherId }
  ]);

  const mixedSend = await sendAs(studentA, mixed._id, 'I will hurt you');
  assert.equal(mixedSend.status, 200, JSON.stringify(mixedSend.data));
  assert.equal(await ModerationCase.countDocuments({ schoolId, roomId: mixed._id }), 0);

  const group = await Room.create({ schoolId, type: 'group', name: 'Class group', createdBy: studentAId });
  await RoomParticipant.create([
    { roomId: group._id, userType: 'student', userIdentifier: studentAId },
    { roomId: group._id, userType: 'student', userIdentifier: studentBId },
    { roomId: group._id, userType: 'admin', userIdentifier: ctx.seeded.teacherId }
  ]);
  const groupSend = await sendAs(studentA, group._id, 'I will hurt you');
  assert.equal(groupSend.status, 200, JSON.stringify(groupSend.data));
  assert.equal(await ModerationCase.countDocuments({ schoolId, roomId: group._id }), 0);
});

test('a clear threat opens one advisory case without automatic discipline', async () => {
  const sent = await sendAs(studentA, studentRoomId, 'I will hurt you after school');
  assert.equal(sent.status, 200, JSON.stringify(sent.data));
  assert.equal(sent.data.message.isFlagged, true);

  const flagged = await Message.findOne({ roomId: studentRoomId, content: /hurt you after school/ });
  assert.ok(flagged);
  assert.equal(flagged.isFlagged, true);

  const cases = await ModerationCase.find({ schoolId, roomId: studentRoomId, category: 'threats' });
  assert.equal(cases.length, 1);
  assert.equal(cases[0].source, 'automated_rule');
  assert.equal(cases[0].severity, 'high');
  assert.equal(cases[0].status, 'new');
  threatCaseId = String(cases[0]._id);

  // The system opened a case for a human. It must not have issued a warning or
  // changed behavioural standing on its own.
  assert.equal(await StudentWarning.countDocuments({ schoolId, studentId: studentAId }), 0);
  assert.equal(await BehaviorEvent.countDocuments({ schoolId, studentId: studentAId, eventType: 'chat_flag' }), 0);
});

test('flooding detection merges repeat signals into the same open case', async () => {
  const settings = await request('PATCH', '/api/admin/chat-monitor/settings', {
    cookie: director.cookie,
    body: { spamMessageLimit: 3, spamWindowMinutes: 5 }
  });
  assert.equal(settings.status, 200, JSON.stringify(settings.data));

  for (let i = 0; i < 4; i += 1) {
    const sent = await sendAs(studentA, studentRoomId, `flood message ${i % 2}`);
    assert.equal(sent.status, 200, JSON.stringify(sent.data));
  }

  const spamCases = await ModerationCase.find({ schoolId, roomId: studentRoomId, category: 'spam' });
  assert.equal(spamCases.length, 1, 'repeat alerts should merge into one open case');
  assert.ok(spamCases[0].reportCount >= 2);

  const allReports = await Report.countDocuments({ schoolId, roomId: studentRoomId, category: 'spam' });
  assert.ok(allReports >= 2);
});

test('the human workflow assigns, notes, warns and applies a temporary restriction', async () => {
  const patched = await request('PATCH', `/api/admin/chat-monitor/cases/${threatCaseId}`, {
    cookie: director.cookie,
    body: { status: 'under_review', assignedTo: ctx.seeded.academicId, reason: 'Triage started' }
  });
  assert.equal(patched.status, 200, JSON.stringify(patched.data));

  const detail = await request('GET', `/api/admin/chat-monitor/cases/${threatCaseId}`, { cookie: director.cookie });
  assert.equal(detail.data.case.assignedToName, 'Test Academics');
  assert.ok(detail.data.events.some((e) => e.action === 'assigned'));

  const note = await request('POST', `/api/admin/chat-monitor/cases/${threatCaseId}/notes`, {
    cookie: academic.cookie,
    body: { note: 'Checked the surrounding messages. Student was reminded of the guidelines.' }
  });
  assert.equal(note.status, 201, JSON.stringify(note.data));

  const wrongStudent = await request('POST', `/api/admin/chat-monitor/cases/${threatCaseId}/actions`, {
    cookie: director.cookie,
    body: { type: 'warning', studentId: studentBId, reason: 'This should not target the reporter.' }
  });
  assert.equal(wrongStudent.status, 400);

  const warning = await request('POST', `/api/admin/chat-monitor/cases/${threatCaseId}/actions`, {
    cookie: director.cookie,
    body: { type: 'warning', studentId: studentAId, reason: 'Use respectful language and do not threaten classmates.' }
  });
  assert.equal(warning.status, 200, JSON.stringify(warning.data));
  const reminder = await Notification.findOne({
    schoolId, recipientType: 'student', recipientId: studentAId, title: 'Chat safety reminder'
  });
  assert.ok(reminder);

  const restricted = await request('POST', `/api/admin/chat-monitor/cases/${threatCaseId}/actions`, {
    cookie: director.cookie,
    body: { type: 'restriction', durationHours: 1, studentId: studentAId, reason: 'Cooling-off period while the case is reviewed.' }
  });
  assert.equal(restricted.status, 201, JSON.stringify(restricted.data));
  const restriction = await ChatRestriction.findOne({
    schoolId, studentId: studentAId, revokedAt: null, expiresAt: { $gt: new Date() }
  });
  assert.ok(restriction);

  const blocked = await sendAs(studentA, studentRoomId, 'Can I still send this?');
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.restricted, true);

  const blockedRoom = await request('POST', '/api/chat/room/create', {
    cookie: studentA.cookie,
    body: { targetUserType: 'student', targetId: studentBId }
  });
  assert.equal(blockedRoom.status, 403);
  assert.equal(blockedRoom.data.restricted, true);

  const revoke = await request('POST', `/api/admin/chat-monitor/restrictions/${restriction._id}/revoke`, {
    cookie: director.cookie,
    body: { reason: 'The student acknowledged the reminder; restriction lifted.' }
  });
  assert.equal(revoke.status, 200, JSON.stringify(revoke.data));

  const allowed = await sendAs(studentA, studentRoomId, 'Thank you for reviewing this.');
  assert.equal(allowed.status, 200, JSON.stringify(allowed.data));
});

test('resolving a case updates the overview and preserves the decision', async () => {
  const resolved = await request('PATCH', `/api/admin/chat-monitor/cases/${threatCaseId}`, {
    cookie: director.cookie,
    body: { status: 'resolved', reason: 'Reviewed the context, warned the student and closed the case.' }
  });
  assert.equal(resolved.status, 200, JSON.stringify(resolved.data));

  const detail = await request('GET', `/api/admin/chat-monitor/cases/${threatCaseId}`, { cookie: director.cookie });
  assert.equal(detail.data.case.status, 'resolved');
  assert.equal(detail.data.case.resolvedByName, 'Test Director');
  assert.ok(detail.data.case.resolution.includes('Reviewed the context'));
  assert.ok(detail.data.events.some((e) => e.action === 'case_resolved'));

  const overview = await request('GET', '/api/admin/chat-monitor/overview', { cookie: director.cookie });
  assert.equal(overview.status, 200);
  assert.ok(overview.data.resolvedCases >= 1);

  const conversations = await request('GET', '/api/admin/chat-monitor/conversations', { cookie: director.cookie });
  assert.equal(conversations.status, 200);
  assert.ok(conversations.data.items.some((c) => String(c.roomId) === String(studentRoomId)));

  const activity = await request('GET', '/api/admin/chat-monitor/activity', { cookie: director.cookie });
  assert.equal(activity.status, 200);
  assert.ok(activity.data.items.some((e) => e.action === 'case_resolved'));
});

test('cross-school cases are invisible and teacher policy writes are refused', async () => {
  const otherSchool = await School.create({ name: 'Other School' });
  const foreign = await ModerationCase.create({
    schoolId: otherSchool._id,
    caseRef: 'CM-DEADBEEF',
    roomId: new (require('mongoose').Types.ObjectId)(),
    category: 'other',
    severity: 'low',
    severityRank: 1,
    status: 'new',
    source: 'student_report',
    sources: ['student_report'],
    participantNames: ['Other Student'],
    reportCount: 1,
    occurrenceCount: 1,
    lastActivityAt: new Date()
  });

  const hidden = await request('GET', `/api/admin/chat-monitor/cases/${foreign._id}`, { cookie: director.cookie });
  assert.equal(hidden.status, 404);

  const teacherSettings = await request('PATCH', '/api/admin/chat-monitor/settings', {
    cookie: teacher.cookie,
    body: { spamMessageLimit: 4 }
  });
  assert.equal(teacherSettings.status, 403);
});
