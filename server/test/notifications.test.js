const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { Admin, Parent, Notification, PlatformAnnouncement, LearningResource } = require('../src/models');
const { startServer, closeServer, request, login } = require('./helpers');

let ctx;

before(async () => {
  ctx = await startServer();
});

after(async () => {
  await closeServer();
});

async function insertNotif(patch) {
  const { Notification } = require('../src/models');
  const n = await Notification.create({
    schoolId: new mongoose.Types.ObjectId(ctx.seeded.schoolId),
    type: 'system', content: 'marker-' + Math.random().toString(36).slice(2),
    ...patch
  });
  return n.content;
}

test('payment (admin-only) notification is hidden from students and teachers, seen by admin', async () => {
  const content = await insertNotif({
    recipientType: 'admin', audiences: ['school_admin'], title: 'Payment test'
  });

  const student = await login('student', { schoolId: ctx.seeded.schoolId });
  const stuList = await request('GET', '/api/notifications', { cookie: student.cookie });
  const stuGot = (stuList.data.notifications || []).some(n => n.content === content);
  assert.equal(stuGot, false, 'student must not receive an admin-only payment notification');

  const teacher = await login('teacher', { schoolId: ctx.seeded.schoolId });
  const tchList = await request('GET', '/api/notifications/admin', { cookie: teacher.cookie });
  const tchGot = (tchList.data.notifications || []).some(n => n.content === content);
  assert.equal(tchGot, false, 'teacher must not receive an admin-only payment notification');

  const director = await login('admin', { schoolId: ctx.seeded.schoolId });
  const admList = await request('GET', '/api/notifications/admin', { cookie: director.cookie });
  const admGot = (admList.data.notifications || []).some(n => n.content === content);
  assert.equal(admGot, true, 'director should receive the admin-only payment notification');
});

test('teacher-kind announcements reach the matching teachers', async () => {
  const homeroomContent = await insertNotif({ recipientType: 'admin', audiences: ['homeroom_teachers'] });
  const subjectContent = await insertNotif({ recipientType: 'admin', audiences: ['subject_teachers'] });

  const homeroom = await login('teacher', { schoolId: ctx.seeded.schoolId });
  const homeroomList = await request('GET', '/api/notifications/admin?limit=200', { cookie: homeroom.cookie });
  const homeroomGot = (homeroomList.data.notifications || []).map(n => n.content);
  assert.ok(homeroomGot.includes(homeroomContent), 'homeroom teacher should receive homeroom_teachers announcements');
  assert.ok(!homeroomGot.includes(subjectContent), 'homeroom teacher should not receive subject-only announcements');

  const subject = await Admin.create({
    schoolId: ctx.seeded.schoolId, username: 'subj', fullName: 'Subject Teacher',
    passwordHash: await bcrypt.hash('subject123', 10), role: 'subject_teacher'
  });
  const subjectLogin = await request('POST', '/api/auth/login', {
    body: { schoolId: ctx.seeded.schoolId, username: subject.username, password: 'subject123' }
  });
  assert.equal(subjectLogin.status, 200, JSON.stringify(subjectLogin.data));
  const subjectList = await request('GET', '/api/notifications/admin?limit=200', { cookie: subjectLogin.cookie });
  const subjectGot = (subjectList.data.notifications || []).map(n => n.content);
  assert.ok(subjectGot.includes(subjectContent), 'subject teacher should receive subject_teachers announcements');
  assert.ok(!subjectGot.includes(homeroomContent), 'subject teacher should not receive homeroom-only announcements');

  const director = await login('admin', { schoolId: ctx.seeded.schoolId });
  const adminList = await request('GET', '/api/notifications/admin?limit=200', { cookie: director.cookie });
  const adminGot = (adminList.data.notifications || []).map(n => n.content);
  assert.ok(adminGot.includes(homeroomContent), 'director should oversee homeroom announcements');
  assert.ok(adminGot.includes(subjectContent), 'director should oversee subject announcements');
});

