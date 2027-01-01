// Report cards & transcripts (item 15).
//
// services/reportCard.js knows how to freeze a student's year into a snapshot;
// this module is the HTTP surface around it:
//
//   /api/report-cards          staff — generate a class, review, comment, publish
//   /api/student/report-cards  the student's own published cards + transcript
//   /api/family/report-cards   a parent's children's published cards
//
// Publishing is the gate that matters: a draft is invisible to families, so
// regenerating numbers after a remark can never change what a family has
// already been shown. Regeneration deliberately preserves comments, status and
// the published timestamp for exactly that reason.
//
// The management workspace adds four read-only helpers (classes, overview,
// preview, export) and the explicit correction workflow for published cards.
// None of them calculates an academic value; every number comes from the frozen
// snapshot or from services/reportCard.js.

const express = require('express');
const {
  ReportCard, ReportCardPrintRequest, School, Class, Admin, Student, AcademicYear
} = require('../models');
const { requireAdmin, requireStudent, requireParent, isDirector, isAcademic } = require('../middleware/auth');
const {
  generateForClass,
  previewForClass,
  transcriptFor,
  applyPendingCorrection,
  discardPendingCorrection,
  MAX_REVISIONS
} = require('../services/reportCard');
const {
  normalizeTemplate,
  buildPresentation,
  verificationPayload,
  referenceToId
} = require('../services/reportPresentation');
const { logAudit } = require('../services/audit');

const staffRouter = express.Router();
const studentRouter = express.Router();
const parentRouter = express.Router();
// Public: a printed report's QR resolves here without a session. It returns the
// minimum needed to prove authenticity, never the academic record itself.
const verifyRouter = express.Router();

// Reading report cards is academic work: everything except the registrar's
// admissions-only duty (same rule as marks and exam papers).
function reportReaderOnly(req, res, next) {
  if (req.session.role === 'registrar' || req.session.role === 'cafeteria_manager') {
    return res.status(403).json({ error: 'Report cards are academic records; your role does not include them.' });
  }
  next();
}

// Generating, publishing and unpublishing are the academic coordinator's call.
// The director may read for oversight (and publish only if the coordinator has
// shared the page — the client hides the button), teachers only comment.
function reportPublisherOnly(req, res, next) {
  if (isAcademic(req.session) || isDirector(req.session)) return next();
  res.status(403).json({ error: 'Only the academic coordinator can generate or publish report cards.' });
}

function isObjectId(req, res) {
  if (!/^[a-f0-9]{24}$/i.test(String(req.params.id || ''))) {
    res.status(404).json({ error: 'Not found' });
    return false;
  }
  return true;
}

