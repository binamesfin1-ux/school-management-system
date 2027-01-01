// Personalized academic goal and study-plan recommendations.
//
// Two layers are covered:
//   - the deterministic engine (computeRecommendations) as a pure function, so
//     the advice can be reasoned about without a database
//   - the HTTP surface, to prove it is student-scoped, that dismissed advice can
//     come back when the situation changes, and that accepting persists only
//     after confirmation.

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { startServer, closeServer, request, login } = require('./helpers');
const { computeRecommendations, contextHashFor } = require('../src/services/recommendations');

let ctx;
let cookie;

before(async () => {
  ctx = await startServer();
  const s = await login('student', { schoolId: ctx.seeded.schoolId });
  assert.equal(s.status, 200, 'student login should succeed');
  cookie = s.cookie;
});

after(async () => {
  await closeServer();
});

const SID = () => new mongoose.Types.ObjectId(ctx.seeded.schoolId);
const DIRECTOR = () => new mongoose.Types.ObjectId(ctx.seeded.directorId);

async function clearAcademic() {
  const {
    Subject, Mark, PassRule, Attendance, ExamSchedule, Exam, ExamSession,
    StudentGoal, PlannerTask, RecommendationState, StudyPlan, PlannerReflection, SchoolEvent
  } = require('../src/models');
  const schoolId = SID();
  await Promise.all([
    Mark.deleteMany({ schoolId }),
    Subject.deleteMany({ schoolId }),
    PassRule.deleteMany({ schoolId }),
    Attendance.deleteMany({ schoolId }),
    ExamSchedule.deleteMany({ schoolId }),
    Exam.deleteMany({ schoolId }),
    ExamSession.deleteMany({ schoolId }),
    StudentGoal.deleteMany({ schoolId }),
    PlannerTask.deleteMany({ schoolId }),
    RecommendationState.deleteMany({ schoolId }),
    StudyPlan.deleteMany({ schoolId }),
    PlannerReflection.deleteMany({ schoolId }),
    SchoolEvent.deleteMany({ schoolId })
  ]);
}

beforeEach(clearAcademic);

// ---------- pure engine ----------

const NOW = new Date('2026-01-01T00:00:00Z');

function data(overrides = {}) {
  return {
    now: NOW,
    student: { grade: 9, section: 'A', stream: null, academicYear: '', firstName: 'Test' },
    passMark: 80,
    subjectRows: [],
    scoredRows: [],
    recordedCount: 0,
    subjectCount: 0,
    overallAvg: null,
    eesAvg: null,
    evaluationAvg: null,
    attendance: { present: 0, total: 0, rate: null },
    upcomingExams: [],
    goals: [],
    tasks: [],
    plans: [],
    ...overrides
  };
}

test('with no results the advice is explicitly a starter suggestion, not a prediction', () => {
  const recs = computeRecommendations(data(), []);
  const starter = recs.find(r => r.key === 'starter:first-goal');
  assert.ok(starter, 'a starter recommendation should be offered');
  assert.equal(starter.evidence, 'starter');
  assert.equal(starter.suggestedGoal.type, 'study_consistency');
  assert.ok(!recs.some(r => r.type === 'subject_focus'), 'no subject claim can be made without results');
  assert.match(starter.reason, /recorded results/i);
  assert.match(starter.reason, /starting point/i);
});

test('a single result is labelled as limited evidence and the target is the school pass mark', () => {
  const recs = computeRecommendations(data({
    scoredRows: [{ subjectId: 's1', name: 'Maths', score: 62, sem1: 62, sem2: null, scoreSource: 'manual' }],
    recordedCount: 1, subjectCount: 1, overallAvg: 62, evaluationAvg: 62
  }), []);
  const rec = recs.find(r => r.key === 'subject:focus:s1');
  assert.ok(rec);
  assert.equal(rec.suggestedGoal.targetValue, 80, 'the target is the school pass mark, not an invented number');
  assert.equal(rec.suggestedGoal.baselineValue, 62);
  assert.equal(rec.limitedEvidence, true);
  assert.match(rec.reason, /single result/);
});

