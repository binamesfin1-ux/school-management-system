// Unit tests for the per-school AI provider layer. No database is needed: the
// encryption envelope, the provider catalogue and the fallback resolution are
// pure functions. getSchoolAISetting is exercised through resolveAIProvider with
// no school id, which must skip Mongo entirely.
//
// The HTTP adapters are exercised against a throwaway local server, so the exact
// request shape (auth header, endpoint, body) and the exact response parsing are
// pinned without calling a real provider or spending anyone's credits.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const providers = require('../src/services/aiProviders');

// Run `fn(baseUrl)` against a one-off HTTP server and always close it.
async function withServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => resolve(raw));
  });
}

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

function resolvedFor(overrides) {
  return {
    source: 'school',
    kind: 'openai',
    provider: 'openai',
    label: 'Test provider',
    baseUrl: '',
    apiKey: 'sk-test',
    model: 'test-model',
    ...overrides
  };
}

test('provider catalogue covers the documented providers', () => {
  for (const id of ['openai', 'anthropic', 'google', 'deepseek', 'groq', 'mistral', 'openrouter', 'xai', 'custom']) {
    assert.ok(providers.PROVIDERS[id], `${id} is missing`);
  }
  const catalog = providers.publicProviderCatalog();
  assert.ok(catalog.length >= 9);
  assert.ok(catalog.every((p) => p.id && p.label && p.kind));
});

test('API keys are encrypted at rest and never stored in plaintext', () => {
  const key = 'sk-test-abcdef123456';
  const envelope = providers.encryptSecret(key);
  assert.notEqual(envelope, key);
  assert.ok(envelope.startsWith('v1:'));
  assert.ok(!envelope.includes(key));
  assert.equal(providers.decryptSecret(envelope), key);
  assert.equal(providers.last4(key), '3456');
});

test('the same key encrypts differently each time (random IV)', () => {
  const a = providers.encryptSecret('same-key');
  const b = providers.encryptSecret('same-key');
  assert.notEqual(a, b);
  assert.equal(providers.decryptSecret(a), 'same-key');
  assert.equal(providers.decryptSecret(b), 'same-key');
});

test('a corrupt or missing envelope decrypts to an empty key', () => {
  assert.equal(providers.decryptSecret(''), '');
  assert.equal(providers.decryptSecret('not-an-envelope'), '');
  assert.equal(providers.decryptSecret('v1:bad:bad:bad'), '');
});

test('a disabled school setting never produces an active provider', () => {
  const envelope = providers.encryptSecret('sk-test');
  assert.equal(providers.activeSchoolProvider({
    enabled: false,
    provider: 'openai',
    apiKeyEnc: envelope,
    model: 'gpt-4.1-mini'
  }), null);
});

test('an enabled school setting resolves base URL, model and decrypted key', () => {
  const envelope = providers.encryptSecret('sk-school-key');
  const resolved = providers.activeSchoolProvider({
    enabled: true,
    provider: 'deepseek',
    apiKeyEnc: envelope,
    baseUrl: '',
    model: 'deepseek-chat'
  });
  assert.equal(resolved.source, 'school');
  assert.equal(resolved.provider, 'deepseek');
  assert.equal(resolved.kind, 'openai');
  assert.equal(resolved.baseUrl, 'https://api.deepseek.com/v1');
  assert.equal(resolved.model, 'deepseek-chat');
  assert.equal(resolved.apiKey, 'sk-school-key');
});

test('a custom gateway must carry its own base URL', () => {
  const envelope = providers.encryptSecret('custom-key');
  assert.equal(providers.activeSchoolProvider({
    enabled: true,
    provider: 'custom',
    apiKeyEnc: envelope,
    model: 'my-model'
  }), null);
});

