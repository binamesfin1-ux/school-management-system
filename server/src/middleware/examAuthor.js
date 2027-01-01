// Who may author exams and exam questions: exactly two bodies. Teachers who
// have at least one subject assigned to them, and accounts flagged as a higher
// exam creator -- the district/regional account that prepares the shared paper
// the school's staff then fill with questions. Directors and the academic
// coordinator review exams but never write them; the director's multi-school
// paper is a separate flow (the exam gateway) with its own director-only guard.
//
// This lives in middleware (not admin.js) because the AI question-generation
// route in exams.js needs the same rule: generating a paper writes questions,
// so it must not be open to every member of staff.
function examAuthorOnly(req, res, next) {
  if (req.session.higherExamCreator === true) return next();
  const role = req.session.liveRole || req.session.role;
  if (role === 'homeroom_teacher' || role === 'subject_teacher') {
    // Required lazily: the models barrel pulls in schemas that reach back for
    // auth helpers, so a top-level require would be circular.
    const { TeacherAssignment } = require('../models');
    return TeacherAssignment.countDocuments({
      schoolId: req.session.school_id,
      adminId: req.session.admin_id,
      assignmentType: 'subject'
    }).then((n) => {
      if (n > 0) return next();
      return res.status(403).json({
        error: 'You need at least one subject assigned to you before creating exams. Ask the academic coordinator to assign your subjects.'
      });
    }).catch(() => res.status(500).json({ error: 'Server error' }));
  }
  return res.status(403).json({ error: 'Only teachers with assigned subjects (or a higher exam creator) can create exams.' });
}

// Who may change an existing exam and its questions. The creator always can.
// A teacher assigned to the exam's subject can as well: those papers are shown
// in their workspace (GET /admin/exams filters by createdBy or subject), so the
// action menu on every visible card must correspond to real permissions.
// Directors and the academic coordinator stay read-only unless they created the
// paper themselves (or carry the higher-exam-creator flag).
async function canManageExam(session, exam) {
  if (!session || !exam) return false;
  if (String(exam.createdBy) === String(session.admin_id)) return true;
  if (session.higherExamCreator === true) return true;
  const role = session.liveRole || session.role;
  if (role !== 'homeroom_teacher' && role !== 'subject_teacher') return false;
  if (!exam.subjectId) return false;
  const { TeacherAssignment } = require('../models');
  return !!(await TeacherAssignment.exists({
    schoolId: session.school_id,
    adminId: session.admin_id,
    assignmentType: 'subject',
    subjectId: exam.subjectId
  }));
}

module.exports = { examAuthorOnly, canManageExam };
