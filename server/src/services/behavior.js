const { Student, BehaviorEvent, StudentWarning } = require('../models');

function riskFromScore(score) {
  if (score >= 80) return 'Safe';
  if (score >= 60) return 'Watch';
  if (score >= 40) return 'High Risk';
  return 'Critical';
}

async function updateBehaviorScore({ schoolId, studentId, impact, description = '', eventType = 'system' }) {
  const student = await Student.findOne({ schoolId, studentId });
  if (!student) return null;

  const newScore = Math.max(0, Math.min(100, student.behaviorScore + (impact || 0)));
  student.behaviorScore = newScore;
  student.riskLevel = riskFromScore(newScore);
  await student.save();

  await BehaviorEvent.create({
    schoolId,
    studentId,
    eventType,
    impactScore: impact || 0,
    description
  });

  return { behaviorScore: newScore, riskLevel: student.riskLevel };
}

async function issueProgressiveWarning({ schoolId, studentId, classification, source }) {
  const existing = await StudentWarning.find({ schoolId, studentId }).sort({ sentAt: -1 });
  const levels = ['Soft', 'Strict', 'Final', 'Admin Action'];
  let nextLevel = existing.length > 0
    ? levels[Math.min(levels.indexOf(existing[0].level) + 1, levels.length - 1)]
    : levels[0];

  return StudentWarning.create({
    schoolId,
    studentId,
    level: nextLevel,
    message: `Your message was flagged by the AI moderator for: ${classification}. Please review the community guidelines.`,
    reason: classification,
    issuedBy: source === 'admin' ? 'Admin' : 'AI'
  });
}

function assessExamBehavior(cheatFlags) {
  if (cheatFlags === 0) return 0;
  if (cheatFlags === 1) return -5;
  if (cheatFlags >= 2 && cheatFlags <= 3) return -15;
  if (cheatFlags >= 4 && cheatFlags <= 6) return -25;
  return -40;
}

module.exports = {
  riskFromScore,
  updateBehaviorScore,
  issueProgressiveWarning,
  assessExamBehavior
};
