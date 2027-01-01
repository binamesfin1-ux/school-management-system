const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const fs = require('node:fs');
const path = require('node:path');
const { startServer, closeServer, request, login } = require('./helpers');
const { Exam, ExamSession, School, Admin, Student } = require('../src/models');

// Proctoring is report-only. These tests protect two things above all: that no
// amount of recorded activity can auto-submit a paper, and that one student
// cannot write proctor data into a classmate's session. The rest covers the
// ingest hygiene (typed events, URL stripping, dropped unknowns) and the two
// staff report surfaces plus CSV.

let ctx;
let teacher;
let student;
let teacherCookie;
let studentCookie;

async function createExam(extra = {}) {
  const res = await request('POST', '/api/admin/exams', {
    cookie: teacherCookie,
    body: {
      title: 'Proctor Test',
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

async function startSession(examId) {
  const res = await request('GET', `/api/exams/${examId}/session`, { cookie: studentCookie });
  assert.equal(res.status, 200, `session start failed: ${JSON.stringify(res.data)}`);
  return res.data.session;
}

async function postEvents(sessionId, events, extra = {}) {
  return request('POST', '/api/exams/proctor/events', {
    cookie: studentCookie,
    body: { sessionId, events, ...extra }
  });
}

before(async () => {
  ctx = await startServer();
  const schoolId = ctx.seeded.schoolId;
  teacher = await login('teacher', { schoolId });
  student = await login('student', { schoolId });
  teacherCookie = teacher.cookie;
  studentCookie = student.cookie;
  const { Subject, TeacherAssignment } = require('../src/models');
  const subject = await Subject.create({ schoolId, name: 'Proctor Subject', gradeLevel: 11 });
  await TeacherAssignment.create({
    schoolId, adminId: ctx.seeded.teacherId, assignmentType: 'subject',
    subjectId: subject._id, gradeLevel: 11
  });
});

after(async () => {
  await closeServer();
});

describe('proctor exam configuration', () => {
  test('proctoring is on by default and the extension is optional', async () => {
    const exam = await createExam();
    const stored = await Exam.findById(exam._id);
    assert.equal(stored.proctorEnabled, true);
    assert.equal(stored.requireProctorExtension, false);
  });

  test('proctoring can be switched off, and a quiet edit leaves it untouched', async () => {
    const exam = await createExam({ proctorEnabled: false, requireProctorExtension: true });
    let stored = await Exam.findById(exam._id);
    assert.equal(stored.proctorEnabled, false);
    assert.equal(stored.requireProctorExtension, true);

    await request('PUT', `/api/admin/exams/${exam._id}`, {
      cookie: teacherCookie, body: { title: 'Renamed' }
    });
    stored = await Exam.findById(exam._id);
    assert.equal(stored.proctorEnabled, false, 'a title edit must not flip proctoring back on');
    assert.equal(stored.requireProctorExtension, true);
  });
});

describe('proctor ingest', () => {
  test('records typed events with the running total and sanitised url', async () => {
    const exam = await createExam();
    const session = await startSession(exam._id);

    const res = await postEvents(session._id, [
      { type: 'tab_switch', durationMs: 4200, at: new Date().toISOString() },
      { type: 'tab_url_change', url: 'https://example.com/notes?token=SECRET#frag', title: 'Notes' }
    ]);
    assert.equal(res.status, 200);
    assert.equal(res.data.recorded, 2);

    const stored = await ExamSession.findById(session._id);
    assert.equal(stored.cheatFlags, 2);
    assert.equal(stored.cheatEvents.length, 2);
    assert.equal(stored.cheatEvents[0].type, 'tab_switch');
    assert.equal(stored.cheatEvents[0].durationMs, 4200);
    assert.equal(stored.cheatEvents[0].source, 'page');
    // The query string (and the token in it) must be gone before storage.
    assert.equal(stored.cheatEvents[1].url, 'https://example.com/notes');
    assert.ok(!JSON.stringify(stored.cheatEvents).includes('SECRET'));
  });

  test('accepts the clipboard events the old server silently dropped', async () => {
    const exam = await createExam();
    const session = await startSession(exam._id);
    const res = await postEvents(session._id, [
      { type: 'copy' }, { type: 'cut' }, { type: 'paste' }
    ]);
    assert.equal(res.data.recorded, 3);
    const stored = await ExamSession.findById(session._id);
    assert.deepEqual(stored.cheatEvents.map(e => e.type), ['copy', 'cut', 'paste']);
  });

  test('drops unknown event types without inflating the counter', async () => {
    const exam = await createExam();
    const session = await startSession(exam._id);
    const res = await postEvents(session._id, [
      { type: 'tab_switch' }, { type: 'evil_event' }, { type: 'also_fake' }
    ]);
    assert.equal(res.data.recorded, 1);
    const stored = await ExamSession.findById(session._id);
    assert.equal(stored.cheatFlags, 1, 'dropped events must not leave the counter behind');
    assert.equal(stored.cheatEvents.length, 1);
  });

  test('a non-http url is not stored', async () => {
    const exam = await createExam();
    const session = await startSession(exam._id);
    await postEvents(session._id, [{ type: 'tab_url_change', url: 'javascript:alert(1)' }]);
    const stored = await ExamSession.findById(session._id);
    assert.equal(stored.cheatEvents[0].url, '');
  });

  test('an extension-sourced batch is tagged as such', async () => {
    const exam = await createExam();
    const session = await startSession(exam._id);
    await postEvents(session._id, [{ type: 'new_tab', url: 'https://google.com/' }], { source: 'extension' });
    const stored = await ExamSession.findById(session._id);
    assert.equal(stored.cheatEvents[0].source, 'extension');
  });

  test('extension ping records that coverage was present', async () => {
    const exam = await createExam();
    const session = await startSession(exam._id);
    const res = await request('POST', '/api/exams/proctor/extension-ping', {
      cookie: studentCookie, body: { sessionId: session._id, version: '1.2.3' }
    });
    assert.equal(res.status, 200);
    const stored = await ExamSession.findById(session._id);
    assert.equal(stored.proctorExtensionSeen, true);
    assert.equal(stored.proctorExtensionVersion, '1.2.3');
  });

  test('consent is timestamped once', async () => {
    const exam = await createExam();
    const session = await startSession(exam._id);
    await request('POST', '/api/exams/proctor/consent', {
      cookie: studentCookie, body: { sessionId: session._id }
    });
    const stored = await ExamSession.findById(session._id);
    assert.ok(stored.monitoringConsentAt instanceof Date);
  });

  test('a student cannot write into a classmate session', async () => {
    const exam = await createExam();
    const session = await startSession(exam._id);

    await Student.create({
      schoolId: ctx.seeded.schoolId, studentId: 'STU9001', firstName: 'Other', lastName: 'Student',
      grade: 11, section: 'A',
      passwordHash: await bcrypt.hash('student123', 10), mustChangePassword: false
    });
    const other = await request('POST', '/api/auth/login', {
      body: { schoolId: ctx.seeded.schoolId, username: 'STU9001', password: 'student123' }
    });
    assert.equal(other.status, 200, JSON.stringify(other.data));

    const res = await request('POST', '/api/exams/proctor/events', {
      cookie: other.cookie, body: { sessionId: session._id, events: [{ type: 'tab_switch' }] }
    });
    assert.equal(res.status, 404, "another student's session must be unreachable");
    const stored = await ExamSession.findById(session._id);
    assert.equal(stored.cheatFlags, 0, 'the owner session is untouched');
  });

  test('ingest requires a live session', async () => {
    const exam = await createExam();
    const session = await startSession(exam._id);
    await ExamSession.findByIdAndUpdate(session._id, { status: 'submitted' });
    const res = await postEvents(session._id, [{ type: 'tab_switch' }]);
    assert.equal(res.status, 409);
  });

  test('ingest requires authentication', async () => {
    const exam = await createExam();
    const session = await startSession(exam._id);
    const res = await request('POST', '/api/exams/proctor/events', {
      body: { sessionId: session._id, events: [{ type: 'tab_switch' }] }
    });
    assert.equal(res.status, 401);
  });
});

describe('proctoring never auto-fails a paper', () => {
  test('well past the old ten-strike threshold the session stays in progress', async () => {
    const exam = await createExam();
    const session = await startSession(exam._id);

    const many = Array.from({ length: 12 }, () => ({ type: 'tab_switch', durationMs: 5000 }));
    const res = await postEvents(session._id, many);
    assert.equal(res.status, 200);
    assert.equal(res.data.recorded, 12);

    const stored = await ExamSession.findById(session._id);
    assert.equal(stored.cheatFlags, 12);
    assert.equal(stored.status, 'in_progress', 'a violation count must never submit the paper');
    assert.equal(stored.score, null, 'and must never grade it');
    // The regression this guards: the old WebSocket handler force-submitted at 10.
  });

  test('the aggregate report shows the events for staff to judge', async () => {
    const exam = await createExam();
    const session = await startSession(exam._id);
    await postEvents(session._id, [{ type: 'tab_switch' }, { type: 'paste' }]);

    const res = await request('GET', `/api/admin/exams/${exam._id}/proctor-report`, {
      cookie: (await login('director', { schoolId: ctx.seeded.schoolId })).cookie
    });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.summary.withViolations, 1);
    const row = res.data.sessions.find(s => String(s.sessionId) === String(session._id));
    assert.equal(row.events.length, 2);
    assert.equal(row.events[0].label, 'Switched to another tab', 'report carries the human label');
    assert.equal(row.events[0].severity, 2);
  });
});

describe('proctor reports', () => {
  test('school report is scoped and filterable, and CSV exports', async () => {
    const exam = await createExam({ title: 'Scoped Report' });
    const session = await startSession(exam._id);
    await postEvents(session._id, [{ type: 'paste' }, { type: 'link_click', url: 'https://x.test/a' }]);

    const director = await login('director', { schoolId: ctx.seeded.schoolId });

    const filtered = await request('GET', '/api/admin/proctor-report?type=link_click', { cookie: director.cookie });
    assert.equal(filtered.status, 200);
    assert.ok(filtered.data.events.length >= 1);
    assert.ok(filtered.data.events.every(e => e.type === 'link_click'));

    // request() parses JSON, so read the CSV body with a raw fetch.
    const raw = await fetch(ctx.baseUrl + `/api/admin/proctor-report.csv?examId=${exam._id}`, {
      headers: { Cookie: director.cookie }
    });
    assert.equal(raw.status, 200);
    assert.match(raw.headers.get('content-type') || '', /text\/csv/);
    const text = await raw.text();
    assert.match(text, /at,exam,studentId,name/);
    assert.match(text, /Scoped Report/);
  });

  test('another school cannot read this school report', async () => {
    const otherSchool = await School.create({ name: 'Other School' });
    await Admin.create({
      schoolId: otherSchool._id, username: 'director', fullName: 'Other Director',
      passwordHash: await bcrypt.hash('director123', 10), role: 'admin'
    });
    const other = await request('POST', '/api/auth/login', {
      body: { schoolId: String(otherSchool._id), username: 'director', password: 'director123' }
    });
    assert.equal(other.status, 200, JSON.stringify(other.data));

    const res = await request('GET', '/api/admin/proctor-report', { cookie: other.cookie });
    assert.equal(res.status, 200);
    assert.equal(res.data.events.length, 0, 'the report is school-scoped');
  });

  test('the reports require authentication', async () => {
    assert.equal((await request('GET', '/api/admin/proctor-report')).status, 401);
  });
});

describe('student exam evidence record', () => {
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);

  async function uploadEvidence(sessionId, cookie = studentCookie) {
    const form = new FormData();
    form.set('sessionId', sessionId);
    form.set('score', '0.91');
    form.set('labels', JSON.stringify(['cell phone']));
    form.set('photo', new Blob([JPEG], { type: 'image/jpeg' }), 'phone.jpg');
    const res = await fetch(`${ctx.baseUrl}/api/exams/proctor/camera-evidence`, {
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

  test('camera evidence is attached to the student file and the unified timeline', async () => {
    const exam = await createExam({ title: 'Evidence Record Exam' });
    const session = await startSession(exam._id);
    const upload = await uploadEvidence(session._id);
    assert.equal(upload.status, 200, JSON.stringify(upload.data));

    try {
      const director = await login('director', { schoolId: ctx.seeded.schoolId });

      const byObjectId = await request('GET', `/api/admin/students/${ctx.seeded.studentDocId}/exam-evidence`, {
        cookie: director.cookie
      });
      assert.equal(byObjectId.status, 200, JSON.stringify(byObjectId.data));
      const record = byObjectId.data.evidence.find((ev) => ev.examId === String(exam._id));
      assert.ok(record, 'the camera photo should be listed on the student record');
      assert.equal(record.evidenceFile, upload.data.evidenceFile);
      assert.match(record.evidenceUrl, new RegExp(`^/api/exams/proctor/evidence/${session._id}/`));
      assert.equal(record.examTitle, 'Evidence Record Exam');
      assert.equal(record.label, 'Phone detected by camera');

      const byStudentId = await request('GET', `/api/admin/students/${ctx.seeded.studentId}/exam-evidence`, {
        cookie: director.cookie
      });
      assert.equal(byStudentId.status, 200);
      assert.ok(byStudentId.data.evidence.some((ev) => ev.evidenceFile === upload.data.evidenceFile));

      // The link returned for the student file must resolve for staff...
      const view = await fetch(`${ctx.baseUrl}${record.evidenceUrl}`, {
        headers: { Cookie: director.cookie }
      });
      assert.equal(view.status, 200);

      // ...and the same photo is visible in the student's activity timeline.
      const timeline = await request('GET', `/api/admin/students/${ctx.seeded.studentDocId}/timeline`, {
        cookie: director.cookie
      });
      assert.equal(timeline.status, 200, JSON.stringify(timeline.data));
      const entry = timeline.data.timeline.find((ev) => ev.kind === 'exam' && ev.evidenceUrl === record.evidenceUrl);
      assert.ok(entry, 'timeline should include the exam evidence entry');
      assert.match(entry.title, /Evidence Record Exam/);
      assert.equal(entry.evidenceLabel, 'Phone detected by camera');
    } finally {
      removeStored(upload.data?.evidenceFile);
    }
  });

  test('another school cannot read a student record or its exam evidence', async () => {
    const exam = await createExam({ title: 'Isolated Evidence Exam' });
    const session = await startSession(exam._id);
    const upload = await uploadEvidence(session._id);
    assert.equal(upload.status, 200, JSON.stringify(upload.data));

    try {
      const otherSchool = await School.create({ name: 'Other Evidence School' });
      await Student.create({
        schoolId: otherSchool._id, studentId: 'STU1001', firstName: 'Other', lastName: 'Student',
        grade: 11, section: 'A',
        passwordHash: await bcrypt.hash('student123', 10), mustChangePassword: false
      });
      await Admin.create({
        schoolId: otherSchool._id, username: 'evdirector', fullName: 'Other Evidence Director',
        passwordHash: await bcrypt.hash('director123', 10), role: 'admin'
      });
      const loginRes = await request('POST', '/api/auth/login', {
        body: { schoolId: String(otherSchool._id), username: 'evdirector', password: 'director123' }
      });
      assert.equal(loginRes.status, 200, JSON.stringify(loginRes.data));

      // Same studentId exists in both schools; the other school must see none of
      // this school's evidence.
      const otherRecord = await request('GET', '/api/admin/students/STU1001/exam-evidence', {
        cookie: loginRes.cookie
      });
      assert.equal(otherRecord.status, 200);
      assert.equal(otherRecord.data.evidence.length, 0);

      // The first school's Mongo id is out of scope for the other tenant.
      const crossTenant = await request('GET', `/api/admin/students/${ctx.seeded.studentDocId}/exam-evidence`, {
        cookie: loginRes.cookie
      });
      assert.equal(crossTenant.status, 404);

      const crossTimeline = await request('GET', `/api/admin/students/${ctx.seeded.studentDocId}/timeline`, {
        cookie: loginRes.cookie
      });
      assert.equal(crossTimeline.status, 404);
    } finally {
      removeStored(upload.data?.evidenceFile);
    }
  });

  test('student evidence endpoints require staff authentication', async () => {
    const noAuth = await request('GET', `/api/admin/students/${ctx.seeded.studentDocId}/exam-evidence`);
    assert.equal(noAuth.status, 401);
    const asStudent = await request('GET', `/api/admin/students/${ctx.seeded.studentDocId}/exam-evidence`, {
      cookie: studentCookie
    });
    assert.equal(asStudent.status, 403);
  });
});
