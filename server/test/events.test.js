// School Events management suite.
//
// These tests exercise the real HTTP surface, the real models and the real
// notification rows. They deliberately cover the failures that a visual QA pass
// would miss: drafts leaking to students, a teacher editing somebody else's
// event, audience filters being ignored, capacity races, and school isolation.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const {
  startServer, closeServer, request, login, baseUrl
} = require('./helpers');
const {
  School, Admin, Student, Parent, SchoolEvent, EventRegistration, Notification, AuditLog
} = require('../src/models');
const events = require('../src/services/events');

let ctx;
let directorCookie;
let teacherCookie;
let academicsCookie;
let registrarCookie;
let cafeteriaCookie;
let studentCookie;
let student2Cookie;
let parentCookie;

const SCHOOL_WIDE = { roles: ['students', 'parents', 'staff'], grades: [], sections: [], streams: [], staffRoles: [] };
const schoolId = () => ctx.seeded.schoolId;

function dayOffset(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return events.localDateString(d);
}

function futureBody(overrides = {}) {
  return {
    title: 'Test event',
    summary: '',
    description: '',
    date: dayOffset(20),
    time: '09:00',
    endDate: dayOffset(20),
    endTime: '10:00',
    allDay: false,
    category: 'academic',
    locationType: 'campus',
    location: 'Main Hall',
    audience: { roles: ['students'], grades: [11], sections: ['A'] },
    ...overrides
  };
}

async function createEvent(cookie, body, publish = false) {
  return request('POST', '/api/events', {
    cookie,
    body: { ...body, publish }
  });
}

before(async () => {
  ctx = await startServer();
  const sid = schoolId();
  const pass = await bcrypt.hash('testpass123', 10);

  // Two more students: one outside the grade targeted by the first event, one
  // in a different section of the same grade.
  await Student.create({
    schoolId: sid, studentId: 'STU2002', firstName: 'Grade', lastName: 'Ten',
    grade: 10, section: 'B', passwordHash: pass, mustChangePassword: false
  });
  await Student.create({
    schoolId: sid, studentId: 'STU2003', firstName: 'Grade', lastName: 'ElevenB',
    grade: 11, section: 'B', passwordHash: pass, mustChangePassword: false
  });
  await Student.create({
    schoolId: sid, studentId: 'STU1004', firstName: 'Grade', lastName: 'ElevenA',
    grade: 11, section: 'A', passwordHash: pass, mustChangePassword: false
  });
  // A parent linked to both a grade-11/A student and a grade-10 student, so the
  // audience test can prove the link is what grants visibility.
  await Parent.create({
    schoolId: sid, username: 'parent1', fullName: 'Test Parent', email: 'parent1@example.test',
    passwordHash: pass, studentIds: ['STU1001', 'STU2002']
  });

  const d = await login('director', { schoolId: sid });
  directorCookie = d.cookie;
  const t = await login('teacher', { schoolId: sid });
  teacherCookie = t.cookie;
  const a = await login('academics', { schoolId: sid });
  academicsCookie = a.cookie;
  const r = await login('registrar', { schoolId: sid });
  registrarCookie = r.cookie;
  const c = await login('cafeteria', { schoolId: sid });
  cafeteriaCookie = c.cookie;
  const s = await login('student', { schoolId: sid });
  studentCookie = s.cookie;

  const s2 = await request('POST', '/api/auth/login', {
    body: { schoolId: sid, username: 'STU2002', password: 'testpass123' }
  });
  student2Cookie = s2.cookie;
  const p = await request('POST', '/api/auth/login', {
    body: { schoolId: sid, username: 'parent1', password: 'testpass123' }
  });
  parentCookie = p.cookie;
});

after(async () => {
  await closeServer();
});

// ---------------------------------------------------------------------------
// Metadata and creation
// ---------------------------------------------------------------------------

