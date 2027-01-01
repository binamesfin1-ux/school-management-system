// Chat Monitor API.
//
// Mounted at /api/admin/chat-monitor but deliberately separate from admin.js:
// every query here is about one narrow, sensitive domain (direct student-to-
// student conversations) and every read/write goes through the eligibility
// service. Keeping it out of the generic admin router makes the boundary easy
// to review.
//
// Access is deny-by-default: requireAdmin re-reads the live staff record, then
// the chat.monitor.* capability is required. Teachers, registrars and cafeteria
// managers are refused even if they know the URL.

const express = require('express');
const mongoose = require('mongoose');
const {
  ModerationCase, ModerationEvent, Report, Message, Student, Admin,
  ChatRestriction, ChatModerationSetting, Notification
} = require('../models');
const { requireAdmin, requirePermission } = require('../middleware/auth');
const { PERMISSIONS, sessionCan } = require('../auth/permissions');
const { logAudit } = require('../services/audit');
const moderation = require('../services/chatModeration');
const { notifyStudents, notifyAdmins } = require('../ws');

const router = express.Router();

router.use(requireAdmin, requirePermission(PERMISSIONS.CHAT_MONITOR_VIEW));

const canManage = (req) => sessionCan(req.session, PERMISSIONS.CHAT_MONITOR_MANAGE);
const manage = requirePermission(PERMISSIONS.CHAT_MONITOR_MANAGE);
const configure = requirePermission(PERMISSIONS.CHAT_MODERATION_CONFIG);

const GUIDELINES = Object.freeze([
  { title: 'Respect people and their privacy', body: 'Do not share another student’s private information, photos or contact details without permission.' },
  { title: 'No threats or targeted cruelty', body: 'Threats, repeated insults, hateful language and encouraging self-harm are safety concerns, not ordinary disagreements.' },
  { title: 'Ask before continuing', body: 'If someone asks you to stop messaging them, stop. Repeated unwanted contact can be reported.' },
  { title: 'Report, do not retaliate', body: 'Use the Report action on a message. School staff review context before deciding whether a policy was broken.' },
  { title: 'Automation is advisory', body: 'BnexusAI and simple rules may suggest a message for review. They never decide discipline, suspend an account or change academic standing.' },
  { title: 'Confidentiality has limits', body: 'Reports are handled by authorized staff. If there is an immediate risk of harm, the school follows its safeguarding procedure.' }
]);

function actor(req) {
  return {
    id: String(req.session.admin_id || ''),
    name: req.admin?.fullName || req.session.full_name || req.session.username || 'Staff'
  };
}

function isObjectId(value) {
  return !!value && mongoose.Types.ObjectId.isValid(value);
}

