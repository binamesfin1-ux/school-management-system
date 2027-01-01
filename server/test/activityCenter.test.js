const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, closeServer, request, login } = require('./helpers');
const { __resetAllLimiters } = require('../src/middleware/rateLimit');

let ctx;
let School, AuditLog;
let director;
let academic;
let teacher;
let otherSchool;

before(async () => {
  ctx = await startServer();
  ({ School, AuditLog } = require('../src/models'));
  director = await login('director', { schoolId: ctx.seeded.schoolId });
  academic = await login('academics', { schoolId: ctx.seeded.schoolId });
  teacher = await login('teacher', { schoolId: ctx.seeded.schoolId });
  otherSchool = await School.create({ name: 'Another School' });
});

after(async () => {
  await closeServer();
});

beforeEach(async () => {
  __resetAllLimiters();
  await AuditLog.deleteMany({});
  await seedAudit();
});

async function seedAudit() {
  const schoolId = ctx.seeded.schoolId;
  const directorId = ctx.seeded.directorId;
  const now = Date.now();

  await AuditLog.create([
    {
      schoolId, actorType: 'admin', actorId: directorId,
      action: 'student_update', targetType: 'student', targetId: 'STU1001',
      details: { placementChanged: true, placement: { before: { grade: 10, section: 'B' }, after: { grade: 11, section: 'A' } } },
      createdAt: new Date(now - 1000)
    },
    {
      schoolId, actorType: 'admin', actorId: directorId,
      action: 'proctor_report_view', targetType: 'exam', targetId: '507f1f77bcf86cd799439011',
      details: { sessions: 24, totalEvents: 3 }, createdAt: new Date(now - 2000)
    },
    {
      schoolId, actorType: 'admin', actorId: directorId,
      action: 'proctor_report_view', targetType: 'exam', targetId: '507f1f77bcf86cd799439011',
      details: { sessions: 24, totalEvents: 3 }, createdAt: new Date(now - 3000)
    },
    {
      schoolId, actorType: 'admin', actorId: directorId,
      action: 'proctor_report_view', targetType: 'exam', targetId: '507f1f77bcf86cd799439011',
      details: { sessions: 24, totalEvents: 3 }, createdAt: new Date(now - 4000)
    },
    {
      schoolId, actorType: 'admin', actorId: directorId,
      action: 'registration_approve', targetType: 'registration', targetId: '507f1f77bcf86cd799439012',
      // A deliberately hostile historical row: the API must not echo any of it.
      details: {
        studentId: 'STU1001', parentUsername: 'parent-login', password: 'plain-text',
        token: 'session-token', approved: true,
        nested: { safe: 'kept', secret: 'nested-secret' }
      },
      createdAt: new Date(now - 5000)
    },
    {
      schoolId, actorType: 'parent', actorId: 'parent-login',
      action: 'profile_update', targetType: 'profile', targetId: 'parent-login',
      details: { summary: 'A family member updated their profile.' },
      createdAt: new Date(now - 6000)
    },
    {
      schoolId, actorType: 'ai', actorId: 'bnexusai',
      action: 'bnexusai.ask', targetType: 'bnexusai_request', targetId: 'ai-request-1',
      details: { role: 'student', request: 'Show my private marks', affected: 0, denied: false },
      createdAt: new Date(now - 7000)
    },
    {
      schoolId, actorType: 'ai', actorId: 'bnexusai',
      action: 'bnexusai.ask.denied', targetType: 'bnexusai_request', targetId: 'ai-request-2',
      details: { role: 'student', request: 'Delete all marks', affected: 0, denied: true },
      createdAt: new Date(now - 8000)
    },
    {
      schoolId, actorType: 'admin', actorId: directorId,
      action: 'oversight_access_update', targetType: 'admin', targetId: ctx.seeded.academicId,
      details: { workspace: 'academics', permissions: ['reports.view'] },
      createdAt: new Date(now - 9000)
    },
    {
      schoolId, actorType: 'admin', actorId: directorId,
      action: 'exam_gateway_unlock_failed', targetType: 'gateway', targetId: 'gateway-1',
      details: { failed: true }, createdAt: new Date(now - 10000)
    },
    {
      schoolId, actorType: 'admin', actorId: directorId,
      action: 'teacher_update', targetType: 'admin', targetId: ctx.seeded.teacherId,
      details: { fullName: 'Updated Teacher', role: { from: 'subject_teacher', to: 'homeroom_teacher' }, password: { reset: true } },
      createdAt: new Date(now - 11000)
    },
    {
      schoolId, actorType: 'admin', actorId: directorId,
      action: 'future_report_view', targetType: 'report', targetId: 'report-1',
      details: { nested: { safe: 'visible', token: 'hidden-token' }, list: [{ label: 'kept', password: 'hidden-password' }] },
      createdAt: new Date(now - 12000)
    },
    {
      schoolId, actorType: 'admin', actorId: directorId,
      action: 'future_mystery_change', targetType: 'unknown_target', targetId: 'unknown-1',
      details: { safe: 'visible', password: 'hidden-password', nested: { token: 'hidden-token' } },
      createdAt: new Date(now - 13000)
    },
    {
      // A known action whose category is "other". This used to be counted in the
      // category facet but excluded from the category filter.
      schoolId, actorType: 'admin', actorId: directorId,
      action: 'meal_served', targetType: 'meal', targetId: 'meal-1',
      details: { meal: 'lunch' }, createdAt: new Date(now - 13500)
    },
    {
      schoolId: otherSchool._id, actorType: 'admin', actorId: directorId,
      action: 'other_school_event', targetType: 'student', targetId: 'STU9999',
      details: { private: 'other school' }, createdAt: new Date(now - 14000)
    }
  ]);
}