test('several subjects separate weakness from strength and are not limited evidence', () => {
  const recs = computeRecommendations(data({
    scoredRows: [
      { subjectId: 'bio', name: 'Biology', score: 40, sem1: 40, sem2: null, scoreSource: 'exam' },
      { subjectId: 'art', name: 'Art', score: 96, sem1: 96, sem2: null, scoreSource: 'exam' }
    ],
    recordedCount: 2, subjectCount: 2, overallAvg: 68, evaluationAvg: 68
  }), []);
  const focus = recs.find(r => r.type === 'subject_focus');
  const strength = recs.find(r => r.type === 'subject_strength');
  assert.equal(focus.subject, 'bio');
  assert.equal(focus.limitedEvidence, false);
  assert.equal(strength.subject, 'art');
});

test('upcoming exams and existing goals each produce their own recommendation', () => {
  const recs = computeRecommendations(data({
    upcomingExams: [{ title: 'Midterm', subject: 'Maths', date: new Date('2026-01-05T00:00:00Z'), portion: 'Ch 1-3', daysUntil: 4 }],
    goals: [{ _id: 'g1', status: 'active', title: 'Improve Maths', subject: '' }],
    tasks: []
  }), []);
  assert.ok(recs.find(r => r.type === 'exam_prep'));
  assert.ok(recs.find(r => r.key === 'goal:step:g1'));
});

test('a dismissed recommendation stays hidden until the context changes, an accepted one stays hidden', () => {
  const before = data({
    scoredRows: [{ subjectId: 's1', name: 'Maths', score: 62, sem1: 62, sem2: null, scoreSource: 'manual' }],
    recordedCount: 1, subjectCount: 1
  });
  const key = 'subject:focus:s1';
  const dismissed = [{ recKey: key, status: 'dismissed', contextHash: contextHashFor(before) }];
  assert.ok(!computeRecommendations(before, dismissed).some(r => r.key === key), 'dismissal hides it now');

  const after = data({
    scoredRows: [
      { subjectId: 's1', name: 'Maths', score: 70, sem1: 62, sem2: 70, scoreSource: 'manual' },
      { subjectId: 's2', name: 'Bio', score: 55, sem1: 55, sem2: null, scoreSource: 'manual' }
    ],
    recordedCount: 2, subjectCount: 2
  });
  assert.ok(computeRecommendations(after, dismissed).some(r => r.key === key), 'a new result lets it return');

  const accepted = [{ recKey: key, status: 'accepted', contextHash: contextHashFor(before) }];
  assert.ok(!computeRecommendations(after, accepted).some(r => r.key === key), 'acceptance keeps it hidden');
});

// ---------- HTTP surface ----------

async function seedGrade11() {
  const { Subject, PassRule } = require('../src/models');
  const schoolId = SID();
  await PassRule.create({ schoolId, grade: 11, passMark: 75 });
  const maths = await Subject.create({ schoolId, name: 'Mathematics', gradeLevel: 11 });
  const bio = await Subject.create({ schoolId, name: 'Biology', gradeLevel: 11 });
  return { maths, bio };
}

test('no marks reads as no results, and a missing subject is never treated as zero', async () => {
  await seedGrade11();
  const res = await request('GET', '/api/planner/recommendations', { cookie });
  assert.equal(res.status, 200);
  assert.equal(res.data.summary.hasResults, false);
  assert.equal(res.data.summary.recordedCount, 0);
  assert.equal(res.data.summary.overallAverage, null, 'an absent mark is not a zero');
  assert.ok(res.data.recommendations.some(r => r.evidence === 'starter'));
});

test('a finalized result drives a subject recommendation whose target is the pass mark', async () => {
  const { Mark } = require('../src/models');
  const { maths } = await seedGrade11();
  await Mark.create({
    schoolId: SID(), studentId: ctx.seeded.studentId, subjectId: maths._id,
    semester: 1, score: 60, scoreSource: 'exam', examScore: 60, academicYear: ''
  });

  const res = await request('GET', '/api/planner/recommendations', { cookie });
  assert.equal(res.status, 200);
  assert.equal(res.data.summary.hasResults, true);
  const rec = res.data.recommendations.find(r => r.type === 'subject_focus');
  assert.ok(rec, 'a below-pass mark should be flagged');
  assert.equal(rec.suggestedGoal.targetValue, 75);
  assert.equal(rec.limitedEvidence, true, 'one result is limited evidence');
});

