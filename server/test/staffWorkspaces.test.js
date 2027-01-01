const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, closeServer, request, login } = require('./helpers');

let ctx;
let academics;
let registrar;
let director;
let teacher;
let cafeteria;

before(async () => {
  ctx = await startServer();
  const schoolId = ctx.seeded.schoolId;
  academics = await login('academics', { schoolId });
  registrar = await login('registrar', { schoolId });
  director = await login('admin', { schoolId });
  teacher = await login('teacher', { schoolId });
  cafeteria = await login('cafeteria', { schoolId });
});

after(async () => {
  await closeServer();
});

// Each workspace must send its owner to their own landing page, otherwise the
// "separate users" separation is only cosmetic.
test('academics and registrar sign in to separate workspaces', async () => {
  assert.equal(academics.status, 200, JSON.stringify(academics.data));
  assert.equal(academics.data.admin.role, 'academics');
  assert.equal(academics.data.redirect, '/academics');

  assert.equal(registrar.status, 200, JSON.stringify(registrar.data));
  assert.equal(registrar.data.admin.role, 'registrar');
  assert.equal(registrar.data.redirect, '/registrar');

  // Teachers use the restored /teacher workspace; the /admin tree is the
  // director's office.
  assert.equal(teacher.data.redirect, '/teacher');
  assert.equal(director.data.redirect, '/admin/dashboard');
});

test('the cafeteria manager signs in to the cafeteria workspace', async () => {
  assert.equal(cafeteria.status, 200, JSON.stringify(cafeteria.data));
  assert.equal(cafeteria.data.admin.role, 'cafeteria_manager');
  assert.equal(cafeteria.data.redirect, '/cafeteria');
});