function responseJson(res) {
  return JSON.stringify(res.data);
}

async function getAudit(query = '', cookie = director.cookie) {
  return request('GET', `/api/admin/audit${query ? `?${query}` : ''}`, { cookie });
}

test('the audit centre is director-only and school-scoped', async () => {
  const deniedAcademic = await getAudit('', academic.cookie);
  assert.equal(deniedAcademic.status, 403);
  const deniedTeacher = await getAudit('', teacher.cookie);
  assert.equal(deniedTeacher.status, 403);

  const res = await getAudit('limit=100');
  assert.equal(res.status, 200);
  assert.ok(res.data.entries.length >= 10);
  assert.ok(res.data.entries.every((entry) => String(entry.schoolId) === String(ctx.seeded.schoolId)));
  assert.ok(!res.data.entries.some((entry) => entry.action === 'other_school_event'));
  assert.equal(res.data.total, res.data.entries.length);
});

test('read-only activity is filtered separately and repeated report views are preserved', async () => {
  const all = await getAudit('limit=100');
  const proctorViews = all.data.entries.filter((entry) => entry.action === 'proctor_report_view');
  assert.equal(proctorViews.length, 3, 'three genuine view events must not be collapsed');
  assert.ok(proctorViews.every((entry) => entry.classification === 'read'));

  const reads = await getAudit('classification=read&limit=100');
  assert.equal(reads.status, 200);
  assert.ok(reads.data.entries.some((entry) => entry.action === 'proctor_report_view'));
  assert.ok(reads.data.entries.every((entry) => entry.classification === 'read'));
  assert.equal(reads.data.entries.filter((entry) => entry.action === 'proctor_report_view').length, 3);

  const changes = await getAudit('classification=change&limit=100');
  assert.ok(changes.data.entries.length > 0);
  assert.ok(!changes.data.entries.some((entry) => entry.action === 'proctor_report_view'));
  assert.ok(!changes.data.entries.some((entry) => entry.classification === 'read'));
});

