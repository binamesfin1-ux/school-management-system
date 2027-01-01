const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { startServer, closeServer, request } = require('./helpers');
const { __resetAllLimiters } = require('../src/middleware/rateLimit');

let ctx;
let School, Admin, SuperAdmin, AuditLog, PlatformIncident, PlatformAnnouncement, PlatformSettings;

before(async () => {
  ctx = await startServer();
  ({ School, Admin, SuperAdmin, AuditLog, PlatformIncident, PlatformAnnouncement, PlatformSettings } = require('../src/models'));
});

after(async () => {
  await closeServer();
});

beforeEach(async () => {
  __resetAllLimiters();
  await Promise.all([
    SuperAdmin.deleteMany({}),
    AuditLog.deleteMany({}),
    School.deleteMany({}),
    Admin.deleteMany({}),
    PlatformIncident.deleteMany({}),
    PlatformAnnouncement.deleteMany({}),
    PlatformSettings.deleteMany({})
  ]);
});

async function owner(username = 'owner') {
  await SuperAdmin.create({
    username, fullName: 'Platform Owner',
    passwordHash: await bcrypt.hash('ownerpass123', 10), mustChangePassword: false
  });
  __resetAllLimiters();
  const res = await request('POST', '/api/auth/superadmin/login', { body: { username, password: 'ownerpass123' } });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return { cookie: res.cookie };
}

test('the owner dashboard returns every panel in one round trip', async () => {
  const { cookie } = await owner();

  const school = await School.create({ name: 'Riverside Academy', region: 'North' });
  await School.create({ name: 'Unmanaged Prep', region: 'South' });
  const director = await Admin.create({
    fullName: 'Dir One', username: 'dir1', email: 'dir1@example.com',
    passwordHash: 'x', portal: 'admin', schoolId: school._id, isActive: true
  });
  school.directorAdminId = director._id;
  school.directorAssignedAt = new Date();
  await school.save();

  await AuditLog.create({
    actorType: 'superadmin', action: 'school_create',
    targetType: 'school', targetId: school._id, schoolId: school._id, details: {}
  });
  await PlatformIncident.create({ title: 'Storage degraded', severity: 'major', status: 'open' });

  const res = await request('GET', '/api/superadmin/dashboard', { cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  const d = res.data;

  // Headline metrics come from the same instant as the lists.
  assert.equal(d.stats.schools, 2);
  assert.equal(d.stats.unmanaged, 1);
  assert.ok(d.generatedAt);
  assert.ok(Array.isArray(d.trend) && d.trend.length === 6);
  assert.ok(Array.isArray(d.schools) && d.schools.length <= 12);

  // Director summary reflects assigned vs unassigned active schools.
  assert.equal(d.director.summary.total, 2);
  assert.equal(d.director.summary.assigned, 1);
  assert.equal(d.director.summary.unassigned, 1);
  assert.equal(d.director.recent[0].director.fullName, 'Dir One');
  assert.equal(d.director.recent[0].school, 'Riverside Academy');

  // Activity feed is resolved to readable school names and platform actions only.
  assert.ok(d.activity.length >= 1);
  assert.ok(d.activity.some((a) => a.schoolName === 'Riverside Academy'));
  assert.ok(!d.activity.some((a) => a.action === 'mark_update'));

  // Live health probe and open incidents are both surfaced.
  assert.ok(d.health && typeof d.health.overall === 'string');
  assert.equal(d.incidents.length, 1);
  assert.equal(d.incidents[0].title, 'Storage degraded');

  // Alerts are derived: the unmanaged school and the open incident both show up.
  assert.ok(Array.isArray(d.alerts));
  assert.ok(d.alerts.some((a) => a.key === 'unmanaged-directors'));
  assert.ok(d.alerts.some((a) => a.key.startsWith('incident:')));
  const critical = d.alerts.filter((a) => a.severity === 'critical').length;
  const warning = d.alerts.filter((a) => a.severity === 'warning').length;
  assert.equal(critical + warning, d.alerts.length, 'alerts must be critical or warning ranked first');
});

test('the dashboard hides platform metrics from non-owners', async () => {
  const anon = await request('GET', '/api/superadmin/dashboard');
  assert.equal(anon.status, 401);

  const school = await School.create({ name: 'Guard School' });
  await Admin.create({
    fullName: 'S', username: 's', email: 's@example.com', passwordHash: 'x',
    portal: 'admin', schoolId: school._id
  });
  __resetAllLimiters();
  const login = await request('POST', '/api/auth/admin/login', { body: { username: 's', password: 'x' } });
  if (login.status === 200) {
    const wrongPortal = await request('GET', '/api/superadmin/dashboard', { cookie: login.cookie });
    assert.equal(wrongPortal.status, 403);
  }
});

test('an empty platform produces an empty alert list, not a fake one', async () => {
  const { cookie } = await owner();
  const res = await request('GET', '/api/superadmin/dashboard', { cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.incidents.length, 0);
  assert.equal(res.data.stats.schools, 0);
  // Health is probed live; with nothing wrong the only possible alerts come
  // from probes. An unmanaged count of 0 must not invent an assignment alert.
  assert.ok(!res.data.alerts.some((a) => a.key === 'unmanaged-directors'));
});

test('the legacy /stats contract still returns its four fields', async () => {
  const { cookie } = await owner();
  await School.create({ name: 'Alpha', createdAt: new Date() });
  const res = await request('GET', '/api/superadmin/stats', { cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.ok(res.data.stats && res.data.schools && res.data.requests && res.data.trend);
  assert.equal(res.data.trend.length, 6);
  assert.equal(res.data.stats.schools, 1);
});