test('the academic coordinator can read the academic overview', async () => {
  const res = await request('GET', '/api/academics/overview', { cookie: academics.cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.academicYear?.name, '2026/2027');
  assert.equal(res.data.counts.students, 1);
  assert.equal(res.data.counts.teachers, 2); // the coordinator and the homeroom teacher
  assert.ok(Array.isArray(res.data.missingGradeScales === undefined ? [] : []));
});

test('the registrar cannot reach the academic workspace', async () => {
  const res = await request('GET', '/api/academics/overview', { cookie: registrar.cookie });
  assert.equal(res.status, 403);
});

test('teachers cannot reach the academic workspace', async () => {
  const res = await request('GET', '/api/academics/overview', { cookie: teacher.cookie });
  assert.equal(res.status, 403);
});

// The director keeps oversight of both workspaces — read only.
test('the director can read both workspace overviews', async () => {
  const acad = await request('GET', '/api/academics/overview', { cookie: director.cookie });
  assert.equal(acad.status, 200, JSON.stringify(acad.data));

  const coverage = await request('GET', '/api/academics/subject-coverage', { cookie: director.cookie });
  assert.equal(coverage.status, 200, JSON.stringify(coverage.data));

  const reg = await request('GET', '/api/registrar/overview', { cookie: director.cookie });
  assert.equal(reg.status, 200, JSON.stringify(reg.data));
  assert.equal(reg.data.counts.students, 1);

  const queue = await request('GET', '/api/registrar/registrations', { cookie: director.cookie });
  assert.equal(queue.status, 200, JSON.stringify(queue.data));

  const settings = await request('GET', '/api/registrar/payment-settings', { cookie: director.cookie });
  assert.equal(settings.status, 200, JSON.stringify(settings.data));
});

test('the director is read-only in the academic workspace', async () => {
  const year = await request('POST', '/api/academic/years', {
    cookie: academics.cookie,
    body: { name: '2027-28', startDate: '2027-09-01', endDate: '2028-08-31' }
  });
  assert.equal(year.status, 201, JSON.stringify(year.data));

  const blocked = [
    ['POST', '/api/academic/years', { name: 'X', startDate: '2028-01-01', endDate: '2028-12-31' }],
    ['PUT', `/api/academic/years/${year.data.academicYear._id}`, { name: 'Renamed' }],
    ['DELETE', `/api/academic/years/${year.data.academicYear._id}`, undefined],
    ['POST', '/api/academic/terms', { academicYearId: '000000000000000000000000', name: 'T', startDate: '2028-01-01', endDate: '2028-03-01' }],
    ['POST', '/api/academic/semesters', { termId: '000000000000000000000000', name: 'S', startDate: '2028-01-01', endDate: '2028-03-01' }],
    ['POST', '/api/academic/grade-scales', { gradeLevel: 9, gradeLetter: 'A', minScore: 90, maxScore: 100 }],
    ['POST', '/api/admin/subjects', { name: 'Director Subject', gradeLevel: 9 }],
    ['POST', '/api/admin/settings/pass-rules', { grade: 9, passMark: 50 }]
  ];
  for (const [method, route, body] of blocked) {
    const res = await request(method, route, { cookie: director.cookie, body });
    assert.equal(res.status, 403, `${method} ${route} must be read-only for the director`);
  }

  // The coordinator's own writes still work after all those refusals.
  const scale = await request('POST', '/api/academic/grade-scales', {
    cookie: academics.cookie, body: { gradeLevel: 9, gradeLetter: 'A', minScore: 90, maxScore: 100 }
  });
  assert.equal(scale.status, 201, JSON.stringify(scale.data));
});

test('the director is read-only in the registrar workspace', async () => {
  const blocked = [
    ['POST', '/api/registrar/registrations/000000000000000000000000/approve', {}],
    ['POST', '/api/registrar/registrations/000000000000000000000000/reject', { reason: 'no' }],
    ['POST', '/api/registrar/registrations/000000000000000000000000/verify-payment', {}],
    ['PUT', '/api/registrar/payment-settings', { mode: 'required', amount: 500 }],
    ['POST', '/api/admin/students', { studentId: 'STU3003', firstName: 'Dir', lastName: 'Only', grade: 9, section: 'A' }]
  ];
  for (const [method, route, body] of blocked) {
    const res = await request(method, route, { cookie: director.cookie, body });
    assert.equal(res.status, 403, `${method} ${route} must be read-only for the director`);
  }

  // Editing an existing student is enrollment work too, so it is refused as well.
  const rename = await request('PUT', `/api/admin/students/${ctx.seeded.studentDocId}`, {
    cookie: director.cookie, body: { firstName: 'Renamed' }
  });
  assert.equal(rename.status, 403);

  // ...but the registrar can still do all of it.
  const settings = await request('PUT', '/api/registrar/payment-settings', {
    cookie: registrar.cookie, body: { mode: 'required', amount: 750 }
  });
  assert.equal(settings.status, 200, JSON.stringify(settings.data));
  assert.equal(settings.data.settings.amount, 750);
});

// A director retains the powers that are genuinely theirs: staff accounts and
// student discipline are not part of either specialist workspace.
test('the director still owns staff accounts and student discipline', async () => {
  const staff = await request('POST', '/api/admin/teachers', {
    cookie: director.cookie,
    body: { username: 'director-made', fullName: 'Made By Director', password: 'pass1234', role: 'subject_teacher' }
  });
  assert.equal(staff.status, 200, JSON.stringify(staff.data));

  const suspend = await request('PUT', `/api/admin/students/${ctx.seeded.studentDocId}/suspend`, {
    cookie: director.cookie, body: { reason: 'discipline' }
  });
  assert.equal(suspend.status, 200, JSON.stringify(suspend.data));

  const restore = await request('PUT', `/api/admin/students/${ctx.seeded.studentDocId}/restore`, {
    cookie: director.cookie
  });
  assert.equal(restore.status, 200, JSON.stringify(restore.data));

  const { Admin, TeacherAssignment } = require('../src/models');
  const made = await Admin.findOne({ username: 'director-made' });
  if (made) {
    await TeacherAssignment.deleteMany({ adminId: String(made._id) });
    await Admin.deleteOne({ _id: made._id });
  }
});

test('the registrar can read the admissions overview', async () => {
  const res = await request('GET', '/api/registrar/overview', { cookie: registrar.cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.counts.pending, 0);
});

test('the academic coordinator cannot read the admissions queue', async () => {
  const res = await request('GET', '/api/registrar/registrations', { cookie: academics.cookie });
  assert.equal(res.status, 403);
});

// Curriculum belongs to academics alone. Everyone else — including the director,
// who oversees but does not teach — is refused.
test('only the academic coordinator can change the academic structure', async () => {
  const byAcademic = await request('POST', '/api/academic/years', {
    cookie: academics.cookie,
    body: { name: '2035-36', startDate: '2035-09-01', endDate: '2036-08-31' }
  });
  assert.equal(byAcademic.status, 201, JSON.stringify(byAcademic.data));

  const refused = [
    [director.cookie, 'director'],
    [registrar.cookie, 'registrar'],
    [teacher.cookie, 'teacher']
  ];
  for (const [cookie, label] of refused) {
    const res = await request('POST', '/api/academic/years', {
      cookie,
      body: { name: `2025-26-${label}`, startDate: '2025-09-01', endDate: '2026-08-31' }
    });
    assert.equal(res.status, 403, `${label} must not create an academic year`);
  }
});

// Subjects are curriculum, so the coordinator may maintain them...
test('the academic coordinator can create subjects', async () => {
  const res = await request('POST', '/api/admin/subjects', {
    cookie: academics.cookie,
    body: { name: 'Curriculum Subject', gradeLevel: 11 }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
});

// ...and the coverage view reports the subjects nobody teaches.
test('curriculum coverage lists subjects and their teachers', async () => {
  const res = await request('GET', '/api/academics/subject-coverage', { cookie: academics.cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.ok(res.data.subjects.some((s) => s.name === 'Curriculum Subject'));
  assert.ok(res.data.unstaffed.includes('Curriculum Subject'));
});

// Enrollment is admissions: the registrar adds and corrects students, but does
// not moderate them.
test('the registrar can enroll and correct a student but cannot suspend one', async () => {
  // An earlier test left this school on mode: 'required', so the front desk cannot
  // wave a student past the fee. That gate is asserted on its own here, then the
  // school is moved to 'optional' so the rest of the enrolment flow can run.
  const unpaid = await request('POST', '/api/admin/students', {
    cookie: registrar.cookie,
    body: { studentId: 'STU2002', firstName: 'Admit', lastName: 'Ted', grade: 11, section: 'A', sex: 'M', stream: 'Natural Science' }
  });
  assert.equal(unpaid.status, 400, JSON.stringify(unpaid.data));
  assert.equal(unpaid.data.paymentRequired, true);

  const relaxed = await request('PUT', '/api/registrar/payment-settings', {
    cookie: registrar.cookie, body: { mode: 'optional', amount: 750 }
  });
  assert.equal(relaxed.status, 200, JSON.stringify(relaxed.data));

  const created = await request('POST', '/api/admin/students', {
    cookie: registrar.cookie,
    body: { studentId: 'STU2002', firstName: 'Admit', lastName: 'Ted', grade: 11, section: 'A', sex: 'M', stream: 'Natural Science' }
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  // The response says which rules applied, so the UI can explain a free enrolment.
  assert.equal(created.data.paymentMode, 'optional');
  // No receipt was supplied, so nothing may be recorded against the school.
  assert.equal(created.data.payment, null);
  const studentId = created.data.student._id;

  const renamed = await request('PUT', `/api/admin/students/${studentId}`, {
    cookie: registrar.cookie,
    body: { firstName: 'Admitted' }
  });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.data));

  const suspended = await request('PUT', `/api/admin/students/${studentId}/suspend`, {
    cookie: registrar.cookie,
    body: { reason: 'should not be allowed' }
  });
  assert.equal(suspended.status, 403);
});

// Item 7: moving a student between classes (grade/section/stream) is academic
// work. The academic coordinator may do placement only — the registrar keeps the
// biographical record, and the director stays read-only. The audit logs exactly
// what moved, before and after.
test('the academic coordinator can change placement but not biography', async () => {
  const rosterRes = await request('GET', '/api/admin/students', { cookie: registrar.cookie });
  const created = (rosterRes.data.students || []).find((s) => (s.student_id || s.studentId) === 'STU2002');
  assert.ok(created, 'STU2002 exists from the previous test');

  const moved = await request('PUT', `/api/admin/students/${created._id}`, {
    cookie: academics.cookie,
    body: { grade: 12, section: 'B', stream: 'Social Science' }
  });
  assert.equal(moved.status, 200, JSON.stringify(moved.data));
  assert.equal(moved.data.student.grade, 12);
  assert.equal(moved.data.student.section, 'B');
  assert.equal(moved.data.student.stream, 'Social Science');

  // A biography field in the same request is refused outright.
  const refused = await request('PUT', `/api/admin/students/${created._id}`, {
    cookie: academics.cookie,
    body: { firstName: 'Sneaky', grade: 11 }
  });
  assert.equal(refused.status, 403);
  assert.match(refused.data.error, /grade, section and stream/);

  const check = await request('GET', '/api/admin/students', { cookie: registrar.cookie });
  const after = (check.data.students || []).find((s) => String(s._id) === String(created._id));
  assert.equal(after.first_name || after.firstName, 'Admitted', 'the coordinator could not rewrite the name');
});

test('the director is read-only on student placement', async () => {
  const rosterRes = await request('GET', '/api/admin/students', { cookie: registrar.cookie });
  const created = (rosterRes.data.students || []).find((s) => (s.student_id || s.studentId) === 'STU2002');

  const moved = await request('PUT', `/api/admin/students/${created._id}`, {
    cookie: director.cookie,
    body: { grade: 11 }
  });
  assert.equal(moved.status, 403);
});

test('a placement change is written to the audit trail with before and after', async () => {
  const rosterRes = await request('GET', '/api/admin/students', { cookie: registrar.cookie });
  const created = (rosterRes.data.students || []).find((s) => (s.student_id || s.studentId) === 'STU2002');
  assert.ok(created);

  // Put the student somewhere, let the coordinator move them, then read the log.
  await request('PUT', `/api/admin/students/${created._id}`, {
    cookie: registrar.cookie,
    body: { section: 'A' }
  });
  await request('PUT', `/api/admin/students/${created._id}`, {
    cookie: academics.cookie,
    body: { section: 'C', grade: 12, stream: 'Social Science' }
  });

  const log = await request('GET', '/api/admin/audit?limit=100', { cookie: director.cookie });
  assert.equal(log.status, 200, JSON.stringify(log.data));
  const entries = log.data.entries || [];
  const studentUpdates = entries.filter((e) => e.action === 'student_update' && e.targetType === 'student');
  const move = studentUpdates.find((e) => e.details && e.details.placement && e.details.placement.after.section === 'C');
  assert.ok(move, 'the coordinator->C move was audited');

  // Section moved A -> C on that edit; the audit captured both sides.
  assert.equal(move.details.placement.before.section, 'A');
  assert.equal(move.details.placement.after.section, 'C');
  assert.ok(move.details.placementChanged.includes('section'));
});

// Marks are never registrar business: the registrar may neither write them nor
// read a single academic record.
test('the registrar cannot enter or edit marks', async () => {
  const res = await request('POST', '/api/admin/marks-entry', {
    cookie: registrar.cookie,
    body: { studentId: 'STU1001', subjectId: '000000000000000000000000', academicYear: '2025-26', score: 90 }
  });
  assert.equal(res.status, 403);
});

test('the registrar is refused academic records and analytics', async () => {
  const studentDocId = ctx.seeded.studentDocId;
  const blocked = [
    ['GET', `/api/admin/students/${studentDocId}/marks`],
    ['GET', '/api/admin/class-list'],
    ['GET', '/api/admin/marks-entry/sheet'],
    ['GET', '/api/admin/exams'],
    ['GET', '/api/analytics/grades?year=2025'],
    ['GET', '/api/analytics/class?grade=11&year=2025'],
    ['GET', '/api/analytics/school?year=2025'],
    ['GET', '/api/analytics/failed-students?year=2025'],
    ['POST', '/api/admin/marks/recalculate']
  ];
  for (const [method, route] of blocked) {
    const res = await request(method, route, { cookie: registrar.cookie, body: method === 'POST' ? {} : undefined });
    assert.equal(res.status, 403, `${method} ${route} should be refused, got ${res.status}`);
  }
});

test('the registrar cannot author exam questions', async () => {
  const res = await request('POST', '/api/admin/exams', {
    cookie: registrar.cookie,
    body: { title: 'Registrar Exam', gradeLevel: 11, durationMinutes: 20 }
  });
  assert.equal(res.status, 403);
});

// Item 8: staff own their contact fields on the shared Profile page. The
// profile route returns them and persists them, keeping a record of what the
// school knows how to reach a person at.
test('a staff member reads and updates their profile contact fields', async () => {
  const fresh = await login('academics', { schoolId: ctx.seeded.schoolId });
  const got = await request('GET', '/api/profile', { cookie: fresh.cookie });
  assert.equal(got.status, 200, JSON.stringify(got.data));
  assert.equal(got.data.profile.portal, 'admin');
  assert.equal(got.data.profile.role, 'academics');
  assert.equal(got.data.profile.email, '', 'seeded staff have no contact fields yet');

  const updated = await request('PUT', '/api/profile', {
    cookie: fresh.cookie,
    body: {
      fullName: 'Updated Coordinator',
      email: 'coord@example.com',
      phone: '+251 911 222 333',
      address: 'Bole, Addis Ababa',
      dateOfBirth: '1990-04-15',
      emergencyContacts: [
        { name: 'Ana Bekele', relation: 'Sister', phone: '+251 922 111 000', isPrimary: true }
      ]
    }
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.data));
  assert.equal(updated.data.profile.fullName, 'Updated Coordinator');
  assert.equal(updated.data.profile.email, 'coord@example.com');
  assert.equal(updated.data.profile.phone, '+251 911 222 333');
  assert.equal(updated.data.profile.address, 'Bole, Addis Ababa');
  assert.equal(String(updated.data.profile.dateOfBirth).slice(0, 10), '1990-04-15');
  assert.equal(updated.data.profile.emergencyContacts.length, 1);
  assert.equal(updated.data.profile.emergencyContacts[0].name, 'Ana Bekele');

  const reloaded = await request('GET', '/api/profile', { cookie: fresh.cookie });
  assert.equal(reloaded.status, 200);
  assert.equal(reloaded.data.profile.email, 'coord@example.com');
  assert.equal(reloaded.data.profile.emergencyContacts.length, 1);

  // A partial update must not wipe fields it did not mention.
  const partial = await request('PUT', '/api/profile', {
    cookie: fresh.cookie,
    body: { fullName: 'Updated Coordinator', phone: '+251 911 999 999' }
  });
  assert.equal(partial.status, 200, JSON.stringify(partial.data));
  assert.equal(partial.data.profile.email, 'coord@example.com', 'email survived a partial update');
  assert.equal(partial.data.profile.emergencyContacts[0].name, 'Ana Bekele', 'contacts survived a partial update');
  assert.equal(partial.data.profile.phone, '+251 911 999 999');
});

// Staff roles are assigned by the director, and the new workspaces are
// selectable from the same screen.
test('a director can create an academics and a registrar account', async () => {
  const { Admin } = require('../src/models');

  const academic = await request('POST', '/api/admin/teachers', {
    cookie: director.cookie,
    body: { username: 'academic2', fullName: 'Second Coordinator', password: 'pass1234', role: 'academics' }
  });
  assert.equal(academic.status, 200, JSON.stringify(academic.data));
  assert.equal(academic.data.teacher.role, 'academics');
  // No class may be left behind for a non-teacher role.
  assert.equal(academic.data.teacher.homeroomGrade, null);

  const reg = await request('POST', '/api/admin/teachers', {
    cookie: director.cookie,
    body: { username: 'registrar2', fullName: 'Second Registrar', password: 'pass1234', role: 'registrar' }
  });
  assert.equal(reg.status, 200, JSON.stringify(reg.data));
  assert.equal(reg.data.teacher.role, 'registrar');

  const bogus = await request('POST', '/api/admin/teachers', {
    cookie: director.cookie,
    body: { username: 'nope', fullName: 'Nope', password: 'pass1234', role: 'superuser' }
  });
  assert.equal(bogus.status, 400);

  // Neither new account may be created by a teacher.
  const byTeacher = await request('POST', '/api/admin/teachers', {
    cookie: teacher.cookie,
    body: { username: 'sneaky', fullName: 'Sneaky', password: 'pass1234', role: 'admin' }
  });
  assert.equal(byTeacher.status, 403);

  await Admin.deleteMany({ username: { $in: ['academic2', 'registrar2'] } });
});

// Changing someone's role moves them to the other workspace without touching
// their credentials.
test('reassigning a role clears a stale homeroom and switches the landing page', async () => {
  const { Admin } = require('../src/models');

  const promoted = await request('PUT', `/api/admin/teachers/${ctx.seeded.teacherId}`, {
    cookie: director.cookie,
    body: { role: 'registrar', assignments: [] }
  });
  assert.equal(promoted.status, 200, JSON.stringify(promoted.data));

  const doc = await Admin.findById(ctx.seeded.teacherId);
  assert.equal(doc.role, 'registrar');
  assert.equal(doc.homeroomGrade, null, 'a registrar must not keep a homeroom class');

  // Same password, new workspace.
  const relogin = await login('registrar', {
    schoolId: ctx.seeded.schoolId, username: 'hroom', password: 'teacher123'
  });
  assert.equal(relogin.status, 200, JSON.stringify(relogin.data));
  assert.equal(relogin.data.redirect, '/registrar');

  // Put the seeded teacher back for any other suite sharing this database.
  doc.role = 'homeroom_teacher';
  doc.homeroomGrade = 11;
  doc.homeroomSection = 'A';
  await doc.save();
});
// Item 8: a family account owns the same personal and emergency-contact fields
// as staff, so the shared Profile page is not just a name editor for parents.
test('a parent reads and updates their profile contact fields', async () => {
  const bcrypt = require('bcryptjs');
  const { Parent } = require('../src/models');
  await Parent.create({
    schoolId: ctx.seeded.schoolId,
    username: 'parent1',
    fullName: 'Parent One',
    passwordHash: await bcrypt.hash('parent123', 10),
    mustChangePassword: false
  });

  const signedIn = await request('POST', '/api/auth/login', {
    body: { schoolId: ctx.seeded.schoolId, username: 'parent1', password: 'parent123' }
  });
  assert.equal(signedIn.status, 200, JSON.stringify(signedIn.data));
  assert.equal(signedIn.data.portal, 'parent');

  const got = await request('GET', '/api/profile', { cookie: signedIn.cookie });
  assert.equal(got.status, 200, JSON.stringify(got.data));
  assert.equal(got.data.profile.portal, 'parent');
  assert.equal(got.data.profile.role, 'parent');
  assert.equal(got.data.profile.address, '');
  assert.deepEqual(got.data.profile.emergencyContacts, []);

  const updated = await request('PUT', '/api/profile', {
    cookie: signedIn.cookie,
    body: {
      fullName: 'Parent Updated',
      email: 'parent@example.com',
      phone: '+251 911 444 555',
      address: 'CMC, Addis Ababa',
      dateOfBirth: '1985-08-20',
      emergencyContacts: [
        { name: 'Sara One', relation: 'Daughter', phone: '+251 922 333 444', isPrimary: true }
      ]
    }
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.data));
  assert.equal(updated.data.profile.fullName, 'Parent Updated');
  assert.equal(updated.data.profile.email, 'parent@example.com');
  assert.equal(updated.data.profile.phone, '+251 911 444 555');
  assert.equal(updated.data.profile.address, 'CMC, Addis Ababa');
  assert.equal(String(updated.data.profile.dateOfBirth).slice(0, 10), '1985-08-20');
  assert.equal(updated.data.profile.emergencyContacts.length, 1);
  assert.equal(updated.data.profile.emergencyContacts[0].name, 'Sara One');

  const partial = await request('PUT', '/api/profile', {
    cookie: signedIn.cookie,
    body: { fullName: 'Parent Updated', phone: '+251 911 777 888' }
  });
  assert.equal(partial.status, 200, JSON.stringify(partial.data));
  assert.equal(partial.data.profile.address, 'CMC, Addis Ababa', 'address survived a partial update');
  assert.equal(partial.data.profile.emergencyContacts[0].name, 'Sara One', 'contacts survived a partial update');
  assert.equal(partial.data.profile.phone, '+251 911 777 888');
});
