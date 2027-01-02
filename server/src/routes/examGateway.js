// Exam gateway (item 18) — one locked door that opens onto cross-school exam
// generation.
//
// Creating an exam normally means being inside one school: the school id comes
// from your own session and the paper belongs to your own students. A platform
// director, though, has to be able to lay the same paper across a whole region
// at once — pick the schools, the grade, the subjects and the weight, and have
// one exam shell appear in every chosen school for its own staff to fill in.
//
// That power sits behind a second credential: the director re-enters their own
// password, the server hands back a 15-minute httpOnly cookie scoped to this
// router, and every generation call checks it. A stolen admin session alone
// cannot reach it, and walking away from the desk locks it again.

const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Admin, School, Student, Subject, Exam, ExamQuestion, QuestionBank } = require('../models');
const { requireAdmin, JWT_SECRET } = require('../middleware/auth');
const { logAudit } = require('../services/audit');
const { authCookieOptions } = require('../config/cookies');

const router = express.Router();

const COOKIE_NAME = 'exam_gateway';
const TTL_SECONDS = 15 * 60;
// One generation may touch many schools; the cap keeps a typo in "select all"
// from creating hundreds of shells nobody can staff.
const MAX_SCHOOLS = 50;
const MAX_SUBJECTS = 12;
// How many shared bank questions to drop into a generated paper.
const MAX_SHARED_QUESTIONS = 40;

// Cross-school exam generation is a flagged capability, not a role: only an
// account the platform marked as a higher-exam creator (e.g. a district/regional
// exam office) may lay a paper into other schools. An ordinary school director
// must never be able to push an exam into someone else's school, so the role
// check is deliberately NOT enough here.
function directorOnly(req, res, next) {
  if (req.session.higherExamCreator !== true) {
    return res.status(403).json({ error: 'The exam gateway is for the higher exam creator account only.' });
  }
  next();
}

// Signed by us, checked on every call under /exam-gateway, and bound to the
// admin who unlocked it so the cookie is useless in anyone else's browser.
function unlocked(req, res, next) {
  const token = req.cookies && req.cookies[COOKIE_NAME];
  if (!token) return res.status(403).json({ error: 'gateway_locked', code: 'gateway_locked' });
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    if (!payload.gateway || String(payload.admin_id) !== String(req.session.admin_id)) {
      return res.status(403).json({ error: 'gateway_locked', code: 'gateway_locked' });
    }
    if (payload.school_id !== String(req.session.school_id)) {
      return res.status(403).json({ error: 'gateway_locked', code: 'gateway_locked' });
    }
    next();
  } catch {
    res.status(403).json({ error: 'gateway_locked', code: 'gateway_locked' });
  }
}

function signGateway(req) {
  return jwt.sign(
    { gateway: true, admin_id: String(req.session.admin_id), school_id: String(req.session.school_id) },
    JWT_SECRET,
    { expiresIn: TTL_SECONDS }
  );
}

function gatewayCookieOptions(req) {
  return { ...authCookieOptions(process.env, req), path: '/api/admin/exam-gateway' };
}

function setGatewayCookie(res, req, token) {
  res.cookie(COOKIE_NAME, token, {
    ...gatewayCookieOptions(req),
    maxAge: TTL_SECONDS * 1000
  });
}

// ---------- Credentials ----------

