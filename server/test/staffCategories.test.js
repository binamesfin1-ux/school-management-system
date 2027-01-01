const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, closeServer, request, login } = require('./helpers');
const { PERMISSIONS } = require('../src/auth/permissions');

// Staff-category access management. These tests pin the redesigned page's
// server contract: the capability catalogue is complete and human-readable,
// unknown or restricted grants are refused, membership is school-scoped and
// real audit events are returned, and no one can add access to their own
// account through a category.

let ctx;
let director;
let academic;
const usernames = [];
const categoryIds = [];

function uniqueName(prefix) {
  const name = `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
  usernames.push(name);
  return name;
}

async function createWorker(overrides = {}) {
  const username = uniqueName('sc');
  const res = await request('POST', '/api/admin/teachers', {
    cookie: director.cookie,
    body: {
      username,
      fullName: overrides.fullName || 'Category Test Worker',
      password: 'pass1234',
      role: 'subject_teacher',
      ...overrides
    }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data.teacher;
}

async function createCategory(overrides = {}) {
  const name = overrides.name || `Category ${Math.random().toString(36).slice(2, 8)}`;
  const res = await request('POST', '/api/admin/staff-categories', {
    cookie: director.cookie,
    body: { name, ...overrides }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  categoryIds.push(res.data.category._id);
  return res.data.category;
}

before(async () => {
  ctx = await startServer();
  director = await login('admin', { schoolId: ctx.seeded.schoolId });
  academic = await login('academics', { schoolId: ctx.seeded.schoolId });
});

after(async () => {
  const { Admin, StaffCategory, TeacherAssignment } = require('../src/models');
  const workers = await Admin.find({ username: { $in: usernames } }).select('_id');
  const ids = workers.map((worker) => worker._id);
  if (ids.length) await TeacherAssignment.deleteMany({ adminId: { $in: ids } });
  await Admin.deleteMany({ username: { $in: usernames } });
  // The self-assignment test changes the seeded director's category. Reset every
  // membership pointing at a test category before removing those categories so
  // later test files do not inherit a stale categoryId.
  await Admin.updateMany(
    { schoolId: ctx.seeded.schoolId, categoryId: { $in: categoryIds } },
    { $set: { categoryId: null } }
  );
  await StaffCategory.deleteMany({ _id: { $in: categoryIds } });
  await closeServer();
});

test('the permission catalogue describes every key and marks restricted grants', async () => {
  const res = await request('GET', '/api/admin/staff-categories/permission-catalog', { cookie: director.cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.ok(Array.isArray(res.data.groups));
  assert.ok(Array.isArray(res.data.presets));
  assert.ok(Array.isArray(res.data.icons));
  assert.ok(Array.isArray(res.data.colors));

  const catalogued = new Set(res.data.groups.flatMap((group) => group.capabilities.map((capability) => capability.key)));
  assert.equal(catalogued.size, Object.keys(PERMISSIONS).length, 'every permission has exactly one catalogue row');
  for (const key of Object.values(PERMISSIONS)) {
    assert.ok(catalogued.has(key), `missing catalogue entry for ${key}`);
  }

  const all = res.data.groups.flatMap((group) => group.capabilities);
  const restricted = new Set(res.data.restricted.map((item) => item.key));
  assert.ok(restricted.has(PERMISSIONS.AUDIT_VIEW));
  assert.ok(restricted.has(PERMISSIONS.TEACHERS_MANAGE));
  for (const capability of all) {
    assert.equal(typeof capability.label, 'string');
    assert.ok(capability.label.length > 3);
    assert.equal(typeof capability.description, 'string');
    assert.ok(capability.description.length > 10);
    if (capability.restricted) {
      assert.ok(capability.restrictedReason.length > 20);
      assert.equal(restricted.has(capability.key), true);
    }
  }
  for (const preset of res.data.presets) {
    assert.ok(Array.isArray(preset.permissions));
    for (const permission of preset.permissions) {
      assert.ok(catalogued.has(permission), `preset ${preset.key} contains an unknown key`);
      assert.equal(restricted.has(permission), false, `preset ${preset.key} contains a restricted grant`);
    }
  }
});

test('unknown and restricted capabilities are rejected at creation', async () => {
  const unknown = await request('POST', '/api/admin/staff-categories', {
    cookie: director.cookie,
    body: { name: `Unknown ${Math.random().toString(36).slice(2, 8)}`, permissions: ['not.a.real.capability'] }
  });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.data.code, 'unknown_permission');

  const restricted = await request('POST', '/api/admin/staff-categories', {
    cookie: director.cookie,
    body: { name: `Restricted ${Math.random().toString(36).slice(2, 8)}`, permissions: [PERMISSIONS.AUDIT_VIEW] }
  });
  assert.equal(restricted.status, 400);
  assert.equal(restricted.data.code, 'restricted_permission');
  assert.match(restricted.data.error, /Audit|audit/);
});

test('category list and detail expose real membership and recorded activity', async () => {
  const category = await createCategory({
    icon: 'grad',
    color: 'teal',
    permissions: [PERMISSIONS.ATTENDANCE_REPORT, PERMISSIONS.REPORTS_VIEW]
  });
  assert.equal(category.icon, 'grad');
  assert.equal(category.color, 'teal');
  assert.ok(category.permissions.includes(PERMISSIONS.ATTENDANCE_REPORT));

  const worker = await createWorker({ fullName: 'Category Member', department: 'Science' });
  const assigned = await request('PUT', `/api/admin/staff/${worker._id}/category`, {
    cookie: director.cookie,
    body: { categoryId: category._id }
  });
  assert.equal(assigned.status, 200, JSON.stringify(assigned.data));
  assert.equal(String(assigned.data.teacher.categoryId), String(category._id));
  assert.ok(!/passwordHash|resetToken|resetTokenExpiry/.test(JSON.stringify(assigned.data)));

  const list = await request('GET', '/api/admin/staff-categories', { cookie: director.cookie });
  assert.equal(list.status, 200, JSON.stringify(list.data));
  const listed = list.data.categories.find((item) => String(item._id) === String(category._id));
  assert.ok(listed);
  assert.equal(listed.memberCount, 1);

  const detail = await request('GET', `/api/admin/staff-categories/${category._id}`, { cookie: director.cookie });
  assert.equal(detail.status, 200, JSON.stringify(detail.data));
  assert.equal(detail.data.category.memberCount, 1);
  assert.equal(detail.data.members.length, 1);
  assert.equal(detail.data.members[0].username, worker.username);
  assert.equal(detail.data.members[0].department, 'Science');
  const assignEvent = detail.data.activity.find((entry) => entry.action === 'staff_category_assign');
  assert.ok(assignEvent, 'membership change appears in the category activity');
  assert.equal(String(assignEvent.details.categoryId), String(category._id));
  assert.ok(!/passwordHash|resetToken|resetTokenExpiry/.test(JSON.stringify(detail.data)));
});

test('staff edit form also records membership in category activity', async () => {
  const category = await createCategory({ permissions: [] });
  const worker = await createWorker({ role: 'subject_teacher' });

  const updated = await request('PUT', `/api/admin/teachers/${worker._id}`, {
    cookie: director.cookie,
    body: { categoryId: category._id }
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.data));
  assert.equal(String(updated.data.teacher.categoryId), String(category._id));

  const detail = await request('GET', `/api/admin/staff-categories/${category._id}`, { cookie: director.cookie });
  assert.equal(detail.status, 200, JSON.stringify(detail.data));
  const assignEvent = detail.data.activity.find((entry) => entry.action === 'staff_category_assign');
  assert.ok(assignEvent, 'staff-form membership edit appears in category activity');
  assert.equal(String(assignEvent.details.categoryId), String(category._id));
  assert.match(assignEvent.details.fullName, /Category Test Worker|Category/);
});

test('the academic coordinator can assign teachers but cannot define categories', async () => {
  const category = await createCategory({ permissions: [] });
  const worker = await createWorker({ role: 'subject_teacher' });

  const assigned = await request('PUT', `/api/admin/staff/${worker._id}/category`, {
    cookie: academic.cookie,
    body: { categoryId: category._id }
  });
  assert.equal(assigned.status, 200, JSON.stringify(assigned.data));

  const createAttempt = await request('POST', '/api/admin/staff-categories', {
    cookie: academic.cookie,
    body: { name: `Academic Attempt ${Math.random().toString(36).slice(2, 8)}` }
  });
  assert.equal(createAttempt.status, 403);

  const detail = await request('GET', `/api/admin/staff-categories/${category._id}`, { cookie: academic.cookie });
  assert.equal(detail.status, 200, JSON.stringify(detail.data));
  assert.equal(detail.data.members.length, 1);
});

test('restricted legacy grants are grandfathered but cannot be delegated to new members', async () => {
  const { StaffCategory } = require('../src/models');
  const legacy = await StaffCategory.create({
    schoolId: ctx.seeded.schoolId,
    name: `Legacy ${Math.random().toString(36).slice(2, 8)}`,
    description: 'Predates the restricted-grant rule.',
    permissions: [PERMISSIONS.AUDIT_VIEW],
    createdBy: String(director.data.admin.admin_id)
  });
  categoryIds.push(String(legacy._id));
  const worker = await createWorker({ role: 'subject_teacher' });

  const directAssign = await request('PUT', `/api/admin/staff/${worker._id}/category`, {
    cookie: director.cookie,
    body: { categoryId: legacy._id }
  });
  assert.equal(directAssign.status, 400);
  assert.equal(directAssign.data.code, 'restricted_category_assignment');

  const editAssign = await request('PUT', `/api/admin/teachers/${worker._id}`, {
    cookie: director.cookie,
    body: { categoryId: legacy._id }
  });
  assert.equal(editAssign.status, 400);
  assert.equal(editAssign.data.code, 'restricted_category_assignment');

  const createWithLegacy = await request('POST', '/api/admin/teachers', {
    cookie: director.cookie,
    body: {
      username: uniqueName('sc'),
      fullName: 'Legacy Category Worker',
      password: 'pass1234',
      role: 'subject_teacher',
      categoryId: legacy._id
    }
  });
  assert.equal(createWithLegacy.status, 400);
  assert.equal(createWithLegacy.data.code, 'restricted_category_assignment');

  // Editing the name while sending the existing grant back unchanged must not
  // silently strip access from the people who already hold it.
  const rename = await request('PUT', `/api/admin/staff-categories/${legacy._id}`, {
    cookie: director.cookie,
    body: {
      name: `Legacy ${Math.random().toString(36).slice(2, 8)}`,
      permissions: [PERMISSIONS.AUDIT_VIEW]
    }
  });
  assert.equal(rename.status, 200, JSON.stringify(rename.data));
  assert.deepEqual(rename.data.category.permissions, [PERMISSIONS.AUDIT_VIEW]);

  // Deliberately removing the restricted grant lifts the assignment block.
  const remove = await request('PUT', `/api/admin/staff-categories/${legacy._id}`, {
    cookie: director.cookie,
    body: { permissions: [] }
  });
  assert.equal(remove.status, 200, JSON.stringify(remove.data));
  assert.deepEqual(remove.data.category.permissions, []);

  const nowAssign = await request('PUT', `/api/admin/staff/${worker._id}/category`, {
    cookie: director.cookie,
    body: { categoryId: legacy._id }
  });
  assert.equal(nowAssign.status, 200, JSON.stringify(nowAssign.data));
});

test('a director cannot use a category to grant their own account access', async () => {
  const directorId = director.data.admin.admin_id;
  const labelOnly = await createCategory({ permissions: [] });

  // A category with no additional grants is only an organisational label, so
  // self-membership is allowed.
  const selfLabel = await request('PUT', `/api/admin/staff/${directorId}/category`, {
    cookie: director.cookie,
    body: { categoryId: labelOnly._id }
  });
  assert.equal(selfLabel.status, 200, JSON.stringify(selfLabel.data));

  // Adding a capability while the director is a member would escalate their own
  // session, even if that session was minted before the change.
  const escalate = await request('PUT', `/api/admin/staff-categories/${labelOnly._id}`, {
    cookie: director.cookie,
    body: { permissions: [PERMISSIONS.ATTENDANCE_REPORT] }
  });
  assert.equal(escalate.status, 403);
  assert.match(escalate.data.error, /own account/i);

  // Assigning the director to a category that already grants access is blocked.
  const accessCategory = await createCategory({ permissions: [PERMISSIONS.ATTENDANCE_REPORT] });
  const selfGrant = await request('PUT', `/api/admin/staff/${directorId}/category`, {
    cookie: director.cookie,
    body: { categoryId: accessCategory._id }
  });
  assert.equal(selfGrant.status, 400);
  assert.match(selfGrant.data.error, /additional access/i);
});
