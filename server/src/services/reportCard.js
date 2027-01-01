// Report cards & transcripts.
//
// The dashboard computes a student's grades live on every request; a report
// card is the opposite -- a frozen, publishable record for one academic year.
// This service builds that snapshot from the same data the dashboard reads
// (Subjects + Marks + Attendance + PassRule) so the numbers a family sees on a
// published report card match what they were shown during the year. It also
// produces the row set a transcript needs (every published year, in order).
//
// Marks are deliberately read without an academicYear filter, mirroring
// getDashboardData() in routes/student.js -- the student's current mark set is
// what the school has been reporting against all year, even when the stored
// academicYear string is blank.
//
// Snapshot integrity rules enforced here (see the Report Card workspace):
//   * A regeneration recalculates from the authoritative subject/mark/attendance
//     data only. Nothing is ever computed by the UI.
//   * Comments (class teacher, principal, awards, extracurricular and every
//     subject remark) are never erased by a regeneration.
//   * A PUBLISHED card is never silently rewritten. If the numbers moved, the
//     proposed snapshot is parked in `pendingSnapshot` and the published record
//     stays exactly as families were shown it until someone applies the
//     correction explicitly (applyPendingCorrection below).
//   * Every replacement of a stored snapshot is archived in `revisions`.

const { Student, Subject, Mark, Attendance, ReportCard } = require('../models');
const { defaultPassMark, passMarkMap } = require('./passMark');

// How many superseded snapshots to keep per card. Enough to audit a term's worth
// of corrections without letting one card grow without bound.
const MAX_REVISIONS = 20;

function round2(n) {
  return n === null || n === undefined ? null : Math.round(n * 100) / 100;
}

// One student's subject rows and headline averages, from their subject list and
// mark list. Kept as a pure function so the cohort roll-up and the per-student
// snapshot agree exactly.
function evaluate(subjects, marks) {
  const subjectRows = subjects.map(subj => {
    const subjMarks = marks.filter(m => String(m.subjectId) === String(subj._id));
    const sem1 = subjMarks.find(m => m.semester === 1);
    const sem2 = subjMarks.find(m => m.semester === 2);
    const s1 = sem1 ? sem1.score : null;
    const s2 = sem2 ? sem2.score : null;
    let average = null;
    if (s1 !== null && s2 !== null) average = (s1 + s2) / 2;
    else if (s1 !== null) average = s1;
    else if (s2 !== null) average = s2;
    return { subjectId: subj._id, name: subj.name, sem1: s1, sem2: s2, average, isEes: !!subj.isEes };
  });

  const recorded = subjectRows.filter(r => r.average !== null);
  const allRecorded = subjectRows.length > 0 && subjectRows.length === recorded.length;
  let overallAvg = null;
  if (allRecorded) overallAvg = recorded.reduce((a, r) => a + r.average, 0) / recorded.length;

  const eesSubjects = subjectRows.filter(r => r.isEes);
  let eesAvg = null;
  const allEES = eesSubjects.length > 0 && eesSubjects.every(r => r.average !== null);
  if (allEES) eesAvg = eesSubjects.reduce((a, r) => a + r.average, 0) / eesSubjects.length;

  return { subjectRows, overallAvg, eesAvg, allRecorded, hasEES: eesSubjects.length > 0 };
}

// Graduating grades are judged on EES subjects when they have them; everyone
// else on the overall average. Mirrors routes/student.js.
function evaluationAverage(grade, ev) {
  return (grade >= 11 && ev.hasEES) ? ev.eesAvg : ev.overallAvg;
}

function subjectsFor(allSubjects, student) {
  if (student.grade > 10 && student.stream) {
    return allSubjects.filter(x => String(x.stream) === String(student.stream));
  }
  return allSubjects;
}

function groupMarksByStudent(marks) {
  const map = new Map();
  for (const m of marks) {
    if (!map.has(m.studentId)) map.set(m.studentId, []);
    map.get(m.studentId).push(m);
  }
  return map;
}