test('an upcoming exam with no result produces exam preparation advice', async () => {
  const { ExamSchedule } = require('../src/models');
  await seedGrade11();
  const soon = new Date(Date.now() + 4 * 86400000);
  await ExamSchedule.create({
    schoolId: SID(), createdBy: DIRECTOR(), title: 'Unit Test', subject: 'Mathematics',
    gradeLevel: 11, date: soon, startTime: '09:00', endTime: '10:00'
  });

  const res = await request('GET', '/api/planner/recommendations', { cookie });
  assert.equal(res.status, 200);
  const rec = res.data.recommendations.find(r => r.type === 'exam_prep');
  assert.ok(rec, 'exam prep should be offered for an upcoming paper');
  assert.equal(rec.evidence, 'exam');
});

test('dismiss then revisit brings a recommendation back', async () => {
  const { Mark } = require('../src/models');
  const { maths } = await seedGrade11();
  await Mark.create({
    schoolId: SID(), studentId: ctx.seeded.studentId, subjectId: maths._id,
    semester: 1, score: 60, scoreSource: 'manual', manualScore: 60, academicYear: ''
  });

  let res = await request('GET', '/api/planner/recommendations', { cookie });
  const rec = res.data.recommendations.find(r => r.type === 'subject_focus');
  const key = encodeURIComponent(rec.key);

  const d = await request('POST', `/api/planner/recommendations/${key}/dismiss`, { cookie, body: { reason: 'not now' } });
  assert.equal(d.status, 200);
  res = await request('GET', '/api/planner/recommendations', { cookie });
  assert.ok(!res.data.recommendations.some(r => r.key === rec.key), 'dismissed advice is hidden');

  const rv = await request('POST', `/api/planner/recommendations/${key}/revisit`, { cookie });
  assert.equal(rv.status, 200);
  res = await request('GET', '/api/planner/recommendations', { cookie });
  assert.ok(res.data.recommendations.some(r => r.key === rec.key), 'revisit restores it');
});

test('accepting persists a goal and tasks, then removing the goal releases the recommendation', async () => {
  const { Mark } = require('../src/models');
  const { maths } = await seedGrade11();
  await Mark.create({
    schoolId: SID(), studentId: ctx.seeded.studentId, subjectId: maths._id,
    semester: 1, score: 60, scoreSource: 'manual', manualScore: 60, academicYear: ''
  });

  let res = await request('GET', '/api/planner/recommendations', { cookie });
  const rec = res.data.recommendations.find(r => r.type === 'subject_focus');
  const key = encodeURIComponent(rec.key);

  const accept = await request('POST', `/api/planner/recommendations/${key}/accept`, {
    cookie, body: { createGoal: true, createTasks: true }
  });
  assert.equal(accept.status, 200);
  assert.ok(accept.data.goal, 'a goal is saved only after confirmation');
  assert.equal(accept.data.tasks.length, 3);

  res = await request('GET', '/api/planner/recommendations', { cookie });
  assert.ok(!res.data.recommendations.some(r => r.key === rec.key), 'accepted advice is hidden');

  const goals = await request('GET', '/api/planner/goals', { cookie });
  assert.equal(goals.data.goals.length, 1);
  const tasks = await request('GET', '/api/planner/tasks', { cookie });
  assert.equal(tasks.data.tasks.length, 3);

  const del = await request('DELETE', `/api/planner/goals/${accept.data.goal._id}`, { cookie });
  assert.equal(del.status, 200);
  res = await request('GET', '/api/planner/recommendations', { cookie });
  assert.ok(res.data.recommendations.some(r => r.key === rec.key), 'deleting the goal lets the advice return');
});

test('goals and tasks are scoped to the signed-in student', async () => {
  const { StudentGoal } = require('../src/models');
  const other = await StudentGoal.create({
    schoolId: SID(), studentId: 'STU9999', type: 'subject_target', title: 'Someone else', targetValue: 90
  });

  const list = await request('GET', '/api/planner/goals', { cookie });
  assert.equal(list.status, 200);
  assert.ok(!list.data.goals.some(g => g._id === String(other._id)), 'another student\'s goal is not listed');

  const patch = await request('PATCH', `/api/planner/goals/${other._id}`, { cookie, body: { status: 'archived' } });
  assert.equal(patch.status, 404, 'another student\'s goal cannot be changed');
  const del = await request('DELETE', `/api/planner/goals/${other._id}`, { cookie });
  assert.equal(del.status, 404, 'another student\'s goal cannot be deleted');
});

