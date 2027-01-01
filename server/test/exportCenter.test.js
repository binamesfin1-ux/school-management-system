const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { startServer, closeServer, request, login } = require('./helpers');
const { __resetAllLimiters } = require('../src/middleware/rateLimit');

let ctx;
let director;
let academic;
let teacher;
let otherDirector;
let Student, Mark, Subject, Exam, ExamSession, Attendance, BehaviorEvent,
  StudentCard, ReportCard, Registration, ClassModel, TeacherAssignment,
  StaffCategory, Admin, AuditLog, AcademicYear;
let otherSchoolId;

before(async () => {
  ctx = await startServer();
  ({
    Student, Mark, Subject, Exam, ExamSession, Attendance, BehaviorEvent,
    StudentCard, ReportCard, Registration, Class: ClassModel, TeacherAssignment,
    StaffCategory, Admin, AuditLog, AcademicYear
  } = require('../src/models'));
  director = await login('admin', { schoolId: ctx.seeded.schoolId });
  academic = await login('academics', { schoolId: ctx.seeded.schoolId });
  teacher = await login('teacher', { schoolId: ctx.seeded.schoolId });

  const otherSchool = await require('../src/models').School.create({ name: 'Other Export School' });
  otherSchoolId = String(otherSchool._id);
  await Admin.create({
    schoolId: otherSchool._id, username: 'otherdirector', fullName: 'Other Director',
    passwordHash: await require('bcryptjs').hash('other123', 10), role: 'admin'
  });
  otherDirector = await request('POST', '/api/auth/login', {
    body: { schoolId: otherSchoolId, username: 'otherdirector', password: 'other123' }
  });
  assert.equal(otherDirector.status, 200, JSON.stringify(otherDirector.data));

  await seedSchoolData();
});

after(async () => {
  await closeServer();
});

beforeEach(() => {
  __resetAllLimiters();
});

