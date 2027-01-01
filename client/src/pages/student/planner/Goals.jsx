import { useMemo, useState } from 'react';
import Icon from '../../../components/Icon';
import { Spinner } from '../../../components/ui/States';
import {
  Bar, PriorityPill, StatusPill, SectionEmpty, fmtDate, goalSubjectName, relativeDay, goalPercent, goalGapText
} from './shared';

const VIEWS = [
  { key: 'active', label: 'Active' },
  { key: 'achieved', label: 'Achieved' },
  { key: 'archived', label: 'Archived' },
  { key: 'all', label: 'All' },
];

export default function Goals({ goals, loading, subjects, progressGoals, onNew, onOpen }) {
  const [view, setView] = useState('active');
  const [sort, setSort] = useState('priority');

  const byId = useMemo(() => {
    const m = {};
    (progressGoals || []).forEach(g => { m[String(g._id)] = g; });
    return m;
  }, [progressGoals]);

  const counts = useMemo(() => ({
    active: goals.filter(g => g.status === 'active').length,
    achieved: goals.filter(g => g.status === 'achieved').length,
    archived: goals.filter(g => g.status === 'archived').length,
    all: goals.length,
  }), [goals]);

  const list = useMemo(() => {
    const filtered = goals.filter(g => view === 'all' || g.status === view);
    const rank = { high: 0, medium: 1, low: 2 };
    return [...filtered].sort((a, b) => {
      if (sort === 'deadline') return new Date(a.deadline || '2999-12-31') - new Date(b.deadline || '2999-12-31');
      if (sort === 'recent') return new Date(b.createdAt) - new Date(a.createdAt);
      return (rank[a.priority] ?? 1) - (rank[b.priority] ?? 1);
    });
  }, [goals, view, sort]);

  return (
    <>
      <div className="ap-section-head">
        <div>
          <h2 className="ap-section-title">Goals</h2>
          <p className="ap-section-sub">Goals you set for yourself. Each bar shows how close you are to your target — never predicted.</p>
        </div>
        <button type="button" className="btn btn-primary btn-sm" onClick={onNew}><Icon name="plus" size={14} /> New goal</button>
      </div>

      <div className="ap-toolbar">
        <div className="ap-viewtabs">
          {VIEWS.map(v => (
            <button key={v.key} type="button" className={`ap-viewtab${view === v.key ? ' active' : ''}`} onClick={() => setView(v.key)}>
              {v.label}<span className="ap-nav-count">{counts[v.key]}</span>
            </button>
          ))}
        </div>
        <div className="ap-field" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <label htmlFor="ap-goal-sort" style={{ whiteSpace: 'nowrap' }}>Sort</label>
          <select id="ap-goal-sort" value={sort} onChange={e => setSort(e.target.value)} style={{ width: 'auto' }}>
            <option value="priority">Priority</option>
            <option value="deadline">Deadline</option>
            <option value="recent">Newest</option>
          </select>
        </div>
      </div>

      {loading && <Spinner label="Loading your goals…" />}
      {!loading && list.length === 0 && (
        <div className="ap-card">
          <SectionEmpty
            icon="grad"
            title={view === 'active' ? 'No active goals' : 'Nothing here yet'}
            hint="Set a goal you control, or accept one from a recommendation."
            action={<button type="button" className="btn btn-primary btn-sm" onClick={onNew}>Set a goal</button>}
          />
        </div>
      )}

      <div className="ap-grid ap-grid-3">
        {list.map(g => {
          const p = byId[String(g._id)];
          const gc = { ...g, ...(p || {}) };
          const gpt = goalGapText(gc);
          return (
            <button key={g._id} type="button" className="ap-goal-card" onClick={() => onOpen(g._id)} style={{ textAlign: 'left' }}>
              <div className="ap-goal-top">
                <div className="ap-goal-title">{g.title}</div>
                <StatusPill status={g.status} />
              </div>

              <div className="ap-meta">
                {g.subject && <span><Icon name="book" size={14} /> {goalSubjectName(subjects, g.subject)}</span>}
                {g.deadline && <span><Icon name="clock" size={14} /> {relativeDay(g.deadline)}</span>}
                <span><PriorityPill value={g.priority} /></span>
              </div>

              <div>
                <div className="ap-goal-value">
                  <b>{gc.current ?? gc.baselineValue ?? '—'}</b>
                  <small>/ {g.targetValue ?? '—'} {g.unit === 'sessions' ? 'sessions' : g.unit === 'percent' ? '%' : ''}</small>
                </div>
                <Bar percent={goalPercent(gc)} tone={g.status === 'achieved' || (goalPercent(gc) ?? 0) >= 100 ? 'green' : undefined} />
                {gpt && <div className={`ap-goal-gap${(goalPercent(gc) ?? 0) >= 100 ? ' good' : ''}`}>{gpt}</div>}
              </div>

              {g.status === 'active' && gc.decided === false && (
                <div className="ap-goal-auto"><Icon name="clock" size={13} /> Waiting for the final mark to decide this</div>
              )}

              <div className="ap-meta">
                {p?.tasks?.total > 0 && <span>{p.tasks.done}/{p.tasks.total} tasks done</span>}
                {g.history?.length > 0 && <span>{g.history.length} update{g.history.length === 1 ? '' : 's'}</span>}
                {g.recKey && <span><Icon name="sparkles" size={13} /> From a recommendation</span>}
              </div>

              <div className="ap-meta">
                <span style={{ color: 'var(--text-faint)' }}>Created {fmtDate(g.createdAt)}</span>
              </div>
            </button>
          );
        })}
      </div>
    </>
  );
}
