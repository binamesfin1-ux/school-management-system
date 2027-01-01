const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { startServer, closeServer, login, request } = require('./helpers');

// BnexusAI notification + student record/placement tools: audience scoping,
// confirmation gating, validation, role authorization, school isolation and
// audit trails. Direct tool calls cover the authorization matrix without a
// model; the deterministic router / HTTP chat flow covers the user path.

let seeded;
let ctxs = {};
let rows = {};

async function buildCtx(portal, payload) {
  const { buildUserContext } = require('../src/services/bnexusContext');
  return buildUserContext({ portal, ...payload });
}

function tableRows(result, title) {
  const table = (result.blocks || []).find((block) => block.type === 'table' && block.title === title);
  return table ? table.rows : [];
}

function stat(result, label) {
  const stats = (result.blocks || []).find((block) => block.type === 'stats');
  const item = stats && stats.items.find((entry) => entry.label === label);
  return item ? item.value : undefined;
}

before(async () => {
  seeded = (await startServer()).seeded;
  const {
    Student, School, Notification, StudentWarning, PlatformAnnouncement
  } = require('../src/models');

  await Student.create({
    schoolId: seeded.schoolId,
    studentId: 'STU1002',
    firstName: 'Chaltu',
    lastName: 'Bekele',
    sex: 'F',
    age: 17,
    grade: 11,
    section: 'A',
    stream: 'Natural Science',
    academicYear: seeded.currentYearName,
    passwordHash: await bcrypt.hash('student123', 10)
  });

  ctxs.student = await buildCtx('student', { school_id: seeded.schoolId, student_id: seeded.studentId });
  ctxs.student2 = await buildCtx('student', { school_id: seeded.schoolId, student_id: 'STU1002' });
  ctxs.teacher = await buildCtx('admin', { school_id: seeded.schoolId, admin_id: seeded.teacherId });
  ctxs.registrar = await buildCtx('admin', { school_id: seeded.schoolId, admin_id: seeded.registrarId });
  ctxs.academics = await buildCtx('admin', { school_id: seeded.schoolId, admin_id: seeded.academicId });
  ctxs.director = await buildCtx('admin', { school_id: seeded.schoolId, admin_id: seeded.directorId });
  ctxs.cafeteria = await buildCtx('admin', { school_id: seeded.schoolId, admin_id: seeded.cafeteriaId });

  const otherSchool = await School.create({ name: 'Notification Other School' });
  rows.otherSchoolId = otherSchool._id;
  await Student.create({
    schoolId: otherSchool._id,
    studentId: 'STU9001',
    firstName: 'Outside',
    lastName: 'Student',
    grade: 11,
    section: 'A',
    academicYear: seeded.currentYearName,
    passwordHash: await bcrypt.hash('student123', 10)
  });
  await Student.create({
    schoolId: seeded.schoolId,
    studentId: 'STU3001',
    firstName: 'Placement',
    lastName: 'One',
    grade: 10,
    section: 'A',
    academicYear: seeded.currentYearName,
    passwordHash: await bcrypt.hash('student123', 10)
  });
  await Student.create({
    schoolId: seeded.schoolId,
    studentId: 'STU3002',
    firstName: 'Placement',
    lastName: 'Two',
    grade: 10,
    section: 'A',
    academicYear: seeded.currentYearName,
    passwordHash: await bcrypt.hash('student123', 10)
  });

  // ---- Notification rows ------------------------------------------------
  const notif = (body) => Notification.create({
    schoolId: seeded.schoolId,
    type: 'announcement',
    content: 'Notification body for tests',
    ...body
  });
  rows.grade11 = await notif({
    title: 'Grade 11 broadcast', recipientType: 'student', audiences: ['grade_11']
  });
  rows.grade12 = await notif({
    title: 'Grade 12 broadcast', recipientType: 'student', audiences: ['grade_12']
  });
  rows.ownStudent = await notif({
    title: 'Personal STU1001', recipientType: 'student', recipientId: 'STU1001'
  });
  rows.otherStudent = await notif({
    title: 'Personal STU1002', recipientType: 'student', recipientId: 'STU1002'
  });
  rows.otherSchoolNotif = await Notification.create({
    schoolId: otherSchool._id,
    type: 'announcement',
    title: 'Other school broadcast',
    content: 'Must never leak between schools',
    recipientType: 'student',
    audiences: ['all_students']
  });
  rows.teacherNotif = await notif({
    title: 'Homeroom teacher broadcast', recipientType: 'admin', audiences: ['homeroom_teachers']
  });
  rows.registrarNotif = await notif({
    title: 'Registrar direct', recipientType: 'admin', recipientId: seeded.registrarId
  });
  rows.adminNotif = await notif({
    title: 'School admin broadcast', recipientType: 'admin', audiences: ['school_admin']
  });
  rows.ownAd = await notif({
    type: 'ad',
    title: 'Director own ad',
    recipientType: 'admin',
    audiences: ['all_teachers'],
    createdBy: seeded.directorId
  });

  rows.ownWarning = await StudentWarning.create({
    schoolId: seeded.schoolId,
    studentId: 'STU1001',
    level: 'Soft',
    message: 'Own warning',
    isRead: false
  });
  rows.otherWarning = await StudentWarning.create({
    schoolId: seeded.schoolId,
    studentId: 'STU1002',
    level: 'Strict',
    message: 'Other student warning',
    isRead: false
  });

  const platform = (body) => PlatformAnnouncement.create({
    title: 'Platform notice',
    body: 'Platform body',
    audience: 'all_schools',
    status: 'published',
    publishedAt: new Date(),
    ...body
  });
  rows.platformVisible = await platform({ title: 'Platform notice visible' });
  rows.platformSeeded = await platform({ title: 'Seeded school notice', schoolId: seeded.schoolId });
  rows.platformOtherSchool = await platform({ title: 'Other school platform notice', schoolId: otherSchool._id });
  rows.platformDraft = await platform({ title: 'Platform draft hidden', status: 'draft' });
  rows.platformExpired = await platform({
    title: 'Expired platform notice',
    expiresAt: new Date(Date.now() - 86400000)
  });
});

