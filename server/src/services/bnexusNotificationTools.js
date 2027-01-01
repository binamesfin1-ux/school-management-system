// ---------------------------------------------------------------------------
// BnexusAI notification tools.
//
// Reads and mark-read actions share the Notification Center's audience and
// recipient scoping (services/notificationAudience.js), so the assistant can
// never see or mutate another person's inbox. Marking read is confirmation-gated
// and re-validated on the confirmed pass.
// ---------------------------------------------------------------------------

const mongoose = require('mongoose');
const { Notification, StudentWarning, PlatformAnnouncement } = require('../models');
const {
  PLATFORM_PREFIX,
  platformNoticeQuery,
  platformNotifications,
  studentAudiences,
  adminAudiences,
  matches,
  visibleQuery,
  applyTargetFilter,
  isOwnAd
} = require('./notificationAudience');

const LEVEL = 2;
const MAX_ROWS = 20;
const STAFF_ROLES = new Set([
  'homeroom_teacher', 'subject_teacher', 'academics', 'registrar',
  'cafeteria_manager', 'admin', 'director'
]);

function roleAllowed(ctx) {
  if (ctx && ctx.portal === 'student' && ctx.role === 'student') return true;
  return !!(ctx && ctx.portal !== 'student' && STAFF_ROLES.has(ctx.role));
}

function denied(ctx, tool, detail) {
  return {
    ok: false,
    reason: 'denied',
    tool,
    direct: true,
    summary: 'Request denied by the permission layer.',
    blocks: [{
      type: 'denied',
      title: 'This is outside your access',
      body: detail || `As a ${ctx.roleLabel}, you don't have permission to run that operation. I can help you with what EduProject already allows your role to access.`
    }]
  };
}

function invalid(tool, message) {
  return {
    ok: false,
    reason: 'invalid',
    tool,
    direct: true,
    summary: message,
    blocks: [{ type: 'insight', tone: 'warning', title: 'Not completed', lines: [message] }]
  };
}

function notFound(tool, message) {
  return {
    ok: false,
    reason: 'not_found',
    tool,
    direct: true,
    summary: message,
    blocks: [{ type: 'insight', tone: 'info', title: 'Nothing matched', lines: [message] }]
  };
}

function confirmation(tool, { summary, affected = 0, blocks = [], audit = null }) {
  return {
    ok: true,
    tool,
    level: LEVEL,
    affected,
    requiresConfirmation: true,
    summary,
    blocks,
    audit
  };
}

function completed(tool, { summary, affected = 0, blocks = [], audit = null }) {
  return {
    ok: true,
    tool,
    level: LEVEL,
    affected,
    summary,
    blocks,
    direct: true,
    audit
  };
}

function auditMeta(action, targetType, targetId, details = {}) {
  return { action, targetType, targetId: String(targetId || ''), details };
}

function clip(value, max = 160) {
  const s = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function today(value) {
  try { return new Date(value).toISOString().slice(0, 10); } catch { return '—'; }
}

function intArg(value, fallback, min, max) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n)) return null;
  if (n < min || n > max) return null;
  return n;
}

function boolArg(value) {
  return value === true || value === 'true' || value === 1 || value === '1';
}

function staffSession(ctx) {
  return {
    school_id: ctx.schoolId,
    admin_id: ctx.identity.id,
    liveRole: ctx.role,
    role: ctx.role,
    homeroom_grade: ctx.homeroomGrade
  };
}

async function studentFeed(ctx) {
  const studentId = ctx.student.studentId;
  const audiences = studentAudiences(ctx.student);
  const all = await Notification.find({
    schoolId: ctx.schoolId,
    ...visibleQuery('student')
  }).sort({ createdAt: -1 }).lean();
  const mine = applyTargetFilter(all, studentId, audiences).map((n) => ({
    _id: n._id,
    title: n.title || '',
    content: n.content || '',
    type: n.type || 'system',
    link: n.link || '',
    createdAt: n.createdAt,
    isRead: (n.readBy || []).includes(studentId)
  }));
  const warnings = await StudentWarning.find({
    schoolId: ctx.schoolId,
    studentId,
    isRead: false
  }).sort({ sentAt: -1 }).limit(MAX_ROWS).lean();
  return { mine, warnings };
}