test('grade-targeted student notification is delivered to that grade only', async () => {
  // Student STU1001 is grade 11.
  const content = await insertNotif({ recipientType: 'student', audiences: ['grade_11'] });

  const student = await login('student', { schoolId: ctx.seeded.schoolId });
  const list = await request('GET', '/api/notifications', { cookie: student.cookie });
  const got = (list.data.notifications || []).some(n => n.content === content);
  assert.equal(got, true, 'grade-11 student should see a grade_11 notification');

  // An admin should NOT see a student-targeted notification in their inbox.
  const director = await login('admin', { schoolId: ctx.seeded.schoolId });
  const admList = await request('GET', '/api/notifications/admin', { cookie: director.cookie });
  const admGot = (admList.data.notifications || []).some(n => n.content === content);
  assert.equal(admGot, false, 'admin should not see a student-only notification');
});

test('marking a group notification read is per-user', async () => {
  const content = await insertNotif({ recipientType: 'student', audiences: ['all_students'] });

  const student = await login('student', { schoolId: ctx.seeded.schoolId });
  const list = await request('GET', '/api/notifications', { cookie: student.cookie });
  const n = (list.data.notifications || []).find(x => x.content === content);
  assert.ok(n, 'notification present before reading');
  assert.equal(n.isRead, false);

  const mark = await request('POST', '/api/notifications/mark_read', {
    cookie: student.cookie, body: { notificationId: n._id }
  });
  assert.equal(mark.status, 200);

  const again = await request('GET', '/api/notifications', { cookie: student.cookie });
  const n2 = (again.data.notifications || []).find(x => x.content === content);
  assert.equal(n2.isRead, true, 'notification becomes read for this student only');
});

async function makeParent(username) {
  return Parent.create({
    schoolId: ctx.seeded.schoolId, username, fullName: 'Family Member',
    passwordHash: await bcrypt.hash('parent123', 10), studentIds: [ctx.seeded.studentId]
  });
}

// In-app alerts written by notifyParentAccounts had nowhere to be read: the
// family inbox only ever returned FamilyMessage threads, so an event or an
// exam-schedule change was emailed, stored as a Notification row, and then
// silently dropped from the portal.
test('parent in-app notifications are surfaced in the family inbox and are mark-read per parent', async () => {
  const parent = await makeParent('pt_parent1');
  const notif = await Notification.create({
    schoolId: ctx.seeded.schoolId, type: 'event', title: 'Open house',
    content: 'covers-this-' + Math.random().toString(36).slice(2),
    recipientType: 'parent', recipientId: parent.username
  });

  const loginRes = await request('POST', '/api/auth/login', {
    body: { schoolId: ctx.seeded.schoolId, username: parent.username, password: 'parent123' }
  });
  assert.equal(loginRes.status, 200, JSON.stringify(loginRes.data));

  const list = await request('GET', '/api/notifications/parent', { cookie: loginRes.cookie });
  assert.equal(list.status, 200);
  const mine = (list.data.notifications || []).find(n => n._id === String(notif._id));
  assert.ok(mine, 'a parent-targeted notification must appear in the family inbox');
  assert.equal(mine.isRead, false);
  assert.ok(list.data.unreadCount >= 1);

  const mark = await request('POST', '/api/notifications/parent/mark_read', {
    cookie: loginRes.cookie, body: { notificationId: String(notif._id) }
  });
  assert.equal(mark.status, 200);

  const again = await request('GET', '/api/notifications/parent', { cookie: loginRes.cookie });
  const mine2 = (again.data.notifications || []).find(n => n._id === String(notif._id));
  assert.equal(mine2 && mine2.isRead, true, 'marking read must be recorded for this parent');
});

