// School Events API.
//
// Mounted twice in server/src/index.js:
//   /api/events              -- the path the current client uses
//   /api/features/events     -- the original path, kept so bookmarks, tests and
//                               older bundles keep working.
// The old handlers in routes/features.js were removed rather than left as a
// second, subtly different implementation.
//
// Authorisation is layered:
//   * staff must hold events.view to read and events.manage to write;
//   * teachers may only edit/delete their own events (director/academics may
//     edit any), which is enforced here, not by hiding a button;
//   * students and parents only ever see published, audience-matched events.

const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const mongoose = require('mongoose');

const {
  SchoolEvent, EventRegistration, Student, Parent, Admin, Classroom, AuditLog
} = require('../models');
const {
  requireAdmin, requireStudentOrParent, requirePermission
} = require('../middleware/auth');
const { PERMISSIONS } = require('../auth/permissions');
const { logAudit } = require('../services/audit');
const { notifyUser } = require('../services/notify');
const ev = require('../services/events');

const router = express.Router();

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function statusOf(err) {
  return err && err.status ? err.status : 500;
}

function fail(res, status, message, extra = {}) {
  return res.status(status).json({ error: message, ...extra });
}

function actorOf(req) {
  return {
    actorType: (req.session && req.session.liveRole) || (req.session && req.session.role) || 'system',
    actorId: String((req.session && req.session.admin_id) || '')
  };
}

function audit(req, action, event, details = {}) {
  const actor = actorOf(req);
  return logAudit({
    schoolId: req.session.school_id,
    actorType: actor.actorType,
    actorId: actor.actorId,
    action,
    targetType: 'SchoolEvent',
    targetId: String(event._id),
    details: {
      title: event.title,
      actorName: (req.admin && (req.admin.fullName || req.admin.username)) || '',
      ...details
    }
  });
}

async function loadEvent(req, id) {
  if (!mongoose.Types.ObjectId.isValid(String(id || ''))) return null;
  return SchoolEvent.findOne({ _id: id, schoolId: req.session.school_id });
}

async function applyRoom(payload, schoolId) {
  if (!payload.roomId) return { ok: true };
  if (!mongoose.Types.ObjectId.isValid(String(payload.roomId))) {
    return { ok: false, error: 'Choose a classroom from this school.' };
  }
  const room = await Classroom.findOne({ _id: payload.roomId, schoolId }).lean();
  if (!room) return { ok: false, error: 'Choose a classroom from this school.' };
  payload.locationType = 'classroom';
  payload.location = room.building ? `${room.name} · ${room.building}` : room.name;
  return { ok: true, room };
}

function registrationContactFilter(req, event, viewer) {
  return { schoolId: req.session.school_id, eventId: event._id, userType: viewer.type, userId: viewer.userId };
}

// Resolve who is looking at the student/parent side of the API.
async function resolveViewer(req) {
  const session = req.session || {};
  const schoolId = session.school_id;
  if (session.portal === 'student') {
    const student = await Student.findOne({ schoolId, studentId: session.student_id })
      .select('studentId firstName lastName fullName email grade section stream')
      .lean();
    if (!student) return null;
    return {
      type: 'student',
      userId: String(student.studentId),
      name: student.fullName || `${student.firstName || ''} ${student.lastName || ''}`.trim(),
      email: student.email || '',
      student,
      children: [student]
    };
  }
  if (session.portal === 'parent') {
    const parent = req.parent || await Parent.findOne({ schoolId, username: session.username }).lean();
    if (!parent) return null;
    const children = await Student.find({ schoolId, studentId: { $in: parent.studentIds || [] } })
      .select('studentId firstName lastName fullName email grade section stream')
      .lean();
    return {
      type: 'parent',
      userId: String(parent.username),
      name: parent.fullName || parent.username,
      email: parent.email || '',
      parent,
      children
    };
  }
  return null;
}

function viewerMatchesEvent(viewer, event) {
  if (!viewer) return false;
  if (viewer.type === 'student') return ev.studentMatchesAudience(event, viewer.student);
  return ev.parentMatchesAudience(event, viewer.children);
}