async function staffFeed(ctx) {
  const session = staffSession(ctx);
  const adminKey = String(ctx.identity.id);
  const audiences = await adminAudiences(session);
  const all = await Notification.find({
    schoolId: ctx.schoolId,
    ...visibleQuery('admin')
  }).sort({ createdAt: -1 }).lean();
  const mine = applyTargetFilter(all, adminKey, audiences)
    .filter((n) => !isOwnAd(n, adminKey))
    .map((n) => ({
      _id: n._id,
      title: n.title || '',
      content: n.content || '',
      type: n.type || 'system',
      link: n.link || '',
      createdAt: n.createdAt,
      isRead: (n.readBy || []).includes(adminKey)
    }));
  const notices = (await platformNotifications(session, adminKey)).map((n) => ({
    _id: n._id,
    title: n.title || '',
    content: n.content || '',
    type: n.type || 'announcement',
    link: n.link || '',
    createdAt: n.createdAt,
    isRead: !!n.isRead,
    platform: true
  }));
  return { mine: [...notices, ...mine], warnings: [] };
}

function notificationBlocks(page, warnings, unreadCount) {
  const blocks = [{
    type: 'stats',
    items: [
      { label: 'Notifications', value: page.total },
      { label: 'Unread', value: unreadCount },
      ...(warnings ? [{ label: 'Unread warnings', value: warnings.length }] : [])
    ]
  }];
  if (page.items.length) {
    blocks.push({
      type: 'table',
      title: 'Recent notifications',
      columns: ['Title', 'Type', 'Date', 'Status', 'Message'],
      rows: page.items.map((n) => [
        n.title || '(no title)',
        n.type,
        today(n.createdAt),
        n.isRead ? 'Read' : 'Unread',
        clip(n.content, 200)
      ])
    });
  }
  if (warnings && warnings.length) {
    blocks.push({
      type: 'table',
      title: 'Unread warnings',
      columns: ['Level', 'Message', 'Date'],
      rows: warnings.map((w) => [w.level || 'Soft', clip(w.message, 200), today(w.sentAt)])
    });
  }
  return blocks;
}

function summarize(page, warnings, unreadCount) {
  const parts = [`${page.total} notification(s), ${unreadCount} unread.`];
  if (warnings && warnings.length) parts.push(`${warnings.length} unread warning(s).`);
  const recent = page.items.slice(0, 3).map((n) => {
    const label = n.title ? `${n.title}: ` : '';
    return `${label}${clip(n.content, 100)}${n.isRead ? '' : ' (unread)'}`;
  });
  if (recent.length) parts.push(`Recent: ${recent.join(' | ')}.`);
  return parts.join(' ');
}

// ---- Level 1: read the signed-in user's notification feed ------------------

async function listNotifications(ctx, args = {}) {
  const tool = 'list_notifications';
  if (!roleAllowed(ctx)) return denied(ctx, tool);
  const limit = intArg(args.limit, 10, 1, MAX_ROWS);
  const offset = intArg(args.offset, 0, 0, 10000);
  if (limit == null) return invalid(tool, `Choose a limit between 1 and ${MAX_ROWS}.`);
  if (offset == null) return invalid(tool, 'Choose a valid offset.');
  const unreadOnly = boolArg(args.unreadOnly ?? args.unread);

  if (ctx.portal === 'student') {
    const feed = await studentFeed(ctx);
    const filtered = unreadOnly ? feed.mine.filter((n) => !n.isRead) : feed.mine;
    const items = filtered.slice(offset, offset + limit);
    const unreadCount = feed.mine.filter((n) => !n.isRead).length + feed.warnings.length;
    const page = { total: filtered.length, items };
    return {
      ok: true,
      tool,
      level: 1,
      affected: items.length,
      summary: summarize(page, feed.warnings, unreadCount),
      blocks: notificationBlocks(page, feed.warnings, unreadCount)
    };
  }

  const feed = await staffFeed(ctx);
  const filtered = unreadOnly ? feed.mine.filter((n) => !n.isRead) : feed.mine;
  const items = filtered.slice(offset, offset + limit);
  const unreadCount = feed.mine.filter((n) => !n.isRead).length;
  const page = { total: filtered.length, items };
  return {
    ok: true,
    tool,
    level: 1,
    affected: items.length,
    summary: summarize(page, [], unreadCount),
    blocks: notificationBlocks(page, [], unreadCount)
  };
}

