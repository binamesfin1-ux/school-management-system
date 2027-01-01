const express = require('express');
const path = require('node:path');
const fs = require('node:fs');
const mongoose = require('mongoose');
const router = express.Router();
const { ExamSession } = require('../models');
const { requireStudent, requireAdmin } = require('../middleware/auth');
const { requireExamShell } = require('../middleware/examShell');
const rateLimit = require('../middleware/rateLimit');
const { makeUploader } = require('../utils/upload');
const { PHOTO_MB, describeUploadError } = require('../utils/uploadLimits');
const { imageBytesMatchExt } = require('../utils/imageBytes');
const { normalizeProctorEvent } = require('../services/proctor');
const {
  isFocusLossEvent, recordFocusLossAtomic, shouldAutoSubmit, autoSubmitSession, touchHeartbeat
} = require('../services/examLockdown');
const { notifyAdmins } = require('../ws');

// Proctoring ingest.
//
// REPORT-ONLY: these endpoints record observations for staff review. They never
// grade, submit, or fail an exam -- that decision lives nowhere, on purpose.
//
// Two producers write here: the exam page (batched in-page signals) and the
// browser extension (tab/URL activity), which may fire while the exam tab is
// backgrounded and so cannot rely on the page's WebSocket. Both authenticate as
// the student and are checked against the session's owner.

const proctorLimiter = rateLimit({
  max: 300,
  windowMs: 60 * 1000,
  scope: 'exam.proctor',
  message: 'Too many proctoring reports. Slow down.'
});

// A hard ceiling per sitting, so a runaway or hostile client cannot grow one
// document without bound. Well above any plausible legitimate session.
const MAX_EVENTS_PER_SESSION = 2000;

// Camera snapshots are larger than a JSON event, so they get their own ceiling
// and their own rate limit. A normal sitting produces a handful; forty leaves
// room for a repeatedly raised phone without letting a stuck detector fill the
// disk.
const MAX_CAMERA_EVIDENCE_PER_SESSION = 40;
const evidenceUpload = makeUploader('exam-evidence', ['.jpg', '.jpeg', '.png', '.webp'], PHOTO_MB);

const cameraEvidenceLimiter = rateLimit({
  max: 30,
  windowMs: 60 * 1000,
  scope: 'exam.camera.evidence',
  message: 'Too many camera snapshots. Slow down.'
});

function removeEvidenceFile(file) {
  if (!file || !file.path) return;
  try { fs.unlinkSync(file.path); } catch { /* already gone */ }
}

// Multer writes the file before the route runs. A size/type failure must become
// a sentence the shell can log, not a bare 500.
function runEvidenceUpload(req, res, next) {
  evidenceUpload.upload.single('photo')(req, res, (err) => {
    if (!err) return next();
    const message = describeUploadError(err, PHOTO_MB) || 'Could not upload the camera snapshot.';
    return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: message });
  });
}

function evidenceUrlFor(sessionId, file) {
  return `/api/exams/proctor/evidence/${sessionId}/${encodeURIComponent(file)}`;
}

function safeEvidenceLabels(raw) {
  let parsed = [];
  try { parsed = JSON.parse(raw || '[]'); } catch { parsed = []; }
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter((label) => typeof label === 'string' && label.trim())
    .slice(0, 5)
    .map((label) => label.trim().slice(0, 40));
}

function clientSource(body) {
  const source = body && body.source;
  if (source === 'extension') return 'extension';
  if (source === 'shell') return 'shell';
  return 'page';
}

async function ownedSession(req, sessionId) {
  if (!sessionId) return null;
  // Ownership is part of the filter, not a check afterwards: a student must not
  // be able to write proctor data into a classmate's session.
  return ExamSession.findOne({ _id: sessionId, studentId: req.session.student_id });
}

