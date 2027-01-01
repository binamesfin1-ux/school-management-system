// Student-to-student chat moderation.
//
// This module owns the safety boundary. A conversation is eligible only when
// it is a direct room with exactly two student participants, both of whom are
// live, active students in the same school. No group, channel, mixed-role or
// cross-school conversation is ever evaluated, counted, opened or shown in the
// monitor. Every caller (REST, WebSocket, reporting, admin review) goes through
// resolveConversation() rather than re-implementing the rule.
//
// Automated signals are advisory. They create a case for a human to review;
// they never suspend an account, change academic standing or issue a warning.
// A reviewer must take any proportionate action explicitly, with a reason.

const crypto = require('crypto');
const mongoose = require('mongoose');
const {
  Room, RoomParticipant, Student, Message, Report, ModerationCase,
  ModerationEvent, ChatRestriction, ChatModerationSetting
} = require('../models');
const { generateSecureToken } = require('../utils/tokens');
const { moderateMessage } = require('./ai');

const OPEN_STATUSES = Object.freeze(['new', 'under_review', 'awaiting_information']);
const RESOLVED_STATUSES = Object.freeze(['resolved', 'dismissed']);
const REVIEWER_ROLES = Object.freeze(['admin', 'academics']);
const CATEGORIES = Object.freeze([
  'bullying', 'threats', 'hate', 'unwanted_contact', 'spam',
  'privacy', 'impersonation', 'harmful', 'other'
]);
const SEVERITIES = Object.freeze(['low', 'medium', 'high', 'urgent']);
const SOURCES = Object.freeze(['student_report', 'automated_rule', 'ai_assisted']);

const CATEGORY_META = Object.freeze({
  bullying: { label: 'Bullying or harassment', description: 'Repeated or targeted behaviour intended to hurt, intimidate or humiliate.', severity: 'medium' },
  threats: { label: 'Threats or safety risk', description: 'A direct threat of harm or encouragement of self-harm.', severity: 'urgent' },
  hate: { label: 'Hate or discrimination', description: 'Hostile content targeting a protected or personal characteristic.', severity: 'high' },
  unwanted_contact: { label: 'Unwanted contact', description: 'Requests for sexual content, pressure to continue contact, or boundary violations.', severity: 'high' },
  spam: { label: 'Spam or flooding', description: 'Repeated, duplicated or high-volume messages that disrupt a conversation.', severity: 'medium' },
  privacy: { label: 'Privacy or personal information', description: 'Sharing or pressuring someone to share private information.', severity: 'medium' },
  impersonation: { label: 'Impersonation', description: 'Pretending to be another student, member of staff or the school.', severity: 'medium' },
  harmful: { label: 'Other harmful content', description: 'Content that may breach the school community policy and needs human review.', severity: 'medium' },
  other: { label: 'Other concern', description: 'A concern that does not fit another category. Explain it in the report.', severity: 'low' }
});

const SEVERITY_META = Object.freeze({
  low: { label: 'Low', rank: 1, description: 'Review when convenient; no immediate risk identified.' },
  medium: { label: 'Medium', rank: 2, description: 'Review promptly and look at the surrounding context.' },
  high: { label: 'High', rank: 3, description: 'Prioritise review; possible harm or repeated behaviour.' },
  urgent: { label: 'Urgent', rank: 4, description: 'Review immediately; credible safety concern.' }
});

const STATUS_META = Object.freeze({
  new: { label: 'New', description: 'Awaiting first review.' },
  under_review: { label: 'Under review', description: 'A reviewer is investigating.' },
  awaiting_information: { label: 'Awaiting information', description: 'Review paused pending context or a welfare check.' },
  resolved: { label: 'Resolved', description: 'Reviewed and addressed.' },
  dismissed: { label: 'Dismissed', description: 'Reviewed and no policy breach was found.' }
});