// Attendance tally for a student. When the academic year names a starting
// calendar year (e.g. "2024/25"), only that year's dates are counted; otherwise
// the whole history is used.
async function attendanceFor(schoolId, studentId, academicYear) {
  const query = { schoolId, studentId };
  const match = String(academicYear || '').match(/(\d{4})/);
  if (match) query.date = { $regex: `^${match[1]}` };
  const docs = await Attendance.find(query).select('status attendanceClassification').lean();

  const tally = {
    present: 0,
    absent: 0,
    late: 0,
    excused: 0,
    grantedLeave: 0,
    approvedAbsence: 0,
    sick: 0,
    familyEmergency: 0,
    personalReasons: 0,
    familyReasons: 0,
    bereavement: 0,
    otherExcused: 0,
    approvedExplanations: 0,
    total: docs.length,
    rate: null
  };
  for (const d of docs) {
    switch (d.status) {
      case 'present': tally.present++; break;
      case 'absent': tally.absent++; break;
      case 'late': tally.late++; break;
      case 'excused': tally.excused++; break;
      case 'granted_leave': tally.grantedLeave++; break;
      case 'approved_absence': tally.approvedAbsence++; break;
      default: break;
    }
    if (d.status === 'absent' && d.attendanceClassification) {
      const key = {
        sick: 'sick',
        family_emergency: 'familyEmergency',
        personal: 'personalReasons',
        family_reason: 'familyReasons',
        bereavement: 'bereavement',
        other_excused: 'otherExcused'
      }[d.attendanceClassification];
      if (key) {
        tally[key]++;
        tally.approvedExplanations++;
      }
    }
  }
  if (tally.total > 0) {
    const attended = tally.present + tally.late + tally.excused + tally.grantedLeave + tally.approvedAbsence;
    tally.rate = Math.round((attended / tally.total) * 100);
  }
  return tally;
}

// Standard competition ranking: equal scores share a rank, the next place skips.
function buildRanks(scored) {
  const sorted = scored.filter(x => x.score !== null).sort((a, b) => b.score - a.score);
  const ranks = new Map();
  for (let i = 0; i < sorted.length; i++) {
    const rank = 1 + sorted.slice(0, i).filter(x => x.score !== sorted[i].score).length;
    ranks.set(sorted[i].studentId, rank);
  }
  return ranks;
}

function snapshotFields({ student, subjects, marks, passMark, rank }) {
  const ev = evaluate(subjects, marks);
  const ea = evaluationAverage(student.grade, ev);
  return {
    subjects: ev.subjectRows.map(r => ({
      subjectId: r.subjectId,
      name: r.name,
      sem1: r.sem1,
      sem2: r.sem2,
      average: round2(r.average),
      passMark,
      passed: r.average === null ? null : r.average >= passMark,
      isEes: r.isEes
    })),
    overallAverage: round2(ev.overallAvg),
    eesAverage: round2(ev.eesAvg),
    evaluationAverage: round2(ea),
    rank: rank || null,
    result: ea === null ? 'N/A' : (ea >= passMark ? 'Passed' : 'Failed')
  };
}

// Whether a student's data is complete enough for an accurate card. Marks are
// what the card is about, so "no marks at all" is blocking; a partially marked
// subject list still produces an honest card but is flagged for review. Optional
// material (attendance, comments, rank) is never treated as blocking.
function validateStudent({ subjects, marks, attendance, rank }) {
  const blocking = [];
  const issues = [];

  if (!subjects.length) {
    blocking.push('No subjects are configured for this grade.');
  }
  // A student with no marks yet still gets an honest, explicitly incomplete
  // draft (that is the existing behaviour and lets the office generate early),
  // but it is flagged so nobody publishes an empty report unaware.
  if (subjects.length && !marks.length) {
    issues.push('No marks have been recorded yet.');
  }

  const bySubject = new Map();
  for (const m of marks) {
    const key = String(m.subjectId);
    if (!bySubject.has(key)) bySubject.set(key, []);
    bySubject.get(key).push(m);
  }
  const missing = subjects.filter(s => !(bySubject.get(String(s._id)) || []).some(m => m.score !== null && m.score !== undefined));
  if (missing.length && marks.length) {
    issues.push(`${missing.length} of ${subjects.length} subjects have no recorded mark.`);
  }
  const half = subjects.filter(s => {
    const rows = bySubject.get(String(s._id)) || [];
    return rows.length > 0 && rows.length < 2;
  });
  if (half.length && missing.length === 0) {
    issues.push(`${half.length} of ${subjects.length} subjects have only one semester recorded.`);
  }
  if (rank === null || rank === undefined) {
    issues.push('No class rank could be calculated from the recorded marks.');
  }
  if (!attendance || !attendance.total) {
    issues.push('No attendance has been recorded for this academic year.');
  }

  return {
    complete: blocking.length === 0,
    blocking,
    issues,
    ready: blocking.length === 0 && issues.length === 0
  };
}

