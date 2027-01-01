const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { startServer, closeServer, request, login, baseUrl } = require('./helpers');
const { Exam, ExamSession } = require('../src/models');
const {
  settingsFromInput,
  recordFocusLoss,
  shouldAutoSubmit,
  isHeartbeatStale,
  isClientLocked,
  autoSubmitSession
} = require('../src/services/examLockdown');

// Lockdown has two layers that must agree:
//  1. pure policy (what counts as a focus loss, when strict mode ends a paper);
//  2. the API (frozen settings on the session, one live client, post-submit
//     sync rejection, and server-side auto-submit that a closed tab cannot dodge).
// Warn/off must remain report-only; only strict may end a sitting.

let ctx;
let teacher;
let student;
let teacherCookie;
let studentCookie;

async function createExam(extra = {}) {
  const res = await request('POST', '/api/admin/exams', {
    cookie: teacherCookie,
    body: {
      title: 'Lockdown Test',
      gradeLevel: 11,
      durationMinutes: 30,
      maxMarks: 10,
      semester: 1,
      ...extra
    }
  });
  assert.equal(res.status, 200, `exam create failed: ${JSON.stringify(res.data)}`);
  await request('PUT', `/api/admin/exams/${res.data.exam._id}`, {
    cookie: teacherCookie, body: { status: 'active' }
  });
  return res.data.exam;
}

async function startSession(examId, clientInstanceId) {
  const suffix = clientInstanceId ? `?clientInstanceId=${encodeURIComponent(clientInstanceId)}` : '';
  const res = await request('GET', `/api/exams/${examId}/session${suffix}`, { cookie: studentCookie });
  return res;
}

async function postEvents(sessionId, events) {
  return request('POST', '/api/exams/proctor/events', {
    cookie: studentCookie,
    body: { sessionId, events }
  });
}

async function postExitReport(body) {
  return request('POST', '/api/exams/shell/exit-report', { cookie: studentCookie, body });
}

before(async () => {
  ctx = await startServer();
  const schoolId = ctx.seeded.schoolId;
  teacher = await login('teacher', { schoolId });
  student = await login('student', { schoolId });
  teacherCookie = teacher.cookie;
  studentCookie = student.cookie;
  const { Subject, TeacherAssignment } = require('../src/models');
  const subject = await Subject.create({ schoolId, name: 'Lockdown Subject', gradeLevel: 11 });
  await TeacherAssignment.create({
    schoolId, adminId: ctx.seeded.teacherId, assignmentType: 'subject',
    subjectId: subject._id, gradeLevel: 11
  });
});

after(async () => {
  await closeServer();
});

