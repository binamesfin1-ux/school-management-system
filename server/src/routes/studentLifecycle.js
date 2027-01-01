const express = require('express');
const router = express.Router();
const { Student, StudentEnrollment } = require('../models');
const { requireAdmin } = require('../middleware/auth');
const { getCurrentAcademicYear, ensureStudentEnrollment } = require('../services/academicYear');
const { logAudit } = require('../services/audit');

function isDirector(session) {
  // Prefer the live DB role set by requireAdmin over the stale JWT claim.
  const role = session.liveRole || session.role;
  return role === 'admin' || role === 'director';
}

function actorName(req) {
  return String(req.session.full_name || req.session.username || req.session.admin_id || '');
}

// Grade progression is owned by the academic-year end workflow. The old
// endpoint bumped the grade of one student with no mark review, no stream
// choice and a hardcoded Grade 12 ceiling, so it could silently bypass the
// pass/fail rules every report card uses. It is kept as an explicit refusal so
// older clients get a clear instruction instead of a second promotion path.
router.post('/:studentId/promote', requireAdmin, async (req, res) => {
  return res.status(409).json({
    error: 'Individual grade promotion is no longer available. Use Academics → Structure → Year end, where outcomes, Grade 11 streams and the next academic year are reviewed before students are promoted.',
    code: 'year_end_required'
  });
});

router.post('/:studentId/transfer', requireAdmin, async (req, res) => {
  try {
    const student = await Student.findOne({ schoolId: req.session.school_id, studentId: req.params.studentId });
    if (!student) return res.status(404).json({ error: 'Student not found' });
    if (!isDirector(req.session)) return res.status(403).json({ error: 'Director required' });
    student.status = 'transferred';
    student.transferredTo = req.body.transferredTo || '';
    student.withdrawnDate = new Date();
    student.transferReason = req.body.transferReason || '';
    student.academicHistory.push({
      type: 'transfer',
      fromGrade: student.grade,
      fromSection: student.section,
      reason: req.body.reason || 'Transferred by administrator',
      notes: req.body.notes || ''
    });
    student.statusHistory.push({
      status: 'transferred',
      reason: req.body.reason || req.body.transferReason || 'Transferred by administrator',
      changedBy: actorName(req)
    });
    await student.save();
    await StudentEnrollment.updateMany(
      { schoolId: req.session.school_id, studentObjectId: student._id, status: 'active' },
      { $set: { status: 'transferred', updatedAt: new Date() } }
    );
    await logAudit({
      schoolId: req.session.school_id,
      actorType: 'admin',
      actorId: String(req.session.admin_id || ''),
      action: 'student_transfer',
      targetType: 'student',
      targetId: student.studentId,
      details: { fromGrade: student.grade, transferredTo: student.transferredTo }
    });
    res.json({ student: { studentId: student.studentId, status: student.status } });
  } catch  { res.status(500).json({ error: 'Server error' }); }
});

router.post('/:studentId/withdraw', requireAdmin, async (req, res) => {
  try {
    const student = await Student.findOne({ schoolId: req.session.school_id, studentId: req.params.studentId });
    if (!student) return res.status(404).json({ error: 'Student not found' });
    if (!isDirector(req.session)) return res.status(403).json({ error: 'Director required' });
    student.status = 'withdrawn';
    student.withdrawnDate = new Date();
    student.transferReason = req.body.transferReason || 'Withdrawn by administrator';
    student.academicHistory.push({
      type: 'withdrawal',
      reason: req.body.reason || 'Withdrawn by administrator',
      notes: req.body.notes || ''
    });
    student.statusHistory.push({
      status: 'withdrawn',
      reason: req.body.reason || req.body.transferReason || 'Withdrawn by administrator',
      changedBy: actorName(req)
    });
    await student.save();
    await StudentEnrollment.updateMany(
      { schoolId: req.session.school_id, studentObjectId: student._id, status: 'active' },
      { $set: { status: 'withdrawn', updatedAt: new Date() } }
    );
    await logAudit({
      schoolId: req.session.school_id,
      actorType: 'admin',
      actorId: String(req.session.admin_id || ''),
      action: 'student_withdraw',
      targetType: 'student',
      targetId: student.studentId,
      details: { fromGrade: student.grade, reason: student.transferReason }
    });
    res.json({ student: { studentId: student.studentId, status: student.status } });
  } catch  { res.status(500).json({ error: 'Server error' }); }
});

router.post('/:studentId/reactivate', requireAdmin, async (req, res) => {
  try {
    const student = await Student.findOne({ schoolId: req.session.school_id, studentId: req.params.studentId });
    if (!student) return res.status(404).json({ error: 'Student not found' });
    if (!isDirector(req.session)) return res.status(403).json({ error: 'Director required' });
    student.status = 'active';
    student.transferredTo = '';
    student.withdrawnDate = null;
    student.transferReason = '';
    const currentYear = await getCurrentAcademicYear(req.session.school_id);
    if (currentYear) student.academicYear = currentYear.name;
    student.academicHistory.push({
      type: 'reactivation',
      reason: req.body.reason || 'Reactivated by administrator',
      notes: req.body.notes || ''
    });
    student.statusHistory.push({
      status: 'active',
      reason: req.body.reason || 'Reactivated by administrator',
      changedBy: actorName(req)
    });
    await student.save();
    if (currentYear) {
      await ensureStudentEnrollment({
        schoolId: req.session.school_id,
        student,
        year: currentYear,
        source: 'manual',
        notes: 'Reactivated by administrator',
        activate: true
      });
    }
    await logAudit({
      schoolId: req.session.school_id,
      actorType: 'admin',
      actorId: String(req.session.admin_id || ''),
      action: 'student_reactivate',
      targetType: 'student',
      targetId: student.studentId,
      details: { grade: student.grade, academicYear: student.academicYear }
    });
    res.json({ student: { studentId: student.studentId, status: student.status } });
  } catch  { res.status(500).json({ error: 'Server error' }); }
});

router.get('/:studentId/academic-history', requireAdmin, async (req, res) => {
  try {
    const student = await Student.findOne({ schoolId: req.session.school_id, studentId: req.params.studentId }).lean();
    if (!student) return res.status(404).json({ error: 'Student not found' });
    res.json({ academicHistory: student.academicHistory || [] });
  } catch  { res.status(500).json({ error: 'Server error' }); }
});

module.exports = router;
