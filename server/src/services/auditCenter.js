// Director audit centre: one place that says what a recorded audit action means.
//
// The audit trail is written by many routes with a small, deliberately flexible
// details object. That is good for logging and bad for reading: the raw action is
// `registration_approve`, the raw details can contain nested objects, and some
// older rows hold identifiers that should never reach a browser. This module is
// the presentation boundary for the director-only audit API. It:
//
//   * turns every known action into a readable title/category/description,
//   * classifies reads and denied actions without pretending they were changes,
//   * redacts credentials and unnecessary identifiers, including nested values,
//   * turns structured metadata into plain, renderable field rows and changes.
//
// It is intentionally pure: no models, no request objects. The route owns school
// scoping, permissions and pagination.

const CATEGORY_LABELS = Object.freeze({
  students: 'Students & Registration',
  academics: 'Academics & Marks',
  attendance: 'Attendance',
  staff: 'Staff & Assignments',
  accounts: 'Accounts & Permissions',
  settings: 'School Settings',
  ai: 'AI & Automated Actions',
  security: 'Security',
  read: 'Read Activity',
  system: 'System Activity',
  other: 'Other Activity'
});

const TARGET_LABELS = Object.freeze({
  student: 'Student record',
  registration: 'Student registration',
  admin: 'Staff account',
  teacher: 'Teacher record',
  class: 'Class',
  classroom: 'Classroom',
  academicYear: 'Academic year',
  term: 'Term',
  semester: 'Semester',
  gradeScale: 'Grade scale',
  department: 'Department',
  mark: 'Marks record',
  exam: 'Examination',
  exam_session: 'Exam session',
  attendance: 'Attendance record',
  staff: 'Staff record',
  staff_category: 'Staff category',
  gateway: 'Exam gateway',
  school: 'School settings',
  report: 'Report',
  profile: 'Profile',
  bnexusai_request: 'BnexusAI request',
  question_bank: 'Question bank',
  resource: 'Learning resource',
  report_card: 'Report card',
  report_card_print_request: 'Report-card print request',
  transfer: 'Student transfer',
  poll: 'Poll',
  payment: 'Payment',
  meal: 'Meal record',
  card: 'Student ID card',
  audit: 'Audit record'
});

const ACTOR_TYPE_LABELS = Object.freeze({
  admin: 'School staff',
  director: 'Director',
  academics: 'Academic coordinator',
  homeroom_teacher: 'Homeroom teacher',
  subject_teacher: 'Subject teacher',
  registrar: 'Registrar',
  cafeteria_manager: 'Cafeteria manager',
  superadmin: 'Platform owner',
  student: 'Student',
  parent: 'Family member',
  system: 'System',
  ai: 'BnexusAI'
});

const STAFF_ACTOR_TYPES = new Set([
  'admin', 'director', 'academics', 'homeroom_teacher', 'subject_teacher',
  'registrar', 'cafeteria_manager'
]);

const ROLE_LABELS = Object.freeze({
  admin: 'Director',
  director: 'Director',
  academics: 'Academic coordinator',
  homeroom_teacher: 'Homeroom teacher',
  subject_teacher: 'Subject teacher',
  registrar: 'Registrar',
  cafeteria_manager: 'Cafeteria manager'
});

// targetTypes whose raw id can itself be a student id, username or internal
// record reference. The event remains inspectable; the identifier does not go
// to the browser.
const SENSITIVE_TARGET_TYPES = new Set([
  'student', 'registration', 'profile', 'parent', 'attendance',
  'bnexusai_request', 'report', 'report_card', 'report_card_print_request',
  'transfer', 'payment', 'meal', 'card', 'exam_session', 'staff'
]);

const R = (label, category, summary, classification = 'change') => ({
  label, category, summary, classification
});

