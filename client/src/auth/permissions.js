/**
 * Client-side permission checks.
 *
 * These gate what the UI *offers*, not what the API *allows*. The server
 * re-resolves every request from the live staff record (see
 * server/src/auth/permissions.js and middleware/auth.js), so this file cannot
 * and does not enforce anything -- it exists so an account isn't shown a
 * "Save" button that is guaranteed to fail.
 *
 * The catalogue itself is deliberately NOT copied here. It would drift from the
 * server within a release, and a drifted copy is worse than no copy: it would
 * hide controls the account is actually entitled to. Instead the server sends
 * the already-resolved list on login and on GET /api/auth/me, so this module
 * only compares against the names the call site cares about.
 */

/**
 * Permission name constants, for call sites that would rather not pass raw
 * strings. Values are duplicated from the server on purpose -- see above --
 * and a typo here only ever hides a button, never grants one.
 */
export const P = Object.freeze({
  STUDENTS_VIEW: 'students.view',
  STUDENTS_CREATE: 'students.create',
  STUDENTS_EDIT: 'students.edit',
  STUDENTS_STATUS: 'students.status',
  STUDENTS_PROMOTE: 'students.promote',
  STUDENTS_TRANSFER: 'students.transfer',
  STUDENTS_GRADUATE: 'students.graduate',
  STUDENTS_DOCUMENTS: 'students.documents',
  STUDENTS_IMPORT: 'students.import',
  STUDENTS_EXPORT: 'students.export',
  STUDENTS_HISTORY: 'students.history',

  CARDS_VIEW: 'cards.view',
  CARDS_ISSUE: 'cards.issue',
  CARDS_RENEW: 'cards.renew',
  CARDS_REVOKE: 'cards.revoke',

  MEALS_VIEW: 'meals.view',
  MEALS_SERVE: 'meals.serve',
  MEALS_MENU: 'meals.menu',

  ATTENDANCE_VIEW: 'attendance.view',
  ATTENDANCE_RECORD: 'attendance.record',
  ATTENDANCE_REPORT: 'attendance.report',
  ATTENDANCE_CONFIG: 'attendance.config',

  ACADEMICS_STRUCTURE_VIEW: 'academics.structure.view',
  ACADEMICS_STRUCTURE_EDIT: 'academics.structure.edit',
  CURRICULUM_VIEW: 'curriculum.view',
  CURRICULUM_EDIT: 'curriculum.edit',
  TEACHER_ASSIGN: 'teacher.assign',

  TIMETABLE_VIEW: 'timetable.view',
  TIMETABLE_EDIT: 'timetable.edit',
  PERIODS_MANAGE: 'periods.manage',
  ROOMS_MANAGE: 'rooms.manage',

  EXAMS_VIEW: 'exams.view',
  EXAMS_MANAGE: 'exams.manage',
  RESULTS_ENTRY: 'results.entry',
  RESULTS_REVIEW: 'results.review',
  RESULTS_APPROVE: 'results.approve',
  RESULTS_PUBLISH: 'results.publish',

  ASSIGNMENTS_VIEW: 'assignments.view',
  ASSIGNMENTS_MANAGE: 'assignments.manage',
  ASSIGNMENTS_GRADE: 'assignments.grade',

  TEACHERS_VIEW: 'teachers.view',
  TEACHERS_MANAGE: 'teachers.manage',
  TEACHERS_DOCUMENTS: 'teachers.documents',

  EVENTS_VIEW: 'events.view',
  EVENTS_MANAGE: 'events.manage',

  FINANCE_VIEW: 'finance.view',
  FINANCE_MANAGE: 'finance.manage',
  TRANSPORT_VIEW: 'transport.view',
  TRANSPORT_MANAGE: 'transport.manage',

  NOTIFICATIONS_SEND: 'notifications.send',
  NOTIFICATIONS_CONFIG: 'notifications.config',

  CHAT_MONITOR_VIEW: 'chat.monitor.view',
  CHAT_MONITOR_MANAGE: 'chat.monitor.manage',
  CHAT_MODERATION_CONFIG: 'chat.moderation.config',

  DASHBOARD_EXEC: 'dashboard.exec',
  REPORTS_VIEW: 'reports.view',
  REPORTS_EXPORT: 'reports.export',
  AUDIT_VIEW: 'audit.view',

  SETTINGS_VIEW: 'settings.view',
  SETTINGS_EDIT: 'settings.edit',
  BACKUPS_RUN: 'backups.run'
});

/**
 * The session's permission list, or null when it isn't known yet.
 *
 * Only staff sessions carry one. Student and parent sessions have no
 * permission list at all, so `can()` below is permissive for them by design --
 * student and parent screens are gated by role, and their endpoints have their
 * own ownership checks.
 */
export function sessionPermissions(session) {
  if (!session || session.portal !== 'admin') return null;
  if (!Array.isArray(session.permissions)) return null;
  return session.permissions;
}

/**
 * Does this session hold `permission`?
 *
 * Fails open (returns true) when the list is unavailable -- an older token that
 * predates the field, a non-staff portal, or a session restored mid-flight.
 * That is the right default here precisely because the API is the real gate:
 * hiding controls on missing data would make working screens look broken,
 * whereas showing one the API will reject just produces the same 403 the user
 * gets today.
 */
export function can(session, permission) {
  const perms = sessionPermissions(session);
  if (perms === null) return true;
  return perms.includes(permission);
}

/** True if the session holds at least one of `permissions`. */
export function canAny(session, permissions) {
  const list = Array.isArray(permissions) ? permissions : [permissions];
  if (list.length === 0) return true;
  return list.some((p) => can(session, p));
}

/** True only if the session holds every one of `permissions`. */
export function canAll(session, permissions) {
  const list = Array.isArray(permissions) ? permissions : [permissions];
  if (list.length === 0) return true;
  return list.every((p) => can(session, p));
}