after(async () => {
  await closeServer();
});

test('notification read tool mirrors Notification Center audience and school rules', async () => {
  const { tools } = require('../src/services/bnexusTools');

  const student = await tools.list_notifications(ctxs.student);
  assert.equal(student.ok, true);
  assert.equal(student.tool, 'list_notifications');
  const studentTitles = tableRows(student, 'Recent notifications').map((row) => row[0]);
  assert.ok(studentTitles.includes('Grade 11 broadcast'));
  assert.ok(studentTitles.includes('Personal STU1001'));
  for (const hidden of [
    'Grade 12 broadcast', 'Personal STU1002', 'Other school broadcast',
    'Homeroom teacher broadcast', 'Registrar direct', 'School admin broadcast',
    'Director own ad', 'Platform notice visible'
  ]) {
    assert.ok(!studentTitles.includes(hidden), `student must not see ${hidden}`);
  }
  const warningMessages = tableRows(student, 'Unread warnings').map((row) => row[1]);
  assert.ok(warningMessages.includes('Own warning'));
  assert.ok(!warningMessages.includes('Other student warning'));
  assert.equal(stat(student, 'Unread warnings'), 1);

  // Pagination / validation is bounded and reported honestly.
  const limited = await tools.list_notifications(ctxs.student, { limit: 1 });
  assert.equal(limited.ok, true);
  assert.equal(tableRows(limited, 'Recent notifications').length, 1);
  assert.ok(stat(limited, 'Notifications') >= 2);
  const tooLarge = await tools.list_notifications(ctxs.student, { limit: 21 });
  assert.equal(tooLarge.ok, false);
  assert.equal(tooLarge.reason, 'invalid');
  const notANumber = await tools.list_notifications(ctxs.student, { offset: 'abc' });
  assert.equal(notANumber.ok, false);

  const teacher = await tools.list_notifications(ctxs.teacher);
  const teacherTitles = tableRows(teacher, 'Recent notifications').map((row) => row[0]);
  assert.ok(teacherTitles.includes('Homeroom teacher broadcast'));
  assert.ok(teacherTitles.includes('Director own ad'));
  for (const hidden of [
    'School admin broadcast', 'Registrar direct', 'Grade 11 broadcast',
    'Personal STU1001', 'Platform notice visible'
  ]) {
    assert.ok(!teacherTitles.includes(hidden), `teacher must not see ${hidden}`);
  }
  assert.equal(tableRows(teacher, 'Unread warnings').length, 0);

  const registrar = await tools.list_notifications(ctxs.registrar);
  const registrarTitles = tableRows(registrar, 'Recent notifications').map((row) => row[0]);
  assert.ok(registrarTitles.includes('Registrar direct'));
  assert.ok(registrarTitles.includes('Director own ad'));
  for (const hidden of [
    'Homeroom teacher broadcast', 'School admin broadcast',
    'Grade 11 broadcast', 'Platform notice visible'
  ]) {
    assert.ok(!registrarTitles.includes(hidden), `registrar must not see ${hidden}`);
  }

  const director = await tools.list_notifications(ctxs.director);
  const directorTitles = tableRows(director, 'Recent notifications').map((row) => row[0]);
  for (const visible of [
    'Homeroom teacher broadcast', 'School admin broadcast',
    'Platform notice visible', 'Seeded school notice'
  ]) {
    assert.ok(directorTitles.includes(visible), `director should see ${visible}`);
  }
  for (const hidden of [
    'Director own ad', 'Registrar direct', 'Grade 11 broadcast',
    'Other school platform notice', 'Expired platform notice', 'Platform draft hidden'
  ]) {
    assert.ok(!directorTitles.includes(hidden), `director must not see ${hidden}`);
  }

  // Defense in depth: a context outside the supported portals is denied even if
  // a caller reaches the tool directly.
  const unsupported = { portal: 'admin', role: 'parent', roleLabel: 'Parent', schoolId: seeded.schoolId };
  const denied = await tools.list_notifications(unsupported);
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, 'denied');
});

