const { PERMISSIONS } = require('./permissions');

const P = PERMISSIONS;

// ---------------------------------------------------------------------------
// Presentation catalogue for staff-category access
// ---------------------------------------------------------------------------
// The permission keys in auth/permissions.js are the authorisation contract and
// must never change here. This file is the single place that gives them a
// human name, a plain-language description, a visual module and -- where the
// school's security model requires it -- a category-grant restriction.
//
// Keeping the catalogue server-side means the client cannot drift into showing
// invented capabilities or silently drop one from the registry.

const PERMISSION_GROUPS = Object.freeze([
  {
    key: 'students-records',
    label: 'Students & Records',
    icon: 'users',
    description: 'Student profiles, enrolment, ID cards and record history.',
    capabilities: [
      {
        key: P.STUDENTS_VIEW,
        label: 'View student records',
        description: 'Open student profiles, class lists and the student directory.'
      },
      {
        key: P.STUDENTS_CREATE,
        label: 'Add students',
        description: 'Enrol new students and complete the admissions record.'
      },
      {
        key: P.STUDENTS_EDIT,
        label: 'Edit student information',
        description: 'Correct names, IDs, photos and other enrolment details.'
      },
      {
        key: P.STUDENTS_STATUS,
        label: 'Change enrollment status',
        description: 'Move a student between active, suspended and withdrawn status.'
      },
      {
        key: P.STUDENTS_PROMOTE,
        label: 'Promote students',
        description: 'Advance students to the next grade at the end of the year.'
      },
      {
        key: P.STUDENTS_TRANSFER,
        label: 'Manage student transfers',
        description: 'Record a transfer to another school and close enrolment.'
      },
      {
        key: P.STUDENTS_GRADUATE,
        label: 'Manage graduation',
        description: 'Mark eligible students as graduated and record completion.'
      },
      {
        key: P.STUDENTS_DOCUMENTS,
        label: 'Access student documents',
        description: 'Upload, view and remove documents attached to a student record.'
      },
      {
        key: P.STUDENTS_IMPORT,
        label: 'Import student records',
        description: 'Add or update students in bulk from a prepared file.'
      },
      {
        key: P.STUDENTS_EXPORT,
        label: 'Export student records',
        description: 'Download student directory information through supported export workflows.'
      },
      {
        key: P.STUDENTS_HISTORY,
        label: 'View student history',
        description: 'Read the enrolment, academic and status history of a student.'
      },
      {
        key: P.CARDS_VIEW,
        label: 'View student ID cards',
        description: 'Open the card roster and verify a student ID card.'
      },
      {
        key: P.CARDS_ISSUE,
        label: 'Issue student ID cards',
        description: 'Create and issue a new student ID card.'
      },
      {
        key: P.CARDS_RENEW,
        label: 'Renew or replace ID cards',
        description: 'Renew a card or replace one that was lost or damaged.'
      },
      {
        key: P.CARDS_REVOKE,
        label: 'Revoke student ID cards',
        description: 'Cancel a card so it can no longer be used for verification.'
      }
    ]
  },
  {
    key: 'attendance-meals',
    label: 'Attendance & Meals',
    icon: 'clipboard',
    description: 'Daily registers, meal service and attendance reporting.',
    capabilities: [
      {
        key: P.ATTENDANCE_VIEW,
        label: 'View class attendance',
        description: 'Open the live attendance register for a class.'
      },
      {
        key: P.ATTENDANCE_RECORD,
        label: 'Record attendance',
        description: 'Mark students present, absent or late in a class register.'
      },
      {
        key: P.ATTENDANCE_REPORT,
        label: 'View attendance reports',
        description: 'Read monthly and class-level attendance summaries.'
      },
      {
        key: P.ATTENDANCE_CONFIG,
        label: 'Configure attendance policy',
        description: 'Change school-wide attendance rules and register settings.'
      },
      {
        key: P.MEALS_VIEW,
        label: 'View meal service',
        description: 'Open meal counts, the serving roster and meal reports.'
      },
      {
        key: P.MEALS_SERVE,
        label: 'Serve meals',
        description: 'Look up a student and record a meal at the service point.'
      },
      {
        key: P.MEALS_MENU,
        label: 'Manage meal menus',
        description: 'Edit daily and weekly menus and meal-station settings.'
      }
    ]
  },
  {
    key: 'academic-management',
    label: 'Academic Management',
    icon: 'bookOpen',
    description: 'Structure, curriculum, timetable, rooms and teaching assignments.',
    capabilities: [
      {
        key: P.ACADEMICS_STRUCTURE_VIEW,
        label: 'View academic structure',
        description: 'Read academic years, terms, classes and grade structure.'
      },
      {
        key: P.ACADEMICS_STRUCTURE_EDIT,
        label: 'Edit academic structure',
        description: 'Create and change academic years, terms, classes and grade structure.'
      },
      {
        key: P.CURRICULUM_VIEW,
        label: 'View curriculum',
        description: 'Read subjects, curriculum plans and pass rules.'
      },
      {
        key: P.CURRICULUM_EDIT,
        label: 'Manage curriculum',
        description: 'Create subjects and change curriculum and pass rules.'
      },
      {
        key: P.TIMETABLE_VIEW,
        label: 'View timetables',
        description: 'Read class and teacher timetables.'
      },
      {
        key: P.TIMETABLE_EDIT,
        label: 'Edit timetables',
        description: 'Create and change timetable periods.'
      },
      {
        key: P.PERIODS_MANAGE,
        label: 'Manage periods',
        description: 'Define the school day and its teaching periods.'
      },
      {
        key: P.ROOMS_MANAGE,
        label: 'Manage rooms',
        description: 'Add and maintain classrooms and teaching spaces.'
      },
      {
        key: P.TEACHER_ASSIGN,
        label: 'Assign teachers',
        description: 'Assign homeroom and subject responsibilities to teachers.'
      }
    ]
  },
  {
    key: 'exams-results',
    label: 'Exams & Results',
    icon: 'fileText',
    description: 'Exam papers, marks review, approval and publishing.',
    capabilities: [
      {
        key: P.EXAMS_VIEW,
        label: 'View examinations',
        description: 'Read exam papers, schedules and exam records.'
      },
      {
        key: P.EXAMS_MANAGE,
        label: 'Create and manage exams',
        description: 'Author exam papers and manage their questions and settings.'
      },
      {
        key: P.RESULTS_ENTRY,
        label: 'Enter results',
        description: 'Enter and correct marks for students in assigned work.'
      },
      {
        key: P.RESULTS_REVIEW,
        label: 'Review results',
        description: 'Inspect entered marks and results before they are approved.'
      },
      {
        key: P.RESULTS_APPROVE,
        label: 'Approve results',
        description: 'Give final approval to results before they are released.'
      },
      {
        key: P.RESULTS_PUBLISH,
        label: 'Publish results',
        description: 'Release approved results to students and families.'
      }
    ]
  },
  {
    key: 'teaching-learning',
    label: 'Teaching & Learning',
    icon: 'clipboardList',
    description: 'Homework, classwork and assignment grading.',
    capabilities: [
      {
        key: P.ASSIGNMENTS_VIEW,
        label: 'View assignments',
        description: 'Read homework and class assignments across the school.'
      },
      {
        key: P.ASSIGNMENTS_MANAGE,
        label: 'Manage assignments',
        description: 'Create, publish and remove homework and class assignments.'
      },
      {
        key: P.ASSIGNMENTS_GRADE,
        label: 'Grade assignments',
        description: 'Open submissions and enter grades for assignment work.'
      }
    ]
  },
  {
    key: 'staff-management',
    label: 'Staff Management',
    icon: 'briefcase',
    description: 'Staff directory, worker records and staff documents.',
    capabilities: [
      {
        key: P.TEACHERS_VIEW,
        label: 'View staff directory',
        description: 'Read staff names, roles, departments and contact details.'
      },
      {
        key: P.TEACHERS_MANAGE,
        label: 'Manage staff accounts',
        description: 'Create staff accounts, change roles and control employment status.'
      },
      {
        key: P.TEACHERS_DOCUMENTS,
        label: 'Access staff documents',
        description: 'Access documents attached to staff records where they are available.'
      }
    ]
  },
  {
    key: 'school-operations',
    label: 'School Operations',
    icon: 'calendar',
    description: 'Events, transport and school-wide communication.',
    capabilities: [
      {
        key: P.EVENTS_VIEW,
        label: 'View school events',
        description: 'Read the school calendar and event details.'
      },
      {
        key: P.EVENTS_MANAGE,
        label: 'Manage school events',
        description: 'Create, change and remove school calendar events.'
      },
      {
        key: P.TRANSPORT_VIEW,
        label: 'View transport',
        description: 'Read routes, vehicles and student transport assignments.'
      },
      {
        key: P.TRANSPORT_MANAGE,
        label: 'Manage transport',
        description: 'Change routes, vehicles and transport assignments.'
      },
      {
        key: P.NOTIFICATIONS_SEND,
        label: 'Send notifications',
        description: 'Send messages and announcements through supported notification channels.'
      },
      {
        key: P.NOTIFICATIONS_CONFIG,
        label: 'Configure notifications',
        description: 'Change school-wide notification channels and delivery settings.'
      }
    ]
  },
  {
    key: 'student-safety',
    label: 'Student Safety',
    icon: 'shield',
    description: 'Human review of direct student-to-student conversations.',
    capabilities: [
      {
        key: P.CHAT_MONITOR_VIEW,
        label: 'View Chat Monitor',
        description: 'Open safety cases and read reviewed conversation context for direct student-to-student chats.'
      },
      {
        key: P.CHAT_MONITOR_MANAGE,
        label: 'Manage safety cases',
        description: 'Assign reviewers, record notes, resolve or dismiss cases, and apply proportionate messaging actions.'
      },
      {
        key: P.CHAT_MODERATION_CONFIG,
        label: 'Configure detection',
        description: 'Change the school’s flooding and repeat-alert thresholds and toggle advisory detection.'
      }
    ]
  },
  {
    key: 'finance-reports',
    label: 'Finance & Reports',
    icon: 'trend',
    description: 'Finance oversight, reporting and exports.',
    capabilities: [
      {
        key: P.FINANCE_VIEW,
        label: 'View finance',
        description: 'Read fees, payments and financial summaries.'
      },
      {
        key: P.FINANCE_MANAGE,
        label: 'Manage finance',
        description: 'Change fee records, payments and financial configuration.'
      },
      {
        key: P.REPORTS_VIEW,
        label: 'View reports',
        description: 'Open school reports and analytics dashboards.'
      },
      {
        key: P.REPORTS_EXPORT,
        label: 'Export reports',
        description: 'Download reports through supported export workflows.'
      }
    ]
  },
  {
    key: 'administration-security',
    label: 'Administration & Security',
    icon: 'shield',
    description: 'Executive oversight, audit history, settings and platform operations.',
    capabilities: [
      {
        key: P.DASHBOARD_EXEC,
        label: 'View executive dashboard',
        description: 'Open whole-school executive indicators and trends.'
      },
      {
        key: P.AUDIT_VIEW,
        label: 'View audit history',
        description: 'Read the school audit trail of staff and system actions.'
      },
      {
        key: P.SETTINGS_VIEW,
        label: 'View school settings',
        description: 'Read school configuration and policy pages.'
      },
      {
        key: P.SETTINGS_EDIT,
        label: 'Edit school settings',
        description: 'Change security, school and platform configuration.'
      },
      {
        key: P.BACKUPS_RUN,
        label: 'Run data backups',
        description: 'Create and manage platform data backups.'
      }
    ]
  }
]);

