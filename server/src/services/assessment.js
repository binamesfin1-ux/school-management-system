// Assessment engine: turns raw exam marks into the numbers a student (and their
// teacher) actually reason about, and keeps the seven different measurements
// apart on purpose. Confusing any two of these is the bug this service exists to
// prevent:
//
//   1. raw exam mark            e.g. 8 out of a 10-mark paper
//   2. weighted contribution    (raw / maxMarks) * weight   e.g. 8 weighted marks
//   3. completed weight         the weight of assessments that have a result
//   4. current performance      weighted earned / completed weight, as a percent
//   5. earned final-grade marks the weighted marks banked toward the subject, /100
//   6. remaining weight         the weight of assessments still to come
//   7. predicted final mark     a cautious projection, never an official result
//
// This is deliberately separate from Mark.score. Mark.score is the official,
// report-card grade derived by services/markScore.js; nothing here writes it.
// This engine reads Exam (maxMarks + weight) and ExamSession results and reports
// a preliminary, explainable view. Missing results are never read as zero, and a
// result is only counted once it has been released under the school's workflow.

const { Exam, ExamSession, Student, Subject } = require('../models');
const { getPassMark } = require('./recommendations');

const EPS = 0.01;
// Below this share of the total weight, a prediction rests on too little to be
// more than a first look at the evidence.
const PRELIMINARY_WEIGHT_SHARE = 30;
const METHOD = 'weighted-assessment-v1';

function round2(n) {
  if (n === null || n === undefined) return n;
  const x = Number(n);
  return Number.isFinite(x) ? Math.round(x * 100) / 100 : null;
}

// The weight an exam contributes to the final subject mark. A configured weight
// always wins; legacy exams without one fall back to maxMarks, which is how the
// system behaved before weights were stored explicitly.
function resolveWeight(exam) {
  if (!exam) return 0;
  const w = exam.weight;
  if (w !== null && w !== undefined && Number.isFinite(Number(w))) return Number(w);
  return exam.maxMarks > 0 ? Number(exam.maxMarks) : 0;
}

// The shape of a subject's assessment plan: every contributing exam, its raw
// maximum and its weight, the total allocated so far, and whether that total is
// a complete, valid scheme.
function assessmentStructure(exams) {
  const items = (exams || [])
    .filter(e => e.includeInFinalMark !== false)
    .map(e => ({
      examId: String(e._id),
      title: e.title || 'Exam',
      maxMarks: Number(e.maxMarks) || 0,
      weight: round2(resolveWeight(e))
    }));
  const totalWeight = round2(items.reduce((a, i) => a + i.weight, 0));
  const overAllocated = totalWeight > 100 + EPS;
  const complete = Math.abs(totalWeight - 100) <= EPS;
  return {
    items,
    totalWeight,
    complete,
    overAllocated,
    valid: totalWeight > 0 && !overAllocated,
    remainingUnallocated: round2(Math.max(0, 100 - totalWeight)),
    configurationIssue: overAllocated ? 'overallocated' : (complete ? null : 'incomplete')
  };
}

// One assessment's weighted contribution: (raw / maxMarks) * weight. A missing
// mark returns null, which callers must treat as "no evidence", never as zero.
function weightedContribution(score, maxMarks, weight) {
  if (score === null || score === undefined) return null;
  if (!(maxMarks > 0)) return null;
  return (Number(score) / Number(maxMarks)) * Number(weight);
}

const STATUS_META = {
  on_track: { label: 'On Track to Pass', tone: 'green' },
  at_risk: { label: 'At Risk of Failing', tone: 'red' },
  borderline: { label: 'Borderline', tone: 'amber' },
  insufficient_evidence: { label: 'Insufficient Evidence', tone: 'muted' },
  officially_passed: { label: 'Officially Passed', tone: 'green' },
  officially_failed: { label: 'Officially Failed', tone: 'red' }
};

