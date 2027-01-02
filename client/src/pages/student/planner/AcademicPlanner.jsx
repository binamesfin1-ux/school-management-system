import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import api from '../../../api';
import Icon from '../../../components/Icon';
import { ErrorState } from '../../../components/ui/States';
import {
  SECTIONS, Toasts, addDays, startOfDay
} from './shared';
import Overview from './Overview';
import Marks from './Marks';
import Goals from './Goals';
import Tasks from './Tasks';
import Plans from './Plans';
import Calendar from './Calendar';
import Progress from './Progress';
import { GoalModal, TaskModal, PlanModal, GoalDetail } from './modals';
import './planner.css';

let toastSeq = 0;

export default function AcademicPlanner() {
  const [section, setSection] = useState('overview');

  const [recs, setRecs] = useState([]);
  const [summary, setSummary] = useState(null);
  const [recLoading, setRecLoading] = useState(true);
  const [recError, setRecError] = useState('');
  const [explanations, setExplanations] = useState({});
  const [explaining, setExplaining] = useState('');
  const [acceptFor, setAcceptFor] = useState(null);
  const [acceptOpts, setAcceptOpts] = useState({ createGoal: true, createTasks: true, createPlan: false, title: '' });
  const [busyKey, setBusyKey] = useState('');

  const [goals, setGoals] = useState([]);
  const [goalsLoading, setGoalsLoading] = useState(false);
  const [tasks, setTasks] = useState([]);
  const [tasksLoading, setTasksLoading] = useState(false);
  const [plans, setPlans] = useState([]);
  const [plansLoading, setPlansLoading] = useState(false);
  const [activePlanId, setActivePlanId] = useState(null);
  const [progress, setProgress] = useState(null);
  const [progressLoading, setProgressLoading] = useState(false);
  const [reflections, setReflections] = useState([]);

  const [calendarEvents, setCalendarEvents] = useState([]);
  const [calendarLoading, setCalendarLoading] = useState(false);

  const [detailGoal, setDetailGoal] = useState({ open: false, loading: false, data: null });
  const [goalModal, setGoalModal] = useState({ open: false, mode: 'create', goal: null });
  const [taskModal, setTaskModal] = useState({ open: false, task: null });
  const [planModal, setPlanModal] = useState({ open: false, plan: null });
  const [busy, setBusy] = useState('');
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState('');
  const [aiModel, setAiModel] = useState('');

  const [toasts, setToasts] = useState([]);
  const pollRef = useRef(null);

  const notify = useCallback((message, type = 'success') => {
    const id = ++toastSeq;
    setToasts(prev => [...prev, { id, message, type }]);
    setTimeout(() => setToasts(prev => prev.filter(t => t.id !== id)), 3600);
  }, []);

  /* ------------------------------------------------------------- loaders */
  const loadRecs = useCallback(async () => {
    setRecLoading(true);
    setRecError('');
    try {
      const res = await api.get('/planner/recommendations');
      setRecs(res.data.recommendations || []);
      setSummary(res.data.summary || null);
    } catch (e) {
      setRecError(e.response?.data?.error || 'Could not load recommendations.');
    }
    setRecLoading(false);
  }, []);

  const loadGoals = useCallback(async () => {
    setGoalsLoading(true);
    try {
      const res = await api.get('/planner/goals');
      setGoals(res.data.goals || []);
    } catch { notify('Could not load your goals.', 'error'); }
    setGoalsLoading(false);
  }, [notify]);

  const loadTasks = useCallback(async () => {
    setTasksLoading(true);
    try {
      const res = await api.get('/planner/tasks');
      setTasks(res.data.tasks || []);
    } catch { notify('Could not load your tasks.', 'error'); }
    setTasksLoading(false);
  }, [notify]);

  const loadPlans = useCallback(async (silent = false) => {
    if (!silent) setPlansLoading(true);
    try {
      const res = await api.get('/planner/plans', silent ? { silent: true } : undefined);
      const list = res.data.plans || [];
      setPlans(list);
      setActivePlanId(prev => {
        if (prev && list.some(p => p._id === prev)) return prev;
        return list[0]?._id || null;
      });
    } catch { if (!silent) notify('Could not load your study plans.', 'error'); }
    if (!silent) setPlansLoading(false);
  }, [notify]);

  const loadProgress = useCallback(async () => {
    setProgressLoading(true);
    try {
      const res = await api.get('/planner/progress');
      setProgress(res.data);
    } catch { /* surfaced elsewhere */ }
    setProgressLoading(false);
  }, []);

  const loadReflections = useCallback(async () => {
    try {
      const res = await api.get('/planner/reflections');
      setReflections(res.data.reflections || []);
    } catch { /* surfaced elsewhere */ }
  }, []);

  const loadCalendar = useCallback(async (from, to) => {
    setCalendarLoading(true);
    try {
      const res = await api.get('/planner/calendar', {
        params: { from: from.toISOString(), to: to.toISOString() },
      });
      setCalendarEvents(res.data.events || []);
    } catch { /* surfaced elsewhere */ }
    setCalendarLoading(false);
  }, []);

  useEffect(() => {
    loadRecs();
    loadGoals();
    loadTasks();
    loadPlans();
    loadProgress();
    loadReflections();
    const now = startOfDay(new Date());
    loadCalendar(now, addDays(now, 60));
  }, [loadRecs, loadGoals, loadTasks, loadPlans, loadProgress, loadReflections, loadCalendar]);

  // While any plan is still being generated, keep checking until it is ready.
  useEffect(() => {
    const pending = plans.some(p => p.status === 'generating');
    if (!pending) { if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; } return undefined; }
    if (pollRef.current) return undefined;
    pollRef.current = setInterval(() => { loadPlans(true); }, 2500);
    return () => { if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; } };
  }, [plans, loadPlans]);

  const subjects = progress?.academics?.subjects || [];
  const progressGoals = progress?.goals || [];
  const activePlan = useMemo(() => plans.find(p => p._id === activePlanId) || null, [plans, activePlanId]);

  const refreshPlanner = useCallback(() => {
    loadGoals(); loadTasks(); loadPlans(); loadProgress(); loadRecs();
  }, [loadGoals, loadTasks, loadPlans, loadProgress, loadRecs]);

  /* ---------------------------------------------------- recommendations */
  const explain = async (key) => {
    if (explanations[key]) {
      setExplanations(prev => { const n = { ...prev }; delete n[key]; return n; });
      return;
    }
    setExplaining(key);
    try {
      const res = await api.post(`/planner/recommendations/${encodeURIComponent(key)}/explain`);
      setExplanations(prev => ({ ...prev, [key]: res.data.explanation || '' }));
    } catch {
      setExplanations(prev => ({ ...prev, [key]: 'Could not load an explanation right now.' }));
    }
    setExplaining('');
  };

  const dismiss = async (key) => {
    setBusyKey(key);
    try {
      await api.post(`/planner/recommendations/${encodeURIComponent(key)}/dismiss`, {});
      setRecs(prev => prev.filter(r => r.key !== key));
      notify('Dismissed. It can come back if your situation changes.');
    } catch { notify('Could not dismiss right now.', 'error'); }
    setBusyKey('');
  };

  const startAccept = (rec) => {
    setAcceptFor(rec.key);
    setAcceptOpts({
      createGoal: !!rec.suggestedGoal,
      createTasks: (rec.suggestedTasks || []).length > 0,
      createPlan: false,
      title: rec.suggestedGoal ? rec.suggestedGoal.title : rec.title,
    });
  };

  const confirmAccept = async (rec) => {
    setBusyKey(rec.key);
    try {
      await api.post(`/planner/recommendations/${encodeURIComponent(rec.key)}/accept`, {
        createGoal: acceptOpts.createGoal,
        createTasks: acceptOpts.createTasks,
        createPlan: acceptOpts.createPlan,
        title: acceptOpts.title,
      });
      setRecs(prev => prev.filter(r => r.key !== rec.key));
      setAcceptFor(null);
      refreshPlanner();
      notify('Added to your planner.');
    } catch (e) {
      notify(e.response?.data?.error || 'Could not accept this recommendation.', 'error');
    }
    setBusyKey('');
  };

  const recState = { busyKey, explaining, acceptFor, explanations, acceptOpts };
  const recHandlers = {
    onExplain: explain,
    onDismiss: dismiss,
    onAcceptStart: startAccept,
    onAcceptChange: (patch) => setAcceptOpts(o => ({ ...o, ...patch })),
    onAcceptCancel: () => setAcceptFor(null),
    onAcceptConfirm: confirmAccept,
  };

  /* --------------------------------------------------------------- goals */
  const openGoalDetail = async (id) => {
    setDetailGoal({ open: true, loading: true, data: null });
    try {
      const res = await api.get(`/planner/goals/${id}`);
      const pg = progressGoals.find(g => String(g._id) === String(id)) || {};
      setDetailGoal({ open: true, loading: false, data: { ...res.data, goal: { ...res.data.goal, ...pg } } });
    } catch {
      setDetailGoal({ open: true, loading: false, data: null });
    }
  };

  const submitGoal = async (payload) => {
    setBusy('goal');
    try {
      if (goalModal.mode === 'edit' && goalModal.goal?._id) {
        await api.patch(`/planner/goals/${goalModal.goal._id}`, payload);
        notify('Goal updated.');
      } else {
        await api.post('/planner/goals', payload);
        notify('Goal created.');
      }
      setGoalModal({ open: false, mode: 'create', goal: null });
      refreshPlanner();
      if (detailGoal.open && goalModal.goal?._id) openGoalDetail(goalModal.goal._id);
    } catch (e) {
      notify(e.response?.data?.error || 'Could not save the goal.', 'error');
    }
    setBusy('');
  };

  const setGoalStatus = async (id, status) => {
    setBusy('goal-status');
    try {
      await api.patch(`/planner/goals/${id}`, { status });
      refreshPlanner();
      if (detailGoal.open && detailGoal.data?.goal?._id === id) openGoalDetail(id);
      notify('Goal updated.');
    } catch { notify('Could not update the goal.', 'error'); }
    setBusy('');
  };

  const deleteGoal = async (id) => {
    if (!window.confirm('Delete this goal? Its tasks stay on your planner.')) return;
    setBusy('goal-delete');
    try {
      await api.delete(`/planner/goals/${id}`);
      setDetailGoal({ open: false, loading: false, data: null });
      refreshPlanner();
      notify('Goal deleted.');
    } catch { notify('Could not delete the goal.', 'error'); }
    setBusy('');
  };

  const saveMarks = useCallback(async (entries) => {
    setBusy('mark');
    try {
      for (const entry of entries) {
        if (entry.id) await api.patch(`/planner/goals/${entry.id}`, entry.payload);
        else await api.post('/planner/goals', entry.payload);
      }
      await loadGoals();
      await loadProgress();
      notify(entries.length === 1 ? 'Mark target saved.' : 'Mark targets saved.');
      setBusy('');
      return true;
    } catch (e) {
      await loadGoals();
      await loadProgress();
      notify(e.response?.data?.error || 'Could not save the mark targets.', 'error');
      setBusy('');
      return false;
    }
  }, [loadGoals, loadProgress, notify]);

  /* --------------------------------------------------------------- tasks */
  const submitTask = async (payload) => {
    setBusy('task');
    try {
      if (taskModal.task?._id) {
        await api.patch(`/planner/tasks/${taskModal.task._id}`, payload);
        notify('Task updated.');
      } else {
        await api.post('/planner/tasks', payload);
        notify('Task added.');
      }
      setTaskModal({ open: false, task: null });
      loadTasks(); loadProgress();
      loadCalendar(startOfDay(new Date()), addDays(startOfDay(new Date()), 60));
    } catch (e) {
      notify(e.response?.data?.error || 'Could not save the task.', 'error');
    }
    setBusy('');
  };

  const toggleTask = async (task) => {
    const next = task.status === 'done' ? 'todo' : 'done';
    setTasks(prev => prev.map(t => t._id === task._id ? { ...t, status: next } : t));
    try {
      await api.patch(`/planner/tasks/${task._id}`, { status: next });
      loadProgress();
    } catch {
      loadTasks();
      notify('Could not update the task.', 'error');
    }
  };

  const deleteTask = async (task) => {
    if (!window.confirm('Delete this task?')) return;
    try {
      await api.delete(`/planner/tasks/${task._id}`);
      setTasks(prev => prev.filter(t => t._id !== task._id));
      loadProgress();
      notify('Task deleted.');
    } catch { notify('Could not delete the task.', 'error'); }
  };

  const snoozeTask = async (task) => {
    const base = task.dueDate ? startOfDay(task.dueDate) : startOfDay(new Date());
    const due = addDays(base, 1);
    try {
      await api.patch(`/planner/tasks/${task._id}`, { dueDate: due.toISOString() });
      loadTasks();
      loadCalendar(startOfDay(new Date()), addDays(startOfDay(new Date()), 60));
      notify('Pushed to tomorrow.');
    } catch { notify('Could not reschedule the task.', 'error'); }
  };

  /* --------------------------------------------------------------- plans */
  const submitPlan = async (payload) => {
    setBusy('plan');
    try {
      if (planModal.plan?._id) {
        await api.patch(`/planner/plans/${planModal.plan._id}`, payload);
        notify('Plan updated.');
      } else {
        const res = await api.post('/planner/plans', payload);
        setActivePlanId(res.data.plan?._id || null);
        notify('Plan created.');
      }
      setPlanModal({ open: false, plan: null });
      loadPlans(); loadProgress();
      loadCalendar(startOfDay(new Date()), addDays(startOfDay(new Date()), 60));
    } catch (e) {
      notify(e.response?.data?.error || 'Could not save the plan.', 'error');
    }
    setBusy('');
  };

  const duplicatePlan = async (plan) => {
    try {
      await api.post(`/planner/plans/${plan._id}/duplicate`);
      loadPlans();
      notify('Plan duplicated.');
    } catch { notify('Could not duplicate the plan.', 'error'); }
  };

  const archivePlan = async (plan) => {
    try {
      await api.post(`/planner/plans/${plan._id}/archive`, { archived: !plan.archived });
      loadPlans();
      notify(plan.archived ? 'Plan restored.' : 'Plan archived.');
    } catch { notify('Could not archive the plan.', 'error'); }
  };

  const deletePlan = async (plan) => {
    if (!window.confirm('Delete this study plan? This cannot be undone.')) return;
    try {
      await api.delete(`/planner/plans/${plan._id}`);
      loadPlans(); loadProgress();
      notify('Plan deleted.');
    } catch { notify('Could not delete the plan.', 'error'); }
  };

  const toggleSession = async (planId, index, done) => {
    setPlans(prev => prev.map(p => p._id === planId
      ? { ...p, items: p.items.map((it, i) => i === index ? { ...it, done } : it) }
      : p));
    try {
      await api.patch(`/planner/plans/${planId}/sessions/${index}`, { done });
      loadPlans(); loadProgress();
    } catch {
      loadPlans();
      notify('Could not update the session.', 'error');
    }
  };

  const addSession = async (planId, session) => {
    try {
      await api.post(`/planner/plans/${planId}/sessions`, session);
      loadPlans(); loadProgress();
      notify('Session added.');
    } catch (e) { notify(e.response?.data?.error || 'Could not add the session.', 'error'); }
  };

  const generateAiPlan = async (payload) => {
    setGenerating(true);
    setGenError('');
    try {
      const res = await api.post('/study-planner/generate', { ...payload, model: payload.model || aiModel || undefined });
      setActivePlanId(res.data.planId);
      await loadPlans();
      notify('Generation started. BnexusAI is drafting your sessions.');
    } catch (e) {
      setGenError(e.response?.data?.error || 'Could not start generation. Please try again.');
    }
    setGenerating(false);
  };

  /* ---------------------------------------------------------- reflections */
  const addReflection = async (payload) => {
    try {
      const res = await api.post('/planner/reflections', payload);
      setReflections(prev => [res.data.reflection, ...prev]);
      notify('Reflection saved.');
      return true;
    } catch (e) {
      notify(e.response?.data?.error || 'Could not save the reflection.', 'error');
      return false;
    }
  };

  const removeReflection = async (id) => {
    try {
      await api.delete(`/planner/reflections/${id}`);
      setReflections(prev => prev.filter(r => r._id !== id));
    } catch { notify('Could not delete the reflection.', 'error'); }
  };

  /* -------------------------------------------------------------- render */
  const navCounts = {
    goals: goals.filter(g => g.status === 'active').length,
    marks: goals.filter(g => g.type === 'subject_target').length,
    tasks: tasks.filter(t => t.status === 'todo').length,
    plans: plans.length,
  };

  const student = progress?.student;

  if (recError && !summary && !recLoading) {
    return (
      <div className="page fade-in">
        <ErrorState title="The planner could not load" message={recError} onRetry={() => { loadRecs(); refreshPlanner(); }} />
      </div>
    );
  }

  return (
    <div className="page fade-in">
      <div className="ap">
        <header className="ap-head">
          <div className="ap-head-main">
            <div className="ap-kicker"><Icon name="sparkles" size={14} /> Academic Planner</div>
            <h1 className="ap-title">Your plan for what comes next</h1>
            <p className="ap-sub">
              Set goals, break them into tasks and sessions, keep an eye on the calendar, and review what is
              really happening — measured, never predicted.
            </p>
            <div className="ap-head-chips">
              {student && <span className="ap-chip"><Icon name="grad" size={14} /> Grade <strong>{student.grade}{student.section ? ` · ${student.section}` : ''}</strong></span>}
              {student?.academicYear && <span className="ap-chip"><Icon name="calendar" size={14} /> <strong>{student.academicYear}</strong></span>}
              {summary && <span className="ap-chip"><Icon name="award" size={14} /> Pass mark <strong>{summary.passMark}</strong></span>}
              {summary && <span className="ap-chip"><Icon name="trend" size={14} /> Average <strong>{summary.overallAverage ?? '—'}</strong></span>}
            </div>
          </div>
          <div className="ap-head-actions">
            <button type="button" className="btn btn-primary" onClick={() => setGoalModal({ open: true, mode: 'create', goal: null })}>
              <Icon name="plus" size={15} /> New goal
            </button>
            <button type="button" className="btn btn-outline" onClick={() => setPlanModal({ open: true, plan: null })}>
              <Icon name="bookOpen" size={15} /> New study plan
            </button>
          </div>
        </header>

        <nav className="ap-nav" aria-label="Planner sections">
          {SECTIONS.map(s => (
            <button
              key={s.key}
              type="button"
              className={`ap-nav-item${section === s.key ? ' active' : ''}`}
              onClick={() => setSection(s.key)}
              aria-current={section === s.key ? 'page' : undefined}
            >
              <Icon name={s.icon} size={16} />
              {s.label}
              {navCounts[s.key] > 0 && <span className="ap-nav-count">{navCounts[s.key]}</span>}
            </button>
          ))}
        </nav>

        {section === 'overview' && (
          <Overview
            summary={summary}
            recs={recs}
            recLoading={recLoading}
            recError={recError}
            recState={recState}
            recHandlers={recHandlers}
            goals={goals}
            tasks={tasks}
            plans={plans}
            subjects={subjects}
            calendarEvents={calendarEvents}
            progressGoals={progressGoals}
            onOpenGoal={openGoalDetail}
            onToggleTask={toggleTask}
            onNewTask={() => setTaskModal({ open: true, task: null })}
            onNewPlan={() => setPlanModal({ open: true, plan: null })}
            onGoTo={setSection}
          />
        )}

        {section === 'goals' && (
          <Goals
            goals={goals}
            loading={goalsLoading}
            subjects={subjects}
            progressGoals={progressGoals}
            onNew={() => setGoalModal({ open: true, mode: 'create', goal: null })}
            onOpen={openGoalDetail}
          />
        )}

        {section === 'marks' && (
          <Marks
            subjects={subjects}
            passMark={progress?.academics?.passMark}
            goals={goals}
            progressGoals={progressGoals}
            loading={progressLoading || goalsLoading}
            onSave={saveMarks}
          />
        )}

        {section === 'tasks' && (
          <Tasks
            tasks={tasks}
            loading={tasksLoading}
            goals={goals}
            subjects={subjects}
            onNew={() => setTaskModal({ open: true, task: null })}
            onToggle={toggleTask}
            onEdit={(t) => setTaskModal({ open: true, task: t })}
            onDelete={deleteTask}
            onSnooze={snoozeTask}
          />
        )}

        {section === 'plans' && (
          <Plans
            plans={plans}
            loading={plansLoading}
            activeId={activePlanId}
            active={activePlan}
            onSelect={setActivePlanId}
            subjects={subjects}
            onNew={() => setPlanModal({ open: true, plan: null })}
            onEdit={(p) => setPlanModal({ open: true, plan: p })}
            onDuplicate={duplicatePlan}
            onArchive={archivePlan}
            onDelete={deletePlan}
            onToggleSession={toggleSession}
            onAddSession={addSession}
            onGenerate={generateAiPlan}
            generating={generating}
            genError={genError}
            model={aiModel}
            onModelChange={setAiModel}
          />
        )}

        {section === 'calendar' && (
          <Calendar
            events={calendarEvents}
            loading={calendarLoading}
            onRequestRange={loadCalendar}
            onNewTask={() => setTaskModal({ open: true, task: null })}
          />
        )}

        {section === 'progress' && (
          <Progress
            progress={progress}
            loading={progressLoading}
            reflections={reflections}
            onAddReflection={addReflection}
            onRemoveReflection={removeReflection}
            onNewGoal={() => setGoalModal({ open: true, mode: 'create', goal: null })}
          />
        )}

        <GoalModal
          open={goalModal.open}
          mode={goalModal.mode}
          initial={goalModal.goal}
          subjects={subjects}
          busy={busy === 'goal'}
          onClose={() => setGoalModal({ open: false, mode: 'create', goal: null })}
          onSubmit={submitGoal}
        />

        <TaskModal
          open={taskModal.open}
          task={taskModal.task}
          goals={goals.filter(g => g.status !== 'archived')}
          subjects={subjects}
          busy={busy === 'task'}
          onClose={() => setTaskModal({ open: false, task: null })}
          onSubmit={submitTask}
        />

        <PlanModal
          open={planModal.open}
          plan={planModal.plan}
          goals={goals.filter(g => g.status !== 'archived')}
          busy={busy === 'plan'}
          onClose={() => setPlanModal({ open: false, plan: null })}
          onSubmit={submitPlan}
        />

        <GoalDetail
          open={detailGoal.open}
          detail={detailGoal.data}
          loading={detailGoal.loading}
          subjects={subjects}
          busy={busy.startsWith('goal')}
          onClose={() => setDetailGoal({ open: false, loading: false, data: null })}
          onEdit={() => setGoalModal({ open: true, mode: 'edit', goal: detailGoal.data?.goal })}
          onStatus={(status) => setGoalStatus(detailGoal.data?.goal?._id, status)}
          onDelete={() => deleteGoal(detailGoal.data?.goal?._id)}
        />

        <Toasts items={toasts} />
      </div>
    </div>
  );
}