// The vocabulary is intentionally explicit. A new action still renders safely
// (see describeAction), but adding it here is what gives it a precise title and
// category. Keep this sorted by action where practical.
const ACTION_RULES = Object.freeze({
  absence_request: R('Leave or absence requested', 'attendance', 'A leave or absence request was submitted.'),
  academic_year_create: R('Academic year created', 'settings', 'An academic year was added to the school calendar.'),
  academic_year_update: R('Academic year updated', 'settings', 'An academic year in the school calendar was updated.'),
  ai_generate_practice_quiz: R('Practice quiz generated', 'ai', 'BnexusAI generated a practice quiz.'),
  ai_generate_questions: R('Exam questions generated', 'ai', 'BnexusAI generated questions for an examination.'),
  assignment_grade: R('Assignment graded', 'academics', 'An assignment submission was graded.'),
  assignment_publish: R('Assignment published', 'academics', 'An assignment was published to students.'),
  assignment_submit: R('Assignment submitted', 'academics', 'A student submitted an assignment.'),
  attendance_acknowledged: R('Attendance notice acknowledged', 'attendance', 'An attendance notice was acknowledged.'),
  attendance_mark: R('Attendance recorded', 'attendance', 'Attendance was recorded for a class.'),
  attendance_notice_sent: R('Attendance notice sent', 'attendance', 'An attendance notice was sent to a family.'),
  card_issued: R('Student ID card issued', 'students', 'A student ID card was issued.'),
  card_reissued: R('Student ID card reissued', 'students', 'A student ID card was reissued.'),
  card_renewed: R('Student ID card renewed', 'students', 'A student ID card was renewed.'),
  card_replaced: R('Student ID card replaced', 'students', 'A student ID card was replaced.'),
  card_revoked: R('Student ID card revoked', 'students', 'A student ID card was revoked.'),
  card_verified: R('Student ID card verified', 'students', 'A student ID card was verified. This is a read-only check.', 'read'),
  chat_monitor_view: R('Chat monitor viewed', 'read', 'The staff chat monitor was viewed. This is read-only and does not change school records.', 'read'),
  class_create: R('Class created', 'settings', 'A class was added to the school structure.'),
  class_retire: R('Class retired', 'settings', 'A class was retired from the school structure.'),
  class_update: R('Class updated', 'settings', 'A class in the school structure was updated.'),
  classroom_create: R('Classroom created', 'settings', 'A classroom was added.'),
  classroom_retire: R('Classroom retired', 'settings', 'A classroom was retired.'),
  data_export: R('School data exported', 'system', 'A school data export was generated. Exported file contents are not recorded here.', 'read'),
  data_export_failed: R('Data export failed', 'system', 'A school data export could not be generated.', 'denied'),
  department_create: R('Department created', 'settings', 'A school department was created.'),
  department_retire: R('Department retired', 'settings', 'A school department was retired.'),
  director_create: R('Director account created', 'accounts', 'A director account was created.'),
  enrolment_payment_record: R('Enrolment payment recorded', 'students', 'An enrolment payment was recorded.'),
  exam_gateway_generate: R('Exam gateway generated', 'security', 'An exam gateway was generated.'),
  exam_gateway_unlock: R('Exam gateway unlocked', 'security', 'An exam gateway was unlocked.'),
  exam_gateway_unlock_failed: R('Exam gateway unlock failed', 'security', 'An exam gateway unlock attempt was recorded as failed.', 'denied'),
  exam_proctor_flag: R('Exam session flagged', 'security', 'An examination session was flagged for review.'),
  exam_submit: R('Examination submitted', 'academics', 'An examination submission was recorded.'),
  family_report_generate: R('Family progress report generated', 'academics', 'A family progress report was generated. This is a report-read event.', 'read'),
  grade_scale_create: R('Grade scale created', 'settings', 'A grade scale was created.'),
  homeroom_assign: R('Homeroom assigned', 'staff', 'A staff member was assigned to a homeroom.'),
  homeroom_clear: R('Homeroom assignment cleared', 'staff', 'A homeroom assignment was cleared.'),
  mark_bulk_import: R('Marks imported', 'academics', 'Marks were imported in bulk.'),
  meal_served: R('Meal served', 'other', 'A meal service was recorded.'),
  meal_windows_updated: R('Meal windows updated', 'settings', 'The meal-service windows were updated.'),
  oversight_access_update: R('Workspace access updated', 'accounts', 'A staff member\'s workspace access was updated.'),
  payment_settings_update: R('Payment settings updated', 'settings', 'The school\'s payment settings were updated.'),
  platform_settings_update: R('Platform settings updated', 'settings', 'Platform settings were updated.'),
  poll_close: R('Poll closed', 'other', 'A school poll was closed.'),
  poll_delete: R('Poll deleted', 'other', 'A school poll was deleted.'),
  poll_publish: R('Poll published', 'other', 'A school poll was published.'),
  poll_vote: R('Poll vote recorded', 'other', 'A vote was recorded in a school poll.'),
  proctor_report_export: R('Proctoring report exported', 'read', 'An examination proctoring report was exported. This is a read-only event.', 'read'),
  proctor_report_view: R('Proctoring report viewed', 'read', 'An examination proctoring report was viewed. This is read-only and does not change school records.', 'read'),
  profile_update: R('Profile updated', 'accounts', 'A profile was updated. Personal contact details and credentials are not shown here.'),
  question_bank_add: R('Question added to bank', 'academics', 'A question was added to the question bank.'),
  question_bank_import: R('Question bank imported', 'academics', 'Questions were imported into the question bank.'),
  question_bank_save: R('Question bank updated', 'academics', 'The question bank was updated.'),
  question_bank_share: R('Question bank sharing updated', 'academics', 'Question-bank sharing was updated.'),
  registration_approve: R('Student registration approved', 'students', 'A student registration was approved. Account identifiers and family usernames are withheld from this view.'),
  registration_payment_verify: R('Registration payment verified', 'students', 'A registration payment was verified.'),
  registration_reject: R('Student registration rejected', 'students', 'A student registration was rejected.'),
  report_card_draft: R('Report card returned to draft', 'academics', 'A report card was returned to draft.'),
  report_card_generate: R('Report cards generated', 'academics', 'Report cards were generated for a class.'),
  report_card_print: R('Report cards printed', 'academics', 'Report cards were printed. This is a read-only output event.', 'read'),
  report_card_print_approved: R('Report-card print approved', 'academics', 'A report-card print request was approved.'),
  report_card_print_rejected: R('Report-card print rejected', 'academics', 'A report-card print request was rejected.'),
  report_card_print_request: R('Report-card print requested', 'academics', 'A report-card print request was submitted.'),
  report_card_published: R('Report card published', 'academics', 'A report card was published.'),
  resource_edit: R('Learning resource edited', 'academics', 'A learning resource was edited.'),
  resource_share: R('Learning resource sharing updated', 'academics', 'Learning-resource sharing was updated.'),
  school_create: R('School created', 'settings', 'A school was created on the platform.'),
  school_delete: R('School deleted', 'settings', 'A school was deleted from the platform.'),
  school_reactivated: R('School reactivated', 'settings', 'A school was reactivated.'),
  school_request_approved: R('School request approved', 'settings', 'A school request was approved.'),
  school_request_rejected: R('School request rejected', 'settings', 'A school request was rejected.'),
  school_suspended: R('School suspended', 'settings', 'A school was suspended.'),
  semester_create: R('Semester created', 'settings', 'A semester was added to the school calendar.'),
  send_warning: R('Warning issued', 'students', 'A warning was issued.'),
  staff_category_assign: R('Staff category assigned', 'accounts', 'A staff category was assigned to an account.'),
  staff_category_create: R('Staff category created', 'accounts', 'A staff category was created.'),
  staff_category_delete: R('Staff category deleted', 'accounts', 'A staff category was deleted.'),
  staff_category_update: R('Staff category updated', 'accounts', 'A staff category was updated.'),
  student_bulk_import: R('Students imported', 'students', 'Student records were imported in bulk.'),
  student_create: R('Student created', 'students', 'A student record was created.'),
  student_document_delete: R('Student document deleted', 'students', 'A student document was deleted.'),
  student_document_upload: R('Student document uploaded', 'students', 'A student document was uploaded.'),
  student_restore: R('Student restored', 'students', 'A student record was restored.'),
  student_suspend: R('Student suspended', 'students', 'A student record was suspended.'),
  student_transfer: R('Student transfer recorded', 'students', 'A student transfer was recorded.'),
  student_transfer_cancelled: R('Student transfer cancelled', 'students', 'A transfer request was cancelled before completion.'),
  student_transfer_declined: R('Student transfer declined', 'students', 'A student transfer was declined.'),
  student_transfer_document: R('Transfer document uploaded', 'students', 'A supporting document was attached to a transfer.'),
  student_transfer_document_delete: R('Transfer document removed', 'students', 'A supporting document was removed from an active transfer.'),
  student_transfer_failed: R('Transfer processing failed', 'students', 'A receiving enrollment update failed and can be retried.'),
  student_transfer_info_provided: R('Transfer information provided', 'students', 'The sending school answered a request for more information.'),
  student_transfer_info_requested: R('Transfer information requested', 'students', 'The receiving school asked for more information before deciding.'),
  student_transfer_rejected: R('Student transfer rejected', 'students', 'A student transfer was rejected.'),
  student_transfer_released: R('Student transfer released', 'students', 'A student transfer was released.'),
  student_transfer_requested: R('Student transfer requested', 'students', 'A registrar submitted a transfer request for director review.'),
  student_update: R('Student record updated', 'students', 'A student record was updated. Placement changes are shown when the trail recorded them.'),
  teacher_create: R('Staff account created', 'staff', 'A staff account was created.'),
  teacher_delete: R('Staff account deleted', 'staff', 'A staff account was deleted.'),
  teacher_update: R('Staff record updated', 'staff', 'A staff record was updated. Password values are never included; a reset flag may be shown.'),
  term_create: R('Term created', 'settings', 'A term was added to the school calendar.')
});