test('the platform provider prefers OpenAI, then Gemini, then Ollama', async () => {
  await withEnv({
    OPENAI_API_KEY: '',
    OPENAI_MODEL: '',
    OPENAI_BASE_URL: '',
    GEMINI_API_KEY: '',
    GEMINI_MODEL: '',
    GEMINI_BASE_URL: '',
    GOOGLE_API_KEY: '',
    GOOGLE_MODEL: '',
    GOOGLE_BASE_URL: '',
    // Unit tests must not reach a real provider's catalogue endpoint.
    AI_MODEL_DISCOVERY: 'false'
  }, async () => {
    let resolved = await providers.resolveAIProvider({ requestedModel: 'phi3' });
    assert.equal(resolved.source, 'ollama');
    assert.equal(resolved.kind, 'ollama');
    assert.equal(resolved.model, 'phi3');

    process.env.GEMINI_API_KEY = 'AIza-test';
    resolved = await providers.resolveAIProvider({ requestedModel: 'phi3' });
    assert.equal(resolved.source, 'global');
    assert.equal(resolved.provider, 'google');
    assert.equal(resolved.kind, 'google');
    assert.equal(resolved.apiKey, 'AIza-test');
    assert.equal(resolved.model, 'gemini-3.8-flash');
    assert.equal(resolved.baseUrl, 'https://generativelanguage.googleapis.com/v1beta');

    process.env.GEMINI_MODEL = 'gemini-test-model';
    resolved = await providers.resolveAIProvider({ requestedModel: 'phi3' });
    assert.equal(resolved.model, 'gemini-test-model', 'the configured Gemini model wins over an Ollama tag');

    resolved = await providers.resolveAIProvider({ requestedModel: 'models/gemini-2.5-pro' });
    assert.equal(resolved.model, 'gemini-2.5-pro', 'a Gemini model selected in the UI is honoured');

    process.env.OPENAI_API_KEY = 'sk-test';
    resolved = await providers.resolveAIProvider({ requestedModel: 'phi3' });
    assert.equal(resolved.provider, 'openai');
    assert.equal(resolved.apiKey, 'sk-test');

    delete process.env.OPENAI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    process.env.GOOGLE_API_KEY = 'AIza-alias';
    resolved = await providers.resolveAIProvider({ requestedModel: 'phi3' });
    assert.equal(resolved.provider, 'google');
    assert.equal(resolved.apiKey, 'AIza-alias');
  });
});

test('a dropdown pick is honoured only by the provider family that owns it', async () => {
  await withEnv({
    OPENAI_API_KEY: 'sk-test',
    OPENAI_MODEL: 'gpt-4o-mini',
    GEMINI_API_KEY: '',
    GOOGLE_API_KEY: '',
    AI_MODEL_DISCOVERY: 'false'
  }, async () => {
    assert.equal(providers.pickedModelFor('openai', 'gpt-4o'), 'gpt-4o');
    assert.equal(providers.pickedModelFor('openai', 'qwen3.5:4b'), '', 'an Ollama tag is not an OpenAI model');
    assert.equal(providers.pickedModelFor('openai', 'gemini-3.8-flash'), '', 'a Gemini id is not an OpenAI model');
    assert.equal(providers.pickedModelFor('google', 'gemini-3.8-flash'), 'gemini-3.8-flash');
    assert.equal(providers.pickedModelFor('google', 'models/gemini-3.8-flash'), 'gemini-3.8-flash');
    assert.equal(providers.pickedModelFor('google', 'gpt-4o'), '', 'an OpenAI id is not a Gemini model');

    let resolved = await providers.resolveAIProvider({ requestedModel: 'gpt-4o' });
    assert.equal(resolved.provider, 'openai');
    assert.equal(resolved.model, 'gpt-4o', 'a pick from the OpenAI dropdown sticks');

    resolved = await providers.resolveAIProvider({ requestedModel: 'qwen3.5:4b' });
    assert.equal(resolved.model, 'gpt-4o-mini', 'a stale Ollama tag falls back to the configured model');
  });
});

