// Automatic family attention reports.
//
// Scans every student who has at least one linked parent and flags the ones
// the family should pay attention to:
//   - frequent_absence       : 3+ absences in the last 30 days
//   - low_marks              : semester average below the pass mark
//   - grade_decline          : average dropped vs the previous semester
//   - unacknowledged_absence : an attendance alert the family never answered
//
// One row per (student, semester, academic year, issue). Re-running refreshes
// the numbers instead of duplicating, and an acknowledged report stays
// acknowledged while the issue persists — the family is not asked twice.
// Staff can run it on demand; the server also runs it once at boot and every
// day at 02:00 so new issues surface without anyone requesting them.

const {
  Student, Parent, Mark, Subject, Attendance, AttendanceNotice,
  FamilyAttentionReport
} = require('../models');
const { notifyParentAccounts } = require('./notify');
const { passMarkFor } = require('./passMark');

const ABSENCE_WINDOW_DAYS = 30;
const ABSENCE_COUNT_THRESHOLD = 3;
const DECLINE_THRESHOLD = 10;

function ymd(date) {
  const d = new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function daysAgo(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return ymd(d);
}

function round(value) {
  return Math.round(value * 100) / 100;
}

function subjectFilterFor(schoolId, student) {
  const filter = { schoolId, gradeLevel: student.grade };
  if (student.grade > 10 && student.stream) filter.stream = student.stream;
  return filter;
}

// Average of the marks recorded for a given semester (null when nothing is
// recorded, so an unevaluated student is never flagged as failing).
function averageFor(subjects, marks, semester) {
  const values = subjects.map(subject => {
    const match = marks.find(m => (
      String(m.subjectId) === String(subject._id) && m.semester === semester
    ));
    return match && match.score != null ? match.score : null;
  }).filter(value => value != null);
  if (!values.length) return null;
  return round(values.reduce((total, value) => total + value, 0) / values.length);
}

// Upsert one report. A report the family already acknowledged is not silently
// reopened by the next daily run, but one the system previously resolved is
// reopened if the problem has come back.
function refreshReport(existing, severity, title, body, triggers, now) {
  existing.severity = severity;
  existing.title = title;
  existing.body = body;
  existing.triggers = triggers;
  existing.updatedAt = now;

  if (existing.status === 'resolved') {
    existing.status = 'generated';
    existing.resolvedAt = null;
    existing.notified = false;
    existing.notifiedAt = null;
  }

  return existing.save();
}

async function upsertReport(schoolId, studentId, semester, academicYear, type, severity, title, body, triggers) {
  const filter = { schoolId, studentId, semester, academicYear, type };
  const now = new Date();
  const existing = await FamilyAttentionReport.findOne(filter);

  if (existing) return refreshReport(existing, severity, title, body, triggers, now);

  try {
    return await FamilyAttentionReport.create({
      ...filter,
      severity,
      title,
      body,
      triggers,
      status: 'generated',
      createdAt: now,
      updatedAt: now
    });
  } catch (err) {
    // Two generators (boot/manual/two app instances) can race on the unique
    // key. The second one should refresh the row the first just created, not
    // fail the whole school's scan.
    if (err.code !== 11000) throw err;
    const raced = await FamilyAttentionReport.findOne(filter);
    if (!raced) throw err;
    return refreshReport(raced, severity, title, body, triggers, now);
  }
}

// Close any flag for this student/semester that the latest scan no longer
// detects, so the family only sees problems that are still true.
async function resolveStale(schoolId, studentId, semester, academicYear, activeTypes) {
  await FamilyAttentionReport.updateMany(
    {
      schoolId,
      studentId,
      semester,
      academicYear,
      status: 'generated',
      type: { $nin: activeTypes }
    },
    { $set: { status: 'resolved', resolvedAt: new Date(), updatedAt: new Date() } }
  );
}

// A new academic year makes last year's open flags history: the term they
// describe has ended, and this run cannot re-evaluate it. Leaving them
// "generated" would make them look permanently unresolved in the parent portal.
async function resolvePreviousYears(schoolId, studentId, academicYear) {
  await FamilyAttentionReport.updateMany(
    {
      schoolId,
      studentId,
      academicYear: { $ne: academicYear },
      status: 'generated'
    },
    { $set: { status: 'resolved', resolvedAt: new Date(), updatedAt: new Date() } }
  );
}

// Nudge the family once per report, and never for one they already answered.
// A notification failure must never stop the report itself from being saved.
async function notifyIfNeeded(report) {
  if (!report || report.notified || report.status === 'acknowledged') return;

  try {
    const student = await Student.findOne({
      schoolId: report.schoolId, studentId: report.studentId
    }).select('firstName lastName').lean();
    if (!student) return;

    await notifyParentAccounts({
      schoolId: report.schoolId,
      studentIds: [report.studentId],
      category: 'reports',
      type: 'warning',
      title: `${student.firstName} ${student.lastName} needs your attention`,
      content: `${report.title} — ${report.body}`,
      link: '/parent/attention-reports'
    });

    const notifiedAt = new Date();
    await FamilyAttentionReport.findByIdAndUpdate(report._id, {
      $set: { notified: true, notifiedAt }
    });
    report.notified = true;
    report.notifiedAt = notifiedAt;
  } catch (err) {
    console.error('[familyAttention] notification failed:', err.message);
  }
}

async function generateForSchool(schoolId, academicYear, semester) {
  const sem = parseInt(semester, 10);
  if (![1, 2].includes(sem)) throw new Error('Semester must be 1 or 2.');

  const students = await Student.find({
    schoolId,
    status: 'active',
    isSuspended: { $ne: true }
  }).select('studentId firstName lastName grade section stream').lean();

  if (!students.length) return [];

  // One query for every linked child instead of one per student.
  const parents = await Parent.find({
    schoolId,
    studentIds: { $in: students.map(s => s.studentId) }
  }).select('studentIds').lean();
  const linked = new Set(parents.flatMap(parent => parent.studentIds || []));

  const fromDate = daysAgo(ABSENCE_WINDOW_DAYS);
  const year = academicYear || String(new Date().getFullYear());
  const created = [];

  for (const student of students) {
    if (!linked.has(student.studentId)) continue; // no family to tell

    const [passMark, subjects, marks, absences, unacknowledged] = await Promise.all([
      passMarkFor(schoolId, student.grade),
      Subject.find(subjectFilterFor(schoolId, student)).lean(),
      Mark.find({
        schoolId,
        studentId: student.studentId,
        semester: { $in: [1, 2] }
      }).lean(),
      Attendance.countDocuments({
        schoolId,
        studentId: student.studentId,
        date: { $gte: fromDate },
        status: 'absent'
      }),
      AttendanceNotice.countDocuments({
        schoolId,
        studentId: student.studentId,
        acknowledged: false,
        resolvedAt: null
      })
    ]);

    const currentAvg = averageFor(subjects, marks, sem);
    const activeTypes = [];

    // --- frequent absence ---
    if (absences >= ABSENCE_COUNT_THRESHOLD) {
      activeTypes.push('frequent_absence');
      const report = await upsertReport(
        schoolId, student.studentId, sem, year,
        'frequent_absence',
        absences >= 6 ? 'critical' : absences >= 4 ? 'high' : 'watch',
        `Frequent absences for ${student.firstName} ${student.lastName}`,
        `Marked absent ${absences} time${absences === 1 ? '' : 's'} in the last ${ABSENCE_WINDOW_DAYS} days.`,
        [{ kind: 'absenceCount', label: 'Absences (30 days)', value: absences }]
      );
      created.push(report);
      await notifyIfNeeded(report);
    }

    // --- low marks ---
    if (currentAvg != null && currentAvg < passMark) {
      activeTypes.push('low_marks');
      const report = await upsertReport(
        schoolId, student.studentId, sem, year,
        'low_marks',
        currentAvg < passMark * 0.6 ? 'critical' : currentAvg < passMark * 0.8 ? 'high' : 'watch',
        `Low marks for ${student.firstName} ${student.lastName}`,
        `Semester ${sem} average is ${currentAvg}%, below the pass mark of ${passMark}%.`,
        [
          { kind: 'semesterAverage', label: 'Average', value: currentAvg },
          { kind: 'passMark', label: 'Pass mark', value: passMark }
        ]
      );
      created.push(report);
      await notifyIfNeeded(report);
    }

    // --- grade decline ---
    // Only semester 2 is compared with semester 1. Comparing semester 1 with a
    // semester that has not happened yet would flag every ordinary fluctuation.
    if (sem === 2 && currentAvg != null) {
      const previousAvg = averageFor(subjects, marks, 1);
      if (previousAvg != null) {
        const drop = Math.round((previousAvg - currentAvg) * 100) / 100;
        if (drop >= DECLINE_THRESHOLD) {
          activeTypes.push('grade_decline');
          const report = await upsertReport(
            schoolId, student.studentId, sem, year,
            'grade_decline',
            drop >= 20 ? 'critical' : drop >= 15 ? 'high' : 'watch',
            `Grade decline for ${student.firstName} ${student.lastName}`,
            `Average fell from ${previousAvg}% in semester 1 to ${currentAvg}% in semester 2 (down ${drop} points).`,
            [
              { kind: 'previousAverage', label: 'Previous average', value: previousAvg },
              { kind: 'currentAverage', label: 'Current average', value: currentAvg },
              { kind: 'drop', label: 'Drop', value: drop }
            ]
          );
          created.push(report);
          await notifyIfNeeded(report);
        }
      }
    }

    // --- unacknowledged absence ---
    if (unacknowledged > 0) {
      activeTypes.push('unacknowledged_absence');
      const report = await upsertReport(
        schoolId, student.studentId, sem, year,
        'unacknowledged_absence',
        unacknowledged >= 3 ? 'high' : 'watch',
        `Unanswered absence alert for ${student.firstName} ${student.lastName}`,
        `${unacknowledged} absence alert${unacknowledged === 1 ? '' : 's'} still awaiting your acknowledgement.`,
        [{ kind: 'unacknowledgedCount', label: 'Unacknowledged alerts', value: unacknowledged }]
      );
      created.push(report);
      await notifyIfNeeded(report);
    }

    await resolveStale(schoolId, student.studentId, sem, year, activeTypes);
    await resolvePreviousYears(schoolId, student.studentId, year);
  }

  return created;
}

module.exports = {
  generateForSchool,
  ABSENCE_WINDOW_DAYS,
  ABSENCE_COUNT_THRESHOLD
};
