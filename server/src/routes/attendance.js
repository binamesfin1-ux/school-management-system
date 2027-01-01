// Attendance reporting, family follow-up and teacher landing endpoints.
//
// The register itself still lives in routes/features.js because that endpoint
// predates this workspace and is what the tests and existing clients call. This
// router reads the same Attendance and AttendanceNotice collections; it never
// creates a second attendance record or a role-specific copy.
const express = require('express');
const router = express.Router();
const {
  Student, Attendance, AttendanceNotice, TeacherAssignment, Admin, AcademicYear, School
} = require('../models');
const {
  requireAdmin, requireAcademic, requirePermission,
  isDirector, isAcademic, isHomeroomTeacher
} = require('../middleware/auth');
const { PERMISSIONS } = require('../auth/permissions');
const { logAudit } = require('../services/audit');
const { getCurrentAcademicYear } = require('../services/academicYear');

const STATUSES = ['present', 'absent', 'late', 'excused', 'granted_leave', 'approved_absence'];
const ATTENDED = new Set(['present', 'late', 'excused', 'granted_leave', 'approved_absence']);
const MAX_RANGE_DAYS = 366;
const MAX_EXPORT_ROWS = 25000;
const DEFAULT_RANGE_DAYS = 14;

function isYmd(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));
}

