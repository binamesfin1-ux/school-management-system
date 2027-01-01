const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { __resetAllLimiters } = require('../src/middleware/rateLimit');
const {
  startServer, closeServer, request, login, baseUrl
} = require('./helpers');

let ctx;
let School, Registration, Student, Parent, ApplicationDocument;

async function postForm(route, form, cookie) {
  const headers = { Cookie: cookie };
  const res = await fetch(baseUrl() + route, { method: 'POST', headers, body: form });
  const setCookie = res.headers.get('set-cookie');
  const nextCookie = setCookie ? setCookie.split(';')[0] : cookie;
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data, cookie: nextCookie };
}

function pdfForm(step) {
  const form = new FormData();
  form.append('step', String(step || 2));
  const bytes = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');
  form.append('reportCard', new Blob([bytes], { type: 'application/pdf' }), 'previous-report.pdf');
  return form;
}

async function pendingRegistration(schoolId, suffix) {
  const bcrypt = require('bcryptjs');
  const applicantPassword = `applicant-${suffix}`;
  const parentPassword = `parent-${suffix}`;
  const reg = await Registration.create({
    schoolId,
    status: 'pending',
    step: 4,
    academicYear: ctx.seeded.currentYearName,
    applicantUsername: `Applicant${suffix}`,
    applicationNumber: `APP-REJECT-${suffix}`,
    passwordHash: await bcrypt.hash(applicantPassword, 10),
    studentInfo: { fullName: `Reject Student ${suffix}`, age: 15, email: `reject-${suffix}@example.com` },
    parentInfo: { fullName: `Reject Parent ${suffix}`, email: `reject-parent-${suffix}@example.com` },
    parentUsername: `Parent${suffix}`,
    parentPasswordHash: await bcrypt.hash(parentPassword, 10),
    grade: 9,
    section: 'A',
    submittedAt: new Date()
  });
  await Parent.create({
    schoolId,
    username: `Parent${suffix}`,
    fullName: `Reject Parent ${suffix}`,
    passwordHash: await bcrypt.hash(parentPassword, 10),
    email: `reject-parent-${suffix}@example.com`,
    registrationId: reg._id,
    studentIds: []
  });
  return { reg, applicantPassword, parentPassword };
}

before(async () => {
  process.env.SMTP_HOST = '';
  process.env.SMTP_USER = '';
  ctx = await startServer();
  __resetAllLimiters();
  ({ School, Registration, Student, Parent, ApplicationDocument } = require('../src/models'));
});

after(async () => { await closeServer(); });