test('summary counts and facets reflect the selected period and real records', async () => {
  const res = await getAudit('days=7&limit=10');
  assert.equal(res.status, 200);
  assert.equal(res.data.summary.total, 14);
  assert.equal(res.data.summary.reads, 5);
  assert.equal(res.data.summary.denied, 2);
  assert.equal(res.data.summary.ai, 2);
  assert.equal(res.data.summary.accounts, 2);
  assert.equal(res.data.summary.changes, 7);

  const proctorAction = res.data.actions.find((option) => option.value === 'proctor_report_view');
  assert.ok(proctorAction);
  assert.equal(proctorAction.count, 3);
  assert.equal(proctorAction.category, 'read');

  const studentCategory = res.data.categories.find((option) => option.value === 'students');
  assert.ok(studentCategory);
  assert.ok(studentCategory.count >= 1);

  const directorActor = res.data.actors.find((option) => option.value === `staff:${ctx.seeded.directorId}`);
  assert.ok(directorActor, 'the director is available as an actor facet');
  assert.equal(directorActor.label, 'Test Director');
  assert.equal(directorActor.role, 'Director');
});

test('pagination, actor, category, action and text search work together', async () => {
  const pageOne = await getAudit('days=7&limit=10&page=1');
  const pageTwo = await getAudit('days=7&limit=10&page=2');
  assert.equal(pageOne.status, 200);
  assert.equal(pageTwo.status, 200);
  assert.equal(pageOne.data.page, 1);
  assert.equal(pageTwo.data.page, 2);
  assert.equal(pageOne.data.entries.length, 10);
  assert.equal(pageTwo.data.entries.length, 4);
  assert.equal(pageOne.data.total, 14);
  assert.equal(pageOne.data.pages, 2);
  assert.notEqual(pageOne.data.entries[0]._id, pageTwo.data.entries[0]._id);

  const parentOnly = await getAudit('actor=type:parent&limit=100');
  assert.equal(parentOnly.status, 200);
  assert.equal(parentOnly.data.entries.length, 1);
  assert.equal(parentOnly.data.entries[0].actorName, 'Family member');
  assert.equal(parentOnly.data.entries[0].actorRole, '');

  const specificActor = await getAudit(`actor=staff:${ctx.seeded.directorId}&limit=100`);
  assert.ok(specificActor.data.entries.length > 3);
  assert.ok(specificActor.data.entries.every((entry) => entry.actorName === 'Test Director'));

  const accountCategory = await getAudit('category=accounts&limit=100');
  assert.equal(accountCategory.status, 200);
  assert.ok(accountCategory.data.entries.length >= 2);
  assert.ok(accountCategory.data.entries.every((entry) => entry.category === 'accounts'));

  // The category count and the rows it returns must describe the same set.
  const readCategory = await getAudit('category=read&limit=100');
  assert.equal(readCategory.status, 200);
  assert.equal(readCategory.data.entries.length, 3);
  assert.ok(readCategory.data.entries.every((entry) => entry.category === 'read'));
  assert.equal(readCategory.data.categories.find((option) => option.value === 'read').count, 3);

  const otherCategory = await getAudit('category=other&limit=100');
  assert.equal(otherCategory.status, 200);
  assert.ok(otherCategory.data.entries.some((entry) => entry.action === 'meal_served'));
  assert.ok(otherCategory.data.entries.every((entry) => entry.category === 'other'));

  const proctorAction = await getAudit('action=proctor_report_view&limit=100');
  assert.equal(proctorAction.data.entries.length, 3);

  const searched = await getAudit('q=proctor&limit=100');
  assert.equal(searched.data.entries.length, 3);

  const namedActor = await getAudit('q=Test%20Director&limit=100');
  assert.ok(namedActor.data.entries.length > 3);
  assert.ok(namedActor.data.entries.every((entry) => entry.actorName === 'Test Director'));

  const categorySearch = await getAudit('q=Students&limit=100');
  assert.ok(categorySearch.data.entries.some((entry) => entry.category === 'students'));
});

