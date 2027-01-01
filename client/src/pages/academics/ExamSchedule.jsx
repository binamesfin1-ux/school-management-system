import { useMemo, useState, useEffect } from 'react';
import api from '../../api';
import Icon from '../../components/Icon';
import { useRoleFlags } from '../../utils/portal';
import RowMenu from '../../components/ui/RowMenu';
import '../../components/portal.css';
import '../pages.css';
import '../../components/premium.css';

const EMPTY = {
  title: '', subject: '', gradeLevel: 9, date: '', startTime: '', endTime: '',
  room: '', portionStart: '', portionEnd: '', notes: ''
};

function Stat({ icon, tone, label, value, hint }) {
  return (
    <article className={`pm-stat pm-tone-${tone}`}>
      <span className="pm-stat-icon" aria-hidden="true"><Icon name={icon} size={18} /></span>
      <div className="pm-stat-body">
        <span className="pm-stat-value">{value}</span>
        <span className="pm-stat-label">{label}</span>
        {hint && <span className="pm-stat-hint">{hint}</span>}
      </div>
    </article>
  );
}

function dateBadge(value) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return { day: '—', month: '' };
  return {
    day: String(date.getDate()).padStart(2, '0'),
    month: date.toLocaleDateString(undefined, { month: 'short' }).toUpperCase()
  };
}

function fmtDate(value) {
  if (!value) return 'Date not set';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Date not set';
  return date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}

function timeRange(entry) {
  if (!entry.startTime) return 'Time not set';
  return `${entry.startTime}${entry.endTime ? ` – ${entry.endTime}` : ''}`;
}

