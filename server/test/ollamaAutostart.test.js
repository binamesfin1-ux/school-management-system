const { test } = require('node:test');
const assert = require('node:assert/strict');
const net = require('net');
const {
  ensureOllamaRunning,
  parseBaseUrl,
  isLocalHost,
  autostartEnabled
} = require('../src/services/ollamaAutostart');

const PREV_AUTOSTART = process.env.OLLAMA_AUTOSTART;

function restoreAutostart() {
  if (PREV_AUTOSTART === undefined) delete process.env.OLLAMA_AUTOSTART;
  else process.env.OLLAMA_AUTOSTART = PREV_AUTOSTART;
}

test('parseBaseUrl understands localhost, IPv6 and implicit ports', () => {
  assert.deepEqual(parseBaseUrl('http://localhost:11434'), { host: 'localhost', port: 11434 });
  assert.deepEqual(parseBaseUrl('http://[::1]:11434'), { host: '::1', port: 11434 });
  assert.deepEqual(parseBaseUrl('https://ollama.example.com'), { host: 'ollama.example.com', port: 443 });
  assert.equal(parseBaseUrl('not a url'), null);
});

test('isLocalHost only accepts loopback names', () => {
  assert.equal(isLocalHost('localhost'), true);
  assert.equal(isLocalHost('127.0.0.1'), true);
  assert.equal(isLocalHost('::1'), true);
  assert.equal(isLocalHost('0.0.0.0'), true);
  assert.equal(isLocalHost('192.168.1.20'), false);
  assert.equal(isLocalHost('ollama.example.com'), false);
});

test('OLLAMA_AUTOSTART=false/0/off/no disables the attempt', async () => {
  try {
    for (const value of ['false', '0', 'off', 'no', 'FALSE']) {
      process.env.OLLAMA_AUTOSTART = value;
      assert.equal(autostartEnabled(), false, `${value} must disable autostart`);
      const result = await ensureOllamaRunning({ baseUrl: 'http://127.0.0.1:9' });
      assert.deepEqual(result, {
        attempted: false,
        started: false,
        alreadyRunning: false,
        reason: 'disabled'
      });
    }
  } finally {
    restoreAutostart();
  }
});

test('a remote Ollama endpoint is never started locally', async () => {
  try {
    process.env.OLLAMA_AUTOSTART = 'true';
    const result = await ensureOllamaRunning({ baseUrl: 'https://ollama.example.com:443' });
    assert.deepEqual(result, {
      attempted: false,
      started: false,
      alreadyRunning: false,
      reason: 'remote'
    });
  } finally {
    restoreAutostart();
  }
});

test('an already listening local daemon is detected without spawning', async () => {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    process.env.OLLAMA_AUTOSTART = 'true';
    const result = await ensureOllamaRunning({ baseUrl: `http://127.0.0.1:${port}` });
    assert.equal(result.alreadyRunning, true);
    assert.equal(result.attempted, false);
    assert.equal(result.started, false);
    assert.equal(result.reason, 'running');
  } finally {
    restoreAutostart();
    await new Promise((resolve) => server.close(resolve));
  }
});