test('mark-read is confirmation-gated, scoped and audited', async () => {
  const { tools } = require('../src/services/bnexusTools');
  const { Notification, StudentWarning, PlatformAnnouncement, AuditLog } = require('../src/models');

  // --- Student: mark all through the real chat confirmation flow ----------
  const studentLogin = await login('student', { schoolId: seeded.schoolId });
  assert.equal(studentLogin.status, 200);
  const message = 'Mark all my notifications as read.';
  const prepared = await request('POST', '/api/bnexus', {
    cookie: studentLogin.cookie,
    body: { action: 'chat', message }
  });
  assert.equal(prepared.status, 200, JSON.stringify(prepared.data));
  assert.equal(prepared.data.tool, 'mark_notifications_read');
  assert.equal(prepared.data.level, 2);
  assert.ok(prepared.data.pendingConfirmation && prepared.data.pendingConfirmation.id);

  // Nothing is marked before confirmation.
  const untouched = await Notification.findById(rows.grade11._id).lean();
  assert.ok(!(untouched.readBy || []).includes(seeded.studentId));
  const warningUntouched = await StudentWarning.findById(rows.ownWarning._id).lean();
  assert.equal(warningUntouched.isRead, false);

  const confirmed = await request('POST', '/api/bnexus', {
    cookie: studentLogin.cookie,
    body: { action: 'chat', message, confirmId: prepared.data.pendingConfirmation.id }
  });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.data));
  assert.equal(confirmed.data.tool, 'mark_notifications_read');
  assert.match(confirmed.data.reply, /Marked/i);

  const read = await Notification.findById(rows.grade11._id).lean();
  assert.ok((read.readBy || []).includes(seeded.studentId));
  const directRead = await Notification.findById(rows.ownStudent._id).lean();
  assert.ok((directRead.readBy || []).includes(seeded.studentId));
  for (const otherId of [rows.grade12._id, rows.otherStudent._id, rows.teacherNotif._id, rows.otherSchoolNotif._id]) {
    const other = await Notification.findById(otherId).lean();
    assert.ok(!(other.readBy || []).includes(seeded.studentId), 'another user/school/audience must stay untouched');
  }
  const warningRead = await StudentWarning.findById(rows.ownWarning._id).lean();
  assert.equal(warningRead.isRead, true);
  const otherWarning = await StudentWarning.findById(rows.otherWarning._id).lean();
  assert.equal(otherWarning.isRead, false);

  const audit = await AuditLog.findOne({
    schoolId: seeded.schoolId,
    action: 'bnexusai.notification_mark_all_read.confirmed'
  }).sort({ createdAt: -1 }).lean();
  assert.ok(audit, 'confirmed mark-all must be audited');
  assert.equal(audit.actorType, 'ai');
  assert.equal(audit.actorId, seeded.studentId);
  assert.equal(audit.targetType, 'notification');
  assert.equal(audit.details.confirmed, true);

  // A consumed confirmation token cannot be replayed.
  const replay = await request('POST', '/api/bnexus', {
    cookie: studentLogin.cookie,
    body: { action: 'chat', message, confirmId: prepared.data.pendingConfirmation.id }
  });
  assert.equal(replay.status, 200);
  assert.match(replay.data.reply, /expired/i);

  // --- Student: another student's warning cannot be marked ----------------
  const foreignNotif = await tools.mark_notifications_read(ctxs.student2, { notificationId: String(rows.ownStudent._id) });
  assert.equal(foreignNotif.ok, false);
  assert.equal(foreignNotif.reason, 'not_found');
  const foreignWarning = await tools.mark_notifications_read(ctxs.student, { warningId: String(rows.otherWarning._id) });
  assert.equal(foreignWarning.ok, false);
  assert.equal(foreignWarning.reason, 'not_found');

  // --- Student 2: single warning requires confirmation ---------------------
  const warningFirst = await tools.mark_notifications_read(ctxs.student2, { warningId: String(rows.otherWarning._id) });
  assert.equal(warningFirst.ok, true);
  assert.equal(warningFirst.requiresConfirmation, true);
  const stillUnread = await StudentWarning.findById(rows.otherWarning._id).lean();
  assert.equal(stillUnread.isRead, false);
  const warningDone = await tools.mark_notifications_read(
    ctxs.student2,
    { warningId: String(rows.otherWarning._id) },
    { confirmed: true }
  );
  assert.equal(warningDone.ok, true);
  assert.equal(warningDone.affected, 1);
  const nowRead = await StudentWarning.findById(rows.otherWarning._id).lean();
  assert.equal(nowRead.isRead, true);
  const grade11For2 = await Notification.findById(rows.grade11._id).lean();
  assert.ok(!(grade11For2.readBy || []).includes('STU1002'), 'marking one warning must not touch notifications');

  // --- Staff: single notification requires confirmation -------------------
  const staffFirst = await tools.mark_notifications_read(ctxs.registrar, { notificationId: String(rows.registrarNotif._id) });
  assert.equal(staffFirst.ok, true);
  assert.equal(staffFirst.requiresConfirmation, true);
  assert.equal(staffFirst.audit.action, 'notification_mark_read');
  const staffBefore = await Notification.findById(rows.registrarNotif._id).lean();
  assert.ok(!(staffBefore.readBy || []).includes(seeded.registrarId));
  const staffDone = await tools.mark_notifications_read(
    ctxs.registrar,
    { notificationId: String(rows.registrarNotif._id) },
    { confirmed: true }
  );
  assert.equal(staffDone.ok, true);
  assert.equal(staffDone.affected, 1);
  const staffAfter = await Notification.findById(rows.registrarNotif._id).lean();
  assert.ok((staffAfter.readBy || []).includes(seeded.registrarId));

  // A staff member cannot target another user's direct notification.
  const staffForeign = await tools.mark_notifications_read(ctxs.teacher, { notificationId: String(rows.registrarNotif._id) });
  assert.equal(staffForeign.ok, false);
  assert.equal(staffForeign.reason, 'not_found');
  const staffWarning = await tools.mark_notifications_read(ctxs.registrar, { warningId: String(rows.otherWarning._id) });
  assert.equal(staffWarning.ok, false);
  assert.equal(staffWarning.reason, 'invalid');

  // --- Platform notice: admin/director only, confirmation-gated -----------
  const platformMessage = `Mark notification platform_ann_${rows.platformVisible._id} as read.`;
  const platformIntent = require('../src/services/bnexusRouter').routeIntent(platformMessage, ctxs.director);
  assert.equal(platformIntent.tool, 'mark_notifications_read');
  assert.equal(platformIntent.args.notificationId, `platform_ann_${rows.platformVisible._id}`);

  const platformId = `platform_ann_${rows.platformVisible._id}`;
  const platformFirst = await tools.mark_notifications_read(ctxs.director, { notificationId: platformId });
  assert.equal(platformFirst.ok, true);
  assert.equal(platformFirst.requiresConfirmation, true);
  const platformBefore = await PlatformAnnouncement.findById(rows.platformVisible._id).lean();
  assert.ok(!(platformBefore.readBy || []).includes(seeded.directorId));
  const platformDone = await tools.mark_notifications_read(
    ctxs.director,
    { notificationId: platformId },
    { confirmed: true }
  );
  assert.equal(platformDone.ok, true);
  const platformAfter = await PlatformAnnouncement.findById(rows.platformVisible._id).lean();
  assert.ok((platformAfter.readBy || []).includes(seeded.directorId));

  const platformDenied = await tools.mark_notifications_read(ctxs.registrar, { notificationId: platformId });
  assert.equal(platformDenied.ok, false);
  assert.equal(platformDenied.reason, 'not_found');

  // --- Director mark-all excludes their own broadcast ad ------------------
  const directorAllFirst = await tools.mark_notifications_read(ctxs.director, { all: true });
  assert.equal(directorAllFirst.requiresConfirmation, true);
  assert.equal(directorAllFirst.audit.action, 'notification_mark_all_read');
  const directorAllDone = await tools.mark_notifications_read(ctxs.director, { all: true }, { confirmed: true });
  assert.equal(directorAllDone.ok, true);
  const directorSees = await Notification.findById(rows.teacherNotif._id).lean();
  assert.ok((directorSees.readBy || []).includes(seeded.directorId));
  const directorAdmin = await Notification.findById(rows.adminNotif._id).lean();
  assert.ok((directorAdmin.readBy || []).includes(seeded.directorId));
  const ownAdAfter = await Notification.findById(rows.ownAd._id).lean();
  assert.ok(!(ownAdAfter.readBy || []).includes(seeded.directorId), 'director must not mark their own ad read');
  const registrarRow = await Notification.findById(rows.registrarNotif._id).lean();
  assert.ok(!(registrarRow.readBy || []).includes(seeded.directorId), 'director cannot mark another direct recipient');
  const seededNotice = await PlatformAnnouncement.findById(rows.platformSeeded._id).lean();
  assert.ok((seededNotice.readBy || []).includes(seeded.directorId));
  const otherSchoolNotice = await PlatformAnnouncement.findById(rows.platformOtherSchool._id).lean();
  assert.ok(!(otherSchoolNotice.readBy || []).includes(seeded.directorId));

  // Validation edge cases.
  const emptyMark = await tools.mark_notifications_read(ctxs.student, {});
  assert.equal(emptyMark.ok, false);
  assert.equal(emptyMark.reason, 'invalid');
  const both = await tools.mark_notifications_read(ctxs.student, { all: true, warningId: String(rows.ownWarning._id) });
  assert.equal(both.ok, false);
  assert.equal(both.reason, 'invalid');
  const badId = await tools.mark_notifications_read(ctxs.student, { notificationId: 'not-an-id' });
  assert.equal(badId.ok, false);
  assert.equal(badId.reason, 'invalid');
});