test('registration requires a report card, creates an applicant account, and preserves it after approval', async () => {
  const schoolId = ctx.seeded.schoolId;

  const started = await request('POST', '/api/registrar/registration', {
    body: {
      schoolId,
      step: 1,
      studentInfo: { fullName: 'Meron Test', age: 15, email: 'meron@example.com', phone: '0911000000' },
      parentInfo: { fullName: 'Abebe Test', email: 'abebe@example.com', phone: '0912000000' }
    }
  });
  assert.equal(started.status, 200, JSON.stringify(started.data));
  const regId = started.data.registration._id;
  const applicantToken = started.data.applicantToken;
  assert.ok(regId && applicantToken);

  const grade = await request('POST', '/api/registrar/registration', {
    body: {
      schoolId, existingId: regId, applicantToken, step: 4,
      grade: 9, section: 'A'
    }
  });
  assert.equal(grade.status, 200, JSON.stringify(grade.data));

  const blocked = await request('POST', `/api/registrar/registration/${regId}/submit`, {
    body: { applicantToken }
  });
  assert.equal(blocked.status, 400);
  assert.equal(blocked.data.code, 'report_card_required');

  const form = pdfForm(2);
  form.append('schoolId', schoolId);
  form.append('existingId', regId);
  form.append('applicantToken', applicantToken);
  const uploadedOk = await postForm('/api/registrar/registration', form);
  assert.equal(uploadedOk.status, 200, JSON.stringify(uploadedOk.data));

  const withDoc = await Registration.findById(regId);
  assert.ok(withDoc.reportCardDocument, 'registration is linked to the document');
  const doc = await ApplicationDocument.findOne({ registrationId: withDoc._id });
  assert.ok(doc);
  assert.equal(doc.category, 'previous_report_card');
  assert.equal(doc.reviewStatus, 'pending');
  assert.ok(doc.storagePath.startsWith('applications/'));

  const submitted = await request('POST', `/api/registrar/registration/${regId}/submit`, {
    body: { applicantToken }
  });
  assert.equal(submitted.status, 200, JSON.stringify(submitted.data));
  assert.equal(submitted.data.registration.status, 'pending');
  assert.ok(submitted.data.credentials.username);
  assert.ok(submitted.data.credentials.password);
  assert.ok(submitted.data.credentials.applicationNumber);
  assert.ok(['not_attempted', 'unknown', 'sent', 'failed'].includes(submitted.data.email.status), submitted.data.email.status);
  assert.ok(submitted.data.parentCredentials.username, 'guardian credentials are issued at request time');
  assert.ok(submitted.data.parentCredentials.password);
  assert.ok(['not_attempted', 'unknown', 'sent', 'failed'].includes(submitted.data.parentEmail.status), submitted.data.parentEmail.status);

  const reg = await Registration.findById(regId);
  assert.ok(reg.applicantUsername);
  assert.ok(reg.parentUsername);
  assert.ok(reg.passwordHash && reg.passwordHash.startsWith('$2'));
  assert.ok(reg.parentPasswordHash && reg.parentPasswordHash.startsWith('$2'));
  assert.equal(reg.passwordHash.includes(submitted.data.credentials.password), false);
  assert.equal(reg.parentPasswordHash.includes(submitted.data.parentCredentials.password), false);

  const guardian = await Parent.findOne({ schoolId, registrationId: regId });
  assert.ok(guardian, 'guardian account exists before approval');
  assert.equal(guardian.username, submitted.data.parentCredentials.username);
  assert.deepEqual(guardian.studentIds, [], 'guardian is linked only after approval');

  // The guardian can sign in immediately, before the student is approved.
  const guardianLogin = await request('POST', '/api/auth/login', {
    body: {
      schoolId,
      username: submitted.data.parentCredentials.username,
      password: submitted.data.parentCredentials.password
    }
  });
  assert.equal(guardianLogin.status, 200, JSON.stringify(guardianLogin.data));
  assert.equal(guardianLogin.data.portal, 'parent');

  const familyBeforeApproval = await request('GET', '/api/family/children', { cookie: guardianLogin.cookie });
  assert.equal(familyBeforeApproval.status, 200, JSON.stringify(familyBeforeApproval.data));
  assert.equal(familyBeforeApproval.data.children.length, 0, 'family portal opens before the student is linked');
  assert.ok(familyBeforeApproval.data.pending, 'family sees that the application is pending review');
  assert.equal(familyBeforeApproval.data.pending.status, 'pending');
  assert.equal(familyBeforeApproval.data.pending.studentName, 'Meron Test');
  assert.equal(familyBeforeApproval.data.pending.applicationNumber, submitted.data.credentials.applicationNumber);

  // A retry must not hand out a second password.
  const retried = await request('POST', `/api/registrar/registration/${regId}/submit`, {
    body: { applicantToken }
  });
  assert.equal(retried.status, 200);
  assert.equal(retried.data.alreadySubmitted, true);
  assert.equal(retried.data.credentials, null);
  assert.equal(retried.data.parentCredentials, null);

  // The created account can sign in even though email delivery was not tested.
  const applicantLogin = await request('POST', '/api/auth/login', {
    body: {
      schoolId,
      username: submitted.data.credentials.username,
      password: submitted.data.credentials.password
    }
  });
  assert.equal(applicantLogin.status, 200, JSON.stringify(applicantLogin.data));
  assert.equal(applicantLogin.data.portal, 'applicant');
  const applicantCookie = applicantLogin.cookie;

  const application = await request('GET', '/api/applicant/application', { cookie: applicantCookie });
  assert.equal(application.status, 200);
  assert.equal(application.data.application.status, 'pending');
  assert.equal(application.data.application.canMessageRegistrar, false);
  assert.equal(application.data.application.student.fullName, 'Meron Test');
  assert.ok(application.data.application.reportCard.id);

  // The applicant cannot start a conversation before the registrar does.
  const prematureMessage = await request('POST', '/api/applicant/application/messages', {
    cookie: applicantCookie,
    body: { message: 'Hello registrar' }
  });
  assert.equal(prematureMessage.status, 403, JSON.stringify(prematureMessage.data));
  const stillEmpty = await request('GET', '/api/applicant/application', { cookie: applicantCookie });
  assert.equal(stillEmpty.data.application.messages.length, 0, 'refused first message was not saved');

  const download = await fetch(baseUrl() + '/api/applicant/application/report-card', {
    headers: { Cookie: applicantCookie }
  });
  assert.equal(download.status, 200);
  assert.match(download.headers.get('content-type'), /application\/pdf/);

  // Raw private storage is never served by the static handler.
  const raw = await fetch(baseUrl() + '/uploads/' + doc.storagePath, { headers: { Cookie: applicantCookie } });
  assert.equal(raw.status, 404);

  // Registrar can review and ask for more information.
  const registrarLogin = await login('registrar', { schoolId });
  assert.equal(registrarLogin.status, 200);
  const staffCookie = registrarLogin.cookie;

  const staffView = await request('GET', `/api/registrar/registrations/${regId}`, { cookie: staffCookie });
  assert.equal(staffView.status, 200);
  assert.equal(staffView.data.reportCard.originalFilename, 'previous-report.pdf');
  assert.equal(staffView.data.registration.passwordHash, undefined, 'staff read omits the password hash');
  assert.equal(staffView.data.registration.parentPasswordHash, undefined, 'staff read omits the guardian password hash');

  const staffList = await request('GET', '/api/registrar/registrations', { cookie: staffCookie });
  assert.equal(staffList.status, 200);
  const listed = staffList.data.registrations.find((entry) => String(entry._id) === String(regId));
  assert.ok(listed);
  assert.equal(listed.passwordHash, undefined, 'review queue omits the applicant password hash');
  assert.equal(listed.parentPasswordHash, undefined, 'review queue omits the guardian password hash');

  // Registrar can post a one-way update while the application stays pending.
  const update = await request('POST', `/api/registrar/registrations/${regId}/messages`, {
    cookie: staffCookie,
    body: { message: 'Your application is in the admissions queue.' }
  });
  assert.equal(update.status, 200, JSON.stringify(update.data));
  assert.equal(update.data.registration.status, 'pending');
  assert.equal(update.data.registration.admissionsMessages.length, 1);

  const portalWithUpdate = await request('GET', '/api/applicant/application', { cookie: applicantCookie });
  assert.equal(portalWithUpdate.status, 200);
  assert.equal(portalWithUpdate.data.application.status, 'pending');
  assert.equal(portalWithUpdate.data.application.canMessageRegistrar, true);
  assert.equal(portalWithUpdate.data.application.messages.length, 1);
  assert.equal(portalWithUpdate.data.application.messages[0].kind, 'message');
  assert.equal(portalWithUpdate.data.application.messages[0].senderRole, 'registrar');
  assert.equal(portalWithUpdate.data.application.messages[0].body, 'Your application is in the admissions queue.');
  assert.equal(portalWithUpdate.data.application.messages[0].senderName, 'Test Registrar');
  assert.equal(portalWithUpdate.data.application.message, '', 'a plain update does not open an information request');

  // An applicant still cannot use the registrar-only route to send messages.
  const applicantStaffMessage = await request('POST', `/api/registrar/registrations/${regId}/messages`, {
    cookie: applicantCookie,
    body: { message: 'Hello registrar' }
  });
  assert.equal(applicantStaffMessage.status, 403, JSON.stringify(applicantStaffMessage.data));

  // Once admissions has messaged first, the applicant can reply.
  const reply = await request('POST', '/api/applicant/application/messages', {
    cookie: applicantCookie,
    body: { message: 'Thank you, I will wait.' }
  });
  assert.equal(reply.status, 200, JSON.stringify(reply.data));
  assert.equal(reply.data.application.status, 'pending');
  assert.equal(reply.data.application.messages.length, 2);
  assert.equal(reply.data.application.messages[1].kind, 'message');
  assert.equal(reply.data.application.messages[1].senderRole, 'applicant');
  assert.equal(reply.data.application.messages[1].senderName, 'Meron Test');
  assert.equal(reply.data.application.messages[1].body, 'Thank you, I will wait.');

  const emptyReply = await request('POST', '/api/applicant/application/messages', {
    cookie: applicantCookie,
    body: { message: '   ' }
  });
  assert.equal(emptyReply.status, 400, JSON.stringify(emptyReply.data));

  const staffWithReply = await request('GET', `/api/registrar/registrations/${regId}`, { cookie: staffCookie });
  assert.equal(staffWithReply.status, 200, JSON.stringify(staffWithReply.data));
  assert.equal(staffWithReply.data.registration.admissionsMessages.length, 2);
  assert.equal(staffWithReply.data.registration.admissionsMessages[1].senderRole, 'applicant');
  assert.equal(staffWithReply.data.registration.admissionsMessages[1].body, 'Thank you, I will wait.');

  const publicResume = await request(
    'GET',
    `/api/registrar/registration/${regId}?applicantToken=${encodeURIComponent(applicantToken)}`
  );
  assert.equal(publicResume.status, 200);
  assert.equal(publicResume.data.registration.passwordHash, undefined, 'applicant resume omits the password hash');
  assert.equal(publicResume.data.registration.parentPasswordHash, undefined, 'applicant resume omits the guardian password hash');

  const reviewed = await request('PATCH', `/api/registrar/registrations/${regId}/report-card`, {
    cookie: staffCookie,
    body: { reviewStatus: 'verified', reviewNotes: 'Clear copy.' }
  });
  assert.equal(reviewed.status, 200, JSON.stringify(reviewed.data));
  assert.equal(reviewed.data.reportCard.reviewStatus, 'verified');

  const requested = await request('POST', `/api/registrar/registrations/${regId}/request-info`, {
    cookie: staffCookie,
    body: { message: 'Please confirm the guardian phone number.', items: ['Confirm guardian phone'] }
  });
  assert.equal(requested.status, 200, JSON.stringify(requested.data));
  assert.equal(requested.data.registration.status, 'additional_info_required');

  const portalAfterRequest = await request('GET', '/api/applicant/application', { cookie: applicantCookie });
  assert.equal(portalAfterRequest.data.application.status, 'additional_info_required');
  assert.equal(portalAfterRequest.data.application.message, 'Please confirm the guardian phone number.');
  assert.equal(portalAfterRequest.data.application.messages.length, 3);
  assert.equal(portalAfterRequest.data.application.messages[2].kind, 'request_info');
  assert.equal(portalAfterRequest.data.application.messages[2].senderRole, 'registrar');
  assert.equal(portalAfterRequest.data.application.messages[2].body, 'Please confirm the guardian phone number.');
  assert.deepEqual(portalAfterRequest.data.application.messages[2].items, ['Confirm guardian phone']);

  const resubmitted = await request('POST', '/api/applicant/application/resubmit', { cookie: applicantCookie });
  assert.equal(resubmitted.status, 200, JSON.stringify(resubmitted.data));
  assert.equal(resubmitted.data.application.status, 'pending');
  assert.equal(resubmitted.data.application.messages.length, 3, 'message history is kept after resubmission');

  const approved = await request('POST', `/api/registrar/registrations/${regId}/approve`, { cookie: staffCookie });
  assert.equal(approved.status, 200, JSON.stringify(approved.data));

  const student = await Student.findOne({ schoolId, registrationId: reg._id });
  assert.ok(student, 'student created on approval');
  assert.ok(student.previousReportCardDocument);
  assert.ok(student.previousReportCardPath.startsWith('/uploads/applications/'));

  const linkedGuardian = await Parent.findOne({ schoolId, registrationId: reg._id });
  assert.ok(linkedGuardian, 'existing guardian account is reused on approval');
  assert.equal(await Parent.countDocuments({ schoolId, registrationId: reg._id }), 1);
  assert.deepEqual(linkedGuardian.studentIds, [student.studentId]);

  const familyAfterApproval = await request('GET', '/api/family/children', { cookie: guardianLogin.cookie });
  assert.equal(familyAfterApproval.status, 200, JSON.stringify(familyAfterApproval.data));
  assert.equal(familyAfterApproval.data.children.length, 1);
  assert.equal(familyAfterApproval.data.children[0].student.studentId, student.studentId);
  assert.equal(familyAfterApproval.data.pending, null, 'pending notice clears after approval');

  const promotedLogin = await request('POST', '/api/auth/login', {
    body: {
      schoolId,
      username: submitted.data.credentials.username,
      password: submitted.data.credentials.password
    }
  });
  assert.equal(promotedLogin.status, 200, JSON.stringify(promotedLogin.data));
  assert.equal(promotedLogin.data.portal, 'student');
  assert.equal(promotedLogin.data.promotedFromApplicant, true);
  assert.equal(promotedLogin.data.student.student_id, student.studentId);

  const lateReject = await request('POST', `/api/registrar/registrations/${regId}/reject`, {
    cookie: staffCookie,
    body: { reason: 'Too late to reject an approved application.' }
  });
  assert.equal(lateReject.status, 409);

  const school = await School.findById(schoolId);
  assert.ok(school);
});

