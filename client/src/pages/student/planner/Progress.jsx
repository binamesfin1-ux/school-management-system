import { useState } from 'react';
import Icon from '../../../components/Icon';
import { Spinner } from '../../../components/ui/States';
import { Bar, StatCard, SectionEmpty, fmtDate, goalPercent, goalGapText } from './shared';

function formatGap(goal) {
  if (goal.targetValue == null) return 'No target set';
  if (goal.current == null) return 'Waiting for a result to compare';
  const text = goalGapText(goal);
  if (!text || text === 'On target') return 'Target reached';
  return goal.unit === 'percent' || goal.unit === 'score' ? text.replace('to go', 'percentage points to go') : text;
}

export default function Progress({ progress, loading, reflections, onAddReflection, onRemoveReflection, onNewGoal }) {
  const [text, setText] = useState('');
  const [area, setArea] = useState('general');
  const [busy, setBusy] = useState(false);

  const add = async () => {
    if (!text.trim()) return;
    setBusy(true);
    const ok = await onAddReflection({ content: text.trim(), area });
    if (ok) setText('');
    setBusy(false);
  };

  if (loading && !progress) return <Spinner label="Working out your progress…" />;
  if (!progress) return <SectionEmpty icon="trend" title="Progress is not available yet" hint="It will appear once your planner has some data." />;

  const { academics, tasks, goals, trends = [], planningActivity = [], goalOutcomes = {}, plans = {} } = progress;
  const maxWeek = Math.max(1, ...planningActivity.map(w => Math.max(w.created, w.completed)));
  const weekLabel = (i) => {
    const ago = planningActivity.length - 1 - i;
    if (ago === 0) return 'This week';
    if (ago === 1) return 'Last week';
    return `${ago} weeks ago`;
  };

  return (
    <>
      <div className="ap-section-head">
        <div>
          <h2 className="ap-section-title">Progress &amp; Review</h2>
          <p className="ap-section-sub">What has actually happened so far — measured against the baseline you started from. No future score is predicted.</p>
        </div>
      </div>

      <div className="ap-stat-grid">
        <StatCard icon="trend" tone="blue" value={academics.evaluationAverage ?? '—'} label="Evaluation average" hint={academics.hasResults ? `${academics.recordedCount} results` : 'No results yet'} />
        <StatCard icon="poll" tone="violet" value={academics.overallAverage ?? '—'} label="Overall average" />
        <StatCard icon="award" tone="amber" value={academics.passMark} label="Pass mark" hint="Your grade" />
        <StatCard icon="checkCircle" tone="green" value={`${tasks.done}/${tasks.total}`} label="Tasks done" />
        <StatCard icon="alertTriangle" tone={tasks.overdue ? 'red' : 'green'} value={tasks.overdue} label="Overdue tasks" />
        <StatCard icon="bookOpen" tone="cyan" value={`${plans.sessionsDone || 0}/${plans.sessions || 0}`} label="Plan sessions done" />
      </div>

      <div className="ap-grid ap-grid-wide">
        <div className="ap-card">
          <div className="ap-card-head">
            <h3 className="ap-card-title"><Icon name="grad" size={17} /> Goals: target vs. actual</h3>
            <button type="button" className="btn btn-ghost btn-sm" onClick={onNewGoal}><Icon name="plus" size={14} /> New goal</button>
          </div>
          {goals.length === 0 && <SectionEmpty icon="grad" title="No goals to review" hint="Set a goal to track something you control." />}
          <div>
            {goals.map(g => (
              <div key={g._id} className="ap-target-row">
                <div className="ap-target-name">{g.title}</div>
                <div className="ap-target-bar">
                  <Bar percent={goalPercent(g)} tone={(goalPercent(g) ?? 0) >= 100 ? 'green' : undefined} />
                  <div className="ap-meta" style={{ marginTop: 5 }}>{formatGap(g)}</div>
                </div>
                <div className="ap-target-vals">
                  <b>{g.current ?? '—'}</b> / {g.targetValue ?? '—'}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="ap-card">
          <div className="ap-card-head">
            <h3 className="ap-card-title"><Icon name="activity" size={17} /> Goal outcomes</h3>
          </div>
          <div className="ap-stat-grid" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
            <StatCard tone="blue" value={goalOutcomes.active ?? 0} label="Active" />
            <StatCard tone="green" value={goalOutcomes.achieved ?? 0} label="Achieved" />
            <StatCard tone="cyan" value={goalOutcomes.archived ?? 0} label="Archived" />
          </div>
          <p className="ap-card-sub" style={{ marginTop: 12 }}>
            A goal is marked achieved automatically once your own recorded numbers reach the target you set.
            Nothing is predicted, and a missing mark never counts.
          </p>
        </div>
      </div>

      <div className="ap-card">
        <div className="ap-card-head">
          <h3 className="ap-card-title"><Icon name="trend" size={17} /> Semester movement</h3>
        </div>
        {trends.length === 0 ? (
          <SectionEmpty
            icon="trend"
            title="Not enough results to show a trend"
            hint="A change is only shown when both semester results exist, so a single mark is never presented as movement."
          />
        ) : (
          <div>
            {trends.map(t => {
              const cls = t.delta > 0 ? 'up' : t.delta < 0 ? 'down' : 'flat';
              return (
                <div key={t.subjectId} className="ap-target-row">
                  <div className="ap-target-name">{t.name}</div>
                  <div className="ap-target-bar">
                    <div className="ap-meta" style={{ marginBottom: 5 }}>
                      <span>Semester 1: <b>{t.sem1}</b></span>
                      <span>Semester 2: <b>{t.sem2}</b></span>
                    </div>
                    <Bar percent={t.sem2} />
                  </div>
                  <div className={`ap-target-vals ap-delta ${cls}`}>
                    {t.delta > 0 ? '+' : ''}{t.delta}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="ap-card">
        <div className="ap-card-head">
          <h3 className="ap-card-title"><Icon name="poll" size={17} /> Planning activity</h3>
          <span className="ap-card-sub">Last four weeks</span>
        </div>
        <div className="ap-weeks">
          {planningActivity.map((w, i) => (
            <div key={i} className="ap-week">
              <div className="ap-week-bars">
                <div className="ap-week-bar created" style={{ height: `${(w.created / maxWeek) * 100}%` }}>
                  {w.created > 0 && <span>{w.created}</span>}
                </div>
                <div className="ap-week-bar completed" style={{ height: `${(w.completed / maxWeek) * 100}%` }}>
                  {w.completed > 0 && <span>{w.completed}</span>}
                </div>
              </div>
              <div className="ap-week-label">{weekLabel(i)}</div>
            </div>
          ))}
        </div>
        <div className="ap-chart-legend">
          <span><span className="ap-chart-swatch" style={{ background: 'color-mix(in srgb, var(--primary) 55%, transparent)' }} /> Tasks added</span>
          <span><span className="ap-chart-swatch" style={{ background: 'var(--accent)' }} /> Tasks completed</span>
        </div>
      </div>

      <div className="ap-card">
        <div className="ap-card-head">
          <h3 className="ap-card-title"><Icon name="edit" size={17} /> Reflection</h3>
          <span className="ap-card-sub">Your own words — never scored</span>
        </div>
        <div className="ap-form-row" style={{ alignItems: 'end' }}>
          <div className="ap-field">
            <label htmlFor="ap-reflect-area">Area</label>
            <select id="ap-reflect-area" value={area} onChange={e => setArea(e.target.value)}>
              <option value="general">General</option>
              <option value="what-worked">What worked</option>
              <option value="what-got-in-the-way">What got in the way</option>
              <option value="next-steps">Next steps</option>
            </select>
          </div>
          <div className="ap-field">
            <label htmlFor="ap-reflect-text">How is your planning going?</label>
            <textarea id="ap-reflect-text" rows={2} value={text} onChange={e => setText(e.target.value)} placeholder="A short note to your future self…" />
          </div>
          <button type="button" className="btn btn-primary btn-sm" onClick={add} disabled={busy || !text.trim()}>
            {busy ? 'Saving…' : 'Save note'}
          </button>
        </div>

        <div className="flex flex-col gap-2" style={{ marginTop: 16 }}>
          {(reflections || []).length === 0 && <SectionEmpty icon="edit" title="No reflections yet" hint="A short note now makes next week easier to review." />}
          {(reflections || []).map(r => (
            <div key={r._id} className="ap-reflection">
              <div className="ap-reflection-head">
                <span className="ap-pill ap-pill-muted">{r.area === 'general' ? 'General' : r.area.replace(/-/g, ' ')}</span>
                <button type="button" className="ap-icon-btn" onClick={() => onRemoveReflection(r._id)} aria-label="Delete reflection">
                  <Icon name="trash" size={15} />
                </button>
              </div>
              <div className="ap-reflection-body">{r.content}</div>
              <div className="ap-meta"><span style={{ color: 'var(--text-faint)' }}>{fmtDate(r.createdAt)}</span></div>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