test('a platform Gemini key discovers its chat models and replaces a retired default', async () => {
  const googleModels = [
    { name: 'models/gemini-2.5-flash-image', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
    { name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3-flash-preview', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3-flash', supportedGenerationMethods: ['generateContent'] }
  ];
  let listed = [];
  const resolved = await withServer(async (req, res) => {
    if (/^\/models(\?|$)/.test(req.url)) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: googleModels }));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end('{}');
  }, async (baseUrl) => withEnv({
    OPENAI_API_KEY: '',
    GOOGLE_API_KEY: '',
    GEMINI_API_KEY: 'AIza-test',
    GEMINI_BASE_URL: baseUrl,
    GEMINI_MODEL: 'gemini-2.5-flash',
    AI_MODEL_DISCOVERY: 'true'
  }, async () => {
    providers.resetProviderModelCache();
    const out = await providers.resolveAIProvider({ requestedModel: 'qwen3.5:4b' });
    listed = (await providers.listProviderModels(out)).models;
    return out;
  }));

  assert.equal(resolved.kind, 'google');
  assert.equal(resolved.model, 'gemini-3-flash', 'a retired default falls back to a model the key offers');
  assert.equal(resolved.configuredModel, 'gemini-2.5-flash');
  assert.deepEqual(listed, ['gemini-2.5-pro', 'gemini-3-flash-preview', 'gemini-3-flash'],
    'image and embedding models are not offered as chat models');
});

test('a Gemini 404 is retried once with a model the key offers', async () => {
  const calls = [];
  const googleModels = [
    { name: 'models/gemini-3-flash', supportedGenerationMethods: ['generateContent'] }
  ];
  const result = await withServer(async (req, res) => {
    calls.push(req.url);
    if (/^\/models(\?|$)/.test(req.url)) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: googleModels }));
      return;
    }
    if (req.url === '/models/gemini-3-flash:generateContent') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'recovered' }] } }] }));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'model not found' } }));
  }, (baseUrl) => withEnv({ AI_MODEL_DISCOVERY: 'true' }, () => {
    providers.resetProviderModelCache();
    return providers.chatComplete(
      {
        source: 'global', kind: 'google', provider: 'google',
        label: 'Google Gemini (platform provider)',
        baseUrl, apiKey: 'AIza-test', model: 'gemini-2.5-flash'
      },
      [{ role: 'user', content: 'hi' }]
    );
  }));

  assert.equal(result.ok, true);
  assert.equal(result.text, 'recovered');
  assert.equal(result.model, 'gemini-3-flash');
  assert.deepEqual(calls, [
    '/models/gemini-2.5-flash:generateContent',
    '/models?pageSize=200',
    '/models/gemini-3-flash:generateContent'
  ]);
});

test("Google's recommended replacement is followed when a model is retired for new keys", async () => {
  const calls = [];
  const retiredMessage = "This model models/gemini-2.5-flash is no longer available to new users. Please update your code to use models/gemini-3.8-flash for the latest features and improvements.";
  let next = null;
  const result = await withServer(async (req, res) => {
    calls.push(req.url);
    if (/^\/models(\?|$)/.test(req.url)) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        models: [
          { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/gemini-flash-latest', supportedGenerationMethods: ['generateContent'] }
        ]
      }));
      return;
    }
    if (req.url === '/models/gemini-3.8-flash:generateContent') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'latest flash' }] } }] }));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: retiredMessage } }));
  }, async (baseUrl) => withEnv({
    OPENAI_API_KEY: '',
    GOOGLE_API_KEY: '',
    GEMINI_API_KEY: 'AIza-test',
    GEMINI_BASE_URL: baseUrl,
    GEMINI_MODEL: 'gemini-2.5-flash',
    AI_MODEL_DISCOVERY: 'true'
  }, async () => {
    providers.resetProviderModelCache();
    const out = await providers.chatComplete(
      {
        source: 'global', kind: 'google', provider: 'google',
        label: 'Google Gemini', baseUrl, apiKey: 'AIza-test', model: 'gemini-2.5-flash'
      },
      [{ role: 'user', content: 'hi' }]
    );
    next = await providers.resolveAIProvider({ requestedModel: '' });
    return out;
  }));

  assert.equal(result.ok, true);
  assert.equal(result.text, 'latest flash');
  assert.equal(result.model, 'gemini-3.8-flash');
  assert.ok(calls.includes('/models/gemini-2.5-flash:generateContent'));
  assert.ok(calls.includes('/models/gemini-3.8-flash:generateContent'));
  assert.equal(next.model, 'gemini-flash-latest', 'the rejected model is not chosen again');
  assert.equal(next.configuredModel, 'gemini-2.5-flash');
});