async function registrationsFor(viewer, eventIds) {
  if (!viewer || !eventIds.length) return new Map();
  const rows = await EventRegistration.find({
    schoolId: viewer.schoolId,
    eventId: { $in: eventIds },
    userType: viewer.type,
    userId: viewer.userId
  }).lean();
  const map = new Map();
  for (const row of rows) map.set(String(row.eventId), row);
  return map;
}

// ---------------------------------------------------------------------------
// Cover images
// ---------------------------------------------------------------------------

const COVER_DIR = path.join(__dirname, '..', '..', 'uploads', 'events');
try { fs.mkdirSync(COVER_DIR, { recursive: true }); } catch { /* created lazily by multer too */ }

const coverUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, COVER_DIR),
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase();
      cb(null, `event-${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`);
    }
  }),
  limits: { fileSize: 3 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ok = ['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)
      && ['.jpg', '.jpeg', '.png', '.webp'].includes(path.extname(file.originalname || '').toLowerCase());
    cb(ok ? null : new Error('Cover images must be a JPG, PNG or WebP file.'), ok);
  }
}).single('cover');

// ---------------------------------------------------------------------------
// Staff metadata, overview, list
// ---------------------------------------------------------------------------

router.get('/meta', requireAdmin, requirePermission(PERMISSIONS.EVENTS_VIEW), async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const [students, staff, rooms] = await Promise.all([
      Student.find({ schoolId }).select('grade section stream').lean(),
      Admin.find({ schoolId, isActive: { $ne: false } })
        .select('fullName role username').sort({ fullName: 1 }).lean(),
      Classroom.find({ schoolId, isActive: { $ne: false } })
        .select('name code kind building capacity').sort({ name: 1 }).lean()
    ]);

    const grades = [...new Set(students.map((s) => s.grade).filter((g) => g != null))]
      .sort((a, b) => a - b);
    const classes = grades.map((grade) => {
      const rows = students.filter((s) => s.grade === grade);
      return {
        grade,
        sections: [...new Set(rows.map((s) => s.section).filter(Boolean))].sort(),
        streams: [...new Set(rows.map((s) => s.stream).filter(Boolean))].sort(),
        students: rows.length
      };
    });

    res.json({
      categories: ev.CATEGORIES,
      locationTypes: ev.LOCATION_TYPES,
      audienceRoles: ev.AUDIENCE_ROLES,
      staffRoles: Object.entries(ev.STAFF_ROLE_LABELS).map(([key, label]) => ({ key, label })),
      grades,
      classes,
      sections: [...new Set(students.map((s) => s.section).filter(Boolean))].sort(),
      streams: [...new Set(students.map((s) => s.stream).filter(Boolean))].sort(),
      organizers: staff.map((s) => ({
        id: String(s._id), name: s.fullName || s.username, role: s.role
      })),
      classrooms: rooms.map((r) => ({
        id: String(r._id),
        name: r.name,
        code: r.code || '',
        kind: r.kind || 'classroom',
        building: r.building || '',
        capacity: r.capacity || 0
      }))
    });
  } catch (err) {
    console.error('[events] meta:', err);
    res.status(500).json({ error: 'Could not load event options.' });
  }
});

router.get('/overview', requireAdmin, requirePermission(PERMISSIONS.EVENTS_VIEW), async (req, res) => {
  try {
    // Overview counts describe the whole selected scope, not the current page.
    // The status/state filters are deliberately ignored so the cards do not
    // change meaning when someone clicks one of them.
    const filter = ev.buildBaseFilter(req, { ignoreStatus: true });
    const docs = await SchoolEvent.find(filter)
      .select('status date endDate time endTime allDay audience createdAt').lean();
    res.json({ overview: ev.overviewFrom(docs) });
  } catch (err) {
    console.error('[events] overview:', err);
    res.status(500).json({ error: 'Could not load event statistics.' });
  }
});

