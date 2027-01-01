import { useState, useEffect, useCallback } from 'react';
import api from '../../api';
import '../pages.css';

// Exam gateway (item 18). The director unlocks with their password, then lays
// one paper across as many schools as they like: the same title, grade, weight
// and subject list becomes an exam shell in every chosen school, ready for that
// school's own staff to fill with questions.
export default function ExamGateway() {
  const [unlocked, setUnlocked] = useState(null); // null = still asking the server
  const [password, setPassword] = useState('');
  const [unlockErr, setUnlockErr] = useState('');
  const [busy, setBusy] = useState(false);

  const [form, setForm] = useState({
    title: '', gradeLevel: '', maxMarks: 100, durationMinutes: 60,
    semester: 1, academicYear: '', examPassword: '',
    scheduledStart: '', scheduledEnd: '',
    includeInFinalMark: true, useSharedQuestions: false
  });
  const [subjects, setSubjects] = useState([]);
  const [pickedSubjects, setPickedSubjects] = useState([]);
  const [schools, setSchools] = useState([]);
  const [search, setSearch] = useState('');
  const [pickedSchools, setPickedSchools] = useState([]);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);

  useEffect(() => {
    api.get('/admin/exam-gateway/status')
      .then(res => setUnlocked(!!res.data.unlocked))
      .catch(() => setUnlocked(false));
  }, []);

  const unlock = async (e) => {
    e.preventDefault();
    setBusy(true);
    setUnlockErr('');
    try {
      await api.post('/admin/exam-gateway/unlock', { password });
      setUnlocked(true);
      setPassword('');
    } catch (err) {
      setUnlockErr(err.response?.data?.error || 'Could not unlock the gateway.');
    } finally { setBusy(false); }
  };

  const lock = async () => {
    try { await api.post('/admin/exam-gateway/lock'); } catch { /* already locked */ }
    setUnlocked(false);
    setResult(null);
  };

  // Subjects follow the chosen grade: they come from this school's catalogue
  // and are matched by name in each target school.
  useEffect(() => {
    if (!unlocked || !form.gradeLevel) { setSubjects([]); setPickedSubjects([]); return; }
    api.get('/admin/exam-gateway/subjects', { params: { grade: form.gradeLevel } })
      .then(res => { setSubjects(res.data.subjects || []); setPickedSubjects([]); })
      .catch(() => setSubjects([]));
  }, [unlocked, form.gradeLevel]);

  const loadSchools = useCallback(() => {
    if (!unlocked) return;
    api.get('/admin/exam-gateway/schools', { params: { search } })
      .then(res => setSchools(res.data.schools || []))
      .catch(() => setSchools([]));
  }, [unlocked, search]);

  useEffect(() => { loadSchools(); }, [loadSchools]);

  const toggle = (list, setList, id) => {
    setList(list.includes(id) ? list.filter(x => x !== id) : [...list, id]);
  };

  const generate = async () => {
    setBusy(true);
    setError('');
    setResult(null);
    try {
      const payload = {
        ...form,
        gradeLevel: Number(form.gradeLevel),
        maxMarks: Number(form.maxMarks),
        durationMinutes: Number(form.durationMinutes),
        semester: Number(form.semester),
        subjectNames: pickedSubjects,
        schoolIds: pickedSchools
      };
      const res = await api.post('/admin/exam-gateway/exams', payload);
      setResult(res.data);
    } catch (err) {
      setError(err.response?.data?.error || 'Could not generate the exams.');
      if (err.response?.data?.code === 'gateway_locked') setUnlocked(false);
    } finally { setBusy(false); }
  };

  if (unlocked === null) {
    return <div className="page fade-in"><div className="spinner" /></div>;
  }

  if (!unlocked) {
    return (
      <div className="page fade-in">
        <h2 className="page-title">Exam Gateway</h2>
        <div className="glass panel" style={{ maxWidth: 460 }}>
          <div className="panel-title">Locked</div>
          <p className="text-muted" style={{ fontSize: 13 }}>
            Generating exams across several schools needs a second confirmation. Enter your own
            password to open the gateway for the next 15 minutes.
          </p>
          <form onSubmit={unlock}>
            <label className="text-muted" style={{ fontSize: 12 }}>Your password</label>
            <input
              type="password"
              value={password}
              autoFocus
              onChange={e => setPassword(e.target.value)}
              placeholder="••••••••"
            />
            {unlockErr && <div className="error-text" style={{ marginTop: 8 }}>{unlockErr}</div>}
            <button className="btn btn-primary mt-3" type="submit" disabled={busy || !password}>
              {busy ? 'Checking…' : 'Unlock gateway'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const visibleSchools = schools;

  return (
    <div className="page fade-in">
      <div className="flex justify-between items-center mb-4" style={{ flexWrap: 'wrap', gap: 8 }}>
        <h2 className="page-title" style={{ margin: 0 }}>Exam Gateway</h2>
        <button className="btn btn-sm btn-outline" onClick={lock}>Lock gateway</button>
      </div>

      <div className="text-muted" style={{ fontSize: 12, marginBottom: 14 }}>
        One paper, every chosen school. Each selected subject becomes its own exam shell in each school,
        graded on this school's catalogue — schools that do not teach that subject are skipped and listed
        below. Its own staff then add the questions.
      </div>

      <div className="glass panel" style={{ marginBottom: 16 }}>
        <div className="panel-title">Paper</div>
        <div className="flex gap-3" style={{ flexWrap: 'wrap' }}>
          <div style={{ flex: 2, minWidth: 220 }}>
            <label className="text-muted" style={{ fontSize: 12 }}>Title</label>
            <input
              value={form.title}
              placeholder="Grade 8 Mid-term Exam"
              onChange={e => setForm({ ...form, title: e.target.value })}
            />
          </div>
          <div style={{ flex: 1, minWidth: 130 }}>
            <label className="text-muted" style={{ fontSize: 12 }}>Grade</label>
            <select value={form.gradeLevel} onChange={e => setForm({ ...form, gradeLevel: e.target.value })}>
              <option value="">Pick…</option>
              {Array.from({ length: 12 }, (_, i) => i + 1).map(g => <option key={g} value={g}>Grade {g}</option>)}
            </select>
          </div>
          <div style={{ flex: 1, minWidth: 120 }}>
            <label className="text-muted" style={{ fontSize: 12 }}>Weight (marks)</label>
            <input type="number" min={1} value={form.maxMarks} onChange={e => setForm({ ...form, maxMarks: e.target.value })} />
          </div>
          <div style={{ flex: 1, minWidth: 120 }}>
            <label className="text-muted" style={{ fontSize: 12 }}>Duration (min)</label>
            <input type="number" min={1} value={form.durationMinutes} onChange={e => setForm({ ...form, durationMinutes: e.target.value })} />
          </div>
        </div>
        <div className="flex gap-3" style={{ flexWrap: 'wrap', marginTop: 10 }}>
          <div style={{ flex: 1, minWidth: 120 }}>
            <label className="text-muted" style={{ fontSize: 12 }}>Semester</label>
            <select value={form.semester} onChange={e => setForm({ ...form, semester: e.target.value })}>
              <option value={1}>Semester 1</option>
              <option value={2}>Semester 2</option>
            </select>
          </div>
          <div style={{ flex: 1, minWidth: 150 }}>
            <label className="text-muted" style={{ fontSize: 12 }}>Academic year</label>
            <input value={form.academicYear} placeholder="2025/26" onChange={e => setForm({ ...form, academicYear: e.target.value })} />
          </div>
          <div style={{ flex: 1, minWidth: 160 }}>
            <label className="text-muted" style={{ fontSize: 12 }}>Opens (optional)</label>
            <input type="datetime-local" value={form.scheduledStart} onChange={e => setForm({ ...form, scheduledStart: e.target.value })} />
          </div>
          <div style={{ flex: 1, minWidth: 160 }}>
            <label className="text-muted" style={{ fontSize: 12 }}>Closes (optional)</label>
            <input type="datetime-local" value={form.scheduledEnd} onChange={e => setForm({ ...form, scheduledEnd: e.target.value })} />
          </div>
          <div style={{ flex: 1, minWidth: 160 }}>
            <label className="text-muted" style={{ fontSize: 12 }}>Exam password (optional)</label>
            <input type="text" value={form.examPassword} placeholder="Told to the class" onChange={e => setForm({ ...form, examPassword: e.target.value })} />
          </div>
        </div>
        <div className="flex gap-3 mt-3" style={{ flexWrap: 'wrap' }}>
          <label className="flex items-center gap-2" style={{ fontSize: 13, cursor: 'pointer' }}>
            <input type="checkbox" checked={form.includeInFinalMark} onChange={e => setForm({ ...form, includeInFinalMark: e.target.checked })} style={{ width: 'auto', minWidth: 0 }} />
            Counts toward final marks
          </label>
          <label className="flex items-center gap-2" style={{ fontSize: 13, cursor: 'pointer' }}>
            <input type="checkbox" checked={form.useSharedQuestions} onChange={e => setForm({ ...form, useSharedQuestions: e.target.checked })} style={{ width: 'auto', minWidth: 0 }} />
            Fill from the shared question bank
          </label>
        </div>

        <div style={{ marginTop: 14 }}>
          <label className="text-muted" style={{ fontSize: 12 }}>Subjects for this paper</label>
          {!form.gradeLevel ? (
            <div className="text-muted" style={{ fontSize: 13 }}>Pick a grade first.</div>
          ) : subjects.length === 0 ? (
            <div className="text-muted" style={{ fontSize: 13 }}>No subjects on this school's catalogue for that grade.</div>
          ) : (
            <div className="flex gap-2" style={{ flexWrap: 'wrap', marginTop: 4 }}>
              {subjects.map(s => (
                <label key={s._id} className="btn btn-sm btn-outline" style={{ cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={pickedSubjects.includes(s.name)}
                    onChange={() => toggle(pickedSubjects, setPickedSubjects, s.name)}
                    style={{ width: 'auto', minWidth: 0 }}
                  />
                  {s.name}{s.isEes ? ' · Decisive' : ''}
                </label>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="glass panel" style={{ marginBottom: 16 }}>
        <div className="flex justify-between items-center" style={{ gap: 8, flexWrap: 'wrap' }}>
          <div className="panel-title" style={{ margin: 0 }}>
            Schools{pickedSchools.length > 0 ? ` (${pickedSchools.length} picked)` : ''}
          </div>
          <div className="flex gap-2">
            <button className="btn btn-sm btn-ghost" onClick={() => setPickedSchools(visibleSchools.map(s => s._id))}>
              Select shown
            </button>
            <button className="btn btn-sm btn-ghost" onClick={() => setPickedSchools([])}>Clear</button>
          </div>
        </div>
        <input
          value={search}
          placeholder="Search schools"
          onChange={e => setSearch(e.target.value)}
          style={{ marginTop: 8, marginBottom: 10 }}
        />
        {visibleSchools.length === 0 ? (
          <div className="empty">No schools match that search.</div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 8 }}>
            {visibleSchools.map(s => (
              <label
                key={s._id}
                className="flex items-center justify-between"
                style={{
                  gap: 8, padding: '8px 10px', borderRadius: 8, fontSize: 13, cursor: 'pointer',
                  border: `1px solid ${pickedSchools.includes(s._id) ? 'var(--primary)' : 'var(--border, #ddd)'}`,
                  background: pickedSchools.includes(s._id) ? 'rgba(16,185,129,.08)' : 'transparent'
                }}
              >
                <span className="flex items-center" style={{ gap: 8 }}>
                  <input
                    type="checkbox"
                    checked={pickedSchools.includes(s._id)}
                    onChange={() => toggle(pickedSchools, setPickedSchools, s._id)}
                    style={{ width: 'auto', minWidth: 0 }}
                  />
                  <span>
                    {s.name}
                    {s.suspended && <span className="tag tag-amber" style={{ marginLeft: 6 }}>Suspended</span>}
                  </span>
                </span>
                <span className="text-muted" style={{ fontSize: 12 }}>{s.students} students</span>
              </label>
            ))}
          </div>
        )}
      </div>

      {error && <div className="error-text mb-2">{error}</div>}
      {result && (
        <div className="glass panel mb-3" style={{ borderColor: 'var(--primary)' }}>
          <div className="panel-title">Generated {result.created} exam(s)</div>
          <div style={{ fontSize: 13 }}>
            {result.schools} school(s) · {result.subjects} subject(s) chosen.
            {result.skipped?.length > 0 && (
              <div style={{ marginTop: 8 }}>
                <strong>Skipped:</strong>
                <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                  {result.skipped.map((s, i) => (
                    <li key={i}>
                      {s.school ? `${s.school} — ${s.subject}: ` : ''}{s.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      )}

      <div className="flex gap-2">
        <button
          className="btn btn-primary"
          onClick={generate}
          disabled={busy || !form.title || !form.gradeLevel || pickedSchools.length === 0 || pickedSubjects.length === 0}
        >
          {busy ? 'Generating…' : `Generate in ${pickedSchools.length} school(s)`}
        </button>
      </div>
    </div>
  );
}
