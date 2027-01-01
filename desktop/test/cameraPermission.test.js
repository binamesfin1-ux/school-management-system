const test = require('node:test');
const assert = require('node:assert/strict');
const { cameraMediaAllowed } = require('../src/cameraPermission');

test('allows a video-only media request', () => {
  assert.equal(cameraMediaAllowed({ mediaTypes: ['video'] }), true);
  assert.equal(cameraMediaAllowed({ mediaType: 'video' }), true);
});

test("allows Chromium's preliminary unknown media check", () => {
  assert.equal(cameraMediaAllowed({ mediaType: 'unknown' }), true);
  assert.equal(cameraMediaAllowed({}), true);
  assert.equal(cameraMediaAllowed(null), true);
});

test('never allows microphone or mixed audio requests', () => {
  assert.equal(cameraMediaAllowed({ mediaTypes: ['audio'] }), false);
  assert.equal(cameraMediaAllowed({ mediaType: 'audio' }), false);
  assert.equal(cameraMediaAllowed({ mediaTypes: ['video', 'audio'] }), false);
  assert.equal(cameraMediaAllowed({ mediaTypes: ['unknown', 'audio'] }), false);
});
