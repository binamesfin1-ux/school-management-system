// Academic-year ending and automatic student progression.
//
// The rules live here, not in the wizard. The wizard only previews this service's
// plan and sends the stream selections; finalization recomputes the plan from the
// same marks, subjects and pass-mark service used everywhere else, revalidates all
// selections server-side, and refuses to write a partial promotion.

const crypto = require('crypto');
const mongoose = require('mongoose');
const {
  AcademicYear, Student, StudentEnrollment, Subject, Mark, PromotionBatch
} = require('../models');
const { evaluate, evaluationAverage, subjectsFor } = require('./reportCard');
const { passMarkMap } = require('./passMark');
const {
  highestConfiguredGrade, configuredGrades, availableStreams, resolveStreamChoice, isDuplicateKey
} = require('./academicYear');
const { logAudit } = require('./audit');

function yearNameOf(value) {
  return value && value.name ? String(value.name) : '';
}

function studentName(student) {
  return [student.firstName, student.lastName].filter(Boolean).join(' ').trim() || student.studentId;
}

function round2(value) {
  return value === null || value === undefined ? null : Math.round(value * 100) / 100;
}

// Grade 10 is the only transition where the school, not the student's past
// placement, decides a stream. Policy allows exactly these two destinations, so
// a configured class can supply the label but never introduce a third stream.
const GRADE_TEN_STREAMS = ['Natural Science', 'Social Science'];

function gradeTenStreams(configured) {
  return GRADE_TEN_STREAMS.map((canonical) => {
    const match = (configured || []).find((option) => String(option).toLowerCase() === canonical.toLowerCase());
    return match ? String(match) : canonical;
  });
}

function groupMarksByStudent(marks) {
  const map = new Map();
  for (const mark of marks) {
    if (!map.has(mark.studentId)) map.set(mark.studentId, []);
    map.get(mark.studentId).push(mark);
  }
  return map;
}

async function loadCohort(schoolId, year) {
  // While a year is current, every active student belongs to it. Legacy students
  // without a year string must not disappear from the review. For a historical
  // year, use the enrollment rows so a student promoted forward is not counted
  // again in the year they left.
  if (year.isCurrent || year.status === 'ending') {
    return Student.find({ schoolId, status: 'active' })
      .select('studentId firstName lastName grade section stream status academicYear currentEnrollmentId')
      .sort({ grade: 1, section: 1, studentId: 1 })
      .lean();
  }
  const enrollments = await StudentEnrollment.find({ schoolId, academicYearId: year._id })
    .select('studentObjectId')
    .lean();
  const ids = enrollments.map((row) => row.studentObjectId).filter(Boolean);
  if (!ids.length) {
    return Student.find({ schoolId, status: 'active', academicYear: year.name })
      .select('studentId firstName lastName grade section stream status academicYear currentEnrollmentId')
      .sort({ grade: 1, section: 1, studentId: 1 })
      .lean();
  }
  return Student.find({ schoolId, _id: { $in: ids } })
    .select('studentId firstName lastName grade section stream status academicYear currentEnrollmentId')
    .sort({ grade: 1, section: 1, studentId: 1 })
    .lean();
}

