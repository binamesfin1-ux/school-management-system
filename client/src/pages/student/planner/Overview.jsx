import Icon from '../../../components/Icon';
import Markdown from '../../../components/studio/Markdown';
import { Spinner } from '../../../components/ui/States';
import {
  Bar, EVENT_META, PriorityPill, StatCard, SectionEmpty,
  relativeDay, goalSubjectName, startOfDay, sameDay, goalPercent
} from './shared';

const EVIDENCE = {
  data: { label: 'Based on your results', tone: 'blue' },
  exam: { label: 'Based on upcoming exams', tone: 'amber' },
  goal: { label: 'Based on your goals', tone: 'green' },
  starter: { label: 'Starting point — no results yet', tone: 'violet' },
};

function EvidencePill({ ev }) {
  const meta = EVIDENCE[ev] || EVIDENCE.starter;
  return <span className={`ap-pill ap-pill-${meta.tone === 'violet' ? 'active' : meta.tone === 'green' ? 'achieved' : meta.tone}`}>{meta.label}</span>;
}

function Recommendation({ rec, state, onExplain, onDismiss, onAcceptStart, onAcceptChange, onAcceptCancel, onAcceptConfirm }) {
  const busy = state.busyKey === rec.key;
  const explaining = state.explaining === rec.key;
  const open = state.acceptFor === rec.key;
  const explanation = state.explanations[rec.key];

  return (
    <div className="ap-rec">
      <div className="ap-rec-head">
        <div className="ap-rec-title">{rec.title}</div>
        <EvidencePill ev={rec.evidence} />
      </div>
      <p className="ap-rec-reason">{rec.reason}</p>
      {rec.limitedEvidence && (
        <div className="ap-rec-note"><Icon name="alertTriangle" size={14} /> Based on a single result — a starting point, not a firm trend.</div>
      )}
      {explanation && <div className="ap-rec-why"><Markdown>{explanation}</Markdown></div>}

      {open ? (
        <div className="ap-accept">
          <div style={{ fontSize: 13, fontWeight: 700 }}>Add this to your planner?</div>
          {rec.suggestedGoal && (
            <label className="ap-check">
              <input type="checkbox" checked={state.acceptOpts.createGoal} onChange={e => onAcceptChange({ createGoal: e.target.checked })} />
              Create the goal
            </label>
          )}
          {rec.suggestedGoal && state.acceptOpts.createGoal && (
            <input
              value={state.acceptOpts.title}
              onChange={e => onAcceptChange({ title: e.target.value })}
              placeholder="Goal name"
              aria-label="Goal name"
            />
          )}
          {(rec.suggestedTasks || []).length > 0 && (
            <>
              <label className="ap-check">
                <input type="checkbox" checked={state.acceptOpts.createTasks} onChange={e => onAcceptChange({ createTasks: e.target.checked })} />
                Add {rec.suggestedTasks.length} task{rec.suggestedTasks.length === 1 ? '' : 's'}
              </label>
              <label className="ap-check">
                <input type="checkbox" checked={state.acceptOpts.createPlan} onChange={e => onAcceptChange({ createPlan: e.target.checked })} />
                Also save as a study plan
              </label>
            </>
          )}
          <div className="flex gap-2">
            <button type="button" className="btn btn-primary btn-sm" onClick={() => onAcceptConfirm(rec)} disabled={busy}>
              {busy ? 'Saving…' : 'Confirm'}
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={onAcceptCancel}>Cancel</button>
          </div>
        </div>
      ) : (
        <div className="ap-rec-actions">
          <button type="button" className="btn btn-primary btn-sm" onClick={() => onAcceptStart(rec)} disabled={busy}>Accept</button>
          <button type="button" className="btn btn-outline btn-sm" onClick={() => onExplain(rec.key)} disabled={explaining}>
            {explanation ? 'Hide why' : explaining ? 'Thinking…' : 'Why?'}
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onDismiss(rec.key)} disabled={busy}>Dismiss</button>
        </div>
      )}
    </div>
  );
}