function parseYmd(value) {
  if (!isYmd(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  return Number.isNaN(date.getTime()) ? null : date;
}

function ymd(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function addDays(value, days) {
  const date = parseYmd(value);
  if (!date) return value;
  date.setDate(date.getDate() + days);
  return ymd(date);
}

function daysBetween(from, to) {
  const a = parseYmd(from);
  const b = parseYmd(to);
  if (!a || !b) return 0;
  return Math.round((b.getTime() - a.getTime()) / 86400000);
}

function round(value) {
  return Math.round(value * 10) / 10;
}

function classKey(grade, section) {
  return `${grade}|${section || ''}`;
}

function classLabel(grade, section) {
  return `Grade ${grade}${section ? ` · ${section}` : ''}`;
}

function studentName(student) {
  if (!student) return 'Unknown student';
  return `${student.firstName || ''} ${student.lastName || ''}`.trim() || student.studentId;
}

function emptyCounts() {
  return {
    present: 0, absent: 0, late: 0, excused: 0,
    granted_leave: 0, approved_absence: 0
  };
}

function summarize(records, expected) {
  const counts = emptyCounts();
  for (const record of records) {
    if (Object.prototype.hasOwnProperty.call(counts, record.status)) counts[record.status] += 1;
  }
  const recorded = records.length;
  const attended = [...ATTENDED].reduce((total, status) => total + counts[status], 0);
  return {
    expected,
    recorded,
    notRecorded: Math.max(0, expected - recorded),
    ...counts,
    attended,
    rate: recorded ? round((attended / recorded) * 100) : null,
    coverage: expected ? round((recorded / expected) * 100) : null
  };
}

function parseRange(req) {
  const today = ymd();
  let to = isYmd(req.query.to) ? String(req.query.to) : (isYmd(req.query.date) ? String(req.query.date) : today);
  const date = isYmd(req.query.date) ? String(req.query.date) : to;
  let from = isYmd(req.query.from) ? String(req.query.from) : addDays(to, -(DEFAULT_RANGE_DAYS - 1));
  if (from > to) [from, to] = [to, from];
  return { date, from, to, days: daysBetween(from, to) + 1 };
}

function scopeKeysForAssignments(assignments) {
  return [...new Set(assignments
    .filter(a => a.assignmentType === 'homeroom' && a.gradeLevel != null)
    .map(a => classKey(a.gradeLevel, a.section)))];
}

async function assignmentContext(schoolId) {
  const assignments = await TeacherAssignment.find({ schoolId, assignmentType: 'homeroom' }).lean();
  const adminIds = [...new Set(assignments.map(a => String(a.adminId)).filter(Boolean))];
  const admins = adminIds.length
    ? await Admin.find({ _id: { $in: adminIds } }).select('fullName username').lean()
    : [];
  const adminMap = new Map(admins.map(a => [String(a._id), a]));
  const teachersByClass = new Map();
  const teacherOptions = [];
  for (const assignment of assignments) {
    if (assignment.gradeLevel == null) continue;
    const key = classKey(assignment.gradeLevel, assignment.section);
    const admin = adminMap.get(String(assignment.adminId));
    const name = admin?.fullName || admin?.username || '';
    if (!teachersByClass.has(key)) teachersByClass.set(key, []);
    if (name && !teachersByClass.get(key).includes(name)) teachersByClass.get(key).push(name);
    if (admin) {
      teacherOptions.push({
        _id: String(admin._id),
        name,
        grade: assignment.gradeLevel,
        section: assignment.section || ''
      });
    }
  }
  return { assignments, teachersByClass, teacherOptions };
}

async function academicYearOptions(schoolId) {
  const [years, currentYear] = await Promise.all([
    AcademicYear.find({ schoolId }).sort({ startDate: -1 })
      .select('name startDate endDate isCurrent').lean(),
    getCurrentAcademicYear(schoolId)
  ]);
  return { years, currentYear };
}

function notificationState(notice) {
  if (notice.notificationStatus) {
    return {
      status: notice.notificationStatus,
      channels: notice.notificationChannels || [],
      detail: notice.notificationDetail || '',
      lastAttemptAt: notice.lastNotifiedAt || notice.notifiedAt || null
    };
  }
  if (notice.notifiedAt) {
    return { status: 'sent', channels: ['inApp'], detail: 'Legacy delivery record', lastAttemptAt: notice.notifiedAt };
  }
  return { status: 'pending', channels: [], detail: 'No delivery attempt recorded', lastAttemptAt: null };
}

router.get('/options', requireAcademic, requirePermission(PERMISSIONS.ATTENDANCE_VIEW), async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const [students, assignmentInfo, yearInfo] = await Promise.all([
      Student.find({ schoolId, status: 'active', isSuspended: { $ne: true } })
        .select('grade section').lean(),
      assignmentContext(schoolId),
      academicYearOptions(schoolId)
    ]);
    const sectionsByGrade = {};
    for (const student of students) {
      const key = String(student.grade);
      if (!sectionsByGrade[key]) sectionsByGrade[key] = [];
      if (student.section && !sectionsByGrade[key].includes(student.section)) {
        sectionsByGrade[key].push(student.section);
      }
    }
    for (const list of Object.values(sectionsByGrade)) list.sort();
    res.json({
      grades: [...new Set(students.map(student => Number(student.grade)))].sort((a, b) => a - b),
      sectionsByGrade,
      teachers: assignmentInfo.teacherOptions,
      academicYears: yearInfo.years,
      currentAcademicYear: yearInfo.currentYear,
      statuses: STATUSES
    });
  } catch (err) {
    console.error('[attendance] options:', err);
    res.status(500).json({ error: 'Could not load attendance filters.' });
  }
});

router.get('/overview', requireAcademic, requirePermission(PERMISSIONS.ATTENDANCE_REPORT), async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const range = parseRange(req);
    if (range.days > MAX_RANGE_DAYS) {
      return res.status(400).json({ error: `Choose a reporting period of ${MAX_RANGE_DAYS} days or fewer.` });
    }

    const grade = req.query.grade === undefined || req.query.grade === '' ? null : Number(req.query.grade);
    const section = String(req.query.section || '').trim().slice(0, 20);
    if (grade != null && !Number.isFinite(grade)) {
      return res.status(400).json({ error: 'Grade must be a number.' });
    }
    const threshold = Math.max(2, Math.min(20, Number(req.query.threshold) || 3));

    const [allStudents, assignmentInfo, yearInfo] = await Promise.all([
      Student.find({ schoolId, status: 'active', isSuspended: { $ne: true } })
        .select('studentId firstName lastName grade section stream academicYear')
        .sort({ grade: 1, section: 1, studentId: 1 }).lean(),
      assignmentContext(schoolId),
      academicYearOptions(schoolId)
    ]);

    const students = allStudents.filter(student => {
      if (grade != null && Number(student.grade) !== grade) return false;
      if (section && String(student.section || '') !== section) return false;
      return true;
    });
    const studentIds = students.map(student => student.studentId);
    const studentById = new Map(students.map(student => [student.studentId, student]));

    const [records, notices] = studentIds.length
      ? await Promise.all([
        Attendance.find({
          schoolId,
          studentId: { $in: studentIds },
          date: { $gte: range.from, $lte: range.to }
        }).select('studentId date status reason absenceExplanationStatus attendanceClassification statusHistory updatedAt createdAt recordedByType').lean(),
        AttendanceNotice.find({
          schoolId,
          studentId: { $in: studentIds },
          date: { $gte: range.from, $lte: range.to },
          resolvedAt: null
        }).select('studentId date status acknowledged acknowledgedAt parentReason notificationStatus notificationChannels notificationDetail lastNotifiedAt notifiedAt resolvedAt followUps updatedAt').lean()
      ])
      : [[], []];

    const selectedDateRecords = records.filter(record => record.date === range.date);
    const selectedDateNotices = notices.filter(notice => notice.date === range.date);
    const selected = summarize(selectedDateRecords, students.length);

    const acknowledged = notices.filter(notice => notice.acknowledged).length;
    const awaiting = notices.length - acknowledged;
    const pendingExplanations = records.filter(record => record.absenceExplanationStatus === 'pending').length;

    // Previous recorded school day. A gap caused by no register is not treated
    // as a zero-attendance day; the comparison simply says "no earlier register".
    const previousRow = studentIds.length
      ? await Attendance.findOne({
        schoolId,
        studentId: { $in: studentIds },
        date: { $lt: range.date }
      }).sort({ date: -1 }).select('date').lean()
      : null;
    const previousRecords = previousRow
      ? await Attendance.find({
        schoolId,
        studentId: { $in: studentIds },
        date: previousRow.date
      }).select('studentId status').lean()
      : [];
    // Class table for the selected date, with expected counts from the current
    // active roster. A class with no records is "missing", never "all absent".
    const classes = new Map();
    const ensureClass = (key, student) => {
      if (!classes.has(key)) {
        const names = assignmentInfo.teachersByClass.get(key) || [];
        classes.set(key, {
          key,
          grade: student ? Number(student.grade) : null,
          section: student ? (student.section || '') : '',
          label: student ? classLabel(student.grade, student.section) : key,
          expected: 0,
          recorded: 0,
          present: 0,
          absent: 0,
          late: 0,
          excused: 0,
          other: 0,
          rate: null,
          reportingStatus: 'missing',
          teacher: names.join(', '),
          lastSubmittedAt: null,
          unresolvedAlerts: 0
        });
      }
      return classes.get(key);
    };

    for (const student of students) ensureClass(classKey(student.grade, student.section), student);
    for (const student of students) {
      const row = classes.get(classKey(student.grade, student.section));
      if (row) row.expected += 1;
    }

    for (const record of selectedDateRecords) {
      const student = studentById.get(record.studentId);
      if (!student) continue;
      const row = ensureClass(classKey(student.grade, student.section), student);
      row.recorded += 1;
      if (record.status === 'present') row.present += 1;
      else if (record.status === 'absent') row.absent += 1;
      else if (record.status === 'late') row.late += 1;
      else if (record.status === 'excused') row.excused += 1;
      else row.other += 1;
      const stamp = record.updatedAt || record.createdAt;
      if (stamp && (!row.lastSubmittedAt || new Date(stamp) > new Date(row.lastSubmittedAt))) {
        row.lastSubmittedAt = stamp;
      }
    }

    for (const notice of selectedDateNotices) {
      const student = studentById.get(notice.studentId);
      if (!student || notice.acknowledged) continue;
      const row = ensureClass(classKey(student.grade, student.section), student);
      row.unresolvedAlerts += 1;
    }

    for (const row of classes.values()) {
      const attended = row.present + row.late + row.excused + row.other;
      row.rate = row.recorded ? round((attended / row.recorded) * 100) : null;
      if (row.expected === 0) row.reportingStatus = 'no_students';
      else if (row.recorded === 0) row.reportingStatus = 'missing';
      else if (row.recorded < row.expected) row.reportingStatus = 'partial';
      else row.reportingStatus = 'submitted';
    }

    const classRows = [...classes.values()].sort((a, b) => (a.grade - b.grade) || String(a.section).localeCompare(String(b.section)));

    // Daily trend only includes days that actually hold a register. Empty days
    // are unknown, not 0%, which is the distinction the overview copy states.
    const byDate = new Map();
    for (const record of records) {
      if (!byDate.has(record.date)) byDate.set(record.date, []);
      byDate.get(record.date).push(record);
    }
    const noticeByDate = new Map();
    for (const notice of notices) {
      noticeByDate.set(notice.date, (noticeByDate.get(notice.date) || 0) + (notice.acknowledged ? 0 : 1));
    }
    const daily = [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, rows]) => {
      const summary = summarize(rows, students.length);
      return {
        date,
        expected: summary.expected,
        recorded: summary.recorded,
        present: summary.present,
        absent: summary.absent,
        late: summary.late,
        excused: summary.excused,
        attended: summary.attended,
        rate: summary.rate,
        unresolvedAlerts: noticeByDate.get(date) || 0
      };
    });

    const byGrade = new Map();
    for (const student of students) {
      const key = String(student.grade);
      if (!byGrade.has(key)) byGrade.set(key, { grade: Number(student.grade), expected: 0, records: [] });
      byGrade.get(key).expected += 1;
    }
    for (const record of records) {
      const student = studentById.get(record.studentId);
      if (!student) continue;
      byGrade.get(String(student.grade))?.records.push(record);
    }
    const gradeRows = [...byGrade.values()].sort((a, b) => a.grade - b.grade).map(row => {
      const summary = summarize(row.records, row.expected);
      return {
        grade: row.grade,
        expected: row.expected,
        recorded: summary.recorded,
        present: summary.present,
        absent: summary.absent,
        late: summary.late,
        rate: summary.rate
      };
    });

    // Repeated patterns are review indicators, not disciplinary judgements.
    const repeated = (status) => {
      const map = new Map();
      for (const record of records) {
        if (record.status !== status) continue;
        const student = studentById.get(record.studentId);
        if (!student) continue;
        if (!map.has(record.studentId)) map.set(record.studentId, { student, dates: [], reasons: [] });
        const entry = map.get(record.studentId);
        entry.dates.push(record.date);
        if (record.reason) entry.reasons.push(record.reason);
      }
      return [...map.values()]
        .map(({ student, dates, reasons }) => {
          const sortedDates = [...dates].sort().reverse();
          return {
            studentId: student.studentId,
            studentName: studentName(student),
            grade: student.grade,
            section: student.section || '',
            count: sortedDates.length,
            dates: sortedDates.slice(0, 8),
            lastDate: sortedDates[0],
            lastReason: reasons[reasons.length - 1] || ''
          };
        })
        .filter(row => row.count >= threshold)
        .sort((a, b) => (b.count - a.count) || b.lastDate.localeCompare(a.lastDate))
        .slice(0, 20);
    };

    const pendingExplanationRows = records
      .filter(record => record.absenceExplanationStatus === 'pending')
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 20)
      .map(record => {
        const student = studentById.get(record.studentId);
        return student ? {
          studentId: student.studentId,
          studentName: studentName(student),
          grade: student.grade,
          section: student.section || '',
          date: record.date,
          status: record.status,
          reason: record.reason || '',
          classification: record.attendanceClassification || ''
        } : null;
      })
      .filter(Boolean);

    const unresolvedAlertRows = notices
      .filter(notice => !notice.acknowledged)
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 20)
      .map(notice => {
        const student = studentById.get(notice.studentId);
        return student ? {
          _id: String(notice._id),
          studentId: student.studentId,
          studentName: studentName(student),
          grade: student.grade,
          section: student.section || '',
          date: notice.date,
          status: notice.status,
          notification: notificationState(notice)
        } : null;
      })
      .filter(Boolean);

    const missingClasses = classRows
      .filter(row => row.reportingStatus === 'missing')
      .map(row => ({
        key: row.key,
        grade: row.grade,
        section: row.section,
        label: row.label,
        expected: row.expected,
        teacher: row.teacher
      }));

    const options = {
      grades: [...new Set(allStudents.map(student => Number(student.grade)))].sort((a, b) => a - b),
      sectionsByGrade: {},
      teachers: assignmentInfo.teacherOptions,
      academicYears: yearInfo.years,
      currentAcademicYear: yearInfo.currentYear,
      statuses: STATUSES
    };
    for (const student of allStudents) {
      const key = String(student.grade);
      if (!options.sectionsByGrade[key]) options.sectionsByGrade[key] = [];
      if (student.section && !options.sectionsByGrade[key].includes(student.section)) {
        options.sectionsByGrade[key].push(student.section);
      }
    }
    for (const list of Object.values(options.sectionsByGrade)) list.sort();

    res.json({
      filters: {
        date: range.date,
        from: range.from,
        to: range.to,
        days: range.days,
        grade,
        section,
        threshold
      },
      summary: {
        ...selected,
        selectedDate: range.date,
        alerts: {
          total: notices.length,
          acknowledged,
          awaiting,
          unresolved: awaiting,
          responseRate: notices.length ? round((acknowledged / notices.length) * 100) : null,
          pendingExplanations
        },
        classes: {
          total: classRows.filter(row => row.expected > 0).length,
          submitted: classRows.filter(row => row.reportingStatus === 'submitted').length,
          partial: classRows.filter(row => row.reportingStatus === 'partial').length,
          missing: missingClasses.length
        },
        previous: previousRow ? {
          date: previousRow.date,
          ...summarize(previousRecords, students.length)
        } : null
      },
      trend: { daily, byGrade: gradeRows },
      classes: classRows,
      exceptions: {
        threshold,
        repeatedAbsences: repeated('absent'),
        repeatedLate: repeated('late'),
        pendingExplanations: pendingExplanationRows,
        unresolvedAlerts: unresolvedAlertRows,
        missingClasses
      },
      options,
      generatedAt: new Date().toISOString()
    });
  } catch (err) {
    console.error('[attendance] overview:', err);
    res.status(500).json({ error: 'Could not build the attendance overview.' });
  }
});

