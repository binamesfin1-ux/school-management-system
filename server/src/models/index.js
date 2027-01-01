const mongoose = require('mongoose');

// The academic-structure entities (Class, Department, Classroom,
// HomeroomAssignment) live in their own file because they are the newest part of
// the schema and the one file here is already very long. They are re-exported at
// the bottom of this file with every other model so `require('../models')` keeps
// working exactly as before.
const {
  ClassSchema,
  DepartmentSchema,
  ClassroomSchema,
  HomeroomAssignmentSchema
} = require('./academic');

const AcademicHistoryEntrySubdoc = new mongoose.Schema({
  type: { type: String, enum: ['promotion', 'transfer', 'withdrawal', 'reactivation', 'enrollment'], required: true },
  fromGrade: { type: Number },
  toGrade: { type: Number },
  fromSection: { type: String },
  // Year-aware promotion history. Older entries have none of these fields and
  // remain readable; new promotions always record the source and target year so
  // a transcript can distinguish "Grade 9 in 2025/26" from "Grade 9 in 2026/27".
  fromAcademicYear: { type: String, default: '' },
  toAcademicYear: { type: String, default: '' },
  fromStream: { type: String, default: '' },
  toStream: { type: String, default: '' },
  academicYearId: { type: mongoose.Schema.Types.ObjectId, ref: 'AcademicYear', default: null },
  promotionBatchId: { type: mongoose.Schema.Types.ObjectId, ref: 'PromotionBatch', default: null },
  reason: { type: String, default: '' },
  notes: { type: String, default: '' },
  date: { type: Date, default: Date.now }
}, { _id: true });

// A permanent, append-only trail of every status a student has held, mirroring
// academicHistory for the `status` enum. Written by suspend/restore and the
// student-lifecycle routes (promote/transfer/withdraw/reactivate) with the
// actor who changed it, so a school can always answer "who moved this student
// to transferred and when" even after the AuditLog row is purged.
const StatusHistoryEntrySubdoc = new mongoose.Schema({
  status: { type: String, enum: ['active', 'graduated', 'transferred', 'withdrawn', 'suspended', 'inactive'], required: true },
  reason: { type: String, default: '' },
  date: { type: Date, default: Date.now },
  changedBy: { type: String, default: '' }
}, { _id: true });

const EmergencyContactSubdoc = new mongoose.Schema({
  name: { type: String, default: '' },
  relation: { type: String, default: '' },
  phone: { type: String, default: '' },
  altPhone: { type: String, default: '' },
  email: { type: String, default: '' },
  address: { type: String, default: '' },
  // When more than one contact is listed the primary one is who the school
  // calls first. Nothing else on this schema depends on it, but the profile
  // screen sorts on it and it stops two contacts both claiming to be primary.
  isPrimary: { type: Boolean, default: false }
}, { _id: true });

// Ethiopian address collar, matching how the wizard asks a family for its
// address on paper. Every field optional so existing students need no backfill.
const AddressSubdoc = new mongoose.Schema({
  country: { type: String, default: '' },
  region: { type: String, default: '' },
  city: { type: String, default: '' },
  subCity: { type: String, default: '' },
  woreda: { type: String, default: '' },
  kebele: { type: String, default: '' },
  houseNumber: { type: String, default: '' },
  street: { type: String, default: '' },
  postal: { type: String, default: '' }
}, { _id: false });

const StudentDocumentSubdoc = new mongoose.Schema({
  filePath: { type: String, required: true },
  fileName: { type: String, default: '' },
  type: { type: String, default: 'other' },
  description: { type: String, default: '' },
  mimeType: { type: String, default: '' },
  sizeBytes: { type: Number, default: 0 },
  uploadedAt: { type: Date, default: Date.now },
  uploadedBy: { type: String, default: '' }
}, { _id: true });

const SchoolSchema = new mongoose.Schema({
  name: { type: String, required: true },
  // Platform-level identifier shown on the owner's registry and used to hand a
  // school over to support staff without quoting the Mongo id. Deliberately has
  // NO default: a field that is simply absent is skipped by the sparse unique
  // index below, whereas defaulting to '' would make every legacy school claim
  // the same code and fail the index.
  code: { type: String, trim: true, uppercase: true },
  // Registration details the platform owner records. None of it is academic
  // data: it says who runs the school and where to reach them.
  contactName: { type: String, default: '' },
  contactEmail: { type: String, default: '' },
  contactPhone: { type: String, default: '' },
  region: { type: String, default: '' },
  address: { type: String, default: '' },
  // Owner-only remarks (support history, onboarding notes). Never rendered in a
  // school workspace.
  notes: { type: String, default: '' },
  // The school's Director, resolved to the staff account that holds the role.
  // This is what makes assignment an explicit relationship rather than an
  // emergent one: a school is "unmanaged" exactly while this is null.
  directorAdminId: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  directorAssignedAt: { type: Date, default: null },
  directorAssignedBy: { type: String, default: '' },
  // Assignment/reassignment trail. Append-only: the current Director lives in
  // directorAdminId, every predecessor stays here so the owner can see the chain.
  directorHistory: {
    type: [{
      adminId: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
      fullName: { type: String, default: '' },
      assignedAt: { type: Date, default: Date.now },
      assignedBy: { type: String, default: '' },
      endedAt: { type: Date, default: null },
      endedBy: { type: String, default: '' },
      reason: { type: String, default: '' }
    }],
    default: []
  },
  // Retired-but-not-deleted. The owner deletes a school only after destroying
  // it; archiving keeps the record (and its audit trail) while removing it from
  // the active registry.
  archived: { type: Boolean, default: false },
  archivedAt: { type: Date, default: null },
  archivedReason: { type: String, default: '' },
  suspended: { type: Boolean, default: false },
  suspensionReason: { type: String, default: '' },
  suspensionStartsAt: { type: Date, default: null },
  // Plan flags. A newly registered school starts on the paid plan (the trial
  // runs on the same features); a free school explicitly clears both flags.
  isPremium: { type: Boolean, default: true },
  premium: {
    active: { type: Boolean, default: true },
    plan: { type: String, default: '' }
  },
  trial: {
    active: { type: Boolean, default: false },
    startsAt: { type: Date, default: null },
    endsAt: { type: Date, default: null },
    limits: { type: String, default: '' }
  },
  // Which pages of each specialist workspace the director may open, keyed by
  // workspace ('academics' / 'registrar') and then by nav segment. Owned by the
  // specialist roles themselves: routes/academics.js and routes/registrar.js
  // expose it as their '/oversight' endpoints.
  directorOversight: { type: Object, default: {} },
  // What a printed report card shows for this school (logo, rank, attendance
  // block, header/footer note), edited from the Report Cards page. Flat object
  // like directorOversight so it can be patched without a migration.
  reportCardTemplate: { type: Object, default: {} },
  // School branding chosen by the director under Settings. A path under
  // /uploads/branding (publicly served) so every workspace shell can render it.
  logo: { type: String, default: '' },
  // When any school-wide setting last changed. Settings are edited from several
  // places (logo, pass rules, EES subjects, rating criteria), so this one stamp
  // is what the Settings header reports as "last saved" instead of each page
  // guessing from its own local state.
  settingsUpdatedAt: { type: Date, default: null },
  // Per-school atomic counters for generated student IDs, keyed
  // "<PREFIX>-<year>". Incremented with $inc so two concurrent approvals
  // cannot be handed the same ID.
  idSeq: { type: Object, default: {} },
  createdAt: { type: Date, default: Date.now }
});

// Sparse so the majority of schools (created before codes existed) are simply
// not indexed; any school that is given a code must be given a unique one.
SchoolSchema.index({ code: 1 }, { unique: true, sparse: true });
// The registry resolves the Director for every row, so keep it index-backed.
SchoolSchema.index({ directorAdminId: 1 });
SchoolSchema.index({ name: 1 });

// A platform pricing plan. Plans are platform-wide (no schoolId) and the
// super-admin configures them; each school's Subscription points at one.
const PaymentPlanSchema = new mongoose.Schema({
  name: { type: String, required: true },
  monthlyFee: { type: Number, required: true, default: 0 },
  currency: { type: String, default: 'ETB' },
  graceDays: { type: Number, default: 3 },
  features: { type: [String], default: [] },
  isActive: { type: Boolean, default: true },
  createdAt: { type: Date, default: Date.now }
});

// One billing cycle record per school. The scheduler evaluates due dates and
// suspensions from these rows; verifying a payment extends `dueDate`.
const SubscriptionSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true, unique: true },
  planId: { type: mongoose.Schema.Types.ObjectId, ref: 'PaymentPlan', default: null },
  planName: { type: String, default: '' },
  monthlyFee: { type: Number, default: 0 },
  currency: { type: String, default: 'ETB' },
  // active | approaching_due | overdue | suspended | inactive
  status: { type: String, default: 'active' },
  dueDate: { type: Date, default: null },
  lastPaymentDate: { type: Date, default: null },
  graceDays: { type: Number, default: 3 },
  reminderLastLevel: { type: String, default: '' },
  reminderLastSent: { type: Date, default: null },
  updatedAt: { type: Date, default: Date.now }
}, { timestamps: true });

// A registration/admission payment recorded against a school. The platform no
// longer bills schools, so the only payments kept here are the ones a registrar
// records when a new student is admitted.
const PaymentSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  amount: { type: Number, required: true },
  currency: { type: String, default: 'ETB' },
  method: { type: String, default: '' },
  reference: { type: String, default: '' },
  senderName: { type: String, default: '' },
  senderPhone: { type: String, default: '' },
  receivedAt: { type: Date, default: null },
  status: { type: String, enum: ['pending', 'verified', 'rejected'], default: 'pending' },
  receipt: {
    filePath: { type: String, default: '' },
    fileName: { type: String, default: '' },
    rawText: { type: String, default: '' },
    extracted: { type: Object, default: {} },
    // Fingerprints of the receipt image itself, so the same card cannot be
    // reused across registrations. See services/receiptDedupe.js.
    sha256: { type: String, default: '' },
    phash: { type: String, default: '' }
  },
  verifiedBy: { type: String, default: '' },
  verifiedAt: { type: Date, default: null },
  notes: { type: String, default: '' },
  // Set when this payment row was created by approving a registration, so a
  // retried approval can find the row it already wrote instead of charging twice.
  registrationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Registration', default: null },
  // Subscription billing (the plan/payment gateway this row settles).
  subscriptionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Subscription', default: null },
  planId: { type: mongoose.Schema.Types.ObjectId, ref: 'PaymentPlan', default: null },
  planName: { type: String, default: '' },
  provider: { type: String, default: '' },
  providerRef: { type: String, default: '' },
  providerIntentId: { type: String, default: '' },
  paymentUrl: { type: String, default: '' },
  initiatedBy: { type: String, default: '' },
  initiatedAt: { type: Date, default: null },
  coverPeriodStart: { type: Date, default: null },
  coverPeriodEnd: { type: Date, default: null },
  callbackData: { type: Object, default: {} },
  createdAt: { type: Date, default: Date.now }
});

PaymentSchema.index({ schoolId: 1, registrationId: 1 });
PaymentSchema.index({ schoolId: 1, 'receipt.sha256': 1 });

const AdminSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  username: { type: String, required: true },
  fullName: { type: String, required: true },
  email: { type: String, default: '' },
  // The staff profile grew beyond the name so the school has a way to reach the
  // person and their family in an emergency. Every field optional so existing
  // staff need no backfill; the Profile page renders what is recorded.
  phone: { type: String, default: '' },
  address: { type: String, default: '' },
  dateOfBirth: { type: Date, default: null },
  emergencyContacts: { type: [EmergencyContactSubdoc], default: [] },
  passwordHash: { type: String, required: true },
  role: { type: String, enum: ['admin', 'academics', 'homeroom_teacher', 'subject_teacher', 'registrar', 'cafeteria_manager'], default: 'admin' },
  // Lets the school switch a staff account off without deleting it, so the
  // records that name the person (marks entered, attendance recorded, audit
  // trail) keep resolving to a real account. Defaults to true, which is also
  // what every document already in the collection reads back as, so existing
  // staff are unaffected and no backfill is required.
  isActive: { type: Boolean, default: true },
  // Why an account was switched off, shown on the staff list.
  inactiveReason: { type: String, default: '' },
  // Director-defined organisational bucket the person belongs to (e.g.
  // "Natural Science", "Support"). Purely a label: it never affects what the
  // account is allowed to do, which stays governed by role + permissions.
  categoryId: { type: mongoose.Schema.Types.ObjectId, ref: 'StaffCategory', default: null },
  // A district/regional exam creator (the account that prepares the shared
  // regional paper, e.g. the "Oromia Bureau" account). Flagged accounts may
  // create and manage exams regardless of role, alongside the teachers who have
  // subjects assigned to them. Directors and academics stay read-only.
  higherExamCreator: { type: Boolean, default: false },
  // The school's own department/work-unit label for this staff account,
  // searchable from the staff screen (e.g. "Administration", "Teaching",
  // "Support", "Management").
  department: { type: String, default: '' },
  homeroomGrade: { type: Number, default: null },
  homeroomSection: { type: String, default: null },
  isOnline: { type: Boolean, default: false },
  lastSeen: { type: Date, default: null },
  aiMemory: {
    name: { type: String, default: '' },
    preferredName: { type: String, default: '' },
    job: { type: String, default: '' },
    hobbies: { type: String, default: '' },
    goals: { type: String, default: '' },
    subjects: { type: String, default: '' },
    language: { type: String, default: '' },
    responseStyle: { type: String, default: '' },
    notes: { type: String, default: '' },
    facts: { type: [String], default: [] },
    // The last model the user picked in the BnexusAI chat. Every AI feature
    // resolves it through getUserPreferredModel() so the choice follows the
    // user across the whole platform, not just the chat.
    model: { type: String, default: '' }
  },
  resetToken: { type: String, default: null },
  resetTokenExpiry: { type: Date, default: null },
  // Base64 data URL, same shape the student portal already uses, so a staff
  // member can set a profile photo from the Profile page.
  profileImage: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now }
});
AdminSchema.index({ schoolId: 1, username: 1 }, { unique: true });

const SuperAdminSchema = new mongoose.Schema({
  username: { type: String, required: true, unique: true },
  passwordHash: { type: String, required: true },
  fullName: { type: String, default: '' },
  email: { type: String, default: '' },
  profileImage: { type: String, default: '' },
  resetToken: { type: String, default: null },
  resetTokenExpiry: { type: Date, default: null },
  mustChangePassword: { type: Boolean, default: true },
  createdAt: { type: Date, default: Date.now }
});
const StudentSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  studentId: { type: String, required: true },
  // Optional additional sign-in name. The studentId remains the stable internal
  // identity used by marks, attendance and report cards; a username change only
  // writes this field, so no academic relationship is ever re-keyed.
  loginUsername: { type: String, default: '' },
  firstName: { type: String, required: true },
  lastName: { type: String, required: true },
  passwordHash: { type: String, default: '' },
  sex: { type: String, enum: ['M', 'F'], default: 'M' },
  age: { type: Number, default: null },
  grade: { type: Number, required: true },
  section: { type: String, default: 'A' },
  stream: { type: String, default: null },
  profileImage: { type: String, default: '' },
  // A short self-description shown on the student's profile header. Optional;
  // defaults to '' so no existing student needs a backfill.
  bio: { type: String, default: '' },
  // The only thing the ID card's QR encodes. A random token rather than the
  // Mongo id, so a lost card can be reissued without touching anything else
  // and a printed code cannot be used to guess other records.
  // Sparse: existing students have no card until one is issued.
  cardCode: { type: String, default: null },
  // Kitchen flags. Surfaced at the meal station so a tray is never handed to a
  // student with a known allergy, and shown on the serving roster.
  // Defaulted rather than required, so existing students need no backfill.
  allergies: { type: [String], default: [] },
  diet: {
    type: String,
    enum: ['regular', 'vegetarian', 'vegan', 'halal', 'no-beef', 'no-pork', 'gluten-free', 'diabetic', 'other'],
    default: 'regular'
  },
  dietNote: { type: String, default: '' },
  faydaIdPath: { type: String, default: '' },
  // The Fayda number itself, not just the scan. faydaIdPath only holds the uploaded
  // image, so the number the applicant typed was collected by the wizard and then
  // discarded -- there was nowhere to put it. Kept beside the scan so both halves of
  // the ID stay together.
  faydaId: { type: String, default: '' },
  academicYear: { type: String, default: '' },
  // The enrollment row this student's current grade/section/stream comes from.
  // Student keeps those scalar fields for backward compatibility, but a
  // StudentEnrollment preserves the same placement for every past year.
  currentEnrollmentId: { type: mongoose.Schema.Types.ObjectId, ref: 'StudentEnrollment', default: null },
  email: { type: String, default: '' },
  // Contact number collected at registration. Absent here, so it was silently
  // stripped from both the wizard approval and registrar-entered students.
  phone: { type: String, default: '' },
  isVerified: { type: Boolean, default: false },
  isOnline: { type: Boolean, default: false },
  lastSeen: { type: Date, default: null },
  isSuspended: { type: Boolean, default: false },
  suspensionReason: { type: String, default: '' },
  discussionStatus: { type: String, enum: ['normal', 'suspended', 'banned'], default: 'normal' },
  discussionReason: { type: String, default: '' },
  // Behaviour/risk tracking. services/behavior.js writes these on save, but they
  // were missing here, so strict mode stripped them and every student read back
  // as "Safe". Analytics risk reporting depends on them being persisted.
  behaviorScore: { type: Number, default: 100, min: 0, max: 100 },
  riskLevel: { type: String, enum: ['Safe', 'Watch', 'High Risk', 'Critical'], default: 'Safe' },
  isPrivate: { type: Boolean, default: false },
  mustChangePassword: { type: Boolean, default: true },
  status: { type: String, enum: ['active', 'graduated', 'transferred', 'withdrawn', 'suspended', 'inactive'], default: 'active' },
  lastUpdated: { type: Date, default: Date.now },
  // BnexusAI personalization. Present on students too — the chat already reads
  // and writes user.aiMemory for both portals, but without the schema field
  // Mongoose strict mode silently dropped it for students, so their memory and
  // saved model never persisted.
  aiMemory: {
    name: { type: String, default: '' },
    preferredName: { type: String, default: '' },
    job: { type: String, default: '' },
    hobbies: { type: String, default: '' },
    goals: { type: String, default: '' },
    subjects: { type: String, default: '' },
    language: { type: String, default: '' },
    responseStyle: { type: String, default: '' },
    notes: { type: String, default: '' },
    facts: { type: [String], default: [] },
    model: { type: String, default: '' }
  },
  // Academic history
  previousSchool: {
    name: { type: String, default: '' },
    address: { type: String, default: '' },
    attendedFrom: { type: Date, default: null },
    attendedTo: { type: Date, default: null },
    leavingReason: { type: String, default: '' }
  },
  // Where the family lives. Collected by the wizard and the registrar's form;
  // before this subdoc existed those inputs were silently stripped by Mongoose
  // strict mode, so admissions had no way to record a home address.
  address: { type: AddressSubdoc, default: () => ({}) },
  emergencyContacts: { type: [EmergencyContactSubdoc], default: [] },
  // When this student joined the school and in which grade. Full admission
  // history beyond the first enrolment is maintained through academicHistory;
  // admissionDate is the single "started on" date every screen wants.
  admissionDate: { type: Date, default: null },
  admittedGrade: { type: Number, default: null },
  admissionNotes: { type: String, default: '' },
  // Append-only status trail, one entry per status change (see the subdoc
  // comment above). Defaulted so pre-existing students read back as-is.
  statusHistory: { type: [StatusHistoryEntrySubdoc], default: [] },
  // Password reset by email. Without these fields the reset flow silently wrote
  // nothing (Mongoose strict mode strips unknown paths), so student password
  // recovery could never work.
  resetToken: { type: String, default: null },
  resetTokenExpiry: { type: Date, default: null },
  medicalInfo: {
    allergies: { type: String, default: '' },
    medications: { type: String, default: '' },
    conditions: { type: String, default: '' },
    bloodType: { type: String, default: '' }
  },
  documents: {
    type: [StudentDocumentSubdoc],
    default: []
  },
  previousReportCardDocument: { type: mongoose.Schema.Types.ObjectId, ref: 'ApplicationDocument', default: null },
  previousReportCardPath: { type: String, default: '' },
  registrationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Registration', default: null },
  graduatedDate: { type: Date, default: null },
  transferredTo: { type: String, default: '' },
  // The destination school as an id, so a transfer history can resolve the other
  // side's name/logo long after the move. `transferredTo` above stays the
  // human-readable name recorded by the older outbound-only lifecycle flow.
  transferredToSchoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', default: null },
  withdrawnDate: { type: Date, default: null },
  transferReason: { type: String, default: '' },
  academicHistory: { type: [AcademicHistoryEntrySubdoc], default: [] }
});
StudentSchema.index({ schoolId: 1, studentId: 1 }, { unique: true });
// A chosen login username is unique within its school, but blank values (the
// default for every existing student) must not collide.
StudentSchema.index(
  { schoolId: 1, loginUsername: 1 },
  { unique: true, partialFilterExpression: { loginUsername: { $gt: '' } } }
);

