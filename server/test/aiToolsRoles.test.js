const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer, closeServer, request, login } = require('./helpers');

// AI tool ownership: translating and summarising notes belongs to students,
// lesson plans and grading feedback belong to teachers, and the director keeps
// only AI chat and performance insights. These tests pin the server-side gates
// (a hidden tab is not authorization) and the role map the UI renders from.

let schoolId;

before(async () => {
  const started = await startServer();
  schoolId = started.seeded.schoolId;
});

after(async () => {
  await closeServer();
});

async function cookieFor(role) {
  const r = await login(role, { schoolId });
  assert.equal(r.status, 200, `login ${role} failed`);
  return r.cookie;
}

function post(cookie, route, body) {
  return request('POST', route, { cookie, body });
}

test('director keeps only AI chat and performance insights', async () => {
  const cookie = await cookieFor('director');
  assert.equal((await post(cookie, '/api/ai/summarize', { text: 'notes' })).status, 403);
  assert.equal((await post(cookie, '/api/ai/translate', { text: 'notes' })).status, 403);
  assert.equal((await post(cookie, '/api/ai/lesson-plan', { subject: 'Math', topic: 'Fractions' })).status, 403);
  assert.equal((await post(cookie, '/api/ai/feedback', { studentAnswer: 'answer' })).status, 403);
});

test('teachers get lesson plans and grading feedback, not student tools', async () => {
  const cookie = await cookieFor('teacher');
  assert.equal((await post(cookie, '/api/ai/summarize', { text: 'notes' })).status, 403);
  assert.equal((await post(cookie, '/api/ai/translate', { text: 'notes' })).status, 403);
  // Authorization passes before validation, so an empty body must reach the
  // validator (400) rather than being refused with 403.
  assert.equal((await post(cookie, '/api/ai/lesson-plan', {})).status, 400);
  assert.equal((await post(cookie, '/api/ai/feedback', {})).status, 400);
});

test('students get notes summarising and translation, not staff tools', async () => {
  const cookie = await cookieFor('student');
  assert.equal((await post(cookie, '/api/ai/lesson-plan', { subject: 'Math', topic: 'Fractions' })).status, 403);
  assert.equal((await post(cookie, '/api/ai/feedback', { studentAnswer: 'answer' })).status, 403);
  assert.equal((await post(cookie, '/api/ai/summarize', {})).status, 400);
  assert.equal((await post(cookie, '/api/ai/translate', {})).status, 400);
});

test('the AI Tools page maps tabs to the owning role', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'client', 'src', 'pages', 'admin', 'AITools.jsx'), 'utf8');
  assert.match(src, /admin: \['chat', 'insights'\]/);
  assert.match(src, /homeroom_teacher: \['chat', 'lesson', 'feedback'\]/);
  assert.match(src, /subject_teacher: \['chat', 'lesson', 'feedback'\]/);
  assert.match(src, /const tabs = TABS\.filter\(/);
});
