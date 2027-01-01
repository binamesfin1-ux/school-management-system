const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const {
  Rating, RatingCriteria, RatingRestriction, Subject, Admin, Exam, LearningResource,
  TeacherAssignment, Student, School
} = require('../models');
const { requireStudent, requireAdmin, requireDirector } = require('../middleware/auth');
const { logAudit } = require('../services/audit');

// Roles that teach by definition. Administrators and academic coordinators are
// only rating targets when the school has actually assigned them a class or
// subject; a director who does not teach should not appear in the teacher list.
const TEACHING_ROLES = ['teacher', 'homeroom_teacher', 'subject_teacher', 'staff'];
const ASSIGNABLE_TEACHING_ROLES = ['admin', 'director', 'academics'];
const TARGET_TYPES = ['teacher', 'subject', 'exam', 'service', 'learningResource'];
const STUDENT_TARGET_TYPES = ['teacher', 'subject', 'exam', 'service'];
const SERVICES = [
  { id: 'library', name: 'Library' },
  { id: 'cafeteria', name: 'Cafeteria' },
  { id: 'transport', name: 'Transport Service' },
  { id: 'internet', name: 'Computer & Internet Lab' },
  { id: 'guidance', name: 'Guidance & Counseling' },
  { id: 'clinic', name: 'School Clinic' }
];

const TYPE_LABEL = {
  teacher: 'teacher',
  subject: 'subject',
  exam: 'exam',
  service: 'school service',
  learningResource: 'learning resource'
};

// ---------- helpers ----------

function toCrit(s) { return (s.criteria || []).map(c => ({ name: c.name, score: c.score })); }

function normal(value) {
  return String(value || '').trim().toUpperCase();
}

function isObjectId(value) {
  return mongoose.isValidObjectId(String(value || ''));
}

