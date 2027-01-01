// Student-facing assessment performance & preliminary prediction.
//
// Read-only and student-scoped: the student id always comes from the session, so
// one student can never read another's figures. The heavy lifting lives in
// services/assessment.js; this file is just the guarded HTTP surface.

const express = require('express');
const router = express.Router();
const { requireStudent } = require('../middleware/auth');
const { Subject } = require('../models');
const { performanceForStudent, performanceForSubject } = require('../services/assessment');

router.get('/', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const subjects = await performanceForStudent({ schoolId: school_id, studentId: student_id });
    if (!subjects) return res.status(404).json({ error: 'Student not found.' });
    res.json({ subjects, generatedAt: new Date().toISOString() });
  } catch (err) {
    console.error('[performance.js] list', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/:subjectId', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const subject = await Subject.findOne({ _id: req.params.subjectId, schoolId: school_id }).lean();
    if (!subject) return res.status(404).json({ error: 'Subject not found.' });
    const row = await performanceForSubject({
      schoolId: school_id, studentId: student_id, subject
    });
    res.json({ subject: row });
  } catch (err) {
    console.error('[performance.js] subject', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