const SOURCE_META = Object.freeze({
  student_report: { label: 'Student report', description: 'Reported by a student in the conversation.' },
  automated_rule: { label: 'Automated rule', description: 'A transparent rate, repetition or clear-violation rule.' },
  ai_assisted: { label: 'BnexusAI assistance', description: 'Advisory suggestion for a human reviewer.' }
});

const DEFAULT_SETTINGS = Object.freeze({
  spamWindowMinutes: 1,
  spamMessageLimit: 8,
  repeatAlertWindowHours: 24,
  rulesEnabled: true,
  aiEnabled: true,
  enabledCategories: [...CATEGORIES]
});

function enabledCategoriesFor(settings) {
  const configured = Array.isArray(settings?.enabledCategories)
    ? settings.enabledCategories.filter((c) => CATEGORIES.includes(c))
    : [];
  return configured.length ? configured : [...CATEGORIES];
}

function severityRank(value) {
  return (SEVERITY_META[value] || SEVERITY_META.medium).rank;
}

function normalizeSeverity(value) {
  return SEVERITIES.includes(value) ? value : 'medium';
}

function maxSeverity(a, b) {
  return severityRank(a) >= severityRank(b) ? normalizeSeverity(a) : normalizeSeverity(b);
}

function isOpenStatus(status) {
  return OPEN_STATUSES.includes(status);
}

