// The Director's student directory: real pagination, filtering, sorting,
// overview totals and the academic-data boundary. These use the actual seeded
// school and HTTP routes, not a mocked controller.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, closeServer, request, login } = require('./helpers');
const { __resetAllLimiters } = require('../src/middleware/rateLimit');

let ctx;
let director;
let registrar;
let Student;
let Subject;
let Mark;
let School;

before(async () => {
  ctx = await startServer();
  ({ Student, Subject, Mark, School } = require('../src/models'));
  director = await login('admin', { schoolId: ctx.seeded.schoolId });
  registrar = await login('registrar', { schoolId: ctx.seeded.schoolId });
  assert.equal(director.status, 200, JSON.stringify(director.data));
  assert.equal(registrar.status, 200, JSON.stringify(registrar.data));

  const schoolId = ctx.seeded.schoolId;

  // The seeded student becomes a senior with a stream so a combined
  // grade + section + stream filter has something real to prove.
  await Student.updateOne(
    { _id: ctx.seeded.studentDocId },
    { firstName: 'Alpha', lastName: 'Student', grade: 11, section: 'A', stream: 'Natural Science' }
  );

  await Student.create([
    {
      schoolId, studentId: 'STU2002', firstName: 'Beta', lastName: 'Student',
      grade: 10, section: 'B', status: 'active', riskLevel: 'Watch'
    },
    {
      schoolId, studentId: 'STU3003', firstName: 'Gamma', lastName: 'Student',
      grade: 10, section: 'B', status: 'graduated', riskLevel: 'High Risk'
    },
    {
      schoolId, studentId: 'STU4004', firstName: 'Delta', lastName: 'Student',
      grade: 9, section: 'A', status: 'suspended', isSuspended: true, riskLevel: 'Critical'
    },
    {
      schoolId, studentId: 'STU5005', firstName: 'Epsilon', lastName: 'Student',
      grade: 9, section: 'A', status: 'active', riskLevel: 'Safe'
    },
    {
      schoolId, studentId: 'STU6006', firstName: 'Foxtrot', lastName: 'Student',
      grade: 11, section: 'A', stream: 'Social Science', status: 'active', riskLevel: 'Safe'
    }
  ]);

  // A second school with its own student: it must never appear in this
  // school's roster or overview.
  const other = await School.create({ name: 'Another School' });
  await Student.create({
    schoolId: other._id, studentId: 'STU9009', firstName: 'Zulu', lastName: 'Other',
    grade: 9, section: 'A', status: 'active'
  });

  const [natural, social, grade10, grade9] = await Subject.create([
    { schoolId, name: 'Natural Maths', gradeLevel: 11, stream: 'Natural Science' },
    { schoolId, name: 'Social History', gradeLevel: 11, stream: 'Social Science' },
    { schoolId, name: 'Grade Ten Maths', gradeLevel: 10 },
    { schoolId, name: 'Grade Nine Maths', gradeLevel: 9 }
  ]);

  await Mark.create([
    { schoolId, studentId: 'STU1001', subjectId: natural._id, score: 90, semester: 1 },
    { schoolId, studentId: 'STU6006', subjectId: social._id, score: 60, semester: 1 },
    { schoolId, studentId: 'STU2002', subjectId: grade10._id, score: 70, semester: 1 },
    { schoolId, studentId: 'STU4004', subjectId: grade9._id, score: 40, semester: 1 },
    { schoolId, studentId: 'STU5005', subjectId: grade9._id, score: 100, semester: 1 }
    // Gamma deliberately has no mark: it must have no average and no rank.
  ]);
});

after(async () => {
  await closeServer();
});

beforeEach(() => {
  __resetAllLimiters();
});

function get(route, cookie = director.cookie) {
  return request('GET', route, { cookie });
}

test('the overview is school-scoped and never invents an average', async () => {
  const response = await get('/api/admin/students/overview');
  assert.equal(response.status, 200, JSON.stringify(response.data));
  assert.equal(response.data.total, 6);
  assert.equal(response.data.active, 4);
  assert.equal(response.data.suspended, 1);
  assert.equal(response.data.attention, 3);
  assert.equal(response.data.statusCounts.graduated, 1);
  assert.equal(response.data.gradeCounts[11], 2);
  assert.equal(response.data.gradeCounts[10], 2);
  assert.equal(response.data.gradeCounts[9], 2);
  // (90 + 60 + 70 + 40 + 100) / 5. Gamma has no marks, so she contributes
  // nothing rather than a zero.
  assert.equal(response.data.average, 72);
  assert.equal(response.data.averageCount, 5);
  assert.equal(response.data.academicsAvailable, true);
});