async function seedSchoolData() {
  const schoolId = ctx.seeded.schoolId;
  const oid = (v) => new mongoose.Types.ObjectId(String(v));

  await AcademicYear.findOneAndUpdate(
    { schoolId, isCurrent: true },
    {
      $set: {
        name: '2026-2027',
        startDate: new Date('2026-09-01'),
        endDate: new Date('2027-06-30')
      }
    }
  );

  await Student.updateOne({ _id: oid(ctx.seeded.studentDocId) }, { academicYear: '2026-2027', phone: '+251900000001', email: 'a@example.com' });

  await Student.create([
    { schoolId, studentId: 'STU2002', firstName: 'Beta', lastName: 'Two', grade: 10, section: 'B', academicYear: '2026-2027', email: 'beta@example.com', phone: '+251900000002' },
    { schoolId, studentId: 'STU3003', firstName: 'Gamma', lastName: 'Three', grade: 10, section: 'B', academicYear: '2025-2026' }
  ]);

  const subject = await Subject.create({ schoolId, name: 'ExportMath', gradeLevel: 11 });
  await Subject.create({ schoolId, name: 'ExportPhysics', gradeLevel: 10 });

  await Mark.create([
    { schoolId, studentId: 'STU1001', subjectId: subject._id, score: 80, manualScore: 80, scoreSource: 'manual', semester: 1, academicYear: '2026-2027' },
    { schoolId, studentId: 'STU2002', subjectId: subject._id, score: 55, manualScore: 55, scoreSource: 'manual', semester: 2, academicYear: '2026-2027' }
  ]);

  const exam = await Exam.create({
    schoolId, title: 'Export Midterm', gradeLevel: 11, subjectId: subject._id,
    createdBy: oid(ctx.seeded.directorId), maxMarks: 50, semester: 1, academicYear: '2026-2027', status: 'closed'
  });
  await ExamSession.create({
    schoolId, examId: exam._id, studentId: 'STU1001',
    startTime: new Date('2026-10-01T08:00:00Z'), endTime: new Date('2026-10-01T09:00:00Z'),
    status: 'submitted', score: 42
  });

  await Attendance.create([
    { schoolId, studentId: 'STU1001', date: '2026-10-01', status: 'present' },
    { schoolId, studentId: 'STU1001', date: '2026-10-02', status: 'absent', reason: 'Sick' },
    { schoolId, studentId: 'STU2002', date: '2026-10-01', status: 'late' }
  ]);

  await BehaviorEvent.create({ schoolId, studentId: 'STU1001', eventType: 'warning', impactScore: -5, description: 'Late repeatedly' });

  await StudentCard.create({ schoolId, studentId: 'STU1001', cardCode: 'SECRET-CARD-CODE-9999', status: 'active', kind: 'original', issuedBy: 'Registrar' });

  await ReportCard.create({
    schoolId, studentId: 'STU1001', studentName: 'Test Student', grade: 11, section: 'A',
    stream: 'natural', academicYear: '2026-2027', overallAverage: 80, rank: 1, result: 'Pass',
    attendance: { present: 1, absent: 1, late: 0, total: 2, rate: 50 },
    subjects: [
      { subjectId: subject._id, name: 'ExportMath', sem1: 80, sem2: null, average: 80, passMark: 75, passed: true }
    ],
    status: 'published'
  });

  await Registration.create({
    schoolId, studentInfo: { fullName: 'Applicant One', phone: '+251911111111' },
    parentInfo: { fullName: 'Parent One', phone: '+251922222222', email: 'parent@example.com' },
    grade: 9, section: 'A', status: 'pending', academicYear: '2026-2027',
    passwordHash: 'REG-SECRET-HASH', applicantToken: 'REG-SECRET-TOKEN',
    generated: { parentUsername: 'parent-login-secret' }
  });

  await ClassModel.create({ schoolId, gradeLevel: 11, section: 'A', name: '11A', homeroomTeacherId: oid(ctx.seeded.teacherId) });

  await TeacherAssignment.create({ schoolId, adminId: oid(ctx.seeded.teacherId), assignmentType: 'subject', subjectId: subject._id, gradeLevel: 11, section: 'A' });
  const category = await StaffCategory.create({ schoolId, name: 'Science', permissions: [] });
  await Admin.updateOne({ _id: oid(ctx.seeded.teacherId) }, { department: 'Teaching', categoryId: category._id });

  // An audit row carrying a secret; the activity export must redact it.
  await AuditLog.create({
    schoolId, actorType: 'admin', actorId: ctx.seeded.directorId,
    action: 'student_update', targetType: 'student', targetId: 'STU1001',
    details: { fullName: 'Changed', password: 'plain-secret', token: 'tok-secret' }
  });

  // A student and mark that belong to another school.
  await Student.create({ schoolId: oid(otherSchoolId), studentId: 'OTHER1', firstName: 'Other', lastName: 'Student', grade: 11, section: 'A', academicYear: '2026-2027' });
  await Mark.create({ schoolId: oid(otherSchoolId), studentId: 'OTHER1', subjectId: subject._id, score: 99, scoreSource: 'manual', semester: 1, academicYear: '2026-2027' });
}

function exportRequest(route, body, cookie = director.cookie) {
  return request('POST', route, { cookie, body });
}

async function rawExport(body, cookie = director.cookie) {
  const res = await fetch(ctx.baseUrl + '/api/admin/export/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(body)
  });
  const buffer = Buffer.from(await res.arrayBuffer());
  return { status: res.status, headers: res.headers, buffer };
}

test('the export catalogue is director-only', async () => {
  const ok = await request('GET', '/api/admin/export/catalog', { cookie: director.cookie });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.ok(ok.data.datasets.length >= 10);
  assert.deepEqual(ok.data.formats.map((f) => f.key), ['csv', 'xlsx', 'json']);
  assert.ok(ok.data.options.academicYears.some((y) => y.isCurrent && y.value === '2026-2027'));

  for (const cookie of [academic.cookie, teacher.cookie]) {
    const denied = await request('GET', '/api/admin/export/catalog', { cookie });
    assert.equal(denied.status, 403, 'non-director refused');
  }
});

