const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

// A developer's real provider keys must never leak into the suite. Tests that
// need a key set it themselves (inside withEnv or through the settings route),
// and everything else expects the plain Ollama fallback, which is unreachable
// in CI and therefore deterministic. Without this, adding a GEMINI_API_KEY to
// .env silently rerouted every AI test to Google.
// Empty, not deleted: src/index.js calls dotenv.config() again and would
// re-add a real key that is merely absent from process.env.
process.env.OPENAI_API_KEY = '';
process.env.GEMINI_API_KEY = '';
process.env.GOOGLE_API_KEY = '';
process.env.GEMINI_MODEL = '';
process.env.GEMINI_BASE_URL = '';
process.env.AI_MODEL_DISCOVERY = 'false';
// Every feature is free by default; tests that exercise the dormant paywall opt
// in with PREMIUM_GATING=on. Pinning it here keeps a developer's shell setting
// from changing the suite's behaviour.
process.env.PREMIUM_GATING = '';
// The suite exercises both sides of these switches explicitly. Pin them off so
// a local production .env (shell gate on, Secure cookies on) does not make
// ordinary route tests fail or change their cookie assertions.
process.env.NODE_ENV = 'test';
process.env.EXAM_SHELL_REQUIRED = '';
process.env.EXAM_SHELL_KEY = '';
process.env.COOKIE_SECURE = '';

const { createApp } = require('../src/index');

const TEST_DB = process.env.TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017/srms_test';
const { app } = createApp ? createApp() : require('../src/index');

let server = null;
let wss = null;
let baseUrl = '';
let wsUrl = '';

let seeded = null;

// Start an ephemeral HTTP server bound to app (no real /api/health dependency).
async function startServer() {
  if (server) return { baseUrl, wsUrl, app, seeded };
  await mongoose.connect(TEST_DB, { serverSelectionTimeoutMS: 2000 });
  await mongoose.connection.dropDatabase();
  // Apply migrations before seeding so tests exercise the same schema shape the
  // application runs against, rather than a pre-migration one.
  const { runMigrations } = require('../src/migrations');
  await runMigrations({ mongoose, logger: { log() {}, error() {} } });
  seeded = await seed();
  // dropDatabase() above removes the indexes autoIndex built at connect.
  // Without an explicit rebuild the unique constraints (class grade+section,
  // card codes, ...) silently stop enforcing and duplicate-tests flip between
  // runs depending on whether a rebuild happened to win the race.
  await synchronizedIndexes();
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  const port = server.address().port;
  baseUrl = `http://127.0.0.1:${port}`;
  wsUrl = `ws://127.0.0.1:${port}`;
  // index.js only attaches the realtime hub when it is run directly, so tests have
  // to wire it up themselves -- otherwise nothing realtime is testable and a
  // regression like a dropped sender echo goes unnoticed.
  const { WebSocketServer } = require('../src/ws');
  wss = WebSocketServer(server);
  return { baseUrl, wsUrl, app, seeded };
}

async function synchronizedIndexes() {
  const models = Object.values(mongoose.models);
  if (!models.length) {
    require('../src/models');
  }
  await mongoose.syncIndexes();
}

async function seed() {
  const { School, Admin, Student, AcademicYear } = require('../src/models');
  const school = await School.create({ name: 'Test High School' });
  const schoolId = String(school._id);

  // Every registration/import test needs a configured current year. A dedicated
  // lifecycle test removes or ends it to prove the registration guard.
  const currentYear = await AcademicYear.create({
    schoolId: school._id,
    name: '2026/2027',
    startDate: new Date('2026-09-01'),
    endDate: new Date('2027-06-30'),
    status: 'current',
    isCurrent: true
  });

  const director = await Admin.create({
    schoolId: school._id, username: 'director', fullName: 'Test Director',
    passwordHash: await bcrypt.hash('director123', 10), role: 'admin'
  });
  const teacher = await Admin.create({
    schoolId: school._id, username: 'hroom', fullName: 'Test Teacher',
    passwordHash: await bcrypt.hash('teacher123', 10), role: 'homeroom_teacher',
    homeroomGrade: 11, homeroomSection: 'A'
  });
  // The two standalone staff workspaces. Each must land on its own pages and be
  // refused the other's area.
  const academic = await Admin.create({
    schoolId: school._id, username: 'academic', fullName: 'Test Academics',
    passwordHash: await bcrypt.hash('academic123', 10), role: 'academics'
  });
  const registrar = await Admin.create({
    schoolId: school._id, username: 'registrar', fullName: 'Test Registrar',
    passwordHash: await bcrypt.hash('registrar123', 10), role: 'registrar'
  });
  const cafeteria = await Admin.create({
    schoolId: school._id, username: 'cafeteria', fullName: 'Test Cafeteria',
    passwordHash: await bcrypt.hash('cafeteria123', 10), role: 'cafeteria_manager'
  });
  const student = await Student.create({
    schoolId: school._id, studentId: 'STU1001', firstName: 'Test', lastName: 'Student',
    grade: 11, section: 'A', academicYear: currentYear.name,
    passwordHash: await bcrypt.hash('student123', 10), mustChangePassword: false
  });

  return {
    schoolId,
    directorId: String(director._id),
    teacherId: String(teacher._id),
    academicId: String(academic._id),
    registrarId: String(registrar._id),
    cafeteriaId: String(cafeteria._id),
    studentId: student.studentId,
    studentDocId: String(student._id),
    currentYearId: String(currentYear._id),
    currentYearName: currentYear.name
  };
}

// Low-level request against the test server.
async function request(method, route, { body, cookie } = {}) {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  const init = { method, headers };
  // fetch rejects a GET/HEAD carrying a body, so the key is only ever added
  // for methods where one is legal.
  if (body && method !== 'GET' && method !== 'HEAD') init.body = JSON.stringify(body);
  const res = await fetch(baseUrl + route, init);
  const setCookie = res.headers.get('set-cookie');
  let nextCookie = cookie;
  if (setCookie) nextCookie = setCookie.split(';')[0];
  let data = null;
  try { data = await res.json(); } catch  {}
  return { status: res.status, data, cookie: nextCookie };
}

async function login(role, { schoolId, _username, _password } = {}) {
  const cred = role === 'student'
    ? { schoolId, username: 'STU1001', password: 'student123' }
    : role === 'teacher'
      ? { schoolId, username: 'hroom', password: 'teacher123' }
      : role === 'academics'
        ? { schoolId, username: 'academic', password: 'academic123' }
: role === 'registrar'
        ? { schoolId, username: 'registrar', password: 'registrar123' }
        : role === 'cafeteria'
          ? { schoolId, username: 'cafeteria', password: 'cafeteria123' }
          : { schoolId, username: 'director', password: 'director123' };
  const r = await request('POST', '/api/auth/login', { body: cred });
  return r;
}

async function closeServer() {
  // Tear down open sockets and the hub's heartbeat before the HTTP server, so the
  // test process can actually exit.
  if (wss) {
    wss.clients.forEach((c) => { try { c.terminate(); } catch { /* already gone */ } });
    await new Promise((r) => wss.close(r));
    wss = null;
  }
  if (server) { await new Promise((r) => server.close(r)); server = null; }
  await mongoose.disconnect();
}

module.exports = { startServer, closeServer, request, login, app, TEST_DB, baseUrl: () => baseUrl };
