const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const {
  startServer, closeServer, request, login, baseUrl
} = require('./helpers');
const {
  School, Subject, TeacherAssignment, Student
} = require('../src/models');

let ctx;
let academics;
let director;
let teacher;

before(async () => {
  ctx = await startServer();
  const schoolId = ctx.seeded.schoolId;
  academics = await login('academics', { schoolId });
  director = await login('director', { schoolId });
  teacher = await login('teacher', { schoolId });
  // startServer seeds the authoritative current year (2026/2027); creating a
  // second isCurrent row is now refused by the partial unique index.
  assert.ok(ctx.seeded.currentYearName, 'the test school has a current academic year');
});

after(async () => {
  await closeServer();
});

function as(who) {
  return { cookie: who.cookie };
}

async function createSubject(body, who = academics) {
  return request('POST', '/api/admin/subjects', { ...as(who), body });
}

test('the director can read the subject centre but cannot change it', async () => {
  const created = await createSubject({ name: 'Director Read Only', gradeLevel: 10 });
  assert.equal(created.status, 200, JSON.stringify(created.data));

  const list = await request('GET', '/api/admin/subjects?limit=100', as(director));
  assert.equal(list.status, 200, JSON.stringify(list.data));
  assert.equal(list.data.context.canEdit, false);
  assert.ok(list.data.subjects.some((subject) => subject.name === 'Director Read Only'));
  assert.ok(list.data.summary.totalConfigurations >= 1);

  const subjectId = created.data.subject._id;
  for (const [method, route, body] of [
    ['POST', '/api/admin/subjects', { name: 'Nope', gradeLevel: 10 }],
    ['PUT', `/api/admin/subjects/${subjectId}`, { isEes: true }],
    ['DELETE', `/api/admin/subjects/${subjectId}`],
    ['POST', '/api/admin/subjects/bulk-ees', { ids: [subjectId], isEes: true }]
  ]) {
    const res = await request(method, route, { ...as(director), body });
    assert.equal(res.status, 403, `${method} ${route} must be read-only for the director`);
  }
});

test('academic staff can search, filter, sort and paginate the directory', async () => {
  const rows = [
    { name: 'Search Mathematics', gradeLevel: 10 },
    { name: 'Search Mathematics', gradeLevel: 11, stream: 'Natural Science', isEes: true },
    { name: 'Search Physics', gradeLevel: 11, stream: 'Natural Science', isEes: true },
    { name: 'Search English', gradeLevel: 11 }
  ];
  for (const row of rows) {
    const res = await createSubject(row);
    assert.equal(res.status, 200, JSON.stringify(res.data));
  }

  const page = await request('GET', '/api/admin/subjects?q=Search%20Mathematics&limit=1&page=1&sort=name', as(academics));
  assert.equal(page.status, 200, JSON.stringify(page.data));
  assert.equal(page.data.pagination.total, 2);
  assert.equal(page.data.pagination.pages, 2);
  assert.equal(page.data.subjects.length, 1);
  assert.equal(page.data.summary.uniqueSubjects >= 1, true);
  assert.equal(page.data.context.currentAcademicYear, ctx.seeded.currentYearName);
  assert.equal(page.data.context.subjectYearScoped, false);

  const filtered = await request(
    'GET',
    '/api/admin/subjects?grade=11&stream=Natural%20Science&ees=yes&limit=100',
    as(academics)
  );
  assert.equal(filtered.status, 200, JSON.stringify(filtered.data));
  assert.ok(filtered.data.subjects.length >= 2);
  assert.ok(filtered.data.subjects.every((subject) => (
    subject.gradeLevel === 11 && subject.stream === 'Natural Science' && subject.isEes
  )));

  const gradeSearch = await request('GET', '/api/admin/subjects?q=grade%2011&limit=100', as(academics));
  assert.equal(gradeSearch.status, 200, JSON.stringify(gradeSearch.data));
  assert.ok(gradeSearch.data.subjects.every((subject) => subject.gradeLevel === 11));

  const usedFilter = await request('GET', '/api/admin/subjects?usage=used&limit=100', as(academics));
  assert.equal(usedFilter.status, 200, JSON.stringify(usedFilter.data));
  assert.ok(usedFilter.data.subjects.every((subject) => subject.used));

  for (const query of ['ees=maybe', 'sort=nope', 'page=0', 'limit=999', 'academicYear=2026-2027']) {
    const res = await request('GET', `/api/admin/subjects?${query}`, as(academics));
    assert.equal(res.status, 400, `${query} should be rejected`);
    assert.ok(res.data.error);
  }
});