describe('lockdown policy', () => {
  test('creator input is normalised and clamped', () => {
    const clean = settingsFromInput({
      lockdownMode: 'STRICT',
      lockdownRequireFullscreen: false,
      lockdownGraceSeconds: 999,
      lockdownAutoSubmitAfter: 0
    });
    assert.equal(clean.mode, 'strict');
    assert.equal(clean.requireFullscreen, false);
    assert.equal(clean.graceSeconds, 300);
    assert.equal(clean.autoSubmitAfter, 1);

    const fallback = settingsFromInput({ lockdownMode: 'evil', lockdownGraceSeconds: 1 });
    assert.equal(fallback.mode, 'warn');
    assert.equal(fallback.graceSeconds, 5);
  });

  test('only strict sittings count focus losses, and duplicates are debounced', () => {
    const warn = { lockdownMode: 'warn', focusLostCount: 0 };
    assert.equal(recordFocusLoss(warn, { type: 'tab_switch' }), false);
    assert.equal(warn.focusLostCount, 0);

    const strict = { lockdownMode: 'strict', focusLostCount: 0, lastFocusLossAt: null };
    assert.equal(recordFocusLoss(strict, { type: 'tab_switch' }), true);
    assert.equal(recordFocusLoss(strict, { type: 'window_blur' }), false, 'same switch is one loss');
    assert.equal(strict.focusLostCount, 1);

    strict.lastFocusLossAt = new Date(Date.now() - 10000);
    assert.equal(recordFocusLoss(strict, { type: 'tab_switch' }), true);
    assert.equal(strict.focusLostCount, 2);

    strict.focusLostCount = 3;
    assert.equal(shouldAutoSubmit(strict), true);
  });

  test('heartbeat silence and a live second client are detected', () => {
    const now = Date.now();
    const strict = {
      lockdownMode: 'strict',
      lockdownGraceSeconds: 30,
      lockdownAutoSubmitAfter: 3,
      secureModeAt: new Date(now - 60000),
      lastHeartbeatAt: new Date(now - 31000),
      clientInstanceId: 'client-a'
    };
    assert.equal(isHeartbeatStale(strict, now), true);
    strict.lastHeartbeatAt = new Date(now - 5000);
    assert.equal(isHeartbeatStale(strict, now), false);
    strict.lastHeartbeatAt = new Date(now - 31000);
    strict.secureModeAt = null;
    assert.equal(isHeartbeatStale(strict, now), false, 'a paper that has not started cannot time out');
    strict.secureModeAt = new Date(now - 60000);

    strict.lastHeartbeatAt = new Date(now - 1000);
    assert.equal(isClientLocked(strict, 'client-b', now), true);
    assert.equal(isClientLocked(strict, 'client-a', now), false);
    strict.lockdownMode = 'off';
    assert.equal(isClientLocked(strict, 'client-b', now), false);
  });
});

describe('exam configuration', () => {
  test('new exams default to warn and existing settings survive a quiet edit', async () => {
    const exam = await createExam();
    let stored = await Exam.findById(exam._id);
    assert.equal(stored.lockdownMode, 'warn');
    assert.equal(stored.lockdownRequireFullscreen, true);
    assert.equal(stored.lockdownGraceSeconds, 30);
    assert.equal(stored.lockdownAutoSubmitAfter, 3);

    await request('PUT', `/api/admin/exams/${exam._id}`, {
      cookie: teacherCookie,
      body: {
        lockdownMode: 'strict',
        lockdownRequireFullscreen: false,
        lockdownGraceSeconds: 45,
        lockdownAutoSubmitAfter: 4
      }
    });
    stored = await Exam.findById(exam._id);
    assert.equal(stored.lockdownMode, 'strict');
    assert.equal(stored.lockdownRequireFullscreen, false);
    assert.equal(stored.lockdownGraceSeconds, 45);
    assert.equal(stored.lockdownAutoSubmitAfter, 4);

    // A later edit that only touches the title must not silently reset the
    // creator's security choices back to the defaults.
    await request('PUT', `/api/admin/exams/${exam._id}`, {
      cookie: teacherCookie, body: { title: 'Renamed only' }
    });
    stored = await Exam.findById(exam._id);
    assert.equal(stored.lockdownMode, 'strict', 'a title edit must not reset security');
    assert.equal(stored.lockdownRequireFullscreen, false);
    assert.equal(stored.lockdownGraceSeconds, 45);
    assert.equal(stored.lockdownAutoSubmitAfter, 4);
  });
});

