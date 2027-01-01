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
  const doc = await SuperAdmin.create({
    username, fullName: 'Platform Owner',
    passwordHash: await bcrypt.hash('ownerpass123', 10), mustChangePassword: false
  });
  __resetAllLimiters();
  const res = await request('POST', '/api/auth/superadmin/login', { body: { username, password: 'ownerpass123' } });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return { doc, cookie: res.cookie };
}

async function makeSchool(name = 'Riverside', extra = {}) {
  return School.create({ name, ...extra });
}

// ---------- School Registry ----------

test('the registry searches, filters and paginates', async () => {
  const { cookie } = await owner();
  await makeSchool('Alpha High', { region: 'North' });
  await makeSchool('Beta High', { region: 'South' });
  await School.create({ name: 'Gamma High', region: 'North', suspended: true });

  const all = await request('GET', '/api/superadmin/schools', { cookie });
  assert.equal(all.status, 200, JSON.stringify(all.data));
  assert.equal(all.data.total, 3);
  assert.ok(Array.isArray(all.data.regions) && all.data.regions.includes('North'));

  const search = await request('GET', '/api/superadmin/schools?q=Alpha', { cookie });
  assert.equal(search.data.total, 1);
  assert.equal(search.data.schools[0].name, 'Alpha High');

  const suspended = await request('GET', '/api/superadmin/schools?status=suspended', { cookie });
  assert.equal(suspended.data.total, 1);
  assert.equal(suspended.data.schools[0].name, 'Gamma High');

  const region = await request('GET', '/api/superadmin/schools?region=North', { cookie });
  assert.equal(region.data.total, 2);

  const paged = await request('GET', '/api/superadmin/schools?page=1&pageSize=2&sort=name&order=asc', { cookie });
  assert.equal(paged.data.schools.length, 2);
  assert.equal(paged.data.pages, 2);
  assert.equal(paged.data.schools[0].name, 'Alpha High');
});

