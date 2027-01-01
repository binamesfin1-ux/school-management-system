// Central permission matrix.
//
// Why this exists: before it, access control was expressed only as a middleware
// per route, chosen by hand. That works right up to the moment someone adds an
// endpoint and forgets, which is how a registrar ended up able to edit a
// timetable and any teacher able to grade another teacher's assignment. The
// failure mode is silent -- nothing breaks, the code looks fine, and the hole
// only shows up in a security review.
//
// So the rules live here, in one greppable place, and routes ask for a
// capability rather than picking a guard. Two properties are deliberate:
//
//  1. Roles stay exactly as they already are (admin/director, academics,
//     registrar, homeroom_teacher, subject_teacher, cafeteria_manager). This
//     file adds no new role and changes no existing one, so every current login
//     keeps working.
//
//  2. Director oversight is preserved as it was designed: the director READS
//     both specialist workspaces (academics, admissions) but does not WRITE
//     them. That is why the director's permission list below deliberately omits
//     `academics.structure.edit` and the registrar-owned admissions writes. If
//     you are tempted to grant those to the director, you are about to remove a
//     separation of duties that `requireAcademicEdit`/`requireRegistrarEdit`
//     also enforce.
//
//  3. Two duties moved out of the director's hands entirely: student ID cards
//     belong to the registrar, and the meal station belongs to the
//     cafeteria_manager. The director keeps neither, so the cards and meals
//     permission lists below deliberately omit the director.
//
// Deny-by-default: a permission absent from a role's list is refused. There is
// no wildcard and no implicit inheritance, so forgetting to list a capability
// fails closed.

const STAFF_ROLES = Object.freeze([
  'admin', // director / head of school
  'academics', // academic coordinator
  'registrar',
  'homeroom_teacher',
  'subject_teacher',
  'cafeteria_manager' // runs the meal station
]);

// ---------------------------------------------------------------------------
// Permission catalogue
// ---------------------------------------------------------------------------
// Grouped by the module that will consume them. Kept as flat dot-separated
// strings so a typo is a refused request rather than a silently granted one.

const PERMISSIONS = Object.freeze({
  // Students and enrolment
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

  // Student ID cards
  CARDS_VIEW: 'cards.view',
  CARDS_ISSUE: 'cards.issue',
  CARDS_RENEW: 'cards.renew',
  CARDS_REVOKE: 'cards.revoke',

  // Meal station
  MEALS_VIEW: 'meals.view',
  MEALS_SERVE: 'meals.serve',
  MEALS_MENU: 'meals.menu',

  // Attendance
  ATTENDANCE_VIEW: 'attendance.view',
  ATTENDANCE_RECORD: 'attendance.record',
  ATTENDANCE_REPORT: 'attendance.report',
  ATTENDANCE_CONFIG: 'attendance.config',

  // Academic structure
  ACADEMICS_STRUCTURE_VIEW: 'academics.structure.view',
  ACADEMICS_STRUCTURE_EDIT: 'academics.structure.edit',
  CURRICULUM_VIEW: 'curriculum.view',
  CURRICULUM_EDIT: 'curriculum.edit',
  TIMETABLE_VIEW: 'timetable.view',
  TIMETABLE_EDIT: 'timetable.edit',
  PERIODS_MANAGE: 'periods.manage',
  ROOMS_MANAGE: 'rooms.manage',
  TEACHER_ASSIGN: 'teacher.assign',

  // Examinations and results
  EXAMS_VIEW: 'exams.view',
  EXAMS_MANAGE: 'exams.manage',
  RESULTS_ENTRY: 'results.entry',
  RESULTS_REVIEW: 'results.review',
  RESULTS_APPROVE: 'results.approve',
  RESULTS_PUBLISH: 'results.publish',

  // Homework
  ASSIGNMENTS_VIEW: 'assignments.view',
  ASSIGNMENTS_MANAGE: 'assignments.manage',
  ASSIGNMENTS_GRADE: 'assignments.grade',

  // School calendar / events
  EVENTS_VIEW: 'events.view',
  EVENTS_MANAGE: 'events.manage',

  // Staff
  TEACHERS_VIEW: 'teachers.view',
  TEACHERS_MANAGE: 'teachers.manage',
  TEACHERS_DOCUMENTS: 'teachers.documents',

  // Finance
  FINANCE_VIEW: 'finance.view',
  FINANCE_MANAGE: 'finance.manage',

  // Transport
  TRANSPORT_VIEW: 'transport.view',
  TRANSPORT_MANAGE: 'transport.manage',

  // Communication
  NOTIFICATIONS_SEND: 'notifications.send',
  NOTIFICATIONS_CONFIG: 'notifications.config',

  // Student-to-student chat safety. View is deliberately separate from manage
  // so a school can later add a read-only reviewer without granting actions.
  CHAT_MONITOR_VIEW: 'chat.monitor.view',
  CHAT_MONITOR_MANAGE: 'chat.monitor.manage',
  CHAT_MODERATION_CONFIG: 'chat.moderation.config',

  // Oversight
  DASHBOARD_EXEC: 'dashboard.exec',
  REPORTS_VIEW: 'reports.view',
  REPORTS_EXPORT: 'reports.export',
  AUDIT_VIEW: 'audit.view',

  // Configuration and platform operations
  SETTINGS_VIEW: 'settings.view',
  SETTINGS_EDIT: 'settings.edit',
  BACKUPS_RUN: 'backups.run'
});

