// Keep the probe fast and hermetic: point the fallback provider at a closed
// loopback port so the health check fails immediately instead of reaching a real
// daemon (or waiting on the 5-second axios timeout). Must run before helpers
// loads the app, because the base URL is captured at module load.
process.env.OLLAMA_BASE_URL = 'http://127.0.0.1:9';
process.env.OLLAMA_AUTOSTART = 'false';
process.env.BNEXUS_HEALTH_CACHE_MS = '0';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, closeServer, request, login } = require('./helpers');

let ctx;
let cookie;

before(async () => {
  ctx = await startServer();
  cookie = (await login('director', { schoolId: ctx.seeded.schoolId })).cookie;
});

after(async () => {
  await closeServer();
});

test('the exam AI status needs an authenticated admin', async () => {
  const res = await request('GET', '/api/exams/ai-status');
  assert.equal(res.status, 401);
});

test('the exam AI status reports the same shape the page uses', async () => {
  const res = await request('GET', '/api/exams/ai-status?model=qwen3.5:4b', { cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(typeof res.data.online, 'boolean');
  assert.equal(typeof res.data.hasModel, 'boolean');
  assert.equal(typeof res.data.message, 'string');
  assert.equal(res.data.provider, 'ollama');
  assert.equal(res.data.model, 'qwen3.5:4b');
  // The daemon is not running, so the page must be told to block generation.
  assert.equal(res.data.online, false);
  assert.equal(res.data.hasModel, false);
  assert.equal(res.data.autoStarted, false);
});

test('a blank model still resolves the configured default', async () => {
  const res = await request('GET', '/api/exams/ai-status?model=%20%20', { cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.ok(res.data.model, 'the resolved default model is reported');
  assert.equal(res.data.source, 'ollama');
});