const ALL_KNOWN_ACTIONS = Object.freeze(Object.keys(ACTION_RULES));
const READ_ACTIONS = Object.freeze(ALL_KNOWN_ACTIONS.filter((a) => ACTION_RULES[a].classification === 'read'));
const DENIED_ACTIONS = Object.freeze(ALL_KNOWN_ACTIONS.filter((a) => ACTION_RULES[a].classification === 'denied'));
const ACTIONS_BY_CATEGORY = (() => {
  const out = {};
  for (const [action, rule] of Object.entries(ACTION_RULES)) {
    (out[rule.category] || (out[rule.category] = [])).push(action);
  }
  return out;
})();

const FIELD_LABELS = Object.freeze({
  academicYear: 'Academic year',
  affected: 'Records affected',
  after: 'After',
  amount: 'Amount',
  assignments: 'Assignments',
  avg: 'Average',
  before: 'Before',
  category: 'Category',
  choices: 'Choices',
  confirmed: 'Confirmed',
  count: 'Count',
  date: 'Date',
  dataset: 'Dataset',
  denied: 'Denied',
  department: 'Department',
  direction: 'Direction',
  failed: 'Failed',
  feedbackProvided: 'Feedback provided',
  fields: 'Changed fields',
  filename: 'File',
  format: 'Format',
  fullName: 'Name',
  gradeLevel: 'Grade level',
  higherExamCreator: 'Higher exam creator',
  imported: 'Imported',
  isAutoSubmit: 'Auto-submitted',
  late: 'Late',
  level: 'Level',
  maxScore: 'Maximum score',
  mode: 'Mode',
  name: 'Name',
  permissions: 'Permissions',
  placement: 'Placement',
  placementChanged: 'Placement fields',
  reason: 'Reason',
  records: 'Records',
  returned: 'Returned',
  role: 'Role',
  rows: 'Rows',
  scope: 'Scope',
  score: 'Score',
  section: 'Section',
  semester: 'Semester',
  sessions: 'Sessions',
  skipped: 'Skipped',
  status: 'Status',
  summary: 'Recorded summary',
  title: 'Title',
  totalEvents: 'Total events',
  types: 'Event types',
  updated: 'Updated',
  workspace: 'Workspace'
});

