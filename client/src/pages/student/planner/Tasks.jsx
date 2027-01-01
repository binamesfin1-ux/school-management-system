import { useMemo, useState } from 'react';
import Icon from '../../../components/Icon';
import { Spinner } from '../../../components/ui/States';
import { PriorityPill, SectionEmpty, goalSubjectName, sameDay, startOfDay } from './shared';

const VIEWS = [
  { key: 'all', label: 'All' },
  { key: 'today', label: 'Today' },
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'overdue', label: 'Overdue' },
  { key: 'done', label: 'Completed' },
];

export default function Tasks({ tasks, loading, goals, subjects, onNew, onToggle, onEdit, onDelete, onSnooze }) {
  const [view, setView] = useState('all');
  const [q, setQ] = useState('');
  const [subject, setSubject] = useState('');
  const [priority, setPriority] = useState('');
  const [sort, setSort] = useState('due');

  const today = startOfDay(new Date());

  const goalTitle = (id) => (goals || []).find(g => String(g._id) === String(id))?.title || '';
  const subjectLabel = (id) => goalSubjectName(subjects, id) || (id ? 'Subject' : '');

  const counts = useMemo(() => {
    const todo = tasks.filter(t => t.status === 'todo');
    return {
      all: tasks.length,
      today: todo.filter(t => t.dueDate && sameDay(t.dueDate, today)).length,
      upcoming: todo.filter(t => t.dueDate && startOfDay(t.dueDate) > today).length,
      overdue: todo.filter(t => t.dueDate && startOfDay(t.dueDate) < today).length,
      done: tasks.filter(t => t.status === 'done').length,
    };
  }, [tasks, today]);

  const list = useMemo(() => {
    let out = tasks;
    if (view === 'today') out = out.filter(t => t.status === 'todo' && t.dueDate && sameDay(t.dueDate, today));
    else if (view === 'upcoming') out = out.filter(t => t.status === 'todo' && t.dueDate && startOfDay(t.dueDate) > today);
    else if (view === 'overdue') out = out.filter(t => t.status === 'todo' && t.dueDate && startOfDay(t.dueDate) < today);
    else if (view === 'done') out = out.filter(t => t.status === 'done');

    if (q.trim()) {
      const s = q.trim().toLowerCase();
      out = out.filter(t => t.title.toLowerCase().includes(s) || subjectLabel(t.subject).toLowerCase().includes(s));
    }
    if (subject) out = out.filter(t => String(t.subject) === subject);
    if (priority) out = out.filter(t => (t.priority || 'medium') === priority);

    const rank = { high: 0, medium: 1, low: 2 };
    return [...out].sort((a, b) => {
      if (sort === 'priority') return (rank[a.priority] ?? 1) - (rank[b.priority] ?? 1);
      if (sort === 'created') return new Date(b.createdAt) - new Date(a.createdAt);
      if (!a.dueDate && !b.dueDate) return 0;
      if (!a.dueDate) return 1;
      if (!b.dueDate) return -1;
      return new Date(a.dueDate) - new Date(b.dueDate);
    });
  }, [tasks, view, q, subject, priority, sort, today]);

  return (
    <>
      <div className="ap-section-head">
        <div>
          <h2 className="ap-section-title">My Tasks</h2>
          <p className="ap-section-sub">Everything on your list, in one place. Tick items off, reschedule, or clear what no longer matters.</p>
        </div>
        <button type="button" className="btn btn-primary btn-sm" onClick={onNew}><Icon name="plus" size={14} /> Add task</button>
      </div>

      <div className="ap-viewtabs">
        {VIEWS.map(v => (
          <button key={v.key} type="button" className={`ap-viewtab${view === v.key ? ' active' : ''}`} onClick={() => setView(v.key)}>
            {v.label}<span className="ap-nav-count">{counts[v.key]}</span>
          </button>
        ))}
      </div>

      <div className="ap-toolbar">
        <div className="ap-search">
          <Icon name="search" size={16} />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search tasks…" aria-label="Search tasks" />
        </div>
        <div className="flex gap-2 flex-wrap">
          <select value={subject} onChange={e => setSubject(e.target.value)} style={{ width: 'auto' }} aria-label="Filter by subject">
            <option value="">All subjects</option>
            {(subjects || []).map(s => <option key={s.subjectId} value={s.subjectId}>{s.name}</option>)}
          </select>
          <select value={priority} onChange={e => setPriority(e.target.value)} style={{ width: 'auto' }} aria-label="Filter by priority">
            <option value="">Any priority</option>
            <option value="high">High</option>
            <option value="medium">Medium</option>
            <option value="low">Low</option>
          </select>
          <select value={sort} onChange={e => setSort(e.target.value)} style={{ width: 'auto' }} aria-label="Sort tasks">
            <option value="due">Due date</option>
            <option value="priority">Priority</option>
            <option value="created">Newest</option>
          </select>
        </div>
      </div>

      {loading && <Spinner label="Loading your tasks…" />}
      {!loading && list.length === 0 && (
        <div className="ap-card">
          <SectionEmpty
            icon="checkCircle"
            title={q || subject || priority ? 'No tasks match these filters' : 'Nothing here'}
            hint={q || subject || priority ? 'Try clearing the search or filters.' : 'Add a task to get started.'}
            action={<button type="button" className="btn btn-primary btn-sm" onClick={onNew}>Add task</button>}
          />
        </div>
      )}

      <div className="flex flex-col gap-2">
        {list.map(t => {
          const overdue = t.status === 'todo' && t.dueDate && startOfDay(t.dueDate) < today;
          return (
            <div key={t._id} className={`ap-task-row${t.status === 'done' ? ' done' : ''}${overdue ? ' overdue' : ''}`}>
              <button
                type="button"
                className={`ap-task-check${t.status === 'done' ? ' on' : ''}`}
                onClick={() => onToggle(t)}
                aria-label={t.status === 'done' ? 'Mark not done' : 'Mark done'}
              >
                <Icon name="checkCircle" size={13} />
              </button>
              <div className="ap-task-main">
                <div className="ap-task-title">{t.title}</div>
                <div className="ap-meta">
                  <span className={overdue ? 'text-danger' : ''}>
                    <Icon name="clock" size={13} /> {t.dueDate ? new Date(t.dueDate).toLocaleDateString() : 'No due date'}{overdue ? ' • Overdue' : ''}
                  </span>
                  <span>{t.durationMinutes} min</span>
                  {t.subject && <span><Icon name="book" size={13} /> {subjectLabel(t.subject)}</span>}
                  {t.goalId && goalTitle(t.goalId) && <span><Icon name="grad" size={13} /> {goalTitle(t.goalId)}</span>}
                  <PriorityPill value={t.priority} />
                  {t.source === 'recommendation' && <span><Icon name="sparkles" size={13} /> Suggested</span>}
                </div>
              </div>
              <div className="ap-task-actions">
                {t.status === 'todo' && (
                  <button type="button" className="ap-icon-btn" onClick={() => onSnooze(t)} title="Push due date by one day" aria-label="Snooze one day">
                    <Icon name="clock" size={15} />
                  </button>
                )}
                <button type="button" className="ap-icon-btn" onClick={() => onEdit(t)} aria-label="Edit task">
                  <Icon name="edit" size={15} />
                </button>
                <button type="button" className="ap-icon-btn" onClick={() => onDelete(t)} aria-label="Delete task">
                  <Icon name="trash" size={15} />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}