test('concurrent approvals create exactly one student and one guardian', async () => {
  const schoolId = ctx.seeded.schoolId;
  const bcrypt = require('bcryptjs');
  const { Registration, Parent } = require('../src/models');

  const reg = await Registration.create({
    schoolId,
    status: 'pending',
    step: 4,
    academicYear: ctx.seeded.currentYearName,
    applicantUsername: 'RaceApplicant',
    applicationNumber: 'APP-RACE-1',
    passwordHash: await bcrypt.hash('racepass1', 10),
    studentInfo: { fullName: 'Race Student', age: 14, email: '' },
    parentInfo: { fullName: 'Race Parent', email: '' },
    grade: 9,
    section: 'A',
    submittedAt: new Date()
  });
  const doc = await ApplicationDocument.create({
    schoolId,
    registrationId: reg._id,
    category: 'previous_report_card',
    originalFilename: 'race-report.pdf',
    storagePath: 'applications/race-report.pdf',
    fileType: 'application/pdf',
    fileSize: 128,
    reviewStatus: 'verified'
  });
  reg.reportCardDocument = doc._id;
  await reg.save();

  const staffCookie = (await login('registrar', { schoolId })).cookie;
  const approve = () => request('POST', `/api/registrar/registrations/${reg._id}/approve`, { cookie: staffCookie });
  const results = await Promise.all([approve(), approve()]);

  assert.ok(results.some((r) => r.status === 200), JSON.stringify(results.map((r) => r.data)));
  for (const result of results) {
    assert.ok([200, 409].includes(result.status), JSON.stringify(result.data));
    assert.notEqual(result.status, 500);
  }
  assert.equal(await Student.countDocuments({ schoolId, registrationId: reg._id }), 1);
  assert.equal(await Parent.countDocuments({ schoolId, registrationId: reg._id }), 1);

  const fresh = await Registration.findById(reg._id);
  assert.equal(fresh.status, 'approved');
  assert.equal(fresh.approvalClaimToken, '');
  assert.equal(fresh.approvalClaimedAt, null);
});