const BLOCKED_DETAIL_KEY = /(password|passwd|passcode|hash|salt|token|secret|api[_-]?key|authorization|cookie|session|credential|otp|pin|studentid|student_id|parentusername|parent_username|username|user_name|email|phone|address|dateofbirth|date_of_birth|dob|guardian|reference|receipt|sha256|phash|request|prompt|conversation|message|content|ipaddress|ip_address|useragent|user_agent)/i;
const ID_DETAIL_KEY = /(^id$|Id$|ID$|_id$)/;

function humanizeAction(action) {
  const text = String(action || '')
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return 'Unrecognised activity';
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function inferClassification(action, actorType) {
  const raw = String(action || '');
  if (/\.denied$/i.test(raw) || /_failed$/i.test(raw)) return 'denied';
  if (/(^|[._])(view|export)$/i.test(raw)) return 'read';
  if (/^bnexusai\./i.test(raw)) return 'read';
  if (actorType === 'system' && !raw) return 'system';
  return 'change';
}

function describeAiAction(action, details) {
  const denied = /\.denied$/i.test(action) || details?.denied === true;
  const confirmed = /\.confirmed$/i.test(action) || details?.confirmed === true;
  const affected = Number(details?.affected) || 0;
  const classification = denied ? 'denied' : (confirmed || affected > 0 ? 'change' : 'read');
  const label = denied
    ? 'BnexusAI request denied'
    : classification === 'change'
      ? 'BnexusAI action completed'
      : 'BnexusAI information request';
  const summary = denied
    ? 'BnexusAI refused the request under the signed-in user\'s permission rules. No school records were changed.'
    : classification === 'change'
      ? `A confirmed BnexusAI action affected ${affected || 'no'} school record${affected === 1 ? '' : 's'}.`
      : 'BnexusAI answered an information request. No school records were changed. Conversation content is not exposed here.';
  return { label, category: 'ai', categoryLabel: CATEGORY_LABELS.ai, classification, summary };
}

function describeAction(action, actorType, details = {}) {
  const raw = String(action || '');
  if (/^bnexusai\./i.test(raw)) return describeAiAction(raw, details);
  const rule = ACTION_RULES[raw];
  if (rule) {
    return {
      label: rule.label,
      category: rule.category,
      categoryLabel: CATEGORY_LABELS[rule.category] || CATEGORY_LABELS.other,
      classification: rule.classification,
      summary: rule.summary
    };
  }

  const classification = inferClassification(raw, actorType);
  const category = actorType === 'ai'
    ? 'ai'
    : actorType === 'system'
      ? 'system'
      : 'other';
  const summary = classification === 'read'
    ? 'A read-only event was recorded. It does not change school records.'
    : classification === 'denied'
      ? 'The audit trail recorded this action as denied or failed.'
      : 'The audit trail recorded this event, but no further description is available for this event type.';
  return {
    label: humanizeAction(raw),
    category,
    categoryLabel: CATEGORY_LABELS[category],
    classification,
    summary
  };
}

function labelForField(key) {
  if (FIELD_LABELS[key]) return FIELD_LABELS[key];
  const text = String(key || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : 'Value';
}

function displayValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    if (!value.length) return '—';
    return value.map((item) => displayValue(item)).join(', ');
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value).slice(0, 10);
    if (!entries.length) return '—';
    return entries
      .map(([key, nested]) => `${labelForField(key)}: ${displayValue(nested)}`)
      .join(' · ');
  }
  return String(value);
}