// ---------------------------------------------------------------------------
// Student ID cards
// ---------------------------------------------------------------------------
// One row per physical card ever issued for a student. The card QR encodes only
// the card's signed `cardCode` (see utils/cardCode.js) -- a random, HMAC-signed
// token that resolves back to this row on scan and carries no personal data, so
// a printed or lost card names the student but reveals nothing about them and
// cannot be edited into someone else's code.
//
// Lifecycle: a student holds at most one live card. `kind` records how the row
// came to be -- original (first issue), renewal (validity extended on the same
// card), replacement (a fresh card printed because the old one was lost or
// damaged). `status` reflects whether the card can still be scanned: `active`,
// or terminal `revoked` / `expired`. `history` appends one entry per transition
// with the acting staff member's name, mirroring Student.statusHistory.
const CardHistoryEntrySubdoc = new mongoose.Schema({
  event: {
    type: String,
    enum: ['issued', 'renewed', 'replaced', 'revoked', 'expired'],
    required: true
  },
  at: { type: Date, default: Date.now, required: true },
  by: { type: String, default: '' },
  reason: { type: String, default: '' }
}, { _id: false });

const StudentCardSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  // Matches Student.studentId (the human-facing number), not the Mongo ObjectId.
  studentId: { type: String, ref: 'Student', required: true },
  // The signed token printed on the card. Unique within a school so a scan is a
  // single indexed lookup; the signature is verified again on every check.
  cardCode: { type: String, required: true },
  status: {
    type: String,
    enum: ['active', 'revoked', 'expired'],
    default: 'active'
  },
  kind: {
    type: String,
    enum: ['original', 'renewal', 'replacement'],
    default: 'original'
  },
  issuedAt: { type: Date, default: Date.now },
  // Cards are printed for a validity window (~10 months); renewal re-arms it.
  // null means "no expiry" (has to be set explicitly at issue time).
  expiresAt: { type: Date, default: null },
  issuedBy: { type: String, default: '' },
  reason: { type: String, default: '' },
  // The code this one replaced, so the printed set can show the line a
  // replacement came from. Null for original issues.
  previousCode: { type: String, default: null },
  history: { type: [CardHistoryEntrySubdoc], default: [] },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});

// A school scans by code, so the code lookup must be a single index hit.
StudentCardSchema.index({ schoolId: 1, cardCode: 1 }, { unique: true });
// At most one *live* card per student at a time: the partial filter leaves the
// constraint off the terminal rows so a student's card history stays readable.
StudentCardSchema.index(
  { schoolId: 1, studentId: 1 },
  { unique: true, partialFilterExpression: { status: 'active' } }
);
// History lists are newest-first reads.
StudentCardSchema.index({ schoolId: 1, studentId: 1, createdAt: -1 });

const SubjectSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  name: { type: String, required: true },
  gradeLevel: { type: Number, required: true },
  stream: { type: String, default: null },
  isEes: { type: Boolean, default: false }
}, { timestamps: true });
// The subject directory is always school-scoped and usually filtered by grade
// and stream. This is deliberately not unique: legacy databases may already
// contain duplicate configurations, and the API reports those as curriculum
// health issues instead of failing index creation on boot.
SubjectSchema.index({ schoolId: 1, gradeLevel: 1, stream: 1, name: 1 });

const TeacherAssignmentSchema = new mongoose.Schema({
  adminId: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', required: true },
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  assignmentType: { type: String, enum: ['subject', 'homeroom'], required: true },
  subjectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Subject', default: null },
  gradeLevel: { type: Number, default: null },
  section: { type: String, default: null }
});

const MarkSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  studentId: { type: String, ref: 'Student', required: true },
  subjectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Subject', required: true },
  // Effective score every reader consumes. Derived, never authored directly:
  //   manualScore != null  -> a teacher entered this, so it wins
  //   else examScore       -> computed from exams flagged includeInFinalMark
  //   else null            -> nothing recorded yet
  score: { type: Number, min: 0, max: 100, default: null },
  manualScore: { type: Number, min: 0, max: 100, default: null },
  examScore: { type: Number, min: 0, max: 100, default: null },
  // Which exams fed examScore, so the marks screen can show a breakdown.
  examContributors: {
    type: [{ examId: { type: mongoose.Schema.Types.ObjectId, ref: 'Exam' }, title: String, score: Number, maxMarks: Number }],
    default: []
  },
  scoreSource: { type: String, enum: ['manual', 'exam', 'none'], default: 'none' },
  semester: { type: Number, enum: [1, 2], required: true },
  academicYear: { type: String, default: '' }
});
MarkSchema.index({ schoolId: 1, studentId: 1, subjectId: 1, semester: 1, academicYear: 1 }, { unique: true });

const PassRuleSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  grade: { type: Number, required: true, min: 1, max: 12 },
  passMark: { type: Number, required: true, min: 0, max: 100 }
}, { timestamps: true });
// One rule per grade per school. Without this a repeated save or two concurrent
// settings requests could create two rows and make the academic calculations
// dependent on which row Mongo happened to return first.
PassRuleSchema.index({ schoolId: 1, grade: 1 }, { unique: true });

const ExamSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  title: { type: String, required: true },
  gradeLevel: { type: Number, required: true },
  durationMinutes: { type: Number, default: 30 },
  status: { type: String, enum: ['pending', 'active', 'closed'], default: 'pending' },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', required: true },
  subjectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Subject', default: null },
  maxMarks: { type: Number, default: 10 },
  // Contribution of this exam to the final subject mark (out of 100), kept
  // deliberately separate from maxMarks (the raw maximum a student can score on
  // the paper). They often differ: a 40-mark paper may be worth only 20 of the
  // final grade. Left null on legacy exams, where maxMarks acted as the weight.
  weight: { type: Number, default: null, min: 0, max: 100 },
  semester: { type: Number, enum: [1, 2], default: 1 },
  academicYear: { type: String, default: '' },
  // Reference material handed to the student once the paper opens: a reading
  // passage, a constants/formula sheet, or both. The type is derived from what
  // the author actually supplied (`passage`, `constants` or `reference`); it is
  // empty on an ordinary paper. Students never receive these fields in a list —
  // only `hasReference` — so the passage cannot be read before the password gate.
  referenceType: { type: String, enum: ['', 'passage', 'constants', 'reference'], default: '' },
  referenceTitle: { type: String, default: '', trim: true, maxlength: 200 },
  referenceContent: { type: String, default: '', maxlength: 20000 },
  referenceConstants: { type: String, default: '', maxlength: 20000 },
  // Whether this exam's result contributes to the student's final mark.
  // Set by the exam creator. Informational exams (false) never write to Mark.
  includeInFinalMark: { type: Boolean, default: true },
  // Proctoring. When enabled (default), the server records in-page proctoring
  // signals and, when the browser extension is present, tab/URL activity. This is
  // report-only: observations are shown to staff and never auto-submit or fail a
  // paper. `requireProctorExtension` additionally refuses to open the paper until
  // the extension is detected; it is off by default so schools without the
  // extension can still run exams.
  proctorEnabled: { type: Boolean, default: true },
  requireProctorExtension: { type: Boolean, default: false },
  // Lockdown policy. `warn` keeps the paper open but asks the student to enter
  // secure mode (fullscreen), reports every focus loss and shows a blocking
  // reminder when they leave. `strict` additionally lets the server end the
  // sitting after sustained absence or repeated focus loss. `off` keeps
  // proctoring report-only. Freezing this on the session at start means editing
  // the exam mid-sitting cannot change the promise a student already agreed to.
  lockdownMode: { type: String, enum: ['off', 'warn', 'strict'], default: 'warn' },
  lockdownRequireFullscreen: { type: Boolean, default: true },
  lockdownGraceSeconds: { type: Number, default: 30 },
  lockdownAutoSubmitAfter: { type: Number, default: 3 },
  // On-screen calculator for exams that need one (maths, physics, chemistry).
  // The creator decides whether it is offered at all; when it is, each student
  // must enter this exam's password to open it, so one student cannot simply
  // leave it unlocked for the next. Only the bcrypt hash is stored — nobody,
  // including the creator, can read the password back out of the database.
  calculatorEnabled: { type: Boolean, default: false },
  calculatorPasswordHash: { type: String, default: '' },
  // The password students must enter here to sit the paper at all. It is set by
  // the exam creator and told to the class at the exam center; nothing is ever
  // sent back to the client, so the only ways in are to have been given it or
  // to brute-force the bcrypt hash. Exams created before this feature land with
  // an empty value and start immediately (legacy behaviour); every exam created
  // from the current admin form carries one.
  examPasswordHash: { type: String, default: '' },
  // When the creator schedules the exam to open. Kept separate from
  // `startedAt` (set the moment it actually went live) so a late activation is
  // visible afterwards instead of overwriting the intended time.
  scheduledStart: { type: Date, default: null },
  startedAt: { type: Date, default: null },
  // When the exam stops accepting new sessions. Optional: without it the paper
  // stays open until a creator closes it by hand.
  scheduledEnd: { type: Date, default: null },
  endedAt: { type: Date, default: null },
  resultsReleasedAt: { type: Date, default: null },
  // Background AI generation status (so generation survives navigation/refresh)
  aiGenerating: { type: Object, default: null },
  createdAt: { type: Date, default: Date.now }
});

// The exam document is serialized straight to the student in the exam-session
// response. Strip both hashes unconditionally rather than relying on every
// caller to remember, so neither the calculator secret nor the exam-entry
// password can leak through a new endpoint.
ExamSchema.set('toJSON', {
  transform(doc, ret) {
    delete ret.calculatorPasswordHash;
    delete ret.examPasswordHash;
    return ret;
  }
});

const ExamQuestionSchema = new mongoose.Schema({
  examId: { type: mongoose.Schema.Types.ObjectId, ref: 'Exam', required: true },
  questionText: { type: String, required: true },
  questionType: { type: String, enum: ['mcq', 'text'], default: 'mcq' },
  options: { type: [String], default: [] },
  correctAnswer: { type: String, default: '' },
  points: { type: Number, default: 1 },
  // Set when this question was pulled out of the shared QuestionBank. Copied
  // rather than referenced, so editing a bank entry later cannot silently
  // change a paper students have already sat.
  bankQuestionId: { type: mongoose.Schema.Types.ObjectId, ref: 'QuestionBank', default: null },
  // Difficulty is recorded once results exist (see computeItemAnalytics), from
  // the observed correct rate, so it reflects how the class actually did.
  difficultyBand: { type: String, enum: ['', 'easy', 'medium', 'hard'], default: '' }
});
ExamQuestionSchema.index({ examId: 1 });

// A reusable pool of questions owned by a school. Exam authoring currently
// starts from a blank page every time, so a teacher writing a unit test each
// term retypes the same questions. These live here instead and are copied into
// an ExamQuestion when picked.
const QuestionBankSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  subjectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Subject', default: null },
  gradeLevel: { type: Number, default: null },
  academicYear: { type: String, default: '' },
  semester: { type: Number, enum: [1, 2], default: 1 },
  questionText: { type: String, required: true },
  questionType: { type: String, enum: ['mcq', 'text'], default: 'mcq' },
  options: { type: [String], default: [] },
  correctAnswer: { type: String, default: '' },
  points: { type: Number, default: 1 },
  // Author-declared, so a teacher can file questions before anyone has sat them.
  // Observed difficulty comes from exam analytics instead.
  declaredDifficulty: { type: String, enum: ['easy', 'medium', 'hard'], default: 'medium' },
  tags: { type: [String], default: [] },
  // Usage tracking: how many papers use this, and when it was last used. Drives
  // "rotate these stale questions" and keeps popular items visible in the UI.
  timesUsed: { type: Number, default: 0 },
  lastUsedAt: { type: Date, default: null },
  // Platform-wide pool (item 17). A shared question is readable by every
  // school's authors on top of its own school, which is what lets a regional
  // gateway paper draw on one bank instead of ten copies of the same list.
  // Sharing is per question, never a whole bank: whoever wrote it decides.
  shared: { type: Boolean, default: false },
  sharedAt: { type: Date, default: null },
  sharedBy: { type: String, default: '' },
  // Provenance for questions filed automatically when an exam ends. `sourceExamQid`
  // is what makes the archive idempotent — the same paper being closed twice
  // (a reopen and a re-close) must not file its questions twice.
  sourceExamId: { type: mongoose.Schema.Types.ObjectId, ref: 'Exam', default: null },
  sourceExamQid: { type: mongoose.Schema.Types.ObjectId, default: null },
  sourceExamTitle: { type: String, default: '' },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});
// The bank browser filters by school + subject + grade and sorts by recency, so
// index that exact access pattern.
QuestionBankSchema.index({ schoolId: 1, subjectId: 1, gradeLevel: 1, createdAt: -1 });
QuestionBankSchema.index({ schoolId: 1, tags: 1 });
// The platform pool browses shared questions by grade/subject across schools.
QuestionBankSchema.index({ shared: 1, gradeLevel: 1, subjectId: 1, createdAt: -1 });
// Filing an ended exam's paper is idempotent per question.
QuestionBankSchema.index({ sourceExamQid: 1 }, { unique: true, sparse: true });

// One proctoring observation. Typed rather than a free-form Object so a
// malformed or hostile payload cannot smuggle arbitrary fields into the
// database and every consumer can rely on the shape. The set of allowed `type`
// values is owned by the server (services/proctor.js) and enforced in the
// ingest routes, never taken on trust from the page or the extension.
const ProctorEventSchema = new mongoose.Schema({
  type: { type: String, required: true },
  // Where the observation came from: the exam page itself, the browser
  // extension, the native exam shell, or an invigilator flagging the student by hand.
  source: { type: String, enum: ['page', 'extension', 'shell', 'admin'], default: 'page' },
  at: { type: Date, default: Date.now },
  // Idempotency key for shell exit reports: the same marker may be retried
  // across launches until the server confirms it, and must only be stored once.
  reportId: { type: String, default: '' },
  // How long the student was away, for focus-loss events (tab switch / window
  // blur). Zero for instantaneous events such as a copy or a blocked shortcut.
  durationMs: { type: Number, default: 0 },
  // For browsing events only: origin + path of the tab that took focus. The
  // query string is stripped before storage so a proctoring log never becomes a
  // credential/identifier leak.
  url: { type: String, default: '' },
  title: { type: String, default: '' },
  // Keyboard forensics, e.g. 'Ctrl+P', 'F12', 'PrintScreen'.
  keyCombo: { type: String, default: '' },
  detail: { type: String, default: '' },
  // `note` is the pre-existing admin-flag field; kept so historical rows still
  // render. New rows write `detail`.
  note: { type: String, default: '' },
  // Running violation total at the moment of the event, so a timeline can be
  // read without replaying the whole array.
  total: { type: Number, default: 0 },
  // Set when an invigilator flags the student by hand.
  by: { type: String, default: '' },
  // Camera evidence is stored as a random file in the private
  // `uploads/exam-evidence` directory. Only the authenticated proctor evidence
  // route can read it; this field is the basename, never a public URL.
  evidenceFile: { type: String, default: '' }
}, { _id: false });

const ExamSessionSchema = new mongoose.Schema({
  examId: { type: mongoose.Schema.Types.ObjectId, ref: 'Exam', required: true },
  studentId: { type: String, required: true },
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  startTime: { type: Date, default: Date.now },
  endTime: { type: Date, required: true },
  status: { type: String, enum: ['in_progress', 'submitted', 'invalidated'], default: 'in_progress' },
  // `cheatFlags` is the running total (kept for the live board and the behaviour
  // score); `cheatEvents` is the durable per-observation record the proctor
  // report reads. Proctoring is report-only: no count here ever auto-submits or
  // fails a paper.
  cheatFlags: { type: Number, default: 0 },
  cheatEvents: { type: [ProctorEventSchema], default: [] },
  // The browser extension is best-effort: a student who never installs it can
  // still sit the exam, but the paper records that it never checked in so an
  // invigilator knows the tab/URL coverage was partial rather than clean.
  proctorExtensionSeen: { type: Boolean, default: false },
  proctorExtensionVersion: { type: String, default: '' },
  // When the student acknowledged the monitoring notice on the start screen.
  monitoringConsentAt: { type: Date, default: null },
  // Lockdown policy frozen at start (see Exam above). A session with no value
  // predates the feature; it reads as `off` server-side, so deploying this can
  // never auto-submit a sitting that is already in progress.
  lockdownMode: { type: String, enum: ['off', 'warn', 'strict'], default: 'off' },
  // Set the moment the exam's policy is copied onto the sitting. It is the
  // "snapshot taken" marker: a session can legitimately be mode `off`, so the
  // mode alone cannot tell us whether this sitting has adopted its exam yet.
  lockdownSnapshotAt: { type: Date, default: null },
  // Set when the student actually enters the paper (secure mode, or the normal
  // paper when no fullscreen gate applies). Heartbeat and focus-loss enforcement
  // ignore the consent/gate screens, so reading the notice cannot auto-submit a
  // paper the student has not started.
  secureModeAt: { type: Date, default: null },
  lockdownRequireFullscreen: { type: Boolean, default: true },
  lockdownGraceSeconds: { type: Number, default: 30 },
  lockdownAutoSubmitAfter: { type: Number, default: 3 },
  // Focus-loss accounting. Only strict sittings increment this, and the same
  // debounce is used by the page, the extension and the WebSocket ingest.
  focusLostCount: { type: Number, default: 0 },
  lastFocusLossAt: { type: Date, default: null },
  // Proof the paper is still open. The page syncs every few seconds; a strict
  // sitting whose heartbeat is older than the grace period is ended by the
  // watchdog even if the tab was force-quit.
  lastHeartbeatAt: { type: Date, default: null },
  // One live client per sitting. A second tab or device with a different id is
  // refused while the first is still heartbeating, so the paper cannot be open
  // in two places. Reloads keep the same id (stored in sessionStorage).
  clientInstanceId: { type: String, default: '' },
  autoSubmittedAt: { type: Date, default: null },
  autoSubmittedReason: { type: String, default: '' },
  // Calculator state, kept separate from the proctoring counters above.
  // Using an allowed calculator is not cheating, so an unlock must never touch
  // cheatFlags — otherwise legitimate use would push a student towards the
  // 10-strike auto-submit. This is an audit trail for the invigilator only.
  calculatorUnlocked: { type: Boolean, default: false },
  calculatorUnlocks: { type: Number, default: 0 },
  // Wrong password guesses. Capped per session so the shared password cannot be
  // brute-forced, but it never counts as a violation either — a confused student
  // mistyping should not be punished, just locked out of the calculator.
  calculatorAttempts: { type: Number, default: 0 },
  calculatorLockedOut: { type: Boolean, default: false },
  calculatorEvents: { type: [Object], default: [] },
  activeElapsedSeconds: { type: Number, default: 0 },
  tempAnswers: { type: Object, default: null },
  score: { type: Number, default: null },
  createdAt: { type: Date, default: Date.now }
});

