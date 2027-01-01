const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { startServer, closeServer, login, request, baseUrl } = require('./helpers');

// BnexusAI operating-agent extensions: capability registry, role-scoped
// diagnostics, real confirmed export + one-time download, report previews,
// language handling and conversational focus.

let seeded;
let studentCtx;
let teacherCtx;
let registrarCtx;
let academicsCtx;
let directorCtx;
let director2Cookie;

async function buildCtx(adminId) {
  const { buildUserContext } = require('../src/services/bnexusContext');
  return buildUserContext({ portal: 'admin', school_id: seeded.schoolId, admin_id: adminId });
}

before(async () => {
  seeded = (await startServer()).seeded;
  const { Admin } = require('../src/models');

  studentCtx = await require('../src/services/bnexusContext').buildUserContext({
    portal: 'student',
    school_id: seeded.schoolId,
    student_id: seeded.studentId
  });
  teacherCtx = await buildCtx(seeded.teacherId);
  registrarCtx = await buildCtx(seeded.registrarId);
  academicsCtx = await buildCtx(seeded.academicId);
  directorCtx = await buildCtx(seeded.directorId);

  await Admin.create({
    schoolId: seeded.schoolId,
    username: 'director2',
    fullName: 'Second Director',
    passwordHash: await bcrypt.hash('director123', 10),
    role: 'admin'
  });
  director2Cookie = (await request('POST', '/api/auth/login', {
    body: { schoolId: seeded.schoolId, username: 'director2', password: 'director123' }
  })).cookie;
});

after(async () => {
  await closeServer();
});

test('every advertised capability has a real implementation and an agent hint', () => {
  const { CAPABILITIES } = require('../src/services/bnexusCapabilities');
  const { tools } = require('../src/services/bnexusTools');
  const { TOOL_HINTS } = require('../src/services/bnexusAgent');

  assert.ok(CAPABILITIES.length > 20);
  for (const capability of CAPABILITIES) {
    assert.equal(typeof tools[capability.tool], 'function', `missing tool implementation: ${capability.tool}`);
    assert.ok(TOOL_HINTS[capability.tool], `missing agent hint: ${capability.tool}`);
  }
});

test('capability catalogue is role-scoped metadata only', () => {
  const { capabilityCatalog } = require('../src/services/bnexusCapabilities');
  const student = capabilityCatalog('student').map((item) => item.tool);
  assert.ok(student.includes('self_marks'));
  assert.ok(!student.includes('export_preview'));
  assert.ok(!student.includes('school_health_check'));

  const registrar = capabilityCatalog('registrar').map((item) => item.tool);
  assert.ok(registrar.includes('school_health_check'));
  assert.ok(!registrar.includes('export_preview'));

  const director = capabilityCatalog('director');
  const exportCap = director.find((item) => item.tool === 'export_preview');
  assert.ok(exportCap);
  assert.equal(exportCap.confirmation, true);
  assert.equal(exportCap.level, 2);
  assert.ok(director.some((item) => item.tool === 'school_health_check'));
});

test('deterministic router reaches diagnostics, report preview and marks export', () => {
  const { routeIntent } = require('../src/services/bnexusRouter');
  assert.equal(routeIntent('Run a school health check and tell me what needs attention.', directorCtx).tool, 'school_health_check');
  assert.equal(routeIntent('Generate a report preview from live school data.', registrarCtx).tool, 'report_preview');
  assert.equal(routeIntent('Generate a report preview.', studentCtx).tool, 'report_preview');
  assert.equal(routeIntent('Give me a complete school report.', directorCtx).tool, 'school_report');
  const exportIntent = routeIntent('Prepare an export of Grade 11 marks as CSV.', directorCtx);
  assert.equal(exportIntent.tool, 'export_preview');
  assert.equal(exportIntent.args.dataset, 'marks');
  assert.equal(exportIntent.args.grade, 11);
});

test('agent argument sanitizer accepts only known export datasets', () => {
  const { sanitizeArgs } = require('../src/services/bnexusAgent');
  assert.equal(sanitizeArgs({ dataset: 'marks' }).dataset, 'marks');
  assert.equal(sanitizeArgs({ dataset: 'students' }).dataset, 'students');
  assert.equal(sanitizeArgs({ dataset: 'secrets' }).dataset, undefined);
});