// Build a complete, honest promotion plan. `selections` is a map of
// { studentId: stream } supplied by the Grade-10 step. Missing or invalid
// selections become blocking issues; no stream is ever chosen automatically.
async function buildPromotionPreview({ schoolId, sourceYear, selections = {} }) {
  const students = await loadCohort(schoolId, sourceYear);
  const [highest, configured] = await Promise.all([
    highestConfiguredGrade(schoolId),
    configuredGrades(schoolId)
  ]);
  const configuredGradeSet = new Set(configured.map(Number));
  const grades = [...new Set(students.map((s) => Number(s.grade)))];
  const [subjects, marks, configuredStreams] = await Promise.all([
    Subject.find({ schoolId, gradeLevel: { $in: grades } }).lean(),
    Mark.find({
      schoolId,
      studentId: { $in: students.map((s) => s.studentId) },
      academicYear: sourceYear.name
    }).lean(),
    availableStreams(schoolId, 11)
  ]);
  const gradeElevenStreams = gradeTenStreams(configuredStreams);
  const marksByStudent = groupMarksByStudent(marks);
  const passMarks = await passMarkMap(schoolId, grades);

  const plan = [];
  for (const student of students) {
    const studentSubjects = subjectsFor(
      subjects.filter((subject) => Number(subject.gradeLevel) === Number(student.grade)),
      student
    );
    const studentMarks = marksByStudent.get(student.studentId) || [];
    const evaluation = evaluate(studentSubjects, studentMarks);
    const passMark = passMarks.get(Number(student.grade)) ?? null;
    const average = evaluationAverage(Number(student.grade), evaluation);
    const issues = [];
    const warnings = [];

    if (!studentSubjects.length) issues.push('No subjects are configured for this grade.');
    if (!studentMarks.length) issues.push('No marks have been recorded for this student.');
    if (passMark === null) issues.push('No pass mark is configured for this grade.');
    if (average === null) issues.push('The final academic outcome cannot be calculated from the recorded marks.');
    if (Number(student.grade) > 10 && !student.stream) {
      issues.push('The student has no stream for a senior grade.');
    }

    // A missing pass mark is never treated as zero (which would silently pass
    // the student). It stays unresolved until the Academics team configures it.
    const outcome = average === null || passMark === null
      ? 'pending'
      : (average >= passMark ? 'passed' : 'failed');
    const requiresStream = outcome === 'passed' && Number(student.grade) === 10 && Number(student.grade) < highest;
    let proposedGrade = null;
    let proposedStream = null;
    let proposedSection = student.section || '';
    let action = 'review';

    if (outcome === 'passed') {
      if (Number(student.grade) >= highest) {
        action = 'graduate';
      } else {
        action = 'promote';
        proposedGrade = Number(student.grade) + 1;
        proposedStream = Number(student.grade) >= 11 ? (student.stream || null) : null;
        if (requiresStream) {
          const chosen = resolveStreamChoice(selections[student.studentId], gradeElevenStreams);
          if (!chosen) {
            issues.push('Choose a Grade 11 stream: Natural Science or Social Science.');
            proposedStream = null;
          } else {
            proposedStream = chosen;
          }
        }
        if (configuredGradeSet.size && !configuredGradeSet.has(Number(proposedGrade))) {
          issues.push(`Grade ${proposedGrade} is not configured in the academic structure.`);
        }
      }
    } else if (outcome === 'failed') {
      action = 'retain';
      proposedGrade = Number(student.grade);
      proposedStream = Number(student.grade) > 10 ? (student.stream || null) : null;
    }

    if (outcome === 'pending') {
      warnings.push('Outcome unresolved: do not promote or retain this student yet.');
    }
    if (Number(student.grade) >= highest && outcome === 'passed') {
      warnings.push('The student is in the highest configured grade and follows the graduation policy.');
    }

    const ready = issues.length === 0 && action !== 'review';
    plan.push({
      studentObjectId: String(student._id),
      studentId: student.studentId,
      studentName: studentName(student),
      previousAcademicYear: yearNameOf(sourceYear),
      previousGrade: Number(student.grade),
      previousSection: student.section || '',
      previousStream: student.stream || '',
      outcome,
      result: outcome === 'passed' ? 'Passed' : outcome === 'failed' ? 'Failed' : 'Pending review',
      average: round2(average),
      passMark,
      recordedSubjects: evaluation.subjectRows.filter((row) => row.average !== null).length,
      subjectCount: evaluation.subjectRows.length,
      action,
      requiresStream,
      selectedStream: requiresStream ? proposedStream : '',
      proposedGrade,
      proposedSection,
      proposedStream,
      graduation: action === 'graduate',
      ready,
      issues,
      warnings
    });
  }

  const counts = {
    total: plan.length,
    passed: plan.filter((row) => row.outcome === 'passed').length,
    failed: plan.filter((row) => row.outcome === 'failed').length,
    pending: plan.filter((row) => row.outcome === 'pending').length,
    promoted: plan.filter((row) => row.action === 'promote').length,
    retained: plan.filter((row) => row.action === 'retain').length,
    graduated: plan.filter((row) => row.action === 'graduate').length,
    requiringReview: plan.filter((row) => !row.ready).length,
    grade10StreamSelections: plan.filter((row) => row.requiresStream).length,
    grade10MissingStream: plan.filter((row) => row.requiresStream && !row.selectedStream).length
  };

  return {
    sourceYear: {
      _id: String(sourceYear._id),
      name: sourceYear.name,
      startDate: sourceYear.startDate,
      endDate: sourceYear.endDate,
      status: sourceYear.status,
      isCurrent: !!sourceYear.isCurrent
    },
    highestConfiguredGrade: highest,
    availableStreams: gradeElevenStreams,
    plan,
    counts,
    ready: counts.requiringReview === 0,
    blocking: plan.filter((row) => !row.ready).map((row) => ({
      studentId: row.studentId,
      studentName: row.studentName,
      issues: row.issues
    }))
  };
}

