const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const WebSocket = require('ws');
const { startServer, closeServer, login, request } = require('./helpers');
const { School, Student, Exam, ExamSession, Notification, Parent } = require('../src/models');

// WebSocket message handlers sit outside the Express middleware chain, so nothing
// authorises them for free. These tests pin the authorisation that has to be
// written by hand in each handler.
//
// The exam-proctoring case is the serious one: `exam_event` increments a
// violation counter that force-submits the exam at ten. It used to look the
// session up by id alone, so any student socket could drive a classmate to an
// automatic fail. An integration test is the only thing that catches this -- a
// unit test of the handler would have passed just as happily before the fix.

let ctx;
const schoolId = () => ctx.seeded.schoolId;
const openSockets = [];

before(async () => {
  ctx = await startServer();
});

after(async () => {
  for (const s of openSockets) {
    try { s.terminate(); } catch { /* already closed */ }
  }
  await closeServer();
});

function collect(ws) {
  const frames = [];
  ws.on('message', (raw) => {
    try { frames.push(JSON.parse(raw.toString())); } catch { /* ignore noise */ }
  });
  return frames;
}

function open(token, portal) {
  const ws = new WebSocket(`${ctx.wsUrl}?token=${encodeURIComponent(token)}&portal=${portal}`);
  openSockets.push(ws);
  return ws;
}

function waitForOpen(ws) {
  return new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
}

// Open a socket and wait until the hub has acknowledged the connection, so a
// message cannot be sent into a socket that has not been bound yet.
async function openBound(token, portal) {
  const ws = open(token, portal);
  const frames = collect(ws);
  await waitForOpen(ws);
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    if (frames.some((f) => f.type === 'connected')) return { ws, frames };
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('socket never reported connected');
}

async function settle(ms = 350) {
  await new Promise((r) => setTimeout(r, ms));
}

// ------------------------------------------------- exam proctoring ownership

test('a student cannot record violations against another student\'s session', async () => {
  // Two students sit the same exam. The attacker tries to inflate the victim's
  // violation count.
  const victim = await Student.create({
    schoolId: schoolId(), studentId: 'RT2001', firstName: 'Vic', lastName: 'Tim',
    grade: 11, section: 'A', passwordHash: await bcrypt.hash('student123', 10),
    mustChangePassword: false
  });
  const attacker = await Student.create({
    schoolId: schoolId(), studentId: 'RT2002', firstName: 'Att', lastName: 'Acker',
    grade: 11, section: 'A', passwordHash: await bcrypt.hash('student123', 10),
    mustChangePassword: false
  });

  const exam = await Exam.create({
    schoolId: schoolId(), title: 'Realtime ownership exam', gradeLevel: 11,
    createdBy: ctx.seeded.directorId, status: 'active', maxMarks: 10
  });
  const victimSession = await ExamSession.create({
    examId: exam._id, schoolId: schoolId(), studentId: victim.studentId,
    endTime: new Date(Date.now() + 600000), status: 'in_progress'
  });

  const attackerLogin = await request('POST', '/api/auth/login', {
    body: { schoolId: schoolId(), username: attacker.studentId, password: 'student123' }
  });
  assert.equal(attackerLogin.status, 200, JSON.stringify(attackerLogin.data));

  const { ws } = await openBound(attackerLogin.data.token, 'student');
  // Fire several events at the victim's session, including the exact id.
  for (let i = 0; i < 3; i += 1) {
    ws.send(JSON.stringify({
      type: 'exam_event', sessionId: String(victimSession._id), event: 'tab_switch'
    }));
  }
  await settle();

  const after = await ExamSession.findById(victimSession._id).lean();
  assert.equal(after.cheatFlags, 0, "a classmate must not be able to move another student's violation counter");
  assert.equal((after.cheatEvents || []).length, 0);

  // And the victim recording their own event must still work -- the fix must not
  // become a blanket refusal.
  const victimLogin = await request('POST', '/api/auth/login', {
    body: { schoolId: schoolId(), username: victim.studentId, password: 'student123' }
  });
  const victimSocket = await openBound(victimLogin.data.token, 'student');
  victimSocket.ws.send(JSON.stringify({
    type: 'exam_event', sessionId: String(victimSession._id), event: 'blur'
  }));
  await settle();

  const selfRecorded = await ExamSession.findById(victimSession._id).lean();
  assert.equal(selfRecorded.cheatFlags, 1, 'a student must still be able to report their own violation');
  assert.equal(selfRecorded.cheatEvents.length, 1);
  assert.equal(selfRecorded.cheatEvents[0].type, 'window_blur');
});