test('the export centre is school-scoped', async () => {
  const preview = await exportRequest('/api/admin/export/preview', {
    dataset: 'students', format: 'csv', filters: {}
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.data));
  // STU1001, STU2002, STU3003 -- the other school's OTHER1 must not be counted.
  assert.equal(preview.data.count, 3);

  const other = await exportRequest('/api/admin/export/preview', {
    dataset: 'students', format: 'csv', filters: {}
  }, otherDirector.cookie);
  assert.equal(other.status, 200);
  assert.equal(other.data.count, 1);
});

test('students CSV keeps the importer header and this school\'s rows only', async () => {
  const res = await rawExport({ dataset: 'students', format: 'csv', filters: {} });
  assert.equal(res.status, 200);
  const text = res.buffer.toString('utf8');
  assert.ok(text.charCodeAt(0) === 0xfeff, 'CSV carries a UTF-8 BOM');
  const header = text.replace(/^\uFEFF/, '').split('\r\n')[0];
  assert.equal(header, 'Student ID,First,Last,Grade,Section,Stream,Acad Year,Registered At');
  assert.ok(text.includes('STU1001'));
  assert.ok(!text.includes('OTHER1'), 'another school\'s student is absent');
});

test('academic year, grade and search filters combine', async () => {
  const byYear = await exportRequest('/api/admin/export/preview', {
    dataset: 'students', format: 'csv', filters: { academicYear: '2025-2026' }
  });
  assert.equal(byYear.data.count, 1, 'only the 2025-2026 student');

  const byCurrent = await exportRequest('/api/admin/export/preview', {
    dataset: 'students', format: 'csv', filters: { academicYear: 'current' }
  });
  assert.equal(byCurrent.data.count, 2, 'current year resolves to 2026-2027');

  const combined = await exportRequest('/api/admin/export/preview', {
    dataset: 'students', format: 'csv', filters: { academicYear: 'current', grades: [10], sections: ['B'] }
  });
  assert.equal(combined.data.count, 1);

  const search = await exportRequest('/api/admin/export/preview', {
    dataset: 'students', format: 'csv', filters: { search: 'STU1001' }
  });
  assert.equal(search.data.count, 1);
});

test('a reporting-only dataset hides no secrets and marks import compatibility', async () => {
  const preview = await exportRequest('/api/admin/export/preview', {
    dataset: 'staff', format: 'csv', filters: {}
  });
  assert.equal(preview.status, 200);
  assert.equal(preview.data.importCompatibility.compatible, false);
  assert.ok(preview.data.sample.every((row) => !row.includes('passwordHash')));

  const res = await rawExport({ dataset: 'staff', format: 'csv', filters: {} });
  const text = res.buffer.toString('utf8');
  assert.ok(!/passwordHash|resetToken|password-hash/i.test(text), 'no credential columns');
  assert.ok(text.includes('Test Teacher'));
});

test('ID-card export never contains the signed card code', async () => {
  const res = await rawExport({ dataset: 'id-cards', format: 'csv', filters: {} });
  const text = res.buffer.toString('utf8');
  assert.ok(!text.includes('SECRET-CARD-CODE-9999'), 'card code is withheld');
  assert.ok(text.includes('STU1001'));
});

test('activity export passes details through the audit redaction', async () => {
  const res = await rawExport({ dataset: 'activity', format: 'json', fields: ['occurredAt', 'action', 'details'], filters: {} });
  const payload = JSON.parse(res.buffer.toString('utf8'));
  const serialized = JSON.stringify(payload);
  assert.ok(!serialized.includes('plain-secret'), 'password value withheld');
  assert.ok(!serialized.includes('tok-secret'), 'token value withheld');
  assert.ok(payload.records.some((r) => String(r.action).length > 0));
});

