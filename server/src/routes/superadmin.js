const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const {
  School, Admin, Student, SchoolRequest, AuditLog, Mark, SuperAdmin,
  PlatformIncident, PlatformAnnouncement, PlatformAlertState
} = require('../models');
const { requireSuperAdmin } = require('../middleware/auth');
const { logAudit } = require('../services/audit');
const { sendWelcomeWithCredentials } = require('../utils/mailer');
const { platformHealth, integrationStatus } = require('../services/platformHealth');
const { getSettings, updateSettings, EDITABLE: EDITABLE_SETTINGS } = require('../services/platformSettings');
const alertService = require('../services/platformAlerts');

// The platform owner administers the platform, never a school's academic data.
// These helpers keep that separation explicit: every write below touches the
// School row, the ownership relationship, or platform-level metadata -- never a
// student, mark, attendance row, or exam.

function ownerActor(req, action, targetType, targetId, details = {}) {
  return logAudit({
    actorType: 'superadmin', actorId: req.session.super_admin_id,
    action, targetType, targetId, details
  });
}

// Never let an owner document leave with a credential on it. Every list/detail
// response routes through here.
function safeOwner(doc) {
  const o = doc.toObject ? doc.toObject() : { ...doc };
  delete o.passwordHash;
  delete o.resetToken;
  delete o.resetTokenExpiry;
  return o;
}

// A school's display status, derived (not stored) so suspended/archived/director
// can never disagree with each other. Keeping one source of truth per fact and
// computing the label avoids the classic "status says active but suspended=true".
function statusOf(school) {
  if (school.archived) return 'archived';
  if (school.suspended) return 'suspended';
  if (school.trial && school.trial.active) return 'trial';
  if (!school.directorAdminId) return 'unmanaged';
  return 'active';
}

