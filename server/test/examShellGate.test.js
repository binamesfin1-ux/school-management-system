const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const {
  requireExamShell,
  signExamShellRequest,
  isExamShellRequired
} = require('../src/middleware/examShell');

const KEY = 'lab-key-1234';
const DEVICE = 'pc-14';
const PATH = '/api/exams/abc/session';

function makeReq(overrides = {}) {
  return {
    method: 'GET',
    originalUrl: PATH,
    headers: {},
    ...overrides
  };
}

function signedHeaders({ key = KEY, deviceId = DEVICE, method = 'GET', path = PATH, timestamp = Date.now(), nonce }) {
  const cleanNonce = nonce || require('node:crypto').randomBytes(16).toString('hex');
  return {
    'x-exam-shell-device': deviceId,
    'x-exam-shell-timestamp': String(timestamp),
    'x-exam-shell-nonce': cleanNonce,
    'x-exam-shell-signature': signExamShellRequest({
      key, deviceId, timestamp, nonce: cleanNonce, method, path
    })
  };
}

function run(headers, req = makeReq()) {
  const result = { status: null, body: null, next: false };
  const res = {
    status(code) { result.status = code; return this; },
    json(body) { result.body = body; return this; }
  };
  requireExamShell({ ...req, headers }, res, () => { result.next = true; });
  return result;
}

beforeEach(() => {
  process.env.EXAM_SHELL_REQUIRED = '1';
  process.env.EXAM_SHELL_KEY = KEY;
});

afterEach(() => {
  delete process.env.EXAM_SHELL_REQUIRED;
  delete process.env.EXAM_SHELL_KEY;
});

test('the gate is off unless explicitly enabled', () => {
  delete process.env.EXAM_SHELL_REQUIRED;
  assert.equal(isExamShellRequired(), false);
  assert.equal(run({}).next, true);
});

test('a normal browser without shell headers is refused', () => {
  const result = run({});
  assert.equal(result.next, false);
  assert.equal(result.status, 403);
  assert.equal(result.body.code, 'exam_shell_required');
});

test('a correctly signed shell request is allowed once', () => {
  const nonce = '0123456789abcdef0123456789abcdef';
  assert.equal(run(signedHeaders({ nonce })).next, true);

  // A captured request must not work a second time.
  const replay = run(signedHeaders({ nonce }));
  assert.equal(replay.next, false);
  assert.equal(replay.status, 403);
  assert.equal(replay.body.code, 'exam_shell_replay');
});

test('a wrong signature, wrong path or stale clock is refused', () => {
  const wrongKey = signedHeaders({ key: 'not-the-key' });
  assert.equal(run(wrongKey).body.code, 'exam_shell_invalid');

  const wrongPath = signedHeaders({ path: '/api/exams/other/session' });
  assert.equal(run(wrongPath).body.code, 'exam_shell_invalid');

  const stale = signedHeaders({ timestamp: Date.now() - 10 * 60 * 1000 });
  assert.equal(run(stale).body.code, 'exam_shell_clock');
});

test('the gate fails closed when the server has no key configured', () => {
  delete process.env.EXAM_SHELL_KEY;
  const result = run(signedHeaders({}));
  assert.equal(result.status, 503);
  assert.equal(result.body.code, 'exam_shell_misconfigured');
});