test('event metadata comes from the school student body, not a hardcoded list', async () => {
  const r = await request('GET', '/api/events/meta', { cookie: directorCookie });
  assert.equal(r.status, 200);
  const grade11 = r.data.classes.find((c) => c.grade === 11);
  assert.ok(grade11, 'grade 11 should be present');
  assert.ok(grade11.sections.includes('A'));
  assert.ok(grade11.sections.includes('B'));
  assert.ok(r.data.categories.some((c) => c.key === 'sport'));
  assert.ok(r.data.categories.some((c) => c.key === 'holiday'));
  assert.ok(Array.isArray(r.data.classrooms));
});

test('an authorized user can create a draft and it stays private', async () => {
  const created = await createEvent(directorCookie, {
    ...futureBody(),
    title: 'Draft Science Fair',
    category: 'academic'
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.event.status, 'draft');
  assert.equal(created.data.event.title, 'Draft Science Fair');

  const mine = await request('GET', '/api/events?status=draft&q=Science%20Fair', { cookie: directorCookie });
  assert.equal(mine.status, 200);
  assert.equal(mine.data.events.length, 1);

  // The authoring teacher cannot see a colleague's draft, even by guessing.
  const other = await request('GET', '/api/events?status=draft&q=Science%20Fair', { cookie: teacherCookie });
  assert.equal(other.status, 200);
  assert.equal(other.data.events.length, 0);

  const studentView = await request('GET', '/api/events/upcoming', { cookie: studentCookie });
  assert.equal(studentView.status, 200);
  assert.equal(studentView.data.events.some((e) => e.title === 'Draft Science Fair'), false);

  ctx.draftScienceFairId = created.data.event._id;
});

test('required fields, date order and format are validated on the server', async () => {
  const missingTitle = await createEvent(directorCookie, { ...futureBody(), title: '   ' });
  assert.equal(missingTitle.status, 400);

  const backwards = await createEvent(directorCookie, futureBody({ endDate: dayOffset(19) }));
  assert.equal(backwards.status, 400);
  assert.match(backwards.data.error, /end date/i);

  const badDate = await createEvent(directorCookie, futureBody({ date: '2030-02-31' }));
  assert.equal(badDate.status, 400);

  const badTime = await createEvent(directorCookie, futureBody({ time: '25:99' }));
  assert.equal(badTime.status, 400);

  const onlineNoLink = await createEvent(directorCookie, futureBody({ locationType: 'online', onlineUrl: '' }));
  assert.equal(onlineNoLink.status, 400);
  assert.match(onlineNoLink.data.error, /meeting link/i);

  const lateDeadline = await createEvent(directorCookie, futureBody({
    registrationEnabled: true, registrationDeadline: dayOffset(21)
  }));
  assert.equal(lateDeadline.status, 400);
  assert.match(lateDeadline.data.error, /registration/i);
});

// ---------------------------------------------------------------------------
// Publishing and audience
// ---------------------------------------------------------------------------

test('publishing is deliberate, notifies only the audience and exposes the event to them', async () => {
  const published = await request('POST', `/api/events/${ctx.draftScienceFairId}/publish`, {
    cookie: directorCookie, body: {}
  });
  assert.equal(published.status, 200);
  assert.equal(published.data.event.status, 'published');
  assert.ok(published.data.event.publishedAt);

  const studentView = await request('GET', '/api/events/upcoming', { cookie: studentCookie });
  assert.equal(studentView.status, 200);
  assert.ok(studentView.data.events.some((e) => e._id === ctx.draftScienceFairId));

  // Grade 10 and grade 11/B are outside the audience.
  const outside = await request('GET', '/api/events/upcoming', { cookie: student2Cookie });
  assert.equal(outside.status, 200);
  assert.equal(outside.data.events.some((e) => e._id === ctx.draftScienceFairId), false);

  const detail = await request('GET', `/api/events/upcoming/${ctx.draftScienceFairId}`, { cookie: studentCookie });
  assert.equal(detail.status, 200);
  assert.equal(detail.data.event.title, 'Draft Science Fair');

  const denied = await request('GET', `/api/events/upcoming/${ctx.draftScienceFairId}`, { cookie: student2Cookie });
  assert.equal(denied.status, 404);

  const notified = await Notification.countDocuments({
    schoolId: schoolId(), recipientType: 'student', recipientId: 'STU1001', title: 'New school event'
  });
  assert.ok(notified >= 1, 'the intended student should be notified');
  const notNotified = await Notification.countDocuments({
    schoolId: schoolId(), recipientType: 'student', recipientId: 'STU2002', title: 'New school event'
  });
  assert.equal(notNotified, 0, 'a student outside the audience must not be notified');

  // Republishing is idempotent and does not send a second "new event" alert.
  const before = await Notification.countDocuments({
    schoolId: schoolId(), recipientType: 'student', recipientId: 'STU1001', title: 'New school event'
  });
  const again = await request('POST', `/api/events/${ctx.draftScienceFairId}/publish`, {
    cookie: directorCookie, body: {}
  });
  assert.equal(again.status, 200);
  assert.equal(again.data.alreadyPublished, true);
  const after = await Notification.countDocuments({
    schoolId: schoolId(), recipientType: 'student', recipientId: 'STU1001', title: 'New school event'
  });
  assert.equal(after, before);
});

test('multi-day and all-day events remain visible throughout their duration', async () => {
  const created = await createEvent(directorCookie, {
    title: 'Three Day Arts Festival',
    date: dayOffset(0),
    endDate: dayOffset(2),
    allDay: true,
    time: '',
    endTime: '',
    category: 'cultural',
    locationType: 'campus',
    location: 'Arts Block',
    audience: SCHOOL_WIDE
  }, true);
  assert.equal(created.status, 201);
  assert.equal(created.data.event.allDay, true);
  assert.equal(created.data.event.endDate, dayOffset(2));

  const list = await request('GET', '/api/events?state=today&q=Three%20Day', { cookie: directorCookie });
  assert.equal(list.status, 200);
  assert.equal(list.data.events.length, 1);
  assert.equal(list.data.events[0].isToday, true);
  assert.ok(['ongoing', 'upcoming'].includes(list.data.events[0].state));

  // A student in an unrelated grade still sees a school-wide event.
  const studentView = await request('GET', '/api/events/upcoming', { cookie: student2Cookie });
  const found = studentView.data.events.find((e) => e.title === 'Three Day Arts Festival');
  assert.ok(found);
  assert.equal(found.endDate, dayOffset(2));

  // It is still returned when the requested window starts tomorrow.
  const tomorrow = await request('GET', `/api/events/upcoming?from=${dayOffset(1)}`, { cookie: student2Cookie });
  assert.ok(tomorrow.data.events.some((e) => e.title === 'Three Day Arts Festival'));
});

// ---------------------------------------------------------------------------
// Overview and filters
// ---------------------------------------------------------------------------

test('overview counts are real, mutually understandable and clickable filters work', async () => {
  const created = [];
  created.push(await SchoolEvent.create({
    schoolId: schoolId(), title: 'Comp Upcoming', date: dayOffset(15), endDate: dayOffset(15),
    allDay: true, category: 'competition', status: 'published', audience: SCHOOL_WIDE,
    createdById: ctx.seeded.directorId
  }));
  created.push(await SchoolEvent.create({
    schoolId: schoolId(), title: 'Comp Today', date: dayOffset(0), endDate: dayOffset(0),
    allDay: true, category: 'competition', status: 'published', audience: SCHOOL_WIDE,
    createdById: ctx.seeded.directorId
  }));
  created.push(await SchoolEvent.create({
    schoolId: schoolId(), title: 'Comp Past', date: dayOffset(-3), endDate: dayOffset(-3),
    allDay: true, category: 'competition', status: 'published', audience: SCHOOL_WIDE,
    createdById: ctx.seeded.directorId
  }));
  created.push(await SchoolEvent.create({
    schoolId: schoolId(), title: 'Comp Stale Draft', date: dayOffset(-1), endDate: dayOffset(-1),
    allDay: true, category: 'competition', status: 'draft', audience: SCHOOL_WIDE,
    createdById: ctx.seeded.directorId, createdAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
  }));

  const overview = await request('GET', '/api/events/overview?category=competition', { cookie: directorCookie });
  assert.equal(overview.status, 200);
  assert.deepEqual(overview.data.overview, {
    total: 4, upcoming: 1, today: 1, past: 1, drafts: 1, attention: 1
  });

  const drafts = await request('GET', '/api/events?category=competition&status=draft', { cookie: directorCookie });
  assert.equal(drafts.data.events.length, 1);
  assert.equal(drafts.data.events[0].title, 'Comp Stale Draft');
  assert.equal(drafts.data.total, overview.data.overview.drafts);

  const attention = await request('GET', '/api/events?category=competition&attention=1', { cookie: directorCookie });
  assert.equal(attention.data.events.length, 1);
  assert.equal(attention.data.total, overview.data.overview.attention);

  const today = await request('GET', '/api/events?category=competition&state=today', { cookie: directorCookie });
  assert.equal(today.data.events.length, 1);
  assert.equal(today.data.events[0].title, 'Comp Today');
  assert.equal(today.data.total, overview.data.overview.today);

  const past = await request('GET', '/api/events?category=competition&state=past', { cookie: directorCookie });
  assert.equal(past.data.events.length, 1);
  assert.equal(past.data.events[0].title, 'Comp Past');
  assert.equal(past.data.total, overview.data.overview.past);

  const upcoming = await request('GET', '/api/events?category=competition&state=upcoming', { cookie: directorCookie });
  assert.equal(upcoming.data.events.length, 1);
  assert.equal(upcoming.data.events[0].title, 'Comp Upcoming');
  assert.equal(upcoming.data.total, overview.data.overview.upcoming);

  // Search + category + status combine rather than overwriting each other.
  const combined = await request(
    'GET', '/api/events?q=Stale&category=competition&status=draft',
    { cookie: directorCookie }
  );
  assert.equal(combined.data.events.length, 1);

  const none = await request('GET', '/api/events?q=NoSuchEventXYZ&category=competition', { cookie: directorCookie });
  assert.equal(none.data.events.length, 0);
  assert.equal(none.data.total, 0);
});

test('list pagination reports the true total', async () => {
  const page = await request('GET', '/api/events?limit=2&page=1', { cookie: directorCookie });
  assert.equal(page.status, 200);
  assert.equal(page.data.events.length, 2);
  assert.ok(page.data.total > 2);
  assert.ok(page.data.pages >= 2);
});

// ---------------------------------------------------------------------------
// Permissions and ownership
// ---------------------------------------------------------------------------

test('permissions are enforced on the server for every write', async () => {
  const registrar = await request('POST', '/api/events', {
    cookie: registrarCookie, body: futureBody({ title: 'Registrar should fail' })
  });
  assert.equal(registrar.status, 403);
  assert.match(registrar.data.error, /events\.manage/);

  const cafeteria = await request('GET', '/api/events', { cookie: cafeteriaCookie });
  assert.equal(cafeteria.status, 403);

  const anonymous = await request('GET', '/api/events');
  assert.equal(anonymous.status, 401);

  const studentCreate = await request('POST', '/api/events', {
    cookie: studentCookie, body: futureBody()
  });
  assert.equal(studentCreate.status, 403);

  // A teacher cannot edit or publish a colleague's event.
  const teacherEdit = await request('PUT', `/api/events/${ctx.draftScienceFairId}`, {
    cookie: teacherCookie, body: { title: 'Hijacked' }
  });
  assert.equal(teacherEdit.status, 403);

  const teacherPublish = await request('POST', `/api/events/${ctx.draftScienceFairId}/publish`, {
    cookie: teacherCookie, body: {}
  });
  assert.equal(teacherPublish.status, 403);

  // The academic coordinator may manage every event.
  const academicEdit = await request('PUT', `/api/events/${ctx.draftScienceFairId}`, {
    cookie: academicsCookie, body: { summary: 'Reviewed by academics' }
  });
  assert.equal(academicEdit.status, 200);
});

test('teachers can manage their own events and duplicate a visible one safely', async () => {
  const own = await createEvent(teacherCookie, {
    ...futureBody({ title: 'Teacher Coffee Morning', category: 'meeting' }),
    audience: { roles: ['staff'], grades: [], sections: [], streams: [], staffRoles: [] }
  });
  assert.equal(own.status, 201);
  assert.equal(own.data.event.canManage, true);

  const edited = await request('PUT', `/api/events/${own.data.event._id}`, {
    cookie: teacherCookie, body: { title: 'Teacher Coffee Morning Updated' }
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.data.event.title, 'Teacher Coffee Morning Updated');

  const publish = await request('POST', `/api/events/${own.data.event._id}/publish`, {
    cookie: teacherCookie, body: {}
  });
  assert.equal(publish.status, 200);
  assert.equal(publish.data.event.status, 'published');

  const duplicate = await request('POST', `/api/events/${ctx.draftScienceFairId}/duplicate`, {
    cookie: teacherCookie, body: {}
  });
  assert.equal(duplicate.status, 201);
  assert.equal(duplicate.data.event.status, 'draft');
  assert.equal(duplicate.data.event.createdById, ctx.seeded.teacherId);
  assert.match(duplicate.data.event.title, /\(copy\)$/);

  const removeOwn = await request('DELETE', `/api/events/${duplicate.data.event._id}`, {
    cookie: teacherCookie
  });
  assert.equal(removeOwn.status, 200);
});

// ---------------------------------------------------------------------------
// Cancellation and deletion
// ---------------------------------------------------------------------------

test('cancellation preserves the record, hides it from upcoming and notifies the audience', async () => {
  const cancel = await request('POST', `/api/events/${ctx.draftScienceFairId}/cancel`, {
    cookie: directorCookie, body: { reason: 'Venue flooded' }
  });
  assert.equal(cancel.status, 200);
  assert.equal(cancel.data.event.status, 'cancelled');
  assert.equal(cancel.data.event.cancellationReason, 'Venue flooded');
  assert.ok(cancel.data.event.cancelledAt);

  const stored = await SchoolEvent.findById(ctx.draftScienceFairId).lean();
  assert.ok(stored, 'the event row must still exist');
  assert.equal(stored.status, 'cancelled');

  const studentView = await request('GET', '/api/events/upcoming', { cookie: studentCookie });
  assert.equal(studentView.data.events.some((e) => e._id === ctx.draftScienceFairId), false);

  // A direct link from the cancellation notification still resolves.
  const detail = await request('GET', `/api/events/upcoming/${ctx.draftScienceFairId}`, { cookie: studentCookie });
  assert.equal(detail.status, 200);
  assert.equal(detail.data.event.status, 'cancelled');

  const notified = await Notification.countDocuments({
    schoolId: schoolId(), recipientType: 'student', recipientId: 'STU1001', title: 'Event cancelled'
  });
  assert.ok(notified >= 1);

  const listed = await request('GET', '/api/events?status=cancelled&q=Science%20Fair', { cookie: directorCookie });
  assert.equal(listed.data.events.length, 1);
});

test('published and cancelled events cannot be deleted; drafts can', async () => {
  const publishedDelete = await request('DELETE', `/api/events/${ctx.draftScienceFairId}`, {
    cookie: directorCookie
  });
  assert.equal(publishedDelete.status, 409);

  const draft = await createEvent(directorCookie, futureBody({ title: 'Delete Me Draft' }));
  assert.equal(draft.status, 201);
  const removed = await request('DELETE', `/api/events/${draft.data.event._id}`, { cookie: directorCookie });
  assert.equal(removed.status, 200);
  const gone = await SchoolEvent.findById(draft.data.event._id).lean();
  assert.equal(gone, null);
});

// ---------------------------------------------------------------------------
// Activity and export
// ---------------------------------------------------------------------------

test('significant actions are written to the real audit trail', async () => {
  const activity = await request('GET', `/api/events/${ctx.draftScienceFairId}/activity`, {
    cookie: directorCookie
  });
  assert.equal(activity.status, 200);
  const actions = activity.data.activity.map((a) => a.action);
  assert.ok(actions.includes('event.created'));
  assert.ok(actions.includes('event.published'));
  assert.ok(actions.includes('event.cancelled'));
  const row = await AuditLog.findOne({
    schoolId: schoolId(), targetType: 'SchoolEvent', targetId: String(ctx.draftScienceFairId),
    action: 'event.created'
  }).lean();
  assert.ok(row);
  assert.equal(row.actorId, String(ctx.seeded.directorId));
  assert.equal(row.details.actorName, 'Test Director');

  const forbidden = await request('GET', `/api/events/${ctx.draftScienceFairId}/activity`, {
    cookie: teacherCookie
  });
  assert.equal(forbidden.status, 403);
});

test('CSV export contains the filtered records', async () => {
  const res = await fetch(`${baseUrl()}/api/events/export?category=competition`, {
    headers: { Cookie: directorCookie }
  });
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.match(text, /Comp Upcoming/);
  assert.match(text, /Comp Past/);
});

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

test('registration respects audience, capacity, duplicates and cancellation', async () => {
  const created = await createEvent(directorCookie, {
    title: 'Limited Workshop',
    date: dayOffset(5),
    endDate: dayOffset(5),
    time: '10:00',
    endTime: '12:00',
    category: 'training',
    locationType: 'classroom',
    location: 'Lab 1',
    audience: { roles: ['students', 'parents'], grades: [11], sections: ['A'], streams: [], staffRoles: [] },
    registrationEnabled: true,
    registrationDeadline: dayOffset(3),
    capacity: 1
  }, true);
  assert.equal(created.status, 201);
  const id = created.data.event._id;
  assert.equal(created.data.event.registrationOpen, true);

  const first = await request('POST', `/api/events/${id}/register`, { cookie: studentCookie, body: {} });
  assert.equal(first.status, 200);
  assert.equal(first.data.registration.status, 'registered');

  const duplicate = await request('POST', `/api/events/${id}/register`, { cookie: studentCookie, body: {} });
  assert.equal(duplicate.status, 409);
  assert.match(duplicate.data.error, /already registered/i);

  const wrongSection = await request('POST', `/api/events/${id}/register`, {
    cookie: await (async () => {
      const r = await request('POST', '/api/auth/login', {
        body: { schoolId: schoolId(), username: 'STU2003', password: 'testpass123' }
      });
      return r.cookie;
    })(), body: {}
  });
  assert.equal(wrongSection.status, 403);

  const full = await request('POST', `/api/events/${id}/register`, {
    cookie: await (async () => {
      const r = await request('POST', '/api/auth/login', {
        body: { schoolId: schoolId(), username: 'STU1004', password: 'testpass123' }
      });
      return r.cookie;
    })(), body: {}
  });
  assert.equal(full.status, 409);
  assert.match(full.data.error, /full/i);

  const cancelled = await request('DELETE', `/api/events/${id}/register`, { cookie: studentCookie });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.registration.status, 'cancelled');

  const student4Cookie = (await request('POST', '/api/auth/login', {
    body: { schoolId: schoolId(), username: 'STU1004', password: 'testpass123' }
  })).cookie;
  const reclaimed = await request('POST', `/api/events/${id}/register`, {
    cookie: student4Cookie, body: {}
  });
  assert.equal(reclaimed.status, 200);

  const parentFull = await request('POST', `/api/events/${id}/register`, { cookie: parentCookie, body: {} });
  assert.equal(parentFull.status, 409);

  await request('DELETE', `/api/events/${id}/register`, { cookie: student4Cookie });
  const parentOk = await request('POST', `/api/events/${id}/register`, { cookie: parentCookie, body: {} });
  assert.equal(parentOk.status, 200);
  assert.equal(parentOk.data.registration.status, 'registered');

  // Participant list is for the organizer / leadership only.
  const participants = await request('GET', `/api/events/${id}/registrations`, { cookie: directorCookie });
  assert.equal(participants.status, 200);
  assert.equal(participants.data.registered, 1);
  assert.equal(participants.data.participants[0].userType, 'parent');

  const teacherList = await request('GET', `/api/events/${id}/registrations`, { cookie: teacherCookie });
  assert.equal(teacherList.status, 403);
  const registrarList = await request('GET', `/api/events/${id}/registrations`, { cookie: registrarCookie });
  assert.equal(registrarList.status, 403);

  const stored = await SchoolEvent.findById(id).lean();
  assert.equal(stored.registrationCount, 1);
  const rows = await EventRegistration.find({ schoolId: schoolId(), eventId: id, status: 'registered' }).lean();
  assert.equal(rows.length, 1);

  // Once the event has ended, the registration is participation history and
  // cannot be erased by cancelling it.
  await SchoolEvent.updateOne(
    { _id: id },
    { $set: { date: dayOffset(-2), endDate: dayOffset(-2) } }
  );
  const lateCancel = await request('DELETE', `/api/events/${id}/register`, { cookie: parentCookie });
  assert.equal(lateCancel.status, 409);
  assert.match(lateCancel.data.error, /already ended/i);
  const stillRegistered = await EventRegistration.findOne({
    schoolId: schoolId(), eventId: id, status: 'registered'
  }).lean();
  assert.ok(stillRegistered, 'the participant record survives the refused cancellation');
});

test('registration is refused when nobody in the audience can register', async () => {
  const staffOnly = await createEvent(directorCookie, {
    ...futureBody({
      title: 'Staff-only RSVP',
      category: 'meeting',
      audience: { roles: ['staff'] },
      registrationEnabled: true,
      capacity: 10
    })
  });
  assert.equal(staffOnly.status, 400);
  assert.match(staffOnly.data.error, /students or parents/i);
});

test('a closed or non-registration event cannot be joined', async () => {
  const closed = await createEvent(directorCookie, {
    ...futureBody({
      title: 'Closed Registration',
      date: dayOffset(6),
      endDate: dayOffset(6),
      registrationEnabled: true,
      registrationDeadline: dayOffset(-1),
      capacity: 0,
      audience: SCHOOL_WIDE
    })
  }, true);
  assert.equal(closed.status, 201);
  const attempt = await request('POST', `/api/events/${closed.data.event._id}/register`, {
    cookie: studentCookie, body: {}
  });
  assert.equal(attempt.status, 409);
  assert.match(attempt.data.error, /registration has closed/i);

  const noRegistration = await createEvent(directorCookie, {
    ...futureBody({ title: 'No Registration Needed', date: dayOffset(7), endDate: dayOffset(7), audience: SCHOOL_WIDE })
  }, true);
  const nope = await request('POST', `/api/events/${noRegistration.data.event._id}/register`, {
    cookie: studentCookie, body: {}
  });
  assert.equal(nope.status, 409);
});

// ---------------------------------------------------------------------------
// Isolation, migration and reminders
// ---------------------------------------------------------------------------

test('events from another school are invisible through every route', async () => {
  const otherSchool = await School.create({ name: 'Other School' });
  await Admin.create({
    schoolId: otherSchool._id, username: 'otherdirector', fullName: 'Other Director',
    passwordHash: await bcrypt.hash('otherpass123', 10), role: 'admin'
  });
  const otherLogin = await request('POST', '/api/auth/login', {
    body: { schoolId: String(otherSchool._id), username: 'otherdirector', password: 'otherpass123' }
  });
  assert.equal(otherLogin.status, 200);
  const cookie = otherLogin.cookie;

  const read = await request('GET', `/api/events/${ctx.draftScienceFairId}`, { cookie });
  assert.equal(read.status, 404);
  const update = await request('PUT', `/api/events/${ctx.draftScienceFairId}`, {
    cookie, body: { title: 'Cross-school write' }
  });
  assert.equal(update.status, 404);
  const publish = await request('POST', `/api/events/${ctx.draftScienceFairId}/publish`, { cookie, body: {} });
  assert.equal(publish.status, 404);

  const theirList = await request('GET', '/api/events', { cookie });
  assert.equal(theirList.status, 200);
  assert.equal(theirList.data.events.some((e) => e._id === ctx.draftScienceFairId), false);
});

test('migration 008 makes legacy events published, single-day and school-wide', async () => {
  const inserted = await SchoolEvent.collection.insertOne({
    schoolId: new mongoose.Types.ObjectId(schoolId()),
    title: 'Legacy Sports Day',
    description: 'Written before the event model grew audiences',
    date: dayOffset(30),
    time: '',
    location: 'Sports Field',
    category: 'sport',
    createdByType: 'admin',
    createdById: ctx.seeded.directorId,
    createdAt: new Date()
  });
  const migration = require('../src/migrations/008-school-event-management');
  await migration.up({ mongoose, logger: { log() {} } });
  const doc = await SchoolEvent.findById(inserted.insertedId).lean();
  assert.equal(doc.status, 'published');
  assert.equal(doc.endDate, doc.date);
  assert.equal(doc.allDay, true);
  assert.equal(doc.registrationCount, 0);
  assert.deepEqual(doc.audience.roles.sort(), ['parents', 'staff', 'students']);

  // The legacy marker means students can still see the historical calendar.
  const view = await request('GET', '/api/events/upcoming', { cookie: studentCookie });
  assert.ok(view.data.events.some((e) => e.title === 'Legacy Sports Day'));
});

test('the reminder job notifies the audience once, and never a draft', async () => {
  await createEvent(directorCookie, {
    ...futureBody({
      title: 'Tomorrow Assembly',
      date: dayOffset(1),
      endDate: dayOffset(1),
      time: '',
      endTime: '',
      allDay: true,
      audience: { roles: ['students'], grades: [11], sections: ['A'] }
    })
  }, true);
  await createEvent(directorCookie, {
    ...futureBody({
      title: 'Tomorrow Draft Only',
      date: dayOffset(1),
      endDate: dayOffset(1),
      allDay: true,
      time: '',
      endTime: '',
      audience: { roles: ['students'], grades: [11], sections: ['A'] }
    })
  }, false);

  const { runOnce } = require('../src/services/eventReminders');
  await runOnce();
  const first = await Notification.countDocuments({
    schoolId: schoolId(), recipientType: 'student', recipientId: 'STU1001', title: 'Reminder: event tomorrow'
  });
  assert.ok(first >= 1);

  await runOnce();
  const second = await Notification.countDocuments({
    schoolId: schoolId(), recipientType: 'student', recipientId: 'STU1001', title: 'Reminder: event tomorrow'
  });
  assert.equal(second, first, 'a second tick must not duplicate the reminder');

  const draftReminder = await Notification.countDocuments({
    schoolId: schoolId(), content: /Tomorrow Draft Only/
  });
  assert.equal(draftReminder, 0);
});