// The academic part of a card. Used both as the write payload and as the value
// archived into `revisions`, so a historical revision is readable on its own.
function snapshotOf(card) {
  const plain = card.toObject ? card.toObject() : (card || {});
  return {
    subjects: (plain.subjects || []).map(s => ({
      subjectId: s.subjectId || null,
      name: s.name || '',
      sem1: s.sem1 ?? null,
      sem2: s.sem2 ?? null,
      average: s.average ?? null,
      passMark: s.passMark ?? null,
      passed: s.passed ?? null,
      isEes: !!s.isEes
    })),
    overallAverage: plain.overallAverage ?? null,
    eesAverage: plain.eesAverage ?? null,
    evaluationAverage: plain.evaluationAverage ?? null,
    rank: plain.rank ?? null,
    result: plain.result || '',
    attendance: plain.attendance ? { ...plain.attendance } : null,
    grade: plain.grade ?? null,
    section: plain.section || '',
    stream: plain.stream || '',
    academicYear: plain.academicYear || '',
    studentName: plain.studentName || '',
    // A copy of the narrative fields, so an archived revision can be read back
    // exactly as it stood. The live card's comments are never touched by a
    // regeneration, so this is history, not the source of truth.
    comments: {
      classTeacherComment: plain.classTeacherComment || '',
      principalComment: plain.principalComment || '',
      extracurricular: plain.extracurricular || '',
      awards: plain.awards || '',
      subjectTeacherComments: (plain.subjectTeacherComments || []).map(c => ({
        subjectId: c.subjectId || null,
        subjectName: c.subjectName || '',
        comment: c.comment || ''
      }))
    },
    generatedAt: plain.lastGeneratedAt || plain.updatedAt || plain.createdAt || null
  };
}

function subjectSignature(s) {
  return [
    s.sem1 ?? '-',
    s.sem2 ?? '-',
    s.average ?? '-',
    s.passed === null || s.passed === undefined ? '-' : (s.passed ? 'pass' : 'fail'),
    s.isEes ? 'ees' : 'non-ees'
  ].join('|');
}

function fmtNum(n) {
  return n === null || n === undefined ? '—' : String(round2(n));
}

// Human-readable list of what actually changed between two snapshots. Used to
// tell a reviewer what a regeneration moved before they accept it, and to label
// an archived revision.
function diffSnapshots(previous, next) {
  const changes = [];
  const prev = previous || {};
  const nxt = next || {};

  for (const key of ['overallAverage', 'eesAverage', 'evaluationAverage', 'rank']) {
    if ((prev[key] ?? null) !== (nxt[key] ?? null)) {
      changes.push(`${key}: ${fmtNum(prev[key])} → ${fmtNum(nxt[key])}`);
    }
  }
  if ((prev.result || '') !== (nxt.result || '')) {
    changes.push(`result: ${prev.result || '—'} → ${nxt.result || '—'}`);
  }

  const prevSubjects = new Map((prev.subjects || []).map(s => [s.name || String(s.subjectId), s]));
  const nextSubjects = new Map((nxt.subjects || []).map(s => [s.name || String(s.subjectId), s]));
  for (const [name, s] of nextSubjects) {
    const before = prevSubjects.get(name);
    if (!before) {
      changes.push(`${name}: added to the report`);
      continue;
    }
    if (subjectSignature(before) !== subjectSignature(s)) {
      changes.push(`${name}: sem1 ${fmtNum(before.sem1)}→${fmtNum(s.sem1)}, sem2 ${fmtNum(before.sem2)}→${fmtNum(s.sem2)}, average ${fmtNum(before.average)}→${fmtNum(s.average)}`);
    }
  }
  for (const [name] of prevSubjects) {
    if (!nextSubjects.has(name)) changes.push(`${name}: removed from the report`);
  }

  const pa = prev.attendance || {};
  const na = nxt.attendance || {};
  for (const key of ['present', 'absent', 'late', 'excused', 'total', 'rate']) {
    if ((pa[key] ?? 0) !== (na[key] ?? 0)) {
      changes.push(`attendance ${key}: ${pa[key] ?? 0} → ${na[key] ?? 0}`);
    }
  }

  return changes;
}