describe('sitting lifecycle', () => {
  test('the policy is frozen on the session at start', async () => {
    const exam = await createExam({
      lockdownMode: 'strict',
      lockdownGraceSeconds: 45,
      lockdownAutoSubmitAfter: 2
    });
    const res = await startSession(exam._id);
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.lockdown.mode, 'strict');
    assert.equal(res.data.lockdown.graceSeconds, 45);
    assert.equal(res.data.lockdown.autoSubmitAfter, 2);

    const stored = await ExamSession.findById(res.data.session._id);
    assert.equal(stored.lockdownMode, 'strict');
    assert.equal(stored.lockdownGraceSeconds, 45);
  });

  test('a second client is refused while the first is heartbeating', async () => {
    const exam = await createExam();
    const first = await startSession(exam._id, 'client-a');
    assert.equal(first.status, 200, JSON.stringify(first.data));

    const second = await startSession(exam._id, 'client-b');
    assert.equal(second.status, 409);
    assert.equal(second.data.code, 'active_elsewhere');

    const same = await startSession(exam._id, 'client-a');
    assert.equal(same.status, 200, 'a reload keeps the same client id');
  });

  test('sync is rejected after the sitting has ended', async () => {
    const exam = await createExam();
    const res = await startSession(exam._id);
    const sessionId = res.data.session._id;
    await ExamSession.findByIdAndUpdate(sessionId, { status: 'submitted' });

    const sync = await request('POST', '/api/exams/sync', {
      cookie: studentCookie,
      body: { sessionId, elapsedSeconds: 10, answers: {} }
    });
    assert.equal(sync.status, 409);
    assert.equal(sync.data.code, 'session_ended');
  });
});

describe('strict auto-submit', () => {
  test('crossing the focus-loss threshold grades the paper on the server', async () => {
    const exam = await createExam({ lockdownMode: 'strict', lockdownAutoSubmitAfter: 3 });
    const res = await startSession(exam._id);
    const sessionId = res.data.session._id;

    // Two earlier losses, outside the debounce window, then one more.
    await ExamSession.findByIdAndUpdate(sessionId, {
      secureModeAt: new Date(Date.now() - 60000),
      focusLostCount: 2,
      lastFocusLossAt: new Date(Date.now() - 10000)
    });
    const post = await postEvents(sessionId, [{ type: 'tab_switch' }]);
    assert.equal(post.status, 200);
    assert.equal(post.data.autoSubmitted, true);

    const stored = await ExamSession.findById(sessionId);
    assert.equal(stored.status, 'submitted');
    assert.equal(stored.autoSubmittedReason, 'lockdown_focus_loss_limit');
    assert.ok(stored.autoSubmittedAt instanceof Date);
    assert.equal(typeof stored.score, 'number');
  });

  test('two racing producers count a single tab switch once', async () => {
    const exam = await createExam({ lockdownMode: 'strict', lockdownAutoSubmitAfter: 3 });
    const res = await startSession(exam._id);
    const sessionId = res.data.session._id;
    await ExamSession.findByIdAndUpdate(sessionId, { secureModeAt: new Date() });

    await Promise.all([
      postEvents(sessionId, [{ type: 'tab_switch' }]),
      postEvents(sessionId, [{ type: 'window_blur' }])
    ]);

    const stored = await ExamSession.findById(sessionId);
    assert.equal(stored.focusLostCount, 1, 'the debounce must live on the server, not just in the page');
    assert.equal(stored.status, 'in_progress');
  });

  test('a sitting is auto-submitted once, never graded twice', async () => {
    const exam = await createExam({ lockdownMode: 'strict', lockdownAutoSubmitAfter: 1 });
    const res = await startSession(exam._id);
    const sessionId = res.data.session._id;
    await ExamSession.findByIdAndUpdate(sessionId, { secureModeAt: new Date() });

    const stored = await ExamSession.findById(sessionId);
    assert.equal(await autoSubmitSession(stored, 'lockdown_test'), true);
    // A late watchdog/ingest pass still holds the old in-memory document; the
    // atomic claim must refuse a second grading run.
    assert.equal(await autoSubmitSession(stored, 'lockdown_test'), false);

    const after = await ExamSession.findById(sessionId);
    assert.equal(after.status, 'submitted');
    assert.equal(after.autoSubmittedReason, 'lockdown_test');
  });

  test('warn mode records events but never ends the paper', async () => {
    const exam = await createExam({ lockdownMode: 'warn' });
    const res = await startSession(exam._id);
    const sessionId = res.data.session._id;

    for (let i = 0; i < 6; i += 1) {
      await postEvents(sessionId, [{ type: 'tab_switch' }]);
      await ExamSession.findByIdAndUpdate(sessionId, {
        lastFocusLossAt: new Date(Date.now() - 10000)
      });
    }
    const stored = await ExamSession.findById(sessionId);
    assert.equal(stored.status, 'in_progress');
    assert.equal(stored.autoSubmittedAt, null);
    assert.ok(stored.cheatFlags >= 6);
  });
});