test('a Gemini model in high demand falls back to one that answers', async () => {
  const calls = [];
  let resolvedAfter = null;
  const result = await withServer(async (req, res) => {
    calls.push(req.url);
    if (/^\/models(\?|$)/.test(req.url)) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        models: [
          { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/gemini-3.6-flash', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/gemini-3.5-flash', supportedGenerationMethods: ['generateContent'] }
        ]
      }));
      return;
    }
    await readBody(req);
    if (req.url === '/models/gemini-3.6-flash:generateContent') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'fallback answer' }] } }] }));
      return;
    }
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      error: { message: 'This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.' }
    }));
  }, async (baseUrl) => withEnv({
    OPENAI_API_KEY: '',
    GOOGLE_API_KEY: '',
    GEMINI_API_KEY: 'AIza-test',
    GEMINI_BASE_URL: baseUrl,
    GEMINI_MODEL: 'gemini-3.8-flash',
    AI_MODEL_DISCOVERY: 'true'
  }, async () => {
    providers.resetProviderModelCache();
    const out = await providers.chatComplete(
      {
        source: 'global', kind: 'google', provider: 'google',
        label: 'Google Gemini', baseUrl, apiKey: 'AIza-test', model: 'gemini-3.8-flash'
      },
      [{ role: 'user', content: 'hi' }],
      { maxTokens: 32 }
    );
    resolvedAfter = await providers.resolveAIProvider({ requestedModel: '' });
    return out;
  }));

  assert.equal(result.ok, true);
  assert.equal(result.text, 'fallback answer');
  assert.equal(result.model, 'gemini-3.6-flash');
  assert.ok(calls.includes('/models/gemini-3.8-flash:generateContent'));
  assert.ok(calls.includes('/models/gemini-3.6-flash:generateContent'));
  assert.equal(resolvedAfter.model, 'gemini-3.6-flash', 'the busy model is not picked again');
});

test('without GEMINI_MODEL the platform stays on the model that last answered', async () => {
  const result = await withServer(async (req, res) => {
    if (/^\/models(\?|$)/.test(req.url)) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        models: [
          { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/gemini-3.6-flash', supportedGenerationMethods: ['generateContent'] }
        ]
      }));
      return;
    }
    await readBody(req);
    if (req.url === '/models/gemini-3.6-flash:generateContent') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'sticky answer' }] } }] }));
      return;
    }
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'high demand' } }));
  }, (baseUrl) => withEnv({
    OPENAI_API_KEY: '',
    GOOGLE_API_KEY: '',
    GEMINI_API_KEY: 'AIza-test',
    GEMINI_BASE_URL: baseUrl,
    GEMINI_MODEL: undefined,
    AI_MODEL_DISCOVERY: 'true',
    AI_MODEL_COOLDOWN_MS: '1000'
  }, async () => {
    providers.resetProviderModelCache();
    const first = await providers.chatComplete(
      await providers.resolveAIProvider({}),
      [{ role: 'user', content: 'hi' }],
      { maxTokens: 32 }
    );
    // Let the busy default's cooldown lapse. Without an explicit model the
    // model that last answered should still win, instead of retrying the
    // built-in default on every request.
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const sticky = await providers.resolveAIProvider({});
    // An explicit GEMINI_MODEL is a deliberate choice, so it is honoured once
    // it is healthy again.
    process.env.GEMINI_MODEL = 'gemini-3.8-flash';
    const explicit = await providers.resolveAIProvider({});
    return { first, sticky, explicit };
  }));

  assert.equal(result.first.ok, true);
  assert.equal(result.first.model, 'gemini-3.6-flash');
  assert.equal(result.sticky.model, 'gemini-3.6-flash', 'the last good model stays sticky');
  assert.equal(result.explicit.model, 'gemini-3.8-flash', 'an explicit model is honoured');
});