async function listEvents(req) {
  const filter = ev.buildBaseFilter(req);
  const now = new Date();
  const docs = await SchoolEvent.find(filter).lean();
  const filtered = docs.filter((doc) => ev.stateMatches(doc, req.query.state, now));
  return ev.sortEvents(filtered);
}

router.get('/export', requireAdmin, requirePermission(PERMISSIONS.EVENTS_VIEW), async (req, res) => {
  try {
    const docs = await listEvents(req);
    const serialized = docs.map((doc) => ev.serializeEvent(doc, { canManage: ev.canManageEvent(doc, req.session) }));
    const csv = ev.eventsToCsv(serialized);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="school-events-${ev.localDateString()}.csv"`);
    res.send(`\uFEFF${csv}`);
  } catch (err) {
    console.error('[events] export:', err);
    res.status(500).json({ error: 'Could not export events.' });
  }
});

async function handleList(req, res) {
  try {
    const docs = await listEvents(req);
    const page = ev.paginate(docs, req.query.page, req.query.limit);
    res.json({
      events: page.items.map((doc) => ev.serializeEvent(doc, {
        canManage: ev.canManageEvent(doc, req.session)
      })),
      page: page.page,
      limit: page.limit,
      total: page.total,
      pages: page.pages,
      categories: ev.CATEGORIES,
      serverNow: new Date().toISOString()
    });
  } catch (err) {
    console.error('[events] list:', err);
    res.status(500).json({ error: 'Could not load events.' });
  }
}

router.get('/', requireAdmin, requirePermission(PERMISSIONS.EVENTS_VIEW), handleList);
// Original path, kept for older clients.
router.get('/admin', requireAdmin, requirePermission(PERMISSIONS.EVENTS_VIEW), handleList);

// ---------------------------------------------------------------------------
// Student / parent views
// ---------------------------------------------------------------------------

router.get('/upcoming', requireStudentOrParent, async (req, res) => {
  try {
    const viewer = await resolveViewer(req);
    if (!viewer) return res.json({ events: [], serverNow: new Date().toISOString() });
    viewer.schoolId = req.session.school_id;
    const q = req.query || {};
    const from = ev.isRealDate(String(q.from || '')) ? String(q.from) : ev.localDateString();
    const filter = {
      schoolId: req.session.school_id,
      status: 'published',
      endDate: { $gte: from }
    };
    if (ev.isRealDate(String(q.to || ''))) filter.date = { $lte: String(q.to) };
    filter.$and = [viewer.type === 'student'
      ? ev.studentAudienceQuery(viewer.student)
      : ev.parentAudienceQuery(viewer.children)];

    const limit = Math.min(200, Math.max(1, Number(q.limit) || 100));
    const docs = await SchoolEvent.find(filter).sort({ date: 1, time: 1 }).limit(limit).lean();
    const regs = await registrationsFor(viewer, docs.map((d) => d._id));
    res.json({
      events: docs.map((doc) => ev.serializeEvent(doc, {
        canManage: false,
        registration: regs.get(String(doc._id)) || null
      })),
      serverNow: new Date().toISOString(),
      categories: ev.CATEGORIES,
      viewer: { type: viewer.type, name: viewer.name }
    });
  } catch (err) {
    console.error('[events] upcoming:', err);
    res.status(500).json({ error: 'Could not load upcoming events.' });
  }
});

router.get('/upcoming/:id', requireStudentOrParent, async (req, res) => {
  try {
    const viewer = await resolveViewer(req);
    if (!viewer) return res.status(404).json({ error: 'Event not found.' });
    viewer.schoolId = req.session.school_id;
    if (!mongoose.Types.ObjectId.isValid(String(req.params.id))) {
      return res.status(404).json({ error: 'Event not found.' });
    }
    const event = await SchoolEvent.findOne({
      _id: req.params.id,
      schoolId: req.session.school_id,
      status: { $in: ['published', 'cancelled'] }
    }).lean();
    if (!event || !viewerMatchesEvent(viewer, event)) {
      return res.status(404).json({ error: 'Event not found.' });
    }
    const registration = await EventRegistration.findOne(registrationContactFilter(req, event, viewer)).lean();
    res.json({
      event: ev.serializeEvent(event, { canManage: false, registration }),
      serverNow: new Date().toISOString()
    });
  } catch (err) {
    console.error('[events] upcoming detail:', err);
    res.status(500).json({ error: 'Could not load the event.' });
  }
});

// ---------------------------------------------------------------------------
// Create / edit
// ---------------------------------------------------------------------------

router.post('/', requireAdmin, requirePermission(PERMISSIONS.EVENTS_MANAGE), async (req, res) => {
  try {
    const { value, errors } = ev.validateEventPayload(req.body, {});
    if (errors.length) return fail(res, 400, errors[0], { errors });
    const room = await applyRoom(value, req.session.school_id);
    if (!room.ok) return fail(res, 400, room.error);

    // Only the fields the form owns are accepted; anything else (status,
    // createdById, announcedAt) is set by the server.
    const publish = req.body && (req.body.publish === true || req.body.publish === 'true');
    const actor = req.admin || {};
    const now = new Date();
    const event = await SchoolEvent.create({
      schoolId: req.session.school_id,
      ...value,
      roomId: value.roomId || undefined,
      status: publish ? 'published' : 'draft',
      publishedAt: publish ? now : null,
      publishedBy: publish ? String(req.session.admin_id) : '',
      publishedByName: publish ? (actor.fullName || '') : '',
      createdByType: 'admin',
      createdById: String(req.session.admin_id),
      createdByName: actor.fullName || actor.username || '',
      updatedAt: now,
      createdAt: now
    });

    await audit(req, 'event.created', event, {
      category: event.category,
      status: event.status,
      date: event.date,
      audience: ev.audienceLabel(event.audience)
    });

    let notification = null;
    if (publish) {
      await audit(req, 'event.published', event, { date: event.date });
      notification = await ev.announceEvent(event, 'published');
    }
    res.status(201).json({
      event: ev.serializeEvent(event, { canManage: true, includeInternal: true }),
      notification
    });
  } catch (err) {
    console.error('[events] create:', err);
    res.status(statusOf(err)).json({ error: 'Could not create the event.' });
  }
});

async function updateEvent(req, res) {
  try {
    const event = await loadEvent(req, req.params.id);
    if (!event) return res.status(404).json({ error: 'Event not found.' });
    if (!ev.canManageEvent(event, req.session)) {
      return res.status(403).json({ error: 'You can only edit events you created.' });
    }
    if (event.status === 'cancelled') {
      return res.status(409).json({ error: 'Cancelled events cannot be edited.' });
    }

    const { value, errors } = ev.validateEventPayload(req.body, event);
    if (errors.length) return fail(res, 400, errors[0], { errors });
    const room = await applyRoom(value, req.session.school_id);
    if (!room.ok) return fail(res, 400, room.error);

    const before = event.toObject();
    const material = before.status === 'published' && ev.materialFieldsChanged(before, value);

    Object.assign(event, value, {
      roomId: value.roomId || undefined,
      updatedAt: new Date()
    });
    if (value.date !== before.date) event.remindedAt = null;
    await event.save();

    await audit(req, 'event.updated', event, {
      fields: Object.keys(req.body || {}).filter((k) => k !== 'publish').slice(0, 30),
      material
    });

    let notification = null;
    if (material) {
      notification = await ev.announceEvent(event, 'updated');
    }
    res.json({
      event: ev.serializeEvent(event, { canManage: true, includeInternal: true }),
      notification
    });
  } catch (err) {
    console.error('[events] update:', err);
    res.status(statusOf(err)).json({ error: 'Could not update the event.' });
  }
}

router.put('/:id', requireAdmin, requirePermission(PERMISSIONS.EVENTS_MANAGE), updateEvent);
router.patch('/:id', requireAdmin, requirePermission(PERMISSIONS.EVENTS_MANAGE), updateEvent);

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

router.post('/:id/publish', requireAdmin, requirePermission(PERMISSIONS.EVENTS_MANAGE), async (req, res) => {
  try {
    const event = await loadEvent(req, req.params.id);
    if (!event) return res.status(404).json({ error: 'Event not found.' });
    if (!ev.canManageEvent(event, req.session)) {
      return res.status(403).json({ error: 'You can only publish events you created.' });
    }
    if (event.status === 'cancelled') {
      return res.status(409).json({ error: 'A cancelled event cannot be published.' });
    }
    if (event.status === 'published') {
      return res.json({
        event: ev.serializeEvent(event, { canManage: true, includeInternal: true }),
        alreadyPublished: true,
        notification: null
      });
    }

    const { value, errors } = ev.validateEventPayload({}, event);
    if (errors.length) return fail(res, 400, errors[0], { errors });
    const room = await applyRoom(value, req.session.school_id);
    if (!room.ok) return fail(res, 400, room.error);

    Object.assign(event, value, {
      status: 'published',
      publishedAt: event.publishedAt || new Date(),
      publishedBy: String(req.session.admin_id),
      publishedByName: (req.admin && req.admin.fullName) || '',
      updatedAt: new Date()
    });
    await event.save();

    await audit(req, 'event.published', event, { date: event.date });
    const notification = await ev.announceEvent(event, 'published');
    res.json({
      event: ev.serializeEvent(event, { canManage: true, includeInternal: true }),
      notification
    });
  } catch (err) {
    console.error('[events] publish:', err);
    res.status(statusOf(err)).json({ error: 'Could not publish the event.' });
  }
});

router.post('/:id/unpublish', requireAdmin, requirePermission(PERMISSIONS.EVENTS_MANAGE), async (req, res) => {
  try {
    const event = await loadEvent(req, req.params.id);
    if (!event) return res.status(404).json({ error: 'Event not found.' });
    if (!ev.canManageEvent(event, req.session)) {
      return res.status(403).json({ error: 'You can only unpublish events you created.' });
    }
    if (event.status === 'cancelled') {
      return res.status(409).json({ error: 'A cancelled event cannot be unpublished.' });
    }
    if (event.status === 'draft') {
      return res.json({
        event: ev.serializeEvent(event, { canManage: true, includeInternal: true }),
        alreadyDraft: true
      });
    }
    event.status = 'draft';
    event.updatedAt = new Date();
    event.remindedAt = null;
    await event.save();
    await audit(req, 'event.unpublished', event);
    res.json({
      event: ev.serializeEvent(event, { canManage: true, includeInternal: true }),
      alreadyDraft: false
    });
  } catch (err) {
    console.error('[events] unpublish:', err);
    res.status(statusOf(err)).json({ error: 'Could not unpublish the event.' });
  }
});

router.post('/:id/cancel', requireAdmin, requirePermission(PERMISSIONS.EVENTS_MANAGE), async (req, res) => {
  try {
    const event = await loadEvent(req, req.params.id);
    if (!event) return res.status(404).json({ error: 'Event not found.' });
    if (!ev.canManageEvent(event, req.session)) {
      return res.status(403).json({ error: 'You can only cancel events you created.' });
    }
    if (event.status === 'cancelled') {
      return res.json({
        event: ev.serializeEvent(event, { canManage: true, includeInternal: true }),
        alreadyCancelled: true,
        notification: null
      });
    }
    if (event.status === 'draft') {
      return res.status(409).json({
        error: 'Draft events are not published yet. Delete the draft instead of cancelling it.'
      });
    }

    const reason = String((req.body && req.body.reason) || '').trim().slice(0, 500);
    event.status = 'cancelled';
    event.cancelledAt = new Date();
    event.cancelledBy = String(req.session.admin_id);
    event.cancelledByName = (req.admin && req.admin.fullName) || '';
    event.cancellationReason = reason;
    event.updatedAt = new Date();
    event.remindedAt = null;
    await event.save();

    await audit(req, 'event.cancelled', event, { reason });
    const notification = await ev.announceEvent(event, 'cancelled');
    res.json({
      event: ev.serializeEvent(event, { canManage: true, includeInternal: true }),
      notification
    });
  } catch (err) {
    console.error('[events] cancel:', err);
    res.status(statusOf(err)).json({ error: 'Could not cancel the event.' });
  }
});

router.post('/:id/duplicate', requireAdmin, requirePermission(PERMISSIONS.EVENTS_MANAGE), async (req, res) => {
  try {
    const source = await loadEvent(req, req.params.id);
    if (!source) return res.status(404).json({ error: 'Event not found.' });
    if (!ev.canReadEvent(source, req.session)) {
      return res.status(404).json({ error: 'Event not found.' });
    }
    const actor = req.admin || {};
    const now = new Date();
    const copy = await SchoolEvent.create({
      schoolId: source.schoolId,
      title: `${source.title} (copy)`.slice(0, 160),
      summary: source.summary,
      description: source.description,
      date: source.date,
      time: source.time,
      endDate: source.endDate || source.date,
      endTime: source.endTime,
      allDay: source.allDay,
      location: source.location,
      locationType: source.locationType,
      roomId: source.roomId || undefined,
      onlineUrl: source.onlineUrl,
      category: source.category,
      organizerName: source.organizerName,
      organizerId: source.organizerId,
      contactPerson: source.contactPerson,
      contactEmail: source.contactEmail,
      contactPhone: source.contactPhone,
      coverImage: source.coverImage,
      audience: source.audience,
      status: 'draft',
      registrationEnabled: source.registrationEnabled,
      registrationDeadline: source.registrationDeadline,
      capacity: source.capacity,
      registrationCount: 0,
      preparationInstructions: source.preparationInstructions,
      participationNotes: source.participationNotes,
      internalNotes: source.internalNotes,
      createdByType: 'admin',
      createdById: String(req.session.admin_id),
      createdByName: actor.fullName || actor.username || '',
      updatedAt: now,
      createdAt: now
    });
    await audit(req, 'event.duplicated', copy, { sourceId: String(source._id) });
    res.status(201).json({
      event: ev.serializeEvent(copy, { canManage: true, includeInternal: true })
    });
  } catch (err) {
    console.error('[events] duplicate:', err);
    res.status(500).json({ error: 'Could not duplicate the event.' });
  }
});

router.delete('/:id', requireAdmin, requirePermission(PERMISSIONS.EVENTS_MANAGE), async (req, res) => {
  try {
    const event = await loadEvent(req, req.params.id);
    if (!event) return res.status(404).json({ error: 'Event not found.' });
    if (!ev.canManageEvent(event, req.session)) {
      return res.status(403).json({ error: 'You can only delete events you created.' });
    }
    if (event.status !== 'draft') {
      return res.status(409).json({
        error: 'Published events are part of the school record and cannot be deleted. Cancel the event instead.'
      });
    }
    await SchoolEvent.deleteOne({ _id: event._id, schoolId: event.schoolId });
    await EventRegistration.deleteMany({ schoolId: event.schoolId, eventId: event._id });
    await audit(req, 'event.deleted', event, { status: event.status });
    res.json({ ok: true });
  } catch (err) {
    console.error('[events] delete:', err);
    res.status(500).json({ error: 'Could not delete the draft.' });
  }
});

// ---------------------------------------------------------------------------
// Detail, activity, participants
// ---------------------------------------------------------------------------

router.get('/:id', requireAdmin, requirePermission(PERMISSIONS.EVENTS_VIEW), async (req, res) => {
  try {
    const event = await loadEvent(req, req.params.id);
    if (!event || !ev.canReadEvent(event, req.session)) {
      return res.status(404).json({ error: 'Event not found.' });
    }
    const canManage = ev.canManageEvent(event, req.session);
    res.json({
      event: ev.serializeEvent(event, { canManage, includeInternal: canManage }),
      registrations: event.registrationCount || 0
    });
  } catch (err) {
    console.error('[events] detail:', err);
    res.status(500).json({ error: 'Could not load the event.' });
  }
});

router.get('/:id/activity', requireAdmin, requirePermission(PERMISSIONS.EVENTS_VIEW), async (req, res) => {
  try {
    const event = await loadEvent(req, req.params.id);
    if (!event || !ev.canReadEvent(event, req.session)) {
      return res.status(404).json({ error: 'Event not found.' });
    }
    if (!ev.canManageEvent(event, req.session)) {
      return res.status(403).json({ error: 'Only the organizer or school leadership can view event activity.' });
    }
    const rows = await AuditLog.find({
      schoolId: req.session.school_id,
      targetType: 'SchoolEvent',
      targetId: String(event._id)
    }).sort({ createdAt: -1 }).limit(100).lean();
    res.json({
      activity: rows.map((r) => ({
        _id: String(r._id),
        action: r.action,
        actorType: r.actorType,
        actorId: r.actorId,
        details: r.details || {},
        createdAt: r.createdAt
      }))
    });
  } catch (err) {
    console.error('[events] activity:', err);
    res.status(500).json({ error: 'Could not load event activity.' });
  }
});

router.get('/:id/registrations', requireAdmin, requirePermission(PERMISSIONS.EVENTS_VIEW), async (req, res) => {
  try {
    const event = await loadEvent(req, req.params.id);
    if (!event) return res.status(404).json({ error: 'Event not found.' });
    if (!ev.canManageEvent(event, req.session)) {
      return res.status(403).json({ error: 'Only the organizer or school leadership can view participants.' });
    }
    const rows = await EventRegistration.find({
      schoolId: req.session.school_id,
      eventId: event._id,
      status: 'registered'
    }).sort({ userName: 1 }).lean();
    res.json({
      event: ev.serializeEvent(event, { canManage: true, includeInternal: true }),
      participants: rows.map((r) => ({
        _id: String(r._id),
        userType: r.userType,
        userId: r.userId,
        userName: r.userName,
        userEmail: r.userEmail,
        registeredAt: r.registeredAt
      })),
      registered: rows.length,
      capacity: event.capacity || 0
    });
  } catch (err) {
    console.error('[events] registrations:', err);
    res.status(500).json({ error: 'Could not load participants.' });
  }
});

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

async function claimSeat(event) {
  if (event.capacity > 0) {
    const claimed = await SchoolEvent.findOneAndUpdate(
      {
        _id: event._id,
        schoolId: event.schoolId,
        $expr: { $lt: ['$registrationCount', '$capacity'] }
      },
      { $inc: { registrationCount: 1 } },
      { returnDocument: 'after' }
    ).lean();
    return !!claimed;
  }
  await SchoolEvent.updateOne({ _id: event._id, schoolId: event.schoolId }, { $inc: { registrationCount: 1 } });
  return true;
}

async function releaseSeat(event) {
  await SchoolEvent.findOneAndUpdate(
    { _id: event._id, schoolId: event.schoolId, registrationCount: { $gt: 0 } },
    { $inc: { registrationCount: -1 } }
  );
}

router.post('/:id/register', requireStudentOrParent, async (req, res) => {
  try {
    const viewer = await resolveViewer(req);
    if (!viewer) return res.status(401).json({ error: 'Sign in to register for an event.' });
    viewer.schoolId = req.session.school_id;
    const event = await loadEvent(req, req.params.id);
    if (!event) return res.status(404).json({ error: 'Event not found.' });
    if (event.status !== 'published') {
      return res.status(409).json({ error: 'Registration is not open for this event.' });
    }
    if (!viewerMatchesEvent(viewer, event)) {
      return res.status(403).json({ error: 'This event is not open to you.' });
    }
    if (!event.registrationEnabled) {
      return res.status(409).json({ error: 'This event does not require registration.' });
    }
    if (event.registrationDeadline && ev.localDateString() > event.registrationDeadline) {
      return res.status(409).json({ error: 'Registration has closed for this event.' });
    }
    if (ev.endOfEvent(event) && new Date() > ev.endOfEvent(event)) {
      return res.status(409).json({ error: 'This event has already ended.' });
    }

    const existing = await EventRegistration.findOne(registrationContactFilter(req, event, viewer));
    if (existing && existing.status === 'registered') {
      return res.status(409).json({ error: 'You are already registered for this event.' });
    }

    const claimed = await claimSeat(event);
    if (!claimed) {
      return res.status(409).json({ error: 'This event is full.' });
    }

    let row;
    try {
      if (existing) {
        existing.status = 'registered';
        existing.registeredAt = new Date();
        existing.cancelledAt = null;
        existing.userName = viewer.name || existing.userName;
        existing.userEmail = viewer.email || existing.userEmail;
        await existing.save();
        row = existing;
      } else {
        row = await EventRegistration.create({
          schoolId: req.session.school_id,
          eventId: event._id,
          userType: viewer.type,
          userId: viewer.userId,
          userName: viewer.name || '',
          userEmail: viewer.email || ''
        });
      }
    } catch (err) {
      await releaseSeat(event);
      if (err && err.code === 11000) {
        return res.status(409).json({ error: 'You are already registered for this event.' });
      }
      throw err;
    }

    const fresh = await SchoolEvent.findOne({ _id: event._id, schoolId: event.schoolId }).lean();
    try {
      await notifyUser({
        schoolId: req.session.school_id,
        userType: viewer.type,
        userId: viewer.userId,
        email: viewer.email,
        type: 'event',
        category: 'general',
        title: 'Registration confirmed',
        content: `You are registered for ${event.title} on ${event.date}${event.time && !event.allDay ? ` at ${event.time}` : ''}.`,
        link: viewer.type === 'student' ? '/student/calendar' : ''
      });
    } catch (err) {
      console.error('[events] registration notification:', err.message);
    }

    res.json({
      registration: { status: row.status, registeredAt: row.registeredAt },
      event: ev.serializeEvent(fresh || event, { canManage: false, registration: row })
    });
  } catch (err) {
    console.error('[events] register:', err);
    res.status(statusOf(err)).json({ error: 'Could not register for this event.' });
  }
});

router.delete('/:id/register', requireStudentOrParent, async (req, res) => {
  try {
    const viewer = await resolveViewer(req);
    if (!viewer) return res.status(401).json({ error: 'Sign in to manage your registration.' });
    viewer.schoolId = req.session.school_id;
    const event = await loadEvent(req, req.params.id);
    if (!event) return res.status(404).json({ error: 'Event not found.' });
    const row = await EventRegistration.findOne(registrationContactFilter(req, event, viewer));
    if (!row || row.status !== 'registered') {
      return res.status(404).json({ error: 'You are not registered for this event.' });
    }
    if (ev.endOfEvent(event) && new Date() > ev.endOfEvent(event)) {
      return res.status(409).json({ error: 'This event has already ended. Your registration is kept as a record of participation.' });
    }
    row.status = 'cancelled';
    row.cancelledAt = new Date();
    await row.save();
    await releaseSeat(event);
    res.json({ registration: { status: 'cancelled', cancelledAt: row.cancelledAt } });
  } catch (err) {
    console.error('[events] cancel registration:', err);
    res.status(500).json({ error: 'Could not cancel your registration.' });
  }
});

// ---------------------------------------------------------------------------
// Cover upload
// ---------------------------------------------------------------------------

router.post('/cover', requireAdmin, requirePermission(PERMISSIONS.EVENTS_MANAGE), (req, res) => {
  coverUpload(req, res, (err) => {
    if (err) {
      const message = err.code === 'LIMIT_FILE_SIZE'
        ? 'Cover images must be 3 MB or smaller.'
        : err.message || 'Could not upload that image.';
      return res.status(400).json({ error: message });
    }
    if (!req.file) return res.status(400).json({ error: 'Choose an image to upload.' });
    res.status(201).json({ path: `/uploads/events/${req.file.filename}` });
  });
});

module.exports = router;