test('router and navigation cover notifications, record edits and placements with role gates', async () => {
  const { routeIntent } = require('../src/services/bnexusRouter');
  const { tools } = require('../src/services/bnexusTools');

  // Notifications
  const list = routeIntent('Show my notifications.', ctxs.student);
  assert.equal(list.kind, 'tool');
  assert.equal(list.tool, 'list_notifications');
  assert.equal(list.args.unreadOnly, undefined);

  const unread = routeIntent('Show my unread notifications.', ctxs.teacher);
  assert.equal(unread.tool, 'list_notifications');
  assert.equal(unread.args.unreadOnly, true);

  const limited = routeIntent('Show my latest 3 notifications.', ctxs.director);
  assert.equal(limited.tool, 'list_notifications');
  assert.equal(limited.args.limit, 3);

  const markAll = routeIntent('Mark all my notifications as read.', ctxs.registrar);
  assert.equal(markAll.tool, 'mark_notifications_read');
  assert.equal(markAll.args.all, true);

  const markOne = routeIntent(`Mark notification ${rows.grade11._id} as read.`, ctxs.student);
  assert.equal(markOne.tool, 'mark_notifications_read');
  assert.equal(markOne.args.notificationId, String(rows.grade11._id));

  const markWarning = routeIntent(`Mark warning ${rows.ownWarning._id} as read.`, ctxs.student);
  assert.equal(markWarning.tool, 'mark_notifications_read');
  assert.equal(markWarning.args.warningId, String(rows.ownWarning._id));

  const unsupported = { portal: 'admin', role: 'parent', roleLabel: 'Parent', schoolId: seeded.schoolId };
  assert.equal(routeIntent('Show my notifications.', unsupported).kind, 'denied');

  // Navigation for every staff/student workspace that owns a bell.
  const pages = [
    [ctxs.student, '/student/notifications'],
    [ctxs.teacher, '/teacher/notifications'],
    [ctxs.academics, '/academics/notifications'],
    [ctxs.registrar, '/registrar/notifications'],
    [ctxs.cafeteria, '/cafeteria/notifications'],
    [ctxs.director, '/admin/notifications']
  ];
  for (const [ctx, path] of pages) {
    const nav = await tools.navigate(ctx, { page: 'notifications' });
    assert.equal(nav.ok, true, `${ctx.role} should navigate to notifications`);
    assert.equal(nav.navigate.path, path);
  }
  const navIntent = routeIntent('Open my notifications page.', ctxs.student);
  assert.equal(navIntent.tool, 'navigate');
  assert.equal(navIntent.args.page, 'notifications');

  // Placement intent: registrar and academics only.
  const placement = routeIntent('Move STU3001 to Grade 11 Section B, Natural Science.', ctxs.registrar);
  assert.equal(placement.tool, 'update_student_placement');
  assert.equal(placement.args.studentId, 'STU3001');
  assert.equal(placement.args.grade, 11);
  assert.equal(placement.args.section, 'B');
  assert.equal(placement.args.stream, 'Natural Science');

  const placementTo = routeIntent("Change Placement One's grade to 11.", ctxs.academics);
  assert.equal(placementTo.tool, 'update_student_placement');
  assert.equal(placementTo.args.q, 'Placement One');
  assert.equal(placementTo.args.grade, 11);

  const placementDenied = routeIntent('Move STU3001 to Grade 11 Section B.', ctxs.teacher);
  assert.equal(placementDenied.kind, 'denied');
  assert.equal(placementDenied.reason, 'role-scope');

  // Record edit intent: registrar only.
  const emailEdit = routeIntent('Update the email for Abebe Kebede to abebe.new@gmail.com.', ctxs.registrar);
  assert.equal(emailEdit.tool, 'update_student_record');
  assert.equal(emailEdit.args.q, 'Abebe Kebede');
  assert.equal(emailEdit.args.email, 'abebe.new@gmail.com');

  const phoneEdit = routeIntent('Update the phone for Abebe Kebede to +251911123456.', ctxs.registrar);
  assert.equal(phoneEdit.tool, 'update_student_record');
  assert.equal(phoneEdit.args.phone, '+251911123456');

  const editDenied = routeIntent('Update the email for Abebe Kebede to abebe.new@gmail.com.', ctxs.academics);
  assert.equal(editDenied.kind, 'denied');
  assert.equal(editDenied.reason, 'role-scope');

  const studentEditDenied = routeIntent('Update the phone for Abebe Kebede to +251911123456.', ctxs.student);
  assert.equal(studentEditDenied.kind, 'denied');
});