test('duplicate configurations are rejected case-insensitively', async () => {
  const first = await createSubject({ name: 'Duplicate Subject', gradeLevel: 10 });
  assert.equal(first.status, 200, JSON.stringify(first.data));

  const second = await createSubject({ name: '  duplicate subject  ', gradeLevel: 10 });
  assert.equal(second.status, 409, JSON.stringify(second.data));
  assert.match(second.data.error, /already exists/i);
  assert.equal(second.data.duplicate._id, first.data.subject._id);
});

test('an EES-only change can correct a pre-existing duplicate', async () => {
  const schoolId = ctx.seeded.schoolId;
  const legacy = await Subject.create({
    schoolId, name: 'Legacy EES Duplicate', gradeLevel: 10, stream: null, isEes: false
  });
  try {
    await Subject.create({
      schoolId, name: 'Legacy EES Duplicate', gradeLevel: 10, stream: null, isEes: false
    });
    const res = await request('PUT', `/api/admin/subjects/${legacy._id}`, {
      ...as(academics),
      body: { isEes: true }
    });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.subject.isEes, true);
  } finally {
    await Subject.deleteMany({ schoolId, name: 'Legacy EES Duplicate' });
  }
});

test('subject input is validated before it reaches the catalogue', async () => {
  for (const body of [
    { gradeLevel: 10 },
    { name: 'Invalid Grade', gradeLevel: 'eleven' },
    { name: 'Invalid Grade', gradeLevel: 99 },
    { name: 'Invalid Stream', gradeLevel: 11, stream: 'STEM' },
    { name: 'Lower Grade Stream', gradeLevel: 10, stream: 'Natural Science' },
    { name: 'Invalid EES', gradeLevel: 10, isEes: 'maybe' }
  ]) {
    const res = await createSubject(body);
    assert.equal(res.status, 400, `${JSON.stringify(body)} should be rejected`);
    assert.ok(res.data.error);
    assert.ok(res.data.field);
  }
});

test('details and the matrix expose real placement and dependency data', async () => {
  const gradeEleven = await createSubject({
    name: 'Usage Subject', gradeLevel: 11, stream: 'Natural Science', isEes: true
  });
  assert.equal(gradeEleven.status, 200, JSON.stringify(gradeEleven.data));
  const gradeTen = await createSubject({ name: 'Usage Subject', gradeLevel: 10 });
  assert.equal(gradeTen.status, 200, JSON.stringify(gradeTen.data));

  await TeacherAssignment.create({
    schoolId: ctx.seeded.schoolId,
    adminId: ctx.seeded.teacherId,
    assignmentType: 'subject',
    subjectId: gradeEleven.data.subject._id,
    gradeLevel: 11
  });

  const details = await request(
    'GET',
    `/api/admin/subjects/${gradeEleven.data.subject._id}`,
    as(academics)
  );
  assert.equal(details.status, 200, JSON.stringify(details.data));
  assert.equal(details.data.subject.usage.teacherAssignments, 1);
  assert.equal(details.data.subject.used, true);
  assert.equal(details.data.siblings.length, 1);
  assert.equal(details.data.siblings[0].gradeLevel, 10);
  assert.equal(details.data.context.canEdit, true);

  const matrix = await request('GET', '/api/admin/subjects/matrix', as(director));
  assert.equal(matrix.status, 200, JSON.stringify(matrix.data));
  const grade = matrix.data.grades.find((row) => row.gradeLevel === 11);
  assert.ok(grade, 'Grade 11 must appear in the matrix');
  const natural = grade.streams.find((row) => row.stream === 'Natural Science');
  assert.ok(natural, 'Natural Science must appear for Grade 11');
  assert.ok(natural.subjects.some((subject) => subject.name === 'Usage Subject'));
});

test('used configurations cannot be deleted or moved; unused ones can be removed', async () => {
  const used = await createSubject({
    name: 'Delete Guard', gradeLevel: 11, stream: 'Natural Science'
  });
  assert.equal(used.status, 200, JSON.stringify(used.data));
  await TeacherAssignment.create({
    schoolId: ctx.seeded.schoolId,
    adminId: ctx.seeded.teacherId,
    assignmentType: 'subject',
    subjectId: used.data.subject._id,
    gradeLevel: 11
  });

  const blocked = await request('DELETE', `/api/admin/subjects/${used.data.subject._id}`, as(academics));
  assert.equal(blocked.status, 409, JSON.stringify(blocked.data));
  assert.equal(blocked.data.usage.teacherAssignments, 1);

  const moved = await request('PUT', `/api/admin/subjects/${used.data.subject._id}`, {
    ...as(academics),
    body: { gradeLevel: 10, stream: '' }
  });
  assert.equal(moved.status, 409, JSON.stringify(moved.data));
  assert.match(moved.data.error, /already used/i);

  const unused = await createSubject({ name: 'Delete Me', gradeLevel: 10 });
  assert.equal(unused.status, 200, JSON.stringify(unused.data));
  const deleted = await request('DELETE', `/api/admin/subjects/${unused.data.subject._id}`, as(academics));
  assert.equal(deleted.status, 200, JSON.stringify(deleted.data));
  const missing = await request('GET', `/api/admin/subjects/${unused.data.subject._id}`, as(academics));
  assert.equal(missing.status, 404);
});

