const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, closeServer, request, login } = require('./helpers');

let ctx;
let baseUrl;
let registrar;
let director;
let teacher;

// The POST helper only speaks JSON; the document and import endpoints are
// multipart, so this file brings its own tiny multipart helper. Node's fetch
// builds the boundary itself when handed a FormData body.
async function multipart(route, { cookie, file, fields = {}, method = 'POST' } = {}) {
  const fd = new FormData();
  if (file) fd.append('file', file.blob, file.name);
  for (const [k, v] of Object.entries(fields)) fd.append(k, String(v));
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  const init = { method, headers };
  if (method !== 'GET' && method !== 'HEAD') init.body = fd;
  const res = await fetch(baseUrl + route, init);
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON */ }
  return { status: res.status, data };
}

before(async () => {
  ctx = await startServer();
  baseUrl = ctx.baseUrl;
  const schoolId = ctx.seeded.schoolId;
  registrar = await login('registrar', { schoolId });
  director = await login('admin', { schoolId });
  teacher = await login('teacher', { schoolId });
  // Fee mode is 'required' by default, which makes the enrolment route refuse a
  // student without a receipt. Move it to optional for the tests that only care
  // about the record fields.
  const relaxed = await request('PUT', '/api/registrar/payment-settings', {
    cookie: registrar.cookie, body: { mode: 'optional', amount: 750 }
  });
  assert.equal(relaxed.status, 200, JSON.stringify(relaxed.data));
});

after(async () => {
  await closeServer();
});

function roster() {
  return request('GET', '/api/admin/students', { cookie: registrar.cookie })
    .then((res) => res.data.students || res.data || []);
}

function byStudentId(students, id) {
  return students.find((s) => (s.student_id || s.studentId) === id);
}

// Imported students get generated IDs, so the tests assert on the first name
// instead of guessing the sequence number.
function byFirstName(students, firstName) {
  return students.find((s) => (s.first_name || s.firstName) === firstName);
}

