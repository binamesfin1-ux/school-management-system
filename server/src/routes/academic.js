const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const {
  AcademicYear, Term, Semester, GradeScale, StudentEnrollment, PromotionBatch, Student,
  Class: ClassModel, Department, Classroom, HomeroomAssignment, Admin
} = require('../models');
const { requireAdmin, requireAcademic, requireAcademicEdit } = require('../middleware/auth');
const { logAudit } = require('../services/audit');
const {
  getCurrentAcademicYear,
  validateYearDates, setCurrentAcademicYear, markYearEnding, isDuplicateKey: isDuplicateKeyId
} = require('../services/academicYear');
const { buildPromotionPreview, readinessFor, finalizeAcademicYear } = require('../services/promotion');

function actorId(req) {
  return String(req.session.admin_id || req.session.username || '');
}

function actorName(req) {
  return String(req.session.full_name || req.session.username || req.session.admin_id || '');
}

function schoolOnly(req, res, next) {
  if (req.session.school_id) { req.schoolId = req.session.school_id; next(); }
  else { res.status(400).json({ error: 'Missing school.' }); }
}

// ---- shared validation for the class structure ----
// Hand-rolled on purpose to match the rest of this router; the project has
// express-validator installed but does not yet use it, so switching styles here
// would be inconsistent until that migration happens.

// The application has always stored a grade as a plain number on ~14 models.
// These bounds are wide enough for any real school (including pre-1 and
// post-12 grade schemes) while still rejecting the "eleven"/"-3"/"999" mistakes
// that would otherwise create junk classes.
const MIN_GRADE = 0;
const MAX_GRADE = 13;

function parseGrade(raw) {
  if (raw === '' || raw === null || raw === undefined) return { error: 'gradeLevel is required.' };
  // Reject before coercion so a numeric string is still checked for a sane value.
  const n = Number(raw);
  if (!Number.isFinite(n)) return { error: 'gradeLevel must be a number.' };
  if (raw !== null && typeof raw === 'string' && raw.trim() !== '' && !/^-?\d+(\.\d+)?$/.test(raw.trim())) {
    return { error: 'gradeLevel must be a number.' };
  }
  if (!Number.isInteger(n)) return { error: 'gradeLevel must be a whole number.' };
  if (n < MIN_GRADE || n > MAX_GRADE) return { error: `gradeLevel must be between ${MIN_GRADE} and ${MAX_GRADE}.` };
  return { value: n };
}

function parseSection(raw, { required = true } = {}) {
  if (raw === null || raw === undefined) {
    return required ? { error: 'section is required.' } : { value: '' };
  }
  const s = String(raw).trim();
  if (!s) return required ? { error: 'section is required.' } : { value: '' };
  if (s.length > 20) return { error: 'section must be 20 characters or fewer.' };
  return { value: s };
}

const CLASSROOM_KINDS = ['classroom', 'laboratory', 'library', 'hall', 'gym', 'field', 'other'];

// 1100003 is the Mongo duplicate-key error. Callers translate it into a 409 with a
// message the UI can show, rather than letting it surface as a 500.
function isDuplicateKey(err) {
  return !!(err && (err.code === 11000 || err.code === 11001));
}

// Copy only the fields an update endpoint owns. A blind `Object.assign(doc,
// req.body)` let a caller set `schoolId` (or any other schema field) and
// silently move the record into another school's tenant.
function applyAllowed(doc, body, fields) {
  if (!body || typeof body !== 'object') return;
  for (const field of fields) {
    if (Object.prototype.hasOwnProperty.call(body, field)) doc[field] = body[field];
  }
}

