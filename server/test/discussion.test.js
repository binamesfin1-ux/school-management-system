const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, closeServer, request, login } = require('./helpers');

let ctx;

before(async () => {
  ctx = await startServer();
});

after(async () => {
  await closeServer();
});

test('admin can create a topic that students see', async () => {
  const director = await login('admin', { schoolId: ctx.seeded.schoolId });
  const created = await request('POST', '/api/discussion/admin/posts', {
    cookie: director.cookie,
    body: { title: 'Welcome topic', body: 'Admin announcement' }
  });
  assert.equal(created.status, 200);
  assert.equal(created.data.post.authorType, 'admin');
  assert.equal(created.data.post.status, 'active');
  const postId = created.data.post._id;

  // Admin replies on their own topic.
  const reply = await request('POST', `/api/discussion/admin/posts/${postId}/comments`, {
    cookie: director.cookie, body: { body: 'An admin reply' }
  });
  assert.equal(reply.status, 200);
  assert.equal(reply.data.comment.authorType, 'admin');

  // Student sees the post and the comment.
  const student = await login('student', { schoolId: ctx.seeded.schoolId });
  const feed = await request('GET', '/api/discussion', { cookie: student.cookie });
  assert.equal(feed.status, 200);
  const post = (feed.data.posts || []).find(p => p._id === postId);
  assert.ok(post, 'student sees the admin-created topic');
  assert.equal(post.authorType, 'admin');
  assert.ok((post.comments || []).some(c => c.body === 'An admin reply'), 'student sees the admin reply');
});

test('title is required when creating a topic', async () => {
  const director = await login('admin', { schoolId: ctx.seeded.schoolId });
  const bad = await request('POST', '/api/discussion/admin/posts', {
    cookie: director.cookie, body: { title: '  ', body: 'x' }
  });
  assert.equal(bad.status, 400);
});