test('student record edits enforce registrar permission, validation, confirmation and audit', async () => {
  const { tools } = require('../src/services/bnexusTools');
  const { Student, AuditLog } = require('../src/models');

  for (const [label, ctx] of [
    ['director', ctxs.director],
    ['academics', ctxs.academics],
    ['teacher', ctxs.teacher],
    ['student', ctxs.student]
  ]) {
    const denied = await tools.update_student_record(ctx, { studentId: 'STU1002', phone: '+251911000111' });
    assert.equal(denied.ok, false, `${label} must not edit student records`);
    assert.equal(denied.reason, 'denied');
  }

  const invalidCases = [
    [{ studentId: 'STU1002' }, /at least one field/i],
    [{ studentId: 'STU1002', email: 'not-an-email' }, /email/i],
    [{ studentId: 'STU1002', email: 'student@example.com' }, /gmail/i],
    [{ studentId: 'STU1002', phone: 'abc' }, /phone/i],
    [{ studentId: 'STU1002', phone: ['+251911000111'] }, /phone must be text/i],
    [{ studentId: 'STU1002', sex: 'X' }, /sex/i],
    [{ studentId: 'STU1002', age: 3 }, /age/i],
    [{ studentId: 'STU1002', age: '16.5' }, /age/i],
    [{ studentId: 'STU1002', diet: 'candy' }, /diet/i]
  ];
  for (const [args, pattern] of invalidCases) {
    const result = await tools.update_student_record(ctxs.registrar, args);
    assert.equal(result.ok, false, `expected invalid for ${JSON.stringify(args)}`);
    assert.equal(result.reason, 'invalid');
    assert.match(result.summary, pattern);
  }

  const missing = await tools.update_student_record(ctxs.registrar, { studentId: 'STU9999', phone: '+251911000111' });
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'not_found');
  const outsider = await tools.update_student_record(ctxs.registrar, { studentId: 'STU9001', phone: '+251911000111' });
  assert.equal(outsider.ok, false);
  assert.equal(outsider.reason, 'not_found');

  const edits = {
    studentId: 'STU1002',
    email: 'chaltu.updated@gmail.com',
    phone: '+251911000111',
    sex: 'F',
    age: 16,
    faydaId: 'FAYDA-1002',
    allergies: 'peanuts, dust',
    diet: 'vegetarian',
    dietNote: 'No dairy',
    address: {
      country: 'Ethiopia', city: 'Addis Ababa', subCity: 'Bole', street: 'Main St', evil: 'ignored'
    },
    emergencyContacts: [{
      name: 'Bekele Contact', relation: 'Parent', phone: '+251911222333',
      email: 'guardian@gmail.com', isPrimary: true
    }],
    medicalInfo: { allergies: 'Peanuts', medications: 'None', conditions: 'None', bloodType: 'O+' }
  };
  const prepared = await tools.update_student_record(ctxs.registrar, edits);
  assert.equal(prepared.ok, true);
  assert.equal(prepared.requiresConfirmation, true);
  assert.equal(prepared.affected, 1);
  assert.match(prepared.summary, /Update Chaltu Bekele \(STU1002\)/);
  assert.equal(prepared.audit.action, 'student_record_update');
  assert.equal(prepared.audit.targetId, 'STU1002');

  const before = await Student.findOne({ schoolId: seeded.schoolId, studentId: 'STU1002' }).lean();
  assert.equal(before.age, 17, 'nothing may be saved before confirmation');
  assert.notEqual(before.phone, '+251911000111');
  assert.notEqual(before.email, 'chaltu.updated@gmail.com');

  const done = await tools.update_student_record(ctxs.registrar, edits, { confirmed: true });
  assert.equal(done.ok, true);
  assert.equal(done.affected, 1);
  assert.match(done.summary, /Updated Chaltu Bekele/);
  assert.equal(done.audit.action, 'student_record_update');

  const after = await Student.findOne({ schoolId: seeded.schoolId, studentId: 'STU1002' }).lean();
  assert.equal(after.email, 'chaltu.updated@gmail.com');
  assert.equal(after.phone, '+251911000111');
  assert.equal(after.sex, 'F');
  assert.equal(after.age, 16);
  assert.equal(after.faydaId, 'FAYDA-1002');
  assert.deepEqual(after.allergies, ['peanuts', 'dust']);
  assert.equal(after.diet, 'vegetarian');
  assert.equal(after.dietNote, 'No dairy');
  assert.equal(after.address.city, 'Addis Ababa');
  assert.equal(after.address.subCity, 'Bole');
  assert.equal(after.emergencyContacts.length, 1);
  assert.equal(after.emergencyContacts[0].name, 'Bekele Contact');
  assert.equal(after.emergencyContacts[0].phone, '+251911222333');
  assert.equal(after.medicalInfo.bloodType, 'O+');

  // Explicit clearing keeps the same validation path.
  const cleared = await tools.update_student_record(ctxs.registrar, {
    studentId: 'STU1002', phone: '', email: '', allergies: '', address: {}, emergencyContacts: []
  }, { confirmed: true });
  assert.equal(cleared.ok, true);
  const afterClear = await Student.findOne({ schoolId: seeded.schoolId, studentId: 'STU1002' }).lean();
  assert.equal(afterClear.phone, '');
  assert.equal(afterClear.email, '');
  assert.deepEqual(afterClear.allergies, []);
  assert.deepEqual(afterClear.emergencyContacts, []);
  assert.ok(!afterClear.address || !afterClear.address.city);

  // Real chat path: prepared, then consumed with audit metadata.
  const registrarLogin = await login('registrar', { schoolId: seeded.schoolId });
  assert.equal(registrarLogin.status, 200);
  const message = 'Update the phone for Chaltu Bekele to +251911555666.';
  const chatFirst = await request('POST', '/api/bnexus', {
    cookie: registrarLogin.cookie,
    body: { action: 'chat', message }
  });
  assert.equal(chatFirst.status, 200, JSON.stringify(chatFirst.data));
  assert.equal(chatFirst.data.tool, 'update_student_record');
  assert.ok(chatFirst.data.pendingConfirmation && chatFirst.data.pendingConfirmation.id);
  const stillCleared = await Student.findOne({ schoolId: seeded.schoolId, studentId: 'STU1002' }).lean();
  assert.equal(stillCleared.phone, '');

  const chatConfirmed = await request('POST', '/api/bnexus', {
    cookie: registrarLogin.cookie,
    body: { action: 'chat', message, confirmId: chatFirst.data.pendingConfirmation.id }
  });
  assert.equal(chatConfirmed.status, 200, JSON.stringify(chatConfirmed.data));
  assert.equal(chatConfirmed.data.tool, 'update_student_record');
  const saved = await Student.findOne({ schoolId: seeded.schoolId, studentId: 'STU1002' }).lean();
  assert.equal(saved.phone, '+251911555666');

  const audit = await AuditLog.findOne({
    schoolId: seeded.schoolId,
    action: 'bnexusai.student_record_update.confirmed'
  }).sort({ createdAt: -1 }).lean();
  assert.ok(audit, 'confirmed student record update must be audited');
  assert.equal(audit.actorType, 'ai');
  assert.equal(audit.actorId, seeded.registrarId);
  assert.equal(audit.targetType, 'student');
  assert.equal(audit.targetId, 'STU1002');
  assert.ok(audit.details.actionDetails.fields.includes('phone'));

  // A non-registrar attempting the same chat edit is denied before any write.
  const directorLogin = await login('director', { schoolId: seeded.schoolId });
  const deniedChat = await request('POST', '/api/bnexus', {
    cookie: directorLogin.cookie,
    body: { action: 'chat', message: 'Update the phone for Chaltu Bekele to +251911777888.' }
  });
  assert.equal(deniedChat.status, 200);
  assert.equal(deniedChat.data.denied, true);
  const unchanged = await Student.findOne({ schoolId: seeded.schoolId, studentId: 'STU1002' }).lean();
  assert.equal(unchanged.phone, '+251911555666');
});

