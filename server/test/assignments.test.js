const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { startServer, closeServer, request, login } = require('./helpers');
const {
  Assignment, AssignmentSubmission, AssignmentDraft, Student, Admin, School
} = require('../src/models');

// Student Assignment Center API coverage.
//
// These tests deliberately go through the same HTTP routes the page uses. They
// check that visibility is decided from the signed-in student, not from a body
// parameter; that a draft is not a submission; that a submitted row cannot be
// replaced; that scores stay hidden until grading; and that attachment URLs are
// not an unauthenticated file share.

let ctx;
let teacher;
let secondTeacher;
let student;
let otherStudent;
const schoolId = () => ctx.seeded.schoolId;

function loginAs(username, password) {
  return request('POST', '/api/auth/login', {
    body: { schoolId: schoolId(), username, password }
  });
}

async function multipart(method, route, { cookie, fields = {}, file } = {}) {
  const form = new FormData();
  Object.entries(fields).forEach(([key, value]) => {
    if (value !== undefined && value !== null) form.append(key, String(value));
  });
  if (file) {
    form.append('file', new Blob([file.buffer], { type: file.type || 'application/octet-stream' }), file.name);
  }
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  const init = { method, headers };
  if (method !== 'GET' && method !== 'HEAD') init.body = form;
  const res = await fetch(ctx.baseUrl + route, init);
  let data = null;
  try { data = await res.json(); } catch { /* download/file response */ }
  return {
    status: res.status,
    data,
    headers: res.headers,
    cookie: res.headers.get('set-cookie')?.split(';')[0] || cookie
  };
}

