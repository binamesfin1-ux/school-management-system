'use strict';

// School Data Export Center: the single, server-owned definition of what a
// Director may export.
//
// Why this module exists: the two legacy export endpoints each hand-built a
// CSV. Extending that pattern to a catalogue of exports would scatter the
// school boundary, the field allowlist and the redaction rules across dozens
// of routes, and the first forgotten `schoolId` would leak another school's
// records. Instead every dataset lives here as data:
//
//   * a per-dataset Mongo filter (always school-scoped by the shared builder),
//   * an explicit field allowlist with human labels and import flags,
//   * which filters genuinely apply to it,
//   * an async row iterator and an exact count.
//
// The route layer owns authentication, permission checks, request validation
// and the HTTP response. This module never touches `req`/`res`, so it is easy
// to unit-test and impossible to call without a school id.
//
// Privacy: no dataset ever exposes passwords, hashes, tokens or secrets. The
// activity dataset reuses the audit centre's redaction, so the same rules that
// protect the Activity Log protect its export.

const mongoose = require('mongoose');
const {
  Student, Mark, Subject, Exam, ExamSession, Attendance, BehaviorEvent,
  Admin, TeacherAssignment, Class: ClassModel, Registration, StudentCard,
  ReportCard, AuditLog, AcademicYear, StaffCategory, TransferRequest
} = require('../models');
const {
  TRANSFER_STATUSES, STATUS_LABELS, reasonLabel
} = require('./transferCenter');
const {
  serializeAuditEntry, classifyForFilter, CATEGORY_LABELS
} = (() => {
  const center = require('./auditCenter');
  return {
    serializeAuditEntry: center.serializeAuditEntry,
    // The audit centre exposes classification *conditions*, not a classifier;
    // build a tiny wrapper so the activity dataset can offer a readable filter.
    classifyForFilter: (value) => center.classificationCondition(value),
    CATEGORY_LABELS: center.CATEGORY_LABELS
  };
})();

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

const MAX_XLSX_ROWS = 100000;

function str(value) {
  return value === null || value === undefined ? '' : String(value);
}

function isoDate(value) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

function isoDateOnly(value) {
  const iso = isoDate(value);
  return iso ? iso.slice(0, 10) : '';
}

