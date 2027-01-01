const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer, closeServer, request, login, baseUrl } = require('./helpers');
const {
  School, PassRule, Subject, RatingCriteria, Rating, RatingRestriction
} = require('../src/models');
const { defaultPassMark, passMarkFor } = require('../src/services/passMark');

let ctx;
let director;
let academic;
let teacher;
let subjects;

before(async () => {
  ctx = await startServer();
  const schoolId = ctx.seeded.schoolId;
  director = await login('director', { schoolId });
  academic = await login('academics', { schoolId });
  teacher = await login('teacher', { schoolId });
  subjects = await Subject.insertMany([
    { schoolId, name: 'Settings Alpha', gradeLevel: 9, stream: 'Natural', isEes: false },
    { schoolId, name: 'Settings Beta', gradeLevel: 10, stream: 'Social', isEes: false }
  ]);
});

after(async () => {
  await closeServer();
});

test('settings overview is limited to the director and academic coordinator', async () => {
  const directorView = await request('GET', '/api/admin/settings/overview', { cookie: director.cookie });
  assert.equal(directorView.status, 200, JSON.stringify(directorView.data));
  assert.equal(directorView.data.school.name, 'Test High School');
  assert.equal(directorView.data.defaults[11], 75);
  assert.equal(directorView.data.stats.subjects >= 2, true);

  const academicView = await request('GET', '/api/admin/settings/overview', { cookie: academic.cookie });
  assert.equal(academicView.status, 200);

  const teacherView = await request('GET', '/api/admin/settings/overview', { cookie: teacher.cookie });
  assert.equal(teacherView.status, 403);
});

