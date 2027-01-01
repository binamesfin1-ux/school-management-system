import { useState, useEffect } from 'react';
import api from '../../api';
import { useRoleFlags } from '../../utils/portal';
import { useAuth } from '../../context/AuthContext';
import RowMenu from '../../components/ui/RowMenu';
import ExamOversight from './exams/ExamOversight';
import '../pages.css';

// datetime-local speaks "YYYY-MM-DDTHH:MM" and always means the viewer's own
// timezone. toISOString() would shift that to UTC and quietly move an exam by
// however many hours the school is from Greenwich, so read the local fields off
// the Date directly.
const toLocalInput = (value) => {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export default function Exams() {
  const { isDirector, base, canAuthorExams } = useRoleFlags();
  const { session } = useAuth();
  const [exams, setExams] = useState([]);
  const [subjects, setSubjects] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({
    title: '', gradeLevel: '', durationMinutes: '', subjectId: '', maxMarks: '', semester: '1',
    includeInFinalMark: true, calculatorEnabled: false, calculatorPassword: '',
    examPassword: '',
    scheduledStart: '', scheduledEnd: ''
  });
  const [formError, setFormError] = useState('');
  const [formLoading, setFormLoading] = useState(false);
  const [editingId, setEditingId] = useState(null);

  const fetchExams = () => {
    api.get('/admin/exams').then(res => setExams(res.data.exams || [])).catch(() => {}).finally(() => setLoading(false));
  };

  useEffect(() => {
    fetchExams();
    // Only the subjects assigned to this account (the whole catalogue for the
    // director, academics and a higher exam creator). A teacher creates exams
    // for their own subjects, never the school's entire catalogue.
    api.get('/admin/my-subjects').then(res => setSubjects(res.data.subjects || [])).catch(() => {});
  }, []);

  const resetForm = () => {
    setForm({
      title: '', gradeLevel: '', durationMinutes: '', subjectId: '', maxMarks: '', semester: '1',
      includeInFinalMark: true, calculatorEnabled: false, calculatorPassword: '',
      examPassword: '',
      scheduledStart: '', scheduledEnd: ''
    });
    setFormError('');
    setEditingId(null);
  };

  const openCreate = () => { resetForm(); setShowForm(true); };

  const openEdit = (exam) => {
    setForm({
      title: exam.title,
      gradeLevel: exam.gradeLevel,
      durationMinutes: exam.durationMinutes,
      subjectId: exam.subjectId || '',
      maxMarks: exam.maxMarks || '',
      semester: exam.semester || '1',
      includeInFinalMark: exam.includeInFinalMark !== false,
      // The stored hash never reaches this form — the creator sets a new
      // password here, or leaves it blank to keep the existing one.
      calculatorEnabled: !!exam.calculatorEnabled,
      calculatorPassword: '',
      examPassword: '',
      // datetime-local wants "YYYY-MM-DDTHH:MM" in the viewer's own timezone,
      // which is not the same string as the stored UTC instant. Slice the ISO
      // value rather than reformatting, and accept that an edit shows the local
      // reading of the stored time — which is the one the teacher set.
      scheduledStart: toLocalInput(exam.scheduledStart),
      scheduledEnd: toLocalInput(exam.scheduledEnd)
    });
    setEditingId(exam._id);
    setShowForm(true);
  };

  const submitForm = async (e) => {
    e.preventDefault();
    setFormError('');
    setFormLoading(true);
    try {
      const payload = {
        title: form.title,
        gradeLevel: Number(form.gradeLevel),
        durationMinutes: Number(form.durationMinutes),
        subjectId: form.subjectId || null,
        maxMarks: Number(form.maxMarks),
        semester: Number(form.semester),
        includeInFinalMark: !!form.includeInFinalMark,
        calculatorEnabled: !!form.calculatorEnabled,
        // A blank field means "no schedule", which the server stores as null. The
        // browser already sends these in the teacher's own timezone.
        scheduledStart: form.scheduledStart || null,
        scheduledEnd: form.scheduledEnd || null
      };
      // Only send a password when one was typed. Sending an empty string on
      // every save is harmless (the server treats it as "keep the current
      // password"), but omitting it keeps the intent obvious.
      if (form.calculatorPassword) payload.calculatorPassword = form.calculatorPassword;
      if (form.examPassword) payload.examPassword = form.examPassword;
      if (editingId) {
        await api.put(`/admin/exams/${editingId}`, payload);
      } else {
        await api.post('/admin/exams', payload);
      }
      setShowForm(false);
      resetForm();
      fetchExams();
    } catch (err) {
      setFormError(err.response?.data?.error || 'Failed to save exam.');
    } finally { setFormLoading(false); }
  };

  const deleteExam = async (id) => {
    if (!window.confirm('Delete this exam?')) return;
    try { await api.delete(`/admin/exams/${id}`); fetchExams(); } catch {}
  };

  const setExamStatus = async (id, status) => {
    try { await api.put(`/admin/exams/${id}`, { status }); fetchExams(); } catch {}
  };

  const releaseNow = async (id) => {
    try { await api.put(`/admin/exams/${id}/results-release`, { releaseDate: new Date().toISOString() }); fetchExams(); } catch {}
  };

  // Drop the schedule entirely: the exam becomes an ordinary manual paper again.
  const clearSchedule = async (exam) => {
    try {
      await api.put(`/admin/exams/${exam._id}`, { scheduledStart: null, scheduledEnd: null });
      fetchExams();
    } catch (e) { alert(e.response?.data?.error || 'Failed to clear the schedule.'); }
  };

  const scheduleOrHide = async (exam) => {
    const current = exam.resultsReleasedAt ? new Date(exam.resultsReleasedAt).toISOString().slice(0, 16) : '';
    const input = window.prompt(
      'Set result release date/time (YYYY-MM-DDTHH:MM).\nLeave empty to keep results hidden / lock them again.',
      current
    );
    if (input === null) return;
    const value = input.trim();
    try {
      await api.put(`/admin/exams/${exam._id}/results-release`, { releaseDate: value === '' ? null : value });
      fetchExams();
    } catch (e) { alert(e.response?.data?.error || 'Failed to update release.'); }
  };

  const isOversightRole = isDirector || session?.role === 'academics';
  if (isOversightRole) {
    return <ExamOversight />;
  }

  // The schedule is shown next to the status because "Pending" alone is
// ambiguous — it can mean waiting for a teacher, or waiting for a clock.
  const statusBadge = (s, scheduledStart, scheduledEnd) => {
    const when = (v) => new Date(v).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
    if (s === 'active') {
      return (
        <span className="flex gap-2" style={{ flexWrap: 'wrap' }}>
          <span className="tag tag-green">● Open now</span>
          {scheduledEnd && <span className="tag" title="No new attempts after this">Closes {when(scheduledEnd)}</span>}
        </span>
      );
    }
    if (s === 'closed') return <span className="tag tag-red" style={{ background: 'rgba(148,163,184,.15)', color: 'var(--text-muted)' }}>Closed</span>;
    if (scheduledStart) return <span className="tag tag-amber" title="Opens itself at this time">Scheduled · Opens {when(scheduledStart)}</span>;
    return <span className="tag tag-amber" title="Press Start Exam to let students in">Draft — not started</span>;
  };

  const subjectName = (id) => subjects.find(s => s._id === id)?.name || '—';

  // Teachers with assigned subjects, or a flagged higher exam creator, may
  // author exams. Everyone else -- the director and the academic coordinator
  // included -- reads them.
  const canManage = canAuthorExams(subjects.length);
  const subjectlessTeacher = !isDirector && session?.role !== 'academics'
    && session?.higher_exam_creator !== true && subjects.length === 0;

  if (loading) return <div className="spinner" />;

  return (
    <div className="page">
      <div className="page-head">
        <h1 className="page-title">Exams</h1>
        {canManage && <button className="btn btn-primary" onClick={openCreate}>+ Create Exam</button>}
      </div>

      {!canManage && (
        <div className="glass panel mb-4" style={{ borderColor: 'var(--border)' }}>
          <div className="text-muted" style={{ fontSize: 13 }}>
            {subjectlessTeacher
              ? 'You have no subjects assigned yet, so you cannot create exams. Ask the academic coordinator to assign you a subject.'
              : 'Directors and academic coordinators review exams read-only. Exams are created by the teachers who have subjects assigned to them.'}
          </div>
        </div>
      )}

      {showForm && canManage && (
        <div className="glass panel mb-4">
          <h3 className="panel-title">{editingId ? 'Edit Exam' : 'New Exam'}</h3>
          <form onSubmit={submitForm} className="form-grid">
            <div className="form-field wide">
              <label className="text-muted" style={{ fontSize: 12 }}>Title</label>
              <input required value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} />
            </div>
            <div className="form-field">
              <label className="text-muted" style={{ fontSize: 12 }}>Grade</label>
              <input type="number" required min={1} max={12} value={form.gradeLevel} onChange={e => setForm({ ...form, gradeLevel: e.target.value })} />
            </div>
            <div className="form-field">
              <label className="text-muted" style={{ fontSize: 12 }}>Duration (min)</label>
              <input type="number" required min={1} value={form.durationMinutes} onChange={e => setForm({ ...form, durationMinutes: e.target.value })} />
            </div>
            <div className="form-field">
              <label className="text-muted" style={{ fontSize: 12 }}>Subject</label>
              <select value={form.subjectId} onChange={e => setForm({ ...form, subjectId: e.target.value })}>
                <option value="">None</option>
                {subjects.map(s => <option key={s._id} value={s._id}>{s.name}</option>)}
              </select>
            </div>
            <div className="form-field">
              <label className="text-muted" style={{ fontSize: 12 }}>Max Marks</label>
              <input type="number" required min={1} value={form.maxMarks} onChange={e => setForm({ ...form, maxMarks: e.target.value })} />
            </div>
            <div className="form-field">
              <label className="text-muted" style={{ fontSize: 12 }}>Semester</label>
              <select value={form.semester} onChange={e => setForm({ ...form, semester: e.target.value })}>
                <option value="1">1</option>
                <option value="2">2</option>
              </select>
            </div>
            <div className="form-field half">
              <label className="text-muted" style={{ fontSize: 12 }}>Opens at / Closes at (optional)</label>
              <div className="flex gap-2">
                <input
                  type="datetime-local"
                  value={form.scheduledStart}
                  onChange={e => setForm({ ...form, scheduledStart: e.target.value })}
                  title="Students cannot start the exam before this time"
                />
                <input
                  type="datetime-local"
                  value={form.scheduledEnd}
                  onChange={e => setForm({ ...form, scheduledEnd: e.target.value })}
                  title="After this time no one can start the exam. Students already writing keep going until their own time is up."
                />
              </div>
            </div>
            <div className="form-field">
              <label className="text-muted" style={{ fontSize: 12 }}>
                Exam password {editingId ? '(blank keeps current)' : ''}
              </label>
              <input
                type="password"
                value={form.examPassword}
                minLength={4}
                required={!editingId}
                placeholder={editingId ? 'Leave blank to keep' : 'Tell this to the class at the exam center'}
                autoComplete="new-password"
                onChange={e => setForm({ ...form, examPassword: e.target.value })}
              />
            </div>
            <div className="form-field">
              <label className="text-muted" style={{ fontSize: 12 }}>Include in Final Mark?</label>
              <div className="choice-row">
                <label className="choice">
                  <input
                    type="radio"
                    name="includeInFinalMark"
                    checked={form.includeInFinalMark === true}
                    onChange={() => setForm({ ...form, includeInFinalMark: true })}
                  />
                  <span>Yes</span>
                </label>
                <label className="choice">
                  <input
                    type="radio"
                    name="includeInFinalMark"
                    checked={form.includeInFinalMark === false}
                    onChange={() => setForm({ ...form, includeInFinalMark: false })}
                  />
                  <span>No</span>
                </label>
              </div>
            </div>
            <div className="form-field">
              <label className="text-muted" style={{ fontSize: 12 }}>Calculator</label>
              <div className="choice-row">
                <label className="choice">
                  <input
                    type="radio"
                    name="calculatorEnabled"
                    checked={form.calculatorEnabled === false}
                    onChange={() => setForm({ ...form, calculatorEnabled: false, calculatorPassword: '' })}
                  />
                  <span>None</span>
                </label>
                <label className="choice">
                  <input
                    type="radio"
                    name="calculatorEnabled"
                    checked={form.calculatorEnabled === true}
                    onChange={() => setForm({ ...form, calculatorEnabled: true })}
                  />
                  <span>Password protected</span>
                </label>
              </div>
            </div>
            {form.calculatorEnabled && (
              <div className="form-field">
                <label className="text-muted" style={{ fontSize: 12 }}>
                  {editingId ? 'New password (blank keeps current)' : 'Calculator password'}
                </label>
                <input
                  type="password"
                  value={form.calculatorPassword}
                  minLength={4}
                  placeholder={editingId ? 'Leave blank to keep' : 'At least 4 characters'}
                  autoComplete="new-password"
                  onChange={e => setForm({ ...form, calculatorPassword: e.target.value })}
                />
              </div>
            )}
            <div className="form-actions">
              <button className="btn btn-primary" type="submit" disabled={formLoading}>{formLoading ? 'Saving...' : 'Save'}</button>
              <button className="btn btn-ghost" type="button" onClick={() => { setShowForm(false); resetForm(); }}>Cancel</button>
            </div>
          </form>
          <div className="text-muted mt-2" style={{ fontSize: 12, maxWidth: 620 }}>
            {form.includeInFinalMark
              ? 'Yes — this exam contributes to the student\'s final mark. Results are calculated automatically from the exams you flag this way, so manual entry becomes optional. Teachers can still enter or override any mark by hand at any time.'
              : 'No — this exam is informational only. Scores are recorded and shown to the student but never touch the final mark.'}
            {!form.subjectId && form.includeInFinalMark && ' A subject must be selected for the result to reach a mark.'}
            {form.calculatorEnabled && ' Calculator: students see a locked on-screen calculator and must type this exam\'s password to open it. Only you set that password — it is stored as a hash and cannot be read back, so keep a note of it to share with the class.'}
            {' Students must enter the exam password before the paper opens, so announce it at the exam center rather than in class chat.'}
          </div>
          {formError && <div className="error-text mt-2">{formError}</div>}
        </div>
      )}

      <div className="glass panel">
        {exams.length === 0 ? (
          <div className="empty">No exams yet.</div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Title</th>
                  <th>Grade</th>
                  <th>Subject</th>
                  <th>Duration</th>
                  <th>Marks</th>
                  <th>Sem</th>
                  <th>Final Mark</th>
                  <th>Calculator</th>
                  <th>Status</th>
                  <th>Results</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {exams.map(ex => {
                  const relAt = ex.resultsReleasedAt ? new Date(ex.resultsReleasedAt).getTime() : null;
                  const relStatus = relAt === null ? 'hidden'
                    : (relAt <= Date.now() ? 'released' : 'scheduled');
                  const isCreator = String(ex.createdBy) === String(session?.admin_id);
                  const canRelease = isDirector || isCreator;
                  // Editing (and opening/closing) is the creator's alone. Other
                  // teachers see a subject-assigned paper read-only.
                  const canEdit = canManage && isCreator;
                  return (
                  <tr key={ex._id}>
                    <td style={{ fontWeight: 600 }}>{ex.title}</td>
                    <td>{ex.gradeLevel}</td>
                    <td>{subjectName(ex.subjectId)}</td>
                    <td>{ex.durationMinutes}m</td>
                    <td>{ex.maxMarks}</td>
                    <td>{ex.semester}</td>
                    <td>
                      {!ex.subjectId ? (
                        <span className="text-muted" style={{ fontSize: 12 }}>No subject</span>
                      ) : ex.includeInFinalMark === false ? (
                        <span className="tag tag-gray">Informational</span>
                      ) : (
                        <span className="tag tag-green">Counts</span>
                      )}
                    </td>
                    <td>
                      {ex.calculatorEnabled
                        ? <span className="tag tag-blue" title="Students type a password to open the calculator">🔒 Password</span>
                        : <span className="text-muted" style={{ fontSize: 12 }}>None</span>}
                    </td>
                    <td>{statusBadge(ex.status, ex.scheduledStart, ex.scheduledEnd)}</td>
                    <td>
                      {relStatus === 'released' && <span className="tag tag-green">Released</span>}
                      {relStatus === 'scheduled' && <span className="tag tag-amber" title={new Date(ex.resultsReleasedAt).toLocaleString()}>Scheduled</span>}
                      {relStatus === 'hidden' && <span className="tag tag-red">Hidden</span>}
                    </td>
                    <td>
                      <RowMenu items={[
                        { label: 'Questions', to: `${base}/exam-questions/${ex._id}` },
                        { label: 'Results', to: `${base}/exam-results/${ex._id}` },
                        { label: 'Live Monitor', to: `${base}/exam-live/${ex._id}` },
                        canRelease && { divider: true },
                        canRelease && { label: 'Release results now', onClick: () => releaseNow(ex._id) },
                        canRelease && { label: 'Schedule / hide results…', onClick: () => scheduleOrHide(ex) },
                        canEdit && { divider: true },
                        canEdit && (ex.status !== 'active'
                          ? { label: ex.status === 'closed' ? 'Reopen exam' : 'Start exam', onClick: () => setExamStatus(ex._id, 'active') }
                          : { label: 'Close exam', onClick: () => setExamStatus(ex._id, 'closed') }),
                        canEdit && { divider: true },
                        canEdit && { label: 'Edit', onClick: () => openEdit(ex) },
                        canEdit && ex.scheduledStart && { label: 'Clear schedule', onClick: () => clearSchedule(ex) },
                        canEdit && { label: 'Delete', danger: true, onClick: () => deleteExam(ex._id) }
                      ]} />
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
