const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { startServer, closeServer, request, login } = require('./helpers');

let seeded;
let Attendance;
let cookie;

before(async () => {
  ({ seeded } = await startServer());
  ({ Attendance } = require('../src/models'));
  const auth = await login('student', { schoolId: seeded.schoolId });
  assert.equal(auth.status, 200, JSON.stringify(auth.data));
  cookie = auth.cookie;
});

after(async () => {
  await closeServer();
});

beforeEach(async () => {
  await Attendance.deleteMany({
    studentId: { $in: [seeded.studentId, 'OTHER-STUDENT'] }
  });
});

function getRange(from, to, opts = {}) {
  const query = new URLSearchParams();
  if (from !== undefined) query.set('from', from);
  if (to !== undefined) query.set('to', to);
  return request('GET', `/api/features/attendance?${query}`, opts);
}

async function seedMarch() {
  const rows = [
    ['2026-03-01', 'present'],
    ['2026-03-02', 'absent'],
    ['2026-03-03', 'late'],
    ['2026-03-04', 'excused'],
    ['2026-03-05', 'granted_leave'],
    ['2026-03-06', 'approved_absence'],
    ['2026-03-09', 'absent']
  ];
  for (const [date, status] of rows) {
    await Attendance.create({
      schoolId: seeded.schoolId,
      studentId: seeded.studentId,
      date,
      status,
      reason: status === 'absent' ? 'Family emergency' : ''
    });
  }
}

test('a range returns every record in it and a rate computed from the whole range', async () => {
  await seedMarch();
  const res = await getRange('2026-03-01', '2026-03-09', { cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));

  assert.equal(res.data.summary.total, 7);
  assert.equal(res.data.summary.present, 1);
  assert.equal(res.data.summary.absent, 2);
  assert.equal(res.data.summary.late, 1);
  assert.equal(res.data.summary.excused, 1);
  assert.equal(res.data.summary.granted_leave, 1);
  assert.equal(res.data.summary.approved_absence, 1);
  assert.equal(res.data.summary.attended, 5);
  assert.equal(res.data.summary.attendanceRate, 71);

  assert.equal(res.data.records.length, 7);
  assert.equal(res.data.records[0].date, '2026-03-09', 'records are newest first');
  assert.equal(res.data.records[6].date, '2026-03-01', 'inclusive lower bound');
  assert.equal(res.data.meta.from, '2026-03-01');
  assert.equal(res.data.meta.to, '2026-03-09');
  assert.equal(res.data.meta.student.name, 'Test Student');
  assert.equal(res.data.meta.student.studentId, seeded.studentId);
  assert.equal(res.data.meta.school.name, 'Test High School');
  assert.equal(res.data.meta.truncated, false);
  assert.match(res.data.meta.today, /^\d{4}-\d{2}-\d{2}$/);
});

test('the previous comparable period is summarised separately', async () => {
  await seedMarch();
  await Attendance.create({
    schoolId: seeded.schoolId, studentId: seeded.studentId,
    date: '2026-02-21', status: 'present'
  });
  await Attendance.create({
    schoolId: seeded.schoolId, studentId: seeded.studentId,
    date: '2026-02-22', status: 'absent'
  });
  // Just outside the previous period, so it must not leak in.
  await Attendance.create({
    schoolId: seeded.schoolId, studentId: seeded.studentId,
    date: '2026-02-19', status: 'absent'
  });

  const res = await getRange('2026-03-01', '2026-03-09', { cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.previous.from, '2026-02-20');
  assert.equal(res.data.previous.to, '2026-02-28');
  assert.equal(res.data.previous.total, 2);
  assert.equal(res.data.previous.attended, 1);
  assert.equal(res.data.previous.attendanceRate, 50);
});

test('an empty range has no rate and never invents absences', async () => {
  const res = await getRange('2025-01-01', '2025-01-31', { cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.summary.total, 0);
  assert.equal(res.data.summary.absent, 0);
  assert.equal(res.data.summary.attendanceRate, null);
  assert.deepEqual(res.data.records, []);
  assert.equal(res.data.meta.truncated, false);
});

test('records from another student or school never reach this student', async () => {
  await seedMarch();
  await Attendance.create({
    schoolId: seeded.schoolId, studentId: 'OTHER-STUDENT',
    date: '2026-03-02', status: 'present'
  });
  await Attendance.create({
    schoolId: new mongoose.Types.ObjectId(), studentId: seeded.studentId,
    date: '2026-03-02', status: 'present'
  });

  const res = await getRange('2026-03-01', '2026-03-09', { cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.summary.total, 7);
  assert.equal(res.data.summary.absent, 2);
  assert.ok(res.data.records.every(r => String(r.schoolId) === String(seeded.schoolId)));
});

test('invalid or oversized date ranges are rejected with a clear error', async () => {
  const impossible = await getRange('2026-02-30', '2026-03-01', { cookie });
  assert.equal(impossible.status, 400);

  const reversed = await getRange('2026-03-09', '2026-03-01', { cookie });
  assert.equal(reversed.status, 400);
  assert.match(reversed.data.error, /on or before/i);

  const missing = await request('GET', '/api/features/attendance?from=2026-03-01', { cookie });
  assert.equal(missing.status, 400);

  const huge = await getRange('2000-01-01', '2020-01-01', { cookie });
  assert.equal(huge.status, 400);
  assert.match(huge.data.error, /too large/i);
});

test('the endpoint requires a student session', async () => {
  const res = await getRange('2026-03-01', '2026-03-09');
  assert.equal(res.status, 401);
});

test('without a range it keeps the legacy shape and reports lifetime totals', async () => {
  await seedMarch();
  const res = await request('GET', '/api/features/attendance', { cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.summary.total, 7);
  assert.equal(res.data.summary.attendanceRate, 71);
  assert.equal(res.data.previous, null);
  assert.equal(res.data.meta.from, null);
  assert.equal(res.data.meta.to, null);
  assert.equal(res.data.meta.lifetimeTotal, 7);
});