const MAX_GRADE = 12;
function classFilterFrom(body) {
  const grade = Number(body.grade);
  if (!Number.isInteger(grade) || grade < 1 || grade > MAX_GRADE) {
    return { error: 'Pick a grade between 1 and 12.' };
  }
  return {
    grade,
    section: body.section ? String(body.section).trim() : '',
    academicYear: body.academicYear ? String(body.academicYear).trim() : ''
  };
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// The filter the workspace and the export share. Status is validated against the
// two real lifecycle states so an unknown value cannot silently widen a query.
function listFilter(req) {
  const { grade, section, academicYear, status, q } = req.query;
  const filter = { schoolId: req.session.school_id };
  const gradeNumber = Number(grade);
  if (grade && Number.isInteger(gradeNumber)) filter.grade = gradeNumber;
  if (section) filter.section = String(section);
  // An explicit empty academicYear selects legacy cards that have no year; an
  // absent parameter means "every year" (the read-only All view). Keeping the
  // two apart is what stops a year-less filter from silently mixing years.
  if (Object.prototype.hasOwnProperty.call(req.query, 'academicYear')) {
    filter.academicYear = String(academicYear || '');
  }
  if (status === 'draft' || status === 'published') filter.status = status;
  if (q) {
    const safe = escapeRegex(String(q).trim());
    if (safe) {
      filter.$or = [
        { studentName: new RegExp(safe, 'i') },
        { studentId: new RegExp(safe, 'i') }
      ];
    }
  }
  return filter;
}

// "Needs attention" is defined once, on the server, from real stored data:
// blocking validation, recorded issues, or a proposed correction waiting for a
// decision. The UI never invents its own definition.
function cardNeedsAttention(card) {
  const v = card.validation || {};
  return (v.blocking || []).length > 0
    || (v.issues || []).length > 0
    || !!card.pendingSnapshotAt;
}

function cardAttentionReasons(card) {
  const v = card.validation || {};
  const reasons = [...(v.blocking || []), ...(v.issues || [])];
  if (card.pendingSnapshotAt) reasons.push('A regeneration produced different numbers; a correction is waiting for review.');
  return reasons;
}

// ---------- Presentation helpers ----------
//
// A report's official numbers are already frozen on the card; this block only
// decorates them for display (see services/reportPresentation.js). It never
// recomputes a grade, average, pass/fail or rank.

const SCHOOL_PUBLIC_FIELDS = 'name address region contactEmail contactPhone logo reportCardTemplate';

function verifyBase(req) {
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  const host = req.get('host');
  return host ? `${proto}://${host}` : '';
}

// The class adviser is the home-room teacher of the student's class, matching
// how the school models a "class" (grade + section).
async function adviserNameFor(schoolId, grade, section) {
  if (!grade) return '';
  const klass = await Class.findOne({ schoolId, gradeLevel: grade, section: section || '' }).select('homeroomTeacherId').lean();
  if (!klass || !klass.homeroomTeacherId) return '';
  const admin = await Admin.findById(klass.homeroomTeacherId).select('fullName username').lean();
  return admin ? (admin.fullName || admin.username || '') : '';
}

async function presentationFor(req, card, { school, includeQr = false, cache = null } = {}) {
  const schoolId = req.session.school_id;
  const schoolDoc = school || await School.findById(schoolId).select(SCHOOL_PUBLIC_FIELDS).lean();
  const key = `${card.grade}|${card.section || ''}`;
  let adviserName;
  if (cache) {
    if (!cache.has(key)) cache.set(key, await adviserNameFor(schoolId, card.grade, card.section || ''));
    adviserName = cache.get(key);
  } else {
    adviserName = await adviserNameFor(schoolId, card.grade, card.section || '');
  }
  return buildPresentation({
    card: card.toObject ? card.toObject() : card,
    school: schoolDoc || {},
    adviserName,
    template: (schoolDoc && schoolDoc.reportCardTemplate) || {},
    verifyBaseUrl: verifyBase(req),
    includeQr
  });
}

// Attach a presentation to every card in a list. The school and the adviser
// lookups are memoised so a class of thirty does not re-query for each row.
async function withPresentations(req, cards, { includeQr = false } = {}) {
  const school = await School.findById(req.session.school_id).select(SCHOOL_PUBLIC_FIELDS).lean();
  const cache = new Map();
  const out = [];
  for (const card of cards) {
    const plain = card.toObject ? card.toObject() : card;
    out.push({ ...plain, presentation: await presentationFor(req, card, { school, includeQr, cache }) });
  }
  return out;
}

// ---------- Workspace reads ----------

// The real grades/sections and academic years the school has, derived from the
// students who would actually receive a card. Replaces the old hard-coded
// 1..12 list and free-text section box.
staffRouter.get('/classes', requireAdmin, reportReaderOnly, async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const students = await Student.find({ schoolId }).select('grade section academicYear').lean();
    const byGrade = new Map();
    for (const s of students) {
      const grade = Number(s.grade);
      if (!Number.isInteger(grade)) continue;
      if (!byGrade.has(grade)) byGrade.set(grade, { grade, sections: new Map(), students: 0 });
      const entry = byGrade.get(grade);
      entry.students++;
      const section = String(s.section || '').trim();
      if (section) entry.sections.set(section, (entry.sections.get(section) || 0) + 1);
    }
    const grades = [...byGrade.values()]
      .sort((a, b) => a.grade - b.grade)
      .map(g => ({
        grade: g.grade,
        students: g.students,
        sections: [...g.sections.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([section, count]) => ({ section, students: count }))
      }));

    const configured = await AcademicYear.find({ schoolId }).select('name isCurrent').sort({ isCurrent: -1, startDate: -1 }).lean();
    const cardYears = await ReportCard.distinct('academicYear', { schoolId, academicYear: { $nin: ['', null] } });
    const studentYears = [...new Set(students.map(s => s.academicYear).filter(Boolean))];
    const academicYears = [...new Set([
      ...configured.map(y => y.name),
      ...cardYears,
      ...studentYears
    ].filter(Boolean))].sort().reverse();
    // Legacy cards with no year are a real, selectable scope of their own.
    const hasBlankYear = !!(await ReportCard.exists({ schoolId, academicYear: '' }));

    const current = configured.find(y => y.isCurrent);
    res.json({
      grades,
      academicYears,
      hasBlankYear: hasBlankYear || academicYears.length === 0,
      currentAcademicYear: current ? current.name : (academicYears[0] || '')
    });
  } catch (err) {
    console.error('[reportCards]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Compact, honest counts for the overview strip. Always describes the whole
// selected class/year, not the currently filtered table — filtering the table to
// "drafts" must not make Published read zero.
staffRouter.get('/overview', requireAdmin, reportReaderOnly, async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const parsedGrade = Number(req.query.grade);
    const grade = req.query.grade && Number.isInteger(parsedGrade) ? parsedGrade : null;
    const section = req.query.section ? String(req.query.section) : '';
    const yearProvided = Object.prototype.hasOwnProperty.call(req.query, 'academicYear');
    const academicYear = yearProvided ? String(req.query.academicYear || '') : '';

    const cardFilter = { schoolId };
    if (grade) cardFilter.grade = grade;
    if (section) cardFilter.section = section;
    if (yearProvided) cardFilter.academicYear = academicYear;

    const studentFilter = { schoolId };
    if (grade) studentFilter.grade = grade;
    if (section) studentFilter.section = section;

    const [cards, students] = await Promise.all([
      ReportCard.find(cardFilter)
        .select('status validation pendingSnapshotAt publishedAt studentId')
        .lean(),
      Student.countDocuments(studentFilter)
    ]);

    const published = cards.filter(c => c.status === 'published').length;
    const drafts = cards.filter(c => c.status === 'draft').length;
    const ready = cards.filter(c => {
      if (c.status !== 'draft' || c.pendingSnapshotAt) return false;
      const v = c.validation || {};
      return (v.blocking || []).length === 0 && (v.issues || []).length === 0;
    }).length;
    const needsAttention = cards.filter(cardNeedsAttention).length;
    const blocked = cards.filter(c => ((c.validation || {}).blocking || []).length > 0).length;
    const pendingCorrections = cards.filter(c => !!c.pendingSnapshotAt).length;
    const withCards = cards.length;
    const notGenerated = Math.max(0, students - withCards);
    const progressPct = students > 0 ? Math.min(100, Math.round((withCards / students) * 100)) : 0;

    res.json({
      scope: { grade: grade || null, section, academicYear },
      students,
      withCards,
      notGenerated,
      drafts,
      ready,
      published,
      needsAttention,
      blocked,
      pendingCorrections,
      progressPct,
      progressText: students > 0
        ? `${withCards} of ${students} eligible student${students === 1 ? '' : 's'} have report cards.`
        : 'No eligible students in this class yet.'
    });
  } catch (err) {
    console.error('[reportCards]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Dry run of a class generation: exactly what generateForClass would do, with
// per-student blocking issues and no writes. Drives steps 2 and 3 of the wizard.
staffRouter.get('/preview', requireAdmin, reportReaderOnly, async (req, res) => {
  try {
    const parsed = classFilterFrom(req.query || {});
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const out = await previewForClass({
      schoolId: req.session.school_id,
      grade: parsed.grade,
      section: parsed.section,
      academicYear: parsed.academicYear
    });
    res.json(out);
  } catch (err) {
    console.error('[reportCards]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Freeze a class's current numbers into draft report cards. `dryRun` is
// supported so a caller can reuse the same code path for a final confirmation.
staffRouter.post('/generate', requireAdmin, reportReaderOnly, reportPublisherOnly, async (req, res) => {
  try {
    const parsed = classFilterFrom(req.body || {});
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const out = await generateForClass({
      schoolId: req.session.school_id,
      grade: parsed.grade,
      section: parsed.section,
      academicYear: parsed.academicYear,
      dryRun: !!(req.body || {}).dryRun,
      actor: { id: req.session.admin_id, name: req.session.name || req.session.fullName || '' }
    });
    if (!out.dryRun) {
      await logAudit({
        schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
        action: 'report_card_generate', targetType: 'class',
        targetId: `${parsed.grade}${parsed.section ? `-${parsed.section}` : ''}`,
        details: {
          academicYear: parsed.academicYear,
          generated: out.generated,
          created: out.created,
          updated: out.updated,
          unchanged: out.unchanged,
          skipped: out.skipped,
          pendingCorrections: out.pendingCorrections,
          failures: out.failures.length
        }
      });
    }
    res.json(out);
  } catch (err) {
    console.error('[reportCards]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Inventory CSV. Respects every current filter, exports only the snapshot
// inventory (no comments, no full subject table), and never reaches outside the
// caller's school.
staffRouter.get('/export', requireAdmin, reportReaderOnly, async (req, res) => {
  try {
    const filter = listFilter(req);
    const cards = await ReportCard.find(filter)
      .sort({ grade: 1, section: 1, studentName: 1 })
      .limit(2000)
      .lean();

    const header = [
      'Student', 'Student ID', 'Grade', 'Section', 'Academic year', 'Status', 'Revision',
      'Total average', 'Decisive average', 'Evaluation average', 'Rank', 'Result',
      'Attendance rate', 'Last generated', 'Needs attention', 'Issues'
    ];
    const cell = (value) => {
      if (value === null || value === undefined) return '';
      const text = String(value);
      return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const rows = cards.map(c => [
      c.studentName, c.studentId, c.grade, c.section, c.academicYear,
      c.status === 'published' ? 'Published' : (c.publishedAt ? 'Unpublished' : 'Draft'),
      c.revision || 1,
      c.overallAverage, c.eesAverage, c.evaluationAverage, c.rank, c.result,
      c.attendance && c.attendance.rate !== null ? `${c.attendance.rate}%` : '',
      c.lastGeneratedAt || c.updatedAt || c.createdAt,
      cardNeedsAttention(c) ? 'Yes' : 'No',
      cardAttentionReasons(c).join(' ')
    ].map(cell).join(','));

    const csv = `\uFEFF${header.join(',')}\r\n${rows.join('\r\n')}\r\n`;
    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="report-card-inventory-${stamp}.csv"`);
    res.send(csv);
  } catch (err) {
    console.error('[reportCards]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// List snapshots. With `includeMissing=1` and a grade selected, students who are
// eligible but have no card yet are returned as `status: 'not_generated'` rows,
// so the workspace can show the whole class rather than only what exists.
staffRouter.get('/', requireAdmin, reportReaderOnly, async (req, res) => {
  try {
    const filter = listFilter(req);
    const page = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(500, Math.max(1, Number(req.query.pageSize) || 500));

    const cards = await (String(req.query.includeMissing || '') === '1'
      ? ReportCard.find(filter).sort({ grade: 1, section: 1, studentName: 1 }).limit(2000)
      : ReportCard.find(filter)
        .sort({ grade: 1, section: 1, studentName: 1 })
        .limit(pageSize)
        .skip((page - 1) * pageSize)
    ).lean();

    let rows = cards.map(c => ({
      ...c,
      needsAttention: cardNeedsAttention(c),
      attentionReasons: cardAttentionReasons(c)
    }));

    if (String(req.query.includeMissing || '') === '1' && filter.grade && !filter.status) {
      const studentFilter = { schoolId: req.session.school_id, grade: filter.grade };
      if (filter.section) studentFilter.section = filter.section;
      if (req.query.q) {
        const safe = escapeRegex(String(req.query.q).trim());
        if (safe) {
          studentFilter.$or = [
            { firstName: new RegExp(safe, 'i') },
            { lastName: new RegExp(safe, 'i') },
            { studentId: new RegExp(safe, 'i') }
          ];
        }
      }
      const students = await Student.find(studentFilter)
        .select('studentId firstName lastName grade section stream academicYear profileImage')
        .lean();
      const have = new Set(cards.map(c => c.studentId));
      const missing = students
        .filter(s => !have.has(s.studentId))
        .map(s => ({
          _id: null,
          studentId: s.studentId,
          studentName: [s.firstName, s.lastName].filter(Boolean).join(' ') || s.studentId,
          grade: s.grade,
          section: s.section || '',
          stream: s.stream || '',
          academicYear: (filter.academicYear ? String(filter.academicYear) : s.academicYear) || '',
          status: 'not_generated',
          missing: true,
          profileImage: s.profileImage || '',
          needsAttention: false,
          attentionReasons: ['No report card has been generated for this academic year.']
        }));
      rows = rows.concat(missing).sort((a, b) => (
        (Number(a.grade) - Number(b.grade))
        || String(a.section || '').localeCompare(String(b.section || ''))
        || String(a.studentName || '').localeCompare(String(b.studentName || ''))
      ));

      // The overview counts the roster, so the total is the roster size rather
      // than the page of cards.
      const total = rows.length;
      return res.json({ cards: rows, total, page: 1, pageSize: rows.length });
    }

    const total = await ReportCard.countDocuments(filter);
    res.json({ cards: rows, total, page, pageSize });
  } catch (err) {
    console.error('[reportCards]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// What the printout looks like for this school. One document per school, so
// the first read creates it lazily and later reads just return it.
staffRouter.get('/template', requireAdmin, reportReaderOnly, async (req, res) => {
  try {
    const school = await School.findById(req.session.school_id).select('name reportCardTemplate logo');
    res.json({
      template: normalizeTemplate(school?.reportCardTemplate),
      schoolName: school?.name || '',
      logo: school?.logo || ''
    });
  } catch (err) {
    console.error('[reportCards]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

staffRouter.put('/template', requireAdmin, reportPublisherOnly, async (req, res) => {
  try {
    const template = normalizeTemplate(req.body || {});
    await School.updateOne({ _id: req.session.school_id }, { $set: { reportCardTemplate: template } });
    await logAudit({
      schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
      action: 'report_card_template_update', targetType: 'school',
      targetId: String(req.session.school_id),
      details: { paperSize: template.paperSize, orientation: template.orientation, margin: template.margin }
    });
    res.json({ template });
  } catch (err) {
    console.error('[reportCards]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Print requests (item 5) ----------
//
// Printing is a privilege: the academic coordinator and the director print
// directly, everyone else files a request that one of those two must approve.
// The row itself is the audit trail — who asked, who said yes, who printed.

function canApprovePrints(session) {
  return isAcademic(session) || isDirector(session);
}

// Registered before GET /:id so 'print-requests' is not read as a card id.
staffRouter.get('/print-requests', requireAdmin, reportReaderOnly, async (req, res) => {
  try {
    const filter = { schoolId: req.session.school_id };
    if (!canApprovePrints(req.session)) filter.requesterId = String(req.session.admin_id);
    const status = String(req.query.status || '');
    if (['pending', 'approved', 'rejected'].includes(status)) filter.status = status;
    if (req.query.q) {
      const safe = escapeRegex(String(req.query.q).trim());
      if (safe) {
        filter.$or = [
          { requesterName: new RegExp(safe, 'i') },
          { reason: new RegExp(safe, 'i') }
        ];
      }
    }
    const requests = await ReportCardPrintRequest.find(filter)
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();

    // Attach the card the request is about so the workspace can show the
    // student, year and whether the record is published — without a second
    // request per row from the browser.
    const cardIds = requests.map(r => r.cardId).filter(Boolean);
    const cards = cardIds.length
      ? await ReportCard.find({ _id: { $in: cardIds }, schoolId: req.session.school_id })
        .select('studentName studentId grade section academicYear status publishedAt')
        .lean()
      : [];
    const byId = new Map(cards.map(c => [String(c._id), c]));

    const enriched = requests.map(r => {
      const card = r.cardId ? byId.get(String(r.cardId)) : null;
      return {
        ...r,
        card: card ? {
          _id: card._id,
          studentName: card.studentName,
          studentId: card.studentId,
          grade: card.grade,
          section: card.section,
          academicYear: card.academicYear,
          status: card.status
        } : null,
        // Generation, publication and paper fulfilment are three different
        // events; the row reports each one separately instead of one "done".
        stage: r.printedAt ? 'printed' : r.status
      };
    });

    res.json({ requests: enriched, canApprove: canApprovePrints(req.session) });
  } catch (err) {
    console.error('[reportCards]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

staffRouter.post('/print-request', requireAdmin, reportReaderOnly, async (req, res) => {
  try {
    const body = req.body || {};
    let cardId = null;
    let scope = 'class';
    if (body.cardId) {
      if (!/^[a-f0-9]{24}$/i.test(String(body.cardId))) return res.status(400).json({ error: 'Bad card id.' });
      const card = await ReportCard.findOne({ _id: body.cardId, schoolId: req.session.school_id });
      if (!card) return res.status(404).json({ error: 'Not found' });
      cardId = card._id;
      scope = 'card';
    } else {
      const parsed = classFilterFrom(body);
      if (parsed.error) return res.status(400).json({ error: parsed.error });
      body.grade = parsed.grade;
      body.section = parsed.section;
      body.academicYear = parsed.academicYear;
    }

    const request = await ReportCardPrintRequest.create({
      schoolId: req.session.school_id,
      requesterId: String(req.session.admin_id),
      requesterName: String(req.session.name || req.session.fullName || ''),
      requesterRole: String(req.session.role || ''),
      cardId,
      scope,
      grade: scope === 'class' ? Number(body.grade) : null,
      section: scope === 'class' ? String(body.section || '') : '',
      academicYear: scope === 'class' ? String(body.academicYear || '') : '',
      reason: String(body.reason || '').slice(0, 400)
    });
    await logAudit({
      schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
      action: 'report_card_print_request', targetType: 'report_card_print_request',
      targetId: String(request._id), details: { scope, reason: request.reason }
    });
    res.status(201).json({ request });
  } catch (err) {
    console.error('[reportCards]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

staffRouter.post('/print-requests/:id/decide', requireAdmin, reportReaderOnly, reportPublisherOnly, async (req, res) => {
  try {
    if (!isObjectId(req, res)) return;
    const decision = (req.body || {}).decision;
    if (decision !== 'approved' && decision !== 'rejected') {
      return res.status(400).json({ error: 'Decision must be approved or rejected.' });
    }
    const request = await ReportCardPrintRequest.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!request) return res.status(404).json({ error: 'Not found' });
    if (request.status !== 'pending') return res.status(409).json({ error: 'This request was already decided.' });
    request.status = decision;
    request.decidedById = String(req.session.admin_id);
    request.decidedByName = String(req.session.name || req.session.fullName || '');
    request.decisionNotes = String((req.body || {}).notes || '').slice(0, 400);
    request.decidedAt = new Date();
    await request.save();
    await logAudit({
      schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
      action: `report_card_print_${decision}`, targetType: 'report_card_print_request',
      targetId: String(request._id), details: { requester: request.requesterName, scope: request.scope }
    });
    res.json({ request });
  } catch (err) {
    console.error('[reportCards]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Stamped when paper actually leaves the printer: the requester once their
// request is approved, or an approver at any time for their own copy.
staffRouter.post('/print-requests/:id/print', requireAdmin, reportReaderOnly, async (req, res) => {
  try {
    if (!isObjectId(req, res)) return;
    const request = await ReportCardPrintRequest.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!request) return res.status(404).json({ error: 'Not found' });
    const mine = request.requesterId === String(req.session.admin_id);
    if (!(canApprovePrints(req.session) || (mine && request.status === 'approved'))) {
      return res.status(403).json({ error: 'This print request is not approved yet.' });
    }
    request.printedAt = new Date();
    request.printedBy = String(req.session.admin_id);
    await request.save();
    await logAudit({
      schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
      action: 'report_card_print', targetType: 'report_card_print_request',
      targetId: String(request._id), details: { scope: request.scope, requester: request.requesterName }
    });
    res.json({ request });
  } catch (err) {
    console.error('[reportCards]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Single card ----------

staffRouter.get('/:id/revisions', requireAdmin, reportReaderOnly, async (req, res) => {
  try {
    if (!isObjectId(req, res)) return;
    const card = await ReportCard.findOne({ _id: req.params.id, schoolId: req.session.school_id }).lean();
    if (!card) return res.status(404).json({ error: 'Not found' });
    res.json({
      card: {
        _id: card._id,
        studentName: card.studentName,
        studentId: card.studentId,
        grade: card.grade,
        section: card.section,
        academicYear: card.academicYear,
        status: card.status,
        revision: card.revision || 1
      },
      current: {
        subjects: card.subjects || [],
        overallAverage: card.overallAverage ?? null,
        eesAverage: card.eesAverage ?? null,
        evaluationAverage: card.evaluationAverage ?? null,
        rank: card.rank ?? null,
        result: card.result || '',
        attendance: card.attendance || null
      },
      pending: card.pendingSnapshot
        ? {
          snapshot: card.pendingSnapshot,
          summary: card.pendingSummary || [],
          at: card.pendingSnapshotAt || null,
          byName: card.pendingSnapshotByName || ''
        }
        : null,
      revisions: (card.revisions || []).slice(0, MAX_REVISIONS)
    });
  } catch (err) {
    console.error('[reportCards]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

staffRouter.post('/:id/apply-pending', requireAdmin, reportReaderOnly, reportPublisherOnly, async (req, res) => {
  try {
    if (!isObjectId(req, res)) return;
    const out = await applyPendingCorrection({
      schoolId: req.session.school_id,
      cardId: req.params.id,
      actor: { id: req.session.admin_id, name: req.session.name || req.session.fullName || '' },
      reason: String((req.body || {}).reason || '').slice(0, 300)
    });
    if (!out.ok) return res.status(out.status || 400).json({ error: out.error });
    await logAudit({
      schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
      action: 'report_card_correction_applied', targetType: 'report_card', targetId: String(req.params.id),
      details: { studentId: out.card.studentId, revision: out.card.revision, changes: out.changes }
    });
    res.json({ card: out.card, changes: out.changes });
  } catch (err) {
    console.error('[reportCards]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

staffRouter.post('/:id/discard-pending', requireAdmin, reportReaderOnly, reportPublisherOnly, async (req, res) => {
  try {
    if (!isObjectId(req, res)) return;
    const out = await discardPendingCorrection({ schoolId: req.session.school_id, cardId: req.params.id });
    if (!out.ok) return res.status(out.status || 400).json({ error: out.error });
    await logAudit({
      schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
      action: 'report_card_correction_discarded', targetType: 'report_card', targetId: String(req.params.id),
      details: {}
    });
    res.json({ ok: true });
  } catch (err) {
    console.error('[reportCards]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

staffRouter.get('/:id', requireAdmin, reportReaderOnly, async (req, res) => {
  try {
    if (!isObjectId(req, res)) return;
    const card = await ReportCard.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!card) return res.status(404).json({ error: 'Not found' });
    const presentation = await presentationFor(req, card, { includeQr: true });
    res.json({
      card,
      presentation,
      attentionReasons: cardAttentionReasons(card),
      pendingSnapshot: card.pendingSnapshot || null,
      pendingSummary: card.pendingSummary || []
    });
  } catch (err) {
    console.error('[reportCards]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Class teacher comment, principal comment, awards, extracurricular. Numbers
// are never accepted from the client: they only move when the class is
// regenerated from the marks themselves.
staffRouter.patch('/:id', requireAdmin, reportReaderOnly, async (req, res) => {
  try {
    if (!isObjectId(req, res)) return;
    const card = await ReportCard.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!card) return res.status(404).json({ error: 'Not found' });
    const body = req.body || {};
    if (body.classTeacherComment !== undefined) card.classTeacherComment = String(body.classTeacherComment).slice(0, 800);
    if (body.principalComment !== undefined) card.principalComment = String(body.principalComment).slice(0, 800);
    if (body.extracurricular !== undefined) card.extracurricular = String(body.extracurricular).slice(0, 600);
    if (body.awards !== undefined) card.awards = String(body.awards).slice(0, 600);
    if (Array.isArray(body.subjectTeacherComments)) {
      card.subjectTeacherComments = body.subjectTeacherComments.slice(0, 40).map(c => ({
        subjectId: /^[a-f0-9]{24}$/i.test(String((c || {}).subjectId || '')) ? c.subjectId : null,
        subjectName: String((c || {}).subjectName || '').slice(0, 120),
        comment: String((c || {}).comment || '').slice(0, 800),
        authorId: String(req.session.admin_id || ''),
        authorName: String((req.admin && req.admin.fullName) || req.session.name || req.session.fullName || ''),
        updatedAt: new Date()
      }));
    }
    card.updatedAt = new Date();
    await card.save();
    res.json({ card });
  } catch (err) {
    console.error('[reportCards]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

async function setStatus(req, res, status) {
  if (!isObjectId(req, res)) return;
  const card = await ReportCard.findOne({ _id: req.params.id, schoolId: req.session.school_id });
  if (!card) return res.status(404).json({ error: 'Not found' });
  if (status === 'published') {
    const blocking = (card.validation && card.validation.blocking) || [];
    if (blocking.length) {
      return res.status(409).json({
        error: `This report card cannot be published yet: ${blocking[0]}`,
        blocking
      });
    }
  }
  const already = card.status === status;
  card.status = status;
  if (status === 'published') {
    card.publishedBy = card.publishedBy || String(req.session.admin_id);
    card.publishedByName = card.publishedByName || String(req.session.name || req.session.fullName || '');
    card.publishedAt = card.publishedAt || new Date();
  }
  card.updatedAt = new Date();
  await card.save();
  await logAudit({
    schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
    action: `report_card_${status}`, targetType: 'report_card', targetId: String(card._id),
    details: { studentId: card.studentId, academicYear: card.academicYear, alreadyInState: already }
  });
  res.json({ card, alreadyInState: already });
}

staffRouter.post('/:id/publish', requireAdmin, reportReaderOnly, reportPublisherOnly, async (req, res) => {
  try { await setStatus(req, res, 'published'); } catch (err) {
    console.error('[reportCards]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

staffRouter.post('/:id/unpublish', requireAdmin, reportReaderOnly, reportPublisherOnly, async (req, res) => {
  try { await setStatus(req, res, 'draft'); } catch (err) {
    console.error('[reportCards]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Publish (or unpublish) a whole class in one action — the alternative is
// clicking through thirty cards at the end of a term. Publication is scoped to
// one grade/section/year, is idempotent, reports what it skipped, and never
// deletes or rewrites a snapshot.
staffRouter.post('/publish-class', requireAdmin, reportReaderOnly, reportPublisherOnly, async (req, res) => {
  try {
    const parsed = classFilterFrom(req.body || {});
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const publish = req.body.status !== 'unpublish';
    const scope = {
      schoolId: req.session.school_id,
      grade: parsed.grade
    };
    if (parsed.section) scope.section = parsed.section;
    // Always pin the publication to exactly one academic year. Omitting the
    // year would otherwise publish every year of that grade at once; an empty
    // year means the legacy year-less snapshots and nothing else.
    scope.academicYear = parsed.academicYear;

    const cards = await ReportCard.find(scope).select('status validation pendingSnapshotAt').lean();
    const studentFilter = { schoolId: req.session.school_id, grade: parsed.grade };
    if (parsed.section) studentFilter.section = parsed.section;
    const eligible = await Student.countDocuments(studentFilter);

    let modified = 0;
    let alreadyInState = 0;
    let blocked = 0;
    let skipped = 0;

    if (publish) {
      const drafts = cards.filter(c => c.status === 'draft');
      alreadyInState = cards.length - drafts.length;
      const publishable = [];
      for (const c of drafts) {
        if (((c.validation || {}).blocking || []).length) blocked++;
        else publishable.push(c._id);
      }
      if (publishable.length) {
        const out = await ReportCard.updateMany(
          { _id: { $in: publishable }, schoolId: req.session.school_id, status: 'draft' },
          {
            $set: {
              status: 'published',
              publishedBy: String(req.session.admin_id),
              publishedByName: String(req.session.name || req.session.fullName || ''),
              updatedAt: new Date()
            }
          }
        );
        modified = out.modifiedCount;
        // Stamp the moment the family first became able to see each card, but only
        // for cards that have never been published before: a republish after a
        // remark must not rewrite the original date.
        await ReportCard.updateMany(
          { _id: { $in: publishable }, schoolId: req.session.school_id, status: 'published', publishedAt: null },
          { $set: { publishedAt: new Date() } }
        );
      }
      skipped = blocked;
    } else {
      const published = cards.filter(c => c.status === 'published');
      alreadyInState = cards.length - published.length;
      const ids = published.map(c => c._id);
      if (ids.length) {
        const out = await ReportCard.updateMany(
          { _id: { $in: ids }, schoolId: req.session.school_id, status: 'published' },
          { $set: { status: 'draft', updatedAt: new Date() } }
        );
        modified = out.modifiedCount;
      }
    }

    const withoutCards = Math.max(0, eligible - cards.length);
    await logAudit({
      schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
      action: publish ? 'report_card_publish' : 'report_card_unpublish', targetType: 'class',
      targetId: `${parsed.grade}${parsed.section ? `-${parsed.section}` : ''}`,
      details: {
        academicYear: parsed.academicYear,
        modified,
        alreadyInState,
        blocked,
        withoutCards
      }
    });
    res.json({
      modified,
      published: publish ? modified : 0,
      unpublished: publish ? 0 : modified,
      alreadyInState,
      blocked,
      skipped,
      withoutCards,
      eligibleStudents: eligible,
      cardsInScope: cards.length,
      status: publish ? 'published' : 'draft',
      academicYear: parsed.academicYear,
      grade: parsed.grade,
      section: parsed.section
    });
  } catch (err) {
    console.error('[reportCards]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Student ----------

studentRouter.get('/transcript', requireStudent, async (req, res) => {
  try {
    const cards = await transcriptFor(req.session.school_id, req.session.student_id);
    res.json({ cards });
  } catch (err) {
    console.error('[reportCards]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

studentRouter.get('/', requireStudent, async (req, res) => {
  try {
    const cards = await ReportCard.find({
      schoolId: req.session.school_id,
      studentId: req.session.student_id,
      status: 'published'
    }).sort({ academicYear: -1 });
    const hasDrafts = await ReportCard.exists({
      schoolId: req.session.school_id,
      studentId: req.session.student_id,
      status: 'draft'
    });
    res.json({ cards: await withPresentations(req, cards, { includeQr: true }), hasDrafts: !!hasDrafts });
  } catch (err) {
    console.error('[reportCards]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

studentRouter.get('/:id', requireStudent, async (req, res) => {
  try {
    if (!isObjectId(req, res)) return;
    const card = await ReportCard.findOne({
      _id: req.params.id,
      schoolId: req.session.school_id,
      studentId: req.session.student_id,
      status: 'published'
    });
    if (!card) return res.status(404).json({ error: 'Not found' });
    const presentation = await presentationFor(req, card, { includeQr: true });
    res.json({ card, presentation });
  } catch (err) {
    console.error('[reportCards]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Parent ----------

parentRouter.get('/', requireParent, async (req, res) => {
  try {
    const childIds = (req.parent.studentIds || []);
    if (childIds.length === 0) return res.json({ cards: [] });
    const filter = {
      schoolId: req.session.school_id,
      studentId: { $in: childIds },
      status: 'published'
    };
    if (req.query.studentId) {
      // Only a child of this family can be selected.
      if (!childIds.includes(String(req.query.studentId))) {
        return res.status(403).json({ error: 'Forbidden.' });
      }
      filter.studentId = String(req.query.studentId);
    }
    const cards = await ReportCard.find(filter).sort({ academicYear: -1, studentName: 1 });
    res.json({ cards: await withPresentations(req, cards, { includeQr: true }) });
  } catch (err) {
    console.error('[reportCards]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

parentRouter.get('/:id', requireParent, async (req, res) => {
  try {
    if (!isObjectId(req, res)) return;
    const card = await ReportCard.findOne({ _id: req.params.id, schoolId: req.session.school_id, status: 'published' });
    if (!card) return res.status(404).json({ error: 'Not found' });
    if (!(req.parent.studentIds || []).includes(String(card.studentId))) {
      return res.status(403).json({ error: 'Forbidden.' });
    }
    const presentation = await presentationFor(req, card, { includeQr: true });
    res.json({ card, presentation });
  } catch (err) {
    console.error('[reportCards]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Public verification ----------
//
// Resolves a report reference printed on the document. It deliberately reveals
// nothing beyond what an authentic copy already shows. A reference only exists
// for a published card, so an unpublished or forged reference reports invalid.
verifyRouter.get('/:ref', async (req, res) => {
  try {
    const id = referenceToId(req.params.ref);
    if (!id) return res.status(404).json({ valid: false, official: false, error: 'Unknown report reference.' });
    const card = await ReportCard.findById(id).lean();
    if (!card) return res.status(404).json({ valid: false, official: false, error: 'Unknown report reference.' });
    if (card.status !== 'published') {
      return res.json({ valid: false, official: false, reference: `RC-${id.toUpperCase()}`, status: card.status });
    }
    const school = await School.findById(card.schoolId).select('name').lean();
    res.json(verificationPayload(card, school || {}));
  } catch (err) {
    console.error('[reportCards]', req.method, req.originalUrl, err);
    res.status(500).json({ valid: false, error: 'Server error' });
  }
});

module.exports = { staffRouter, studentRouter, parentRouter, verifyRouter };
