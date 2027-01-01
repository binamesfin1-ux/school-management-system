const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, closeServer, request, login } = require('./helpers');
const bcrypt = require('bcryptjs');

let ctx;
let academics;

before(async () => {
  ctx = await startServer();
  academics = await login('academics', { schoolId: ctx.seeded.schoolId });
});

after(async () => {
  await closeServer();
});

function loginAs(username, password) {
  return request('POST', '/api/auth/login', {
    body: { schoolId: ctx.seeded.schoolId, username, password }
  });
}

// Subjects are curriculum, so they are created by the academic coordinator.
async function makeSubject(name, gradeLevel = 11) {
  const res = await request('POST', '/api/admin/subjects', {
    cookie: academics.cookie,
    body: { name, gradeLevel }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data.subject;
}

async function makeTeacher(username) {
  const { Admin } = require('../src/models');
  return Admin.create({
    schoolId: ctx.seeded.schoolId,
    username,
    fullName: `Teacher ${username}`,
    passwordHash: await bcrypt.hash('teacher123', 10),
    role: 'subject_teacher'
  });
}

async function assign(adminId, assignment) {
  const { TeacherAssignment } = require('../src/models');
  return TeacherAssignment.create({ schoolId: ctx.seeded.schoolId, adminId, ...assignment });
}

// Read the notifications a staff member actually receives, through the same API
// the bell uses, so delivery filtering is covered too.
async function gradeNotifications(cookie) {
  const res = await request('GET', '/api/notifications/admin?limit=100', { cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data.notifications.filter(n => n.type === 'grade');
}

function enterMark(studentDocId, subjectId, score, academicYear) {
  return request('POST', `/api/admin/students/${studentDocId}/marks`, {
    cookie: academics.cookie,
    body: { subjectId, semester: 1, academicYear, score }
  });
}

test('a mark changed by academics reaches the subject teacher and the homeroom teacher', async () => {
  const subject = await makeSubject('NotifyMath');
  const subjectTeacher = await makeTeacher('subj_notify');
  await assign(subjectTeacher._id, { assignmentType: 'subject', subjectId: subject._id });

  const res = await enterMark(ctx.seeded.studentDocId, subject._id, 64, 'N1');
  assert.equal(res.status, 200, JSON.stringify(res.data));

  const asSubjectTeacher = await loginAs('subj_notify', 'teacher123');
  const asHomeroom = await loginAs('hroom', 'teacher123');

  const forSubjectTeacher = await gradeNotifications(asSubjectTeacher.cookie);
  const forHomeroom = await gradeNotifications(asHomeroom.cookie);

  assert.equal(forSubjectTeacher.length, 1, 'the subject teacher is told once');
  assert.equal(forHomeroom.length, 1, 'the homeroom teacher of the class is told once');

  // Both must be able to see what actually moved, not just that something did.
  for (const notif of [forSubjectTeacher[0], forHomeroom[0]]) {
    assert.match(notif.content, /NotifyMath/, 'names the subject');
    assert.match(notif.content, /Grade 11/, 'names the class');
    assert.match(notif.content, /64/, 'shows the new score');
    assert.equal(notif.link, 'marks-entry', 'deep-links to the marks grid');
  }
  assert.match(forHomeroom[0].content, /not set → 64/, 'first entry reports the old value as unset');
});

test('a teacher who holds both roles receives a single notification', async () => {
  const { Student } = require('../src/models');
  const subject = await makeSubject('NotifyDual', 12);
  const dual = await makeTeacher('dual_notify');
  await assign(dual._id, { assignmentType: 'homeroom', gradeLevel: 12, section: 'B' });
  await assign(dual._id, { assignmentType: 'subject', subjectId: subject._id });

  const student = await Student.create({
    schoolId: ctx.seeded.schoolId, studentId: 'STU1201', firstName: 'Dual', lastName: 'Role',
    grade: 12, section: 'B', passwordHash: await bcrypt.hash('student123', 10), mustChangePassword: false
  });

  const res = await enterMark(student._id, subject._id, 71, 'N2');
  assert.equal(res.status, 200, JSON.stringify(res.data));

  const session = await loginAs('dual_notify', 'teacher123');
  const notifications = await gradeNotifications(session.cookie);
  assert.equal(notifications.length, 1, 'subject + homeroom collapse into one recipient');
  assert.match(notifications[0].content, /subject teacher and homeroom teacher/);

  // The Grade 11 A homeroom teacher is a different class and must not be pulled in.
  const asHomeroom = await loginAs('hroom', 'teacher123');
  const unrelated = (await gradeNotifications(asHomeroom.cookie)).filter(n => /NotifyDual/.test(n.content));
  assert.equal(unrelated.length, 0, 'a different class gets no notification');
});

test('re-saving an unchanged mark does not notify', async () => {
  const subject = await makeSubject('NotifySame');
  const subjectTeacher = await makeTeacher('subj_same');
  await assign(subjectTeacher._id, { assignmentType: 'subject', subjectId: subject._id });

  const first = await enterMark(ctx.seeded.studentDocId, subject._id, 55, 'N3');
  assert.equal(first.status, 200, JSON.stringify(first.data));

  const session = await loginAs('subj_same', 'teacher123');
  const afterFirst = await gradeNotifications(session.cookie);
  assert.equal(afterFirst.length, 1, 'the first entry is a real change');

  const second = await enterMark(ctx.seeded.studentDocId, subject._id, 55, 'N3');
  assert.equal(second.status, 200, JSON.stringify(second.data));

  const afterSecond = await gradeNotifications(session.cookie);
  assert.equal(afterSecond.length, 1, 'saving the same value again is not a change');
});

test('the staff member who made the change is not notified about it', async () => {
  const subject = await makeSubject('NotifySelf');
  const subjectTeacher = await makeTeacher('subj_self');
  await assign(subjectTeacher._id, { assignmentType: 'subject', subjectId: subject._id });

  const res = await enterMark(ctx.seeded.studentDocId, subject._id, 48, 'N4');
  assert.equal(res.status, 200, JSON.stringify(res.data));

  const session = await loginAs('subj_self', 'teacher123');
  const forSubjectTeacher = await gradeNotifications(session.cookie);
  assert.equal(forSubjectTeacher.length, 1);

  const forEditor = await gradeNotifications(academics.cookie);
  const ownChange = forEditor.filter(n => /NotifySelf/.test(n.content));
  assert.equal(ownChange.length, 0, 'the editor does not get pinged for their own entry');
});

test('a grid save reaches each teacher once with every change bundled', async () => {
  const { Student } = require('../src/models');
  const subject = await makeSubject('NotifyBatch');
  const subjectTeacher = await makeTeacher('subj_batch');
  await assign(subjectTeacher._id, { assignmentType: 'subject', subjectId: subject._id });
  await Student.create({
    schoolId: ctx.seeded.schoolId, studentId: 'STU1002', firstName: 'Second', lastName: 'Student',
    grade: 11, section: 'A', passwordHash: await bcrypt.hash('student123', 10), mustChangePassword: false
  });

  const session = await loginAs('subj_batch', 'teacher123');
  const before = (await gradeNotifications(session.cookie)).length;

  const res = await request('POST', '/api/admin/marks-entry', {
    cookie: academics.cookie,
    body: {
      grade: 11, section: 'A', subjectId: subject._id, semester: 1, academicYear: 'N5',
      rows: [{ studentId: 'STU1001', score: 61 }, { studentId: 'STU1002', score: 62 }]
    }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.saved, 2);

  const after = await gradeNotifications(session.cookie);
  assert.equal(after.length, before + 1, 'two saved marks produce one notification');
  assert.match(after[0].content, /changed 2 marks/);
  assert.match(after[0].content, /61/, 'lists the first change');
  assert.match(after[0].content, /62/, 'lists the second change');
});

test('the batch grid save also reaches the homeroom teacher of the class', async () => {
  const { Student, Mark } = require('../src/models');
  const subject = await makeSubject('NotifyBatchClass');
  await Student.create({
    schoolId: ctx.seeded.schoolId, studentId: 'STU1003', firstName: 'Third', lastName: 'Student',
    grade: 11, section: 'A', passwordHash: await bcrypt.hash('student123', 10), mustChangePassword: false
  });

  const res = await request('POST', '/api/admin/marks-entry/batch', {
    cookie: academics.cookie,
    body: {
      grade: 11, section: 'A', semester: 1, academicYear: 'N6',
      rows: [
        { studentId: 'STU1003', marks: { [subject._id]: 40 } },
        { studentId: 'STU1001', marks: { [subject._id]: 44 } }
      ]
    }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.saved, 2);

  const saved = await Mark.findOne({
    schoolId: ctx.seeded.schoolId, studentId: 'STU1003', subjectId: subject._id, semester: 1, academicYear: 'N6'
  });
  assert.equal(saved.score, 40, 'the batch write itself still works');

  const asHomeroom = await loginAs('hroom', 'teacher123');
  const notifications = await gradeNotifications(asHomeroom.cookie);
  const mine = notifications.filter(n => /NotifyBatchClass/.test(n.content));
  assert.equal(mine.length, 1, 'the homeroom teacher is told once about the whole save');
  assert.match(mine[0].content, /Grade 11 · Section A/);
});

test('a refused mark write sends no notification', async () => {
  const { Notification } = require('../src/models');
  const subject = await makeSubject('NotifyRejected');

  // The registrar may not enter marks at all, so nothing is written and nobody
  // should be told about it.
  const registrar = await login('registrar', { schoolId: ctx.seeded.schoolId });
  const blocked = await request('POST', `/api/admin/students/${ctx.seeded.studentDocId}/marks`, {
    cookie: registrar.cookie,
    body: { subjectId: subject._id, semester: 1, academicYear: 'N7', score: 30 }
  });
  assert.equal(blocked.status, 403, JSON.stringify(blocked.data));

  const { Mark } = require('../src/models');
  const written = await Mark.findOne({
    schoolId: ctx.seeded.schoolId, studentId: ctx.seeded.studentId, subjectId: subject._id
  });
  assert.equal(written, null, 'nothing was persisted');

  const all = await Notification.find({ schoolId: ctx.seeded.schoolId, type: 'grade' });
  const mine = all.filter(n => /NotifyRejected/.test(n.content));
  assert.equal(mine.length, 0, 'a refused write must not notify anybody');
});