const P = PERMISSIONS;

// ---------------------------------------------------------------------------
// Role -> permission list
// ---------------------------------------------------------------------------

// The director / head of school. Broad oversight across the whole school,
// minus the two specialist write-domains noted at the top of this file, plus
// the authority the school needs at the top: approving and publishing results,
// moving students between grades, and running backups.
const DIRECTOR_PERMISSIONS = [
  // Read the whole student body and change a student's status or grade
  // progression, but NOT enrollment: registering a student or editing an
  // enrollment record belongs to the registrar on the live system
  // (admin.js `admissionsOnly`). Keep this list aligned with that middleware
  // or the client will offer the director an "Add student" that is 403'd.
  P.STUDENTS_VIEW, P.STUDENTS_STATUS,
  P.STUDENTS_PROMOTE, P.STUDENTS_TRANSFER, P.STUDENTS_GRADUATE,
  P.STUDENTS_DOCUMENTS, P.STUDENTS_IMPORT, P.STUDENTS_EXPORT, P.STUDENTS_HISTORY,

  P.ATTENDANCE_VIEW, P.ATTENDANCE_REPORT, P.ATTENDANCE_CONFIG,

  // Read-only academic structure and curriculum: the director can inspect the
  // class catalogue and class timetables but not restructure them. Scheduling
  // (lessons, periods, publication) belongs to the academic coordinator.
  P.ACADEMICS_STRUCTURE_VIEW, P.CURRICULUM_VIEW,
  P.TIMETABLE_VIEW, P.ROOMS_MANAGE,
  P.TEACHER_ASSIGN,

  P.EXAMS_VIEW,
  P.RESULTS_REVIEW, P.RESULTS_APPROVE, P.RESULTS_PUBLISH,

  P.ASSIGNMENTS_VIEW, P.ASSIGNMENTS_MANAGE, P.ASSIGNMENTS_GRADE,

  P.EVENTS_VIEW, P.EVENTS_MANAGE,

  P.TEACHERS_VIEW, P.TEACHERS_MANAGE, P.TEACHERS_DOCUMENTS,

  P.FINANCE_VIEW, P.FINANCE_MANAGE,
  P.TRANSPORT_VIEW, P.TRANSPORT_MANAGE,

  P.NOTIFICATIONS_SEND, P.NOTIFICATIONS_CONFIG,

  // Student welfare and safety oversight. The monitor is limited to direct
  // student-to-student conversations and every action is audited.
  P.CHAT_MONITOR_VIEW, P.CHAT_MONITOR_MANAGE, P.CHAT_MODERATION_CONFIG,

  P.DASHBOARD_EXEC, P.REPORTS_VIEW, P.REPORTS_EXPORT, P.AUDIT_VIEW,

  P.SETTINGS_VIEW, P.SETTINGS_EDIT,
  P.BACKUPS_RUN
];

