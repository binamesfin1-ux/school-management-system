// Per-school AI provider settings: the director brings a key, it is stored
// encrypted, and deleting it returns the school to the shared platform fallback.
//
// These tests pin the security-critical parts the UI cannot: director-only
// access, plaintext never leaving the server, https-only remote base URLs, and
// that an "enabled" provider always has both a key and a model.

const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, closeServer, request, login } = require('./helpers');

let schoolId;

before(async () => {
  const started = await startServer();
  schoolId = started.seeded.schoolId;
});

after(async () => {
  await closeServer();
});

async function cookieFor(role) {
  const r = await login(role, { schoolId });
  assert.equal(r.status, 200, `login ${role} failed`);
  return r.cookie;
}

const get = (cookie, route) => request('GET', route, { cookie });
const put = (cookie, route, body) => request('PUT', route, { cookie, body });
const post = (cookie, route, body) => request('POST', route, { cookie, body });
const del = (cookie, route) => request('DELETE', route, { cookie });

const ROUTE = '/api/admin/settings/ai';

test('only a director may read or change the school AI provider', async () => {
  const teacher = await cookieFor('teacher');
  assert.equal((await get(teacher, ROUTE)).status, 403);
  assert.equal((await put(teacher, ROUTE, { enabled: false })).status, 403);
  assert.equal((await post(teacher, `${ROUTE}/test`, {})).status, 403);
  assert.equal((await del(teacher, ROUTE)).status, 403);

  const academic = await cookieFor('academics');
  assert.equal((await get(academic, ROUTE)).status, 403);
});

test('the director sees the provider catalogue and the platform fallback', async () => {
  const cookie = await cookieFor('director');
  const r = await get(cookie, ROUTE);
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.data.providers));
  assert.ok(r.data.providers.some((p) => p.id === 'openai'));
  assert.ok(r.data.providers.some((p) => p.id === 'anthropic'));
  assert.ok(r.data.providers.some((p) => p.id === 'google'));
  assert.ok(r.data.providers.some((p) => p.id === 'custom' && p.requiresBaseUrl));
  assert.equal(r.data.settings.enabled, false);
  assert.equal(r.data.settings.apiKeySet, false);
  // No school key yet, so the effective source is the platform one.
  assert.notEqual(r.data.effective.source, 'school');
  assert.equal(r.data.fallback.source, r.data.effective.source);
  assert.equal(r.data.ollama.model, 'qwen3.5:4b');
});

test('enabling a provider without a key is refused', async () => {
  const cookie = await cookieFor('director');
  const r = await put(cookie, ROUTE, { enabled: true, provider: 'openai', model: 'gpt-4.1-mini' });
  assert.equal(r.status, 400);
  assert.equal(r.data.field, 'apiKey');
});

test('an unsupported provider is refused', async () => {
  const cookie = await cookieFor('director');
  const r = await put(cookie, ROUTE, { enabled: false, provider: 'not-a-provider' });
  assert.equal(r.status, 400);
  assert.equal(r.data.field, 'provider');
});

test('a non-local http base URL is refused, so a key is never sent in clear text', async () => {
  const cookie = await cookieFor('director');
  const r = await put(cookie, ROUTE, {
    enabled: false,
    provider: 'custom',
    baseUrl: 'http://gateway.example.com/v1',
    model: 'my-model'
  });
  assert.equal(r.status, 400);
  assert.equal(r.data.field, 'baseUrl');
});

test('a custom provider must carry its own base URL', async () => {
  const cookie = await cookieFor('director');
  const r = await put(cookie, ROUTE, {
    enabled: false,
    provider: 'custom',
    baseUrl: '',
    model: 'my-model'
  });
  assert.equal(r.status, 400);
  assert.equal(r.data.field, 'baseUrl');
});

test('a connection test with nothing to test is refused before any network call', async () => {
  const cookie = await cookieFor('director');
  const r = await post(cookie, `${ROUTE}/test`, { provider: 'custom', model: 'my-model', baseUrl: '' });
  assert.equal(r.status, 400);
  assert.equal(r.data.field, 'baseUrl');
});