// POST /api/exams/proctor/events
// Body: { sessionId, source?: 'page'|'extension', events: [{ type, at, durationMs, url, title, keyCombo, detail }] }
// `events` is capped per request; unknown event types are dropped.
router.post('/proctor/events', requireStudent, proctorLimiter, async (req, res) => {
  try {
    const sessionId = req.body && req.body.sessionId;
    let incoming = Array.isArray(req.body && req.body.events) ? req.body.events : [];
    // Allow a single event posted directly as the body.
    if (incoming.length === 0 && req.body && req.body.type) incoming = [req.body];
    if (!sessionId) return res.status(400).json({ error: 'sessionId required' });
    if (incoming.length === 0) return res.json({ ok: true, recorded: 0 });

    const session = await ownedSession(req, sessionId);
    if (!session) return res.status(404).json({ error: 'Session not found' });
    if (session.status !== 'in_progress') {
      return res.status(409).json({ error: 'Session is not in progress' });
    }

    const source = clientSource(req.body);
    // A page event from the open paper also proves the student has entered it,
    // so a lost ready call cannot leave strict enforcement permanently dormant.
    if (req.body && req.body.secureMode === true && !session.secureModeAt) {
      session.secureModeAt = new Date();
    }
    let recorded = 0;
    let last = null;
    let sawFocusLoss = false;
    for (const raw of incoming.slice(0, 100)) {
      if ((session.cheatFlags || 0) >= MAX_EVENTS_PER_SESSION) break;
      session.cheatFlags = (session.cheatFlags || 0) + 1;
      const ev = normalizeProctorEvent(raw, { source, total: session.cheatFlags });
      if (!ev) {
        // Unrecognised type: undo the provisional increment rather than let the
        // counter drift away from the stored events.
        session.cheatFlags -= 1;
        continue;
      }
      session.cheatEvents.push(ev);
      // Strict sittings also track how many times the student left. The
      // conditional update is debounced inside MongoDB, so visibilitychange +
      // blur for the same tab switch is one loss rather than two even when the
      // two requests race.
      if (isFocusLossEvent(ev.type)) sawFocusLoss = true;
      last = ev;
      recorded += 1;
    }

    let autoSubmitted = false;
    let focusSession = null;
    if (recorded > 0) {
      // Only a page event proves the paper is open. An extension event can
      // arrive while the tab is backgrounded, so it must not refresh the
      // heartbeat and keep an abandoned strict sitting alive.
      if (source === 'page') touchHeartbeat(session);
      await session.save();
      // Live alert to invigilators, matching the in-page WebSocket path.
      notifyAdmins(String(session.schoolId || req.session.school_id), {
        type: 'cheat_alert',
        examId: String(session.examId),
        sessionId: String(session._id),
        studentId: req.session.student_id,
        event: last.type,
        durationMs: last.durationMs,
        url: last.url,
        title: last.title,
        keyCombo: last.keyCombo,
        flags: session.cheatFlags,
        at: last.at
      });

      // Strict mode only: the server, not the page, ends the sitting once the
      // threshold is crossed. Closing the browser cannot avoid this. One batch
      // is one moment, so a batch of focus events counts as a single loss.
      if (sawFocusLoss) {
        focusSession = await recordFocusLossAtomic(session._id);
        if (focusSession && shouldAutoSubmit(focusSession)) {
          autoSubmitted = await autoSubmitSession(focusSession, 'lockdown_focus_loss_limit');
        }
      }
    }
    return res.json({
      ok: true,
      recorded,
      cheatFlags: session.cheatFlags,
      focusLostCount: (focusSession || session).focusLostCount || 0,
      autoSubmitted
    });
  } catch (err) {
    console.error('[proctor.js]', req.method, req.originalUrl, err);
    return res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/exams/proctor/extension-ping
// The extension announces itself once per sitting so the paper records that
// coverage was present (and its version), instead of it being unknowable whether
// the absence of tab events meant "no switching" or "no extension".
router.post('/proctor/extension-ping', requireStudent, proctorLimiter, async (req, res) => {
  try {
    const sessionId = req.body && req.body.sessionId;
    const session = await ownedSession(req, sessionId);
    if (!session) return res.status(404).json({ error: 'Session not found' });
    session.proctorExtensionSeen = true;
    const version = req.body && req.body.version;
    if (typeof version === 'string' && version) session.proctorExtensionVersion = version.slice(0, 40);
    await session.save();
    return res.json({ ok: true });
  } catch (err) {
    console.error('[proctor.js]', req.method, req.originalUrl, err);
    return res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/exams/proctor/consent
// Records that the student acknowledged the monitoring notice before the paper
// opened. Stored on the sitting so a report can show the student was informed.
router.post('/proctor/consent', requireStudent, async (req, res) => {
  try {
    const sessionId = req.body && req.body.sessionId;
    const session = await ownedSession(req, sessionId);
    if (!session) return res.status(404).json({ error: 'Session not found' });
    if (!session.monitoringConsentAt) session.monitoringConsentAt = new Date();
    await session.save();
    return res.json({ ok: true, monitoringConsentAt: session.monitoringConsentAt });
  } catch (err) {
    console.error('[proctor.js]', req.method, req.originalUrl, err);
    return res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/exams/shell/exit-report
// Body: { sessionId, reportId, reason?, at? }
//
// The native exam shell writes a marker while a paper is open. If the app is
// force-closed (End Task, crash, power loss, shutdown), the next launch posts
// that marker here. This endpoint deliberately does NOT submit, grade or fail
// the paper -- it records one `forced_exit` observation for the invigilator.
//
// Idempotent by `reportId`: the shell retries until the server confirms, so a
// lost response must not create a second event. A late report is still accepted
// after the sitting was submitted or invalidated, because the evidence that the
// app disappeared is still useful.
router.post('/shell/exit-report', requireStudent, proctorLimiter, async (req, res) => {
  try {
    const body = req.body || {};
    const sessionId = body.sessionId;
    const reportId = typeof body.reportId === 'string' ? body.reportId.trim().slice(0, 80) : '';
    if (!sessionId) return res.status(400).json({ error: 'sessionId required' });
    if (!reportId) return res.status(400).json({ error: 'reportId required' });

    const session = await ownedSession(req, sessionId);
    if (!session) return res.status(404).json({ error: 'Session not found' });

    const duplicate = (session.cheatEvents || []).some(
      (ev) => ev.type === 'forced_exit' && ev.reportId === reportId
    );
    if (duplicate) {
      return res.json({
        ok: true, duplicate: true, recorded: 0, cheatFlags: session.cheatFlags || 0
      });
    }

    if ((session.cheatFlags || 0) >= MAX_EVENTS_PER_SESSION) {
      return res.json({
        ok: true, recorded: 0, capped: true, cheatFlags: session.cheatFlags
      });
    }

    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 60) : '';
    const detail = reason
      ? `Exam app was closed without submitting (${reason}).`
      : 'Exam app was closed without submitting.';

    session.cheatFlags = (session.cheatFlags || 0) + 1;
    const ev = normalizeProctorEvent(
      { type: 'forced_exit', reportId, at: body.at, detail },
      { source: 'shell', total: session.cheatFlags }
    );
    if (!ev) {
      session.cheatFlags -= 1;
      return res.status(400).json({ error: 'Invalid report' });
    }

    session.cheatEvents.push(ev);
    await session.save();

    notifyAdmins(String(session.schoolId || req.session.school_id), {
      type: 'cheat_alert',
      examId: String(session.examId),
      sessionId: String(session._id),
      studentId: req.session.student_id,
      event: 'forced_exit',
      detail: ev.detail,
      reportId,
      flags: session.cheatFlags,
      at: ev.at
    });

    return res.json({ ok: true, recorded: 1, cheatFlags: session.cheatFlags });
  } catch (err) {
    console.error('[proctor.js]', req.method, req.originalUrl, err);
    return res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/exams/proctor/camera-evidence
// Multipart: photo, sessionId, score, labels
//
// The hidden camera monitor in the native shell posts one still frame after the
// local detector confirms a `cell phone` in more than one frame. The image is
// stored privately and one `camera_phone` observation is attached to the
// student's own sitting. REPORT-ONLY: no grade, submit or automatic failure.
router.post(
  '/proctor/camera-evidence',
  requireStudent,
  requireExamShell,
  cameraEvidenceLimiter,
  runEvidenceUpload,
  async (req, res) => {
    const file = req.file;
    try {
      if (!file) return res.status(400).json({ error: 'A camera snapshot is required.' });
      const sessionId = req.body && req.body.sessionId;
      if (!sessionId || !mongoose.Types.ObjectId.isValid(String(sessionId))) {
        removeEvidenceFile(file);
        return res.status(400).json({ error: 'sessionId required' });
      }

      const session = await ownedSession(req, sessionId);
      if (!session) {
        removeEvidenceFile(file);
        return res.status(404).json({ error: 'Session not found' });
      }
      if (session.status !== 'in_progress') {
        removeEvidenceFile(file);
        return res.status(409).json({ error: 'Session is not in progress' });
      }

      const extension = path.extname(file.originalname || '').toLowerCase();
      try {
        const head = fs.readFileSync(file.path);
        if (!imageBytesMatchExt(head, extension)) {
          removeEvidenceFile(file);
          return res.status(400).json({ error: 'That camera snapshot is not a valid JPG, PNG or WebP image.' });
        }
      } catch {
        removeEvidenceFile(file);
        return res.status(400).json({ error: 'That camera snapshot could not be read.' });
      }

      const already = (session.cheatEvents || [])
        .filter((ev) => ev.type === 'camera_phone').length;
      if (already >= MAX_CAMERA_EVIDENCE_PER_SESSION) {
        removeEvidenceFile(file);
        return res.json({
          ok: true, recorded: 0, capped: true, cheatFlags: session.cheatFlags || 0
        });
      }

      const rawScore = Number(req.body && req.body.score);
      const score = Number.isFinite(rawScore) ? Math.min(1, Math.max(0, rawScore)) : 0;
      const labels = safeEvidenceLabels(req.body && req.body.labels);
      const detail = score > 0
        ? `Phone detected in the camera frame (confidence ${Math.round(score * 100)}%).`
        : 'Phone detected in the camera frame.';

      session.cheatFlags = (session.cheatFlags || 0) + 1;
      const ev = normalizeProctorEvent(
        { type: 'camera_phone', at: new Date(), detail },
        { source: 'shell', total: session.cheatFlags }
      );
      if (!ev) {
        session.cheatFlags -= 1;
        removeEvidenceFile(file);
        return res.status(400).json({ error: 'Invalid camera evidence.' });
      }
      ev.evidenceFile = path.basename(file.filename);
      session.cheatEvents.push(ev);
      await session.save();

      const evidenceUrl = evidenceUrlFor(session._id, ev.evidenceFile);
      notifyAdmins(String(session.schoolId || req.session.school_id), {
        type: 'cheat_alert',
        examId: String(session.examId),
        sessionId: String(session._id),
        studentId: req.session.student_id,
        event: 'camera_phone',
        detail: ev.detail,
        labels,
        evidenceFile: ev.evidenceFile,
        evidenceUrl,
        flags: session.cheatFlags,
        at: ev.at
      });

      return res.json({
        ok: true,
        recorded: 1,
        cheatFlags: session.cheatFlags,
        evidenceFile: ev.evidenceFile,
        evidenceUrl
      });
    } catch (err) {
      removeEvidenceFile(file);
      console.error('[proctor.js]', req.method, req.originalUrl, err);
      return res.status(500).json({ error: 'Server error' });
    }
  }
);

// GET /api/exams/proctor/evidence/:sessionId/:file
// Staff-only image download. The file must be referenced by a camera event on a
// session in the caller's school, so a guessed filename cannot read another
// student's evidence and the raw /uploads path is never exposed.
router.get('/proctor/evidence/:sessionId/:file', requireAdmin, async (req, res) => {
  try {
    const { sessionId, file } = req.params;
    if (!mongoose.Types.ObjectId.isValid(String(sessionId))) {
      return res.status(400).json({ error: 'Invalid session id' });
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/.test(String(file || '')) || String(file).includes('..')) {
      return res.status(400).json({ error: 'Invalid evidence file' });
    }

    const session = await ExamSession.findOne({
      _id: sessionId,
      schoolId: req.session.school_id
    }).select('cheatEvents').lean();
    if (!session) return res.status(404).json({ error: 'Not found' });

    const referenced = (session.cheatEvents || []).some(
      (ev) => ev.type === 'camera_phone' && ev.evidenceFile === file
    );
    if (!referenced) return res.status(404).json({ error: 'Not found' });

    const root = path.resolve(evidenceUpload.UPLOAD_DIR);
    const absolute = path.resolve(root, file);
    if (!absolute.startsWith(root + path.sep)) {
      return res.status(400).json({ error: 'Invalid evidence file' });
    }
    if (!fs.existsSync(absolute)) return res.status(404).json({ error: 'Not found' });

    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    return res.sendFile(absolute);
  } catch (err) {
    console.error('[proctor.js]', req.method, req.originalUrl, err);
    return res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
