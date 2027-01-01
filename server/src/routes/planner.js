// Personalized academic goal and study-plan recommendations.
//
// Everything here is scoped to the signed-in student: the studentId always comes
// from the verified session, never from the request body or query string, so one
// student can never read or change another's goals, tasks or recommendations.
//
// The advice is produced by services/recommendations.js. This router accepts,
// dismisses and follows up on it, and persists only what the student confirms.

const express = require('express');
const router = express.Router();
const {
  StudentGoal, PlannerTask, StudyPlan, RecommendationState,
  PlannerReflection, Student, ExamSchedule, SchoolEvent
} = require('../models');
const { requireStudent } = require('../middleware/auth');
const {
  buildForStudent, findRecommendation, buildStudentData
} = require('../services/recommendations');
const { queryOllama, getUserPreferredModel } = require('../services/ai');
const eventService = require('../services/events');

const DAY_MS = 24 * 60 * 60 * 1000;
const GOAL_TYPES = ['subject_target', 'exam_target', 'improvement', 'study_consistency', 'practice_completion', 'revision_completion', 'semester_average', 'yearly_average'];
const PRIORITIES = ['low', 'medium', 'high'];

function normalizePriority(v, fallback = 'medium') {
  return PRIORITIES.includes(v) ? v : fallback;
}

function roundDelta(n) {
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100) / 100;
}

// A calendar event carries its own kind so the UI can group and colour it, and an
// `official` flag: exams and school events come from records the student cannot
// edit here, personal tasks and goal deadlines are theirs to change.
function eventDate(d) {
  if (d == null) return null;
  const x = new Date(d);
  return Number.isNaN(x.getTime()) ? null : x;
}

function ymd(d) {
  const x = eventDate(d);
  if (!x) return '';
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
}

function clampInt(n, min, max, fallback) {
  const v = Number(n);
  if (!Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, Math.round(v)));
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function addDays(now, days) {
  return new Date(now.getTime() + (Number(days) || 0) * DAY_MS);
}

// Build a StudyPlan.items set (and a small printable HTML) from a
// recommendation's suggested tasks, dated from today.
function planItemsFromRec(rec, now) {
  return (rec.suggestedTasks || []).map(t => ({
    title: t.title,
    subject: t.subject || '',
    dueDate: addDays(now, t.dueDateOffsetDays || 0),
    durationMinutes: t.durationMinutes || 30,
    done: false
  }));
}

// "HH:MM" only, so a stray value can never corrupt a schedule.
function timeStr(v) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(v || '').trim());
  return m ? `${m[1]}:${m[2]}` : '';
}

// Add minutes to an "HH:MM" clock string, wrapping within the day.
function addMinutesToClock(hhmm, mins) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm || ''));
  if (!m) return '';
  const total = (parseInt(m[1], 10) * 60 + parseInt(m[2], 10) + (Number(mins) || 0) + 1440) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

// A readable window for a session: the set end time, else start + duration.
function sessionWindow(it) {
  const start = it.startTime || '';
  const end = it.endTime || (start && it.durationMinutes ? addMinutesToClock(start, it.durationMinutes) : '');
  if (!start && !end) return '—';
  return end ? `${start}–${end}` : start;
}

function itemsToHtml(title, items) {
  const rows = items.map(i => {
    const due = i.dueDate ? new Date(i.dueDate).toLocaleDateString() : '—';
    return `<tr><td>${escapeHtml(i.title)}</td><td>${escapeHtml(i.subject || '—')}</td><td>${escapeHtml(due)}</td><td>${escapeHtml(sessionWindow(i))}</td><td>${i.durationMinutes} min</td></tr>`;
  }).join('');
  return `<h3>${escapeHtml(title)}</h3><table border="1" cellpadding="6" style="border-collapse:collapse"><thead><tr><th>Task</th><th>Subject</th><th>Due</th><th>Time</th><th>Duration</th></tr></thead><tbody>${rows}</tbody></table>`;
}

// ---------- Recommendations ----------