function parseList(value) {
  return String(value || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function clampInt(value, fallback, min, max) {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function buildCaseFilter(req) {
  const filter = { schoolId: req.session.school_id };
  const statuses = parseList(req.query.status);
  if (statuses.includes('open')) {
    filter.status = { $in: moderation.OPEN_STATUSES };
  } else if (statuses.includes('closed')) {
    filter.status = { $in: moderation.RESOLVED_STATUSES };
  } else {
    const valid = statuses.filter((s) => Object.prototype.hasOwnProperty.call(moderation.STATUS_META, s));
    if (valid.length) filter.status = { $in: valid };
  }

  const severities = parseList(req.query.severity)
    .filter((s) => moderation.SEVERITIES.includes(s));
  if (severities.length) filter.severity = { $in: severities };

  const category = String(req.query.category || '').trim();
  if (moderation.CATEGORIES.includes(category)) filter.category = category;

  const source = String(req.query.source || '').trim();
  if (moderation.SOURCES.includes(source)) filter.sources = source;

  const assignedTo = String(req.query.assignedTo || '').trim();
  if (assignedTo === 'unassigned') filter.assignedTo = '';
  else if (assignedTo) filter.assignedTo = assignedTo;

  const from = req.query.from ? new Date(req.query.from) : null;
  const to = req.query.to ? new Date(req.query.to) : null;
  if (from && !Number.isNaN(from.getTime())) filter.lastActivityAt = { ...filter.lastActivityAt, $gte: from };
  if (to && !Number.isNaN(to.getTime())) {
    const end = new Date(to);
    end.setHours(23, 59, 59, 999);
    filter.lastActivityAt = { ...filter.lastActivityAt, $lte: end };
  }

  const q = String(req.query.q || '').trim().slice(0, 80);
  if (q) {
    const rx = new RegExp(moderation.escapeRegex(q), 'i');
    filter.$or = [
      { caseRef: rx },
      { participantNames: rx },
      { summary: rx },
      { assignedToName: rx }
    ];
  }
  return filter;
}

function severityView(value) {
  const meta = moderation.SEVERITY_META[value] || moderation.SEVERITY_META.medium;
  return { value, label: meta.label, rank: meta.rank, description: meta.description };
}

function statusView(value) {
  const meta = moderation.STATUS_META[value] || moderation.STATUS_META.new;
  return { value, label: meta.label, description: meta.description };
}

function caseSummary(doc) {
  return {
    _id: doc._id,
    caseRef: doc.caseRef,
    roomId: doc.roomId,
    category: doc.category,
    categoryLabel: moderation.categoryLabel(doc.category),
    severity: doc.severity,
    severityLabel: moderation.severityLabel(doc.severity),
    severityRank: doc.severityRank,
    status: doc.status,
    statusLabel: moderation.statusLabel(doc.status),
    source: doc.source,
    sourceLabel: (moderation.SOURCE_META[doc.source] || {}).label || doc.source,
    sources: doc.sources || [],
    participantIds: doc.participantIds || [],
    participantNames: doc.participantNames || [],
    reportedStudentIds: doc.reportedStudentIds || [],
    reportCount: doc.reportCount || 0,
    occurrenceCount: doc.occurrenceCount || 0,
    summary: doc.summary || '',
    assignedTo: doc.assignedTo || '',
    assignedToName: doc.assignedToName || '',
    resolution: doc.resolution || '',
    resolvedAt: doc.resolvedAt,
    resolvedByName: doc.resolvedByName || '',
    lastActivityAt: doc.lastActivityAt,
    createdAt: doc.createdAt
  };
}

function settingsView(doc) {
  const s = doc || moderation.DEFAULT_SETTINGS;
  return {
    spamWindowMinutes: s.spamWindowMinutes,
    spamMessageLimit: s.spamMessageLimit,
    repeatAlertWindowHours: s.repeatAlertWindowHours,
    rulesEnabled: s.rulesEnabled !== false,
    aiEnabled: s.aiEnabled !== false,
    enabledCategories: moderation.enabledCategoriesFor(s),
    updatedAt: s.updatedAt || null,
    updatedByName: s.updatedByName || ''
  };
}

async function caseDetail(req, caseDoc) {
  const schoolId = req.session.school_id;
  const conversation = await moderation.resolveConversation(caseDoc.roomId, schoolId, { requireActive: false });
  if (!conversation.ok) return null;

  const reports = await Report.find({ schoolId, caseId: caseDoc._id }).sort({ createdAt: 1 }).lean();

  // Only a small window around the message that opened the case. The monitor
  // is not a back door into a student's full conversation history.
  const anchorId = caseDoc.primaryMessageId || reports.find((r) => r.msgId)?.msgId;
  let context = [];
  if (anchorId) {
    const anchor = await Message.findOne({ _id: anchorId, roomId: caseDoc.roomId }).lean();
    if (anchor) {
      const before = await Message.find({
        roomId: caseDoc.roomId,
        createdAt: { $lt: anchor.createdAt },
        isDeleted: { $ne: true }
      }).sort({ createdAt: -1 }).limit(5).lean();
      const after = await Message.find({
        roomId: caseDoc.roomId,
        createdAt: { $gt: anchor.createdAt },
        isDeleted: { $ne: true }
      }).sort({ createdAt: 1 }).limit(5).lean();
      context = [...before.reverse(), anchor, ...after];
    }
  }

  const studentMap = new Map(conversation.students.map((s) => [String(s.studentId), s]));
  const reported = new Set((caseDoc.reportedStudentIds || []).map(String));
  const flagged = new Set((caseDoc.messageIds || []).map(String));
  const contextOut = context.map((m) => {
    const sender = studentMap.get(String(m.senderIdentifier));
    return {
      _id: m._id,
      senderType: m.senderType,
      senderIdentifier: m.senderIdentifier,
      senderName: sender ? `${sender.firstName} ${sender.lastName}`.trim() : 'Student',
      content: m.isDeleted ? 'This message was deleted' : m.content,
      messageType: m.messageType,
      isDeleted: !!m.isDeleted,
      isFlagged: !!m.isFlagged,
      isReported: flagged.has(String(m._id)),
      createdAt: m.createdAt,
      replyTo: m.replyTo || null
    };
  });

  const events = await ModerationEvent.find({ schoolId, caseId: caseDoc._id })
    .sort({ createdAt: 1 }).lean();

  const restrictions = await ChatRestriction.find({
    schoolId,
    studentId: { $in: caseDoc.reportedStudentIds || [] },
    scope: 'messaging'
  }).sort({ createdAt: -1 }).limit(20).lean();
  const active = {};
  for (const studentId of caseDoc.reportedStudentIds || []) {
    const restriction = await moderation.activeRestriction(schoolId, studentId);
    if (restriction) active[studentId] = moderation.restrictionForAdmin(restriction);
  }

  return {
    case: {
      ...caseSummary(caseDoc),
      participantProfiles: conversation.students.map((s) => ({
        studentId: s.studentId,
        name: `${s.firstName} ${s.lastName}`.trim(),
        grade: s.grade,
        section: s.section,
        profileImage: s.profileImage || '',
        isOnline: !!s.isOnline,
        status: s.status,
        isSuspended: !!s.isSuspended,
        isReported: reported.has(String(s.studentId))
      }))
    },
    conversation: {
      _id: conversation.room._id,
      type: conversation.room.type,
      participantCount: conversation.participants.length
    },
    context: contextOut,
    reports: reports.map((r) => ({
      _id: r._id,
      source: r.source || 'legacy',
      sourceLabel: (moderation.SOURCE_META[r.source] || {}).label || r.source,
      category: r.category || 'other',
      severity: r.severity || 'low',
      reporterType: r.reporterType || 'system',
      // Reporter identity is available only inside this staff-only case view.
      reporterName: r.source === 'student_report' ? (r.reporterName || 'Student reporter') : '',
      confidential: r.source === 'student_report',
      explanation: r.explanation || '',
      ongoing: !!r.ongoing,
      msgId: r.msgId,
      messagePreview: r.details?.messagePreview || '',
      createdAt: r.createdAt
    })),
    events: events.map((e) => ({
      _id: e._id,
      actorType: e.actorType,
      actorName: e.actorName || 'System',
      action: e.action,
      from: e.from || '',
      to: e.to || '',
      note: e.note || '',
      reason: e.reason || '',
      metadata: e.metadata || {},
      createdAt: e.createdAt
    })),
    restrictions: restrictions.map((r) => moderation.restrictionForAdmin(r)),
    activeRestrictions: active,
    canManage: canManage(req)
  };
}

// ---------------------------------------------------------------------------
// Reference data and overview
// ---------------------------------------------------------------------------

router.get('/meta', async (req, res) => {
  try {
    const [settings, reviewers] = await Promise.all([
      moderation.settingsFor(req.session.school_id),
      Admin.find({
        schoolId: req.session.school_id,
        role: { $in: moderation.REVIEWER_ROLES },
        isActive: { $ne: false }
      }).select('fullName username role').sort({ fullName: 1 }).lean()
    ]);
    const enabled = new Set(moderation.enabledCategoriesFor(settings));
    res.json({
      categories: moderation.CATEGORIES.map((value) => ({
        value,
        label: moderation.CATEGORY_META[value].label,
        description: moderation.CATEGORY_META[value].description,
        enabled: enabled.has(value)
      })),
      severities: moderation.SEVERITIES.map(severityView),
      statuses: Object.keys(moderation.STATUS_META).map(statusView),
      sources: moderation.SOURCES.map((value) => ({
        value,
        label: moderation.SOURCE_META[value].label,
        description: moderation.SOURCE_META[value].description
      })),
      reviewers: reviewers.map((a) => ({
        id: String(a._id),
        name: a.fullName || a.username,
        role: a.role
      })),
      settings: settingsView(settings),
      guidelines: GUIDELINES,
      scope: 'Direct student-to-student conversations only. Groups, channels and mixed-role conversations are excluded.',
      canManage: canManage(req),
      canConfigure: sessionCan(req.session, PERMISSIONS.CHAT_MODERATION_CONFIG)
    });
  } catch (err) {
    console.error('[chatModeration] meta', err);
    res.status(500).json({ error: 'Could not load monitor settings.' });
  }
});

router.get('/overview', async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const openStatus = { $in: moderation.OPEN_STATUSES };
    const [openAlerts, highPriorityAlerts, underReview, resolvedCases, flaggedRooms, totalCases] = await Promise.all([
      ModerationCase.countDocuments({ schoolId, status: 'new' }),
      ModerationCase.countDocuments({ schoolId, status: openStatus, severity: { $in: ['high', 'urgent'] } }),
      ModerationCase.countDocuments({ schoolId, status: 'under_review' }),
      ModerationCase.countDocuments({ schoolId, status: 'resolved' }),
      ModerationCase.distinct('roomId', { schoolId }),
      ModerationCase.countDocuments({ schoolId })
    ]);
    res.json({
      openAlerts,
      highPriorityAlerts,
      underReview,
      resolvedCases,
      flaggedConversations: flaggedRooms.length,
      totalCases
    });
  } catch (err) {
    console.error('[chatModeration] overview', err);
    res.status(500).json({ error: 'Could not load the alert overview.' });
  }
});

// ---------------------------------------------------------------------------
// Queue and conversations
// ---------------------------------------------------------------------------

router.get('/cases', async (req, res) => {
  try {
    const filter = buildCaseFilter(req);
    const page = clampInt(req.query.page, 1, 1, 100000);
    const limit = clampInt(req.query.limit, 20, 1, 50);
    const sort = req.query.sort === 'oldest'
      ? { lastActivityAt: 1 }
      : req.query.sort === 'priority'
        ? { severityRank: -1, lastActivityAt: -1 }
        : { lastActivityAt: -1 };

    const [total, items] = await Promise.all([
      ModerationCase.countDocuments(filter),
      ModerationCase.find(filter).sort(sort).skip((page - 1) * limit).limit(limit).lean()
    ]);
    res.json({
      items: items.map(caseSummary),
      page,
      limit,
      total,
      pages: Math.max(1, Math.ceil(total / limit))
    });
  } catch (err) {
    console.error('[chatModeration] cases', err);
    res.status(500).json({ error: 'Could not load the moderation queue.' });
  }
});

router.get('/conversations', async (req, res) => {
  try {
    const filter = buildCaseFilter(req);
    const page = clampInt(req.query.page, 1, 1, 100000);
    const limit = clampInt(req.query.limit, 20, 1, 50);
    // Group before paging so the page boundary follows the same "most recent
    // activity first" order the UI shows. distinct() returns rooms in storage
    // order, which made later pages look randomly sorted.
    const grouped = await ModerationCase.aggregate([
      // Aggregation does not run schema casting, so the tenant id must be an
      // ObjectId here even though find() would accept the session string.
      { $match: { ...filter, schoolId: new mongoose.Types.ObjectId(String(req.session.school_id)) } },
      { $group: { _id: '$roomId', latestAt: { $max: '$lastActivityAt' } } },
      { $sort: { latestAt: -1, _id: 1 } },
      {
        $facet: {
          total: [{ $count: 'count' }],
          rooms: [{ $skip: (page - 1) * limit }, { $limit: limit }]
        }
      }
    ]);
    const pageRooms = (grouped[0]?.rooms || []).map((row) => row._id);
    const totalRooms = grouped[0]?.total?.[0]?.count || 0;
    const rows = await ModerationCase.find({ ...filter, roomId: { $in: pageRooms } })
      .sort({ lastActivityAt: -1 }).lean();
    const byRoom = new Map();
    for (const row of rows) {
      const key = String(row.roomId);
      if (!byRoom.has(key)) byRoom.set(key, []);
      byRoom.get(key).push(row);
    }
    const items = pageRooms.map((roomId) => {
      const group = (byRoom.get(String(roomId)) || []).sort((a, b) => new Date(b.lastActivityAt) - new Date(a.lastActivityAt));
      const latest = group[0];
      return {
        roomId,
        caseCount: group.length,
        openCount: group.filter((c) => moderation.OPEN_STATUSES.includes(c.status)).length,
        latestCaseId: latest?._id,
        latestCaseRef: latest?.caseRef,
        latestAt: latest?.lastActivityAt,
        participantNames: latest?.participantNames || [],
        category: latest?.category,
        categoryLabel: latest ? moderation.categoryLabel(latest.category) : '',
        severity: latest?.severity,
        severityLabel: latest ? moderation.severityLabel(latest.severity) : '',
        status: latest?.status,
        statusLabel: latest ? moderation.statusLabel(latest.status) : ''
      };
    });
    res.json({
      items,
      page,
      limit,
      total: totalRooms,
      pages: Math.max(1, Math.ceil(totalRooms / limit))
    });
  } catch (err) {
    console.error('[chatModeration] conversations', err);
    res.status(500).json({ error: 'Could not load flagged conversations.' });
  }
});

router.get('/cases/:id', async (req, res) => {
  try {
    if (!isObjectId(req.params.id)) return res.status(404).json({ error: 'Case not found.' });
    const caseDoc = await ModerationCase.findOne({
      _id: req.params.id,
      schoolId: req.session.school_id
    });
    if (!caseDoc) return res.status(404).json({ error: 'Case not found.' });
    const detail = await caseDetail(req, caseDoc);
    if (!detail) {
      return res.status(410).json({ error: 'The conversation is no longer available for review.' });
    }
    res.json(detail);
  } catch (err) {
    console.error('[chatModeration] case detail', err);
    res.status(500).json({ error: 'Could not load this case.' });
  }
});

// ---------------------------------------------------------------------------
// Case workflow
// ---------------------------------------------------------------------------

router.patch('/cases/:id', manage, async (req, res) => {
  try {
    if (!isObjectId(req.params.id)) return res.status(404).json({ error: 'Case not found.' });
    const caseDoc = await ModerationCase.findOne({
      _id: req.params.id,
      schoolId: req.session.school_id
    });
    if (!caseDoc) return res.status(404).json({ error: 'Case not found.' });
    const me = actor(req);
    const changes = [];
    const auditDetails = {};

    const reason = String(req.body.reason || '').slice(0, 2000).trim();
    const nextStatus = String(req.body.status || '').trim();
    if (nextStatus) {
      if (!Object.prototype.hasOwnProperty.call(moderation.STATUS_META, nextStatus)) {
        return res.status(400).json({ error: 'Unknown case status.' });
      }
      if (moderation.RESOLVED_STATUSES.includes(nextStatus) && reason.length < 3) {
        return res.status(400).json({ error: 'Add a short resolution or dismissal reason.' });
      }
      if (nextStatus !== caseDoc.status) {
        const from = caseDoc.status;
        caseDoc.status = nextStatus;
        if (moderation.RESOLVED_STATUSES.includes(nextStatus)) {
          caseDoc.resolution = reason;
          caseDoc.resolvedAt = new Date();
          caseDoc.resolvedBy = me.id;
          caseDoc.resolvedByName = me.name;
        } else {
          caseDoc.resolution = '';
          caseDoc.resolvedAt = null;
          caseDoc.resolvedBy = '';
          caseDoc.resolvedByName = '';
        }
        changes.push({
          action: moderation.RESOLVED_STATUSES.includes(nextStatus)
            ? (nextStatus === 'dismissed' ? 'case_dismissed' : 'case_resolved')
            : 'status_changed',
          from,
          to: nextStatus,
          reason
        });
        auditDetails.status = { from, to: nextStatus };
      }
    }

    const nextSeverity = String(req.body.severity || '').trim();
    if (nextSeverity) {
      if (!moderation.SEVERITIES.includes(nextSeverity)) {
        return res.status(400).json({ error: 'Unknown severity.' });
      }
      if (nextSeverity !== caseDoc.severity) {
        const from = caseDoc.severity;
        caseDoc.severity = nextSeverity;
        caseDoc.severityRank = moderation.severityRank(nextSeverity);
        changes.push({ action: 'severity_changed', from, to: nextSeverity, reason });
        auditDetails.severity = { from, to: nextSeverity };
      }
    }

    if (Object.prototype.hasOwnProperty.call(req.body, 'assignedTo')) {
      const assignedTo = String(req.body.assignedTo || '').trim();
      let assignedToName = '';
      if (assignedTo) {
        const reviewer = await Admin.findOne({
          _id: assignedTo,
          schoolId: req.session.school_id,
          role: { $in: moderation.REVIEWER_ROLES },
          isActive: { $ne: false }
        }).select('fullName username').lean();
        if (!reviewer) return res.status(400).json({ error: 'Choose an active reviewer from this school.' });
        assignedToName = reviewer.fullName || reviewer.username;
      }
      if (assignedTo !== (caseDoc.assignedTo || '')) {
        changes.push({
          action: 'assigned',
          from: caseDoc.assignedToName || '',
          to: assignedToName || 'Unassigned',
          reason
        });
        caseDoc.assignedTo = assignedTo;
        caseDoc.assignedToName = assignedToName;
        if (assignedTo && caseDoc.status === 'new' && !nextStatus) {
          changes.push({ action: 'status_changed', from: 'new', to: 'under_review', reason: 'Assigned for review.' });
          caseDoc.status = 'under_review';
        }
        auditDetails.assignedTo = assignedTo;
        if (assignedTo) {
          notifyAdmins(req.session.school_id, {
            type: 'chat_moderation_assigned',
            caseId: String(caseDoc._id),
            caseRef: caseDoc.caseRef
          }, assignedTo);
        }
      }
    }

    if (!changes.length) return res.status(400).json({ error: 'No changes were supplied.' });

    await caseDoc.save();
    for (const change of changes) {
      await moderation.recordEvent({
        schoolId: req.session.school_id,
        caseId: caseDoc._id,
        actorType: 'admin',
        actorId: me.id,
        actorName: me.name,
        ...change
      });
    }
    await logAudit({
      schoolId: req.session.school_id,
      actorType: 'admin',
      actorId: me.id,
      action: 'chat_moderation_case_update',
      targetType: 'moderation_case',
      targetId: String(caseDoc._id),
      details: { caseRef: caseDoc.caseRef, ...auditDetails }
    });
    res.json({ status: 'ok', case: caseSummary(caseDoc) });
  } catch (err) {
    console.error('[chatModeration] case update', err);
    res.status(500).json({ error: 'Could not update this case.' });
  }
});

router.post('/cases/:id/notes', manage, async (req, res) => {
  try {
    if (!isObjectId(req.params.id)) return res.status(404).json({ error: 'Case not found.' });
    const note = String(req.body.note || '').trim();
    if (note.length < 2 || note.length > 4000) {
      return res.status(400).json({ error: 'A note must be between 2 and 4,000 characters.' });
    }
    const caseDoc = await ModerationCase.findOne({
      _id: req.params.id,
      schoolId: req.session.school_id
    });
    if (!caseDoc) return res.status(404).json({ error: 'Case not found.' });
    const me = actor(req);
    const event = await moderation.recordEvent({
      schoolId: req.session.school_id,
      caseId: caseDoc._id,
      actorType: 'admin',
      actorId: me.id,
      actorName: me.name,
      action: 'note',
      note,
      metadata: { privateToReviewers: true }
    });
    await logAudit({
      schoolId: req.session.school_id,
      actorType: 'admin',
      actorId: me.id,
      action: 'chat_moderation_note',
      targetType: 'moderation_case',
      targetId: String(caseDoc._id),
      details: { caseRef: caseDoc.caseRef, noteLength: note.length }
    });
    res.status(201).json({
      status: 'ok',
      event: {
        _id: event._id,
        actorName: event.actorName,
        action: event.action,
        note: event.note,
        createdAt: event.createdAt
      }
    });
  } catch (err) {
    console.error('[chatModeration] note', err);
    res.status(500).json({ error: 'Could not save the note.' });
  }
});

router.post('/cases/:id/actions', manage, async (req, res) => {
  try {
    if (!isObjectId(req.params.id)) return res.status(404).json({ error: 'Case not found.' });
    const type = String(req.body.type || '').trim();
    if (!['warning', 'restriction', 'escalation'].includes(type)) {
      return res.status(400).json({ error: 'Choose a supported moderation action.' });
    }
    const reason = String(req.body.reason || '').trim().slice(0, 1000);
    if (reason.length < 3) return res.status(400).json({ error: 'Add a short reason for this action.' });

    const caseDoc = await ModerationCase.findOne({
      _id: req.params.id,
      schoolId: req.session.school_id
    });
    if (!caseDoc) return res.status(404).json({ error: 'Case not found.' });
    const conversation = await moderation.resolveConversation(caseDoc.roomId, req.session.school_id, { requireActive: false });
    if (!conversation.ok) return res.status(410).json({ error: 'The conversation is no longer available for review.' });
    const requestedStudentId = String(req.body.studentId || '').trim();
    const studentId = requestedStudentId || caseDoc.reportedStudentIds?.[0];
    if (studentId && !(caseDoc.reportedStudentIds || []).map(String).includes(String(studentId))) {
      return res.status(400).json({ error: 'Choose a student named in this case.' });
    }
    const me = actor(req);
    const student = studentId
      ? await Student.findOne({ schoolId: req.session.school_id, studentId }).select('studentId firstName lastName').lean()
      : null;

    if (type === 'escalation') {
      const from = caseDoc.severity;
      caseDoc.severity = 'urgent';
      caseDoc.severityRank = moderation.severityRank('urgent');
      caseDoc.status = caseDoc.status === 'new' ? 'under_review' : caseDoc.status;
      await caseDoc.save();
      await moderation.recordEvent({
        schoolId: req.session.school_id,
        caseId: caseDoc._id,
        actorType: 'admin',
        actorId: me.id,
        actorName: me.name,
        action: 'escalation',
        from,
        to: 'urgent',
        reason
      });
      await logAudit({
        schoolId: req.session.school_id,
        actorType: 'admin',
        actorId: me.id,
        action: 'chat_moderation_escalate',
        targetType: 'moderation_case',
        targetId: String(caseDoc._id),
        details: { caseRef: caseDoc.caseRef, from, to: 'urgent' }
      });
      await moderation.notifyReviewers(req.session.school_id, caseDoc);
      return res.json({ status: 'ok', action: 'escalation', case: caseSummary(caseDoc) });
    }

    if (!student) {
      return res.status(400).json({ error: 'This case has no reported student to act on.' });
    }

    if (type === 'warning') {
      if (caseDoc.status === 'new') {
        caseDoc.status = 'under_review';
        await caseDoc.save();
        await moderation.recordEvent({
          schoolId: req.session.school_id,
          caseId: caseDoc._id,
          actorType: 'admin',
          actorId: me.id,
          actorName: me.name,
          action: 'status_changed',
          from: 'new',
          to: 'under_review',
          reason: 'A moderation action was recorded.'
        });
      }
      const notification = await Notification.create({
        schoolId: req.session.school_id,
        type: 'warning',
        title: 'Chat safety reminder',
        content: `A member of school staff reviewed a conversation and asked you to follow the community guidelines. Reason: ${reason}`,
        recipientType: 'student',
        recipientId: studentId,
        link: '/student/chat'
      });
      notifyStudents(req.session.school_id, { type: 'notification', notification }, studentId);
      await moderation.recordEvent({
        schoolId: req.session.school_id,
        caseId: caseDoc._id,
        actorType: 'admin',
        actorId: me.id,
        actorName: me.name,
        action: 'warning',
        to: studentId,
        reason
      });
      await logAudit({
        schoolId: req.session.school_id,
        actorType: 'admin',
        actorId: me.id,
        action: 'chat_moderation_warning',
        targetType: 'student',
        targetId: studentId,
        details: { caseRef: caseDoc.caseRef, reasonLength: reason.length }
      });
      return res.json({ status: 'ok', action: 'warning' });
    }

    // restriction
    const existing = await moderation.activeRestriction(req.session.school_id, studentId);
    if (existing) {
      return res.status(409).json({ error: 'This student already has an active messaging restriction.' });
    }
    const durationHours = clampInt(req.body.durationHours, 24, 1, 168);
    const expiresAt = new Date(Date.now() + durationHours * 60 * 60 * 1000);
    const restriction = await ChatRestriction.create({
      schoolId: req.session.school_id,
      studentId,
      caseId: caseDoc._id,
      scope: 'messaging',
      reason,
      expiresAt,
      createdBy: me.id,
      createdByName: me.name
    });
    if (caseDoc.status === 'new') {
      caseDoc.status = 'under_review';
      await caseDoc.save();
      await moderation.recordEvent({
        schoolId: req.session.school_id,
        caseId: caseDoc._id,
        actorType: 'admin',
        actorId: me.id,
        actorName: me.name,
        action: 'status_changed',
        from: 'new',
        to: 'under_review',
        reason: 'A moderation action was recorded.'
      });
    } else {
      await caseDoc.save();
    }
    const notification = await Notification.create({
      schoolId: req.session.school_id,
      type: 'warning',
      title: 'Messaging temporarily restricted',
      content: `You can read conversations but cannot send new messages until ${expiresAt.toLocaleString()}. Reason: ${reason}`,
      recipientType: 'student',
      recipientId: studentId,
      link: '/student/chat'
    });
    notifyStudents(req.session.school_id, { type: 'notification', notification }, studentId);
    await moderation.recordEvent({
      schoolId: req.session.school_id,
      caseId: caseDoc._id,
      actorType: 'admin',
      actorId: me.id,
      actorName: me.name,
      action: 'restriction',
      to: studentId,
      reason,
      metadata: { restrictionId: String(restriction._id), expiresAt, durationHours }
    });
    await logAudit({
      schoolId: req.session.school_id,
      actorType: 'admin',
      actorId: me.id,
      action: 'chat_moderation_restriction',
      targetType: 'student',
      targetId: studentId,
      details: { caseRef: caseDoc.caseRef, durationHours, reasonLength: reason.length }
    });
    res.status(201).json({
      status: 'ok',
      action: 'restriction',
      restriction: moderation.restrictionForAdmin(restriction)
    });
  } catch (err) {
    console.error('[chatModeration] action', err);
    res.status(500).json({ error: 'Could not complete this moderation action.' });
  }
});

router.post('/restrictions/:id/revoke', manage, async (req, res) => {
  try {
    if (!isObjectId(req.params.id)) return res.status(404).json({ error: 'Restriction not found.' });
    const reason = String(req.body.reason || '').trim().slice(0, 1000);
    if (reason.length < 3) return res.status(400).json({ error: 'Add a short reason for lifting the restriction.' });
    const restriction = await ChatRestriction.findOne({
      _id: req.params.id,
      schoolId: req.session.school_id
    });
    if (!restriction) return res.status(404).json({ error: 'Restriction not found.' });
    if (restriction.revokedAt) return res.status(409).json({ error: 'This restriction has already been lifted.' });
    const me = actor(req);
    restriction.revokedAt = new Date();
    restriction.revokedBy = me.id;
    restriction.revokedByName = me.name;
    restriction.revokedReason = reason;
    await restriction.save();
    if (restriction.caseId) {
      await moderation.recordEvent({
        schoolId: req.session.school_id,
        caseId: restriction.caseId,
        actorType: 'admin',
        actorId: me.id,
        actorName: me.name,
        action: 'restriction_revoked',
        to: restriction.studentId,
        reason,
        metadata: { restrictionId: String(restriction._id) }
      });
    }
    const notification = await Notification.create({
      schoolId: req.session.school_id,
      type: 'system',
      title: 'Messaging restriction lifted',
      content: `Your messaging restriction has been lifted. Reason: ${reason}`,
      recipientType: 'student',
      recipientId: restriction.studentId,
      link: '/student/chat'
    });
    notifyStudents(req.session.school_id, { type: 'notification', notification }, restriction.studentId);
    await logAudit({
      schoolId: req.session.school_id,
      actorType: 'admin',
      actorId: me.id,
      action: 'chat_moderation_restriction_revoked',
      targetType: 'student',
      targetId: restriction.studentId,
      details: { restrictionId: String(restriction._id), reasonLength: reason.length }
    });
    res.json({ status: 'ok' });
  } catch (err) {
    console.error('[chatModeration] revoke restriction', err);
    res.status(500).json({ error: 'Could not lift this restriction.' });
  }
});

// ---------------------------------------------------------------------------
// Activity and detection settings
// ---------------------------------------------------------------------------

router.get('/activity', async (req, res) => {
  try {
    const limit = clampInt(req.query.limit, 8, 1, 50);
    const events = await ModerationEvent.find({
      schoolId: req.session.school_id,
      action: { $nin: ['alert_added'] }
    }).sort({ createdAt: -1 }).limit(limit).lean();
    const caseIds = [...new Set(events.map((e) => String(e.caseId)))];
    const cases = await ModerationCase.find({
      schoolId: req.session.school_id,
      _id: { $in: caseIds }
    }).select('caseRef category').lean();
    const map = new Map(cases.map((c) => [String(c._id), c]));
    res.json({
      items: events.map((e) => {
        const c = map.get(String(e.caseId));
        return {
          _id: e._id,
          caseId: e.caseId,
          caseRef: c?.caseRef || '',
          category: c?.category || '',
          categoryLabel: c ? moderation.categoryLabel(c.category) : '',
          actorName: e.actorName || 'System',
          action: e.action,
          from: e.from || '',
          to: e.to || '',
          // Notes are only shown inside the case workspace, not in the feed.
          createdAt: e.createdAt
        };
      })
    });
  } catch (err) {
    console.error('[chatModeration] activity', err);
    res.status(500).json({ error: 'Could not load recent moderation activity.' });
  }
});

router.get('/settings', configure, async (req, res) => {
  try {
    const settings = await moderation.settingsFor(req.session.school_id);
    res.json({ settings: settingsView(settings) });
  } catch (err) {
    console.error('[chatModeration] settings', err);
    res.status(500).json({ error: 'Could not load detection settings.' });
  }
});

router.patch('/settings', configure, async (req, res) => {
  try {
    const current = await moderation.settingsFor(req.session.school_id);
    const me = actor(req);
    const updates = {};
    if (req.body.spamWindowMinutes !== undefined) {
      updates.spamWindowMinutes = clampInt(req.body.spamWindowMinutes, current?.spamWindowMinutes || 1, 1, 60);
    }
    if (req.body.spamMessageLimit !== undefined) {
      updates.spamMessageLimit = clampInt(req.body.spamMessageLimit, current?.spamMessageLimit || 8, 3, 50);
    }
    if (req.body.repeatAlertWindowHours !== undefined) {
      updates.repeatAlertWindowHours = clampInt(req.body.repeatAlertWindowHours, current?.repeatAlertWindowHours || 24, 1, 168);
    }
    if (req.body.rulesEnabled !== undefined) updates.rulesEnabled = !!req.body.rulesEnabled;
    if (req.body.aiEnabled !== undefined) updates.aiEnabled = !!req.body.aiEnabled;
    if (req.body.enabledCategories !== undefined) {
      if (!Array.isArray(req.body.enabledCategories)) {
        return res.status(400).json({ error: 'Report categories must be a list.' });
      }
      const enabled = [...new Set(req.body.enabledCategories.map(String))]
        .filter((category) => moderation.CATEGORIES.includes(category));
      if (!enabled.length) {
        return res.status(400).json({ error: 'Keep at least one report category enabled.' });
      }
      updates.enabledCategories = enabled;
    }
    if (!Object.keys(updates).length) return res.status(400).json({ error: 'No settings were supplied.' });
    updates.updatedBy = me.id;
    updates.updatedByName = me.name;
    updates.updatedAt = new Date();
    const saved = await ChatModerationSetting.findOneAndUpdate(
      { schoolId: req.session.school_id },
      { $set: updates },
      { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true }
    );
    await logAudit({
      schoolId: req.session.school_id,
      actorType: 'admin',
      actorId: me.id,
      action: 'chat_moderation_settings_update',
      targetType: 'chat_moderation_settings',
      targetId: String(saved._id),
      details: updates
    });
    res.json({ settings: settingsView(saved) });
  } catch (err) {
    console.error('[chatModeration] settings update', err);
    res.status(500).json({ error: 'Could not save detection settings.' });
  }
});

module.exports = router;
