const { Admin, Student, Subject, TeacherAssignment, Mark, Notification } = require('../models');
const { notifyAdmins } = require('../ws');

// Only so many mark lines are spelled out before the rest is summarised, so one
// bulk save cannot produce an unreadable wall of text in a single notification.
const MAX_DETAIL_LINES = 6;

// Mark documents are unique on these four fields together.
function markKey({ studentId, subjectId, semester, academicYear }) {
  return `${studentId}|${subjectId}|${semester}|${academicYear || ''}`;
}

function scoreOrNull(value) {
  if (value == null) return null;
  const n = Number(value);
  return Number.isNaN(n) ? null : n;
}

function formatScore(value) {
  if (value == null) return 'not set';
  return String(Number.isInteger(value) ? value : Number(value.toFixed(1)));
}

function formatClass(grade, section) {
  if (grade == null && !section) return null;
  if (grade == null) return `Section ${section}`;
  return section ? `Grade ${grade} · Section ${section}` : `Grade ${grade}`;
}

/**
 * Who is responsible for a set of marks?
 *  - every teacher assigned to the subject(s) that were changed
 *  - the homeroom teacher of the class the mark belongs to
 * A teacher who holds both roles collapses into a single recipient.
 */
async function resolveMarkRecipients(schoolId, { subjectIds = [], grade = null, section = null }) {
  const byId = new Map();
  const add = (adminId, role) => {
    if (!adminId) return;
    const key = String(adminId);
    if (!byId.has(key)) byId.set(key, { adminId: key, roles: new Set() });
    byId.get(key).roles.add(role);
  };

  if (subjectIds.length) {
    const subjectAssignments = await TeacherAssignment.find({
      schoolId,
      assignmentType: 'subject',
      subjectId: { $in: subjectIds }
    }).select('adminId');
    for (const a of subjectAssignments) add(a.adminId, 'subject');
  }

  if (grade != null) {
    const homeroomQuery = { schoolId, assignmentType: 'homeroom', gradeLevel: grade };
    if (section) homeroomQuery.section = section;
    const homeroomAssignments = await TeacherAssignment.find(homeroomQuery).select('adminId');
    for (const a of homeroomAssignments) add(a.adminId, 'homeroom');

    // Staff records created before assignments existed keep their homeroom class
    // on the account itself, so fall back to those too.
    const legacyQuery = { schoolId, homeroomGrade: grade };
    if (section) legacyQuery.homeroomSection = section;
    const legacyTeachers = await Admin.find(legacyQuery).select('_id');
    for (const a of legacyTeachers) add(a._id, 'homeroom');
  }

  return Array.from(byId.values());
}

/**
 * Reads the stored score for every entry about to be written. Call this BEFORE
 * the write so the notification can describe what actually changed.
 */
async function loadPreviousMarks({ schoolId, entries }) {
  const previous = new Map();
  if (!schoolId || !entries || !entries.length) return previous;
  const clauses = entries.map(e => ({
    studentId: e.studentId,
    subjectId: e.subjectId,
    semester: e.semester,
    academicYear: e.academicYear || ''
  }));
  const docs = await Mark.find({ schoolId, $or: clauses })
    .select('studentId subjectId semester academicYear score')
    .lean();
  for (const doc of docs) previous.set(markKey(doc), scoreOrNull(doc.score));
  return previous;
}

function buildNotificationBody(recipient, changes, actorLabel) {
  const roleLabels = [];
  if (recipient.roles.has('subject')) roleLabels.push('subject teacher');
  if (recipient.roles.has('homeroom')) roleLabels.push('homeroom teacher');

  const subjectNames = [...new Set(changes.map(c => c.subjectName).filter(Boolean))];
  const classLabels = [...new Set(changes.map(c => formatClass(c.grade, c.section)).filter(Boolean))];

  const count = changes.length;
  const header = `${actorLabel} changed ${count} ${count === 1 ? 'mark' : 'marks'}` +
    (roleLabels.length ? ` · you are the ${roleLabels.join(' and ')}` : '');
  const scope = [subjectNames.join(', '), classLabels.join(', ')].filter(Boolean).join(' · ');

  const shown = changes.slice(0, MAX_DETAIL_LINES);
  const lines = shown.map(c => {
    const bits = [c.studentName, `Sem ${c.semester}`, `${formatScore(c.before)} → ${formatScore(c.after)}`];
    return `• ${bits.filter(Boolean).join(' · ')}`;
  });
  if (count > shown.length) lines.push(`• …and ${count - shown.length} more change${count - shown.length === 1 ? '' : 's'}`);

  return [header, scope, ...lines].filter(Boolean).join('\n');
}