// ---- Level 2: mark notification(s) read (confirmation-gated) ----------------

function parseReadTarget(args) {
  const notificationId = String(args.notificationId || '').trim();
  const warningId = String(args.warningId || '').trim();
  const all = boolArg(args.all);
  return { notificationId, warningId, all };
}

async function resolveStudentReadTarget(ctx, target) {
  const studentId = ctx.student.studentId;
  if (target.notificationId && target.warningId) {
    // Both may be marked together; resolve each.
  }
  if (target.all) {
    const feed = await studentFeed(ctx);
    const ids = await Notification.find({
      schoolId: ctx.schoolId,
      ...visibleQuery('student')
    }).select('_id recipientId audiences').lean();
    const visibleIds = applyTargetFilter(ids, studentId, studentAudiences(ctx.student)).map((n) => n._id);
    const warnings = await StudentWarning.find({ schoolId: ctx.schoolId, studentId, isRead: false }).select('_id').lean();
    return {
      kind: 'all',
      notificationIds: visibleIds,
      warningIds: warnings.map((w) => w._id),
      unread: feed.mine.filter((n) => !n.isRead).length + feed.warnings.length
    };
  }

  const out = { kind: 'one', notification: null, warning: null };
  if (target.notificationId) {
    if (!mongoose.isValidObjectId(target.notificationId)) return { error: 'invalid-notification' };
    const row = await Notification.findOne({
      _id: target.notificationId,
      schoolId: ctx.schoolId,
      ...visibleQuery('student')
    }).lean();
    if (!row || !matches(row, studentId, studentAudiences(ctx.student))) return { error: 'missing-notification' };
    out.notification = {
      id: row._id,
      title: row.title || '(no title)',
      content: row.content || '',
      wasRead: (row.readBy || []).includes(studentId)
    };
  }
  if (target.warningId) {
    if (!mongoose.isValidObjectId(target.warningId)) return { error: 'invalid-warning' };
    const row = await StudentWarning.findOne({
      _id: target.warningId,
      schoolId: ctx.schoolId,
      studentId
    }).lean();
    if (!row) return { error: 'missing-warning' };
    out.warning = { id: row._id, level: row.level || 'Soft', message: row.message || '', wasRead: !!row.isRead };
  }
  return out;
}