test('the planner refuses non-student sessions', async () => {
  const admin = await login('director', { schoolId: ctx.seeded.schoolId });
  const res = await request('GET', '/api/planner/recommendations', { cookie: admin.cookie });
  assert.equal(res.status, 401);
});

// ---------- goals: detail, priority and history ----------

test('a goal keeps its detail: priority, notes and a status history', async () => {
  const create = await request('POST', '/api/planner/goals', {
    cookie,
    body: {
      title: 'Reach the pass mark in Biology', type: 'subject_target',
      description: 'Focus on cells', priority: 'high', notes: 'Ask for help on mitosis',
      targetValue: 75, baselineValue: 60, unit: 'score'
    }
  });
  assert.equal(create.status, 200);
  const goal = create.data.goal;
  assert.equal(goal.priority, 'high');
  assert.equal(goal.description, 'Focus on cells');

  const patch = await request('PATCH', `/api/planner/goals/${goal._id}`, { cookie, body: { status: 'achieved', note: 'Done!' } });
  assert.equal(patch.status, 200);
  assert.equal(patch.data.goal.status, 'achieved');
  const statuses = patch.data.goal.history.map(h => h.status);
  assert.ok(statuses.includes('active'), 'creation is recorded');
  assert.ok(statuses.includes('achieved'), 'the change is recorded');

  const detail = await request('GET', `/api/planner/goals/${goal._id}`, { cookie });
  assert.equal(detail.status, 200);
  assert.equal(detail.data.goal.notes, 'Ask for help on mitosis');
  assert.ok(Array.isArray(detail.data.tasks));
  assert.ok(Array.isArray(detail.data.plans));
});

test('a task carries a priority that can be changed', async () => {
  const create = await request('POST', '/api/planner/tasks', { cookie, body: { title: 'Read chapter 3', priority: 'high', durationMinutes: 25 } });
  assert.equal(create.status, 200);
  assert.equal(create.data.task.priority, 'high');
  const patch = await request('PATCH', `/api/planner/tasks/${create.data.task._id}`, { cookie, body: { priority: 'low' } });
  assert.equal(patch.data.task.priority, 'low');
});

// ---------- structured study plans ----------

test('structured study plans can be created, extended, duplicated and archived', async () => {
  const create = await request('POST', '/api/planner/plans', {
    cookie,
    body: {
      title: 'Two-week revision', days: 14, difficulty: 'hard',
      items: [{ title: 'Revise cells', subject: '', dueDate: new Date().toISOString(), durationMinutes: 30 }]
    }
  });
  assert.equal(create.status, 200);
  const plan = create.data.plan;
  assert.equal(plan.items.length, 1);
  assert.equal(plan.archived, false);

  const list = await request('GET', '/api/planner/plans', { cookie });
  const found = list.data.plans.find(p => p._id === String(plan._id));
  assert.ok(found, 'the new plan is listed');
  assert.equal(found.summary.itemCount, 1);

  const add = await request('POST', `/api/planner/plans/${plan._id}/sessions`, { cookie, body: { title: 'Practice', durationMinutes: 20 } });
  assert.equal(add.data.plan.items.length, 2);

  const toggle = await request('PATCH', `/api/planner/plans/${plan._id}/sessions/0`, { cookie, body: { done: true } });
  assert.equal(toggle.data.plan.items[0].done, true);

  const dup = await request('POST', `/api/planner/plans/${plan._id}/duplicate`, { cookie });
  assert.equal(dup.status, 200);
  assert.notEqual(String(dup.data.plan._id), String(plan._id));
  assert.ok(dup.data.plan.items.every(i => !i.done), 'the copy starts clean');

  const arc = await request('POST', `/api/planner/plans/${plan._id}/archive`, { cookie, body: { archived: true } });
  assert.equal(arc.data.plan.archived, true);
  const active = await request('GET', '/api/planner/plans', { cookie });
  assert.ok(!active.data.plans.some(p => p._id === String(plan._id)), 'archived plans leave the default list');
});