router.get('/recommendations', requireStudent, async (req, res) => {
  try {
    const built = await buildForStudent({
      schoolId: req.session.school_id,
      studentId: req.session.student_id
    });
    if (!built) return res.status(404).json({ error: 'Student not found.' });
    res.json({
      recommendations: built.recommendations,
      summary: built.summary,
      contextHash: built.hash
    });
  } catch (err) {
    console.error('[planner.js] recommendations', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// A short, honest explanation of why a recommendation exists. Deterministic by
// default; BnexusAI only rephrases it when it happens to be available, and is
// never allowed to change the underlying facts.
router.post('/recommendations/:key/explain', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const data = await buildStudentData({ schoolId: school_id, studentId: student_id });
    if (!data) return res.status(404).json({ error: 'Student not found.' });
    const rec = (await findRecommendation({ schoolId: school_id, studentId: student_id, key: req.params.key }));
    if (!rec) return res.status(404).json({ error: 'Recommendation not found.' });

    const base = `${rec.reason}\n\nHow this was worked out: it is based on ${rec.evidence === 'data'
      ? 'your own recorded results'
      : rec.evidence === 'exam'
        ? 'your upcoming exam timetable'
        : rec.evidence === 'goal'
          ? 'a goal you set yourself'
          : 'the fact that no results are recorded yet'}. No score has been predicted.`;

    let explanation = base;
    try {
      const model = (await getUserPreferredModel(req.session)) || undefined;
      const prompt = `A student was shown this study recommendation. Rewrite it as a short, warm, plain-language explanation (max 90 words). Do not change the numbers, add new facts, or predict any score.\n\nTitle: ${rec.title}\nReason: ${rec.reason}\nEvidence: ${rec.evidenceLabel}`;
      const ai = await queryOllama(prompt, model, { timeout: 20000 });
      if (ai && ai.trim()) explanation = ai.trim();
    } catch {
      // Falls back to the deterministic explanation above.
    }
    res.json({ explanation, evidence: rec.evidence, evidenceLabel: rec.evidenceLabel });
  } catch (err) {
    console.error('[planner.js] explain', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/recommendations/:key/dismiss', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const built = await buildForStudent({ schoolId: school_id, studentId: student_id });
    if (!built) return res.status(404).json({ error: 'Student not found.' });
    await RecommendationState.findOneAndUpdate(
      { schoolId: school_id, studentId: student_id, recKey: req.params.key },
      {
        status: 'dismissed',
        contextHash: built.hash,
        reason: String(req.body?.reason || '').slice(0, 300),
        updatedAt: new Date()
      },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('[planner.js] dismiss', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// Bring a dismissed recommendation back into view.
router.post('/recommendations/:key/revisit', requireStudent, async (req, res) => {
  try {
    await RecommendationState.deleteOne({
      schoolId: req.session.school_id,
      studentId: req.session.student_id,
      recKey: req.params.key
    });
    res.json({ ok: true });
  } catch (err) {
    console.error('[planner.js] revisit', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// Accept a recommendation. The student confirms what to create; nothing is
// saved without this call. The server decides the actual contents from fresh
// data, so the client cannot inject arbitrary goals or tasks.
router.post('/recommendations/:key/accept', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const built = await buildForStudent({ schoolId: school_id, studentId: student_id });
    if (!built) return res.status(404).json({ error: 'Student not found.' });
    const rec = built.recommendations.find(r => r.key === req.params.key);
    if (!rec) return res.status(404).json({ error: 'Recommendation not found.' });

    const now = new Date();
    const body = req.body || {};
    const wantGoal = !!rec.suggestedGoal && body.createGoal !== false;
    const wantTasks = (rec.suggestedTasks || []).length > 0 && body.createTasks !== false;
    const wantPlan = (rec.suggestedTasks || []).length > 0 && body.createPlan === true;

    let goal = null;
    if (wantGoal) {
      goal = await StudentGoal.create({
        schoolId: school_id,
        studentId: student_id,
        type: GOAL_TYPES.includes(rec.suggestedGoal.type) ? rec.suggestedGoal.type : 'improvement',
        title: String(body.title || rec.suggestedGoal.title).slice(0, 200),
        subject: rec.suggestedGoal.subject || rec.subject || '',
        targetValue: rec.suggestedGoal.targetValue ?? null,
        baselineValue: rec.suggestedGoal.baselineValue ?? null,
        unit: rec.suggestedGoal.unit || 'score',
        deadline: rec.meta && rec.meta.daysUntil != null ? addDays(now, rec.meta.daysUntil) : null,
        startDate: now,
        priority: rec.priority <= 1 ? 'high' : 'medium',
        source: 'recommendation',
        recKey: rec.key,
        history: [{ status: 'active', at: now, note: 'Accepted from a recommendation' }]
      });
    }

    let tasks = [];
    if (wantTasks) {
      tasks = await PlannerTask.insertMany(rec.suggestedTasks.map(t => ({
        schoolId: school_id,
        studentId: student_id,
        title: t.title,
        subject: t.subject || '',
        goalId: goal ? goal._id : null,
        dueDate: addDays(now, t.dueDateOffsetDays || 0),
        durationMinutes: t.durationMinutes || 30,
        source: 'recommendation',
        recKey: rec.key
      })));
    }

    let plan = null;
    if (wantPlan) {
      const items = planItemsFromRec(rec, now);
      plan = await StudyPlan.create({
        schoolId: school_id,
        studentId: student_id,
        title: rec.title,
        subjects: [...new Set(items.map(i => i.subject).filter(Boolean))].map(s => ({ name: s })),
        days: 7,
        difficulty: 'medium',
        html: itemsToHtml(rec.title, items),
        items,
        goalId: goal ? goal._id : null,
        source: 'recommendation',
        status: 'ready'
      });
    }

    await RecommendationState.findOneAndUpdate(
      { schoolId: school_id, studentId: student_id, recKey: rec.key },
      { status: 'accepted', contextHash: built.hash, updatedAt: new Date() },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    );

    res.json({ ok: true, goal, tasks, planId: plan ? String(plan._id) : null });
  } catch (err) {
    console.error('[planner.js] accept', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Goals ----------

router.get('/goals', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const data = await buildStudentData({ schoolId: school_id, studentId: student_id });
    if (!data) return res.status(404).json({ error: 'Student not found.' });
    // Auto-achieve before listing, so a goal the student has already reached
    // never shows as still active.
    await autoAchieveGoals(data);
    res.json({ goals: data.goals });
  } catch (err) {
    console.error('[planner.js] goals list', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/goals', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  const b = req.body || {};
  try {
    if (!b.title || !String(b.title).trim()) return res.status(400).json({ error: 'A goal needs a title.' });
    const goal = await StudentGoal.create({
      schoolId: school_id,
      studentId: student_id,
      type: GOAL_TYPES.includes(b.type) ? b.type : 'subject_target',
      title: String(b.title).trim().slice(0, 200),
      description: String(b.description || '').slice(0, 1000),
      subject: String(b.subject || '').slice(0, 60),
      targetValue: b.targetValue === '' || b.targetValue == null ? null : clampInt(b.targetValue, 0, 100000, null),
      baselineValue: b.baselineValue === '' || b.baselineValue == null ? null : clampInt(b.baselineValue, 0, 100000, null),
      unit: String(b.unit || 'score').slice(0, 20),
      deadline: b.deadline ? new Date(b.deadline) : null,
      startDate: b.startDate ? new Date(b.startDate) : new Date(),
      priority: normalizePriority(b.priority),
      notes: String(b.notes || '').slice(0, 2000),
      source: 'student',
      history: [{ status: 'active', at: new Date(), note: 'Goal created' }]
    });
    res.json({ goal });
  } catch (err) {
    console.error('[planner.js] goal create', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

router.patch('/goals/:id', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  const b = req.body || {};
  try {
    const goal = await StudentGoal.findOne({ _id: req.params.id, schoolId: school_id, studentId: student_id });
    if (!goal) return res.status(404).json({ error: 'Goal not found.' });

    if (b.title !== undefined) {
      if (!String(b.title).trim()) return res.status(400).json({ error: 'A goal needs a title.' });
      goal.title = String(b.title).trim().slice(0, 200);
    }
    if (b.description !== undefined) goal.description = String(b.description).slice(0, 1000);
    if (b.subject !== undefined) goal.subject = String(b.subject).slice(0, 60);
    if (b.targetValue !== undefined) goal.targetValue = b.targetValue === '' || b.targetValue == null ? null : clampInt(b.targetValue, 0, 100000, null);
    if (b.baselineValue !== undefined) goal.baselineValue = b.baselineValue === '' || b.baselineValue == null ? null : clampInt(b.baselineValue, 0, 100000, null);
    if (b.unit !== undefined) goal.unit = String(b.unit).slice(0, 20);
    if (b.deadline !== undefined) goal.deadline = b.deadline ? new Date(b.deadline) : null;
    if (b.startDate !== undefined) goal.startDate = b.startDate ? new Date(b.startDate) : null;
    if (b.priority !== undefined) goal.priority = normalizePriority(b.priority, goal.priority);
    if (b.notes !== undefined) goal.notes = String(b.notes).slice(0, 2000);
    if (b.status !== undefined) {
      if (!['active', 'achieved', 'archived'].includes(b.status)) return res.status(400).json({ error: 'Invalid status.' });
      if (b.status !== goal.status) {
        goal.status = b.status;
        goal.history.push({ status: b.status, at: new Date(), note: String(b.note || '').slice(0, 300) });
      }
    }
    goal.updatedAt = new Date();
    await goal.save();
    res.json({ goal });
  } catch (err) {
    console.error('[planner.js] goal update', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// One goal, with the tasks, plans and history that belong to it, so the detail
// view reads from a single source instead of guessing from other lists.
router.get('/goals/:id', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const goal = await StudentGoal.findOne({ _id: req.params.id, schoolId: school_id, studentId: student_id }).lean();
    if (!goal) return res.status(404).json({ error: 'Goal not found.' });
    const [tasks, plans] = await Promise.all([
      PlannerTask.find({ schoolId: school_id, studentId: student_id, goalId: goal._id }).sort({ dueDate: 1, createdAt: 1 }).lean(),
      StudyPlan.find({ schoolId: school_id, studentId: student_id, goalId: goal._id }).sort({ createdAt: -1 }).lean()
    ]);
    res.json({ goal, tasks, plans });
  } catch (err) {
    console.error('[planner.js] goal detail', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/goals/:id', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const goal = await StudentGoal.findOne({ _id: req.params.id, schoolId: school_id, studentId: student_id });
    if (!goal) return res.status(404).json({ error: 'Goal not found.' });
    await StudentGoal.deleteOne({ _id: goal._id });
    // Tasks that pointed at the goal lose the link but stay on the planner.
    await PlannerTask.updateMany({ schoolId: school_id, studentId: student_id, goalId: req.params.id }, { goalId: null });
    // A goal accepted from a recommendation releases that recommendation, so the
    // student can be offered it again after removing what it produced.
    if (goal.recKey) {
      await RecommendationState.deleteOne({ schoolId: school_id, studentId: student_id, recKey: goal.recKey });
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('[planner.js] goal delete', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Tasks ----------

router.get('/tasks', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const filter = { schoolId: school_id, studentId: student_id };
    if (req.query.status === 'todo' || req.query.status === 'done') filter.status = req.query.status;
    const tasks = await PlannerTask.find(filter).sort({ dueDate: 1, createdAt: 1 }).lean();
    res.json({ tasks });
  } catch (err) {
    console.error('[planner.js] tasks list', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/tasks', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  const b = req.body || {};
  try {
    if (!b.title || !String(b.title).trim()) return res.status(400).json({ error: 'A task needs a title.' });
    const task = await PlannerTask.create({
      schoolId: school_id,
      studentId: student_id,
      title: String(b.title).trim().slice(0, 200),
      subject: String(b.subject || '').slice(0, 60),
      goalId: b.goalId || null,
      dueDate: b.dueDate ? new Date(b.dueDate) : null,
      durationMinutes: clampInt(b.durationMinutes, 5, 600, 30),
      priority: normalizePriority(b.priority),
      source: 'manual'
    });
    res.json({ task });
  } catch (err) {
    console.error('[planner.js] task create', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

router.patch('/tasks/:id', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  const b = req.body || {};
  try {
    const update = {};
    if (b.title !== undefined) {
      if (!String(b.title).trim()) return res.status(400).json({ error: 'A task needs a title.' });
      update.title = String(b.title).trim().slice(0, 200);
    }
    if (b.subject !== undefined) update.subject = String(b.subject).slice(0, 60);
    if (b.dueDate !== undefined) update.dueDate = b.dueDate ? new Date(b.dueDate) : null;
    if (b.durationMinutes !== undefined) update.durationMinutes = clampInt(b.durationMinutes, 5, 600, 30);
    if (b.priority !== undefined) update.priority = normalizePriority(b.priority);
    if (b.goalId !== undefined) update.goalId = b.goalId || null;
    if (b.status !== undefined) {
      if (!['todo', 'done'].includes(b.status)) return res.status(400).json({ error: 'Invalid status.' });
      update.status = b.status;
      update.completedAt = b.status === 'done' ? new Date() : null;
    }
    const task = await PlannerTask.findOneAndUpdate(
      { _id: req.params.id, schoolId: school_id, studentId: student_id },
      update,
      { returnDocument: 'after' }
    );
    if (!task) return res.status(404).json({ error: 'Task not found.' });
    res.json({ task });
  } catch (err) {
    console.error('[planner.js] task update', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/tasks/:id', requireStudent, async (req, res) => {
  try {
    const r = await PlannerTask.deleteOne({
      _id: req.params.id,
      schoolId: req.session.school_id,
      studentId: req.session.student_id
    });
    if (!r.deletedCount) return res.status(404).json({ error: 'Task not found.' });
    res.json({ ok: true });
  } catch (err) {
    console.error('[planner.js] task delete', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Progress ----------

function buildGoalTaskMap(tasks) {
  const map = new Map();
  for (const t of tasks) {
    if (!t.goalId) continue;
    const k = String(t.goalId);
    if (!map.has(k)) map.set(k, { done: 0, total: 0 });
    const b = map.get(k);
    b.total++;
    if (t.status === 'done') b.done++;
  }
  return map;
}

// The student's own recorded value for a goal, read from the same data the rest
// of the planner uses. A mark that has not arrived is null, never a zero.
function goalCurrentValue(g, data, tasksByGoal) {
  if (g.type === 'subject_target') {
    const row = data.subjectRows.find(r => r.subjectId === String(g.subject));
    return row ? row.score : null;
  }
  if (g.type === 'semester_average' || g.type === 'yearly_average') {
    return data.evaluationAvg != null ? data.evaluationAvg : data.overallAvg;
  }
  const b = tasksByGoal.get(String(g._id));
  return b ? b.done : 0;
}

// Whether the mark a goal is judged against is final yet. A subject mark is
// final once a teacher enters it by hand, or once every contributing exam has
// been sat so its weights add up to the whole hundred; an average is final once
// every mark behind it is. Task-based goals are decided by the student's own
// ticks, so they are always "decided".
function goalDecided(g, data) {
  if (g.type === 'subject_target') {
    const row = data.subjectRows.find(r => r.subjectId === String(g.subject));
    return !!(row && row.decided);
  }
  if (g.type === 'semester_average' || g.type === 'yearly_average') {
    return !!data.evaluationDecided;
  }
  return true;
}

// A goal is achieved the moment the student's own numbers reach the target they
// set -- there is nothing to tick by hand. Only active goals are promoted (an
// archived goal stays archived, and an achieved goal is never undone here). A
// missing mark never counts as a value, and a goal resting on a mark that is not
// final yet is left active so it can wait for the official result.
async function autoAchieveGoals(data) {
  if (!data) return [];
  const tasksByGoal = buildGoalTaskMap(data.tasks);
  const reached = [];
  for (const g of data.goals) {
    if (g.status !== 'active' || g.targetValue == null || Number(g.targetValue) <= 0) continue;
    if (!goalDecided(g, data)) continue;
    const current = goalCurrentValue(g, data, tasksByGoal);
    if (current == null || Number(current) < Number(g.targetValue)) continue;
    const at = new Date();
    const r = await StudentGoal.updateOne(
      { _id: g._id, status: 'active' },
      { $set: { status: 'achieved' }, $push: { history: { status: 'achieved', at, note: 'Target reached automatically' } } }
    );
    if (r.modifiedCount) {
      g.status = 'achieved';
      g.history = [...(g.history || []), { status: 'achieved', at, note: 'Target reached automatically' }];
      reached.push(String(g._id));
    }
  }
  return reached;
}

// Deterministic progress: real current values against the target each goal was
// made for. No projection, no predicted score.
router.get('/progress', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const data = await buildStudentData({ schoolId: school_id, studentId: student_id });
    if (!data) return res.status(404).json({ error: 'Student not found.' });

    // Promote any goal whose target has been reached before reporting.
    await autoAchieveGoals(data);

    const goals = data.goals.filter(g => g.status === 'active' || g.status === 'achieved');
    const tasksByGoal = buildGoalTaskMap(data.tasks);

    const goalsOut = goals.map(g => {
      const current = goalCurrentValue(g, data, tasksByGoal);
      // The bar shows how close the student's recorded value is to their own
      // target (current / target), so a goal is shaded as soon as there is a
      // number to compare. No score is ever predicted -- it is their own figure
      // against their own target. `gap` is the net distance left (negative once
      // the target is passed, so a surplus can be shown honestly).
      let percent = null;
      if (g.targetValue != null && current != null && Number(g.targetValue) > 0) {
        percent = Math.max(0, Math.min(100, Math.round((Number(current) / Number(g.targetValue)) * 100)));
      }
      const gap = (g.targetValue != null && current != null)
        ? Math.round((Number(g.targetValue) - Number(current)) * 100) / 100
        : null;
      return { ...g, current, progressPercent: percent, gap, decided: goalDecided(g, data), tasks: tasksByGoal.get(String(g._id)) || { done: 0, total: 0 } };
    });

    const now = data.now.getTime();
    const todo = data.tasks.filter(t => t.status === 'todo');
    const overdue = todo.filter(t => t.dueDate && new Date(t.dueDate).getTime() < now).length;

    // Trends are only reported where both semesters exist, so a single mark is
    // never dressed up as a movement.
    const trends = data.subjectRows
      .filter(r => r.sem1 !== null && r.sem2 !== null)
      .map(r => ({ subjectId: r.subjectId, name: r.name, sem1: r.sem1, sem2: r.sem2, delta: roundDelta(r.sem2 - r.sem1) }));

    // Planning activity over the last four weeks, from real timestamps.
    const WEEKS = 4;
    const weekStart = new Date();
    weekStart.setHours(0, 0, 0, 0);
    weekStart.setDate(weekStart.getDate() - weekStart.getDay() - (WEEKS - 1) * 7);
    const buckets = Array.from({ length: WEEKS }, () => ({ created: 0, completed: 0 }));
    for (const t of data.tasks) {
      const c = t.createdAt ? new Date(t.createdAt) : null;
      if (c && c >= weekStart) {
        const idx = Math.min(WEEKS - 1, Math.floor((c - weekStart) / (7 * DAY_MS)));
        if (idx >= 0) buckets[idx].created++;
      }
      const d = t.completedAt ? new Date(t.completedAt) : null;
      if (d && d >= weekStart) {
        const idx = Math.min(WEEKS - 1, Math.floor((d - weekStart) / (7 * DAY_MS)));
        if (idx >= 0) buckets[idx].completed++;
      }
    }

    const goalOutcomes = {
      active: data.goals.filter(g => g.status === 'active').length,
      achieved: data.goals.filter(g => g.status === 'achieved').length,
      archived: data.goals.filter(g => g.status === 'archived').length
    };

    res.json({
      student: data.student,
      goals: goalsOut,
      tasks: {
        total: data.tasks.length,
        done: data.tasks.filter(t => t.status === 'done').length,
        todo: todo.length,
        overdue
      },
      academics: {
        hasResults: data.recordedCount > 0,
        recordedCount: data.recordedCount,
        overallAverage: data.overallAvg,
        evaluationAverage: data.evaluationAvg,
        passMark: data.passMark,
        subjects: data.subjectRows.map(r => ({ subjectId: r.subjectId, name: r.name, score: r.score, sem1: r.sem1, sem2: r.sem2 }))
      },
      trends,
      planningActivity: buckets,
      goalOutcomes,
      plans: {
        total: data.plans.filter(p => !p.archived).length,
        sessions: data.plans.reduce((a, p) => a + (p.items || []).length, 0),
        sessionsDone: data.plans.reduce((a, p) => a + (p.items || []).filter(i => i.done).length, 0)
      }
    });
  } catch (err) {
    console.error('[planner.js] progress', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Study plans ----------

function normalizeItems(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 200).map(it => ({
    title: String(it?.title || '').slice(0, 200),
    subject: String(it?.subject || '').slice(0, 60),
    dueDate: it?.dueDate ? new Date(it.dueDate) : null,
    startTime: timeStr(it?.startTime),
    endTime: timeStr(it?.endTime),
    durationMinutes: clampInt(it?.durationMinutes, 5, 600, 30),
    done: !!it?.done
  })).filter(it => it.title);
}

function planSummary(plan) {
  const items = plan.items || [];
  const done = items.filter(i => i.done).length;
  const next = items.filter(i => !i.done && i.dueDate).sort((a, b) => {
    const byDate = new Date(a.dueDate) - new Date(b.dueDate);
    return byDate !== 0 ? byDate : String(a.startTime || '').localeCompare(String(b.startTime || ''));
  })[0] || null;
  return {
    itemCount: items.length,
    doneCount: done,
    percent: items.length ? Math.round((done / items.length) * 100) : 0,
    nextSession: next
      ? { title: next.title, dueDate: next.dueDate, startTime: next.startTime || '', endTime: next.endTime || '', durationMinutes: next.durationMinutes }
      : null
  };
}

router.get('/plans', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const filter = { schoolId: school_id, studentId: student_id };
    if (req.query.archived !== 'true') filter.archived = false;
    const plans = await StudyPlan.find(filter)
      .sort({ createdAt: -1 })
      .select('title subjects days difficulty status error items goalId source notes startDate endDate archived createdAt html')
      .lean();
    res.json({ plans: plans.map(p => ({ ...p, summary: planSummary(p) })) });
  } catch (err) {
    console.error('[planner.js] plans list', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/plans', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  const b = req.body || {};
  try {
    if (!b.title || !String(b.title).trim()) return res.status(400).json({ error: 'A plan needs a title.' });
    const items = normalizeItems(b.items);
    const title = String(b.title).trim().slice(0, 200);
    const plan = await StudyPlan.create({
      schoolId: school_id,
      studentId: student_id,
      title,
      subjects: [...new Set(items.map(i => i.subject).filter(Boolean))].map(s => ({ name: s })),
      days: clampInt(b.days, 1, 120, 7),
      difficulty: ['easy', 'medium', 'hard'].includes(b.difficulty) ? b.difficulty : 'medium',
      notes: String(b.notes || '').slice(0, 2000),
      startDate: b.startDate ? new Date(b.startDate) : null,
      endDate: b.endDate ? new Date(b.endDate) : null,
      items,
      html: items.length ? itemsToHtml(title, items) : '',
      goalId: b.goalId || null,
      source: 'manual',
      status: 'ready'
    });
    res.json({ plan });
  } catch (err) {
    console.error('[planner.js] plan create', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

router.patch('/plans/:id', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  const b = req.body || {};
  try {
    const plan = await StudyPlan.findOne({ _id: req.params.id, schoolId: school_id, studentId: student_id });
    if (!plan) return res.status(404).json({ error: 'Plan not found.' });
    if (b.title !== undefined) {
      if (!String(b.title).trim()) return res.status(400).json({ error: 'A plan needs a title.' });
      plan.title = String(b.title).trim().slice(0, 200);
    }
    if (b.notes !== undefined) plan.notes = String(b.notes).slice(0, 2000);
    if (b.days !== undefined) plan.days = clampInt(b.days, 1, 120, plan.days);
    if (b.difficulty !== undefined && ['easy', 'medium', 'hard'].includes(b.difficulty)) plan.difficulty = b.difficulty;
    if (b.startDate !== undefined) plan.startDate = b.startDate ? new Date(b.startDate) : null;
    if (b.endDate !== undefined) plan.endDate = b.endDate ? new Date(b.endDate) : null;
    if (b.goalId !== undefined) plan.goalId = b.goalId || null;
    if (b.items !== undefined) {
      plan.items = normalizeItems(b.items);
      plan.subjects = [...new Set(plan.items.map(i => i.subject).filter(Boolean))].map(s => ({ name: s }));
      plan.html = plan.items.length ? itemsToHtml(plan.title, plan.items) : '';
    }
    await plan.save();
    res.json({ plan });
  } catch (err) {
    console.error('[planner.js] plan update', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/plans/:id', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const r = await StudyPlan.deleteOne({ _id: req.params.id, schoolId: school_id, studentId: student_id });
    if (!r.deletedCount) return res.status(404).json({ error: 'Plan not found.' });
    await PlannerTask.updateMany({ schoolId: school_id, studentId: student_id, planId: req.params.id }, { planId: null });
    res.json({ ok: true });
  } catch (err) {
    console.error('[planner.js] plan delete', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// Duplicate a plan, resetting the ticked items so the copy starts clean.
router.post('/plans/:id/duplicate', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const plan = await StudyPlan.findOne({ _id: req.params.id, schoolId: school_id, studentId: student_id }).lean();
    if (!plan) return res.status(404).json({ error: 'Plan not found.' });
    const copy = await StudyPlan.create({
      schoolId: school_id,
      studentId: student_id,
      title: `${plan.title} (copy)`.slice(0, 200),
      subjects: plan.subjects,
      days: plan.days,
      difficulty: plan.difficulty,
      notes: plan.notes,
      items: (plan.items || []).map(i => ({ ...i, _id: undefined, done: false })),
      html: plan.html,
      goalId: plan.goalId,
      source: 'manual',
      status: 'ready'
    });
    res.json({ plan: copy });
  } catch (err) {
    console.error('[planner.js] plan duplicate', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/plans/:id/archive', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const plan = await StudyPlan.findOneAndUpdate(
      { _id: req.params.id, schoolId: school_id, studentId: student_id },
      { archived: req.body?.archived !== false },
      { returnDocument: 'after' }
    );
    if (!plan) return res.status(404).json({ error: 'Plan not found.' });
    res.json({ plan });
  } catch (err) {
    console.error('[planner.js] plan archive', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// Add a session to an existing plan.
router.post('/plans/:id/sessions', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  const b = req.body || {};
  try {
    if (!b.title || !String(b.title).trim()) return res.status(400).json({ error: 'A session needs a title.' });
    const plan = await StudyPlan.findOne({ _id: req.params.id, schoolId: school_id, studentId: student_id });
    if (!plan) return res.status(404).json({ error: 'Plan not found.' });
    plan.items.push({
      title: String(b.title).trim().slice(0, 200),
      subject: String(b.subject || '').slice(0, 60),
      dueDate: b.dueDate ? new Date(b.dueDate) : null,
      startTime: timeStr(b.startTime),
      endTime: timeStr(b.endTime),
      durationMinutes: clampInt(b.durationMinutes, 5, 600, 30),
      done: false
    });
    await plan.save();
    res.json({ plan });
  } catch (err) {
    console.error('[planner.js] plan session add', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// Move or retitle a single session, with its done flag.
router.patch('/plans/:id/sessions/:index', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  const b = req.body || {};
  try {
    const plan = await StudyPlan.findOne({ _id: req.params.id, schoolId: school_id, studentId: student_id });
    if (!plan) return res.status(404).json({ error: 'Plan not found.' });
    const index = Number(req.params.index);
    if (!Number.isInteger(index) || index < 0 || index >= plan.items.length) {
      return res.status(400).json({ error: 'Unknown plan item.' });
    }
    const item = plan.items[index];
    if (b.title !== undefined && String(b.title).trim()) item.title = String(b.title).trim().slice(0, 200);
    if (b.subject !== undefined) item.subject = String(b.subject).slice(0, 60);
    if (b.dueDate !== undefined) item.dueDate = b.dueDate ? new Date(b.dueDate) : null;
    if (b.startTime !== undefined) item.startTime = timeStr(b.startTime);
    if (b.endTime !== undefined) item.endTime = timeStr(b.endTime);
    if (b.durationMinutes !== undefined) item.durationMinutes = clampInt(b.durationMinutes, 5, 600, item.durationMinutes);
    if (b.done !== undefined) item.done = !!b.done;
    await plan.save();
    res.json({ plan });
  } catch (err) {
    console.error('[planner.js] plan session update', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Structured plan items ----------

// Toggle a generated plan's item. Only the student's own plans are reachable.
router.patch('/plans/:id/items', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const plan = await StudyPlan.findOne({ _id: req.params.id, schoolId: school_id, studentId: student_id });
    if (!plan) return res.status(404).json({ error: 'Plan not found.' });
    const index = Number(req.body?.index);
    if (!Number.isInteger(index) || index < 0 || index >= plan.items.length) {
      return res.status(400).json({ error: 'Unknown plan item.' });
    }
    plan.items[index].done = req.body?.done !== false;
    await plan.save();
    res.json({ plan });
  } catch (err) {
    console.error('[planner.js] plan item', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Calendar ----------

// A single read-only view of everything the student has coming up: official exam
// days and school events (from records they cannot edit here) plus their own
// tasks, goal deadlines and planned sessions. Nothing is stored twice -- exams
// and events are read straight from their own collections.
router.get('/calendar', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const student = await Student.findOne({ schoolId: school_id, studentId: student_id }).lean();
    if (!student) return res.status(404).json({ error: 'Student not found.' });

    const now = new Date();
    const from = eventDate(req.query.from) || new Date(now.getFullYear(), now.getMonth(), 1);
    const to = eventDate(req.query.to) || new Date(from.getTime() + 45 * DAY_MS);
    const fromDay = new Date(from.getFullYear(), from.getMonth(), from.getDate());
    const toDay = new Date(to.getFullYear(), to.getMonth(), to.getDate(), 23, 59, 59, 999);

    const [exams, events, tasks, goals, plans] = await Promise.all([
      ExamSchedule.find({ schoolId: school_id, gradeLevel: student.grade, date: { $gte: fromDay, $lte: toDay } }).sort({ date: 1 }).lean(),
      SchoolEvent.find({
        schoolId: school_id,
        status: 'published',
        date: { $lte: ymd(toDay) },
        endDate: { $gte: ymd(fromDay) },
        $and: [eventService.studentAudienceQuery(student)]
      }).sort({ date: 1 }).lean(),
      PlannerTask.find({ schoolId: school_id, studentId: student_id, dueDate: { $gte: fromDay, $lte: toDay } }).sort({ dueDate: 1 }).lean(),
      StudentGoal.find({ schoolId: school_id, studentId: student_id, deadline: { $gte: fromDay, $lte: toDay }, status: { $ne: 'archived' } }).lean(),
      StudyPlan.find({ schoolId: school_id, studentId: student_id, archived: false }).lean()
    ]);

    const out = [];
    for (const e of exams) {
      out.push({
        id: `exam:${e._id}`, kind: 'exam', title: e.title || 'Exam', subject: e.subject || '',
        date: e.date, time: e.startTime || '', location: e.room || '', portion: [e.portionStart, e.portionEnd].filter(Boolean).join(' – '),
        official: true
      });
    }
    for (const e of events) {
      out.push({
        id: `event:${e._id}`, kind: 'event', title: e.title || 'School event', subject: '',
        date: new Date(`${e.date}T00:00:00`), time: e.time || '', location: e.location || '', category: e.category || 'general',
        endDate: e.endDate || e.date, allDay: !!e.allDay,
        official: true
      });
    }
    for (const t of tasks) {
      out.push({
        id: `task:${t._id}`, kind: 'task', title: t.title, subject: t.subject || '',
        date: t.dueDate, time: '', priority: t.priority || 'medium', done: t.status === 'done', official: false, refId: String(t._id)
      });
    }
    for (const g of goals) {
      out.push({
        id: `goal:${g._id}`, kind: 'goal', title: `Goal: ${g.title}`, subject: g.subject || '',
        date: g.deadline, time: '', priority: g.priority || 'medium', official: false, refId: String(g._id)
      });
    }
    for (const p of plans) {
      (p.items || []).forEach((it, i) => {
        const d = eventDate(it.dueDate);
        if (!d || d < fromDay || d > toDay) return;
        out.push({
          id: `session:${p._id}:${i}`, kind: 'session', title: it.title, subject: it.subject || '',
          date: d, time: it.startTime || '', endTime: it.endTime || '', durationMinutes: it.durationMinutes,
          done: !!it.done, official: false,
          planId: String(p._id), planTitle: p.title, index: i
        });
      });
    }

    out.sort((a, b) => new Date(a.date) - new Date(b.date));
    res.json({ from: fromDay, to: toDay, events: out });
  } catch (err) {
    console.error('[planner.js] calendar', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Reflections ----------

router.get('/reflections', requireStudent, async (req, res) => {
  try {
    const reflections = await PlannerReflection.find({
      schoolId: req.session.school_id,
      studentId: req.session.student_id
    }).sort({ createdAt: -1 }).limit(50).lean();
    res.json({ reflections });
  } catch (err) {
    console.error('[planner.js] reflections list', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/reflections', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  const b = req.body || {};
  try {
    const content = String(b.content || '').trim();
    if (!content) return res.status(400).json({ error: 'Write a little before saving.' });
    const reflection = await PlannerReflection.create({
      schoolId: school_id,
      studentId: student_id,
      area: String(b.area || 'general').slice(0, 60),
      content: content.slice(0, 4000)
    });
    res.json({ reflection });
  } catch (err) {
    console.error('[planner.js] reflection create', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/reflections/:id', requireStudent, async (req, res) => {
  try {
    const r = await PlannerReflection.deleteOne({
      _id: req.params.id,
      schoolId: req.session.school_id,
      studentId: req.session.student_id
    });
    if (!r.deletedCount) return res.status(404).json({ error: 'Reflection not found.' });
    res.json({ ok: true });
  } catch (err) {
    console.error('[planner.js] reflection delete', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
