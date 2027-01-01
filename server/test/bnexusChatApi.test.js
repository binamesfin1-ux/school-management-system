const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

// BnexusAI chat transport — CLI parity.
//
// The web chat used to call Ollama's /api/generate with a prompt that hand-glued
// <|user|>/<|assistant|> markers. Those only match some model families, so on the
// default gemma model the reply rambled, refused, and generated far more tokens
// than needed: slow, and prone to "as an AI developed by …" answers. The CLI
// instead uses /api/chat and lets Ollama apply the model's own template.
//
// This suite stands up a fake Ollama and asserts the chat path:
//   - POSTs to /api/chat (not /api/generate),
//   - forwards the messages array verbatim,
//   - streams message.content tokens live,
//   - never emits the old <|user|>/<|assistant|> markers.
// The single-prompt helpers (quiz/plan/translate) keep using /api/generate.

let server;
let ai;
const seen = [];

function handle(req, res, body) {
  seen.push({ url: req.url, method: req.method, body });
  if (req.method === 'POST' && req.url === '/api/chat') {
    const parsed = JSON.parse(body || '{}');
    if (parsed.stream) {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      res.write(JSON.stringify({ message: { role: 'assistant', content: 'Hel' } }) + '\n');
      res.write(JSON.stringify({ message: { role: 'assistant', content: 'lo' } }) + '\n');
      res.write(JSON.stringify({ done: true }) + '\n');
      res.end();
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: { role: 'assistant', content: 'Hello from chat' } }));
    }
    return;
  }
  if (req.method === 'POST' && req.url === '/api/generate') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ response: 'generated text' }));
    return;
  }
  res.writeHead(404);
  res.end('not found');
}

before(async () => {
  // Force the local Ollama path and point it at the fake server BEFORE ai.js is
  // required — the module reads its configuration once at load time.
  process.env.OPENAI_API_KEY = '';
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => handle(req, res, body));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  process.env.OLLAMA_BASE_URL = `http://127.0.0.1:${server.address().port}`;
  ai = require('../src/services/ai');
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
});

test('chat completion posts to /api/chat and reads the assistant message', async () => {
  seen.length = 0;
  const messages = [
    { role: 'system', content: 'You are BnexusAI.' },
    { role: 'user', content: 'Hello' }
  ];
  const r = await ai.queryOllamaChatDetailed(messages, 'test-model', { numPredict: 50 });
  assert.equal(r.ok, true);
  assert.equal(r.text, 'Hello from chat');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, '/api/chat');
  assert.equal(seen[0].method, 'POST');
  const sent = JSON.parse(seen[0].body);
  assert.equal(sent.model, 'test-model');
  assert.equal(sent.stream, false);
  assert.deepEqual(sent.messages, messages);
  assert.ok(!seen[0].body.includes('<|user|>'), 'must not hand-glue prompt markers');
});

test('streaming chat delivers tokens as they arrive and returns the full text', async () => {
  seen.length = 0;
  const tokens = [];
  const r = await ai.queryOllamaChatDetailedStream(
    [{ role: 'user', content: 'Hi' }],
    'test-model',
    { numPredict: 50 },
    t => tokens.push(t)
  );
  assert.equal(r.ok, true);
  assert.equal(r.text, 'Hello');
  assert.deepEqual(tokens, ['Hel', 'lo']);
  assert.equal(seen[0].url, '/api/chat');
  assert.equal(JSON.parse(seen[0].body).stream, true);
});

test('single-prompt helpers still use /api/generate', async () => {
  seen.length = 0;
  const r = await ai.queryOllamaDetailed('Write a quiz', 'test-model', { numPredict: 50 });
  assert.equal(r.ok, true);
  assert.equal(r.text, 'generated text');
  assert.equal(seen[0].url, '/api/generate');
});
