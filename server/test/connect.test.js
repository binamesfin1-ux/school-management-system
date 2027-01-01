const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { startServer, closeServer, login, request } = require('./helpers');

// EduProject Connect (Stage 1) backend additions:
//   - a reply quote is persisted on a message (and sanitized on the way in)
//   - GET /api/chat/room/:id/info describes a conversation for the context panel
// Both are additive over the existing chat surface, so these tests pin the new
// behaviour without re-testing the realtime paths covered by chatRealtime.test.js.

let ctx;
let studentCookie;
let teacherCookie;

before(async () => {
  ctx = await startServer();
  const student = await login('student', { schoolId: ctx.seeded.schoolId });
  const teacher = await login('teacher', { schoolId: ctx.seeded.schoolId });
  studentCookie = student.cookie;
  teacherCookie = teacher.cookie;
});

after(async () => {
  await closeServer();
});

// A direct room between the seeded student (owner) and the seeded teacher, opened
// through the real endpoint so participation is established the way the UI does it.
async function makeConversation() {
  const created = await request('POST', '/api/chat/room/create', {
    body: { targetUserType: 'admin', targetId: ctx.seeded.teacherId },
    cookie: studentCookie
  });
  assert.equal(created.status, 200, `room create failed: ${JSON.stringify(created.data)}`);
  return String(created.data.roomId);
}

test('a reply quote is stored on the message and returned to the caller', async () => {
  const roomId = await makeConversation();
  const originalId = new mongoose.Types.ObjectId().toString();

  const sent = await request('POST', '/api/chat/message', {
    body: {
      roomId,
      content: 'replying to you',
      replyTo: { msgId: originalId, senderName: 'Test Student', preview: 'the original' }
    },
    cookie: teacherCookie
  });

  assert.equal(sent.status, 200, `send failed: ${JSON.stringify(sent.data)}`);
  assert.ok(sent.data.message.replyTo, 'the saved message must carry the reply quote');
  assert.equal(sent.data.message.replyTo.msgId, originalId);
  assert.equal(sent.data.message.replyTo.senderName, 'Test Student');
  assert.equal(sent.data.message.replyTo.preview, 'the original');

  // And it survives a re-read, so it is really persisted and not just echoed.
  const list = await request('GET', `/api/chat/messages?roomId=${roomId}`, { cookie: teacherCookie });
  const stored = list.data.messages.find((m) => m.content === 'replying to you');
  assert.ok(stored, 'the message should be listed');
  assert.equal(stored.replyTo.msgId, originalId);
});

test('a reply quote with a malformed id is dropped, never stored', async () => {
  const roomId = await makeConversation();

  const sent = await request('POST', '/api/chat/message', {
    body: { roomId, content: 'no quote here', replyTo: { msgId: 'not-an-object-id', preview: 'x' } },
    cookie: teacherCookie
  });

  assert.equal(sent.status, 200);
  // The schema exposes replyTo as a small object, so "dropped" means no usable
  // msgId rather than an absent key.
  assert.ok(!sent.data.message.replyTo || !sent.data.message.replyTo.msgId);
});

test('the conversation info endpoint describes the room for a participant', async () => {
  const roomId = await makeConversation();

  const info = await request('GET', `/api/chat/room/${roomId}/info`, { cookie: studentCookie });
  assert.equal(info.status, 200, `info failed: ${JSON.stringify(info.data)}`);
  assert.equal(String(info.data.room._id), roomId);
  assert.equal(info.data.room.type, 'direct');
  assert.equal(info.data.myRole, 'owner');
  assert.equal(info.data.memberCount, 2);
  const names = info.data.members.map((m) => m.name).sort();
  assert.deepEqual(names, ['Test Student', 'Test Teacher']);
});

test('conversation info is refused to a caller who is not a participant', async () => {
  // A room the student is not part of: only the teacher is a member.
  const { Room, RoomParticipant } = require('../src/models');
  const room = await Room.create({
    schoolId: ctx.seeded.schoolId,
    type: 'direct',
    creatorType: 'admin',
    creatorId: ctx.seeded.teacherId,
    isPublic: true
  });
  await RoomParticipant.create({
    roomId: room._id, userType: 'admin', userIdentifier: ctx.seeded.teacherId, role: 'owner'
  });

  const info = await request('GET', `/api/chat/room/${room._id}/info`, { cookie: studentCookie });
  assert.equal(info.status, 403);
});

test('conversation info never leaks a room belonging to another school', async () => {
  const { School, Admin, Room } = require('../src/models');
  const other = await School.create({ name: 'Other School' });
  const foreignAdmin = await Admin.create({
    schoolId: other._id, username: 'foreign', fullName: 'Foreign Teacher', role: 'admin',
    passwordHash: 'not-used-in-this-test'
  });
  const foreignRoom = await Room.create({
    schoolId: other._id, type: 'group', name: 'Foreign Group',
    creatorType: 'admin', creatorId: String(foreignAdmin._id)
  });

  const info = await request('GET', `/api/chat/room/${foreignRoom._id}/info`, { cookie: studentCookie });
  // Not found, not forbidden: the caller must not learn the room exists.
  assert.equal(info.status, 404);
});

test('conversation info requires authentication', async () => {
  const roomId = await makeConversation();
  const info = await request('GET', `/api/chat/room/${roomId}/info`, {});
  assert.equal(info.status, 401);
});
