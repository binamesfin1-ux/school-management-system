const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { startServer, closeServer, request, login } = require('./helpers');

let ctx;

before(async () => {
  ctx = await startServer();
});

after(async () => {
  await closeServer();
});

async function studentPost(cookie, title = 'A topic', body = 'A body') {
  const r = await request('POST', '/api/discussion', { cookie, body: { title, body } });
  assert.equal(r.status, 200);
  return r.data.post;
}

test('student can edit their own post and it is marked edited', async () => {
  const student = await login('student', { schoolId: ctx.seeded.schoolId });
  const post = await studentPost(student.cookie, 'Original', 'first body');
  const edit = await request('PUT', `/api/discussion/${post._id}`, {
    cookie: student.cookie, body: { title: 'Updated', body: 'new body' }
  });
  assert.equal(edit.status, 200);
  assert.equal(edit.data.post.title, 'Updated');
  assert.equal(edit.data.post.body, 'new body');
  assert.ok(edit.data.post.editedAt, 'edited marker is set');
});

test('a student cannot edit a staff topic', async () => {
  const director = await login('admin', { schoolId: ctx.seeded.schoolId });
  const created = await request('POST', '/api/discussion/admin/posts', {
    cookie: director.cookie, body: { title: 'Staff topic', body: 'x' }
  });
  const id = created.data.post._id;
  const student = await login('student', { schoolId: ctx.seeded.schoolId });
  const edit = await request('PUT', `/api/discussion/${id}`, {
    cookie: student.cookie, body: { title: 'Hijack', body: 'x' }
  });
  assert.equal(edit.status, 403);
});

test('title is still required when editing a post', async () => {
  const student = await login('student', { schoolId: ctx.seeded.schoolId });
  const post = await studentPost(student.cookie);
  const bad = await request('PUT', `/api/discussion/${post._id}`, {
    cookie: student.cookie, body: { title: '   ' }
  });
  assert.equal(bad.status, 400);
});

test('student can edit their own comment', async () => {
  const student = await login('student', { schoolId: ctx.seeded.schoolId });
  const post = await studentPost(student.cookie);
  const c = await request('POST', `/api/discussion/${post._id}/comments`, {
    cookie: student.cookie, body: { body: 'first' }
  });
  const cid = c.data.comment._id;
  const edit = await request('PUT', `/api/discussion/comments/${cid}`, {
    cookie: student.cookie, body: { body: 'edited comment' }
  });
  assert.equal(edit.status, 200);
  assert.equal(edit.data.comment.body, 'edited comment');
  assert.ok(edit.data.comment.editedAt);
});

test('reaction toggles: add, switch kind, remove', async () => {
  const student = await login('student', { schoolId: ctx.seeded.schoolId });
  const post = await studentPost(student.cookie);

  const like = await request('POST', `/api/discussion/${post._id}/reactions`, {
    cookie: student.cookie, body: { kind: 'like' }
  });
  assert.equal(like.status, 200);
  assert.equal(like.data.reactions.total, 1);
  assert.equal(like.data.reactions.counts.like, 1);
  assert.equal(like.data.reactions.mine, 'like');

  const love = await request('POST', `/api/discussion/${post._id}/reactions`, {
    cookie: student.cookie, body: { kind: 'love' }
  });
  assert.equal(love.data.reactions.total, 1, 'only one reaction per user');
  assert.equal(love.data.reactions.counts.like || 0, 0);
  assert.equal(love.data.reactions.counts.love, 1);
  assert.equal(love.data.reactions.mine, 'love');

  const off = await request('POST', `/api/discussion/${post._id}/reactions`, {
    cookie: student.cookie, body: { kind: 'love' }
  });
  assert.equal(off.data.reactions.total, 0);
  assert.equal(off.data.reactions.mine, null);
});

test('an unknown reaction kind is rejected', async () => {
  const student = await login('student', { schoolId: ctx.seeded.schoolId });
  const post = await studentPost(student.cookie);
  const bad = await request('POST', `/api/discussion/${post._id}/reactions`, {
    cookie: student.cookie, body: { kind: 'nuke' }
  });
  assert.equal(bad.status, 400);
});