function roleLabel(role) {
  return String(role || '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function isTeachingStaff(admin, hasAssignment = false) {
  if (!admin || admin.isActive === false) return false;
  if (TEACHING_ROLES.includes(admin.role)) return true;
  return Boolean(hasAssignment && ASSIGNABLE_TEACHING_ROLES.includes(admin.role));
}

async function getCriteria(schoolId) {
  return await RatingCriteria.find({ schoolId }).sort({ order: 1, createdAt: 1 });
}

// Rating configuration is edited only from School Settings. Keep the same
// last-saved stamp and activity entry that the other settings sections write.
async function recordRatingSettings(schoolId, req, section, details = {}) {
  const at = new Date();
  try {
    await School.updateOne({ _id: schoolId }, { $set: { settingsUpdatedAt: at } });
  } catch (err) {
    console.error('[ratings.js] settings timestamp failed:', err.message);
  }
  try {
    await logAudit({
      schoolId,
      actorType: req.session.role || 'admin',
      actorId: String(req.session.admin_id || ''),
      action: 'settings_update',
      targetType: 'settings',
      targetId: section,
      details: { section, ...details }
    });
  } catch (err) {
    console.error('[ratings.js] settings audit failed:', err.message);
  }
  return at;
}

function ratingDateRange(query) {
  const from = query && query.from ? new Date(query.from) : null;
  const to = query && query.to ? new Date(query.to) : null;
  if (from && Number.isNaN(from.getTime())) return { error: 'Invalid from date.' };
  if (to && Number.isNaN(to.getTime())) return { error: 'Invalid to date.' };
  const range = {};
  if (from) range.$gte = from;
  if (to) {
    // A date input sends YYYY-MM-DD. Include the whole chosen day rather than
    // midnight, which would silently drop everything after 00:00.
    if (typeof query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(query.to)) {
      to.setHours(23, 59, 59, 999);
    }
    range.$lte = to;
  }
  return { range: Object.keys(range).length ? { createdAt: range } : null };
}

function criterionNameKey(name) {
  return String(name || '').trim().toLowerCase();
}

function validCriterionName(name) {
  const value = String(name || '').trim();
  return value.length > 0 && value.length <= 80 ? value : '';
}

// Aggregate per-criterion averages + overall for a target. Reviews are never
// included here: only the aggregate leaves the server for student requests.
async function aggregate(schoolId, targetType, targetId, range = null) {
  const filter = { schoolId, targetType, targetId, ...(range || {}) };
  const ratings = await Rating.find(filter).lean();
  const count = ratings.length;
  const sums = {};
  const counts = {};
  ratings.forEach(r => (r.criteria || []).forEach(c => {
    sums[c.name] = (sums[c.name] || 0) + c.score;
    counts[c.name] = (counts[c.name] || 0) + 1;
  }));
  const criteria = Object.keys(sums).map(n => ({
    name: n,
    avg: +(sums[n] / counts[n]).toFixed(2),
    count: counts[n]
  }));
  const totalScores = Object.keys(sums).reduce((a, n) => a + sums[n], 0);
  const totalCounts = Object.keys(counts).reduce((a, n) => a + counts[n], 0);
  const overall = count && totalCounts ? +(totalScores / totalCounts).toFixed(2) : 0;
  return { avg: overall, count, criteria, overall, ratingCount: count };
}

// Reviews for the staff-facing summaries. The voter id is deliberately not
// returned: the database keeps it to enforce one rating per member, but exposing
// it would turn anonymous feedback into an identified review.
async function reviews(schoolId, targetType, targetId, range = null) {
  const rs = await Rating.find({ schoolId, targetType, targetId, ...(range || {}) })
    .sort({ createdAt: -1 })
    .limit(100)
    .lean();
  return rs.map(r => ({
    criteria: toCrit(r),
    review: r.review,
    createdAt: r.createdAt
  }));
}

// Can the current session see the aggregate of the target?
// - administrators can see every aggregate
// - students never see teacher averages
// - students may see the aggregate for the non-teacher categories the page has
//   always exposed
async function canSeeAggregate(req, targetType) {
  if (req.session.admin_id) return true;
  return targetType !== 'teacher';
}

async function teacherList(schoolId) {
  const [assignments, admins, subjects] = await Promise.all([
    TeacherAssignment.find({ schoolId }).select('adminId subjectId assignmentType').lean(),
    Admin.find({ schoolId }).select('fullName username role isActive homeroomGrade homeroomSection').lean(),
    Subject.find({ schoolId }).select('name gradeLevel stream').lean()
  ]);
  const adminsById = new Map(admins.map(a => [String(a._id), a]));
  const subjectsById = new Map(subjects.map(s => [String(s._id), s]));
  const subjectsByAdmin = new Map();
  const assignedAdminIds = new Set();
  for (const assignment of assignments) {
    const key = String(assignment.adminId);
    assignedAdminIds.add(key);
    if (assignment.assignmentType !== 'subject') continue;
    const subject = assignment.subjectId ? subjectsById.get(String(assignment.subjectId)) : null;
    if (!subject) continue;
    const list = subjectsByAdmin.get(key) || [];
    if (!list.includes(subject.name)) list.push(subject.name);
    subjectsByAdmin.set(key, list);
  }

  const seen = new Set();
  const out = [];
  const push = (admin) => {
    const id = String(admin._id);
    if (seen.has(id)) return;
    if (!isTeachingStaff(admin, assignedAdminIds.has(id))) return;
    seen.add(id);
    out.push({
      targetId: id,
      name: admin.fullName || admin.username,
      role: admin.role,
      roleLabel: roleLabel(admin.role),
      subjects: (subjectsByAdmin.get(id) || []).sort((a, b) => a.localeCompare(b)),
      homeroomGrade: admin.homeroomGrade ?? null,
      homeroomSection: admin.homeroomSection || ''
    });
  };

  // Assigned staff first, then the remaining teaching roles (unassigned
  // homeroom/subject teachers are still eligible to be rated).
  for (const assignment of assignments) {
    const admin = adminsById.get(String(assignment.adminId));
    if (admin) push(admin);
  }
  for (const admin of admins) push(admin);
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function subjectInScope(subject, student) {
  if (!subject || !student) return false;
  if (String(subject.gradeLevel) !== String(student.grade)) return false;
  const studentStream = normal(student.stream);
  const subjectStream = normal(subject.stream);
  // A student with a recorded stream can rate general subjects and subjects in
  // their own stream, never another stream's subject. Students with no stream
  // recorded keep the original grade-wide behaviour.
  if (studentStream) return !subjectStream || subjectStream === studentStream;
  return true;
}

function examInScope(exam, student) {
  if (!exam || !student) return false;
  return String(exam.gradeLevel) === String(student.grade);
}

async function studentFor(req) {
  if (req.student) return req.student;
  return await Student.findOne({ schoolId: req.session.school_id, studentId: req.session.student_id });
}

async function assertTarget(req, targetType, targetId) {
  const { school_id } = req.session;
  const student = await studentFor(req);
  switch (targetType) {
    case 'teacher': {
      if (!isObjectId(targetId)) return { error: 'Teacher not found.' };
      const a = await Admin.findOne({ _id: targetId, schoolId: school_id }).select('role isActive').lean();
      const assignment = a
        ? await TeacherAssignment.exists({ schoolId: school_id, adminId: targetId })
        : null;
      if (!isTeachingStaff(a, Boolean(assignment))) {
        return { error: 'Teacher not found.' };
      }
      return {};
    }
    case 'subject': {
      if (!isObjectId(targetId)) return { error: 'Subject not found.' };
      const s = await Subject.findOne({ _id: targetId, schoolId: school_id }).lean();
      if (!s) return { error: 'Subject not found.' };
      if (!subjectInScope(s, student)) {
        return { error: 'You may only rate subjects available to your class.' };
      }
      return {};
    }
    case 'exam': {
      if (!isObjectId(targetId)) return { error: 'Exam not found.' };
      const e = await Exam.findOne({ _id: targetId, schoolId: school_id }).lean();
      if (!e) return { error: 'Exam not found.' };
      if (!examInScope(e, student)) {
        return { error: 'You may only rate exams for your own grade.' };
      }
      return {};
    }
    case 'learningResource': {
      if (!isObjectId(targetId)) return { error: 'Resource not found.' };
      const r = await LearningResource.findOne({ _id: targetId, schoolId: school_id }).lean();
      if (!r) return { error: 'Resource not found.' };
      return {};
    }
    case 'service': {
      if (!SERVICES.some(s => s.id === targetId)) return { error: 'Service not found.' };
      return {};
    }
    default:
      return { error: 'Invalid target type.' };
  }
}

// Check if the student's grade is excluded from rating the given target type.
async function targetBlocked(req, targetType) {
  const { school_id } = req.session;
  if (req.session.admin_id) return false;
  const restriction = await RatingRestriction.findOne({ schoolId: school_id, targetType }).lean();
  if (!restriction || !restriction.excludedGrades || !restriction.excludedGrades.length) return false;
  const student = await studentFor(req);
  if (!student) return false;
  return restriction.excludedGrades.map(String).includes(String(student.grade));
}

function blockMessage(targetType) {
  return `Your class is not allowed to rate ${TYPE_LABEL[targetType] || targetType}s.`;
}

async function myRatingsByTarget(schoolId, targetType, voterId, ids) {
  if (!ids.length) return new Map();
  const rows = await Rating.find({
    schoolId, targetType, voterId, targetId: { $in: ids }
  }).lean();
  return new Map(rows.map(r => [String(r.targetId), r]));
}

function ownFields(rating) {
  return {
    myCriteria: rating ? toCrit(rating) : [],
    review: rating ? rating.review : '',
    submittedAt: rating ? rating.createdAt : null,
    rated: Boolean(rating)
  };
}

// ---------- criteria (admin CRUD + authenticated read) ----------

router.get('/criteria', (req, res, next) => {
  // works for both student and admin tokens
  const token = (req.cookies && req.cookies.token) || (req.headers.authorization || '').replace('Bearer ', '');
  const { verifyToken } = require('../middleware/auth');
  const payload = token ? verifyToken(token) : null;
  if (!payload) return res.status(401).json({ error: 'Unauthorized' });
  req.session = payload;
  next();
}, async (req, res) => {
  const { school_id } = req.session;
  const { targetType } = req.query;
  try {
    let list = await getCriteria(school_id);
    if (targetType) list = list.filter(c => c.targetType === targetType);
    res.json({ criteria: list });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/criteria-usage', requireDirector, async (req, res) => {
  const { school_id } = req.session;
  try {
    const criteria = await RatingCriteria.find({ schoolId: school_id }).lean();
    const counts = await Rating.aggregate([
      { $match: { schoolId: new mongoose.Types.ObjectId(school_id) } },
      { $unwind: '$criteria' },
      {
        $group: {
          _id: { targetType: '$targetType', name: '$criteria.name' },
          count: { $sum: 1 }
        }
      }
    ]);
    const byKey = new Map(counts.map((row) => [
      `${row._id.targetType}:${criterionNameKey(row._id.name)}`,
      row.count
    ]));
    const usage = {};
    for (const criterion of criteria) {
      usage[String(criterion._id)] = byKey.get(
        `${criterion.targetType}:${criterionNameKey(criterion.name)}`
      ) || 0;
    }
    res.json({ usage });
  } catch (err) {
    console.error('[ratings.js] criteria usage', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/criteria', requireDirector, async (req, res) => {
  const { targetType, name, active, order } = req.body || {};
  const { school_id } = req.session;
  try {
    if (!TARGET_TYPES.includes(targetType)) {
      return res.status(400).json({ error: 'Choose a valid rating category.', field: 'targetType' });
    }
    const cleanName = validCriterionName(name);
    if (!cleanName) {
      return res.status(400).json({ error: 'Criterion name is required (maximum 80 characters).', field: 'name' });
    }

    const existing = await RatingCriteria.find({ schoolId: school_id, targetType })
      .select('name order')
      .lean();
    if (existing.some((c) => criterionNameKey(c.name) === criterionNameKey(cleanName))) {
      return res.status(409).json({ error: `“${cleanName}” already exists in this category.`, field: 'name' });
    }

    let nextOrder;
    if (order === undefined || order === null || order === '') {
      const max = existing.reduce((value, c) => Math.max(value, Number(c.order) || 0), 0);
      nextOrder = max + 10;
    } else {
      nextOrder = Number(order);
      if (!Number.isInteger(nextOrder) || nextOrder < 0 || nextOrder > 100000) {
        return res.status(400).json({ error: 'Display order must be a whole number between 0 and 100000.', field: 'order' });
      }
    }

    const criterion = await RatingCriteria.create({
      schoolId: school_id,
      targetType,
      name: cleanName,
      active: active !== false,
      order: nextOrder
    });
    await recordRatingSettings(school_id, req, 'Ratings & feedback', {
      part: 'criterion-create',
      targetType,
      name: cleanName
    });
    res.json({ criterion });
  } catch (err) {
    console.error('[ratings.js] criterion create', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.put('/criteria/:id', requireDirector, async (req, res) => {
  const { id } = req.params;
  const { name, active, order } = req.body || {};
  const { school_id } = req.session;
  try {
    if (!isObjectId(id)) return res.status(404).json({ error: 'Criterion not found.' });
    const criterion = await RatingCriteria.findOne({ _id: id, schoolId: school_id });
    if (!criterion) return res.status(404).json({ error: 'Criterion not found.' });

    // Optimistic concurrency: the Settings list sends the updatedAt it last
    // saw. A second admin editing from a stale list is refused instead of
    // silently overwriting the first admin's change.
    if (Object.prototype.hasOwnProperty.call(req.body || {}, 'expectedUpdatedAt')) {
      const expected = req.body.expectedUpdatedAt || null;
      const current = criterion.updatedAt ? criterion.updatedAt.toISOString() : null;
      if (String(expected || '') !== String(current || '')) {
        return res.status(409).json({
          error: 'This criterion was changed by someone else. Reload the list and try again.',
          code: 'criterion_changed'
        });
      }
    }

    let changed = false;
    if (typeof name === 'string') {
      const cleanName = validCriterionName(name);
      if (!cleanName) {
        return res.status(400).json({ error: 'Criterion name is required (maximum 80 characters).', field: 'name' });
      }
      const duplicates = await RatingCriteria.find({
        schoolId: school_id,
        targetType: criterion.targetType,
        _id: { $ne: criterion._id }
      }).select('name').lean();
      if (duplicates.some((c) => criterionNameKey(c.name) === criterionNameKey(cleanName))) {
        return res.status(409).json({ error: `“${cleanName}” already exists in this category.`, field: 'name' });
      }
      if (criterion.name !== cleanName) {
        criterion.name = cleanName;
        changed = true;
      }
    }
    if (typeof active === 'boolean' && criterion.active !== active) {
      criterion.active = active;
      changed = true;
    }
    if (order !== undefined) {
      const nextOrder = Number(order);
      if (!Number.isInteger(nextOrder) || nextOrder < 0 || nextOrder > 100000) {
        return res.status(400).json({ error: 'Display order must be a whole number between 0 and 100000.', field: 'order' });
      }
      if (criterion.order !== nextOrder) {
        criterion.order = nextOrder;
        changed = true;
      }
    }
    if (!changed) {
      return res.json({ criterion, unchanged: true });
    }

    await criterion.save();
    await recordRatingSettings(school_id, req, 'Ratings & feedback', {
      part: 'criterion-update',
      targetType: criterion.targetType,
      name: criterion.name
    });
    res.json({ criterion });
  } catch (err) {
    console.error('[ratings.js] criterion update', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/criteria/:id', requireDirector, async (req, res) => {
  const { id } = req.params;
  const { school_id } = req.session;
  try {
    if (!isObjectId(id)) return res.status(404).json({ error: 'Criterion not found.' });
    const criterion = await RatingCriteria.findOne({ _id: id, schoolId: school_id });
    if (!criterion) return res.status(404).json({ error: 'Criterion not found.' });

    // Ratings store the criterion NAME inside each submission. Deleting the
    // catalogue row does not erase those values, but it would stop the summary
    // from displaying a criterion whose history still exists. Deactivation is
    // the safe action once a criterion has been used.
    const usage = await Rating.countDocuments({
      schoolId: school_id,
      targetType: criterion.targetType,
      'criteria.name': criterion.name
    });
    if (usage > 0) {
      return res.status(409).json({
        error: `This criterion is used by ${usage} submitted rating${usage === 1 ? '' : 's'}. Deactivate it instead to preserve the historical results.`,
        code: 'criterion_in_use',
        usage
      });
    }

    await criterion.deleteOne();
    await recordRatingSettings(school_id, req, 'Ratings & feedback', {
      part: 'criterion-delete',
      targetType: criterion.targetType,
      name: criterion.name
    });
    res.json({ ok: true });
  } catch (err) {
    console.error('[ratings.js] criterion delete', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/criteria/reorder', requireDirector, async (req, res) => {
  const { targetType, orderedIds, expectedOrders } = req.body || {};
  const { school_id } = req.session;
  try {
    if (!TARGET_TYPES.includes(targetType)) {
      return res.status(400).json({ error: 'Choose a valid rating category.', field: 'targetType' });
    }
    if (!Array.isArray(orderedIds)) {
      return res.status(400).json({ error: 'orderedIds must be an array.', field: 'orderedIds' });
    }
    if (orderedIds.length > 500) {
      return res.status(400).json({ error: 'Too many criteria in one reorder.', field: 'orderedIds' });
    }
    const ids = orderedIds.map((value) => String(value || ''));
    if (new Set(ids).size !== ids.length) {
      return res.status(400).json({ error: 'A criterion was listed twice.', field: 'orderedIds' });
    }

    const current = await RatingCriteria.find({ schoolId: school_id, targetType })
      .sort({ order: 1, createdAt: 1 })
      .lean();
    const currentById = new Map(current.map((criterion) => [String(criterion._id), criterion]));
    if (current.length !== ids.length || ids.some((id) => !currentById.has(id))) {
      return res.status(409).json({
        error: 'The criteria list changed while you were reordering. Reload and try again.',
        code: 'criteria_changed'
      });
    }

    if (expectedOrders && typeof expectedOrders === 'object') {
      for (const criterion of current) {
        const key = String(criterion._id);
        if (Object.prototype.hasOwnProperty.call(expectedOrders, key)) {
          if (Number(expectedOrders[key]) !== Number(criterion.order)) {
            return res.status(409).json({
              error: 'The criteria order changed while you were reordering. Reload and try again.',
              code: 'criteria_changed'
            });
          }
        }
      }
    }

    const ops = [];
    ids.forEach((id, index) => {
      const criterion = currentById.get(id);
      const nextOrder = (index + 1) * 10;
      if (Number(criterion.order) !== nextOrder) {
        ops.push({
          updateOne: {
            filter: { _id: criterion._id, schoolId: school_id },
            update: { $set: { order: nextOrder } }
          }
        });
      }
    });
    if (ops.length) await RatingCriteria.bulkWrite(ops);

    const saved = await RatingCriteria.find({ schoolId: school_id, targetType })
      .sort({ order: 1, createdAt: 1 });
    await recordRatingSettings(school_id, req, 'Ratings & feedback', {
      part: 'criteria-reorder',
      targetType
    });
    res.json({ criteria: saved });
  } catch (err) {
    console.error('[ratings.js] criteria reorder', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- class restrictions (admin) ----------

router.get('/restrictions', requireDirector, async (req, res) => {
  const { school_id } = req.session;
  try {
    const all = await RatingRestriction.find({ schoolId: school_id }).lean();
    const out = {};
    all.forEach(r => { out[r.targetType] = r.excludedGrades || []; });
    res.json({ restrictions: out });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/restrictions', requireDirector, async (req, res) => {
  const { targetType, excludedGrades } = req.body || {};
  const { school_id } = req.session;
  try {
    if (!TARGET_TYPES.includes(targetType)) {
      return res.status(400).json({ error: 'Choose a valid rating category.', field: 'targetType' });
    }
    if (!Array.isArray(excludedGrades)) {
      return res.status(400).json({ error: 'excludedGrades must be an array of grades.', field: 'excludedGrades' });
    }
    const grades = [...new Set(excludedGrades.map(Number))].sort((a, b) => a - b);
    if (grades.some((grade) => !Number.isInteger(grade) || grade < 1 || grade > 12)) {
      return res.status(400).json({ error: 'Restricted classes must be grades 1 to 12.', field: 'excludedGrades' });
    }
    await RatingRestriction.updateOne(
      { schoolId: school_id, targetType },
      { $set: { excludedGrades: grades } },
      { upsert: true }
    );
    await recordRatingSettings(school_id, req, 'Ratings & feedback', {
      part: 'class-restrictions',
      targetType,
      excludedGrades: grades
    });
    res.json({ ok: true, targetType, excludedGrades: grades });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- voting ----------

// POST /api/ratings — anonymous per-criterion vote + optional review. Upsert per
// voter+target, so submitting again edits the member's own rating rather than
// creating a second one.
router.post('/', requireStudent, async (req, res) => {
  const { targetType, targetId, criteria, review } = req.body;
  const { school_id, student_id } = req.session;
  try {
    if (!TARGET_TYPES.includes(targetType)) {
      return res.status(400).json({ error: 'Invalid target type.' });
    }
    if (!targetId) return res.status(400).json({ error: 'Target required.' });
    const t = await assertTarget(req, targetType, targetId);
    if (t.error) return res.status(400).json({ error: t.error });

    if (await targetBlocked(req, targetType)) {
      return res.status(403).json({ error: blockMessage(targetType) });
    }

    // Validate criteria against the active names for this target type. A submitted
    // name is never trusted on its own; duplicates are collapsed to one score.
    const active = (await getCriteria(school_id))
      .filter(c => c.targetType === targetType && c.active)
      .map(c => c.name);
    const clean = Array.isArray(criteria) ? criteria : [];
    const scores = new Map();
    for (const c of clean) {
      if (!c || typeof c !== 'object') continue;
      const name = String(c.name || '').trim();
      const score = Number(c.score);
      if (!name || !active.includes(name)) continue;
      if (Number.isInteger(score) && score >= 1 && score <= 5 && !scores.has(name)) {
        scores.set(name, score);
      }
    }
    const cleaned = [...scores.entries()].map(([name, score]) => ({ name, score }));
    if (!cleaned.length) return res.status(400).json({ error: 'At least one criterion must be rated.' });

    if (review !== undefined && review !== null && typeof review !== 'string') {
      return res.status(400).json({ error: 'Review must be text.' });
    }
    const reviewText = typeof review === 'string' ? review.trim() : '';
    if (reviewText.length > 1000) return res.status(400).json({ error: 'Review too long.' });

    const filter = { schoolId: school_id, targetType, targetId, voterId: student_id };
    const update = {
      $set: {
        voterType: 'student',
        criteria: cleaned,
        review: reviewText
      }
    };
    // The unique index is the real duplicate guard. If two clicks race past the
    // upsert, the loser retries as an update instead of surfacing a 500.
    try {
      await Rating.updateOne(filter, update, { upsert: true });
    } catch (err) {
      if (err && err.code === 11000) {
        await Rating.updateOne(filter, update);
      } else {
        throw err;
      }
    }

    const myRating = await Rating.findOne(filter).lean();
    const summary = await aggregate(school_id, targetType, targetId);
    const visible = (await canSeeAggregate(req, targetType)) ? summary : { restricted: true };
    try {
      const { notifyAdmins } = require('../ws');
      notifyAdmins(school_id, { type: 'rating_update', targetType, targetId, schoolId: school_id, summary });
    } catch { /* non-fatal */ }

    res.json({
      ok: true,
      ...ownFields(myRating),
      summary: visible
    });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// GET /api/ratings/summary?targetType=&targetId= — role-aware aggregate.
router.get('/summary', requireStudent, async (req, res) => {
  const { targetType, targetId } = req.query;
  const { school_id } = req.session;
  try {
    if (!TARGET_TYPES.includes(targetType) || !targetId) {
      return res.status(400).json({ error: 'Valid target type and target are required.' });
    }
    const t = await assertTarget(req, targetType, targetId);
    if (t.error) return res.status(400).json({ error: t.error });
    const myRating = await Rating.findOne({
      schoolId: school_id, targetType, targetId, voterId: req.session.student_id
    }).lean();
    const visible = (await canSeeAggregate(req, targetType))
      ? await aggregate(school_id, targetType, targetId)
      : { restricted: true };
    res.json({ ...visible, ...ownFields(myRating) });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- targets for students ----------

// Teachers to rate. No aggregate is returned: teacher averages stay private to
// students. A class restriction is surfaced as a blocked flag.
router.get('/teacher-targets', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const blocked = await targetBlocked(req, 'teacher');
    const criteria = (await getCriteria(school_id))
      .filter(c => c.targetType === 'teacher' && c.active)
      .map(c => c.name);
    const teachers = await teacherList(school_id);
    const mine = await myRatingsByTarget(
      school_id, 'teacher', student_id, teachers.map(t => t.targetId)
    );
    const out = teachers.map(t => ({
      ...t,
      targetType: 'teacher',
      criteria,
      blocked,
      ...ownFields(mine.get(t.targetId))
    }));
    res.json({ teachers: out });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/subject-targets', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const blocked = await targetBlocked(req, 'subject');
    const student = await studentFor(req);
    const grade = student ? student.grade : null;
    const criteria = (await getCriteria(school_id))
      .filter(c => c.targetType === 'subject' && c.active)
      .map(c => c.name);
    const all = await Subject.find({ schoolId: school_id }).sort({ name: 1 }).lean();
    // No grade match means no eligible subjects. Never fall back to the whole
    // school: that would let a student rate another class's curriculum.
    const subjects = grade === null
      ? []
      : all.filter(s => subjectInScope(s, student));
    const mine = await myRatingsByTarget(
      school_id, 'subject', student_id, subjects.map(s => String(s._id))
    );
    const out = await Promise.all(subjects.map(async (sub) => {
      const targetId = String(sub._id);
      const s = await aggregate(school_id, 'subject', targetId);
      return {
        ...s,
        targetId,
        targetType: 'subject',
        name: sub.name,
        gradeLevel: sub.gradeLevel,
        stream: sub.stream || '',
        isEes: sub.isEes,
        criteria,
        criteriaStats: s.criteria,
        blocked,
        ...ownFields(mine.get(targetId))
      };
    }));
    res.json({ subjects: out });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/exam-targets', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const blocked = await targetBlocked(req, 'exam');
    const student = await studentFor(req);
    const grade = student ? student.grade : null;
    const criteria = (await getCriteria(school_id))
      .filter(c => c.targetType === 'exam' && c.active)
      .map(c => c.name);
    const all = await Exam.find({ schoolId: school_id }).sort({ createdAt: -1 }).lean();
    // Grade-scoped exactly like the subject list; no school-wide fallback.
    const exams = grade === null ? [] : all.filter(e => examInScope(e, student));
    const subjectIds = [...new Set(exams.map(e => e.subjectId).filter(Boolean).map(String))];
    const subjectRows = subjectIds.length
      ? await Subject.find({ _id: { $in: subjectIds }, schoolId: school_id }).select('name').lean()
      : [];
    const subjectMap = new Map(subjectRows.map(s => [String(s._id), s.name]));
    const mine = await myRatingsByTarget(
      school_id, 'exam', student_id, exams.map(e => String(e._id))
    );
    const out = await Promise.all(exams.map(async (ex) => {
      const targetId = String(ex._id);
      const s = await aggregate(school_id, 'exam', targetId);
      return {
        ...s,
        targetId,
        targetType: 'exam',
        name: ex.title,
        gradeLevel: ex.gradeLevel,
        examStatus: ex.status,
        semester: ex.semester,
        academicYear: ex.academicYear || '',
        createdAt: ex.createdAt,
        subject: ex.subjectId ? (subjectMap.get(String(ex.subjectId)) || '') : '',
        criteria,
        criteriaStats: s.criteria,
        blocked,
        ...ownFields(mine.get(targetId))
      };
    }));
    res.json({ exams: out });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/service-targets', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const blocked = await targetBlocked(req, 'service');
    const criteria = (await getCriteria(school_id))
      .filter(c => c.targetType === 'service' && c.active)
      .map(c => c.name);
    const mine = await myRatingsByTarget(
      school_id, 'service', student_id, SERVICES.map(s => s.id)
    );
    const out = await Promise.all(SERVICES.map(async (sv) => {
      const s = await aggregate(school_id, 'service', sv.id);
      return {
        ...s,
        targetId: sv.id,
        targetType: 'service',
        serviceId: sv.id,
        name: sv.name,
        criteria,
        criteriaStats: s.criteria,
        blocked,
        ...ownFields(mine.get(sv.id))
      };
    }));
    res.json({ services: out });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// The authenticated student's own submissions. This is the only endpoint that
// reads ratings by voter, and it always filters by the session student id; it
// never accepts a student identifier from the client.
router.get('/my-history', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const [rows, blockedTeacher, blockedSubject, blockedExam, blockedService, student] = await Promise.all([
      Rating.find({
        schoolId: school_id,
        voterId: student_id,
        targetType: { $in: STUDENT_TARGET_TYPES }
      }).sort({ createdAt: -1 }).lean(),
      targetBlocked(req, 'teacher'),
      targetBlocked(req, 'subject'),
      targetBlocked(req, 'exam'),
      targetBlocked(req, 'service'),
      studentFor(req)
    ]);
    const blockedByType = {
      teacher: blockedTeacher,
      subject: blockedSubject,
      exam: blockedExam,
      service: blockedService
    };
    const activeByType = {};
    (await getCriteria(school_id)).filter(c => c.active).forEach(c => {
      if (!activeByType[c.targetType]) activeByType[c.targetType] = [];
      activeByType[c.targetType].push(c.name);
    });

    const teacherIds = rows.filter(r => r.targetType === 'teacher' && isObjectId(r.targetId)).map(r => r.targetId);
    const subjectIds = rows.filter(r => r.targetType === 'subject' && isObjectId(r.targetId)).map(r => r.targetId);
    const examIds = rows.filter(r => r.targetType === 'exam' && isObjectId(r.targetId)).map(r => r.targetId);
    const [teacherRows, subjectRows, examRows, teacherAssignments] = await Promise.all([
      teacherIds.length ? Admin.find({ _id: { $in: teacherIds }, schoolId: school_id }).select('fullName username role isActive').lean() : [],
      subjectIds.length ? Subject.find({ _id: { $in: subjectIds }, schoolId: school_id }).lean() : [],
      examIds.length ? Exam.find({ _id: { $in: examIds }, schoolId: school_id }).select('title gradeLevel subjectId status semester academicYear').lean() : [],
      teacherIds.length ? TeacherAssignment.find({ schoolId: school_id, adminId: { $in: teacherIds } }).select('adminId').lean() : []
    ]);
    const teacherMap = new Map(teacherRows.map(t => [String(t._id), t]));
    const subjectMap = new Map(subjectRows.map(s => [String(s._id), s]));
    const examMap = new Map(examRows.map(e => [String(e._id), e]));
    const assignedTeacherIds = new Set(teacherAssignments.map(a => String(a.adminId)));
    const serviceMap = new Map(SERVICES.map(s => [s.id, s]));

    const out = rows.map((r) => {
      let name = '';
      let subtitle = '';
      let eligible = false;
      if (r.targetType === 'teacher') {
        const t = teacherMap.get(String(r.targetId));
        name = t ? (t.fullName || t.username) : 'Teacher no longer available';
        subtitle = t ? roleLabel(t.role) : '';
        eligible = isTeachingStaff(t, assignedTeacherIds.has(String(r.targetId)));
      } else if (r.targetType === 'subject') {
        const s = subjectMap.get(String(r.targetId));
        name = s ? s.name : 'Subject no longer available';
        subtitle = s ? `Grade ${s.gradeLevel}${s.stream ? ` • ${s.stream}` : ''}` : '';
        eligible = Boolean(s && subjectInScope(s, student));
      } else if (r.targetType === 'exam') {
        const e = examMap.get(String(r.targetId));
        name = e ? e.title : 'Exam no longer available';
        subtitle = e ? `Grade ${e.gradeLevel} • Exam` : '';
        eligible = Boolean(e && examInScope(e, student));
      } else if (r.targetType === 'service') {
        const s = serviceMap.get(String(r.targetId));
        name = s ? s.name : 'Service no longer available';
        subtitle = 'School service';
        eligible = Boolean(s);
      }
      const criteriaNames = activeByType[r.targetType] || [];
      return {
        targetType: r.targetType,
        targetId: String(r.targetId),
        name,
        subtitle,
        criteria: toCrit(r),
        review: r.review || '',
        submittedAt: r.createdAt,
        editable: Boolean(eligible && !blockedByType[r.targetType] && criteriaNames.length),
        closed: Boolean(blockedByType[r.targetType]),
        unavailable: !eligible
      };
    });

    res.json({ ratings: out });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- admin / teacher summaries ----------

// Per-teacher aggregate + reviews, for the director only. Teacher feedback is
// private: other staff with an admin portal must not be able to read it just by
// knowing this URL.
router.get('/admin-teacher-summary', requireDirector, async (req, res) => {
  const { school_id } = req.session;
  try {
    const teachers = await teacherList(school_id);
    const out = await Promise.all(teachers.map(async (t) => {
      const s = await aggregate(school_id, 'teacher', t.targetId);
      const revs = await reviews(school_id, 'teacher', t.targetId);
      return { ...t, ...s, reviews: revs };
    }));
    res.json({ teachers: out });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// Full summary of all rated things for the school (admin). Includes teachers,
// subjects, exams, services and learning resources with per-criterion averages,
// overall score and recent anonymous reviews.
router.get('/admin-summary', requireDirector, async (req, res) => {
  const { school_id } = req.session;
  try {
    const rangeInfo = ratingDateRange(req.query);
    if (rangeInfo.error) return res.status(400).json({ error: rangeInfo.error });
    const range = rangeInfo.range;

    const [teachers, subjects, exams, services, resources] = await Promise.all([
      (async () => {
        const list = await teacherList(school_id);
        return Promise.all(list.map(async (t) => {
          const s = await aggregate(school_id, 'teacher', t.targetId, range);
          const revs = await reviews(school_id, 'teacher', t.targetId, range);
          return { targetType: 'teacher', targetId: t.targetId, name: t.name, role: t.role, ...s, reviews: revs };
        }));
      })(),
      (async () => {
        const subs = await Subject.find({ schoolId: school_id }).lean();
        return Promise.all(subs.map(async (sub) => {
          const t = String(sub._id);
          const s = await aggregate(school_id, 'subject', t, range);
          const revs = await reviews(school_id, 'subject', t, range);
          return { targetType: 'subject', targetId: t, name: sub.name, gradeLevel: sub.gradeLevel, ...s, reviews: revs };
        }));
      })(),
      (async () => {
        const exs = await Exam.find({ schoolId: school_id }).lean();
        return Promise.all(exs.map(async (ex) => {
          const t = String(ex._id);
          const s = await aggregate(school_id, 'exam', t, range);
          const revs = await reviews(school_id, 'exam', t, range);
          const subject = ex.subjectId
            ? await Subject.findOne({ _id: ex.subjectId, schoolId: school_id }).select('name').lean()
            : null;
          return { targetType: 'exam', targetId: t, name: ex.title, gradeLevel: ex.gradeLevel, subject: subject ? subject.name : '', ...s, reviews: revs };
        }));
      })(),
      (async () => Promise.all(SERVICES.map(async (sv) => {
        const s = await aggregate(school_id, 'service', sv.id, range);
        const revs = await reviews(school_id, 'service', sv.id, range);
        return { targetType: 'service', targetId: sv.id, name: sv.name, ...s, reviews: revs };
      })))(),
      (async () => {
        const list = await LearningResource.find({ schoolId: school_id }).lean();
        return Promise.all(list.map(async (r) => {
          const t = String(r._id);
          const s = await aggregate(school_id, 'learningResource', t, range);
          const revs = await reviews(school_id, 'learningResource', t, range);
          return { targetType: 'learningResource', targetId: t, name: r.title || 'Resource', ...s, reviews: revs };
        }));
      })()
    ]);

    // Headline figures for the Settings summary. They are derived from the same
    // rows returned above, so a category's count always matches its card list.
    const categories = {
      teacher: teachers,
      subject: subjects,
      exam: exams,
      service: services,
      learningResource: resources
    };
    const stats = { totalRatings: 0, categories: {} };
    for (const [key, rows] of Object.entries(categories)) {
      const ratings = rows.reduce((sum, row) => sum + Number(row.ratingCount || 0), 0);
      const scored = rows.reduce((sum, row) => sum + Number(row.ratingCount || 0), 0);
      const weighted = rows.reduce((sum, row) => sum + Number(row.overall || 0) * Number(row.ratingCount || 0), 0);
      stats.totalRatings += ratings;
      stats.categories[key] = {
        targets: rows.length,
        ratedTargets: rows.filter((row) => Number(row.ratingCount || 0) > 0).length,
        ratings,
        average: scored ? +(weighted / scored).toFixed(2) : 0
      };
    }

    res.json({
      teachers,
      subjects,
      exams,
      services,
      resources,
      stats,
      range: {
        from: req.query.from || null,
        to: req.query.to || null
      }
    });
  } catch (err) {
    console.error('[ratings.js] admin summary', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Own aggregate + reviews, for the rated teacher (or admin). Teachers can see
// their OWN teacher rating and their OWN exams' ratings here. Reviews are
// anonymous: no voter id or student identity is included.
router.get('/my-summary', requireAdmin, async (req, res) => {
  const { school_id, admin_id, role } = req.session;
  try {
    const t = await Admin.findOne({ _id: admin_id, schoolId: school_id }).lean();

    const teacher = (async () => {
      const agg = await aggregate(school_id, 'teacher', String(admin_id));
      return {
        ...agg,
        reviews: await reviews(school_id, 'teacher', String(admin_id))
      };
    })();

    const exams = await Exam.find({ schoolId: school_id, createdBy: admin_id }).lean();
    const examSummaries = await Promise.all(exams.map(async (ex) => {
      const targetId = String(ex._id);
      const s = await aggregate(school_id, 'exam', targetId);
      const revs = await reviews(school_id, 'exam', targetId);
      const subject = ex.subjectId
        ? await Subject.findOne({ _id: ex.subjectId, schoolId: school_id }).select('name').lean()
        : null;
      return { targetId, name: ex.title, gradeLevel: ex.gradeLevel, subject: subject ? subject.name : '', ...s, reviews: revs };
    }));

    const teacherRes = await teacher;
    res.json({
      teacher: { targetId: String(admin_id), name: t ? (t.fullName || t.username) : '', role: t ? t.role : '' },
      teacherRating: teacherRes,
      exams: examSummaries,
      role
    });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