test('pass rules validate values, preserve the academic-only write boundary and stamp the school', async () => {
  const invalidGrade = await request('POST', '/api/admin/settings/pass-rules', {
    cookie: academic.cookie,
    body: { rules: [{ grade: 13, passMark: 50 }] }
  });
  assert.equal(invalidGrade.status, 400);

  const invalidMark = await request('POST', '/api/admin/settings/pass-rules', {
    cookie: academic.cookie,
    body: { rules: [{ grade: 9, passMark: 101 }] }
  });
  assert.equal(invalidMark.status, 400);

  const duplicateGrade = await request('POST', '/api/admin/settings/pass-rules', {
    cookie: academic.cookie,
    body: { rules: [{ grade: 9, passMark: 50 }, { grade: 9, passMark: 60 }] }
  });
  assert.equal(duplicateGrade.status, 400);

  const directorWrite = await request('POST', '/api/admin/settings/pass-rules', {
    cookie: director.cookie,
    body: { rules: [{ grade: 9, passMark: 85 }] }
  });
  assert.equal(directorWrite.status, 403);

  const saved = await request('POST', '/api/admin/settings/pass-rules', {
    cookie: academic.cookie,
    body: { rules: [{ grade: 9, passMark: 85 }] }
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.rules[0].passMark, 85);

  const stored = await PassRule.findOne({ schoolId: ctx.seeded.schoolId, grade: 9 }).lean();
  assert.equal(stored.passMark, 85);
  const school = await School.findById(ctx.seeded.schoolId).lean();
  assert.ok(school.settingsUpdatedAt);
  assert.equal(await passMarkFor(ctx.seeded.schoolId, 9), 85);
  assert.equal(defaultPassMark(11), 75);

  const overview = await request('GET', '/api/admin/settings/overview', { cookie: director.cookie });
  assert.equal(overview.status, 200);
  assert.equal(overview.data.rules.find((rule) => rule.grade === 9).passMark, 85);
});

test('pass-fail subject selection writes the existing EES flag and rejects unknown subjects', async () => {
  const selected = await request('PUT', '/api/admin/settings/pass-fail-subjects', {
    cookie: academic.cookie,
    body: { selectedIds: [String(subjects[0]._id)] }
  });
  assert.equal(selected.status, 200, JSON.stringify(selected.data));
  assert.deepEqual(selected.data.selectedIds, [String(subjects[0]._id)]);

  const rows = await Subject.find({ _id: { $in: subjects.map((s) => s._id) } }).lean();
  const byName = new Map(rows.map((row) => [row.name, row]));
  assert.equal(byName.get('Settings Alpha').isEes, true);
  assert.equal(byName.get('Settings Beta').isEes, false);

  const cleared = await request('PUT', '/api/admin/settings/pass-fail-subjects', {
    cookie: academic.cookie,
    body: { selectedIds: [] }
  });
  assert.equal(cleared.status, 200);
  assert.equal(await Subject.countDocuments({ schoolId: ctx.seeded.schoolId, isEes: true }), 0);

  const unknown = await request('PUT', '/api/admin/settings/pass-fail-subjects', {
    cookie: academic.cookie,
    body: { selectedIds: ['64b000000000000000000000'] }
  });
  assert.equal(unknown.status, 400);

  const directorWrite = await request('PUT', '/api/admin/settings/pass-fail-subjects', {
    cookie: director.cookie,
    body: { selectedIds: [String(subjects[0]._id)] }
  });
  assert.equal(directorWrite.status, 403);
});

test('rating criteria mutations are director-only, duplicate-safe and protect historical usage', async () => {
  const academicWrite = await request('POST', '/api/ratings/criteria', {
    cookie: academic.cookie,
    body: { targetType: 'service', name: 'Settings Criterion' }
  });
  assert.equal(academicWrite.status, 403);

  const created = await request('POST', '/api/ratings/criteria', {
    cookie: director.cookie,
    body: { targetType: 'service', name: 'Settings Criterion' }
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const criterion = created.data.criterion;

  const duplicate = await request('POST', '/api/ratings/criteria', {
    cookie: director.cookie,
    body: { targetType: 'service', name: '  settings criterion  ' }
  });
  assert.equal(duplicate.status, 409);

  await Rating.create({
    schoolId: ctx.seeded.schoolId,
    targetType: 'service',
    targetId: 'library',
    voterType: 'student',
    voterId: 'settings-voter',
    criteria: [{ name: criterion.name, score: 4 }],
    review: 'Used to verify delete protection.'
  });

  const usage = await request('GET', '/api/ratings/criteria-usage', { cookie: director.cookie });
  assert.equal(usage.status, 200);
  assert.equal(usage.data.usage[String(criterion._id)], 1);

  const deletion = await request('DELETE', `/api/ratings/criteria/${criterion._id}`, { cookie: director.cookie });
  assert.equal(deletion.status, 409);
  assert.equal(deletion.data.code, 'criterion_in_use');

  const deactivated = await request('PUT', `/api/ratings/criteria/${criterion._id}`, {
    cookie: director.cookie,
    body: { active: false, expectedUpdatedAt: criterion.updatedAt || null }
  });
  assert.equal(deactivated.status, 200, JSON.stringify(deactivated.data));
  assert.equal(deactivated.data.criterion.active, false);

  const academicSummary = await request('GET', '/api/ratings/admin-summary', { cookie: academic.cookie });
  assert.equal(academicSummary.status, 403);
  const directorSummary = await request('GET', '/api/ratings/admin-summary', { cookie: director.cookie });
  assert.equal(directorSummary.status, 200);
  assert.ok(directorSummary.data.stats.totalRatings >= 1);
});

test('criterion reordering rejects a stale snapshot instead of overwriting it', async () => {
  const first = await request('POST', '/api/ratings/criteria', {
    cookie: director.cookie,
    body: { targetType: 'exam', name: 'Settings Reorder One' }
  });
  const second = await request('POST', '/api/ratings/criteria', {
    cookie: director.cookie,
    body: { targetType: 'exam', name: 'Settings Reorder Two' }
  });
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);

  const list = await request('GET', '/api/ratings/criteria?targetType=exam', { cookie: director.cookie });
  const rows = (list.data.criteria || []).filter((row) => row.targetType === 'exam');
  const expectedOrders = Object.fromEntries(rows.map((row) => [String(row._id), row.order]));

  const reordered = await request('POST', '/api/ratings/criteria/reorder', {
    cookie: director.cookie,
    body: {
      targetType: 'exam',
      orderedIds: [...rows].reverse().map((row) => String(row._id)),
      expectedOrders
    }
  });
  assert.equal(reordered.status, 200, JSON.stringify(reordered.data));

  const stale = await request('POST', '/api/ratings/criteria/reorder', {
    cookie: director.cookie,
    body: {
      targetType: 'exam',
      orderedIds: rows.map((row) => String(row._id)),
      expectedOrders
    }
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.code, 'criteria_changed');
});

test('class restrictions validate grades and stay director-only', async () => {
  const invalid = await request('POST', '/api/ratings/restrictions', {
    cookie: director.cookie,
    body: { targetType: 'service', excludedGrades: [9, 13] }
  });
  assert.equal(invalid.status, 400);

  const academicWrite = await request('POST', '/api/ratings/restrictions', {
    cookie: academic.cookie,
    body: { targetType: 'service', excludedGrades: [9] }
  });
  assert.equal(academicWrite.status, 403);

  const saved = await request('POST', '/api/ratings/restrictions', {
    cookie: director.cookie,
    body: { targetType: 'service', excludedGrades: [10, 9, 10] }
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.deepEqual(saved.data.excludedGrades, [9, 10]);

  const stored = await RatingRestriction.findOne({
    schoolId: ctx.seeded.schoolId,
    targetType: 'service'
  }).lean();
  assert.deepEqual(stored.excludedGrades, [9, 10]);
});

test('the logo endpoint rejects content that does not match an image extension', async () => {
  const form = new FormData();
  form.append('logo', new Blob([Buffer.from('this is not an image')], { type: 'image/png' }), 'fake.png');
  const response = await fetch(`${baseUrl()}/api/admin/school-logo`, {
    method: 'PUT',
    headers: { Cookie: director.cookie },
    body: form
  });
  assert.equal(response.status, 400);
});

test('a valid logo can be uploaded and removed without leaving its file behind', async () => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
  );
  const form = new FormData();
  form.append('logo', new Blob([png], { type: 'image/png' }), 'logo.png');
  const uploaded = await fetch(`${baseUrl()}/api/admin/school-logo`, {
    method: 'PUT',
    headers: { Cookie: director.cookie },
    body: form
  });
  assert.equal(uploaded.status, 200);
  const payload = await uploaded.json();
  assert.match(payload.logo, /^\/uploads\/branding\//);
  const filePath = path.resolve(__dirname, '..', 'uploads', payload.logo.slice('/uploads/'.length));
  assert.equal(fs.existsSync(filePath), true);

  const removed = await fetch(`${baseUrl()}/api/admin/school-logo`, {
    method: 'DELETE',
    headers: { Cookie: director.cookie }
  });
  assert.equal(removed.status, 200);
  assert.equal(fs.existsSync(filePath), false);
  const school = await School.findById(ctx.seeded.schoolId).lean();
  assert.equal(school.logo, '');
});

test('created criteria and ratings are cleaned up for the next run', async () => {
  await Rating.deleteMany({ schoolId: ctx.seeded.schoolId, voterId: 'settings-voter' });
  await RatingCriteria.deleteMany({
    schoolId: ctx.seeded.schoolId,
    name: { $in: ['Settings Criterion', 'Settings Reorder One', 'Settings Reorder Two'] }
  });
  assert.equal(await RatingCriteria.countDocuments({
    schoolId: ctx.seeded.schoolId,
    name: 'Settings Criterion'
  }), 0);
});
