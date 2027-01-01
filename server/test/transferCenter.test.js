const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { startServer, closeServer, request, login, baseUrl } = require('./helpers');

// End-to-end coverage of the transfer management centre: eligibility, the
// registrar -> director -> receiver chain, information requests, recoverable
// failures, cancellation, reports, exports, documents and cross-school privacy.
let ctx;
let sourceDirector;
let sourceRegistrar;
let destRegistrar;
let destDirector;
let otherRegistrar;
let destSchoolId;
let secondDestId;
let suspendedDestId;
let archivedDestId;
let otherSchoolId;
before(async () => {
  ctx = await startServer();
  const { School, Admin, Student } = require('../src/models');
  const sourceSchoolId = ctx.seeded.schoolId;

  sourceDirector = await login('admin', { schoolId: sourceSchoolId });
  sourceRegistrar = await login('registrar', { schoolId: sourceSchoolId });

  const dest = await School.create({ name: 'Northgate Secondary', code: 'NG-01', region: 'Addis Ababa', address: 'Bole' });
  destSchoolId = String(dest._id);
  const second = await School.create({ name: 'Second Destination', code: 'SD-02' });
  secondDestId = String(second._id);
  const suspended = await School.create({ name: 'Suspended College', suspended: true });
  suspendedDestId = String(suspended._id);
  const archived = await School.create({ name: 'Archived Academy', archived: true });
  archivedDestId = String(archived._id);
  const other = await School.create({ name: 'Elsewhere School' });
  otherSchoolId = String(other._id);

  for (const school of [dest, second, suspended, archived, other]) {
    await Admin.create({
      schoolId: school._id, username: 'registrar', fullName: `${school.name} Registrar`,
      passwordHash: await bcrypt.hash('registrar123', 10), role: 'registrar'
    });
    await Admin.create({
      schoolId: school._id, username: 'director', fullName: `${school.name} Director`,
      passwordHash: await bcrypt.hash('director123', 10), role: 'admin'
    });
  }
  destRegistrar = await login('registrar', { schoolId: destSchoolId });
  destDirector = await login('admin', { schoolId: destSchoolId });
  otherRegistrar = await login('registrar', { schoolId: String(other._id) });

  const students = [
    ['TC1001', 'Hana', 'Bekele', 11, 'A', 'Natural Science'],
    ['TC1002', 'Samuel', 'Tesfaye', 10, 'B'],
    ['TC1003', 'Marta', 'Girma', 9, 'A'],
    ['TC1004', 'Yonas', 'Alemu', 12, 'C'],
    ['TC1005', 'Liya', 'Haile', 11, 'B'],
    ['TC1006', 'Dawit', 'Mekonnen', 10, 'A'],
    ['TC1007', 'Sami', 'Suspended', 9, 'B'],
    ['TC1008', 'Greta', 'Graduated', 12, 'A']
  ];
  for (const [studentId, firstName, lastName, grade, section, stream] of students) {
    await Student.create({
      schoolId: sourceSchoolId, studentId, firstName, lastName, grade, section, stream: stream || null
    });
  }
  await Student.updateOne({ schoolId: sourceSchoolId, studentId: 'TC1007' }, { $set: { isSuspended: true } });
  await Student.updateOne({ schoolId: sourceSchoolId, studentId: 'TC1008' }, { $set: { status: 'graduated' } });
});

after(async () => {
  await closeServer();
});

async function createTransfer(cookie, body) {
  return request('POST', '/api/transfer', { cookie, body });
}

async function release(cookie, id) {
  return request('POST', `/api/transfer/${id}/decision`, {
    cookie, body: { decision: 'approved', notes: 'Approved for release' }
  });
}

test('student search exposes eligibility reasons and destinations are filtered', async () => {
  const eligible = await request('GET', '/api/transfer/students?search=Hana', { cookie: sourceRegistrar.cookie });
  assert.equal(eligible.status, 200, JSON.stringify(eligible.data));
  assert.equal(eligible.data.students.length, 1);
  assert.equal(eligible.data.students[0].name, 'Hana Bekele');
  assert.equal(eligible.data.students[0].eligibility.eligible, true);

  const suspended = await request('GET', '/api/transfer/students?search=TC1007', { cookie: sourceRegistrar.cookie });
  assert.equal(suspended.data.students[0].eligibility.eligible, false);
  assert.equal(suspended.data.students[0].eligibility.code, 'suspended');

  const graduated = await request('GET', '/api/transfer/students?search=TC1008', { cookie: sourceRegistrar.cookie });
  assert.equal(graduated.data.students[0].eligibility.eligible, false);
  assert.equal(graduated.data.students[0].eligibility.code, 'status');

  const dests = await request('GET', '/api/transfer/destinations', { cookie: sourceRegistrar.cookie });
  assert.equal(dests.status, 200, JSON.stringify(dests.data));
  const names = dests.data.schools.map((s) => s.name);
  assert.ok(names.includes('Northgate Secondary'));
  assert.ok(!names.includes('Suspended College'));
  assert.ok(!names.includes('Archived Academy'));
  assert.ok(!names.includes('Test High School'));

  const teacher = await login('teacher', { schoolId: ctx.seeded.schoolId });
  const denied = await request('GET', '/api/transfer/students', { cookie: teacher.cookie });
  assert.equal(denied.status, 403);
});

