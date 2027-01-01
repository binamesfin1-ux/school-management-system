// Shared vocabulary for the School Workforce directory.
//
// Roles are the source of truth for what a worker is. Staff categories and
// departments are organisational labels and must stay separate from the role:
// a Registrar is not a department, and a teacher's homeroom is not a staff
// category. Everything here is derived from records the API already returns.

export const ROLE_LABELS = Object.freeze({
  admin: 'Director',
  director: 'Director',
  academics: 'Academic Coordinator',
  registrar: 'Registrar',
  cafeteria_manager: 'Cafeteria Manager',
  homeroom_teacher: 'Homeroom Teacher',
  subject_teacher: 'Subject Teacher'
});

export const TEACHING_ROLES = Object.freeze(['homeroom_teacher', 'subject_teacher']);

// The directory's navigation categories. `roles` is exhaustive: any role the
// application adds later lands in "Other Staff" rather than being guessed into
// teaching or administration.
export const STAFF_GROUPS = Object.freeze([
  {
    key: 'teaching',
    label: 'Teaching Staff',
    shortLabel: 'Teaching',
    roles: TEACHING_ROLES,
    description: 'Homeroom and subject teachers with class responsibilities.'
  },
  {
    key: 'administration',
    label: 'Administration',
    shortLabel: 'Administration',
    roles: ['admin', 'director', 'registrar'],
    description: 'School leadership and the registrar office.'
  },
  {
    key: 'academic_leadership',
    label: 'Academic Leadership',
    shortLabel: 'Academic Leadership',
    roles: ['academics'],
    description: 'Curriculum, exams and academic oversight.'
  },
  {
    key: 'support',
    label: 'Support Staff',
    shortLabel: 'Support',
    roles: ['cafeteria_manager'],
    description: 'Operational and support roles such as the cafeteria.'
  },
  {
    key: 'other',
    label: 'Other Staff',
    shortLabel: 'Other',
    roles: [],
    description: 'Workers whose role is not yet classified in a category.'
  }
]);

const GROUP_BY_KEY = Object.freeze(Object.fromEntries(STAFF_GROUPS.map((group) => [group.key, group])));

// Plain-language responsibility lines for non-teaching roles. These describe
// the role itself, never an invented assignment record.
export const ROLE_RESPONSIBILITIES = Object.freeze({
  admin: 'School leadership, staff oversight and whole-school operations',
  director: 'School leadership, staff oversight and whole-school operations',
  academics: 'Curriculum, academic structure, exams and mark oversight',
  registrar: 'Admissions, enrolment records and registrar operations',
  cafeteria_manager: 'Cafeteria operations, meal service and serving roster'
});

export function staffGroupForRole(role) {
  const match = STAFF_GROUPS.find((group) => group.roles.includes(role));
  return match ? match.key : 'other';
}

export function staffGroupMeta(key) {
  return GROUP_BY_KEY[key] || GROUP_BY_KEY.other;
}

export function isTeachingRole(role) {
  return TEACHING_ROLES.includes(role);
}