router.get('/teacher', requireAdmin, requirePermission(PERMISSIONS.ATTENDANCE_VIEW), async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    if (!isHomeroomTeacher(req.session)) {
      return res.status(403).json({ error: 'This daily attendance workspace belongs to homeroom teachers.' });
    }
    const range = parseRange(req);
    const assignments = await TeacherAssignment.find({
      schoolId, adminId: req.session.admin_id, assignmentType: 'homeroom'
    }).select('assignmentType gradeLevel section').lean();
    const scopes = scopeKeysForAssignments(assignments);
    if (!scopes.length) {
      return res.json({
        date: range.date, classes: [], recent: [], followUps: [], scopes: [],
        summary: { classes: 0, completed: 0, remaining: 0, unresolvedAlerts: 0 }
      });
    }

    const allStudents = await Student.find({ schoolId, status: 'active', isSuspended: { $ne: true } })
      .select('studentId firstName lastName grade section').lean();
    const students = allStudents.filter(student => scopes.includes(classKey(student.grade, student.section)));
    const studentIds = students.map(student => student.studentId);
    const studentById = new Map(students.map(student => [student.studentId, student]));

    const [dayRecords, recentRecords, notices] = studentIds.length
      ? await Promise.all([
        Attendance.find({ schoolId, studentId: { $in: studentIds }, date: range.date })
          .select('studentId status reason updatedAt recordedByType absenceExplanationStatus').lean(),
        Attendance.find({
          schoolId, studentId: { $in: studentIds },
          date: { $gte: addDays(range.date, -6), $lte: range.date }
        }).select('studentId date status updatedAt').lean(),
        AttendanceNotice.find({
          schoolId, studentId: { $in: studentIds },
          date: { $gte: addDays(range.date, -13), $lte: range.date },
          resolvedAt: null
        }).sort({ date: -1 }).limit(30).lean()
      ])
      : [[], [], []];

    const recordByStudent = new Map(dayRecords.map(record => [record.studentId, record]));
    const classes = scopes.map(key => {
      const [grade, section] = key.split('|');
      const classStudents = students.filter(student => classKey(student.grade, student.section) === key);
      const records = classStudents.map(student => recordByStudent.get(student.studentId)).filter(Boolean);
      const counts = emptyCounts();
      for (const record of records) {
        if (Object.prototype.hasOwnProperty.call(counts, record.status)) counts[record.status] += 1;
      }
      const attended = [...ATTENDED].reduce((total, status) => total + counts[status], 0);
      const lastUpdated = records.reduce((latest, record) => {
        if (!record.updatedAt) return latest;
        return !latest || new Date(record.updatedAt) > new Date(latest) ? record.updatedAt : latest;
      }, null);
      return {
        key,
        grade: Number(grade),
        section,
        label: classLabel(Number(grade), section),
        expected: classStudents.length,
        recorded: records.length,
        ...counts,
        attended,
        rate: records.length ? round((attended / records.length) * 100) : null,
        reportingStatus: records.length === 0
          ? 'missing'
          : records.length < classStudents.length ? 'partial' : 'submitted',
        lastSubmittedAt: lastUpdated,
        missing: classStudents.filter(student => !recordByStudent.has(student.studentId)).length
      };
    }).filter(row => row.expected > 0 || row.recorded > 0);

    const recentMap = new Map();
    for (const record of recentRecords) {
      const student = studentById.get(record.studentId);
      if (!student) continue;
      const key = `${record.date}|${classKey(student.grade, student.section)}`;
      if (!recentMap.has(key)) {
        recentMap.set(key, {
          date: record.date,
          grade: Number(student.grade),
          section: student.section || '',
          label: classLabel(student.grade, student.section),
          recorded: 0,
          present: 0,
          absent: 0,
          late: 0,
          updatedAt: null
        });
      }
      const row = recentMap.get(key);
      row.recorded += 1;
      if (record.status === 'present') row.present += 1;
      else if (record.status === 'absent') row.absent += 1;
      else if (record.status === 'late') row.late += 1;
      if (record.updatedAt && (!row.updatedAt || new Date(record.updatedAt) > new Date(row.updatedAt))) {
        row.updatedAt = record.updatedAt;
      }
    }
    const recent = [...recentMap.values()]
      .sort((a, b) => b.date.localeCompare(a.date) || a.grade - b.grade)
      .slice(0, 12);

    const followUps = notices.map(notice => {
      const student = studentById.get(notice.studentId);
      return student ? {
        _id: String(notice._id),
        studentId: student.studentId,
        studentName: studentName(student),
        grade: student.grade,
        section: student.section || '',
        date: notice.date,
        status: notice.status,
        acknowledged: !!notice.acknowledged,
        acknowledgedAt: notice.acknowledgedAt || null,
        parentReason: notice.parentReason || '',
        notification: notificationState(notice)
      } : null;
    }).filter(Boolean);

    const completed = classes.filter(row => row.reportingStatus === 'submitted').length;
    res.json({
      date: range.date,
      scopes,
      classes,
      recent,
      followUps,
      summary: {
        classes: classes.length,
        completed,
        remaining: classes.length - completed,
        expected: classes.reduce((total, row) => total + row.expected, 0),
        recorded: classes.reduce((total, row) => total + row.recorded, 0),
        unresolvedAlerts: followUps.filter(row => !row.acknowledged).length,
        acknowledgedAlerts: followUps.filter(row => row.acknowledged).length
      }
    });
  } catch (err) {
    console.error('[attendance] teacher:', err);
    res.status(500).json({ error: 'Could not load your attendance workspace.' });
  }
});

