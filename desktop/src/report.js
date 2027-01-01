// Native observations for the exam shell.
//
// Electron-free and dependency-free so it can be unit tested without downloading
// the Electron runtime and so the future Android shell can reuse the same
// vocabulary. The web page owns the DOM signals (tab switch, copy/paste, idle,
// ...); this module owns the proof that a paper was closed without submitting.
//
// Nothing here decides a grade; it only turns a window session into the payload
// the forced-exit ingest endpoint already accepts.

function cleanId(value, max = 80) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function asDate(value, fallback) {
  const date = value ? new Date(value) : null;
  if (date && !Number.isNaN(date.getTime())) return date.toISOString();
  return fallback ? new Date(fallback).toISOString() : '';
}

// The sitting marker the main process writes while a paper is on screen. It is
// the proof that the app was closed without submitting: it survives a hard
// kill (Task Manager, power loss) and is consumed on the next launch.
function normalizeSittingMeta(meta) {
  if (!meta || typeof meta !== 'object') return null;
  const sessionId = cleanId(meta.sessionId, 64);
  if (!sessionId) return null;
  return {
    sessionId,
    examId: cleanId(meta.examId, 64),
    studentId: cleanId(meta.studentId, 80)
  };
}

function makeSittingMarker(meta, { now = Date.now(), serverUrl = '', appVersion = '', reportId = '' } = {}) {
  const clean = normalizeSittingMeta(meta);
  if (!clean) return null;
  const at = new Date(now).toISOString();
  return {
    reportId: cleanId(reportId, 80) || `exit_${now.toString(36)}_${Math.random().toString(36).slice(2, 10)}`,
    sessionId: clean.sessionId,
    examId: clean.examId,
    studentId: clean.studentId,
    startedAt: at,
    lastAliveAt: at,
    serverUrl: cleanId(serverUrl, 200),
    appVersion: cleanId(appVersion, 40),
    exitHint: '',
    exitAt: null
  };
}

// Refresh the liveness stamp without losing the start time or report id.
function touchMarker(marker, now = Date.now()) {
  if (!marker) return null;
  return { ...marker, lastAliveAt: new Date(now).toISOString() };
}

// Record how the app went away. The reason is a hint for the invigilator, not a
// verdict: a power loss and an End Task are indistinguishable from inside the
// process, so both arrive as a stale marker on the next launch.
function markExit(marker, { reason = '', now = Date.now() } = {}) {
  if (!marker) return null;
  return {
    ...marker,
    exitHint: cleanId(reason, 40),
    exitAt: new Date(now).toISOString()
  };
}

// The payload sent to POST /api/exams/shell/exit-report. Never includes the
// auth token; the main process adds that only in the Authorization header.
function buildExitReport(marker, { reason = '', now = Date.now() } = {}) {
  if (!marker || !marker.sessionId) return null;
  return {
    reportId: marker.reportId,
    sessionId: marker.sessionId,
    examId: marker.examId || '',
    reason: cleanId(reason || marker.exitHint, 40) || 'app-terminated',
    at: asDate(marker.exitAt, now) || new Date(now).toISOString(),
    startedAt: asDate(marker.startedAt, now) || '',
    lastAliveAt: asDate(marker.lastAliveAt, now) || '',
    appVersion: marker.appVersion || '',
    platform: 'desktop'
  };
}

module.exports = {
  normalizeSittingMeta,
  makeSittingMarker,
  touchMarker,
  markExit,
  buildExitReport
};
