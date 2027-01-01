// Keep a student out of the AI/study tools while a paper is still open.
//
// The desktop shell already refuses portal routes during a sitting, but a
// student can sign in from an ordinary browser on another machine. Without this
// server check, a power cut becomes a chance to ask BnexusAI for the answers
// and then return to the paper. The in-progress session is the switch: while it
// exists, the study tools are refused everywhere, including a normal browser.
//
// This is a study-tool gate, not exam grading. It never ends or changes a
// sitting, and it stays out of the way for staff, parents and signed-out
// visitors (the routes' own auth still decides those).

const { getToken, verifyToken } = require('./auth');

async function blockStudyAiDuringExam(req, res, next) {
  const token = getToken(req);
  const payload = token ? verifyToken(token) : null;
  if (!payload || payload.portal !== 'student') return next();

  try {
    const { ExamSession } = require('../models');
    const active = await ExamSession.findOne({
      schoolId: payload.school_id,
      studentId: payload.student_id,
      status: 'in_progress'
    }).select('examId').lean();
    if (active) {
      return res.status(403).json({
        error: 'Your exam is still in progress. Open Exam Center and finish the paper before using study tools.',
        code: 'exam_in_progress',
        examId: active.examId ? String(active.examId) : ''
      });
    }
  } catch {
    // A database hiccup must not take the study tools down for every student.
    // The exam still has its own server-side heartbeat/auto-submit rules.
  }
  return next();
}

module.exports = { blockStudyAiDuringExam };