test('saving a key stores an encrypted envelope and never returns the plaintext', async () => {
  const cookie = await cookieFor('director');
  const apiKey = 'sk-test-abcd1234';
  const r = await put(cookie, ROUTE, {
    enabled: true,
    provider: 'deepseek',
    model: 'deepseek-chat',
    baseUrl: '',
    apiKey
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
  assert.equal(r.data.settings.enabled, true);
  assert.equal(r.data.settings.provider, 'deepseek');
  assert.equal(r.data.settings.apiKeySet, true);
  assert.equal(r.data.settings.apiKeyLast4, '1234');

  const payload = JSON.stringify(r.data);
  assert.ok(!payload.includes(apiKey), 'the plaintext key leaked into the response');
  assert.ok(!payload.includes('apiKeyEnc'), 'the encrypted envelope leaked into the response');

  // At rest it is an AES envelope, not the key.
  const { SchoolAISetting } = require('../src/models');
  const stored = await SchoolAISetting.findOne({ schoolId }).lean();
  assert.ok(stored, 'the setting was not persisted');
  assert.ok(stored.apiKeyEnc.startsWith('v1:'));
  assert.ok(!stored.apiKeyEnc.includes(apiKey));

  const providers = require('../src/services/aiProviders');
  assert.equal(providers.decryptSecret(stored.apiKeyEnc), apiKey);

  // The school's own provider is now what answers.
  const after = await get(cookie, ROUTE);
  assert.equal(after.status, 200);
  assert.equal(after.data.effective.source, 'school');
  assert.equal(after.data.effective.provider, 'deepseek');
  assert.equal(after.data.effective.model, 'deepseek-chat');
  assert.equal(after.data.fallback.source, 'ollama');
});

test('a saved key survives a later save that does not repeat it', async () => {
  const cookie = await cookieFor('director');
  const r = await put(cookie, ROUTE, {
    enabled: true,
    provider: 'deepseek',
    model: 'deepseek-reasoner'
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.settings.apiKeySet, true);
  assert.equal(r.data.settings.apiKeyLast4, '1234');
  assert.equal((await get(cookie, ROUTE)).data.effective.model, 'deepseek-reasoner');
});

test('the connection test never reuses a different provider’s saved key', async () => {
  const cookie = await cookieFor('director');
  const r = await post(cookie, `${ROUTE}/test`, { provider: 'openai' });
  assert.equal(r.status, 400);
  assert.equal(r.data.field, 'apiKey');
});

test('switching provider does not carry the previous model over', async () => {
  const cookie = await cookieFor('director');
  const r = await put(cookie, ROUTE, {
    enabled: true,
    provider: 'anthropic',
    apiKey: 'sk-ant-test-0001'
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.settings.provider, 'anthropic');
  // Not 'deepseek-reasoner' from the previous provider.
  assert.equal(r.data.settings.model, 'claude-sonnet-4-5');
});

test('switching provider without a new key is refused instead of reusing the old key', async () => {
  const cookie = await cookieFor('director');
  const r = await put(cookie, ROUTE, {
    enabled: true,
    provider: 'openai',
    model: 'gpt-4.1-mini'
  });
  assert.equal(r.status, 400);
  assert.equal(r.data.field, 'apiKey');

  // The row is untouched: the saved key still belongs to Anthropic.
  const after = await get(cookie, ROUTE);
  assert.equal(after.data.settings.provider, 'anthropic');
  assert.equal(after.data.settings.apiKeyLast4, '0001');
});

test('disabling the provider returns the school to the platform fallback', async () => {
  const cookie = await cookieFor('director');
  const r = await put(cookie, ROUTE, { enabled: false });
  assert.equal(r.status, 200);
  assert.equal(r.data.settings.enabled, false);
  const after = await get(cookie, ROUTE);
  assert.notEqual(after.data.effective.source, 'school');
});

test('resetting deletes the key and the school uses the shared Ollama model again', async () => {
  const cookie = await cookieFor('director');
  // Re-enable first, so the reset has something real to remove.
  const saved = await put(cookie, ROUTE, {
    enabled: true,
    provider: 'groq',
    model: 'llama-3.3-70b-versatile',
    apiKey: 'gsk_test_9876'
  });
  assert.equal(saved.status, 200);

  const r = await del(cookie, ROUTE);
  assert.equal(r.status, 200);
  assert.equal(r.data.settings.apiKeySet, false);
  assert.equal(r.data.settings.enabled, false);

  const { SchoolAISetting } = require('../src/models');
  assert.equal(await SchoolAISetting.findOne({ schoolId }).lean(), null);

  const after = await get(cookie, ROUTE);
  assert.equal(after.data.effective.source, 'ollama');
  assert.equal(after.data.effective.model, 'qwen3.5:4b');
});