function sanitizeValue(value, depth = 0) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value.slice(0, 500);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (depth >= 5) return '[nested value omitted]';
  if (Array.isArray(value)) {
    return value.slice(0, 20)
      .map((item) => sanitizeValue(item, depth + 1))
      .filter((item) => item !== null);
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [key, nested] of Object.entries(value).slice(0, 40)) {
      if (BLOCKED_DETAIL_KEY.test(key) || ID_DETAIL_KEY.test(key)) continue;
      const safe = sanitizeValue(nested, depth + 1);
      if (safe !== null) out[key] = safe;
    }
    return out;
  }
  return null;
}

function redactDetails(details) {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return {};
  const passwordReset = !!(details.password && typeof details.password === 'object' && details.password.reset === true);
  const safe = sanitizeValue(details, 0);
  if (!safe || typeof safe !== 'object' || Array.isArray(safe)) return {};
  if (passwordReset) safe.passwordReset = true;
  return safe;
}

function flattenDetails(details, prefix = '', rows = [], depth = 0) {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return rows;
  for (const [key, value] of Object.entries(details)) {
    if (rows.length >= 24) break;
    if (key === 'passwordReset') continue;
    const nextPrefix = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date) && depth < 2) {
      flattenDetails(value, nextPrefix, rows, depth + 1);
    } else {
      rows.push({ key: nextPrefix, label: labelForField(nextPrefix), value: displayValue(value) });
    }
  }
  return rows;
}

