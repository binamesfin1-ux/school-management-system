const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { startServer, closeServer, request, login } = require('./helpers');
const { Admin, Assignment, AssignmentSubmission, TimetableEntry, Attendance, Student } = require('../src/models');
const {
  PERMISSIONS, ROLE_PERMISSIONS, can, sessionCan, permissionsFor, resolveRole, STAFF_ROLES
} = require('../src/auth/permissions');

// These tests cover the permission matrix and the role-scoping it replaced.
//
// The endpoints asserted here used to sit behind a bare `requireAdmin`, so any
// staff account -- the registrar included -- could rewrite another department's
// timetable, delete a colleague's homework, or grade it. A test that only
// confirms "some staff can do this" would not have caught any of that, so each
// case below names the role that must be refused and why.

let ctx;
const schoolId = () => ctx.seeded.schoolId;

before(async () => {
  ctx = await startServer();
});

after(async () => {
  await closeServer();
});

// A second teacher, so "can a teacher touch a colleague's work" has two distinct
// people on each side of the assertion.
async function makeTeacher(username) {
  return Admin.create({
    schoolId: schoolId(), username, fullName: `Teacher ${username}`,
    passwordHash: await bcrypt.hash('teacher123', 10), role: 'homeroom_teacher'
  });
}

async function signIn(username, password) {
  return request('POST', '/api/auth/login', {
    body: { schoolId: schoolId(), username, password }
  });
}

// --------------------------------------------------------------- the matrix

test('every declared role has an explicit permission list', () => {
  for (const role of STAFF_ROLES) {
    assert.ok(Array.isArray(ROLE_PERMISSIONS[role]), `${role} must have a list`);
    assert.ok(ROLE_PERMISSIONS[role].length > 0, `${role} must not be empty`);
  }
});

test('permissions are deny-by-default for an unknown role', () => {
  // A role string that does not exist -- a typo in a new feature, or a token
  // minted before a role was renamed -- must grant nothing rather than falling
  // through to some permissive default.
  assert.equal(can('not_a_role', PERMISSIONS.STUDENTS_PROMOTE), false);
  assert.equal(can('', PERMISSIONS.STUDENTS_VIEW), false);
  assert.equal(can(undefined, PERMISSIONS.SETTINGS_EDIT), false);
});

test('the director may approve results but not rewrite the curriculum', () => {
  // Separation of duties, as designed before this file existed. If this fails,
  // someone granted the director a write capability it was deliberately denied.
  assert.equal(can('admin', PERMISSIONS.RESULTS_APPROVE), true);
  assert.equal(can('admin', PERMISSIONS.RESULTS_PUBLISH), true);
  assert.equal(can('admin', PERMISSIONS.ACADEMICS_STRUCTURE_EDIT), false,
    'the academic coordinator owns the class structure');
  assert.equal(can('admin', PERMISSIONS.CURRICULUM_EDIT), false,
    'the academic coordinator owns the curriculum');
});

test('the registrar owns enrolment and is not granted teaching powers', () => {
  assert.equal(can('registrar', PERMISSIONS.STUDENTS_CREATE), true);
  assert.equal(can('registrar', PERMISSIONS.STUDENTS_EDIT), true);
  // Lifecycle actions (promote/transfer/graduation) and status changes are the
  // director's, and are 403'd for the registrar on the live system -- keyed to
  // studentLifecycle.js and admin.js `ensureDirectorsOnly`.
  assert.equal(can('registrar', PERMISSIONS.STUDENTS_PROMOTE), false,
    'returned to the director, who owns grade progression');
  assert.equal(can('registrar', PERMISSIONS.STUDENTS_STATUS), false,
    'suspending a student is a director action');
  assert.equal(can('registrar', PERMISSIONS.TIMETABLE_EDIT), false,
    'the registrar does not build the timetable');
  assert.equal(can('registrar', PERMISSIONS.ASSIGNMENTS_MANAGE), false,
    'the registrar does not set homework');
  assert.equal(can('registrar', PERMISSIONS.RESULTS_ENTRY), false,
    'the registrar does not enter marks');
  assert.equal(can('registrar', PERMISSIONS.ATTENDANCE_VIEW), false,
    'the class register belongs to the homeroom teacher');
});

