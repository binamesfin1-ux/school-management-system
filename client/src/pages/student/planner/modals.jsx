import { useEffect, useMemo, useRef, useState } from 'react';
import Icon from '../../../components/Icon';
import Modal from '../../../components/ui/Modal';
import { Spinner } from '../../../components/ui/States';
import {
  Bar, GOAL_TYPES, PRIORITIES, PriorityPill, StatusPill,
  fmtDate, fmtDateTime, goalSubjectName, startOfDay, addDays, goalPercent, goalGapText
} from './shared';

const UNITS = [
  { value: 'score', label: 'Marks (e.g. 80)' },
  { value: 'percent', label: 'Percent (e.g. 85%)' },
  { value: 'sessions', label: 'Sessions (e.g. 3 sessions)' },
  { value: 'count', label: 'Times (e.g. 5 times)' },
];

const emptyGoal = {
  title: '', type: 'subject_target', description: '', subject: '',
  targetValue: '', unit: 'score', baselineValue: '', startDate: '', deadline: '', priority: 'medium', notes: '',
};

function toInputDate(d) {
  if (!d) return '';
  const x = new Date(d);
  if (Number.isNaN(x.getTime())) return '';
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
}

/* --------------------------------------------------------------- goal form */
export function GoalModal({ open, mode = 'create', initial, subjects = [], onClose, onSubmit, busy }) {
  const [step, setStep] = useState(0);
  const [form, setForm] = useState(emptyGoal);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    const base = initial || emptyGoal;
    setForm({
      ...emptyGoal,
      ...base,
      targetValue: base.targetValue ?? '',
      baselineValue: base.baselineValue ?? '',
      startDate: toInputDate(base.startDate) || toInputDate(new Date()),
      deadline: toInputDate(base.deadline),
    });
    setStep(0);
    setError('');
  }, [open, initial]);

  const set = (patch) => setForm(f => ({ ...f, ...patch }));
  const subjectName = goalSubjectName(subjects, form.subject) || 'your goal';

  const next = () => {
    if (step === 0 && !form.title.trim()) { setError('Give your goal a name first.'); return; }
    setError('');
    setStep(s => Math.min(2, s + 1));
  };
  const back = () => { setError(''); setStep(s => Math.max(0, s - 1)); };

  const submit = () => {
    if (!form.title.trim()) { setError('Give your goal a name first.'); return; }
    onSubmit({
      ...form,
      targetValue: form.targetValue === '' ? null : Number(form.targetValue),
      baselineValue: form.baselineValue === '' ? null : Number(form.baselineValue),
      deadline: form.deadline || null,
      startDate: form.startDate || null,
    });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      maxWidth={560}
      title={mode === 'edit' ? 'Edit goal' : 'Set a goal'}
    >
      <div className="ap-steps" aria-hidden="true">
        {[0, 1, 2].map(i => <div key={i} className={`ap-step-dot${i <= step ? ' on' : ''}`} />)}
      </div>
      <div className="ap-step-label">Step {step + 1} of 3</div>

      {step === 0 && (
        <div className="ap-form">
          <div className="ap-field">
            <label htmlFor="ap-goal-title">What do you want to achieve?</label>
            <input
              id="ap-goal-title"
              value={form.title}
              onChange={e => set({ title: e.target.value })}
              placeholder="e.g. Reach the pass mark in Biology"
              autoFocus
            />
          </div>
          <div className="ap-field">
            <label>What kind of goal is this?</label>
            <div className="ap-choices">
              {GOAL_TYPES.map(t => (
                <button
                  key={t.value}
                  type="button"
                  className={`ap-choice${form.type === t.value ? ' active' : ''}`}
                  onClick={() => set({ type: t.value })}
                >
                  {t.label}
                  <small>{t.hint}</small>
                </button>
              ))}
            </div>
          </div>
          <div className="ap-field">
            <label htmlFor="ap-goal-desc">Why does this matter to you? (optional)</label>
            <textarea
              id="ap-goal-desc"
              rows={2}
              value={form.description}
              onChange={e => set({ description: e.target.value })}
              placeholder="A sentence to remind yourself later"
            />
          </div>
        </div>
      )}

      {step === 1 && (
        <div className="ap-form">
          <p className="ap-modal-note">
            A target is a number you choose for yourself. Your planner never predicts a score — it shows how
            close your recorded value is to your target, and how far you have moved from where you started.
          </p>
          <div className="ap-form-row">
            <div className="ap-field">
              <label htmlFor="ap-goal-subject">Subject</label>
              <select id="ap-goal-subject" value={form.subject} onChange={e => set({ subject: e.target.value })}>
                <option value="">No specific subject</option>
                {subjects.map(s => <option key={s.subjectId} value={s.subjectId}>{s.name}</option>)}
              </select>
            </div>
            <div className="ap-field">
              <label htmlFor="ap-goal-unit">Measured in</label>
              <select id="ap-goal-unit" value={form.unit} onChange={e => set({ unit: e.target.value })}>
                {UNITS.map(u => <option key={u.value} value={u.value}>{u.label}</option>)}
              </select>
            </div>
          </div>
          <div className="ap-form-row">
            <div className="ap-field">
              <label htmlFor="ap-goal-baseline">Starting value</label>
              <input
                id="ap-goal-baseline"
                type="number"
                value={form.baselineValue}
                onChange={e => set({ baselineValue: e.target.value })}
                placeholder="Where you are now"
              />
              <span className="ap-help">Leave blank if you are not sure yet.</span>
            </div>
            <div className="ap-field">
              <label htmlFor="ap-goal-target">Target value</label>
              <input
                id="ap-goal-target"
                type="number"
                value={form.targetValue}
                onChange={e => set({ targetValue: e.target.value })}
                placeholder="Where you want to get to"
              />
            </div>
          </div>
          <div className="ap-form-row">
            <div className="ap-field">
              <label htmlFor="ap-goal-start">Start date</label>
              <input id="ap-goal-start" type="date" value={form.startDate} onChange={e => set({ startDate: e.target.value })} />
            </div>
            <div className="ap-field">
              <label htmlFor="ap-goal-deadline">Deadline</label>
              <input id="ap-goal-deadline" type="date" value={form.deadline} onChange={e => set({ deadline: e.target.value })} />
            </div>
          </div>
          <div className="ap-field">
            <label>Priority</label>
            <div className="ap-choices">
              {PRIORITIES.map(p => (
                <button
                  key={p.value}
                  type="button"
                  className={`ap-choice${form.priority === p.value ? ' active' : ''}`}
                  onClick={() => set({ priority: p.value })}
                >
                  {p.label}
                  <small>{p.hint}</small>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="ap-form">
          <div className="ap-field">
            <label htmlFor="ap-goal-notes">Notes for yourself (optional)</label>
            <textarea
              id="ap-goal-notes"
              rows={4}
              value={form.notes}
              onChange={e => set({ notes: e.target.value })}
              placeholder="Topics to cover, what has helped before, who can help…"
            />
          </div>
          <div className="ap-card" style={{ padding: 14 }}>
            <div className="ap-card-title" style={{ fontSize: 14 }}>
              <Icon name="grad" size={16} /> Review
            </div>
            <div className="ap-detail-list" style={{ marginTop: 10 }}>
              <div className="ap-meta"><span><b>{form.title || 'Untitled goal'}</b></span></div>
              <div className="ap-meta">
                <span><Icon name="layers" size={14} /> {GOAL_TYPES.find(t => t.value === form.type)?.label}</span>
                <span><Icon name="book" size={14} /> {subjectName}</span>
                <span><Icon name="trend" size={14} /> {form.baselineValue === '' ? '—' : form.baselineValue} → {form.targetValue === '' ? '—' : form.targetValue}</span>
                {form.deadline && <span><Icon name="calendar" size={14} /> by {fmtDate(form.deadline)}</span>}
                <span><PriorityPill value={form.priority} /></span>
              </div>
            </div>
          </div>
          {error && <div className="error-text">{error}</div>}
        </div>
      )}

      <div className="form-actions" style={{ justifyContent: 'space-between', marginTop: 18 }}>
        <div className="flex gap-2">
          {step > 0 && <button type="button" className="btn btn-ghost btn-sm" onClick={back}>Back</button>}
        </div>
        <div className="flex gap-2">
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>Cancel</button>
          {step < 2 && <button type="button" className="btn btn-primary btn-sm" onClick={next}>Continue</button>}
          {step === 2 && (
            <button type="button" className="btn btn-primary btn-sm" onClick={submit} disabled={busy}>
              {busy ? 'Saving…' : mode === 'edit' ? 'Save changes' : 'Create goal'}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}

/* --------------------------------------------------------------- task form */
export function TaskModal({ open, task, goals = [], subjects = [], onClose, onSubmit, busy }) {
  const [form, setForm] = useState({ title: '', subject: '', dueDate: '', durationMinutes: 30, priority: 'medium', goalId: '' });
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setForm(task ? {
      title: task.title || '',
      subject: task.subject || '',
      dueDate: toInputDate(task.dueDate),
      durationMinutes: task.durationMinutes ?? 30,
      priority: task.priority || 'medium',
      goalId: task.goalId ? String(task.goalId) : '',
    } : { title: '', subject: '', dueDate: '', durationMinutes: 30, priority: 'medium', goalId: '' });
    setError('');
  }, [open, task]);

  const submit = () => {
    if (!form.title.trim()) { setError('Give the task a name.'); return; }
    onSubmit({
      ...form,
      durationMinutes: Number(form.durationMinutes) || 30,
      goalId: form.goalId || null,
    });
  };

  return (
    <Modal open={open} onClose={onClose} maxWidth={480} title={task ? 'Edit task' : 'Add a task'}>
      <div className="ap-form">
        <div className="ap-field">
          <label htmlFor="ap-task-title">Task</label>
          <input id="ap-task-title" value={form.title} onChange={e => setForm(f => ({ ...f, title: e.target.value }))} placeholder="e.g. Practice 10 algebra questions" autoFocus />
        </div>
        <div className="ap-form-row">
          <div className="ap-field">
            <label htmlFor="ap-task-subject">Subject</label>
            <select id="ap-task-subject" value={form.subject} onChange={e => setForm(f => ({ ...f, subject: e.target.value }))}>
              <option value="">No specific subject</option>
              {subjects.map(s => <option key={s.subjectId} value={s.subjectId}>{s.name}</option>)}
            </select>
          </div>
          <div className="ap-field">
            <label htmlFor="ap-task-goal">Linked goal</label>
            <select id="ap-task-goal" value={form.goalId} onChange={e => setForm(f => ({ ...f, goalId: e.target.value }))}>
              <option value="">Not linked</option>
              {goals.map(g => <option key={g._id} value={g._id}>{g.title}</option>)}
            </select>
          </div>
        </div>
        <div className="ap-form-row">
          <div className="ap-field">
            <label htmlFor="ap-task-due">Due date</label>
            <input id="ap-task-due" type="date" value={form.dueDate} onChange={e => setForm(f => ({ ...f, dueDate: e.target.value }))} />
          </div>
          <div className="ap-field">
            <label htmlFor="ap-task-duration">Minutes</label>
            <input id="ap-task-duration" type="number" min={5} max={600} value={form.durationMinutes} onChange={e => setForm(f => ({ ...f, durationMinutes: e.target.value }))} />
          </div>
        </div>
        <div className="ap-field">
          <label>Priority</label>
          <div className="ap-choices">
            {PRIORITIES.map(p => (
              <button key={p.value} type="button" className={`ap-choice${form.priority === p.value ? ' active' : ''}`} onClick={() => setForm(f => ({ ...f, priority: p.value }))}>
                {p.label}
              </button>
            ))}
          </div>
        </div>
        {error && <div className="error-text">{error}</div>}
      </div>
      <div className="form-actions" style={{ justifyContent: 'flex-end', marginTop: 18 }}>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn-primary btn-sm" onClick={submit} disabled={busy}>
          {busy ? 'Saving…' : task ? 'Save task' : 'Add task'}
        </button>
      </div>
    </Modal>
  );
}

/* --------------------------------------------------------------- plan form */
const emptySession = { title: '', subject: '', dueDate: '', startTime: '', endTime: '', durationMinutes: 30 };

// Add minutes to an "HH:MM" clock string, for suggesting the next slot.
function addMins(hhmm, mins) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm || ''));
  if (!m) return '';
  const total = (parseInt(m[1], 10) * 60 + parseInt(m[2], 10) + (Number(mins) || 0)) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

// A readable window for a session row: the set end, else start + duration.
export function sessionWindow(it) {
  const start = it.startTime || '';
  const end = it.endTime || (start && it.durationMinutes ? addMins(start, it.durationMinutes) : '');
  if (!start && !end) return '';
  return end ? `${start} – ${end}` : start;
}

export function PlanModal({ open, plan, goals = [], onClose, onSubmit, busy }) {
  const [form, setForm] = useState({ title: '', days: 7, difficulty: 'medium', notes: '', goalId: '' });
  const [sessions, setSessions] = useState([{ ...emptySession }]);
  const [error, setError] = useState('');
  const titleRefs = useRef([]);

  useEffect(() => {
    if (!open) return;
    setForm({
      title: plan ? plan.title || '' : '',
      days: plan?.days ?? 7,
      difficulty: plan?.difficulty || 'medium',
      notes: plan?.notes || '',
      goalId: plan?.goalId ? String(plan.goalId) : '',
    });
    setSessions(
      plan && Array.isArray(plan.items) && plan.items.length
        ? plan.items.map(i => ({ title: i.title || '', subject: i.subject || '', dueDate: toInputDate(i.dueDate), startTime: i.startTime || '', endTime: i.endTime || '', durationMinutes: i.durationMinutes ?? 30 }))
        : [{ ...emptySession, dueDate: toInputDate(startOfDay(new Date())) }]
    );
    setError('');
  }, [open, plan]);

  const setSession = (i, patch) => setSessions(prev => prev.map((s, idx) => idx === i ? { ...s, ...patch } : s));

  // The day after the last dated session, so planned rows fill in day by day.
  const suggestDate = (list) => {
    const dated = [...list].reverse().find(s => s.dueDate);
    return toInputDate(dated ? addDays(new Date(dated.dueDate), 1) : startOfDay(new Date()));
  };

  // Continue from the previous session's clock time when the new row lands on
  // the same day, so a day reads as a back-to-back schedule.
  const suggestTime = (list, dateStr) => {
    const last = [...list].reverse().find(s => s.startTime);
    if (!last) return '';
    if (dateStr && last.dueDate && dateStr !== last.dueDate) return '';
    const end = last.endTime || (last.durationMinutes ? addMins(last.startTime, Number(last.durationMinutes)) : '');
    return end || '';
  };

  const addRow = (focus) => {
    const index = sessions.length;
    setSessions(prev => {
      const dueDate = suggestDate(prev);
      return [...prev, { ...emptySession, dueDate, startTime: suggestTime(prev, dueDate) }];
    });
    if (focus) requestAnimationFrame(() => titleRefs.current[index]?.focus());
  };

  const onTitleKey = (e, session) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (session.title.trim()) addRow(true);
  };

  const submit = () => {
    if (!form.title.trim()) { setError('Give the plan a name.'); return; }
    const items = sessions
      .filter(s => s.title.trim())
      .map(s => ({ ...s, durationMinutes: Number(s.durationMinutes) || 30, dueDate: s.dueDate || null }));
    onSubmit({
      ...form,
      days: Number(form.days) || 7,
      goalId: form.goalId || null,
      items,
    });
  };

  return (
    <Modal open={open} onClose={onClose} maxWidth={720} title={plan ? 'Edit study plan' : 'Create a study plan'}>
      <div className="ap-form">
        <div className="ap-field">
          <label htmlFor="ap-plan-title">Plan name</label>
          <input id="ap-plan-title" value={form.title} onChange={e => setForm(f => ({ ...f, title: e.target.value }))} placeholder="e.g. Two-week revision for exams" autoFocus />
        </div>

        <div className="ap-field">
          <label>Sessions</label>
          <span className="ap-help">Add what you plan to do, when, and for how long. Press Enter to start the next session — dates and times fill in day by day.</span>
          <div className="ap-sessions">
            <div className="ap-session-head" aria-hidden="true">
              <span>Session</span>
              <span>Date</span>
              <span>Time</span>
              <span>Min</span>
              <span />
            </div>
            {sessions.map((s, i) => (
              <div key={i} className="ap-session-row">
                <input
                  ref={el => { titleRefs.current[i] = el; }}
                  className="ap-session-name"
                  value={s.title}
                  onChange={e => setSession(i, { title: e.target.value })}
                  onKeyDown={e => onTitleKey(e, s)}
                  placeholder={`Session ${i + 1}`}
                  aria-label={`Session ${i + 1} name`}
                />
                <input className="ap-session-date" type="date" value={s.dueDate} onChange={e => setSession(i, { dueDate: e.target.value })} aria-label={`Session ${i + 1} date`} />
                <span className="ap-session-time">
                  <input type="time" value={s.startTime} onChange={e => setSession(i, { startTime: e.target.value })} aria-label={`Session ${i + 1} start time`} />
                  <span className="ap-session-dash">–</span>
                  <input type="time" value={s.endTime} onChange={e => setSession(i, { endTime: e.target.value })} aria-label={`Session ${i + 1} end time`} />
                </span>
                <input className="ap-session-min" type="number" min={5} max={600} value={s.durationMinutes} onChange={e => setSession(i, { durationMinutes: e.target.value })} aria-label={`Session ${i + 1} minutes`} />
                <button
                  type="button"
                  className="ap-icon-btn ap-session-del"
                  disabled={sessions.length === 1}
                  onClick={() => setSessions(prev => prev.length > 1 ? prev.filter((_, idx) => idx !== i) : prev)}
                  aria-label="Remove session"
                >
                  <Icon name="trash" size={15} />
                </button>
              </div>
            ))}
          </div>
          <button type="button" className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start', marginTop: 8 }} onClick={() => addRow(false)}>
            <Icon name="plus" size={14} /> Add session
          </button>
        </div>

        <div className="ap-form-row">
          <div className="ap-field">
            <label htmlFor="ap-plan-days">Runs for (days)</label>
            <input id="ap-plan-days" type="number" min={1} max={120} value={form.days} onChange={e => setForm(f => ({ ...f, days: e.target.value }))} />
          </div>
          <div className="ap-field">
            <label htmlFor="ap-plan-diff">Difficulty</label>
            <select id="ap-plan-diff" value={form.difficulty} onChange={e => setForm(f => ({ ...f, difficulty: e.target.value }))}>
              <option value="easy">Easy</option>
              <option value="medium">Medium</option>
              <option value="hard">Hard</option>
            </select>
          </div>
          <div className="ap-field">
            <label htmlFor="ap-plan-goal">Linked goal</label>
            <select id="ap-plan-goal" value={form.goalId} onChange={e => setForm(f => ({ ...f, goalId: e.target.value }))}>
              <option value="">Not linked</option>
              {goals.map(g => <option key={g._id} value={g._id}>{g.title}</option>)}
            </select>
          </div>
        </div>

        <div className="ap-field">
          <label htmlFor="ap-plan-notes">Notes (optional)</label>
          <textarea id="ap-plan-notes" rows={2} value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} />
        </div>

        {error && <div className="error-text">{error}</div>}
      </div>
      <div className="form-actions" style={{ justifyContent: 'flex-end', marginTop: 18 }}>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn-primary btn-sm" onClick={submit} disabled={busy}>
          {busy ? 'Saving…' : plan ? 'Save plan' : 'Create plan'}
        </button>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------- goal detail */
export function GoalDetail({ open, detail, loading, subjects = [], onClose, onEdit, onStatus, onDelete, busy }) {
  const goal = detail?.goal;
  const tasks = detail?.tasks || [];
  const plans = detail?.plans || [];
  const subjectsMap = useMemo(() => {
    const m = {};
    subjects.forEach(s => { m[s.subjectId] = s.name; });
    return m;
  }, [subjects]);

  const done = tasks.filter(t => t.status === 'done').length;
  const gpt = goalGapText(goal);

  return (
    <Modal open={open} onClose={onClose} maxWidth={600} title="Goal details">
      {loading && <Spinner label="Loading goal…" />}
      {!loading && !goal && <div className="empty">This goal could not be loaded.</div>}
      {!loading && goal && (
        <div className="ap-form">
          <div>
            <div className="ap-goal-top">
              <div className="ap-goal-title" style={{ fontSize: 18 }}>{goal.title}</div>
              <StatusPill status={goal.status} />
            </div>
            {goal.description && <p className="ap-card-sub" style={{ marginTop: 6 }}>{goal.description}</p>}
          </div>

          <div className="ap-meta">
            <span><Icon name="layers" size={14} /> {GOAL_TYPES.find(t => t.value === goal.type)?.label || goal.type}</span>
            {goal.subject && <span><Icon name="book" size={14} /> {subjectsMap[goal.subject] || 'Subject'}</span>}
            <span><PriorityPill value={goal.priority} /></span>
            {goal.startDate && <span><Icon name="calendar" size={14} /> started {fmtDate(goal.startDate)}</span>}
            {goal.deadline && <span><Icon name="clock" size={14} /> due {fmtDate(goal.deadline)}</span>}
          </div>

          <div className="ap-card" style={{ padding: 14 }}>
            <div className="flex justify-between items-center" style={{ marginBottom: 8 }}>
              <span style={{ fontSize: 13, fontWeight: 600 }}>Measurement</span>
              <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                {goal.current ?? goal.baselineValue ?? '—'} → {goal.targetValue == null ? '—' : goal.targetValue}
              </span>
            </div>
            <Bar percent={goalPercent(goal)} tone={(goalPercent(goal) ?? 0) >= 100 ? 'green' : undefined} />
            <div className="ap-meta" style={{ marginTop: 8 }}>
              {gpt && <span>{gpt}</span>}
              <span>{tasks.length} task{tasks.length === 1 ? '' : 's'} ({done} done)</span>
              <span>{plans.length} plan{plans.length === 1 ? '' : 's'}</span>
            </div>
          </div>

          {goal.notes && (
            <div className="ap-field">
              <label>Notes</label>
              <div className="ap-reflection-body">{goal.notes}</div>
            </div>
          )}

          {(goal.history || []).length > 0 && (
            <div className="ap-field">
              <label>History</label>
              <div className="ap-history">
                {[...goal.history].reverse().map((h, i) => (
                  <div key={i} className="ap-history-item">
                    <span className="ap-history-dot" />
                    <div>
                      <div style={{ fontWeight: 600, textTransform: 'capitalize' }}>{h.status}</div>
                      <div className="ap-history-time">{fmtDateTime(h.at)}{h.note ? ` • ${h.note}` : ''}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {(tasks.length > 0 || plans.length > 0) && (
            <div className="ap-field">
              <label>Linked work</label>
              <div className="ap-detail-list">
                {tasks.slice(0, 6).map(t => (
                  <div key={t._id} className="ap-meta" style={{ justifyContent: 'space-between' }}>
                    <span><Icon name={t.status === 'done' ? 'checkCircle' : 'clock'} size={14} /> {t.title}</span>
                    <span>{t.dueDate ? fmtDate(t.dueDate) : ''}</span>
                  </div>
                ))}
                {plans.slice(0, 4).map(p => (
                  <div key={p._id} className="ap-meta" style={{ justifyContent: 'space-between' }}>
                    <span><Icon name="bookOpen" size={14} /> {p.title}</span>
                    <span>{(p.items || []).length} sessions</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="form-actions" style={{ justifyContent: 'space-between', marginTop: 6 }}>
            <button type="button" className="btn btn-danger btn-sm" onClick={onDelete} disabled={busy}>
              <Icon name="trash" size={14} /> Delete
            </button>
            <div className="flex gap-2 flex-wrap">
              <button type="button" className="btn btn-outline btn-sm" onClick={onEdit} disabled={busy}>
                <Icon name="edit" size={14} /> Edit
              </button>
              {goal.status === 'active' && goal.decided === false && (
                <span className="ap-goal-auto"><Icon name="clock" size={14} /> Waiting for the final mark before this is decided</span>
              )}
              {goal.status === 'active' && goal.decided !== false && (
                <span className="ap-goal-auto"><Icon name="award" size={14} /> Achieves automatically when you reach your target</span>
              )}
              {goal.status === 'achieved' && (
                <button type="button" className="btn btn-outline btn-sm" onClick={() => onStatus('active')} disabled={busy}>
                  <Icon name="refresh" size={14} /> Reopen
                </button>
              )}
              {goal.status !== 'archived' ? (
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => onStatus('archived')} disabled={busy}>Archive</button>
              ) : (
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => onStatus('active')} disabled={busy}>Reactivate</button>
              )}
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}