function extractChanges(details) {
  if (!details || typeof details !== 'object') return [];
  const changes = [];

  const placement = details.placement;
  if (placement && typeof placement === 'object' && placement.before && placement.after) {
    const before = placement.before;
    const after = placement.after;
    const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
    for (const key of keys) {
      const from = before ? before[key] : undefined;
      const to = after ? after[key] : undefined;
      if (JSON.stringify(from) === JSON.stringify(to)) continue;
      changes.push({ field: labelForField(key), before: displayValue(from), after: displayValue(to) });
    }
  }

  for (const [key, value] of Object.entries(details)) {
    if (key === 'placement' || key === 'passwordReset') continue;
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    if (!Object.prototype.hasOwnProperty.call(value, 'from') || !Object.prototype.hasOwnProperty.call(value, 'to')) continue;
    if (JSON.stringify(value.from) === JSON.stringify(value.to)) continue;
    changes.push({ field: labelForField(key), before: displayValue(value.from), after: displayValue(value.to) });
  }
  return changes.slice(0, 24);
}

function detailFieldsFor(details) {
  const fields = flattenDetails(details);
  if (details && details.passwordReset) {
    fields.unshift({ key: 'passwordReset', label: 'Password reset', value: 'Reset recorded' });
  }
  return fields.slice(0, 24);
}

function safeTargetId(targetType, targetId) {
  if (!targetId || SENSITIVE_TARGET_TYPES.has(String(targetType || ''))) return '';
  return String(targetId);
}

function actorNameFor(actorType, resolvedName) {
  if (resolvedName) return resolvedName;
  if (STAFF_ACTOR_TYPES.has(actorType)) return 'Former staff account';
  if (actorType === 'ai') return 'BnexusAI';
  if (actorType === 'system') return 'EduProject system';
  if (actorType === 'student') return 'Student';
  if (actorType === 'parent') return 'Family member';
  if (actorType === 'superadmin') return 'Platform owner';
  return 'Unrecognised actor';
}

function targetLabelFor(targetType) {
  return TARGET_LABELS[targetType] || (targetType ? humanizeAction(targetType) : 'No recorded target');
}

function serializeAuditEntry(entry, { actorName, actorRole, targetName } = {}) {
  const action = String(entry.action || '');
  const actorType = String(entry.actorType || 'system');
  const targetType = String(entry.targetType || '');
  const details = redactDetails(entry.details);
  const described = describeAction(action, actorType, details);
  return {
    _id: String(entry._id || ''),
    schoolId: entry.schoolId ? String(entry.schoolId) : '',
    createdAt: entry.createdAt,
    action,
    actionLabel: described.label,
    category: described.category,
    categoryLabel: described.categoryLabel,
    classification: described.classification,
    summary: described.summary,
    actorType,
    actorName: actorNameFor(actorType, actorName),
    actorRole: STAFF_ACTOR_TYPES.has(actorType) ? (actorRole || '') : '',
    targetType,
    targetLabel: targetLabelFor(targetType),
    targetName: targetName || '',
    targetId: safeTargetId(targetType, entry.targetId),
    details,
    detailFields: detailFieldsFor(details),
    changes: extractChanges(details),
    passwordReset: !!(details && details.passwordReset)
  };
}

function searchActionNames(query) {
  const q = String(query || '').toLowerCase();
  if (!q) return [];
  return ALL_KNOWN_ACTIONS.filter((action) => {
    const rule = ACTION_RULES[action];
    return action.toLowerCase().includes(q)
      || rule.label.toLowerCase().includes(q)
      || (CATEGORY_LABELS[rule.category] || '').toLowerCase().includes(q);
  });
}