// ---------- calendar ----------

test('the calendar gathers official exam days, school events and the student\'s own work', async () => {
  const { ExamSchedule, SchoolEvent } = require('../src/models');
  const soon = new Date(Date.now() + 86400000 * 3);
  await ExamSchedule.create({
    schoolId: SID(), createdBy: DIRECTOR(), title: 'Midterm', subject: 'Maths',
    gradeLevel: 11, date: soon, startTime: '09:00', endTime: '10:00'
  });
  await SchoolEvent.create({ schoolId: SID(), title: 'Sports day', date: soon.toISOString().slice(0, 10), category: 'sports' });
  await request('POST', '/api/planner/tasks', { cookie, body: { title: 'Revise', dueDate: soon.toISOString() } });
  await request('POST', '/api/planner/goals', { cookie, body: { title: 'My goal', type: 'study_consistency', targetValue: 3, deadline: soon.toISOString() } });

  const from = encodeURIComponent(new Date(Date.now() - 86400000).toISOString());
  const to = encodeURIComponent(new Date(Date.now() + 86400000 * 10).toISOString());
  const res = await request('GET', `/api/planner/calendar?from=${from}&to=${to}`, { cookie });
  assert.equal(res.status, 200);
  const kinds = res.data.events.map(e => e.kind);
  for (const kind of ['exam', 'event', 'task', 'goal']) {
    assert.ok(kinds.includes(kind), `${kind} should appear on the calendar`);
  }
  assert.equal(res.data.events.find(e => e.kind === 'exam').official, true, 'exams are official records');
});

// ---------- reflections ----------

test('reflections are kept per student and can be removed', async () => {
  const create = await request('POST', '/api/planner/reflections', {
    cookie, body: { area: 'what-worked', content: 'Studying in the morning helped.' }
  });
  assert.equal(create.status, 200);

  const list = await request('GET', '/api/planner/reflections', { cookie });
  assert.equal(list.data.reflections.length, 1);

  const del = await request('DELETE', `/api/planner/reflections/${create.data.reflection._id}`, { cookie });
  assert.equal(del.status, 200);
  const after = await request('GET', '/api/planner/reflections', { cookie });
  assert.equal(after.data.reflections.length, 0);
});

// ---------- progress enrichment ----------

test('progress shows a trend only when both semesters exist, and includes activity and outcomes', async () => {
  const { Mark } = require('../src/models');
  const { maths } = await seedGrade11();
  await Mark.create({
    schoolId: SID(), studentId: ctx.seeded.studentId, subjectId: maths._id,
    semester: 1, score: 60, scoreSource: 'manual', manualScore: 60, academicYear: ''
  });
  await request('POST', '/api/planner/tasks', { cookie, body: { title: 'A task' } });
  await request('POST', '/api/planner/goals', { cookie, body: { title: 'Consistency', type: 'study_consistency', targetValue: 3 } });

  let res = await request('GET', '/api/planner/progress', { cookie });
  assert.equal(res.status, 200);
  assert.equal(res.data.trends.length, 0, 'a single semester is not presented as movement');
  assert.ok(res.data.student, 'the header can show the student context');

  await Mark.create({
    schoolId: SID(), studentId: ctx.seeded.studentId, subjectId: maths._id,
    semester: 2, score: 72, scoreSource: 'manual', manualScore: 72, academicYear: ''
  });
  res = await request('GET', '/api/planner/progress', { cookie });
  const trend = res.data.trends.find(t => t.name === 'Mathematics');
  assert.ok(trend, 'both semesters produce a trend');
  assert.equal(trend.delta, 12);

  assert.equal(res.data.planningActivity.length, 4);
  assert.ok(Number.isFinite(res.data.planningActivity[3].created));
  assert.equal(res.data.goalOutcomes.active, 1);
  assert.ok(res.data.plans);
});