async function readinessFor({ schoolId, sourceYear }) {
  const preview = await buildPromotionPreview({ schoolId, sourceYear });
  return preview;
}

function transactionsUnsupported(err) {
  const text = String(err && err.message || '');
  return /transaction numbers are only allowed|Transaction supports sessions|replica set|mongos|not supported in transactions|retryable writes/i.test(text);
}

async function runTransaction(work) {
  if (!mongoose.connection || !mongoose.connection.client) return { supported: false };
  const session = await mongoose.startSession();
  try {
    let value;
    await session.withTransaction(async () => { value = await work(session); });
    return { supported: true, value };
  } catch (err) {
    if (transactionsUnsupported(err)) return { supported: false, error: err };
    throw err;
  } finally {
    await session.endSession();
  }
}

async function snapshotForRollback({ schoolId, sourceYear, targetYear, students, batchId }) {
  const objectIds = students.map((s) => s._id);
  const [sourceEnrollments, targetEnrollments] = await Promise.all([
    StudentEnrollment.find({
      schoolId,
      studentObjectId: { $in: objectIds },
      academicYearId: sourceYear._id
    }).lean(),
    StudentEnrollment.find({
      schoolId,
      academicYearId: targetYear._id
    }).lean()
  ]);
  return {
    sourceYear: {
      status: sourceYear.status,
      isCurrent: sourceYear.isCurrent,
      endedAt: sourceYear.endedAt || null,
      finalizedAt: sourceYear.finalizedAt || null,
      nextAcademicYearId: sourceYear.nextAcademicYearId || null,
      promotionSummary: sourceYear.promotionSummary || null
    },
    targetYear: {
      status: targetYear.status,
      isCurrent: targetYear.isCurrent,
      endedAt: targetYear.endedAt || null,
      finalizedAt: targetYear.finalizedAt || null
    },
    sourceEnrollments: sourceEnrollments.map((row) => ({
      _id: String(row._id),
      studentObjectId: row.studentObjectId ? String(row.studentObjectId) : null,
      studentId: row.studentId,
      academicYearId: row.academicYearId ? String(row.academicYearId) : null,
      academicYear: row.academicYear,
      grade: row.grade,
      section: row.section || '',
      stream: row.stream || null,
      status: row.status,
      outcome: row.outcome,
      source: row.source,
      promotionBatchId: row.promotionBatchId ? String(row.promotionBatchId) : null,
      notes: row.notes || '',
      updatedAt: row.updatedAt || null
    })),
    targetEnrollments: targetEnrollments.map((row) => ({
      _id: String(row._id),
      studentObjectId: row.studentObjectId ? String(row.studentObjectId) : null,
      studentId: row.studentId,
      academicYearId: row.academicYearId ? String(row.academicYearId) : null,
      academicYear: row.academicYear,
      grade: row.grade,
      section: row.section || '',
      stream: row.stream || null,
      status: row.status,
      outcome: row.outcome,
      source: row.source,
      promotionBatchId: row.promotionBatchId ? String(row.promotionBatchId) : null,
      notes: row.notes || '',
      updatedAt: row.updatedAt || null
    })),
    students: students.map((s) => ({
      _id: String(s._id),
      grade: s.grade,
      section: s.section || '',
      stream: s.stream || null,
      academicYear: s.academicYear || '',
      status: s.status,
      graduatedDate: s.graduatedDate || null,
      currentEnrollmentId: s.currentEnrollmentId ? String(s.currentEnrollmentId) : null,
      academicHistory: s.academicHistory || [],
      statusHistory: s.statusHistory || []
    })),
    targetEnrollmentBatchId: String(batchId)
  };
}

