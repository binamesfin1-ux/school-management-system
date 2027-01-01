const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeSittingMeta,
  makeSittingMarker,
  touchMarker,
  markExit,
  buildExitReport
} = require('../src/report');

// The shell must prove a paper was closed without submitting, and the proof
// must survive a hard kill. These tests pin the marker/report shape.

describe('sitting marker', () => {
  test('requires a session id and trims the identity fields', () => {
    assert.equal(normalizeSittingMeta(null), null);
    assert.equal(normalizeSittingMeta({ examId: 'x' }), null);
    assert.deepEqual(
      normalizeSittingMeta({ sessionId: '  s1  ', examId: 'e1', studentId: 'STU1' }),
      { sessionId: 's1', examId: 'e1', studentId: 'STU1' }
    );
  });

  test('creating a marker keeps a stable report id across liveness updates', () => {
    const marker = makeSittingMarker(
      { sessionId: 's1', examId: 'e1', studentId: 'STU1' },
      { now: Date.UTC(2026, 0, 1, 10, 0, 0), serverUrl: 'https://exams.school.et', appVersion: '0.1.0', reportId: 'r1' }
    );
    assert.equal(marker.reportId, 'r1');
    assert.equal(marker.startedAt, '2026-01-01T10:00:00.000Z');
    assert.equal(marker.lastAliveAt, marker.startedAt);
    assert.equal(marker.exitHint, '');
    assert.equal(marker.exitAt, null);

    const touched = touchMarker(marker, Date.UTC(2026, 0, 1, 10, 5, 0));
    assert.equal(touched.reportId, 'r1');
    assert.equal(touched.startedAt, marker.startedAt);
    assert.equal(touched.lastAliveAt, '2026-01-01T10:05:00.000Z');

    const exited = markExit(touched, { reason: 'system-shutdown', now: Date.UTC(2026, 0, 1, 10, 6, 0) });
    assert.equal(exited.exitHint, 'system-shutdown');
    assert.equal(exited.exitAt, '2026-01-01T10:06:00.000Z');
  });

  test('builds the report payload without ever carrying a token', () => {
    const marker = makeSittingMarker(
      { sessionId: 's1', examId: 'e1', studentId: 'STU1' },
      { now: Date.UTC(2026, 0, 1, 10, 0, 0), appVersion: '0.1.0', reportId: 'r1' }
    );
    const exited = markExit(marker, { reason: 'app-terminated', now: Date.UTC(2026, 0, 1, 10, 7, 0) });
    const payload = buildExitReport(exited);
    assert.deepEqual(Object.keys(payload).sort(), [
      'appVersion', 'at', 'examId', 'lastAliveAt', 'platform', 'reason', 'reportId', 'sessionId', 'startedAt'
    ]);
    assert.equal(payload.reportId, 'r1');
    assert.equal(payload.reason, 'app-terminated');
    assert.equal(payload.at, '2026-01-01T10:07:00.000Z');
    assert.equal(payload.platform, 'desktop');
    assert.equal(payload.authToken, undefined);
    assert.equal(payload.studentId, undefined, 'the server identifies the student from the token, not the body');
  });

  test('a marker with no recorded exit still reports when it is found stale', () => {
    const marker = makeSittingMarker({ sessionId: 's1' }, { now: 0 });
    const payload = buildExitReport(marker, { now: 5000 });
    assert.equal(payload.reason, 'app-terminated');
    assert.equal(payload.at, '1970-01-01T00:00:05.000Z');
  });
});