// The registrar owns enrolment and the student record.
const REGISTRAR_PERMISSIONS = [
  // Enroll (create/edit) and the supporting record work -- documents, import,
  // export, history. Status changes and grade progression (promote, transfer,
  // graduate) are deliberately NOT here: the live system reserves them for the
  // director, suspends/restores via admin.js `ensureDirectorsOnly` and promote/
  // transfer via studentLifecycle.js. Listed here they would show a registrar
  // buttons that always 403.
  P.STUDENTS_VIEW, P.STUDENTS_CREATE, P.STUDENTS_EDIT,
  P.STUDENTS_DOCUMENTS, P.STUDENTS_IMPORT, P.STUDENTS_EXPORT, P.STUDENTS_HISTORY,

  P.CARDS_VIEW, P.CARDS_ISSUE, P.CARDS_RENEW, P.CARDS_REVOKE,

  // Attendance is split deliberately. ATTENDANCE_REPORT is the aggregate view
  // (monthly/class reports) which office staff need; ATTENDANCE_VIEW is the live
  // class register, which is the homeroom teacher's own record and is not opened
  // up to the registrar -- that would let admissions read a register they have no
  // teaching relationship to.
  P.ATTENDANCE_REPORT,

  P.TEACHERS_VIEW,
  P.TRANSPORT_VIEW, P.TRANSPORT_MANAGE,
  P.EVENTS_VIEW,

  P.REPORTS_VIEW, P.REPORTS_EXPORT,
  P.SETTINGS_VIEW
];

// The academic coordinator owns curriculum, structure and exam oversight.
// Exam *authoring* is deliberately not here: exams are written by teachers who
// have subjects assigned to them, or by a flagged higher exam creator. The
// coordinator reads and schedules but does not create papers.
const ACADEMICS_PERMISSIONS = [
  P.STUDENTS_VIEW, P.STUDENTS_EXPORT, P.STUDENTS_HISTORY,

  P.ACADEMICS_STRUCTURE_VIEW, P.ACADEMICS_STRUCTURE_EDIT,
  P.CURRICULUM_VIEW, P.CURRICULUM_EDIT,
  P.TIMETABLE_VIEW, P.TIMETABLE_EDIT, P.PERIODS_MANAGE, P.ROOMS_MANAGE,
  P.TEACHER_ASSIGN,

  P.EXAMS_VIEW, P.EXAMS_MANAGE,
  P.RESULTS_ENTRY, P.RESULTS_REVIEW,
  // The coordinator validates reporting completeness, so they need to open the
  // live class register read-only. Recording and correcting attendance stays
  // with the homeroom teacher (`ATTENDANCE_RECORD` is still absent here).
  P.ATTENDANCE_VIEW, P.ATTENDANCE_REPORT,

  P.TEACHERS_VIEW, P.TEACHERS_MANAGE,
  P.TRANSPORT_VIEW,
  P.EVENTS_VIEW, P.EVENTS_MANAGE,

  // The academic coordinator shares responsibility for student welfare, so
  // they can review cases and use proportionate actions. The director keeps
  // the same capability; teachers and the registrar do not.
  P.CHAT_MONITOR_VIEW, P.CHAT_MONITOR_MANAGE, P.CHAT_MODERATION_CONFIG,

  P.REPORTS_VIEW, P.REPORTS_EXPORT,
  P.SETTINGS_VIEW
];

// A homeroom teacher owns their class day to day: register, homework, results
// for their own students. They also author exams for the subjects assigned to
// them -- the "teacher with an assigned subject" side of the exam-author rule.
const HOMEROOM_TEACHER_PERMISSIONS = [
  P.STUDENTS_VIEW, P.STUDENTS_HISTORY,
  P.ATTENDANCE_VIEW, P.ATTENDANCE_RECORD,
  P.TIMETABLE_VIEW,
  P.EXAMS_VIEW, P.EXAMS_MANAGE,
  P.RESULTS_ENTRY,
  P.ASSIGNMENTS_VIEW, P.ASSIGNMENTS_MANAGE, P.ASSIGNMENTS_GRADE,
  P.EVENTS_VIEW, P.EVENTS_MANAGE,
  P.TEACHERS_VIEW,
  P.REPORTS_VIEW
];

// A subject teacher teaches specific subjects. No register -- that belongs to the
// homeroom teacher -- but they set and grade work for their own students.
const SUBJECT_TEACHER_PERMISSIONS = [
  P.STUDENTS_VIEW,
  P.TIMETABLE_VIEW,
  P.EXAMS_VIEW, P.EXAMS_MANAGE,
  P.RESULTS_ENTRY,
  P.ASSIGNMENTS_VIEW, P.ASSIGNMENTS_MANAGE, P.ASSIGNMENTS_GRADE,
  P.EVENTS_VIEW, P.EVENTS_MANAGE,
  P.TEACHERS_VIEW,
  P.REPORTS_VIEW
];