function countComments(card) {
  if (!card) return 0;
  let n = 0;
  for (const key of ['classTeacherComment', 'principalComment', 'extracurricular', 'awards']) {
    if (String(card[key] || '').trim()) n++;
  }
  for (const c of card.subjectTeacherComments || []) {
    if (String(c.comment || '').trim()) n++;
  }
  return n;
}

// Load everything a class needs for one academic year. Shared by the dry-run
// preview and the real generation so the two can never disagree.
async function loadClassContext({ schoolId, grade, section }) {
  const studentFilter = { schoolId, grade };
  if (section) studentFilter.section = section;
  const students = await Student.find(studentFilter).lean();
  if (!students.length) {
    return { students: [], subjects: [], marksByStudent: new Map(), passMarks: new Map(), rankByStudent: new Map() };
  }

  const passMarks = await passMarkMap(schoolId, students.map(s => s.grade));
  const allSubjects = await Subject.find({ schoolId, gradeLevel: grade }).lean();
  const marksByStudent = groupMarksByStudent(
    await Mark.find({ schoolId, studentId: { $in: students.map(s => s.studentId) } }).lean()
  );

  // Cohort rank across the grade, stream-filtered for senior grades, exactly as
  // the dashboard computes it. The roster and marks above are not year-filtered,
  // so the cohort must not be either: filtering by a blank academicYear emptied
  // the cohort and returned a null rank for every student.
  const representative = students[0] || {};
  const cohortFilter = { schoolId, grade };
  if (grade > 10 && representative.stream) cohortFilter.stream = representative.stream;
  const cohort = await Student.find(cohortFilter).lean();
  const cohortMarks = groupMarksByStudent(
    await Mark.find({ schoolId, studentId: { $in: cohort.map(s => s.studentId) } }).lean()
  );
  const ranked = cohort.map(s => ({
    studentId: s.studentId,
    score: evaluationAverage(s.grade, evaluate(subjectsFor(allSubjects, s), cohortMarks.get(s.studentId) || []))
  }));
  const rankByStudent = buildRanks(ranked);

  return { students, subjects: allSubjects, marksByStudent, passMarks, rankByStudent, cohort };
}