router.post('/unlock', requireAdmin, directorOnly, async (req, res) => {
  try {
    const password = String(req.body?.password || '');
    if (!password) return res.status(400).json({ error: 'Enter your password.' });
    const admin = await Admin.findById(req.session.admin_id).select('passwordHash');
    if (!admin) return res.status(401).json({ error: 'Account not found.' });
    const ok = await bcrypt.compare(password, admin.passwordHash);
    if (!ok) {
      await logAudit({
        schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
        action: 'exam_gateway_unlock_failed', targetType: 'gateway', targetId: 'exam_gateway', details: {}
      });
      return res.status(401).json({ error: 'That password is not correct.' });
    }
    const token = signGateway(req);
    setGatewayCookie(res, req, token);
    await logAudit({
      schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
      action: 'exam_gateway_unlock', targetType: 'gateway', targetId: 'exam_gateway', details: {}
    });
    res.json({ ok: true, expiresIn: TTL_SECONDS });
  } catch (err) {
    console.error('[examGateway]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/lock', requireAdmin, (req, res) => {
  res.clearCookie(COOKIE_NAME, gatewayCookieOptions(req));
  res.json({ ok: true });
});

router.get('/status', requireAdmin, directorOnly, (req, res) => {
  const token = req.cookies && req.cookies[COOKIE_NAME];
  let unlocked = false;
  if (token) {
    try {
      const payload = jwt.verify(token, JWT_SECRET);
      unlocked = !!payload.gateway && String(payload.admin_id) === String(req.session.admin_id);
    } catch {
      unlocked = false;
    }
  }
  res.json({ unlocked });
});

// ---------- What the form needs ----------

// The schools a paper can be sent to, searchable. Counts are aggregated once
// per request; the list is small enough (regional deployments) not to cache.
router.get('/schools', requireAdmin, directorOnly, unlocked, async (req, res) => {
  try {
    const search = String(req.query.search || '').trim();
    const filter = {};
    if (search) {
      const safe = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.name = new RegExp(safe, 'i');
    }
    const schools = await School.find(filter).select('name suspended').sort({ name: 1 }).limit(200).lean();

    const counts = await Student.aggregate([
      { $match: { schoolId: { $in: schools.map(s => s._id) } } },
      { $group: { _id: '$schoolId', n: { $sum: 1 } } }
    ]);
    const bySchool = new Map(counts.map(c => [String(c._id), c.n]));

    res.json({
      schools: schools.map(s => ({
        _id: s._id,
        name: s.name,
        suspended: !!s.suspended,
        students: bySchool.get(String(s._id)) || 0
      })),
      total: schools.length
    });
  } catch (err) {
    console.error('[examGateway]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Subjects for the grade, taken from this school's catalogue. Each target
// school resolves the same name in its own catalogue when the exam is created;
// where a school does not teach it, that subject is skipped and reported.
router.get('/subjects', requireAdmin, directorOnly, unlocked, async (req, res) => {
  try {
    const grade = Number(req.query.grade);
    if (!Number.isInteger(grade) || grade < 1 || grade > 12) {
      return res.json({ subjects: [] });
    }
    const subjects = await Subject.find({ schoolId: req.session.school_id, gradeLevel: grade })
      .select('name isEes stream')
      .sort({ name: 1 })
      .lean();
    res.json({ subjects });
  } catch (err) {
    console.error('[examGateway]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Generation ----------

function validateBody(body) {
  const errors = [];
  const title = String(body.title || '').trim();
  if (!title) errors.push('Give the exam a title.');
  const gradeLevel = Number(body.gradeLevel);
  if (!Number.isInteger(gradeLevel) || gradeLevel < 1 || gradeLevel > 12) errors.push('Pick a grade between 1 and 12.');
  const maxMarks = Number(body.maxMarks);
  if (!Number.isFinite(maxMarks) || maxMarks <= 0) errors.push('Weight (total marks) must be greater than zero.');
  const durationMinutes = Number(body.durationMinutes);
  if (!Number.isFinite(durationMinutes) || durationMinutes <= 0) errors.push('Duration must be greater than zero.');
  const schoolIds = Array.isArray(body.schoolIds) ? body.schoolIds.filter(Boolean) : [];
  if (schoolIds.length === 0) errors.push('Pick at least one school.');
  if (schoolIds.length > MAX_SCHOOLS) errors.push(`At most ${MAX_SCHOOLS} schools at a time.`);
  const subjectNames = Array.isArray(body.subjectNames)
    ? body.subjectNames.map(s => String(s).trim()).filter(Boolean)
    : [];
  if (subjectNames.length === 0) errors.push('Pick at least one subject.');
  if (subjectNames.length > MAX_SUBJECTS) errors.push(`At most ${MAX_SUBJECTS} subjects at a time.`);
  const schedule = {};
  for (const field of ['scheduledStart', 'scheduledEnd']) {
    if (body[field] === undefined || body[field] === null || body[field] === '') continue;
    const d = new Date(body[field]);
    if (Number.isNaN(d.getTime())) { errors.push('The scheduled date/time is not valid.'); break; }
    schedule[field] = d;
  }
  if (schedule.scheduledStart && schedule.scheduledEnd && schedule.scheduledEnd <= schedule.scheduledStart) {
    errors.push('The exam must end after it starts.');
  }
  return {
    errors, title, gradeLevel, maxMarks, durationMinutes, schoolIds, subjectNames, schedule,
    semester: Number(body.semester) === 2 ? 2 : 1,
    academicYear: String(body.academicYear || '').trim(),
    includeInFinalMark: body.includeInFinalMark !== false,
    useSharedQuestions: body.useSharedQuestions === true,
    examPassword: String(body.examPassword || '')
  };
}

// Subjects are matched by name across schools: the catalogue is per school, so
// an id from one school means nothing in another, but "Mathematics" is
// "Mathematics" everywhere.
async function subjectIdFor(schoolId, gradeLevel, name) {
  const safe = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const exact = new RegExp(`^${safe}$`, 'i');
  const found = await Subject.findOne({ schoolId, gradeLevel, name: exact }).select('_id').lean();
  return found ? found._id : null;
}

async function sharedQuestionsFor(schoolId, gradeLevel, subjectName) {
  const safe = subjectName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const ids = await Subject.find({ name: new RegExp(`^${safe}$`, 'i') }).select('_id').lean();
  if (ids.length === 0) return [];
  return QuestionBank.find({
    shared: true,
    gradeLevel,
    subjectId: { $in: ids.map(s => s._id) }
  })
    .sort({ lastUsedAt: -1, createdAt: -1 })
    .limit(MAX_SHARED_QUESTIONS)
    .lean();
}

router.post('/exams', requireAdmin, directorOnly, unlocked, async (req, res) => {
  try {
    const v = validateBody(req.body || {});
    if (v.errors.length) return res.status(400).json({ error: v.errors[0], errors: v.errors });

    const passwordHash = v.examPassword ? await bcrypt.hash(v.examPassword, 10) : '';
    const audit = {
      schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
      action: 'exam_gateway_generate', targetType: 'schools', targetId: String(v.schoolIds.length),
      details: {
        title: v.title, gradeLevel: v.gradeLevel, schools: v.schoolIds.length,
        subjects: v.subjectNames, maxMarks: v.maxMarks, sharedQuestions: v.useSharedQuestions
      }
    };

    let created = 0;
    const skipped = [];
    for (const schoolId of v.schoolIds) {
      const school = await School.findById(schoolId).select('name').lean();
      if (!school) { skipped.push({ schoolId, reason: 'School not found.' }); continue; }
      for (const subjectName of v.subjectNames) {
        const subjectId = await subjectIdFor(schoolId, v.gradeLevel, subjectName);
        if (!subjectId) {
          skipped.push({ school: school.name, subject: subjectName, reason: 'Subject not taught at this school for that grade.' });
          continue;
        }
        const exam = await Exam.create({
          schoolId,
          title: v.title,
          gradeLevel: v.gradeLevel,
          durationMinutes: v.durationMinutes,
          maxMarks: v.maxMarks,
          semester: v.semester,
          academicYear: v.academicYear,
          includeInFinalMark: v.includeInFinalMark,
          subjectId,
          createdBy: req.session.admin_id,
          examPasswordHash: passwordHash,
          scheduledStart: v.schedule.scheduledStart || null,
          scheduledEnd: v.schedule.scheduledEnd || null,
          status: 'pending'
        });
        created += 1;

        if (v.useSharedQuestions) {
          const pool = await sharedQuestionsFor(schoolId, v.gradeLevel, subjectName);
          if (pool.length > 0) {
            await ExamQuestion.insertMany(pool.map(q => ({
              examId: exam._id,
              questionText: q.questionText,
              questionType: q.questionType,
              options: q.options,
              correctAnswer: q.correctAnswer,
              points: q.points,
              bankQuestionId: q._id
            })));
            await QuestionBank.updateMany(
              { _id: { $in: pool.map(q => q._id) } },
              { $inc: { timesUsed: 1 }, $set: { lastUsedAt: new Date() } }
            );
          }
        }
      }
    }

    await logAudit(audit);
    res.status(201).json({
      created,
      schools: v.schoolIds.length,
      subjects: v.subjectNames.length,
      skipped
    });
  } catch (err) {
    console.error('[examGateway]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