test('comment reactions are stored and summarized', async () => {
  const student = await login('student', { schoolId: ctx.seeded.schoolId });
  const post = await studentPost(student.cookie);
  const c = await request('POST', `/api/discussion/${post._id}/comments`, {
    cookie: student.cookie, body: { body: 'nice' }
  });
  const cid = c.data.comment._id;
  const react = await request('POST', `/api/discussion/comments/${cid}/reactions`, {
    cookie: student.cookie, body: { kind: 'clap' }
  });
  assert.equal(react.status, 200);
  assert.equal(react.data.reactions.counts.clap, 1);
  assert.equal(react.data.reactions.mine, 'clap');
});

test('the feed exposes my reaction and per-kind counts without leaking reactors', async () => {
  const student = await login('student', { schoolId: ctx.seeded.schoolId });
  const post = await studentPost(student.cookie);
  await request('POST', `/api/discussion/${post._id}/reactions`, {
    cookie: student.cookie, body: { kind: 'idea' }
  });
  const feed = await request('GET', '/api/discussion', { cookie: student.cookie });
  const found = feed.data.posts.find(p => p._id === post._id);
  assert.ok(found);
  assert.equal(found.reactions.mine, 'idea');
  assert.equal(found.reactions.counts.idea, 1);
  assert.ok(!Array.isArray(found.reactions), 'raw reactor rows are not exposed');
});

test('staff can pin a topic and it sorts first for students', async () => {
  const director = await login('admin', { schoolId: ctx.seeded.schoolId });
  const student = await login('student', { schoolId: ctx.seeded.schoolId });
  await studentPost(student.cookie, 'Older topic');
  const pinned = await request('POST', '/api/discussion/admin/posts', {
    cookie: director.cookie, body: { title: 'Announcement', body: 'x' }
  });
  const pid = pinned.data.post._id;

  const pin = await request('POST', `/api/discussion/admin/${pid}/pin`, {
    cookie: director.cookie, body: { pinned: true }
  });
  assert.equal(pin.status, 200);
  assert.equal(pin.data.post.pinned, true);

  const feed = await request('GET', '/api/discussion', { cookie: student.cookie });
  assert.equal(feed.data.posts[0]._id, pid, 'pinned topic sorts to the top');
  assert.equal(feed.data.posts[0].pinned, true);

  const unpin = await request('POST', `/api/discussion/admin/${pid}/pin`, {
    cookie: director.cookie, body: { pinned: false }
  });
  assert.equal(unpin.data.post.pinned, false);
});

test('only staff can pin a topic', async () => {
  const student = await login('student', { schoolId: ctx.seeded.schoolId });
  const post = await studentPost(student.cookie);
  const pin = await request('POST', `/api/discussion/admin/${post._id}/pin`, {
    cookie: student.cookie, body: { pinned: true }
  });
  assert.equal(pin.status, 403);
});

test('another school cannot edit or react to this school\'s topics', async () => {
  const { School, Student } = require('../src/models');
  const other = await School.create({ name: 'Other School' });
  await Student.create({
    schoolId: other._id, studentId: 'STU1001', firstName: 'Other', lastName: 'Student',
    grade: 11, section: 'A', passwordHash: await bcrypt.hash('student123', 10), mustChangePassword: false
  });
  const outsider = await login('student', { schoolId: String(other._id) });
  const student = await login('student', { schoolId: ctx.seeded.schoolId });
  const post = await studentPost(student.cookie);

  const edit = await request('PUT', `/api/discussion/${post._id}`, {
    cookie: outsider.cookie, body: { title: 'x' }
  });
  assert.equal(edit.status, 404);

  const react = await request('POST', `/api/discussion/${post._id}/reactions`, {
    cookie: outsider.cookie, body: { kind: 'like' }
  });
  assert.equal(react.status, 404);
});