test('a subject goal is shaded by how close the mark is to the target, with a net gap', async () => {
  const { Mark } = require('../src/models');
  const { maths } = await seedGrade11();
  await Mark.create({
    schoolId: SID(), studentId: ctx.seeded.studentId, subjectId: maths._id,
    semester: 1, score: 60, scoreSource: 'manual', manualScore: 60, academicYear: ''
  });
  await Mark.create({
    schoolId: SID(), studentId: ctx.seeded.studentId, subjectId: maths._id,
    semester: 2, score: 72, scoreSource: 'manual', manualScore: 72, academicYear: ''
  });
  await request('POST', '/api/planner/goals', {
    cookie,
    body: {
      title: 'Reach 100 in Mathematics', type: 'subject_target', subject: maths._id,
      targetValue: 100, baselineValue: 100, unit: 'score'
    }
  });

  const res = await request('GET', '/api/planner/progress', { cookie });
  assert.equal(res.status, 200);
  const goal = res.data.goals.find(g => g.title === 'Reach 100 in Mathematics');
  assert.ok(goal, 'the subject goal is enriched');
  assert.equal(goal.current, 66, 'current is the recorded subject value (60 and 72 averaged)');
  assert.equal(goal.progressPercent, 66, 'the bar reflects closeness to the target, not zero movement');
  assert.equal(goal.gap, 34, 'the net distance still to go is reported');
  assert.equal(goal.status, 'active', 'a goal below its target stays active');
});

test('a goal is marked achieved automatically once its target is reached', async () => {
  const { Mark } = require('../src/models');
  const { maths } = await seedGrade11();
  await Mark.create({
    schoolId: SID(), studentId: ctx.seeded.studentId, subjectId: maths._id,
    semester: 1, score: 55, scoreSource: 'manual', manualScore: 55, academicYear: ''
  });

  const create = await request('POST', '/api/planner/goals', {
    cookie,
    body: { title: 'Pass Mathematics', type: 'subject_target', subject: maths._id, targetValue: 50, unit: 'score' }
  });
  assert.equal(create.data.goal.status, 'active', 'a new goal starts active');

  const res = await request('GET', '/api/planner/goals', { cookie });
  const goal = res.data.goals.find(g => String(g._id) === String(create.data.goal._id));
  assert.ok(goal, 'the goal is listed');
  assert.equal(goal.status, 'achieved', 'reaching the target achieves the goal with no manual step');
  assert.ok((goal.history || []).some(h => h.note === 'Target reached automatically'), 'the change is recorded in history');
});

test('a subject goal on an exam mark waits until every contributing exam is sat', async () => {
  const { Exam, ExamSession } = require('../src/models');
  const { syncExamMark } = require('../src/services/markScore');
  const { maths } = await seedGrade11();
  const schoolId = SID();

  const midterm = await Exam.create({
    schoolId, title: 'Midterm', gradeLevel: 11, subjectId: maths._id,
    maxMarks: 60, semester: 1, includeInFinalMark: true, academicYear: '',
    createdBy: DIRECTOR(), status: 'active'
  });
  const final = await Exam.create({
    schoolId, title: 'Final', gradeLevel: 11, subjectId: maths._id,
    maxMarks: 40, semester: 1, includeInFinalMark: true, academicYear: '',
    createdBy: DIRECTOR(), status: 'active'
  });
  await ExamSession.create({
    examId: midterm._id, studentId: ctx.seeded.studentId, schoolId,
    endTime: new Date(), status: 'submitted', score: 90
  });
  await syncExamMark({ schoolId, studentId: ctx.seeded.studentId, subjectId: maths._id, semester: 1, academicYear: '' });

  const create = await request('POST', '/api/planner/goals', {
    cookie, body: { title: 'Pass Mathematics', type: 'subject_target', subject: maths._id, targetValue: 80, unit: 'score' }
  });

  let res = await request('GET', '/api/planner/progress', { cookie });
  let goal = res.data.goals.find(g => String(g._id) === String(create.data.goal._id));
  assert.equal(goal.current, 90, 'the recorded exam value is shown');
  assert.equal(goal.decided, false, 'only 60 of the 100 weight is in, so the mark is not final');
  assert.equal(goal.status, 'active', 'a goal waits on a mark that is not final yet');

  // The remaining 40-weight paper is sat, so the weights now add up to the full hundred.
  await ExamSession.create({
    examId: final._id, studentId: ctx.seeded.studentId, schoolId,
    endTime: new Date(), status: 'submitted', score: 70
  });
  await syncExamMark({ schoolId, studentId: ctx.seeded.studentId, subjectId: maths._id, semester: 1, academicYear: '' });

  res = await request('GET', '/api/planner/progress', { cookie });
  goal = res.data.goals.find(g => String(g._id) === String(create.data.goal._id));
  assert.equal(goal.decided, true, 'every contributing exam is in, so the mark is final');
  assert.equal(goal.current, 82, 'the weighted mark now uses both papers');
  assert.equal(goal.status, 'achieved', 'a final mark at or above the target achieves the goal');
});