// The per-exam proctor report lists every sitting, most-flagged first.
ExamSessionSchema.index({ examId: 1, cheatFlags: -1 });
// The school-wide report orders observations by time across exams.
ExamSessionSchema.index({ schoolId: 1, 'cheatEvents.at': -1 });
// The lockdown watchdog scans strict, in-progress sittings by heartbeat age.
ExamSessionSchema.index({ status: 1, lockdownMode: 1, lastHeartbeatAt: 1 });
// Login/resume and the AI-during-exam guard ask "does this student have a live
// sitting?" and take the newest one.
ExamSessionSchema.index({ schoolId: 1, studentId: 1, status: 1, startTime: -1 });

const ExamAnswerSchema = new mongoose.Schema({
  sessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'ExamSession', required: true },
  questionId: { type: mongoose.Schema.Types.ObjectId, ref: 'ExamQuestion', required: true },
  studentAnswer: { type: String, default: '' },
  isCorrect: { type: Boolean, default: false },
  pointsEarned: { type: Number, default: 0 }
});

const RoomSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  type: { type: String, enum: ['direct', 'group', 'channel'], required: true },
  name: { type: String, default: '' },
  description: { type: String, default: '' },
  avatar: { type: String, default: '' },
  creatorType: { type: String, enum: ['student', 'admin', 'parent'], default: 'student' },
  creatorId: { type: String, default: '' },
  isPublic: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now }
});

const RoomParticipantSchema = new mongoose.Schema({
  roomId: { type: mongoose.Schema.Types.ObjectId, ref: 'Room', required: true },
  // 'parent' was missing here, so family accounts were structurally unable to
  // take part in any chat even though the communication matrix allows
  // Parent <-> Teacher and Parent <-> School Admin.
  userType: { type: String, enum: ['student', 'admin', 'parent'], required: true },
  userIdentifier: { type: String, required: true },
  role: { type: String, enum: ['owner', 'admin', 'member'], default: 'member' },
  joinedAt: { type: Date, default: Date.now }
});
RoomParticipantSchema.index({ roomId: 1, userType: 1, userIdentifier: 1 }, { unique: true });

const MessageSchema = new mongoose.Schema({
  roomId: { type: mongoose.Schema.Types.ObjectId, ref: 'Room', required: true },
  senderType: { type: String, enum: ['student', 'admin', 'parent', 'system'], default: 'student' },
  senderIdentifier: { type: String, required: true },
  content: { type: String, default: '' },
  mediaUrl: { type: String, default: '' },
  fileName: { type: String, default: '' },
  // 'voice' carries a recorded voice note, which needs a duration for the
  // player and is treated as media (not as text) by moderation.
  messageType: { type: String, enum: ['text', 'file', 'image', 'voice'], default: 'text' },
  durationSeconds: { type: Number, default: 0 },
  isFlagged: { type: Boolean, default: false },
  aiClassification: { type: String, default: '' },
  aiSeverity: { type: Number, default: 0 },
  isEdited: { type: Boolean, default: false },
  isDeleted: { type: Boolean, default: false },
  isRead: { type: Boolean, default: false },
  // A lightweight quote of the message being answered: enough to paint the reply
  // preview (who + a short excerpt) without a second lookup, and enough to jump
  // back to the original by id. Additive and optional, so old messages are valid.
  replyTo: {
    msgId: { type: String, default: '' },
    senderName: { type: String, default: '' },
    preview: { type: String, default: '' }
  },
  createdAt: { type: Date, default: Date.now }
});

const NotificationSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  type: { type: String, enum: ['ad', 'announcement', 'warning', 'system', 'exam', 'event', 'exam_schedule', 'chat', 'assignment', 'grade', 'friend_request', 'media', 'behavior'], default: 'system' },
  title: { type: String, default: '' },
  targetStudent: { type: String, default: null },
  content: { type: String, required: true },
  // Who may receive this notification.
  recipientType: { type: String, enum: ['student', 'admin', 'parent', 'all'], default: 'student' },
  // Empty string => group/broadcast (delivered via audiences). Non-empty => single recipient.
  recipientId: { type: String, default: '' },
  // Announcement target codes, e.g. all_students, grade_11, all_teachers,
  // homeroom_teachers, subject_teachers, admin. Used for group delivery.
  audiences: { type: [String], default: [] },
  // Staff member who authored an ad. Keeps the creator out of their own
  // broadcast and makes the ad deletable only by that person.
  createdBy: { type: String, default: '' },
  // Per-recipient read tracking (user identifiers: studentId / admin _id).
  readBy: { type: [String], default: [] },
  // Optional attachment.
  filePath: { type: String, default: '' },
  fileName: { type: String, default: '' },
  // Optional in-app destination, so a notification can take the reader straight
  // to the screen the message is about.
  link: { type: String, default: '' },
  isRead: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now }
});

// Per-user notification controls surfaced on the Profile page. A missing row
// means "everything on", so no backfill is required; the dispatcher treats
// absence as email-on / in-app-on. `categories` is a free-form opt-out map keyed
// by the notification category ('resources', 'absence', 'reports', 'general').
const NotificationPreferenceSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  userType: { type: String, enum: ['student', 'admin', 'parent'], required: true },
  userId: { type: String, required: true },
  email: { type: String, default: '' },
  emailEnabled: { type: Boolean, default: true },
  inAppEnabled: { type: Boolean, default: true },
  categories: { type: Object, default: {} },
  updatedAt: { type: Date, default: Date.now }
});
NotificationPreferenceSchema.index({ schoolId: 1, userType: 1, userId: 1 }, { unique: true });

// Director-defined staff groupings (administrative, Natural Science, Sports,
// Support, ...). Primarily organisational labels -- the academics assign
// teachers to them for grouping and reporting. On top of the label a category
// may carry EXTRA capabilities (`permissions`, permission-matrix strings from
// auth/permissions.js): they widen what the member's role can do, never narrow
// it, and only the director can set them.
const StaffCategorySchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  name: { type: String, required: true },
  description: { type: String, default: '' },
  // Visual identity is optional and only ever a key from the catalogue. A
  // category's name, icon and colour are organisational labels; they never
  // influence authorization.
  color: { type: String, default: '' },
  icon: { type: String, default: '' },
  permissions: { type: [String], default: [] },
  createdBy: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now },
  // Existing categories predate this field. They read back as undefined and the
  // UI says "Not recorded" rather than inventing an update date.
  updatedAt: { type: Date, default: Date.now }
});
StaffCategorySchema.index({ schoolId: 1, name: 1 }, { unique: true });

const StudentWarningSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  studentId: { type: String, required: true },
  level: { type: String, enum: ['Soft', 'Strict', 'Final', 'Admin Action'], default: 'Soft' },
  message: { type: String, required: true },
  reason: { type: String, default: '' },
  issuedBy: { type: String, default: 'AI' },
  issuedByName: { type: String, default: '' },
  isRead: { type: Boolean, default: false },
  sentAt: { type: Date, default: Date.now }
});

// Warnings issued to staff (admins/teachers). Recipient is identified by
// the Admin document _id (stored as a string for compatibility).
const StaffWarningSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  recipientId: { type: String, required: true },
  recipientRole: { type: String, default: '' },
  level: { type: String, enum: ['Soft', 'Strict', 'Final', 'Admin Action'], default: 'Soft' },
  message: { type: String, required: true },
  reason: { type: String, default: '' },
  issuedBy: { type: String, default: 'AI' },
  issuedByName: { type: String, default: '' },
  isRead: { type: Boolean, default: false },
  sentAt: { type: Date, default: Date.now }
});

const BehaviorEventSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  studentId: { type: String, required: true },
  eventType: { type: String, enum: ['chat_flag', 'exam_cheat', 'login', 'system', 'warning'], default: 'system' },
  impactScore: { type: Number, default: 0 },
  description: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now }
});

// ---------------------------------------------------------------------------
// Chat moderation (student <-> student direct messages only)
// ---------------------------------------------------------------------------
// The review unit is a case, not a raw alert. A case groups every report or
// automated signal about the same conversation/category while it is open, so
// the monitor can count cases honestly instead of counting the same incident
// once per message. Reports remain the immutable alert records and keep their
// own source, reporter and message reference.
const MODERATION_CATEGORIES = [
  'bullying', 'threats', 'hate', 'unwanted_contact', 'spam',
  'privacy', 'impersonation', 'harmful', 'other'
];
const MODERATION_SEVERITIES = ['low', 'medium', 'high', 'urgent'];
const MODERATION_STATUSES = ['new', 'under_review', 'awaiting_information', 'resolved', 'dismissed'];
const MODERATION_SOURCES = ['student_report', 'automated_rule', 'ai_assisted'];
const CASE_REF_PATTERN = /^CM-[A-F0-9]{8}$/;

const ModerationCaseSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true, index: true },
  // Short human reference shown in the queue. The Mongo id stays internal.
  caseRef: { type: String, required: true, match: CASE_REF_PATTERN },
  roomId: { type: mongoose.Schema.Types.ObjectId, ref: 'Room', required: true },
  category: { type: String, enum: MODERATION_CATEGORIES, required: true },
  severity: { type: String, enum: MODERATION_SEVERITIES, default: 'medium' },
  // Numeric mirror so the queue can sort urgent-first without client work.
  severityRank: { type: Number, default: 2 },
  status: { type: String, enum: MODERATION_STATUSES, default: 'new' },
  // Primary source, plus every source that contributed. `sources` makes a
  // filter for student reports keep working after an automated alert merges.
  source: { type: String, enum: MODERATION_SOURCES, default: 'automated_rule' },
  sources: { type: [String], default: [] },
  participantIds: { type: [String], default: [] },
  participantNames: { type: [String], default: [] },
  reportedStudentIds: { type: [String], default: [] },
  primaryMessageId: { type: mongoose.Schema.Types.ObjectId, ref: 'Message', default: null },
  messageIds: { type: [mongoose.Schema.Types.ObjectId], default: [] },
  reportCount: { type: Number, default: 0 },
  occurrenceCount: { type: Number, default: 1 },
  summary: { type: String, default: '', maxlength: 500 },
  assignedTo: { type: String, default: '' },
  assignedToName: { type: String, default: '' },
  resolution: { type: String, default: '', maxlength: 2000 },
  resolvedAt: { type: Date, default: null },
  resolvedBy: { type: String, default: '' },
  resolvedByName: { type: String, default: '' },
  lastActivityAt: { type: Date, default: Date.now },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});
ModerationCaseSchema.index({ schoolId: 1, caseRef: 1 }, { unique: true });
ModerationCaseSchema.index({ schoolId: 1, status: 1, lastActivityAt: -1 });
ModerationCaseSchema.index({ schoolId: 1, roomId: 1, category: 1, status: 1 });
ModerationCaseSchema.index({ schoolId: 1, severityRank: -1, lastActivityAt: -1 });
ModerationCaseSchema.index({ schoolId: 1, assignedTo: 1, lastActivityAt: -1 });

// Append-only reviewer history. The case document holds current state; this
// trail is how an investigation can reconstruct who changed what and when.
const ModerationEventSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true, index: true },
  caseId: { type: mongoose.Schema.Types.ObjectId, ref: 'ModerationCase', required: true, index: true },
  actorType: { type: String, enum: ['admin', 'student', 'system', 'ai'], default: 'system' },
  actorId: { type: String, default: '' },
  actorName: { type: String, default: '' },
  action: { type: String, required: true },
  from: { type: String, default: '' },
  to: { type: String, default: '' },
  note: { type: String, default: '', maxlength: 4000 },
  reason: { type: String, default: '', maxlength: 2000 },
  metadata: { type: Object, default: {} },
  createdAt: { type: Date, default: Date.now }
});
ModerationEventSchema.index({ schoolId: 1, caseId: 1, createdAt: -1 });
ModerationEventSchema.index({ schoolId: 1, createdAt: -1 });

// A proportionate, time-limited messaging restriction. It never suspends an
// account or changes academic standing, and it always carries a reason and an
// expiry so the student can see exactly what happened and when it ends.
const ChatRestrictionSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true, index: true },
  studentId: { type: String, required: true, index: true },
  caseId: { type: mongoose.Schema.Types.ObjectId, ref: 'ModerationCase', default: null },
  scope: { type: String, enum: ['messaging'], default: 'messaging' },
  reason: { type: String, required: true, maxlength: 1000 },
  startsAt: { type: Date, default: Date.now },
  expiresAt: { type: Date, required: true },
  createdBy: { type: String, default: '' },
  createdByName: { type: String, default: '' },
  revokedAt: { type: Date, default: null },
  revokedBy: { type: String, default: '' },
  revokedByName: { type: String, default: '' },
  revokedReason: { type: String, default: '', maxlength: 1000 },
  createdAt: { type: Date, default: Date.now }
});
ChatRestrictionSchema.index({ schoolId: 1, studentId: 1, revokedAt: 1, expiresAt: 1 });

// Per-school detection thresholds. Values are school policy, not client input;
// the reviewer UI can change them but the server owns the defaults and limits.
const ChatModerationSettingSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true, unique: true },
  spamWindowMinutes: { type: Number, default: 1, min: 1, max: 60 },
  spamMessageLimit: { type: Number, default: 8, min: 3, max: 50 },
  repeatAlertWindowHours: { type: Number, default: 24, min: 1, max: 168 },
  rulesEnabled: { type: Boolean, default: true },
  aiEnabled: { type: Boolean, default: true },
  // The report taxonomy offered to students. Detection categories are fixed by
  // the safety code; this list only controls which reasons the school exposes
  // in the report dialog, so turning one off never disables threat detection.
  enabledCategories: { type: [String], enum: MODERATION_CATEGORIES, default: () => [...MODERATION_CATEGORIES] },
  updatedBy: { type: String, default: '' },
  updatedByName: { type: String, default: '' },
  updatedAt: { type: Date, default: Date.now }
});

const ReportSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  type: { type: String, enum: ['chat_flag', 'cheat_flag', 'chat_report'], required: true },
  targetId: { type: String, default: '' },
  roomId: { type: mongoose.Schema.Types.ObjectId, ref: 'Room', default: null },
  msgId: { type: mongoose.Schema.Types.ObjectId, ref: 'Message', default: null },
  details: { type: Object, default: {} },
  secureLinkToken: { type: String, required: true },
  adminViewed: { type: Boolean, default: false },
  viewedBy: { type: String, default: '' },
  viewedAt: { type: Date, default: null },
  // Review linkage and provenance. Legacy reports simply have no caseId and are
  // deliberately not surfaced by the student-to-student monitor.
  caseId: { type: mongoose.Schema.Types.ObjectId, ref: 'ModerationCase', default: null },
  source: { type: String, enum: ['student_report', 'automated_rule', 'ai_assisted', 'legacy'], default: 'legacy' },
  category: { type: String, enum: MODERATION_CATEGORIES, default: 'other' },
  severity: { type: String, enum: MODERATION_SEVERITIES, default: 'low' },
  reporterType: { type: String, enum: ['student', 'system', 'ai'], default: 'system' },
  reporterId: { type: String, default: '' },
  reporterName: { type: String, default: '' },
  reportedStudentId: { type: String, default: '' },
  explanation: { type: String, default: '', maxlength: 1000 },
  ongoing: { type: Boolean, default: false },
  dedupeKey: { type: String, default: undefined },
  createdAt: { type: Date, default: Date.now }
});
ReportSchema.index({ schoolId: 1, caseId: 1, createdAt: -1 });
ReportSchema.index({ schoolId: 1, type: 1, createdAt: -1 });
ReportSchema.index({ schoolId: 1, roomId: 1, createdAt: -1 });
ReportSchema.index({ dedupeKey: 1 }, { unique: true, sparse: true });

const AuditLogSchema = new mongoose.Schema({
  // Nullable: platform-level events belong to no single school. School-scoped
  // queries filter on a real value, so a null here never leaks into a school's
  // trail.
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', default: null },
  // student/parent: a student or family member editing their own profile, so
  // the trail can say whose change it was rather than lumping it into 'system'.
  actorType: {
    type: String,
    enum: ['admin', 'director', 'academics', 'homeroom_teacher', 'subject_teacher', 'registrar', 'cafeteria_manager', 'superadmin', 'student', 'parent', 'applicant', 'system', 'ai'],
    default: 'system'
  },
  actorId: { type: String, default: '' },
  action: { type: String, required: true },
  targetType: { type: String, default: '' },
  targetId: { type: String, default: '' },
  details: { type: Object, default: {} },
  createdAt: { type: Date, default: Date.now }
});
// The activity centre always asks school-first and newest-first. Action and
// actor filters ride on top of that same prefix, so the compound indexes let a
// large school page through its trail without a collection scan.
AuditLogSchema.index({ schoolId: 1, createdAt: -1 });
AuditLogSchema.index({ schoolId: 1, action: 1, createdAt: -1 });
AuditLogSchema.index({ schoolId: 1, actorType: 1, createdAt: -1 });

const LearningResourceSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  title: { type: String, required: true },
  description: { type: String, default: '' },
  source: { type: String, default: '' },
  fileName: { type: String, default: '' },
  filePath: { type: String, default: '' },
  fileType: { type: String, enum: ['book', 'document', 'video', 'audio', 'other'], default: 'document' },
  thumbnailPath: { type: String, default: '' },
  category: { type: String, enum: ['#books', '#videos', '#audios', '#documents', '#others'], default: '#documents' },
  // Subject and grade drive the "find me the Grade 7 physics notes" search the
  // library is built around. subjectName is denormalised so a list renders
  // without a lookup and survives a subject being renamed or removed.
  subjectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Subject', default: null },
  subjectName: { type: String, default: '' },
  gradeLevel: { type: Number, default: null },
  uploadedByType: { type: String, enum: ['admin', 'student'], default: 'student' },
  uploadedById: { type: String, default: '' },
  uploaderName: { type: String, default: '' },
  status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
  viewCount: { type: Number, default: 0 },
  downloadCount: { type: Number, default: 0 },
  createdAt: { type: Date, default: Date.now }
});
// The library is always browsed school-first, then by status; the new subject /
// grade / keyword filters all ride on top of that.
LearningResourceSchema.index({ schoolId: 1, status: 1, createdAt: -1 });
LearningResourceSchema.index({ schoolId: 1, subjectId: 1, gradeLevel: 1 });

const ResourceReactionSchema = new mongoose.Schema({
  resourceId: { type: mongoose.Schema.Types.ObjectId, ref: 'LearningResource', required: true },
  userType: { type: String, enum: ['student', 'admin'], default: 'student' },
  userId: { type: String, required: true },
  emoji: { type: String, default: '' }
});
ResourceReactionSchema.index({ resourceId: 1, userType: 1, userId: 1 }, { unique: true });

const ResourceCommentSchema = new mongoose.Schema({
  resourceId: { type: mongoose.Schema.Types.ObjectId, ref: 'LearningResource', required: true },
  userType: { type: String, enum: ['student', 'admin'], default: 'student' },
  userId: { type: String, default: '' },
  commenterName: { type: String, default: '' },
  commenterImage: { type: String, default: '' },
  commentText: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now }
});

// Study plans generated by BnexusAI for a student. Persisted so a plan is never
// lost on refresh/navigation, and generation continues in the background even if
// the student leaves the page.
const StudyPlanSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  studentId: { type: String, required: true },
  title: { type: String, default: '' },
  subjects: { type: Array, default: [] },
  days: { type: Number, default: 14 },
  difficulty: { type: String, default: 'medium' },
  html: { type: String, default: '' },
  status: { type: String, enum: ['generating', 'ready', 'failed'], default: 'generating' },
  error: { type: String, default: '' },
  // Structured breakdown of the plan so the planner can tick items off, rather
  // than only reading the generated HTML.
  items: {
    type: [{
      title: String,
      subject: String,
      dueDate: Date,
      // Wall-clock window for the session, stored as "HH:MM" so the plan can be
      // read as a day schedule. endTime is optional; the client derives one from
      // startTime + durationMinutes when it is not set.
      startTime: { type: String, default: '' },
      endTime: { type: String, default: '' },
      durationMinutes: Number,
      done: Boolean
    }],
    default: []
  },
  // Set when this plan was accepted from a recommendation, so the plan links
  // back to the goal it was created for.
  goalId: { type: mongoose.Schema.Types.ObjectId, ref: 'StudentGoal', default: null },
  source: { type: String, enum: ['manual', 'recommendation', 'goal'], default: 'manual' },
  notes: { type: String, default: '' },
  startDate: { type: Date, default: null },
  endDate: { type: Date, default: null },
  // Archiving keeps a plan out of the default list without destroying the work
  // the student already ticked off.
  archived: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now }
});

// A personal study goal a student sets for themselves, or accepts from a
// recommendation. A goal is a self-declared intention, never a prediction:
// baselineValue is a snapshot of what was true when the goal was created, so a
// later progress view compares against a real starting point instead of
// treating the latest value as if it were the baseline.
const StudentGoalSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  studentId: { type: String, required: true },
  type: {
    type: String,
    enum: ['subject_target', 'exam_target', 'improvement', 'study_consistency', 'practice_completion', 'revision_completion', 'semester_average', 'yearly_average'],
    default: 'subject_target'
  },
  title: { type: String, required: true },
  description: { type: String, default: '' },
  subject: { type: String, default: '' },
  // The number the goal is measured against: a score for subject targets, a
  // percentage for averages, or a count for consistency/completion goals.
  targetValue: { type: Number, default: null },
  // What was true when the goal was created. Kept so progress is measured from a
  // real baseline rather than the latest value being mistaken for the start.
  baselineValue: { type: Number, default: null },
  unit: { type: String, default: 'score' },
  examId: { type: mongoose.Schema.Types.ObjectId, ref: 'Exam', default: null },
  deadline: { type: Date, default: null },
  startDate: { type: Date, default: null },
  priority: { type: String, enum: ['low', 'medium', 'high'], default: 'medium' },
  notes: { type: String, default: '' },
  status: { type: String, enum: ['active', 'achieved', 'archived'], default: 'active' },
  source: { type: String, enum: ['student', 'recommendation'], default: 'student' },
  recKey: { type: String, default: '' },
  // Every status change is stamped so the detail view can show a real timeline
  // instead of reconstructing one from updatedAt.
  history: {
    type: [{ status: String, at: { type: Date, default: Date.now }, note: String }],
    default: []
  },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});
StudentGoalSchema.index({ schoolId: 1, studentId: 1, status: 1 });

// A single to-do on a student's planner. Tasks can come from a goal, a study
// plan, a recommendation, or the student directly, but they are always editable
// and deletable: accepting a recommendation proposes tasks, it never locks them in.
const PlannerTaskSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  studentId: { type: String, required: true },
  title: { type: String, required: true },
  subject: { type: String, default: '' },
  goalId: { type: mongoose.Schema.Types.ObjectId, ref: 'StudentGoal', default: null },
  planId: { type: mongoose.Schema.Types.ObjectId, ref: 'StudyPlan', default: null },
  dueDate: { type: Date, default: null },
  durationMinutes: { type: Number, default: 30 },
  priority: { type: String, enum: ['low', 'medium', 'high'], default: 'medium' },
  status: { type: String, enum: ['todo', 'done'], default: 'todo' },
  source: { type: String, enum: ['manual', 'recommendation', 'plan', 'goal'], default: 'manual' },
  recKey: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now },
  completedAt: { type: Date, default: null }
});
PlannerTaskSchema.index({ schoolId: 1, studentId: 1, status: 1, dueDate: 1 });

// Remembers that a student dismissed (or accepted) a recommendation. The
// contextHash pins the state to the academic data that produced the advice, so a
// dismissal holds until a new result or upcoming exam arrives -- at which point
// the recommendation is allowed to resurface rather than being hidden forever.
const RecommendationStateSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  studentId: { type: String, required: true },
  recKey: { type: String, required: true },
  status: { type: String, enum: ['dismissed', 'accepted'], default: 'dismissed' },
  contextHash: { type: String, default: '' },
  reason: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});
RecommendationStateSchema.index({ schoolId: 1, studentId: 1, recKey: 1 }, { unique: true });

// A short written reflection a student keeps about how their planning is going:
// what worked, what got in the way, what they will try next. It is the student's
// own words, so it is stored verbatim and never scored or summarised into a grade.
const PlannerReflectionSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  studentId: { type: String, required: true },
  area: { type: String, default: 'general' },
  content: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});
PlannerReflectionSchema.index({ schoolId: 1, studentId: 1, createdAt: -1 });

// A self-test quiz the student asked BnexusAI to write for themselves: they pick
// a subject, a topic, a difficulty and how many questions they want, then answer
// it and get instant feedback. These are NEVER graded into Mark and never touch
// ExamSession — this is practice, so it cannot affect an official record.
const PracticeQuizQuestionSchema = new mongoose.Schema({
  questionText: { type: String, required: true },
  options: { type: [String], default: [] },
  // Index into `options`. Kept as an index rather than the text so grading cannot
  // be thrown off by a model that rewords the option in its explanation.
  correctIndex: { type: Number, default: 0 },
  explanation: { type: String, default: '' },
  points: { type: Number, default: 1 },
  // Both kinds grade through the same option-index path. True/false is stored as
  // ["True", "False"] so the player and review screen need no special scorer.
  kind: { type: String, enum: ['mcq', 'true_false'], default: 'mcq' }
}, { _id: true });

const PracticeQuizSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  studentId: { type: String, required: true },
  subject: { type: String, required: true },
  topic: { type: String, required: true },
  difficulty: { type: String, enum: ['easy', 'medium', 'hard'], default: 'medium' },
  questionCount: { type: Number, default: 5 },
  instructions: { type: String, default: '' },
  questionTypes: { type: [String], default: ['mcq'] },
  timeLimitSeconds: { type: Number, default: 0 },
  randomizeQuestions: { type: Boolean, default: false },
  randomizeOptions: { type: Boolean, default: false },
  questions: { type: [PracticeQuizQuestionSchema], default: [] },
  // questionId -> the option index the student picked. Null/absent = skipped.
  answers: { type: [{ questionId: String, selectedIndex: Number, isCorrect: Boolean }], default: [] },
  // Autosaved answers while the quiz is open. `answers` is only written at
  // submission, so a draft can be replaced freely without implying a result.
  draftAnswers: { type: [{ questionId: String, selectedIndex: Number }], default: [] },
  markedQuestionIds: { type: [String], default: [] },
  score: { type: Number, default: null },
  totalPoints: { type: Number, default: 0 },
  percentage: { type: Number, default: null },
  status: { type: String, enum: ['generating', 'ready', 'completed', 'failed'], default: 'generating' },
  error: { type: String, default: '' },
  // Which AI provider actually answered, so the UI can be honest about it.
  provider: { type: String, default: '' },
  // Which model generated the quiz (stored so the UI can name it, and so a
  // failed quiz can be retried with the same model the student chose).
  model: { type: String, default: '' },
  startedAt: { type: Date, default: null },
  lastSavedAt: { type: Date, default: null },
  timeSpentSeconds: { type: Number, default: 0 },
  createdAt: { type: Date, default: Date.now },
  completedAt: { type: Date, default: null }
});
PracticeQuizSchema.index({ schoolId: 1, studentId: 1, createdAt: -1 });

// A practice quiz a teacher writes (by hand or with BnexusAI) and assigns to a
// grade, optionally narrowed to one section. Practice only: like the self-test
// it never writes a Mark and never creates an ExamSession, so it cannot change an
// official result. Each student's attempt is stored separately below.
const PracticeQuizAssignmentSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', required: true },
  title: { type: String, required: true },
  subject: { type: String, required: true },
  topic: { type: String, default: '' },
  difficulty: { type: String, enum: ['easy', 'medium', 'hard'], default: 'medium' },
  gradeLevel: { type: Number, required: true },
  // Empty string assigns to every section of the grade; a set value narrows it.
  section: { type: String, default: '' },
  questions: { type: [PracticeQuizQuestionSchema], default: [] },
  status: { type: String, enum: ['draft', 'generating', 'published', 'closed'], default: 'draft' },
  dueAt: { type: Date, default: null },
  // Background AI generation status, so generation survives navigation/refresh
  // the same way the self-test and exam generation do.
  aiGenerating: { type: Object, default: null },
  createdAt: { type: Date, default: Date.now },
  publishedAt: { type: Date, default: null }
});
PracticeQuizAssignmentSchema.index({ schoolId: 1, gradeLevel: 1, section: 1, status: 1 });

const PracticeQuizAttemptSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  assignmentId: { type: mongoose.Schema.Types.ObjectId, ref: 'PracticeQuizAssignment', required: true },
  studentId: { type: String, required: true },
  answers: { type: [{ questionId: String, selectedIndex: Number, isCorrect: Boolean }], default: [] },
  draftAnswers: { type: [{ questionId: String, selectedIndex: Number }], default: [] },
  markedQuestionIds: { type: [String], default: [] },
  // Legacy rows have no status field; readers treat anything other than
  // `in_progress` as a completed attempt.
  status: { type: String, enum: ['in_progress', 'completed'], default: 'completed' },
  score: { type: Number, default: 0 },
  totalPoints: { type: Number, default: 0 },
  percentage: { type: Number, default: 0 },
  startedAt: { type: Date, default: Date.now },
  lastSavedAt: { type: Date, default: null },
  timeSpentSeconds: { type: Number, default: 0 },
  completedAt: { type: Date, default: null }
});
// One attempt per student per assignment; a resubmit is rejected, not merged.
PracticeQuizAttemptSchema.index({ assignmentId: 1, studentId: 1 }, { unique: true });

// Exam-day timetable: when each paper is sat, where, and which portion of the
// syllabus it covers. Kept separate from the Exam because this is about the
// school day (date, time, room) rather than the paper's content. Maintained by
// the academic coordinator; students and the director read it.
const ExamScheduleSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', required: true },
  title: { type: String, required: true },
  subject: { type: String, default: '' },
  gradeLevel: { type: Number, required: true },
  date: { type: Date, required: true },
  // 24-hour 'HH:MM' strings. Kept as text, not dates, so "09:00" means the same
  // thing regardless of the server's timezone.
  startTime: { type: String, default: '' },
  endTime: { type: String, default: '' },
  room: { type: String, default: '' },
  // The portion of the syllabus the paper covers, by topic name or page range.
  portionStart: { type: String, default: '' },
  portionEnd: { type: String, default: '' },
  notes: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now }
});
ExamScheduleSchema.index({ schoolId: 1, date: 1, gradeLevel: 1 });

// A piece of learning the student chose to keep in their own BnexusAI Learning
// Studio: a saved explanation, a summary, a flashcard set, a revision plan, a
// practice-quiz summary, or a free note. Owner-scoped by (schoolId, studentId):
// it is private study material and is never readable by anyone else. `payload`
// holds the tool-specific shape (strings, arrays of cards, etc.) without a
// schema change per tool.
const StudyItemSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  studentId: { type: String, required: true },
  kind: {
    type: String,
    enum: ['explanation', 'summary', 'flashcards', 'quiz', 'plan', 'note', 'translation'],
    default: 'note'
  },
  title: { type: String, required: true },
  subject: { type: String, default: '' },
  topic: { type: String, default: '' },
  body: { type: String, default: '' },
  payload: { type: mongoose.Schema.Types.Mixed, default: null },
  createdAt: { type: Date, default: Date.now }
});
StudyItemSchema.index({ schoolId: 1, studentId: 1, createdAt: -1 });

// Rating: anonymous per-voter, per-target review. Holds one score per criterion
// (from the admin-defined criteria for that target type) plus an optional review
// note. The voterId below is a private duplicate-submission guard: it is never
// returned by a summary or history API. Students and rated teachers see
// aggregate results and anonymous reviews only.
const RatingSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  targetType: { type: String, enum: ['learningResource', 'teacher', 'subject', 'exam', 'service'], required: true },
  targetId: { type: String, required: true },
  voterType: { type: String, enum: ['student', 'admin'], default: 'student' },
  voterId: { type: String, required: true },
  criteria: { type: [{ name: String, score: Number }], default: [] },
  review: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now }
});
RatingSchema.index({ schoolId: 1, targetType: 1, targetId: 1, voterId: 1 }, { unique: true });
// "My submissions" reads every rating for one signed-in student, newest first.
RatingSchema.index({ schoolId: 1, voterId: 1, targetType: 1, createdAt: -1 });

// Admin-defined rating criteria per target type (e.g. teacher: "Teaching skill",
// "Finishing portion"; exam: "Compatibility", "Quality"). Students rate each
// active criterion; the system aggregates per-criterion and generalizes overall.
const RatingCriteriaSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  targetType: { type: String, enum: ['learningResource', 'teacher', 'subject', 'exam', 'service'], required: true },
  name: { type: String, required: true, trim: true, maxlength: 80 },
  active: { type: Boolean, default: true },
  order: { type: Number, default: 0 }
}, { timestamps: true });
RatingCriteriaSchema.index({ schoolId: 1, targetType: 1, order: 1 });
// Duplicate checks and usage lookups both ask "is this name already used by this
// target type in this school?"; keep that a covered query.
RatingCriteriaSchema.index({ schoolId: 1, targetType: 1, name: 1 });

// Classes (grades) the admin blocks from rating a given target type.
// One restriction doc per (school, targetType). Admin chooses WHAT to restrict
// (teachers, subjects, exams, services, learning resources) and WHICH grades.
const RatingRestrictionSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  targetType: { type: String, enum: ['learningResource', 'teacher', 'subject', 'exam', 'service'], required: true },
  excludedGrades: { type: [Number], default: [] }
});
RatingRestrictionSchema.index({ schoolId: 1, targetType: 1 }, { unique: true });

const DiscussionPostSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  authorType: { type: String, enum: ['student', 'admin'], default: 'student' },
  authorId: { type: String, required: true },
  authorName: { type: String, default: '' },
  authorImage: { type: String, default: '' },
  title: { type: String, required: true },
  body: { type: String, default: '' },
  mediaUrl: { type: String, default: '' },
  status: { type: String, enum: ['active', 'hidden', 'reported'], default: 'active' },
  reportCount: { type: Number, default: 0 },
  pinned: { type: Boolean, default: false },
  pinnedAt: { type: Date, default: null },
  editedAt: { type: Date, default: null },
  reactions: {
    type: [{
      _id: false,
      userType: { type: String, enum: ['student', 'admin'] },
      userId: { type: String },
      kind: { type: String },
      createdAt: { type: Date, default: Date.now }
    }],
    default: []
  },
  createdAt: { type: Date, default: Date.now }
});

const DiscussionCommentSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  postId: { type: mongoose.Schema.Types.ObjectId, ref: 'DiscussionPost', required: true },
  authorType: { type: String, enum: ['student', 'admin'], default: 'student' },
  authorId: { type: String, required: true },
  authorName: { type: String, default: '' },
  authorImage: { type: String, default: '' },
  body: { type: String, required: true },
  status: { type: String, enum: ['active', 'hidden', 'reported'], default: 'active' },
  reportCount: { type: Number, default: 0 },
  editedAt: { type: Date, default: null },
  reactions: {
    type: [{
      _id: false,
      userType: { type: String, enum: ['student', 'admin'] },
      userId: { type: String },
      kind: { type: String },
      createdAt: { type: Date, default: Date.now }
    }],
    default: []
  },
  createdAt: { type: Date, default: Date.now }
});

const StudentVerificationSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  studentId: { type: String, required: true },
  token: { type: String, required: true },
  verified: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now }
});

const SchoolRequestSchema = new mongoose.Schema({
  schoolName: { type: String, required: true },
  contactName: { type: String, default: '' },
  contactEmail: { type: String, default: '' },
  region: { type: String, default: '' },
  adminUsername: { type: String, default: '' },
  adminFullName: { type: String, default: '' },
  message: { type: String, default: '' },
  status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
  adminPasswordHash: { type: String, default: '' },
  reviewedBy: { type: String, default: '' },
  reviewedAt: { type: Date, default: null },
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', default: null },
  createdAt: { type: Date, default: Date.now }
});

const AttendanceSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  studentId: { type: String, required: true },
  date: { type: String, required: true },
  status: { type: String, enum: ['present', 'absent', 'late', 'excused', 'granted_leave', 'approved_absence'], default: 'present' },
  reason: { type: String, default: '' },
  // An approved absence explanation never changes the attendance fact. It adds
  // a structured classification beside `status`, so reports can tell a sick
  // absence from an unexplained one while the student is still counted absent.
  // `absenceReasonCategory` keeps the value the family/student selected;
  // `attendanceClassification` is the reporting code derived from it.
  absenceReasonCategory: { type: String, default: '' },
  absenceReasonCode: { type: String, default: '' },
  absenceReasonLabel: { type: String, default: '' },
  attendanceClassification: { type: String, default: '' },
  absenceExplanationStatus: {
    type: String,
    enum: ['', 'pending', 'approved', 'rejected'],
    default: ''
  },
  absenceRequestId: { type: String, default: '' },
  leaveRequestId: { type: String, default: '' },
  absenceExplanationReviewedAt: { type: Date, default: null },
  // Append-only audit trail for every automatic or reviewer-driven change. The
  // current status is never overwritten without leaving the previous value here.
  statusHistory: [{
    status: { type: String, default: '' },
    previousStatus: { type: String, default: '' },
    action: { type: String, default: '' },
    reason: { type: String, default: '' },
    changedByType: { type: String, default: '' },
    changedById: { type: String, default: '' },
    changedAt: { type: Date, default: Date.now }
  }],
  updatedAt: { type: Date, default: Date.now },
  recordedByType: { type: String, default: 'admin' },
  recordedById: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now }
});
AttendanceSchema.index({ schoolId: 1, studentId: 1, date: 1 }, { unique: true });
// Date-first index for the school-wide overview, daily class summaries and
// exports. The unique index above starts with studentId, so a date-range query
// would otherwise scan every register row for the school.
AttendanceSchema.index({ schoolId: 1, date: 1, status: 1 });

// The family-facing side of attendance: one row per student per day the register
// marked them absent or late. It carries the date, the teacher's reason, whether
// the family has acknowledged it, and the reason the family gives back. Unique
// per day, like Attendance, so re-marking a register updates the same alert
// rather than stacking duplicates.
//
// A notice is also resolved when the register is corrected to present/excused.
// Keeping the row instead of deleting it preserves the fact that an alert was
// raised, while `resolvedAt` stops it appearing in the active follow-up queue.
const AttendanceNoticeSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  studentId: { type: String, required: true },
  date: { type: String, required: true },
  status: { type: String, enum: ['absent', 'late'], required: true },
  reason: { type: String, default: '' },
  recordedByType: { type: String, default: 'admin' },
  recordedById: { type: String, default: '' },
  recordedByName: { type: String, default: '' },
  notifiedAt: { type: Date, default: null },
  // Delivery truth is deliberately separate from acknowledgement. `pending`
  // means no attempt has completed, `sent` means at least one channel accepted
  // the alert, and `failed` means the school has no deliverable channel (for
  // example, no parent account linked). Legacy rows fall back to notifiedAt.
  notificationStatus: {
    type: String,
    enum: ['pending', 'sent', 'failed'],
    default: 'pending'
  },
  notificationChannels: { type: [String], default: [] },
  notificationDetail: { type: String, default: '' },
  lastNotifiedAt: { type: Date, default: null },
  notificationAttempts: { type: Number, default: 0 },
  acknowledged: { type: Boolean, default: false },
  acknowledgedBy: { type: String, default: '' },
  acknowledgedAt: { type: Date, default: null },
  parentReason: { type: String, default: '' },
  resolvedAt: { type: Date, default: null },
  resolvedByType: { type: String, default: '' },
  resolvedById: { type: String, default: '' },
  resolvedStatus: { type: String, default: '' },
  // Administrative follow-up notes are append-only so the office can see who
  // acted on a family reply and when, without rewriting the family's answer.
  followUps: [{
    note: { type: String, default: '' },
    byType: { type: String, default: '' },
    byId: { type: String, default: '' },
    byName: { type: String, default: '' },
    at: { type: Date, default: Date.now }
  }],
  updatedAt: { type: Date, default: Date.now },
  createdAt: { type: Date, default: Date.now }
});
AttendanceNoticeSchema.index({ schoolId: 1, studentId: 1, date: 1 }, { unique: true });
AttendanceNoticeSchema.index({ schoolId: 1, date: -1 });
AttendanceNoticeSchema.index({ schoolId: 1, resolvedAt: 1, acknowledged: 1, date: -1 });

// One row per student per meal per day. The unique index is what actually stops
// a double-serving: the check-and-insert in the route can race with itself when
// two serving points scan the same card at once, but the insert cannot succeed
// twice.
const MealRecordSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  studentId: { type: String, required: true },
  // YYYY-MM-DD in the school's local time. Deliberately not toISOString(),
  // which is UTC and would file a 00:30 breakfast under the previous day.
  date: { type: String, required: true },
  mealType: { type: String, enum: ['breakfast', 'lunch', 'dinner'], required: true },
  servedAt: { type: Date, default: Date.now },
  recordedByType: { type: String, default: 'admin' },
  recordedById: { type: String, default: '' },
  // Set when a staff member served someone who had already been served.
  overrideCount: { type: Number, default: 0 },
  overriddenBy: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now }
});
MealRecordSchema.index({ schoolId: 1, studentId: 1, date: 1, mealType: 1 }, { unique: true });
MealRecordSchema.index({ schoolId: 1, date: 1, mealType: 1 });

// What the kitchen plans to cook for one meal of one weekday. One document per
// (school, day, meal) so a week is exactly 21 slots and re-saving a slot
// overwrites it instead of stacking duplicate menus.
const MealMenuSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  // 1 = Monday ... 7 = Sunday, matching JS getDay() with Sunday folded to 7.
  dayOfWeek: { type: Number, min: 1, max: 7, required: true },
  mealType: { type: String, enum: ['breakfast', 'lunch', 'dinner'], required: true },
  items: { type: [String], default: [] },
  // Portions the kitchen intends to cook. Left at 0 the station falls back to
  // the number of students on roll.
  servingsTarget: { type: Number, default: 0 },
  servedFrom: { type: String, default: '' },
  servedUntil: { type: String, default: '' },
  note: { type: String, default: '' },
  updatedBy: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});
MealMenuSchema.index({ schoolId: 1, dayOfWeek: 1, mealType: 1 }, { unique: true });

// The school's serving windows for the three meals, in "HH:MM" 24-hour form.
// One document per school; the station reads it to decide which meal is being
// served right now, so a school that runs a late breakfast or an early dinner
// is no longer forced into the hard-coded 4-11 / 11-16 / 16-24 defaults.
const MealSettingSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true, unique: true },
  windows: {
    breakfast: { from: { type: String, default: '' }, to: { type: String, default: '' } },
    lunch: { from: { type: String, default: '' }, to: { type: String, default: '' } },
    dinner: { from: { type: String, default: '' }, to: { type: String, default: '' } }
  },
  updatedBy: { type: String, default: '' },
  updatedAt: { type: Date, default: Date.now }
});

// A weekly class lesson. The original schema stored only grade/section/day/
// period plus denormalised names; every field added below is optional so an
// existing row keeps working and a school with no timetable configuration still
// has a usable default week.
const TimetableEntrySchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  // null means a legacy row that predates academic-year scoping. Readers treat
  // those rows as belonging to the current year until they are next edited.
  academicYearId: { type: mongoose.Schema.Types.ObjectId, ref: 'AcademicYear', default: null },
  gradeLevel: { type: Number, required: true },
  section: { type: String, default: '' },
  stream: { type: String, default: '' },
  day: { type: Number, required: true },
  period: { type: Number, required: true },
  startTime: { type: String, default: '' },
  endTime: { type: String, default: '' },
  subjectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Subject', default: null },
  subjectName: { type: String, default: '' },
  teacherId: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  teacherName: { type: String, default: '' },
  // A stable room relationship when the school has a Classroom catalogue. The
  // free-text `room` remains the fallback for legacy slots and rooms entered
  // before the catalogue existed.
  roomId: { type: mongoose.Schema.Types.ObjectId, ref: 'Classroom', default: null },
  room: { type: String, default: '' },
  notes: { type: String, default: '' },
  createdBy: { type: String, default: '' },
  updatedBy: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});
// Deliberately not unique: legacy databases may already contain two rows for
// one slot. The timetable service reports and prevents new duplicates instead
// of failing index creation during boot.
TimetableEntrySchema.index({ schoolId: 1, academicYearId: 1, gradeLevel: 1, section: 1, day: 1, period: 1 });
TimetableEntrySchema.index({ schoolId: 1, academicYearId: 1, teacherId: 1, day: 1, period: 1 });
TimetableEntrySchema.index({ schoolId: 1, academicYearId: 1, roomId: 1, day: 1, period: 1 });

// The school day: which days are taught, which periods exist, when they start
// and end, and where breaks and lunch sit. One configuration per school and
// academic year; null is the school-wide default used before any year exists.
const TimetableConfigSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  academicYearId: { type: mongoose.Schema.Types.ObjectId, ref: 'AcademicYear', default: null },
  name: { type: String, default: 'Standard week', trim: true },
  days: { type: [String], default: [] },
  periods: {
    type: [{
      number: { type: Number, default: null },
      label: { type: String, default: '', trim: true },
      startTime: { type: String, default: '' },
      endTime: { type: String, default: '' },
      kind: { type: String, enum: ['lesson', 'break', 'lunch'], default: 'lesson' }
    }],
    default: []
  },
  roomRequired: { type: Boolean, default: false },
  updatedBy: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});
TimetableConfigSchema.index({ schoolId: 1, academicYearId: 1 }, { unique: true });

// Publication state for one class timetable. The lessons remain the source of
// truth; this record records the draft/published lifecycle and version number
// without duplicating the schedule itself.
const TimetablePlanSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  academicYearId: { type: mongoose.Schema.Types.ObjectId, ref: 'AcademicYear', default: null },
  gradeLevel: { type: Number, required: true },
  section: { type: String, default: '' },
  stream: { type: String, default: '' },
  status: { type: String, enum: ['draft', 'published', 'changes_pending'], default: 'draft' },
  version: { type: Number, default: 0 },
  publishedAt: { type: Date, default: null },
  publishedBy: { type: String, default: '' },
  publishedByName: { type: String, default: '' },
  updatedBy: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});
TimetablePlanSchema.index(
  { schoolId: 1, academicYearId: 1, gradeLevel: 1, section: 1 },
  { unique: true }
);

const AssignmentSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  title: { type: String, required: true },
  description: { type: String, default: '' },
  subjectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Subject', default: null },
  subjectName: { type: String, default: '' },
  gradeLevel: { type: Number, default: null },
  section: { type: String, default: '' },
  stream: { type: String, default: '' },
  dueDate: { type: Date, default: null },
  maxScore: { type: Number, default: 100 },
  filePath: { type: String, default: '' },
  fileName: { type: String, default: '' },
  fileSize: { type: Number, default: 0 },
  mimeType: { type: String, default: '' },
  // Existing assignments were created immediately and read back as published.
  // Keeping the same default preserves that behaviour while allowing a teacher
  // to prepare a draft that students must never see.
  status: { type: String, enum: ['draft', 'published'], default: 'published' },
  publishedAt: { type: Date, default: Date.now },
  assignedByType: { type: String, default: 'admin' },
  assignedById: { type: String, default: '' },
  assignedByName: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now }
});

const AssignmentSubmissionSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  assignmentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Assignment', required: true },
  studentId: { type: String, required: true },
  studentName: { type: String, default: '' },
  content: { type: String, default: '' },
  filePath: { type: String, default: '' },
  fileName: { type: String, default: '' },
  fileSize: { type: Number, default: 0 },
  mimeType: { type: String, default: '' },
  status: { type: String, enum: ['submitted', 'graded'], default: 'submitted' },
  score: { type: Number, default: null },
  feedback: { type: String, default: '' },
  // Stamped at submission time from the teacher's actual due date. It records
  // what happened; it is not used to decide whether the submission is allowed,
  // because the existing workflow accepts late work.
  isLate: { type: Boolean, default: false },
  submittedAt: { type: Date, default: Date.now },
  gradedAt: { type: Date, default: null }
});
AssignmentSubmissionSchema.index({ schoolId: 1, assignmentId: 1, studentId: 1 }, { unique: true });

// A private working copy that belongs to one student and one assignment. It is
// deliberately a separate collection from AssignmentSubmission: saving a draft
// must never look like handing work in. It is deleted the moment the real
// submission is accepted.
const AssignmentDraftSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  assignmentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Assignment', required: true },
  studentId: { type: String, required: true },
  content: { type: String, default: '' },
  filePath: { type: String, default: '' },
  fileName: { type: String, default: '' },
  fileSize: { type: Number, default: 0 },
  mimeType: { type: String, default: '' },
  updatedAt: { type: Date, default: Date.now }
});
AssignmentDraftSchema.index({ schoolId: 1, assignmentId: 1, studentId: 1 }, { unique: true });
AssignmentDraftSchema.index({ schoolId: 1, studentId: 1, updatedAt: -1 });

// Who an event is for. Empty class arrays mean "everyone in that group".
// Kept as a subdocument rather than a free-form JSON blob so a malformed
// audience written by an older client can never widen visibility silently.
const EventAudienceSchema = new mongoose.Schema({
  roles: {
    type: [String],
    enum: ['students', 'parents', 'staff'],
    default: ['students', 'parents', 'staff']
  },
  grades: { type: [Number], default: [] },
  sections: { type: [String], default: [] },
  streams: { type: [String], default: [] },
  staffRoles: { type: [String], default: [] }
}, { _id: false });

// School events used to be a flat "title + one date" record shown to every
// student. The fields below are additive: `date`/`time` remain the canonical
// start because every existing reader and the reminder job already use them,
// while `endDate`/`endTime` let a sports day or exam week span several days.
const SchoolEventSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  title: { type: String, required: true, trim: true },
  summary: { type: String, default: '' },
  description: { type: String, default: '' },
  date: { type: String, required: true },
  time: { type: String, default: '' },
  endDate: { type: String, default: '' },
  endTime: { type: String, default: '' },
  allDay: { type: Boolean, default: false },
  location: { type: String, default: '' },
  locationType: {
    type: String,
    enum: ['campus', 'classroom', 'auditorium', 'sports_field', 'online', 'external', 'custom'],
    default: 'campus'
  },
  // A classroom picked from the academic structure; `location` keeps the
  // human-readable label so the event still renders if the room is renamed.
  roomId: { type: mongoose.Schema.Types.ObjectId, ref: 'Classroom', default: null },
  onlineUrl: { type: String, default: '' },
  category: { type: String, default: 'general' },
  organizerName: { type: String, default: '' },
  organizerId: { type: String, default: '' },
  contactPerson: { type: String, default: '' },
  contactEmail: { type: String, default: '' },
  contactPhone: { type: String, default: '' },
  coverImage: { type: String, default: '' },
  audience: {
    type: EventAudienceSchema,
    default: () => ({ roles: ['students', 'parents', 'staff'], grades: [], sections: [], streams: [], staffRoles: [] })
  },
  // Explicit workflow state. Time-based states (upcoming/ongoing/completed)
  // are derived from dates, never stored, so a stale record cannot claim to be
  // ongoing after it ended.
  //
  // Published is the default for backward compatibility: events existed before
  // this workflow and were visible to the whole school. The management route
  // always sets `draft` explicitly for a new unpublished event, so the default
  // only applies to legacy/direct writers that never knew about status.
  status: { type: String, enum: ['draft', 'published', 'cancelled'], default: 'published' },
  publishedAt: { type: Date, default: null },
  publishedBy: { type: String, default: '' },
  publishedByName: { type: String, default: '' },
  cancelledAt: { type: Date, default: null },
  cancelledBy: { type: String, default: '' },
  cancelledByName: { type: String, default: '' },
  cancellationReason: { type: String, default: '' },
  // Registration. Capacity 0 means unlimited. The counter is authoritative for
  // capacity checks and is only ever changed atomically alongside a registration
  // row, so two simultaneous sign-ups cannot both take the last seat.
  registrationEnabled: { type: Boolean, default: false },
  registrationDeadline: { type: String, default: '' },
  capacity: { type: Number, default: 0, min: 0 },
  registrationCount: { type: Number, default: 0, min: 0 },
  preparationInstructions: { type: String, default: '' },
  participationNotes: { type: String, default: '' },
  // Staff-only notes. Never serialised to students or parents.
  internalNotes: { type: String, default: '' },
  // Notification bookkeeping. `announcedAt` is the idempotency guard for the
  // "new event" fan-out; edits only notify when a material field changed.
  announcedAt: { type: Date, default: null },
  lastNotifiedAt: { type: Date, default: null },
  lastNotificationKind: { type: String, default: '' },
  lastNotificationCount: { type: Number, default: 0 },
  createdByType: { type: String, default: 'admin' },
  createdById: { type: String, default: '' },
  createdByName: { type: String, default: '' },
  remindedAt: { type: Date, default: null },
  updatedAt: { type: Date, default: Date.now },
  createdAt: { type: Date, default: Date.now }
});

// A legacy writer only knew `date`. Mirror it into `endDate` before validation
// so date-range queries (planner, reminders, analytics) do not silently drop an
// event that has no explicit end. The migration does the same for stored rows.
SchoolEventSchema.pre('validate', function ensureEndDate() {
  if (this.date && !this.endDate) this.endDate = this.date;
});

// The management centre filters by date/status, by category, and by author
// (teachers only manage their own drafts); all three are index-backed.
SchoolEventSchema.index({ schoolId: 1, date: 1, status: 1 });
SchoolEventSchema.index({ schoolId: 1, endDate: 1 });
SchoolEventSchema.index({ schoolId: 1, category: 1, date: 1 });
SchoolEventSchema.index({ schoolId: 1, createdById: 1 });
SchoolEventSchema.index({ schoolId: 1, status: 1, createdAt: -1 });

// One row per person per event. The unique index is what actually prevents a
// double-clicked Register button from creating two seats; the counter on the
// event is adjusted only when this insert/re-activation succeeds.
const EventRegistrationSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  eventId: { type: mongoose.Schema.Types.ObjectId, ref: 'SchoolEvent', required: true },
  userType: { type: String, enum: ['student', 'parent'], required: true },
  userId: { type: String, required: true },
  userName: { type: String, default: '' },
  userEmail: { type: String, default: '' },
  status: { type: String, enum: ['registered', 'cancelled'], default: 'registered' },
  registeredAt: { type: Date, default: Date.now },
  cancelledAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now }
});
EventRegistrationSchema.index({ schoolId: 1, eventId: 1, userType: 1, userId: 1 }, { unique: true });
EventRegistrationSchema.index({ schoolId: 1, eventId: 1, status: 1 });

// ---------------- Family Portal: Parent accounts ----------------
// A parent belongs to one school and is linked to one or more students
// (`studentIds` = Student.studentId strings). Login portal 'parent'.
const ParentSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  username: { type: String, required: true },
  fullName: { type: String, required: true },
  passwordHash: { type: String, required: true },
  email: { type: String, default: '' },
  phone: { type: String, default: '' },
  address: { type: String, default: '' },
  dateOfBirth: { type: Date, default: null },
  emergencyContacts: { type: [EmergencyContactSubdoc], default: [] },
  age: { type: Number, default: null },
  faydaId: { type: String, default: '' },
  faydaIdPath: { type: String, default: '' },
  profileImage: { type: String, default: '' },
  occupation: { type: String, default: '' },
  studentIds: { type: [String], default: [] },
  // Present on a guardian created by approving a registration. Used to resume a
  // failed approval without creating a second family account.
  registrationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Registration', default: null },
  mustChangePassword: { type: Boolean, default: true },
  isOnline: { type: Boolean, default: false },
  lastSeen: { type: Date, default: null },
  resetToken: { type: String, default: null },
  resetTokenExpiry: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now }
});
ParentSchema.index({ schoolId: 1, username: 1 }, { unique: true });
ParentSchema.index({ schoolId: 1, registrationId: 1 });