test('the director appoints and progresses students but does not enrol them', () => {
  // Registration (create) and correcting an enrolment record (edit) belong to
  // the registrar on the live system (admin.js `admissionsOnly`); the director
  // is read-only there. Everything a head of school actually does to a student
  // -- status, promotion, transfer, graduation -- stays a director action.
  assert.equal(can('admin', PERMISSIONS.STUDENTS_CREATE), false,
    'enrolling a student is the registrar\'s job');
  assert.equal(can('admin', PERMISSIONS.STUDENTS_EDIT), false,
    'amending an enrolment record is the registrar\'s job');
  assert.equal(can('admin', PERMISSIONS.STUDENTS_VIEW), true);
  assert.equal(can('admin', PERMISSIONS.STUDENTS_STATUS), true);
  assert.equal(can('admin', PERMISSIONS.STUDENTS_PROMOTE), true);
  assert.equal(can('admin', PERMISSIONS.STUDENTS_TRANSFER), true);
  assert.equal(can('admin', PERMISSIONS.STUDENTS_GRADUATE), true);
});

test('the director reads the timetable while the academic coordinator schedules it', () => {
  assert.equal(can('admin', PERMISSIONS.TIMETABLE_VIEW), true);
  assert.equal(can('admin', PERMISSIONS.TIMETABLE_EDIT), false,
    'class scheduling belongs to the academic coordinator');
  assert.equal(can('admin', PERMISSIONS.PERIODS_MANAGE), false,
    'the school day is configured by the academic coordinator');
  assert.equal(can('academics', PERMISSIONS.TIMETABLE_EDIT), true);
  assert.equal(can('academics', PERMISSIONS.PERIODS_MANAGE), true);
});

test('only the homeroom teacher records attendance', () => {
  assert.equal(can('homeroom_teacher', PERMISSIONS.ATTENDANCE_RECORD), true);
  for (const role of ['admin', 'academics', 'registrar', 'subject_teacher']) {
    assert.equal(can(role, PERMISSIONS.ATTENDANCE_RECORD), false,
      `${role} must not record attendance`);
  }
});

test('a subject teacher grades work but does not run the register', () => {
  assert.equal(can('subject_teacher', PERMISSIONS.ASSIGNMENTS_GRADE), true);
  assert.equal(can('subject_teacher', PERMISSIONS.RESULTS_ENTRY), true);
  assert.equal(can('subject_teacher', PERMISSIONS.ATTENDANCE_RECORD), false);
});

test('a live role in the database overrides the role baked into the token', () => {
  // The scenario: a teacher is demoted while holding a seven-day token. The
  // token still claims homeroom_teacher, so the session must authorise against
  // what the database says now.
  const session = { role: 'homeroom_teacher', liveRole: 'subject_teacher' };
  assert.equal(resolveRole(session), 'subject_teacher');
  assert.equal(sessionCan(session, PERMISSIONS.ATTENDANCE_RECORD), false);
  assert.equal(sessionCan(session, PERMISSIONS.ASSIGNMENTS_GRADE), true);
});

test('the cafeteria manager runs the meal station and nothing else', () => {
  assert.equal(can('cafeteria_manager', PERMISSIONS.MEALS_VIEW), true);
  assert.equal(can('cafeteria_manager', PERMISSIONS.MEALS_SERVE), true);
  assert.equal(can('cafeteria_manager', PERMISSIONS.MEALS_MENU), true);
  // Cards moved to the registrar, mark entry and students stay elsewhere.
  assert.equal(can('cafeteria_manager', PERMISSIONS.CARDS_VIEW), false,
    'ID cards belong to the registrar');
  assert.equal(can('cafeteria_manager', PERMISSIONS.RESULTS_ENTRY), false);
  assert.equal(can('cafeteria_manager', PERMISSIONS.STUDENTS_EDIT), false);
});

test('cards belong to the registrar alone among the staff workspaces', () => {
  assert.equal(can('registrar', PERMISSIONS.CARDS_VIEW), true);
  assert.equal(can('registrar', PERMISSIONS.CARDS_ISSUE), true);
  assert.equal(can('admin', PERMISSIONS.CARDS_VIEW), false,
    'the director no longer handles ID cards');
  assert.equal(can('homeroom_teacher', PERMISSIONS.CARDS_VIEW), false);
  assert.equal(can('subject_teacher', PERMISSIONS.CARDS_VIEW), false);
});