// Capabilities that must not be granted through a category. These are not
// ordinary "extra access": each one either changes the school's security or
// policy configuration, belongs to a role whose route guard a category cannot
// (and must not) bypass, or releases a high-impact record.
const RESTRICTED_PERMISSIONS = Object.freeze({
  [P.ACADEMICS_STRUCTURE_EDIT]:
    'Reserved to the academic coordinator role. Category grants cannot override the academic structure guard.',
  [P.CURRICULUM_EDIT]:
    'Reserved to the academic coordinator role. Category grants cannot override the curriculum guard.',
  [P.ATTENDANCE_CONFIG]:
    'Attendance policy applies to every class and is not delegated through a staff category.',
  [P.RESULTS_APPROVE]:
    'Result approval is a director-level sign-off and is not delegated through a category.',
  [P.RESULTS_PUBLISH]:
    'Publishing releases results to students and families, so it stays with the director role.',
  [P.TEACHERS_MANAGE]:
    'Staff roles and accounts are governed by role boundaries, not category grants.',
  [P.FINANCE_MANAGE]:
    'Finance changes carry whole-school financial risk and stay with the director role.',
  [P.NOTIFICATIONS_CONFIG]:
    'Notification configuration affects every staff and family account.',
  [P.AUDIT_VIEW]:
    'Audit history is restricted to director oversight.',
  [P.SETTINGS_EDIT]:
    'Security and school configuration are not delegated through categories.',
  [P.CHAT_MONITOR_VIEW]:
    'Conversation safety is restricted to the director and academic coordinator; a staff category cannot grant access to student messages.',
  [P.CHAT_MONITOR_MANAGE]:
    'Case actions affect a student’s messaging access, so they stay with the director and academic coordinator roles.',
  [P.CHAT_MODERATION_CONFIG]:
    'Detection thresholds apply across the school and are not delegated through a staff category.',
  [P.BACKUPS_RUN]:
    'Backup operations affect platform data and are not delegated through categories.'
});

