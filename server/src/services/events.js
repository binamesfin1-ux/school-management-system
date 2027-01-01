// School event domain logic.
//
// Everything that decides *who can see an event*, *what state it is in* and
// *which payloads are valid* lives here so the routes, the reminder job and the
// student/planner/analytics readers all share one answer. Before this file the
// rule for "is this event visible" was simply "it exists in the school", which
// is why an unpublished draft could leak through /features/events/upcoming.
//
// Dates are stored as YYYY-MM-DD strings in the server's local calendar, the
// same convention the timetable, attendance and absence modules use. The app has
// no per-school timezone setting, so inventing one here would make events
// disagree with the rest of the product.

const { Admin, Student, Parent, SchoolEvent } = require('../models');
const { STAFF_ROLES } = require('../auth/permissions');
const { notifyMany } = require('./notify');

const CATEGORIES = Object.freeze([
  { key: 'academic', label: 'Academic', tone: 'blue' },
  { key: 'exam', label: 'Examination', tone: 'red' },
  { key: 'sport', label: 'Sports', tone: 'green' },
  { key: 'cultural', label: 'Cultural', tone: 'purple' },
  { key: 'meeting', label: 'Meeting', tone: 'amber' },
  { key: 'ceremony', label: 'Ceremony', tone: 'indigo' },
  { key: 'parent', label: 'Parent Engagement', tone: 'teal' },
  { key: 'competition', label: 'Competition', tone: 'orange' },
  { key: 'training', label: 'Training', tone: 'cyan' },
  { key: 'holiday', label: 'Holiday', tone: 'emerald' },
  { key: 'trip', label: 'School Trip', tone: 'sky' },
  { key: 'general', label: 'General', tone: 'slate' },
  { key: 'other', label: 'Other', tone: 'slate' }
]);

const CATEGORY_KEYS = CATEGORIES.map((c) => c.key);

const LOCATION_TYPES = Object.freeze([
  { key: 'campus', label: 'School campus' },
  { key: 'classroom', label: 'Classroom' },
  { key: 'auditorium', label: 'Auditorium' },
  { key: 'sports_field', label: 'Sports field' },
  { key: 'online', label: 'Online event' },
  { key: 'external', label: 'External venue' },
  { key: 'custom', label: 'Custom location' }
]);

const LOCATION_KEYS = LOCATION_TYPES.map((l) => l.key);

const AUDIENCE_ROLES = Object.freeze([
  { key: 'students', label: 'Students' },
  { key: 'parents', label: 'Parents / guardians' },
  { key: 'staff', label: 'Staff' }
]);

const STAFF_ROLE_LABELS = Object.freeze({
  admin: 'Director / Head of school',
  director: 'Director',
  academics: 'Academic coordinator',
  registrar: 'Registrar',
  homeroom_teacher: 'Homeroom teacher',
  subject_teacher: 'Subject teacher',
  cafeteria_manager: 'Cafeteria manager'
});

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function pad(n) {
  return String(n).padStart(2, '0');
}