// Owner notices live in PlatformAnnouncement, not Notification. They must show
// in the director bell, be replyable from the school side, and never leak to
// teachers or other schools.
test('platform owner notices reach directors, stay hidden from teachers, and accept replies', async () => {
  await PlatformAnnouncement.deleteMany({});
  const now = Date.now();
  const published = await PlatformAnnouncement.create({
    title: 'Trial renewal', body: 'Renew by Friday',
    audience: 'directors', status: 'published', publishedAt: new Date()
  });
  await PlatformAnnouncement.create({
    title: 'Secret draft', body: 'Not yet', audience: 'directors', status: 'draft'
  });
  await PlatformAnnouncement.create({
    title: 'Expired notice', body: 'Old', audience: 'directors', status: 'published',
    publishedAt: new Date(now - 86400000), expiresAt: new Date(now - 1000)
  });
  await PlatformAnnouncement.create({
    title: 'Students only', body: 'Not for staff', audience: 'students', status: 'published', publishedAt: new Date()
  });
  await PlatformAnnouncement.create({
    title: 'Another school', body: 'Private', audience: 'directors', status: 'published',
    publishedAt: new Date(), schoolId: new mongoose.Types.ObjectId()
  });

  const director = await login('admin', { schoolId: ctx.seeded.schoolId });
  const list = await request('GET', '/api/notifications/admin?limit=200', { cookie: director.cookie });
  const titles = (list.data.notifications || []).map(n => n.title);
  assert.ok(titles.includes('Trial renewal'), 'director must see the published owner notice');
  assert.ok(!titles.includes('Secret draft'), 'drafts stay private');
  assert.ok(!titles.includes('Expired notice'), 'expired notices are hidden');
  assert.ok(!titles.includes('Students only'), 'student-only notices stay out of the staff bell');
  assert.ok(!titles.includes('Another school'), 'another school\'s notice must not leak');
  const notice = (list.data.notifications || []).find(n => n.title === 'Trial renewal');
  assert.equal(notice.isRead, false);
  assert.equal(notice.link, '/admin/ads');

  const teacher = await login('teacher', { schoolId: ctx.seeded.schoolId });
  const teacherList = await request('GET', '/api/notifications/admin?limit=200', { cookie: teacher.cookie });
  assert.ok(!(teacherList.data.notifications || []).some(n => n.title === 'Trial renewal'),
    'a teacher must not receive an owner notice aimed at directors');
  assert.equal((await request('GET', '/api/admin/platform-announcements', { cookie: teacher.cookie })).status, 403);

  const schoolSide = await request('GET', '/api/admin/platform-announcements', { cookie: director.cookie });
  assert.equal(schoolSide.status, 200, JSON.stringify(schoolSide.data));
  assert.equal(schoolSide.data.announcements.length, 1);
  assert.equal(schoolSide.data.announcements[0].title, 'Trial renewal');

  const reply = await request('POST', `/api/admin/platform-announcements/${published._id}/reply`, {
    cookie: director.cookie, body: { body: 'Our finance office will renew on Friday.' }
  });
  assert.equal(reply.status, 200, JSON.stringify(reply.data));
  assert.equal(reply.data.reply.body, 'Our finance office will renew on Friday.');
  assert.ok(reply.data.reply.authorName, 'replies carry the director name');
  assert.equal((await request('POST', `/api/admin/platform-announcements/${published._id}/reply`, {
    cookie: teacher.cookie, body: { body: 'Nope' }
  })).status, 403);

  const marked = await request('POST', '/api/notifications/admin/mark_read', {
    cookie: director.cookie, body: { notificationId: notice._id }
  });
  assert.equal(marked.status, 200);
  const after = await request('GET', '/api/notifications/admin?limit=200', { cookie: director.cookie });
  const afterNotice = (after.data.notifications || []).find(n => n.title === 'Trial renewal');
  assert.equal(afterNotice.isRead, true, 'marking an owner notice read persists on the announcement');

  const stored = await PlatformAnnouncement.findById(published._id).lean();
  assert.equal(stored.replies.length, 1);
  assert.equal((stored.readBy || []).length, 1, 'the director read mark is stored on the announcement');

  await PlatformAnnouncement.deleteMany({});
});