// Build (or refresh) draft snapshots for every student in a class, reporting
// exactly what happened per student. Comments already written are preserved: a
// rerun only moves the numbers. Rank is computed once across the grade cohort
// (matching the dashboard's rule) rather than per student.
//
// Options:
//   dryRun  - compute and report, write nothing (used by the generation wizard)
//   actor   - { id, name } recorded on the card
//   replace - reserved: allow a draft whose snapshot is unchanged to be stamped
async function generateForClass({ schoolId, grade, section, academicYear, actor, dryRun = false }) {
  const year = academicYear || '';
  const ctx = await loadClassContext({ schoolId, grade, section });
  const { students, subjects: allSubjects, marksByStudent, passMarks, rankByStudent } = ctx;

  const result = {
    students: students.length,
    generated: 0,
    created: 0,
    updated: 0,
    unchanged: 0,
    skipped: 0,
    publishedProtected: 0,
    pendingCorrections: 0,
    commentsPreserved: 0,
    needsReview: 0,
    ready: 0,
    dryRun: !!dryRun,
    academicYear: year,
    grade,
    section: section || '',
    failures: [],
    details: []
  };

  if (!students.length) return result;

  const actorName = actor && actor.name ? actor.name : '';
  const actorId = actor && actor.id ? String(actor.id) : '';
  const now = new Date();

  const attendanceTotals = new Set();
  {
    const attFilter = { schoolId, studentId: { $in: students.map(s => s.studentId) } };
    const match = String(year).match(/(\d{4})/);
    if (match) attFilter.date = { $regex: `^${match[1]}` };
    for (const id of await Attendance.distinct('studentId', attFilter)) attendanceTotals.add(id);
  }

  for (const s of students) {
    const label = [s.firstName, s.lastName].filter(Boolean).join(' ') || s.studentId;
    try {
      const passMark = passMarks.get(s.grade) ?? defaultPassMark(s.grade);
      const studentSubjects = subjectsFor(allSubjects, s);
      const studentMarks = marksByStudent.get(s.studentId) || [];
      const rank = rankByStudent.get(s.studentId) ?? null;
      const attendance = await attendanceFor(schoolId, s.studentId, year || s.academicYear);
      const validation = validateStudent({
        subjects: studentSubjects,
        marks: studentMarks,
        attendance,
        rank
      });

      const fields = snapshotFields({
        student: s,
        subjects: studentSubjects,
        marks: studentMarks,
        passMark,
        rank
      });
      // The comparison and the parked correction must see the whole snapshot,
      // attendance included. Comparing only `fields` made every rerun look like
      // attendance had fallen to zero.
      const nextSnapshot = { ...fields, attendance };
      const nextValidation = { ...validation, checkedAt: now };

      const entry = {
        studentId: s.studentId,
        studentName: label,
        grade: s.grade,
        section: s.section || '',
        ready: validation.ready,
        complete: validation.complete,
        issues: validation.issues,
        blocking: validation.blocking,
        average: fields.evaluationAverage,
        rank: fields.rank,
        result: fields.result,
        action: ''
      };

      if (validation.blocking.length) {
        result.skipped++;
        entry.action = 'skipped';
        result.details.push(entry);
        continue;
      }

      const existing = await ReportCard.findOne({ schoolId, studentId: s.studentId, academicYear: year });
      const commentsBefore = countComments(existing);

      const base = {
        schoolId,
        studentId: s.studentId,
        studentName: label,
        grade: s.grade,
        section: s.section || '',
        stream: s.stream || '',
        academicYear: year,
        ...fields,
        attendance,
        validation: nextValidation,
        generatedBy: actorId || (existing ? existing.generatedBy : ''),
        generatedByName: actorName || (existing ? existing.generatedByName : ''),
        lastGeneratedAt: now,
        updatedAt: now
      };

      if (!existing) {
        result.created++;
        result.generated++;
        entry.action = 'created';
        if (!validation.ready) result.needsReview++;
        else result.ready++;
        result.details.push(entry);
        if (!dryRun) await ReportCard.create({ ...base, revision: 1, status: 'draft' });
        continue;
      }

      // The stored snapshot is what families were shown. Never rewrite a
      // published card in place: park the new numbers as a proposed correction.
      const changes = diffSnapshots(snapshotOf(existing), nextSnapshot);

      if (existing.status === 'published') {
        if (!changes.length) {
          result.unchanged++;
          entry.action = 'unchanged';
          result.details.push(entry);
          // If a correction was parked earlier and the marks have since been
          // restored, the proposal no longer differs from what families see.
          // Clear it rather than leaving a stale "correction pending" badge.
          if (!dryRun && existing.pendingSnapshot) {
            await ReportCard.updateOne({ _id: existing._id }, {
              $set: {
                pendingSnapshot: null,
                pendingSummary: [],
                pendingSnapshotAt: null,
                pendingSnapshotBy: '',
                pendingSnapshotByName: ''
              }
            });
          }
          continue;
        }
        result.publishedProtected++;
        result.pendingCorrections++;
        entry.action = 'pending_correction';
        entry.changes = changes;
        result.details.push(entry);
        if (!dryRun) {
          await ReportCard.updateOne({ _id: existing._id }, {
            $set: {
              pendingSnapshot: { ...nextSnapshot, validation: nextValidation },
              pendingSummary: changes,
              pendingSnapshotAt: now,
              pendingSnapshotBy: actorId,
              pendingSnapshotByName: actorName
            }
          });
        }
        continue;
      }

      // Draft card.
      if (!changes.length) {
        result.unchanged++;
        entry.action = 'unchanged';
        result.details.push(entry);
        if (!dryRun) {
          // Refresh the validation stamp only: the academic snapshot is byte for
          // byte what it already was, so nothing historical is rewritten.
          await ReportCard.updateOne({ _id: existing._id }, {
            $set: {
              validation: nextValidation,
              lastGeneratedAt: now
            }
          });
        }
        continue;
      }

      result.updated++;
      result.generated++;
      entry.action = 'updated';
      entry.changes = changes;
      if (commentsBefore > 0) result.commentsPreserved++;
      if (!validation.ready) result.needsReview++;
      else result.ready++;
      result.details.push(entry);

      if (!dryRun) {
        const archive = {
          revision: existing.revision || 1,
          snapshot: snapshotOf(existing),
          changes,
          reason: 'Regenerated from current marks',
          byId: actorId,
          byName: actorName,
          createdAt: now
        };
        // Preserve every narrative field explicitly. A regeneration moves
        // numbers; it must never blank a comment someone wrote.
        const next = {
          ...base,
          revision: (existing.revision || 1) + 1,
          status: existing.status,
          publishedBy: existing.publishedBy,
          publishedByName: existing.publishedByName,
          publishedAt: existing.publishedAt,
          classTeacherComment: existing.classTeacherComment,
          principalComment: existing.principalComment,
          extracurricular: existing.extracurricular,
          awards: existing.awards,
          subjectTeacherComments: existing.subjectTeacherComments,
          revisions: [archive, ...(existing.revisions || [])].slice(0, MAX_REVISIONS)
        };
        await ReportCard.updateOne({ _id: existing._id }, { $set: next });
      }
    } catch (err) {
      result.failures.push({ studentId: s.studentId, studentName: label, error: err.message });
      result.details.push({
        studentId: s.studentId,
        studentName: label,
        grade: s.grade,
        section: s.section || '',
        action: 'failed',
        issues: [err.message],
        blocking: [err.message]
      });
    }
  }

  return result;
}

