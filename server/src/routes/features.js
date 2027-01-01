const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const mongoose = require('mongoose');
const {
  Student, Mark, Subject, Attendance, AttendanceNotice, Parent, TimetableEntry, Assignment,
  AssignmentSubmission, AssignmentDraft, Admin, TeacherAssignment, School,
  AcademicYear, Term, Semester
} = require('../models');
const {
  requireAdmin, requireStudent, requirePermission, isDirector, isAcademic, isHomeroomTeacher
} = require('../middleware/auth');
const { PERMISSIONS } = require('../auth/permissions');
const { logAudit } = require('../services/audit');
const { notifyStudentAccounts, notifyParentAccounts, notifyUser } = require('../services/notify');
const { getCurrentAcademicYear } = require('../services/academicYear');
const { staffWorkspaceBase } = require('../utils/staffWorkspace');

// The schedule, the homework and the school calendar are three of the areas that
// used to sit behind a bare `requireAdmin`, which meant any staff account -- the
// registrar included -- could rewrite another department's timetable or delete
// somebody's homework. Each write below now names the capability it needs.
//
// Ownership is enforced separately from the capability, and the two answer
// different questions. `requirePermission` asks "may this ROLE do this at
// all?"; the ownership check asks "may this PERSON touch THIS record?". A
// teacher holds assignments.manage, but that must not let them delete a
// colleague's homework, so create/grade/delete re-check the author.
function isOwnRecord(record, session) {
  if (!record) return false;
  if (isDirector(session)) return true;
  if ((session.liveRole || session.role) === 'academics') return true;
  return String(record.assignedById || '') === String(session.admin_id || '');
}

const ASSIGN_ALLOWED_EXT = ['.pdf', '.doc', '.docx', '.ppt', '.pptx', '.xls', '.xlsx', '.txt', '.zip', '.jpg', '.jpeg', '.png', '.webp', '.gif'];
const ASSIGN_MAX_SIZE = 20 * 1024 * 1024;
const ASSIGN_UPLOAD_DIR = path.resolve(__dirname, '..', '..', 'uploads', 'assignments');
fs.mkdirSync(ASSIGN_UPLOAD_DIR, { recursive: true });
const assignStorage = multer.diskStorage({
  destination: ASSIGN_UPLOAD_DIR,
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const rand = crypto.randomBytes(16).toString('hex');
    cb(null, `assign_${Date.now()}_${rand}${ext}`);
  }
});
const assignUpload = multer({
  storage: assignStorage,
  limits: { fileSize: ASSIGN_MAX_SIZE },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ASSIGN_ALLOWED_EXT.includes(ext)) return cb(new Error('File type not allowed'));
    cb(null, true);
  }
});
const assignUploadMw = assignUpload.single('file');

const DAYS_EN = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

// ---------------- Attendance ----------------

// Attendance can only be MARKED by homeroom teachers for their assigned classes.
// Directors/admins have read-only access (can view all classes but not alter).
// Subject teachers and registrars have no attendance access.
//
// This answers "which classes may this person touch"; the capability itself is
// now declared on the route via ATTENDANCE_VIEW / ATTENDANCE_RECORD, which is
// granted to exactly the director and the homeroom teacher. Keeping the role
// test here as well would be duplication -- the scope calculation below is about
// *which* classes, not *whether at all*.
async function attendanceScope(req) {
  // The director and the academic coordinator both inspect the whole school
  // register read-only. Recording stays with the homeroom teacher, which the
  // route permission plus the explicit role check below enforce.
  if (isDirector(req.session) || isAcademic(req.session) || req.session.role === 'admin') {
    return { readOnly: true, unrestricted: true, scopes: [] };
  }
  if (isHomeroomTeacher(req.session)) {
    const assignments = await TeacherAssignment.find({
      schoolId: req.session.school_id, adminId: req.session.admin_id, assignmentType: 'homeroom'
    }).lean();
    const scopes = assignments
      .filter(a => a.gradeLevel != null)
      .map(a => `${a.gradeLevel}|${a.section || ''}`);
    return { readOnly: false, unrestricted: false, scopes };
  }
  // Subject teachers, registrars, etc. — no attendance access
  return { readOnly: true, unrestricted: false, scopes: [] };
}

function inScope(student, scope) {
  return scope.unrestricted || scope.scopes.includes(`${student.grade}|${student.section || ''}`);
}

