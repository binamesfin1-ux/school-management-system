// Daily "upcoming events" reminder.
//
// Once a day it looks at every school's events that start tomorrow and reminds
// the people the event is actually for. Before audience targeting existed this
// job emailed every student and parent in the school, including families who
// were not part of the intended audience.
//
// `remindedAt` on the event doc makes the job idempotent: an event is reminded
// at most once per start date, and an edited event (new date) can be reminded
// again because the date changes. When registration is enabled only registered
// people are reminded; otherwise the event's audience is used.
//
// Started from index.js so it only runs in a real server process, never under
// the test suite. When SMTP is not configured the mailer prints to the console
// instead, so the job cannot crash anything either way.

const { SchoolEvent, EventRegistration, Student, Parent } = require('../models');
const { notifyMany } = require('./notify');
const eventService = require('./events');

const RUN_EVERY_MS = 6 * 60 * 60 * 1000;

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

function startOfTomorrow() {
  const d = startOfToday();
  d.setDate(d.getDate() + 1);
  return d;
}

async function registeredContacts(event) {
  const rows = await EventRegistration.find({
    schoolId: event.schoolId,
    eventId: event._id,
    status: 'registered'
  }).lean();
  if (!rows.length) return { students: [], parents: [] };

  const studentIds = rows.filter((r) => r.userType === 'student').map((r) => r.userId);
  const parents = rows.filter((r) => r.userType === 'parent');
  const students = studentIds.length
    ? await Student.find({ schoolId: event.schoolId, studentId: { $in: studentIds } })
      .select('studentId email').lean()
    : [];
  return {
    students,
    parents: parents.map((p) => ({ username: p.userId, email: p.userEmail }))
  };
}

// Remind once per event. The findOneAndUpdate guard makes the reminder atomic
// across concurrent ticks.
async function remindForEvent(event) {
  const claimed = await SchoolEvent.findOneAndUpdate(
    { _id: event._id, status: 'published', $or: [{ remindedAt: null }, { remindedAt: { $lt: startOfToday() } }] },
    { $set: { remindedAt: new Date() } },
    { returnDocument: 'before' }
  );
  if (!claimed) return;

  const when = eventService.startOfEvent(event);
  const timeText = event.allDay
    ? 'all day'
    : when
      ? `at ${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`
      : '';
  const range = event.endDate && event.endDate !== event.date ? ` until ${event.endDate}` : '';
  const detail = `${event.title} — ${event.date}${range}${timeText ? ` (${timeText})` : ''}${event.location ? ` at ${event.location}` : ''}`;
  const content = `Don't forget: ${detail}.`;
  const title = 'Reminder: event tomorrow';

  try {
    if (event.registrationEnabled) {
      const contacts = await registeredContacts(event);
      if (contacts.students.length) {
        await notifyMany({
          schoolId: event.schoolId,
          userType: 'student',
          category: 'general',
          type: 'event',
          title,
          content,
          link: '/student/calendar',
          recipients: contacts.students.map((s) => ({ userId: s.studentId, email: s.email }))
        });
      }
      if (contacts.parents.length) {
        await notifyMany({
          schoolId: event.schoolId,
          userType: 'parent',
          category: 'general',
          type: 'event',
          title,
          content,
          link: '',
          recipients: contacts.parents.map((p) => ({ userId: p.username, email: p.email }))
        });
      }
    } else {
      const contacts = await eventService.resolveAudienceContacts(event);
      if (contacts.students.length) {
        await notifyMany({
          schoolId: event.schoolId,
          userType: 'student',
          category: 'general',
          type: 'event',
          title,
          content,
          link: '/student/calendar',
          recipients: contacts.students.map((s) => ({ userId: s.studentId, email: s.email }))
        });
      }
      if (contacts.parents.length) {
        await notifyMany({
          schoolId: event.schoolId,
          userType: 'parent',
          category: 'general',
          type: 'event',
          title,
          content,
          link: '',
          recipients: contacts.parents.map((p) => ({ userId: p.username, email: p.email }))
        });
      }
    }
  } catch (err) {
    console.error('[eventReminders] notify failed:', err.message);
  }
}

async function runOnce() {
  const tomorrow = startOfTomorrow();
  const target = eventService.localDateString(tomorrow);
  try {
    const events = await SchoolEvent.find({
      status: 'published',
      date: target,
      endDate: { $gte: target }
    }).lean();
    for (const event of events) {
      await remindForEvent(event);
    }
    state.lastRunAt = new Date();
    state.lastError = '';
  } catch (err) {
    state.lastRunAt = new Date();
    state.lastError = err.message;
    console.error('[eventReminders] run failed:', err.message);
  }
}

let timer = null;

// Surfaced to the owner's System Health page: whether the background reminder
// job is actually running in this process, and when it last completed.
const state = { lastRunAt: null, lastError: '' };

function startEventReminders() {
  if (timer) return timer;
  runOnce();
  timer = setInterval(runOnce, RUN_EVERY_MS);
  return timer;
}

function status() {
  return {
    running: Boolean(timer),
    lastRunAt: state.lastRunAt,
    lastError: state.lastError,
    intervalMs: RUN_EVERY_MS
  };
}

module.exports = { startEventReminders, runOnce, status };