function newCaseRef() {
  return `CM-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// The single eligibility rule. `requireActive` is true when creating or
// sending, and false when reading an existing case so a student who later
// graduates or transfers does not erase the historical review record.
async function resolveConversation(roomId, schoolId, { requireActive = true } = {}) {
  if (!roomId || !mongoose.Types.ObjectId.isValid(roomId)) {
    return { ok: false, reason: 'Conversation not found.' };
  }
  const room = await Room.findOne({ _id: roomId, schoolId });
  if (!room) return { ok: false, reason: 'Conversation not found.' };
  if (room.type !== 'direct') {
    return { ok: false, reason: 'Only direct student-to-student conversations are eligible for this monitor.' };
  }

  const participants = await RoomParticipant.find({ roomId: room._id }).lean();
  if (participants.length !== 2) {
    return { ok: false, reason: 'Only a two-person conversation is eligible for this monitor.' };
  }
  if (!participants.every((p) => p.userType === 'student')) {
    return { ok: false, reason: 'Mixed-role conversations are outside the student-to-student monitor.' };
  }

  const ids = [...new Set(participants.map((p) => String(p.userIdentifier)))];
  if (ids.length !== 2) {
    return { ok: false, reason: 'The conversation does not contain two distinct students.' };
  }

  const students = await Student.find({ schoolId, studentId: { $in: ids } })
    .select('studentId firstName lastName grade section profileImage isOnline status isSuspended')
    .lean();
  if (students.length !== 2) {
    return { ok: false, reason: 'Both participants must be current students at this school.' };
  }
  if (requireActive && students.some((s) => s.isSuspended || s.status !== 'active')) {
    return { ok: false, reason: 'Student-to-student chat is only monitored while both accounts are active.' };
  }

  return {
    ok: true,
    room,
    participants,
    students,
    ids,
    names: students.map((s) => `${s.firstName} ${s.lastName}`.trim())
  };
}

async function activeRestriction(schoolId, studentId, now = new Date()) {
  if (!studentId) return null;
  return ChatRestriction.findOne({
    schoolId,
    studentId,
    scope: 'messaging',
    revokedAt: null,
    expiresAt: { $gt: now }
  }).sort({ expiresAt: -1 });
}

function restrictionForStudent(doc) {
  if (!doc) return null;
  return {
    reason: doc.reason,
    startsAt: doc.startsAt,
    expiresAt: doc.expiresAt
  };
}

function restrictionForAdmin(doc) {
  if (!doc) return null;
  return {
    _id: doc._id,
    caseId: doc.caseId,
    scope: doc.scope,
    reason: doc.reason,
    startsAt: doc.startsAt,
    expiresAt: doc.expiresAt,
    createdBy: doc.createdBy,
    createdByName: doc.createdByName,
    revokedAt: doc.revokedAt,
    revokedByName: doc.revokedByName,
    revokedReason: doc.revokedReason
  };
}

async function settingsFor(schoolId) {
  try {
    const doc = await ChatModerationSetting.findOneAndUpdate(
      { schoolId },
      { $setOnInsert: { ...DEFAULT_SETTINGS } },
      { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true }
    );
    return doc;
  } catch {
    // A concurrent first request can lose the unique-key race; read the row
    // the winner created rather than failing the whole message/report flow.
    return ChatModerationSetting.findOne({ schoolId });
  }
}

// Clear, narrow violations that do not need an AI call. Deliberately keeps the
// list short: vague insults and ordinary conflict belong in human/student
// reporting, not in automatic classification.
const RULE_PATTERNS = [
  {
    category: 'threats',
    severity: 'high',
    label: 'Direct threat of physical harm',
    pattern: /\b(?:i(?:'m| am)?(?: going to| will| gonna)?|we(?:'re| are)?(?: going to| will| gonna)?)\s+(?:kill|hurt|punch|stab|shoot)\s+(?:you|him|her|them)\b/i
  },
  {
    category: 'threats',
    severity: 'urgent',
    label: 'Encouraging self-harm',
    pattern: /\b(?:kill|hang|hurt)\s+yourself\b/i
  },
  {
    category: 'unwanted_contact',
    severity: 'high',
    label: 'Sexual solicitation',
    pattern: /\b(?:send|show)\s+(?:me\s+)?(?:your\s+)?(?:nudes?|naked\s+(?:photos?|pictures?))\b/i
  }
];

function detectRuleViolation(content) {
  const text = String(content || '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  for (const rule of RULE_PATTERNS) {
    if (rule.pattern.test(text)) {
      return { category: rule.category, severity: rule.severity, label: rule.label };
    }
  }
  return null;
}

function aiCategory(moderation) {
  const classification = String(moderation?.classification || '').toLowerCase();
  const score = Number(moderation?.severity || 0);
  const severity = score >= 85 ? 'urgent' : score >= 65 ? 'high' : score >= 40 ? 'medium' : 'low';
  switch (classification) {
    case 'threat':
      return { category: 'threats', severity: severity === 'low' ? 'high' : severity };
    case 'bullying':
      return { category: 'bullying', severity: severity === 'low' ? 'medium' : severity };
    case 'inappropriate':
      return { category: 'harmful', severity: severity === 'low' ? 'medium' : severity };
    case 'spam':
      return { category: 'spam', severity: 'low' };
    case 'cheating':
      return { category: 'other', severity: 'low' };
    // Romance/sexual orientation is not, by itself, a safety incident. The
    // school policy may still address it through education, but an automated
    // flag must not create a misconduct case on its own.
    case 'romance':
    default:
      return null;
  }
}

async function notifyReviewers(schoolId, caseDoc) {
  try {
    const { notifyAdminRoles } = require('../ws');
    await notifyAdminRoles(schoolId, REVIEWER_ROLES, {
      type: 'chat_moderation_alert',
      caseId: String(caseDoc._id),
      caseRef: caseDoc.caseRef,
      severity: caseDoc.severity,
      category: caseDoc.category
      // Deliberately no student names or message content in a realtime frame.
    }, {
      // An offline reviewer still needs a durable prompt. The notification names
      // the case and category only; it never carries student names or content.
      title: severityRank(caseDoc.severity) >= 3 ? 'High-priority chat safety alert' : 'New chat safety alert',
      content: `A ${caseDoc.severity} ${categoryLabel(caseDoc.category).toLowerCase()} case (${caseDoc.caseRef}) is waiting for human review.`,
      link: ''
    });
  } catch {
    // Realtime delivery is best-effort; the case is already persisted.
  }
}

async function recordEvent({
  schoolId, caseId, actorType = 'system', actorId = '', actorName = '',
  action, from = '', to = '', note = '', reason = '', metadata = {}
}) {
  const event = await ModerationEvent.create({
    schoolId, caseId, actorType, actorId, actorName, action, from, to, note, reason, metadata
  });
  await ModerationCase.updateOne(
    { _id: caseId, schoolId },
    { $set: { lastActivityAt: new Date(), updatedAt: new Date() } }
  );
  return event;
}

// Create or merge the human review unit. Returns { ok:false } when the
// conversation is not currently eligible, so a race (student leaves, room role
// changes) cannot create a case outside the boundary.
async function openCase({
  schoolId,
  roomId,
  category,
  severity,
  source,
  reportedStudentId = '',
  messageId = null,
  summary = '',
  reporterId = '',
  reporterName = '',
  reporterType = 'system',
  explanation = '',
  ongoing = false,
  details = {}
}) {
  const safeCategory = CATEGORIES.includes(category) ? category : 'other';
  const safeSource = SOURCES.includes(source) ? source : 'automated_rule';
  const safeSeverity = normalizeSeverity(severity || CATEGORY_META[safeCategory].severity);

  const conversation = await resolveConversation(roomId, schoolId, { requireActive: true });
  if (!conversation.ok) return { ok: false, reason: conversation.reason };

  let anchor = null;
  if (messageId && mongoose.Types.ObjectId.isValid(messageId)) {
    anchor = await Message.findOne({ _id: messageId, roomId: conversation.room._id })
      .select('_id content messageType createdAt').lean();
  }
  const reported = reportedStudentId && conversation.ids.includes(String(reportedStudentId))
    ? String(reportedStudentId)
    : '';

  const settings = await settingsFor(schoolId);
  const now = new Date();
  const since = new Date(now.getTime() - (settings?.repeatAlertWindowHours || 24) * 60 * 60 * 1000);

  let existing = await ModerationCase.findOne({
    schoolId,
    roomId: conversation.room._id,
    category: safeCategory,
    status: { $in: OPEN_STATUSES },
    lastActivityAt: { $gte: since }
  }).sort({ lastActivityAt: -1 });

  let caseDoc;
  let severityChanged = false;
  if (existing) {
    const nextSeverity = maxSeverity(existing.severity, safeSeverity);
    severityChanged = severityRank(nextSeverity) > severityRank(existing.severity);
    const sources = [...new Set([...(existing.sources || []), safeSource])];
    const update = {
      $set: {
        severity: nextSeverity,
        severityRank: severityRank(nextSeverity),
        lastActivityAt: now,
        updatedAt: now,
        sources,
        ...(existing.summary ? {} : (summary ? { summary: String(summary).slice(0, 500) } : {}))
      },
      $addToSet: {
        messageIds: conversation.room._id && anchor ? anchor._id : { $each: [] },
        reportedStudentIds: reported || { $each: [] }
      }
    };
    // $addToSet with an empty $each is valid, but adding a null message is not
    // useful. Build those clauses explicitly instead of relying on falsy ids.
    delete update.$addToSet;
    update.$addToSet = {};
    if (anchor?._id) update.$addToSet.messageIds = anchor._id;
    if (reported) update.$addToSet.reportedStudentIds = reported;
    if (!Object.keys(update.$addToSet).length) delete update.$addToSet;

    caseDoc = await ModerationCase.findByIdAndUpdate(existing._id, update, { returnDocument: 'after' });
  } else {
    caseDoc = await ModerationCase.create({
      schoolId,
      caseRef: newCaseRef(),
      roomId: conversation.room._id,
      category: safeCategory,
      severity: safeSeverity,
      severityRank: severityRank(safeSeverity),
      status: 'new',
      source: safeSource,
      sources: [safeSource],
      participantIds: conversation.ids,
      participantNames: conversation.names,
      reportedStudentIds: reported ? [reported] : [],
      primaryMessageId: anchor?._id || null,
      messageIds: anchor?._id ? [anchor._id] : [],
      reportCount: 0,
      occurrenceCount: 0,
      summary: summary ? String(summary).slice(0, 500) : '',
      lastActivityAt: now
    });
    severityChanged = true;
  }

  const dedupeKey = safeSource === 'student_report' && reporterId && anchor
    ? `student:${schoolId}:${reporterId}:${anchor._id}:${safeCategory}`
    : anchor
      ? `signal:${schoolId}:${anchor._id}:${safeCategory}:${safeSource}`
      : undefined;

  let report;
  try {
    report = await Report.create({
      schoolId,
      type: safeSource === 'student_report' ? 'chat_report' : 'chat_flag',
      targetId: reported,
      roomId: conversation.room._id,
      msgId: anchor?._id || null,
      details: {
        ...details,
        caseRef: caseDoc.caseRef,
        messagePreview: anchor?.content ? String(anchor.content).slice(0, 280) : '',
        reporterConfidential: safeSource === 'student_report'
      },
      secureLinkToken: generateSecureToken(),
      caseId: caseDoc._id,
      source: safeSource,
      category: safeCategory,
      severity: safeSeverity,
      reporterType,
      reporterId,
      reporterName,
      reportedStudentId: reported,
      explanation: String(explanation || '').slice(0, 1000),
      ongoing: !!ongoing,
      ...(dedupeKey ? { dedupeKey } : {})
    });
  } catch (err) {
    if (err?.code === 11000 && dedupeKey) {
      const duplicate = await Report.findOne({ schoolId, dedupeKey });
      return {
        ok: true,
        duplicate: true,
        case: caseDoc,
        report: duplicate,
        conversation,
        created: !existing,
        severityChanged: false
      };
    }
    throw err;
  }

  await ModerationCase.updateOne(
    { _id: caseDoc._id, schoolId },
    { $inc: { reportCount: 1, occurrenceCount: 1 }, $set: { updatedAt: now } }
  );

  await recordEvent({
    schoolId,
    caseId: caseDoc._id,
    actorType: reporterType === 'student' ? 'student' : reporterType === 'ai' ? 'ai' : 'system',
    actorId: reporterId,
    actorName: reporterName || (safeSource === 'ai_assisted' ? 'BnexusAI' : 'Automated rule'),
    action: existing ? 'alert_added' : 'case_opened',
    to: safeSeverity,
    reason: summary || '',
    metadata: {
      reportId: String(report._id),
      source: safeSource,
      category: safeCategory,
      messageId: anchor?._id ? String(anchor._id) : ''
    }
  });

  if (!existing || severityChanged) {
    await notifyReviewers(schoolId, caseDoc);
  }

  return {
    ok: true,
    duplicate: false,
    case: caseDoc,
    report,
    conversation,
    created: !existing,
    severityChanged
  };
}

// Called after an eligible student message is stored. Returns early for every
// non-eligible conversation before any content is inspected or sent to AI.
async function evaluateStudentMessage({ schoolId, roomId, message, senderName = '' }) {
  if (!message || message.senderType !== 'student') return { eligible: false };
  const content = String(message.content || '').trim();
  if (!content || message.messageType === 'voice') return { eligible: false };

  const conversation = await resolveConversation(roomId, schoolId, { requireActive: true });
  if (!conversation.ok) return { eligible: false, reason: conversation.reason };

  const settings = await settingsFor(schoolId);
  if (!settings) return { eligible: true };

  if (settings.rulesEnabled) {
    const violation = detectRuleViolation(content);
    if (violation) {
      await Message.updateOne(
        { _id: message._id, roomId },
        { $set: { isFlagged: true, aiClassification: violation.category, aiSeverity: 90 } }
      );
      const result = await openCase({
        schoolId,
        roomId,
        category: violation.category,
        severity: violation.severity,
        source: 'automated_rule',
        reportedStudentId: message.senderIdentifier,
        messageId: message._id,
        summary: `${violation.label} detected in a direct message.`,
        details: { rule: violation.label },
        reporterType: 'system',
        reporterName: 'Automated rule'
      });
      return { eligible: true, flagged: true, caseId: result.ok ? result.case._id : null };
    }

    if (message.messageType === 'text' || message.messageType === undefined) {
      const since = new Date(Date.now() - (settings.spamWindowMinutes || 1) * 60 * 1000);
      const recent = await Message.find({
        roomId,
        senderType: 'student',
        senderIdentifier: message.senderIdentifier,
        createdAt: { $gte: since },
        isDeleted: { $ne: true }
      }).select('content').limit(100).lean();
      const normalized = content.toLowerCase().replace(/\s+/g, ' ').trim();
      const duplicates = normalized
        ? recent.filter((m) => String(m.content || '').toLowerCase().replace(/\s+/g, ' ').trim() === normalized).length
        : 0;
      if (recent.length >= (settings.spamMessageLimit || 8) || duplicates >= 3) {
        const result = await openCase({
          schoolId,
          roomId,
          category: 'spam',
          severity: 'medium',
          source: 'automated_rule',
          reportedStudentId: message.senderIdentifier,
          messageId: message._id,
          summary: duplicates >= 3
            ? 'The same message was repeated several times in a short period.'
            : 'High message volume in a short period triggered the flooding rule.',
          details: { recentCount: recent.length, duplicateCount: duplicates },
          reporterType: 'system',
          reporterName: 'Automated rule'
        });
        return { eligible: true, flagged: true, caseId: result.ok ? result.case._id : null };
      }
    }
  }

  if (settings.aiEnabled) {
    // Deliberately not awaited: a slow provider must never delay or fail a
    // student's message. The case is created only if the provider responds.
    runAiReview({ schoolId, roomId, message, senderName }).catch(() => {});
  }
  return { eligible: true, flagged: false };
}

async function runAiReview({ schoolId, roomId, message, senderName }) {
  if (process.env.CHAT_AI_REVIEW === 'off') return;
  if (!message?.content || message.messageType === 'voice') return;
  const moderation = await moderateMessage(message.content);
  if (!moderation?.flagged) return;
  const mapped = aiCategory(moderation);
  if (!mapped) return;

  const conversation = await resolveConversation(roomId, schoolId, { requireActive: true });
  if (!conversation.ok) return;

  await Message.updateOne(
    { _id: message._id, roomId },
    {
      $set: {
        isFlagged: true,
        aiClassification: moderation.classification || 'Inappropriate',
        aiSeverity: Number(moderation.severity || 0)
      }
    }
  );

  await openCase({
    schoolId,
    roomId,
    category: mapped.category,
    severity: mapped.severity,
    source: 'ai_assisted',
    reportedStudentId: message.senderIdentifier,
    messageId: message._id,
    summary: `BnexusAI suggested a review: ${moderation.classification || 'harmful content'}.`,
    details: {
      classification: moderation.classification || '',
      aiSeverity: Number(moderation.severity || 0),
      senderName
    },
    reporterType: 'ai',
    reporterName: 'BnexusAI'
  });
}

function categoryLabel(category) {
  return (CATEGORY_META[category] || CATEGORY_META.other).label;
}

function severityLabel(severity) {
  return (SEVERITY_META[severity] || SEVERITY_META.medium).label;
}

function statusLabel(status) {
  return (STATUS_META[status] || STATUS_META.new).label;
}

module.exports = {
  CATEGORIES,
  SEVERITIES,
  SOURCES,
  OPEN_STATUSES,
  RESOLVED_STATUSES,
  REVIEWER_ROLES,
  CATEGORY_META,
  SEVERITY_META,
  STATUS_META,
  SOURCE_META,
  DEFAULT_SETTINGS,
  severityRank,
  normalizeSeverity,
  maxSeverity,
  isOpenStatus,
  newCaseRef,
  escapeRegex,
  resolveConversation,
  activeRestriction,
  restrictionForStudent,
  restrictionForAdmin,
  settingsFor,
  enabledCategoriesFor,
  detectRuleViolation,
  aiCategory,
  recordEvent,
  openCase,
  evaluateStudentMessage,
  runAiReview,
  categoryLabel,
  severityLabel,
  statusLabel,
  notifyReviewers
};