function localDateString(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function isRealDate(value) {
  if (!DATE_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const parsed = new Date(y, m - 1, d);
  return parsed.getFullYear() === y && parsed.getMonth() === m - 1 && parsed.getDate() === d;
}

function dateAt(value, endOfDay = false) {
  const [y, m, d] = value.split('-').map(Number);
  return endOfDay
    ? new Date(y, m - 1, d, 23, 59, 59, 999)
    : new Date(y, m - 1, d, 0, 0, 0, 0);
}

function startOfEvent(event) {
  if (!event.date) return null;
  if (event.allDay || !event.time) return dateAt(event.date);
  const [h, min] = String(event.time).split(':').map(Number);
  const d = dateAt(event.date);
  d.setHours(h || 0, min || 0, 0, 0);
  return d;
}

function endOfEvent(event) {
  const endDate = event.endDate || event.date;
  if (!endDate) return null;
  if (event.allDay) return dateAt(endDate, true);
  if (event.endTime) {
    const [h, min] = String(event.endTime).split(':').map(Number);
    const d = dateAt(endDate);
    d.setHours(h || 0, min || 0, 0, 0);
    return d;
  }
  if (endDate !== event.date) return dateAt(endDate, true);
  const start = startOfEvent(event);
  // A single-day event with no end time is treated as lasting an hour rather
  // than all day. Otherwise "10:00" would still read as ongoing at midnight.
  return start ? new Date(start.getTime() + 60 * 60 * 1000) : dateAt(endDate, true);
}

function deriveState(event, now = new Date()) {
  if (event.status === 'cancelled') return 'cancelled';
  if (event.status === 'draft') return 'draft';
  const start = startOfEvent(event);
  const end = endOfEvent(event);
  if (!start || !end) return 'upcoming';
  if (now < start) return 'upcoming';
  if (now > end) return 'completed';
  return 'ongoing';
}

function isToday(event, now = new Date()) {
  const start = startOfEvent(event);
  const end = endOfEvent(event);
  if (!start || !end) return false;
  const today = dateAt(localDateString(now));
  const tomorrow = new Date(today.getTime() + 24 * 60 * 60 * 1000);
  return start < tomorrow && end >= today;
}

function categoryMeta(key) {
  return CATEGORIES.find((c) => c.key === key) || { key, label: key || 'Other', tone: 'slate' };
}

function staffRoleLabel(role) {
  return STAFF_ROLE_LABELS[role] || role;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function cleanString(value, max) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function toInt(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function normaliseAudience(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const roles = [...new Set((Array.isArray(src.roles) ? src.roles : ['students', 'parents', 'staff'])
    .map((r) => String(r).trim())
    .filter((r) => AUDIENCE_ROLES.some((a) => a.key === r)))];
  const grades = [...new Set((Array.isArray(src.grades) ? src.grades : [])
    .map((g) => toInt(g, NaN))
    .filter((g) => Number.isInteger(g) && g > 0))].sort((a, b) => a - b);
  const sections = [...new Set((Array.isArray(src.sections) ? src.sections : [])
    .map((s) => cleanString(s, 40)).filter(Boolean))];
  const streams = [...new Set((Array.isArray(src.streams) ? src.streams : [])
    .map((s) => cleanString(s, 60)).filter(Boolean))];
  const staffRoles = [...new Set((Array.isArray(src.staffRoles) ? src.staffRoles : [])
    .map((r) => String(r).trim()).filter((r) => STAFF_ROLES.includes(r)))];
  return {
    roles: roles.length ? roles : ['students', 'parents', 'staff'],
    grades,
    sections,
    streams,
    staffRoles
  };
}

/**
 * Merge a create/edit payload over the current record and validate it.
 *
 * Returns { value, errors }. `value` is the complete set of persisted fields
 * (never a partial patch), so neither the create nor the edit route can leave
 * an event half-updated when one field fails validation.
 */
function validateEventPayload(body, existing = {}) {
  const src = body && typeof body === 'object' ? body : {};
  const pick = (key, fallback) => (Object.prototype.hasOwnProperty.call(src, key) ? src[key] : fallback);

  const title = cleanString(pick('title', existing.title), 160);
  const summary = cleanString(pick('summary', existing.summary), 300);
  const description = cleanString(pick('description', existing.description), 8000);
  const category = cleanString(pick('category', existing.category || 'general'), 40);
  const allDay = Boolean(pick('allDay', existing.allDay));
  const date = cleanString(pick('date', existing.date), 10);
  let time = cleanString(pick('time', existing.time), 5);
  let endDate = cleanString(pick('endDate', existing.endDate), 10);
  let endTime = cleanString(pick('endTime', existing.endTime), 5);
  const locationType = cleanString(pick('locationType', existing.locationType || 'campus'), 30);
  let location = cleanString(pick('location', existing.location), 200);
  const onlineUrl = cleanString(pick('onlineUrl', existing.onlineUrl), 500);
  const roomId = cleanString(pick('roomId', existing.roomId), 40);
  const coverImage = cleanString(pick('coverImage', existing.coverImage), 300);
  const organizerName = cleanString(pick('organizerName', existing.organizerName), 120);
  const organizerId = cleanString(pick('organizerId', existing.organizerId), 60);
  const contactPerson = cleanString(pick('contactPerson', existing.contactPerson), 120);
  const contactEmail = cleanString(pick('contactEmail', existing.contactEmail), 160);
  const contactPhone = cleanString(pick('contactPhone', existing.contactPhone), 40);
  const preparationInstructions = cleanString(pick('preparationInstructions', existing.preparationInstructions), 3000);
  const participationNotes = cleanString(pick('participationNotes', existing.participationNotes), 2000);
  const internalNotes = cleanString(pick('internalNotes', existing.internalNotes), 4000);
  const registrationEnabled = Boolean(pick('registrationEnabled', existing.registrationEnabled));
  const registrationDeadline = cleanString(pick('registrationDeadline', existing.registrationDeadline), 10);
  const capacity = Math.max(0, toInt(pick('capacity', existing.capacity), 0));
  const audience = normaliseAudience(pick('audience', existing.audience));
  const errors = [];

  if (!title) errors.push('Give the event a title.');
  if (!isRealDate(date)) errors.push('Choose a valid start date.');
  if (!category || !CATEGORY_KEYS.includes(category)) errors.push('Choose a valid event category.');
  if (!LOCATION_KEYS.includes(locationType)) errors.push('Choose a valid location type.');

  if (allDay) {
    time = '';
    endTime = '';
    if (!endDate) endDate = date;
  } else {
    if (!TIME_RE.test(time)) errors.push('Choose a valid start time (HH:MM).');
    if (endTime && !TIME_RE.test(endTime)) errors.push('Choose a valid end time (HH:MM).');
    if (!endDate) endDate = date;
  }

  if (endDate && !isRealDate(endDate)) errors.push('Choose a valid end date.');
  if (isRealDate(date) && isRealDate(endDate)) {
    if (endDate < date) errors.push('The end date cannot be before the start date.');
    if (endDate === date && !allDay && endTime && TIME_RE.test(time) && endTime < time) {
      errors.push('The end time cannot be before the start time on the same day.');
    }
  }

  if (locationType === 'online') {
    if (!onlineUrl) {
      errors.push('Add the meeting link for an online event.');
    } else if (!/^https?:\/\/\S+$/i.test(onlineUrl)) {
      errors.push('The meeting link must start with http:// or https://.');
    }
    if (!location) location = 'Online';
  } else if (locationType === 'classroom' && !roomId && !location) {
    errors.push('Choose a classroom or enter a room name.');
  } else if (!location) {
    const fallback = LOCATION_TYPES.find((l) => l.key === locationType);
    location = fallback && locationType !== 'custom' ? fallback.label : '';
    if (!location) errors.push('Add the event location.');
  }

  if (contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) {
    errors.push('Enter a valid contact email address.');
  }

  if (!audience.roles.length) errors.push('Choose at least one audience.');

  if (registrationEnabled) {
    if (!audience.roles.some((r) => r === 'students' || r === 'parents')) {
      errors.push('Registration needs students or parents in the audience.');
    }
    if (registrationDeadline && !isRealDate(registrationDeadline)) {
      errors.push('Choose a valid registration deadline.');
    } else if (registrationDeadline && isRealDate(date) && registrationDeadline > date) {
      errors.push('Registration must close on or before the event start date.');
    }
  }

  return {
    errors,
    value: {
      title,
      summary,
      description,
      date,
      time,
      endDate: endDate || date,
      endTime,
      allDay,
      location,
      locationType,
      roomId: roomId || null,
      onlineUrl: locationType === 'online' ? onlineUrl : '',
      category,
      coverImage,
      organizerName,
      organizerId,
      contactPerson,
      contactEmail,
      contactPhone,
      audience,
      registrationEnabled,
      registrationDeadline: registrationEnabled ? registrationDeadline : '',
      capacity: registrationEnabled ? capacity : 0,
      preparationInstructions,
      participationNotes,
      internalNotes
    }
  };
}

// ---------------------------------------------------------------------------
// Audience matching
// ---------------------------------------------------------------------------

function classListMatches(list, value) {
  const arr = Array.isArray(list) ? list : [];
  if (!arr.length) return true;
  if (value == null || value === '') return false;
  return arr.some((item) => String(item).toLowerCase() === String(value).toLowerCase());
}

function studentMatchesAudience(event, student) {
  const a = normaliseAudience(event.audience);
  if (!a.roles.includes('students')) return false;
  return classListMatches(a.grades, student.grade)
    && classListMatches(a.sections, student.section)
    && classListMatches(a.streams, student.stream);
}

function parentMatchesAudience(event, children) {
  const a = normaliseAudience(event.audience);
  if (!a.roles.includes('parents')) return false;
  if (!a.grades.length && !a.sections.length && !a.streams.length) return true;
  return (children || []).some((child) => classListMatches(a.grades, child.grade)
    && classListMatches(a.sections, child.section)
    && classListMatches(a.streams, child.stream));
}

function staffMatchesAudience(event, admin) {
  const a = normaliseAudience(event.audience);
  if (!a.roles.includes('staff')) return false;
  if (!a.staffRoles.length) return true;
  return a.staffRoles.includes(admin.role);
}

function studentAudienceQuery(student, { forParent = false } = {}) {
  const clauses = [{ 'audience.roles': forParent ? 'parents' : 'students' }];
  if (student && student.grade != null) {
    clauses.push({ $or: [{ 'audience.grades': { $size: 0 } }, { 'audience.grades': student.grade }] });
  } else {
    clauses.push({ 'audience.grades': { $size: 0 } });
  }
  if (student && student.section) {
    clauses.push({ $or: [{ 'audience.sections': { $size: 0 } }, { 'audience.sections': student.section }] });
  } else {
    clauses.push({ 'audience.sections': { $size: 0 } });
  }
  if (student && student.stream) {
    clauses.push({ $or: [{ 'audience.streams': { $size: 0 } }, { 'audience.streams': student.stream }] });
  } else {
    clauses.push({ 'audience.streams': { $size: 0 } });
  }
  return { $and: clauses };
}

function parentAudienceQuery(children) {
  const role = { 'audience.roles': 'parents' };
  if (!children || !children.length) {
    return {
      $and: [
        role,
        { 'audience.grades': { $size: 0 } },
        { 'audience.sections': { $size: 0 } },
        { 'audience.streams': { $size: 0 } }
      ]
    };
  }
  return { $and: [role, { $or: children.map((child) => studentAudienceQuery(child, { forParent: true })) }] };
}

function audienceLabel(audience) {
  const a = normaliseAudience(audience);
  const everyone = a.roles.length === 3
    && !a.grades.length && !a.sections.length && !a.streams.length && !a.staffRoles.length;
  if (everyone) return 'Entire school';

  const classBits = [];
  if (a.grades.length) classBits.push(`Grade ${a.grades.join(', ')}`);
  if (a.sections.length) classBits.push(`Section ${a.sections.join(', ')}`);
  if (a.streams.length) classBits.push(`Stream ${a.streams.join(', ')}`);
  const classSuffix = classBits.length ? ` (${classBits.join(' · ')})` : '';

  const parts = [];
  if (a.roles.includes('students')) parts.push(`Students${classSuffix}`);
  if (a.roles.includes('parents')) parts.push(`Parents${classSuffix}`);
  if (a.roles.includes('staff')) {
    parts.push(a.staffRoles.length
      ? a.staffRoles.map(staffRoleLabel).join(', ')
      : 'Staff');
  }
  return parts.join(' · ') || 'No audience';
}

// ---------------------------------------------------------------------------
// Permissions
// ---------------------------------------------------------------------------

function liveRole(session) {
  return (session && session.liveRole) || (session && session.role) || '';
}

// The school's leadership and the academic coordinator may edit every event.
// Everyone else with events.manage may only edit events they created. That is
// the smallest rule that preserves the existing capability matrix while making
// "a teacher must not automatically gain permission to edit every school event"
// true.
function canManageAllEvents(session) {
  const role = liveRole(session);
  return role === 'admin' || role === 'director' || role === 'academics';
}

function canManageEvent(event, session) {
  if (!event || !session) return false;
  if (canManageAllEvents(session)) return true;
  return String(event.createdById || '') !== ''
    && String(event.createdById) === String(session.admin_id || '');
}

// A staff member can read a draft only if they wrote it or lead the school.
// Published and cancelled events are part of the school record and visible to
// every account holding events.view.
function canReadEvent(event, session) {
  if (!event) return false;
  if (event.status !== 'draft') return true;
  return canManageEvent(event, session);
}

// ---------------------------------------------------------------------------
// Serialisation
// ---------------------------------------------------------------------------

function serializeEvent(event, { canManage = false, registration = null, includeInternal = false } = {}) {
  if (!event) return null;
  const meta = categoryMeta(event.category);
  const timing = deriveState(event);
  const audience = normaliseAudience(event.audience);
  const out = {
    _id: String(event._id),
    title: event.title,
    summary: event.summary || '',
    description: event.description || '',
    date: event.date,
    time: event.time || '',
    endDate: event.endDate || event.date,
    endTime: event.endTime || '',
    allDay: !!event.allDay,
    location: event.location || '',
    locationType: event.locationType || 'campus',
    roomId: event.roomId ? String(event.roomId) : '',
    onlineUrl: event.onlineUrl || '',
    category: event.category || 'general',
    categoryLabel: meta.label,
    categoryTone: meta.tone,
    organizerName: event.organizerName || '',
    organizerId: event.organizerId || '',
    contactPerson: event.contactPerson || '',
    contactEmail: event.contactEmail || '',
    contactPhone: event.contactPhone || '',
    coverImage: event.coverImage || '',
    audience,
    audienceLabel: audienceLabel(audience),
    status: event.status || 'draft',
    state: timing,
    isToday: isToday(event),
    publishedAt: event.publishedAt || null,
    publishedByName: event.publishedByName || '',
    cancelledAt: event.cancelledAt || null,
    cancelledByName: event.cancelledByName || '',
    cancellationReason: event.cancellationReason || '',
    registrationEnabled: !!event.registrationEnabled,
    registrationDeadline: event.registrationDeadline || '',
    capacity: event.capacity || 0,
    registrationCount: event.registrationCount || 0,
    registrationOpen: registrationOpen(event),
    preparationInstructions: event.preparationInstructions || '',
    participationNotes: event.participationNotes || '',
    createdById: event.createdById || '',
    createdByName: event.createdByName || '',
    createdAt: event.createdAt || null,
    updatedAt: event.updatedAt || event.createdAt || null,
    announcedAt: event.announcedAt || null,
    lastNotifiedAt: event.lastNotifiedAt || null,
    lastNotificationKind: event.lastNotificationKind || '',
    lastNotificationCount: event.lastNotificationCount || 0,
    canManage: !!canManage,
    registration: registration ? {
      status: registration.status,
      registeredAt: registration.registeredAt || null
    } : null
  };
  if (includeInternal && canManage) {
    out.internalNotes = event.internalNotes || '';
  }
  return out;
}

function registrationOpen(event, now = new Date()) {
  if (!event || !event.registrationEnabled) return false;
  if (event.status !== 'published') return false;
  if (event.status === 'cancelled') return false;
  if (event.registrationDeadline) {
    if (localDateString(now) > event.registrationDeadline) return false;
  }
  if (endOfEvent(event) && now > endOfEvent(event)) return false;
  if (event.capacity > 0 && (event.registrationCount || 0) >= event.capacity) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Filtering / overview
// ---------------------------------------------------------------------------

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function audienceFilterClause(value) {
  if (!value) return null;
  if (value === 'students' || value === 'parents' || value === 'staff') {
    return { 'audience.roles': value };
  }
  return null;
}

function classFilterClause(field, value, type) {
  if (value == null || value === '') return null;
  const clean = type === 'grade' ? Number(value) : String(value);
  if (type === 'grade' && !Number.isFinite(clean)) return null;
  return { $or: [{ [`audience.${field}`]: { $size: 0 } }, { [`audience.${field}`]: clean }] };
}

function buildBaseFilter(req, { ignoreStatus = false } = {}) {
  const schoolId = req.session.school_id;
  const q = req.query || {};
  const filter = { schoolId };

  // Visibility: a draft is only in scope for its author or leadership.
  if (!canManageAllEvents(req.session)) {
    filter.$or = [
      { status: { $ne: 'draft' } },
      { createdById: String(req.session.admin_id || '') }
    ];
  }

  const and = [];
  if (q.q) {
    const rx = new RegExp(escapeRegex(String(q.q).trim()), 'i');
    and.push({
      $or: [
        { title: rx }, { summary: rx }, { description: rx }, { location: rx }, { organizerName: rx }
      ]
    });
  }
  if (q.category) and.push({ category: String(q.category) });
  if (!ignoreStatus && q.status) and.push({ status: String(q.status) });
  if (q.locationType) and.push({ locationType: String(q.locationType) });
  if (q.organizerId) and.push({ organizerId: String(q.organizerId) });
  if (q.from || q.to) {
    // Overlap semantics: an event is in the date range if any part of it is.
    if (q.from) and.push({ endDate: { $gte: String(q.from) } });
    if (q.to) and.push({ date: { $lte: String(q.to) } });
  }
  const aud = audienceFilterClause(q.audience);
  if (aud) and.push(aud);
  const grade = classFilterClause('grades', q.grade, 'grade');
  if (grade) and.push(grade);
  const section = classFilterClause('sections', q.section, 'section');
  if (section) and.push(section);
  const stream = classFilterClause('streams', q.stream, 'stream');
  if (stream) and.push(stream);
  if (q.attention === '1' || q.attention === 'true') {
    and.push({
      status: 'draft',
      $or: [
        { date: { $lt: localDateString() } },
        { createdAt: { $lt: new Date(Date.now() - 14 * 24 * 60 * 60 * 1000) } }
      ]
    });
  }
  if (and.length) {
    filter.$and = (filter.$and || []).concat(and);
  }
  return filter;
}

function stateMatches(event, state, now = new Date()) {
  if (!state) return true;
  const timing = deriveState(event, now);
  if (state === 'upcoming') return timing === 'upcoming' && !isToday(event, now);
  if (state === 'today') return timing !== 'cancelled' && timing !== 'draft' && isToday(event, now);
  if (state === 'past') return timing === 'completed';
  if (state === 'ongoing') return timing === 'ongoing';
  return true;
}

// Groups events into the overview cards. The buckets are mutually exclusive for
// published events: Today wins over Upcoming/Past, so an event spanning
// yesterday-to-tomorrow is counted once, under Today. Drafts and Needs
// attention are workflow buckets and may overlap the date buckets by design --
// the card labels say what each one means.
function overviewFrom(docs, now = new Date()) {
  let total = 0;
  let upcoming = 0;
  let today = 0;
  let past = 0;
  let drafts = 0;
  let attention = 0;
  const todayStr = localDateString(now);
  const stale = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000);
  for (const doc of docs) {
    total += 1;
    if (doc.status === 'draft') {
      drafts += 1;
      if (doc.date < todayStr || (doc.createdAt && new Date(doc.createdAt) < stale)) attention += 1;
      continue;
    }
    if (doc.status !== 'published') continue;
    if (isToday(doc, now)) today += 1;
    else if (doc.date > todayStr) upcoming += 1;
    else if ((doc.endDate || doc.date) < todayStr) past += 1;
  }
  return { total, upcoming, today, past, drafts, attention };
}

function sortEvents(list) {
  const rank = { ongoing: 0, upcoming: 1, today: 2, draft: 3, completed: 4, cancelled: 5 };
  return [...list].sort((a, b) => {
    const sa = rank[deriveState(a)] == null ? 6 : rank[deriveState(a)];
    const sb = rank[deriveState(b)] == null ? 6 : rank[deriveState(b)];
    if (sa !== sb) return sa - sb;
    if (a.date !== b.date) {
      // Past events read newest-first; everything else reads soonest-first.
      const pastA = sa >= 4;
      return pastA ? (a.date < b.date ? 1 : -1) : (a.date > b.date ? 1 : -1);
    }
    return String(a.time || '').localeCompare(String(b.time || ''));
  });
}

function paginate(list, page, limit) {
  const safeLimit = Math.min(200, Math.max(1, toInt(limit, 20)));
  const safePage = Math.max(1, toInt(page, 1));
  const start = (safePage - 1) * safeLimit;
  return {
    items: list.slice(start, start + safeLimit),
    page: safePage,
    limit: safeLimit,
    total: list.length,
    pages: Math.max(1, Math.ceil(list.length / safeLimit))
  };
}

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

async function resolveAudienceContacts(event) {
  const a = normaliseAudience(event.audience);
  const schoolId = event.schoolId;

  const studentFilter = { schoolId };
  if (a.grades.length) studentFilter.grade = { $in: a.grades };
  if (a.sections.length) studentFilter.section = { $in: a.sections };
  if (a.streams.length) studentFilter.stream = { $in: a.streams };
  const students = a.roles.includes('students')
    ? await Student.find(studentFilter).select('studentId email grade section stream').lean()
    : [];

  let parents = [];
  if (a.roles.includes('parents')) {
    const parentFilter = { schoolId };
    if (a.grades.length || a.sections.length || a.streams.length) {
      parentFilter.studentIds = { $in: students.map((s) => s.studentId) };
    }
    parents = await Parent.find(parentFilter).select('username email').lean();
  }

  let staff = [];
  if (a.roles.includes('staff')) {
    const staffFilter = { schoolId, isActive: { $ne: false } };
    if (a.staffRoles.length) staffFilter.role = { $in: a.staffRoles };
    staff = await Admin.find(staffFilter).select('_id email role fullName').lean();
  }

  return { students, parents, staff };
}

function eventWhenText(event) {
  const start = `${event.date}${event.allDay ? ' (all day)' : event.time ? ` at ${event.time}` : ''}`;
  const end = (event.endDate && event.endDate !== event.date)
    ? ` – ${event.endDate}${!event.allDay && event.endTime ? ` at ${event.endTime}` : ''}`
    : (!event.allDay && event.endTime ? ` – ${event.endTime}` : '');
  const where = event.location ? ` at ${event.location}` : '';
  return `${start}${end}${where}`;
}

function notificationCopy(event, kind) {
  const when = eventWhenText(event);
  if (kind === 'cancelled') {
    return {
      title: 'Event cancelled',
      content: `${event.title} (${when}) has been cancelled.${event.cancellationReason ? ` Reason: ${event.cancellationReason}` : ''}`,
      link: '/student/calendar'
    };
  }
  if (kind === 'updated') {
    return {
      title: 'Event details updated',
      content: `${event.title} has new details: ${when}.`,
      link: '/student/calendar'
    };
  }
  return {
    title: 'New school event',
    content: `${event.title} — ${when}${event.summary ? `. ${event.summary}` : ''}`,
    link: '/student/calendar'
  };
}

/**
 * Announce an event to its intended audience.
 *
 * Notification preferences are honoured by notifyMany. The count returned is
 * the number of accounts the announcement was queued for (not a delivery
 * receipt), and is recorded on the event so the management UI can show what was
 * attempted rather than claiming delivery.
 */
async function announceEvent(event, kind) {
  const copy = notificationCopy(event, kind);
  const contacts = await resolveAudienceContacts(event);
  let count = 0;

  if (contacts.students.length) {
    count += contacts.students.length;
    await notifyMany({
      schoolId: event.schoolId,
      userType: 'student',
      category: 'general',
      type: 'event',
      ...copy,
      recipients: contacts.students.map((s) => ({ userId: s.studentId, email: s.email }))
    });
  }
  if (contacts.parents.length) {
    count += contacts.parents.length;
    await notifyMany({
      schoolId: event.schoolId,
      userType: 'parent',
      category: 'general',
      type: 'event',
      ...copy,
      recipients: contacts.parents.map((p) => ({ userId: p.username, email: p.email }))
    });
  }
  if (contacts.staff.length) {
    count += contacts.staff.length;
    await notifyMany({
      schoolId: event.schoolId,
      userType: 'admin',
      category: 'general',
      type: 'event',
      ...copy,
      recipients: contacts.staff.map((a) => ({ userId: String(a._id), email: a.email }))
    });
  }

  const update = {
    lastNotifiedAt: new Date(),
    lastNotificationKind: kind,
    lastNotificationCount: count
  };
  if (kind === 'published') update.announcedAt = new Date();
  try {
    await SchoolEvent.updateOne({ _id: event._id, schoolId: event.schoolId }, { $set: update });
  } catch (err) {
    console.error('[events] could not record notification status:', err.message);
  }
  return { count, kind };
}

function materialFieldsChanged(before, after) {
  const keys = ['date', 'time', 'endDate', 'endTime', 'allDay', 'location', 'locationType', 'onlineUrl'];
  return keys.some((key) => String(before[key] == null ? '' : before[key]) !== String(after[key] == null ? '' : after[key]));
}

function csvEscape(value) {
  const s = String(value == null ? '' : value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function eventsToCsv(events) {
  const header = ['Title', 'Category', 'Status', 'State', 'Start date', 'Start time', 'End date', 'End time', 'All day', 'Location', 'Audience', 'Organizer', 'Registration', 'Registered', 'Capacity'];
  const rows = events.map((e) => [
    e.title,
    e.categoryLabel,
    e.status,
    e.state,
    e.date,
    e.time,
    e.endDate,
    e.endTime,
    e.allDay ? 'Yes' : 'No',
    e.location,
    e.audienceLabel,
    e.organizerName,
    e.registrationEnabled ? 'Yes' : 'No',
    e.registrationCount,
    e.capacity || 'Unlimited'
  ]);
  return [header, ...rows].map((row) => row.map(csvEscape).join(',')).join('\r\n');
}

module.exports = {
  CATEGORIES,
  LOCATION_TYPES,
  AUDIENCE_ROLES,
  STAFF_ROLE_LABELS,
  localDateString,
  isRealDate,
  startOfEvent,
  endOfEvent,
  deriveState,
  isToday,
  categoryMeta,
  normaliseAudience,
  validateEventPayload,
  studentMatchesAudience,
  parentMatchesAudience,
  staffMatchesAudience,
  studentAudienceQuery,
  parentAudienceQuery,
  audienceLabel,
  canManageAllEvents,
  canManageEvent,
  canReadEvent,
  serializeEvent,
  registrationOpen,
  buildBaseFilter,
  stateMatches,
  overviewFrom,
  sortEvents,
  paginate,
  resolveAudienceContacts,
  announceEvent,
  materialFieldsChanged,
  eventsToCsv
};
