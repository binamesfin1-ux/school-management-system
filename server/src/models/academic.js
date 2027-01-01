const mongoose = require('mongoose');

// Class is the single entity that represents "grade + section" for a school,
// which is how the application has always stored a student's class (Student.grade
// as a Number plus Student.section as a String).
//
// Rationale: a separate Grade and Section entity would be more flexible, but the
// existing data is a scalar pair, existing reports group by the pair, and a class is
// what staff actually talk about ("Grade 10A"). A single entity keeps the backfill
// lossless and keeps every existing grouping intact.
//
// Naming note: "Room" was deliberately not used for a physical classroom because
// that name is already taken by the chat Room model in this file.

// Grade + section ordering. order is explicit rather than derived so a school can
// present grades in its own sequence (some order grades 7-12, others 1-12).
const ClassSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  gradeLevel: { type: Number, required: true },
  section: { type: String, required: true, trim: true },
  // Human-facing label, e.g. "11A". Generated when omitted.
  name: { type: String, trim: true },
  stream: { type: String, default: null },
  order: { type: Number, default: 0 },
  // The home-room teacher's account. Deliberately a separate field from
  // Admin.homeroomGrade/homeroomSection so an assignment can carry its own
  // validity window and history later (see HomeroomAssignment).
  homeroomTeacherId: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  // Optional per-year scoping. null means the class applies to every year, which
  // matches how the current data works (classes are year-agnostic).
  academicYearId: { type: mongoose.Schema.Types.ObjectId, ref: 'AcademicYear', default: null },
  isActive: { type: Boolean, default: true },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});

// The natural key. Scoped to the school so two schools can both have "10A".
ClassSchema.index({ schoolId: 1, gradeLevel: 1, section: 1 }, { unique: true });
ClassSchema.index({ schoolId: 1, gradeLevel: 1, isActive: 1 });
// A class should not have two home-room teachers.
ClassSchema.index(
  { schoolId: 1, homeroomTeacherId: 1 },
  { unique: true, partialFilterExpression: { homeroomTeacherId: { $type: 'objectId' } } }
);

// Derived rather than persisted. Synchronous on purpose: Mongoose 9 no longer
// passes a `next` callback to hooks, so a hook that declares one and calls it
// fails with "next is not a function". Keep this hook synchronous.
ClassSchema.pre('validate', function normaliseName() {
  if (this.section) this.section = String(this.section).trim();
  if (!this.name) this.name = `${this.gradeLevel}${this.section || ''}`;
});

// Department groups subjects and staff. Optional at this stage: Subject has no
// departmentId yet, so this lands as the catalogue that later stages can attach to
// rather than as a required relationship.
const DepartmentSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  name: { type: String, required: true, trim: true },
  code: { type: String, trim: true },
  description: { type: String, default: '' },
  // Head of department, where the school wants to record one.
  headId: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  order: { type: Number, default: 0 },
  isActive: { type: Boolean, default: true },
  createdAt: { type: Date, default: Date.now }
});
DepartmentSchema.index({ schoolId: 1, name: 1 }, { unique: true });

// A physical room, used later for timetable conflict detection. TimetableEntry
// currently stores a free-text `room` string; a Classroom exists so a room can have
// a stable identity, a capacity and a kind without parsing that string.
const ClassroomSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  name: { type: String, required: true, trim: true },
  code: { type: String, trim: true },
  capacity: { type: Number, default: 0 },
  kind: {
    type: String,
    enum: ['classroom', 'laboratory', 'library', 'hall', 'gym', 'field', 'other'],
    default: 'classroom'
  },
  building: { type: String, default: '' },
  isActive: { type: Boolean, default: true },
  createdAt: { type: Date, default: Date.now }
});
ClassroomSchema.index({ schoolId: 1, name: 1 }, { unique: true });

// Home-room teacher assignment as a first-class record.
//
// Today the assignment lives only as Admin.homeroomGrade / homeroomSection
// scalars, which means there is no start date, no end date and no history: a
// teacher being replaced silently overwrites the previous pairing. Keeping the
// scalars for compatibility and recording every change here is what makes
// "assignment history" achievable without breaking existing code that reads them.
const HomeroomAssignmentSchema = new mongoose.Schema({
  schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', required: true },
  adminId: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', required: true },
  classId: { type: mongoose.Schema.Types.ObjectId, ref: 'Class', required: true },
  academicYearId: { type: mongoose.Schema.Types.ObjectId, ref: 'AcademicYear', default: null },
  startsOn: { type: Date, default: Date.now },
  endsOn: { type: Date, default: null },
  // Left null while the assignment is current.
  endedAt: { type: Date, default: null },
  endedBy: { type: String, default: '' },
  assignedBy: { type: String, default: '' },
  notes: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now }
});
HomeroomAssignmentSchema.index({ schoolId: 1, adminId: 1, endsOn: 1 });
HomeroomAssignmentSchema.index({ schoolId: 1, classId: 1, endsOn: 1 });
// At most one open assignment per class.
HomeroomAssignmentSchema.index(
  { schoolId: 1, classId: 1 },
  { unique: true, partialFilterExpression: { endsOn: null } }
);

module.exports = {
  ClassSchema,
  DepartmentSchema,
  ClassroomSchema,
  HomeroomAssignmentSchema
};