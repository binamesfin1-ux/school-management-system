const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { startServer, closeServer, request, login } = require('./helpers');

// Cross-school transfer is a two-gate workflow: the source school releases the
// student, and the RECEIVING school's registrar must accept before the student
// actually moves. A request that is never accepted — or is declined — leaves the
// student enrolled at the source school.
let ctx;
let sourceDirector;
let sourceRegistrar;
let destDirector;
let destRegistrar;
let destSchoolId;

before(async () => {
  ctx = await startServer();
  const { School, Admin, Student } = require('../src/models');
  const sourceSchoolId = ctx.seeded.schoolId;

  sourceDirector = await login('admin', { schoolId: sourceSchoolId });
  sourceRegistrar = await login('registrar', { schoolId: sourceSchoolId });

  const dest = await School.create({ name: 'Destination High School' });
  destSchoolId = String(dest._id);
  await Admin.create({
    schoolId: dest._id, username: 'registrar', fullName: 'Destination Registrar',
    passwordHash: await bcrypt.hash('registrar123', 10), role: 'registrar'
  });
  await Admin.create({
    schoolId: dest._id, username: 'director', fullName: 'Destination Director',
    passwordHash: await bcrypt.hash('director123', 10), role: 'admin'
  });
  destRegistrar = await login('registrar', { schoolId: destSchoolId });
  destDirector = await login('admin', { schoolId: destSchoolId });

  // Dedicated subjects for the decline and the director-submit paths.
  await Student.create({ schoolId: sourceSchoolId, studentId: 'STU9002', firstName: 'Decline', lastName: 'Subject', grade: 10, section: 'A' });
  await Student.create({ schoolId: sourceSchoolId, studentId: 'STU9003', firstName: 'Direct', lastName: 'Submit', grade: 10, section: 'B' });
});

after(async () => {
  await closeServer();
});

test('a source registrar submits a transfer as pending and it does not move the student', async () => {
  const res = await request('POST', '/api/transfer', {
    cookie: sourceRegistrar.cookie,
    body: { studentId: 'STU1001', destinationSchoolId: destSchoolId, reason: 'Family relocation' }
  });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  assert.equal(res.data.transfer.status, 'pending');

  const { Student } = require('../src/models');
  const student = await Student.findOne({ schoolId: ctx.seeded.schoolId, studentId: 'STU1001' });
  assert.ok(student, 'the student is still enrolled at the source school');
  assert.equal(student.status, 'active');
});

test('the receiving registrar cannot accept before the source releases', async () => {
  const all = await request('GET', '/api/transfer/all', { cookie: sourceRegistrar.cookie });
  assert.equal(all.status, 200, JSON.stringify(all.data));
  const transfer = all.data.transfers.find((t) => t.studentId === 'STU1001');
  assert.equal(transfer.status, 'pending');

  const early = await request('POST', `/api/transfer/${transfer._id}/accept`, {
    cookie: destRegistrar.cookie, body: { decision: 'accepted' }
  });
  assert.equal(early.status, 400, JSON.stringify(early.data));
});

test('only the source director can release, and only the receiving registrar can accept', async () => {
  const all = await request('GET', '/api/transfer/all', { cookie: sourceDirector.cookie });
  const transfer = all.data.transfers.find((t) => t.studentId === 'STU1001');

  // A registrar cannot release.
  const byRegistrar = await request('POST', `/api/transfer/${transfer._id}/decision`, {
    cookie: sourceRegistrar.cookie, body: { decision: 'approved' }
  });
  assert.equal(byRegistrar.status, 403, JSON.stringify(byRegistrar.data));

  // The source director releases; the student still has not moved.
  const release = await request('POST', `/api/transfer/${transfer._id}/decision`, {
    cookie: sourceDirector.cookie, body: { decision: 'approved' }
  });
  assert.equal(release.status, 200, JSON.stringify(release.data));
  assert.equal(release.data.transfer.status, 'released');

  const { Student } = require('../src/models');
  const stillHome = await Student.findOne({ schoolId: ctx.seeded.schoolId, studentId: 'STU1001' });
  assert.ok(stillHome, 'release alone does not move the student');

  // The source school cannot accept its own release.
  const selfAccept = await request('POST', `/api/transfer/${transfer._id}/accept`, {
    cookie: sourceRegistrar.cookie, body: { decision: 'accepted' }
  });
  assert.equal(selfAccept.status, 403, JSON.stringify(selfAccept.data));

  // A destination DIRECTOR cannot accept — acceptance is the registrar's alone.
  const byDestDirector = await request('POST', `/api/transfer/${transfer._id}/accept`, {
    cookie: destDirector.cookie, body: { decision: 'accepted' }
  });
  assert.equal(byDestDirector.status, 403, JSON.stringify(byDestDirector.data));
});