// The heart of the engine. Pure: given the exams, an examId -> result map and
// the pass mark it always returns the same evaluation, so it is easy to test.
// `results[examId]` = { submitted, invalidated, score, released }.
function evaluateAssessments({ exams, results = {}, passMark = 0, includeProvisional = false }) {
  const structure = assessmentStructure(exams);

  const items = structure.items.map((i) => {
    const r = results[i.examId] || {};
    let status = 'not_taken';
    if (!r.invalidated && r.submitted && r.score !== null && r.score !== undefined) {
      status = r.released ? 'published' : 'awaiting_release';
    }
    const counted = status === 'published' || (includeProvisional && status === 'awaiting_release');
    const score = counted ? Number(r.score) : null;
    const weighted = counted ? round2(weightedContribution(score, i.maxMarks, i.weight)) : null;
    const performance = counted && i.maxMarks > 0 ? round2((score / i.maxMarks) * 100) : null;
    return { ...i, score, status, counted, performance, weighted };
  });

  const countedItems = items.filter(i => i.counted);
  const earnedWeighted = round2(countedItems.reduce((a, i) => a + (i.weighted || 0), 0));
  const completedWeight = round2(countedItems.reduce((a, i) => a + i.weight, 0));
  const currentPerformance = completedWeight > 0 ? round2((earnedWeighted / completedWeight) * 100) : null;
  const remainingWeight = round2(Math.max(0, structure.totalWeight - completedWeight));
  const requiredRemainingMarks = round2(Math.max(0, passMark - earnedWeighted));
  const requiredRemainingPerformance = remainingWeight > 0
    ? round2(requiredRemainingMarks / remainingWeight * 100)
    : null;
  const maxPossible = round2(earnedWeighted + remainingWeight);
  const passingImpossible = structure.complete && maxPossible < passMark - EPS;

  // "Final" means the whole scheme is complete and every weighing assessment has
  // a released result. Only then does a pass/fail become official here.
  const finalReached = structure.valid && structure.complete
    && structure.items.length > 0 && remainingWeight <= EPS;

  let status;
  if (!structure.valid) status = 'insufficient_evidence';
  else if (finalReached) status = earnedWeighted >= passMark - EPS ? 'officially_passed' : 'officially_failed';
  else if (countedItems.length === 0) status = 'insufficient_evidence';
  else if (passingImpossible) status = 'at_risk';
  else if (earnedWeighted >= passMark - EPS) status = 'on_track';
  else if (currentPerformance !== null && requiredRemainingPerformance !== null) {
    const diff = currentPerformance - requiredRemainingPerformance;
    if (diff >= 10) status = 'on_track';
    else if (diff <= -10) status = 'at_risk';
    else status = 'borderline';
  } else {
    status = 'insufficient_evidence';
  }

  const preliminary = !finalReached && (countedItems.length <= 1 || completedWeight < PRELIMINARY_WEIGHT_SHARE);

  const out = {
    method: METHOD,
    generatedAt: new Date().toISOString(),
    passMark: round2(passMark),
    status,
    statusLabel: STATUS_META[status].label,
    statusTone: STATUS_META[status].tone,
    preliminary,
    structure,
    items,
    completedCount: countedItems.length,
    assessmentCount: items.length,
    // 2. weighted marks banked toward the subject (/100 when the scheme is whole)
    earnedWeighted,
    // 3. weight of assessments that have a released result
    completedWeight,
    // 4. performance across the counted assessments
    currentPerformance,
    // 5. same as earnedWeighted, named for the final-grade contribution
    earnedFinalMark: earnedWeighted,
    // 6. weight still to be assessed
    remainingWeight,
    requiredRemainingMarks,
    requiredRemainingPerformance,
    maxPossible,
    passingImpossible,
    pendingCount: items.filter(i => i.status === 'awaiting_release').length,
    inputs: {
      totalWeight: structure.totalWeight,
      completedWeight,
      remainingWeight,
      earnedWeighted,
      passMark: round2(passMark)
    }
  };
  out.statusExplanation = explain(out);
  return out;
}