test('placement edits allow only registrar/academics, validate streams and audit before/after', async () => {
  const { tools } = require('../src/services/bnexusTools');
  const { Student, AuditLog } = require('../src/models');

  for (const [label, ctx] of [
    ['director', ctxs.director],
    ['teacher', ctxs.teacher],
    ['student', ctxs.student]
  ]) {
    const denied = await tools.update_student_placement(ctx, { studentId: 'STU3001', section: 'B' });
    assert.equal(denied.ok, false, `${label} must not change placement`);
    assert.equal(denied.reason, 'denied');
  }

  const invalidCases = [
    [{ studentId: 'STU3001' }, /at least one placement field/i],
    [{ studentId: 'STU3001', grade: 13 }, /grade/i],
    [{ studentId: 'STU3001', grade: 'abc' }, /grade/i],
    [{ studentId: 'STU3001', section: 'A!' }, /section/i],
    [{ studentId: 'STU3001', stream: 'Arts' }, /stream/i],
    [{ studentId: 'STU3002', grade: 11 }, /stream.*required/i],
    [{ studentId: 'STU3001', grade: 10, section: 'A' }, /already/i]
  ];
  for (const [args, pattern] of invalidCases) {
    const result = await tools.update_student_placement(ctxs.academics, args);
    assert.equal(result.ok, false, `expected invalid for ${JSON.stringify(args)}`);
    assert.equal(result.reason, 'invalid');
    assert.match(result.summary, pattern);
  }

  const outsider = await tools.update_student_placement(ctxs.academics, { studentId: 'STU9001', section: 'B' });
  assert.equal(outsider.ok, false);
  assert.equal(outsider.reason, 'not_found');

  const move = { studentId: 'STU3001', grade: 11, section: 'B', stream: 'Natural Science' };
  const prepared = await tools.update_student_placement(ctxs.academics, move);
  assert.equal(prepared.ok, true);
  assert.equal(prepared.requiresConfirmation, true);
  assert.equal(prepared.audit.action, 'student_placement_update');
  assert.match(prepared.summary, /Grade 10-A → Grade 11-B \(Natural Science\)/);
  const before = await Student.findOne({ schoolId: seeded.schoolId, studentId: 'STU3001' }).lean();
  assert.equal(before.grade, 10);
  assert.equal(before.section, 'A');
  assert.equal(before.stream, null);

  const done = await tools.update_student_placement(ctxs.academics, move, { confirmed: true });
  assert.equal(done.ok, true);
  assert.equal(done.affected, 1);
  const after = await Student.findOne({ schoolId: seeded.schoolId, studentId: 'STU3001' }).lean();
  assert.equal(after.grade, 11);
  assert.equal(after.section, 'B');
  assert.equal(after.stream, 'Natural Science');
  assert.equal(done.audit.details.before.grade, 10);
  assert.equal(done.audit.details.after.grade, 11);

  // Dropping back to grade <= 10 clears the stream while keeping the section.
  const drop = await tools.update_student_placement(ctxs.academics, {
    studentId: 'STU3001', grade: 9, stream: 'Natural Science'
  }, { confirmed: true });
  assert.equal(drop.ok, true);
  const dropped = await Student.findOne({ schoolId: seeded.schoolId, studentId: 'STU3001' }).lean();
  assert.equal(dropped.grade, 9);
  assert.equal(dropped.section, 'B');
  assert.equal(dropped.stream, null);

  // Real chat path as the academic coordinator.
  const academicsLogin = await login('academics', { schoolId: seeded.schoolId });
  assert.equal(academicsLogin.status, 200);
  const message = 'Move STU3002 to Grade 11 Section C, Natural Science.';
  const chatFirst = await request('POST', '/api/bnexus', {
    cookie: academicsLogin.cookie,
    body: { action: 'chat', message }
  });
  assert.equal(chatFirst.status, 200, JSON.stringify(chatFirst.data));
  assert.equal(chatFirst.data.tool, 'update_student_placement');
  assert.ok(chatFirst.data.pendingConfirmation && chatFirst.data.pendingConfirmation.id);
  const waiting = await Student.findOne({ schoolId: seeded.schoolId, studentId: 'STU3002' }).lean();
  assert.equal(waiting.grade, 10);

  const chatConfirmed = await request('POST', '/api/bnexus', {
    cookie: academicsLogin.cookie,
    body: { action: 'chat', message, confirmId: chatFirst.data.pendingConfirmation.id }
  });
  assert.equal(chatConfirmed.status, 200, JSON.stringify(chatConfirmed.data));
  assert.equal(chatConfirmed.data.tool, 'update_student_placement');
  const moved = await Student.findOne({ schoolId: seeded.schoolId, studentId: 'STU3002' }).lean();
  assert.equal(moved.grade, 11);
  assert.equal(moved.section, 'C');
  assert.equal(moved.stream, 'Natural Science');

  const audit = await AuditLog.findOne({
    schoolId: seeded.schoolId,
    action: 'bnexusai.student_placement_update.confirmed'
  }).sort({ createdAt: -1 }).lean();
  assert.ok(audit, 'confirmed placement update must be audited');
  assert.equal(audit.actorType, 'ai');
  assert.equal(audit.actorId, seeded.academicId);
  assert.equal(audit.targetType, 'student');
  assert.equal(audit.targetId, 'STU3002');
  assert.equal(audit.details.actionDetails.before.grade, 10);
  assert.equal(audit.details.actionDetails.after.grade, 11);
  assert.ok(Array.isArray(audit.details.actionDetails.placementChanged));

  // Director cannot move a student through chat either.
  const directorLogin = await login('director', { schoolId: seeded.schoolId });
  const deniedChat = await request('POST', '/api/bnexus', {
    cookie: directorLogin.cookie,
    body: { action: 'chat', message: 'Move STU3002 to Grade 12 Section A, Natural Science.' }
  });
  assert.equal(deniedChat.status, 200);
  assert.equal(deniedChat.data.denied, true);
  const unchanged = await Student.findOne({ schoolId: seeded.schoolId, studentId: 'STU3002' }).lean();
  assert.equal(unchanged.grade, 11);
  assert.equal(unchanged.section, 'C');
});