router.get('/student/:studentId/history', requireAdmin, requirePermission(PERMISSIONS.ATTENDANCE_VIEW), async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const student = await Student.findOne({ schoolId, studentId: req.params.studentId })
      .select('studentId firstName lastName grade section stream').lean();
    if (!student) return res.status(404).json({ error: 'Student not found.' });

    if (isHomeroomTeacher(req.session)) {
      const assignments = await TeacherAssignment.find({
        schoolId, adminId: req.session.admin_id, assignmentType: 'homeroom'
      }).select('assignmentType gradeLevel section').lean();
      const scopes = scopeKeysForAssignments(assignments);
      if (!scopes.includes(classKey(student.grade, student.section))) {
        return res.status(403).json({ error: 'This student is not in one of your assigned homeroom classes.' });
      }
    } else if (!isDirector(req.session) && !isAcademic(req.session)) {
      return res.status(403).json({ error: 'Forbidden.' });
    }

    const range = parseRange(req);
    if (range.days > MAX_RANGE_DAYS) {
      return res.status(400).json({ error: `Choose a history period of ${MAX_RANGE_DAYS} days or fewer.` });
    }
    const [records, notices] = await Promise.all([
      Attendance.find({
        schoolId, studentId: student.studentId,
        date: { $gte: range.from, $lte: range.to }
      }).sort({ date: -1 }).lean(),
      AttendanceNotice.find({
        schoolId, studentId: student.studentId,
        date: { $gte: range.from, $lte: range.to }
      }).sort({ date: -1 }).lean()
    ]);

    res.json({
      student: {
        studentId: student.studentId,
        name: studentName(student),
        grade: student.grade,
        section: student.section || '',
        stream: student.stream || ''
      },
      range: { from: range.from, to: range.to },
      records: records.map(record => ({
        date: record.date,
        status: record.status,
        reason: record.reason || '',
        classification: record.attendanceClassification || '',
        explanationStatus: record.absenceExplanationStatus || '',
        recordedByType: record.recordedByType || '',
        updatedAt: record.updatedAt || record.createdAt,
        statusHistory: (record.statusHistory || []).slice(-8)
      })),
      notices: notices.map(notice => ({
        _id: String(notice._id),
        date: notice.date,
        status: notice.status,
        acknowledged: !!notice.acknowledged,
        acknowledgedAt: notice.acknowledgedAt || null,
        parentReason: notice.parentReason || '',
        resolvedAt: notice.resolvedAt || null,
        notification: notificationState(notice),
        followUps: (notice.followUps || []).map(note => ({
          note: note.note,
          byName: note.byName,
          at: note.at
        }))
      }))
    });
  } catch (err) {
    console.error('[attendance] student history:', err);
    res.status(500).json({ error: 'Could not load attendance history.' });
  }
});