test('bulk EES updates are authorized, validated and school-scoped', async () => {
  const a = await createSubject({ name: 'Bulk A', gradeLevel: 10 });
  const b = await createSubject({ name: 'Bulk B', gradeLevel: 10 });
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);

  const updated = await request('POST', '/api/admin/subjects/bulk-ees', {
    ...as(academics),
    body: { ids: [a.data.subject._id, b.data.subject._id], isEes: true }
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.data));
  assert.equal(updated.data.updated, 2);

  const after = await request('GET', '/api/admin/subjects?q=Bulk&limit=100', as(academics));
  assert.ok(after.data.subjects.every((subject) => subject.isEes));

  const invalid = await request('POST', '/api/admin/subjects/bulk-ees', {
    ...as(academics),
    body: { ids: ['not-an-id'], isEes: true }
  });
  assert.equal(invalid.status, 400);

  const invalidEes = await request('POST', '/api/admin/subjects/bulk-ees', {
    ...as(academics),
    body: { ids: [a.data.subject._id], isEes: 'maybe' }
  });
  assert.equal(invalidEes.status, 400);
});

test('export reflects the active filters and is permission-gated', async () => {
  await createSubject({ name: 'Export Mathematics', gradeLevel: 10 });
  await createSubject({ name: 'Export Physics', gradeLevel: 11, stream: 'Natural Science' });

  const res = await fetch(
    `${baseUrl()}/api/admin/subjects/export?q=Export%20Mathematics`,
    { headers: { Cookie: academics.cookie } }
  );
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /text\/csv/i);
  const text = await res.text();
  assert.match(text, /Export Mathematics/);
  assert.doesNotMatch(text, /Export Physics/);
  assert.match(text, /Subject,Grade,Stream,Decisive/);

  const denied = await fetch(
    `${baseUrl()}/api/admin/subjects/export`,
    { headers: { Cookie: teacher.cookie } }
  );
  assert.equal(denied.status, 403);
});

test('school isolation keeps another school’s subjects out of reads and writes', async () => {
  const otherSchool = await School.create({ name: 'Other Subject School' });
  const other = await Subject.create({
    schoolId: otherSchool._id,
    name: 'Other School Subject',
    gradeLevel: 11,
    stream: 'Natural Science'
  });

  const list = await request('GET', '/api/admin/subjects?limit=200', as(director));
  assert.equal(list.status, 200);
  assert.ok(!list.data.subjects.some((subject) => subject.name === 'Other School Subject'));

  const details = await request('GET', `/api/admin/subjects/${other._id}`, as(director));
  assert.equal(details.status, 404);

  const edit = await request('PUT', `/api/admin/subjects/${other._id}`, {
    ...as(academics),
    body: { isEes: true }
  });
  assert.equal(edit.status, 404);
});

test('curriculum health reports duplicate configurations and uncovered grades', async () => {
  await Subject.create({
    schoolId: ctx.seeded.schoolId,
    name: 'Health Duplicate',
    gradeLevel: 10,
    stream: null
  });
  await Subject.create({
    schoolId: ctx.seeded.schoolId,
    name: 'health duplicate',
    gradeLevel: 10,
    stream: null
  });
  await Student.create({
    schoolId: ctx.seeded.schoolId,
    studentId: 'STU9001',
    firstName: 'Grade',
    lastName: 'Nine',
    grade: 9,
    section: 'A',
    passwordHash: 'not-used'
  });

  const res = await request('GET', '/api/admin/subjects?limit=200', as(academics));
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.ok(res.data.diagnostics.some((issue) => issue.code === 'duplicate_configuration'));
  assert.ok(res.data.diagnostics.some((issue) => issue.code === 'grade_without_subjects' && issue.gradeLevel === 9));
  assert.ok(res.data.summary.configurationIssues >= 2);
});