async function writePromotion({
  schoolId, sourceYear, targetYear, preview, batch, actorId, actorName, session
}) {
  const opts = session ? { session } : {};
  const now = new Date();
  let promoted = 0;
  let retained = 0;
  let graduated = 0;
  let skipped = 0;

  for (const row of preview.plan) {
    if (!row.ready) {
      skipped += 1;
      continue;
    }
    const student = await Student.findOne({ _id: row.studentObjectId, schoolId }).select(
      'studentId firstName lastName grade section stream status academicYear currentEnrollmentId'
    ).lean();
    if (!student) continue;

    const sourceStatus = row.action === 'graduate' ? 'graduated'
      : row.action === 'promote' ? 'promoted'
        : row.action === 'retain' ? 'retained' : 'completed';
    const outcome = row.outcome === 'passed' ? 'passed' : 'failed';

    await StudentEnrollment.findOneAndUpdate(
      { schoolId, studentId: student.studentId, academicYearId: sourceYear._id },
      {
        $set: {
          studentObjectId: student._id,
          grade: row.previousGrade,
          section: row.previousSection,
          stream: row.previousStream || null,
          academicYear: sourceYear.name,
          status: sourceStatus,
          outcome,
          promotionBatchId: batch._id,
          notes: `Year-end ${row.action} for ${yearNameOf(targetYear)}`,
          updatedAt: now
        },
        $setOnInsert: {
          schoolId,
          studentId: student.studentId,
          academicYearId: sourceYear._id,
          source: 'promotion',
          createdAt: now
        }
      },
      { upsert: true, ...opts }
    );

    let currentEnrollmentId = null;
    if (row.action === 'promote' || row.action === 'retain') {
      const next = await StudentEnrollment.findOneAndUpdate(
        { schoolId, studentId: student.studentId, academicYearId: targetYear._id },
        {
          $set: {
            studentObjectId: student._id,
            grade: row.proposedGrade,
            section: row.proposedSection,
            stream: row.proposedStream || null,
            academicYear: targetYear.name,
            status: 'active',
            outcome: 'pending',
            source: 'promotion',
            promotionBatchId: batch._id,
            notes: row.action === 'retain' ? 'Retained at the same grade' : 'Promoted from the previous year',
            updatedAt: now
          },
          $setOnInsert: {
            schoolId,
            studentId: student.studentId,
            academicYearId: targetYear._id,
            createdAt: now
          }
        },
        { upsert: true, returnDocument: 'after', ...opts }
      );
      currentEnrollmentId = next._id;
    }

    const set = {
      grade: row.action === 'graduate' ? student.grade : row.proposedGrade,
      section: row.proposedSection || student.section || '',
      stream: row.action === 'graduate' ? (student.stream || null) : (row.proposedStream || null),
      academicYear: row.action === 'graduate' ? student.academicYear : targetYear.name,
      currentEnrollmentId,
      lastUpdated: now
    };
    if (row.action === 'graduate') {
      set.status = 'graduated';
      set.graduatedDate = now;
    } else {
      set.status = 'active';
    }

    const entry = {
      type: 'promotion',
      fromGrade: row.previousGrade,
      toGrade: row.action === 'graduate' ? row.previousGrade : row.proposedGrade,
      fromSection: row.previousSection,
      fromAcademicYear: sourceYear.name,
      toAcademicYear: row.action === 'graduate' ? sourceYear.name : targetYear.name,
      fromStream: row.previousStream,
      toStream: row.proposedStream,
      academicYearId: targetYear._id,
      promotionBatchId: batch._id,
      reason: row.action === 'graduate' ? 'Completed highest configured grade' : 'Year-end promotion',
      notes: row.action === 'retain' ? 'Retained at the same grade after the year-end review' : '',
      date: now
    };
    const update = {
      $set: set,
      $push: { academicHistory: entry }
    };
    if (row.action === 'graduate') {
      update.$push.statusHistory = {
        status: 'graduated',
        reason: 'Completed the highest configured grade',
        changedBy: actorName || actorId || '',
        date: now
      };
    }
    await Student.updateOne({ _id: student._id, schoolId }, update, opts);

    if (row.action === 'graduate') graduated += 1;
    else if (row.action === 'retain') retained += 1;
    else promoted += 1;
  }

  const summary = {
    total: preview.counts.total,
    promoted,
    retained,
    graduated,
    skipped,
    pending: preview.counts.pending,
    completedAt: now,
    sourceYear: sourceYear.name,
    targetYear: targetYear.name
  };

  // Order matters: release the current flag before claiming it for the next year,
  // so the partial unique index never sees two current years.
  await AcademicYear.updateOne(
    { _id: sourceYear._id, schoolId },
    {
      $set: {
        status: 'ended',
        isCurrent: false,
        endedAt: now,
        finalizedAt: now,
        nextAcademicYearId: targetYear._id,
        promotionSummary: summary,
        updatedAt: now
      }
    },
    opts
  );
  await AcademicYear.updateOne(
    { _id: targetYear._id, schoolId },
    { $set: { status: 'current', isCurrent: true, updatedAt: now } },
    opts
  );
  await PromotionBatch.updateOne(
    { _id: batch._id, schoolId },
    {
      $set: {
        status: 'completed',
        completedAt: now,
        summary,
        plan: preview.plan,
        failureReason: '',
        rollback: null,
        updatedAt: now
      }
    },
    opts
  );

  return summary;
}