test('the receiving registrar accepts and only then does the student move', async () => {
  const all = await request('GET', '/api/transfer/all', { cookie: destRegistrar.cookie });
  const transfer = all.data.transfers.find((t) => t.studentId === 'STU1001' && t.status === 'released');
  assert.ok(transfer, 'the receiving registrar can see the released request');

  const accept = await request('POST', `/api/transfer/${transfer._id}/accept`, {
    cookie: destRegistrar.cookie, body: { decision: 'accepted' }
  });
  assert.equal(accept.status, 200, JSON.stringify(accept.data));
  assert.equal(accept.data.transfer.status, 'approved');
  assert.ok(accept.data.transfer.movedStudentId);

  const { Student } = require('../src/models');
  const moved = await Student.findOne({ studentId: 'STU1001' });
  assert.equal(String(moved.schoolId), destSchoolId, 'the student now belongs to the destination');
  const gone = await Student.findOne({ schoolId: ctx.seeded.schoolId, studentId: 'STU1001' });
  assert.equal(gone, null, 'the student is no longer at the source school');
});

test('a director submitting directly releases at once but still needs the receiver', async () => {
  const res = await request('POST', '/api/transfer', {
    cookie: sourceDirector.cookie,
    body: { studentId: 'STU9003', destinationSchoolId: destSchoolId, reason: 'Direct release' }
  });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  assert.equal(res.data.transfer.status, 'released');

  const { Student } = require('../src/models');
  const student = await Student.findOne({ schoolId: ctx.seeded.schoolId, studentId: 'STU9003' });
  assert.ok(student, 'a direct submission releases but does not move the student yet');
});

test('a declined transfer leaves the student enrolled at the sending school', async () => {
  const submit = await request('POST', '/api/transfer', {
    cookie: sourceRegistrar.cookie,
    body: { studentId: 'STU9002', destinationSchoolId: destSchoolId, reason: 'Trial' }
  });
  assert.equal(submit.status, 201, JSON.stringify(submit.data));
  const id = submit.data.transfer._id;

  const release = await request('POST', `/api/transfer/${id}/decision`, {
    cookie: sourceDirector.cookie, body: { decision: 'approved' }
  });
  assert.equal(release.status, 200, JSON.stringify(release.data));

  const decline = await request('POST', `/api/transfer/${id}/accept`, {
    cookie: destRegistrar.cookie, body: { decision: 'declined', notes: 'No places in Grade 10' }
  });
  assert.equal(decline.status, 200, JSON.stringify(decline.data));
  assert.equal(decline.data.transfer.status, 'declined');

  const { Student } = require('../src/models');
  const home = await Student.findOne({ schoolId: ctx.seeded.schoolId, studentId: 'STU9002' });
  assert.ok(home, 'the declined student stays at the sending school');
  assert.equal(home.status, 'active');
  const atDest = await Student.findOne({ schoolId: destSchoolId, studentId: 'STU9002' });
  assert.equal(atDest, null, 'the declined student is not created at the destination');
});

test('a rejected release keeps the student at the sending school', async () => {
  const submit = await request('POST', '/api/transfer', {
    cookie: sourceRegistrar.cookie,
    body: { studentId: 'STU9002', destinationSchoolId: destSchoolId, reason: 'Second attempt' }
  });
  assert.equal(submit.status, 201, JSON.stringify(submit.data));
  const id = submit.data.transfer._id;

  const reject = await request('POST', `/api/transfer/${id}/decision`, {
    cookie: sourceDirector.cookie, body: { decision: 'rejected', notes: 'Not while enrolled' }
  });
  assert.equal(reject.status, 200, JSON.stringify(reject.data));
  assert.equal(reject.data.transfer.status, 'rejected');

  const { Student } = require('../src/models');
  const home = await Student.findOne({ schoolId: ctx.seeded.schoolId, studentId: 'STU9002' });
  assert.ok(home, 'a rejected release leaves the student at the sending school');
  assert.equal(home.status, 'active');
});