// ---------------- Application Documents (Previous-year report cards, etc.) ----------------
const ApplicationDocumentSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  registrationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Registration', required: true },
  studentId: { type: String, default: '' },
  category: { type: String, default: 'previous_report_card' },
  originalFilename: { type: String, required: true },
  storagePath: { type: String, required: true },
  fileType: { type: String, required: true },
  fileSize: { type: Number, required: true },
  academicYear: { type: String, default: '' },
  reviewStatus: { type: String, enum: ['pending', 'verified', 'rejected', 'replacement_requested', 'superseded'], default: 'pending' },
  reviewNotes: { type: String, default: '' },
  reviewedBy: { type: String, default: '' },
  reviewedAt: { type: Date, default: null },
  uploadedAt: { type: Date, default: Date.now },
  uploadedBy: { type: String, default: 'applicant' }
});
ApplicationDocumentSchema.index({ registrationId: 1, category: 1 });
ApplicationDocumentSchema.index({ schoolId: 1, studentId: 1 });

// ---------------- Student Registration wizard ----------------
// Conversation between admissions staff and the Applicant Portal. Staff must
// start it; applicants may only append after at least one staff message exists.
const AdmissionsMessageSchema = new mongoose.Schema({
  kind: { type: String, enum: ['message', 'request_info'], default: 'message' },
  body: { type: String, default: '' },
  items: { type: [String], default: [] },
  senderName: { type: String, default: '' },
  senderRole: { type: String, enum: ['registrar', 'applicant'], default: 'registrar' },
  createdAt: { type: Date, default: Date.now }
}, { _id: true });

// Multi-step public registration (step 1 student, step 2 parent, step 3 payment).
// Approved registrations generate Student + Parent accounts by the Registrar.
const RegistrationSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  step: { type: Number, default: 1 },
  status: { type: String, enum: ['incomplete', 'pending', 'under_review', 'additional_info_required', 'approved', 'rejected'], default: 'incomplete' },
  studentInfo: {
    fullName: { type: String, default: '' },
    age: { type: Number, default: null },
    email: { type: String, default: '' },
    phone: { type: String, default: '' },
    faydaId: { type: String, default: '' },
    faydaIdPath: { type: String, default: '' },
    photoPath: { type: String, default: '' },
    previousReportCardPath: { type: String, default: '' }
  },
  applicantUsername: { type: String, default: '' },
  applicationNumber: { type: String, default: '' },
  reportCardDocument: { type: mongoose.Schema.Types.ObjectId, ref: 'ApplicationDocument', default: null },
  passwordHash: { type: String, default: '' },
  // The family account is created when the request is submitted so the guardian
  // can receive and use their credentials immediately. Approval then links the
  // student to this same account instead of creating a second guardian.
  parentUsername: { type: String, default: '' },
  parentPasswordHash: { type: String, default: '' },
  parentInfo: {
    fullName: { type: String, default: '' },
    age: { type: Number, default: null },
    phone: { type: String, default: '' },
    faydaId: { type: String, default: '' },
    faydaIdPath: { type: String, default: '' },
    photoPath: { type: String, default: '' },
    email: { type: String, default: '' },
    occupation: { type: String, default: '' }
  },
  payment: {
    // Never set from the client. The applicant can only submit a receipt, which
    // puts the payment into `pending_verification`; a registrar confirms it.
    paid: { type: Boolean, default: false },
    verified: { type: Boolean, default: false },
    verifiedBy: { type: String, default: '' },
    verifiedAt: { type: Date, default: null },
    required: { type: Boolean, default: true },
    amount: { type: Number, default: 0 },
    method: { type: String, default: '' },
    reference: { type: String, default: '' },
    receiptPath: { type: String, default: '' },
    receiptFileName: { type: String, default: '' },
    receiptRawText: { type: String, default: '' },
    receiptExtracted: { type: Object, default: {} },
    // Image fingerprints of the receipt (bytes + perceptual dHash) used to stop
    // one receipt card being submitted for more than one student.
    receiptSha256: { type: String, default: '' },
    receiptPhash: { type: String, default: '' },
    duplicate: { type: Boolean, default: false },
    duplicateOf: { type: String, default: '' }
  },
  grade: { type: Number, default: 9 },
  section: { type: String, default: 'A' },
  stream: { type: String, default: null },
  academicYear: { type: String, default: '' },
  reviewedBy: { type: String, default: '' },
  reviewedAt: { type: Date, default: null },
  rejectionReason: { type: String, default: '' },
  // Rejected applicants and guardians can still sign in to read the reason.
  // Their accounts are removed only after they acknowledge that notice, so the
  // registration record keeps the audit trail while the login credentials and
  // guardian account are permanently deleted.
  accountsDeletedAt: { type: Date, default: null },
  accountsDeletedBy: { type: String, enum: ['', 'applicant', 'parent'], default: '' },
  admissionsNotes: { type: String, default: '' },
  admissionsMessageToApplicant: { type: String, default: '' },
  admissionsMessages: { type: [AdmissionsMessageSchema], default: [] },
  outstandingRequirements: { type: [String], default: [] },
  submittedAt: { type: Date, default: null },
  // Short-lived lease that makes approval single-writer. A crash leaves the
  // lease behind; a later retry may take it over once it is stale.
  approvalClaimToken: { type: String, default: '' },
  approvalClaimedAt: { type: Date, default: null },
  generated: {
    studentId: { type: String, default: '' },
    studentUsername: { type: String, default: '' },
    parentUsername: { type: String, default: '' },
    // The applicant account created at submission. It keeps working after
    // approval (the same credentials open the student workspace), so it is
    // recorded here rather than being replaced by the new student ID.
    applicantUsername: { type: String, default: '' }
  },
  // Outcome of the welcome emails sent on approval, so the registrar can see
  // whether the login details actually reached the applicant (and why not).
  credentialEmails: {
    student: {
      to: { type: String, default: '' },
      sent: { type: Boolean, default: false },
      error: { type: String, default: '' }
    },
    parent: {
      to: { type: String, default: '' },
      sent: { type: Boolean, default: false },
      error: { type: String, default: '' }
    },
    sentAt: { type: Date, default: null }
  },
  // Secret handed to the applicant when the wizard starts. The public wizard
  // endpoints (save progress, upload receipt, submit) are unauthenticated by
  // necessity — this token is what stops anyone else from editing a
  // registration they do not own.
  applicantToken: { type: String, default: '' },
  // The one-time credential delivery attempt made when the application was
  // submitted. Kept separately from credentialEmails (approval emails) so an
  // applicant can be told the truth about whether their sign-in details were
  // emailed, even if that attempt failed.
  applicantCredentialsEmail: {
    to: { type: String, default: '' },
    sent: { type: Boolean, default: false },
    error: { type: String, default: '' },
    status: { type: String, enum: ['not_attempted', 'sent', 'failed', 'unknown'], default: 'not_attempted' },
    attemptedAt: { type: Date, default: null }
  },
  // The guardian's credential delivery attempt at submission, kept separately
  // from the approval emails so the confirmation screen can report the truth.
  parentCredentialsEmail: {
    to: { type: String, default: '' },
    sent: { type: Boolean, default: false },
    error: { type: String, default: '' },
    status: { type: String, enum: ['not_attempted', 'sent', 'failed', 'unknown'], default: 'not_attempted' },
    attemptedAt: { type: Date, default: null }
  },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});
RegistrationSchema.index({ schoolId: 1, createdAt: -1 });
// A login username must identify exactly one applicant account in a school.
// Draft rows have '' and are excluded by the partial filter.
RegistrationSchema.index(
  { schoolId: 1, applicantUsername: 1 },
  { unique: true, partialFilterExpression: { applicantUsername: { $gt: '' } } }
);
RegistrationSchema.index({ applicationNumber: 1 });
RegistrationSchema.index({ 'payment.reference': 1 });
RegistrationSchema.index({ 'payment.receiptExtracted.reference': 1 });
RegistrationSchema.index({ schoolId: 1, 'payment.receiptSha256': 1 });

// ---------------- Security Recovery Questions ----------------
const AccountRecoverySchema = new mongoose.Schema({
  userType: { type: String, enum: ['applicant', 'student', 'parent', 'admin', 'superadmin'], required: true },
  userId: { type: mongoose.Schema.Types.ObjectId, required: true },
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', default: null },
  username: { type: String, required: true },
  questions: [
    {
      question: { type: String, required: true },
      answerHash: { type: String, required: true }
    }
  ],
  updatedAt: { type: Date, default: Date.now }
});
AccountRecoverySchema.index({ userType: 1, userId: 1 }, { unique: true });
AccountRecoverySchema.index({ username: 1, schoolId: 1 });

// ---------------- Recovery Challenge & Grant ----------------
// One recovery candidate (an account matching what the visitor typed). Each
// candidate gets its own 6-digit OTP so a full-name lookup can match more than
// one account without revealing which usernames/emails exist before the code
// in the inbox is proven. Only the HMAC of the OTP is stored.
const OtpCandidateSchema = new mongoose.Schema({
  userType: { type: String, enum: ['applicant', 'student', 'parent', 'admin', 'superadmin'], required: true },
  userId: { type: mongoose.Schema.Types.ObjectId, required: true },
  username: { type: String, default: '' },
  studentId: { type: String, default: '' },
  displayName: { type: String, default: '' },
  email: { type: String, default: '' },
  emailHint: { type: String, default: '' },
  otpHash: { type: String, required: true }
}, { _id: false });

const RecoveryChallengeSchema = new mongoose.Schema({
  challengeToken: { type: String, required: true },
  // 'questions' = the original three security questions; 'email' = the
  // emailed one-time-code flow. Both share the one-time reset grant.
  channel: { type: String, enum: ['questions', 'email'], default: 'questions' },
  userType: { type: String, enum: ['applicant', 'student', 'parent', 'admin', 'superadmin'], default: null },
  // Null for a decoy challenge: the public start endpoints answer every
  // lookup identically, so an attacker cannot use them to discover accounts.
  userId: { type: mongoose.Schema.Types.ObjectId, default: null },
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', default: null },
  username: { type: String, default: '' },
  // Email-channel candidates are cleared the moment a code is verified or the
  // challenge is consumed, so stale OTP hashes never linger.
  candidates: { type: [OtpCandidateSchema], default: [] },
  otpLastSentAt: { type: Date, default: null },
  otpResends: { type: Number, default: 0 },
  // False means this lookup matched nothing eligible (or the username is not
  // eligible for question recovery). The flow still renders and refuses to
  // grant a reset, exactly like wrong answers.
  eligible: { type: Boolean, default: false },
  // The AccountRecovery.updatedAt snapshot. Replacing recovery questions while
  // a challenge is live invalidates the challenge instead of mixing old and new.
  recoveryVersion: { type: Date, default: null },
  step: { type: Number, default: 1 }, // 1..3 while verifying, 4 = reset granted
  failedAttempts: { type: Number, default: 0 },
  maxAttempts: { type: Number, default: 5 },
  resetGranted: { type: Boolean, default: false },
  resetToken: { type: String, default: null },
  consumedAt: { type: Date, default: null },
  expiresAt: { type: Date, required: true },
  createdAt: { type: Date, default: Date.now }
});
RecoveryChallengeSchema.index({ challengeToken: 1 }, { unique: true });
RecoveryChallengeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

// ---------------- Absence request workflow ----------------// A student submits an excused-absence request with optional medical card upload.
// The homeroom teacher approves/rejects; approval writes Attendance records.
const AbsenceRequestSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  // Empty for a staff request: a teacher or the registrar asking for leave has
  // no student on the form. Student requests always carry their id.
  studentId: { type: String, default: '' },
  // Every day the student was away, as YYYY-MM-DD.
  dates: { type: [String], required: true },
  // Inclusive bounds of `dates`, kept alongside for cheap range queries.
  fromDate: { type: String, default: '' },
  toDate: { type: String, default: '' },
  // `type` is the legacy display value kept for existing rows and staff forms.
  // `requestType` is the canonical workflow: a past absence explanation and a
  // future leave permission are deliberately different decisions.
  type: { type: String, enum: ['sick_card', 'reason', 'leave'], default: 'reason' },
  requestType: {
    type: String,
    enum: ['absence_explanation', 'leave_permission', 'staff_leave'],
    default: 'absence_explanation'
  },
  // Structured category selected by the requester. The free-text explanation
  // stays in `reason`; this value is what attendance reports group by.
  reasonCategory: {
    type: String,
    enum: ['', 'sick_medical', 'family_emergency', 'personal_reasons', 'family_reasons', 'bereavement', 'other'],
    default: ''
  },
  reason: { type: String, default: '' },
  filePath: { type: String, default: '' },
  fileName: { type: String, default: '' },
  // 'pending'         -> waiting on a parent to countersign (optional step)
  // 'pending_approval'-> waiting on the homeroom teacher / academic office
  // 'approved'        -> decision recorded and attendance reconciled
  // 'rejected'        -> closed, see staffRemarks/rejectionReason
  // 'revoked'         -> an approved leave was withdrawn and attendance restored
  status: {
    type: String,
    enum: ['pending', 'pending_approval', 'approved', 'rejected', 'revoked'],
    default: 'pending_approval'
  },
  // 'admin' has to be listed alongside 'director': the director's session role is
// literally 'admin', and requestedBy is written straight from req.session.role,
// so without it a director's own request failed enum validation.
requestedBy: {
    type: String,
    enum: ['student', 'parent', 'registrar', 'academics', 'homeroom_teacher', 'subject_teacher', 'director', 'admin'],
    default: 'student'
  },
  requestedById: { type: String, default: '' },
  requestedByName: { type: String, default: '' },
  // The Admin account id of a staff requester, so the decision is attributed to
  // the person who actually asked rather than to their student id.
  staffRequesterId: { type: String, default: '' },
  // Which roles this request was addressed to, decided server-side from who asked:
  //   student/parent -> the homeroom teacher of the student + the academic office
  //   staff          -> the academic office + the director
  // The registrar can only ask; approving is never in this list for them.
  approverRoles: { type: [String], default: [] },
  // Set once one of the approver roles has answered, so a second approver in the
  // same list can see the outcome instead of deciding again.
  approverNotifiedAt: { type: Date, default: null },
  // Optional parent countersignature step.
  parentApproved: { type: Boolean, default: null },
  parentApprovedBy: { type: String, default: '' },
  parentApprovedAt: { type: Date, default: null },
  parentRemarks: { type: String, default: '' },
  // Homeroom teacher decision.
  approved: { type: Boolean, default: null },
  approvedBy: { type: String, default: '' },
  approvedByName: { type: String, default: '' },
  approvedAt: { type: Date, default: null },
  staffRemarks: { type: String, default: '' },
  reviewedBy: { type: String, default: '' },
  reviewedAt: { type: Date, default: null },
  rejectionReason: { type: String, default: '' },
  // When an authorised staff member raises a request for a student from the
  // Students module, the student is still the requester (so the normal homeroom
  // / academic queue applies) but the staff member is recorded here for audit.
  submittedByStaffId: { type: String, default: '' },
  submittedByStaffName: { type: String, default: '' },
  submittedByStaffRole: { type: String, default: '' },
  // Outcome of the attendance reconciliation. Kept on the request so a reviewer
  // can see a preserved Present record or a missing attendance row instead of
  // assuming every requested date was applied.
  attendanceSummary: { type: mongoose.Schema.Types.Mixed, default: null },
  attendanceIssue: { type: String, default: '' },
  attendanceReconciledAt: { type: Date, default: null },
  revokedAt: { type: Date, default: null },
  revokedBy: { type: String, default: '' },
  revokedByName: { type: String, default: '' },
  revokeReason: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now }
});
AbsenceRequestSchema.index({ schoolId: 1, studentId: 1, createdAt: -1 });
AbsenceRequestSchema.index({ schoolId: 1, status: 1, createdAt: -1 });
AbsenceRequestSchema.index({ schoolId: 1, staffRequesterId: 1, createdAt: -1 });
AbsenceRequestSchema.index({ schoolId: 1, requestType: 1, status: 1, createdAt: -1 });
AbsenceRequestSchema.index({ schoolId: 1, studentId: 1, requestType: 1, fromDate: 1, toDate: 1 });
// Who still has to answer this request. Every "my requests" list and every
// approval queue filters on it.
AbsenceRequestSchema.index({ schoolId: 1, approverRoles: 1, status: 1, createdAt: -1 });

// ---------------- Polls ----------------
// Admin-created polls (like Telegram polls): single or multiple choice, optional
// opening/closing dates and audience targeting. Fields added later are optional
// so polls created before this schema change keep their current behaviour:
// published immediately, visible to the whole school, live results, and a voter
// may change their answer while the poll is open.
const PollSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  title: { type: String, required: true },
  description: { type: String, default: '' },
  category: { type: String, default: 'General' },
  options: { type: [String], required: true },
  multiple: { type: Boolean, default: false },
  openingDate: { type: Date, default: null },
  closingDate: { type: Date, default: null },
  status: { type: String, enum: ['draft', 'open', 'closed'], default: 'open' },
  // Empty audience fields mean "everyone in the school". Existing rows have no
  // value here, so they remain visible exactly as before.
  gradeLevel: { type: Number, default: null },
  section: { type: String, default: '' },
  stream: { type: String, default: '' },
  // `anonymous` hides the student's own selection after it is cast and never
  // exposes an identifying vote record through member APIs. A private vote row
  // still exists for duplicate-vote protection; this is not cryptographic
  // anonymity and the UI does not claim that it is.
  anonymous: { type: Boolean, default: false },
  allowVoteChange: { type: Boolean, default: true },
  resultsPolicy: {
    type: String,
    enum: ['always', 'after_vote', 'after_close', 'scheduled'],
    default: 'always'
  },
  resultsReleaseAt: { type: Date, default: null },
  publishedAt: { type: Date, default: null },
  closedAt: { type: Date, default: null },
  createdByType: { type: String, default: 'admin' },
  createdById: { type: String, default: '' },
  createdByName: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now }
});
PollSchema.index({ schoolId: 1, status: 1, createdAt: -1 });

const PollVoteSchema = new mongoose.Schema({
  pollId: { type: mongoose.Schema.Types.ObjectId, ref: 'Poll', required: true },
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  voterType: { type: String, enum: ['student', 'parent', 'admin', 'registrar'], default: 'student' },
  voterId: { type: String, required: true },
  choices: { type: [Number], default: [] },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});
PollVoteSchema.index({ pollId: 1, voterType: 1, voterId: 1 }, { unique: true });
PollVoteSchema.index({ schoolId: 1, voterType: 1, voterId: 1, createdAt: -1 });