export function roleLabel(role) {
  if (!role) return 'Unclassified';
  return ROLE_LABELS[role] || String(role).replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

// Badge tone groups keep the palette small: leadership, academic, office,
// teaching and support. The visible label still comes from roleLabel().
export function roleTone(role) {
  if (role === 'admin' || role === 'director') return 'leadership';
  if (role === 'academics') return 'academic';
  if (role === 'registrar') return 'office';
  if (role === 'cafeteria_manager') return 'support';
  if (isTeachingRole(role)) return 'teaching';
  return 'other';
}

export function initialsFor(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[parts.length - 1][0] || ''}`.toUpperCase();
}

export function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function formatDateTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
  });
}

export function relativeTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const seconds = Math.round((date.getTime() - Date.now()) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (Math.abs(minutes) < 60) return `${Math.abs(minutes)}m ago`;
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return `${Math.abs(hours)}h ago`;
  const days = Math.round(hours / 24);
  if (Math.abs(days) < 14) return `${Math.abs(days)}d ago`;
  return formatDate(value);
}

export function employmentMeta(worker) {
  const active = worker?.isActive !== false;
  if (active) return { key: 'active', label: 'Active', tone: 'green', detail: 'Active employment account' };
  return {
    key: 'inactive',
    label: 'Inactive',
    tone: 'red',
    detail: worker?.inactiveReason || 'Employment account switched off'
  };
}

export function presenceMeta(worker) {
  if (worker?.isOnline) {
    return { key: 'online', label: 'Online', tone: 'green', detail: 'Connected to the portal now' };
  }
  if (worker?.lastSeen) {
    return { key: 'offline', label: 'Offline', tone: 'gray', detail: `Last active ${relativeTime(worker.lastSeen)}` };
  }
  return { key: 'unknown', label: 'Offline', tone: 'gray', detail: 'No presence recorded yet' };
}

function subjectAssignmentsFor(assignments = []) {
  return assignments.filter((assignment) => assignment && assignment.assignmentType === 'subject' && assignment.subjectId);
}

function homeroomAssignmentFor(assignments = []) {
  return assignments.find((assignment) => assignment && assignment.assignmentType === 'homeroom') || null;
}

export function subjectName(assignment) {
  const subject = assignment?.subjectId;
  if (!subject) return '';
  if (typeof subject === 'string') return '';
  return subject.name || '';
}

export function homeroomLabel(worker, assignments = []) {
  const homeroom = homeroomAssignmentFor(assignments);
  const grade = homeroom?.gradeLevel ?? worker?.homeroomGrade;
  const section = homeroom?.section ?? worker?.homeroomSection;
  if (!grade || !section) return '';
  return `Grade ${grade}-${section}`;
}

export function homeroomPlacement(worker, assignments = []) {
  const homeroom = homeroomAssignmentFor(assignments);
  return {
    grade: homeroom?.gradeLevel ?? worker?.homeroomGrade ?? null,
    section: homeroom?.section ?? worker?.homeroomSection ?? null
  };
}

export function workerResponsibilities(worker, assignments = []) {
  const teaching = isTeachingRole(worker?.role);
  const subjectAssigns = teaching ? subjectAssignmentsFor(assignments) : [];
  const homeroom = teaching ? homeroomLabel(worker, assignments) : '';
  const subjectNames = [...new Set(subjectAssigns.map((assignment) => subjectName(assignment)).filter(Boolean))];
  const homeroomAssign = teaching ? homeroomAssignmentFor(assignments) : null;

  if (teaching) {
    const lines = [];
    if (homeroom) lines.push({ label: 'Homeroom', value: homeroom, kind: 'homeroom' });
    if (subjectNames.length) lines.push({ label: 'Subjects', value: subjectNames.join(', '), kind: 'subjects' });
    if (!lines.length) {
      lines.push({ label: 'Assignments', value: 'No assignments recorded', muted: true });
    }
    return {
      roleLine: '',
      lines,
      homeroom,
      subjects: subjectNames,
      subjectCount: subjectAssigns.length,
      homeroomCount: homeroomAssign ? 1 : 0,
      totalAssignments: subjectAssigns.length + (homeroomAssign ? 1 : 0)
    };
  }

  const roleLine = ROLE_RESPONSIBILITIES[worker?.role] || '';
  return {
    roleLine,
    lines: roleLine ? [{ label: 'Responsibilities', value: roleLine, kind: 'role' }] : [],
    homeroom: '',
    subjects: [],
    subjectCount: 0,
    homeroomCount: 0,
    totalAssignments: 0
  };
}

export function assignmentSummary(worker, responsibilities) {
  if (!isTeachingRole(worker?.role)) return '';
  const parts = [];
  if (responsibilities.subjectCount) {
    parts.push(`${responsibilities.subjectCount} subject${responsibilities.subjectCount === 1 ? '' : 's'}`);
  }
  if (responsibilities.homeroomCount) parts.push('Homeroom');
  return parts.length ? parts.join(' · ') : 'None recorded';
}

export function searchTextFor(worker, responsibilities, categoryLabel = '') {
  return [
    worker?.fullName,
    worker?.full_name,
    worker?.username,
    roleLabel(worker?.role),
    worker?.role,
    worker?.department,
    categoryLabel,
    responsibilities?.homeroom,
    ...(responsibilities?.subjects || [])
  ].filter(Boolean).join(' ').toLowerCase();
}

const SORTERS = {
  name: (a, b) => String(a.worker.fullName || '').localeCompare(String(b.worker.fullName || ''), undefined, { sensitivity: 'base' }),
  username: (a, b) => String(a.worker.username || '').localeCompare(String(b.worker.username || ''), undefined, { sensitivity: 'base' }),
  role: (a, b) => roleLabel(a.worker.role).localeCompare(roleLabel(b.worker.role), undefined, { sensitivity: 'base' }),
  department: (a, b) => {
    const left = String(a.worker.department || '').trim();
    const right = String(b.worker.department || '').trim();
    if (!left && right) return 1;
    if (left && !right) return -1;
    return left.localeCompare(right, undefined, { sensitivity: 'base' });
  },
  status: (a, b) => {
    const left = a.worker.isActive === false ? 0 : 1;
    const right = b.worker.isActive === false ? 0 : 1;
    if (left !== right) return left - right;
    return String(a.worker.fullName || '').localeCompare(String(b.worker.fullName || ''));
  }
};

export function sortDirectoryEntries(entries, key = 'name', direction = 'asc') {
  const sorter = SORTERS[key] || SORTERS.name;
  const sorted = [...entries].sort((a, b) => sorter(a, b));
  return direction === 'desc' ? sorted.reverse() : sorted;
}

// Plain-language names for the audit actions this directory can produce. The
// activity trail is read by directors, so a raw `teacher_status_change` is less
// useful than "Employment status changed".
export const AUDIT_ACTION_LABELS = Object.freeze({
  teacher_create: 'Worker created',
  teacher_update: 'Worker details updated',
  teacher_delete: 'Worker deleted',
  teacher_status_change: 'Employment status changed',
  teacher_department_change: 'Department changed',
  staff_category_assign: 'Staff category assigned',
  staff_category_unassign: 'Staff category removed',
  send_warning: 'Warning sent',
  login: 'Signed in',
  logout: 'Signed out'
});

export function auditActionLabel(action) {
  return AUDIT_ACTION_LABELS[action] || String(action || 'Activity').replace(/_/g, ' ');
}

const AUDIT_FIELD_LABELS = Object.freeze({
  fullName: 'name',
  role: 'role',
  department: 'department',
  categoryId: 'category',
  higherExamCreator: 'exam-creator access',
  assignments: 'assignments',
  password: 'password reset'
});

// Audit details are intentionally a free-form object. Turn the handful of
// shapes this page writes into one readable line instead of dumping JSON into
// the drawer.
export function auditDetailText(entry) {
  const details = entry?.details;
  if (!details || typeof details !== 'object') return '';
  if (entry.action === 'teacher_status_change') {
    const parts = [];
    if (details.from && details.to) parts.push(`${capitalise(details.from)} → ${capitalise(details.to)}`);
    if (details.reason) parts.push(details.reason);
    if (details.bulk) parts.push('Bulk update');
    return parts.join(' · ');
  }
  if (entry.action === 'teacher_update') {
    const changed = Object.keys(details)
      .filter((key) => AUDIT_FIELD_LABELS[key])
      .map((key) => AUDIT_FIELD_LABELS[key]);
    return changed.length ? `Changed ${changed.join(', ')}` : '';
  }
  if (entry.action === 'teacher_department_change') {
    return details.department ? `Moved to ${details.department}${details.bulk ? ' (bulk)' : ''}` : '';
  }
  if (entry.action === 'teacher_create' || entry.action === 'teacher_delete') {
    return [roleLabel(details.role), details.department, details.category].filter(Boolean).join(' · ');
  }
  if (entry.action === 'send_warning') {
    return details.reason ? String(details.reason) : '';
  }
  return '';
}

// Count labels for the hard-delete guard. `schoolDirector` is a server-side
// reference that is not exposed in the profile payload, but keep the mapping
// tolerant in case it is added later.
export const REFERENCE_LABELS = Object.freeze({
  exams: 'Exams created',
  questionBank: 'Question bank entries',
  practiceQuizzes: 'Practice quizzes',
  examSchedules: 'Exam schedules',
  classes: 'Homeroom classes',
  departments: 'Department leadership',
  homeroomHistory: 'Homeroom history',
  schoolDirector: 'Director account'
});

export function referenceEntries(references) {
  if (!references) return [];
  return Object.entries(REFERENCE_LABELS)
    .map(([key, label]) => ({ key, label, count: Number(references[key]) || 0 }))
    .filter((item) => item.count > 0);
}

function capitalise(value) {
  const text = String(value || '');
  return text ? text[0].toUpperCase() + text.slice(1) : '';
}
