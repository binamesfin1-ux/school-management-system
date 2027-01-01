// The chat path used to be Ollama-or-OpenAI only: a GEMINI_API_KEY changed the
// settings screen but never the model dropdown or a reply. These tests pin the
// missing wiring at the `services/ai` boundary, against a throwaway local
// server that speaks the Gemini REST shape, so no key or network is needed.
//
// Covered:
//   - the health probe (which feeds the model dropdown) asks the active provider;
//   - generation and chat calls route to that provider;
//   - a stale Ollama tag picked before the provider changed cannot poison the
//     request; the provider's configured model is used instead.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const ai = require('../src/services/ai');
const providers = require('../src/services/aiProviders');

let server;
let baseUrl;
let calls = [];
let lastBody = null;
let modelsUrl = '';
const overloaded = new Set();

async function withEnv(vars, fn) {
  const saved = {};
  for (const [key, value] of Object.entries(vars)) {
    saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const key of Object.keys(vars)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

before(async () => {
  server = http.createServer((req, res) => {
    calls.push(`${req.method} ${req.url}`);
    if (req.method === 'GET' && req.url.startsWith('/models')) {
      modelsUrl = req.url;
      assert.equal(req.headers['x-goog-api-key'], 'AIza-routing-test');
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
      const model = decodeURIComponent(req.url.split('/models/')[1].split(':')[0]);
      let raw = '';
      req.on('data', (chunk) => { raw += chunk; });
      req.on('end', () => {
        lastBody = JSON.parse(raw);
        if (overloaded.has(model)) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            error: { code: 503, message: 'This model is experiencing high demand.', status: 'UNAVAILABLE' }
          }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'Answered by Gemini' }] }, finishReason: 'STOP' }]
        }));
      });
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end('{}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test('health, dropdown models and replies all follow the platform Gemini key', async () => {
  await withEnv({
    OPENAI_API_KEY: '',
    OPENAI_MODEL: '',
    GEMINI_API_KEY: 'AIza-routing-test',
    GOOGLE_API_KEY: '',
    GEMINI_MODEL: '',
    GEMINI_BASE_URL: baseUrl,
    AI_MODEL_DISCOVERY: 'true'
  }, async () => {
    providers.resetProviderModelCache();

    // The dropdown reads this object (POST /api/bnexus { action: 'models' }).
    const health = await ai.ollamaHealthCheck('gemini-3.8-flash');
    assert.equal(health.online, true);
    assert.equal(health.provider, 'google');
    assert.equal(health.hasModel, true);
    assert.ok(health.models.includes('gemini-3.8-flash'), `models were ${health.models.join(', ')}`);

    // The live catalogue is still fetched, with a page big enough to include the
    // newest models that Google hides behind its 50-model default page.
    const listed = await providers.listProviderModels(
      await providers.resolveAIProvider({}), { force: true }
    );
    assert.ok(listed.models.includes('gemini-3.7-flash'), listed.models.join(', '));
    assert.ok(modelsUrl.includes('pageSize=200'), modelsUrl);

    const prompt = await ai.queryOllamaDetailed('Say hello', 'gemini-3.8-flash');
    assert.equal(prompt.ok, true, prompt.error);
    assert.equal(prompt.text, 'Answered by Gemini');
    assert.ok(
      calls.some((c) => c.endsWith('/models/gemini-3.8-flash:generateContent')),
      `generateContent was not called: ${calls.join(', ')}`
    );

    const chat = await ai.queryOllamaChatDetailed(
      [{ role: 'user', content: 'Say hello' }],
      'gemini-3.8-flash'
    );
    assert.equal(chat.ok, true, chat.error);
    assert.equal(lastBody.generationConfig.maxOutputTokens >= 2048, true);
  });
});

test('a slow or broken catalogue never empties the dropdown or blocks a reply', async () => {
  // Port 1 refuses immediately, so the background refresh cannot hang the test.
  await withEnv({
    OPENAI_API_KEY: '',
    GEMINI_API_KEY: 'AIza-routing-test',
    GOOGLE_API_KEY: '',
    GEMINI_MODEL: '',
    GEMINI_BASE_URL: 'http://127.0.0.1:1',
    AI_MODEL_DISCOVERY: 'true'
  }, async () => {
    providers.resetProviderModelCache();
    const health = await ai.ollamaHealthCheck();
    assert.equal(health.provider, 'google');
    assert.equal(health.online, true, 'a configured provider is usable even when /models is down');
    assert.ok(health.models.includes('gemini-3.8-flash'));
    assert.ok(health.models.includes('gemini-flash-latest'), health.models.join(', '));
  });
});

test('an overloaded model falls through without waiting on the catalogue', async () => {
  await withEnv({
    OPENAI_API_KEY: '',
    GEMINI_API_KEY: 'AIza-routing-test',
    GOOGLE_API_KEY: '',
    GEMINI_MODEL: 'gemini-3.8-flash',
    GEMINI_BASE_URL: baseUrl,
    AI_MODEL_DISCOVERY: 'true'
  }, async () => {
    providers.resetProviderModelCache();
    calls = [];
    overloaded.add('gemini-3.8-flash');
    try {
      const reply = await ai.queryOllamaDetailed('Say hello', 'gemini-3.8-flash', { numPredict: 32 });
      assert.equal(reply.ok, true, reply.error);
      assert.ok(
        calls.some((c) => c.endsWith('/models/gemini-3.7-flash:generateContent')),
        calls.join(', ')
      );
    } finally {
      overloaded.clear();
    }
  });
});

test('a stale Ollama tag cannot be sent to Gemini', async () => {
  await withEnv({
    OPENAI_API_KEY: '',
    GEMINI_API_KEY: 'AIza-routing-test',
    GOOGLE_API_KEY: '',
    GEMINI_MODEL: 'gemini-3.7-flash',
    GEMINI_BASE_URL: baseUrl,
    AI_MODEL_DISCOVERY: 'false'
  }, async () => {
    providers.resetProviderModelCache();
    calls = [];

    const reply = await ai.queryOllamaDetailed('Say hello', 'qwen3.5:4b');
    assert.equal(reply.ok, true, reply.error);
    assert.ok(
      calls.some((c) => c.endsWith('/models/gemini-3.7-flash:generateContent')),
      `expected the configured model, saw ${calls.join(', ')}`
    );
  });
});
