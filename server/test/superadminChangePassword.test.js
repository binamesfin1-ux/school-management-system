const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { startServer, closeServer, request } = require('./helpers');
const { __resetAllLimiters } = require('../src/middleware/rateLimit');

let SuperAdmin;

before(async () => {
  // No seeded fixtures are needed here; each test creates its own owner.
  await startServer();
  ({ SuperAdmin } = require('../src/models'));
});

after(async () => {
  await closeServer();
});

beforeEach(async () => {
  // The login and password budgets are shared across every auth route by
  // design; clear them so these tests are not throttled by production limits.
  __resetAllLimiters();
  await SuperAdmin.deleteMany({ username: /^owner\d/ });
});

async function makeOwner(username, { password = 'IssuedPass123', mustChangePassword = false } = {}) {
  return SuperAdmin.create({
    username,
    passwordHash: await bcrypt.hash(password, 10),
    mustChangePassword
  });
}

async function ownerLogin(username, password) {
  const res = await request('POST', '/api/auth/superadmin/login', { body: { username, password } });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.cookie;
}

// Regression coverage for the Platform Owner change-password flow. The page
// previously only ever sent newPassword, so it could succeed on the forced
// first-login change but could never succeed again afterwards.

test('forced first-login change succeeds without the current password', async () => {
  await makeOwner('owner1', { mustChangePassword: true });
  const cookie = await ownerLogin('owner1', 'IssuedPass123');

  const res = await request('POST', '/api/auth/superadmin/change-password', {
    cookie,
    body: { newPassword: 'BrandNewPass456' }
  });

  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.ok, true);
  assert.equal(res.data.redirect, '/superadmin/dashboard');
  assert.equal(typeof res.data.token, 'string');

  // The flag must be cleared in the database, not just in the new token.
  const stored = await SuperAdmin.findOne({ username: 'owner1' });
  assert.equal(stored.mustChangePassword, false);
  assert.equal(await bcrypt.compare('BrandNewPass456', stored.passwordHash), true);
});

test('a change after the first one requires the correct current password', async () => {
  await makeOwner('owner2', { password: 'CurrentPass123' });
  const cookie = await ownerLogin('owner2', 'CurrentPass123');

  const missing = await request('POST', '/api/auth/superadmin/change-password', {
    cookie,
    body: { newPassword: 'AnotherPass789' }
  });
  assert.equal(missing.status, 400, JSON.stringify(missing.data));
  assert.match(missing.data.error, /current password is required/i);

  const wrong = await request('POST', '/api/auth/superadmin/change-password', {
    cookie,
    body: { currentPassword: 'NotMyPassword', newPassword: 'AnotherPass789' }
  });
  assert.equal(wrong.status, 400, JSON.stringify(wrong.data));
  assert.match(wrong.data.error, /incorrect/i);

  const storedBefore = await SuperAdmin.findOne({ username: 'owner2' });
  assert.equal(await bcrypt.compare('CurrentPass123', storedBefore.passwordHash), true,
    'a rejected attempt must not modify the stored password');

  const res = await request('POST', '/api/auth/superadmin/change-password', {
    cookie,
    body: { currentPassword: 'CurrentPass123', newPassword: 'AnotherPass789' }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.ok, true);
  assert.equal(typeof res.data.token, 'string');

  const stored = await SuperAdmin.findOne({ username: 'owner2' });
  assert.equal(await bcrypt.compare('AnotherPass789', stored.passwordHash), true);
});

test('the issued password stops working once the owner sets a new one', async () => {
  await makeOwner('owner3', { mustChangePassword: true });
  const cookie = await ownerLogin('owner3', 'IssuedPass123');
  await request('POST', '/api/auth/superadmin/change-password', {
    cookie,
    body: { newPassword: 'BrandNewPass456' }
  });

  const reused = await request('POST', '/api/auth/superadmin/login', {
    body: { username: 'owner3', password: 'IssuedPass123' }
  });
  assert.equal(reused.status, 400, 'the issued password must be invalidated');

  const fresh = await request('POST', '/api/auth/superadmin/login', {
    body: { username: 'owner3', password: 'BrandNewPass456' }
  });
  assert.equal(fresh.status, 200);
  assert.equal(fresh.data.redirect, '/superadmin/dashboard',
    'no forced change is required after the first one');
});

test('rejects a new password shorter than 8 characters', async () => {
  await makeOwner('owner4', { mustChangePassword: true });
  const cookie = await ownerLogin('owner4', 'IssuedPass123');

  const res = await request('POST', '/api/auth/superadmin/change-password', {
    cookie,
    body: { newPassword: 'short' }
  });
  assert.equal(res.status, 400, JSON.stringify(res.data));
  assert.match(res.data.error, /at least 8/i);
});

test('requires an authenticated super admin session', async () => {
  const res = await request('POST', '/api/auth/superadmin/change-password', {
    body: { newPassword: 'WhateverPass123' }
  });
  assert.equal(res.status, 401);
});

test('a session pointing at a deleted account reports an expired session', async () => {
  const owner = await makeOwner('owner5', { mustChangePassword: true });
  const cookie = await ownerLogin('owner5', 'IssuedPass123');
  await SuperAdmin.deleteOne({ _id: owner._id });

  // Must not surface as a bare 404 "Not found" with no recovery path.
  const res = await request('POST', '/api/auth/superadmin/change-password', {
    cookie,
    body: { newPassword: 'AnotherPass789' }
  });
  assert.equal(res.status, 401, JSON.stringify(res.data));
  assert.match(res.data.error, /sign in again/i);
});

test('the response never contains password material', async () => {
  await makeOwner('owner6', { mustChangePassword: true });
  const cookie = await ownerLogin('owner6', 'IssuedPass123');

  const res = await request('POST', '/api/auth/superadmin/change-password', {
    cookie,
    body: { newPassword: 'BrandNewPass456' }
  });
  assert.equal(res.status, 200);
  assert.equal(res.data.passwordHash, undefined);
  assert.equal(res.data.password, undefined);
});