test('rejection waits for applicant acknowledgment before deleting both accounts', async () => {
  const schoolId = ctx.seeded.schoolId;
  const { reg, applicantPassword, parentPassword } = await pendingRegistration(schoolId, 'A');
  const staffCookie = (await login('registrar', { schoolId })).cookie;

  const missingReason = await request('POST', `/api/registrar/registrations/${reg._id}/reject`, {
    cookie: staffCookie,
    body: { reason: '   ' }
  });
  assert.equal(missingReason.status, 400);

  const reason = 'The previous report card could not be verified.';
  const rejected = await request('POST', `/api/registrar/registrations/${reg._id}/reject`, {
    cookie: staffCookie,
    body: { reason }
  });
  assert.equal(rejected.status, 200, JSON.stringify(rejected.data));
  assert.equal(rejected.data.registration.status, 'rejected');
  assert.equal(rejected.data.registration.rejectionReason, reason);

  const applicantLogin = await request('POST', '/api/auth/login', {
    body: { schoolId, username: reg.applicantUsername, password: applicantPassword }
  });
  assert.equal(applicantLogin.status, 200, JSON.stringify(applicantLogin.data));
  const parentLogin = await request('POST', '/api/auth/login', {
    body: { schoolId, username: reg.parentUsername, password: parentPassword }
  });
  assert.equal(parentLogin.status, 200, JSON.stringify(parentLogin.data));

  const application = await request('GET', '/api/applicant/application', { cookie: applicantLogin.cookie });
  assert.equal(application.status, 200);
  assert.equal(application.data.application.rejectionReason, reason);

  const closedMessage = await request('POST', '/api/applicant/application/messages', {
    cookie: applicantLogin.cookie,
    body: { message: 'Can we still talk?' }
  });
  assert.equal(closedMessage.status, 409, JSON.stringify(closedMessage.data));

  const family = await request('GET', '/api/family/children', { cookie: parentLogin.cookie });
  assert.equal(family.status, 200);
  assert.equal(family.data.rejection.reason, reason);

  const acknowledged = await request('POST', '/api/applicant/application/acknowledge-rejection', {
    cookie: applicantLogin.cookie
  });
  assert.equal(acknowledged.status, 200, JSON.stringify(acknowledged.data));

  assert.equal(await Parent.countDocuments({ schoolId, registrationId: reg._id }), 0, 'guardian account deleted');
  const fresh = await Registration.findById(reg._id);
  assert.equal(fresh.status, 'rejected');
  assert.ok(fresh.accountsDeletedAt);
  assert.equal(fresh.accountsDeletedBy, 'applicant');
  assert.equal(fresh.applicantUsername, '');
  assert.equal(fresh.passwordHash, '');
  assert.equal(fresh.parentUsername, '');
  assert.equal(fresh.parentPasswordHash, '');

  const applicantAfter = await request('POST', '/api/auth/login', {
    body: { schoolId, username: reg.applicantUsername, password: applicantPassword }
  });
  assert.notEqual(applicantAfter.status, 200, 'applicant can no longer sign in');
  const parentAfter = await request('POST', '/api/auth/login', {
    body: { schoolId, username: reg.parentUsername, password: parentPassword }
  });
  assert.notEqual(parentAfter.status, 200, 'guardian can no longer sign in');
  const portalAfter = await request('GET', '/api/applicant/application', { cookie: applicantLogin.cookie });
  assert.equal(portalAfter.status, 401);
  const familyAfter = await request('GET', '/api/family/children', { cookie: parentLogin.cookie });
  assert.equal(familyAfter.status, 401);
});