test('a Gemini fallback still works when the catalogue endpoint is down', async () => {
  const result = await withServer(async (req, res) => {
    if (/^\/models(\?|$)/.test(req.url)) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'catalogue unavailable' } }));
      return;
    }
    await readBody(req);
    if (req.url === '/models/gemini-3.6-flash:generateContent') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'published fallback' }] } }] }));
      return;
    }
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'high demand' } }));
  }, (baseUrl) => withEnv({ AI_MODEL_DISCOVERY: 'true' }, () => {
    providers.resetProviderModelCache();
    return providers.chatComplete(
      {
        source: 'global', kind: 'google', provider: 'google',
        label: 'Google Gemini', baseUrl, apiKey: 'AIza-test', model: 'gemini-3.8-flash'
      },
      [{ role: 'user', content: 'hi' }],
      { maxTokens: 32 }
    );
  }));

  assert.equal(result.ok, true);
  assert.equal(result.text, 'published fallback');
  assert.equal(result.model, 'gemini-3.6-flash');
});

test('a Gemini connection reset is retried once before failing', async () => {
  let attempts = 0;
  const result = await withServer(async (req, res) => {
    await readBody(req);
    attempts += 1;
    if (attempts === 1) {
      req.socket.destroy();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'second try' }] } }] }));
  }, (baseUrl) => withEnv({ AI_MODEL_DISCOVERY: 'false' }, () => {
    providers.resetProviderModelCache();
    return providers.chatComplete(
      {
        source: 'global', kind: 'google', provider: 'google',
        label: 'Google Gemini', baseUrl, apiKey: 'AIza-test', model: 'gemini-3.8-flash'
      },
      [{ role: 'user', content: 'hi' }],
      { maxTokens: 32 }
    );
  }));

  assert.equal(result.ok, true);
  assert.equal(result.text, 'second try');
  assert.equal(attempts, 2);
});

test('a timed-out Gemini model is raced against the next models', async () => {
  const started = Date.now();
  const result = await withServer(async (req, res) => {
    if (/^\/models(\?|$)/.test(req.url)) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        models: [
          { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/gemini-3.7-flash', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/gemini-3.6-flash', supportedGenerationMethods: ['generateContent'] }
        ]
      }));
      return;
    }
    await readBody(req);
    // The first model never answers, so the caller's per-attempt timeout fires.
    if (req.url === '/models/gemini-3.8-flash:generateContent') return;
    if (req.url === '/models/gemini-3.7-flash:generateContent') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'hedged answer' }] } }] }));
      return;
    }
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'high demand' } }));
  }, (baseUrl) => withEnv({
    AI_MODEL_DISCOVERY: 'true',
    AI_MODEL_ATTEMPT_TIMEOUT_MS: '4000'
  }, () => {
    providers.resetProviderModelCache();
    return providers.chatComplete(
      {
        source: 'global', kind: 'google', provider: 'google',
        label: 'Google Gemini', baseUrl, apiKey: 'AIza-test', model: 'gemini-3.8-flash'
      },
      [{ role: 'user', content: 'hi' }],
      { maxTokens: 32 }
    );
  }));

  assert.equal(result.ok, true);
  assert.equal(result.text, 'hedged answer');
  assert.equal(result.model, 'gemini-3.7-flash');
  assert.ok(Date.now() - started < 12000, 'the race must not wait for every model');
});