test('agent argument sanitizer accepts new safe shapes and rejects unsafe ones', () => {
  const { sanitizeArgs } = require('../src/services/bnexusAgent');

  const notificationArgs = sanitizeArgs({
    notificationId: 'abc123',
    warningId: 'def456',
    all: 'true',
    unreadOnly: '1',
    limit: '20',
    offset: '3',
    evil: 'x'
  });
  assert.deepEqual(notificationArgs, {
    notificationId: 'abc123',
    warningId: 'def456',
    all: true,
    unreadOnly: true,
    limit: 20,
    offset: 3
  });
  assert.equal(sanitizeArgs({ limit: 21 }).limit, undefined);
  assert.equal(sanitizeArgs({ limit: 0 }).limit, undefined);

  const record = sanitizeArgs({
    studentId: 'STU1002',
    firstName: 'Chaltu',
    lastName: 'Bekele',
    email: 'chaltu.updated@gmail.com',
    phone: '+251911000111',
    sex: 'female',
    age: '16',
    faydaId: 'FAYDA-1002',
    allergies: 'peanuts, dust',
    diet: 'vegetarian',
    dietNote: 'No dairy',
    address: { city: 'Addis Ababa', subCity: 'Bole', evil: 'x' },
    emergencyContacts: [{
      name: 'Bekele Contact', phone: '+251911222333', evil: 'x'
    }],
    medicalInfo: { bloodType: 'O+', evil: 'x' }
  });
  assert.equal(record.studentId, 'STU1002');
  assert.equal(record.sex, 'F');
  assert.equal(record.age, 16);
  assert.deepEqual(record.allergies, ['peanuts', 'dust']);
  assert.deepEqual(record.address, { city: 'Addis Ababa', subCity: 'Bole' });
  assert.deepEqual(record.emergencyContacts, [{ name: 'Bekele Contact', phone: '+251911222333' }]);
  assert.deepEqual(record.medicalInfo, { bloodType: 'O+' });

  const placement = sanitizeArgs({ grade: '11', section: 'b', stream: 'natural science' });
  assert.deepEqual(placement, { grade: 11, section: 'B', stream: 'Natural Science' });

  // Explicit clearing survives sanitization; unsafe types/values are dropped.
  assert.deepEqual(sanitizeArgs({ allergies: '', address: {}, emergencyContacts: [] }), {
    allergies: [], address: {}, emergencyContacts: []
  });
  assert.equal(sanitizeArgs({ phone: { $ne: null } }).phone, undefined);
  assert.equal(sanitizeArgs({ sex: 'X', stream: 'Arts', section: 'ab' }).section, undefined);
  assert.equal(sanitizeArgs({ sex: 'X' }).sex, undefined);
  assert.equal(sanitizeArgs({ stream: 'Arts' }).stream, undefined);
});
