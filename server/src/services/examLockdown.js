// Exam lockdown policy.
//
// This module owns the rules that decide when a sitting is "locked" and when
// strict mode should end it. It is deliberately pure where it can be: routes,
// the WebSocket hub and the watchdog all ask the same functions, so a signal
// cannot be treated as a violation in one path and ignored in another.
//
// The honest boundary: a web page cannot stop Alt+Tab or a second browser.
// Lockdown makes leaving costly and visible (fullscreen, overlays, single-tab
// lock, server heartbeat) and, when the creator opts into `strict`, the server
// auto-submits after sustained absence. True device locking needs a kiosk or an
// exam browser; this layer is the strongest thing the app itself can enforce.

const LOCKDOWN_MODES = Object.freeze(['off', 'warn', 'strict']);

const DEFAULT_MODE = 'warn';
const DEFAULT_GRACE_SECONDS = 30;
const DEFAULT_AUTO_SUBMIT_AFTER = 3;

const MIN_GRACE_SECONDS = 5;
const MAX_GRACE_SECONDS = 300;
const MIN_AUTO_SUBMIT_AFTER = 1;
const MAX_AUTO_SUBMIT_AFTER = 20;

// Events that mean the student left the paper, as opposed to copying text or
// opening the right-click menu. Only these count towards the strict threshold;
// a clipboard event is recorded but must never end a sitting on its own.
const FOCUS_LOSS_EVENT_TYPES = new Set([
  'tab_switch',
  'window_blur',
  'new_tab',
  'tab_url_change',
  'nav_attempt',
  'link_click',
  'fullscreen_exit'
]);

// A single tab switch fires both visibilitychange and blur. The page already
// debounces them, but a REST replay or a second producer can still send both, so
// count at most one focus loss per this window.
const FOCUS_LOSS_DEBOUNCE_MS = 2500;

// How long a heartbeat may be silent before strict mode treats the student as
// gone. The page syncs every 5s, so the grace period is the real policy knob.
const WATCHDOG_INTERVAL_MS = 15000;

// A second client is refused only while the first is demonstrably alive. The
// page syncs every 5s, so 15s is generous without leaving a crashed tab
// blocking a genuine re-entry for the whole grace period.
const CLIENT_LOCK_WINDOW_MS = 15000;

function normalizeMode(value, fallback = DEFAULT_MODE) {
  const mode = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return LOCKDOWN_MODES.includes(mode) ? mode : fallback;
}