// The cafeteria manager runs the meal station and nothing else: serving, the
// day's counts, the weekly plan and the serving roster. No student records, no
// marks, no cards.
const CAFETERIA_MANAGER_PERMISSIONS = [
  P.MEALS_VIEW,
  P.MEALS_SERVE,
  P.MEALS_MENU
];

const ROLE_PERMISSIONS = Object.freeze({
  admin: Object.freeze(DIRECTOR_PERMISSIONS),
  director: Object.freeze(DIRECTOR_PERMISSIONS), // alias; isDirector() treats these alike
  registrar: Object.freeze(REGISTRAR_PERMISSIONS),
  academics: Object.freeze(ACADEMICS_PERMISSIONS),
  homeroom_teacher: Object.freeze(HOMEROOM_TEACHER_PERMISSIONS),
  subject_teacher: Object.freeze(SUBJECT_TEACHER_PERMISSIONS),
  cafeteria_manager: Object.freeze(CAFETERIA_MANAGER_PERMISSIONS)
});

// Precomputed for the hot path: `can()` runs on requests, not just at boot.
const ROLE_PERMISSION_SETS = Object.freeze(
  Object.fromEntries(Object.entries(ROLE_PERMISSIONS).map(([r, list]) => [r, new Set(list)]))
);

/**
 * Resolves the role to authorise against.
 *
 * Prefers the role loaded from the database over the one baked into the JWT.
 * A token is minted with a role and then lives for up to seven days, so a
 * teacher demoted to read-only, or a registrar fired, would otherwise keep
 * their old powers until the token expired. `requireAdmin` now re-reads the
 * staff record on each request and leaves the live role on `req.session.liveRole`.
 *
 * The live role is read from the session here rather than passed in, so that
 * every caller resolves a role the same way. Passing it separately invites a
 * caller to forget, which is how a demoted account keeps its old permissions.
 *
 * @param {object} session JWT payload (req.session)
 * @param {string} [liveRole] explicit override, when the caller already has one
 * @returns {string} a role string, or '' when there is none
 */
function resolveRole(session, liveRole) {
  if (!session) return '';
  const live = liveRole || session.liveRole || session.dbRole;
  if (live && STAFF_ROLES.includes(live)) return live;
  // Fall back to the token's claim, but only for a role that still exists. A
  // token minted before a role was renamed must not silently resolve to nothing
  // privileged.
  if (session.role && ROLE_PERMISSION_SETS[session.role]) return session.role;
  return '';
}

/**
 * Is `role` allowed `permission`?
 *
 * @param {string} role
 * @param {string} permission one of PERMISSIONS
 * @returns {boolean}
 */
function can(role, permission) {
  const set = ROLE_PERMISSION_SETS[role];
  if (!set) return false;
  return set.has(permission);
}

/**
 * Same question, asked about a session rather than a bare role.
 *
 * A session flagged `higherExamCreator` (set by requireAdmin from the live
 * admin record) always holds academicData exams.manage, whatever its role says.
 *
 * @param {object} session
 * @param {string} permission
 * @returns {boolean}
 */
function sessionCan(session, permission) {
  if (!session) return false;
  if (session.higherExamCreator === true && permission === P.EXAMS_MANAGE) return true;
  return can(resolveRole(session), permission);
}

/**
 * Every capability held by a role, for the client to hide what the server will
 * refuse anyway. Frontend hiding is a usability measure only -- the API is the
 * boundary -- but returning the list keeps the UI from offering buttons that
 * are guaranteed to fail. A flagged higher exam creator has exams.manage added
 * on top of their role's list.
 *
 * @param {object} session
 * @returns {string[]}
 */
function permissionsFor(session) {
  const role = resolveRole(session);
  const list = ROLE_PERMISSIONS[role] ? [...ROLE_PERMISSIONS[role]] : [];
  if (session && session.higherExamCreator === true && !list.includes(P.EXAMS_MANAGE)) {
    list.push(P.EXAMS_MANAGE);
  }
  return list;
}

/**
 * Are these two permissions held together? Used by routes that must verify a
 * pairing (for example: may review AND approve) without two separate round
 * trips through the client.
 *
 * @param {object} session
 * @param {string[]} permissions
 * @returns {boolean}
 */
function sessionCanAll(session, permissions) {
  return permissions.every((perm) => sessionCan(session, perm));
}

module.exports = {
  STAFF_ROLES,
  PERMISSIONS,
  ROLE_PERMISSIONS,
  resolveRole,
  can,
  sessionCan,
  sessionCanAll,
  permissionsFor
};