describe('shell forced-exit report', () => {
  test('records the exit once, from the shell, without grading the paper', async () => {
    const exam = await createExam();
    const res = await startSession(exam._id);
    const sessionId = res.data.session._id;

    const first = await postExitReport({
      sessionId,
      examId: String(exam._id),
      reportId: 'exit-1',
      reason: 'app-terminated'
    });
    assert.equal(first.status, 200, JSON.stringify(first.data));
    assert.equal(first.data.recorded, 1);

    // The app retries a marker until the server confirms it; a lost response
    // must not record the same forced exit twice.
    const again = await postExitReport({
      sessionId,
      examId: String(exam._id),
      reportId: 'exit-1',
      reason: 'app-terminated'
    });
    assert.equal(again.status, 200);
    assert.equal(again.data.duplicate, true);

    const stored = await ExamSession.findById(sessionId);
    const forced = stored.cheatEvents.filter((ev) => ev.type === 'forced_exit');
    assert.equal(forced.length, 1);
    assert.equal(forced[0].source, 'shell');
    assert.equal(forced[0].reportId, 'exit-1');
    assert.match(forced[0].detail, /closed without submitting/);
    assert.equal(stored.cheatFlags, 1);
    assert.equal(stored.status, 'in_progress', 'a report is not a grade');
  });

  test('accepts a late report after the sitting has already ended', async () => {
    const exam = await createExam();
    const res = await startSession(exam._id);
    const sessionId = res.data.session._id;
    await ExamSession.findByIdAndUpdate(sessionId, { status: 'submitted' });

    const late = await postExitReport({
      sessionId,
      examId: String(exam._id),
      reportId: 'exit-late',
      reason: 'system-shutdown'
    });
    assert.equal(late.status, 200, JSON.stringify(late.data));
    const stored = await ExamSession.findById(sessionId);
    assert.ok(stored.cheatEvents.some((ev) => ev.type === 'forced_exit' && ev.reportId === 'exit-late'));
  });

  test('refuses a session that is not the caller\'s', async () => {
    const res = await postExitReport({
      sessionId: '000000000000000000000000',
      reportId: 'exit-unknown',
      reason: 'app-terminated'
    });
    assert.equal(res.status, 404);
  });
});

