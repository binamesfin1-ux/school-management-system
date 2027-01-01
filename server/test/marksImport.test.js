const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, closeServer, request, login } = require('./helpers');
const bcrypt = require('bcryptjs');

let ctx;
let baseUrl;
let academics;
let director;
let registrar;
let hroom;

// The import endpoint is multipart, so this file carries its own tiny helper.
async function multipart(route, { cookie, file, fields = {} } = {}) {
  const fd = new FormData();
  if (file) fd.append('file', file.blob, file.name);
  for (const [k, v] of Object.entries(fields)) fd.append(k, String(v));
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(baseUrl + route, { method: 'POST', headers, body: fd });
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON */ }
  return { status: res.status, data };
}

before(async () => {
  ctx = await startServer();
  baseUrl = ctx.baseUrl;
  const schoolId = ctx.seeded.schoolId;
  academics = await login('academics', { schoolId });
  director = await login('admin', { schoolId });
  registrar = await login('registrar', { schoolId });
  hroom = await login('teacher', { schoolId });
  assert.equal(academics.status, 200, JSON.stringify(academics.data));
});

after(async () => {
  await closeServer();
});

function loginAs(username, password) {
  return request('POST', '/api/auth/login', {
    body: { schoolId: ctx.seeded.schoolId, username, password }
  });
}

// Subjects are curriculum, so the academic coordinator creates them.
async function makeSubject(name, gradeLevel = 11) {
  const res = await request('POST', '/api/admin/subjects', {
    cookie: academics.cookie,
    body: { name, gradeLevel }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data.subject;
}

function importMarks(csv, cookie, fields = {}) {
  return multipart('/api/admin/marks/import', {
    cookie,
    file: { name: 'marks.csv', blob: new Blob([csv], { type: 'text/csv' }) },
    fields
  });
}

// The exact header the Export screen ships, BOM included.
const EXPORT_HEADER = String.fromCharCode(0xfeff)
  + 'Student ID,Name,Grade,Section,Subject,Score,Semester,Acad Year,Source';

test('an exported marks sheet imports back and updates the mark it names', async () => {
  const subject = await makeSubject('ImportPhysics');
  const csv = [
    EXPORT_HEADER,
    `${ctx.seeded.studentId},Test Student,11,A,ImportPhysics,77,1,2026,manual`
  ].join('\r\n');

  const res = await importMarks(csv, academics.cookie);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.imported, 1, JSON.stringify(res.data));
  assert.equal(res.data.updated, 0, JSON.stringify(res.data));
  assert.equal(res.data.failed, 0, JSON.stringify(res.data));

  const { Mark } = require('../src/models');
  const mark = await Mark.findOne({
    schoolId: ctx.seeded.schoolId, studentId: ctx.seeded.studentId,
    subjectId: subject._id, semester: 1, academicYear: '2026'
  });
  assert.ok(mark, 'the mark was written');
  assert.equal(mark.score, 77);
  assert.equal(mark.manualScore, 77);
  assert.equal(mark.scoreSource, 'manual');

  // Re-importing the same row with a corrected score updates in place — the
  // unique index is never violated and no second mark appears.
  const csv2 = [
    'Student ID,Name,Grade,Section,Subject,Score,Semester,Acad Year,Source',
    `${ctx.seeded.studentId},Test Student,11,A,ImportPhysics,81,1,2026,manual`
  ].join('\r\n');
  const res2 = await importMarks(csv2, academics.cookie);
  assert.equal(res2.status, 200, JSON.stringify(res2.data));
  assert.equal(res2.data.imported, 0, JSON.stringify(res2.data));
  assert.equal(res2.data.updated, 1, JSON.stringify(res2.data));

  const again = await Mark.findOne({
    schoolId: ctx.seeded.schoolId, studentId: ctx.seeded.studentId,
    subjectId: subject._id, semester: 1, academicYear: '2026'
  });
  assert.equal(again.score, 81, 'the corrected score replaced the old one');
});

test('a score the export flags as exam-calculated is skipped, not frozen into a manual mark', async () => {
  await makeSubject('ImportExamMade');
  const csv = [
    'Student ID,Name,Grade,Section,Subject,Score,Semester,Acad Year,Source',
    `${ctx.seeded.studentId},Test Student,11,A,ImportExamMade,50,1,2026,exam`
  ].join('\r\n');

  const res = await importMarks(csv, academics.cookie);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.imported, 0, JSON.stringify(res.data));
  assert.equal(res.data.skipped, 1, JSON.stringify(res.data));
  assert.equal(res.data.notes[0].row, 2);
  assert.match(res.data.notes[0].message, /calculated from exams/);

  const { Mark, Subject } = require('../src/models');
  const examMade = await Subject.findOne({
    schoolId: ctx.seeded.schoolId, name: 'ImportExamMade'
  });
  const written = await Mark.findOne({
    schoolId: ctx.seeded.schoolId, studentId: ctx.seeded.studentId, subjectId: examMade._id
  });
  assert.equal(written, null, 'no mark row was created for the skipped score');
});