test('a school is created with registration details and a unique code', async () => {
  const { cookie } = await owner();
  const created = await request('POST', '/api/superadmin/schools', {
    cookie,
    body: {
      name: 'Greenwood Academy', code: 'GWA-01', region: 'East',
      contactName: 'Jane Doe', contactEmail: 'jane@example.com', contactPhone: '+251900000000',
      address: '1 Main St', notes: 'Onboarded via pilot'
    }
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.school.code, 'GWA-01');
  assert.equal(created.data.school.region, 'East');
  assert.equal(created.data.school.contactName, 'Jane Doe');

  const dup = await request('POST', '/api/superadmin/schools', {
    cookie, body: { name: 'Copycat', code: 'GWA-01' }
  });
  assert.equal(dup.status, 409, JSON.stringify(dup.data));
});

test('a school with no code given still gets one', async () => {
  const { cookie } = await owner();
  const created = await request('POST', '/api/superadmin/schools', { cookie, body: { name: 'Codeless' } });
  assert.equal(created.status, 200);
  assert.match(created.data.school.code, /^SCH-/);
});

test('registration details can be edited and the change is audited', async () => {
  const { cookie } = await owner();
  const school = await makeSchool('Editable');

  const res = await request('PATCH', `/api/superadmin/schools/${school._id}`, {
    cookie, body: { contactEmail: 'new@example.com', region: 'West' }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.school.contactEmail, 'new@example.com');
  assert.equal(res.data.school.region, 'West');

  const audit = await request('GET', '/api/superadmin/audit?action=school_update', { cookie });
  assert.equal(audit.data.entries.length, 1);
});

test('a school is archived and restored without deleting its records', async () => {
  const { cookie } = await owner();
  const school = await makeSchool('Archivable');

  assert.equal((await request('POST', `/api/superadmin/schools/${school._id}/archive`, { cookie, body: { reason: 'closed' } })).status, 200);
  let detail = await request('GET', `/api/superadmin/schools/${school._id}`, { cookie });
  assert.equal(detail.data.school.status, 'archived');

  assert.equal((await request('POST', `/api/superadmin/schools/${school._id}/unarchive`, { cookie })).status, 200);
  detail = await request('GET', `/api/superadmin/schools/${school._id}`, { cookie });
  assert.equal(detail.data.school.status, 'unmanaged');
});

// ---------- Director Assignment ----------

async function seedStaff(school, username, role = 'admin') {
  return Admin.create({
    schoolId: school._id, username, fullName: username,
    passwordHash: 'x', role
  });
}

test('assigning a director makes an unmanaged school active and records history', async () => {
  const { cookie } = await owner();
  const school = await makeSchool('Needs Director');
  const staff = await seedStaff(school, 'd1');

  const candidates = await request('GET', `/api/superadmin/schools/${school._id}/candidates`, { cookie });
  assert.equal(candidates.status, 200);
  assert.equal(candidates.data.candidates.length, 1);
  assert.equal(candidates.data.current, null);

  const res = await request('POST', `/api/superadmin/schools/${school._id}/director`, {
    cookie, body: { adminId: String(staff._id), reason: 'Initial appointment' }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));

  const detail = await request('GET', `/api/superadmin/schools/${school._id}`, { cookie });
  assert.equal(detail.data.school.director.username, 'd1');
  assert.equal(detail.data.school.status, 'active');
  assert.equal(detail.data.school.directorHistory.length, 1);
  assert.equal(detail.data.school.directorHistory[0].endedAt, null);

  const audit = await request('GET', '/api/superadmin/audit?action=director_assign', { cookie });
  assert.equal(audit.data.entries.length, 1);
});

test('replacing the director deactivates the previous account and closes their history', async () => {
  const { cookie } = await owner();
  const school = await makeSchool('Replaceable');
  const first = await seedStaff(school, 'first');
  const second = await seedStaff(school, 'second');

  await request('POST', `/api/superadmin/schools/${school._id}/director`, { cookie, body: { adminId: String(first._id) } });
  const res = await request('POST', `/api/superadmin/schools/${school._id}/director`, {
    cookie, body: { adminId: String(second._id), reason: 'Handover' }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));

  const updatedFirst = await Admin.findById(first._id);
  assert.equal(updatedFirst.isActive, false, 'previous director must be switched off');

  const detail = await request('GET', `/api/superadmin/schools/${school._id}`, { cookie });
  assert.equal(detail.data.school.director.username, 'second');
  assert.equal(detail.data.school.directorHistory.length, 2);
  const old = detail.data.school.directorHistory.find((h) => String(h.adminId) === String(first._id));
  assert.ok(old.endedAt, 'the old assignment must be closed');
});

test('keepPrevious promotes a co-director without switching the incumbent off', async () => {
  const { cookie } = await owner();
  const school = await makeSchool('CoDirectors');
  const first = await seedStaff(school, 'keepA');
  const second = await seedStaff(school, 'keepB');
  await request('POST', `/api/superadmin/schools/${school._id}/director`, { cookie, body: { adminId: String(first._id) } });
  await request('POST', `/api/superadmin/schools/${school._id}/director`, {
    cookie, body: { adminId: String(second._id), keepPrevious: true }
  });

  const stillActive = await Admin.findById(first._id);
  assert.equal(stillActive.isActive, true);
});

test('removing the director leaves the school unmanaged without deleting the account', async () => {
  const { cookie } = await owner();
  const school = await makeSchool('Removable');
  const staff = await seedStaff(school, 'removable');
  await request('POST', `/api/superadmin/schools/${school._id}/director`, { cookie, body: { adminId: String(staff._id) } });

  const res = await request('DELETE', `/api/superadmin/schools/${school._id}/director`, { cookie, body: { reason: 'resigned' } });
  assert.equal(res.status, 200, JSON.stringify(res.data));

  const detail = await request('GET', `/api/superadmin/schools/${school._id}`, { cookie });
  assert.equal(detail.data.school.director, null);
  assert.equal(detail.data.school.status, 'unmanaged');
  assert.ok(await Admin.findById(staff._id), 'account is kept');
});

test('the assignment center summarises assigned and unassigned schools', async () => {
  const { cookie } = await owner();
  const managed = await makeSchool('Managed');
  await makeSchool('Unmanaged');
  const staff = await seedStaff(managed, 'mg');
  await request('POST', `/api/superadmin/schools/${managed._id}/director`, { cookie, body: { adminId: String(staff._id) } });

  const res = await request('GET', '/api/superadmin/directors', { cookie });
  assert.equal(res.status, 200);
  assert.equal(res.data.summary.total, 2);
  assert.equal(res.data.summary.assigned, 1);
  assert.equal(res.data.summary.unassigned, 1);
});

// ---------- Health & Integrations ----------

test('platform health reports every component with an honest status', async () => {
  const { cookie } = await owner();
  const res = await request('GET', '/api/superadmin/health', { cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  const keys = res.data.components.map((c) => c.key);
  for (const k of ['database', 'ai', 'storage', 'email', 'scheduler', 'frontend']) {
    assert.ok(keys.includes(k), `missing component ${k}`);
  }
  const vocabulary = ['operational', 'degraded', 'unavailable', 'not_configured', 'unknown'];
  assert.ok(res.data.components.every((c) => vocabulary.includes(c.status)), 'status outside the vocabulary');
  assert.equal(res.data.components.find((c) => c.key === 'database').status, 'operational');
  // Email is only 'operational' if the credentials actually round-trip; a merely
  // configured-but-broken SMTP must never be reported as working.
  const email = res.data.components.find((c) => c.key === 'email');
  assert.ok(['operational', 'degraded', 'unavailable', 'not_configured'].includes(email.status));
  assert.equal(res.data.components.find((c) => c.key === 'frontend').status, 'unknown');
});

test('integration status names the AI provider without leaking secrets', async () => {
  const { cookie } = await owner();
  const res = await request('GET', '/api/superadmin/integrations', { cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.ok(['ollama', 'openai'].includes(res.data.ai.provider));
  assert.equal(res.data.database.engine, 'mongodb');
  assert.equal(typeof res.data.email.configured, 'boolean');
});

// ---------- Platform Settings ----------

test('platform settings can be read and updated, and the change is recorded', async () => {
  const { cookie } = await owner();
  const initial = await request('GET', '/api/superadmin/settings', { cookie });
  assert.equal(initial.status, 200);
  assert.equal(initial.data.settings.siteName, 'EduOS');

  const updated = await request('PUT', '/api/superadmin/settings', {
    cookie,
    body: { siteName: 'Acme Schools', supportEmail: 'help@acme.test', maintenance: { enabled: true, message: 'Upgrading' } }
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.data));
  assert.equal(updated.data.settings.siteName, 'Acme Schools');
  assert.equal(updated.data.settings.maintenance.enabled, true);

  const history = await request('GET', '/api/superadmin/config-history', { cookie });
  assert.ok(history.data.entries.length >= 1);
  assert.equal(history.data.entries[0].action, 'platform_settings_update');
});

// ---------- Incidents ----------

test('incidents are created, resolved and deleted by the owner', async () => {
  const { cookie } = await owner();
  const created = await request('POST', '/api/superadmin/incidents', {
    cookie, body: { title: 'Ollama down', severity: 'major', component: 'ai' }
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const id = created.data.incident._id;

  const listed = await request('GET', '/api/superadmin/incidents?status=open', { cookie });
  assert.equal(listed.data.incidents.length, 1);

  const resolved = await request('PATCH', `/api/superadmin/incidents/${id}`, { cookie, body: { status: 'resolved' } });
  assert.equal(resolved.data.incident.status, 'resolved');
  assert.ok(resolved.data.incident.resolvedAt);

  assert.equal((await request('DELETE', `/api/superadmin/incidents/${id}`, { cookie })).status, 200);
  assert.equal(await PlatformIncident.countDocuments({}), 0);
});

// ---------- Announcements ----------

test('announcements move from draft to published', async () => {
  const { cookie } = await owner();
  const created = await request('POST', '/api/superadmin/announcements', {
    cookie, body: { title: 'Planned maintenance', body: 'Saturday 2am', audience: 'directors' }
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.announcement.status, 'draft');
  assert.equal(created.data.announcement.publishedAt, null);

  const id = created.data.announcement._id;
  const published = await request('PATCH', `/api/superadmin/announcements/${id}`, { cookie, body: { status: 'published' } });
  assert.equal(published.data.announcement.status, 'published');
  assert.ok(published.data.announcement.publishedAt);

  assert.equal((await request('DELETE', `/api/superadmin/announcements/${id}`, { cookie })).status, 200);
});

// ---------- Platform Accounts ----------

test('the owner can add and manage additional owner accounts', async () => {
  const { cookie } = await owner('primary');

  const listed = await request('GET', '/api/superadmin/accounts', { cookie });
  assert.equal(listed.data.accounts.length, 1);
  assert.equal(listed.data.accounts[0].passwordHash, undefined, 'hashes must never leave the server');
  assert.ok(listed.data.me);

  const created = await request('POST', '/api/superadmin/accounts', {
    cookie, body: { username: 'second', fullName: 'Second Owner', password: 'secondpass1', email: 's@example.com' }
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const secondId = created.data.account._id;

  const patched = await request('PATCH', `/api/superadmin/accounts/${secondId}`, { cookie, body: { fullName: 'Renamed' } });
  assert.equal(patched.data.account.fullName, 'Renamed');

  const reset = await request('POST', `/api/superadmin/accounts/${secondId}/reset-password`, { cookie });
  assert.equal(reset.status, 200);
  assert.equal(typeof reset.data.temporaryPassword, 'string');
  assert.ok(reset.data.temporaryPassword.length >= 8);
  const second = await SuperAdmin.findById(secondId);
  assert.equal(second.mustChangePassword, true);

  assert.equal((await request('DELETE', `/api/superadmin/accounts/${secondId}`, { cookie })).status, 200);
});

test('an owner cannot delete their own account', async () => {
  const { cookie } = await owner('solo');
  const listed = await request('GET', '/api/superadmin/accounts', { cookie });
  const me = listed.data.me;
  const res = await request('DELETE', `/api/superadmin/accounts/${me}`, { cookie });
  assert.equal(res.status, 400, JSON.stringify(res.data));
});

test('the security overview lists owners and recent owner actions', async () => {
  const { cookie } = await owner();
  await request('POST', '/api/superadmin/schools', { cookie, body: { name: 'Sec School' } });

  const res = await request('GET', '/api/superadmin/security', { cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.ownerCount, 1);
  assert.ok(res.data.recentActions.some((a) => a.action === 'school_create'));
});

// ---------- Payments console ----------

test('the owner payments console reads every panel the page loads', async () => {
  const { cookie } = await owner('billing_owner');
  for (const path of [
    '/api/superadmin/analytics',
    '/api/superadmin/subscriptions',
    '/api/superadmin/payments',
    '/api/superadmin/payment-plans',
    '/api/superadmin/overview',
    '/api/superadmin/providers'
  ]) {
    const res = await request('GET', path, { cookie });
    assert.equal(res.status, 200, `${path} -> ${res.status} ${JSON.stringify(res.data)}`);
  }

  const created = await request('POST', '/api/superadmin/payment-plans', {
    cookie, body: { name: 'Console Plan', monthlyFee: 750, graceDays: 5 }
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const plan = created.data.plan;
  assert.equal(plan.name, 'Console Plan');
  assert.equal(plan.monthlyFee, 750);

  const plans = await request('GET', '/api/superadmin/payment-plans', { cookie });
  assert.ok(plans.data.plans.some(p => p.name === 'Console Plan'));

  const removed = await request('DELETE', `/api/superadmin/payment-plans/${plan._id}`, { cookie });
  assert.equal(removed.status, 200, JSON.stringify(removed.data));
  const PaymentPlan = require('../src/models').PaymentPlan;
  await PaymentPlan.deleteMany({ name: 'Console Plan' });
});

// ---------- Separation of the new endpoints ----------

test('the new owner endpoints are closed to school staff and anonymous callers', async () => {
  const school = await makeSchool('Guarded School');
  await Admin.create({
    schoolId: school._id, username: 'guard_dir', fullName: 'Guarded Director',
    passwordHash: await bcrypt.hash('director123', 10), role: 'admin'
  });
  const director = await request('POST', '/api/auth/admin/login', {
    body: { schoolId: String(school._id), username: 'guard_dir', password: 'director123' }
  });
  assert.equal(director.status, 200, JSON.stringify(director.data));

  for (const route of ['/api/superadmin/schools', '/api/superadmin/directors', '/api/superadmin/health',
    '/api/superadmin/settings', '/api/superadmin/incidents', '/api/superadmin/announcements',
    '/api/superadmin/accounts', '/api/superadmin/security']) {
    assert.equal((await request('GET', route, { cookie: director.cookie })).status, 403, `${route} must refuse a director`);
    assert.equal((await request('GET', route)).status, 401, `${route} must refuse anonymous`);
  }
});