test('staff warnings open the recipient workspace profile', async () => {
  const director = await login('admin', { schoolId: ctx.seeded.schoolId });
  const cases = [
    ['academics', ctx.seeded.academicId, '/academics/profile'],
    ['registrar', ctx.seeded.registrarId, '/registrar/profile'],
    ['cafeteria', ctx.seeded.cafeteriaId, '/cafeteria/profile'],
    ['teacher', ctx.seeded.teacherId, '/teacher/profile']
  ];
  for (const [role, staffId, expectedLink] of cases) {
    const message = `Workspace warning ${role} ${Math.random().toString(36).slice(2)}`;
    const sent = await request('POST', '/api/admin/send-warning', {
      cookie: director.cookie,
      body: { targetType: 'staff', staffId, level: 'Soft', message }
    });
    assert.equal(sent.status, 200, JSON.stringify(sent.data));

    const staff = await login(role, { schoolId: ctx.seeded.schoolId });
    const list = await request('GET', '/api/notifications/admin?limit=200', { cookie: staff.cookie });
    const notice = (list.data.notifications || []).find(n => n.content === message);
    assert.ok(notice, `${role} must receive the warning`);
    assert.equal(notice.link, expectedLink, `${role} warning must stay inside its own workspace`);
  }
});

test('learning review notices link each reviewer role to its own workspace', async () => {
  const title = `Review link ${Math.random().toString(36).slice(2)}`;
  const subjectTeacher = await Admin.create({
    schoolId: ctx.seeded.schoolId, username: 'review_subject',
    fullName: 'Review Subject Teacher',
    passwordHash: await bcrypt.hash('review123', 10), role: 'subject_teacher'
  });
  const student = await login('student', { schoolId: ctx.seeded.schoolId });
  let resource;
  try {
    const form = new FormData();
    form.append('title', title);
    form.append('description', 'Resource used to verify reviewer notification links.');
    form.append('file', new Blob(['review me'], { type: 'text/plain' }), 'review.txt');
    const res = await fetch(`${ctx.baseUrl}/api/learning/request`, {
      method: 'POST', headers: { Cookie: student.cookie }, body: form
    });
    const data = await res.json();
    assert.equal(res.status, 200, JSON.stringify(data));
    resource = data.resource;

    const reviewers = [
      ['academics', '/academics/learning-resources'],
      ['teacher', '/teacher/learning-resources'],
      ['subject', '/teacher/learning-resources']
    ];
    for (const [who, expectedLink] of reviewers) {
      let cookie;
      if (who === 'academics') cookie = (await login('academics', { schoolId: ctx.seeded.schoolId })).cookie;
      else if (who === 'teacher') cookie = (await login('teacher', { schoolId: ctx.seeded.schoolId })).cookie;
      else {
        const signedIn = await request('POST', '/api/auth/login', {
          body: { schoolId: ctx.seeded.schoolId, username: subjectTeacher.username, password: 'review123' }
        });
        assert.equal(signedIn.status, 200, JSON.stringify(signedIn.data));
        cookie = signedIn.cookie;
      }
      const list = await request('GET', '/api/notifications/admin?limit=200', { cookie });
      const notice = (list.data.notifications || []).find(n => n.title === 'New learning resource for review' && n.content.includes(title));
      assert.ok(notice, `${who} must be told about the pending resource`);
      assert.equal(notice.link, expectedLink, `${who} must land on its own review queue`);
    }
  } finally {
    await LearningResource.deleteMany({ title });
    await Admin.deleteOne({ _id: subjectTeacher._id });
    if (resource && resource.filePath) {
      await fs.promises.unlink(path.join(__dirname, '..', resource.filePath.replace(/^\//, ''))).catch(() => {});
    }
  }
});

test('notifyParentAccounts writes parent rows, not all-school rows, and reaches email-less parents', async () => {
  await makeParent('pt_parent2');
  const { notifyParentAccounts } = require('../src/services/notify');
  const content = 'PTA meeting is on ' + Math.random().toString(36).slice(2);

  await notifyParentAccounts({
    schoolId: ctx.seeded.schoolId,
    studentIds: [ctx.seeded.studentId],
    category: 'general', type: 'system',
    title: 'PTA notice', content, link: ''
  });

  const rows = await Notification.find({ content }).lean();
  assert.ok(rows.length > 0, 'a notification row is written for the parents');
  for (const row of rows) {
    assert.equal(row.recipientType, 'parent',
      'parent rows must target the family portal, never the all-school bucket');
    assert.ok(['pt_parent1', 'pt_parent2'].includes(row.recipientId));
  }
});