test('bad rows are reported individually and never abort the file', async () => {
  const subject = await makeSubject('ImportBadRows');
  const csv = [
    'Student ID,Name,Grade,Section,Subject,Score,Semester,Acad Year,Source',
    'STU404404,Nobody Here,11,A,ImportBadRows,55,1,2026,manual',
    `${ctx.seeded.studentId},Test Student,11,A,No Such Subject,55,1,2026,manual`,
    `${ctx.seeded.studentId},Test Student,11,A,ImportBadRows,150,1,2026,manual`,
    `${ctx.seeded.studentId},Test Student,11,A,ImportBadRows,60,3,2026,manual`,
    `${ctx.seeded.studentId},Test Student,11,A,ImportBadRows,66,1,2026,manual`
  ].join('\r\n');

  const res = await importMarks(csv, academics.cookie);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.imported, 1, 'the good last row still landed');
  assert.equal(res.data.failed, 4, JSON.stringify(res.data));
  assert.deepEqual(res.data.errors.map((e) => e.row), [2, 3, 4, 5]);
  assert.match(res.data.errors[0].message, /not found in this school/);
  assert.match(res.data.errors[1].message, /No Such Subject/);
  assert.match(res.data.errors[2].message, /0 to 100/);
  assert.match(res.data.errors[3].message, /Semester must be 1 or 2/);

  const { Mark } = require('../src/models');
  const mark = await Mark.findOne({
    schoolId: ctx.seeded.schoolId, studentId: ctx.seeded.studentId,
    subjectId: subject._id, semester: 1, academicYear: '2026'
  });
  assert.equal(mark.score, 66, 'row 6 imported after four failures');
});

test('directors and registrars are refused marks import', async () => {
  const csv = [
    'Student ID,Name,Grade,Section,Subject,Score,Semester,Acad Year,Source',
    `${ctx.seeded.studentId},Test Student,11,A,Whatever,10,1,2026,manual`
  ].join('\r\n');

  const asDirector = await importMarks(csv, director.cookie);
  assert.equal(asDirector.status, 403, JSON.stringify(asDirector.data));
  const asRegistrar = await importMarks(csv, registrar.cookie);
  assert.equal(asRegistrar.status, 403, JSON.stringify(asRegistrar.data));
});

test('a homeroom teacher imports only their class, and the subject teacher is notified', async () => {
  const { Student, Admin, TeacherAssignment, Mark } = require('../src/models');
  const subject = await makeSubject('ImportHroomClass');
  // A student in another class must be skipped with a note, not written.
  await Student.create({
    schoolId: ctx.seeded.schoolId, studentId: 'STU9091',
    firstName: 'Outside', lastName: 'Class',
    grade: 9, section: 'B',
    passwordHash: await bcrypt.hash('student123', 10), mustChangePassword: false
  });
  const subjectTeacher = await Admin.create({
    schoolId: ctx.seeded.schoolId, username: 'subj_import',
    fullName: 'Teacher subj_import',
    passwordHash: await bcrypt.hash('teacher123', 10), role: 'subject_teacher'
  });
  await TeacherAssignment.create({
    schoolId: ctx.seeded.schoolId, adminId: subjectTeacher._id,
    assignmentType: 'subject', subjectId: subject._id
  });
  const asTeacher = await loginAs('subj_import', 'teacher123');
  assert.equal(asTeacher.status, 200, JSON.stringify(asTeacher.data));

  const csv = [
    'Student ID,Name,Grade,Section,Subject,Score,Semester,Acad Year,Source',
    'STU9091,Outside Class,9,B,ImportHroomClass,40,1,2026,manual',
    `${ctx.seeded.studentId},Test Student,11,A,ImportHroomClass,72,1,2026,manual`
  ].join('\r\n');

  const res = await importMarks(csv, hroom.cookie);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.skipped, 1, JSON.stringify(res.data));
  assert.equal(res.data.imported, 1, JSON.stringify(res.data));
  assert.equal(res.data.notes[0].row, 2);
  assert.match(res.data.notes[0].message, /outside your assigned class/);

  const outside = await Mark.findOne({
    schoolId: ctx.seeded.schoolId, studentId: 'STU9091', subjectId: subject._id
  });
  assert.equal(outside, null, 'the out-of-class row was never written');
  const inside = await Mark.findOne({
    schoolId: ctx.seeded.schoolId, studentId: ctx.seeded.studentId, subjectId: subject._id
  });
  assert.equal(inside.score, 72, 'the in-class row was written');

  // The import notifies exactly like a grid save does.
  const notifications = await request('GET', '/api/notifications/admin?limit=100', { cookie: asTeacher.cookie });
  assert.equal(notifications.status, 200, JSON.stringify(notifications.data));
  const grades = notifications.data.notifications.filter((n) => n.type === 'grade');
  const aboutImport = grades.filter((n) => /ImportHroomClass/.test(n.content));
  assert.equal(aboutImport.length, 1, 'the subject teacher hears about the import once');
  assert.match(aboutImport[0].content, /changed 1 marks|72/);
});