test('a staff socket cannot record exam violations for a student', async () => {
  const student = await Student.create({
    schoolId: schoolId(), studentId: 'RT2003', firstName: 'Sta', lastName: 'Ff',
    grade: 11, section: 'A', passwordHash: await bcrypt.hash('student123', 10),
    mustChangePassword: false
  });
  const exam = await Exam.create({
    schoolId: schoolId(), title: 'Staff cannot flag', gradeLevel: 11,
    createdBy: ctx.seeded.directorId, status: 'active', maxMarks: 10
  });
  const session = await ExamSession.create({
    examId: exam._id, schoolId: schoolId(), studentId: student.studentId,
    endTime: new Date(Date.now() + 600000), status: 'in_progress'
  });

  const director = await login('director', { schoolId: schoolId() });
  const { ws } = await openBound(director.data.token, 'admin');
  ws.send(JSON.stringify({
    type: 'exam_event', sessionId: String(session._id), event: 'copy_paste'
  }));
  await settle();

  const after = await ExamSession.findById(session._id).lean();
  assert.equal(after.cheatFlags, 0,
    'proctoring events come from the student device; staff must not forge them');
});

// ------------------------------------------------------- exam control / roles

test('a registrar socket cannot start or stop an exam', async () => {
  const exam = await Exam.create({
    schoolId: schoolId(), title: 'Registrar must not control', gradeLevel: 11,
    createdBy: ctx.seeded.directorId, status: 'pending', maxMarks: 10
  });

  const registrar = await login('registrar', { schoolId: schoolId() });
  const { ws } = await openBound(registrar.data.token, 'admin');
  ws.send(JSON.stringify({ type: 'admin_exam_control', examId: String(exam._id), action: 'start' }));
  ws.send(JSON.stringify({ type: 'admin_exam_control', examId: String(exam._id), action: 'stop' }));
  await settle();

  const after = await Exam.findById(exam._id).lean();
  assert.equal(after.status, 'pending', 'running an exam is not a registrar capability');
});