export default function ExamSchedule() {
  // The coordinator maintains the exam-day timetable. The director may open this
  // workspace for oversight, but the controls stay hidden for them.
  const { canEditCurriculum } = useRoleFlags();
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState(EMPTY);
  const [editingId, setEditingId] = useState(null);

  const load = async () => {
    try {
      const res = await api.get('/academics/exam-schedule');
      setEntries(res.data.schedule || []);
    } catch { /* keep whatever we had */ }
  };

  useEffect(() => {
    load().finally(() => setLoading(false));
  }, []);

  const reset = () => { setForm(EMPTY); setEditingId(null); };

  const save = async () => {
    try {
      if (editingId) await api.put(`/academics/exam-schedule/${editingId}`, form);
      else await api.post('/academics/exam-schedule', form);
      reset();
      await load();
    } catch (e) {
      alert(e.response?.data?.error || 'Could not save the schedule entry.');
    }
  };

  const startEdit = (e) => {
    setEditingId(e._id);
    setForm({
      title: e.title || '', subject: e.subject || '', gradeLevel: e.gradeLevel,
      date: e.date ? new Date(e.date).toISOString().slice(0, 10) : '',
      startTime: e.startTime || '', endTime: e.endTime || '', room: e.room || '',
      portionStart: e.portionStart || '', portionEnd: e.portionEnd || '', notes: e.notes || ''
    });
  };

  const remove = async (id) => {
    try { await api.delete(`/academics/exam-schedule/${id}`); await load(); }
    catch (e) { alert(e.response?.data?.error || 'Could not delete the entry.'); }
  };

  const grades = useMemo(
    () => [...new Set(entries.map((e) => e.gradeLevel).filter((g) => g != null))].sort((a, b) => a - b),
    [entries]
  );
  const sortedEntries = useMemo(() => [...entries].sort((a, b) => {
    const left = a.date ? new Date(a.date).getTime() : Number.MAX_SAFE_INTEGER;
    const right = b.date ? new Date(b.date).getTime() : Number.MAX_SAFE_INTEGER;
    return left - right;
  }), [entries]);
  const nextExam = useMemo(() => {
    const now = new Date();
    now.setHours(0, 0, 0, 0);
    return sortedEntries
      .filter((e) => e.date && new Date(e.date) >= now)[0] || null;
  }, [sortedEntries]);

  if (loading) {
    return (
      <div className="pm-page page" aria-busy="true" aria-label="Loading exam schedule">
        <div className="pm-skeleton" style={{ height: 160 }} />
        <div className="pm-stat-grid">
          {[0, 1, 2, 3].map((key) => <div className="pm-skeleton" style={{ height: 84 }} key={key} />)}
        </div>
        <div className="pm-skeleton" style={{ height: 300 }} />
      </div>
    );
  }

  const field = (props) => <input {...props} />;

  return (
    <div className="pm-page page fade-in">
      <header className="pm-hero">
        <div className="pm-hero-copy">
          <span className="pm-kicker"><span className="pm-kicker-dot" aria-hidden="true" /> Academics workspace</span>
          <h1 className="pm-title">Exam schedule</h1>
          <p className="pm-subtitle">
            Plan when each paper is sat and which portion of the syllabus it covers. Students see
            the entries for their own grade, so every card here is a real calendar commitment.
          </p>
          <div className="pm-chips">
            <span className="pm-chip"><Icon name="presentation" size={13} /> {entries.length} papers</span>
            <span className="pm-chip"><Icon name="grad" size={13} /> {grades.length} grades</span>
            {nextExam ? (
              <span className="pm-chip is-accent"><Icon name="calendar" size={13} /> Next {fmtDate(nextExam.date)}</span>
            ) : (
              <span className="pm-chip"><Icon name="calendar" size={13} /> Nothing upcoming</span>
            )}
            {!canEditCurriculum && <span className="pm-chip is-warning"><Icon name="lock" size={13} /> Read only</span>}
          </div>
        </div>
      </header>

      <section className="pm-stat-grid" aria-label="Exam schedule summary">
        <Stat icon="presentation" tone="violet" label="Scheduled papers" value={entries.length} hint="Across every grade" />
        <Stat icon="grad" tone="blue" label="Grades" value={grades.length} hint="With at least one paper" />
        <Stat
          icon="calendar"
          tone="green"
          label="Next exam"
          value={nextExam ? dateBadge(nextExam.date).day : '—'}
          hint={nextExam ? `${dateBadge(nextExam.date).month} · ${nextExam.title}` : 'No future paper'}
        />
        <Stat icon="pin" tone="amber" label="Rooms in use" value={new Set(entries.map((e) => e.room).filter(Boolean)).size} hint="Distinct venues" />
      </section>

      <div className={`pm-grid ${canEditCurriculum ? 'ratio-1-2' : ''}`}>
        {canEditCurriculum && (
          <section className="pm-panel" aria-label="Exam schedule form">
            <div className="pm-panel-head">
              <div>
                <span className="pm-panel-kicker">{editingId ? 'Edit paper' : 'New paper'}</span>
                <h2 className="pm-panel-title">{editingId ? 'Update exam entry' : 'Add to schedule'}</h2>
                <p className="pm-panel-sub">Only the coordinator can publish a paper.</p>
              </div>
            </div>
            <div className="pm-form-card">
              <div className="pm-field">
                <span className="pm-field-label">Exam title</span>
                {field({ placeholder: 'e.g. Mid-Term Mathematics', value: form.title, onChange: e => setForm({ ...form, title: e.target.value }) })}
              </div>
              <div className="pm-form-grid">
                <div className="pm-field">
                  <span className="pm-field-label">Subject</span>
                  {field({ placeholder: 'Subject', value: form.subject, onChange: e => setForm({ ...form, subject: e.target.value }) })}
                </div>
                <div className="pm-field">
                  <span className="pm-field-label">Grade</span>
                  <select value={form.gradeLevel} onChange={e => setForm({ ...form, gradeLevel: Number(e.target.value) })}>
                    {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(g => <option key={g} value={g}>Grade {g}</option>)}
                  </select>
                </div>
              </div>
              <div className="pm-field">
                <span className="pm-field-label">Date</span>
                <input type="date" value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} />
              </div>
              <div className="pm-form-grid">
                <div className="pm-field">
                  <span className="pm-field-label">Start time</span>
                  <input type="time" value={form.startTime} onChange={e => setForm({ ...form, startTime: e.target.value })} />
                </div>
                <div className="pm-field">
                  <span className="pm-field-label">End time</span>
                  <input type="time" value={form.endTime} onChange={e => setForm({ ...form, endTime: e.target.value })} />
                </div>
              </div>
              <div className="pm-field">
                <span className="pm-field-label">Room / venue</span>
                {field({ placeholder: 'Room / venue', value: form.room, onChange: e => setForm({ ...form, room: e.target.value }) })}
              </div>
              <div className="pm-form-grid">
                <div className="pm-field">
                  <span className="pm-field-label">Portion from</span>
                  {field({ placeholder: 'Start', value: form.portionStart, onChange: e => setForm({ ...form, portionStart: e.target.value }) })}
                </div>
                <div className="pm-field">
                  <span className="pm-field-label">Portion to</span>
                  {field({ placeholder: 'End', value: form.portionEnd, onChange: e => setForm({ ...form, portionEnd: e.target.value }) })}
                </div>
              </div>
              <div className="pm-field">
                <span className="pm-field-label">Notes</span>
                <textarea rows={2} placeholder="Notes (optional)" value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} />
              </div>
              <div className="pm-form-actions">
                <button className="btn btn-primary" onClick={save}>{editingId ? 'Save changes' : 'Add to schedule'}</button>
                {editingId && <button className="btn btn-ghost" onClick={reset}>Cancel</button>}
              </div>
            </div>
          </section>
        )}

        <section className="pm-panel" aria-label="Scheduled exams">
          <div className="pm-panel-head">
            <div>
              <span className="pm-panel-kicker">Calendar</span>
              <h2 className="pm-panel-title">Scheduled exams</h2>
              <p className="pm-panel-sub">Every paper in date order, with its portion and venue.</p>
            </div>
            <span className="pm-count-pill">{entries.length} entries</span>
          </div>

          {entries.length === 0 ? (
            <div className="pm-empty">
              <span className="pm-empty-icon"><Icon name="calendar" size={17} /></span>
              <div>
                <strong>No exams scheduled yet</strong>
                <p>Add the first paper to publish it to students in that grade.</p>
              </div>
            </div>
          ) : (
            <div className="pm-card-grid">
              {sortedEntries.map((entry) => {
                const badge = dateBadge(entry.date);
                const portion = (entry.portionStart || entry.portionEnd)
                  ? `${entry.portionStart || ''}${entry.portionEnd ? ` – ${entry.portionEnd}` : ''}`
                  : 'Not set';
                return (
                  <article className="pm-card" key={entry._id}>
                    <div className="pm-card-top">
                      <span className="pm-card-icon"><Icon name="presentation" size={17} /></span>
                      <div className="pm-row-side">
                        <span className="pm-badge blue">Grade {entry.gradeLevel}</span>
                        {canEditCurriculum && (
                          <RowMenu items={[
                            { label: 'Edit', icon: 'edit', onClick: () => startEdit(entry) },
                            { label: 'Delete', icon: 'trash', danger: true, onClick: () => remove(entry._id) }
                          ]} />
                        )}
                      </div>
                    </div>
                    <div>
                      <h3 className="pm-card-title">{entry.title}</h3>
                      <p className="pm-card-sub">{entry.subject || 'No subject'} · {fmtDate(entry.date)}</p>
                    </div>
                    <div className="pm-card-facts">
                      <div className="pm-card-fact"><span>Time</span><span>{timeRange(entry)}</span></div>
                      <div className="pm-card-fact"><span>Room</span><span>{entry.room || 'Not set'}</span></div>
                      <div className="pm-card-fact"><span>Portion</span><span title={portion}>{portion}</span></div>
                    </div>
                    {entry.notes && <p className="pm-card-sub">{entry.notes}</p>}
                    <div className="pm-card-meta">
                      <span className="pm-badge muted">{badge.month} {badge.day}</span>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