// Read-only counterpart of generateForClass: what would happen, and is the class
// data complete enough, without writing anything.
async function previewForClass({ schoolId, grade, section, academicYear }) {
  return generateForClass({ schoolId, grade, section, academicYear, dryRun: true, actor: null });
}

// Explicitly accept the parked correction on a published card. The current
// published snapshot is archived first, so the record families saw is never
// destroyed, then the new numbers are applied and the card stays published.
async function applyPendingCorrection({ schoolId, cardId, actor, reason = '' }) {
  const card = await ReportCard.findOne({ _id: cardId, schoolId });
  if (!card) return { ok: false, error: 'Not found', status: 404 };
  if (!card.pendingSnapshot) return { ok: false, error: 'This report card has no pending correction.', status: 409 };

  const now = new Date();
  const archived = snapshotOf(card);
  const changes = (card.pendingSummary && card.pendingSummary.length)
    ? card.pendingSummary
    : diffSnapshots(archived, card.pendingSnapshot || {});
  const pending = card.pendingSnapshot || {};
  const actorName = actor && actor.name ? actor.name : '';

  const next = {
    subjects: pending.subjects || card.subjects,
    overallAverage: pending.overallAverage ?? card.overallAverage,
    eesAverage: pending.eesAverage ?? card.eesAverage,
    evaluationAverage: pending.evaluationAverage ?? card.evaluationAverage,
    rank: pending.rank ?? card.rank,
    result: pending.result || card.result,
    attendance: pending.attendance || card.attendance,
    validation: pending.validation || card.validation,
    revision: (card.revision || 1) + 1,
    lastGeneratedAt: now,
    updatedAt: now,
    pendingSnapshot: null,
    pendingSummary: [],
    pendingSnapshotAt: null,
    pendingSnapshotBy: '',
    pendingSnapshotByName: '',
    revisions: [{
      revision: card.revision || 1,
      snapshot: archived,
      changes,
      reason: reason ? `Correction applied: ${reason}` : 'Correction applied',
      byId: actor && actor.id ? String(actor.id) : '',
      byName: actorName,
      createdAt: now
    }, ...(card.revisions || [])].slice(0, MAX_REVISIONS)
  };

  await ReportCard.updateOne({ _id: card._id }, { $set: next });
  const saved = await ReportCard.findById(card._id);
  return { ok: true, card: saved, changes };
}

// Throw the parked correction away without touching the published card.
async function discardPendingCorrection({ schoolId, cardId }) {
  const card = await ReportCard.findOne({ _id: cardId, schoolId });
  if (!card) return { ok: false, error: 'Not found', status: 404 };
  if (!card.pendingSnapshot) return { ok: false, error: 'This report card has no pending correction.', status: 409 };
  await ReportCard.updateOne({ _id: card._id }, {
    $set: {
      pendingSnapshot: null,
      pendingSummary: [],
      pendingSnapshotAt: null,
      pendingSnapshotBy: '',
      pendingSnapshotByName: ''
    }
  });
  return { ok: true };
}

// Every published report card for a student, oldest year first. Used by the
// student and parent transcript views.
async function transcriptFor(schoolId, studentId) {
  const cards = await ReportCard.find({ schoolId, studentId, status: 'published' })
    .sort({ academicYear: 1 })
    .lean();
  return cards;
}

module.exports = {
  defaultPassMark,
  passMarkMap,
  evaluate,
  evaluationAverage,
  subjectsFor,
  attendanceFor,
  generateForClass,
  previewForClass,
  applyPendingCorrection,
  discardPendingCorrection,
  transcriptFor,
  snapshotOf,
  diffSnapshots,
  validateStudent,
  MAX_REVISIONS
};
