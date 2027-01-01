// Communication Matrix — the single source of truth for who may talk to whom.
//
//   Allowed:            Parent <-> Teacher
//                      Parent <-> School Admin
//                      Teacher <-> Teacher
//                      Student <-> Teacher
//                      Student <-> Student (direct, monitored)
//   Not allowed:        Parent <-> Parent
//
// Student <-> Student is deliberately limited to a direct two-person room. It
// is allowed so classmates can collaborate, and the safety boundary lives in
// services/chatModeration.js: only direct conversations with exactly two active
// students in the same school are monitored. Student-only groups remain
// disallowed (a staff member must be present), so opening direct messages does
// not silently expand the monitored surface.
//
// Every direct-message path funnels through canMessage(). Adding a pairing later
// is a one-line change here rather than a hunt through the chat routes.

const { Student, Admin, Parent } = require('../models');

// Grouping of an account into the four matrix columns.
function adminColumn(role) {
  if (role === 'admin') return 'school_admin';
  return 'teacher'; // homeroom_teacher, subject_teacher, registrar
}

// Direction is irrelevant for a 1:1 conversation, so the matrix is symmetric.
const ALLOWED_PAIRS = new Set([
  'parent|teacher',
  'parent|school_admin',
  'teacher|teacher',
  'student|teacher',
  // Direct classmate messaging. Group student-only rooms are still refused by
  // the chat route; this pair only authorises a two-person direct room.
  'student|student',
  // A director is a school admin and is also staff, so they may reach teachers,
  // students and families. The pairs below are the transitive consequences of
  // the four rules above.
  'school_admin|teacher',
  'school_admin|school_admin',
  'school_admin|student',
  'school_admin|parent'
]);

function normalizePair(a, b) {
  return [a, b].sort().join('|');
}

function canMessage(fromColumn, toColumn) {
  return ALLOWED_PAIRS.has(normalizePair(fromColumn, toColumn));
}

// Human-readable reason, used for the 403 body so the UI can explain the rule
// instead of showing a bare "forbidden".
const DENIAL_REASONS = {
  'parent|parent': 'Parents cannot message each other directly. Contact the school office instead.'
};

function denialReason(fromColumn, toColumn) {
  return DENIAL_REASONS[normalizePair(fromColumn, toColumn)]
    || 'This conversation is not allowed by the school communication policy.';
}

// Turns a signed-in session into a matrix column.
function columnForSession(session) {
  if (!session) return null;
  if (session.portal === 'student') return 'student';
  if (session.portal === 'parent') return 'parent';
  if (session.portal === 'admin') return adminColumn(session.role);
  return null;
}

// Identity of the caller, in the same { userType, id } shape chat rooms use.
// userType is the Chat participant type, which is 'parent' for family accounts.
function actorFromSession(session) {
  if (session.portal === 'student') {
    return { userType: 'student', id: session.student_id, column: 'student' };
  }
  if (session.portal === 'parent') {
    return { userType: 'parent', id: session.username, column: 'parent' };
  }
  return {
    userType: 'admin',
    id: String(session.admin_id),
    column: adminColumn(session.role)
  };
}

// Identifiers (studentId, parent username) are only unique within a school, so
// every lookup is scoped. Without this, a message could be routed to a
// same-named account in a different school.
async function columnForUserType(userType, identifier, schoolId) {
  const scope = schoolId ? { schoolId } : {};
  if (userType === 'student') {
    const s = await Student.findOne({ ...scope, studentId: identifier })
      .select('studentId status isSuspended');
    // A transferred, graduated or suspended account can no longer be the other
    // side of a new or continuing chat conversation. The live record is the
    // source of truth; a stale room membership is not enough.
    if (!s || s.status !== 'active' || s.isSuspended) return null;
    return 'student';
  }
  if (userType === 'parent') {
    const p = await Parent.findOne({ ...scope, username: identifier }).select('username');
    return p ? 'parent' : null;
  }
  if (userType === 'admin') {
    const a = await Admin.findOne({ ...scope, _id: identifier }).select('role');
    if (!a) return null;
    return adminColumn(a.role);
  }
  return null;
}

// Verifies that `actor` may open a direct room with `target`.
// Returns { ok: true } or { ok: false, reason }.
async function checkPair(actor, target, schoolId) {
  if (!actor || !actor.column) return { ok: false, reason: 'Unrecognised account.' };
  if (target.userType === actor.userType && String(target.id) === String(actor.id)) {
    return { ok: false, reason: 'You cannot start a conversation with yourself.' };
  }
  const targetColumn = await columnForUserType(target.userType, target.id, schoolId || actor.schoolId);
  if (!targetColumn) return { ok: false, reason: 'That account no longer exists.' };
  if (actor.userType === 'parent' && targetColumn === 'student') {
    // Not part of the matrix at all: a parent reaches their own child through
    // the family thread, not through general chat.
    return { ok: false, reason: 'Parents reach their own child through the Family Portal thread, not general chat.' };
  }
  if (!canMessage(actor.column, targetColumn)) {
    return { ok: false, reason: denialReason(actor.column, targetColumn) };
  }
  return { ok: true, targetColumn };
}