// Calendar dates stored as local midnight must not shift to the previous day
// when rendered in UTC. Used for date-only fields such as an effective date.
function calendarDateOnly(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function fullName(record) {
  if (!record) return '';
  if (record.firstName || record.lastName) {
    return `${record.firstName || ''} ${record.lastName || ''}`.trim();
  }
  return str(record.fullName || record.name || '');
}

function yesNo(value) {
  return value ? 'Yes' : 'No';
}

function humanize(value) {
  return str(value)
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function addressText(address) {
  if (!address || typeof address !== 'object') return '';
  return [
    address.line1, address.line2, address.street, address.city,
    address.state, address.region, address.postalCode, address.country
  ].map((part) => str(part).trim()).filter(Boolean).join(', ');
}

function contactsText(contacts) {
  if (!Array.isArray(contacts)) return '';
  return contacts
    .map((c) => [str(c.name), str(c.relationship), str(c.phone)]
      .filter(Boolean).join(' '))
    .filter(Boolean)
    .join(' | ');
}

// Strong, dependency-free CSV escaping. Leading = or @ (and tab/CR) are the
// classic spreadsheet formula-injection vectors, so they are prefixed with a
// single quote. `+` and `-` are deliberately left alone: phone numbers it would
// corrupt are far more common than a `+`-leading formula, and a leading `-` is
// almost always a number.
function csvCell(value) {
  let s = value === null || value === undefined ? '' : String(value);
  if (/^[=@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r\t]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const CSV_BOM = String.fromCharCode(0xfeff);

function buildCsv(columns, rows) {
  const lines = [columns.map((c) => csvCell(c.header)).join(',')];
  for (const row of rows) {
    lines.push(row.map((cell) => csvCell(cell)).join(','));
  }
  return CSV_BOM + lines.join('\r\n');
}

function buildJson(columns, rows) {
  const payload = {
    exportedAt: new Date().toISOString(),
    columns: columns.map((c) => ({ key: c.key, label: c.label })),
    records: rows.map((row) => {
      const record = {};
      columns.forEach((col, i) => { record[col.key] = row[i]; });
      return record;
    })
  };
  return JSON.stringify(payload, null, 2);
}

function buildCsvStreamHeader(columns) {
  return CSV_BOM + columns.map((c) => csvCell(c.header)).join(',') + '\r\n';
}

function csvRow(row) {
  return row.map((cell) => csvCell(cell)).join(',') + '\r\n';
}

// ---------------------------------------------------------------------------
// Dataset vocabulary
// ---------------------------------------------------------------------------

const CATEGORY_DEFS = [
  { key: 'students', label: 'Students & Admissions', icon: 'users', description: 'Enrolment, contact and admission records.' },
  { key: 'academics', label: 'Academics & Marks', icon: 'grad', description: 'Marks, results and report-card data.' },
  { key: 'attendance', label: 'Attendance', icon: 'clipboardList', description: 'Daily registers and calculated summaries.' },
  { key: 'staff', label: 'Staff & Assignments', icon: 'briefcase', description: 'Staff directory and teaching assignments.' },
  { key: 'setup', label: 'Classes, Subjects & Setup', icon: 'layers', description: 'Class catalogue, subjects and structure.' },
  { key: 'exams', label: 'Exams & Assessments', icon: 'fileText', description: 'Exam definitions and sitting results.' },
  { key: 'operations', label: 'School Operations', icon: 'activity', description: 'Behaviour, ID cards and activity records.' }
];

const FORMATS = [
  {
    key: 'csv', label: 'CSV', extension: 'csv', mime: 'text/csv; charset=utf-8',
    description: 'Best for spreadsheets and for files that import back into EduProject.'
  },
  {
    key: 'xlsx', label: 'Excel workbook', extension: 'xlsx',
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    description: 'Sortable, filterable workbook. A reporting format, not an import file.'
  },
  {
    key: 'json', label: 'JSON', extension: 'json', mime: 'application/json; charset=utf-8',
    description: 'Structured data with a defined schema. A reporting format, not an import file.'
  }
];

// Field groups keep the field picker readable.
const GROUP_LABELS = {
  identity: 'Identity',
  placement: 'Class & placement',
  contact: 'Contact',
  guardian: 'Parent / guardian',
  enrolment: 'Enrolment',
  wellbeing: 'Wellbeing',
  academic: 'Academic record',
  attendance: 'Attendance',
  record: 'Record',
  staff: 'Staff',
  assignment: 'Assignment',
  exam: 'Examination',
  session: 'Sitting',
  card: 'Card',
  audit: 'Activity'
};

// Build a field definition. `header` defaults to the human label; import
// datasets override it with the exact header its importer recognises.
function F(key, label, group, extra = {}) {
  return { key, label, header: extra.header || label, group, default: extra.default !== false, ...extra };
}

// ---------------------------------------------------------------------------
// Query helpers
// ---------------------------------------------------------------------------

// Every dataset is school-scoped here and nowhere else, so a new dataset cannot
// forget it.
function baseFilter(ctx) {
  return { schoolId: ctx.schoolObjectId };
}

async function studentScopeCondition(ctx, { search = false } = {}) {
  const hasSearch = search && !!ctx.filters.search;
  const needsScope = ctx.filters.grades.length || ctx.filters.sections.length || hasSearch;
  if (!needsScope) return null;
  const query = { schoolId: ctx.schoolObjectId };
  if (ctx.filters.grades.length) query.grade = { $in: ctx.filters.grades };
  if (ctx.filters.sections.length) query.section = { $in: ctx.filters.sections };
  if (hasSearch) {
    const rx = new RegExp(ctx.filters.searchSafe, 'i');
    query.$or = [{ firstName: rx }, { lastName: rx }, { studentId: rx }];
  }
  const students = await Student.find(query).select('studentId').lean();
  return { studentId: { $in: students.map((s) => s.studentId) } };
}

function yearCondition(ctx, field) {
  const year = ctx.filters.academicYear;
  if (!field || !year || year === 'all') return null;
  const value = year === 'current' ? ctx.resolvedYearName : year;
  if (!value) return null;
  return { [field]: value };
}

function dateCondition(ctx, field) {
  if (!field) return null;
  const { from, to } = ctx.filters;
  if (!from && !to) return null;
  const range = {};
  if (from) range.$gte = from;
  if (to) range.$lte = to;
  return { [field]: range };
}

function searchCondition(ctx, fields) {
  const q = ctx.filters.search;
  if (!q || !fields || !fields.length) return null;
  const rx = new RegExp(ctx.filters.searchSafe, 'i');
  return { $or: fields.map((field) => ({ [field]: rx })) };
}

// (Text search is folded into studentScopeCondition so a grade filter and a
// text search apply together instead of one silently winning.)

// ---------------------------------------------------------------------------
// Dataset definitions
// ---------------------------------------------------------------------------

const DATASETS = [];

function register(dataset) {
  DATASETS.push(dataset);
}

// -- Students ---------------------------------------------------------------

register({
  key: 'students',
  label: 'Student records',
  category: 'students',
  icon: 'users',
  description: 'The full student roster with class placement and enrolment fields. Import-compatible CSV.',
  importCompatible: true,
  importNote: 'CSV files from this dataset import through the Import CSV button on the Students page.',
  formats: ['csv', 'xlsx', 'json'],
  supports: ['academicYear', 'grades', 'sections', 'statuses', 'search'],
  statusOptions: [
    { value: 'active', label: 'Active' },
    { value: 'graduated', label: 'Graduated' },
    { value: 'transferred', label: 'Transferred' },
    { value: 'withdrawn', label: 'Withdrawn' },
    { value: 'suspended', label: 'Suspended' },
    { value: 'inactive', label: 'Inactive' }
  ],
  quick: true,
  fields: [
    F('studentId', 'Student ID', 'identity', { requiredImport: true, importCritical: true }),
    F('firstName', 'First name', 'identity', { header: 'First', requiredImport: true, importCritical: true }),
    F('lastName', 'Last name', 'identity', { header: 'Last', requiredImport: true, importCritical: true }),
    F('grade', 'Grade', 'placement', { requiredImport: true, importCritical: true, numeric: true }),
    F('section', 'Section', 'placement', { header: 'Section', importCritical: true }),
    F('stream', 'Stream', 'placement', { importCritical: true }),
    F('academicYear', 'Academic year', 'placement', { header: 'Acad Year', importCritical: true }),
    F('registeredAt', 'Registered at', 'enrolment', { header: 'Registered At' }),
    F('status', 'Status', 'enrolment', { default: false }),
    F('sex', 'Sex', 'identity', { default: false }),
    F('age', 'Age', 'identity', { default: false, numeric: true }),
    F('email', 'Student email', 'contact', { default: false }),
    F('phone', 'Student phone', 'contact', { default: false }),
    F('guardianName', 'Guardian name', 'guardian', { default: false }),
    F('guardianPhone', 'Guardian phone', 'guardian', { default: false }),
    F('guardianEmail', 'Guardian email', 'guardian', { default: false }),
    F('admissionDate', 'Admission date', 'enrolment', { default: false }),
    F('admittedGrade', 'Admitted grade', 'enrolment', { default: false, numeric: true }),
    F('address', 'Home address', 'contact', { default: false }),
    F('emergencyContacts', 'Emergency contacts', 'contact', { default: false }),
    F('allergies', 'Allergies', 'wellbeing', { default: false }),
    F('diet', 'Diet', 'wellbeing', { default: false })
  ],
  async buildFilter(ctx) {
    const filter = { ...baseFilter(ctx) };
    const year = yearCondition(ctx, 'academicYear');
    if (year) Object.assign(filter, year);
    if (ctx.filters.grades.length) filter.grade = { $in: ctx.filters.grades };
    if (ctx.filters.sections.length) filter.section = { $in: ctx.filters.sections };
    if (ctx.filters.statuses.length) filter.status = { $in: ctx.filters.statuses };
    const search = searchCondition(ctx, ['firstName', 'lastName', 'studentId', 'email', 'phone']);
    if (search) Object.assign(filter, search);
    return filter;
  },
  sort: { grade: 1, section: 1, firstName: 1, lastName: 1 },
  map(doc) {
    return {
      studentId: str(doc.studentId),
      firstName: str(doc.firstName),
      lastName: str(doc.lastName),
      grade: doc.grade,
      section: str(doc.section),
      stream: str(doc.stream),
      academicYear: str(doc.academicYear),
      registeredAt: isoDate(doc.createdAt || (doc._id && doc._id.getTimestamp && doc._id.getTimestamp())),
      status: humanize(doc.status),
      sex: doc.sex === 'F' ? 'Female' : doc.sex === 'M' ? 'Male' : str(doc.sex),
      age: doc.age,
      email: str(doc.email),
      phone: str(doc.phone),
      guardianName: str(doc.guardianName),
      guardianPhone: str(doc.guardianPhone),
      guardianEmail: str(doc.guardianEmail),
      admissionDate: isoDateOnly(doc.admissionDate),
      admittedGrade: doc.admittedGrade,
      address: addressText(doc.address),
      emergencyContacts: contactsText(doc.emergencyContacts),
      allergies: Array.isArray(doc.allergies) ? doc.allergies.join(', ') : str(doc.allergies),
      diet: str(doc.diet)
    };
  },
  model: Student
});

// -- Student contacts (authorized sensitive view) ---------------------------

register({
  key: 'student-contacts',
  label: 'Student contact & guardian details',
  category: 'students',
  icon: 'phone',
  description: 'Contact details, home address, guardian and emergency information. Sensitive — director-authorized.',
  importCompatible: false,
  importNote: 'Reporting export. Contact and guardian columns are not part of the student importer.',
  formats: ['csv', 'xlsx', 'json'],
  supports: ['academicYear', 'grades', 'sections', 'statuses', 'search'],
  statusOptions: [
    { value: 'active', label: 'Active' },
    { value: 'graduated', label: 'Graduated' },
    { value: 'transferred', label: 'Transferred' },
    { value: 'withdrawn', label: 'Withdrawn' },
    { value: 'suspended', label: 'Suspended' },
    { value: 'inactive', label: 'Inactive' }
  ],
  fields: [
    F('studentId', 'Student ID', 'identity'),
    F('firstName', 'First name', 'identity'),
    F('lastName', 'Last name', 'identity'),
    F('grade', 'Grade', 'placement', { numeric: true }),
    F('section', 'Section', 'placement'),
    F('phone', 'Student phone', 'contact'),
    F('email', 'Student email', 'contact'),
    F('address', 'Home address', 'contact'),
    F('guardianName', 'Guardian name', 'guardian'),
    F('guardianPhone', 'Guardian phone', 'guardian'),
    F('guardianEmail', 'Guardian email', 'guardian'),
    F('emergencyContacts', 'Emergency contacts', 'guardian'),
    F('allergies', 'Allergies', 'wellbeing', { default: false }),
    F('medicalNotes', 'Medical notes', 'wellbeing', { default: false })
  ],
  async buildFilter(ctx) {
    const filter = { ...baseFilter(ctx) };
    const year = yearCondition(ctx, 'academicYear');
    if (year) Object.assign(filter, year);
    if (ctx.filters.grades.length) filter.grade = { $in: ctx.filters.grades };
    if (ctx.filters.sections.length) filter.section = { $in: ctx.filters.sections };
    if (ctx.filters.statuses.length) filter.status = { $in: ctx.filters.statuses };
    const search = searchCondition(ctx, ['firstName', 'lastName', 'studentId', 'guardianName']);
    if (search) Object.assign(filter, search);
    return filter;
  },
  sort: { grade: 1, section: 1, firstName: 1 },
  map(doc) {
    return {
      studentId: str(doc.studentId),
      firstName: str(doc.firstName),
      lastName: str(doc.lastName),
      grade: doc.grade,
      section: str(doc.section),
      phone: str(doc.phone),
      email: str(doc.email),
      address: addressText(doc.address),
      guardianName: str(doc.guardianName),
      guardianPhone: str(doc.guardianPhone),
      guardianEmail: str(doc.guardianEmail),
      emergencyContacts: contactsText(doc.emergencyContacts),
      allergies: Array.isArray(doc.allergies) ? doc.allergies.join(', ') : '',
      medicalNotes: doc.medicalInfo ? [doc.medicalInfo.medications, doc.medicalInfo.conditions, doc.medicalInfo.bloodType].map(str).filter(Boolean).join(' | ') : ''
    };
  },
  model: Student
});

// -- Admissions (registrations) --------------------------------------------

register({
  key: 'admissions',
  label: 'Admission applications',
  category: 'students',
  icon: 'clipboard',
  description: 'Registration-wizard applications with their review and payment status.',
  importCompatible: false,
  importNote: 'Reporting export. Applications are approved from the registrar workspace, not re-imported.',
  formats: ['csv', 'xlsx', 'json'],
  supports: ['academicYear', 'grades', 'statuses', 'dates', 'search'],
  statusOptions: [
    { value: 'incomplete', label: 'Incomplete' },
    { value: 'pending', label: 'Pending review' },
    { value: 'approved', label: 'Approved' },
    { value: 'rejected', label: 'Rejected' }
  ],
  fields: [
    F('applicantName', 'Applicant name', 'identity'),
    F('grade', 'Applied grade', 'placement', { numeric: true }),
    F('section', 'Section', 'placement'),
    F('stream', 'Stream', 'placement'),
    F('academicYear', 'Academic year', 'placement'),
    F('status', 'Status', 'record'),
    F('paymentStatus', 'Payment', 'record'),
    F('submittedAt', 'Submitted at', 'record'),
    F('reviewedAt', 'Reviewed at', 'record', { default: false }),
    F('reviewedBy', 'Reviewed by', 'record', { default: false }),
    F('rejectionReason', 'Rejection reason', 'record', { default: false }),
    F('parentName', 'Parent / guardian', 'guardian', { default: false }),
    F('parentPhone', 'Guardian phone', 'guardian', { default: false }),
    F('parentEmail', 'Guardian email', 'guardian', { default: false })
  ],
  async buildFilter(ctx) {
    const filter = { ...baseFilter(ctx) };
    const year = yearCondition(ctx, 'academicYear');
    if (year) Object.assign(filter, year);
    if (ctx.filters.grades.length) filter.grade = { $in: ctx.filters.grades };
    if (ctx.filters.statuses.length) filter.status = { $in: ctx.filters.statuses };
    const dates = dateCondition(ctx, 'createdAt');
    if (dates) Object.assign(filter, dates);
    const q = ctx.filters.search;
    if (q) {
      const rx = new RegExp(ctx.filters.searchSafe, 'i');
      filter.$or = [{ 'studentInfo.fullName': rx }, { 'parentInfo.fullName': rx }];
    }
    return filter;
  },
  sort: { createdAt: -1 },
  map(doc) {
    const payment = doc.payment || {};
    const paymentStatus = payment.verified ? 'Verified' : (payment.paid ? 'Paid (unverified)' : (payment.required ? 'Required' : 'Not required'));
    return {
      applicantName: str(doc.studentInfo && doc.studentInfo.fullName),
      grade: doc.grade,
      section: str(doc.section),
      stream: str(doc.stream),
      academicYear: str(doc.academicYear),
      status: humanize(doc.status),
      paymentStatus,
      submittedAt: isoDate(doc.createdAt),
      reviewedAt: isoDate(doc.reviewedAt),
      reviewedBy: str(doc.reviewedBy),
      rejectionReason: str(doc.rejectionReason),
      parentName: str(doc.parentInfo && doc.parentInfo.fullName),
      parentPhone: str(doc.parentInfo && doc.parentInfo.phone),
      parentEmail: str(doc.parentInfo && doc.parentInfo.email)
    };
  },
  model: Registration
});

// -- Marks ------------------------------------------------------------------

register({
  key: 'marks',
  label: 'Recorded marks',
  category: 'academics',
  icon: 'award',
  description: 'Every recorded subject mark with source and semester. Import-compatible CSV.',
  importCompatible: true,
  importNote: 'CSV files from this dataset import through Import CSV on the Marks Entry page.',
  formats: ['csv', 'xlsx', 'json'],
  supports: ['academicYear', 'grades', 'sections', 'subjects', 'semesters', 'search'],
  quick: true,
  fields: [
    F('studentId', 'Student ID', 'identity', { requiredImport: true, importCritical: true }),
    F('name', 'Name', 'identity', { header: 'Name', importCritical: true }),
    F('grade', 'Grade', 'placement', { header: 'Grade', importCritical: true, numeric: true }),
    F('section', 'Section', 'placement', { header: 'Section', importCritical: true }),
    F('subject', 'Subject', 'academic', { requiredImport: true, importCritical: true }),
    F('score', 'Score', 'academic', { requiredImport: true, importCritical: true, numeric: true }),
    F('semester', 'Semester', 'academic', { requiredImport: true, importCritical: true, numeric: true }),
    F('academicYear', 'Academic year', 'academic', { header: 'Acad Year', importCritical: true }),
    F('source', 'Source', 'academic', { header: 'Source', importCritical: true }),
    F('manualScore', 'Manual score', 'academic', { default: false, numeric: true }),
    F('examScore', 'Exam score', 'academic', { default: false, numeric: true })
  ],
  async buildFilter(ctx) {
    const filter = { ...baseFilter(ctx) };
    const year = yearCondition(ctx, 'academicYear');
    if (year) Object.assign(filter, year);
    if (ctx.filters.semesters.length) filter.semester = { $in: ctx.filters.semesters };
    if (ctx.filters.subjects.length) filter.subjectId = { $in: ctx.filters.subjects.map(toObjectId) };
    const scope = await studentScopeCondition(ctx, { search: true });
    if (scope) Object.assign(filter, scope);
    return filter;
  },
  sort: { academicYear: -1, semester: 1, studentId: 1 },
  async iterate(ctx, filter, limit) {
    const marks = await Mark.find(filter).sort(this.sort).limit(limit || 0).lean();
    const subjectIds = [...new Set(marks.map((m) => str(m.subjectId)).filter(Boolean))];
    const studentIds = [...new Set(marks.map((m) => str(m.studentId)).filter(Boolean))];
    const [subjects, students] = await Promise.all([
      subjectIds.length ? Subject.find({ _id: { $in: subjectIds }, schoolId: ctx.schoolObjectId }).lean() : [],
      studentIds.length ? Student.find({ schoolId: ctx.schoolObjectId, studentId: { $in: studentIds } }).select('studentId firstName lastName grade section').lean() : []
    ]);
    const subjectById = new Map(subjects.map((s) => [str(s._id), s]));
    const studentById = new Map(students.map((s) => [str(s.studentId), s]));
    const rows = marks.map((m) => {
      const s = studentById.get(str(m.studentId));
      const subject = subjectById.get(str(m.subjectId));
      return {
        studentId: str(m.studentId),
        name: s ? fullName(s) : '',
        grade: s ? s.grade : '',
        section: s ? str(s.section) : '',
        subject: subject ? str(subject.name) : '',
        score: m.score === null || m.score === undefined ? '' : m.score,
        semester: m.semester,
        academicYear: str(m.academicYear),
        source: str(m.scoreSource),
        manualScore: m.manualScore === null || m.manualScore === undefined ? '' : m.manualScore,
        examScore: m.examScore === null || m.examScore === undefined ? '' : m.examScore
      };
    });
    return rows;
  }
});

// -- Report cards -----------------------------------------------------------

register({
  key: 'report-cards',
  label: 'Report-card summaries',
  category: 'academics',
  icon: 'fileText',
  description: 'One row per student per academic year: averages, rank and attendance summary.',
  importCompatible: false,
  importNote: 'Reporting export. Report cards are generated in the Report Cards workspace.',
  formats: ['csv', 'xlsx', 'json'],
  supports: ['academicYear', 'grades', 'sections', 'statuses'],
  statusOptions: [
    { value: 'draft', label: 'Draft' },
    { value: 'published', label: 'Published' }
  ],
  fields: [
    F('studentId', 'Student ID', 'identity'),
    F('studentName', 'Student name', 'identity'),
    F('grade', 'Grade', 'placement', { numeric: true }),
    F('section', 'Section', 'placement'),
    F('stream', 'Stream', 'placement'),
    F('academicYear', 'Academic year', 'academic'),
    F('overallAverage', 'Overall average', 'academic', { numeric: true }),
    F('eesAverage', 'Decisive average', 'academic', { numeric: true, default: false }),
    F('evaluationAverage', 'Evaluation average', 'academic', { numeric: true, default: false }),
    F('rank', 'Rank', 'academic', { numeric: true }),
    F('result', 'Result', 'academic'),
    F('attendanceRate', 'Attendance rate', 'attendance', { numeric: true }),
    F('attendancePresent', 'Days present', 'attendance', { numeric: true, default: false }),
    F('attendanceAbsent', 'Days absent', 'attendance', { numeric: true, default: false }),
    F('attendanceLate', 'Days late', 'attendance', { numeric: true, default: false }),
    F('status', 'Status', 'record'),
    F('publishedAt', 'Published at', 'record', { default: false })
  ],
  async buildFilter(ctx) {
    const filter = { ...baseFilter(ctx) };
    const year = yearCondition(ctx, 'academicYear');
    if (year) Object.assign(filter, year);
    if (ctx.filters.grades.length) filter.grade = { $in: ctx.filters.grades };
    if (ctx.filters.sections.length) filter.section = { $in: ctx.filters.sections };
    if (ctx.filters.statuses.length) filter.status = { $in: ctx.filters.statuses };
    return filter;
  },
  sort: { academicYear: -1, grade: 1, section: 1, studentName: 1 },
  map(doc) {
    const att = doc.attendance || {};
    return {
      studentId: str(doc.studentId),
      studentName: str(doc.studentName),
      grade: doc.grade,
      section: str(doc.section),
      stream: str(doc.stream),
      academicYear: str(doc.academicYear),
      overallAverage: doc.overallAverage,
      eesAverage: doc.eesAverage,
      evaluationAverage: doc.evaluationAverage,
      rank: doc.rank,
      result: str(doc.result),
      attendanceRate: att.rate,
      attendancePresent: att.present,
      attendanceAbsent: att.absent,
      attendanceLate: att.late,
      status: humanize(doc.status),
      publishedAt: isoDate(doc.publishedAt)
    };
  },
  model: ReportCard
});

register({
  key: 'report-card-subjects',
  label: 'Report-card subject results',
  category: 'academics',
  icon: 'bookOpen',
  description: 'Subject-level lines from stored report cards — one row per subject per student.',
  importCompatible: false,
  importNote: 'Reporting export. These rows are generated from stored report cards.',
  formats: ['csv', 'xlsx', 'json'],
  supports: ['academicYear', 'grades', 'sections', 'subjects', 'statuses'],
  statusOptions: [
    { value: 'draft', label: 'Draft' },
    { value: 'published', label: 'Published' }
  ],
  fields: [
    F('studentId', 'Student ID', 'identity'),
    F('studentName', 'Student name', 'identity'),
    F('grade', 'Grade', 'placement', { numeric: true }),
    F('section', 'Section', 'placement'),
    F('academicYear', 'Academic year', 'academic'),
    F('subject', 'Subject', 'academic'),
    F('semester1', 'Semester 1', 'academic', { numeric: true }),
    F('semester2', 'Semester 2', 'academic', { numeric: true }),
    F('average', 'Average', 'academic', { numeric: true }),
    F('passMark', 'Pass mark', 'academic', { numeric: true, default: false }),
    F('passed', 'Passed', 'academic'),
    F('status', 'Card status', 'record')
  ],
  async buildFilter(ctx) {
    const filter = { ...baseFilter(ctx) };
    const year = yearCondition(ctx, 'academicYear');
    if (year) Object.assign(filter, year);
    if (ctx.filters.grades.length) filter.grade = { $in: ctx.filters.grades };
    if (ctx.filters.sections.length) filter.section = { $in: ctx.filters.sections };
    if (ctx.filters.statuses.length) filter.status = { $in: ctx.filters.statuses };
    if (ctx.filters.subjects.length) {
      filter['subjects.subjectId'] = { $in: ctx.filters.subjects.map(toObjectId) };
    }
    return filter;
  },
  sort: { academicYear: -1, grade: 1, section: 1, studentName: 1 },
  async count(ctx, filter) {
    const cards = await ReportCard.find(filter).select('subjects').lean();
    return cards.reduce((total, card) => total + (Array.isArray(card.subjects) ? card.subjects.length : 0), 0);
  },
  async iterate(ctx, filter, limit) {
    const cards = await ReportCard.find(filter).sort(this.sort).limit(limit || 0).lean();
    const subjectFilter = new Set(ctx.filters.subjects.map(str));
    const rows = [];
    for (const card of cards) {
      for (const subject of (card.subjects || [])) {
        if (subjectFilter.size && !subjectFilter.has(str(subject.subjectId))) continue;
        rows.push({
          studentId: str(card.studentId),
          studentName: str(card.studentName),
          grade: card.grade,
          section: str(card.section),
          academicYear: str(card.academicYear),
          subject: str(subject.name),
          semester1: subject.sem1,
          semester2: subject.sem2,
          average: subject.average,
          passMark: subject.passMark,
          passed: subject.passed === null || subject.passed === undefined ? '' : yesNo(subject.passed),
          status: humanize(card.status)
        });
      }
    }
    return rows;
  },
  model: ReportCard
});

// -- Attendance -------------------------------------------------------------

register({
  key: 'attendance',
  label: 'Daily attendance records',
  category: 'attendance',
  icon: 'clipboardList',
  description: 'The raw daily register — one row per student per marked day. No academic-year filter: registers are dated, not year-tagged.',
  importCompatible: false,
  importNote: 'Reporting export. Attendance is recorded on the Attendance page, not imported from this file.',
  formats: ['csv', 'xlsx', 'json'],
  supports: ['grades', 'sections', 'statuses', 'dates'],
  statusOptions: [
    { value: 'present', label: 'Present' },
    { value: 'absent', label: 'Absent' },
    { value: 'late', label: 'Late' },
    { value: 'excused', label: 'Excused' },
    { value: 'granted_leave', label: 'Granted leave' },
    { value: 'approved_absence', label: 'Approved absence' }
  ],
  fields: [
    F('date', 'Date', 'record'),
    F('studentId', 'Student ID', 'identity'),
    F('studentName', 'Student name', 'identity'),
    F('grade', 'Grade', 'placement', { numeric: true }),
    F('section', 'Section', 'placement'),
    F('status', 'Status', 'record'),
    F('reason', 'Reason', 'record'),
    F('recordedBy', 'Recorded by', 'record', { default: false })
  ],
  async buildFilter(ctx) {
    const filter = { ...baseFilter(ctx) };
    if (ctx.filters.statuses.length) filter.status = { $in: ctx.filters.statuses };
    if (ctx.filters.from || ctx.filters.to) {
      // `date` is stored as an ISO YYYY-MM-DD string, so a string range is exact.
      const range = {};
      if (ctx.filters.from) range.$gte = isoDateOnly(ctx.filters.from);
      if (ctx.filters.to) range.$lte = isoDateOnly(ctx.filters.to);
      filter.date = range;
    }
    const scope = await studentScopeCondition(ctx);
    if (scope) Object.assign(filter, scope);
    return filter;
  },
  sort: { date: -1, studentId: 1 },
  async iterate(ctx, filter, limit) {
    const records = await Attendance.find(filter).sort(this.sort).limit(limit || 0).lean();
    const studentIds = [...new Set(records.map((r) => str(r.studentId)).filter(Boolean))];
    const students = studentIds.length
      ? await Student.find({ schoolId: ctx.schoolObjectId, studentId: { $in: studentIds } }).select('studentId firstName lastName grade section').lean()
      : [];
    const studentById = new Map(students.map((s) => [str(s.studentId), s]));
    return records.map((r) => {
      const s = studentById.get(str(r.studentId));
      return {
        date: str(r.date),
        studentId: str(r.studentId),
        studentName: s ? fullName(s) : '',
        grade: s ? s.grade : '',
        section: s ? str(s.section) : '',
        status: humanize(r.status),
        reason: str(r.reason),
        recordedBy: str(r.recordedByName || r.recordedById)
      };
    });
  },
  model: Attendance
});

register({
  key: 'attendance-summary',
  label: 'Attendance summaries',
  category: 'attendance',
  icon: 'trend',
  description: 'Calculated totals per student across the selected period — present, absent, late and rate.',
  importCompatible: false,
  importNote: 'Reporting export. Totals are calculated from the daily register at export time.',
  formats: ['csv', 'xlsx', 'json'],
  supports: ['grades', 'sections', 'dates'],
  fields: [
    F('studentId', 'Student ID', 'identity'),
    F('studentName', 'Student name', 'identity'),
    F('grade', 'Grade', 'placement', { numeric: true }),
    F('section', 'Section', 'placement'),
    F('present', 'Present', 'attendance', { numeric: true }),
    F('absent', 'Absent', 'attendance', { numeric: true }),
    F('late', 'Late', 'attendance', { numeric: true }),
    F('excused', 'Excused', 'attendance', { numeric: true }),
    F('grantedLeave', 'Granted leave', 'attendance', { numeric: true }),
    F('approvedAbsence', 'Approved absence', 'attendance', { numeric: true }),
    F('total', 'Total marked days', 'attendance', { numeric: true }),
    F('attendanceRate', 'Attendance rate', 'attendance', { numeric: true })
  ],
  async buildAttendanceFilter(ctx) {
    const filter = { ...baseFilter(ctx) };
    if (ctx.filters.from || ctx.filters.to) {
      const range = {};
      if (ctx.filters.from) range.$gte = isoDateOnly(ctx.filters.from);
      if (ctx.filters.to) range.$lte = isoDateOnly(ctx.filters.to);
      filter.date = range;
    }
    const scope = await studentScopeCondition(ctx);
    if (scope) Object.assign(filter, scope);
    return filter;
  },
  async buildFilter(ctx) {
    // The summary counts students, so the student scope is applied to the
    // grouped studentIds; here we only need the same predicate for the count.
    return this.buildAttendanceFilter(ctx);
  },
  async aggregate(ctx, limit) {
    const filter = await this.buildAttendanceFilter(ctx);
    const pipeline = [
      { $match: filter },
      {
        $group: {
          _id: '$studentId',
          present: { $sum: { $cond: [{ $eq: ['$status', 'present'] }, 1, 0] } },
          absent: { $sum: { $cond: [{ $eq: ['$status', 'absent'] }, 1, 0] } },
          late: { $sum: { $cond: [{ $eq: ['$status', 'late'] }, 1, 0] } },
          excused: { $sum: { $cond: [{ $eq: ['$status', 'excused'] }, 1, 0] } },
          grantedLeave: { $sum: { $cond: [{ $eq: ['$status', 'granted_leave'] }, 1, 0] } },
          approvedAbsence: { $sum: { $cond: [{ $eq: ['$status', 'approved_absence'] }, 1, 0] } },
          total: { $sum: 1 }
        }
      },
      { $sort: { _id: 1 } }
    ];
    if (limit) pipeline.push({ $limit: limit });
    const groups = await Attendance.aggregate(pipeline);
    const studentIds = groups.map((g) => str(g._id));
    const students = studentIds.length
      ? await Student.find({ schoolId: ctx.schoolObjectId, studentId: { $in: studentIds } }).select('studentId firstName lastName grade section').lean()
      : [];
    const studentById = new Map(students.map((s) => [str(s.studentId), s]));
    return groups.map((g) => {
      const s = studentById.get(str(g._id));
      const total = g.total || 0;
      const attended = (g.present || 0) + (g.late || 0);
      return {
        studentId: str(g._id),
        studentName: s ? fullName(s) : '',
        grade: s ? s.grade : '',
        section: s ? str(s.section) : '',
        present: g.present,
        absent: g.absent,
        late: g.late,
        excused: g.excused,
        grantedLeave: g.grantedLeave,
        approvedAbsence: g.approvedAbsence,
        total,
        attendanceRate: total ? Math.round((attended / total) * 1000) / 10 : ''
      };
    });
  },
  async count(ctx) {
    const filter = await this.buildAttendanceFilter(ctx);
    const rows = await Attendance.distinct('studentId', filter);
    return rows.length;
  },
  async iterate(ctx, filter, limit) {
    return this.aggregate(ctx, limit);
  }
});

// -- Staff ------------------------------------------------------------------

const STAFF_STATUS = [
  { value: 'active', label: 'Active' },
  { value: 'inactive', label: 'Switched off' }
];

register({
  key: 'staff',
  label: 'Staff directory',
  category: 'staff',
  icon: 'briefcase',
  description: 'Teaching and administrative staff with role, department and contact details. No credentials.',
  importCompatible: false,
  importNote: 'Reporting export. Staff accounts are managed from the Staff page.',
  formats: ['csv', 'xlsx', 'json'],
  supports: ['statuses', 'search'],
  statusOptions: STAFF_STATUS,
  fields: [
    F('fullName', 'Full name', 'staff'),
    F('username', 'Username', 'staff'),
    F('role', 'Role', 'staff'),
    F('department', 'Department', 'staff', { default: false }),
    F('category', 'Staff category', 'staff', { default: false }),
    F('email', 'Email', 'contact'),
    F('phone', 'Phone', 'contact', { default: false }),
    F('homeroom', 'Homeroom class', 'assignment', { default: false }),
    F('isActive', 'Active', 'record'),
    F('createdAt', 'Created at', 'record', { default: false })
  ],
  async buildFilter(ctx) {
    const filter = { ...baseFilter(ctx) };
    if (ctx.filters.statuses.length) {
      if (ctx.filters.statuses.includes('active') && !ctx.filters.statuses.includes('inactive')) filter.isActive = true;
      else if (ctx.filters.statuses.includes('inactive') && !ctx.filters.statuses.includes('active')) filter.isActive = false;
    }
    const search = searchCondition(ctx, ['fullName', 'username', 'email', 'department']);
    if (search) Object.assign(filter, search);
    return filter;
  },
  sort: { fullName: 1 },
  async iterate(ctx, filter, limit) {
    const staff = await Admin.find(filter).sort(this.sort).limit(limit || 0).lean();
    const categoryIds = [...new Set(staff.map((s) => str(s.categoryId)).filter(Boolean))];
    const categories = categoryIds.length
      ? await StaffCategory.find({ _id: { $in: categoryIds }, schoolId: ctx.schoolObjectId }).select('name').lean()
      : [];
    const categoryById = new Map(categories.map((c) => [str(c._id), c.name]));
    return staff.map((s) => ({
      fullName: str(s.fullName),
      username: str(s.username),
      role: humanize(s.role),
      department: str(s.department),
      category: categoryById.get(str(s.categoryId)) || '',
      email: str(s.email),
      phone: str(s.phone),
      homeroom: s.homeroomGrade ? `${s.homeroomGrade}${str(s.homeroomSection)}` : '',
      isActive: yesNo(s.isActive !== false),
      createdAt: isoDate(s.createdAt)
    }));
  },
  model: Admin
});

register({
  key: 'teacher-assignments',
  label: 'Teacher subject & class assignments',
  category: 'staff',
  icon: 'layers',
  description: 'Which member of staff teaches which subject, grade and section.',
  importCompatible: false,
  importNote: 'Reporting export. Assignments are managed from the Staff workspace.',
  formats: ['csv', 'xlsx', 'json'],
  supports: ['grades', 'sections', 'subjects', 'teachers'],
  fields: [
    F('staffName', 'Staff name', 'staff'),
    F('role', 'Role', 'staff'),
    F('assignmentType', 'Assignment type', 'assignment'),
    F('subject', 'Subject', 'assignment'),
    F('gradeLevel', 'Grade', 'placement', { numeric: true }),
    F('section', 'Section', 'placement')
  ],
  async buildFilter(ctx) {
    const filter = { ...baseFilter(ctx) };
    if (ctx.filters.teachers.length) filter.adminId = { $in: ctx.filters.teachers.map(toObjectId) };
    if (ctx.filters.subjects.length) filter.subjectId = { $in: ctx.filters.subjects.map(toObjectId) };
    if (ctx.filters.grades.length) filter.gradeLevel = { $in: ctx.filters.grades };
    if (ctx.filters.sections.length) filter.section = { $in: ctx.filters.sections };
    return filter;
  },
  sort: { assignmentType: 1, gradeLevel: 1, section: 1 },
  async iterate(ctx, filter, limit) {
    const assignments = await TeacherAssignment.find(filter).sort(this.sort).limit(limit || 0).lean();
    const adminIds = [...new Set(assignments.map((a) => str(a.adminId)).filter(Boolean))];
    const subjectIds = [...new Set(assignments.map((a) => str(a.subjectId)).filter(Boolean))];
    const [staff, subjects] = await Promise.all([
      adminIds.length ? Admin.find({ _id: { $in: adminIds }, schoolId: ctx.schoolObjectId }).select('fullName role').lean() : [],
      subjectIds.length ? Subject.find({ _id: { $in: subjectIds }, schoolId: ctx.schoolObjectId }).select('name').lean() : []
    ]);
    const staffById = new Map(staff.map((s) => [str(s._id), s]));
    const subjectById = new Map(subjects.map((s) => [str(s._id), s]));
    return assignments.map((a) => {
      const person = staffById.get(str(a.adminId));
      const subject = subjectById.get(str(a.subjectId));
      return {
        staffName: person ? str(person.fullName) : '',
        role: person ? humanize(person.role) : '',
        assignmentType: a.assignmentType === 'homeroom' ? 'Homeroom teacher' : 'Subject teacher',
        subject: subject ? str(subject.name) : '',
        gradeLevel: a.gradeLevel,
        section: str(a.section)
      };
    });
  },
  model: TeacherAssignment
});

// -- Classes & subjects -----------------------------------------------------

register({
  key: 'classes',
  label: 'Class catalogue',
  category: 'setup',
  icon: 'layers',
  description: 'Every grade-and-section class with its homeroom teacher and active state.',
  importCompatible: false,
  importNote: 'Reporting export. The class catalogue is edited from the Academics workspace.',
  formats: ['csv', 'xlsx', 'json'],
  supports: ['academicYear', 'grades', 'sections', 'statuses', 'search'],
  statusOptions: STAFF_STATUS,
  fields: [
    F('name', 'Class', 'record'),
    F('gradeLevel', 'Grade', 'placement', { numeric: true }),
    F('section', 'Section', 'placement'),
    F('stream', 'Stream', 'placement'),
    F('homeroomTeacher', 'Homeroom teacher', 'staff'),
    F('academicYear', 'Academic year', 'record'),
    F('isActive', 'Active', 'record')
  ],
  async buildFilter(ctx) {
    const filter = { ...baseFilter(ctx) };
    const year = ctx.filters.academicYear;
    if (year && year !== 'all') {
      // Classes are usually year-agnostic (academicYearId: null) and apply to
      // every year; a class pinned to an academic year applies only there. A
      // selected year is therefore never ignored: when no AcademicYear document
      // matches, only the year-agnostic classes remain.
      filter.$or = ctx.academicYearDoc
        ? [{ academicYearId: null }, { academicYearId: ctx.academicYearDoc._id }]
        : [{ academicYearId: null }];
    }
    if (ctx.filters.grades.length) filter.gradeLevel = { $in: ctx.filters.grades };
    if (ctx.filters.sections.length) filter.section = { $in: ctx.filters.sections };
    if (ctx.filters.statuses.length) {
      if (ctx.filters.statuses.includes('active') && !ctx.filters.statuses.includes('inactive')) filter.isActive = true;
      else if (ctx.filters.statuses.includes('inactive') && !ctx.filters.statuses.includes('active')) filter.isActive = false;
    }
    const q = ctx.filters.search;
    if (q) filter.name = new RegExp(ctx.filters.searchSafe, 'i');
    return filter;
  },
  sort: { gradeLevel: 1, section: 1 },
  async iterate(ctx, filter, limit) {
    const classes = await ClassModel.find(filter).sort(this.sort).limit(limit || 0).lean();
    const teacherIds = [...new Set(classes.map((c) => str(c.homeroomTeacherId)).filter(Boolean))];
    const [teachers, years] = await Promise.all([
      teacherIds.length ? Admin.find({ _id: { $in: teacherIds }, schoolId: ctx.schoolObjectId }).select('fullName').lean() : [],
      AcademicYear.find({ schoolId: ctx.schoolObjectId }).select('name').lean()
    ]);
    const teacherById = new Map(teachers.map((t) => [str(t._id), t]));
    const yearById = new Map(years.map((y) => [str(y._id), y]));
    return classes.map((c) => ({
      name: str(c.name) || `${c.gradeLevel}${str(c.section)}`,
      gradeLevel: c.gradeLevel,
      section: str(c.section),
      stream: str(c.stream),
      homeroomTeacher: teacherById.get(str(c.homeroomTeacherId))?.fullName || '',
      academicYear: yearById.get(str(c.academicYearId))?.name || 'All years',
      isActive: yesNo(c.isActive !== false)
    }));
  },
  model: ClassModel
});

register({
  key: 'subjects',
  label: 'Subject catalogue',
  category: 'setup',
  icon: 'bookOpen',
  description: 'Subjects offered per grade and stream, including decisive subjects.',
  importCompatible: false,
  importNote: 'Reporting export. Subjects are maintained from the Academics workspace.',
  formats: ['csv', 'xlsx', 'json'],
  supports: ['grades', 'search'],
  fields: [
    F('name', 'Subject', 'record'),
    F('gradeLevel', 'Grade', 'placement', { numeric: true }),
    F('stream', 'Stream', 'placement'),
    F('isEes', 'Decisive subject', 'record')
  ],
  async buildFilter(ctx) {
    const filter = { ...baseFilter(ctx) };
    if (ctx.filters.grades.length) filter.gradeLevel = { $in: ctx.filters.grades };
    const q = ctx.filters.search;
    if (q) filter.name = new RegExp(ctx.filters.searchSafe, 'i');
    return filter;
  },
  sort: { gradeLevel: 1, name: 1 },
  map(doc) {
    return {
      name: str(doc.name),
      gradeLevel: doc.gradeLevel,
      stream: str(doc.stream),
      isEes: yesNo(doc.isEes)
    };
  },
  model: Subject
});

// -- Exams ------------------------------------------------------------------

register({
  key: 'exams',
  label: 'Exam definitions',
  category: 'exams',
  icon: 'fileText',
  description: 'Exam metadata only — title, subject, schedule and weighting. Never questions, answers or passwords.',
  importCompatible: false,
  importNote: 'Reporting export. Exams are created in the Exams workspace.',
  formats: ['csv', 'xlsx', 'json'],
  supports: ['academicYear', 'grades', 'subjects', 'semesters', 'statuses', 'dates'],
  statusOptions: [
    { value: 'pending', label: 'Pending' },
    { value: 'active', label: 'Active' },
    { value: 'closed', label: 'Closed' }
  ],
  fields: [
    F('title', 'Exam title', 'exam'),
    F('gradeLevel', 'Grade', 'placement', { numeric: true }),
    F('subject', 'Subject', 'exam'),
    F('status', 'Status', 'record'),
    F('semester', 'Semester', 'exam', { numeric: true }),
    F('academicYear', 'Academic year', 'exam'),
    F('maxMarks', 'Max marks', 'exam', { numeric: true }),
    F('weight', 'Final-mark weight', 'exam', { numeric: true, default: false }),
    F('includeInFinalMark', 'Counts to final mark', 'exam', { default: false }),
    F('durationMinutes', 'Duration (minutes)', 'exam', { numeric: true, default: false }),
    F('scheduledStart', 'Scheduled start', 'exam', { default: false }),
    F('scheduledEnd', 'Scheduled end', 'exam', { default: false }),
    F('createdAt', 'Created at', 'record', { default: false })
  ],
  async buildFilter(ctx) {
    const filter = { ...baseFilter(ctx) };
    const year = yearCondition(ctx, 'academicYear');
    if (year) Object.assign(filter, year);
    if (ctx.filters.grades.length) filter.gradeLevel = { $in: ctx.filters.grades };
    if (ctx.filters.subjects.length) filter.subjectId = { $in: ctx.filters.subjects.map(toObjectId) };
    if (ctx.filters.semesters.length) filter.semester = { $in: ctx.filters.semesters };
    if (ctx.filters.statuses.length) filter.status = { $in: ctx.filters.statuses };
    const dates = dateCondition(ctx, 'createdAt');
    if (dates) Object.assign(filter, dates);
    return filter;
  },
  sort: { academicYear: -1, gradeLevel: 1, title: 1 },
  async iterate(ctx, filter, limit) {
    const exams = await Exam.find(filter).sort(this.sort).limit(limit || 0).lean();
    const subjectIds = [...new Set(exams.map((e) => str(e.subjectId)).filter(Boolean))];
    const subjects = subjectIds.length
      ? await Subject.find({ _id: { $in: subjectIds }, schoolId: ctx.schoolObjectId }).select('name').lean()
      : [];
    const subjectById = new Map(subjects.map((s) => [str(s._id), s]));
    return exams.map((e) => ({
      title: str(e.title),
      gradeLevel: e.gradeLevel,
      subject: subjectById.get(str(e.subjectId))?.name || '',
      status: humanize(e.status),
      semester: e.semester,
      academicYear: str(e.academicYear),
      maxMarks: e.maxMarks,
      weight: e.weight === null || e.weight === undefined ? '' : e.weight,
      includeInFinalMark: yesNo(e.includeInFinalMark !== false),
      durationMinutes: e.durationMinutes,
      scheduledStart: isoDate(e.scheduledStart),
      scheduledEnd: isoDate(e.scheduledEnd),
      createdAt: isoDate(e.createdAt)
    }));
  },
  model: Exam
});

register({
  key: 'exam-results',
  label: 'Exam sitting results',
  category: 'exams',
  icon: 'award',
  description: 'Each student exam sitting with its status and score, joined to the exam definition.',
  importCompatible: false,
  importNote: 'Reporting export. Exam scores are recorded by the exam workflow.',
  formats: ['csv', 'xlsx', 'json'],
  supports: ['academicYear', 'grades', 'sections', 'subjects', 'exams', 'statuses', 'dates'],
  statusOptions: [
    { value: 'in_progress', label: 'In progress' },
    { value: 'submitted', label: 'Submitted' },
    { value: 'invalidated', label: 'Invalidated' }
  ],
  fields: [
    F('studentId', 'Student ID', 'identity'),
    F('studentName', 'Student name', 'identity'),
    F('grade', 'Grade', 'placement', { numeric: true }),
    F('section', 'Section', 'placement'),
    F('examTitle', 'Exam title', 'exam'),
    F('subject', 'Subject', 'exam'),
    F('status', 'Sitting status', 'session'),
    F('score', 'Score', 'session', { numeric: true }),
    F('maxMarks', 'Max marks', 'exam', { numeric: true }),
    F('semester', 'Semester', 'exam', { numeric: true }),
    F('academicYear', 'Academic year', 'exam'),
    F('startedAt', 'Started at', 'session', { default: false }),
    F('endedAt', 'Ended at', 'session', { default: false })
  ],
  async examScope(ctx) {
    // academicYear / subject / exam filters live on the Exam document, so
    // resolve the matching exam ids first.
    const examQuery = { schoolId: ctx.schoolObjectId };
    const year = yearCondition(ctx, 'academicYear');
    if (year) Object.assign(examQuery, year);
    if (ctx.filters.subjects.length) examQuery.subjectId = { $in: ctx.filters.subjects.map(toObjectId) };
    if (ctx.filters.exams.length) examQuery._id = { $in: ctx.filters.exams.map(toObjectId) };
    if (!Object.keys(examQuery).some((k) => k !== 'schoolId')) return null;
    const exams = await Exam.find(examQuery).select('_id').lean();
    return exams.map((e) => e._id);
  },
  async buildFilter(ctx) {
    const filter = { ...baseFilter(ctx) };
    const examIds = await this.examScope(ctx);
    if (examIds) filter.examId = { $in: examIds };
    if (ctx.filters.statuses.length) filter.status = { $in: ctx.filters.statuses };
    const dates = dateCondition(ctx, 'startTime');
    if (dates) Object.assign(filter, dates);
    const scope = await studentScopeCondition(ctx);
    if (scope) Object.assign(filter, scope);
    return filter;
  },
  sort: { startTime: -1 },
  async iterate(ctx, filter, limit) {
    const sessions = await ExamSession.find(filter).sort(this.sort).limit(limit || 0).lean();
    const examIds = [...new Set(sessions.map((s) => str(s.examId)).filter(Boolean))];
    const studentIds = [...new Set(sessions.map((s) => str(s.studentId)).filter(Boolean))];
    const [exams, students] = await Promise.all([
      examIds.length ? Exam.find({ _id: { $in: examIds }, schoolId: ctx.schoolObjectId }).select('title subjectId maxMarks semester academicYear').lean() : [],
      studentIds.length ? Student.find({ schoolId: ctx.schoolObjectId, studentId: { $in: studentIds } }).select('studentId firstName lastName grade section').lean() : []
    ]);
    const subjectIds = [...new Set(exams.map((e) => str(e.subjectId)).filter(Boolean))];
    const subjectDocs = subjectIds.length
      ? await Subject.find({ _id: { $in: subjectIds }, schoolId: ctx.schoolObjectId }).select('name').lean()
      : [];
    const examById = new Map(exams.map((e) => [str(e._id), e]));
    const subjectById = new Map(subjectDocs.map((s) => [str(s._id), s]));
    const studentById = new Map(students.map((s) => [str(s.studentId), s]));
    return sessions.map((s) => {
      const exam = examById.get(str(s.examId));
      const student = studentById.get(str(s.studentId));
      return {
        studentId: str(s.studentId),
        studentName: student ? fullName(student) : '',
        grade: student ? student.grade : '',
        section: student ? str(student.section) : '',
        examTitle: exam ? str(exam.title) : '',
        subject: exam ? (subjectById.get(str(exam.subjectId))?.name || '') : '',
        status: humanize(s.status),
        score: s.score === null || s.score === undefined ? '' : s.score,
        maxMarks: exam ? exam.maxMarks : '',
        semester: exam ? exam.semester : '',
        academicYear: exam ? str(exam.academicYear) : '',
        startedAt: isoDate(s.startTime),
        endedAt: isoDate(s.endTime)
      };
    });
  },
  model: ExamSession
});

// -- Behavior ---------------------------------------------------------------

register({
  key: 'behavior',
  label: 'Behaviour & risk records',
  category: 'operations',
  icon: 'shield',
  description: 'Behaviour events that shape a student\'s risk score, with the impact recorded.',
  importCompatible: false,
  importNote: 'Reporting export. Behaviour records are generated by the system and staff workflow.',
  formats: ['csv', 'xlsx', 'json'],
  supports: ['grades', 'sections', 'dates'],
  fields: [
    F('recordedAt', 'Recorded at', 'record'),
    F('studentId', 'Student ID', 'identity'),
    F('studentName', 'Student name', 'identity'),
    F('grade', 'Grade', 'placement', { numeric: true }),
    F('section', 'Section', 'placement'),
    F('eventType', 'Event type', 'record'),
    F('impactScore', 'Impact', 'record', { numeric: true }),
    F('description', 'Description', 'record')
  ],
  async buildFilter(ctx) {
    const filter = { ...baseFilter(ctx) };
    const dates = dateCondition(ctx, 'createdAt');
    if (dates) Object.assign(filter, dates);
    const scope = await studentScopeCondition(ctx);
    if (scope) Object.assign(filter, scope);
    return filter;
  },
  sort: { createdAt: -1 },
  async iterate(ctx, filter, limit) {
    const events = await BehaviorEvent.find(filter).sort(this.sort).limit(limit || 0).lean();
    const studentIds = [...new Set(events.map((e) => str(e.studentId)).filter(Boolean))];
    const students = studentIds.length
      ? await Student.find({ schoolId: ctx.schoolObjectId, studentId: { $in: studentIds } }).select('studentId firstName lastName grade section').lean()
      : [];
    const studentById = new Map(students.map((s) => [str(s.studentId), s]));
    return events.map((e) => {
      const s = studentById.get(str(e.studentId));
      return {
        recordedAt: isoDate(e.createdAt),
        studentId: str(e.studentId),
        studentName: s ? fullName(s) : '',
        grade: s ? s.grade : '',
        section: s ? str(s.section) : '',
        eventType: humanize(e.eventType),
        impactScore: e.impactScore,
        description: str(e.description)
      };
    });
  },
  model: BehaviorEvent
});

// -- ID cards ---------------------------------------------------------------

register({
  key: 'id-cards',
  label: 'Student ID cards',
  category: 'operations',
  icon: 'idCard',
  description: 'Card metadata and lifecycle. The signed card code is never included.',
  importCompatible: false,
  importNote: 'Reporting export. Cards are issued from the ID Cards page.',
  formats: ['csv', 'xlsx', 'json'],
  supports: ['grades', 'sections', 'statuses', 'dates'],
  statusOptions: [
    { value: 'active', label: 'Active' },
    { value: 'revoked', label: 'Revoked' },
    { value: 'expired', label: 'Expired' }
  ],
  fields: [
    F('studentId', 'Student ID', 'identity'),
    F('studentName', 'Student name', 'identity'),
    F('grade', 'Grade', 'placement', { numeric: true }),
    F('section', 'Section', 'placement'),
    F('status', 'Card status', 'card'),
    F('kind', 'Issue type', 'card'),
    F('issuedAt', 'Issued at', 'card'),
    F('expiresAt', 'Expires at', 'card'),
    F('issuedBy', 'Issued by', 'card', { default: false })
  ],
  async buildFilter(ctx) {
    const filter = { ...baseFilter(ctx) };
    if (ctx.filters.statuses.length) filter.status = { $in: ctx.filters.statuses };
    const dates = dateCondition(ctx, 'createdAt');
    if (dates) Object.assign(filter, dates);
    const scope = await studentScopeCondition(ctx);
    if (scope) Object.assign(filter, scope);
    return filter;
  },
  sort: { createdAt: -1 },
  async iterate(ctx, filter, limit) {
    const cards = await StudentCard.find(filter).sort(this.sort).limit(limit || 0).lean();
    const studentIds = [...new Set(cards.map((c) => str(c.studentId)).filter(Boolean))];
    const students = studentIds.length
      ? await Student.find({ schoolId: ctx.schoolObjectId, studentId: { $in: studentIds } }).select('studentId firstName lastName grade section').lean()
      : [];
    const studentById = new Map(students.map((s) => [str(s.studentId), s]));
    return cards.map((c) => {
      const s = studentById.get(str(c.studentId));
      return {
        studentId: str(c.studentId),
        studentName: s ? fullName(s) : '',
        grade: s ? s.grade : '',
        section: s ? str(s.section) : '',
        status: humanize(c.status),
        kind: humanize(c.kind),
        issuedAt: isoDate(c.issuedAt),
        expiresAt: isoDate(c.expiresAt),
        issuedBy: str(c.issuedBy)
      };
    });
  },
  model: StudentCard
});

// -- Student transfers ------------------------------------------------------

register({
  key: 'transfers',
  label: 'Student transfer register',
  category: 'operations',
  icon: 'refresh',
  description: 'Cross-school transfer requests, decisions and enrollment outcomes. Document contents are never exported.',
  importCompatible: false,
  importNote: 'Reporting export. Transfers are initiated from the Transfers page, not imported.',
  formats: ['csv', 'xlsx', 'json'],
  supports: ['statuses', 'grades', 'search', 'dates'],
  statusOptions: TRANSFER_STATUSES.map((value) => ({ value, label: STATUS_LABELS[value] })),
  fields: [
    F('reference', 'Transfer reference', 'identity'),
    F('studentName', 'Student name', 'identity'),
    F('studentId', 'Student ID', 'identity'),
    F('grade', 'Grade', 'placement', { numeric: true }),
    F('section', 'Section', 'placement'),
    F('sourceSchool', 'Origin school', 'record'),
    F('destinationSchool', 'Destination school', 'record'),
    F('reason', 'Reason', 'record'),
    F('status', 'Status', 'record'),
    F('requestedByName', 'Requested by', 'record'),
    F('requestedAt', 'Requested at', 'record'),
    F('effectiveDate', 'Effective date', 'record'),
    F('releasedByName', 'Released by', 'record', { default: false }),
    F('releasedAt', 'Released at', 'record', { default: false }),
    F('receiverDecision', 'Receiver decision', 'record', { default: false }),
    F('completedAt', 'Completed at', 'record', { default: false }),
    F('notes', 'Notes', 'record', { default: false }),
    F('processingError', 'Processing error', 'record', { default: false })
  ],
  async buildFilter(ctx) {
    const and = [{
      $or: [
        { sourceSchoolId: ctx.schoolObjectId },
        { destinationSchoolId: ctx.schoolObjectId }
      ]
    }];
    const statuses = (ctx.filters.statuses || []).filter((s) => TRANSFER_STATUSES.includes(s));
    if (statuses.length) and.push({ status: { $in: statuses } });
    if (ctx.filters.grades.length) and.push({ grade: { $in: ctx.filters.grades } });
    const dates = dateCondition(ctx, 'createdAt');
    if (dates) and.push(dates);
    const search = searchCondition(ctx, [
      'studentName', 'studentId', 'reference', 'sourceSchoolName', 'destinationSchoolName'
    ]);
    if (search) and.push(search);
    return { $and: and };
  },
  sort: { createdAt: -1 },
  map(doc) {
    return {
      reference: str(doc.reference),
      studentName: str(doc.studentName),
      studentId: str(doc.studentId),
      grade: doc.grade,
      section: str(doc.section),
      sourceSchool: str(doc.sourceSchoolName),
      destinationSchool: str(doc.destinationSchoolName),
      reason: reasonLabel(doc.reasonCode, doc.reason) || str(doc.reason),
      status: STATUS_LABELS[doc.status] || humanize(doc.status),
      requestedByName: str(doc.requestedByName),
      requestedAt: isoDate(doc.createdAt),
      effectiveDate: calendarDateOnly(doc.effectiveDate),
      releasedByName: str(doc.decidedByName),
      releasedAt: isoDate(doc.decidedAt),
      receiverDecision: doc.status === 'approved'
        ? `Accepted${doc.acceptNotes ? `: ${doc.acceptNotes}` : ''}`
        : doc.status === 'declined'
          ? `Declined${doc.acceptNotes ? `: ${doc.acceptNotes}` : ''}`
          : doc.status === 'failed' ? 'Acceptance failed' : '',
      completedAt: isoDate(doc.completedAt),
      notes: str(doc.notes),
      processingError: str(doc.processingError)
    };
  },
  model: TransferRequest
});

// -- Activity log -----------------------------------------------------------

register({
  key: 'activity',
  label: 'Activity log records',
  category: 'operations',
  icon: 'history',
  description: 'The school audit trail. Details pass through the same redaction the Activity Log uses.',
  importCompatible: false,
  importNote: 'Reporting export. Activity is append-only and never re-imported.',
  formats: ['csv', 'xlsx', 'json'],
  supports: ['dates', 'statuses', 'categories'],
  statusOptions: [
    { value: 'change', label: 'Changes' },
    { value: 'read', label: 'Read activity' },
    { value: 'denied', label: 'Denied / failed' }
  ],
  categoryFilter: true,
  fields: [
    F('occurredAt', 'When', 'audit'),
    F('actor', 'Actor', 'audit'),
    F('actorRole', 'Role', 'audit'),
    F('action', 'Activity', 'audit'),
    F('category', 'Category', 'audit'),
    F('classification', 'Type', 'audit'),
    F('target', 'Target', 'audit'),
    F('summary', 'Summary', 'audit'),
    F('details', 'Details', 'audit', { default: false })
  ],
  async buildFilter(ctx) {
    const filter = { ...baseFilter(ctx) };
    const dates = dateCondition(ctx, 'createdAt');
    if (dates) Object.assign(filter, dates);
    if (ctx.filters.categories.length) {
      const conditions = ctx.filters.categories
        .map((c) => require('./auditCenter').categoryCondition(c))
        .filter(Boolean);
      if (conditions.length) filter.$or = conditions;
    }
    if (ctx.filters.statuses.length) {
      const conditions = ctx.filters.statuses
        .map((c) => classifyForFilter(c))
        .filter(Boolean);
      if (conditions.length) filter.$and = conditions;
    }
    return filter;
  },
  sort: { createdAt: -1 },
  async iterate(ctx, filter, limit) {
    const entries = await AuditLog.find(filter).sort(this.sort)
      .limit(Math.min(limit || MAX_XLSX_ROWS, MAX_XLSX_ROWS)).lean();
    const staffIds = [...new Set(entries
      .filter((e) => ['admin', 'director', 'academics', 'homeroom_teacher', 'subject_teacher', 'registrar', 'cafeteria_manager'].includes(str(e.actorType)))
      .map((e) => str(e.actorId))
      .filter((id) => mongoose.Types.ObjectId.isValid(id)))];
    const staff = staffIds.length
      ? await Admin.find({ _id: { $in: staffIds }, schoolId: ctx.schoolObjectId }).select('fullName role').lean()
      : [];
    const staffById = new Map(staff.map((s) => [str(s._id), s]));
    return entries.map((entry) => {
      const person = staffById.get(str(entry.actorId));
      const serialized = serializeAuditEntry(entry, {
        actorName: person ? person.fullName : '',
        actorRole: person ? person.role : ''
      });
      const details = Array.isArray(serialized.detailFields)
        ? serialized.detailFields.map((row) => `${row.label}: ${row.value}`).join(' | ')
        : '';
      return {
        occurredAt: isoDate(entry.createdAt),
        actor: serialized.actorName || '',
        actorRole: serialized.actorRole ? humanize(serialized.actorRole) : '',
        action: serialized.actionLabel || serialized.action || '',
        category: serialized.categoryLabel || '',
        classification: humanize(serialized.classification),
        target: serialized.targetLabel || '',
        summary: serialized.summary || '',
        details
      };
    });
  },
  model: AuditLog
});

// ---------------------------------------------------------------------------
// Request parsing / validation
// ---------------------------------------------------------------------------

function toObjectId(value) {
  if (value instanceof mongoose.Types.ObjectId) return value;
  return mongoose.Types.ObjectId.isValid(String(value)) ? new mongoose.Types.ObjectId(String(value)) : value;
}

const DATASET_BY_KEY = new Map(DATASETS.map((d) => [d.key, d]));

function datasetPublicView(dataset) {
  return {
    key: dataset.key,
    label: dataset.label,
    category: dataset.category,
    icon: dataset.icon,
    description: dataset.description,
    importCompatible: !!dataset.importCompatible,
    importNote: dataset.importNote || '',
    formats: dataset.formats || ['csv', 'json'],
    supports: dataset.supports || [],
    categoryFilter: !!dataset.categoryFilter,
    statusOptions: dataset.statusOptions || [],
    quick: !!dataset.quick,
    fields: dataset.fields.map((f) => ({
      key: f.key,
      label: f.label,
      group: f.group,
      groupLabel: GROUP_LABELS[f.group] || 'Fields',
      default: f.default !== false,
      requiredImport: !!f.requiredImport,
      importCritical: !!f.importCritical,
      sensitive: !!f.sensitive
    }))
  };
}

function catalogue() {
  return {
    categories: CATEGORY_DEFS.map((c) => ({
      ...c,
      datasets: DATASETS.filter((d) => d.category === c.key).map((d) => d.key)
    })),
    datasets: DATASETS.map(datasetPublicView),
    formats: FORMATS,
    groups: GROUP_LABELS,
    quickExports: [
      { key: 'students-csv', label: 'Students CSV', dataset: 'students', format: 'csv', url: '/admin/export/students' },
      { key: 'marks-csv', label: 'Marks CSV', dataset: 'marks', format: 'csv', url: '/admin/export/marks' }
    ]
  };
}

function validationError(message, code = 'invalid_export') {
  const error = new Error(message);
  error.status = 400;
  error.code = code;
  return error;
}

function normalizeFilters(raw = {}) {
  const out = {
    academicYear: 'all',
    grades: [],
    sections: [],
    subjects: [],
    exams: [],
    semesters: [],
    statuses: [],
    teachers: [],
    categories: [],
    from: null,
    to: null,
    search: ''
  };

  if (raw.academicYear !== undefined && raw.academicYear !== null && raw.academicYear !== '') {
    const year = String(raw.academicYear).slice(0, 40);
    if (!/^(all|current|[A-Za-z0-9][A-Za-z0-9/_. -]{0,39})$/.test(year)) {
      throw validationError('The academic year is not in a recognised format.', 'invalid_year');
    }
    out.academicYear = year;
  }

  const listOf = (value, max) => {
    if (value === undefined || value === null || value === '') return [];
    const arr = Array.isArray(value) ? value : [value];
    return arr.map((v) => String(v).trim()).filter(Boolean).slice(0, max);
  };

  out.grades = listOf(raw.grades, 20).map((g) => {
    const n = parseInt(g, 10);
    if (!Number.isInteger(n) || n < 0 || n > 13) throw validationError('A selected grade is not valid.', 'invalid_grade');
    return n;
  });
  out.sections = listOf(raw.sections, 40).map((s) => {
    if (!/^[A-Za-z0-9 _-]{1,20}$/.test(s)) throw validationError('A selected section is not valid.', 'invalid_section');
    return s;
  });
  out.semesters = listOf(raw.semesters, 2).map((s) => {
    const n = parseInt(s, 10);
    if (n !== 1 && n !== 2) throw validationError('Semester must be 1 or 2.', 'invalid_semester');
    return n;
  });
  out.subjects = listOf(raw.subjects, 100).map((id) => {
    if (!mongoose.Types.ObjectId.isValid(id)) throw validationError('A selected subject is not valid.', 'invalid_subject');
    return id;
  });
  out.exams = listOf(raw.exams, 200).map((id) => {
    if (!mongoose.Types.ObjectId.isValid(id)) throw validationError('A selected exam is not valid.', 'invalid_exam');
    return id;
  });
  out.teachers = listOf(raw.teachers, 100).map((id) => {
    if (!mongoose.Types.ObjectId.isValid(id)) throw validationError('A selected staff member is not valid.', 'invalid_teacher');
    return id;
  });
  out.statuses = listOf(raw.statuses, 20).map((s) => {
    if (!/^[a-z_]{1,40}$/.test(s)) throw validationError('A selected status is not valid.', 'invalid_status');
    return s;
  });
  out.categories = listOf(raw.categories, 20).map((s) => {
    if (!/^[a-z_]{1,40}$/.test(s)) throw validationError('A selected activity category is not valid.', 'invalid_category');
    return s;
  });

  if (raw.from) {
    const from = new Date(raw.from);
    if (Number.isNaN(from.getTime())) throw validationError('The start date is not valid.', 'invalid_date');
    out.from = from;
  }
  if (raw.to) {
    const to = new Date(raw.to);
    if (Number.isNaN(to.getTime())) throw validationError('The end date is not valid.', 'invalid_date');
    // Make the upper bound inclusive of the whole chosen day.
    to.setHours(23, 59, 59, 999);
    out.to = to;
  }
  if (out.from && out.to && out.from > out.to) {
    throw validationError('The start date must be before the end date.', 'invalid_range');
  }

  if (raw.search) out.search = String(raw.search).trim().slice(0, 80);
  out.searchSafe = out.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return out;
}

function resolveFields(dataset, selected) {
  const requested = Array.isArray(selected) ? new Set(selected.map(String)) : null;
  const fields = dataset.fields.filter((field) => {
    if (field.requiredImport) return true; // locked on
    if (!requested) return field.default !== false;
    return requested.has(field.key);
  });
  return fields.length ? fields : dataset.fields.filter((f) => f.default !== false);
}

function importCompatibility(dataset, fields) {
  if (!dataset.importCompatible) {
    return { compatible: false, message: dataset.importNote || 'This is a reporting export and is not intended to be re-imported.' };
  }
  const missingCritical = dataset.fields
    .filter((f) => f.importCritical || f.requiredImport)
    .filter((f) => !fields.some((selected) => selected.key === f.key));
  if (missingCritical.length) {
    return {
      compatible: false,
      message: `Reporting export. Re-import needs: ${missingCritical.map((f) => f.label).join(', ')}.`
    };
  }
  return { compatible: true, message: dataset.importNote || 'This file can be imported back into EduProject.' };
}

function applyDatasetSupports(dataset, filters) {
  const supports = new Set(dataset.supports || []);
  const sanitized = { ...filters };
  if (!supports.has('academicYear')) sanitized.academicYear = 'all';
  if (!supports.has('grades')) sanitized.grades = [];
  if (!supports.has('sections')) sanitized.sections = [];
  if (!supports.has('subjects')) sanitized.subjects = [];
  if (!supports.has('exams')) sanitized.exams = [];
  if (!supports.has('semesters')) sanitized.semesters = [];
  if (!supports.has('statuses')) sanitized.statuses = [];
  if (!supports.has('teachers')) sanitized.teachers = [];
  if (!supports.has('categories')) sanitized.categories = [];
  if (!supports.has('dates')) { sanitized.from = null; sanitized.to = null; }
  if (!supports.has('search')) sanitized.search = '';
  return sanitized;
}

async function buildContext({ schoolId, filters, dataset }) {
  const schoolObjectId = mongoose.Types.ObjectId.isValid(String(schoolId))
    ? new mongoose.Types.ObjectId(String(schoolId))
    : schoolId;
  const ctx = { schoolId, schoolObjectId, filters, dataset, resolvedYearName: null, academicYearDoc: null };
  if (filters.academicYear && filters.academicYear !== 'all') {
    const years = await AcademicYear.find({ schoolId: schoolObjectId }).select('name isCurrent startDate').lean();
    if (filters.academicYear === 'current') {
      const current = years.find((y) => y.isCurrent) || years.sort((a, b) => new Date(b.startDate) - new Date(a.startDate))[0];
      if (!current) {
        // Never let "current academic year" quietly become "all years": a school
        // with no academic-year record gets a clear choice instead of a file whose
        // scope does not match what was asked for.
        throw validationError(
          'No current academic year is configured for this school. Choose a specific year or All academic years.',
          'year_unavailable'
        );
      }
      ctx.academicYearDoc = current;
      ctx.resolvedYearName = current.name;
    } else {
      ctx.academicYearDoc = years.find((y) => y.name === filters.academicYear) || null;
      ctx.resolvedYearName = filters.academicYear;
    }
  }
  return ctx;
}

async function loadRows(dataset, ctx, filter, { limit } = {}) {
  let rows;
  if (dataset.iterate) rows = await dataset.iterate(ctx, filter, limit);
  else {
    let query = dataset.model.find(filter).sort(dataset.sort || {});
    if (limit) query = query.limit(limit);
    const docs = await query.lean();
    rows = docs.map((doc) => dataset.map(doc, ctx));
  }
  if (limit && rows.length > limit) rows = rows.slice(0, limit);
  return rows;
}

function project(rows, fields) {
  return rows.map((row) => fields.map((field) => {
    const value = row[field.key];
    if (value === undefined || value === null) return '';
    return value;
  }));
}

async function countRows(dataset, ctx, filter) {
  if (dataset.count) return dataset.count(ctx, filter);
  if (dataset.model) return dataset.model.countDocuments(filter);
  const rows = await loadRows(dataset, ctx, filter);
  return rows.length;
}

/**
 * Resolve a validated export request into everything the route needs.
 */
async function prepareExport({ schoolId, datasetKey, fields: selectedFields, filters: rawFilters }) {
  const dataset = DATASET_BY_KEY.get(String(datasetKey || ''));
  if (!dataset) throw validationError('Unknown export type.', 'unknown_dataset');
  const normalized = normalizeFilters(rawFilters);
  const supports = new Set(dataset.supports || []);
  if (!supports.has('academicYear') && normalized.academicYear && normalized.academicYear !== 'all') {
    throw validationError(`${dataset.label} is not scoped to an academic year.`, 'year_not_applicable');
  }
  const filters = applyDatasetSupports(dataset, normalized);
  const fields = resolveFields(dataset, selectedFields);
  const ctx = await buildContext({ schoolId, filters, dataset });
  const filter = await dataset.buildFilter(ctx);
  const compatibility = importCompatibility(dataset, fields);
  return { dataset, fields, filters, ctx, filter, compatibility };
}

async function previewExport(params, { sampleLimit = 5 } = {}) {
  const prepared = await prepareExport(params);
  const count = await countRows(prepared.dataset, prepared.ctx, prepared.filter);
  const sampleRows = await loadRows(prepared.dataset, prepared.ctx, prepared.filter, { limit: sampleLimit });
  return {
    dataset: datasetPublicView(prepared.dataset),
    fields: prepared.fields.map((f) => ({ key: f.key, label: f.label })),
    count,
    sample: project(sampleRows, prepared.fields),
    importCompatibility: prepared.compatibility,
    filters: summarizeFilters(prepared.filters, prepared.ctx)
  };
}

function summarizeFilters(filters, ctx) {
  return {
    academicYear: filters.academicYear === 'current'
      ? `Current${ctx.resolvedYearName ? ` (${ctx.resolvedYearName})` : ''}`
      : filters.academicYear === 'all' ? 'All years' : filters.academicYear,
    grades: filters.grades,
    sections: filters.sections,
    semesters: filters.semesters,
    subjects: filters.subjects.length,
    exams: filters.exams.length,
    teachers: filters.teachers.length,
    statuses: filters.statuses,
    categories: filters.categories,
    from: filters.from ? isoDate(filters.from) : '',
    to: filters.to ? isoDate(filters.to) : '',
    search: filters.search
  };
}

function hasActiveFilters(filters) {
  return filters.academicYear !== 'all'
    || filters.grades.length || filters.sections.length || filters.subjects.length
    || filters.exams.length || filters.semesters.length || filters.statuses.length
    || filters.teachers.length || filters.categories.length || filters.from || filters.to || filters.search;
}

function filenameFor(dataset, fields, filters, ctx, format) {
  const meta = FORMATS.find((f) => f.key === format) || FORMATS[0];
  const yearPart = filters.academicYear === 'current' && ctx.resolvedYearName
    ? ctx.resolvedYearName
    : filters.academicYear !== 'all' ? filters.academicYear : 'all-years';
  const suffix = filters.grades.length
    ? `-grade${filters.grades.join('-')}`
    : '';
  const safe = (text) => String(text).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return `${safe(dataset.key)}_${safe(yearPart)}${safe(suffix)}.${meta.extension}`;
}

/**
 * The bounded option lists the wizard needs (academic years, classes,
 * sections, subjects, exams, staff). These are configuration lists, not
 * student records: the browser never receives the student body just to fill a
 * dropdown.
 */
async function options(schoolId) {
  const schoolObjectId = mongoose.Types.ObjectId.isValid(String(schoolId))
    ? new mongoose.Types.ObjectId(String(schoolId))
    : schoolId;

  const [yearDocs, studentGrades, studentSections, classDocs, subjects, exams, staff, studentYears, markYears, examYears] = await Promise.all([
    AcademicYear.find({ schoolId: schoolObjectId }).select('name isCurrent startDate').sort({ startDate: -1 }).lean(),
    Student.distinct('grade', { schoolId: schoolObjectId }),
    Student.distinct('section', { schoolId: schoolObjectId }),
    ClassModel.find({ schoolId: schoolObjectId }).select('gradeLevel section name').sort({ gradeLevel: 1, section: 1 }).lean(),
    Subject.find({ schoolId: schoolObjectId }).select('name gradeLevel stream').sort({ gradeLevel: 1, name: 1 }).limit(1000).lean(),
    Exam.find({ schoolId: schoolObjectId }).select('title gradeLevel semester academicYear').sort({ createdAt: -1 }).limit(500).lean(),
    Admin.find({ schoolId: schoolObjectId }).select('fullName role').sort({ fullName: 1 }).limit(1000).lean(),
    Student.distinct('academicYear', { schoolId: schoolObjectId }),
    Mark.distinct('academicYear', { schoolId: schoolObjectId }),
    Exam.distinct('academicYear', { schoolId: schoolObjectId })
  ]);

  const yearValues = new Map();
  for (const year of yearDocs) {
    if (year.name) yearValues.set(String(year.name), { value: String(year.name), label: String(year.name), isCurrent: !!year.isCurrent });
  }
  for (const value of [...studentYears, ...markYears, ...examYears]) {
    if (!value) continue;
    if (!yearValues.has(String(value))) yearValues.set(String(value), { value: String(value), label: String(value), isCurrent: false });
  }
  const academicYears = [...yearValues.values()];
  // The same effective current year buildContext() uses: the flagged year, or the
  // most recent start date. Exposed as a name (not a flag) so the picker can show
  // "Current academic year (2026-2027)" without pretending the school flagged it.
  const currentYearDoc = yearDocs.find((year) => year.isCurrent) || yearDocs[0] || null;

  const grades = [...new Set([...studentGrades, ...classDocs.map((c) => c.gradeLevel)].filter((g) => Number.isInteger(g)))].sort((a, b) => a - b);
  const sections = [...new Set([...studentSections, ...classDocs.map((c) => c.section)].map((s) => str(s)).filter(Boolean))].sort();

  const classPairs = classDocs.map((c) => ({ grade: c.gradeLevel, section: str(c.section), name: str(c.name) || `${c.gradeLevel}${str(c.section)}` }));

  return {
    academicYears,
    currentAcademicYear: currentYearDoc ? str(currentYearDoc.name) : '',
    grades,
    sections,
    classes: classPairs,
    subjects: subjects.map((s) => ({ id: String(s._id), name: str(s.name), gradeLevel: s.gradeLevel, stream: str(s.stream) })),
    exams: exams.map((e) => ({ id: String(e._id), title: str(e.title), gradeLevel: e.gradeLevel, semester: e.semester, academicYear: str(e.academicYear) })),
    staff: staff.map((s) => ({ id: String(s._id), fullName: str(s.fullName), role: humanize(s.role) })),
    activityCategories: Object.entries(CATEGORY_LABELS).map(([value, label]) => ({ value, label })),
    semesters: [{ value: 1, label: 'Semester 1' }, { value: 2, label: 'Semester 2' }]
  };
}

module.exports = {
  CATEGORY_DEFS,
  DATASETS,
  DATASET_BY_KEY,
  FORMATS,
  GROUP_LABELS,
  MAX_XLSX_ROWS,
  buildCsv,
  buildCsvStreamHeader,
  buildJson,
  csvRow,
  catalogue,
  countRows,
  datasetPublicView,
  filenameFor,
  hasActiveFilters,
  importCompatibility,
  loadRows,
  options,
  prepareExport,
  previewExport,
  project,
  summarizeFilters
};