function searchTargetTypes(query) {
  const q = String(query || '').toLowerCase();
  if (!q) return [];
  return Object.keys(TARGET_LABELS).filter((type) => (
    type.toLowerCase().includes(q)
    || TARGET_LABELS[type].toLowerCase().includes(q)
  ));
}

function searchActorTypes(query) {
  const q = String(query || '').toLowerCase();
  if (!q) return [];
  return Object.keys(ACTOR_TYPE_LABELS).filter((type) => (
    type.toLowerCase().includes(q)
    || ACTOR_TYPE_LABELS[type].toLowerCase().includes(q)
  ));
}

function categoryCondition(category) {
  if (!CATEGORY_LABELS[category]) return null;
  if (category === 'ai') {
    return { $or: [{ action: { $in: ACTIONS_BY_CATEGORY.ai || [] } }, { action: /^bnexusai\./ }, { actorType: 'ai' }] };
  }
  if (category === 'read') {
    // Category facets are grouped by the action's described category. Keep this
    // filter on the same definition so a category count can never promise more
    // rows than the category actually returns. The "Read activity" tab uses
    // classification=read and still covers every read-only action.
    return { action: { $in: ACTIONS_BY_CATEGORY.read || [] } };
  }
  if (category === 'system') {
    return {
      $or: [
        { action: { $in: ACTIONS_BY_CATEGORY.system || [] } },
        { actorType: 'system', action: { $nin: ALL_KNOWN_ACTIONS } }
      ]
    };
  }
  if (category === 'other') {
    return {
      $or: [
        { action: { $in: ACTIONS_BY_CATEGORY.other || [] } },
        {
          $and: [
            { action: { $nin: ALL_KNOWN_ACTIONS } },
            { action: { $not: /^bnexusai\./ } },
            { actorType: { $nin: ['ai', 'system'] } }
          ]
        }
      ]
    };
  }
  return { action: { $in: ACTIONS_BY_CATEGORY[category] || [] } };
}

function deniedCondition() {
  return {
    $or: [
      { action: { $in: DENIED_ACTIONS } },
      { action: /\.denied$/ },
      { action: /_failed$/ }
    ]
  };
}

function readCondition() {
  return {
    $or: [
      { action: { $in: READ_ACTIONS } },
      { action: /(^|[._])(view|export)$/ },
      {
        $and: [
          { action: /^bnexusai\./ },
          { action: { $not: /\.(denied|confirmed)$/ } },
          { $or: [{ 'details.affected': { $lte: 0 } }, { 'details.affected': { $exists: false } }] }
        ]
      }
    ]
  };
}

function changeCondition() {
  return {
    $and: [
      { action: { $nin: [...READ_ACTIONS, ...DENIED_ACTIONS] } },
      { action: { $not: /(^|[._])(view|export)$/ } },
      { action: { $not: /(\.denied|_failed)$/ } },
      {
        $or: [
          { action: { $not: /^bnexusai\./ } },
          { action: /\.confirmed$/ },
          { 'details.affected': { $gt: 0 } }
        ]
      }
    ]
  };
}

function classificationCondition(classification) {
  if (!classification || classification === 'all') return null;
  if (classification === 'read') return readCondition();
  if (classification === 'denied') return deniedCondition();
  if (classification === 'change') return changeCondition();
  return null;
}

module.exports = {
  ACTION_RULES,
  ACTOR_TYPE_LABELS,
  ALL_KNOWN_ACTIONS,
  CATEGORY_LABELS,
  ROLE_LABELS,
  STAFF_ACTOR_TYPES,
  TARGET_LABELS,
  categoryCondition,
  classificationCondition,
  describeAction,
  displayValue,
  humanizeAction,
  labelForField,
  readCondition,
  deniedCondition,
  changeCondition,
  searchActionNames,
  searchActorTypes,
  searchTargetTypes,
  serializeAuditEntry,
  targetLabelFor
};
