const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { Admin } = require('../src/models');
const { startServer, closeServer, request, login, baseUrl } = require('./helpers');

let ctx;

before(async () => {
  ctx = await startServer();
});

after(async () => {
  await closeServer();
});

test('an ad is saved for its creator, never echoes into the creator inbox, and only the creator can delete it', async () => {
  const director = await login('admin', { schoolId: ctx.seeded.schoolId });
  assert.equal(director.status, 200, JSON.stringify(director.data));

  const title = `Staff briefing ${Math.random().toString(36).slice(2)}`;
  const created = await request('POST', '/api/admin/ads', {
    cookie: director.cookie,
    body: { title, content: 'Please read the updated duty roster.', targets: JSON.stringify(['all_teachers']) }
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const adId = String(created.data.notification._id);

  const ownInbox = await request('GET', '/api/notifications/admin?limit=200', { cookie: director.cookie });
  assert.ok(!(ownInbox.data.notifications || []).some(n => String(n._id) === adId),
    'the creator must not receive their own ad back');

  const teacher = await login('teacher', { schoolId: ctx.seeded.schoolId });
  const teacherInbox = await request('GET', '/api/notifications/admin?limit=200', { cookie: teacher.cookie });
  assert.ok((teacherInbox.data.notifications || []).some(n => String(n._id) === adId),
    'the targeted teacher must still receive the ad');

  const history = await request('GET', '/api/admin/ads', { cookie: director.cookie });
  assert.equal(history.status, 200, JSON.stringify(history.data));
  assert.ok((history.data.ads || []).some(a => String(a._id) === adId),
    'the ad must remain in the creator history');

  const otherDirector = await Admin.create({
    schoolId: ctx.seeded.schoolId,
    username: 'other_director',
    fullName: 'Other Director',
    passwordHash: await bcrypt.hash('other123', 10),
    role: 'admin'
  });
  const other = await request('POST', '/api/auth/login', {
    body: { schoolId: ctx.seeded.schoolId, username: otherDirector.username, password: 'other123' }
  });
  assert.equal(other.status, 200, JSON.stringify(other.data));
  const forbidden = await request('DELETE', `/api/admin/ads/${adId}`, { cookie: other.cookie });
  assert.equal(forbidden.status, 403, 'another director must not delete the creator ad');

  const removed = await request('DELETE', `/api/admin/ads/${adId}`, { cookie: director.cookie });
  assert.equal(removed.status, 200, JSON.stringify(removed.data));

  const afterHistory = await request('GET', '/api/admin/ads', { cookie: director.cookie });
  assert.ok(!(afterHistory.data.ads || []).some(a => String(a._id) === adId));

  const afterInbox = await request('GET', '/api/notifications/admin?limit=200', { cookie: teacher.cookie });
  assert.ok(!(afterInbox.data.notifications || []).some(n => String(n._id) === adId),
    'deleting an ad removes it from recipient notifications');
});

test('an attached ad file is stored, returned to students, and downloadable', async () => {
  const director = await login('admin', { schoolId: ctx.seeded.schoolId });
  const form = new FormData();
  form.append('title', `Attachment brief ${Math.random().toString(36).slice(2)}`);
  form.append('content', 'Please open the attached briefing.');
  form.append('targets', JSON.stringify(['all_students']));
  form.append('file', new Blob(['attachment-marker'], { type: 'text/plain' }), 'briefing.txt');

  const created = await fetch(`${baseUrl()}/api/admin/ads`, {
    method: 'POST',
    headers: { Cookie: director.cookie },
    body: form
  });
  const createdText = await created.text();
  assert.equal(created.status, 200, createdText);
  const payload = JSON.parse(createdText);
  const adId = String(payload.notification._id);
  assert.match(payload.notification.filePath, /^\/uploads\/learning\//);
  assert.equal(payload.notification.fileName, 'briefing.txt');

  const student = await login('student', { schoolId: ctx.seeded.schoolId });
  const list = await request('GET', '/api/notifications?limit=200', { cookie: student.cookie });
  const received = (list.data.notifications || []).find(n => String(n._id) === adId);
  assert.ok(received, 'student must receive the ad notification');
  assert.equal(received.fileName, 'briefing.txt');
  assert.equal(received.filePath, payload.notification.filePath);

  const file = await fetch(baseUrl() + received.filePath, { headers: { Cookie: student.cookie } });
  assert.equal(file.status, 200, 'the attached file must be readable by the student');
  assert.equal(await file.text(), 'attachment-marker');
});
