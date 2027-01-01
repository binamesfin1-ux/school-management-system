const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, closeServer, request, login } = require('./helpers');

// BnexusAI Learning Studio. The whole surface is student-only, every read is
// scoped to the signed-in student's own grade, and the saved library is private
// to its owner. The learning tools fail honestly when the AI provider is down
// rather than pretending to have an answer.

let seeded;

before(async () => {
  ({ seeded } = await startServer());
});
after(async () => {
  await closeServer();
});

async function signIn(role) {
  const r = await login(role, { schoolId: seeded.schoolId });
  assert.equal(r.status, 200, `${role} should sign in`);
  return r;
}

test('the studio is closed to anonymous callers and non-students', async () => {
  const anonContext = await request('GET', '/api/studio/context');
  assert.equal(anonContext.status, 401);
  const anonSaved = await request('GET', '/api/studio/saved');
  assert.equal(anonSaved.status, 401);
  const anonTool = await request('POST', '/api/studio/tools/flashcards', { body: { subject: 'Maths' } });
  assert.equal(anonTool.status, 401);

  // Staff have their own portals; the student who owns this studio must not be
  // reachable with a director or teacher token.
  for (const role of ['director', 'teacher']) {
    const staff = await signIn(role);
    const res = await request('GET', '/api/studio/context', { cookie: staff.cookie });
    assert.equal(res.status, 401, `${role} must not reach the student studio`);
  }
});

test('the context is built from the real signed-in student', async () => {
  const student = await signIn('student');
  const res = await request('GET', '/api/studio/context', { cookie: student.cookie });
  assert.equal(res.status, 200);
  assert.equal(res.data.student.studentId, 'STU1001');
  assert.equal(res.data.student.grade, 11);
  assert.equal(res.data.student.section, 'A');
  assert.ok(Array.isArray(res.data.subjects));
  assert.ok(Array.isArray(res.data.upcomingExams));
});

test('an unknown tool is refused before any AI work happens', async () => {
  const student = await signIn('student');
  const res = await request('POST', '/api/studio/tools/not-a-real-tool', { cookie: student.cookie, body: { subject: 'Maths' } });
  assert.equal(res.status, 400);
  assert.match(res.data.error, /unknown/i);
});

test('the translate tool asks for the passage instead of a subject', async () => {
  const student = await signIn('student');
  const health = await request('GET', '/api/quiz/status', { cookie: student.cookie });
  const aiReady = health.data.online && health.data.hasModel;

  // Translation lives in the student workspace and, unlike the other tools,
  // needs a passage + target language rather than a subject.
  const res = await request('POST', '/api/studio/tools/translate', { cookie: student.cookie, body: { targetLang: 'am' } });
  if (aiReady) {
    assert.equal(res.status, 400);
    assert.match(res.data.error, /translated/i);
  } else {
    assert.equal(res.status, 503);
  }
});

test('a learning tool reports the truth when the AI provider is unavailable', async () => {
  const student = await signIn('student');
  const health = await request('GET', '/api/quiz/status', { cookie: student.cookie });
  const aiReady = health.data.online && health.data.hasModel;

  // Without a subject the request is invalid — but only once the AI is actually
  // reachable. When it is not, the honest 503 takes precedence over the 400.
  const res = await request('POST', '/api/studio/tools/flashcards', { cookie: student.cookie, body: { count: 6 } });
  if (aiReady) {
    assert.equal(res.status, 400);
  } else {
    assert.equal(res.status, 503);
    assert.equal(res.data.aiOffline, true);
  }
});

test('saved items are private to their owner and round-trip their payload', async () => {
  const student = await signIn('student');
  const other = await signIn('teacher'); // any non-student session, used to prove isolation of lookups by id

  const create = await request('POST', '/api/studio/saved', {
    cookie: student.cookie,
    body: {
      kind: 'flashcards',
      title: 'Cells revision',
      subject: 'Biology',
      topic: 'Photosynthesis',
      body: 'Two cards',
      payload: { cards: [{ front: 'What is chlorophyll?', back: 'The green pigment that captures light.' }] }
    }
  });
  assert.equal(create.status, 201, create.data?.error);
  assert.equal(create.data.item.kind, 'flashcards');
  assert.equal(create.data.item.payload.cards.length, 1);
  const id = create.data.item._id;

  const list = await request('GET', '/api/studio/saved', { cookie: student.cookie });
  assert.equal(list.status, 200);
  assert.ok(list.data.items.some(i => i._id === id));

  // A title is required, and the kind is clamped to a known value.
  const noTitle = await request('POST', '/api/studio/saved', { cookie: student.cookie, body: { title: '' } });
  assert.equal(noTitle.status, 400);

  const notMine = await request('DELETE', `/api/studio/saved/${id}`, { cookie: other.cookie });
  assert.equal(notMine.status, 401, 'a non-student cannot touch the library');

  const del = await request('DELETE', `/api/studio/saved/${id}`, { cookie: student.cookie });
  assert.equal(del.status, 200);
  const after = await request('GET', '/api/studio/saved', { cookie: student.cookie });
  assert.ok(!after.data.items.some(i => i._id === id));
});

test('another student never appears in this student library', async () => {
  const { StudyItem } = require('../src/models');
  const student = await signIn('student');

  const foreign = await StudyItem.create({
    schoolId: seeded.schoolId,
    studentId: 'STU9999',
    kind: 'note',
    title: 'Not yours',
    body: 'Secret'
  });

  const list = await request('GET', '/api/studio/saved', { cookie: student.cookie });
  assert.ok(!list.data.items.some(i => i._id === String(foreign._id)));

  const del = await request('DELETE', `/api/studio/saved/${foreign._id}`, { cookie: student.cookie });
  assert.equal(del.status, 404, 'one student cannot delete another student item');
});