test('school health check is scoped by role and denied where it should be', async () => {
  const { tools } = require('../src/services/bnexusTools');

  const director = await tools.school_health_check(directorCtx);
  assert.equal(director.ok, true);
  assert.equal(director.tool, 'school_health_check');
  const directorModules = director.scope.modules;
  for (const module of ['academic_config', 'exams', 'report_cards', 'promotion', 'registration', 'attendance', 'data_quality']) {
    assert.ok(directorModules.includes(module), `director missing module ${module}`);
  }

  const registrar = await tools.school_health_check(registrarCtx);
  assert.equal(registrar.ok, true);
  assert.ok(registrar.scope.modules.includes('registration'));
  assert.ok(!registrar.scope.modules.includes('academic_config'));
  assert.ok(!registrar.scope.modules.includes('exams'));
  assert.ok(!registrar.scope.modules.includes('report_cards'));
  assert.ok(!registrar.scope.modules.includes('promotion'));

  const academics = await tools.school_health_check(academicsCtx);
  assert.equal(academics.ok, true);
  assert.ok(academics.scope.modules.includes('academic_config'));
  assert.ok(academics.scope.modules.includes('exams'));
  assert.ok(!academics.scope.modules.includes('registration'));

  const teacher = await tools.school_health_check(teacherCtx);
  assert.equal(teacher.ok, false);
  assert.equal(teacher.reason, 'denied');

  const student = await tools.school_health_check(studentCtx);
  assert.equal(student.ok, false);
  assert.equal(student.reason, 'denied');
});