test('a socket hang up is reported as a network problem', () => {
  const err = new Error('socket hang up');
  err.code = 'ECONNRESET';
  const message = providers.describeProviderError(
    err,
    resolvedFor({ kind: 'google', provider: 'google', label: 'Google Gemini', model: 'gemini-3.8-flash' })
  );
  assert.match(message, /connection/i);
  assert.match(message, /reset/i);
});

test('a Gemini 404 names the models the platform key actually offers', async () => {
  let message = '';
  await withServer(async (req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      models: [{ name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent'] }]
    }));
  }, async (baseUrl) => withEnv({ AI_MODEL_DISCOVERY: 'true' }, async () => {
    providers.resetProviderModelCache();
    const resolved = {
      kind: 'google', provider: 'google', label: 'Google Gemini',
      baseUrl, apiKey: 'AIza-test', model: 'gemini-2.5-flash'
    };
    await providers.listProviderModels(resolved, { force: true });
    message = providers.describeProviderError({ response: { status: 404, data: {} } }, resolved);
  }));

  assert.match(message, /gemini-2\.5-pro/);
  assert.match(message, /model dropdown/i);
});

test('the async context carries the school id', () => {
  const seen = providers.runWithAIContext({ schoolId: 'school-1' }, () => providers.currentSchoolId());
  assert.equal(seen, 'school-1');
  assert.equal(providers.currentSchoolId(), null);
});

test('an OpenAI-compatible provider gets a bearer token and the chat endpoint', async () => {
  let seenPath = '';
  let seenAuth = '';
  let seenBody = null;
  const result = await withServer(async (req, res) => {
    seenPath = req.url;
    seenAuth = req.headers.authorization || '';
    seenBody = JSON.parse(await readBody(req));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: 'hello from openai' } }] }));
  }, (baseUrl) => providers.chatComplete(
    resolvedFor({ baseUrl }),
    [{ role: 'system', content: 'be brief' }, { role: 'user', content: 'hi' }],
    { maxTokens: 25 }
  ));

  assert.equal(result.ok, true);
  assert.equal(result.text, 'hello from openai');
  assert.equal(seenPath, '/chat/completions');
  assert.equal(seenAuth, 'Bearer sk-test');
  assert.equal(seenBody.model, 'test-model');
  assert.equal(seenBody.max_tokens, 25);
  assert.deepEqual(seenBody.messages[0], { role: 'system', content: 'be brief' });
});

test('the Anthropic adapter uses x-api-key and reads text blocks', async () => {
  let seenPath = '';
  let seenKey = '';
  let seenVersion = '';
  let seenBody = null;
  const result = await withServer(async (req, res) => {
    seenPath = req.url;
    seenKey = req.headers['x-api-key'] || '';
    seenVersion = req.headers['anthropic-version'] || '';
    seenBody = JSON.parse(await readBody(req));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ content: [{ type: 'text', text: 'hi ' }, { type: 'text', text: 'there' }] }));
  }, (baseUrl) => providers.chatComplete(
    resolvedFor({ baseUrl, kind: 'anthropic', provider: 'anthropic', label: 'Claude' }),
    [{ role: 'system', content: 'be brief' }, { role: 'user', content: 'hi' }]
  ));

  assert.equal(result.ok, true);
  assert.equal(result.text, 'hi there');
  assert.equal(seenPath, '/messages');
  assert.equal(seenKey, 'sk-test');
  assert.equal(seenVersion, '2023-06-01');
  assert.equal(seenBody.system, 'be brief');
  assert.deepEqual(seenBody.messages, [{ role: 'user', content: 'hi' }]);
});

