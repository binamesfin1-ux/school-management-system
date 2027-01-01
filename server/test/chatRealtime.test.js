const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');
const { startServer, closeServer, login, request } = require('./helpers');

let ctx;
let studentToken;
let teacherToken;
let studentCookie;
const openSockets = [];

before(async () => {
  ctx = await startServer();
  const student = await login('student', { schoolId: ctx.seeded.schoolId });
  const teacher = await login('teacher', { schoolId: ctx.seeded.schoolId });
  studentToken = student.data.token;
  teacherToken = teacher.data.token;
  studentCookie = student.cookie;
});

after(async () => {
  for (const s of openSockets) {
    try { s.terminate(); } catch { /* already closed */ }
  }
  await closeServer();
});

// Collect every frame a socket receives so assertions can wait for one instead of
// racing the broadcast.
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

async function waitFor(frames, predicate, label, ms = 4000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const hit = frames.find(predicate);
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out waiting for ${label}; saw ${JSON.stringify(frames.map((f) => f.type))}`);
}

async function makeRoom() {
  const { Room, RoomParticipant } = require('../src/models');
  const room = await Room.create({
    schoolId: ctx.seeded.schoolId,
    type: 'direct',
    creatorType: 'student',
    creatorId: ctx.seeded.studentId,
    isPublic: true
  });
  await RoomParticipant.create([
    { roomId: room._id, userType: 'student', userIdentifier: ctx.seeded.studentId, role: 'owner' },
    { roomId: room._id, userType: 'admin', userIdentifier: ctx.seeded.teacherId, role: 'member' }
  ]);
  return String(room._id);
}

// The sender used to be excluded from its own broadcast (skipWs) while the client
// had no optimistic insert, so a sent message stayed invisible until a refresh.
test('the sender receives an echo of its own chat message', async () => {
  const roomId = await makeRoom();
  const ws = open(studentToken, 'student');
  await waitForOpen(ws);
  const frames = collect(ws);

  ws.send(JSON.stringify({ type: 'chat_message', roomId, content: 'echo please' }));

  const frame = await waitFor(
    frames,
    (f) => f.type === 'new_message' && f.message && f.message.content === 'echo please',
    'sender echo'
  );
  assert.equal(frame.roomId, roomId);
  assert.ok(frame.message._id, 'echo must carry the saved document id so the client can de-duplicate');
});

test('the other participant receives the message live', async () => {
  const roomId = await makeRoom();
  const teacher = open(teacherToken, 'admin');
  const student = open(studentToken, 'student');
  await waitForOpen(teacher);
  await waitForOpen(student);
  const teacherFrames = collect(teacher);

  student.send(JSON.stringify({ type: 'chat_message', roomId, content: 'hello teacher' }));

  const frame = await waitFor(
    teacherFrames,
    (f) => f.type === 'new_message' && f.message && f.message.content === 'hello teacher',
    'receiver delivery'
  );
  assert.equal(frame.roomId, roomId);
});

// Every client filters new_message on data.roomId, so a frame that omits it is
// silently discarded on arrival. This asserts the field clients depend on.
test('new_message frames carry a top-level roomId', async () => {
  const roomId = await makeRoom();
  const ws = open(studentToken, 'student');
  await waitForOpen(ws);
  const frames = collect(ws);

  ws.send(JSON.stringify({ type: 'chat_message', roomId, content: 'roomid check' }));

  const frame = await waitFor(
    frames,
    (f) => f.type === 'new_message' && f.message && f.message.content === 'roomid check',
    'frame with roomId'
  );
  assert.equal(typeof frame.roomId, 'string');
  assert.equal(frame.roomId, roomId);
  // Clients read the nested document's roomId, which must agree with the top level.
  assert.equal(String(frame.message.roomId), roomId);
});

// A message the server declines used to produce no frame at all, leaving the
// sender staring at a cleared input box with no error and no way to retry.
test('a declined socket send is answered so the client can fall back to REST', async () => {
  const { Room } = require('../src/models');
  // A room the sender is not a participant of.
  const room = await Room.create({
    schoolId: ctx.seeded.schoolId,
    type: 'direct',
    creatorType: 'student',
    creatorId: ctx.seeded.studentId,
    isPublic: true
  });
  const ws = open(studentToken, 'student');
  await waitForOpen(ws);
  const frames = collect(ws);

  ws.send(JSON.stringify({ type: 'chat_message', roomId: String(room._id), content: 'nope' }));

  const frame = await waitFor(
    frames,
    (f) => f.type === 'chat_message_rejected',
    'rejection frame'
  );
  assert.ok(frame.reason, 'rejection must explain itself');
});

// The reported failure, reproduced through the endpoints the UI actually calls:
// the student opens the conversation with POST /chat/room/create (not a
// hand-inserted participant row) and then sends over the socket, with the teacher
// connected in the same school. The teacher must see it live and the student must
// see their own message without reloading.
test('a student and a teacher in a real conversation both receive messages live', async () => {
  const created = await request('POST', '/api/chat/room/create', {
    body: { targetUserType: 'admin', targetId: ctx.seeded.teacherId },
    cookie: studentCookie
  });
  assert.equal(created.status, 200, `room create failed: ${JSON.stringify(created.data)}`);
  const roomId = String(created.data.roomId);

  const student = open(studentToken, 'student');
  const teacher = open(teacherToken, 'admin');
  await waitForOpen(student);
  await waitForOpen(teacher);
  const studentFrames = collect(student);
  const teacherFrames = collect(teacher);

  student.send(JSON.stringify({ type: 'chat_message', roomId, content: 'live from the student' }));

  const toTeacher = await waitFor(
    teacherFrames,
    (f) => f.type === 'new_message' && f.message && f.message.content === 'live from the student',
    'teacher to receive the student message'
  );
  assert.equal(toTeacher.roomId, roomId);

  const toStudent = await waitFor(
    studentFrames,
    (f) => f.type === 'new_message' && f.message && f.message.content === 'live from the student',
    'student to receive their own echo'
  );
  assert.equal(toStudent.roomId, roomId);
});

// And the other direction, so a teacher reply is not silently lost either.
test('a teacher reply reaches the student live', async () => {
  const created = await request('POST', '/api/chat/room/create', {
    body: { targetUserType: 'admin', targetId: ctx.seeded.teacherId },
    cookie: studentCookie
  });
  const roomId = String(created.data.roomId);

  const student = open(studentToken, 'student');
  const teacher = open(teacherToken, 'admin');
  await waitForOpen(student);
  await waitForOpen(teacher);
  const studentFrames = collect(student);

  teacher.send(JSON.stringify({ type: 'chat_message', roomId, content: 'reply from the teacher' }));

  const frame = await waitFor(
    studentFrames,
    (f) => f.type === 'new_message' && f.message && f.message.content === 'reply from the teacher',
    'student to receive the teacher reply'
  );
  assert.equal(frame.roomId, roomId);
});

// The socket must survive authentication quickly: a frame sent the instant the
// browser reports `open` used to have no listener and vanish.
test('a message sent immediately after open is not dropped', async () => {
  const created = await request('POST', '/api/chat/room/create', {
    body: { targetUserType: 'admin', targetId: ctx.seeded.teacherId },
    cookie: studentCookie
  });
  const roomId = String(created.data.roomId);

  const ws = open(studentToken, 'student');
  const frames = collect(ws);
  // The browser's WebSocket can send the instant `open` fires, so a client that
  // mounts and immediately sends hits the window between the handshake completing
  // and the server finishing its presence writes. Sending from inside the open
  // handler reproduces that ordering exactly.
  ws.on('open', () => {
    ws.send(JSON.stringify({ type: 'chat_message', roomId, content: 'sent immediately' }));
  });

  const frame = await waitFor(
    frames,
    (f) => f.type === 'new_message' && f.message && f.message.content === 'sent immediately',
    'immediate send'
  );
  assert.equal(frame.roomId, roomId);
});

test('an unauthenticated socket is closed instead of left hanging', async () => {
  const ws = new WebSocket(`${ctx.wsUrl}?portal=student`);
  openSockets.push(ws);
  const closed = await new Promise((resolve) => {
    ws.once('close', () => resolve(true));
    ws.once('error', () => resolve(true));
    setTimeout(() => resolve(false), 3000);
  });
  assert.equal(closed, true, 'a socket without a token must not stay connected');
});