router.get('/export', requireAcademic, requirePermission(PERMISSIONS.ATTENDANCE_REPORT), async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const range = parseRange(req);
    if (range.days > MAX_RANGE_DAYS) {
      return res.status(400).json({ error: `Choose an export period of ${MAX_RANGE_DAYS} days or fewer.` });
    }
    const grade = req.query.grade === undefined || req.query.grade === '' ? null : Number(req.query.grade);
    const section = String(req.query.section || '').trim().slice(0, 20);
    const status = String(req.query.status || '').trim();
    if (grade != null && !Number.isFinite(grade)) {
      return res.status(400).json({ error: 'Grade must be a number.' });
    }
    if (status && !STATUSES.includes(status)) {
      return res.status(400).json({ error: 'Unknown attendance status.' });
    }

    const studentFilter = { schoolId, status: 'active', isSuspended: { $ne: true } };
    if (grade != null) studentFilter.grade = grade;
    if (section) studentFilter.section = section;
    const students = await Student.find(studentFilter)
      .select('studentId firstName lastName grade section').sort({ grade: 1, section: 1, studentId: 1 }).lean();
    const studentIds = students.map(student => student.studentId);
    const studentById = new Map(students.map(student => [student.studentId, student]));

    const recordFilter = {
      schoolId,
      studentId: { $in: studentIds },
      date: { $gte: range.from, $lte: range.to }
    };
    if (status) recordFilter.status = status;
    const records = studentIds.length
      ? await Attendance.find(recordFilter).sort({ date: 1, studentId: 1 }).limit(MAX_EXPORT_ROWS + 1).lean()
      : [];
    const truncated = records.length > MAX_EXPORT_ROWS;
    const rows = truncated ? records.slice(0, MAX_EXPORT_ROWS) : records;

    const recordingsById = [...new Set(rows.map(record => String(record.recordedById || '')).filter(Boolean))];
    const staff = recordingsById.length
      ? await Admin.find({ _id: { $in: recordingsById } }).select('fullName username').lean()
      : [];
    const staffById = new Map(staff.map(person => [String(person._id), person.fullName || person.username || '']));

    const [school, yearInfo] = await Promise.all([
      School.findById(schoolId).select('name').lean(),
      academicYearOptions(schoolId)
    ]);

    const csvValue = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;
    const filters = [
      grade != null ? `Grade ${grade}` : '',
      section ? `Section ${section}` : '',
      status ? `Status ${status}` : ''
    ].filter(Boolean).join(' · ') || 'All active students';
    const lines = [
      csvValue('EduProject attendance export'),
      csvValue('School'), csvValue(school?.name || ''),
      csvValue('Academic year'), csvValue(yearInfo.currentYear?.name || ''),
      csvValue('Date range'), csvValue(`${range.from} to ${range.to}`),
      csvValue('Filters'), csvValue(filters),
      csvValue('Generated'), csvValue(new Date().toISOString()),
      csvValue('Records'), csvValue(rows.length),
      csvValue('Note'), csvValue('Only recorded attendance is exported; missing registers are not treated as absences.'),
      '',
      ['Student ID', 'Student', 'Grade', 'Section', 'Date', 'Status', 'Reason',
        'Classification', 'Explanation review', 'Recorded by', 'Last updated'].map(csvValue).join(',')
    ];
    for (const record of rows) {
      const student = studentById.get(record.studentId);
      lines.push([
        record.studentId,
        student ? studentName(student) : '',
        student?.grade ?? '',
        student?.section || '',
        record.date,
        record.status,
        record.reason || '',
        record.attendanceClassification || '',
        record.absenceExplanationStatus || '',
        staffById.get(String(record.recordedById || '')) || record.recordedByType || '',
        record.updatedAt ? new Date(record.updatedAt).toISOString() : ''
      ].map(csvValue).join(','));
    }

    await logAudit({
      schoolId, actorType: req.session.role, actorId: req.session.admin_id,
      action: 'attendance_export', targetType: 'attendance',
      details: { from: range.from, to: range.to, grade, section, status, rows: rows.length, truncated }
    });

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="attendance-${range.from}-to-${range.to}.csv"`);
    if (truncated) res.setHeader('X-Export-Truncated', 'true');
    res.send(`\uFEFF${lines.join('\r\n')}`);
  } catch (err) {
    console.error('[attendance] export:', err);
    res.status(500).json({ error: 'Could not export attendance.' });
  }
});

module.exports = router;