// ---- Academic years ----
// The lifecycle is Draft -> Current -> Ending -> Ended. Only `current` accepts
// new registrations. Only a current year can enter the year-end workflow, and an
// ended year is read-only. Every mutation is scoped to the signed-in school.
router.get('/years', requireAcademic, schoolOnly, async (req, res) => {
  try {
    const years = await AcademicYear.find({ schoolId: req.schoolId })
      .sort({ isCurrent: -1, startDate: -1 })
      .lean();
    const schoolObjectId = new mongoose.Types.ObjectId(String(req.schoolId));
    const enrollmentCounts = await StudentEnrollment.aggregate([
      { $match: { schoolId: schoolObjectId } },
      { $group: { _id: '$academicYearId', count: { $sum: 1 } } }
    ]);
    const counts = new Map(enrollmentCounts.map((row) => [String(row._id), row.count]));
    const decorated = years.map((year) => ({
      ...year,
      enrollmentCount: counts.get(String(year._id)) || 0
    }));
    const activeCurrent = decorated.find((year) => year.isCurrent && ['current', 'ending'].includes(year.status));
    const activeStudents = activeCurrent
      ? await Student.countDocuments({ schoolId: req.schoolId, status: 'active' })
      : 0;
    res.json({
      academicYears: decorated,
      currentAcademicYear: activeCurrent || null,
      activeStudents
    });
  } catch (err) {
    console.error('[academic.js] years-list', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/current', requireAdmin, schoolOnly, async (req, res) => {
  try {
    const year = await getCurrentAcademicYear(req.schoolId);
    res.json({ academicYear: year || null });
  } catch (err) {
    console.error('[academic.js] current-year', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/years', requireAcademicEdit, schoolOnly, async (req, res) => {
  try {
    const name = String(req.body.name || '').trim();
    if (!name) return res.status(400).json({ error: 'A name is required.' });
    if (name.length > 80) return res.status(400).json({ error: 'The name must be 80 characters or fewer.' });
    const dates = validateYearDates(req.body.startDate, req.body.endDate);
    if (dates.error) return res.status(400).json({ error: dates.error });

    const duplicate = await AcademicYear.findOne({ schoolId: req.schoolId, name }).select('_id').lean();
    if (duplicate) return res.status(409).json({ error: 'An academic year with that name already exists.' });

    const activate = req.body.isCurrent === true || req.body.status === 'current';
    if (activate) {
      const current = await getCurrentAcademicYear(req.schoolId);
      if (current) {
        return res.status(409).json({
          error: `"${current.name}" is already the current academic year. End it before activating another year.`
        });
      }
    }

    const year = await AcademicYear.create({
      schoolId: req.schoolId,
      name,
      startDate: dates.start,
      endDate: dates.end,
      status: 'draft',
      isCurrent: false,
      createdBy: actorName(req),
      updatedAt: new Date()
    });

    if (activate) {
      const result = await setCurrentAcademicYear({
        schoolId: req.schoolId,
        academicYearId: year._id,
        actorId: actorId(req),
        actorName: actorName(req)
      });
      if (result.error) {
        return res.status(result.status || 409).json({ error: result.error, academicYear: year });
      }
    }

    await logAudit({
      schoolId: req.schoolId,
      actorType: 'admin',
      actorId: actorId(req),
      action: 'academic_year_create',
      targetType: 'academicYear',
      targetId: String(year._id),
      details: { name, startDate: dates.start, endDate: dates.end, activated: activate }
    });
    if (activate) {
      await logAudit({
        schoolId: req.schoolId,
        actorType: 'admin',
        actorId: actorId(req),
        action: 'academic_year_current_change',
        targetType: 'academicYear',
        targetId: String(year._id),
        details: { from: null, to: { name, status: 'current' } }
      });
    }
    const saved = await AcademicYear.findById(year._id).lean();
    res.status(201).json({ academicYear: saved });
  } catch (err) {
    if (isDuplicateKeyId(err) || isDuplicateKey(err)) {
      return res.status(409).json({ error: 'Another academic year is already current, or that name is already in use.' });
    }
    console.error('[academic.js] years-create', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.put('/years/:id', requireAcademicEdit, schoolOnly, async (req, res) => {
  try {
    const year = await AcademicYear.findOne({ _id: req.params.id, schoolId: req.schoolId });
    if (!year) return res.status(404).json({ error: 'Academic year not found.' });
    const beforeCurrent = !!year.isCurrent;
    if (year.status === 'ended') {
      return res.status(409).json({ error: 'An ended academic year is read-only. Its historical records cannot be changed.' });
    }

    const name = req.body.name === undefined ? year.name : String(req.body.name || '').trim();
    if (!name) return res.status(400).json({ error: 'A name is required.' });
    if (name.length > 80) return res.status(400).json({ error: 'The name must be 80 characters or fewer.' });
    if (name !== year.name && (year.status === 'current' || year.status === 'ending')) {
      return res.status(409).json({
        error: 'The name of a current academic year cannot be changed because enrollments and records already reference it.'
      });
    }
    if (name !== year.name) {
      const duplicate = await AcademicYear.findOne({
        schoolId: req.schoolId, name, _id: { $ne: year._id }
      }).select('_id').lean();
      if (duplicate) return res.status(409).json({ error: 'An academic year with that name already exists.' });
    }

    const dates = validateYearDates(
      req.body.startDate === undefined ? year.startDate : req.body.startDate,
      req.body.endDate === undefined ? year.endDate : req.body.endDate
    );
    if (dates.error) return res.status(400).json({ error: dates.error });

    if (req.body.isCurrent === false && year.isCurrent) {
      return res.status(409).json({ error: 'The current academic year cannot be cleared. Use the year-end process instead.' });
    }

    year.name = name;
    year.startDate = dates.start;
    year.endDate = dates.end;
    year.updatedAt = new Date();
    await year.save();

    if (req.body.isCurrent === true && !year.isCurrent) {
      const result = await setCurrentAcademicYear({
        schoolId: req.schoolId,
        academicYearId: year._id,
        actorId: actorId(req),
        actorName: actorName(req)
      });
      if (result.error) return res.status(result.status || 409).json({ error: result.error });
    }

    await logAudit({
      schoolId: req.schoolId,
      actorType: 'admin',
      actorId: actorId(req),
      action: 'academic_year_update',
      targetType: 'academicYear',
      targetId: String(year._id),
      details: { name, startDate: dates.start, endDate: dates.end, isCurrent: !!year.isCurrent }
    });
    if (req.body.isCurrent === true && !beforeCurrent) {
      await logAudit({
        schoolId: req.schoolId,
        actorType: 'admin',
        actorId: actorId(req),
        action: 'academic_year_current_change',
        targetType: 'academicYear',
        targetId: String(year._id),
        details: { from: null, to: { name: year.name, status: year.status } }
      });
    }
    const saved = await AcademicYear.findById(year._id).lean();
    res.json({ academicYear: saved });
  } catch (err) {
    if (isDuplicateKey(err)) return res.status(409).json({ error: 'That academic year conflicts with an existing record.' });
    console.error('[academic.js] years-update', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/years/:id', requireAcademicEdit, schoolOnly, async (req, res) => {
  try {
    const year = await AcademicYear.findOne({ _id: req.params.id, schoolId: req.schoolId });
    if (!year) return res.status(404).json({ error: 'Academic year not found.' });
    if (year.isCurrent || ['current', 'ending', 'ended'].includes(year.status)) {
      return res.status(409).json({ error: 'The current or a completed academic year cannot be deleted.' });
    }
    const [terms, enrollments, batch] = await Promise.all([
      Term.countDocuments({ schoolId: req.schoolId, academicYearId: year._id }),
      StudentEnrollment.countDocuments({ schoolId: req.schoolId, academicYearId: year._id }),
      PromotionBatch.countDocuments({ schoolId: req.schoolId, sourceAcademicYearId: year._id })
    ]);
    if (terms > 0) return res.status(409).json({ error: 'This year has terms. Remove them before deleting the year.' });
    if (enrollments > 0 || batch > 0) {
      return res.status(409).json({ error: 'This year has historical enrollment records and cannot be deleted.' });
    }
    await year.deleteOne();
    await logAudit({
      schoolId: req.schoolId,
      actorType: 'admin',
      actorId: actorId(req),
      action: 'academic_year_delete',
      targetType: 'academicYear',
      targetId: String(year._id),
      details: { name: year.name }
    });
    res.json({ ok: true });
  } catch (err) {
    console.error('[academic.js] years-delete', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/years/:id/set-current', requireAcademicEdit, schoolOnly, async (req, res) => {
  try {
    const before = await AcademicYear.findOne({ _id: req.params.id, schoolId: req.schoolId })
      .select('name status isCurrent').lean();
    const result = await setCurrentAcademicYear({
      schoolId: req.schoolId,
      academicYearId: req.params.id,
      actorId: actorId(req),
      actorName: actorName(req)
    });
    if (result.error) return res.status(result.status || 409).json({ error: result.error, conflict: result.conflict });
    if (!result.unchanged) {
      await logAudit({
        schoolId: req.schoolId,
        actorType: 'admin',
        actorId: actorId(req),
        action: 'academic_year_current_change',
        targetType: 'academicYear',
        targetId: String(result.year._id),
        details: { from: before, to: { name: result.year.name, status: result.year.status } }
      });
    }
    res.json({ academicYear: result.year });
  } catch (err) {
    console.error('[academic.js] set-current', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/years/:id/end/initiate', requireAcademicEdit, schoolOnly, async (req, res) => {
  try {
    const result = await markYearEnding({
      schoolId: req.schoolId,
      academicYearId: req.params.id,
      actorId: actorId(req),
      actorName: actorName(req)
    });
    if (result.error) return res.status(result.status || 409).json({ error: result.error });
    await logAudit({
      schoolId: req.schoolId,
      actorType: 'admin',
      actorId: actorId(req),
      action: 'academic_year_end_initiate',
      targetType: 'academicYear',
      targetId: String(result.year._id),
      details: { name: result.year.name }
    });
    res.json({ academicYear: result.year });
  } catch (err) {
    console.error('[academic.js] end-initiate', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/years/:id/readiness', requireAcademic, schoolOnly, async (req, res) => {
  try {
    const year = await AcademicYear.findOne({ _id: req.params.id, schoolId: req.schoolId }).lean();
    if (!year) return res.status(404).json({ error: 'Academic year not found.' });
    if (year.status === 'ended') {
      const batch = await PromotionBatch.findOne({
        schoolId: req.schoolId, sourceAcademicYearId: year._id, status: 'completed'
      }).lean();
      return res.json({
        academicYear: year,
        completed: true,
        ready: true,
        counts: batch ? batch.summary : year.promotionSummary || {},
        plan: batch ? batch.plan : [],
        blocking: [],
        currentAcademicYear: await getCurrentAcademicYear(req.schoolId)
      });
    }
    if (!year.isCurrent || !['current', 'ending'].includes(year.status)) {
      return res.status(409).json({ error: 'Only the current academic year has a year-end review.' });
    }
    const preview = await readinessFor({ schoolId: req.schoolId, sourceYear: year });
    res.json({ academicYear: year, ...preview, currentAcademicYear: year });
  } catch (err) {
    console.error('[academic.js] readiness', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/years/:id/promotion-preview', requireAcademicEdit, schoolOnly, async (req, res) => {
  try {
    const year = await AcademicYear.findOne({ _id: req.params.id, schoolId: req.schoolId });
    if (!year) return res.status(404).json({ error: 'Academic year not found.' });
    if (!year.isCurrent || !['current', 'ending'].includes(year.status)) {
      return res.status(409).json({ error: 'Only the current academic year can be reviewed for promotion.' });
    }
    const selections = sanitizeSelections(req.body.streams || req.body.selections);
    const preview = await buildPromotionPreview({ schoolId: req.schoolId, sourceYear: year, selections });
    await logAudit({
      schoolId: req.schoolId,
      actorType: 'admin',
      actorId: actorId(req),
      action: 'academic_year_outcome_review',
      targetType: 'academicYear',
      targetId: String(year._id),
      details: { counts: preview.counts, streamSelections: Object.keys(selections).length }
    });
    res.json(preview);
  } catch (err) {
    console.error('[academic.js] promotion-preview', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/years/:id/promotion', requireAcademic, schoolOnly, async (req, res) => {
  try {
    const year = await AcademicYear.findOne({ _id: req.params.id, schoolId: req.schoolId }).lean();
    if (!year) return res.status(404).json({ error: 'Academic year not found.' });
    const batch = await PromotionBatch.findOne({
      schoolId: req.schoolId, sourceAcademicYearId: year._id
    }).lean();
    if (!batch) return res.status(404).json({ error: 'No year-end review has been recorded for this academic year.' });
    res.json({ academicYear: year, batch });
  } catch (err) {
    console.error('[academic.js] promotion-batch', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/years/:id/end/finalize', requireAcademicEdit, schoolOnly, async (req, res) => {
  try {
    if (req.body.confirm !== true) {
      return res.status(400).json({ error: 'Explicit confirmation is required to finalize the academic year.' });
    }
    const targetAcademicYearId = String(req.body.targetAcademicYearId || '').trim();
    if (!targetAcademicYearId) {
      return res.status(400).json({ error: 'Choose the next academic year. A year is never created automatically.' });
    }
    const result = await finalizeAcademicYear({
      schoolId: req.schoolId,
      sourceYearId: req.params.id,
      targetYearId: targetAcademicYearId,
      selections: sanitizeSelections(req.body.streams || req.body.selections),
      actorId: actorId(req),
      actorName: actorName(req),
      notes: req.body.notes || ''
    });
    if (result.error) {
      return res.status(result.status || 409).json({
        error: result.error,
        blocking: result.blocking,
        counts: result.counts,
        detail: result.detail,
        batchId: result.batchId
      });
    }
    res.json({ batch: result.batch, summary: result.summary, idempotent: !!result.idempotent });
  } catch (err) {
    console.error('[academic.js] end-finalize', err);
    res.status(500).json({ error: 'Server error' });
  }
});

function sanitizeSelections(input) {
  const out = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  for (const [key, value] of Object.entries(input)) {
    const studentId = String(key || '').trim();
    const stream = String(value || '').trim();
    if (studentId && stream && studentId.length <= 80 && stream.length <= 80) out[studentId] = stream;
  }
  return out;
}

// ---- Terms ----
function parseOrder(raw, fallback = 1) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n <= 1000 ? n : null;
}

async function validateTermPayload({ schoolId, academicYearId, name, startDate, endDate, order, excludeId }) {
  const year = await AcademicYear.findOne({ _id: academicYearId, schoolId }).lean();
  if (!year) return { error: 'Academic year not found.', status: 404 };
  if (year.status === 'ending' || year.status === 'ended') {
    return { error: 'A year that is ending or ended is read-only for calendar changes.', status: 409 };
  }
  const dates = validateYearDates(startDate, endDate);
  if (dates.error) return { error: dates.error, status: 400 };
  if (dates.start < new Date(year.startDate) || dates.end > new Date(year.endDate)) {
    return { error: `A term must fall within ${year.name} (${new Date(year.startDate).toISOString().slice(0, 10)} to ${new Date(year.endDate).toISOString().slice(0, 10)}).`, status: 400 };
  }
  const label = String(name || '').trim();
  if (!label) return { error: 'A term name is required.', status: 400 };
  if (label.length > 80) return { error: 'The term name must be 80 characters or fewer.', status: 400 };
  const parsedOrder = parseOrder(order, 1);
  if (parsedOrder === null) return { error: 'Order must be a whole number between 0 and 1000.', status: 400 };
  const filter = { schoolId, academicYearId, _id: { $ne: excludeId } };
  const duplicate = await Term.findOne({ ...filter, name: label }).select('_id').lean();
  if (duplicate) return { error: 'A term with that name already exists in this academic year.', status: 409 };
  const overlap = await Term.findOne({
    ...filter,
    startDate: { $lt: dates.end },
    endDate: { $gt: dates.start }
  }).select('name startDate endDate').lean();
  if (overlap) {
    return { error: `That range overlaps the existing term "${overlap.name}".`, status: 409 };
  }
  return { year, dates, label, order: parsedOrder };
}

router.get('/terms', requireAdmin, schoolOnly, async (req, res) => {
  try {
    const filter = { schoolId: req.schoolId };
    if (req.query.academicYearId) filter.academicYearId = req.query.academicYearId;
    const terms = await Term.find(filter).sort({ order: 1, startDate: 1 });
    res.json({ terms });
  } catch (err) {
    console.error('[academic.js] terms-list', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/terms', requireAcademicEdit, schoolOnly, async (req, res) => {
  try {
    const { academicYearId, name, startDate, endDate, order } = req.body;
    if (!academicYearId || !name || !startDate || !endDate) return res.status(400).json({ error: 'Academic year, name, start date and end date are required.' });
    const checked = await validateTermPayload({
      schoolId: req.schoolId, academicYearId, name, startDate, endDate, order
    });
    if (checked.error) return res.status(checked.status || 400).json({ error: checked.error });
    const term = await Term.create({
      schoolId: req.schoolId,
      academicYearId: checked.year._id,
      name: checked.label,
      startDate: checked.dates.start,
      endDate: checked.dates.end,
      order: checked.order,
      updatedAt: new Date()
    });
    await logAudit({
      schoolId: req.schoolId, actorType: 'admin', actorId: actorId(req),
      action: 'term_create', targetType: 'term', targetId: String(term._id),
      details: { academicYearId: String(checked.year._id), name: term.name }
    });
    res.status(201).json({ term });
  } catch (err) {
    if (isDuplicateKey(err)) return res.status(409).json({ error: 'That term conflicts with an existing record.' });
    console.error('[academic.js] terms-create', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.put('/terms/:id', requireAcademicEdit, schoolOnly, async (req, res) => {
  try {
    const term = await Term.findOne({ _id: req.params.id, schoolId: req.schoolId });
    if (!term) return res.status(404).json({ error: 'Term not found.' });
    const checked = await validateTermPayload({
      schoolId: req.schoolId,
      academicYearId: req.body.academicYearId || term.academicYearId,
      name: req.body.name === undefined ? term.name : req.body.name,
      startDate: req.body.startDate === undefined ? term.startDate : req.body.startDate,
      endDate: req.body.endDate === undefined ? term.endDate : req.body.endDate,
      order: req.body.order === undefined ? term.order : req.body.order,
      excludeId: term._id
    });
    if (checked.error) return res.status(checked.status || 400).json({ error: checked.error });
    if (String(checked.year._id) !== String(term.academicYearId)) {
      const semesterCount = await Semester.countDocuments({ schoolId: req.schoolId, termId: term._id });
      if (semesterCount > 0) return res.status(409).json({ error: 'This term has semesters and cannot be moved to another academic year.' });
    }
    term.academicYearId = checked.year._id;
    term.name = checked.label;
    term.startDate = checked.dates.start;
    term.endDate = checked.dates.end;
    term.order = checked.order;
    term.updatedAt = new Date();
    await term.save();
    await logAudit({
      schoolId: req.schoolId, actorType: 'admin', actorId: actorId(req),
      action: 'term_update', targetType: 'term', targetId: String(term._id),
      details: { name: term.name, academicYearId: String(term.academicYearId) }
    });
    res.json({ term });
  } catch (err) {
    if (isDuplicateKey(err)) return res.status(409).json({ error: 'That term conflicts with an existing record.' });
    console.error('[academic.js] terms-update', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/terms/:id', requireAcademicEdit, schoolOnly, async (req, res) => {
  try {
    const term = await Term.findOne({ _id: req.params.id, schoolId: req.schoolId });
    if (!term) return res.status(404).json({ error: 'Term not found.' });
    const year = await AcademicYear.findOne({ _id: term.academicYearId, schoolId: req.schoolId }).select('status name').lean();
    if (year && ['ending', 'ended'].includes(year.status)) {
      return res.status(409).json({ error: 'A year that is ending or ended is read-only for calendar changes.' });
    }
    const semesters = await Semester.countDocuments({ schoolId: req.schoolId, termId: term._id });
    if (semesters > 0) return res.status(409).json({ error: 'Remove this term’s semesters before deleting it.' });
    await term.deleteOne();
    await logAudit({
      schoolId: req.schoolId, actorType: 'admin', actorId: actorId(req),
      action: 'term_delete', targetType: 'term', targetId: String(term._id),
      details: { name: term.name }
    });
    res.json({ ok: true });
  } catch (err) {
    console.error('[academic.js] terms-delete', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---- Semesters ----
async function validateSemesterPayload({ schoolId, termId, name, startDate, endDate, order, excludeId }) {
  const term = await Term.findOne({ _id: termId, schoolId }).lean();
  if (!term) return { error: 'Term not found.', status: 404 };
  const year = await AcademicYear.findOne({ _id: term.academicYearId, schoolId }).select('status name').lean();
  if (year && ['ending', 'ended'].includes(year.status)) {
    return { error: 'A year that is ending or ended is read-only for calendar changes.', status: 409 };
  }
  const dates = validateYearDates(startDate, endDate);
  if (dates.error) return { error: dates.error, status: 400 };
  if (dates.start < new Date(term.startDate) || dates.end > new Date(term.endDate)) {
    return { error: `A semester must fall within the ${term.name} term.`, status: 400 };
  }
  const label = String(name || '').trim();
  if (!label) return { error: 'A semester name is required.', status: 400 };
  if (label.length > 80) return { error: 'The semester name must be 80 characters or fewer.', status: 400 };
  const parsedOrder = parseOrder(order, 1);
  if (parsedOrder === null) return { error: 'Order must be a whole number between 0 and 1000.', status: 400 };
  const filter = { schoolId, termId, _id: { $ne: excludeId } };
  const duplicate = await Semester.findOne({ ...filter, name: label }).select('_id').lean();
  if (duplicate) return { error: 'A semester with that name already exists in this term.', status: 409 };
  const overlap = await Semester.findOne({
    ...filter, startDate: { $lt: dates.end }, endDate: { $gt: dates.start }
  }).select('name').lean();
  if (overlap) return { error: `That range overlaps the existing semester "${overlap.name}".`, status: 409 };
  return { term, dates, label, order: parsedOrder };
}

router.get('/semesters', requireAdmin, schoolOnly, async (req, res) => {
  try {
    const filter = { schoolId: req.schoolId };
    if (req.query.termId) filter.termId = req.query.termId;
    const semesters = await Semester.find(filter).sort({ order: 1, startDate: 1 });
    res.json({ semesters });
  } catch (err) {
    console.error('[academic.js] semesters-list', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/semesters', requireAcademicEdit, schoolOnly, async (req, res) => {
  try {
    const { termId, name, startDate, endDate, order } = req.body;
    if (!termId || !name || !startDate || !endDate) return res.status(400).json({ error: 'Term, name, start date and end date are required.' });
    const checked = await validateSemesterPayload({
      schoolId: req.schoolId, termId, name, startDate, endDate, order
    });
    if (checked.error) return res.status(checked.status || 400).json({ error: checked.error });
    const semester = await Semester.create({
      schoolId: req.schoolId,
      termId: checked.term._id,
      name: checked.label,
      startDate: checked.dates.start,
      endDate: checked.dates.end,
      order: checked.order,
      updatedAt: new Date()
    });
    await logAudit({
      schoolId: req.schoolId, actorType: 'admin', actorId: actorId(req),
      action: 'semester_create', targetType: 'semester', targetId: String(semester._id),
      details: { termId: String(checked.term._id), name: semester.name }
    });
    res.status(201).json({ semester });
  } catch (err) {
    if (isDuplicateKey(err)) return res.status(409).json({ error: 'That semester conflicts with an existing record.' });
    console.error('[academic.js] semesters-create', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.put('/semesters/:id', requireAcademicEdit, schoolOnly, async (req, res) => {
  try {
    const semester = await Semester.findOne({ _id: req.params.id, schoolId: req.schoolId });
    if (!semester) return res.status(404).json({ error: 'Semester not found.' });
    const checked = await validateSemesterPayload({
      schoolId: req.schoolId,
      termId: req.body.termId || semester.termId,
      name: req.body.name === undefined ? semester.name : req.body.name,
      startDate: req.body.startDate === undefined ? semester.startDate : req.body.startDate,
      endDate: req.body.endDate === undefined ? semester.endDate : req.body.endDate,
      order: req.body.order === undefined ? semester.order : req.body.order,
      excludeId: semester._id
    });
    if (checked.error) return res.status(checked.status || 400).json({ error: checked.error });
    semester.termId = checked.term._id;
    semester.name = checked.label;
    semester.startDate = checked.dates.start;
    semester.endDate = checked.dates.end;
    semester.order = checked.order;
    semester.updatedAt = new Date();
    await semester.save();
    await logAudit({
      schoolId: req.schoolId, actorType: 'admin', actorId: actorId(req),
      action: 'semester_update', targetType: 'semester', targetId: String(semester._id),
      details: { name: semester.name, termId: String(semester.termId) }
    });
    res.json({ semester });
  } catch (err) {
    if (isDuplicateKey(err)) return res.status(409).json({ error: 'That semester conflicts with an existing record.' });
    console.error('[academic.js] semesters-update', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/semesters/:id', requireAcademicEdit, schoolOnly, async (req, res) => {
  try {
    const semester = await Semester.findOne({ _id: req.params.id, schoolId: req.schoolId });
    if (!semester) return res.status(404).json({ error: 'Semester not found.' });
    const term = await Term.findOne({ _id: semester.termId, schoolId: req.schoolId }).select('academicYearId').lean();
    const year = term ? await AcademicYear.findOne({ _id: term.academicYearId, schoolId: req.schoolId }).select('status').lean() : null;
    if (year && ['ending', 'ended'].includes(year.status)) {
      return res.status(409).json({ error: 'A year that is ending or ended is read-only for calendar changes.' });
    }
    await semester.deleteOne();
    await logAudit({
      schoolId: req.schoolId, actorType: 'admin', actorId: actorId(req),
      action: 'semester_delete', targetType: 'semester', targetId: String(semester._id),
      details: { name: semester.name }
    });
    res.json({ ok: true });
  } catch (err) {
    console.error('[academic.js] semesters-delete', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---- Grade scales ----
function parseGradeScale(body, excludeId) {
  const grade = parseGrade(body.gradeLevel);
  if (grade.error) return { error: grade.error };
  const letter = String(body.gradeLetter || '').trim();
  if (!letter) return { error: 'A grade letter is required.' };
  if (letter.length > 10) return { error: 'The grade letter must be 10 characters or fewer.' };
  const min = Number(body.minScore);
  const max = Number(body.maxScore);
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { error: 'Minimum and maximum scores must be numbers.' };
  if (min < 0 || max > 100) return { error: 'Scores must be between 0 and 100.' };
  if (min >= max) return { error: 'The minimum score must be lower than the maximum score.' };
  const points = body.points === undefined || body.points === '' ? 0 : Number(body.points);
  if (!Number.isFinite(points) || points < 0 || points > 100) return { error: 'Points must be between 0 and 100.' };
  const order = parseOrder(body.order, 0);
  if (order === null) return { error: 'Order must be a whole number between 0 and 1000.' };
  return {
    gradeLevel: grade.value,
    gradeLetter: letter,
    minScore: min,
    maxScore: max,
    points,
    isPass: body.isPass !== false,
    order,
    excludeId
  };
}

async function gradeScaleConflict(schoolId, data) {
  const filter = { schoolId, gradeLevel: data.gradeLevel, _id: { $ne: data.excludeId } };
  const sameLetter = await GradeScale.findOne({ ...filter, gradeLetter: data.gradeLetter }).select('_id').lean();
  if (sameLetter) return 'A grade scale with that letter already exists for this grade.';
  const overlap = await GradeScale.findOne({
    ...filter,
    minScore: { $lt: data.maxScore },
    maxScore: { $gt: data.minScore }
  }).select('gradeLetter minScore maxScore').lean();
  if (overlap) {
    return `That range overlaps ${overlap.gradeLetter} (${overlap.minScore}–${overlap.maxScore}).`;
  }
  return '';
}

router.get('/grade-scales', requireAdmin, schoolOnly, async (req, res) => {
  try {
    const filter = { schoolId: req.schoolId };
    if (req.query.gradeLevel) filter.gradeLevel = Number(req.query.gradeLevel);
    const gradeScales = await GradeScale.find(filter).sort({ gradeLevel: 1, order: 1, minScore: -1 });
    res.json({ gradeScales });
  } catch (err) {
    console.error('[academic.js] grade-scales-list', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/grade-scales', requireAcademicEdit, schoolOnly, async (req, res) => {
  try {
    const data = parseGradeScale(req.body);
    if (data.error) return res.status(400).json({ error: data.error });
    const conflict = await gradeScaleConflict(req.schoolId, data);
    if (conflict) return res.status(409).json({ error: conflict });
    const gradeScale = await GradeScale.create({
      schoolId: req.schoolId,
      gradeLevel: data.gradeLevel,
      gradeLetter: data.gradeLetter,
      minScore: data.minScore,
      maxScore: data.maxScore,
      points: data.points,
      isPass: data.isPass,
      order: data.order,
      updatedAt: new Date()
    });
    await logAudit({
      schoolId: req.schoolId, actorType: 'admin', actorId: actorId(req),
      action: 'grade_scale_create', targetType: 'gradeScale', targetId: String(gradeScale._id),
      details: { gradeLevel: data.gradeLevel, gradeLetter: data.gradeLetter, minScore: data.minScore, maxScore: data.maxScore }
    });
    res.status(201).json({ gradeScale });
  } catch (err) {
    if (isDuplicateKey(err)) return res.status(409).json({ error: 'That grade scale already exists.' });
    console.error('[academic.js] grade-scales-create', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.put('/grade-scales/:id', requireAcademicEdit, schoolOnly, async (req, res) => {
  try {
    const gradeScale = await GradeScale.findOne({ _id: req.params.id, schoolId: req.schoolId });
    if (!gradeScale) return res.status(404).json({ error: 'Grade scale not found.' });
    const merged = {
      gradeLevel: req.body.gradeLevel === undefined ? gradeScale.gradeLevel : req.body.gradeLevel,
      gradeLetter: req.body.gradeLetter === undefined ? gradeScale.gradeLetter : req.body.gradeLetter,
      minScore: req.body.minScore === undefined ? gradeScale.minScore : req.body.minScore,
      maxScore: req.body.maxScore === undefined ? gradeScale.maxScore : req.body.maxScore,
      points: req.body.points === undefined ? gradeScale.points : req.body.points,
      isPass: req.body.isPass === undefined ? gradeScale.isPass : req.body.isPass,
      order: req.body.order === undefined ? gradeScale.order : req.body.order
    };
    const data = parseGradeScale(merged, gradeScale._id);
    if (data.error) return res.status(400).json({ error: data.error });
    const conflict = await gradeScaleConflict(req.schoolId, data);
    if (conflict) return res.status(409).json({ error: conflict });
    Object.assign(gradeScale, {
      gradeLevel: data.gradeLevel,
      gradeLetter: data.gradeLetter,
      minScore: data.minScore,
      maxScore: data.maxScore,
      points: data.points,
      isPass: data.isPass,
      order: data.order,
      updatedAt: new Date()
    });
    await gradeScale.save();
    await logAudit({
      schoolId: req.schoolId, actorType: 'admin', actorId: actorId(req),
      action: 'grade_scale_update', targetType: 'gradeScale', targetId: String(gradeScale._id),
      details: { gradeLevel: data.gradeLevel, gradeLetter: data.gradeLetter, minScore: data.minScore, maxScore: data.maxScore }
    });
    res.json({ gradeScale });
  } catch (err) {
    if (isDuplicateKey(err)) return res.status(409).json({ error: 'That grade scale conflicts with an existing record.' });
    console.error('[academic.js] grade-scales-update', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/grade-scales/:id', requireAcademicEdit, schoolOnly, async (req, res) => {
  try {
    const gradeScale = await GradeScale.findOne({ _id: req.params.id, schoolId: req.schoolId });
    if (!gradeScale) return res.status(404).json({ error: 'Grade scale not found.' });
    await gradeScale.deleteOne();
    await logAudit({
      schoolId: req.schoolId, actorType: 'admin', actorId: actorId(req),
      action: 'grade_scale_delete', targetType: 'gradeScale', targetId: String(gradeScale._id),
      details: { gradeLevel: gradeScale.gradeLevel, gradeLetter: gradeScale.gradeLetter }
    });
    res.json({ ok: true });
  } catch (err) {
    console.error('[academic.js] grade-scales-delete', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---- Classes ----
// A class is "grade + section" in a single entity. Read endpoints allow any
// authenticated staff member of the school (registrar needs to resolve a class
// when enrolling); write endpoints require academic-edit rights, which already
// excludes directors. See middleware/auth.js requireAcademicEdit.

router.get('/classes', requireAdmin, schoolOnly, async (req, res) => {
  try {
    const filter = { schoolId: req.schoolId };
    // Retired classes are hidden by default so listings match what staff expect,
    // but the caller can ask for them when reconciling a class list.
    if (!req.query.includeInactive) filter.isActive = true;
    if (req.query.gradeLevel !== undefined && req.query.gradeLevel !== '') {
      const grade = parseGrade(req.query.gradeLevel);
      if (grade.error) return res.status(400).json({ error: grade.error });
      filter.gradeLevel = grade.value;
    }
    if (req.query.search) {
      // Escape the user input: an unescaped regex is a denial-of-service vector.
      const safe = String(req.query.search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.name = new RegExp(safe, 'i');
    }
    const classes = await ClassModel.find(filter)
      .populate('homeroomTeacherId', 'fullName username')
      .sort({ order: 1, gradeLevel: 1, section: 1 });
    res.json({ classes });
  } catch (err) { console.error('[academic.js] class-structure', err); res.status(500).json({ error: 'Server error' }); }
});

router.get('/classes/:id', requireAdmin, schoolOnly, async (req, res) => {
  try {
    const klass = await ClassModel.findOne({ _id: req.params.id, schoolId: req.schoolId })
      .populate('homeroomTeacherId', 'fullName username');
    if (!klass) return res.status(404).json({ error: 'Not found' });
    res.json({ class: klass });
  } catch (err) { console.error('[academic.js] class-structure', err); res.status(500).json({ error: 'Server error' }); }
});

router.post('/classes', requireAcademicEdit, schoolOnly, async (req, res) => {
  try {
    const grade = parseGrade(req.body.gradeLevel);
    if (grade.error) return res.status(400).json({ error: grade.error });
    const section = parseSection(req.body.section);
    if (section.error) return res.status(400).json({ error: section.error });

    const doc = {
      schoolId: req.schoolId,
      gradeLevel: grade.value,
      section: section.value
    };
    // Only honour optional fields when actually supplied, so a client cannot
    // blank out an existing value by sending an absent field.
    if (req.body.name != null) doc.name = String(req.body.name).trim();
    if (req.body.stream != null) doc.stream = String(req.body.stream).trim() || null;
    if (req.body.order != null) {
      const order = Number(req.body.order);
      if (!Number.isFinite(order)) return res.status(400).json({ error: 'order must be a number.' });
      doc.order = order;
    } else {
      doc.order = grade.value;
    }
    if (req.body.academicYearId) doc.academicYearId = req.body.academicYearId;
    if (req.body.homeroomTeacherId) {
      const teacher = await Admin.findOne({ _id: req.body.homeroomTeacherId, schoolId: req.schoolId });
      if (!teacher) return res.status(400).json({ error: 'That teacher is not in this school.' });
      doc.homeroomTeacherId = teacher._id;
    }

    const klass = await ClassModel.create(doc);
    logAudit({ schoolId: req.schoolId, actorType: 'admin', actorId: req.session.admin_id, action: 'class_create', targetType: 'class', targetId: String(klass._id), details: { gradeLevel: klass.gradeLevel, section: klass.section } });

    // Creating a class with a home-room teacher must also open an assignment
    // record, otherwise the class and the history disagree from day one.
    if (doc.homeroomTeacherId) {
      await HomeroomAssignment.create({
        schoolId: req.schoolId, adminId: doc.homeroomTeacherId, classId: klass._id,
        assignedBy: req.session.username || ''
      });
    }
    res.json({ class: klass });
  } catch (err) {
    if (isDuplicateKey(err)) return res.status(409).json({ error: 'A class with that grade and section already exists.' });
    res.status(500).json({ error: 'Server error' });
  }
});

router.put('/classes/:id', requireAcademicEdit, schoolOnly, async (req, res) => {
  try {
    const klass = await ClassModel.findOne({ _id: req.params.id, schoolId: req.schoolId });
    if (!klass) return res.status(404).json({ error: 'Not found' });

    // grade/section identify the class. Moving one is an identity change, not an
    // edit, so it is rejected here and must go through an explicit rename below.
    if (req.body.gradeLevel !== undefined || req.body.section !== undefined) {
      const grade = parseGrade(req.body.gradeLevel === undefined ? klass.gradeLevel : req.body.gradeLevel);
      if (grade.error) return res.status(400).json({ error: grade.error });
      const section = parseSection(req.body.section === undefined ? klass.section : req.body.section);
      if (section.error) return res.status(400).json({ error: section.error });
      return res.status(409).json({ error: 'Grade and section identify a class and cannot be edited. Create the new class and move students instead.' });
    }
    if (req.body.name != null) klass.name = String(req.body.name).trim();
    if (req.body.stream !== undefined) klass.stream = String(req.body.stream || '').trim() || null;
    if (req.body.order != null) {
      const order = Number(req.body.order);
      if (!Number.isFinite(order)) return res.status(400).json({ error: 'order must be a number.' });
      klass.order = order;
    }
    if (req.body.isActive !== undefined) klass.isActive = !!req.body.isActive;
    if (req.body.academicYearId !== undefined) klass.academicYearId = req.body.academicYearId || null;

    await klass.save();
    logAudit({ schoolId: req.schoolId, actorType: 'admin', actorId: req.session.admin_id, action: 'class_update', targetType: 'class', targetId: String(klass._id) });
    res.json({ class: klass });
  } catch (err) {
    if (isDuplicateKey(err)) return res.status(409).json({ error: 'A class with that grade and section already exists.' });
    res.status(500).json({ error: 'Server error' });
  }
});

// Retire rather than destroy: students, timetables and marks all reference a
// class, and a hard delete would silently orphan those references. Real deletion
// belongs to a later data-cleanup tool.
router.delete('/classes/:id', requireAcademicEdit, schoolOnly, async (req, res) => {
  try {
    const klass = await ClassModel.findOne({ _id: req.params.id, schoolId: req.schoolId });
    if (!klass) return res.status(404).json({ error: 'Not found' });

    // Refuse while the class is still in use, so a typo cannot retire a class that
    // students are sitting in.
    const { Student } = require('../models');
    const inUse = await Student.countDocuments({ schoolId: req.schoolId, classId: klass._id });
    if (inUse > 0) {
      return res.status(409).json({ error: `Cannot retire this class: ${inUse} student(s) are still assigned to it.` });
    }
    const openAssignment = await HomeroomAssignment.findOne({ schoolId: req.schoolId, classId: klass._id, endsOn: null });
    if (openAssignment) await HomeroomAssignment.deleteOne({ _id: openAssignment._id });

    klass.isActive = false;
    klass.homeroomTeacherId = null;
    await klass.save();
    logAudit({ schoolId: req.schoolId, actorType: 'admin', actorId: req.session.admin_id, action: 'class_retire', targetType: 'class', targetId: String(klass._id) });
    res.json({ ok: true });
  } catch (err) { console.error('[academic.js] class-structure', err); res.status(500).json({ error: 'Server error' }); }
});

// ---- Home-room assignments ----
// The assignment is a record, not a field. Reassigning closes the previous
// record with an end date so the history survives.

router.post('/classes/:id/homeroom', requireAcademicEdit, schoolOnly, async (req, res) => {
  try {
    const klass = await ClassModel.findOne({ _id: req.params.id, schoolId: req.schoolId });
    if (!klass) return res.status(404).json({ error: 'Not found' });

    const { adminId, reason, force } = req.body || {};
    if (!adminId) return res.status(400).json({ error: 'adminId is required.' });

    const teacher = await Admin.findOne({ _id: adminId, schoolId: req.schoolId });
    if (!teacher) return res.status(400).json({ error: 'That teacher is not in this school.' });

    // A teacher may hold only one open home-room assignment. Displacing them from
    // another class is a real consequence the caller should ask for, not one it
    // triggers by accident, so it is refused unless force is set. Either way the
    // displaced assignment is ended, never overwritten, so history survives.
    const otherOpen = await HomeroomAssignment.findOne({
      schoolId: req.schoolId, adminId: teacher._id, endsOn: null, classId: { $ne: klass._id }
    });
    if (otherOpen && !force) {
      const held = await ClassModel.findById(otherOpen.classId).select('gradeLevel section');
      return res.status(409).json({
        error: held
          ? `That teacher is already the home-room teacher of ${held.gradeLevel}${held.section}.`
          : 'That teacher already holds an open home-room assignment.',
        conflict: { classId: String(otherOpen.classId), assignmentId: String(otherOpen._id) }
      });
    }

    // Close whatever is currently open for this class.
    const open = await HomeroomAssignment.findOne({ schoolId: req.schoolId, classId: klass._id, endsOn: null });
    if (open) {
      if (String(open.adminId) === String(teacher._id)) {
        // Already assigned: report the current state instead of writing a
        // duplicate history entry.
        return res.json({ assignment: open, class: klass, unchanged: true });
      }
      open.endsOn = new Date();
      open.endedAt = new Date();
      open.endedBy = req.session.username || '';
      open.notes = reason ? String(reason) : open.notes;
      await open.save();
    }

    let displaced = null;
    if (otherOpen) {
      otherOpen.endsOn = new Date();
      otherOpen.endedAt = new Date();
      otherOpen.endedBy = req.session.username || '';
      otherOpen.notes = reason ? `Displaced to another class: ${reason}` : 'Reassigned to another class.';
      await otherOpen.save();
      displaced = otherOpen.classId;
      // The class that just lost its teacher must not keep claiming him.
      await ClassModel.updateOne({ _id: otherOpen.classId, schoolId: req.schoolId }, { $set: { homeroomTeacherId: null, updatedAt: new Date() } });
    }

    const assignment = await HomeroomAssignment.create({
      schoolId: req.schoolId,
      adminId: teacher._id,
      classId: klass._id,
      academicYearId: klass.academicYearId || null,
      assignedBy: req.session.username || '',
      notes: reason ? String(reason) : ''
    });

    klass.homeroomTeacherId = teacher._id;
    klass.updatedAt = new Date();
    await klass.save();

    // Mirror onto the staff account for the existing read paths.
    await Admin.updateOne(
      { _id: teacher._id },
      { $set: { homeroomGrade: klass.gradeLevel, homeroomSection: klass.section } }
    );

    logAudit({
      schoolId: req.schoolId, actorType: 'admin', actorId: req.session.admin_id,
      action: 'homeroom_assign', targetType: 'class', targetId: String(klass._id),
      details: { teacherId: String(teacher._id), previousClassId: displaced ? String(displaced) : null }
    });

    res.json({ assignment, class: klass });
  } catch (err) {
    if (isDuplicateKey(err)) return res.status(409).json({ error: 'That teacher already holds an open home-room assignment.' });
    res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/classes/:id/homeroom', requireAcademicEdit, schoolOnly, async (req, res) => {
  try {
    const klass = await ClassModel.findOne({ _id: req.params.id, schoolId: req.schoolId });
    if (!klass) return res.status(404).json({ error: 'Not found' });

    const open = await HomeroomAssignment.findOne({ schoolId: req.schoolId, classId: klass._id, endsOn: null });
    if (!open) return res.json({ ok: true, unchanged: true });

    open.endsOn = new Date();
    open.endedAt = new Date();
    open.endedBy = req.session.username || '';
    await open.save();

    await Admin.updateOne({ _id: open.adminId, schoolId: req.schoolId }, { $set: { homeroomGrade: null, homeroomSection: null } });
    klass.homeroomTeacherId = null;
    klass.updatedAt = new Date();
    await klass.save();

    logAudit({ schoolId: req.schoolId, actorType: 'admin', actorId: req.session.admin_id, action: 'homeroom_clear', targetType: 'class', targetId: String(klass._id) });
    res.json({ ok: true });
  } catch (err) { console.error('[academic.js] class-structure', err); res.status(500).json({ error: 'Server error' }); }
});

router.get('/classes/:id/homeroom-history', requireAdmin, schoolOnly, async (req, res) => {
  try {
    const klass = await ClassModel.findOne({ _id: req.params.id, schoolId: req.schoolId });
    if (!klass) return res.status(404).json({ error: 'Not found' });
    const assignments = await HomeroomAssignment.find({ schoolId: req.schoolId, classId: klass._id })
      .populate('adminId', 'fullName username')
      .sort({ createdAt: -1 });
    res.json({ assignments });
  } catch (err) { console.error('[academic.js] class-structure', err); res.status(500).json({ error: 'Server error' }); }
});

// ---- Classrooms ----

router.get('/classrooms', requireAdmin, schoolOnly, async (req, res) => {
  try {
    const filter = { schoolId: req.schoolId };
    if (!req.query.includeInactive) filter.isActive = true;
    if (req.query.kind) {
      if (!CLASSROOM_KINDS.includes(req.query.kind)) return res.status(400).json({ error: 'Unknown classroom kind.' });
      filter.kind = req.query.kind;
    }
    const classrooms = await Classroom.find(filter).sort({ name: 1 });
    res.json({ classrooms });
  } catch (err) { console.error('[academic.js] class-structure', err); res.status(500).json({ error: 'Server error' }); }
});

router.post('/classrooms', requireAcademicEdit, schoolOnly, async (req, res) => {
  try {
    const name = String(req.body.name || '').trim();
    if (!name) return res.status(400).json({ error: 'name is required.' });
    if (name.length > 80) return res.status(400).json({ error: 'name must be 80 characters or fewer.' });

    const doc = { schoolId: req.schoolId, name };
    if (req.body.code != null) doc.code = String(req.body.code).trim();
    if (req.body.capacity != null && req.body.capacity !== '') {
      const capacity = Number(req.body.capacity);
      if (!Number.isInteger(capacity) || capacity < 0) return res.status(400).json({ error: 'capacity must be a whole number of seats.' });
      doc.capacity = capacity;
    }
    if (req.body.kind != null && req.body.kind !== '') {
      if (!CLASSROOM_KINDS.includes(req.body.kind)) return res.status(400).json({ error: 'Unknown classroom kind.' });
      doc.kind = req.body.kind;
    }
    if (req.body.building != null) doc.building = String(req.body.building).trim();

    const room = await Classroom.create(doc);
    logAudit({ schoolId: req.schoolId, actorType: 'admin', actorId: req.session.admin_id, action: 'classroom_create', targetType: 'classroom', targetId: String(room._id) });
    res.json({ classroom: room });
  } catch (err) {
    if (isDuplicateKey(err)) return res.status(409).json({ error: 'A classroom with that name already exists.' });
    res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/classrooms/:id', requireAcademicEdit, schoolOnly, async (req, res) => {
  try {
    const room = await Classroom.findOne({ _id: req.params.id, schoolId: req.schoolId });
    if (!room) return res.status(404).json({ error: 'Not found' });
    room.isActive = false;
    await room.save();
    logAudit({ schoolId: req.schoolId, actorType: 'admin', actorId: req.session.admin_id, action: 'classroom_retire', targetType: 'classroom', targetId: String(room._id) });
    res.json({ ok: true });
  } catch (err) { console.error('[academic.js] class-structure', err); res.status(500).json({ error: 'Server error' }); }
});

// ---- Departments ----

router.get('/departments', requireAdmin, schoolOnly, async (req, res) => {
  try {
    const filter = { schoolId: req.schoolId };
    if (!req.query.includeInactive) filter.isActive = true;
    const departments = await Department.find(filter).populate('headId', 'fullName username').sort({ order: 1, name: 1 });
    res.json({ departments });
  } catch (err) { console.error('[academic.js] class-structure', err); res.status(500).json({ error: 'Server error' }); }
});

router.post('/departments', requireAcademicEdit, schoolOnly, async (req, res) => {
  try {
    const name = String(req.body.name || '').trim();
    if (!name) return res.status(400).json({ error: 'name is required.' });
    if (name.length > 80) return res.status(400).json({ error: 'name must be 80 characters or fewer.' });

    const doc = { schoolId: req.schoolId, name };
    if (req.body.code != null) doc.code = String(req.body.code).trim();
    if (req.body.description != null) doc.description = String(req.body.description).trim();
    if (req.body.order != null) {
      const order = Number(req.body.order);
      if (!Number.isFinite(order)) return res.status(400).json({ error: 'order must be a number.' });
      doc.order = order;
    }
    if (req.body.headId) {
      const head = await Admin.findOne({ _id: req.body.headId, schoolId: req.schoolId });
      if (!head) return res.status(400).json({ error: 'That staff member is not in this school.' });
      doc.headId = head._id;
    }

    const department = await Department.create(doc);
    logAudit({ schoolId: req.schoolId, actorType: 'admin', actorId: req.session.admin_id, action: 'department_create', targetType: 'department', targetId: String(department._id) });
    res.json({ department });
  } catch (err) {
    if (isDuplicateKey(err)) return res.status(409).json({ error: 'A department with that name already exists.' });
    res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/departments/:id', requireAcademicEdit, schoolOnly, async (req, res) => {
  try {
    const department = await Department.findOne({ _id: req.params.id, schoolId: req.schoolId });
    if (!department) return res.status(404).json({ error: 'Not found' });
    department.isActive = false;
    await department.save();
    logAudit({ schoolId: req.schoolId, actorType: 'admin', actorId: req.session.admin_id, action: 'department_retire', targetType: 'department', targetId: String(department._id) });
    res.json({ ok: true });
  } catch (err) { console.error('[academic.js] class-structure', err); res.status(500).json({ error: 'Server error' }); }
});

module.exports = router;