// The camera monitor in the native shell posts one still frame after it confirms
// a phone. These tests pin the parts that matter for invigilation: the image is
// attached to the student's own sitting, only staff can read it back, and the
// raw upload directory stays closed.
describe('camera phone evidence', () => {
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);

  async function uploadEvidence(sessionId, bytes = JPEG, filename = 'phone.jpg', cookie = studentCookie) {
    const form = new FormData();
    form.set('sessionId', sessionId);
    form.set('score', '0.87');
    form.set('labels', JSON.stringify(['cell phone']));
    form.set('photo', new Blob([bytes], { type: 'image/jpeg' }), filename);
    const res = await fetch(`${baseUrl()}/api/exams/proctor/camera-evidence`, {
      method: 'POST',
      headers: { Cookie: cookie },
      body: form
    });
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    return { status: res.status, data };
  }

  function removeStored(file) {
    if (!file) return;
    try {
      fs.unlinkSync(path.join(__dirname, '..', 'uploads', 'exam-evidence', path.basename(file)));
    } catch { /* already gone */ }
  }

  test('attaches a confirmed phone still to the sitting and reports it', async () => {
    const exam = await createExam();
    const res = await startSession(exam._id);
    const sessionId = res.data.session._id;

    const upload = await uploadEvidence(sessionId);
    assert.equal(upload.status, 200, JSON.stringify(upload.data));
    assert.equal(upload.data.recorded, 1);
    assert.ok(upload.data.evidenceUrl, 'the invigilator needs a view URL');
    assert.match(upload.data.evidenceFile, /\.jpg$/);

    const stored = await ExamSession.findById(sessionId);
    const events = stored.cheatEvents.filter((ev) => ev.type === 'camera_phone');
    assert.equal(events.length, 1);
    assert.equal(events[0].source, 'shell');
    assert.equal(events[0].evidenceFile, upload.data.evidenceFile);
    assert.match(events[0].detail, /Phone detected/);
    assert.equal(stored.cheatFlags, 1);
    assert.equal(stored.status, 'in_progress', 'camera evidence is not a grade');

    // An invigilator can read the still...
    const view = await fetch(`${baseUrl()}${upload.data.evidenceUrl}`, {
      headers: { Cookie: teacherCookie }
    });
    assert.equal(view.status, 200);
    const downloaded = Buffer.from(await view.arrayBuffer());
    assert.deepEqual(downloaded, JPEG);

    // ...but the raw upload path and a student login cannot.
    const raw = await fetch(`${baseUrl()}/uploads/exam-evidence/${upload.data.evidenceFile}`, {
      headers: { Cookie: teacherCookie }
    });
    assert.equal(raw.status, 404);
    const asStudent = await fetch(`${baseUrl()}${upload.data.evidenceUrl}`, {
      headers: { Cookie: studentCookie }
    });
    assert.equal(asStudent.status, 403);

    removeStored(upload.data.evidenceFile);
  });

  test('refuses a renamed non-image payload and leaves no file behind', async () => {
    const exam = await createExam();
    const res = await startSession(exam._id);
    const sessionId = res.data.session._id;

    const before = fs.readdirSync(path.join(__dirname, '..', 'uploads', 'exam-evidence')).length;
    const upload = await uploadEvidence(sessionId, Buffer.from('<html>not an image</html>'));
    assert.equal(upload.status, 400);

    const after = fs.readdirSync(path.join(__dirname, '..', 'uploads', 'exam-evidence')).length;
    assert.equal(after, before, 'the rejected upload must be deleted');

    const stored = await ExamSession.findById(sessionId);
    assert.equal(stored.cheatEvents.filter((ev) => ev.type === 'camera_phone').length, 0);
    assert.equal(stored.cheatFlags, 0);
  });

  test('refuses evidence for a session that is not in progress', async () => {
    const exam = await createExam();
    const res = await startSession(exam._id);
    const sessionId = res.data.session._id;
    await ExamSession.findByIdAndUpdate(sessionId, { status: 'submitted' });

    const upload = await uploadEvidence(sessionId);
    assert.equal(upload.status, 409);
  });

  test('allows authenticated blob evidence thumbnails in the app CSP', async () => {
    const res = await fetch(`${baseUrl()}/api/health`);
    const csp = res.headers.get('content-security-policy') || '';
    assert.match(csp, /img-src[^;]*blob:/, 'the browser must be allowed to render fetched evidence blobs');
  });

  test('records a covered camera as a proctoring event', async () => {
    const exam = await createExam();
    const res = await startSession(exam._id);
    const sessionId = res.data.session._id;

    const reported = await request('POST', '/api/exams/proctor/events', {
      cookie: studentCookie,
      body: {
        sessionId,
        source: 'shell',
        events: [{
          type: 'camera_covered',
          detail: 'The camera view is black. The lens may be covered.'
        }]
      }
    });
    assert.equal(reported.status, 200, JSON.stringify(reported.data));
    assert.equal(reported.data.recorded, 1);

    const stored = await ExamSession.findById(sessionId);
    const covered = stored.cheatEvents.filter((ev) => ev.type === 'camera_covered');
    assert.equal(covered.length, 1);
    assert.equal(covered[0].source, 'shell');
    assert.match(covered[0].detail, /covered/);
    assert.equal(stored.cheatFlags, 1);
    assert.equal(stored.status, 'in_progress', 'a blocked camera is not a grade');
  });
});