async function resolveStaffReadTarget(ctx, target) {
  const adminKey = String(ctx.identity.id);
  const session = staffSession(ctx);
  const audiences = await adminAudiences(session);

  if (target.all) {
    const rows = await Notification.find({
      schoolId: ctx.schoolId,
      ...visibleQuery('admin')
    }).select('_id recipientId audiences type createdBy readBy').lean();
    const visible = applyTargetFilter(rows, adminKey, audiences).filter((n) => !isOwnAd(n, adminKey));
    const unreadRows = visible.filter((n) => !(n.readBy || []).includes(adminKey));
    const platformIds = [];
    if (ctx.role === 'admin' || ctx.role === 'director') {
      const notices = await PlatformAnnouncement.find(platformNoticeQuery(session)).select('_id readBy').lean();
      for (const notice of notices) {
        if (!(notice.readBy || []).includes(adminKey)) platformIds.push(notice._id);
      }
    }
    return {
      kind: 'all',
      notificationIds: visible.map((n) => n._id),
      platformIds,
      unread: unreadRows.length + platformIds.length
    };
  }

  const out = { kind: 'one', notification: null, platform: null };
  if (target.notificationId) {
    if (target.notificationId.startsWith(PLATFORM_PREFIX)) {
      if (ctx.role !== 'admin' && ctx.role !== 'director') return { error: 'missing-notification' };
      const id = target.notificationId.slice(PLATFORM_PREFIX.length);
      if (!mongoose.isValidObjectId(id)) return { error: 'invalid-notification' };
      const row = await PlatformAnnouncement.findOne({
        _id: id,
        ...platformNoticeQuery(session)
      }).lean();
      if (!row) return { error: 'missing-notification' };
      out.platform = {
        id: row._id,
        title: row.title || '(no title)',
        content: row.body || '',
        wasRead: (row.readBy || []).includes(adminKey)
      };
    } else {
      if (!mongoose.isValidObjectId(target.notificationId)) return { error: 'invalid-notification' };
      const row = await Notification.findOne({
        _id: target.notificationId,
        schoolId: ctx.schoolId,
        ...visibleQuery('admin')
      }).lean();
      if (!row || !matches(row, adminKey, audiences) || isOwnAd(row, adminKey)) return { error: 'missing-notification' };
      out.notification = {
        id: row._id,
        title: row.title || '(no title)',
        content: row.content || '',
        wasRead: (row.readBy || []).includes(adminKey)
      };
    }
  }
  return out;
}