test('the academic coordinator can start an exam over the socket', async () => {
  const exam = await Exam.create({
    schoolId: schoolId(), title: 'Coordinator controls', gradeLevel: 11,
    createdBy: ctx.seeded.academicId, status: 'pending', maxMarks: 10
  });
  const academic = await login('academics', { schoolId: schoolId() });
  const { ws } = await openBound(academic.data.token, 'admin');
  ws.send(JSON.stringify({ type: 'admin_exam_control', examId: String(exam._id), action: 'start' }));

  const deadline = Date.now() + 4000;
  let after = null;
  while (Date.now() < deadline) {
    after = await Exam.findById(exam._id).lean();
    if (after.status === 'active') break;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(after.status, 'active', 'the academic coordinator owns exam delivery');
});

test('one school cannot control another school\'s exam', async () => {
  // Cross-tenant: the director of school A names an exam id belonging to school B.
  // The write must be scoped by school, not merely by "is this a staff socket".
  const otherSchool = await School.create({ name: 'Other School' });
  const foreignExam = await Exam.create({
    schoolId: otherSchool._id, title: 'Foreign exam', gradeLevel: 9,
    createdBy: ctx.seeded.directorId, status: 'active', maxMarks: 10
  });

  const director = await login('director', { schoolId: schoolId() });
  const { ws } = await openBound(director.data.token, 'admin');
  ws.send(JSON.stringify({ type: 'admin_exam_control', examId: String(foreignExam._id), action: 'stop' }));
  await settle(500);

  const after = await Exam.findById(foreignExam._id).lean();
  assert.equal(after.status, 'active', 'another school\'s exam must be untouched');
});

test('an unknown exam-control action is ignored', async () => {
  const exam = await Exam.create({
    schoolId: schoolId(), title: 'Unknown action', gradeLevel: 9,
    createdBy: ctx.seeded.directorId, status: 'pending', maxMarks: 10
  });
  const academic = await login('academics', { schoolId: schoolId() });
  const { ws } = await openBound(academic.data.token, 'admin');
  ws.send(JSON.stringify({ type: 'admin_exam_control', examId: String(exam._id), action: 'delete_everything' }));
  await settle();

  const after = await Exam.findById(exam._id).lean();
  assert.equal(after.status, 'pending');
});

// ------------------------------------------------------------- broadcasting

test('a registrar socket cannot broadcast to every student', async () => {
  const registrar = await login('registrar', { schoolId: schoolId() });
  const { ws } = await openBound(registrar.data.token, 'admin');
  ws.send(JSON.stringify({ type: 'admin_broadcast', content: 'unauthorised notice' }));
  await settle();

  assert.equal(await Notification.countDocuments({ content: 'unauthorised notice' }), 0,
    'a broadcast reaches every student in the school, so it must be a capability');
});

test('the director can still broadcast', async () => {
  const director = await login('director', { schoolId: schoolId() });
  const { ws } = await openBound(director.data.token, 'admin');
  ws.send(JSON.stringify({ type: 'admin_broadcast', content: 'School closes early' }));

  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    if (await Notification.countDocuments({ content: 'School closes early' })) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.ok(await Notification.countDocuments({ content: 'School closes early' }),
    'the director keeps the broadcast capability');
});

test('an empty broadcast is not stored', async () => {
  const director = await login('director', { schoolId: schoolId() });
  const { ws } = await openBound(director.data.token, 'admin');
  ws.send(JSON.stringify({ type: 'admin_broadcast', content: '   ' }));
  await settle();

  const blank = await Notification.find({ content: '   ' }).lean();
  assert.equal(blank.length, 0, 'a blank broadcast would notify every student with nothing');
});

// ------------------------------------------- subject analytics authentication

// The endpoint had no guard at all. Anonymous callers dereferenced an undefined
// session (a 500 instead of a 401), and the parent branch read req.parent, which
// only requireParent populates -- so the whole parent branch threw and the
// parent's Subject Analytics page never rendered.
test('subject analytics refuses an anonymous caller', async () => {
  const res = await request('GET', '/api/analytics/subjects');
  assert.equal(res.status, 401);
});

test('subject analytics refuses a staff caller', async () => {
  const director = await login('director', { schoolId: schoolId() });
  const res = await request('GET', '/api/analytics/subjects', { cookie: director.cookie });
  // Signed in, wrong portal: 403, not 401.
  assert.equal(res.status, 403);
});

test('a student can read their own subject analytics', async () => {
  const student = await login('student', { schoolId: schoolId() });
  const res = await request('GET', '/api/analytics/subjects', { cookie: student.cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.ok(Array.isArray(res.data.subjects));
  assert.equal(res.data.student.studentId, ctx.seeded.studentId,
    'a student must only ever see themselves');
});

test('a parent can read a linked child and nobody else', async () => {
  const linked = await Student.create({
    schoolId: schoolId(), studentId: 'RT3001', firstName: 'Lin', lastName: 'Ked',
    grade: 10, section: 'A'
  });
  const stranger = await Student.create({
    schoolId: schoolId(), studentId: 'RT3002', firstName: 'Stran', lastName: 'Ger',
    grade: 10, section: 'B'
  });
  const parent = await Parent.create({
    schoolId: schoolId(), username: 'rt_parent', fullName: 'RT Parent',
    passwordHash: await bcrypt.hash('parent123', 10), studentIds: [linked.studentId]
  });

  const loginRes = await request('POST', '/api/auth/login', {
    body: { schoolId: schoolId(), username: parent.username, password: 'parent123' }
  });
  assert.equal(loginRes.status, 200, JSON.stringify(loginRes.data));

  const own = await request('GET', `/api/analytics/subjects?studentId=${linked.studentId}`, {
    cookie: loginRes.cookie
  });
  assert.equal(own.status, 200, JSON.stringify(own.data));
  assert.equal(own.data.student.studentId, linked.studentId);

  // Editing the query parameter must not reach another family.
  const other = await request('GET', `/api/analytics/subjects?studentId=${stranger.studentId}`, {
    cookie: loginRes.cookie
  });
  assert.equal(other.status, 403);
  assert.match(other.data.error, /not linked/i);

  // Nor may it name its own account to pull the seeded student's marks.
  const seeded = await request('GET', `/api/analytics/subjects?studentId=${ctx.seeded.studentId}`, {
    cookie: loginRes.cookie
  });
  assert.equal(seeded.status, 403);
});

// ------------------------------------------------- WebRTC call signaling

// Call frames are relayed verbatim from whatever the client claims, so the list
// of what must NOT be trusted is short but absolute: the messenger is the
// socket's verified identity, and the displayed name is the account's real name.
test('a call offer cannot spoof the caller name', async () => {
  const student = await login('student', { schoolId: schoolId() });
  const director = await login('admin', { schoolId: schoolId() });

  const caller = await openBound(student.data.token, 'student');
  const callee = await openBound(director.data.token, 'admin');

  caller.ws.send(JSON.stringify({
    type: 'call_offer', callId: 'call-spoof-test',
    to: { userType: 'admin', userId: String(ctx.seeded.directorId) },
    callerName: 'Dr. Impersonator',
    offer: { sdp: 'fake' }
  }));
  await settle();

  const frames = callee.frames.filter(f => f.type === 'call_offer');
  assert.equal(frames.length, 1, 'exactly one offer must be delivered');
  assert.equal(frames[0].caller, ctx.seeded.studentId);
  assert.equal(frames[0].callerType, 'student');
  assert.notEqual(frames[0].callerName, 'Dr. Impersonator',
    'the client-chosen caller name must be ignored');
  assert.equal(frames[0].callerName, 'Test Student',
    'the caller name must come from the account record');
});

test('signalling yourself is dropped and unknown target kinds are ignored', async () => {
  const student = await login('student', { schoolId: schoolId() });
  const { ws, frames } = await openBound(student.data.token, 'student');

  ws.send(JSON.stringify({
    type: 'call_offer', callId: 'call-self-test',
    to: { userType: 'student', userId: ctx.seeded.studentId },
    callerName: 'Ghost', offer: { sdp: 'fake' }
  }));
  ws.send(JSON.stringify({
    type: 'call_offer', callId: 'call-kind-test',
    to: { userType: 'alien', userId: 'x' },
    callerName: 'Ghost', offer: { sdp: 'fake' }
  }));
  await settle();

  const offers = frames.filter(f => f.type === 'call_offer');
  assert.equal(offers.length, 0, 'a self call or an unknown target kind reaches nobody');
});
