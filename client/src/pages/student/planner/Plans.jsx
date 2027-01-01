import { useEffect, useState } from 'react';
import Icon from '../../../components/Icon';
import ModelSelector from '../../../components/ModelSelector';
import { Spinner } from '../../../components/ui/States';
import { sanitizeHtml } from '../../../utils/sanitizeHtml';
import { Bar, SectionEmpty, goalSubjectName, fmtDate, relativeDay } from './shared';
import { sessionWindow } from './modals';

function fmtTime(t) {
  if (!t) return '';
  const [h, m] = String(t).split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return t;
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

function fmtWindow(w) {
  if (!w) return '';
  return w.split(' – ').map(fmtTime).join(' – ');
}

// Group sessions into day buckets, ordered by date then start time, so the plan
// reads like a schedule rather than a flat list.
function groupByDay(items) {
  const groups = new Map();
  items.forEach((it, index) => {
    const key = it.dueDate ? new Date(it.dueDate).toDateString() : 'none';
    if (!groups.has(key)) groups.set(key, { date: it.dueDate || null, rows: [] });
    groups.get(key).rows.push({ ...it, index });
  });
  const list = [...groups.values()];
  list.forEach(g => g.rows.sort((a, b) => String(a.startTime || '').localeCompare(String(b.startTime || ''))));
  list.sort((a, b) => {
    if (!a.date) return 1;
    if (!b.date) return -1;
    return new Date(a.date) - new Date(b.date);
  });
  return list;
}

function planSubjects(plan) {
  const names = (plan.subjects || []).map(s => s?.name || s).filter(Boolean);
  return names.length ? names.join(', ') : 'No subjects set';
}

const WEEKDAYS = [
  { value: 0, label: 'Sun' },
  { value: 1, label: 'Mon' },
  { value: 2, label: 'Tue' },
  { value: 3, label: 'Wed' },
  { value: 4, label: 'Thu' },
  { value: 5, label: 'Fri' },
  { value: 6, label: 'Sat' }
];

function todayInput() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export default function Plans({
  plans, loading, activeId, active, onSelect, subjects,
  onNew, onEdit, onDuplicate, onArchive, onDelete, onToggleSession, onAddSession,
  onGenerate, generating, genError, model, onModelChange
}) {
  const [showAi, setShowAi] = useState(false);
  const [subjRows, setSubjRows] = useState([{ name: '', isEes: false }]);
  const [aiTitle, setAiTitle] = useState('');
  const [days, setDays] = useState(30);
  const [difficulty, setDifficulty] = useState('medium');
  const [goal, setGoal] = useState('');
  const [focusAreas, setFocusAreas] = useState('');
  const [examDate, setExamDate] = useState('');
  const [startDate, setStartDate] = useState(todayInput);
  const [dailyMinutes, setDailyMinutes] = useState(120);
  const [sessionLength, setSessionLength] = useState(45);
  const [preferredStartTime, setPreferredStartTime] = useState('16:00');
  const [studyDays, setStudyDays] = useState([0, 1, 2, 3, 4, 5, 6]);
  const [notes, setNotes] = useState('');
  const [localError, setLocalError] = useState('');
  const [prefilled, setPrefilled] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [newSession, setNewSession] = useState({ title: '', dueDate: '', startTime: '', endTime: '', durationMinutes: 30 });

  // Offer the student's real subjects the first time they open the AI form, so
  // they do not have to retype what EduOS already knows.
  useEffect(() => {
    if (!showAi || prefilled) return;
    const names = (subjects || []).map(s => ({ name: s.name || '', isEes: !!(s.isEes || s.ees) })).filter(s => s.name);
    if (!names.length) return;
    if (subjRows.some(r => r.name.trim())) {
      setPrefilled(true);
      return;
    }
    setSubjRows(names);
    setPrefilled(true);
  }, [showAi, prefilled, subjects, subjRows]);

  const addRow = () => setSubjRows(prev => [...prev, { name: '', isEes: false }]);
  const setRow = (i, patch) => setSubjRows(prev => prev.map((r, idx) => idx === i ? { ...r, ...patch } : r));
  const toggleDay = (day) => setStudyDays(prev => prev.includes(day) ? prev.filter(d => d !== day) : [...prev, day].sort((a, b) => a - b));

  const generate = () => {
    setLocalError('');
    const valid = subjRows.filter(r => r.name.trim());
    if (!valid.length) { setLocalError('Add at least one subject so BnexusAI knows what to plan.'); return; }
    if (!goal.trim()) { setLocalError('Tell BnexusAI your goal — for example, “prepare for my maths midterm”.'); return; }
    if (!studyDays.length) { setLocalError('Choose at least one study day.'); return; }
    const payload = {
      title: aiTitle.trim() || undefined,
      subjects: valid.map(r => ({ name: r.name.trim(), isEes: r.isEes })),
      days: Number(days) || 30,
      difficulty,
      goal: goal.trim(),
      focusAreas: focusAreas.trim(),
      examDate: examDate || undefined,
      startDate: startDate || undefined,
      dailyMinutes: Number(dailyMinutes) || 120,
      sessionLength: Number(sessionLength) || 45,
      preferredStartTime: preferredStartTime || '16:00',
      studyDays,
      notes: notes.trim(),
      model: model || undefined
    };
    onGenerate(payload);
  };

  const addSession = () => {
    if (!newSession.title.trim()) return;
    onAddSession({ ...newSession, durationMinutes: Number(newSession.durationMinutes) || 30, dueDate: newSession.dueDate || null });
    setNewSession({ title: '', dueDate: '', startTime: '', endTime: '', durationMinutes: 30 });
  };

  const items = active?.items || [];
  const done = items.filter(i => i.done).length;
  const dayGroups = groupByDay(items);

  return (
    <>
      <div className="ap-section-head">
        <div>
          <h2 className="ap-section-title">Study Plans</h2>
          <p className="ap-section-sub">Map out sessions across the days ahead, then tick them off. You can plan by hand or ask BnexusAI for a first draft.</p>
        </div>
        <div className="ap-card-actions">
          <button type="button" className="btn btn-primary btn-sm" onClick={onNew}><Icon name="plus" size={14} /> Create plan</button>
          <button type="button" className="btn btn-outline btn-sm" onClick={() => setShowAi(v => !v)}><Icon name="sparkles" size={14} /> Generate with AI</button>
        </div>
      </div>

      {showAi && (
        <div className="ap-card">
          <div className="ap-card-head">
            <div>
              <h3 className="ap-card-title"><Icon name="sparkles" size={17} /> Generate a plan with BnexusAI</h3>
              <p className="ap-card-sub">Tell it what you are aiming for, what feels hard, and when you can study. It builds real sessions from these details — you can edit or tick them off afterwards.</p>
            </div>
          </div>

          <div className="ap-form">
            <div className="ap-field">
              <label>Subjects</label>
              <span className="ap-help">Pick the subjects to include. Mark Decisive subjects to give them extra revision time.</span>
              <div className="flex flex-col gap-2" style={{ marginTop: 4 }}>
                {subjRows.map((r, i) => (
                  <div key={i} className="flex flex-wrap gap-2 items-center">
                    <input value={r.name} onChange={e => setRow(i, { name: e.target.value })} placeholder={`Subject ${i + 1}`} aria-label={`Subject ${i + 1}`} style={{ flex: 1, minWidth: 160 }} />
                    <label className="ap-check" style={{ whiteSpace: 'nowrap' }}>
                      <input type="checkbox" checked={r.isEes} onChange={e => setRow(i, { isEes: e.target.checked })} />
                      Decisive
                    </label>
                    {subjRows.length > 1 && (
                      <button type="button" className="ap-icon-btn" onClick={() => setSubjRows(prev => prev.filter((_, idx) => idx !== i))} aria-label="Remove subject">
                        <Icon name="trash" size={15} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
              <button type="button" className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start', marginTop: 4 }} onClick={addRow}>
                <Icon name="plus" size={14} /> Add subject
              </button>
            </div>

            <div className="ap-form-row">
              <div className="ap-field" style={{ gridColumn: '1 / -1' }}>
                <label htmlFor="ap-gen-goal">What do you want to achieve? <span aria-hidden="true">*</span></label>
                <input id="ap-gen-goal" value={goal} onChange={e => setGoal(e.target.value)} placeholder="e.g. Raise my maths mark and prepare for the biology midterm" maxLength={300} />
              </div>
              <div className="ap-field">
                <label htmlFor="ap-gen-title">Plan name (optional)</label>
                <input id="ap-gen-title" value={aiTitle} onChange={e => setAiTitle(e.target.value)} placeholder="e.g. Midterm revision" maxLength={120} />
              </div>
              <div className="ap-field">
                <label htmlFor="ap-gen-exam">Exam or deadline date (optional)</label>
                <input id="ap-gen-exam" type="date" value={examDate} onChange={e => setExamDate(e.target.value)} min={startDate || undefined} />
                <span className="ap-help">If a test is coming up, revision is scheduled before it.</span>
              </div>
            </div>

            <div className="ap-field">
              <label htmlFor="ap-gen-focus">Weak topics or focus areas (optional)</label>
              <textarea id="ap-gen-focus" rows={2} value={focusAreas} onChange={e => setFocusAreas(e.target.value)} placeholder="e.g. Fractions and algebra, cell division, essay structure — anything you find difficult" maxLength={500} />
            </div>

            <div className="ap-form-row">
              <div className="ap-field">
                <label htmlFor="ap-gen-start">Start date</label>
                <input id="ap-gen-start" type="date" value={startDate} onChange={e => setStartDate(e.target.value)} />
              </div>
              <div className="ap-field">
                <label htmlFor="ap-gen-days">Plan length (days)</label>
                <input id="ap-gen-days" type="number" min={1} max={90} value={days} onChange={e => setDays(e.target.value)} />
              </div>
              <div className="ap-field">
                <label htmlFor="ap-gen-diff">Difficulty</label>
                <select id="ap-gen-diff" value={difficulty} onChange={e => setDifficulty(e.target.value)}>
                  <option value="easy">Easy</option>
                  <option value="medium">Medium</option>
                  <option value="hard">Hard</option>
                </select>
              </div>
            </div>

            <div className="ap-field">
              <label>Study days</label>
              <span className="ap-help">Which days of the week can you study?</span>
              <div className="flex flex-wrap gap-2" style={{ marginTop: 4 }}>
                {WEEKDAYS.map(d => {
                  const on = studyDays.includes(d.value);
                  return (
                    <button
                      key={d.value}
                      type="button"
                      className={`btn btn-sm ${on ? 'btn-primary' : 'btn-outline'}`}
                      onClick={() => toggleDay(d.value)}
                      aria-pressed={on}
                    >
                      {d.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="ap-form-row">
              <div className="ap-field">
                <label htmlFor="ap-gen-daily">Minutes per study day</label>
                <input id="ap-gen-daily" type="number" min={15} max={600} step={15} value={dailyMinutes} onChange={e => setDailyMinutes(e.target.value)} />
              </div>
              <div className="ap-field">
                <label htmlFor="ap-gen-session">Session length (minutes)</label>
                <input id="ap-gen-session" type="number" min={15} max={180} step={5} value={sessionLength} onChange={e => setSessionLength(e.target.value)} />
              </div>
              <div className="ap-field">
                <label htmlFor="ap-gen-time">Preferred start time</label>
                <input id="ap-gen-time" type="time" value={preferredStartTime} onChange={e => setPreferredStartTime(e.target.value)} />
              </div>
            </div>

            <div className="ap-field">
              <label htmlFor="ap-gen-notes">Anything else BnexusAI should know? (optional)</label>
              <textarea id="ap-gen-notes" rows={2} value={notes} onChange={e => setNotes(e.target.value)} placeholder="e.g. I have football on Wednesdays, I prefer short sessions, focus on past papers" maxLength={1000} />
            </div>

            <div className="ap-form-row" style={{ alignItems: 'end' }}>
              <div className="ap-field">
                <label>AI model</label>
                <ModelSelector onChange={onModelChange} label="Model" />
              </div>
              <div className="ap-field" style={{ justifyContent: 'flex-end' }}>
                <button type="button" className="btn btn-primary btn-sm" onClick={generate} disabled={generating}>
                  <Icon name="sparkles" size={14} /> {generating ? 'Starting…' : 'Generate plan'}
                </button>
              </div>
            </div>
          </div>

          {(localError || genError) && <div className="error-text" style={{ marginTop: 10 }}>{localError || genError}</div>}
          <p className="ap-card-sub" style={{ marginTop: 8 }}>Plans keep generating even if you leave this page. The chosen model is also saved as your BnexusAI model.</p>
        </div>
      )}

      {loading && <Spinner label="Loading your plans…" />}
      {!loading && plans.length === 0 && (
        <div className="ap-card">
          <SectionEmpty
            icon="bookOpen"
            title="No study plans yet"
            hint="Create one by hand, or generate a first draft with BnexusAI."
            action={<button type="button" className="btn btn-primary btn-sm" onClick={onNew}>Create plan</button>}
          />
        </div>
      )}

      {plans.length > 0 && (
        <div className="ap-grid ap-grid-3">
          {plans.map(p => (
            <div
              key={p._id}
              className={`ap-plan-card${p._id === activeId ? ' active' : ''}`}
              role="button"
              tabIndex={0}
              onClick={() => onSelect(p._id)}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(p._id); } }}
            >
              <div className="ap-goal-top">
                <div className="ap-goal-title">{p.title || 'Study plan'}</div>
                {p.status === 'generating' ? (
                  <span className="ap-pill ap-pill-medium"><span className="ap-pill-dot" />Generating</span>
                ) : p.status === 'failed' ? (
                  <span className="ap-pill ap-pill-high"><span className="ap-pill-dot" />Failed</span>
                ) : (
                  <span className="ap-pill ap-pill-low"><span className="ap-pill-dot" />{p.source === 'recommendation' ? 'Suggested' : 'Ready'}</span>
                )}
              </div>
              <div className="ap-meta">
                <span><Icon name="book" size={14} /> {planSubjects(p)}</span>
                <span><Icon name="calendar" size={14} /> {p.days} days</span>
              </div>
              <div>
                <div className="flex justify-between" style={{ fontSize: 12.5, marginBottom: 5 }}>
                  <span className="text-muted">{p.summary?.doneCount || 0}/{p.summary?.itemCount || items.length || 0} sessions</span>
                  <span className="text-muted">{p.summary?.percent ?? 0}%</span>
                </div>
                <Bar percent={p.summary?.percent ?? 0} tone={p.status === 'failed' ? 'red' : 'green'} />
              </div>
              {p.summary?.nextSession && (
                <div className="ap-meta"><span><Icon name="clock" size={14} /> Next: {p.summary.nextSession.title} · {relativeDay(p.summary.nextSession.dueDate)}{p.summary.nextSession.startTime ? ` · ${fmtTime(p.summary.nextSession.startTime)}` : ''}</span></div>
              )}
              <div className="ap-card-actions" onClick={e => e.stopPropagation()}>
                <button type="button" className="ap-icon-btn" title="Edit" aria-label="Edit plan" onClick={() => onEdit(p)}><Icon name="edit" size={15} /></button>
                <button type="button" className="ap-icon-btn" title="Duplicate" aria-label="Duplicate plan" onClick={() => onDuplicate(p)}><Icon name="fileText" size={15} /></button>
                <button type="button" className="ap-icon-btn" title="Archive" aria-label="Archive plan" onClick={() => onArchive(p)}><Icon name="inbox" size={15} /></button>
                <button type="button" className="ap-icon-btn" title="Delete" aria-label="Delete plan" onClick={() => onDelete(p)}><Icon name="trash" size={15} /></button>
              </div>
            </div>
          ))}
        </div>
      )}

      {active && (
        <div className="ap-card">
          <div className="ap-card-head">
            <div>
              <h3 className="ap-card-title"><Icon name="bookOpen" size={17} /> {active.title || 'Study plan'}</h3>
              <p className="ap-card-sub">
                {active.status === 'generating'
                  ? 'Drafting sessions…'
                  : `${done}/${items.length} sessions done · ${active.days} days · ${active.difficulty}`}
              </p>
            </div>
            <div className="ap-card-actions">
              {active.html && active.status === 'ready' && (
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowPreview(v => !v)}>
                  {showPreview ? 'Hide preview' : 'Preview'}
                </button>
              )}
              <button type="button" className="btn btn-outline btn-sm" onClick={() => onEdit(active)}><Icon name="edit" size={14} /> Edit</button>
            </div>
          </div>

          {active.status === 'generating' && <Spinner label="BnexusAI is drafting your plan…" />}
          {active.status === 'failed' && (
            <div className="error-text">This plan could not be generated. {active.error || 'Please try again.'}</div>
          )}

          {showPreview && active.html && (
            <div
              className="report-body"
              style={{ marginBottom: 16, padding: 14, border: '1px solid var(--card-border)', borderRadius: 12, overflowX: 'auto' }}
              dangerouslySetInnerHTML={{ __html: sanitizeHtml(active.html) }}
            />
          )}

          {active.status !== 'generating' && (
            <>
              {items.length === 0 && (
                <SectionEmpty icon="calendar" title="No sessions yet" hint="Add the first session below." />
              )}
              <div className="ap-schedule">
                {dayGroups.map((grp, gi) => (
                  <div key={gi} className="ap-schedule-day">
                    <div className="ap-schedule-when">
                      <span className="ap-schedule-label">{grp.date ? relativeDay(grp.date) : 'No date'}</span>
                      {grp.date && <span className="ap-schedule-date">{fmtDate(grp.date)}</span>}
                    </div>
                    <div className="ap-schedule-rows">
                      {grp.rows.map(it => (
                        <div key={it.index} className={`ap-session-card${it.done ? ' done' : ''}`}>
                          <button
                            type="button"
                            className="ap-task-check"
                            style={it.done ? { background: 'var(--accent)', borderColor: 'var(--accent)', color: 'var(--on-accent)' } : undefined}
                            onClick={() => onToggleSession(active._id, it.index, !it.done)}
                            aria-label={it.done ? 'Mark session not done' : 'Mark session done'}
                          >
                            <Icon name="checkCircle" size={13} />
                          </button>
                          <div className="ap-session-body">
                            <div className="ap-session-title">{it.title}</div>
                            <div className="ap-meta">
                              {sessionWindow(it) && <span><Icon name="clock" size={13} /> {fmtWindow(sessionWindow(it))}</span>}
                              <span>{it.durationMinutes} min</span>
                              {it.subject && <span><Icon name="book" size={13} /> {goalSubjectName(subjects, it.subject)}</span>}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>

              <div className="ap-form-row" style={{ marginTop: 14, alignItems: 'end' }}>
                <div className="ap-field">
                  <label htmlFor="ap-session-title">Add a session</label>
                  <input id="ap-session-title" value={newSession.title} onChange={e => setNewSession(s => ({ ...s, title: e.target.value }))} placeholder="e.g. Revise chapter 4" />
                </div>
                <div className="ap-field">
                  <label htmlFor="ap-session-date">Date</label>
                  <input id="ap-session-date" type="date" value={newSession.dueDate} onChange={e => setNewSession(s => ({ ...s, dueDate: e.target.value }))} />
                </div>
                <div className="ap-field">
                  <label htmlFor="ap-session-start">Start</label>
                  <input id="ap-session-start" type="time" value={newSession.startTime} onChange={e => setNewSession(s => ({ ...s, startTime: e.target.value }))} />
                </div>
                <div className="ap-field">
                  <label htmlFor="ap-session-end">End</label>
                  <input id="ap-session-end" type="time" value={newSession.endTime} onChange={e => setNewSession(s => ({ ...s, endTime: e.target.value }))} />
                </div>
                <div className="ap-field">
                  <label htmlFor="ap-session-min">Minutes</label>
                  <input id="ap-session-min" type="number" min={5} max={600} value={newSession.durationMinutes} onChange={e => setNewSession(s => ({ ...s, durationMinutes: e.target.value }))} />
                </div>
                <button type="button" className="btn btn-primary btn-sm" onClick={addSession}><Icon name="plus" size={14} /> Add</button>
              </div>

              {active.notes && <p className="ap-card-sub" style={{ marginTop: 14 }}>{active.notes}</p>}
            </>
          )}
        </div>
      )}
    </>
  );
}