test('the director and teachers cannot run the meal station', () => {
  assert.equal(can('admin', PERMISSIONS.MEALS_SERVE), false,
    'meal duties moved to the cafeteria manager');
  // Cafeteria is a closed specialist workspace: the director has no read path
  // either. If a read-only oversight screen is ever added, change this test and
  // the DIRECTOR_PERMISSIONS comment together.
  assert.equal(can('admin', PERMISSIONS.MEALS_VIEW), false,
    'the director has no cafeteria oversight path by design');
  assert.equal(can('admin', PERMISSIONS.MEALS_MENU), false);
  assert.equal(can('homeroom_teacher', PERMISSIONS.MEALS_SERVE), false);
  assert.equal(can('subject_teacher', PERMISSIONS.MEALS_SERVE), false);
  assert.equal(can('academics', PERMISSIONS.MEALS_SERVE), false);
});

test('permissionsFor reports exactly what the role holds', () => {
  const granted = permissionsFor({ role: 'registrar' });
  assert.ok(granted.includes(PERMISSIONS.STUDENTS_CREATE));
  assert.ok(!granted.includes(PERMISSIONS.TIMETABLE_EDIT));
  assert.deepEqual(permissionsFor({ role: 'nonsense' }), []);
});

// ------------------------------------------------- timetable / homework / events

test('a registrar cannot rewrite the timetable', async () => {
  const registrar = await login('registrar', { schoolId: schoolId() });
  const created = await request('POST', '/api/features/timetable', {
    cookie: registrar.cookie,
    body: { gradeLevel: 11, section: 'A', day: 1, period: 1, subjectName: 'Maths' }
  });
  // This used to succeed. The registrar runs admissions; the timetable is the
  // academic coordinator's.
  assert.equal(created.status, 403);
  assert.match(created.data.error, /timetable\.edit/);
});

test('a subject teacher cannot rewrite the timetable either', async () => {
  await makeTeacher('subj_teacher');
  const res = await signIn('subj_teacher', 'teacher123');
  assert.equal(res.status, 200, JSON.stringify(res.data));
  const created = await request('POST', '/api/features/timetable', {
    cookie: res.cookie,
    body: { gradeLevel: 11, section: 'A', day: 2, period: 3, subjectName: 'English' }
  });
  assert.equal(created.status, 403);
});