export default function Overview({
  summary, recs, recLoading, recError, recState, recHandlers,
  goals, tasks, plans, subjects, calendarEvents, progressGoals, onOpenGoal, onNewTask, onNewPlan, onGoTo, onToggleTask
}) {
  const today = startOfDay(new Date());
  const openTasks = tasks.filter(t => t.status === 'todo');
  const overdue = openTasks.filter(t => t.dueDate && startOfDay(t.dueDate) < today);
  const dueToday = openTasks.filter(t => t.dueDate && sameDay(t.dueDate, today));
  const activeGoals = goals.filter(g => g.status === 'active');

  const rank = { high: 0, medium: 1, low: 2 };
  const focus = [...openTasks]
    .filter(t => t.dueDate && startOfDay(t.dueDate) <= today)
    .sort((a, b) => (rank[a.priority] ?? 1) - (rank[b.priority] ?? 1) || new Date(a.dueDate) - new Date(b.dueDate))
    .slice(0, 5);

  const featured = [...activeGoals].sort((a, b) => {
    if ((rank[a.priority] ?? 1) !== (rank[b.priority] ?? 1)) return (rank[a.priority] ?? 1) - (rank[b.priority] ?? 1);
    return new Date(a.deadline || '2999-01-01') - new Date(b.deadline || '2999-01-01');
  })[0];
  const featuredProgress = (progressGoals || []).find(g => String(g._id) === String(featured?._id));
  const featuredPercent = goalPercent({ ...featured, ...featuredProgress });

  const upcoming = (calendarEvents || [])
    .filter(e => new Date(e.date) >= today)
    .slice(0, 6);

  const plansActive = (plans || []).filter(p => !p.archived);

  const scenarioText = () => {
    if (!summary) return '';
    if (!summary.hasResults && summary.activeGoalCount === 0) return 'You have no recorded results yet, so these are general starting points — not personal predictions.';
    if (!summary.hasResults) return 'No results recorded yet; suggestions follow the goals you set.';
    if (summary.recordedCount === 1) return 'Your suggestions come from a single recorded result, so treat them as a starting point.';
    return 'Based on your recorded results, upcoming exams and the goals you set.';
  };

  return (
    <>
      <div className="ap-stat-grid">
        <StatCard icon="grad" tone="blue" value={activeGoals.length} label="Active goals" hint={`${goals.length} total`} />
        <StatCard icon="checkCircle" tone="green" value={openTasks.length} label="Open tasks" hint={`${tasks.filter(t => t.status === 'done').length} done`} />
        <StatCard icon="alertTriangle" tone={overdue.length ? 'red' : 'green'} value={overdue.length} label="Overdue" hint={dueToday.length ? `${dueToday.length} due today` : 'Nothing due today'} />
        <StatCard icon="clipboardList" tone="amber" value={summary?.upcomingExamCount ?? 0} label="Upcoming exams" hint="Next 45 days" />
        <StatCard icon="trend" tone="violet" value={summary?.overallAverage ?? '—'} label="Overall average" hint={`Pass mark ${summary?.passMark ?? '—'}`} />
        <StatCard icon="bookOpen" tone="cyan" value={plansActive.length} label="Study plans" hint={`${plansActive.reduce((a, p) => a + (p.summary?.doneCount || 0), 0)} sessions done`} />
      </div>

      <div className="ap-grid ap-grid-wide">
        <div className="ap-card">
          <div className="ap-card-head">
            <div>
              <h3 className="ap-card-title"><Icon name="sparkles" size={17} /> Recommended for you</h3>
              <p className="ap-card-sub">{scenarioText()}</p>
            </div>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onGoTo('progress')}>Review progress</button>
          </div>

          {recLoading && <Spinner label="Looking at your results…" />}
          {!recLoading && recError && <div className="error-text" style={{ marginBottom: 10 }}>{recError}</div>}
          {!recLoading && recs.length === 0 && (
            <SectionEmpty
              icon="sparkles"
              title="Nothing to suggest right now"
              hint="Recommendations refresh when new results, exams or goals appear."
            />
          )}
          <div className="flex flex-col gap-3">
            {recs.map(rec => (
              <Recommendation key={rec.key} rec={rec} state={recState} {...recHandlers} />
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-4">
          <div className="ap-card">
            <div className="ap-card-head">
              <h3 className="ap-card-title"><Icon name="grad" size={17} /> Featured goal</h3>
            </div>
            {!featured && (
              <SectionEmpty
                icon="grad"
                title="No active goal yet"
                hint="Set a goal you control so your plan has a direction."
                action={<button type="button" className="btn btn-primary btn-sm" onClick={() => onGoTo('goals')}>Set a goal</button>}
              />
            )}
            {featured && (
              <div className="ap-goal-card" style={{ border: 0, padding: 0, background: 'transparent' }}>
                <div className="ap-goal-top">
                  <div className="ap-goal-title">{featured.title}</div>
                  <PriorityPill value={featured.priority} />
                </div>
                <div className="ap-meta">
                  {featured.subject && <span><Icon name="book" size={14} /> {goalSubjectName(subjects, featured.subject)}</span>}
                  {featured.deadline && <span><Icon name="clock" size={14} /> {relativeDay(featured.deadline)}</span>}
                </div>
                <div>
                  <div className="flex justify-between" style={{ fontSize: 13, marginBottom: 5 }}>
                    <span className="text-muted">{featuredProgress?.current ?? featured.baselineValue ?? '—'} → {featured.targetValue ?? '—'}</span>
                  </div>
                  <Bar percent={featuredPercent} tone={(featuredPercent ?? 0) >= 100 ? 'green' : undefined} />
                </div>
                <button type="button" className="btn btn-outline btn-sm" onClick={() => onOpenGoal(featured._id)}>Open goal</button>
              </div>
            )}
          </div>

          <div className="ap-card">
            <div className="ap-card-head">
              <h3 className="ap-card-title"><Icon name="zap" size={17} /> Today&apos;s focus</h3>
            </div>
            {focus.length === 0 && (
              <SectionEmpty icon="checkCircle" title="Nothing due right now" hint="Add a task to give today a shape." action={<button type="button" className="btn btn-primary btn-sm" onClick={onNewTask}>Add task</button>} />
            )}
            <div className="flex flex-col gap-2">
              {focus.map(t => (
                <div key={t._id} className={`ap-task-row${t.status === 'done' ? ' done' : ''}${t.dueDate && startOfDay(t.dueDate) < today ? ' overdue' : ''}`}>
                  <button type="button" className={`ap-task-check${t.status === 'done' ? ' on' : ''}`} onClick={() => onToggleTask(t)} aria-label={t.status === 'done' ? 'Mark not done' : 'Mark done'}>
                    <Icon name="checkCircle" size={13} />
                  </button>
                  <div className="ap-task-main">
                    <div className="ap-task-title">{t.title}</div>
                    <div className="ap-meta">
                      <span>{t.dueDate ? relativeDay(t.dueDate) : 'No due date'}</span>
                      <PriorityPill value={t.priority} />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="ap-card">
        <div className="ap-card-head">
          <h3 className="ap-card-title"><Icon name="calendar" size={17} /> Upcoming commitments</h3>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onGoTo('calendar')}>Open calendar</button>
        </div>
        {upcoming.length === 0 && (
          <SectionEmpty icon="calendar" title="Nothing scheduled" hint="Exams, school events, tasks and goal deadlines will show here." />
        )}
        <div className="flex flex-col gap-2">
          {upcoming.map(e => {
            const meta = EVENT_META[e.kind] || EVENT_META.task;
            return (
              <div key={e.id} className="ap-day-detail-item" style={{ '--ap-kind': `var(${meta.kind})` }}>
                <Icon name={meta.icon} size={18} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 650, fontSize: 13.5 }}>{e.title}</div>
                  <div className="ap-meta">
                    <span><Icon name="clock" size={13} /> {relativeDay(e.date)}</span>
                    {e.subject && <span>{e.subject}</span>}
                    {e.time && <span>{e.time}</span>}
                    {meta.official && <span className="ap-pill ap-pill-muted">Official</span>}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="ap-card">
        <div className="ap-card-head">
          <h3 className="ap-card-title"><Icon name="plus" size={17} /> Quick actions</h3>
        </div>
        <div className="flex flex-wrap gap-3">
          <button type="button" className="btn btn-primary btn-sm" onClick={() => onGoTo('goals')}><Icon name="grad" size={14} /> New goal</button>
          <button type="button" className="btn btn-outline btn-sm" onClick={onNewTask}><Icon name="checkCircle" size={14} /> New task</button>
          <button type="button" className="btn btn-outline btn-sm" onClick={onNewPlan}><Icon name="bookOpen" size={14} /> New study plan</button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onNewTask}><Icon name="clock" size={14} /> Log a session</button>
        </div>
      </div>
    </>
  );
}
