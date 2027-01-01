// A school's own Gemini key used to change only the settings screen: the chat
// model dropdown and every reply still went to Ollama. This test drives the real
// routes to prove the school is carried through the request (the AI async
// context), that the dropdown lists the active provider's models, and that a
// signed-in student is answered by that provider.
//
// The provider is a throwaway local server speaking the Gemini REST shape, so
// the test never spends credits.

const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startServer, closeServer, request, login } = require('./helpers');

let schoolId;
let providerServer;
let providerCalls = [];

function providerHandler(req, res) {
  providerCalls.push(`${req.method} ${req.url}`);
  if (req.method === 'GET' && req.url.startsWith('/models')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      models: [
        { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-3.7-flash', supportedGenerationMethods: ['generateContent'] }
      ]
    }));
    return;
  }
  if (req.method === 'POST' && /:generateContent$/.test(req.url)) {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        candidates: [{ content: { parts: [{ text: 'Answered by the school Gemini key' }] }, finishReason: 'STOP' }]
      }));
    });
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end('{}');
}

before(async () => {
  providerServer = http.createServer(providerHandler);
  await new Promise((resolve) => providerServer.listen(0, '127.0.0.1', resolve));
  const started = await startServer();
  schoolId = started.seeded.schoolId;
});

after(async () => {
  await closeServer();
  if (providerServer) await new Promise((resolve) => providerServer.close(resolve));
});

async function cookieFor(role) {
  const r = await login(role, { schoolId });
  assert.equal(r.status, 200, `login ${role} failed`);
  return r.cookie;
}

test('the dropdown and replies follow the school Gemini key', async () => {
  const director = await cookieFor('director');
  const baseUrl = `http://127.0.0.1:${providerServer.address().port}`;

  const saved = await request('PUT', '/api/admin/settings/ai', {
    cookie: director,
    body: {
      enabled: true,
      provider: 'google',
      baseUrl,
      model: 'gemini-3.8-flash',
      apiKey: 'AIza-school-wiring-test'
    }
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));

  // What the chat dropdown reads.
  const models = await request('POST', '/api/bnexus', {
    cookie: director,
    body: { action: 'models' }
  });
  assert.equal(models.status, 200);
  assert.equal(models.data.provider, 'google');
  assert.equal(models.data.online, true);
  assert.equal(models.data.hasModel, true);
  assert.equal(models.data.defaultModel, 'gemini-3.8-flash');
  assert.ok(models.data.models.includes('gemini-3.8-flash'), models.data.models.join(', '));

  // The same school key answers a real chat turn.
  const chat = await request('POST', '/api/bnexus', {
    cookie: director,
    body: { action: 'chat', message: 'Hello there', model: 'gemini-3.8-flash' }
  });
  assert.equal(chat.status, 200);
  assert.equal(chat.data.reply, 'Answered by the school Gemini key');
  assert.equal(chat.data.online, true);
  assert.ok(
    providerCalls.some((c) => c.endsWith('/models/gemini-3.8-flash:generateContent')),
    providerCalls.join(', ')
  );

  // A student in the same school gets the same provider, not the Ollama fallback.
  const student = await cookieFor('student');
  const studentModels = await request('POST', '/api/bnexus', {
    cookie: student,
    body: { action: 'models' }
  });
  assert.equal(studentModels.status, 200);
  assert.equal(studentModels.data.provider, 'google');
  assert.ok(studentModels.data.models.includes('gemini-3.8-flash'));

  // Leave the school on the platform fallback for any later assertion.
  const reset = await request('DELETE', '/api/admin/settings/ai', { cookie: director });
  assert.equal(reset.status, 200);
});