test('health check API action returns structured diagnostics and denies students', async () => {
  const director = await login('director', { schoolId: seeded.schoolId });
  const ok = await request('POST', '/api/bnexus', { cookie: director.cookie, body: { action: 'health_check' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.tool, 'school_health_check');
  assert.ok(Array.isArray(ok.data.findings));
  assert.ok(Array.isArray(ok.data.checks));
  assert.ok(ok.data.blocks.some((block) => block.type === 'table'));

  const student = await login('student', { schoolId: seeded.schoolId });
  const denied = await request('POST', '/api/bnexus', { cookie: student.cookie, body: { action: 'health_check' } });
  assert.equal(denied.status, 403);
});

test('capability API action exposes the role catalogue', async () => {
  const director = await login('director', { schoolId: seeded.schoolId });
  const res = await request('POST', '/api/bnexus', { cookie: director.cookie, body: { action: 'capabilities' } });
  assert.equal(res.status, 200);
  const tools = res.data.capabilities.map((item) => item.tool);
  assert.ok(tools.includes('export_preview'));
  assert.ok(tools.includes('school_health_check'));
  assert.ok(tools.includes('report_preview'));

  const student = await login('student', { schoolId: seeded.schoolId });
  const studentRes = await request('POST', '/api/bnexus', { cookie: student.cookie, body: { action: 'capabilities' } });
  const studentTools = studentRes.data.capabilities.map((item) => item.tool);
  assert.ok(!studentTools.includes('export_preview'));
});

test('report preview is built from live authorized sections', async () => {
  const { tools } = require('../src/services/bnexusTools');

  const student = await tools.report_preview(studentCtx);
  assert.equal(student.ok, true);
  const studentBlock = student.blocks.find((block) => block.type === 'report');
  assert.ok(studentBlock);
  assert.ok(studentBlock.sections.length >= 1);
  assert.ok(studentBlock.sections.every((section) => section.title && Array.isArray(section.blocks)));

  const director = await tools.report_preview(directorCtx);
  assert.equal(director.ok, true);
  const directorBlock = director.blocks.find((block) => block.type === 'report');
  assert.ok(directorBlock);
  assert.ok(directorBlock.sections.some((section) => section.tool === 'school_overview'));
});

test('language detection prefers saved memory, then script, then words', () => {
  const { replyLanguage, languageDirective } = require('../src/services/bnexusLanguage');

  assert.equal(replyLanguage('Hola, necesito ayuda con mis notas', null).language, 'Spanish');
  assert.equal(replyLanguage('أريد تقريرًا عن المدرسة', null).language, 'Arabic');
  assert.equal(replyLanguage('hello there', { language: 'Amharic' }).source, 'memory');
  assert.equal(replyLanguage('hello there', null).language, 'English');
  assert.equal(languageDirective('English'), '');
  assert.match(languageDirective('Amharic'), /Reply in Amharic/);
  assert.match(languageDirective('Amharic'), /report card/);
});

test('conversation focus reuses only read-only tools the current role still holds', () => {
  const { applyConversationFocus, isFollowUp } = require('../src/services/bnexusFocus');
  const history = [{ role: 'assistant', meta: { tool: 'at_risk' } }];

  assert.equal(isFollowUp('Which of them also have attendance problems?'), true);
  const reused = applyConversationFocus({ kind: 'general' }, 'Which of them also have attendance problems?', history, teacherCtx);
  assert.equal(reused.kind, 'tool');
  assert.equal(reused.tool, 'at_risk');
  assert.equal(reused.focus, true);

  // A consequential tool is never replayed from history.
  const exportHistory = [{ role: 'assistant', meta: { tool: 'export_preview' } }];
  assert.equal(applyConversationFocus({ kind: 'general' }, 'show the details', exportHistory, directorCtx).kind, 'general');

  // A role that no longer holds the tool cannot inherit it.
  const reportHistory = [{ role: 'assistant', meta: { tool: 'school_report' } }];
  assert.equal(applyConversationFocus({ kind: 'general' }, 'show the details', reportHistory, registrarCtx).kind, 'general');

  // A new explicit action is not a follow-up.
  assert.equal(applyConversationFocus({ kind: 'general' }, 'export these students', history, teacherCtx).kind, 'general');
});

test('confirmed export generates a real CSV and a one-time user-bound download', async () => {
  const director = await login('director', { schoolId: seeded.schoolId });

  const first = await request('POST', '/api/bnexus', {
    cookie: director.cookie,
    body: { action: 'chat', message: 'Prepare an export of all students.' }
  });
  assert.equal(first.status, 200);
  assert.equal(first.data.tool, 'export_preview');
  assert.ok(first.data.pendingConfirmation && first.data.pendingConfirmation.id);
  assert.equal(first.data.pendingConfirmation.reversible, false);
  assert.ok(!first.data.blocks.some((block) => block.type === 'action'), 'no download before confirmation');

  const confirmed = await request('POST', '/api/bnexus', {
    cookie: director.cookie,
    body: {
      action: 'chat',
      message: 'Prepare an export of all students.',
      confirmId: first.data.pendingConfirmation.id
    }
  });
  assert.equal(confirmed.status, 200);
  const action = confirmed.data.blocks.find((block) => block.type === 'action');
  assert.ok(action, 'confirmed export must expose a download action');
  const downloadAction = action.actions.find((item) => item.kind === 'download');
  assert.ok(downloadAction);
  assert.equal(downloadAction.href, `/api/bnexus/export/${confirmed.data.export.token}`);

  const url = baseUrl() + downloadAction.href;
  const download = await fetch(url, { headers: { Cookie: director.cookie } });
  assert.equal(download.status, 200);
  assert.match(download.headers.get('content-type') || '', /text\/csv/);
  const csv = await download.text();
  assert.match(csv, /STU1001/);
  assert.match(csv, /STU1001,Test,Student/);

  // One-time: the same token cannot be replayed.
  const replay = await fetch(url, { headers: { Cookie: director.cookie } });
  assert.equal(replay.status, 404);
});

test('export download rejects another director, a student, and an anonymous caller', async () => {
  const director = await login('director', { schoolId: seeded.schoolId });
  const first = await request('POST', '/api/bnexus', {
    cookie: director.cookie,
    body: { action: 'chat', message: 'Prepare an export of all students.' }
  });
  const confirmed = await request('POST', '/api/bnexus', {
    cookie: director.cookie,
    body: {
      action: 'chat',
      message: 'Prepare an export of all students.',
      confirmId: first.data.pendingConfirmation.id
    }
  });
  const href = confirmed.data.export && `/api/bnexus/export/${confirmed.data.export.token}`;
  assert.ok(href);

  const otherDirector = await fetch(baseUrl() + href, { headers: { Cookie: director2Cookie } });
  assert.equal(otherDirector.status, 404);

  // A fresh token for the anonymous/student checks, because the first one is
  // still unused only for the owner.
  const student = await login('student', { schoolId: seeded.schoolId });
  const asStudent = await fetch(baseUrl() + href, { headers: { Cookie: student.cookie } });
  assert.equal(asStudent.status, 403);

  const anonymous = await fetch(baseUrl() + href);
  assert.equal(anonymous.status, 401);
});
