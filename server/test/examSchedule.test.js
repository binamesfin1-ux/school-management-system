const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, closeServer, request, login } = require('./helpers');

// Exam-day timetable. The academic coordinator maintains it, the director reads
// it for oversight, students read their own grade, and teachers are kept out.

let seeded;

before(async () => {
  ({ seeded } = await startServer());
});
after(async () => {
  await closeServer();
});

async function signIn(role) {
  const r = await login(role, { schoolId: seeded.schoolId });
  assert.equal(r.status, 200, `${role} should sign in`);
  return r;
}

const ENTRY = {
  title: 'Mathematics Paper 1', subject: 'Maths', gradeLevel: 11, date: '2026-11-20',
  startTime: '09:00', endTime: '11:00', room: 'Hall A', portionStart: 'Chapter 1', portionEnd: 'Chapter 4'
};

test('the academic coordinator creates, edits and deletes schedule entries', async () => {
  const acad = await signIn('academics');
  const create = await request('POST', '/api/academics/exam-schedule', { cookie: acad.cookie, body: ENTRY });
  assert.equal(create.status, 201, create.data?.error);
  const id = create.data.entry._id;
  assert.equal(create.data.entry.room, 'Hall A');

  const list = await request('GET', '/api/academics/exam-schedule', { cookie: acad.cookie });
  assert.equal(list.status, 200);
  assert.ok(list.data.schedule.some(e => e._id === id));

  const upd = await request('PUT', `/api/academics/exam-schedule/${id}`, { cookie: acad.cookie, body: { ...ENTRY, room: 'Hall B' } });
  assert.equal(upd.status, 200);
  assert.equal(upd.data.entry.room, 'Hall B');

  const del = await request('DELETE', `/api/academics/exam-schedule/${id}`, { cookie: acad.cookie });
  assert.equal(del.status, 200);
  const after = await request('GET', '/api/academics/exam-schedule', { cookie: acad.cookie });
  assert.ok(!after.data.schedule.some(e => e._id === id));
});

test('the director reads but cannot change the schedule', async () => {
  const acad = await signIn('academics');
  const director = await signIn('director');
  const create = await request('POST', '/api/academics/exam-schedule', { cookie: acad.cookie, body: { ...ENTRY, title: 'Read only' } });
  assert.equal(create.status, 201);

  const list = await request('GET', '/api/academics/exam-schedule', { cookie: director.cookie });
  assert.equal(list.status, 200);

  const write = await request('POST', '/api/academics/exam-schedule', { cookie: director.cookie, body: ENTRY });
  assert.equal(write.status, 403);
  const del = await request('DELETE', `/api/academics/exam-schedule/${create.data.entry._id}`, { cookie: director.cookie });
  assert.equal(del.status, 403);
});

test('a student sees only their own grade and teachers are kept out', async () => {
  const acad = await signIn('academics');
  await request('POST', '/api/academics/exam-schedule', { cookie: acad.cookie, body: { ...ENTRY, title: 'Grade 11 paper', gradeLevel: 11 } });
  await request('POST', '/api/academics/exam-schedule', { cookie: acad.cookie, body: { ...ENTRY, title: 'Grade 9 paper', gradeLevel: 9 } });

  const student = await signIn('student'); // seeded at grade 11
  const list = await request('GET', '/api/student/exam-schedule', { cookie: student.cookie });
  assert.equal(list.status, 200);
  const titles = list.data.schedule.map(e => e.title);
  assert.ok(titles.includes('Grade 11 paper'));
  assert.ok(!titles.includes('Grade 9 paper'));

  const teacher = await signIn('teacher');
  const teacherList = await request('GET', '/api/academics/exam-schedule', { cookie: teacher.cookie });
  assert.equal(teacherList.status, 403);
});

test('the student schedule carries real academic context and a last-updated stamp', async () => {
  const { AcademicYear, Term, Semester } = require('../src/models');
  const acad = await signIn('academics');
  const now = new Date();
  const year = await AcademicYear.findById(seeded.currentYearId);
  assert.ok(year, 'the seeded current academic year exists');
  const term = await Term.create({
    schoolId: seeded.schoolId, academicYearId: year._id, name: 'Term 1',
    startDate: new Date(now.getTime() - 86400000), endDate: new Date(now.getTime() + 86400000 * 100), order: 1
  });
  await Semester.create({
    schoolId: seeded.schoolId, termId: term._id, name: 'Semester 1',
    startDate: new Date(now.getTime() - 86400000), endDate: new Date(now.getTime() + 86400000 * 50), order: 1
  });

  const create = await request('POST', '/api/academics/exam-schedule', {
    cookie: acad.cookie, body: { ...ENTRY, title: 'Context paper', gradeLevel: 11 }
  });
  assert.equal(create.status, 201, create.data?.error);

  const student = await signIn('student');
  const res = await request('GET', '/api/student/exam-schedule', { cookie: student.cookie });
  assert.equal(res.status, 200);
  assert.equal(res.data.meta.student.studentId, 'STU1001');
  assert.equal(res.data.meta.student.grade, 11);
  assert.equal(res.data.meta.student.section, 'A');
  assert.equal(res.data.meta.academicYear.name, '2026/2027');
  assert.equal(res.data.meta.semester.name, 'Semester 1');
  assert.ok(res.data.meta.lastUpdated, 'lastUpdated should be stamped');
  assert.ok(res.data.schedule.some(e => e.title === 'Context paper'));

  const anon = await request('GET', '/api/student/exam-schedule');
  assert.equal(anon.status, 401, 'the schedule is never readable without a session');
});

test('a schedule entry needs a title, a valid date and a grade', async () => {
  const acad = await signIn('academics');
  const noTitle = await request('POST', '/api/academics/exam-schedule', { cookie: acad.cookie, body: { ...ENTRY, title: '' } });
  assert.equal(noTitle.status, 400);
  const badDate = await request('POST', '/api/academics/exam-schedule', { cookie: acad.cookie, body: { ...ENTRY, date: 'not-a-date' } });
  assert.equal(badDate.status, 400);
  const badGrade = await request('POST', '/api/academics/exam-schedule', { cookie: acad.cookie, body: { ...ENTRY, gradeLevel: 99 } });
  assert.equal(badGrade.status, 400);
});