test('field selection controls columns and drives the import-compatibility note', async () => {
  const res = await exportRequest('/api/admin/export/preview', {
    dataset: 'students', format: 'csv',
    fields: ['firstName', 'lastName', 'grade']
  });
  assert.equal(res.status, 200);
  // Student ID, Section, Stream and Acad Year are import-critical, so dropping
  // them downgrades the export to reporting.
  assert.equal(res.data.importCompatibility.compatible, false);
  assert.match(res.data.importCompatibility.message, /Reporting export/);

  const res2 = await exportRequest('/api/admin/export/preview', {
    dataset: 'students', format: 'csv',
    fields: ['firstName', 'lastName', 'grade', 'studentId', 'section', 'stream', 'academicYear', 'registeredAt']
  });
  assert.equal(res2.data.importCompatibility.compatible, true);
});

test('marks export keeps the importer header', async () => {
  const res = await rawExport({ dataset: 'marks', format: 'csv', filters: {} });
  const header = res.buffer.toString('utf8').replace(/^\uFEFF/, '').split('\r\n')[0];
  assert.equal(header, 'Student ID,Name,Grade,Section,Subject,Score,Semester,Acad Year,Source');
  const text = res.buffer.toString('utf8');
  assert.ok(text.includes('ExportMath'));
  assert.ok(!text.includes('OTHER1'));
});

test('semester and subject filters narrow marks', async () => {
  const sem2 = await exportRequest('/api/admin/export/preview', {
    dataset: 'marks', format: 'csv', filters: { semesters: [2] }
  });
  assert.equal(sem2.data.count, 1);

  const catalogue = await request('GET', '/api/admin/export/catalog', { cookie: director.cookie });
  const subject = catalogue.data.options.subjects.find((s) => s.name === 'ExportMath');
  const bySubject = await exportRequest('/api/admin/export/preview', {
    dataset: 'marks', format: 'csv', filters: { subjects: [subject.id] }
  });
  assert.equal(bySubject.data.count, 2);
});

test('attendance summary counts distinct students and applies the date range', async () => {
  const all = await exportRequest('/api/admin/export/preview', {
    dataset: 'attendance-summary', format: 'csv', filters: {}
  });
  assert.equal(all.status, 200, JSON.stringify(all.data));
  assert.equal(all.data.count, 2);

  const oneDay = await exportRequest('/api/admin/export/preview', {
    dataset: 'attendance-summary', format: 'csv', filters: { from: '2026-10-02', to: '2026-10-02' }
  });
  assert.equal(oneDay.data.count, 1);
});

test('Excel and JSON formats produce real, well-formed output', async () => {
  const xlsx = await rawExport({ dataset: 'students', format: 'xlsx', filters: { academicYear: '2026-2027' } });
  assert.equal(xlsx.status, 200);
  assert.match(xlsx.headers.get('content-type'), /spreadsheetml/);
  assert.equal(xlsx.buffer.slice(0, 2).toString('latin1'), 'PK', 'xlsx is a ZIP container');
  assert.match(xlsx.headers.get('content-disposition'), /students_2026-2027.*\.xlsx/);

  const json = await rawExport({ dataset: 'marks', format: 'json', filters: {} });
  assert.equal(json.status, 200);
  assert.match(json.headers.get('content-type'), /application\/json/);
  const payload = JSON.parse(json.buffer.toString('utf8'));
  assert.ok(Array.isArray(payload.columns));
  assert.ok(payload.records.length >= 1);
  assert.ok('studentId' in payload.records[0]);
});