/**
 * Notifies the responsible teachers that marks changed.
 * Creates exactly one notification per recipient (their changes are bundled),
 * skips the staff member who made the edit, and never lets a delivery problem
 * break the mark write that already succeeded.
 */
async function publishMarkChanges({ schoolId, actor, entries, previous, semester, _academicYear }) {
  try {
    if (!schoolId || !entries || !entries.length) return { recipients: 0, changes: 0 };
    // A row repeated in one request must not show up as several changes.
    const uniqueEntries = [...new Map(entries.map(e => [markKey(e), e])).values()];
    const snapshot = previous instanceof Map ? previous : await loadPreviousMarks({ schoolId, entries: uniqueEntries });

    const current = await loadPreviousMarks({ schoolId, entries: uniqueEntries });

    const changed = [];
    for (const entry of uniqueEntries) {
      const key = markKey({
        studentId: entry.studentId,
        subjectId: entry.subjectId,
        semester: entry.semester,
        academicYear: entry.academicYear || ''
      });
      const before = snapshot.has(key) ? snapshot.get(key) : null;
      const after = current.has(key) ? current.get(key) : null;
      if (before === after) continue; // nothing actually moved
      changed.push({
        studentId: entry.studentId,
        subjectId: entry.subjectId,
        studentName: entry.studentName || entry.studentId,
        subjectName: entry.subjectName || '',
        grade: entry.grade ?? null,
        section: entry.section ?? null,
        semester: entry.semester ?? semester ?? 1,
        before,
        after
      });
    }
    if (!changed.length) return { recipients: 0, changes: 0 };

    const [students, subjects] = await Promise.all([
      Student.find({ schoolId, studentId: { $in: [...new Set(changed.map(c => c.studentId))] } })
        .select('studentId firstName lastName grade section').lean(),
      Subject.find({ schoolId, _id: { $in: [...new Set(changed.map(c => String(c.subjectId)))] } })
        .select('name').lean()
    ]);
    const studentById = new Map(students.map(s => [s.studentId, s]));
    const subjectById = new Map(subjects.map(s => [String(s._id), s.name]));

    // Marks belonging to different classes may be saved in one request, so
    // recipient lookup is resolved per class.
    const byClass = new Map();
    for (const change of changed) {
      const student = studentById.get(change.studentId);
      if (student) {
        change.studentName = [student.firstName, student.lastName].filter(Boolean).join(' ') || change.studentName;
        change.grade = student.grade;
        change.section = student.section;
      }
      if (!change.subjectName) change.subjectName = subjectById.get(String(change.subjectId)) || '';

      const classKey = `${change.grade}|${change.section || ''}`;
      if (!byClass.has(classKey)) byClass.set(classKey, []);
      byClass.get(classKey).push(change);
    }

    // adminId -> { adminId, roles, changes }
    const targets = new Map();
    for (const classChanges of byClass.values()) {
      const first = classChanges[0];
      const recipients = await resolveMarkRecipients(schoolId, {
        subjectIds: [...new Set(classChanges.map(c => String(c.subjectId)))],
        grade: first.grade,
        section: first.section
      });
      for (const recipient of recipients) {
        if (!targets.has(recipient.adminId)) targets.set(recipient.adminId, { ...recipient, changes: [] });
        targets.get(recipient.adminId).changes.push(...classChanges);
      }
    }
    if (!targets.size) return { recipients: 0, changes: changed.length };

    const actorId = actor && actor.adminId ? String(actor.adminId) : '';
    const actorLabel = (actor && (actor.fullName || actor.username)) || 'A staff member';

    const created = [];
    for (const [adminId, target] of targets) {
      if (adminId === actorId) continue; // don't notify the editor about their own change
      const notif = await Notification.create({
        schoolId,
        type: 'grade',
        title: `Marks updated · ${target.changes.length} change${target.changes.length === 1 ? '' : 's'}`,
        content: buildNotificationBody(target, target.changes, actorLabel),
        recipientType: 'admin',
        recipientId: adminId,
        audiences: [],
        readBy: [],
        // Portal-relative, so the reader lands on the marks grid of the
        // workspace their own role actually uses.
        link: 'marks-entry'
      });
      created.push(notif);
      notifyAdmins(schoolId, { type: 'notification', notification: notif }, adminId);
    }

    return { recipients: created.length, changes: changed.length };
  } catch (err) {
    // Delivery is best-effort: the mark write already succeeded, so a
    // notification failure must not surface as a failed request.
    console.error('[markNotifications] failed to publish mark notifications:', err);
    return { recipients: 0, changes: 0 };
  }
}

module.exports = { resolveMarkRecipients, loadPreviousMarks, publishMarkChanges };