async function createAssignment(overrides = {}) {
  const res = await request('POST', '/api/features/assignments', {
    cookie: teacher.cookie,
    body: {
      title: 'Cell structure worksheet',
      description: 'Read chapter 4 and answer the questions.',
      subjectName: 'Biology',
      gradeLevel: 11,
      section: '',
      stream: '',
      dueDate: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString(),
      maxScore: 20,
      status: 'published',
      ...overrides
    }
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data.assignment;
}

async function studentList(cookie = student.cookie) {
  const res = await request('GET', '/api/features/assignments/student', { cookie });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data;
}

before(async () => {
  ctx = await startServer();
  teacher = await login('teacher', { schoolId: schoolId() });
  student = await login('student', { schoolId: schoolId() });

  secondTeacher = await Admin.create({
    schoolId: schoolId(),
    username: 'hroom2',
    fullName: 'Second Teacher',
    passwordHash: await bcrypt.hash('teacher123', 10),
    role: 'homeroom_teacher'
  });
  secondTeacher = await loginAs('hroom2', 'teacher123');

  await Student.create({
    schoolId: schoolId(),
    studentId: 'STU2002',
    firstName: 'Other',
    lastName: 'Student',
    grade: 11,
    section: 'B',
    passwordHash: await bcrypt.hash('student123', 10)
  });
  otherStudent = await loginAs('STU2002', 'student123');
});

beforeEach(async () => {
  await AssignmentSubmission.deleteMany({ schoolId: schoolId() });
  await AssignmentDraft.deleteMany({ schoolId: schoolId() });
  await Assignment.deleteMany({ schoolId: schoolId() });
});

after(async () => {
  await closeServer();
});

test('students only see published work for their own grade, section and school', async () => {
  const allSections = await createAssignment({ title: 'Visible to every Grade 11 section' });
  const sectionA = await createAssignment({ title: 'Visible to 11A', section: 'A' });
  await createAssignment({ title: 'Hidden from 11A because it is 11B', section: 'B' });
  await createAssignment({ title: 'Hidden because it is Grade 10', gradeLevel: 10 });
  await createAssignment({ title: 'Hidden because it is unpublished', status: 'draft' });
  const legacyPublished = await createAssignment({ title: 'Legacy assignment without a status' });
  await Assignment.updateOne({ _id: legacyPublished._id }, { $unset: { status: 1 } });

  const otherSchool = await School.create({ name: 'Another School' });
  await Assignment.create({
    schoolId: otherSchool._id,
    title: 'Another school assignment',
    gradeLevel: 11,
    dueDate: new Date(),
    maxScore: 20,
    status: 'published'
  });

  const data = await studentList();
  const titles = data.assignments.map(a => a.title).sort();
  assert.deepEqual(titles, [
    'Legacy assignment without a status',
    'Visible to 11A',
    'Visible to every Grade 11 section'
  ].sort());
  assert.equal(data.context.grade, 11);
  assert.equal(data.context.section, 'A');
  assert.ok(data.context.serverNow);

  const visible = data.assignments.find(a => a._id === String(sectionA._id));
  assert.equal(visible.filePath, undefined, 'raw storage paths must not reach the student');
  assert.equal(visible.assignedById, undefined, 'internal staff ids must not reach the student');
  assert.equal(visible.status, 'published');
  assert.equal(visible.maxScore, 20);
  assert.ok(visible._id);

  const bStudentData = await studentList(otherStudent.cookie);
  assert.deepEqual(bStudentData.assignments.map(a => a.title).sort(), [
    'Hidden from 11A because it is 11B',
    'Legacy assignment without a status',
    'Visible to every Grade 11 section'
  ].sort());
  assert.equal(bStudentData.context.section, 'B');
  assert.ok(!bStudentData.assignments.some(a => a._id === String(sectionA._id)));
  assert.ok(!data.assignments.some(a => a._id === String(allSections._id) && a.title !== 'Visible to every Grade 11 section'));
});

test('an empty assignment query is a real empty list, not an error', async () => {
  const data = await studentList();
  assert.deepEqual(data.assignments, []);
  assert.equal(data.context.grade, 11);
});

test('saving a draft persists private work and resume data without submitting', async () => {
  const assignment = await createAssignment();
  const saved = await multipart('PATCH', `/api/features/assignments/${assignment._id}/draft`, {
    cookie: student.cookie,
    fields: { content: 'My first draft paragraph.' }
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.draft.content, 'My first draft paragraph.');
  assert.ok(saved.data.draft.updatedAt);

  const list = await studentList();
  const row = list.assignments.find(a => a._id === String(assignment._id));
  assert.equal(row.draft.content, 'My first draft paragraph.');
  assert.equal(row.submission, null);

  const otherList = await studentList(otherStudent.cookie);
  const otherRow = otherList.assignments.find(a => a._id === String(assignment._id));
  assert.equal(otherRow.draft, null, 'a draft must belong only to its student');

  const submission = await multipart('POST', `/api/features/assignments/${assignment._id}/submit`, {
    cookie: student.cookie,
    fields: { content: 'My first draft paragraph.' }
  });
  assert.equal(submission.status, 200, JSON.stringify(submission.data));
  assert.equal(submission.data.submission.status, 'submitted');
  assert.equal(await AssignmentDraft.countDocuments({ schoolId: schoolId(), assignmentId: assignment._id }), 0);

  const afterSubmit = await studentList();
  const afterRow = afterSubmit.assignments.find(a => a._id === String(assignment._id));
  assert.equal(afterRow.draft, null);
  assert.equal(afterRow.submission.content, 'My first draft paragraph.');
});

test('draft attachments belong to the signed-in student and are not public', async () => {
  const assignment = await createAssignment({ title: 'Private draft file' });
  const saved = await multipart('PATCH', `/api/features/assignments/${assignment._id}/draft`, {
    cookie: student.cookie,
    fields: { content: '' },
    file: { name: 'notes.txt', type: 'text/plain', buffer: Buffer.from('private draft') }
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.draft.fileName, 'notes.txt');
  assert.match(saved.data.draft.attachmentUrl, /\/draft\/attachment$/);
  assert.equal(saved.data.draft.filePath, undefined);

  const own = await fetch(`${ctx.baseUrl}${saved.data.draft.attachmentUrl}`, {
    headers: { Cookie: student.cookie }
  });
  assert.equal(own.status, 200);
  assert.equal(await own.text(), 'private draft');

  const other = await fetch(`${ctx.baseUrl}${saved.data.draft.attachmentUrl}`, {
    headers: { Cookie: otherStudent.cookie }
  });
  assert.equal(other.status, 404);
});

test('a submission is final and duplicate attempts cannot overwrite it', async () => {

  const assignment = await createAssignment();
  const first = await multipart('POST', `/api/features/assignments/${assignment._id}/submit`, {
    cookie: student.cookie,
    fields: { content: 'Original answer' }
  });
  assert.equal(first.status, 200);

  const duplicate = await multipart('POST', `/api/features/assignments/${assignment._id}/submit`, {
    cookie: student.cookie,
    fields: { content: 'Replacement answer' }
  });
  assert.equal(duplicate.status, 409);

  const draftAfterSubmit = await multipart('PATCH', `/api/features/assignments/${assignment._id}/draft`, {
    cookie: student.cookie,
    fields: { content: 'Draft after submit' }
  });
  assert.equal(draftAfterSubmit.status, 409);

  const list = await studentList();
  const row = list.assignments.find(a => a._id === String(assignment._id));
  assert.equal(row.submission.content, 'Original answer');
  assert.equal(await AssignmentSubmission.countDocuments({ schoolId: schoolId(), assignmentId: assignment._id }), 1);
});

test('submission ownership comes from the session, never from a body student id', async () => {
  const assignment = await createAssignment();
  const res = await multipart('POST', `/api/features/assignments/${assignment._id}/submit`, {
    cookie: student.cookie,
    fields: { content: 'Session-owned answer', studentId: 'STU9999' }
  });
  assert.equal(res.status, 200);
  const saved = await AssignmentSubmission.findById(res.data.submission._id);
  assert.equal(saved.studentId, 'STU1001');
  assert.equal(await AssignmentSubmission.countDocuments({ studentId: 'STU9999' }), 0);
});

test('a student cannot submit or download a hidden assignment by guessing its id', async () => {
  const hidden = await createAssignment({ title: 'Grade 12 only', gradeLevel: 12 });
  const submit = await multipart('POST', `/api/features/assignments/${hidden._id}/submit`, {
    cookie: student.cookie,
    fields: { content: 'Should not land' }
  });
  assert.equal(submit.status, 404);
  assert.equal(await AssignmentSubmission.countDocuments({ assignmentId: hidden._id }), 0);

  const download = await fetch(`${ctx.baseUrl}/api/features/assignments/${hidden._id}/attachment`, {
    headers: { Cookie: student.cookie }
  });
  assert.equal(download.status, 404);

  const unauthenticated = await fetch(`${ctx.baseUrl}/api/features/assignments/${hidden._id}/attachment`);
  assert.equal(unauthenticated.status, 401);
});

test('teacher attachments download only for eligible students and are not raw public URLs', async () => {
  const brief = Buffer.from('The full assignment brief.');
  const created = await multipart('POST', '/api/features/assignments', {
    cookie: teacher.cookie,
    fields: {
      title: 'Attachment assignment',
      description: 'Read the brief.',
      subjectName: 'Biology',
      gradeLevel: 11,
      dueDate: new Date(Date.now() + 86400000).toISOString(),
      maxScore: 10,
      status: 'published'
    },
    file: { name: 'brief.txt', type: 'text/plain', buffer: brief }
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const assignmentId = created.data.assignment._id;
  assert.equal(created.data.assignment.fileName, 'brief.txt');

  const list = await studentList();
  const row = list.assignments.find(a => a._id === String(assignmentId));
  assert.equal(row.filePath, undefined);
  assert.equal(row.fileName, 'brief.txt');
  assert.match(row.attachmentUrl, /\/attachment$/);

  const download = await fetch(`${ctx.baseUrl}${row.attachmentUrl}`, {
    headers: { Cookie: student.cookie }
  });
  assert.equal(download.status, 200);
  assert.equal(await download.text(), 'The full assignment brief.');
  assert.match(download.headers.get('content-disposition') || '', /brief\.txt/);

  const rawPath = created.data.assignment.filePath;
  const sideDoor = await fetch(`${ctx.baseUrl}${rawPath}`, {
    headers: { Cookie: student.cookie }
  });
  assert.equal(sideDoor.status, 404, 'raw storage URLs must not bypass the attachment check');
});

test('student file submissions are private and validate file type and size', async () => {
  const assignment = await createAssignment();

  const badType = await multipart('POST', `/api/features/assignments/${assignment._id}/submit`, {
    cookie: student.cookie,
    fields: { content: '' },
    file: { name: 'malware.exe', type: 'application/octet-stream', buffer: Buffer.from('nope') }
  });
  assert.equal(badType.status, 400);
  assert.match(badType.data.error, /File type not allowed/);

  const tooLarge = await multipart('POST', `/api/features/assignments/${assignment._id}/submit`, {
    cookie: student.cookie,
    fields: { content: '' },
    file: {
      name: 'oversized.txt',
      type: 'text/plain',
      buffer: Buffer.alloc(20 * 1024 * 1024 + 1, 65)
    }
  });
  assert.equal(tooLarge.status, 400);
  assert.match(tooLarge.data.error, /too large/i);

  const valid = await multipart('POST', `/api/features/assignments/${assignment._id}/submit`, {
    cookie: student.cookie,
    fields: { content: '' },
    file: { name: 'answer.txt', type: 'text/plain', buffer: Buffer.from('My submitted answer') }
  });
  assert.equal(valid.status, 200, JSON.stringify(valid.data));
  assert.equal(valid.data.submission.fileName, 'answer.txt');

  const own = await fetch(`${ctx.baseUrl}${valid.data.submission.attachmentUrl}`, {
    headers: { Cookie: student.cookie }
  });
  assert.equal(own.status, 200);
  assert.equal(await own.text(), 'My submitted answer');

  const other = await fetch(`${ctx.baseUrl}${valid.data.submission.attachmentUrl}`, {
    headers: { Cookie: otherStudent.cookie }
  });
  assert.equal(other.status, 404);
});

test('a draft file removed in the workspace is not silently submitted', async () => {
  const assignment = await createAssignment({ title: 'Draft file removal' });
  const saved = await multipart('PATCH', `/api/features/assignments/${assignment._id}/draft`, {
    cookie: student.cookie,
    fields: { content: '' },
    file: { name: 'old-answer.txt', type: 'text/plain', buffer: Buffer.from('old answer') }
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.draft.fileName, 'old-answer.txt');

  const empty = await multipart('POST', `/api/features/assignments/${assignment._id}/submit`, {
    cookie: student.cookie,
    fields: { content: '', removeFile: 'true' }
  });
  assert.equal(empty.status, 400);

  const submitted = await multipart('POST', `/api/features/assignments/${assignment._id}/submit`, {
    cookie: student.cookie,
    fields: { content: 'Text only, file removed', removeFile: 'true' }
  });
  assert.equal(submitted.status, 200, JSON.stringify(submitted.data));
  assert.equal(submitted.data.submission.fileName, '');
  assert.equal(submitted.data.submission.attachmentUrl, '');
});

test('late submissions are accepted but recorded honestly', async () => {
  const past = await createAssignment({ title: 'Past deadline', dueDate: new Date(Date.now() - 2 * 86400000).toISOString() });
  const pastSubmit = await multipart('POST', `/api/features/assignments/${past._id}/submit`, {
    cookie: student.cookie,
    fields: { content: 'Late work' }
  });
  assert.equal(pastSubmit.status, 200);
  assert.equal(pastSubmit.data.submission.isLate, true);

  const future = await createAssignment({ title: 'Future deadline', dueDate: new Date(Date.now() + 2 * 86400000).toISOString() });
  const futureSubmit = await multipart('POST', `/api/features/assignments/${future._id}/submit`, {
    cookie: student.cookie,
    fields: { content: 'On time work' }
  });
  assert.equal(futureSubmit.status, 200);
  assert.equal(futureSubmit.data.submission.isLate, false);
});

test('ungraded scores and feedback stay hidden until the teacher releases a grade', async () => {
  const assignment = await createAssignment();
  const submit = await multipart('POST', `/api/features/assignments/${assignment._id}/submit`, {
    cookie: student.cookie,
    fields: { content: 'Ready to be graded' }
  });
  const submissionId = submit.data.submission._id;

  await AssignmentSubmission.updateOne(
    { _id: submissionId },
    { $set: { score: 99, feedback: 'Not released yet', status: 'submitted' } }
  );
  let list = await studentList();
  let row = list.assignments.find(a => a._id === String(assignment._id));
  assert.equal(row.submission.status, 'submitted');
  assert.equal(row.submission.score, null);
  assert.equal(row.submission.feedback, '');

  const teacherView = await request('GET', `/api/features/assignments/${assignment._id}/submissions`, {
    cookie: teacher.cookie
  });
  assert.equal(teacherView.status, 200);
  assert.equal(teacherView.data.submissions.length, 1);

  const graded = await request('POST', `/api/features/assignments/submissions/${submissionId}/grade`, {
    cookie: teacher.cookie,
    body: { score: 18, feedback: 'Clear explanation. Add a diagram next time.' }
  });
  assert.equal(graded.status, 200, JSON.stringify(graded.data));
  assert.equal(graded.data.submission.status, 'graded');

  list = await studentList();
  row = list.assignments.find(a => a._id === String(assignment._id));
  assert.equal(row.submission.status, 'graded');
  assert.equal(row.submission.score, 18);
  assert.equal(row.submission.feedback, 'Clear explanation. Add a diagram next time.');
  assert.ok(row.submission.gradedAt);

  const tooHigh = await request('POST', '/api/features/assignments/submissions/' + submissionId + '/grade', {
    cookie: teacher.cookie,
    body: { score: 21, feedback: 'Impossible' }
  });
  assert.equal(tooHigh.status, 400);
});

test('students cannot grade, publish, or grade another teacher\'s work', async () => {
  const assignment = await createAssignment();
  const submit = await multipart('POST', `/api/features/assignments/${assignment._id}/submit`, {
    cookie: student.cookie,
    fields: { content: 'Answer' }
  });

  const studentGrade = await request('POST', `/api/features/assignments/submissions/${submit.data.submission._id}/grade`, {
    cookie: student.cookie,
    body: { score: 20, feedback: 'Self-awarded' }
  });
  assert.ok([401, 403].includes(studentGrade.status), `expected student grade refused, got ${studentGrade.status}`);

  const studentPublish = await request('PATCH', `/api/features/assignments/${assignment._id}/publish`, {
    cookie: student.cookie
  });
  assert.ok([401, 403].includes(studentPublish.status));

  const colleagueGrade = await request('POST', `/api/features/assignments/submissions/${submit.data.submission._id}/grade`, {
    cookie: secondTeacher.cookie,
    body: { score: 20, feedback: 'Not my class' }
  });
  assert.equal(colleagueGrade.status, 403);
});

test('a draft is invisible to students until a teacher publishes it', async () => {
  const draft = await createAssignment({
    title: 'Unpublished draft',
    status: 'draft'
  });
  let list = await studentList();
  assert.ok(!list.assignments.some(a => a._id === String(draft._id)));

  const colleague = await request('PATCH', `/api/features/assignments/${draft._id}/publish`, {
    cookie: secondTeacher.cookie
  });
  assert.equal(colleague.status, 403);

  const published = await request('PATCH', `/api/features/assignments/${draft._id}/publish`, {
    cookie: teacher.cookie
  });
  assert.equal(published.status, 200);
  assert.equal(published.data.assignment.status, 'published');

  list = await studentList();
  assert.ok(list.assignments.some(a => a._id === String(draft._id)));
});

test('teacher assignment listing still exposes drafts for staff management', async () => {
  const draft = await createAssignment({ title: 'Staff-visible draft', status: 'draft' });
  const res = await request('GET', '/api/features/assignments/admin', { cookie: teacher.cookie });
  assert.equal(res.status, 200);
  const row = res.data.assignments.find(a => a._id === String(draft._id));
  assert.ok(row);
  assert.equal(row.status, 'draft');
});