router.get('/attendance/class', requireAdmin, requirePermission(PERMISSIONS.ATTENDANCE_VIEW), async (req, res) => {
  const { school_id } = req.session;
  const { date, grade, section } = req.query;
  try {
    if (!date) return res.status(400).json({ error: 'Choose a date to inspect the register.' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
      return res.status(400).json({ error: 'Date must be in YYYY-MM-DD format.' });
    }
    const scope = await attendanceScope(req);
    // Defence in depth: if the permission matrix and attendanceScope ever drift
    // apart, refuse rather than serve a register to the wrong role. A teacher
    // who holds no homeroom assignment has nothing to mark and no business
    // reading the register.
    if (!scope.unrestricted && scope.scopes.length === 0) {
      return res.status(403).json({ error: 'No homeroom class is assigned to you, so there is no register to show.' });
    }

    // A teacher may only read classes they actually own. Before this check a
    // homeroom teacher could request any grade/section and receive that class's
    // student list, even though the Mark button was disabled.
    if (!scope.unrestricted) {
      if (grade && section) {
        const key = `${Number(grade)}|${section}`;
        if (!scope.scopes.includes(key)) {
          return res.status(403).json({ error: 'That class is not assigned to you.' });
        }
      } else if (grade) {
        const allowedSections = scope.scopes
          .filter(key => key.startsWith(`${Number(grade)}|`))
          .map(key => key.split('|')[1]);
        if (!allowedSections.length) return res.status(403).json({ error: 'That grade is not assigned to you.' });
      } else if (section) {
        const allowed = scope.scopes.some(key => key.split('|')[1] === section);
        if (!allowed) return res.status(403).json({ error: 'That section is not assigned to you.' });
      }
    }

    // Full-school inspection is always scoped to a class. Loading every student
    // in the school into one response is neither the intended workflow nor safe.
    if (scope.unrestricted && (!grade || !section)) {
      return res.status(400).json({ error: 'Choose a grade and section to inspect a class register.' });
    }

    const filter = { schoolId: school_id, status: 'active', isSuspended: { $ne: true } };
    if (grade) filter.grade = Number(grade);
    if (section) filter.section = section;
    if (!scope.unrestricted) {
      // Keep the scope predicate exact: an assignment with no section is a
      // grade-wide legacy assignment, not permission to read every section.
      filter.$or = scope.scopes.map(key => {
        const [g, s] = key.split('|');
        return s
          ? { grade: Number(g), section: s }
          : { grade: Number(g), $or: [{ section: '' }, { section: null }] };
      });
    }

    const students = await Student.find(filter)
      .select('studentId firstName lastName grade section stream')
      .sort({ studentId: 1 }).lean();
    const studentIds = students.map(student => student.studentId);
    const records = studentIds.length
      ? await Attendance.find({ schoolId: school_id, date, studentId: { $in: studentIds } }).lean()
      : [];

    const recorderIds = [...new Set(records.map(record => String(record.recordedById || '')).filter(Boolean))];
    const recorders = recorderIds.length
      ? await Admin.find({ _id: { $in: recorderIds } }).select('fullName username').lean()
      : [];
    const recorderMap = new Map(recorders.map(person => [String(person._id), person.fullName || person.username || '']));

    const statusMap = {};
    const reasonMap = {};
    const recordMap = {};
    for (const record of records) {
      statusMap[record.studentId] = record.status;
      reasonMap[record.studentId] = record.reason || '';
      recordMap[record.studentId] = {
        status: record.status,
        reason: record.reason || '',
        classification: record.attendanceClassification || '',
        explanationStatus: record.absenceExplanationStatus || '',
        recordedBy: recorderMap.get(String(record.recordedById || '')) || record.recordedByType || '',
        updatedAt: record.updatedAt || record.createdAt
      };
    }

    const counts = { present: 0, absent: 0, late: 0, excused: 0, granted_leave: 0, approved_absence: 0 };
    for (const record of records) {
      if (Object.prototype.hasOwnProperty.call(counts, record.status)) counts[record.status] += 1;
    }
    const attended = counts.present + counts.late + counts.excused + counts.granted_leave + counts.approved_absence;
    const reportingStatus = records.length === 0
      ? 'missing'
      : records.length < students.length ? 'partial' : 'submitted';

    res.json({
      students: students.map(s => ({
        _id: s._id, studentId: s.studentId, firstName: s.firstName, lastName: s.lastName,
        grade: s.grade, section: s.section, stream: s.stream || '',
        canMark: scope.readOnly ? false : inScope(s, scope)
      })),
      statuses: statusMap,
      reasons: reasonMap,
      records: recordMap,
      date,
      filter: { grade: grade ? Number(grade) : null, section: section || '' },
      summary: {
        expected: students.length,
        recorded: records.length,
        ...counts,
        attended,
        rate: records.length ? Math.round((attended / records.length) * 1000) / 10 : null,
        reportingStatus,
        lastSubmittedAt: records.reduce((latest, record) => {
          const stamp = record.updatedAt || record.createdAt;
          return stamp && (!latest || new Date(stamp) > new Date(latest)) ? stamp : latest;
        }, null)
      },
      readOnly: scope.readOnly,
      restricted: !scope.unrestricted && !scope.readOnly,
      allowedScopes: scope.scopes
    });
  } catch (err) {
    console.error('[features] attendance class:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/attendance/mark', requireAdmin, requirePermission(PERMISSIONS.ATTENDANCE_RECORD), async (req, res) => {
  const { school_id } = req.session;
  const { date, records } = req.body;
  try {
    if (!date || !Array.isArray(records)) return res.status(400).json({ error: 'Date and records required.' });
    // The permission above already limits this to the homeroom teacher, but the
    // director reading a register must not be able to write to it, and that is a
    // deliberate rule rather than an accident of role assignment -- so it is
    // stated here too.
    if (isDirector(req.session) || req.session.role === 'admin') {
      return res.status(403).json({ error: 'Directors have read-only access to attendance. Only homeroom teachers can mark it.' });
    }
    if (!isHomeroomTeacher(req.session)) {
      return res.status(403).json({ error: 'Only homeroom teachers can mark attendance.' });
    }
    const studentIds = [...new Set(records.map(r => r.studentId).filter(Boolean))];
    const students = await Student.find({ schoolId: school_id, studentId: { $in: studentIds } })
      .select('studentId grade section firstName lastName');
    const studentById = new Map(students.map(student => [student.studentId, student]));
    const scope = await attendanceScope(req);
    if (!scope.unrestricted) {
      const blocked = records.filter(r => {
        const s = studentById.get(r.studentId);
        return !s || !scope.scopes.includes(`${s.grade}|${s.section || ''}`);
      });
      if (blocked.length) {
        return res.status(403).json({ error: `You can only mark attendance for your assigned homeroom class(es). Blocked: ${blocked.slice(0, 5).map(b => b.studentId).join(', ')}` });
      }
    }
    // A record is only accepted for a status the system actually knows. Without
    // this, an unexpected string lands in Attendance and is silently excluded
    // from every percentage by the aggregations, which then quietly overstate
    // attendance rather than failing loudly.
    const KNOWN_STATUSES = new Set(['present', 'absent', 'late', 'excused', 'granted_leave', 'approved_absence']);
    const badStatus = records.find(r => r.status && !KNOWN_STATUSES.has(r.status));
    if (badStatus) {
      return res.status(400).json({ error: `"${badStatus.status}" is not a known attendance status.` });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
      return res.status(400).json({ error: 'Date must be in YYYY-MM-DD format.' });
    }

    const now = new Date();
    const existing = studentIds.length
      ? await Attendance.find({ schoolId: school_id, studentId: { $in: studentIds }, date }).lean()
      : [];
    const existingByStudent = new Map(existing.map(record => [record.studentId, record]));

    // `granted_leave` and `approved_absence` are decisions of the absence review
    // workflow. The daily register may keep an existing locked row unchanged, or
    // correct it to a teacher status, but it must not be a side door for granting
    // leave without the approval and audit that path provides.
    const TEACHER_WRITABLE = new Set(['present', 'absent', 'late', 'excused']);
    const lockedWrite = records.find(r => {
      if (!r.status || TEACHER_WRITABLE.has(r.status)) return false;
      const previous = existingByStudent.get(r.studentId);
      if (!previous) return true;
      if (previous.status !== r.status) return false;
      return String(previous.reason || '') !== String(r.reason || '');
    });
    if (lockedWrite) {
      return res.status(400).json({
        error: 'Approved leave and approved absence are recorded through the absence review workflow, not the daily register.'
      });
    }

    const ops = [];
    const changes = [];
    for (const r of records) {
      if (!r.studentId || !r.status) continue;
      const previous = existingByStudent.get(r.studentId);
      const changed = !previous
        || previous.status !== r.status
        || String(previous.reason || '') !== String(r.reason || '');
      if (changed) {
        changes.push({
          studentId: r.studentId,
          from: previous?.status || '',
          to: r.status,
          correction: !!previous
        });
      }
      const set = {
        schoolId: school_id,
        studentId: r.studentId,
        date,
        status: r.status,
        reason: r.reason || '',
        recordedByType: req.session.liveRole || req.session.role,
        recordedById: String(req.session.admin_id),
        updatedAt: now
      };
      if (changed) {
        set.statusHistory = [
          ...(previous?.statusHistory || []),
          {
            status: r.status,
            previousStatus: previous?.status || '',
            action: previous ? 'correction' : 'submission',
            reason: r.reason || '',
            changedByType: req.session.liveRole || req.session.role,
            changedById: String(req.session.admin_id),
            changedAt: now
          }
        ];
      }
      ops.push({
        updateOne: {
          filter: { schoolId: school_id, studentId: r.studentId, date },
          update: { $set: set },
          upsert: true
        }
      });
    }
    if (ops.length) await Attendance.bulkWrite(ops);

    // A correction to present/excused resolves the family alert instead of
    // leaving a stale "absent" notice in the follow-up queue. The notice row is
    // retained so the fact that it was raised remains auditable.
    const resolvedStatuses = new Set(['present', 'excused', 'granted_leave', 'approved_absence']);
    const toResolve = records.filter(r => resolvedStatuses.has(r.status));
    if (toResolve.length) {
      await AttendanceNotice.bulkWrite(toResolve.map(r => ({
        updateOne: {
          filter: { schoolId: school_id, studentId: r.studentId, date, resolvedAt: null },
          update: {
            $set: {
              resolvedAt: now,
              resolvedByType: req.session.liveRole || req.session.role,
              resolvedById: String(req.session.admin_id),
              resolvedStatus: r.status,
              updatedAt: now
            }
          }
        }
      })));
    }

    // Item 13: alert the family of anyone marked absent or late, and leave a
    // family-facing notice they can acknowledge with a reason. Failures here must
    // never fail the register write, so the whole block is best-effort.
    try {
      const flagged = records.filter(r => r.status === 'absent' || r.status === 'late');
      if (flagged.length) {
        const flaggedIds = flagged.map(r => r.studentId);
        const marker = await Admin.findById(req.session.admin_id).select('fullName');
        const markerName = marker ? marker.fullName : '';
        const [parents, priorNotices] = await Promise.all([
          Parent.find({ schoolId: school_id, studentIds: { $in: flaggedIds } })
            .select('username email studentIds').lean(),
          AttendanceNotice.find({ schoolId: school_id, date, studentId: { $in: flaggedIds } }).lean()
        ]);
        const priorByStudent = new Map(priorNotices.map(notice => [notice.studentId, notice]));
        const parentsByStudent = new Map();
        for (const parent of parents) {
          for (const studentId of parent.studentIds || []) {
            if (!flaggedIds.includes(studentId)) continue;
            if (!parentsByStudent.has(studentId)) parentsByStudent.set(studentId, []);
            parentsByStudent.get(studentId).push(parent);
          }
        }

        for (const r of flagged) {
          const s = studentById.get(r.studentId);
          if (!s) continue;
          const previous = priorByStudent.get(r.studentId);
          const sameStatus = previous && previous.status === r.status && !previous.resolvedAt;
          // Re-saving an unchanged register must not spam the family. A changed
          // status is a new fact and may notify; an acknowledged alert is left
          // alone unless the school explicitly retries it from Follow-up.
          const shouldNotify = !sameStatus;
          // An acknowledgement answers one fact. If the register changes to a
          // different absence/lateness status, the old answer is stale: the family
          // must see and acknowledge the new fact. The original acknowledgement is
          // still retained in the audit log.
          const acknowledgementReset = sameStatus ? {} : {
            acknowledged: false,
            acknowledgedBy: '',
            acknowledgedAt: null,
            parentReason: ''
          };

          const notice = await AttendanceNotice.findOneAndUpdate(
            { schoolId: school_id, studentId: r.studentId, date },
            {
              $set: {
                status: r.status,
                reason: r.reason || '',
                recordedByType: req.session.liveRole || req.session.role,
                recordedById: String(req.session.admin_id),
                recordedByName: markerName,
                resolvedAt: null,
                resolvedByType: '',
                resolvedById: '',
                resolvedStatus: '',
                ...acknowledgementReset,
                updatedAt: now
              },
              $setOnInsert: {
                notificationStatus: 'pending',
                notificationChannels: [],
                notificationAttempts: 0
              }
            },
            { returnDocument: 'after', upsert: true }
          );
          if (!shouldNotify) continue;

          const recipients = parentsByStudent.get(r.studentId) || [];
          const channels = new Set();
          const verb = r.status === 'late' ? 'late for school' : 'absent';
          const detail = `${date}${r.reason ? ` — ${r.reason}` : ''}`;
          for (const p of recipients) {
            const result = await notifyUser({
              schoolId: school_id,
              userType: 'parent',
              userId: p.username,
              email: p.email,
              category: 'absence',
              type: 'warning',
              title: `${s.firstName} was marked ${r.status}`,
              content: `${s.firstName} ${s.lastName} was marked ${verb} on ${detail}. Please acknowledge this and add a reason if you have one.`,
              link: '/parent/absence'
            });
            if (result.inApp) channels.add('inApp');
            if (result.email) channels.add('email');
          }

          notice.notificationAttempts = (notice.notificationAttempts || 0) + 1;
          notice.lastNotifiedAt = now;
          if (channels.size) {
            notice.notificationStatus = 'sent';
            notice.notificationChannels = [...channels];
            notice.notificationDetail = 'Queued to the family\'s enabled channels.';
            notice.notifiedAt = now;
          } else {
            notice.notificationStatus = 'failed';
            notice.notificationChannels = [];
            notice.notificationDetail = recipients.length
              ? 'No deliverable channel: the family has notifications switched off.'
              : 'No parent account is linked to this student.';
          }
          await notice.save();
          await logAudit({
            schoolId: school_id, actorType: req.session.role, actorId: req.session.admin_id,
            action: 'attendance_notice_sent', targetType: 'attendanceNotice', targetId: String(notice._id),
            details: {
              studentId: r.studentId, date, status: r.status,
              recipients: recipients.length, channels: [...channels],
              delivery: notice.notificationStatus
            }
          });
        }
      }
    } catch (err) {
      console.error('[features] attendance notify failed:', err.message);
    }
    // Reflect approved-leave/absence requests for this date if now marked present.
    if (ops.length) {
      try {
        const { AbsenceRequest } = require('../models');
        const affected = records.filter(r => r.status === 'present').map(r => r.studentId);
        if (affected.length) {
          await AbsenceRequest.updateMany(
            { schoolId: school_id, status: 'approved', studentId: { $in: affected }, fromDate: { $lte: date }, toDate: { $gte: date } },
            { $addToSet: { attendanceReflected: date } }
          );
        }
      } catch  { /* non-fatal */ }
    }
    await logAudit({
      schoolId: school_id, actorType: 'homeroom_teacher', actorId: req.session.admin_id,
      action: 'attendance_mark', targetType: 'attendance',
      details: {
        date,
        count: ops.length,
        changes: changes.slice(0, 50),
        corrections: changes.filter(change => change.correction).length,
        resolvedNotices: toResolve.length
      }
    });
    res.json({
      saved: ops.length,
      corrected: changes.filter(change => change.correction).length,
      date,
      submittedAt: now.toISOString()
    });
  } catch (err) {
    console.error('[features] attendance mark:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---- Student attendance read model ----
//
// The official rate is computed here, over every record that matches the
// requested period, and never derived from the page of rows sent to the client.
// A truncated history, a paged UI or a tampered query string therefore cannot
// change the percentage a student is shown.
//
// Attendance is stored as one row per student per day (there is a unique index
// on schoolId + studentId + date), so that is the granularity of every figure
// below. Nothing here counts unrecorded days, future days or non-school days as
// an absence: only a recorded `absent` row can do that.
const ATTENDANCE_STATUSES = ['present', 'absent', 'late', 'excused', 'granted_leave', 'approved_absence'];
// Approved absence explanations keep `status: 'absent'`; these are the
// classification codes written beside that status by the absence workflow.
const ATTENDANCE_CLASSIFICATIONS = {
  sick: 'sick',
  family_emergency: 'familyEmergency',
  personal: 'personalReasons',
  family_reason: 'familyReasons',
  bereavement: 'bereavement',
  other_excused: 'otherExcused'
};
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

function isDateOnly(value) {
  if (typeof value !== 'string' || !DATE_ONLY_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

// Local YYYY-MM-DD, matching how Attendance.date is written elsewhere in the
// app (a Date's UTC form would file an evening record under the next day).
function dateOnly(value) {
  if (!value) return '';
  if (typeof value === 'string') return value.slice(0, 10);
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function shiftDate(value, days) {
  const d = new Date(`${value}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / 86400000);
}

function emptyAttendanceCounts() {
  return ATTENDANCE_STATUSES.reduce((acc, status) => { acc[status] = 0; return acc; }, {});
}

// `rows` is a Mongo $group result: [{ _id: status, count: n }].
function summariseAttendance(rows) {
  const counts = emptyAttendanceCounts();
  let total = 0;
  let other = 0;
  for (const row of rows || []) {
    const n = Number(row.count) || 0;
    total += n;
    if (counts[row._id] !== undefined) counts[row._id] += n;
    else other += n;
  }
  // The formula the student dashboard and the existing attendance screen have
  // always used: approved leave and excused absences are attendance, not
  // absence. Keeping it here means the two screens can never disagree.
  const attended = counts.present + counts.late + counts.excused + counts.granted_leave + counts.approved_absence;
  return {
    total,
    ...counts,
    other,
    attended,
    attendanceRate: total > 0 ? Math.round((attended / total) * 100) : null
  };
}

async function countAttendance(filter) {
  const [rows, classificationRows] = await Promise.all([
    Attendance.aggregate([
      { $match: filter },
      { $group: { _id: '$status', count: { $sum: 1 } } }
    ]),
    Attendance.aggregate([
      {
        $match: {
          ...filter,
          status: 'absent',
          attendanceClassification: { $in: Object.keys(ATTENDANCE_CLASSIFICATIONS) }
        }
      },
      { $group: { _id: '$attendanceClassification', count: { $sum: 1 } } }
    ])
  ]);
  const summary = summariseAttendance(rows);
  const classifications = Object.keys(ATTENDANCE_CLASSIFICATIONS).reduce((acc, key) => {
    acc[key] = 0;
    return acc;
  }, {});
  for (const row of classificationRows) {
    if (classifications[row._id] !== undefined) classifications[row._id] += Number(row.count) || 0;
  }
  const aliases = Object.entries(ATTENDANCE_CLASSIFICATIONS).reduce((acc, [key, alias]) => {
    acc[alias] = classifications[key] || 0;
    return acc;
  }, {});
  return {
    ...summary,
    classifications,
    ...aliases,
    approvedExplanations: Object.values(classifications).reduce((sum, n) => sum + n, 0)
  };
}

function periodMeta(doc) {
  if (!doc) return null;
  return { name: doc.name, startDate: dateOnly(doc.startDate), endDate: dateOnly(doc.endDate) };
}

router.get('/attendance', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const hasRange = req.query.from !== undefined || req.query.to !== undefined;
    let from = '';
    let to = '';

    if (hasRange) {
      from = String(req.query.from || '');
      to = String(req.query.to || '');
      if (!isDateOnly(from) || !isDateOnly(to)) {
        return res.status(400).json({ error: 'from and to must both be valid YYYY-MM-DD dates.' });
      }
      if (from > to) {
        return res.status(400).json({ error: 'The start date must be on or before the end date.' });
      }
      // A decade is plenty for a school record and keeps a malformed request
      // from asking Mongo to materialise an unbounded range.
      if (daysBetween(from, to) > 3660) {
        return res.status(400).json({ error: 'The selected range is too large.' });
      }
    }

    const schoolObjectId = new mongoose.Types.ObjectId(String(school_id));
    const filter = { schoolId: schoolObjectId, studentId: student_id };
    if (hasRange) filter.date = { $gte: from, $lte: to };

    const RECORD_CAP = 1500;
    const [summary, records, lifetimeTotal, student, school] = await Promise.all([
      countAttendance(filter),
      (hasRange
        ? Attendance.find(filter).sort({ date: -1, createdAt: -1 }).limit(RECORD_CAP)
        : Attendance.find(filter).sort({ date: -1 }).limit(120)
      ).lean(),
      Attendance.countDocuments({ schoolId: schoolObjectId, studentId: student_id }),
      Student.findOne({ schoolId: schoolObjectId, studentId: student_id })
        .select('firstName lastName studentId grade section stream').lean(),
      School.findById(schoolObjectId).select('name').lean()
    ]);

    // Compare equal-length period immediately before the selected one, so the
    // header can say "higher than the previous 30 days" from real data. Null
    // when the caller did not ask for a range.
    let previous = null;
    if (hasRange) {
      const span = daysBetween(from, to) + 1;
      const prevTo = shiftDate(from, -1);
      const prevFrom = shiftDate(prevTo, -(span - 1));
      previous = {
        from: prevFrom,
        to: prevTo,
        ...(await countAttendance({ ...filter, date: { $gte: prevFrom, $lte: prevTo } }))
      };
    }

    // The academic calendar is read server-side so the client never has to call
    // an admin-only academic endpoint to label the header.
    const now = new Date();
    const academicYear = await getCurrentAcademicYear(schoolObjectId);
    let term = null;
    let semester = null;
    if (academicYear) {
      term = await Term.findOne({
        schoolId: schoolObjectId, academicYearId: academicYear._id,
        startDate: { $lte: now }, endDate: { $gte: now }
      }).sort({ order: 1 }).lean();
      if (term) {
        semester = await Semester.findOne({
          schoolId: schoolObjectId, termId: term._id,
          startDate: { $lte: now }, endDate: { $gte: now }
        }).sort({ order: 1 }).lean();
      }
    }

    res.json({
      records,
      summary,
      previous,
      meta: {
        from: hasRange ? from : null,
        to: hasRange ? to : null,
        today: dateOnly(now),
        generatedAt: now.toISOString(),
        truncated: summary.total > records.length,
        lifetimeTotal,
        student: student ? {
          name: `${student.firstName || ''} ${student.lastName || ''}`.trim(),
          studentId: student.studentId,
          grade: student.grade,
          section: student.section || '',
          stream: student.stream || ''
        } : null,
        school: { name: (school && school.name) || '' },
        academicYear: periodMeta(academicYear),
        term: periodMeta(term),
        semester: periodMeta(semester)
      }
    });
  } catch (err) {
    console.error('[features] attendance read:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------------- Timetable ----------------
// The timetable workspace scopes lessons to an academic year. Student and
// teacher readers still have to see legacy rows (which predate that field) and
// must not see last year's lessons, so this helper prefers a current-year row
// over a legacy row in the same slot and then removes the duplicate.
async function currentTimetableFilter(schoolId) {
  const current = await getCurrentAcademicYear(schoolId);
  return {
    currentId: current ? String(current._id) : '',
    clause: current
      ? { $or: [{ academicYearId: current._id }, { academicYearId: null }] }
      : { academicYearId: null }
  };
}

function dedupeTimetableRows(entries, currentId) {
  const map = new Map();
  for (const entry of entries) {
    const key = `${entry.day}|${entry.period}`;
    const previous = map.get(key);
    if (!previous) {
      map.set(key, entry);
      continue;
    }
    const score = (row) => (currentId && String(row.academicYearId || '') === currentId ? 2 : 0)
      + (row.updatedAt ? new Date(row.updatedAt).getTime() / 1e15 : 0);
    if (score(entry) > score(previous)) map.set(key, entry);
  }
  return [...map.values()].sort((a, b) => a.day - b.day || a.period - b.period);
}

router.get('/timetable', requireStudent, async (req, res) => {
  const { school_id } = req.session;
  try {
    const student = await Student.findOne({ schoolId: school_id, studentId: req.session.student_id });
    if (!student) return res.status(404).json({ error: 'Student not found' });
    const { currentId, clause } = await currentTimetableFilter(school_id);
    const rows = await TimetableEntry.find({
      schoolId: school_id,
      gradeLevel: student.grade,
      section: student.section || '',
      ...clause
    }).sort({ day: 1, period: 1 }).lean();
    const entries = dedupeTimetableRows(rows, currentId);
    const grid = {};
    DAYS_EN.forEach((d, i) => { grid[i] = entries.filter(e => e.day === (i + 1)); });
    res.json({ grid, days: DAYS_EN, periods: [...new Set(entries.map(e => e.period))].sort((a, b) => a - b) });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/timetable/admin', requireAdmin, requirePermission(PERMISSIONS.TIMETABLE_VIEW), async (req, res) => {
  const { school_id } = req.session;
  const { grade, section } = req.query;
  try {
    const filter = { schoolId: school_id };
    if (grade) filter.gradeLevel = Number(grade);
    if (section) filter.section = section;
    const entries = await TimetableEntry.find(filter).sort({ day: 1, period: 1 });
    res.json({ entries });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// Teachers available for the timetable dropdown: admins assigned to subjects,
// plus any admins whose role is teaching, de-duplicated by admin.
router.get('/timetable/teachers', requireAdmin, requirePermission(PERMISSIONS.TIMETABLE_VIEW), async (req, res) => {
  const { school_id } = req.session;
  try {
    const assignments = await TeacherAssignment.find({ schoolId: school_id, assignmentType: 'subject' }).select('adminId');
    const admins = await Admin.find({ schoolId: school_id }).select('fullName role username');
    const seen = new Set();
    const teachers = [];
    // Prefer assignment order, then any teaching-role admins.
    for (const a of assignments) {
      const adm = admins.find(x => String(x._id) === String(a.adminId));
      if (adm && !seen.has(String(adm._id))) {
        seen.add(String(adm._id));
        teachers.push({ _id: String(adm._id), name: adm.fullName || adm.username });
      }
    }
    // Included roles: any admin who can teach a class (teachers, homeroom
    // teachers, directors). Directors are included so they can assign coverage.
    const TEACHING_ROLES = ['teacher', 'homeroom_teacher', 'staff', 'admin', 'director'];
    for (const a of admins) {
      if (TEACHING_ROLES.includes(a.role) && !seen.has(String(a._id))) {
        seen.add(String(a._id));
        teachers.push({ _id: String(a._id), name: a.fullName || a.username });
      }
    }
    res.json({ teachers });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/timetable', requireAdmin, requirePermission(PERMISSIONS.TIMETABLE_EDIT), async (req, res) => {
  const { school_id } = req.session;
  const { gradeLevel, section, day, period, subjectId, subjectName, teacherId, teacherName, room } = req.body;
  try {
    if (!gradeLevel || !day || !period) return res.status(400).json({ error: 'Grade, day and period are required.' });
    const doc = {
      schoolId: school_id,
      gradeLevel: Number(gradeLevel),
      section: section || '',
      day: Number(day),
      period: Number(period),
      subjectId: subjectId || null,
      subjectName: subjectName || '',
      // The account, when the picker knew it, is what lets a teacher's own
      // schedule be derived reliably; teacherName stays as the fallback for
      // slots created before this field existed.
      teacherId: teacherId || null,
      teacherName: teacherName || '',
      room: room || ''
    };
    const entry = await TimetableEntry.findOneAndUpdate(
      { schoolId: school_id, gradeLevel: doc.gradeLevel, section: doc.section, day: doc.day, period: doc.period },
      { $set: doc }, { returnDocument: 'after', upsert: true }
    );
    res.json({ entry });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// Deleting a slot is a curriculum edit. Scoped by school AND permission: the
// schoolId in the filter is what stops one school clearing another's timetable,
// which a bare findOneAndDelete(_id) would not.
router.delete('/timetable/:id', requireAdmin, requirePermission(PERMISSIONS.TIMETABLE_EDIT), async (req, res) => {
  const removed = await TimetableEntry.findOneAndDelete({ _id: req.params.id, schoolId: req.session.school_id });
  if (!removed) return res.status(404).json({ error: 'Timetable slot not found' });
  res.json({ ok: true });
});

// The signed-in teacher's own daily schedule. It is derived from the same class
// timetables the students read, matched to the teacher in two ways so it works
// for both new and legacy slots:
//   - teacherId, when the picker recorded the account
//   - teacherName, for slots written before teacherId existed
//   - the subjects assigned to this teacher (TeacherAssignment), which is how a
//     slot whose teacher column was left blank is still attributed correctly
// Teaching-role staff and directors can all read their own schedule.
router.get('/timetable/mine', requireAdmin, async (req, res) => {
  const { school_id, admin_id } = req.session;
  try {
    if (!['admin', 'director', 'homeroom_teacher', 'subject_teacher', 'academics'].includes(req.session.liveRole || req.session.role)) {
      return res.status(403).json({ error: 'No teaching schedule for this account.' });
    }
    const admin = await Admin.findOne({ _id: admin_id, schoolId: school_id }).select('fullName').lean();
    const assignments = await TeacherAssignment.find({
      schoolId: school_id, adminId: admin_id, assignmentType: 'subject'
    }).select('subjectId');
    const subjectIds = assignments.map(a => a.subjectId).filter(Boolean);

    const or = [{ teacherId: admin_id }];
    if (admin && admin.fullName) or.push({ teacherName: admin.fullName });
    if (subjectIds.length) or.push({ subjectId: { $in: subjectIds } });

    const { currentId, clause } = await currentTimetableFilter(school_id);
    const rows = await TimetableEntry.find({
      schoolId: school_id,
      $and: [clause, { $or: or }]
    }).sort({ day: 1, period: 1 }).lean();
    const entries = dedupeTimetableRows(rows, currentId);

    const grid = {};
    DAYS_EN.forEach((d, i) => { grid[i] = entries.filter(e => e.day === (i + 1)); });
    res.json({
      teacher: admin ? admin.fullName : '',
      grid,
      days: DAYS_EN,
      periods: [...new Set(entries.map(e => e.period))].sort((a, b) => a - b)
    });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------------- Assignments ----------------
// Assignment rules in one place. The student list, submit/draft routes and the
// attachment routes all resolve visibility through this filter, so a guessed id
// cannot reach another class's homework or an unpublished draft.
const MAX_ASSIGNMENT_TEXT = 20000;
const MAX_FEEDBACK_TEXT = 5000;

function assignmentText(value, max = MAX_ASSIGNMENT_TEXT) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function assignmentVisibleQuery(schoolId, student) {
  return {
    schoolId,
    status: { $ne: 'draft' },
    $and: [
      { $or: [{ gradeLevel: student.grade }, { gradeLevel: null }, { gradeLevel: { $exists: false } }] },
      { $or: [{ section: '' }, { section: null }, { section: { $exists: false } }, { section: student.section || '' }] },
      { $or: [{ stream: '' }, { stream: null }, { stream: { $exists: false } }, { stream: student.stream || '' }] }
    ]
  };
}

async function findVisibleAssignment(schoolId, student, id) {
  if (!mongoose.isValidObjectId(id)) return null;
  return Assignment.findOne({ _id: id, ...assignmentVisibleQuery(schoolId, student) });
}

function plainDocument(doc) {
  if (!doc) return {};
  return typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
}

function studentSubmissionView(sub) {
  if (!sub) return null;
  const plain = plainDocument(sub);
  const graded = plain.status === 'graded';
  return {
    _id: String(plain._id),
    status: graded ? 'graded' : 'submitted',
    content: plain.content || '',
    fileName: plain.fileName || '',
    fileSize: Number(plain.fileSize || 0),
    mimeType: plain.mimeType || '',
    // Scores and feedback stay hidden until the teacher actually grades. A
    // 'submitted' row can never leak a partially entered mark.
    score: graded && plain.score !== null && plain.score !== undefined && plain.score !== '' && Number.isFinite(Number(plain.score))
      ? Number(plain.score)
      : null,
    feedback: graded ? (plain.feedback || '') : '',
    isLate: plain.isLate === true,
    submittedAt: plain.submittedAt || null,
    gradedAt: graded ? (plain.gradedAt || null) : null,
    attachmentUrl: plain.filePath
      ? `/api/features/assignments/submissions/${plain._id}/attachment`
      : ''
  };
}

function studentDraftView(draft, assignmentId) {
  if (!draft) return null;
  const plain = plainDocument(draft);
  return {
    _id: String(plain._id),
    content: plain.content || '',
    fileName: plain.fileName || '',
    fileSize: Number(plain.fileSize || 0),
    mimeType: plain.mimeType || '',
    updatedAt: plain.updatedAt || null,
    attachmentUrl: plain.filePath
      ? `/api/features/assignments/${assignmentId}/draft/attachment`
      : ''
  };
}

function studentAssignmentView(assignment, submission, draft) {
  const plain = plainDocument(assignment);
  return {
    _id: String(plain._id),
    title: plain.title,
    description: plain.description || '',
    subjectId: plain.subjectId || null,
    subjectName: plain.subjectName || '',
    gradeLevel: plain.gradeLevel ?? null,
    section: plain.section || '',
    stream: plain.stream || '',
    dueDate: plain.dueDate || null,
    maxScore: Number(plain.maxScore || 100),
    status: plain.status || 'published',
    createdAt: plain.createdAt || null,
    publishedAt: plain.publishedAt || plain.createdAt || null,
    assignedByName: plain.assignedByName || '',
    fileName: plain.fileName || '',
    fileSize: Number(plain.fileSize || 0),
    mimeType: plain.mimeType || '',
    attachmentUrl: plain.filePath
      ? `/api/features/assignments/${plain._id}/attachment`
      : '',
    submission: studentSubmissionView(submission),
    draft: submission ? null : studentDraftView(draft, plain._id)
  };
}

function safeAssignmentFile(filePath) {
  if (!filePath) return null;
  const root = path.resolve(__dirname, '..', '..', 'uploads');
  const absolute = path.resolve(root, String(filePath).replace(/^\/?uploads\//, ''));
  if (!absolute.startsWith(root + path.sep)) return null;
  return { absolute, name: path.basename(String(filePath)) };
}

function sendAssignmentFile(res, filePath, fileName) {
  const found = safeAssignmentFile(filePath);
  if (!found || !fs.existsSync(found.absolute)) {
    return res.status(404).json({ error: 'This attachment is no longer available.' });
  }
  return res.download(found.absolute, fileName || found.name, (err) => {
    if (err && !res.headersSent) res.status(404).json({ error: 'Could not download this attachment.' });
  });
}

function removeStoredAssignmentFile(filePath) {
  const found = safeAssignmentFile(filePath);
  if (!found) return;
  try { fs.unlinkSync(found.absolute); } catch { /* already gone */ }
}

async function notifyPublishedAssignment(assignment) {
  try {
    const due = assignment.dueDate
      ? ` Due ${new Date(assignment.dueDate).toLocaleString()}.`
      : ' No deadline is set.';
    await notifyStudentAccounts({
      schoolId: assignment.schoolId,
      grade: assignment.gradeLevel || undefined,
      section: assignment.section || undefined,
      stream: assignment.stream || undefined,
      category: 'general',
      type: 'assignment',
      title: 'New assignment',
      content: `${assignment.subjectName ? `${assignment.subjectName}: ` : ''}${assignment.title}.${due}`,
      link: `/student/assignments?assignment=${assignment._id}`
    });
  } catch (err) {
    console.error('[features] assignment notify failed:', err.message);
  }
}

router.get('/assignments/admin', requireAdmin, requirePermission(PERMISSIONS.ASSIGNMENTS_VIEW), async (req, res) => {
  const list = await Assignment.find({ schoolId: req.session.school_id }).sort({ createdAt: -1 });
  res.json({ assignments: list });
});

router.post('/assignments', requireAdmin, requirePermission(PERMISSIONS.ASSIGNMENTS_MANAGE), assignUploadMw, async (req, res) => {
  const { school_id } = req.session;
  try {
    const title = assignmentText(req.body.title, 200);
    if (!title) return res.status(400).json({ error: 'Title required.' });
    const description = assignmentText(req.body.description);
    const subjectName = assignmentText(req.body.subjectName, 120);
    const section = assignmentText(req.body.section, 30).toUpperCase();
    const stream = assignmentText(req.body.stream, 30).toUpperCase();
    const status = req.body.status === 'draft' ? 'draft' : 'published';

    let gradeLevel = null;
    if (req.body.gradeLevel !== '' && req.body.gradeLevel !== undefined && req.body.gradeLevel !== null) {
      gradeLevel = Number(req.body.gradeLevel);
      if (!Number.isInteger(gradeLevel) || gradeLevel < 1 || gradeLevel > 12) {
        return res.status(400).json({ error: 'Grade must be between 1 and 12.' });
      }
    }
    let maxScore = 100;
    if (req.body.maxScore !== '' && req.body.maxScore !== undefined && req.body.maxScore !== null) {
      maxScore = Number(req.body.maxScore);
      if (!Number.isFinite(maxScore) || maxScore <= 0 || maxScore > 10000) {
        return res.status(400).json({ error: 'Maximum score must be between 1 and 10000.' });
      }
    }
    let dueDate = null;
    if (req.body.dueDate) {
      dueDate = new Date(req.body.dueDate);
      if (Number.isNaN(dueDate.getTime())) return res.status(400).json({ error: 'Due date is not valid.' });
    }
    if (req.body.subjectId && !mongoose.isValidObjectId(req.body.subjectId)) {
      return res.status(400).json({ error: 'Subject is not valid.' });
    }

    const admin = await Admin.findById(req.session.admin_id).select('fullName').lean();
    const filePath = req.file ? `/uploads/assignments/${req.file.filename}` : '';
    const assignment = await Assignment.create({
      schoolId: school_id,
      title,
      description,
      subjectId: req.body.subjectId || null,
      subjectName,
      gradeLevel,
      section,
      stream,
      dueDate,
      maxScore,
      filePath,
      fileName: req.file ? path.basename(req.file.originalname) : '',
      fileSize: req.file ? req.file.size : 0,
      mimeType: req.file ? req.file.mimetype : '',
      status,
      publishedAt: status === 'published' ? new Date() : null,
      assignedByType: 'admin',
      assignedById: String(req.session.admin_id),
      assignedByName: admin ? admin.fullName : 'Staff'
    });
    if (assignment.status === 'published') await notifyPublishedAssignment(assignment);
    res.json({ assignment });
  } catch (err) {
    console.error('[features] assignment create:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Publishing a prepared draft is a deliberate action: students only become
// eligible once this succeeds, and only then is the notification sent.
router.patch('/assignments/:id/publish', requireAdmin, requirePermission(PERMISSIONS.ASSIGNMENTS_MANAGE), async (req, res) => {
  const assignment = await Assignment.findOne({ _id: req.params.id, schoolId: req.session.school_id });
  if (!assignment) return res.status(404).json({ error: 'Assignment not found' });
  if (!isOwnRecord(assignment, req.session)) {
    return res.status(403).json({ error: 'You can only publish assignments you created.' });
  }
  if (assignment.status !== 'published') {
    assignment.status = 'published';
    assignment.publishedAt = new Date();
    await assignment.save();
    await logAudit({
      schoolId: req.session.school_id,
      actorType: 'admin',
      actorId: String(req.session.admin_id),
      action: 'assignment_publish',
      targetType: 'assignment',
      targetId: String(assignment._id)
    });
    await notifyPublishedAssignment(assignment);
  }
  res.json({ assignment });
});

// Delete, and everything below it, check the author as well as the role: a
// teacher may remove their own homework, but not a colleague's. The submission
// rows go with it, and only once the assignment is confirmed to exist -- the
// previous code deleted submissions for an id that might belong to no one.
router.delete('/assignments/:id', requireAdmin, requirePermission(PERMISSIONS.ASSIGNMENTS_MANAGE), async (req, res) => {
  const assignment = await Assignment.findOne({ _id: req.params.id, schoolId: req.session.school_id });
  if (!assignment) return res.status(404).json({ error: 'Assignment not found' });
  if (!isOwnRecord(assignment, req.session)) {
    return res.status(403).json({ error: 'You can only delete assignments you created.' });
  }
  const [submissions, drafts] = await Promise.all([
    AssignmentSubmission.find({ assignmentId: assignment._id, schoolId: req.session.school_id }).select('filePath').lean(),
    AssignmentDraft.find({ assignmentId: assignment._id, schoolId: req.session.school_id }).select('filePath').lean()
  ]);
  await AssignmentSubmission.deleteMany({ assignmentId: assignment._id, schoolId: req.session.school_id });
  await AssignmentDraft.deleteMany({ assignmentId: assignment._id, schoolId: req.session.school_id });
  if (assignment.filePath) removeStoredAssignmentFile(assignment.filePath);
  submissions.forEach(row => { if (row.filePath) removeStoredAssignmentFile(row.filePath); });
  drafts.forEach(row => { if (row.filePath) removeStoredAssignmentFile(row.filePath); });
  await Assignment.deleteOne({ _id: assignment._id });
  res.json({ ok: true });
});

router.get('/assignments/:id/submissions', requireAdmin, requirePermission(PERMISSIONS.ASSIGNMENTS_GRADE), async (req, res) => {
  const assignment = await Assignment.findOne({ _id: req.params.id, schoolId: req.session.school_id });
  if (!assignment) return res.status(404).json({ error: 'Assignment not found' });
  if (!isOwnRecord(assignment, req.session)) {
    return res.status(403).json({ error: 'You can only review submissions for assignments you created.' });
  }
  const subs = await AssignmentSubmission.find({ schoolId: req.session.school_id, assignmentId: assignment._id }).sort({ submittedAt: 1 });
  res.json({ submissions: subs });
});

router.get('/assignments/:id/attachment-staff', requireAdmin, requirePermission(PERMISSIONS.ASSIGNMENTS_VIEW), async (req, res) => {
  const assignment = await Assignment.findOne({ _id: req.params.id, schoolId: req.session.school_id });
  if (!assignment || !isOwnRecord(assignment, req.session)) {
    return res.status(404).json({ error: 'Assignment not found.' });
  }
  return sendAssignmentFile(res, assignment.filePath, assignment.fileName);
});

router.get('/assignments/submissions/:id/attachment-staff', requireAdmin, requirePermission(PERMISSIONS.ASSIGNMENTS_GRADE), async (req, res) => {
  const submission = await AssignmentSubmission.findOne({ _id: req.params.id, schoolId: req.session.school_id });
  if (!submission) return res.status(404).json({ error: 'Submission not found.' });
  const assignment = await Assignment.findOne({ _id: submission.assignmentId, schoolId: req.session.school_id }).lean();
  if (!isOwnRecord(assignment, req.session)) {
    return res.status(404).json({ error: 'Submission not found.' });
  }
  return sendAssignmentFile(res, submission.filePath, submission.fileName);
});

router.post('/assignments/submissions/:id/grade', requireAdmin, requirePermission(PERMISSIONS.ASSIGNMENTS_GRADE), async (req, res) => {
  const { score, feedback } = req.body;
  const submission = await AssignmentSubmission.findOne({ _id: req.params.id, schoolId: req.session.school_id });
  if (!submission) return res.status(404).json({ error: 'Submission not found' });
  // Resolve the parent assignment to check authorship. Grading through to the
  // submission row alone would let any teacher with the grade permission mark
  // another teacher's work.
  const assignment = await Assignment.findOne({ _id: submission.assignmentId, schoolId: req.session.school_id }).lean();
  if (!isOwnRecord(assignment, req.session)) {
    return res.status(403).json({ error: 'You can only grade submissions for assignments you created.' });
  }
  // A grade outside 0..maxScore is a data-entry slip that would quietly corrupt
  // every average computed from this column, so it is rejected here rather than
  // only warned about in the UI.
  const maxScore = Number(assignment.maxScore || 100);
  let numericScore = null;
  if (score !== null && score !== undefined && score !== '') {
    numericScore = Number(score);
    if (!Number.isFinite(numericScore)) return res.status(400).json({ error: 'Score must be a number.' });
    if (numericScore < 0) return res.status(400).json({ error: 'Score cannot be negative.' });
    if (numericScore > maxScore) return res.status(400).json({ error: `Score cannot exceed the assignment maximum of ${maxScore}.` });
  }
  const updated = await AssignmentSubmission.findOneAndUpdate(
    { _id: submission._id, schoolId: req.session.school_id },
    {
      $set: {
        score: numericScore,
        feedback: assignmentText(feedback, MAX_FEEDBACK_TEXT),
        status: numericScore != null ? 'graded' : 'submitted',
        gradedAt: numericScore != null ? new Date() : null
      }
    },
    { returnDocument: 'after' }
  );
  await logAudit({
    schoolId: req.session.school_id,
    actorType: 'admin',
    actorId: String(req.session.admin_id),
    action: 'assignment_grade',
    targetType: 'assignmentSubmission',
    targetId: String(submission._id),
    details: { score: numericScore, maxScore, feedbackProvided: Boolean(feedback) }
  });
  if (numericScore != null) {
    try {
      const student = await Student.findOne({
        schoolId: req.session.school_id,
        studentId: submission.studentId
      }).select('email').lean();
      await notifyUser({
        schoolId: req.session.school_id,
        userType: 'student',
        userId: submission.studentId,
        email: student ? student.email : '',
        type: 'grade',
        category: 'general',
        title: 'Assignment feedback is ready',
        content: `${assignment.title} has been graded: ${numericScore}/${maxScore}.`,
        link: `/student/assignments?assignment=${assignment._id}`
      });
    } catch (err) {
      console.error('[features] assignment grade notify failed:', err.message);
    }
  }
  res.json({ submission: updated });
});

router.get('/assignments/student', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const student = req.student || await Student.findOne({ schoolId: school_id, studentId: student_id });
    if (!student) return res.status(404).json({ error: 'Student not found' });
    const assignments = await Assignment.find(assignmentVisibleQuery(school_id, student))
      .sort({ dueDate: 1, createdAt: -1 })
      .lean();
    const assignmentIds = assignments.map(a => a._id);
    const [submissions, drafts, currentYear] = await Promise.all([
      AssignmentSubmission.find({ schoolId: school_id, assignmentId: { $in: assignmentIds }, studentId: student_id }),
      AssignmentDraft.find({ schoolId: school_id, assignmentId: { $in: assignmentIds }, studentId: student_id }),
      getCurrentAcademicYear(school_id)
    ]);
    const subMap = {};
    submissions.forEach(s => { subMap[String(s.assignmentId)] = s; });
    const draftMap = {};
    drafts.forEach(d => { draftMap[String(d.assignmentId)] = d; });
    const now = new Date();
    const term = currentYear
      ? await Term.findOne({
        schoolId: school_id,
        academicYearId: currentYear._id,
        startDate: { $lte: now },
        endDate: { $gte: now }
      }).sort({ order: 1 }).lean()
      : null;
    res.json({
      assignments: assignments.map(a => studentAssignmentView(a, subMap[String(a._id)], draftMap[String(a._id)])),
      context: {
        studentName: `${student.firstName} ${student.lastName}`,
        grade: student.grade,
        section: student.section || '',
        stream: student.stream || '',
        academicYear: currentYear ? currentYear.name : (student.academicYear || ''),
        term: term ? term.name : '',
        serverNow: now.toISOString()
      }
    });
  } catch (err) {
    console.error('[features] student assignments:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Private working copy. `content` and the optional file are owned by the
// signed-in student; the route never accepts a student id from the browser.
router.patch('/assignments/:id/draft', requireStudent, assignUploadMw, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const assignment = await findVisibleAssignment(school_id, req.student, req.params.id);
    if (!assignment) {
      if (req.file) removeStoredAssignmentFile(`/uploads/assignments/${req.file.filename}`);
      return res.status(404).json({ error: 'Assignment not found.' });
    }
    const submitted = await AssignmentSubmission.exists({
      schoolId: school_id,
      assignmentId: assignment._id,
      studentId: student_id
    });
    if (submitted) {
      if (req.file) removeStoredAssignmentFile(`/uploads/assignments/${req.file.filename}`);
      return res.status(409).json({ error: 'This assignment has already been submitted.' });
    }
    const content = assignmentText(req.body.content);
    const existing = await AssignmentDraft.findOne({
      schoolId: school_id,
      assignmentId: assignment._id,
      studentId: student_id
    });
    let filePath = existing ? existing.filePath : '';
    let fileName = existing ? existing.fileName : '';
    let fileSize = existing ? existing.fileSize : 0;
    let mimeType = existing ? existing.mimeType : '';
    let replacedFilePath = '';
    if (req.file) {
      if (existing && existing.filePath) replacedFilePath = existing.filePath;
      filePath = `/uploads/assignments/${req.file.filename}`;
      fileName = path.basename(req.file.originalname);
      fileSize = req.file.size;
      mimeType = req.file.mimetype;
    } else if (String(req.body.removeFile) === 'true') {
      if (existing && existing.filePath) replacedFilePath = existing.filePath;
      filePath = '';
      fileName = '';
      fileSize = 0;
      mimeType = '';
    }
    if (!content && !filePath) {
      return res.status(400).json({ error: 'Add a response or attach a file before saving a draft.' });
    }
    const draft = await AssignmentDraft.findOneAndUpdate(
      { schoolId: school_id, assignmentId: assignment._id, studentId: student_id },
      { $set: { content, filePath, fileName, fileSize, mimeType, updatedAt: new Date() } },
      { returnDocument: 'after', upsert: true }
    );
    if (replacedFilePath) removeStoredAssignmentFile(replacedFilePath);
    res.json({ draft: studentDraftView(draft, assignment._id) });
  } catch (err) {
    if (err && err.code === 11000) return res.status(409).json({ error: 'This assignment has already been submitted.' });
    console.error('[features] assignment draft:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/assignments/:id/draft/attachment', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const assignment = await findVisibleAssignment(school_id, req.student, req.params.id);
    if (!assignment) return res.status(404).json({ error: 'Draft not found.' });
    const draft = await AssignmentDraft.findOne({
      schoolId: school_id,
      assignmentId: assignment._id,
      studentId: student_id
    });
    if (!draft || !draft.filePath) return res.status(404).json({ error: 'Draft file not found.' });
    return sendAssignmentFile(res, draft.filePath, draft.fileName);
  } catch {
    return res.status(500).json({ error: 'Server error' });
  }
});

router.get('/assignments/:id/attachment', requireStudent, async (req, res) => {
  const { school_id } = req.session;
  try {
    const assignment = await findVisibleAssignment(school_id, req.student, req.params.id);
    if (!assignment) return res.status(404).json({ error: 'Assignment not found.' });
    return sendAssignmentFile(res, assignment.filePath, assignment.fileName);
  } catch {
    return res.status(500).json({ error: 'Server error' });
  }
});

router.get('/assignments/submissions/:id/attachment', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const submission = await AssignmentSubmission.findOne({
      _id: req.params.id,
      schoolId: school_id,
      studentId: student_id
    });
    if (!submission) return res.status(404).json({ error: 'Submission not found.' });
    return sendAssignmentFile(res, submission.filePath, submission.fileName);
  } catch {
    return res.status(500).json({ error: 'Server error' });
  }
});

router.post('/assignments/:id/submit', requireStudent, assignUploadMw, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const assignment = await findVisibleAssignment(school_id, req.student, req.params.id);
    if (!assignment) {
      if (req.file) removeStoredAssignmentFile(`/uploads/assignments/${req.file.filename}`);
      return res.status(404).json({ error: 'Assignment not found.' });
    }
    const existing = await AssignmentSubmission.findOne({
      schoolId: school_id,
      assignmentId: assignment._id,
      studentId: student_id
    });
    if (existing) {
      if (req.file) removeStoredAssignmentFile(`/uploads/assignments/${req.file.filename}`);
      return res.status(409).json({ error: 'This assignment has already been submitted.' });
    }

    const content = assignmentText(req.body.content);
    const draft = await AssignmentDraft.findOne({
      schoolId: school_id,
      assignmentId: assignment._id,
      studentId: student_id
    });
    let filePath = draft ? draft.filePath : '';
    let fileName = draft ? draft.fileName : '';
    let fileSize = draft ? draft.fileSize : 0;
    let mimeType = draft ? draft.mimeType : '';
    let replacedDraftFilePath = '';
    if (req.file) {
      if (draft && draft.filePath) replacedDraftFilePath = draft.filePath;
      filePath = `/uploads/assignments/${req.file.filename}`;
      fileName = path.basename(req.file.originalname);
      fileSize = req.file.size;
      mimeType = req.file.mimetype;
    } else if (String(req.body.removeFile) === 'true' && draft && draft.filePath) {
      // The student removed the saved draft file in the workspace and pressed
      // submit without saving the removal first. Honour the intent rather than
      // silently submitting the file they thought they had removed. The old
      // file is only unlinked after the submission is accepted.
      replacedDraftFilePath = draft.filePath;
      filePath = '';
      fileName = '';
      fileSize = 0;
      mimeType = '';
    }
    if (!content && !filePath) {
      return res.status(400).json({ error: 'Add a response or attach a file before submitting.' });
    }
    const submittedAt = new Date();
    const isLate = assignment.dueDate ? submittedAt > new Date(assignment.dueDate) : false;
    const student = req.student;
    let submission;
    try {
      submission = await AssignmentSubmission.create({
        schoolId: school_id,
        assignmentId: assignment._id,
        studentId: student_id,
        studentName: `${student.firstName} ${student.lastName}`,
        content,
        filePath,
        fileName,
        fileSize,
        mimeType,
        status: 'submitted',
        isLate,
        submittedAt
      });
    } catch (err) {
      if (err && err.code === 11000) {
        return res.status(409).json({ error: 'This assignment has already been submitted.' });
      }
      throw err;
    }
    if (replacedDraftFilePath) removeStoredAssignmentFile(replacedDraftFilePath);
    // Draft cleanup must not turn an accepted submission into an HTTP failure:
    // a retry would then be refused as a duplicate even though the work landed.
    try {
      await AssignmentDraft.deleteOne({ schoolId: school_id, assignmentId: assignment._id, studentId: student_id });
    } catch (err) {
      console.error('[features] submitted draft cleanup failed:', err.message);
    }
    await logAudit({
      schoolId: school_id,
      actorType: 'student',
      actorId: student_id,
      action: 'assignment_submit',
      targetType: 'assignmentSubmission',
      targetId: String(submission._id),
      details: { assignmentId: String(assignment._id), late: isLate }
    });
    try {
      if (assignment.assignedById && mongoose.isValidObjectId(assignment.assignedById)) {
        const teacher = await Admin.findById(assignment.assignedById).select('email role').lean();
        const assignmentBase = staffWorkspaceBase(teacher ? teacher.role : 'homeroom_teacher');
        await notifyUser({
          schoolId: school_id,
          userType: 'admin',
          userId: String(assignment.assignedById),
          email: teacher ? teacher.email : '',
          type: 'assignment',
          category: 'general',
          title: 'Assignment submitted',
          content: `${submission.studentName} submitted ${assignment.title}${isLate ? ' (late)' : ''}.`,
          link: `${assignmentBase}/assignments`
        });
      }
    } catch (err) {
      console.error('[features] assignment submit notify failed:', err.message);
    }
    res.json({
      submission: studentSubmissionView(submission),
      assignment: studentAssignmentView(assignment, submission, null)
    });
  } catch (err) {
    console.error('[features] assignment submit:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------------- GPA / Analytics + Leaderboard ----------------
function gpaForPercent(p) {
  if (p >= 90) return 4.0;
  if (p >= 80) return 3.0;
  if (p >= 70) return 2.0;
  if (p >= 60) return 1.0;
  return 0.0;
}

router.get('/student/analytics', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const student = await Student.findOne({ schoolId: school_id, studentId: student_id });
    const marks = await Mark.find({ schoolId: school_id, studentId: student_id });

    // Per-subject evaluated score, computed the same way as the report card:
    // (sem1 + sem2) / 2 when both semesters are in, otherwise whichever single
    // semester exists. Averaging raw marks instead would drag the overall towards
    // subjects that happen to have two entries, which is what made this page
    // disagree with the report card.
    const bySubject = {};
    marks.forEach(m => {
      if (m.score == null) return;
      const key = String(m.subjectId);
      (bySubject[key] = bySubject[key] || {})[m.semester] = m.score;
    });

    const subjects = student
      ? await Subject.find({
        schoolId: school_id,
        gradeLevel: student.grade,
        ...(student.grade > 10 && student.stream ? { stream: student.stream } : {})
      })
      : [];
    const subjectById = new Map(subjects.map(s => [String(s._id), s]));

    const evaluatedFor = (sem) => {
      const v1 = sem[1];
      const v2 = sem[2];
      if (v1 != null && v2 != null) return (v1 + v2) / 2;
      if (v1 != null) return v1;
      if (v2 != null) return v2;
      return null;
    };

    const subjectResult = [];
    const evaluatedValues = [];
    for (const [subjectId, sem] of Object.entries(bySubject)) {
      const avg = evaluatedFor(sem);
      if (avg == null) continue;
      const subject = subjectById.get(subjectId) || await Subject.findOne({ _id: subjectId, schoolId: school_id });
      subjectResult.push({ subject: subject ? subject.name : 'Subject', avg, gpa: gpaForPercent(avg) });
      evaluatedValues.push(avg);
    }

    const semesterAvgs = [1, 2].map(sem => {
      const sm = marks.filter(m => m.semester === sem && m.score != null);
      if (sm.length === 0) return { semester: sem, avg: null, count: 0 };
      const avg = sm.reduce((a, b) => a + b.score, 0) / sm.length;
      return { semester: sem, avg: Math.round(avg * 100) / 100, count: sm.length };
    });

    const overall = evaluatedValues.length
      ? evaluatedValues.reduce((a, b) => a + b, 0) / evaluatedValues.length
      : null;
    res.json({
      overall: overall == null ? null : Math.round(overall * 100) / 100,
      gpa: overall != null ? gpaForPercent(overall) : null,
      subjectResult,
      semesterAvgs
    });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/leaderboard', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const student = await Student.findOne({ schoolId: school_id, studentId: student_id });
    if (!student) return res.status(404).json({ error: 'Student not found' });
    const classmates = await Student.find({ schoolId: school_id, grade: student.grade, section: student.section });
    const entries = [];
    for (const s of classmates) {
      const marks = await Mark.find({ schoolId: school_id, studentId: s.studentId });
      const avg = marks.length ? marks.reduce((a, b) => a + b.score, 0) / marks.length : null;
      entries.push({ studentId: s.studentId, name: `${s.firstName} ${s.lastName}`, grade: s.grade, section: s.section, avg });
    }
    entries.sort((a, b) => (b.avg ?? -1) - (a.avg ?? -1));
    const ranked = entries.map((e, i) => ({ ...e, rank: i + 1, isMe: e.studentId === student_id }));
    res.json({ leaderboard: ranked });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// Multer / upload error handler for assignment routes
router.use((err, req, res, next) => {
  if (err && err.message === 'File type not allowed') {
    return res.status(400).json({ error: 'File type not allowed' });
  }
  if (err && err.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({ error: 'File too large. Max 20MB.' });
  }
  next(err);
});

module.exports = router;