test('a manual mark decides a goal without waiting for exams', async () => {
  const { Exam, Mark } = require('../src/models');
  const { maths } = await seedGrade11();
  const schoolId = SID();

  // A contributing paper is configured but not yet sat; the teacher types the mark by hand.
  await Exam.create({
    schoolId, title: 'Midterm', gradeLevel: 11, subjectId: maths._id,
    maxMarks: 100, semester: 1, includeInFinalMark: true, academicYear: '',
    createdBy: DIRECTOR(), status: 'active'
  });
  await Mark.create({
    schoolId, studentId: ctx.seeded.studentId, subjectId: maths._id,
    semester: 1, score: 88, scoreSource: 'manual', manualScore: 88, academicYear: ''
  });

  const create = await request('POST', '/api/planner/goals', {
    cookie, body: { title: 'Pass Mathematics', type: 'subject_target', subject: maths._id, targetValue: 80, unit: 'score' }
  });

  const res = await request('GET', '/api/planner/progress', { cookie });
  const goal = res.data.goals.find(g => String(g._id) === String(create.data.goal._id));
  assert.equal(goal.decided, true, 'a hand-entered mark is final');
  assert.equal(goal.status, 'achieved', 'the manual mark reaches the target at once');
});

test('an average goal waits until every subject mark behind it is final', async () => {
  const { Exam, ExamSession, Mark } = require('../src/models');
  const { syncExamMark } = require('../src/services/markScore');
  const { maths, bio } = await seedGrade11();
  const schoolId = SID();

  await Mark.create({
    schoolId, studentId: ctx.seeded.studentId, subjectId: maths._id,
    semester: 1, score: 90, scoreSource: 'manual', manualScore: 90, academicYear: ''
  });
  const bioExam = await Exam.create({
    schoolId, title: 'Bio Test', gradeLevel: 11, subjectId: bio._id,
    maxMarks: 50, semester: 1, includeInFinalMark: true, academicYear: '',
    createdBy: DIRECTOR(), status: 'active'
  });
  await Exam.create({
    schoolId, title: 'Bio Final', gradeLevel: 11, subjectId: bio._id,
    maxMarks: 50, semester: 1, includeInFinalMark: true, academicYear: '',
    createdBy: DIRECTOR(), status: 'active'
  });
  await ExamSession.create({
    examId: bioExam._id, studentId: ctx.seeded.studentId, schoolId,
    endTime: new Date(), status: 'submitted', score: 85
  });
  await syncExamMark({ schoolId, studentId: ctx.seeded.studentId, subjectId: bio._id, semester: 1, academicYear: '' });

  const create = await request('POST', '/api/planner/goals', {
    cookie, body: { title: 'Hold an 80 average', type: 'yearly_average', targetValue: 80 }
  });

  let res = await request('GET', '/api/planner/progress', { cookie });
  let goal = res.data.goals.find(g => String(g._id) === String(create.data.goal._id));
  assert.equal(goal.current, 87.5, 'the running average is shown');
  assert.equal(goal.decided, false, 'one subject mark is still partial');
  assert.equal(goal.status, 'active', 'the average goal waits for the final marks');

  const bioFinal = await Exam.findOne({ schoolId, subjectId: bio._id, title: 'Bio Final' });
  await ExamSession.create({
    examId: bioFinal._id, studentId: ctx.seeded.studentId, schoolId,
    endTime: new Date(), status: 'submitted', score: 75
  });
  await syncExamMark({ schoolId, studentId: ctx.seeded.studentId, subjectId: bio._id, semester: 1, academicYear: '' });

  res = await request('GET', '/api/planner/progress', { cookie });
  goal = res.data.goals.find(g => String(g._id) === String(create.data.goal._id));
  assert.equal(goal.decided, true, 'every mark is final now');
  assert.equal(goal.status, 'achieved', 'the final average reaches the target');
});