// Presets only ever name capabilities that are visible in the catalogue and
// never include a restricted grant. Selecting one fills the form; it does not
// save until the director reviews and submits.
const PERMISSION_PRESETS = Object.freeze([
  {
    key: 'none',
    name: 'No additional access',
    description: 'Members keep only what their staff role already provides.',
    permissions: []
  },
  {
    key: 'academic-read',
    name: 'Academic read-only',
    description: 'Adds read-only views across student records, curriculum, timetables and exams.',
    permissions: [
      P.STUDENTS_VIEW,
      P.STUDENTS_HISTORY,
      P.ACADEMICS_STRUCTURE_VIEW,
      P.CURRICULUM_VIEW,
      P.TIMETABLE_VIEW,
      P.EXAMS_VIEW,
      P.ASSIGNMENTS_VIEW,
      P.REPORTS_VIEW
    ]
  },
  {
    key: 'student-records',
    name: 'Student records assistance',
    description: 'Adds read-only student records, documents and history for front-office support.',
    permissions: [P.STUDENTS_VIEW, P.STUDENTS_DOCUMENTS, P.STUDENTS_HISTORY, P.REPORTS_VIEW]
  },
  {
    key: 'reporting',
    name: 'Reporting assistance',
    description: 'Adds attendance reporting and the ability to export supported reports.',
    permissions: [P.ATTENDANCE_REPORT, P.REPORTS_VIEW, P.REPORTS_EXPORT]
  }
]);