function clampInteger(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

// The policy as stored on an Exam, normalised so legacy exams (which predate
// lockdown) read as the safe default rather than `undefined`.
function settingsFromExam(exam) {
  return {
    mode: normalizeMode(exam && exam.lockdownMode),
    requireFullscreen: !(exam && exam.lockdownRequireFullscreen === false),
    graceSeconds: clampInteger(
      exam && exam.lockdownGraceSeconds,
      MIN_GRACE_SECONDS,
      MAX_GRACE_SECONDS,
      DEFAULT_GRACE_SECONDS
    ),
    autoSubmitAfter: clampInteger(
      exam && exam.lockdownAutoSubmitAfter,
      MIN_AUTO_SUBMIT_AFTER,
      MAX_AUTO_SUBMIT_AFTER,
      DEFAULT_AUTO_SUBMIT_AFTER
    )
  };
}

// Freeze the rules on the sitting when it starts. Editing the exam mid-sitting
// must not change the promise a student already agreed to, so every later read
// uses the session snapshot.
function applyLockdownSnapshot(session, exam) {
  const settings = settingsFromExam(exam);
  session.lockdownMode = settings.mode;
  session.lockdownRequireFullscreen = settings.requireFullscreen;
  session.lockdownGraceSeconds = settings.graceSeconds;
  session.lockdownAutoSubmitAfter = settings.autoSubmitAfter;
  session.lockdownSnapshotAt = new Date();
  return settings;
}

function settingsFromSession(session) {
  return {
    mode: normalizeMode(session && session.lockdownMode, 'off'),
    requireFullscreen: session ? session.lockdownRequireFullscreen !== false : true,
    graceSeconds: clampInteger(
      session && session.lockdownGraceSeconds,
      MIN_GRACE_SECONDS,
      MAX_GRACE_SECONDS,
      DEFAULT_GRACE_SECONDS
    ),
    autoSubmitAfter: clampInteger(
      session && session.lockdownAutoSubmitAfter,
      MIN_AUTO_SUBMIT_AFTER,
      MAX_AUTO_SUBMIT_AFTER,
      DEFAULT_AUTO_SUBMIT_AFTER
    )
  };
}

// Normalise a creator's form/API input. Used by the admin routes so a bad
// number is clamped rather than stored, and an unknown mode falls back to the
// safe default instead of quietly becoming `undefined`.
function settingsFromInput(body) {
  const source = body || {};
  return {
    mode: normalizeMode(source.lockdownMode),
    requireFullscreen: source.lockdownRequireFullscreen !== false,
    graceSeconds: clampInteger(
      source.lockdownGraceSeconds,
      MIN_GRACE_SECONDS,
      MAX_GRACE_SECONDS,
      DEFAULT_GRACE_SECONDS
    ),
    autoSubmitAfter: clampInteger(
      source.lockdownAutoSubmitAfter,
      MIN_AUTO_SUBMIT_AFTER,
      MAX_AUTO_SUBMIT_AFTER,
      DEFAULT_AUTO_SUBMIT_AFTER
    )
  };
}

function isLockdownActive(session) {
  return settingsFromSession(session).mode !== 'off';
}

function isStrict(session) {
  return settingsFromSession(session).mode === 'strict';
}

function isFocusLossEvent(type) {
  return FOCUS_LOSS_EVENT_TYPES.has(type);
}

// Increment the focus-loss counter for a real "left the paper" event. Returns
// true when the event counted, so the caller knows whether to re-check the
// auto-submit threshold.
function recordFocusLoss(session, event) {
  if (!session || !event || !isFocusLossEvent(event.type)) return false;
  if (!isStrict(session)) return false;
  // Count on the server clock. A client-supplied `at` is useful in the report
  // but must not let a caller backdate events to dodge the debounce.
  const at = Date.now();
  const last = session.lastFocusLossAt ? new Date(session.lastFocusLossAt).getTime() : 0;
  if (Number.isFinite(at) && Number.isFinite(last) && at - last < FOCUS_LOSS_DEBOUNCE_MS) {
    return false;
  }
  session.focusLostCount = (session.focusLostCount || 0) + 1;
  if (Number.isFinite(at)) session.lastFocusLossAt = new Date(at);
  return true;
}

// Atomic version for the ingest paths. Two proctoring producers can report the
// same switch at the same time (the page sends visibilitychange and blur), and
// two server requests reading the same document would otherwise both increment
// it. The conditional update applies the debounce inside MongoDB, so a tab
// switch is counted once no matter how many requests race.
async function recordFocusLossAtomic(sessionId) {
  if (!sessionId) return null;
  const { ExamSession } = require('../models');
  const now = new Date();
  const cutoff = new Date(now.getTime() - FOCUS_LOSS_DEBOUNCE_MS);
  return ExamSession.findOneAndUpdate(
    {
      _id: sessionId,
      status: 'in_progress',
      lockdownMode: 'strict',
      // Only count after the student has actually opened the paper. The consent
      // and secure-mode screens are not part of the sitting.
      secureModeAt: { $ne: null },
      $or: [
        { lastFocusLossAt: null },
        { lastFocusLossAt: { $lt: cutoff } }
      ]
    },
    {
      $inc: { focusLostCount: 1 },
      $set: { lastFocusLossAt: now }
    },
    { returnDocument: 'after' }
  );
}

function shouldAutoSubmit(session) {
  if (!isStrict(session)) return false;
  const limit = settingsFromSession(session).autoSubmitAfter;
  return (session.focusLostCount || 0) >= limit;
}

// Record that the paper is still open. Only a genuine page signal may refresh
// this: an extension ping proves the browser is alive, not that the exam page
// survived, so it must not keep a closed paper from timing out.
function touchHeartbeat(session, now = new Date()) {
  if (!session) return;
  session.lastHeartbeatAt = now instanceof Date ? now : new Date(now);
}

// One live client per sitting. A reload keeps the same id because the client
// stores it in sessionStorage; a second tab/device gets a new one and is
// refused while the first is still sending heartbeats.
function isClientLocked(session, clientId, now = Date.now()) {
  if (!session || !clientId) return false;
  if (settingsFromSession(session).mode === 'off') return false;
  const current = session.clientInstanceId;
  if (!current || current === clientId) return false;
  const seen = session.lastHeartbeatAt ? new Date(session.lastHeartbeatAt).getTime() : 0;
  return Number.isFinite(seen) && seen > 0 && now - seen < CLIENT_LOCK_WINDOW_MS;
}

// Attach the caller's client id and refresh the heartbeat. Used after the lock
// check has passed (or when there is nothing to compare against yet).
function adoptClient(session, clientId, now = new Date()) {
  if (!session) return;
  if (clientId) session.clientInstanceId = String(clientId).slice(0, 80);
  touchHeartbeat(session, now);
}

function heartbeatDeadline(session) {
  if (!session || !session.lastHeartbeatAt) return null;
  const grace = settingsFromSession(session).graceSeconds;
  return new Date(new Date(session.lastHeartbeatAt).getTime() + grace * 1000);
}

// A strict sitting is abandoned when its last heartbeat is older than the
// configured grace period. Legacy sessions with no heartbeat are never killed:
// the field was added after some sittings had already started.
function isHeartbeatStale(session, now = Date.now()) {
  if (!isStrict(session)) return false;
  if (!session.lastHeartbeatAt) return false;
  // A paper the student has not opened yet is not a live sitting. Without this,
  // reading the consent notice for longer than the grace period would submit a
  // strict exam before it started.
  if (!session.secureModeAt) return false;
  const deadline = heartbeatDeadline(session);
  return !!deadline && deadline.getTime() <= now;
}

// End a sitting from the server. The caller may be the proctor ingest, the
// realtime hub or the watchdog, so grading is loaded lazily to avoid a require
// cycle (grading itself imports models and behaviour services).
async function autoSubmitSession(session, reason) {
  if (!session || session.status !== 'in_progress') return false;
  const { Exam, ExamSession } = require('../models');
  const exam = await Exam.findOne({ _id: session.examId, schoolId: session.schoolId });
  if (!exam) return false;

  const autoSubmittedReason = String(reason || 'lockdown').slice(0, 120);
  // Claim the sitting atomically. The watchdog, the page's grace timer and the
  // proctor ingest can all reach this function at the same moment; only the
  // first may grade, or the paper would be written twice.
  const claimed = await ExamSession.findOneAndUpdate(
    // `autoSubmittedAt: null` makes the claim unique: two producers reaching
    // the threshold together must not both grade the same sitting.
    { _id: session._id, status: 'in_progress', autoSubmittedAt: null },
    { $set: { autoSubmittedAt: new Date(), autoSubmittedReason } },
    { returnDocument: 'after' }
  );
  if (!claimed) return false;

  // Re-read before grading. The student may have pressed Submit in the same
  // instant: if that won, their newest answers are already the record and this
  // pass must not grade (and overwrite) an older snapshot. If it has not saved
  // yet, the re-read at least grades the most recent synced answer set.
  const fresh = await ExamSession.findById(claimed._id);
  if (!fresh || fresh.status !== 'in_progress') {
    if (fresh && fresh.status === 'submitted') {
      // The student submitted first; do not label a self-submitted paper as
      // auto-submitted.
      await ExamSession.updateOne(
        { _id: claimed._id },
        { $set: { autoSubmittedAt: null, autoSubmittedReason: '' } }
      );
    }
    return false;
  }

  const { gradeExam } = require('./examGrading');
  await gradeExam(fresh, exam, true);

  try {
    const { notifyAdmins, sendTo } = require('../ws');
    notifyAdmins(String(claimed.schoolId), {
      type: 'exam_live_update',
      examId: String(claimed.examId),
      sessionId: String(claimed._id),
      studentId: claimed.studentId,
      reason: 'lockdown_auto_submit',
      autoSubmitReason
    });
    // Tell the page immediately so the student sees the outcome instead of a
    // paper that silently stops syncing. The student socket is keyed by the
    // student id, not the session id.
    sendTo(String(claimed.schoolId), 'student', claimed.studentId, {
      type: 'exam_force_submit',
      reason: autoSubmittedReason,
      sessionId: String(claimed._id)
    });
  } catch { /* the live board is a hint; the grade is the record */ }

  return true;
}

// Server-side watchdog. The page cannot be trusted to report its own absence,
// so strict sittings that stop sending heartbeats are closed here even if the
// tab was force-quit. `unref()` keeps the timer from holding a test process open.
function startExamLockdownWatchdog({ intervalMs = WATCHDOG_INTERVAL_MS, logger = console } = {}) {
  const tick = async () => {
    const { ExamSession } = require('../models');
    const sessions = await ExamSession.find({
      status: 'in_progress',
      lockdownMode: 'strict',
      secureModeAt: { $ne: null }
    }).limit(200);

    for (const session of sessions) {
      if (!isHeartbeatStale(session)) continue;
      try {
        await autoSubmitSession(session, 'lockdown_heartbeat_timeout');
      } catch (err) {
        logger.error?.('[examLockdown] auto-submit failed:', err.message);
      }
    }
  };

  const timer = setInterval(() => { void tick().catch(() => {}); }, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  return timer;
}

module.exports = {
  LOCKDOWN_MODES,
  DEFAULT_MODE,
  DEFAULT_GRACE_SECONDS,
  DEFAULT_AUTO_SUBMIT_AFTER,
  MIN_GRACE_SECONDS,
  MAX_GRACE_SECONDS,
  MIN_AUTO_SUBMIT_AFTER,
  MAX_AUTO_SUBMIT_AFTER,
  FOCUS_LOSS_EVENT_TYPES,
  CLIENT_LOCK_WINDOW_MS,
  normalizeMode,
  settingsFromExam,
  settingsFromInput,
  settingsFromSession,
  applyLockdownSnapshot,
  isLockdownActive,
  isStrict,
  isFocusLossEvent,
  recordFocusLoss,
  recordFocusLossAtomic,
  shouldAutoSubmit,
  touchHeartbeat,
  isClientLocked,
  adoptClient,
  heartbeatDeadline,
  isHeartbeatStale,
  autoSubmitSession,
  startExamLockdownWatchdog
};