test('the Gemini adapter puts the model in the URL and the key in its own header', async () => {
  let seenPath = '';
  let seenKey = '';
  const result = await withServer(async (req, res) => {
    seenPath = req.url;
    seenKey = req.headers['x-goog-api-key'] || '';
    await readBody(req);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      candidates: [{ content: { parts: [{ text: 'gemini says hi' }] } }]
    }));
  }, (baseUrl) => providers.chatComplete(
    resolvedFor({ baseUrl, kind: 'google', provider: 'google', label: 'Gemini', model: 'gemini-test' }),
    [{ role: 'user', content: 'hi' }]
  ));

  assert.equal(result.ok, true);
  assert.equal(result.text, 'gemini says hi');
  assert.equal(seenPath, '/models/gemini-test:generateContent');
  assert.equal(seenKey, 'sk-test');
});

test('a reasoning model that returns no visible text is not reported as a bad key', async () => {
  let listed = false;
  const result = await withServer(async (req, res) => {
    if (req.method === 'GET') {
      listed = true;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'test-model' }] }));
      return;
    }
    await readBody(req);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: '' } }] }));
  }, (baseUrl) => providers.testProvider(resolvedFor({ baseUrl })));

  assert.equal(result.ok, true);
  assert.equal(listed, true);
  assert.match(result.message, /accepted the key/);
  assert.equal(result.sample, '');
});

test('the Gemini payload leaves room for thinking tokens', async () => {
  let seenBody = null;
  await withServer(async (req, res) => {
    seenBody = JSON.parse(await readBody(req));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }));
  }, (baseUrl) => providers.chatComplete(
    resolvedFor({ baseUrl, kind: 'google', provider: 'google', label: 'Gemini', model: 'gemini-2.5-flash' }),
    [{ role: 'user', content: 'hi' }],
    { maxTokens: 10 }
  ));

  assert.equal(seenBody.generationConfig.maxOutputTokens, 2048);
});

test('a MAX_TOKENS Gemini reply explains the empty answer', async () => {
  const result = await withServer(async (req, res) => {
    await readBody(req);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [] } }]
    }));
  }, (baseUrl) => providers.chatComplete(
    resolvedFor({ baseUrl, kind: 'google', provider: 'google', label: 'Gemini', model: 'gemini-2.5-flash' }),
    [{ role: 'user', content: 'hi' }]
  ));

  assert.equal(result.ok, false);
  assert.match(result.error, /token limit/);
});

test('a rejected key becomes an actionable message, not a raw HTTP dump', async () => {
  const result = await withServer(async (req, res) => {
    await readBody(req);
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'invalid api key' } }));
  }, (baseUrl) => providers.chatComplete(
    resolvedFor({ baseUrl, provider: 'deepseek', label: 'DeepSeek' }),
    [{ role: 'user', content: 'hi' }]
  ));

  assert.equal(result.ok, false);
  assert.match(result.error, /DeepSeek rejected the API key/);
});

test('streaming assembles the task deltas in order', async () => {
  const tokens = [];
  const result = await withServer(async (req, res) => {
    await readBody(req);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n');
    res.write('data: {"choices":[{"delta":{"content":"lo"}}]}\n\n');
    res.write('data: [DONE]\n\n');
    res.end();
  }, (baseUrl) => providers.chatCompleteStream(
    resolvedFor({ baseUrl }),
    [{ role: 'user', content: 'hi' }],
    { maxTokens: 10 },
    (token) => tokens.push(token)
  ));

  assert.equal(result.ok, true);
  assert.equal(result.text, 'Hello');
  assert.deepEqual(tokens, ['Hel', 'lo']);
});

test('a model-listing endpoint that is absent is not treated as an outage', async () => {
  const probe = await withServer(async (req, res) => {
    await readBody(req);
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  }, (baseUrl) => providers.probeProvider(resolvedFor({ baseUrl })));

  assert.equal(probe.online, true);
  assert.deepEqual(probe.models, ['test-model']);
});