async function restoreFromSnapshot({ schoolId, batch, reason = '' }) {
  const snapshot = batch.rollback;
  if (!snapshot) return;
  const now = new Date();

  // Remove only the target-year rows this batch created. Pre-existing target
  // placements are restored below instead of being deleted, so a failed retry
  // cannot erase an enrollment that predated the year-end operation.
  if (batch.targetAcademicYearId) {
    const knownTargetIds = (snapshot.targetEnrollments || []).map((row) => row._id);
    await StudentEnrollment.deleteMany({
      schoolId,
      academicYearId: batch.targetAcademicYearId,
      promotionBatchId: batch._id,
      _id: { $nin: knownTargetIds }
    });
  }
  const sourceUpdate = (row) => ({
    $set: {
      studentObjectId: row.studentObjectId || null,
      studentId: row.studentId,
      academicYearId: row.academicYearId || null,
      academicYear: row.academicYear,
      grade: row.grade,
      section: row.section,
      stream: row.stream,
      status: row.status,
      outcome: row.outcome,
      source: row.source,
      promotionBatchId: row.promotionBatchId && mongoose.isValidObjectId(row.promotionBatchId)
        ? row.promotionBatchId : null,
      notes: row.notes || '',
      updatedAt: row.updatedAt || now
    }
  });
  const knownSourceIds = new Set((snapshot.sourceEnrollments || []).map((row) => String(row._id)));
  await StudentEnrollment.deleteMany({
    schoolId,
    academicYearId: batch.sourceAcademicYearId,
    promotionBatchId: batch._id,
    _id: { $nin: [...knownSourceIds] }
  });
  for (const row of snapshot.sourceEnrollments || []) {
    await StudentEnrollment.updateOne({ _id: row._id, schoolId }, sourceUpdate(row));
  }
  for (const row of snapshot.targetEnrollments || []) {
    await StudentEnrollment.updateOne({ _id: row._id, schoolId }, sourceUpdate(row));
  }
  for (const row of snapshot.students || []) {
    await Student.updateOne(
      { _id: row._id, schoolId },
      {
        $set: {
          grade: row.grade,
          section: row.section,
          stream: row.stream,
          academicYear: row.academicYear,
          status: row.status,
          graduatedDate: row.graduatedDate,
          currentEnrollmentId: row.currentEnrollmentId && mongoose.isValidObjectId(row.currentEnrollmentId)
            ? row.currentEnrollmentId : null,
          academicHistory: row.academicHistory || [],
          statusHistory: row.statusHistory || [],
          lastUpdated: now
        }
      }
    );
  }
  await AcademicYear.updateOne(
    { _id: batch.sourceAcademicYearId, schoolId },
    {
      $set: {
        status: snapshot.sourceYear.status,
        isCurrent: snapshot.sourceYear.isCurrent,
        endedAt: snapshot.sourceYear.endedAt,
        finalizedAt: snapshot.sourceYear.finalizedAt,
        nextAcademicYearId: snapshot.sourceYear.nextAcademicYearId,
        promotionSummary: snapshot.sourceYear.promotionSummary,
        updatedAt: now
      }
    }
  );
  if (batch.targetAcademicYearId) {
    await AcademicYear.updateOne(
      { _id: batch.targetAcademicYearId, schoolId },
      {
        $set: {
          status: snapshot.targetYear.status,
          isCurrent: snapshot.targetYear.isCurrent,
          endedAt: snapshot.targetYear.endedAt,
          finalizedAt: snapshot.targetYear.finalizedAt,
          updatedAt: now
        }
      }
    );
  }
  await PromotionBatch.updateOne(
    { _id: batch._id, schoolId },
    {
      $set: {
        status: 'failed',
        failureReason: reason || 'Finalization was rolled back.',
        updatedAt: now
      }
    }
  );
}