// ---------------- School payment settings ----------------
// How a school collects registration/admission payments from students.
// Configured by the Director; used by the public registration wizard.
const SchoolPaymentSettingsSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true, unique: true },
  mode: { type: String, enum: ['required', 'optional', 'free'], default: 'optional' },
  amount: { type: Number, default: 0 },
  currency: { type: String, default: 'ETB' },
  receiptRequired: { type: Boolean, default: true },
  accountNumber: { type: String, default: '' },
  mobileBanking: { type: String, default: '' },
  telebirr: { type: String, default: '' },
  cbeBirr: { type: String, default: '' },
  bankAccount: { type: String, default: '' },
// Live payment provider (Telebirr) merchant details for this school.
  merchantAppId: { type: String, default: '' },
  merchantShortcode: { type: String, default: '' },
  accountPrefix: { type: String, default: '' },
  updatedBy: { type: String, default: '' },
  updatedAt: { type: Date, default: Date.now }
});

// ---------------- Per-school AI provider ----------------
// A school may bring its own provider key instead of using the platform
// fallback. The key is stored only as an AES-GCM envelope (services/
// aiProviders.js), and the last four characters are kept for display. One row
// per school.
const SchoolAISettingSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true, unique: true },
  enabled: { type: Boolean, default: false },
  provider: { type: String, default: 'openai' },
  model: { type: String, default: '' },
  baseUrl: { type: String, default: '' },
  apiKeyEnc: { type: String, default: '' },
  apiKeyLast4: { type: String, default: '' },
  lastTestedAt: { type: Date, default: null },
  lastTestStatus: { type: String, default: '' },
  lastTestMessage: { type: String, default: '' }
}, { timestamps: true });

// ---------------- Platform-wide settings ----------------
// SuperAdmin-owned: the knobs that affect every school. A single document keyed
// 'main' is read/written through services/platformSettings.js so there is one
// place that applies defaults for a fresh install.
const PlatformSettingsSchema = new mongoose.Schema({
  key: { type: String, default: 'main', unique: true },
  siteName: { type: String, default: 'EduOS' },
  supportEmail: { type: String, default: '' },
  supportPhone: { type: String, default: '' },
  // When maintenance is on, a platform banner is shown and (optionally) new
  // school registrations are paused. It does NOT take schools offline: the owner
  // manages the platform, not the schools running on it.
  maintenance: {
    enabled: { type: Boolean, default: false },
    message: { type: String, default: '' }
  },
  registrationOpen: {
    enabled: { type: Boolean, default: true },
    message: { type: String, default: '' }
  },
  revenueSharePct: { type: Number, default: 10 },
  deductionPct: { type: Number, default: 0 },
  trial: {
    durationDays: { type: Number, default: 14 },
    limits: { type: String, default: '' }
  },
  updatedBy: { type: String, default: '' },
  updatedAt: { type: Date, default: Date.now }
});

// ---------------- Platform incidents ----------------
// Operational notes the owner keeps about the platform itself (an AI outage, a
// storage failure, a bad deploy). Distinct from a school's own reports: these
// describe the shared infrastructure, so they are never written by school staff.
const PlatformIncidentSchema = new mongoose.Schema({
  title: { type: String, required: true },
  details: { type: String, default: '' },
  severity: { type: String, enum: ['info', 'minor', 'major', 'critical'], default: 'info' },
  status: { type: String, enum: ['open', 'investigating', 'resolved'], default: 'open' },
  component: {
    type: String,
    enum: ['database', 'ai', 'storage', 'email', 'scheduler', 'frontend', 'jobs', 'other'],
    default: 'other'
  },
  // Optional: an incident may be scoped to one school (that school's uploads are
  // failing) or to the platform as a whole (null).
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', default: null },
  createdBy: { type: String, default: '' },
  resolvedBy: { type: String, default: '' },
  resolvedAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});
PlatformIncidentSchema.index({ status: 1, createdAt: -1 });

// ---------------- Platform announcements ----------------
// Owner -> schools notices (scheduled maintenance, policy changes). Read-only
// for schools; only the owner portal can create or retire them.
const PlatformAnnouncementReplySchema = new mongoose.Schema({
  authorId: { type: String, default: '' },
  authorName: { type: String, default: '' },
  authorRole: { type: String, default: '' },
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', default: null },
  schoolName: { type: String, default: '' },
  body: { type: String, required: true },
  createdAt: { type: Date, default: Date.now }
});

const PlatformAnnouncementSchema = new mongoose.Schema({
  title: { type: String, required: true },
  body: { type: String, default: '' },
  audience: { type: String, enum: ['all_schools', 'directors', 'staff', 'students'], default: 'directors' },
  // When set, the announcement is scoped to a single school (e.g. "your trial
  // ends tomorrow"); null broadcasts to the chosen audience everywhere.
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', default: null },
  status: { type: String, enum: ['draft', 'published', 'archived'], default: 'draft' },
  pinned: { type: Boolean, default: false },
  publishedAt: { type: Date, default: null },
  expiresAt: { type: Date, default: null },
  createdBy: { type: String, default: '' },
  // Directors read the same owner notice from their own school, so read state
  // and replies live on the announcement rather than per-school copies.
  readBy: { type: [String], default: [] },
  replies: { type: [PlatformAnnouncementReplySchema], default: [] },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});
PlatformAnnouncementSchema.index({ status: 1, publishedAt: -1 });

// ---------------- Platform alert state ----------------
// The alerts themselves are never stored: they are derived on every read from
// live health probes, open incidents and unmanaged schools. This row only holds
// what the owner *did* about a given alert — acknowledged it, snoozed it, or was
// emailed about it — so a recurring condition does not nag on every refresh.
const PlatformAlertStateSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  acknowledgedAt: { type: Date, default: null },
  acknowledgedBy: { type: String, default: '' },
  snoozedUntil: { type: Date, default: null },
  snoozedBy: { type: String, default: '' },
  // Set when the owner was emailed about this alert, so the same alert is
  // announced once. Cleared when the alert is manually cleared, which lets a
  // genuinely recurring outage notify again.
  notifiedAt: { type: Date, default: null },
  notifiedSeverity: { type: String, default: '' },
  updatedAt: { type: Date, default: Date.now }
});

// ---------------- Family messaging ----------------
// One thread per student family: parents linked to the student, the student,
// the homeroom teacher(s), directors and registrars participate. Students of
// other families cannot access it, so student<->student is naturally excluded.
// A conversation is private to one family and, for staff threads, to the one
// staff member the family chose. `kind: 'child'` is the family's private thread
// with their own child; `kind: 'staff'` is the family <-> selected authority.
// Messages carry the thread id, so a thread can never leak into another
// family's inbox by sharing a student id.
const FamilyThreadSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  kind: { type: String, enum: ['staff', 'child'], required: true },
  studentId: { type: String, required: true },
  staffId: { type: String, default: '' },
  staffRole: { type: String, default: '' },
  staffName: { type: String, default: '' },
  lastMessageAt: { type: Date, default: null },
  lastContent: { type: String, default: '' },
  lastSenderType: { type: String, default: '' },
  lastIsVoice: { type: Boolean, default: false }
}, { timestamps: true });
FamilyThreadSchema.index({ schoolId: 1, kind: 1, studentId: 1, staffId: 1 });

const FamilyMessageSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  studentId: { type: String, required: true },
  threadId: { type: String, default: '' },
  senderType: { type: String, enum: ['parent', 'student', 'admin', 'registrar'], required: true },
  senderId: { type: String, required: true },
  senderName: { type: String, default: '' },
  content: { type: String, default: '' },
  isVoice: { type: Boolean, default: false },
  filePath: { type: String, default: '' },
  fileName: { type: String, default: '' },
  durationSeconds: { type: Number, default: 0 },
  readBy: { type: [String], default: [] },
  createdAt: { type: Date, default: Date.now }
});
FamilyMessageSchema.index({ schoolId: 1, studentId: 1, createdAt: -1 });
FamilyMessageSchema.index({ schoolId: 1, threadId: 1, createdAt: -1 });

// ---------------- AI family reports ----------------
// Generated twice per academic year (semester 1 / 2) for the parent portal.
const FamilyReportSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  studentId: { type: String, required: true },
  semester: { type: Number, enum: [1, 2], required: true },
  academicYear: { type: String, default: '' },
  status: { type: String, enum: ['generating', 'ready', 'failed'], default: 'generating' },
  html: { type: String, default: '' },
  error: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now }
});
FamilyReportSchema.index({ schoolId: 1, studentId: 1, semester: 1, academicYear: 1 }, { unique: true });

// ---------------- Family attention reports (automatic) ----------------
// The system auto-generates one of these per child when something needs the
// family's attention: frequent absences, marks below the pass mark, a grade
// decline vs the previous semester, or an unacknowledged attendance alert.
// Parents see these on /parent/attention-reports and can acknowledge them.
// Staff can view and (re)generate them on the staff family-portal side.
const FamilyAttentionReportSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  studentId: { type: String, required: true },
  semester: { type: Number, enum: [1, 2], required: true },
  academicYear: { type: String, default: '' },
  // What triggered the report. Multiple triggers can fire at once.
  type: {
    type: String,
    enum: ['frequent_absence', 'low_marks', 'grade_decline', 'unacknowledged_absence'],
    required: true
  },
  severity: { type: String, enum: ['watch', 'high', 'critical'], default: 'watch' },
  // Human-readable summary of why this report exists.
  title: { type: String, default: '' },
  body: { type: String, default: '' },
  // Structured triggers so the UI can show "3 absences this month" etc.
  triggers: [{
    kind: { type: String, default: '' },
    label: { type: String, default: '' },
    value: { type: mongoose.Schema.Types.Mixed, default: null }
  }],
  status: { type: String, enum: ['generated', 'acknowledged', 'dismissed', 'resolved'], default: 'generated' },
  acknowledgedBy: { type: String, default: '' },
  acknowledgedAt: { type: Date, default: null },
  // Set when the daily run no longer detects the problem, so a family is not
  // left staring at a flag that has been fixed.
  resolvedAt: { type: Date, default: null },
  // Whether an in-app + email nudge was sent to the linked parent(s).
  notified: { type: Boolean, default: false },
  notifiedAt: { type: Date, default: null },
  link: { type: String, default: '/parent/attention-reports' },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});
FamilyAttentionReportSchema.index(
  { schoolId: 1, studentId: 1, semester: 1, academicYear: 1, type: 1 },
  { unique: true }
);
FamilyAttentionReportSchema.index({ schoolId: 1, status: 1, createdAt: -1 });

// One row per student per academic year; regenerating refreshes the numbers
// while preserving the comments already written. A transcript is simply every
// published row for a student, in order.
const ReportCardSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  studentId: { type: String, required: true },
  studentName: { type: String, default: '' },
  grade: { type: Number, default: null },
  section: { type: String, default: '' },
  stream: { type: String, default: '' },
  academicYear: { type: String, default: '' },
  subjects: [{
    subjectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Subject', default: null },
    name: { type: String, default: '' },
    sem1: { type: Number, default: null },
    sem2: { type: Number, default: null },
    average: { type: Number, default: null },
    passMark: { type: Number, default: null },
    passed: { type: Boolean, default: null },
    // Whether the subject was an EES (examination-eligible subject) when the
    // snapshot was taken. The presentation layer and the printed document both
    // read this, but it was never persisted here, so every stored card rendered
    // as non-EES and the printed EES column silently disappeared. Captured on
    // the snapshot so reclassifying the subject later cannot rewrite history.
    isEes: { type: Boolean, default: false }
  }],
  overallAverage: { type: Number, default: null },
  eesAverage: { type: Number, default: null },
  evaluationAverage: { type: Number, default: null },
  rank: { type: Number, default: null },
  result: { type: String, default: '' },
  attendance: {
    present: { type: Number, default: 0 },
    absent: { type: Number, default: 0 },
    late: { type: Number, default: 0 },
    excused: { type: Number, default: 0 },
    grantedLeave: { type: Number, default: 0 },
    approvedAbsence: { type: Number, default: 0 },
    // Approved explanations keep the underlying absent status; these counts
    // make the structured reason visible without turning the day into leave.
    sick: { type: Number, default: 0 },
    familyEmergency: { type: Number, default: 0 },
    personalReasons: { type: Number, default: 0 },
    familyReasons: { type: Number, default: 0 },
    bereavement: { type: Number, default: 0 },
    otherExcused: { type: Number, default: 0 },
    approvedExplanations: { type: Number, default: 0 },
    total: { type: Number, default: 0 },
    rate: { type: Number, default: null }
  },
  classTeacherComment: { type: String, default: '' },
  principalComment: { type: String, default: '' },
  extracurricular: { type: String, default: '' },
  awards: { type: String, default: '' },
  // Subject-specific feedback written by staff, one entry per subject. An
  // additive array on the existing document: older cards simply have none, so
  // no migration/backfill is required. The subject name is denormalised here so
  // a comment still reads correctly if the subject catalogue later changes.
  subjectTeacherComments: [{
    subjectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Subject', default: null },
    subjectName: { type: String, default: '' },
    comment: { type: String, default: '' },
    authorId: { type: String, default: '' },
    authorName: { type: String, default: '' },
    updatedAt: { type: Date, default: Date.now }
  }],
  status: { type: String, enum: ['draft', 'published'], default: 'draft' },
  // ---------------------------------------------------------------------
  // Snapshot identity and revision history
  // ---------------------------------------------------------------------
  // `revision` counts how many times the stored snapshot has been replaced.
  // A card starts at revision 1; every regeneration that actually changes the
  // numbers bumps it and archives the superseded snapshot in `revisions`.
  revision: { type: Number, default: 1 },
  // When the stored snapshot was last (re)generated. Distinct from updatedAt,
  // which also moves for a comment edit, so the table can say "last generated"
  // without claiming a card was regenerated because someone wrote a remark.
  lastGeneratedAt: { type: Date, default: null },
  // Append-only history of superseded snapshots (newest first, capped by the
  // service). Comments are not rewritten by a regeneration, but a copy is kept
  // here so a revision can still be read back as it was published.
  revisions: [{
    revision: { type: Number, default: 0 },
    snapshot: { type: Object, default: {} },
    changes: { type: [String], default: [] },
    reason: { type: String, default: '' },
    byId: { type: String, default: '' },
    byName: { type: String, default: '' },
    createdAt: { type: Date, default: Date.now }
  }],
  // A published card must never be silently rewritten. When a regeneration
  // produces different numbers for a card families can already see, the new
  // snapshot is parked here as a proposed correction and the published numbers
  // stay untouched until an authorized user explicitly applies it.
  pendingSnapshot: { type: Object, default: null },
  pendingSummary: { type: [String], default: [] },
  pendingSnapshotAt: { type: Date, default: null },
  pendingSnapshotBy: { type: String, default: '' },
  pendingSnapshotByName: { type: String, default: '' },
  // Validation result captured at generation time, so "needs attention" in the
  // workspace reflects real stored data instead of a frontend guess.
  validation: {
    complete: { type: Boolean, default: true },
    blocking: { type: [String], default: [] },
    issues: { type: [String], default: [] },
    checkedAt: { type: Date, default: null }
  },
  generatedBy: { type: String, default: '' },
  generatedByName: { type: String, default: '' },
  publishedBy: { type: String, default: '' },
  publishedByName: { type: String, default: '' },
  publishedAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});
ReportCardSchema.index({ schoolId: 1, studentId: 1, academicYear: 1 }, { unique: true });
// The management workspace always reads one class and year at a time and then
// filters by status, so index that exact prefix instead of scanning the school.
ReportCardSchema.index({ schoolId: 1, grade: 1, section: 1, academicYear: 1, status: 1 });

// ---------------- Academic structure ----------------
// Academic year -> term -> semester hierarchy
const AcademicYearSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  name: { type: String, required: true, trim: true },
  startDate: { type: Date, required: true },
  endDate: { type: Date, required: true },
  // Lifecycle: a year is configured as a draft, becomes the one current year,
  // enters `ending` while the year-end review is open, and is finally `ended`
  // (read-only). `isCurrent` is retained because many existing read paths use
  // it; write endpoints must keep the two fields consistent.
  status: { type: String, enum: ['draft', 'current', 'ending', 'ended'], default: 'draft' },
  isCurrent: { type: Boolean, default: false },
  finalizedAt: { type: Date, default: null },
  endedAt: { type: Date, default: null },
  nextAcademicYearId: { type: mongoose.Schema.Types.ObjectId, ref: 'AcademicYear', default: null },
  createdBy: { type: String, default: '' },
  updatedAt: { type: Date, default: Date.now },
  promotionSummary: {
    promoted: { type: Number, default: 0 },
    retained: { type: Number, default: 0 },
    graduated: { type: Number, default: 0 },
    skipped: { type: Number, default: 0 },
    completedAt: { type: Date, default: null }
  }
});
// One current year per school. A partial unique index is the database-level guard
// against two concurrent activations; application checks alone cannot win a race.
AcademicYearSchema.index(
  { schoolId: 1, isCurrent: 1 },
  { unique: true, partialFilterExpression: { isCurrent: true }, name: 'schoolId_1_isCurrent_1' }
);
AcademicYearSchema.index({ schoolId: 1, startDate: -1 });
AcademicYearSchema.index({ schoolId: 1, status: 1 });

const TermSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  academicYearId: { type: mongoose.Schema.Types.ObjectId, ref: 'AcademicYear', required: true },
  name: { type: String, required: true, trim: true },
  startDate: { type: Date, required: true },
  endDate: { type: Date, required: true },
  order: { type: Number, default: 1 },
  updatedAt: { type: Date, default: Date.now }
});
TermSchema.index({ schoolId: 1, academicYearId: 1, order: 1 });
TermSchema.index({ schoolId: 1, academicYearId: 1, name: 1 });

const SemesterSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  termId: { type: mongoose.Schema.Types.ObjectId, ref: 'Term', required: true },
  name: { type: String, required: true, trim: true },
  startDate: { type: Date, required: true },
  endDate: { type: Date, required: true },
  order: { type: Number, default: 1 },
  updatedAt: { type: Date, default: Date.now }
});
SemesterSchema.index({ schoolId: 1, termId: 1, order: 1 });
SemesterSchema.index({ schoolId: 1, termId: 1, name: 1 });

const GradeScaleSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  gradeLevel: { type: Number, required: true },
  gradeLetter: { type: String, required: true, trim: true },
  minScore: { type: Number, required: true },
  maxScore: { type: Number, required: true },
  points: { type: Number, default: 0 },
  isPass: { type: Boolean, default: true },
  order: { type: Number, default: 0 },
  updatedAt: { type: Date, default: Date.now }
});
// A letter is unique within a grade for a school. The range overlap itself is
// validated in the route because Mongo cannot express "intervals do not overlap".
GradeScaleSchema.index({ schoolId: 1, gradeLevel: 1, gradeLetter: 1 }, { unique: true });
GradeScaleSchema.index({ schoolId: 1, gradeLevel: 1, order: 1 });

