const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  buildSignedHeaders,
  canonicalRequest,
  signExamShellRequest,
  normalizeExamKey,
  isValidExamKey,
  normalizeDeviceId
} = require('../src/shellAuth');

test('a request is signed with every header the server checks', () => {
  const headers = buildSignedHeaders({
    key: 'lab-key-1234',
    deviceId: 'pc-14',
    method: 'POST',
    path: '/api/exams/abc/start',
    now: 1700000000000,
    nonce: '0123456789abcdef0123456789abcdef'
  });

  assert.equal(headers['x-exam-shell-device'], 'pc-14');
  assert.equal(headers['x-exam-shell-timestamp'], '1700000000000');
  assert.equal(headers['x-exam-shell-nonce'], '0123456789abcdef0123456789abcdef');
  assert.match(headers['x-exam-shell-signature'], /^[a-f0-9]{64}$/);
});

test('the signature covers method, path, device, time and nonce', () => {
  const base = {
    key: 'lab-key-1234',
    deviceId: 'pc-14',
    timestamp: '1700000000000',
    nonce: '0123456789abcdef0123456789abcdef',
    method: 'GET'
  };
  const expected = signExamShellRequest({ ...base, path: '/api/exams/abc/session' });

  assert.equal(
    canonicalRequest({ ...base, path: '/api/exams/abc/session' }),
    'pc-14\n1700000000000\n0123456789abcdef0123456789abcdef\nGET\n/api/exams/abc/session'
  );
  assert.equal(
    signExamShellRequest({ ...base, path: '/api/exams/abc/session' }),
    expected
  );
  assert.notEqual(
    signExamShellRequest({ ...base, method: 'POST', path: '/api/exams/abc/session' }),
    expected
  );
  assert.notEqual(
    signExamShellRequest({ ...base, path: '/api/exams/other/session' }),
    expected
  );
});

test('no key means no signing, and a short key is rejected by setup', () => {
  assert.deepEqual(buildSignedHeaders({ key: '', deviceId: 'pc-14', method: 'GET', path: '/x' }), {});
  assert.equal(normalizeExamKey('  lab-key-1234  '), 'lab-key-1234');
  assert.equal(isValidExamKey(''), true, 'optional when the server does not require it');
  assert.equal(isValidExamKey('short'), false);
  assert.equal(isValidExamKey('long-enough'), true);
});

test('a device id is limited to the characters the server accepts', () => {
  assert.equal(normalizeDeviceId('lab-pc-14'), 'lab-pc-14');
  assert.equal(normalizeDeviceId('bad id with spaces'), '');
  assert.equal(normalizeDeviceId('x'), '');
});
