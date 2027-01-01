// AI study-plan generation.
//
// The Academic Planner sends the student's richer details (goal, focus topics,
// exam date, available time, study days, notes) to /api/study-planner/generate.
// These tests cover the parsing/normalisation rules and the real HTTP route,
// including that the chosen or saved model is actually the one called.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

let fakeServer;
let generateCalls = [];
let studentCookie;
let ctx;
let planner;
let helpers;

function planPayload() {
  return {
    title: 'Midterm sprint',
    summary: 'Built around your goal and focus topics.',
    tips: ['Review mistakes after each session.'],
    items: [
      { day: 1, startTime: '16:00', endTime: '16:45', durationMinutes: 45, subject: 'Mathematics', title: 'Fractions: practise word problems' },
      { day: 1, startTime: '17:00', endTime: '17:45', durationMinutes: 45, subject: 'Biology', title: 'Cell division: revise with past questions' },
      { day: 2, startTime: '16:00', durationMinutes: 45, subject: 'Mathematics', title: 'Algebra: solve mixed equations' }
    ]
  };
}

before(async () => {
  process.env.OPENAI_API_KEY = '';
  process.env.GEMINI_API_KEY = '';
  process.env.GOOGLE_API_KEY = '';
  process.env.AI_MODEL_DISCOVERY = 'false';
  process.env.BNEXUS_HEALTH_CACHE_MS = '0';

  // Fake Ollama, started before ai.js is loaded so OLLAMA_BASE_URL points here.
  fakeServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      if (req.method === 'GET' && req.url === '/api/tags') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: [{ name: 'fake-model:latest' }, { name: 'other-model:latest' }] }));
        return;
      }
      if (req.method === 'GET' && req.url === '/api/version') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ version: '0.19.0' }));
        return;
      }
      if (req.method === 'POST' && req.url === '/api/generate') {
        const parsed = JSON.parse(body || '{}');
        generateCalls.push(parsed);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ response: JSON.stringify(planPayload()) }));
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });
  await new Promise(resolve => fakeServer.listen(0, '127.0.0.1', resolve));
  process.env.OLLAMA_BASE_URL = `http://127.0.0.1:${fakeServer.address().port}`;

  helpers = require('./helpers');
  planner = require('../src/services/studyPlanner');
  ctx = await helpers.startServer();
  const s = await helpers.login('student', { schoolId: ctx.seeded.schoolId });
  assert.equal(s.status, 200, 'student should sign in');
  studentCookie = s.cookie;
});

after(async () => {
  if (helpers) await helpers.closeServer();
  if (fakeServer) await new Promise(resolve => fakeServer.close(resolve));
});