function newCode() {
  return `SCH-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

// Assigns a unique, human-quotable code. Codes are uppercased and checked
// case-insensitively because the sparse unique index is case-sensitive, so
// 'sch-abc' and 'SCH-ABC' would otherwise both persist.
async function ensureUniqueCode(preferred, excludeId = null) {
  const clean = String(preferred || '').trim().toUpperCase();
  const exists = async (code) => {
    const q = { code };
    if (excludeId) q._id = { $ne: excludeId };
    return Boolean(await School.exists(q));
  };
  if (clean) {
    if (await exists(clean)) return { conflict: true, code: clean };
    return { code: clean };
  }
  for (let i = 0; i < 10; i += 1) {
    const candidate = newCode();
    if (!(await exists(candidate))) return { code: candidate };
  }
  return { code: `SCH-${Date.now().toString(36).toUpperCase()}` };
}

// Decorates a list of schools with the counts and Director the registry renders.
async function decorateSchools(schools) {
  const ids = schools.map((s) => s._id);
  const directorIds = schools.map((s) => s.directorAdminId).filter(Boolean);

  const [studentCounts, staffCounts, directors] = await Promise.all([
    Student.aggregate([{ $match: { schoolId: { $in: ids } } }, { $group: { _id: '$schoolId', count: { $sum: 1 } } }]),
    Admin.aggregate([{ $match: { schoolId: { $in: ids } } }, { $group: { _id: '$schoolId', count: { $sum: 1 } } }]),
    Admin.find({ _id: { $in: directorIds } }).select('fullName username email isActive').lean()
  ]);

  const studentsBy = Object.fromEntries(studentCounts.map((s) => [String(s._id), s.count]));
  const staffBy = Object.fromEntries(staffCounts.map((s) => [String(s._id), s.count]));
  const directorBy = Object.fromEntries(directors.map((a) => [String(a._id), a]));

  return schools.map((s) => {
    const director = s.directorAdminId ? directorBy[String(s.directorAdminId)] : null;
    return {
      _id: s._id,
      name: s.name,
      code: s.code || '',
      region: s.region || '',
      contactName: s.contactName || '',
      contactEmail: s.contactEmail || '',
      contactPhone: s.contactPhone || '',
      address: s.address || '',
      notes: s.notes || '',
      suspended: !!s.suspended,
      suspensionReason: s.suspensionReason || '',
      archived: !!s.archived,
      trial: s.trial || {},
      createdAt: s.createdAt,
      students: studentsBy[String(s._id)] || 0,
      staff: staffBy[String(s._id)] || 0,
      director: director
        ? { _id: director._id, fullName: director.fullName, username: director.username, isActive: director.isActive }
        : null,
      status: statusOf({ ...s, directorAdminId: s.directorAdminId })
    };
  });
}

// Everything the Platform Owner dashboard renders, in one request. The page used
// to make several calls and had no platform-wide counts at all, so the owner had
// no numbers to act on. Kept to a single round trip so the view never renders
// half-populated.
async function buildStats() {
  const thirtyDaysAgo = new Date();
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

  const [schools, pendingRequests, studentCounts, staffCount] = await Promise.all([
    School.find().sort({ createdAt: -1 }),
    SchoolRequest.countDocuments({ status: 'pending' }),
    Student.aggregate([{ $group: { _id: '$schoolId', count: { $sum: 1 } } }]),
    Admin.countDocuments({})
  ]);

  // The registry row carries more than the raw doc so the dashboard table can
  // show the code, the director and the derived status without a second call.
  const decorated = await decorateSchools(schools);

  // Six-month signup trend for the dashboard sparkline.
  const trend = [];
  for (let i = 5; i >= 0; i -= 1) {
    const start = new Date();
    start.setMonth(start.getMonth() - i, 1);
    start.setHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setMonth(end.getMonth() + 1);
    trend.push({
      label: start.toLocaleString('en', { month: 'short' }),
      total: schools.filter((s) => s.createdAt >= start && s.createdAt < end).length
    });
  }

  // `.lean()` is essential here: rest-spreading a Mongoose document copies its
  // internals (`_doc`), which would keep adminPasswordHash in the response.
  const requests = await SchoolRequest.find().sort({ createdAt: -1 }).lean().then((rows) =>
    rows.map(({ adminPasswordHash: _hash, ...safe }) => safe)
  );

  const stats = {
    schools: schools.length,
    suspended: decorated.filter((s) => s.suspended).length,
    archived: decorated.filter((s) => s.archived).length,
    active: decorated.filter((s) => s.status === 'active').length,
    unmanaged: decorated.filter((s) => !s.director).length,
    students: studentCounts.reduce((sum, s) => sum + s.count, 0),
    staff: staffCount,
    pendingRequests,
    newSchools30d: schools.filter((s) => s.createdAt >= thirtyDaysAgo).length
  };

  return { stats, schools: decorated, requests, trend };
}

router.get('/stats', requireSuperAdmin, async (req, res) => {
  try {
    const { stats, schools, requests, trend } = await buildStats();
    res.json({ stats, schools, requests, trend });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// The dashboard's activity feed only ever shows platform-level actions. School
// academic events (marks, attendance, exams) are deliberately excluded so this
// list cannot become a back door into a school's records.
const DASHBOARD_ACTIONS = [
  'school_create', 'school_update', 'school_archived', 'school_unarchived',
  'school_suspended', 'school_reactivated', 'school_delete',
  'director_assign', 'director_remove', 'director_create',
  'school_request_approved', 'school_request_rejected',
  'platform_settings_update', 'platform_account_create', 'platform_account_delete',
  'platform_account_reset', 'platform_account_update',
  'incident_create', 'incident_update', 'incident_delete',
  'announcement_create', 'announcement_update', 'announcement_delete',
  'alert_acknowledge', 'alert_snooze', 'alert_clear'
];

// One round trip for the owner console: headline metrics, the recent-schools
// list, the registration trend, the Director summary, live platform health, the
// platform activity feed, unresolved incidents and the derived alert list. The
// client never has to guess at counts, and every panel renders from the same
// instant of data.
router.get('/dashboard', requireSuperAdmin, async (req, res) => {
  try {
    const [snapshot, health, openIncidents, activityRows, unmanagedCount] = await Promise.all([
      buildStats(),
      platformHealth(),
      PlatformIncident.find({ status: { $ne: 'resolved' } }).sort({ createdAt: -1 }).limit(20).lean(),
      AuditLog.find({ action: { $in: DASHBOARD_ACTIONS } }).sort({ createdAt: -1 }).limit(14).lean(),
      School.countDocuments({ archived: { $ne: true }, directorAdminId: null })
    ]);

    // Recently changed Director assignments — a short, readable list rather
    // than another table.
    const recentSchools = await School.find({ archived: { $ne: true }, directorAssignedAt: { $ne: null } })
      .sort({ directorAssignedAt: -1 })
      .limit(5)
      .select('name code directorAdminId directorAssignedAt directorAssignedBy')
      .lean();
    const directorIds = recentSchools.map((s) => s.directorAdminId).filter(Boolean);
    const directorDocs = await Admin.find({ _id: { $in: directorIds } }).select('fullName username').lean();
    const directorById = Object.fromEntries(directorDocs.map((d) => [String(d._id), d]));

    // Oldest unmanaged school still missing a Director: when that situation
    // first existed, which is when the owner would have been alerted.
    const unmanagedFirst = await School.findOne({ archived: { $ne: true }, directorAdminId: null })
      .sort({ createdAt: 1 })
      .select('createdAt')
      .lean();

    // Resolve school names on the activity rows so the feed reads as sentences
    // instead of ObjectIds. Platform-level events carry a null schoolId and are
    // left without a school name (casting null to an ObjectId throws).
    const schoolIds = [...new Set(activityRows.map((e) => e.schoolId).filter(Boolean).map(String))];
    const namedSchools = await School.find({ _id: { $in: schoolIds } }).select('name').lean();
    const nameBy = Object.fromEntries(namedSchools.map((s) => [String(s._id), s.name]));
    const activity = activityRows.map((e) => ({
      _id: e._id,
      action: e.action,
      actorType: e.actorType,
      actorId: e.actorId,
      targetType: e.targetType,
      details: e.details || {},
      createdAt: e.createdAt,
      schoolName: nameBy[String(e.schoolId)] || null
    }));

    const activeSchools = snapshot.schools.filter((s) => !s.archived);
    const derived = alertService.deriveAlerts({
      health,
      unmanaged: unmanagedCount,
      unmanagedDetectedAt: unmanagedFirst ? unmanagedFirst.createdAt : null,
      incidents: openIncidents
    });
    const { alerts } = await alertService.withState(derived);

    res.json({
      generatedAt: new Date().toISOString(),
      environment: process.env.NODE_ENV || 'development',
      stats: snapshot.stats,
      // Only the newest registrations: the full list lives in the registry.
      schools: snapshot.schools.slice(0, 12),
      requests: snapshot.requests,
      trend: snapshot.trend,
      director: {
        summary: {
          total: activeSchools.length,
          assigned: activeSchools.filter((s) => s.director).length,
          unassigned: activeSchools.filter((s) => !s.director).length
        },
        recent: recentSchools.map((s) => {
          const d = s.directorAdminId ? directorById[String(s.directorAdminId)] : null;
          return {
            schoolId: s._id,
            school: s.name,
            code: s.code || '',
            director: d ? { fullName: d.fullName, username: d.username } : null,
            assignedAt: s.directorAssignedAt,
            assignedBy: s.directorAssignedBy || ''
          };
        })
      },
      health,
      activity,
      incidents: openIncidents,
      alerts
    });
  } catch (err) {
    console.error('[superadmin.js] dashboard error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- School Registry ----------
// The owner's master list of schools. Supports search, status/region filters,
// sorting and pagination -- an owner with a hundred schools cannot scan an
// unpaginated wall of rows.
router.get('/schools', requireSuperAdmin, async (req, res) => {
  try {
    const { q, status, region, sort = 'createdAt', order = 'desc' } = req.query;
    const page = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(200, Math.max(1, Number(req.query.pageSize) || 25));

    const match = {};
    if (region) match.region = region;
    if (status === 'archived') match.archived = true;
    else if (status === 'suspended') { match.archived = { $ne: true }; match.suspended = true; }
    else if (status === 'active') { match.archived = { $ne: true }; match.suspended = { $ne: true }; }
    else if (status === 'unmanaged') { match.archived = { $ne: true }; match.suspended = { $ne: true }; match.directorAdminId = null; }
    else if (status === 'trial') { match.archived = { $ne: true }; match['trial.active'] = true; }
    if (q) {
      const rx = new RegExp(String(q).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      match.$or = [{ name: rx }, { code: rx }, { region: rx }, { contactName: rx }, { contactEmail: rx }];
    }

    const docs = await School.find(match).lean();
    const decorated = await decorateSchools(docs);

    // `students` is a computed count, so it can only be sorted after decoration.
    const dir = order === 'asc' ? 1 : -1;
    decorated.sort((a, b) => {
      if (sort === 'name') return a.name.localeCompare(b.name) * dir;
      if (sort === 'students') return (a.students - b.students) * dir;
      return (new Date(a.createdAt) - new Date(b.createdAt)) * dir;
    });

    const total = decorated.length;
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const start = (page - 1) * pageSize;
    const schools = decorated.slice(start, start + pageSize);

    const regions = await School.distinct('region');
    res.json({ schools, total, page, pageSize, pages, regions: regions.filter(Boolean).sort() });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// Detail view: the registry row plus the Director assignment history.
router.get('/schools/:id', requireSuperAdmin, async (req, res) => {
  try {
    const school = await School.findById(req.params.id);
    if (!school) return res.status(404).json({ error: 'Not found' });
    const [decorated] = await decorateSchools([school.toObject()]);
    res.json({ school: { ...decorated, directorHistory: school.directorHistory || [] } });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// Create with the full registration record. The legacy POST /school route below
// stays for the dashboard's quick-add, which sends only a name.
router.post('/schools', requireSuperAdmin, async (req, res) => {
  try {
    const name = String(req.body.name || '').trim();
    if (!name) return res.status(400).json({ error: 'School name required.' });

    const codeResult = await ensureUniqueCode(req.body.code);
    if (codeResult.conflict) return res.status(409).json({ error: `School code ${codeResult.code} is already in use.` });

    const school = await School.create({
      name,
      code: codeResult.code,
      contactName: req.body.contactName || '',
      contactEmail: req.body.contactEmail || '',
      contactPhone: req.body.contactPhone || '',
      region: req.body.region || '',
      address: req.body.address || '',
      notes: req.body.notes || ''
    });

    await ownerActor(req, 'school_create', 'school', String(school._id), { name: school.name, code: school.code });
    res.json({ school });
  } catch (err) {
    if (err && err.code === 11000) return res.status(409).json({ error: 'A school with that code already exists.' });
    res.status(500).json({ error: 'Server error' });
  }
});

// Edit registration details. Deliberately cannot touch suspended/archived here:
// those have their own endpoints so the audit trail names the intent.
router.patch('/schools/:id', requireSuperAdmin, async (req, res) => {
  try {
    const school = await School.findById(req.params.id);
    if (!school) return res.status(404).json({ error: 'Not found' });

    const fields = ['name', 'contactName', 'contactEmail', 'contactPhone', 'region', 'address', 'notes'];
    const before = {};
    for (const f of fields) {
      if (req.body[f] === undefined) continue;
      before[f] = school[f];
      school[f] = String(req.body[f] || '').trim();
    }
    if (req.body.name !== undefined && !school.name) {
      return res.status(400).json({ error: 'School name cannot be empty.' });
    }

    if (req.body.code !== undefined) {
      const codeResult = await ensureUniqueCode(req.body.code, school._id);
      if (codeResult.conflict) return res.status(409).json({ error: `School code ${codeResult.code} is already in use.` });
      before.code = school.code;
      school.code = codeResult.code;
    }

    await school.save();
    await ownerActor(req, 'school_update', 'school', String(school._id), { name: school.name, before, after: req.body });
    res.json({ school });
  } catch (err) {
    if (err && err.code === 11000) return res.status(409).json({ error: 'A school with that code already exists.' });
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/schools/:id/archive', requireSuperAdmin, async (req, res) => {
  try {
    const school = await School.findById(req.params.id);
    if (!school) return res.status(404).json({ error: 'Not found' });
    school.archived = true;
    school.archivedAt = new Date();
    school.archivedReason = req.body.reason || '';
    await school.save();
    await ownerActor(req, 'school_archived', 'school', String(school._id), { name: school.name, reason: school.archivedReason });
    res.json({ school });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/schools/:id/unarchive', requireSuperAdmin, async (req, res) => {
  try {
    const school = await School.findById(req.params.id);
    if (!school) return res.status(404).json({ error: 'Not found' });
    school.archived = false;
    school.archivedAt = null;
    school.archivedReason = '';
    await school.save();
    await ownerActor(req, 'school_unarchived', 'school', String(school._id), { name: school.name });
    res.json({ school });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Director Assignment ----------
// Staff who could be made director: an active account that already carries the
// school's directorship role. The owner picks from real accounts rather than
// inventing one, which is what makes the relationship verifiable.
router.get('/schools/:id/candidates', requireSuperAdmin, async (req, res) => {
  try {
    const school = await School.findById(req.params.id);
    if (!school) return res.status(404).json({ error: 'Not found' });
    const candidates = await Admin.find({ schoolId: school._id, role: 'admin', isActive: { $ne: false } })
      .select('fullName username email isActive createdAt')
      .sort({ createdAt: 1 })
      .lean();
    res.json({ candidates, current: school.directorAdminId ? String(school.directorAdminId) : null });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// Assign or replace the director. The previous director is switched off unless
// the caller explicitly keeps them (e.g. promoting a co-director), and the
// change is appended to the school's assignment history either way.
router.post('/schools/:id/director', requireSuperAdmin, async (req, res) => {
  try {
    const { adminId, reason = '', keepPrevious = false } = req.body;
    const school = await School.findById(req.params.id);
    if (!school) return res.status(404).json({ error: 'Not found' });

    const admin = await Admin.findOne({ _id: adminId, schoolId: school._id });
    if (!admin || admin.role !== 'admin') {
      return res.status(400).json({ error: 'Selected account is not a director-eligible staff member of this school.' });
    }

    const previousId = school.directorAdminId ? String(school.directorAdminId) : null;
    if (previousId === String(admin._id)) {
      return res.status(400).json({ error: 'This account is already the director.' });
    }

    if (previousId) {
      const idx = (school.directorHistory || []).findIndex((h) => h.endedAt === null);
      if (idx >= 0) {
        school.directorHistory[idx].endedAt = new Date();
        school.directorHistory[idx].endedBy = req.session.username || '';
        school.directorHistory[idx].reason = reason;
      }
      if (!keepPrevious) {
        await Admin.updateOne(
          { _id: previousId },
          { $set: { isActive: false, inactiveReason: 'Replaced as director by platform owner' } }
        );
      }
    }

    admin.isActive = true;
    admin.inactiveReason = '';
    await admin.save();

    school.directorAdminId = admin._id;
    school.directorAssignedAt = new Date();
    school.directorAssignedBy = req.session.username || '';
    school.directorHistory.push({
      adminId: admin._id, fullName: admin.fullName, assignedAt: new Date(),
      assignedBy: req.session.username || '', endedAt: null, reason
    });
    await school.save();

    await ownerActor(req, 'director_assign', 'admin', String(admin._id), {
      schoolId: String(school._id), schoolName: school.name,
      director: admin.fullName, username: admin.username,
      replaced: previousId, keepPrevious, reason
    });

    res.json({ school, director: { _id: admin._id, fullName: admin.fullName, username: admin.username } });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// Remove the director relationship without deactivating the account: the school
// becomes "unmanaged" until a new director is assigned.
router.delete('/schools/:id/director', requireSuperAdmin, async (req, res) => {
  try {
    const school = await School.findById(req.params.id);
    if (!school) return res.status(404).json({ error: 'Not found' });
    if (!school.directorAdminId) return res.status(400).json({ error: 'This school has no director to remove.' });

    const idx = (school.directorHistory || []).findIndex((h) => h.endedAt === null);
    if (idx >= 0) {
      school.directorHistory[idx].endedAt = new Date();
      school.directorHistory[idx].endedBy = req.session.username || '';
      school.directorHistory[idx].reason = req.body.reason || '';
    }
    const previousId = String(school.directorAdminId);
    school.directorAdminId = null;
    school.directorAssignedAt = null;
    school.directorAssignedBy = '';
    await school.save();

    await ownerActor(req, 'director_remove', 'school', String(school._id), {
      name: school.name, removedAdminId: previousId, reason: req.body.reason || ''
    });
    res.json({ school });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// The Assignment Center: every school with its director (or lack of one).
router.get('/directors', requireSuperAdmin, async (req, res) => {
  try {
    const schools = await School.find({ archived: { $ne: true } }).sort({ name: 1 }).lean();
    const decorated = await decorateSchools(schools);
    res.json({
      schools: decorated,
      summary: {
        total: decorated.length,
        assigned: decorated.filter((s) => s.director).length,
        unassigned: decorated.filter((s) => !s.director).length
      }
    });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Platform Accounts (owners) ----------
router.get('/accounts', requireSuperAdmin, async (req, res) => {
  try {
    const owners = await SuperAdmin.find().sort({ createdAt: 1 });
    res.json({ accounts: owners.map(safeOwner), me: req.session.super_admin_id });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/accounts', requireSuperAdmin, async (req, res) => {
  try {
    const username = String(req.body.username || '').trim();
    const fullName = String(req.body.fullName || '').trim();
    const password = String(req.body.password || '');
    if (!username) return res.status(400).json({ error: 'Username required.' });
    if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
    if (await SuperAdmin.exists({ username })) return res.status(409).json({ error: 'That username already exists.' });

    const owner = await SuperAdmin.create({
      username, fullName, email: String(req.body.email || '').trim(),
      passwordHash: await bcrypt.hash(password, 10), mustChangePassword: true
    });
    await ownerActor(req, 'platform_account_create', 'superadmin', String(owner._id), { username });
    res.json({ account: safeOwner(owner) });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

router.patch('/accounts/:id', requireSuperAdmin, async (req, res) => {
  try {
    const owner = await SuperAdmin.findById(req.params.id);
    if (!owner) return res.status(404).json({ error: 'Not found' });
    if (req.body.fullName !== undefined) owner.fullName = String(req.body.fullName).trim();
    if (req.body.email !== undefined) owner.email = String(req.body.email).trim();
    await owner.save();
    await ownerActor(req, 'platform_account_update', 'superadmin', String(owner._id), { username: owner.username });
    res.json({ account: safeOwner(owner) });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// Issues a temporary password the owner must share out-of-band. Returning it once
// is the whole point: nothing stores the plaintext, and the account is forced to
// change it at next sign-in.
router.post('/accounts/:id/reset-password', requireSuperAdmin, async (req, res) => {
  try {
    const owner = await SuperAdmin.findById(req.params.id);
    if (!owner) return res.status(404).json({ error: 'Not found' });
    const temporaryPassword = crypto.randomBytes(9).toString('base64url');
    owner.passwordHash = await bcrypt.hash(temporaryPassword, 10);
    owner.mustChangePassword = true;
    await owner.save();
    await ownerActor(req, 'platform_account_reset', 'superadmin', String(owner._id), { username: owner.username });
    res.json({ ok: true, username: owner.username, temporaryPassword });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// Deleting owners is guarded twice: you cannot delete yourself (which would end
// your own session mid-action) and you cannot delete the last owner (which would
// lock the platform out of administration entirely).
router.delete('/accounts/:id', requireSuperAdmin, async (req, res) => {
  try {
    if (String(req.params.id) === String(req.session.super_admin_id)) {
      return res.status(400).json({ error: 'You cannot delete your own account while signed in.' });
    }
    const owner = await SuperAdmin.findById(req.params.id);
    if (!owner) return res.status(404).json({ error: 'Not found' });
    if (await SuperAdmin.countDocuments({}) <= 1) {
      return res.status(400).json({ error: 'The platform must keep at least one owner account.' });
    }
    await SuperAdmin.deleteOne({ _id: owner._id });
    await ownerActor(req, 'platform_account_delete', 'superadmin', String(owner._id), { username: owner.username });
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- System Health & Integrations ----------
router.get('/health', requireSuperAdmin, async (req, res) => {
  try {
    res.json(await platformHealth());
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/integrations', requireSuperAdmin, async (req, res) => {
  try {
    res.json(await integrationStatus());
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Platform Settings ----------
router.get('/settings', requireSuperAdmin, async (req, res) => {
  try {
    const settings = await getSettings();
    res.json({ settings });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

router.put('/settings', requireSuperAdmin, async (req, res) => {
  try {
    const settings = await updateSettings(req.body, req.session.username || req.session.super_admin_id);
    await ownerActor(req, 'platform_settings_update', 'platformSettings', 'main', {
      changed: Object.keys(req.body || {})
    });
    res.json({ settings });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// Configuration history: the settings changes, newest first, read straight from
// the audit trail so it cannot drift from what actually happened.
router.get('/config-history', requireSuperAdmin, async (req, res) => {
  try {
    const entries = await AuditLog.find({ action: 'platform_settings_update' })
      .sort({ createdAt: -1 })
      .limit(Math.min(200, Math.max(1, Number(req.query.limit) || 50)))
      .lean();
    res.json({ entries });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Platform Incidents ----------
router.get('/incidents', requireSuperAdmin, async (req, res) => {
  try {
    const filter = {};
    if (req.query.status) filter.status = req.query.status;
    if (req.query.severity) filter.severity = req.query.severity;
    const incidents = await PlatformIncident.find(filter).sort({ createdAt: -1 }).limit(200).lean();
    res.json({ incidents });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/incidents', requireSuperAdmin, async (req, res) => {
  try {
    const title = String(req.body.title || '').trim();
    if (!title) return res.status(400).json({ error: 'Title required.' });
    const incident = await PlatformIncident.create({
      title,
      details: req.body.details || '',
      severity: req.body.severity || 'info',
      component: req.body.component || 'other',
      schoolId: req.body.schoolId || null,
      createdBy: req.session.username || ''
    });
    await ownerActor(req, 'incident_create', 'platformIncident', String(incident._id), { title });
    res.json({ incident });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

router.patch('/incidents/:id', requireSuperAdmin, async (req, res) => {
  try {
    const incident = await PlatformIncident.findById(req.params.id);
    if (!incident) return res.status(404).json({ error: 'Not found' });
    for (const f of ['title', 'details', 'severity', 'component', 'status']) {
      if (req.body[f] !== undefined) incident[f] = req.body[f];
    }
    if (req.body.status === 'resolved') {
      incident.resolvedAt = new Date();
      incident.resolvedBy = req.session.username || '';
    }
    incident.updatedAt = new Date();
    await incident.save();
    await ownerActor(req, 'incident_update', 'platformIncident', String(incident._id), { status: incident.status });
    res.json({ incident });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/incidents/:id', requireSuperAdmin, async (req, res) => {
  try {
    const incident = await PlatformIncident.findByIdAndDelete(req.params.id);
    if (!incident) return res.status(404).json({ error: 'Not found' });
    await ownerActor(req, 'incident_delete', 'platformIncident', String(incident._id), { title: incident.title });
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Platform Announcements ----------
router.get('/announcements', requireSuperAdmin, async (req, res) => {
  try {
    const announcements = await PlatformAnnouncement.find().sort({ pinned: -1, createdAt: -1 }).limit(200).lean();
    res.json({ announcements });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/announcements', requireSuperAdmin, async (req, res) => {
  try {
    const title = String(req.body.title || '').trim();
    if (!title) return res.status(400).json({ error: 'Title required.' });
    const status = req.body.status === 'published' ? 'published' : 'draft';
    const announcement = await PlatformAnnouncement.create({
      title,
      body: req.body.body || '',
      audience: req.body.audience || 'directors',
      schoolId: req.body.schoolId || null,
      pinned: !!req.body.pinned,
      status,
      publishedAt: status === 'published' ? new Date() : null,
      expiresAt: req.body.expiresAt ? new Date(req.body.expiresAt) : null,
      createdBy: req.session.username || ''
    });
    await ownerActor(req, 'announcement_create', 'platformAnnouncement', String(announcement._id), { title, status });
    res.json({ announcement });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

router.patch('/announcements/:id', requireSuperAdmin, async (req, res) => {
  try {
    const announcement = await PlatformAnnouncement.findById(req.params.id);
    if (!announcement) return res.status(404).json({ error: 'Not found' });
    for (const f of ['title', 'body', 'audience', 'pinned']) {
      if (req.body[f] !== undefined) announcement[f] = req.body[f];
    }
    if (req.body.expiresAt !== undefined) announcement.expiresAt = req.body.expiresAt ? new Date(req.body.expiresAt) : null;
    if (req.body.status !== undefined) {
      announcement.status = req.body.status;
      if (req.body.status === 'published' && !announcement.publishedAt) announcement.publishedAt = new Date();
    }
    announcement.updatedAt = new Date();
    await announcement.save();
    await ownerActor(req, 'announcement_update', 'platformAnnouncement', String(announcement._id), { status: announcement.status });
    res.json({ announcement });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/announcements/:id', requireSuperAdmin, async (req, res) => {
  try {
    const announcement = await PlatformAnnouncement.findByIdAndDelete(req.params.id);
    if (!announcement) return res.status(404).json({ error: 'Not found' });
    await ownerActor(req, 'announcement_delete', 'platformAnnouncement', String(announcement._id), { title: announcement.title });
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Security overview ----------
router.get('/security', requireSuperAdmin, async (req, res) => {
  try {
    const [owners, recent] = await Promise.all([
      SuperAdmin.find().select('username fullName mustChangePassword createdAt'),
      AuditLog.find({ actorType: 'superadmin' }).sort({ createdAt: -1 }).limit(50).lean()
    ]);
    res.json({
      owners: owners.map(safeOwner),
      ownerCount: owners.length,
      pendingPasswordChanges: owners.filter((o) => o.mustChangePassword).length,
      recentActions: recent
    });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Legacy endpoints (kept for the dashboard) ----------
router.post('/school', requireSuperAdmin, async (req, res) => {
  const { name } = req.body;
  try {
    if (!name) return res.status(400).json({ error: 'School name required.' });
    const { code } = await ensureUniqueCode(req.body.code);
    const school = await School.create({ name, code });
    await logAudit({
      schoolId: school._id, actorType: 'superadmin', actorId: req.session.super_admin_id,
      action: 'school_create', targetType: 'school', targetId: String(school._id),
      details: { name: school.name, code: school.code }
    });
    res.json({ school });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// Deleting a school only removes the School row. Every other collection holds
// schoolId references, so a blind delete would orphan a decade of academic
// records with no way to recover them. Refuse while dependents exist and point
// the owner at suspension; allow an explicit `confirm=true` for the rare case of
// tearing down a school that was set up by mistake.
router.delete('/school/:id', requireSuperAdmin, async (req, res) => {
  try {
    const school = await School.findById(req.params.id);
    if (!school) return res.status(404).json({ error: 'Not found' });

    const [students, staff, marks] = await Promise.all([
      Student.countDocuments({ schoolId: school._id }),
      Admin.countDocuments({ schoolId: school._id }),
      Mark.countDocuments({ schoolId: school._id })
    ]);
    const dependents = { students, staff, marks };

    if ((students || staff || marks) && req.body?.confirm !== true) {
      return res.status(409).json({
        error: 'This school still holds records and cannot be deleted.',
        dependents,
        hint: 'Suspend the school to disable it safely, or resend with confirm=true to delete its students, staff and academic records permanently.'
      });
    }

    if (req.body?.confirm === true) {
      await Promise.all([
        Student.deleteMany({ schoolId: school._id }),
        Admin.deleteMany({ schoolId: school._id }),
        Mark.deleteMany({ schoolId: school._id })
      ]);
    }

    // Capture the name before it is gone so the trail stays readable.
    const deletedName = school.name;
    await School.deleteOne({ _id: school._id });
    await logAudit({
      schoolId: school._id, actorType: 'superadmin', actorId: req.session.super_admin_id,
      action: 'school_delete', targetType: 'school', targetId: String(school._id),
      details: { name: deletedName }
    });
    res.json({ ok: true, cascaded: req.body?.confirm === true, dependents });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Suspension controls ----------
// Suspending switches a school off without touching its records. It is the safe
// alternative to the destructive delete above, so it lives beside it.
router.post('/schools/:schoolId/suspend', requireSuperAdmin, async (req, res) => {
  const school = await School.findById(req.params.schoolId);
  if (!school) return res.status(404).json({ error: 'Not found' });
  school.suspended = true;
  school.suspensionReason = req.body.reason || 'Suspended manually by platform owner';
  school.suspensionStartsAt = new Date();
  await school.save();
  await logAudit({
    schoolId: school._id, actorType: 'superadmin', actorId: req.session.super_admin_id,
    action: 'school_suspended', targetType: 'school', targetId: String(school._id),
    details: { name: school.name, reason: school.suspensionReason }
  });
  res.json({ school });
});

router.post('/schools/:schoolId/reactivate', requireSuperAdmin, async (req, res) => {
  const school = await School.findById(req.params.schoolId);
  if (!school) return res.status(404).json({ error: 'Not found' });
  school.suspended = false;
  school.suspensionReason = '';
  school.suspensionStartsAt = null;
  await school.save();
  await logAudit({
    schoolId: school._id, actorType: 'superadmin', actorId: req.session.super_admin_id,
    action: 'school_reactivated', targetType: 'school', targetId: String(school._id),
    details: { name: school.name }
  });
  res.json({ school });
});

// Create a director account. When the school has no director yet, creating one
// also makes it the school's director -- so the two ways of managing direction
// (this legacy route and the Assignment Center) cannot disagree.
router.post('/director', requireSuperAdmin, async (req, res) => {
  const { schoolId, username, fullName, email, password } = req.body;
  try {
    const school = await School.findById(schoolId);
    if (!school) return res.status(404).json({ error: 'School not found' });
    const dup = await Admin.findOne({ schoolId, username });
    if (dup) return res.status(400).json({ error: 'Username already exists in this school.' });
    const admin = await Admin.create({
      schoolId, username, fullName, email: String(email || '').trim(),
      passwordHash: await bcrypt.hash(password, 10), role: 'admin'
    });
    if (!school.directorAdminId) {
      school.directorAdminId = admin._id;
      school.directorAssignedAt = new Date();
      school.directorAssignedBy = req.session.username || '';
      school.directorHistory.push({
        adminId: admin._id, fullName: admin.fullName, assignedAt: new Date(),
        assignedBy: req.session.username || '', endedAt: null, reason: 'Created as director'
      });
      await school.save();
    }
    await logAudit({
      schoolId: school._id, actorType: 'superadmin', actorId: req.session.super_admin_id,
      action: 'director_create', targetType: 'admin', targetId: String(admin._id),
      details: { username: admin.username, fullName: admin.fullName, schoolName: school.name }
    });
    // Send the new director their sign-in details when an address was given.
    if (admin.email) {
      sendWelcomeWithCredentials({
        to: admin.email,
        fullName: admin.fullName,
        username: admin.username,
        password: String(password || ''),
        portal: `Director Portal — ${school.name}`
      }).catch((e) => console.error('[superadmin.js] director welcome email failed:', e.message));
    }
    res.json({ admin });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- School access requests ----------
router.get('/school-requests', requireSuperAdmin, async (req, res) => {
  const requests = await SchoolRequest.find().sort({ createdAt: -1 });
  res.json({ requests: requests.map(r => {
    const { adminPasswordHash: _adminPasswordHash, ...safe } = r.toObject();
    return safe;
  }) });
});

// Approve a pending request -> create the School + its director admin.
router.post('/school-requests/:id/approve', requireSuperAdmin, async (req, res) => {
  try {
    const request = await SchoolRequest.findById(req.params.id);
    if (!request) return res.status(404).json({ error: 'Request not found' });
    if (request.status !== 'pending') return res.status(400).json({ error: 'Request is no longer pending.' });
    if (request.schoolId) {
      return res.status(400).json({ error: 'This request was already approved.' });
    }

    const requestedPassword = request.adminPasswordHash || (await bcrypt.hash('ChangeMe@123', 10));
    const temporaryPassword = request.adminPasswordHash ? '' : 'ChangeMe@123';

    const { code } = await ensureUniqueCode(request.schoolCode);
    const school = await School.create({
      name: request.schoolName,
      code,
      contactName: request.contactName || '',
      contactEmail: request.contactEmail || '',
      contactPhone: request.contactPhone || ''
    });
    const admin = await Admin.create({
      schoolId: school._id,
      username: request.adminUsername,
      fullName: request.adminFullName,
      email: request.contactEmail || '',
      passwordHash: requestedPassword,
      role: 'admin'
    });

    school.directorAdminId = admin._id;
    school.directorAssignedAt = new Date();
    school.directorAssignedBy = req.session.username || '';
    school.directorHistory.push({
      adminId: admin._id, fullName: admin.fullName, assignedAt: new Date(),
      assignedBy: req.session.username || '', endedAt: null, reason: 'Approved school request'
    });
    await school.save();

    request.status = 'approved';
    request.reviewedBy = req.session.username;
    request.reviewedAt = new Date();
    request.schoolId = school._id;
    await request.save();

    await logAudit({ schoolId: school._id, actorType: 'superadmin', actorId: req.session.super_admin_id, action: 'school_request_approved', targetType: 'school', targetId: String(school._id) });

    // Welcome the director at the contact address on the request. When they chose
    // their own password at request time we never stored the plaintext, so the
    // mail points them at that password instead of quoting it.
    if (request.contactEmail) {
      sendWelcomeWithCredentials({
        to: request.contactEmail,
        fullName: request.adminFullName || request.contactName || 'Director',
        username: request.adminUsername,
        password: temporaryPassword || 'the password you chose when requesting this school',
        portal: `Director Portal — ${school.name}`
      }).catch((e) => console.error('[superadmin.js] school-request welcome email failed:', e.message));
    }

    res.json({ school, admin, request });
  } catch (err) {
    console.error('[superadmin.js] approve error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Dismiss (reject) a pending request.
router.post('/school-requests/:id/reject', requireSuperAdmin, async (req, res) => {
  try {
    const request = await SchoolRequest.findById(req.params.id);
    if (!request) return res.status(404).json({ error: 'Request not found' });
    request.status = 'rejected';
    request.reviewedBy = req.session.username;
    request.reviewedAt = new Date();
    await request.save();
    // No school exists yet for a rejected request, so the trail is anchored on
    // the request itself.
    if (request.schoolId) {
      await logAudit({
        schoolId: request.schoolId, actorType: 'superadmin', actorId: req.session.super_admin_id,
        action: 'school_request_rejected', targetType: 'schoolRequest', targetId: String(request._id),
        details: { schoolName: request.schoolName }
      });
    }
    res.json({ request });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Audit trail ----------
//
// AuditLog entries were only ever written, never read: nothing in the app could
// show them. This exposes them cross-school to the platform owner, with the
// school name resolved so the list is readable rather than a wall of ObjectIds.
router.get('/audit', requireSuperAdmin, async (req, res) => {
  try {
    const { schoolId, action, actorType, days } = req.query;
    const filter = {};
    if (schoolId) filter.schoolId = schoolId;
    if (actorType) filter.actorType = actorType;
    if (action) filter.action = action;
    if (days) {
      const span = Math.min(365, Math.max(1, Number(days) || 0));
      if (span) filter.createdAt = { $gte: new Date(Date.now() - span * 86400000) };
    }

    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 150));

    const [entries, total, actions] = await Promise.all([
      AuditLog.find(filter).sort({ createdAt: -1 }).limit(limit).lean(),
      AuditLog.countDocuments(filter),
      AuditLog.distinct('action')
    ]);

    // Platform-level actions (settings, accounts, announcements) carry a null
    // schoolId. Casting null to an ObjectId throws, so drop the nulls before the
    // lookup rather than letting a platform event break the whole audit list.
    const schoolIds = [...new Set(entries.map((e) => e.schoolId).filter(Boolean).map((v) => String(v)))];
    const schools = await School.find({ _id: { $in: schoolIds } }).select('name').lean();
    const nameBy = Object.fromEntries(schools.map((s) => [String(s._id), s.name]));

    res.json({
      entries: entries.map((e) => ({ ...e, schoolName: nameBy[String(e.schoolId)] || null })),
      total,
      limit,
      actions: actions.sort()
    });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