// Same rule, but for two stored room participants. Used when a message arrives
// over the WebSocket, where there is no login request to hang the check on.
async function canMessagePair(schoolId, fromRef, toRef) {
  const fromColumn = await columnForUserType(fromRef.userType, fromRef.userIdentifier, schoolId);
  if (!fromColumn) return { ok: false, reason: 'Unrecognised account.' };
  return checkPair(
    { column: fromColumn, userType: fromRef.userType, id: fromRef.userIdentifier, schoolId },
    { userType: toRef.userType, id: toRef.userIdentifier },
    schoolId
  );
}

// The people a given account is allowed to start a conversation with.
// query is an optional case-insensitive name/ID filter.
async function listContacts(schoolId, actor, query) {
  const q = (query || '').trim();
  const rx = q ? new RegExp(escapeRegex(q), 'i') : null;

  const admins = await Admin.find({
    schoolId,
    ...(rx ? { $or: [{ fullName: rx }, { username: rx }] } : {})
  }).select('fullName username role isOnline homeroomGrade homeroomSection').limit(60);

  let adminsOut = [];
  if (canMessage(actor.column, 'teacher') || canMessage(actor.column, 'school_admin')) {
    adminsOut = admins
      // Never offer someone their own account as a conversation partner.
      .filter(a => !(actor.userType === 'admin' && String(a._id) === String(actor.id)))
      .filter(a => canMessage(actor.column, adminColumn(a.role)))
      .map(a => ({
        userType: 'admin',
        id: String(a._id),
        name: a.fullName,
        role: a.role,
        roleLabel: a.role === 'admin' ? 'School Admin' : a.role === 'registrar' ? 'Registrar' : a.role === 'homeroom_teacher' ? 'Home-room Teacher' : 'Teacher',
        avatar: '',
        online: !!a.isOnline,
        subtitle: a.homeroomGrade != null ? `Grade ${a.homeroomGrade}${a.homeroomSection ? ' ' + a.homeroomSection : ''}` : (a.username || '')
      }));
  }

  let studentsOut = [];
  if (canMessage(actor.column, 'student') && (actor.userType === 'admin' || actor.userType === 'student')) {
    const base = {
      schoolId,
      status: 'active',
      isSuspended: { $ne: true }
    };
    // A student can discover classmates in their own school, but never returns
    // their own account. The directory is intentionally minimal: name, grade,
    // section, avatar and presence only -- no phone, email or address.
    if (actor.userType === 'student') base.studentId = { $ne: actor.id };
    const students = await Student.find({
      ...base,
      ...(rx ? { $or: [{ firstName: rx }, { lastName: rx }, { studentId: rx }] } : {})
    })
      .select('firstName lastName studentId grade section profileImage isOnline')
      .limit(actor.userType === 'student' ? 30 : 60);
    studentsOut = students.map(s => ({
      userType: 'student',
      id: s.studentId,
      name: `${s.firstName} ${s.lastName}`,
      role: 'student',
      roleLabel: 'Student',
      avatar: s.profileImage || '',
      online: !!s.isOnline,
      subtitle: actor.userType === 'admin'
        ? `Grade ${s.grade ?? '—'}${s.section ? ' ' + s.section : ''} · ${s.studentId}`
        : `Grade ${s.grade ?? '—'}${s.section ? ' ' + s.section : ''}`
    }));
  }

  let parentsOut = [];
  if (canMessage(actor.column, 'parent') && actor.userType === 'admin') {
    const parents = await Parent.find({
      schoolId,
      ...(rx ? { $or: [{ fullName: rx }, { username: rx }, { phone: rx }] } : {})
    }).select('fullName username phone isOnline studentIds').limit(60);
    parentsOut = parents.map(p => ({
      userType: 'parent',
      id: p.username,
      name: p.fullName,
      role: 'parent',
      roleLabel: 'Parent / Guardian',
      avatar: p.profileImage || '',
      online: !!p.isOnline,
      subtitle: p.phone || (p.studentIds || []).join(', ') || p.username
    }));
  }

  // Families never see each other. Students can now see active classmates in
  // their own school; the list above is school-scoped and excludes suspended,
  // transferred or inactive accounts. Parent lists remain admin-only.
  return [...adminsOut, ...studentsOut, ...parentsOut];
}

function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// The policy, for the UI to render an honest "who can I talk to" note.
function policyFor(column) {
  const allowed = new Set();
  for (const pair of ALLOWED_PAIRS) {
    const [a, b] = pair.split('|');
    if (a === column) allowed.add(b);
    if (b === column) allowed.add(a);
  }
  return { column, allowed: [...allowed] };
}

module.exports = {
  ALLOWED_PAIRS,
  adminColumn,
  canMessage,
  canMessagePair,
  checkPair,
  escapeRegex,
  columnForSession,
  columnForUserType,
  denialReason,
  actorFromSession,
  listContacts,
  policyFor
};