async function markNotificationsRead(ctx, args = {}, options = {}) {
  const tool = 'mark_notifications_read';
  if (!roleAllowed(ctx)) return denied(ctx, tool);
  const target = parseReadTarget(args);
  if (!target.notificationId && !target.warningId && !target.all) {
    return invalid(tool, 'Choose a notification or warning to mark read, or ask to mark all read.');
  }
  if (target.all && (target.notificationId || target.warningId)) {
    return invalid(tool, 'Choose specific notification(s) or mark all read, not both.');
  }
  if (ctx.portal !== 'student' && target.warningId) {
    return invalid(tool, 'Staff warnings are not part of the staff notification feed.');
  }

  const resolved = ctx.portal === 'student'
    ? await resolveStudentReadTarget(ctx, target)
    : await resolveStaffReadTarget(ctx, target);

  if (resolved.error === 'invalid-notification') return invalid(tool, 'That notification id is not valid.');
  if (resolved.error === 'invalid-warning') return invalid(tool, 'That warning id is not valid.');
  if (resolved.error) return notFound(tool, 'That item is not in your notification feed.');
  if (resolved.kind !== 'all' && !resolved.notification && !resolved.warning && !resolved.platform) {
    return notFound(tool, 'That item is not in your notification feed.');
  }

  let summary = '';
  let affected = 0;
  let targetId = '';
  let auditAction = 'notification_mark_read';
  let details = {};
  const previewLines = [];

  if (resolved.kind === 'all') {
    affected = resolved.unread;
    auditAction = 'notification_mark_all_read';
    targetId = ctx.portal === 'student' ? ctx.student.studentId : String(ctx.identity.id);
    details = { scope: 'all' };
    summary = affected
      ? `Mark all notifications read (${affected} unread item(s)).`
      : 'Mark all notifications read (nothing is currently unread).';
    previewLines.push(summary);
  } else if (resolved.notification) {
    affected += 1;
    targetId = String(resolved.notification.id);
    const label = resolved.notification.title;
    summary = resolved.notification.wasRead
      ? `Notification "${label}" is already read.`
      : `Mark notification "${label}" as read.`;
    details = { kind: 'notification', title: label, alreadyRead: resolved.notification.wasRead };
    previewLines.push(`${label}${resolved.notification.wasRead ? ' (already read)' : ''}`);
  } else if (resolved.warning) {
    affected += 1;
    targetId = String(resolved.warning.id);
    summary = resolved.warning.wasRead
      ? 'That warning is already read.'
      : `Mark warning read: "${clip(resolved.warning.message, 120)}".`;
    details = { kind: 'warning', level: resolved.warning.level, alreadyRead: resolved.warning.wasRead };
    previewLines.push(summary);
  } else if (resolved.platform) {
    affected += 1;
    targetId = `${PLATFORM_PREFIX}${resolved.platform.id}`;
    summary = resolved.platform.wasRead
      ? `Notice "${resolved.platform.title}" is already read.`
      : `Mark notice "${resolved.platform.title}" as read.`;
    details = { kind: 'platform_notice', title: resolved.platform.title, alreadyRead: resolved.platform.wasRead };
    previewLines.push(summary);
  }
  // A specific request can include both a Notification and a StudentWarning.
  if (resolved.kind === 'one' && resolved.notification && resolved.warning) {
    affected = 2;
    summary = `Mark notification "${resolved.notification.title}" and warning "${clip(resolved.warning.message, 80)}" as read.`;
    targetId = `${resolved.notification.id}:${resolved.warning.id}`;
    details = { kind: 'notification_and_warning' };
    previewLines.splice(0, previewLines.length, summary);
  }

  if (!options.confirmed) {
    return confirmation(tool, {
      summary,
      affected,
      blocks: [{
        type: 'insight',
        title: 'Mark-read prepared',
        tone: 'info',
        lines: [...previewLines, 'Nothing is marked until you confirm.'].slice(0, 8)
      }],
      audit: auditMeta(auditAction, 'notification', targetId, details)
    });
  }

  const adminKey = ctx.portal === 'student' ? ctx.student.studentId : String(ctx.identity.id);
  if (ctx.portal === 'student') {
    if (resolved.kind === 'all') {
      if (resolved.notificationIds.length) {
        await Notification.updateMany(
          { _id: { $in: resolved.notificationIds }, schoolId: ctx.schoolId },
          { $addToSet: { readBy: adminKey } }
        );
      }
      if (resolved.warningIds.length) {
        await StudentWarning.updateMany(
          { _id: { $in: resolved.warningIds }, schoolId: ctx.schoolId, studentId: adminKey },
          { $set: { isRead: true } }
        );
      }
    } else {
      if (resolved.notification) {
        await Notification.updateOne(
          { _id: resolved.notification.id, schoolId: ctx.schoolId },
          { $addToSet: { readBy: adminKey } }
        );
      }
      if (resolved.warning) {
        await StudentWarning.updateOne(
          { _id: resolved.warning.id, schoolId: ctx.schoolId, studentId: adminKey },
          { $set: { isRead: true } }
        );
      }
    }
  } else if (resolved.kind === 'all') {
    if (resolved.notificationIds.length) {
      await Notification.updateMany(
        { _id: { $in: resolved.notificationIds }, schoolId: ctx.schoolId },
        { $addToSet: { readBy: adminKey } }
      );
    }
    if (resolved.platformIds.length) {
      await PlatformAnnouncement.updateMany(
        { _id: { $in: resolved.platformIds } },
        { $addToSet: { readBy: adminKey } }
      );
    }
  } else {
    if (resolved.notification) {
      await Notification.updateOne(
        { _id: resolved.notification.id, schoolId: ctx.schoolId },
        { $addToSet: { readBy: adminKey } }
      );
    }
    if (resolved.platform) {
      await PlatformAnnouncement.updateOne(
        { _id: resolved.platform.id },
        { $addToSet: { readBy: adminKey } }
      );
    }
  }

  const doneSummary = resolved.kind === 'all'
    ? `Marked ${affected} notification item(s) as read.`
    : (summary.startsWith('Mark ') ? summary.replace(/^Mark /, 'Marked ').replace(/\.$/, '') + '.' : summary);

  return completed(tool, {
    summary: doneSummary,
    affected,
    blocks: [{
      type: 'insight',
      tone: 'success',
      title: 'Notifications updated',
      lines: [doneSummary, 'Your notification feed now shows the read state.']
    }],
    audit: auditMeta(auditAction, 'notification', targetId, details)
  });
}

module.exports = {
  listNotifications,
  markNotificationsRead
};