test('nested credentials and unnecessary identifiers never reach the browser', async () => {
  const res = await getAudit('limit=100');
  const json = responseJson(res);
  for (const forbidden of [
    'parent-login', 'plain-text', 'session-token', 'nested-secret',
    'hidden-token', 'hidden-password', 'Show my private marks', 'Delete all marks'
  ]) {
    assert.equal(json.includes(forbidden), false, `${forbidden} must not be returned`);
  }
  assert.equal(json.includes('[object Object]'), false);

  const registration = res.data.entries.find((entry) => entry.action === 'registration_approve');
  assert.ok(registration);
  assert.equal(registration.targetId, '');
  assert.equal(registration.details.parentUsername, undefined);
  assert.equal(registration.details.studentId, undefined);
  assert.equal(registration.details.password, undefined);
  assert.equal(registration.details.token, undefined);
  assert.equal(registration.details.nested.safe, 'kept');
  assert.ok(registration.detailFields.some((field) => field.label === 'Nested safe' && field.value === 'kept'));

  const parent = res.data.entries.find((entry) => entry.action === 'profile_update');
  assert.ok(parent);
  assert.equal(parent.targetId, '');
  assert.equal(JSON.stringify(parent).includes('parent-login'), false);

  const update = res.data.entries.find((entry) => entry.action === 'teacher_update');
  assert.ok(update);
  assert.equal(update.passwordReset, true);
  assert.equal(update.details.password, undefined);
  assert.ok(update.changes.some((change) => change.field === 'Role' && change.before === 'subject_teacher' && change.after === 'homeroom_teacher'));

  const studentUpdate = res.data.entries.find((entry) => entry.action === 'student_update');
  assert.ok(studentUpdate);
  assert.equal(studentUpdate.targetId, '', 'a student id must not be returned as a target reference');
  assert.equal(studentUpdate.targetName, 'Test Student');
  assert.ok(studentUpdate.changes.some((change) => change.field === 'Section' && change.before === 'B' && change.after === 'A'));
  assert.ok(studentUpdate.detailFields.every((field) => typeof field.value === 'string'));
});

test('unknown event types fall back to a readable, safe category', async () => {
  const res = await getAudit('limit=100');
  const future = res.data.entries.find((entry) => entry.action === 'future_report_view');
  assert.ok(future);
  assert.equal(future.actionLabel, 'Future report view');
  assert.equal(future.classification, 'read');
  assert.equal(future.category, 'other');
  assert.ok(future.summary.length > 10);
  assert.equal(future.details.nested.token, undefined);
  assert.equal(future.details.nested.safe, 'visible');

  const mystery = res.data.entries.find((entry) => entry.action === 'future_mystery_change');
  assert.ok(mystery);
  assert.equal(mystery.actionLabel, 'Future mystery change');
  assert.equal(mystery.classification, 'change');
  assert.equal(mystery.details.password, undefined);
  assert.equal(mystery.details.nested.token, undefined);
  assert.equal(mystery.details.safe, 'visible');
});

test('date validation and unsupported filters fail safely', async () => {
  const badCategory = await getAudit('category=not-a-category');
  assert.equal(badCategory.status, 400);

  const badClassification = await getAudit('classification=everything');
  assert.equal(badClassification.status, 400);

  const badAction = await getAudit('action=not%20valid!');
  assert.equal(badAction.status, 400);

  const badActor = await getAudit('actor=staff:not-an-object-id');
  assert.equal(badActor.status, 400);

  const badRange = await getAudit('from=2026-10-20T00:00:00.000Z&to=2026-10-01T00:00:00.000Z');
  assert.equal(badRange.status, 400);

  const badDays = await getAudit('days=999');
  assert.equal(badDays.status, 400);

  const clampedPage = await getAudit('days=7&limit=10&page=999');
  assert.equal(clampedPage.status, 200);
  assert.equal(clampedPage.data.page, 2);
  assert.equal(clampedPage.data.entries.length, 4);

  const invalidLimit = await getAudit('limit=999');
  assert.equal(invalidLimit.status, 200);
  assert.equal(invalidLimit.data.limit, 25);
});