test('pagination returns real totals and only the visible page metrics', async () => {
  const response = await get('/api/admin/students?page=1&limit=2&sort=name&dir=asc&metrics=1');
  assert.equal(response.status, 200, JSON.stringify(response.data));
  assert.equal(response.data.total, 6);
  assert.equal(response.data.pages, 3);
  assert.equal(response.data.page, 1);
  assert.equal(response.data.limit, 2);
  assert.deepEqual(response.data.students.map((s) => s.studentId), ['STU1001', 'STU2002']);
  // Alpha (11|A) and Beta (10|B) are the only rows on this page, so their
  // groups are the only metrics shipped.
  assert.deepEqual(Object.keys(response.data.metrics).sort(), ['10|B', '11|A']);
  assert.equal(response.data.metrics['10|B'][0].avg, 70);

  const last = await get('/api/admin/students?page=99&limit=2&metrics=1');
  assert.equal(last.data.page, 3, 'an out-of-range page clamps to the last page');
  assert.equal(last.data.students.length, 2);
});

test('grade, section, stream, status and attention filters combine', async () => {
  const combined = await get(
    '/api/admin/students?grade=11&section=A&stream=Natural%20Science&metrics=1'
  );
  assert.equal(combined.status, 200, JSON.stringify(combined.data));
  assert.deepEqual(combined.data.students.map((s) => s.studentId), ['STU1001']);

  const suspended = await get('/api/admin/students?status=suspended');
  assert.deepEqual(suspended.data.students.map((s) => s.studentId), ['STU4004']);

  const attention = await get('/api/admin/students?attention=1');
  assert.equal(attention.data.total, 3);
  assert.deepEqual(
    attention.data.students.map((s) => s.riskLevel).sort(),
    ['Critical', 'High Risk', 'Watch']
  );

  const search = await get('/api/admin/students?search=alpha');
  assert.deepEqual(search.data.students.map((s) => s.studentId), ['STU1001']);
});

test('sorting by average and rank keeps missing values last in both directions', async () => {
  const desc = await get('/api/admin/students?sort=average&dir=desc&limit=20&metrics=1');
  assert.deepEqual(
    desc.data.students.map((s) => s.studentId),
    ['STU5005', 'STU1001', 'STU2002', 'STU6006', 'STU4004', 'STU3003']
  );

  const asc = await get('/api/admin/students?sort=average&dir=asc&limit=20&metrics=1');
  assert.deepEqual(
    asc.data.students.map((s) => s.studentId),
    ['STU4004', 'STU6006', 'STU2002', 'STU1001', 'STU5005', 'STU3003']
  );

  const byRank = await get('/api/admin/students?sort=rank&dir=desc&limit=20&metrics=1');
  const ranked = byRank.data.students.map((s) => s.studentId);
  assert.equal(ranked[ranked.length - 1], 'STU3003', 'the unranked student is last');
  assert.equal(ranked.includes('STU3003'), true);
});

test('class rank stays a class rank when search or status narrows the table', async () => {
  const alpha = await get('/api/admin/students?search=alpha&metrics=1');
  assert.equal(alpha.status, 200, JSON.stringify(alpha.data));
  assert.equal(alpha.data.students[0].studentId, 'STU1001');
  assert.equal(alpha.data.metrics['11|A'][0].rank, 1);

  // Foxtrot is second in Grade 11 A. Searching for only Foxtrot must not
  // promote her to first merely because Alpha is filtered out.
  const foxtrot = await get('/api/admin/students?search=foxtrot&metrics=1');
  assert.equal(foxtrot.data.students[0].studentId, 'STU6006');
  assert.equal(foxtrot.data.metrics['11|A'][0].rank, 2);
});

test('the directory projection omits contact details and secrets', async () => {
  await Student.updateOne(
    { _id: ctx.seeded.studentDocId },
    {
      $set: {
        phone: '+251900000000',
        email: 'alpha.private@example.com',
        medicalInfo: 'private medical note'
      }
    }
  );

  const response = await get('/api/admin/students?fields=directory&search=alpha');
  assert.equal(response.status, 200, JSON.stringify(response.data));
  const student = response.data.students[0];
  assert.equal(student.studentId, 'STU1001');
  assert.equal(student.firstName, 'Alpha');
  assert.equal(student.phone, undefined);
  assert.equal(student.email, undefined);
  assert.equal(student.medicalInfo, undefined);
  assert.equal(student.passwordHash, undefined);
});

test('the registrar sees enrollment figures but not marks-derived averages', async () => {
  const list = await get('/api/admin/students?metrics=1', registrar.cookie);
  assert.equal(list.status, 200, JSON.stringify(list.data));
  assert.equal(list.data.total, 6);
  assert.deepEqual(list.data.metrics, {});

  const overview = await get('/api/admin/students/overview', registrar.cookie);
  assert.equal(overview.status, 200, JSON.stringify(overview.data));
  assert.equal(overview.data.total, 6);
  assert.equal(overview.data.academicsAvailable, false);
  assert.equal(overview.data.average, null);
  assert.equal(overview.data.averageCount, 0);
});