// Plain-language reading of the numbers. Arithmetic only -- never a claim that
// the student will hit the required average.
function explain(e) {
  if (e.structure.configurationIssue === 'overallocated') {
    return `The assessments for this subject add up to ${e.structure.totalWeight} marks, but only 100 can count. `
      + 'Fix the assessment structure before this figure is relied on.';
  }
  if (e.structure.configurationIssue === 'incomplete') {
    return `This subject's assessments currently account for ${e.structure.totalWeight} of the 100 marks, so `
      + `${e.structure.remainingUnallocated} marks are still unallocated. Until the structure is complete this is not a final grading scheme.`;
  }
  if (e.status === 'officially_passed' || e.status === 'officially_failed') {
    return `Every assessment has a published result. The final weighted mark is ${e.earnedFinalMark} out of 100 against a pass mark of ${e.passMark}. `
      + 'Check the official report card for the result of record.';
  }
  if (e.completedCount === 0) {
    return 'No published results yet, so there is nothing to compare against the pass mark.';
  }
  const base = `You have earned ${e.earnedFinalMark} of the ${e.structure.totalWeight} marks available so far, `
    + `across ${e.completedCount} of ${e.assessmentCount} assessments (current performance ${e.currentPerformance}%).`;
  if (e.earnedWeighted >= e.passMark - EPS) {
    return `${base} You are already at or above the pass mark of ${e.passMark}, so ${e.remainingWeight} marks of assessments cannot now take you below it.`;
  }
  if (e.passingImpossible) {
    return `${base} With only ${e.remainingWeight} marks still available, the highest mark now reachable is `
      + `${e.maxPossible}, below the pass mark of ${e.passMark}. Review the assessment structure and results before treating this as final.`;
  }
  const req = `To reach the pass mark of ${e.passMark} you need another ${e.requiredRemainingMarks} weighted marks `
    + `from the ${e.remainingWeight} still available, an average of about ${e.requiredRemainingPerformance}% across them.`;
  if (e.status === 'on_track') return `${base} ${req}`;
  if (e.status === 'at_risk') return `${base} ${req} Your performance so far is below the pace needed.`;
  return `${base} ${req}`;
}

// Build the examId -> result map for one student, mirroring markScore's rule
// that a later submitted attempt supersedes an earlier one.
function resultsFromSessions(sessions, exams, now) {
  const releasedAt = {};
  for (const e of exams) {
    releasedAt[String(e._id)] = e.resultsReleasedAt ? new Date(e.resultsReleasedAt).getTime() : null;
  }
  const results = {};
  for (const s of sessions) {
    const key = String(s.examId);
    if (releasedAt[key] === undefined) continue;
    const at = new Date(s.endTime || s.createdAt || 0).getTime() || 0;
    const prev = results[key];
    if (prev && prev.at > at) continue;
    const rel = releasedAt[key];
    results[key] = {
      submitted: s.status === 'submitted' && s.score !== null && s.score !== undefined,
      invalidated: s.status === 'invalidated',
      score: s.score,
      released: rel !== null && rel <= now.getTime(),
      at
    };
  }
  return results;
}

// One subject's assessment performance for one student.
async function performanceForSubject({
  schoolId, studentId, subject, academicYear, passMark, includeProvisional = false, now = new Date()
}) {
  const subjectId = subject && subject._id ? subject._id : subject;
  const query = { schoolId, subjectId, includeInFinalMark: true };
  if (academicYear !== undefined && academicYear !== null && academicYear !== '') query.academicYear = academicYear;
  const exams = await Exam.find(query).lean();
  const sessions = exams.length
    ? await ExamSession.find({ examId: { $in: exams.map(e => e._id) }, studentId }).lean()
    : [];
  const results = resultsFromSessions(sessions, exams, now);
  const evaluation = evaluateAssessments({ exams, results, passMark, includeProvisional });
  return {
    subjectId: String(subjectId),
    name: subject && subject.name ? subject.name : '',
    isEes: !!(subject && subject.isEes),
    ...evaluation
  };
}

// Every subject a student takes, evaluated against the same rules.
async function performanceForStudent({ schoolId, studentId, now = new Date(), includeProvisional = false, academicYear }) {
  const student = await Student.findOne({ schoolId, studentId }).lean();
  if (!student) return null;
  const subjectFilter = { schoolId, gradeLevel: student.grade };
  if (student.grade > 10 && student.stream) subjectFilter.stream = student.stream;
  const subjects = await Subject.find(subjectFilter).lean();
  const passMark = await getPassMark(schoolId, student.grade);
  const year = academicYear !== undefined ? academicYear : (student.academicYear || '');
  const rows = await Promise.all(subjects.map(subj => performanceForSubject({
    schoolId, studentId, subject: subj, academicYear: year, passMark, includeProvisional, now
  })));
  return rows;
}

module.exports = {
  METHOD,
  assessmentStructure,
  resolveWeight,
  weightedContribution,
  evaluateAssessments,
  performanceForSubject,
  performanceForStudent
};