// A student's placement in one academic year. Student.grade/section/stream remain
// the fast, current projection used by almost every screen; this collection is
// the append-only history that makes promotion non-destructive.
const StudentEnrollmentSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  studentObjectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Student', required: true },
  studentId: { type: String, required: true },
  academicYearId: { type: mongoose.Schema.Types.ObjectId, ref: 'AcademicYear', required: true },
  academicYear: { type: String, required: true },
  grade: { type: Number, required: true },
  section: { type: String, default: '' },
  stream: { type: String, default: null },
  // The state of this placement. `active` means it is the student's current
  // placement; past years are completed/promoted/retained/graduated.
  status: {
    type: String,
    enum: ['active', 'completed', 'promoted', 'retained', 'graduated', 'transferred', 'withdrawn'],
    default: 'active'
  },
  outcome: {
    type: String,
    enum: ['pending', 'passed', 'failed', 'not_applicable'],
    default: 'pending'
  },
  source: {
    type: String,
    enum: ['registration', 'import', 'promotion', 'manual', 'migration'],
    default: 'manual'
  },
  promotionBatchId: { type: mongoose.Schema.Types.ObjectId, ref: 'PromotionBatch', default: null },
  notes: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});
StudentEnrollmentSchema.index(
  { schoolId: 1, studentId: 1, academicYearId: 1 },
  { unique: true }
);
StudentEnrollmentSchema.index({ schoolId: 1, academicYearId: 1, status: 1 });
StudentEnrollmentSchema.index({ schoolId: 1, studentObjectId: 1, academicYearId: 1 });

// One auditable year-end operation per source year. A retry reuses the same row
// so a repeated click can never create a second set of promotions. The plan and
// stream selections are frozen for the audit trail when the operation succeeds.
const PromotionBatchSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  sourceAcademicYearId: { type: mongoose.Schema.Types.ObjectId, ref: 'AcademicYear', required: true },
  targetAcademicYearId: { type: mongoose.Schema.Types.ObjectId, ref: 'AcademicYear', default: null },
  status: { type: String, enum: ['in_progress', 'completed', 'failed'], default: 'in_progress' },
  operationId: { type: String, required: true, unique: true },
  initiatedBy: { type: String, default: '' },
  initiatedAt: { type: Date, default: Date.now },
  completedAt: { type: Date, default: null },
  selections: { type: mongoose.Schema.Types.Mixed, default: {} },
  plan: { type: [mongoose.Schema.Types.Mixed], default: [] },
  summary: { type: mongoose.Schema.Types.Mixed, default: {} },
  // Snapshot used to undo a manual (non-transaction) finalization that failed
  // half-way. Stored on the batch so a later retry can recover after a crash.
  rollback: { type: mongoose.Schema.Types.Mixed, default: null },
  failureReason: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});
PromotionBatchSchema.index(
  { schoolId: 1, sourceAcademicYearId: 1 },
  { unique: true }
);

// ---------------- Student fee accounting ----------------
// A ledger document per student per academic period. Items are generated from
// the school's fee structure; payments are recorded against the account and
// applied to outstanding items first.
// ---------------------------------------------------------------------------
// Cross-school student transfer
// ---------------------------------------------------------------------------
// A registrar of the source school asks to move an enrolled student to another
// school on the platform; the source director releases the student and the
// RECEIVING school's registrar accepts (or declines). The student only moves on
// the receiver's acceptance — a request the receiving school never accepts (or
// declines) leaves the student enrolled at the source school. A director
// submitting directly releases at once, but still cannot move the student past
// the receiver. On acceptance routes/transfer.js moves the student's
// school-scoped records across and notifies both schools. The row keeps its own
// snapshot of the student's name/grade and of both school ids so the history
// stays readable after the student has moved.
// Append-only workflow history. Decisions must never live only in a mutable
// notes field: each transition records who did it, from which school, and the
// state it moved from/to. Only server code appends to this array.
const TransferEventSchema = new mongoose.Schema({
  type: { type: String, required: true },
  at: { type: Date, default: Date.now },
  byId: { type: String, default: '' },
  byName: { type: String, default: '' },
  byRole: { type: String, default: '' },
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', default: null },
  schoolName: { type: String, default: '' },
  note: { type: String, default: '' },
  fromStatus: { type: String, default: '' },
  toStatus: { type: String, default: '' }
}, { _id: true });

// Metadata for a document uploaded against a transfer. The file itself lives
// under the private uploads/transfers directory; it is only ever streamed back
// through the authorization-checked download route in routes/transfer.js.
const TransferDocumentSchema = new mongoose.Schema({
  fileName: { type: String, default: '' },
  filePath: { type: String, default: '' },
  mimeType: { type: String, default: '' },
  sizeBytes: { type: Number, default: 0 },
  category: { type: String, default: 'supporting' },
  uploadedBy: { type: String, default: '' },
  uploadedByName: { type: String, default: '' },
  uploadedAt: { type: Date, default: Date.now }
}, { _id: true });

const TransferInfoRequestSchema = new mongoose.Schema({
  note: { type: String, default: '' },
  requestedBy: { type: String, default: '' },
  requestedByName: { type: String, default: '' },
  requestedAt: { type: Date, default: Date.now },
  response: { type: String, default: '' },
  respondedBy: { type: String, default: '' },
  respondedByName: { type: String, default: '' },
  respondedAt: { type: Date, default: null }
}, { _id: true });

const TransferRequestSchema = new mongoose.Schema({
  // Human-readable identity: TRF-2026-00001. Generated by an atomic counter so
  // two simultaneous submissions can never share one. No default: a sparse
  // unique index must skip legacy rows entirely, and '' is still a value.
  reference: { type: String, trim: true },
  sourceSchoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  destinationSchoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  // Denormalised so the register and exports stay readable even if a school is
  // later renamed or archived.
  sourceSchoolName: { type: String, default: '' },
  destinationSchoolName: { type: String, default: '' },
  // The student's identifier at the SOURCE school at the time of the request.
  studentId: { type: String, required: true },
  studentName: { type: String, default: '' },
  grade: { type: Number, default: null },
  section: { type: String, default: '' },
  stream: { type: String, default: '' },
  academicYear: { type: String, default: '' },
  reason: { type: String, default: '' },
  // Stable policy code (family-relocation, school-change, ...) so reports group
  // correctly while the human label stays stored in `reason`.
  reasonCode: { type: String, default: '' },
  reasonDetail: { type: String, default: '' },
  notes: { type: String, default: '' },
  // The intended date of the move. Informational only: it never bypasses the
  // director's release or the receiver's acceptance.
  effectiveDate: { type: Date, default: null },
  // pending         — awaiting the source director's release
  // released        — the source let the student go; awaiting the receiving registrar
  // info_requested  — the receiver asked for more information from the source
  // approved        — the receiver accepted and the student was moved
  // rejected        — the source director refused to release the student
  // declined        — the receiving school refused the incoming student (unchanged)
  // cancelled       — the source withdrew the request before a decision
  // failed          — acceptance was attempted but the enrollment update failed
  status: {
    type: String,
    enum: ['pending', 'released', 'info_requested', 'approved', 'rejected', 'declined', 'cancelled', 'failed'],
    default: 'pending'
  },
  // How the request entered the workflow. A director submission releases at once.
  entryPath: { type: String, enum: ['registrar', 'director'], default: 'registrar' },
  // The student's identifier at the DESTINATION after the move — differs from
  // studentId only when a clash forced a fresh id. Empty until accepted.
  movedStudentId: { type: String, default: '' },
  requestedBy: { type: String, default: '' },
  requestedByName: { type: String, default: '' },
  requestedByRole: { type: String, default: '' },
  // The source director's release/reject decision.
  decidedBy: { type: String, default: '' },
  decidedByName: { type: String, default: '' },
  decisionNotes: { type: String, default: '' },
  decidedAt: { type: Date, default: null },
  // The receiving registrar's accept/decline decision.
  acceptedBy: { type: String, default: '' },
  acceptedByName: { type: String, default: '' },
  acceptNotes: { type: String, default: '' },
  acceptedAt: { type: Date, default: null },
  completedAt: { type: Date, default: null },
  // Cancellation is a recorded decision, never a delete.
  cancelledBy: { type: String, default: '' },
  cancelledByName: { type: String, default: '' },
  cancelReason: { type: String, default: '' },
  cancelledAt: { type: Date, default: null },
  // Acceptance/enrollment failure state. `processing` is the concurrency lock:
  // only one acceptance or retry may run for a transfer at a time.
  failedAt: { type: Date, default: null },
  processingError: { type: String, default: '' },
  processing: { type: Boolean, default: false },
  processingStartedAt: { type: Date, default: null },
  // Duplicate-submission protection from the client (one key per form session).
  clientRequestId: { type: String },
  infoRequests: { type: [TransferInfoRequestSchema], default: [] },
  documents: { type: [TransferDocumentSchema], default: [] },
  events: { type: [TransferEventSchema], default: [] }
}, { timestamps: true });
TransferRequestSchema.index({ sourceSchoolId: 1, status: 1, createdAt: -1 });
TransferRequestSchema.index({ destinationSchoolId: 1, status: 1, createdAt: -1 });
// One live request per student per source school: a second registrar must not be
// able to queue the same move while the first is still waiting on the director
// or on the receiving school. Decided rows are unrestricted so the full history
// stays queryable.
TransferRequestSchema.index(
  { sourceSchoolId: 1, studentId: 1 },
  { unique: true, partialFilterExpression: { $or: [{ status: 'pending' }, { status: 'released' }] } }
);
// The later workflow states need the same guard. A separate partial index (with
// its own name) keeps the original index untouched on existing databases.
TransferRequestSchema.index(
  { sourceSchoolId: 1, studentId: 1 },
  {
    name: 'transfer_active_later_states',
    unique: true,
    partialFilterExpression: { $or: [{ status: 'info_requested' }, { status: 'failed' }] }
  }
);
// A reference is unique across the platform. Sparse so legacy rows without one
// do not all claim ''.
TransferRequestSchema.index({ reference: 1 }, { unique: true, sparse: true });
// One request per client submission key; sparse for callers that send none.
TransferRequestSchema.index({ clientRequestId: 1 }, { unique: true, sparse: true });

// One request per batch of printed report cards. Printing a card is an
// academic-office privilege; everyone else files a request that the
// coordinator or the director must approve. The row doubles as the audit
// trail for who printed what, when, and on whose authority.
const ReportCardPrintRequestSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  // Who files the request: any staff member who can read report cards.
  requesterId: { type: String, required: true },
  requesterName: { type: String, default: '' },
  requesterRole: { type: String, default: '' },
  // What they want to print. cardId for one card; otherwise a class scope.
  cardId: { type: mongoose.Schema.Types.ObjectId, ref: 'ReportCard', default: null },
  scope: { type: String, enum: ['card', 'class'], default: 'card' },
  grade: { type: Number, default: null },
  section: { type: String, default: '' },
  academicYear: { type: String, default: '' },
  reason: { type: String, default: '' },
  status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
  decidedById: { type: String, default: '' },
  decidedByName: { type: String, default: '' },
  decisionNotes: { type: String, default: '' },
  decidedAt: { type: Date, default: null },
  // Stamped when a print actually happens under an approved request.
  printedAt: { type: Date, default: null },
  printedBy: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now }
});
ReportCardPrintRequestSchema.index({ schoolId: 1, status: 1, createdAt: -1 });
ReportCardPrintRequestSchema.index({ requesterId: 1, status: 1, createdAt: -1 });

// Atomic named counters. Used for human-readable transfer references; the
// upsert + $inc pair is a single atomic operation, so concurrent submissions
// cannot receive the same sequence number. `_id` is a string such as
// 'transfer-2026'.
const SequenceSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  seq: { type: Number, default: 0 }
}, { versionKey: false });

module.exports = {
  Sequence: mongoose.model('Sequence', SequenceSchema),
  School: mongoose.model('School', SchoolSchema),
  AcademicYear: mongoose.model('AcademicYear', AcademicYearSchema),
  Term: mongoose.model('Term', TermSchema),
  Semester: mongoose.model('Semester', SemesterSchema),
  StudentEnrollment: mongoose.model('StudentEnrollment', StudentEnrollmentSchema),
  PromotionBatch: mongoose.model('PromotionBatch', PromotionBatchSchema),
  Class: mongoose.model('Class', ClassSchema),
  Department: mongoose.model('Department', DepartmentSchema),
  Classroom: mongoose.model('Classroom', ClassroomSchema),
  HomeroomAssignment: mongoose.model('HomeroomAssignment', HomeroomAssignmentSchema),
  GradeScale: mongoose.model('GradeScale', GradeScaleSchema),
  Payment: mongoose.model('Payment', PaymentSchema),
  PaymentPlan: mongoose.model('PaymentPlan', PaymentPlanSchema),
  Subscription: mongoose.model('Subscription', SubscriptionSchema),
  Admin: mongoose.model('Admin', AdminSchema),
  SuperAdmin: mongoose.model('SuperAdmin', SuperAdminSchema),
  Student: mongoose.model('Student', StudentSchema),
  Subject: mongoose.model('Subject', SubjectSchema),
  TeacherAssignment: mongoose.model('TeacherAssignment', TeacherAssignmentSchema),
  Mark: mongoose.model('Mark', MarkSchema),
  PassRule: mongoose.model('PassRule', PassRuleSchema),
  Exam: mongoose.model('Exam', ExamSchema),
  ExamQuestion: mongoose.model('ExamQuestion', ExamQuestionSchema),
  QuestionBank: mongoose.model('QuestionBank', QuestionBankSchema),
  ExamSession: mongoose.model('ExamSession', ExamSessionSchema),
  ExamAnswer: mongoose.model('ExamAnswer', ExamAnswerSchema),
  Room: mongoose.model('Room', RoomSchema),
  RoomParticipant: mongoose.model('RoomParticipant', RoomParticipantSchema),
  Message: mongoose.model('Message', MessageSchema),
  Notification: mongoose.model('Notification', NotificationSchema),
  NotificationPreference: mongoose.model('NotificationPreference', NotificationPreferenceSchema),
  StaffCategory: mongoose.model('StaffCategory', StaffCategorySchema),
  StudentWarning: mongoose.model('StudentWarning', StudentWarningSchema),
  StaffWarning: mongoose.model('StaffWarning', StaffWarningSchema),
  BehaviorEvent: mongoose.model('BehaviorEvent', BehaviorEventSchema),
  Report: mongoose.model('Report', ReportSchema),
  ModerationCase: mongoose.model('ModerationCase', ModerationCaseSchema),
  ModerationEvent: mongoose.model('ModerationEvent', ModerationEventSchema),
  ChatRestriction: mongoose.model('ChatRestriction', ChatRestrictionSchema),
  ChatModerationSetting: mongoose.model('ChatModerationSetting', ChatModerationSettingSchema),
  AuditLog: mongoose.model('AuditLog', AuditLogSchema),
  LearningResource: mongoose.model('LearningResource', LearningResourceSchema),
  ResourceReaction: mongoose.model('ResourceReaction', ResourceReactionSchema),
  ResourceComment: mongoose.model('ResourceComment', ResourceCommentSchema),
  StudyPlan: mongoose.model('StudyPlan', StudyPlanSchema),
  StudentGoal: mongoose.model('StudentGoal', StudentGoalSchema),
  PlannerTask: mongoose.model('PlannerTask', PlannerTaskSchema),
  RecommendationState: mongoose.model('RecommendationState', RecommendationStateSchema),
  PlannerReflection: mongoose.model('PlannerReflection', PlannerReflectionSchema),
  PracticeQuiz: mongoose.model('PracticeQuiz', PracticeQuizSchema),
  PracticeQuizAssignment: mongoose.model('PracticeQuizAssignment', PracticeQuizAssignmentSchema),
  PracticeQuizAttempt: mongoose.model('PracticeQuizAttempt', PracticeQuizAttemptSchema),
  ExamSchedule: mongoose.model('ExamSchedule', ExamScheduleSchema),
  StudyItem: mongoose.model('StudyItem', StudyItemSchema),
  Rating: mongoose.model('Rating', RatingSchema),
  RatingCriteria: mongoose.model('RatingCriteria', RatingCriteriaSchema),
  RatingRestriction: mongoose.model('RatingRestriction', RatingRestrictionSchema),
  DiscussionPost: mongoose.model('DiscussionPost', DiscussionPostSchema),
  DiscussionComment: mongoose.model('DiscussionComment', DiscussionCommentSchema),
  StudentVerification: mongoose.model('StudentVerification', StudentVerificationSchema),
  SchoolRequest: mongoose.model('SchoolRequest', SchoolRequestSchema),
  Attendance: mongoose.model('Attendance', AttendanceSchema),
  AttendanceNotice: mongoose.model('AttendanceNotice', AttendanceNoticeSchema),
  MealRecord: mongoose.model('MealRecord', MealRecordSchema),
  MealMenu: mongoose.model('MealMenu', MealMenuSchema),
  MealSetting: mongoose.model('MealSetting', MealSettingSchema),
  TimetableEntry: mongoose.model('TimetableEntry', TimetableEntrySchema),
  TimetableConfig: mongoose.model('TimetableConfig', TimetableConfigSchema),
  TimetablePlan: mongoose.model('TimetablePlan', TimetablePlanSchema),
  Assignment: mongoose.model('Assignment', AssignmentSchema),
  AssignmentSubmission: mongoose.model('AssignmentSubmission', AssignmentSubmissionSchema),
  AssignmentDraft: mongoose.model('AssignmentDraft', AssignmentDraftSchema),
  SchoolEvent: mongoose.model('SchoolEvent', SchoolEventSchema),
  EventRegistration: mongoose.model('EventRegistration', EventRegistrationSchema),
  Parent: mongoose.model('Parent', ParentSchema),
  Registration: mongoose.model('Registration', RegistrationSchema),
  AbsenceRequest: mongoose.model('AbsenceRequest', AbsenceRequestSchema),
  Poll: mongoose.model('Poll', PollSchema),
  PollVote: mongoose.model('PollVote', PollVoteSchema),
  SchoolPaymentSettings: mongoose.model('SchoolPaymentSettings', SchoolPaymentSettingsSchema),
  SchoolAISetting: mongoose.model('SchoolAISetting', SchoolAISettingSchema),
  PlatformSettings: mongoose.model('PlatformSettings', PlatformSettingsSchema),
  PlatformIncident: mongoose.model('PlatformIncident', PlatformIncidentSchema),
  PlatformAnnouncement: mongoose.model('PlatformAnnouncement', PlatformAnnouncementSchema),
  PlatformAlertState: mongoose.model('PlatformAlertState', PlatformAlertStateSchema),
  FamilyMessage: mongoose.model('FamilyMessage', FamilyMessageSchema),
  FamilyThread: mongoose.model('FamilyThread', FamilyThreadSchema),
  FamilyReport: mongoose.model('FamilyReport', FamilyReportSchema),
  FamilyAttentionReport: mongoose.model('FamilyAttentionReport', FamilyAttentionReportSchema),
  ReportCard: mongoose.model('ReportCard', ReportCardSchema),
  StudentCard: mongoose.model('StudentCard', StudentCardSchema),
  TransferRequest: mongoose.model('TransferRequest', TransferRequestSchema),
  ReportCardPrintRequest: mongoose.model('ReportCardPrintRequest', ReportCardPrintRequestSchema),
  ApplicationDocument: mongoose.model('ApplicationDocument', ApplicationDocumentSchema),
  AccountRecovery: mongoose.model('AccountRecovery', AccountRecoverySchema),
  RecoveryChallenge: mongoose.model('RecoveryChallenge', RecoveryChallengeSchema)
};