// Finalize a year. This is the only function that moves students forward.
async function finalizeAcademicYear({
  schoolId, sourceYearId, targetYearId, selections = {}, actorId, actorName, notes = ''
}) {
  const sourceYear = await AcademicYear.findOne({ _id: sourceYearId, schoolId });
  const targetYear = await AcademicYear.findOne({ _id: targetYearId, schoolId });
  if (!sourceYear) return { error: 'Academic year not found.', status: 404 };
  if (!targetYear) return { error: 'Choose the next academic year before finalizing.', status: 400 };
  if (String(sourceYear._id) === String(targetYear._id)) {
    return { error: 'The next academic year must be different from the year being ended.', status: 400 };
  }
  if (sourceYear.status === 'ended') {
    const existing = await PromotionBatch.findOne({
      schoolId, sourceAcademicYearId: sourceYear._id, status: 'completed'
    }).lean();
    if (existing) return { batch: existing, idempotent: true, summary: existing.summary };
    return { error: 'This academic year has already ended.', status: 409 };
  }
  if (sourceYear.status !== 'current' && sourceYear.status !== 'ending') {
    return { error: 'Only the current academic year can be ended.', status: 409 };
  }
  if (!sourceYear.isCurrent) return { error: 'This academic year is not current.', status: 409 };
  if (targetYear.status === 'ended') return { error: 'The next academic year has already ended.', status: 409 };
  if (targetYear.status === 'ending') return { error: 'The next academic year is already in its year-end process.', status: 409 };
  if (targetYear.isCurrent) return { error: 'The next academic year is already current.', status: 409 };
  if (targetYear.status !== 'draft') {
    return { error: 'The next academic year must be a draft before it can be activated.', status: 409 };
  }
  if (new Date(targetYear.startDate) < new Date(sourceYear.endDate)) {
    return {
      error: 'The next academic year must start on or after the year being ended ends.',
      status: 400
    };
  }

  const existing = await PromotionBatch.findOne({ schoolId, sourceAcademicYearId: sourceYear._id });
  if (existing && existing.status === 'completed') {
    return { batch: existing, idempotent: true, summary: existing.summary };
  }
  if (existing && existing.status === 'in_progress') {
    const age = Date.now() - new Date(existing.updatedAt || existing.initiatedAt || 0).getTime();
    if (age < 15 * 60 * 1000) {
      return {
        error: 'Year-end finalization is already running for this academic year. Wait for it to finish before trying again.',
        status: 409,
        batchId: String(existing._id)
      };
    }
    await restoreFromSnapshot({ schoolId, batch: existing, reason: 'Recovered an interrupted finalization before retrying.' });
    existing.status = 'failed';
    existing.failureReason = 'Recovered an interrupted finalization.';
    await existing.save();
  }

  const preview = await buildPromotionPreview({ schoolId, sourceYear, selections });
  if (!preview.ready) {
    return {
      error: 'The year-end review still has students with unresolved outcomes or missing Grade 11 stream selections.',
      status: 409,
      blocking: preview.blocking,
      counts: preview.counts
    };
  }

  const batch = existing || new PromotionBatch({
    schoolId,
    sourceAcademicYearId: sourceYear._id,
    operationId: crypto.randomUUID(),
    initiatedBy: String(actorId || ''),
    initiatedAt: new Date()
  });
  batch.targetAcademicYearId = targetYear._id;
  batch.status = 'in_progress';
  batch.selections = selections;
  batch.plan = preview.plan;
  batch.summary = preview.counts;
  batch.failureReason = '';
  batch.updatedAt = new Date();
  if (!batch.operationId) batch.operationId = crypto.randomUUID();

  const students = await Student.find({ schoolId, status: 'active' })
    .select('studentId grade section stream status academicYear currentEnrollmentId academicHistory statusHistory graduatedDate')
    .lean();
  batch.rollback = await snapshotForRollback({
    schoolId, sourceYear, targetYear, students, batchId: batch._id
  });
  try {
    await batch.save();
  } catch (err) {
    if (isDuplicateKey(err)) {
      return {
        error: 'Year-end finalization is already running for this academic year. Wait for it to finish before trying again.',
        status: 409
      };
    }
    throw err;
  }

  try {
    const tx = await runTransaction((session) => writePromotion({
      schoolId, sourceYear, targetYear, preview, batch, actorId, actorName, session
    }));
    let summary;
    if (tx.supported && tx.value) {
      summary = tx.value;
    } else {
      // Standalone MongoDB (the common local/test setup) cannot open a
      // transaction. The batch's rollback snapshot makes the equivalent
      // sequential write recoverable instead of silently partial.
      try {
        summary = await writePromotion({
          schoolId, sourceYear, targetYear, preview, batch, actorId, actorName, session: null
        });
      } catch (err) {
        await restoreFromSnapshot({ schoolId, batch, reason: err.message });
        throw err;
      }
    }

    await logAudit({
      schoolId,
      actorType: 'admin',
      actorId: actorId || '',
      action: 'academic_year_finalize',
      targetType: 'academicYear',
      targetId: String(sourceYear._id),
      details: {
        operationId: batch.operationId,
        targetAcademicYearId: String(targetYear._id),
        summary,
        notes: notes ? String(notes).slice(0, 500) : ''
      }
    });
    return { batch: await PromotionBatch.findById(batch._id).lean(), summary };
  } catch (err) {
    await logAudit({
      schoolId,
      actorType: 'admin',
      actorId: actorId || '',
      action: 'academic_year_finalize_failed',
      targetType: 'academicYear',
      targetId: String(sourceYear._id),
      details: { operationId: batch.operationId, error: err.message }
    });
    return { error: 'The academic year could not be finalized. No partial promotion was kept.', status: 500, detail: err.message };
  }
}

module.exports = {
  buildPromotionPreview,
  readinessFor,
  finalizeAcademicYear,
  restoreFromSnapshot
};