async function waitForPlan(planId) {
  for (let i = 0; i < 100; i++) {
    const r = await helpers.request('GET', `/api/study-planner/${planId}`, { cookie: studentCookie });
    if (r.status === 200 && r.data.plan && r.data.plan.status !== 'generating') return r.data.plan;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error('plan generation did not finish');
}

// ---------- pure normalisation ----------

test('study-plan details are validated, clamped and kept for the prompt', () => {
  const d = planner.normalizeStudyPlanDetails({
    subjects: ['Mathematics', { name: 'Biology', isEes: true }, { name: 'mathematics', isEes: true }, ''],
    days: 200,
    difficulty: 'HARD',
    dailyMinutes: 1000,
    sessionLength: 25,
    startDate: '2027-01-04',
    studyDays: [1, 2, 1, 9],
    preferredStartTime: '4:30 pm',
    goal: '  Raise   my maths mark  ',
    focusAreas: ['Fractions', 'Cell division'],
    examDate: '2027-01-06',
    notes: 'Football on Wednesdays',
    title: '  Midterm plan  ',
    grade: 11
  });
  assert.equal(d.error, undefined);
  assert.deepEqual(d.subjects, [
    { name: 'Mathematics', isEes: true },
    { name: 'Biology', isEes: true }
  ]);
  assert.equal(d.days, 90);
  assert.equal(d.difficulty, 'hard');
  assert.equal(d.dailyMinutes, 600);
  assert.equal(d.sessionLength, 25);
  assert.equal(d.preferredStartTime, '16:30');
  assert.deepEqual(d.studyDays, [1, 2]);
  assert.equal(d.availableDates.length, 26, 'Mondays and Tuesdays in a 90-day window');
  assert.equal(d.goal, 'Raise my maths mark');
  assert.equal(d.focusAreas, 'Fractions, Cell division');
  assert.equal(d.notes, 'Football on Wednesdays');
  assert.equal(d.title, 'Midterm plan');
  assert.equal(d.sessionsPerDay, 6);
});

test('invalid details are rejected honestly', () => {
  assert.match(planner.normalizeStudyPlanDetails({ subjects: [] }).error, /subject/i);
  const noDay = planner.normalizeStudyPlanDetails({
    subjects: ['Mathematics'], days: 1, startDate: '2027-01-04', studyDays: [2]
  });
  assert.match(noDay.error, /study days/i);
});

test('the prompt includes the student details and asks for structured JSON', () => {
  const d = planner.normalizeStudyPlanDetails({
    subjects: [{ name: 'Mathematics', isEes: true }, 'Biology'],
    days: 2,
    difficulty: 'medium',
    dailyMinutes: 90,
    sessionLength: 45,
    startDate: '2027-01-04',
    studyDays: [1, 2],
    preferredStartTime: '16:30',
    goal: 'Raise my maths mark',
    focusAreas: 'Fractions and cell division',
    examDate: '2027-01-05',
    notes: 'Football on Wednesdays',
    grade: 11
  });
  const prompt = planner.buildStudyPlanPrompt(d);
  assert.match(prompt, /Grade level: 11/);
  assert.match(prompt, /Decisive[^\n]*Mathematics/);
  assert.match(prompt, /Regular subjects: Biology/);
  assert.match(prompt, /Main goal: Raise my maths mark/);
  assert.match(prompt, /Fractions and cell division/);
  assert.match(prompt, /2027-01-05 \(inside this plan window/);
  assert.match(prompt, /Football on Wednesdays/);
  assert.match(prompt, /Return ONLY valid JSON/);
  assert.match(prompt, /16:30/);
  assert.match(prompt, /2027-01-04/);
});

test('model output is normalised into real items and enforces the plan limits', () => {
  const d = planner.normalizeStudyPlanDetails({
    subjects: ['Mathematics', 'Biology'],
    days: 1,
    dailyMinutes: 60,
    sessionLength: 30,
    startDate: '2027-01-04',
    studyDays: [1],
    preferredStartTime: '16:00'
  });
  const raw = '```json\n' + JSON.stringify({
    title: 'One-day plan',
    summary: 'Focus on fractions.',
    tips: ['Take a short break.'],
    items: [
      { day: 1, subject: 'Mathematics', title: 'Fractions practice', durationMinutes: 30 },
      { day: 1, subject: 'Chemistry', title: 'Unknown subject', durationMinutes: 30 },
      { day: 1, subject: 'Mathematics', title: 'Algebra <b>practice</b>', startTime: '5:15 pm', durationMinutes: 30 },
      { day: 1, subject: 'Biology', title: 'Over budget', durationMinutes: 30 }
    ]
  }) + '\n```';
  const plan = planner.normalizeStudyPlanOutput(raw, d);
  assert.ok(plan);
  assert.equal(plan.title, 'One-day plan');
  assert.equal(plan.summary, 'Focus on fractions.');
  assert.equal(plan.items.length, 2, 'unknown subject and over-budget row are dropped');
  assert.equal(plan.items[0].subject, 'Mathematics');
  assert.equal(plan.items[0].startTime, '16:00');
  assert.equal(plan.items[0].endTime, '16:30');
  assert.equal(plan.items[1].startTime, '17:15');
  assert.equal(plan.items[1].endTime, '17:45');
  assert.ok(plan.items.every(i => i.dueDate instanceof Date && i.done === false));
  assert.match(plan.notes, /Focus on fractions\./);
  assert.match(plan.notes, /Take a short break\./);
  assert.match(plan.html, /<table/);
  assert.match(plan.html, /&lt;b&gt;practice&lt;\/b&gt;/);
  assert.ok(!plan.html.includes('<b>practice</b>'), 'HTML is escaped');
});

test('alternative model shapes and unusable output are handled', () => {
  const d = planner.normalizeStudyPlanDetails({
    subjects: ['Mathematics'], days: 2, startDate: '2027-01-04', studyDays: [1, 2], dailyMinutes: 60, sessionLength: 30
  });
  const wrapped = planner.normalizeStudyPlanOutput(JSON.stringify({
    plan: {
      sessions: [
        { day: 2, subject: 'Maths', title: 'Review errors', durationMinutes: 30 }
      ]
    }
  }), d);
  assert.ok(wrapped);
  assert.equal(wrapped.items.length, 1);
  assert.equal(wrapped.items[0].subject, 'Mathematics');
  assert.equal(wrapped.items[0].title, 'Review errors');
  assert.equal(planner.normalizeStudyPlanOutput('not json at all', d), null);
  assert.equal(planner.normalizeStudyPlanOutput('{"items":[]}', d), null);
});

// ---------- HTTP route ----------

test('anonymous callers and invalid requests are refused before AI runs', async () => {
  const anon = await helpers.request('POST', '/api/study-planner/generate', { body: { subjects: ['Mathematics'] } });
  assert.equal(anon.status, 401);

  const missing = await helpers.request('POST', '/api/study-planner/generate', {
    cookie: studentCookie,
    body: { subjects: [], days: 7 }
  });
  assert.equal(missing.status, 400);
  assert.match(missing.data.error, /subject/i);
});

test('generation uses the explicitly selected model, details and saves real sessions', async () => {
  generateCalls.length = 0;
  const res = await helpers.request('POST', '/api/study-planner/generate', {
    cookie: studentCookie,
    body: {
      model: 'other-model:latest',
      title: '',
      subjects: [{ name: 'Mathematics', isEes: true }, { name: 'Biology', isEes: false }],
      days: 2,
      difficulty: 'medium',
      startDate: '2027-01-04',
      studyDays: [1, 2],
      dailyMinutes: 90,
      sessionLength: 45,
      preferredStartTime: '16:00',
      goal: 'Raise my maths mark and prepare for biology',
      focusAreas: 'Fractions and cell division',
      examDate: '2027-01-05',
      notes: 'Football on Wednesdays'
    }
  });
  assert.equal(res.status, 200);
  assert.equal(res.data.status, 'generating');
  assert.equal(res.data.model, 'other-model:latest');
  assert.ok(res.data.planId);

  const plan = await waitForPlan(res.data.planId);
  assert.equal(plan.status, 'ready');
  assert.equal(plan.title, 'Midterm sprint');
  assert.equal(plan.items.length, 3);
  assert.ok(plan.items.every(i => i.subject && i.title && i.durationMinutes === 45));
  assert.match(plan.notes, /Goal: Raise my maths mark/);
  assert.match(plan.notes, /Focus areas: Fractions and cell division/);
  assert.match(plan.notes, /Exam date: 2027-01-05/);
  assert.match(plan.notes, /Football on Wednesdays/);
  assert.match(plan.notes, /Tips:/);
  assert.match(plan.notes, /Review mistakes/);
  assert.match(plan.html, /<table/);

  assert.equal(generateCalls.length, 1);
  const call = generateCalls[0];
  assert.equal(call.model, 'other-model:latest');
  assert.equal(call.format, 'json');
  assert.equal(call.think, false);
  assert.ok(call.options.num_predict >= 1800, 'long plans get a real token budget');
  assert.match(call.prompt, /Raise my maths mark and prepare for biology/);
  assert.match(call.prompt, /Fractions and cell division/);
  assert.match(call.prompt, /Football on Wednesdays/);
  assert.match(call.prompt, /Grade level: 11/);
});

test('without an explicit model the student saved BnexusAI model is used', async () => {
  const save = await helpers.request('POST', '/api/bnexus', {
    cookie: studentCookie,
    body: { action: 'set_model', model: 'fake-model:latest' }
  });
  assert.equal(save.status, 200);
  assert.equal(save.data.model, 'fake-model:latest');

  generateCalls.length = 0;
  const res = await helpers.request('POST', '/api/study-planner/generate', {
    cookie: studentCookie,
    body: {
      subjects: ['Mathematics'],
      days: 2,
      startDate: '2027-01-04',
      studyDays: [1, 2],
      dailyMinutes: 90,
      sessionLength: 45,
      goal: 'Revise steadily'
    }
  });
  assert.equal(res.status, 200);
  assert.equal(res.data.model, 'fake-model:latest');
  const plan = await waitForPlan(res.data.planId);
  assert.equal(plan.status, 'ready');
  assert.equal(generateCalls.length, 1);
  assert.equal(generateCalls[0].model, 'fake-model:latest');
});

test('the legacy immediate route returns the structured plan and printable table', async () => {
  generateCalls.length = 0;
  const res = await helpers.request('POST', '/api/study-planner', {
    cookie: studentCookie,
    body: {
      subjects: [{ name: 'Mathematics', isEes: true }],
      days: 2,
      startDate: '2027-01-04',
      studyDays: [1, 2],
      dailyMinutes: 90,
      sessionLength: 45,
      goal: 'Prepare for the test',
      model: 'other-model:latest'
    }
  });
  assert.equal(res.status, 200);
  assert.match(res.data.table, /<table/);
  assert.equal(res.data.plan.items.length, 3);
  assert.equal(res.data.plan.title, 'Midterm sprint');
  assert.equal(generateCalls.length, 1);
  assert.equal(generateCalls[0].model, 'other-model:latest');
});