test('empty results and invalid requests are refused with guidance', async () => {
  const empty = await exportRequest('/api/admin/export/preview', {
    dataset: 'students', format: 'csv', filters: { grades: [12] }
  });
  assert.equal(empty.status, 200);
  assert.equal(empty.data.count, 0);

  const gen = await rawExport({ dataset: 'students', format: 'csv', filters: { grades: [12] } });
  assert.equal(gen.status, 400);
  assert.equal(JSON.parse(gen.buffer.toString('utf8')).code, 'no_records');

  const unknown = await exportRequest('/api/admin/export/preview', {
    dataset: 'not-a-dataset', format: 'csv', filters: {}
  });
  assert.equal(unknown.status, 400);

  const badGrade = await exportRequest('/api/admin/export/preview', {
    dataset: 'students', format: 'csv', filters: { grades: [99] }
  });
  assert.equal(badGrade.status, 400);

  const badFormat = await exportRequest('/api/admin/export/preview', {
    dataset: 'staff', format: 'pdf', filters: {}
  });
  assert.equal(badFormat.status, 400);

  // Attendance has no academic year; asking for one must not silently ignore it.
  const badYear = await exportRequest('/api/admin/export/preview', {
    dataset: 'attendance', format: 'csv', filters: { academicYear: '2026-2027' }
  });
  assert.equal(badYear.status, 400);
  assert.equal(badYear.data.code, 'year_not_applicable');
});

test('generating an export writes an audit entry and appears in history', async () => {
  await AuditLog.deleteMany({ action: { $in: ['data_export', 'data_export_failed'] } });
  const res = await rawExport({ dataset: 'subjects', format: 'csv', filters: {} });
  assert.equal(res.status, 200);

  const history = await request('GET', '/api/admin/export/history', { cookie: director.cookie });
  assert.equal(history.status, 200, JSON.stringify(history.data));
  assert.ok(history.data.total >= 1);
  const entry = history.data.entries[0];
  assert.equal(entry.dataset, 'subjects');
  assert.equal(entry.format, 'CSV');
  assert.equal(entry.status, 'Completed');
  assert.ok(entry.actor);
  assert.ok(!JSON.stringify(entry).includes('password'));

  const denied = await request('GET', '/api/admin/export/history', { cookie: teacher.cookie });
  assert.equal(denied.status, 403);
});

test('"current academic year" is never silently treated as all years', async () => {
  // The other school has no AcademicYear records at all. Selecting "current"
  // must not quietly export every year: it has to say the year is unavailable.
  const res = await exportRequest('/api/admin/export/preview', {
    dataset: 'students', format: 'csv', filters: { academicYear: 'current' }
  }, otherDirector.cookie);
  assert.equal(res.status, 400);
  assert.equal(res.data.code, 'year_unavailable');
  assert.match(res.data.error, /No current academic year is configured/);
});

test('admissions, report cards and behaviour exports resolve their real records', async () => {
  const admissions = await exportRequest('/api/admin/export/preview', {
    dataset: 'admissions', format: 'csv', filters: {}
  });
  assert.equal(admissions.data.count, 1);

  const cards = await exportRequest('/api/admin/export/preview', {
    dataset: 'report-cards', format: 'csv', filters: {}
  });
  assert.equal(cards.data.count, 1);

  const subjects = await exportRequest('/api/admin/export/preview', {
    dataset: 'report-card-subjects', format: 'csv', filters: {}
  });
  assert.equal(subjects.data.count, 1);

  const behavior = await exportRequest('/api/admin/export/preview', {
    dataset: 'behavior', format: 'csv', filters: {}
  });
  assert.equal(behavior.data.count, 1);

  const exams = await exportRequest('/api/admin/export/preview', {
    dataset: 'exam-results', format: 'csv', filters: {}
  });
  assert.equal(exams.data.count, 1);

  const classes = await exportRequest('/api/admin/export/preview', {
    dataset: 'classes', format: 'csv', filters: {}
  });
  assert.ok(classes.data.count >= 1);

  const assignments = await exportRequest('/api/admin/export/preview', {
    dataset: 'teacher-assignments', format: 'csv', filters: {}
  });
  assert.equal(assignments.data.count, 1);
});