test('the academic coordinator still builds the timetable', async () => {
  const academic = await login('academics', { schoolId: schoolId() });
  const created = await request('POST', '/api/features/timetable', {
    cookie: academic.cookie,
    body: { gradeLevel: 11, section: 'A', day: 3, period: 2, subjectName: 'Physics' }
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.entry.subjectName, 'Physics');

  const entry = created.data.entry;
  const removed = await request('DELETE', `/api/features/timetable/${entry._id}`, { cookie: academic.cookie });
  assert.equal(removed.status, 200, JSON.stringify(removed.data));
  // And the delete must actually delete it, not report success on a no-op.
  assert.equal(await TimetableEntry.findById(entry._id), null);
});

test('deleting a timetable slot that does not exist is a 404, not a silent ok', async () => {
  const academic = await login('academics', { schoolId: schoolId() });
  const res = await request('DELETE', '/api/features/timetable/64b7f0000000000000000000', {
    cookie: academic.cookie
  });
  assert.equal(res.status, 404);
});

test('a registrar cannot set or grade homework', async () => {
  const registrar = await login('registrar', { schoolId: schoolId() });
  const created = await request('POST', '/api/features/assignments', {
    cookie: registrar.cookie,
    body: { title: 'Registrar homework', gradeLevel: 11 }
  });
  assert.equal(created.status, 403);
  assert.match(created.data.error, /assignments\.manage/);

  // Nothing should have been written.
  assert.equal(await Assignment.countDocuments({ title: 'Registrar homework' }), 0);
});

test('a teacher cannot grade another teacher\'s assignment', async () => {
  await makeTeacher('author_t');
  const authorLogin = await signIn('author_t', 'teacher123');
  const created = await request('POST', '/api/features/assignments', {
    cookie: authorLogin.cookie,
    body: { title: 'Authored by author_t', gradeLevel: 11, maxScore: 50 }
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const assignmentId = created.data.assignment._id;

  const other = await makeTeacher('other_t');
  const otherLogin = await signIn('other_t', 'teacher123');
  assert.equal(otherLogin.status, 200);

  // The role holds assignments.grade, so this must be refused on ownership
  // rather than on capability -- the two are different questions.
  const listed = await request('GET', `/api/features/assignments/${assignmentId}/submissions`, {
    cookie: otherLogin.cookie
  });
  assert.equal(listed.status, 403);
  assert.match(listed.data.error, /you created/i);

  const deleted = await request('DELETE', `/api/features/assignments/${assignmentId}`, {
    cookie: otherLogin.cookie
  });
  assert.equal(deleted.status, 403);
  // The refusal must not have taken the assignment with it.
  assert.ok(await Assignment.findById(assignmentId));
  assert.ok(await Admin.findById(other._id));
});

test('a teacher can grade their own assignment, within the mark range', async () => {
  await makeTeacher('grader_t');
  const authorLogin = await signIn('grader_t', 'teacher123');
  const created = await request('POST', '/api/features/assignments', {
    cookie: authorLogin.cookie,
    body: { title: 'Own work', gradeLevel: 11, maxScore: 50 }
  });
  const assignmentId = created.data.assignment._id;

  const student = await Student.create({
    schoolId: schoolId(), studentId: 'PERM01', firstName: 'Pat', lastName: 'Roll',
    grade: 11, section: 'A'
  });
  const submission = await AssignmentSubmission.create({
    schoolId: schoolId(), assignmentId, studentId: student.studentId, status: 'submitted'
  });

  const ok = await request('POST', `/api/features/assignments/submissions/${submission._id}/grade`, {
    cookie: authorLogin.cookie, body: { score: 40, feedback: 'Good' }
  });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.submission.score, 40);
  assert.equal(ok.data.submission.status, 'graded');

  // Above the assignment maximum: rejected rather than stored, because an
  // out-of-range mark silently distorts every average computed from the column.
  const tooHigh = await request('POST', `/api/features/assignments/submissions/${submission._id}/grade`, {
    cookie: authorLogin.cookie, body: { score: 500 }
  });
  assert.equal(tooHigh.status, 400);
  assert.match(tooHigh.data.error, /maximum/i);
  // And the rejected value must not have been written.
  const stored = await AssignmentSubmission.findById(submission._id).lean();
  assert.equal(stored.score, 40);

  const negative = await request('POST', `/api/features/assignments/submissions/${submission._id}/grade`, {
    cookie: authorLogin.cookie, body: { score: -5 }
  });
  assert.equal(negative.status, 400);
});

test('grading a submission that does not exist is a 404', async () => {
  await makeTeacher('ghost_t');
  const authorLogin = await signIn('ghost_t', 'teacher123');
  const res = await request('POST', '/api/features/assignments/submissions/64b7f0000000000000000000/grade', {
    cookie: authorLogin.cookie, body: { score: 10 }
  });
  assert.equal(res.status, 404);
});

test('a registrar cannot publish school events', async () => {
  const registrar = await login('registrar', { schoolId: schoolId() });
  const res = await request('POST', '/api/features/events', {
    cookie: registrar.cookie,
    body: { title: 'Registrar event', date: '2030-01-01' }
  });
  assert.equal(res.status, 403);
  assert.match(res.data.error, /events\.manage/);
});

// ---------------------------------------------------------------- attendance

test('attendance rejects an unknown status instead of storing it', async () => {
  // An unrecognised status is excluded from every attendance percentage, so
  // accepting one would quietly inflate the school's attendance rate.
  const teacher = await makeTeacher('att_t');
  await require('../src/models').TeacherAssignment.create({
    schoolId: schoolId(), adminId: teacher._id, assignmentType: 'homeroom',
    gradeLevel: 11, section: 'A'
  });
  const teacherLogin = await signIn('att_t', 'teacher123');

  const student = await Student.create({
    schoolId: schoolId(), studentId: 'ATT01', firstName: 'Ann', lastName: 'Mark',
    grade: 11, section: 'A'
  });
  const bad = await request('POST', '/api/features/attendance/mark', {
    cookie: teacherLogin.cookie,
    body: { date: '2026-03-02', records: [{ studentId: student.studentId, status: 'sort-of-here' }] }
  });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /not a known attendance status/);
  assert.equal(await Attendance.countDocuments({ studentId: student.studentId }), 0);

  const good = await request('POST', '/api/features/attendance/mark', {
    cookie: teacherLogin.cookie,
    body: { date: '2026-03-02', records: [{ studentId: student.studentId, status: 'present' }] }
  });
  assert.equal(good.status, 200, JSON.stringify(good.data));
  assert.equal(good.data.saved, 1);
});

test('attendance rejects a malformed date', async () => {
  // Reuses the homeroom teacher and assignment from the test above: a second
  // account with the same username would trip the unique index and turn this
  // into a duplicate-key failure that says nothing about date validation.
  const teacherLogin = await signIn('att_t', 'teacher123');
  assert.equal(teacherLogin.status, 200, JSON.stringify(teacherLogin.data));
  const res = await request('POST', '/api/features/attendance/mark', {
    cookie: teacherLogin.cookie,
    body: { date: '02/03/2026', records: [{ studentId: 'ATT01', status: 'present' }] }
  });
  assert.equal(res.status, 400);
  assert.match(res.data.error, /YYYY-MM-DD/);
  // The malformed date must not have been persisted as a record.
  assert.equal(await Attendance.countDocuments({ studentId: 'ATT01', date: '02/03/2026' }), 0);
});

test('a teacher cannot mark attendance for a class they do not teach', async () => {
  const teacher = await makeTeacher('scoped_t');
  await require('../src/models').TeacherAssignment.create({
    schoolId: schoolId(), adminId: teacher._id, assignmentType: 'homeroom',
    gradeLevel: 11, section: 'A'
  });
  const teacherLogin = await signIn('scoped_t', 'teacher123');
  const other = await Student.create({
    schoolId: schoolId(), studentId: 'SCOPE9', firstName: 'Other', lastName: 'Class',
    grade: 12, section: 'B'
  });
  const res = await request('POST', '/api/features/attendance/mark', {
    cookie: teacherLogin.cookie,
    body: { date: '2026-03-03', records: [{ studentId: other.studentId, status: 'absent' }] }
  });
  assert.equal(res.status, 403);
  assert.match(res.data.error, /homeroom class/);
});

test('the director still reads the register but cannot write to it', async () => {
  const director = await login('director', { schoolId: schoolId() });
  const read = await request('GET', '/api/features/attendance/class?date=2026-03-04&grade=11&section=A', {
    cookie: director.cookie
  });
  assert.equal(read.status, 200, JSON.stringify(read.data));
  assert.equal(read.data.readOnly, true, 'the director sees the register read-only');
  assert.ok(read.data.students.every(s => s.canMark === false));

  const write = await request('POST', '/api/features/attendance/mark', {
    cookie: director.cookie,
    body: { date: '2026-03-04', records: [{ studentId: 'ATT01', status: 'absent' }] }
  });
  assert.equal(write.status, 403);
});

// ------------------------------------------------------------ live re-checking

test('a staff account switched off loses access without waiting for token expiry', async () => {
  // The whole point of re-reading the staff record: a seven-day token must not
  // outlive the account's right to use it.
  const created = await makeTeacher('leaver');
  const leaverLogin = await signIn('leaver', 'teacher123');
  assert.equal(leaverLogin.status, 200);
  assert.equal(leaverLogin.cookie ? true : false, true);

  const before = await request('GET', '/api/features/assignments/admin', { cookie: leaverLogin.cookie });
  assert.equal(before.status, 200, JSON.stringify(before.data));

  await Admin.updateOne({ _id: created._id }, { $set: { isActive: false, inactiveReason: 'left the school' } });

  const after = await request('GET', '/api/features/assignments/admin', { cookie: leaverLogin.cookie });
  assert.equal(after.status, 403, 'the same still-valid cookie must now be refused');

  // Restoring the flag restores access, so the toggle is reversible.
  await Admin.updateOne({ _id: created._id }, { $set: { isActive: true } });
  const restored = await request('GET', '/api/features/assignments/admin', { cookie: leaverLogin.cookie });
  assert.equal(restored.status, 200);
});

test('a deleted staff account is unauthenticated rather than merely forbidden', async () => {
  const created = await makeTeacher('departing');
  const loginRes = await signIn('departing', 'teacher123');
  assert.equal(loginRes.status, 200);
  await Admin.deleteOne({ _id: created._id });

  const res = await request('GET', '/api/features/assignments/admin', { cookie: loginRes.cookie });
  // There is no account left to authorise, so this is 401: re-authenticating
  // cannot help, but the session is definitively no longer a staff session.
  assert.equal(res.status, 401);
});

test('an existing staff account defaults to active without a backfill', async () => {
  // Documents written before isActive existed must read back as active, or every
  // existing member of staff would be locked out on upgrade.
  const seededDirector = await Admin.findOne({ schoolId: schoolId(), username: 'director' }).lean();
  assert.equal(seededDirector.isActive, true);
  assert.equal('isActive' in seededDirector, true);
});