test('a registrar request gets a human reference and is idempotent', async () => {
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const created = await createTransfer(sourceRegistrar.cookie, {
    studentId: 'TC1001',
    destinationSchoolId: destSchoolId,
    reasonCode: 'family-relocation',
    reason: 'Family relocation',
    notes: 'Family is moving before the next term.',
    effectiveDate: tomorrow,
    clientRequestId: 'happy-path-request'
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const transfer = created.data.transfer;
  assert.equal(transfer.status, 'pending');
  assert.match(transfer.reference, /^TRF-\d{4}-\d{5}$/);
  assert.equal(transfer.destinationSchoolName, 'Northgate Secondary');
  assert.equal(transfer.sourceSchoolName, 'Test High School');
  assert.equal(transfer.requestedByRole, 'registrar');
  assert.equal(transfer.events.length >= 1, true);

  const again = await createTransfer(sourceRegistrar.cookie, {
    studentId: 'TC1001',
    destinationSchoolId: destSchoolId,
    reasonCode: 'family-relocation',
    reason: 'Family relocation',
    clientRequestId: 'happy-path-request'
  });
  assert.equal(again.status, 200);
  assert.equal(again.data.duplicate, true);
  assert.equal(String(again.data.transfer._id), String(transfer._id));

  const duplicate = await createTransfer(sourceRegistrar.cookie, {
    studentId: 'TC1001',
    destinationSchoolId: destSchoolId,
    reasonCode: 'family-relocation',
    reason: 'Family relocation',
    clientRequestId: 'a-different-key'
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.data.code, 'existing_transfer');

  const student = await request('GET', '/api/transfer/students?search=TC1001', { cookie: sourceRegistrar.cookie });
  assert.equal(student.data.students[0].eligibility.eligible, false);
  assert.equal(student.data.students[0].eligibility.code, 'existing_transfer');
});

test('overview counts are real and depend on the role', async () => {
  const director = await request('GET', '/api/transfer/overview', { cookie: sourceDirector.cookie });
  assert.equal(director.status, 200, JSON.stringify(director.data));
  assert.equal(director.data.total, 1);
  assert.equal(director.data.awaitingDirector, 1);
  assert.equal(director.data.actionRequired, 1);
  assert.equal(director.data.completed, 0);

  const registrar = await request('GET', '/api/transfer/overview', { cookie: sourceRegistrar.cookie });
  assert.equal(registrar.data.awaitingDirector, 1);
  assert.equal(registrar.data.actionRequired, 0);

  const receiver = await request('GET', '/api/transfer/overview', { cookie: destRegistrar.cookie });
  assert.equal(receiver.data.total, 1);
  assert.equal(receiver.data.awaitingReceiving, 0);
  assert.equal(receiver.data.actionRequired, 0);
});

test('the register filters, searches, sorts and paginates', async () => {
  const all = await request('GET', '/api/transfer/all?meta=1&page=1&limit=10', { cookie: sourceRegistrar.cookie });
  assert.equal(all.status, 200, JSON.stringify(all.data));
  assert.equal(all.data.total, 1);
  assert.equal(all.data.transfers.length, 1);
  assert.equal(all.data.transfers[0].events, undefined);
  assert.equal(all.data.transfers[0].documents, undefined);
  assert.ok(all.data.reasons.some((r) => r.value === 'family-relocation'));
  assert.ok(all.data.destinations.some((s) => s.name === 'Northgate Secondary'));

  const search = await request('GET', '/api/transfer/all?search=Hana', { cookie: sourceRegistrar.cookie });
  assert.equal(search.data.total, 1);
  const noMatch = await request('GET', '/api/transfer/all?search=NoSuchPerson', { cookie: sourceRegistrar.cookie });
  assert.equal(noMatch.data.total, 0);

  const pending = await request('GET', '/api/transfer/all?status=pending', { cookie: sourceRegistrar.cookie });
  assert.equal(pending.data.total, 1);
  const released = await request('GET', '/api/transfer/all?status=released', { cookie: sourceRegistrar.cookie });
  assert.equal(released.data.total, 0);

  const incoming = await request('GET', '/api/transfer/all?direction=incoming', { cookie: sourceRegistrar.cookie });
  assert.equal(incoming.data.total, 0);
  const outgoing = await request('GET', '/api/transfer/all?direction=outgoing', { cookie: sourceRegistrar.cookie });
  assert.equal(outgoing.data.total, 1);

  const byDestination = await request('GET', `/api/transfer/all?destinationSchoolId=${destSchoolId}`, { cookie: sourceRegistrar.cookie });
  assert.equal(byDestination.data.total, 1);
  const byGrade = await request('GET', '/api/transfer/all?grade=10', { cookie: sourceRegistrar.cookie });
  assert.equal(byGrade.data.total, 0);

  const paged = await request('GET', '/api/transfer/all?page=2&limit=1', { cookie: sourceRegistrar.cookie });
  assert.equal(paged.data.page, 1, 'page clamps to the last existing page');
  assert.equal(paged.data.pages, 1);
});

test('the detail view is limited to participating schools and lists legal actions', async () => {
  const all = await request('GET', '/api/transfer/all', { cookie: sourceRegistrar.cookie });
  const id = all.data.transfers[0]._id;

  const source = await request('GET', `/api/transfer/${id}`, { cookie: sourceDirector.cookie });
  assert.equal(source.status, 200, JSON.stringify(source.data));
  assert.equal(source.data.side, 'source');
  assert.equal(source.data.permissions.canRelease, true);
  assert.equal(source.data.permissions.canReject, true);
  assert.equal(source.data.permissions.canAccept, false);
  assert.ok(source.data.timeline.length >= 1);
  assert.equal(source.data.student.studentId, 'TC1001');

  const receiver = await request('GET', `/api/transfer/${id}`, { cookie: destRegistrar.cookie });
  assert.equal(receiver.status, 200);
  assert.equal(receiver.data.side, 'destination');
  assert.equal(receiver.data.permissions.canAccept, false);

  const outsider = await request('GET', `/api/transfer/${id}`, { cookie: otherRegistrar.cookie });
  assert.equal(outsider.status, 404);

  const teacher = await login('teacher', { schoolId: ctx.seeded.schoolId });
  const staff = await request('GET', `/api/transfer/${id}`, { cookie: teacher.cookie });
  assert.equal(staff.status, 403);
});

test('release, information request, response and acceptance complete the transfer', async () => {
  const all = await request('GET', '/api/transfer/all', { cookie: sourceDirector.cookie });
  const id = all.data.transfers.find((t) => t.studentId === 'TC1001')._id;

  const released = await release(sourceDirector.cookie, id);
  assert.equal(released.status, 200, JSON.stringify(released.data));
  assert.equal(released.data.transfer.status, 'released');

  const { Student } = require('../src/models');
  let student = await Student.findOne({ schoolId: ctx.seeded.schoolId, studentId: 'TC1001' });
  assert.ok(student, 'release alone must not move the student');

  const receiverView = await request('GET', `/api/transfer/${id}`, { cookie: destRegistrar.cookie });
  assert.equal(receiverView.data.permissions.canAccept, true);
  assert.equal(receiverView.data.permissions.canDecline, true);

  const info = await request('POST', `/api/transfer/${id}/request-info`, {
    cookie: destRegistrar.cookie, body: { notes: 'Please attach the guardian letter.' }
  });
  assert.equal(info.status, 200, JSON.stringify(info.data));
  assert.equal(info.data.transfer.status, 'info_requested');

  const sourceView = await request('GET', `/api/transfer/${id}`, { cookie: sourceRegistrar.cookie });
  assert.equal(sourceView.data.permissions.canProvideInfo, true);

  const answered = await request('POST', `/api/transfer/${id}/respond-info`, {
    cookie: sourceRegistrar.cookie, body: { notes: 'Guardian letter uploaded to the file.' }
  });
  assert.equal(answered.status, 200, JSON.stringify(answered.data));
  assert.equal(answered.data.transfer.status, 'released');

  const accepted = await request('POST', `/api/transfer/${id}/accept`, {
    cookie: destRegistrar.cookie, body: { decision: 'accepted', notes: 'Welcome.' }
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
  assert.equal(accepted.data.transfer.status, 'approved');
  assert.ok(accepted.data.transfer.completedAt);

  student = await Student.findOne({ schoolId: destSchoolId, studentId: 'TC1001' });
  assert.ok(student, 'the student moved only after acceptance');
  assert.equal(student.status, 'active');
  assert.ok(student.academicHistory.some((h) => h.type === 'transfer'));

  const detail = await request('GET', `/api/transfer/${id}`, { cookie: destDirector.cookie });
  assert.equal(detail.data.transfer.status, 'approved');
  assert.ok(detail.data.timeline.some((e) => e.type === 'completed'));

  const receiverOverview = await request('GET', '/api/transfer/overview', { cookie: destRegistrar.cookie });
  assert.equal(receiverOverview.data.completed, 1);
  assert.equal(receiverOverview.data.awaitingReceiving, 0);
});

test('the receiving school can still decline after asking for information', async () => {
  const { Student } = require('../src/models');
  await Student.create({
    schoolId: ctx.seeded.schoolId, studentId: 'TC1012', firstName: 'Mercy',
    lastName: 'Kebede', grade: 9, section: 'B'
  });
  const created = await createTransfer(sourceRegistrar.cookie, {
    studentId: 'TC1012', destinationSchoolId: destSchoolId,
    reasonCode: 'parent-request', reason: 'Parent or guardian request',
    clientRequestId: 'info-then-decline'
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const id = created.data.transfer._id;
  await release(sourceDirector.cookie, id);
  const info = await request('POST', `/api/transfer/${id}/request-info`, {
    cookie: destRegistrar.cookie, body: { notes: 'Please share the guardian letter.' }
  });
  assert.equal(info.status, 200, JSON.stringify(info.data));
  assert.equal(info.data.transfer.status, 'info_requested');

  const view = await request('GET', `/api/transfer/${id}`, { cookie: destRegistrar.cookie });
  assert.equal(view.data.permissions.canAccept, false);
  assert.equal(view.data.permissions.canDecline, true);

  const declined = await request('POST', `/api/transfer/${id}/accept`, {
    cookie: destRegistrar.cookie, body: { decision: 'declined', notes: 'The requested letter was not provided.' }
  });
  assert.equal(declined.status, 200, JSON.stringify(declined.data));
  assert.equal(declined.data.transfer.status, 'declined');
  assert.equal(declined.data.transfer.events.at(-1).fromStatus, 'info_requested');
  assert.ok(await Student.findOne({ schoolId: ctx.seeded.schoolId, studentId: 'TC1012' }));
});

test('a failed enrollment update is recoverable and not reported as completed', async () => {
  const { Student } = require('../src/models');
  const created = await createTransfer(sourceRegistrar.cookie, {
    studentId: 'TC1002', destinationSchoolId: destSchoolId,
    reasonCode: 'school-change', reason: 'School change', clientRequestId: 'recoverable-request'
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const id = created.data.transfer._id;
  const released = await release(sourceDirector.cookie, id);
  assert.equal(released.status, 200);

  // Make the move impossible after release: only an active student may move.
  await Student.updateOne({ schoolId: ctx.seeded.schoolId, studentId: 'TC1002' }, { $set: { status: 'inactive' } });

  const failed = await request('POST', `/api/transfer/${id}/accept`, {
    cookie: destRegistrar.cookie, body: { decision: 'accepted' }
  });
  assert.equal(failed.status, 409, JSON.stringify(failed.data));
  assert.equal(failed.data.code, 'processing_failed');
  assert.equal(failed.data.transfer.status, 'failed');
  assert.ok(failed.data.transfer.processingError);

  let stillSource = await Student.findOne({ schoolId: ctx.seeded.schoolId, studentId: 'TC1002' });
  assert.ok(stillSource, 'a failed acceptance must not move the student');
  const failedDetail = await request('GET', `/api/transfer/${id}`, { cookie: destRegistrar.cookie });
  assert.equal(failedDetail.data.transfer.status, 'failed');
  assert.equal(failedDetail.data.permissions.canRetry, true);
  assert.equal(failedDetail.data.permissions.canAccept, false);

  const overview = await request('GET', '/api/transfer/overview', { cookie: destRegistrar.cookie });
  assert.equal(overview.data.failed, 1);
  assert.equal(overview.data.actionRequired, 1);

  await Student.updateOne({ schoolId: ctx.seeded.schoolId, studentId: 'TC1002' }, { $set: { status: 'active' } });
  const retried = await request('POST', `/api/transfer/${id}/retry`, { cookie: destRegistrar.cookie });
  assert.equal(retried.status, 200, JSON.stringify(retried.data));
  assert.equal(retried.data.transfer.status, 'approved');
  stillSource = await Student.findOne({ schoolId: ctx.seeded.schoolId, studentId: 'TC1002' });
  assert.equal(stillSource, null);
  const moved = await Student.findOne({ schoolId: destSchoolId, studentId: 'TC1002' });
  assert.ok(moved);
});

test('declining requires a reason and leaves the student enrolled', async () => {
  const { Student } = require('../src/models');
  const created = await createTransfer(sourceRegistrar.cookie, {
    studentId: 'TC1003', destinationSchoolId: destSchoolId,
    reasonCode: 'parent-request', reason: 'Parent or guardian request', clientRequestId: 'decline-request'
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const id = created.data.transfer._id;
  await release(sourceDirector.cookie, id);

  const noReason = await request('POST', `/api/transfer/${id}/accept`, {
    cookie: destRegistrar.cookie, body: { decision: 'declined' }
  });
  assert.equal(noReason.status, 400);
  assert.equal(noReason.data.code, 'reason_required');

  const declined = await request('POST', `/api/transfer/${id}/accept`, {
    cookie: destRegistrar.cookie, body: { decision: 'declined', notes: 'No capacity in Grade 9.' }
  });
  assert.equal(declined.status, 200, JSON.stringify(declined.data));
  assert.equal(declined.data.transfer.status, 'declined');

  const student = await Student.findOne({ schoolId: ctx.seeded.schoolId, studentId: 'TC1003' });
  assert.ok(student, 'a declined transfer keeps the student at the source');
  assert.equal(student.status, 'active');
});

test('cancellation is recorded, audited and allows a fresh request', async () => {
  const created = await createTransfer(sourceRegistrar.cookie, {
    studentId: 'TC1004', destinationSchoolId: destSchoolId,
    reasonCode: 'administrative', reason: 'Administrative decision', clientRequestId: 'cancel-request'
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const id = created.data.transfer._id;

  const byRegistrar = await request('POST', `/api/transfer/${id}/cancel`, {
    cookie: sourceRegistrar.cookie, body: { reason: 'The family changed plans.' }
  });
  assert.equal(byRegistrar.status, 200, JSON.stringify(byRegistrar.data));
  assert.equal(byRegistrar.data.transfer.status, 'cancelled');
  assert.equal(byRegistrar.data.transfer.cancelReason, 'The family changed plans.');

  const detail = await request('GET', `/api/transfer/${id}`, { cookie: sourceRegistrar.cookie });
  assert.ok(detail.data.timeline.some((e) => e.type === 'cancelled'));
  assert.equal(detail.data.permissions.canCancel, false);

  const { AuditLog } = require('../src/models');
  const audit = await AuditLog.findOne({ action: 'student_transfer_cancelled', 'details.transferId': String(id) }).lean();
  assert.ok(audit, 'cancellation is written to the audit log');

  const fresh = await createTransfer(sourceRegistrar.cookie, {
    studentId: 'TC1004', destinationSchoolId: secondDestId,
    reasonCode: 'change-of-residence', reason: 'Change of residence', clientRequestId: 'after-cancel'
  });
  assert.equal(fresh.status, 201, JSON.stringify(fresh.data));
  assert.equal(fresh.data.transfer.status, 'pending');

  // Once released, only the director may cancel.
  const released = await release(sourceDirector.cookie, fresh.data.transfer._id);
  assert.equal(released.status, 200);
  const registrarCancel = await request('POST', `/api/transfer/${fresh.data.transfer._id}/cancel`, {
    cookie: sourceRegistrar.cookie, body: { reason: 'Try to cancel after release.' }
  });
  assert.equal(registrarCancel.status, 403);
  const directorCancel = await request('POST', `/api/transfer/${fresh.data.transfer._id}/cancel`, {
    cookie: sourceDirector.cookie, body: { reason: 'Director withdrew the request.' }
  });
  assert.equal(directorCancel.status, 200, JSON.stringify(directorCancel.data));
  assert.equal(directorCancel.data.transfer.status, 'cancelled');
});

test('invalid requests and transitions are refused', async () => {
  const past = new Date(Date.now() - 5 * 86400000).toISOString().slice(0, 10);
  const pastDate = await createTransfer(sourceRegistrar.cookie, {
    studentId: 'TC1005', destinationSchoolId: destSchoolId,
    reasonCode: 'family-relocation', reason: 'Family relocation', effectiveDate: past
  });
  assert.equal(pastDate.status, 400);
  assert.equal(pastDate.data.code, 'effective_date_past');

  const same = await createTransfer(sourceRegistrar.cookie, {
    studentId: 'TC1005', destinationSchoolId: ctx.seeded.schoolId,
    reasonCode: 'family-relocation', reason: 'Family relocation'
  });
  assert.equal(same.status, 400);
  assert.equal(same.data.code, 'same_school');

  const badDest = await createTransfer(sourceRegistrar.cookie, {
    studentId: 'TC1005', destinationSchoolId: 'not-an-id',
    reasonCode: 'family-relocation', reason: 'Family relocation'
  });
  assert.equal(badDest.status, 400);
  assert.equal(badDest.data.code, 'invalid_destination');

  const noStudent = await createTransfer(sourceRegistrar.cookie, {
    studentId: 'TC9999', destinationSchoolId: destSchoolId,
    reasonCode: 'family-relocation', reason: 'Family relocation'
  });
  assert.equal(noStudent.status, 400);
  assert.equal(noStudent.data.code, 'student_not_found');

  const suspended = await createTransfer(sourceRegistrar.cookie, {
    studentId: 'TC1005', destinationSchoolId: suspendedDestId,
    reasonCode: 'family-relocation', reason: 'Family relocation'
  });
  assert.equal(suspended.status, 400);
  assert.equal(suspended.data.code, 'destination_suspended');

  const archived = await createTransfer(sourceRegistrar.cookie, {
    studentId: 'TC1005', destinationSchoolId: archivedDestId,
    reasonCode: 'family-relocation', reason: 'Family relocation'
  });
  assert.equal(archived.status, 400);
  assert.equal(archived.data.code, 'destination_archived');

  const unauthenticated = await request('GET', '/api/transfer/all');
  assert.equal(unauthenticated.status, 401);
});

test('a director submission releases immediately but is not complete', async () => {
  const { Student } = require('../src/models');
  const created = await createTransfer(sourceDirector.cookie, {
    studentId: 'TC1005', destinationSchoolId: destSchoolId,
    reasonCode: 'administrative', reason: 'Administrative decision',
    notes: 'Director-approved move.', clientRequestId: 'director-submit'
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.equal(created.data.transfer.status, 'released');
  assert.equal(created.data.transfer.entryPath, 'director');
  assert.ok(created.data.transfer.decidedAt);

  const student = await Student.findOne({ schoolId: ctx.seeded.schoolId, studentId: 'TC1005' });
  assert.ok(student, 'even a director submission does not move the student');

  const receiver = await request('GET', '/api/transfer/overview', { cookie: destRegistrar.cookie });
  assert.ok(receiver.data.awaitingReceiving >= 1);
  assert.ok(receiver.data.actionRequired >= 1);
});

test('reports and CSV exports are school scoped and only use stored data', async () => {
  const report = await request('GET', '/api/transfer/report', { cookie: sourceDirector.cookie });
  assert.equal(report.status, 200, JSON.stringify(report.data));
  assert.ok(report.data.total >= 4);
  assert.ok(report.data.accepted >= 2);
  assert.ok(report.data.byStatus.length >= 1);
  assert.ok(report.data.byReason.length >= 1);
  assert.ok(report.data.byDestination.length >= 1);
  assert.ok(Number.isFinite(report.data.averageProcessingDays));
  assert.ok(report.data.averageSampleSize >= 1);

  const outsider = await request('GET', '/api/transfer/report', { cookie: otherRegistrar.cookie });
  assert.equal(outsider.data.total, 0);
  assert.equal(outsider.data.averageProcessingDays, null);

  const csvRes = await fetch(`${baseUrl()}/api/transfer/export.csv`, {
    headers: { Cookie: sourceDirector.cookie }
  });
  assert.equal(csvRes.status, 200);
  assert.match(csvRes.headers.get('content-type') || '', /text\/csv/);
  const csv = await csvRes.text();
  assert.ok(csv.includes('Reference'));
  assert.ok(csv.includes('TRF-'));
  assert.ok(csv.includes('Northgate Secondary'));
  assert.ok(csv.includes('Completed'));
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  assert.ok(csv.includes(`"${tomorrow}"`), 'effective dates are exported as the calendar date entered');

  const outsiderCsv = await fetch(`${baseUrl()}/api/transfer/export.csv`, {
    headers: { Cookie: otherRegistrar.cookie }
  });
  const outsiderText = await outsiderCsv.text();
  assert.ok(!outsiderText.includes('Northgate Secondary'));

  // The shared Export Center also offers the dataset to directors.
  const catalog = await request('GET', '/api/admin/export/catalog', { cookie: sourceDirector.cookie });
  if (catalog.status === 200) {
    const keys = (catalog.data.datasets || catalog.data.catalog || []).map((d) => d.key);
    assert.ok(keys.includes('transfers'));
  }
});

test('documents are private, scoped and cannot be deleted after completion', async () => {
  const created = await createTransfer(sourceRegistrar.cookie, {
    studentId: 'TC1006', destinationSchoolId: destSchoolId,
    reasonCode: 'other', reason: 'Other', reasonDetail: 'Ward relocation ordered by the local office.',
    clientRequestId: 'document-request'
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const id = created.data.transfer._id;

  const form = new FormData();
  form.append('category', 'transfer-letter');
  form.append('file', new Blob(['transfer letter contents'], { type: 'text/plain' }), 'letter.pdf');
  const uploadRes = await fetch(`${baseUrl()}/api/transfer/${id}/documents`, {
    method: 'POST', headers: { Cookie: sourceRegistrar.cookie }, body: form
  });
  const upload = await uploadRes.json();
  assert.equal(uploadRes.status, 201, JSON.stringify(upload));
  assert.ok(upload.document._id);
  assert.equal(upload.document.filePath, undefined);
  assert.match(upload.document.downloadUrl, /download$/);
  assert.equal(upload.document.canDelete, true);

  const detail = await request('GET', `/api/transfer/${id}`, { cookie: destRegistrar.cookie });
  assert.equal(detail.data.transfer.documents.length, 1);
  assert.equal(detail.data.transfer.documents[0].filePath, undefined);
  assert.equal(detail.data.transfer.documents[0].canDelete, false, 'the receiver cannot remove the origin\'s document');

  const sourceDetail = await request('GET', `/api/transfer/${id}`, { cookie: sourceRegistrar.cookie });
  assert.equal(sourceDetail.data.transfer.documents[0].canDelete, true, 'the uploader can remove their own document');

  const download = await fetch(`${baseUrl()}/api/transfer/${id}/documents/${upload.document._id}/download`, {
    headers: { Cookie: destRegistrar.cookie }
  });
  assert.equal(download.status, 200);
  assert.equal(await download.text(), 'transfer letter contents');

  // The raw uploads path is never a bypass, even for an authenticated member of
  // a participating school.
  const { TransferRequest } = require('../src/models');
  const stored = await TransferRequest.findById(id).lean();
  const duplicate = await createTransfer(sourceRegistrar.cookie, {
    studentId: 'TC1006', destinationSchoolId: destSchoolId,
    reasonCode: 'other', reason: 'Other', reasonDetail: 'Ward relocation ordered by the local office.',
    clientRequestId: 'document-request'
  });
  assert.equal(duplicate.status, 200, JSON.stringify(duplicate.data));
  assert.equal(duplicate.data.duplicate, true);
  assert.equal(duplicate.data.transfer.documents[0].filePath, undefined, 'duplicate responses never expose disk paths');
  const raw = await fetch(`${baseUrl()}${stored.documents[0].filePath}`, {
    headers: { Cookie: sourceRegistrar.cookie }
  });
  assert.equal(raw.status, 404, 'raw transfer uploads are not served statically');

  const outsider = await fetch(`${baseUrl()}/api/transfer/${id}/documents/${upload.document._id}/download`, {
    headers: { Cookie: otherRegistrar.cookie }
  });
  assert.equal(outsider.status, 404);

  const removed = await request('DELETE', `/api/transfer/${id}/documents/${upload.document._id}`, {
    cookie: sourceRegistrar.cookie
  });
  assert.equal(removed.status, 200, JSON.stringify(removed.data));

  const form2 = new FormData();
  form2.append('category', 'supporting');
  form2.append('file', new Blob(['second letter'], { type: 'text/plain' }), 'second.pdf');
  const upload2Res = await fetch(`${baseUrl()}/api/transfer/${id}/documents`, {
    method: 'POST', headers: { Cookie: sourceRegistrar.cookie }, body: form2
  });
  const upload2 = await upload2Res.json();
  assert.equal(upload2Res.status, 201, JSON.stringify(upload2));

  const released = await release(sourceDirector.cookie, id);
  assert.equal(released.status, 200);
  const accepted = await request('POST', `/api/transfer/${id}/accept`, {
    cookie: destRegistrar.cookie, body: { decision: 'accepted' }
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.data));

  const retained = await request('DELETE', `/api/transfer/${id}/documents/${upload2.document._id}`, {
    cookie: sourceRegistrar.cookie
  });
  assert.equal(retained.status, 409, 'decided transfers retain their documents');
  const afterAccept = await request('POST', `/api/transfer/${id}/documents`, { cookie: sourceRegistrar.cookie });
  assert.equal(afterAccept.status, 409);
});

test('live processing locks block conflicting decisions and stale locks are recoverable', async () => {
  const { TransferRequest, Student } = require('../src/models');
  await Student.create({
    schoolId: ctx.seeded.schoolId, studentId: 'TC1009', firstName: 'Lock',
    lastName: 'Recovery', grade: 10, section: 'C'
  });
  const created = await createTransfer(sourceRegistrar.cookie, {
    studentId: 'TC1009', destinationSchoolId: destSchoolId,
    reasonCode: 'parent-request', reason: 'Parent or guardian request',
    clientRequestId: 'lock-safety-request'
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const id = created.data.transfer._id;
  const released = await release(sourceDirector.cookie, id);
  assert.equal(released.status, 200, JSON.stringify(released.data));

  // Simulate a live acceptance: the claim timestamp and lock are both current.
  await TransferRequest.updateOne({ _id: id }, {
    $set: {
      processing: true, processingStartedAt: new Date(), acceptedAt: new Date(),
      acceptedBy: 'another-registrar', acceptedByName: 'Another Registrar'
    }
  });

  const live = await request('GET', `/api/transfer/${id}`, { cookie: destRegistrar.cookie });
  assert.equal(live.data.permissions.canAccept, false);
  assert.equal(live.data.permissions.canDecline, false);
  assert.equal(live.data.permissions.canRequestInfo, false);
  assert.equal(live.data.permissions.canUploadDocuments, false);

  const cancel = await request('POST', `/api/transfer/${id}/cancel`, {
    cookie: sourceDirector.cookie, body: { reason: 'Trying to cancel mid-move' }
  });
  assert.equal(cancel.status, 409);
  assert.equal(cancel.data.code, 'processing');

  const decline = await request('POST', `/api/transfer/${id}/accept`, {
    cookie: destRegistrar.cookie, body: { decision: 'declined', notes: 'Trying to decline mid-move' }
  });
  assert.equal(decline.status, 409, 'declining cannot race an in-flight acceptance');

  // A process that dies leaves the lock behind. After the stale window the
  // receiver can safely recover; decline/cancel stay closed because an
  // acceptance was already attempted.
  await TransferRequest.updateOne({ _id: id }, {
    $set: { processingStartedAt: new Date(Date.now() - 20 * 60 * 1000) }
  });
  const stale = await request('GET', `/api/transfer/${id}`, { cookie: destRegistrar.cookie });
  assert.equal(stale.data.permissions.canAccept, true, 'a stale lock is reclaimable');
  assert.equal(stale.data.permissions.canDecline, false);
  assert.equal(stale.data.permissions.canCancel, false);

  const recovered = await request('POST', `/api/transfer/${id}/accept`, {
    cookie: destRegistrar.cookie, body: { decision: 'accepted', notes: 'Recovered after an interrupted attempt' }
  });
  assert.equal(recovered.status, 200, JSON.stringify(recovered.data));
  assert.equal(recovered.data.transfer.status, 'approved');
  assert.ok(recovered.data.transfer.completedAt);
  const moved = await Student.findOne({ schoolId: destSchoolId, studentId: 'TC1009' }).lean();
  assert.ok(moved, 'the student moved once the stale lock was recovered');

  const oldest = await request('GET', '/api/transfer/all?sort=oldest&dir=desc&direction=outgoing&limit=50', {
    cookie: sourceRegistrar.cookie
  });
  assert.equal(oldest.status, 200, JSON.stringify(oldest.data));
  const times = oldest.data.transfers.map((t) => new Date(t.createdAt).getTime());
  assert.deepEqual(times, [...times].sort((a, b) => a - b), 'oldest always sorts ascending regardless of dir');
});

test('a retry after an id clash re-keys only the moving student records', async () => {
  const { Attendance, Student, TransferRequest } = require('../src/models');
  await Student.create({
    schoolId: ctx.seeded.schoolId, studentId: 'TC1010', firstName: 'Moving',
    lastName: 'Student', grade: 8, section: 'A'
  });
  // A different student at the destination already owns the same string id.
  await Student.create({
    schoolId: destSchoolId, studentId: 'TC1010', firstName: 'Existing',
    lastName: 'Destination', grade: 8, section: 'B'
  });
  await Attendance.create({
    schoolId: ctx.seeded.schoolId, studentId: 'TC1010', date: '2026-05-01', status: 'present'
  });
  await Attendance.create({
    schoolId: destSchoolId, studentId: 'TC1010', date: '2026-04-30', status: 'present'
  });
  const created = await createTransfer(sourceRegistrar.cookie, {
    studentId: 'TC1010', destinationSchoolId: destSchoolId,
    reasonCode: 'parent-request', reason: 'Parent or guardian request',
    clientRequestId: 'id-clash-request'
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const id = created.data.transfer._id;
  await release(sourceDirector.cookie, id);

  // The destination's unrelated student with the same id must never be shown
  // as the incoming child before an acceptance attempt.
  const preAccept = await request('GET', `/api/transfer/${id}`, { cookie: destRegistrar.cookie });
  assert.equal(preAccept.status, 200, JSON.stringify(preAccept.data));
  assert.equal(preAccept.data.student, null);

  // Reproduce a failed attempt that had already persisted the planned id.
  await TransferRequest.updateOne({ _id: id }, {
    $set: {
      status: 'failed', processing: false, acceptedAt: new Date(),
      movedStudentId: 'TC1010R', processingError: 'simulated id-clash failure'
    }
  });

  const retried = await request('POST', `/api/transfer/${id}/retry`, { cookie: destRegistrar.cookie });
  assert.equal(retried.status, 200, JSON.stringify(retried.data));
  assert.equal(retried.data.transfer.status, 'approved');
  assert.equal(retried.data.transfer.movedStudentId, 'TC1010R');

  const moved = await Student.findOne({ schoolId: destSchoolId, studentId: 'TC1010R' }).lean();
  assert.ok(moved, 'the moving student received the planned id');
  const destinationStudent = await Student.findOne({ schoolId: destSchoolId, studentId: 'TC1010' }).lean();
  assert.equal(destinationStudent.firstName, 'Existing', 'the destination student keeps their id');
  const movedAttendance = await Attendance.findOne({ schoolId: destSchoolId, studentId: 'TC1010R' }).lean();
  assert.ok(movedAttendance, 'the moving student records were re-keyed and moved');
  const destinationAttendance = await Attendance.findOne({
    schoolId: destSchoolId, studentId: 'TC1010', date: '2026-04-30'
  }).lean();
  assert.ok(destinationAttendance, 'the destination student attendance was not rewritten');
  const sourceAttendance = await Attendance.findOne({ schoolId: ctx.seeded.schoolId, studentId: 'TC1010' }).lean();
  assert.equal(sourceAttendance, null);
});

test('bulk transfers validate shared terms, skip ineligible students and stay idempotent', async () => {
  const { Student, TransferRequest } = require('../src/models');
  const fresh = [
    ['TC2001', 'Zewditu', 'Alemu', 9, 'A'],
    ['TC2002', 'Nahom', 'Kassa', 10, 'B'],
    ['TC2003', 'Saron', 'Tadesse', 11, 'A'],
    ['TC2004', 'Henok', 'Desta', 12, 'C']
  ];
  for (const [studentId, firstName, lastName, grade, section] of fresh) {
    await Student.create({
      schoolId: ctx.seeded.schoolId, studentId, firstName, lastName, grade, section
    });
  }
  await Student.create({
    schoolId: ctx.seeded.schoolId, studentId: 'TC2005', firstName: 'Blocked',
    lastName: 'Learner', grade: 9, section: 'B', isSuspended: true
  });

  // Full names match across tokens regardless of word order.
  const fullName = await request('GET', '/api/transfer/students?search=Zewditu%20Alemu', {
    cookie: sourceRegistrar.cookie
  });
  assert.equal(fullName.status, 200, JSON.stringify(fullName.data));
  assert.equal(fullName.data.students.length, 1);
  assert.equal(fullName.data.students[0].studentId, 'TC2001');
  const reversed = await request('GET', '/api/transfer/students?search=Alemu%20Zewditu', {
    cookie: sourceRegistrar.cookie
  });
  assert.equal(reversed.data.students.length, 1);

  const missing = await request('POST', '/api/transfer/bulk', {
    cookie: sourceRegistrar.cookie, body: { destinationSchoolId: secondDestId }
  });
  assert.equal(missing.status, 400);
  assert.equal(missing.data.code, 'missing_fields');

  const tooMany = await request('POST', '/api/transfer/bulk', {
    cookie: sourceRegistrar.cookie,
    body: {
      studentIds: Array.from({ length: 51 }, (_, index) => `TC9${String(index).padStart(3, '0')}`),
      destinationSchoolId: secondDestId, reasonCode: 'parent-request'
    }
  });
  assert.equal(tooMany.status, 400);
  assert.equal(tooMany.data.code, 'too_many_students');

  const sameSchool = await request('POST', '/api/transfer/bulk', {
    cookie: sourceRegistrar.cookie,
    body: {
      studentIds: ['TC2001'], destinationSchoolId: ctx.seeded.schoolId, reasonCode: 'parent-request'
    }
  });
  assert.equal(sameSchool.status, 400);
  assert.equal(sameSchool.data.code, 'same_school');

  const past = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);
  const pastDate = await request('POST', '/api/transfer/bulk', {
    cookie: sourceRegistrar.cookie,
    body: {
      studentIds: ['TC2001'], destinationSchoolId: secondDestId,
      reasonCode: 'parent-request', effectiveDate: past
    }
  });
  assert.equal(pastDate.status, 400);
  assert.equal(pastDate.data.code, 'effective_date_past');

  const badReason = await request('POST', '/api/transfer/bulk', {
    cookie: sourceRegistrar.cookie,
    body: { studentIds: ['TC2001'], destinationSchoolId: secondDestId, reasonCode: 'made-up' }
  });
  assert.equal(badReason.status, 400);
  assert.equal(badReason.data.code, 'invalid_reason');

  const teacher = await login('teacher', { schoolId: ctx.seeded.schoolId });
  const teacherDenied = await request('POST', '/api/transfer/bulk', {
    cookie: teacher.cookie, body: { studentIds: ['TC2001'], destinationSchoolId: secondDestId }
  });
  assert.equal(teacherDenied.status, 403);

  const body = {
    studentIds: ['TC2001', 'TC2002', 'TC2005', 'TC-MISSING', 'TC2001'],
    destinationSchoolId: secondDestId,
    reasonCode: 'parent-request',
    reason: 'Parent or guardian request',
    effectiveDate: new Date(Date.now() + 4 * 86400000).toISOString().slice(0, 10),
    notes: 'Siblings moving together.',
    clientRequestId: 'bulk-family-001'
  };
  const created = await request('POST', '/api/transfer/bulk', {
    cookie: sourceRegistrar.cookie, body
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.equal(created.data.totalRequested, 4);
  assert.equal(created.data.createdCount, 2);
  assert.equal(created.data.duplicateCount, 0);
  assert.equal(created.data.skippedCount, 2);
  assert.deepEqual(created.data.created.map((t) => t.studentId).sort(), ['TC2001', 'TC2002']);
  assert.equal(created.data.created.every((t) => t.status === 'pending'), true);
  assert.equal(created.data.created.every((t) => t.requestedByRole === 'registrar'), true);
  const skippedCodes = Object.fromEntries(created.data.skipped.map((item) => [item.studentId, item.code]));
  assert.equal(skippedCodes.TC2005, 'suspended');
  assert.equal(skippedCodes['TC-MISSING'], 'student_not_found');
  assert.equal(skippedCodes.TC2005, 'suspended');
  const blockedSkip = created.data.skipped.find((item) => item.studentId === 'TC2005');
  assert.match(blockedSkip.reason, /suspended/i);
  assert.equal(blockedSkip.name, 'Blocked Learner');

  const before = await TransferRequest.countDocuments({ clientRequestId: /^bulk-family-001:/ });
  assert.equal(before, 2);

  const retried = await request('POST', '/api/transfer/bulk', {
    cookie: sourceRegistrar.cookie, body
  });
  assert.equal(retried.status, 200, JSON.stringify(retried.data));
  assert.equal(retried.data.createdCount, 0);
  assert.equal(retried.data.duplicateCount, 2);
  assert.equal(retried.data.skippedCount, 2);
  assert.deepEqual(
    retried.data.duplicates.map((t) => t._id).sort(),
    created.data.created.map((t) => t._id).sort()
  );
  assert.equal(await TransferRequest.countDocuments({ clientRequestId: /^bulk-family-001:/ }), before);

  const conflict = await request('POST', '/api/transfer/bulk', {
    cookie: otherRegistrar.cookie, body
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.data.code, 'idempotency_conflict');

  const otherSchoolStudent = await request('POST', '/api/transfer/bulk', {
    cookie: otherRegistrar.cookie,
    body: {
      studentIds: ['TC2001'], destinationSchoolId: secondDestId,
      reasonCode: 'parent-request', clientRequestId: 'other-school-batch'
    }
  });
  assert.equal(otherSchoolStudent.status, 200);
  assert.equal(otherSchoolStudent.data.createdCount, 0);
  assert.equal(otherSchoolStudent.data.skipped[0].code, 'student_not_found');
  assert.equal(otherSchoolStudent.data.skipped[0].name, '');

  // A director submission releases each created transfer immediately.
  const directorBatch = await request('POST', '/api/transfer/bulk', {
    cookie: sourceDirector.cookie,
    body: {
      studentIds: ['TC2003', 'TC2004'], destinationSchoolId: destSchoolId,
      reasonCode: 'family-relocation', reason: 'Family relocation',
      clientRequestId: 'bulk-director-001'
    }
  });
  assert.equal(directorBatch.status, 201, JSON.stringify(directorBatch.data));
  assert.equal(directorBatch.data.createdCount, 2);
  assert.equal(directorBatch.data.created.every((t) => t.status === 'released'), true);
  assert.equal(directorBatch.data.created.every((t) => t.requestedByRole === 'director'), true);
  assert.equal(directorBatch.data.created.every((t) => t.events.some((event) => event.type === 'released')), true);

  const alreadyActive = await request('POST', '/api/transfer/bulk', {
    cookie: sourceDirector.cookie,
    body: {
      studentIds: ['TC2003'], destinationSchoolId: secondDestId,
      reasonCode: 'parent-request', clientRequestId: 'bulk-director-002'
    }
  });
  assert.equal(alreadyActive.status, 200);
  assert.equal(alreadyActive.data.skippedCount, 1);
  assert.equal(alreadyActive.data.skipped[0].code, 'existing_transfer');
});

test('transfer notifications and audit rows are recorded without leaking school data', async () => {
  const { Notification, AuditLog } = require('../src/models');
  const notifications = await Notification.find({ title: /transfer/i }).lean();
  assert.ok(notifications.length > 0, 'transfer notifications were written');

  for (const action of ['student_transfer_requested', 'student_transfer_released', 'student_transfer', 'student_transfer_declined', 'student_transfer_cancelled']) {
    const row = await AuditLog.findOne({ action }).lean();
    assert.ok(row, `${action} audit row exists`);
  }

  // The third school never received a notification about a transfer it is not
  // part of.
  const foreign = await Notification.find({ schoolId: otherSchoolId }).lean();
  assert.equal(foreign.length, 0);
});