test('guardian can acknowledge a rejection and delete both accounts', async () => {
  const schoolId = ctx.seeded.schoolId;
  const { reg, applicantPassword, parentPassword } = await pendingRegistration(schoolId, 'B');
  const staffCookie = (await login('registrar', { schoolId })).cookie;

  const reason = 'The requested grade is full for this academic year.';
  const rejected = await request('POST', `/api/registrar/registrations/${reg._id}/reject`, {
    cookie: staffCookie,
    body: { reason }
  });
  assert.equal(rejected.status, 200, JSON.stringify(rejected.data));

  const parentLogin = await request('POST', '/api/auth/login', {
    body: { schoolId, username: reg.parentUsername, password: parentPassword }
  });
  assert.equal(parentLogin.status, 200, JSON.stringify(parentLogin.data));
  const family = await request('GET', '/api/family/children', { cookie: parentLogin.cookie });
  assert.equal(family.status, 200);
  assert.equal(family.data.rejection.reason, reason);

  const acknowledged = await request('POST', '/api/family/acknowledge-rejection', {
    cookie: parentLogin.cookie
  });
  assert.equal(acknowledged.status, 200, JSON.stringify(acknowledged.data));

  assert.equal(await Parent.countDocuments({ schoolId, registrationId: reg._id }), 0, 'guardian account deleted');
  const fresh = await Registration.findById(reg._id);
  assert.ok(fresh.accountsDeletedAt);
  assert.equal(fresh.accountsDeletedBy, 'parent');
  assert.equal(fresh.applicantUsername, '');
  assert.equal(fresh.parentUsername, '');

  const applicantAfter = await request('POST', '/api/auth/login', {
    body: { schoolId, username: reg.applicantUsername, password: applicantPassword }
  });
  assert.notEqual(applicantAfter.status, 200, 'applicant account was removed too');
  const parentAfter = await request('GET', '/api/family/children', { cookie: parentLogin.cookie });
  assert.equal(parentAfter.status, 401);
});

test('unknown usernames cannot be enumerated through recovery', async () => {
  const known = await request('POST', '/api/auth/recovery/start', {
    body: { schoolId: ctx.seeded.schoolId, username: 'STU1001' }
  });
  const unknown = await request('POST', '/api/auth/recovery/start', {
    body: { schoolId: ctx.seeded.schoolId, username: 'does-not-exist' }
  });
  assert.equal(known.status, 200);
  assert.equal(unknown.status, 200);
  assert.equal(known.data.available, false);
  assert.deepEqual(unknown.data, known.data);
});