test('enrollment persists address, emergency contacts and admission details', async () => {
  const created = await request('POST', '/api/admin/students', {
    cookie: registrar.cookie,
    body: {
      firstName: 'Amara', lastName: 'Wolde', grade: 11, section: 'A', sex: 'F', age: 16,
      stream: 'Natural Science', academicYear: ctx.seeded.currentYearName,
      phone: '0912345678',
      address: JSON.stringify({ country: 'Ethiopia', region: 'Addis Ababa', city: 'Addis Ababa', subCity: 'Bole', woreda: '02', kebele: '07' }),
      emergencyContacts: JSON.stringify([
        { name: 'Sara Wolde', relation: 'Mother', phone: '0922223333', altPhone: '0920000000', isPrimary: true },
        { name: 'Dawit Wolde', relation: 'Father', phone: '0911112222', email: 'dawit@example.com' }
      ]),
      admissionDate: '2025-09-01', admittedGrade: 11, admissionNotes: 'Transferred from Bole Prep.'
    }
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const studentId = created.data.student.student_id || created.data.student.studentId;
  const students = await roster();
  const s = byStudentId(students, studentId);
  assert.ok(s, 'created student appears in the roster');

  assert.equal(s.address.city, 'Addis Ababa');
  assert.equal(s.address.subCity, 'Bole');
  assert.equal(Array.isArray(s.emergencyContacts), true);
  assert.equal(s.emergencyContacts.length, 2);
  assert.equal(s.emergencyContacts[0].phone, '0922223333');
  assert.equal(s.emergencyContacts[0].isPrimary, true);
  assert.equal(s.emergencyContacts[0].altPhone, '0920000000');
  assert.equal(s.emergencyContacts[1].email, 'dawit@example.com');
  assert.equal(new Date(s.admissionDate).toISOString().slice(0, 10), '2025-09-01');
  assert.equal(s.admittedGrade, 11);
  assert.equal(s.admissionNotes, 'Transferred from Bole Prep.');

  // The status trail and academic history start on day one.
  assert.ok(Array.isArray(s.statusHistory) && s.statusHistory.length >= 1);
  assert.equal(s.statusHistory[0].status, 'active');
  assert.equal(s.statusHistory[0].changedBy, 'Test Registrar');
  assert.ok(Array.isArray(s.academicHistory) && s.academicHistory.length >= 1);
  assert.equal(s.academicHistory[0].type, 'enrollment');
});

test('the registrar can correct the new profile fields in place', async () => {
  const studentsBefore = await roster();
  const s = byStudentId(studentsBefore, 'STU1001');
  assert.ok(s);

  const updated = await request('PUT', `/api/admin/students/${s._id}`, {
    cookie: registrar.cookie,
    body: {
      phone: '0933334444',
      address: { country: 'Ethiopia', region: 'Oromia', city: 'Adama' },
      emergencyContacts: [
        { name: 'Sara Wolde', relation: 'Mother', phone: '0922223333', isPrimary: true }
      ],
      admissionNotes: 'Record corrected after verification.'
    }
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.data));

  const students = await roster();
  const fresh = byStudentId(students, 'STU1001');
  assert.equal(fresh.phone, '0933334444');
  assert.equal(fresh.address.region, 'Oromia');
  assert.equal(fresh.address.city, 'Adama');
  assert.equal(fresh.emergencyContacts.length, 1);
  assert.equal(fresh.emergencyContacts[0].name, 'Sara Wolde');
  assert.equal(fresh.admissionNotes, 'Record corrected after verification.');
});

test('status history records suspensions and restores', async () => {
  const studentsBefore = await roster();
  const s = byStudentId(studentsBefore, 'STU1001');
  assert.ok(s);
  const beforeCount = (s.statusHistory || []).length;

  const suspend = await request('PUT', `/api/admin/students/${s._id}/suspend`, {
    cookie: director.cookie, body: { reason: 'Fee dispute' }
  });
  assert.equal(suspend.status, 200, JSON.stringify(suspend.data));
  assert.equal(suspend.data.student.status, 'suspended');

  const restore = await request('PUT', `/api/admin/students/${s._id}/restore`, {
    cookie: director.cookie, body: {}
  });
  assert.equal(restore.status, 200, JSON.stringify(restore.data));

  const students = await roster();
  const fresh = byStudentId(students, 'STU1001');
  const history = fresh.statusHistory || [];
  assert.equal(history.length, beforeCount + 2);
  const last = history[history.length - 1];
  assert.equal(last.status, 'active');
  assert.equal(last.reason, 'Restored by admin');
  assert.ok(history.some((h) => h.status === 'suspended' && h.reason === 'Fee dispute'));
});

test('the lifecycle routes refuse individual promotion and append status changes', async () => {
  const studentsBefore = await roster();
  const s = byStudentId(studentsBefore, 'STU1001');
  assert.ok(s);

  const promote = await request('POST', '/api/admin/lifecycle/STU1001/promote', {
    cookie: director.cookie, body: { reason: 'Completing Grade 11' }
  });
  assert.equal(promote.status, 409, JSON.stringify(promote.data));
  assert.equal(promote.data.code, 'year_end_required');

  const transfer = await request('POST', '/api/admin/lifecycle/STU1001/transfer', {
    cookie: director.cookie, body: { transferredTo: 'Kotebe Secondary' }
  });
  assert.equal(transfer.status, 200, JSON.stringify(transfer.data));
  const reactivate = await request('POST', '/api/admin/lifecycle/STU1001/reactivate', {
    cookie: director.cookie, body: { reason: 'Returned' }
  });
  assert.equal(reactivate.status, 200, JSON.stringify(reactivate.data));

  const students = await roster();
  const fresh = byStudentId(students, 'STU1001');
  const types = (fresh.academicHistory || []).map((h) => h.type);
  for (const want of ['transfer', 'reactivation']) {
    assert.ok(types.includes(want), `academicHistory contains ${want}: ${types.join(',')}`);
  }
  const statuses = (fresh.statusHistory || []).map((h) => h.status);
  assert.ok(statuses.includes('transferred') && statuses.includes('active'));
});

test('documents can be uploaded, listed in a timeline and deleted', async () => {
  const students = await roster();
  const s = byStudentId(students, 'STU1001');
  assert.ok(s);

  const upload = await multipart(`/api/admin/students/${s._id}/documents`, {
    cookie: registrar.cookie,
    file: { name: 'birth.pdf', blob: new Blob(['fake pdf bytes'], { type: 'application/pdf' }) },
    fields: { type: 'birth-certificate', description: 'Birth certificate scan' }
  });
  assert.equal(upload.status, 201, JSON.stringify(upload.data));
  const doc = upload.data.document;
  assert.equal(doc.type, 'birth-certificate');
  assert.equal(doc.description, 'Birth certificate scan');
  assert.equal(doc.fileName, 'birth.pdf');
  assert.match(doc.filePath, /^\/uploads\/students\//);

  const timeline = await request('GET', `/api/admin/students/${s._id}/timeline`, { cookie: registrar.cookie });
  assert.equal(timeline.status, 200, JSON.stringify(timeline.data));
  assert.ok(Array.isArray(timeline.data.timeline) && timeline.data.timeline.length >= 1);
  assert.ok(timeline.data.timeline.some((t) => t.kind === 'document' && /birth\.pdf/.test(t.title)));

  const del = await request('DELETE', `/api/admin/students/${s._id}/documents/${doc._id}`, { cookie: registrar.cookie });
  assert.equal(del.status, 200, JSON.stringify(del.data));

  const after = await request('GET', `/api/admin/students/${s._id}/timeline`, { cookie: registrar.cookie });
  assert.ok(
    after.data.timeline.every((t) => !(t.kind === 'document' && /birth\.pdf/.test(t.title))),
    'the deleted document no longer appears in the timeline'
  );
});

test('documents and import are gated behind the students.documents/import permissions', async () => {
  const students = await roster();
  const s = byStudentId(students, 'STU1001');

  const forbiddenDoc = await multipart(`/api/admin/students/${s._id}/documents`, {
    cookie: teacher.cookie,
    file: { name: 'note.pdf', blob: new Blob(['x'], { type: 'application/pdf' }) },
    fields: { type: 'medical' }
  });
  assert.equal(forbiddenDoc.status, 403, `teacher is refused document upload: ${JSON.stringify(forbiddenDoc.data)}`);

  const forbiddenImport = await multipart('/api/admin/students/import', {
    cookie: teacher.cookie,
    file: { name: 'rows.csv', blob: new Blob(['firstName,lastName\nOne,Row\n'], { type: 'text/csv' }) }
  });
  assert.equal(forbiddenImport.status, 403, 'teacher is refused bulk import');

  // The director does hold both permissions, so their upload should succeed.
  const directorDoc = await multipart(`/api/admin/students/${s._id}/documents`, {
    cookie: director.cookie,
    file: { name: 'note.pdf', blob: new Blob(['x'], { type: 'application/pdf' }) },
    fields: { type: 'medical' }
  });
  assert.equal(directorDoc.status, 201, JSON.stringify(directorDoc.data));
});

test('bulk CSV import creates the valid rows and reports the invalid ones', async () => {
  const csv = [
    'firstName,lastName,sex,age,grade,section,academicYear',
    `Even,More,F,15,9,A,${ctx.seeded.currentYearName}`,
    'OnlyNine,,M,,9,',
    `Ten,Row,M,16,10,A,${ctx.seeded.currentYearName}`
  ].join('\n');
  const res = await multipart('/api/admin/students/import', {
    cookie: registrar.cookie,
    file: { name: 'roster.csv', blob: new Blob([csv], { type: 'text/csv' }) },
    fields: { grade: '9', section: 'A' }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.imported, 2, JSON.stringify(res.data));
  assert.equal(res.data.failed, 1, JSON.stringify(res.data));
  assert.equal(res.data.errors[0].row, 3);
  assert.match(res.data.errors[0].message, /Missing/);

  const students = await roster();
  assert.ok(byFirstName(students, 'Even'), 'row 2 was imported');
  assert.ok(byFirstName(students, 'Ten'), 'row 4 kept its own grade');
  const odd = byFirstName(students, 'OnlyNine');
  assert.equal(odd, undefined, 'the broken row is not imported');

  const history = (() => {
    const e = byFirstName(students, 'Even');
    return e && e.statusHistory && e.statusHistory[0];
  })();
  assert.equal(history && history.status, 'active');
  assert.equal(history && history.reason, 'Imported from CSV');
});

test('a duplicate row in the import file is skipped, not overwritten', async () => {
  const csv = [
    'firstName,lastName,phone,grade',
    'Amara,Wolde,0912345678,11'
  ].join('\n');
  const res = await multipart('/api/admin/students/import', {
    cookie: registrar.cookie,
    file: { name: 'dup.csv', blob: new Blob([csv], { type: 'text/csv' }) },
    fields: { grade: '11', stream: 'Natural Science' }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.imported, 0);
  assert.equal(res.data.failed, 1);
  assert.match(res.data.errors[0].message, /Duplicate/);

  const students = await roster();
  const matches = students.filter((s) => (s.firstName || s.first_name) === 'Amara');
  assert.equal(matches.length, 1, 'only the original Amara exists');
});

test('the exported roster re-imports and updates the records it names', async () => {
  // The export is text/csv, not JSON, so go through fetch directly. Response
  // text already strips a UTF-8 BOM; accept both shapes.
  const exportRes = await fetch(baseUrl + '/api/admin/export/students', {
    headers: { Cookie: director.cookie }
  });
  assert.equal(exportRes.status, 200, 'the director can export the roster');
  const exported = await exportRes.text();
  const text = exported.charCodeAt(0) === 0xfeff ? exported.slice(1) : exported;
  const lines = text.split('\r\n').filter((l) => l.trim() !== '');
  assert.equal(lines[0], 'Student ID,First,Last,Grade,Section,Stream,Acad Year,Registered At');
  const amaraLine = lines.find((l) => l.startsWith('STU1001,'));
  assert.ok(amaraLine, 'the seeded student appears in the export');

  // Move Amara to another section and feed her own exported row straight back.
  const cells = amaraLine.split(',');
  cells[4] = 'Z';
  const csv = String.fromCharCode(0xfeff) + [lines[0], cells.join(',')].join('\r\n') + '\r\n';
  const res = await multipart('/api/admin/students/import', {
    cookie: registrar.cookie,
    file: { name: 'students.csv', blob: new Blob([csv], { type: 'text/csv' }) }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.updated, 1, `the row updated in place: ${JSON.stringify(res.data)}`);
  assert.equal(res.data.imported, 0, 'no duplicate was created');
  assert.equal(res.data.failed, 0, JSON.stringify(res.data));

  const students = await roster();
  const matches = students.filter((s) => (s.student_id || s.studentId) === 'STU1001');
  assert.equal(matches.length, 1, 'still exactly one Amara');
  assert.equal(matches[0].section, 'Z', 'the section from the file replaced the old one');
  assert.equal(matches[0].firstName, cells[1], 'the name was rewritten from the file');

  // An unknown Student ID in the same format still creates a fresh record —
  // the file's identifier is kept only because nothing else holds it yet.
  const ghost = String.fromCharCode(0xfeff) + [
    lines[0],
    `STU-NEW-9999,Ghost,Rower,9,A,,${ctx.seeded.currentYearName},`
  ].join('\r\n') + '\r\n';
  const ghostRes = await multipart('/api/admin/students/import', {
    cookie: registrar.cookie,
    file: { name: 'ghost.csv', blob: new Blob([ghost], { type: 'text/csv' }) }
  });
  assert.equal(ghostRes.status, 200, JSON.stringify(ghostRes.data));
  assert.equal(ghostRes.data.imported, 1, JSON.stringify(ghostRes.data));
  const after = await roster();
  const ghostRow = byFirstName(after, 'Ghost');
  assert.ok(ghostRow, 'the unknown-ID row became a student');
  assert.equal(ghostRow.studentId || ghostRow.student_id, 'STU-NEW-9999', 'an unused identifier from the file is kept');
});

test('the timeline collates status and academic history from the same record', async () => {
  const students = await roster();
  const s = byFirstName(students, 'Even');
  assert.ok(s);

  const res = await request('GET', `/api/admin/students/${s._id}/timeline`, { cookie: registrar.cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  const entries = res.data.timeline;
  assert.ok(Array.isArray(entries) && entries.length >= 2);
  assert.ok(entries.some((t) => t.kind === 'status' && /active/i.test(t.title)));
  assert.ok(entries.some((t) => t.kind === 'academic'));
  const dates = entries.map((t) => new Date(t.date).getTime());
  assert.deepEqual(dates, [...dates].sort((a, b) => a - b), 'timeline is in chronological order');
});