const CATEGORY_ICONS = Object.freeze([
  { key: 'users', label: 'People' },
  { key: 'grad', label: 'Teaching' },
  { key: 'bookOpen', label: 'Academic' },
  { key: 'briefcase', label: 'Administration' },
  { key: 'clipboard', label: 'Operations' },
  { key: 'coffee', label: 'Support' },
  { key: 'shield', label: 'Leadership' },
  { key: 'sparkles', label: 'Specialist' }
]);

const CATEGORY_COLORS = Object.freeze([
  { key: 'blue', label: 'Blue' },
  { key: 'teal', label: 'Teal' },
  { key: 'violet', label: 'Violet' },
  { key: 'amber', label: 'Amber' },
  { key: 'rose', label: 'Rose' },
  { key: 'slate', label: 'Slate' }
]);

const CAPABILITY_BY_KEY = Object.freeze(Object.fromEntries(
  PERMISSION_GROUPS.flatMap((group) => group.capabilities.map((capability) => [
    capability.key,
    {
      ...capability,
      group: group.key,
      groupLabel: group.label,
      groupIcon: group.icon,
      groupDescription: group.description,
      restricted: Boolean(RESTRICTED_PERMISSIONS[capability.key]),
      restrictedReason: RESTRICTED_PERMISSIONS[capability.key] || ''
    }
  ]))
));

// Every permission must have exactly one presentation row. A missing row is a
// programming error, not something to paper over at runtime: the old page
// silently hid unknown keys, which made a capability impossible to review.
const MISSING_FROM_CATALOGUE = Object.values(P).filter((key) => !CAPABILITY_BY_KEY[key]);
if (MISSING_FROM_CATALOGUE.length) {
  throw new Error(`Permission catalogue is missing: ${MISSING_FROM_CATALOGUE.join(', ')}`);
}

function capabilityFor(key) {
  return CAPABILITY_BY_KEY[key] || null;
}

function isRestrictedPermission(key) {
  return Boolean(RESTRICTED_PERMISSIONS[key]);
}

function catalogueForClient() {
  return {
    permissions: Object.values(P),
    groups: PERMISSION_GROUPS.map((group) => ({
      key: group.key,
      label: group.label,
      icon: group.icon,
      description: group.description,
      capabilities: group.capabilities.map((capability) => capabilityFor(capability.key))
    })),
    presets: PERMISSION_PRESETS.map((preset) => ({
      ...preset,
      permissions: [...preset.permissions]
    })),
    icons: CATEGORY_ICONS.map((icon) => ({ ...icon })),
    colors: CATEGORY_COLORS.map((color) => ({ ...color })),
    restricted: Object.entries(RESTRICTED_PERMISSIONS).map(([key, reason]) => {
      const capability = capabilityFor(key);
      return {
        key,
        label: capability ? capability.label : key,
        groupLabel: capability ? capability.groupLabel : 'Other',
        reason
      };
    })
  };
}

module.exports = {
  PERMISSION_GROUPS,
  RESTRICTED_PERMISSIONS,
  PERMISSION_PRESETS,
  CATEGORY_ICONS,
  CATEGORY_COLORS,
  CAPABILITY_BY_KEY,
  capabilityFor,
  isRestrictedPermission,
  catalogueForClient
};
