import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useRoleFlags } from '../../utils/portal';
import api from '../../api';
import Icon from '../../components/Icon';
import Modal from '../../components/ui/Modal';
import RowMenu from '../../components/ui/RowMenu';
import { Spinner, ErrorState } from '../../components/ui/States';
import { formatDateTime } from './teacherUtils';
import './teacher.css';

const EMPTY_FORM = {
  title: '', gradeLevel: '', durationMinutes: '', subjectId: '', maxMarks: '', semester: '1',
  includeInFinalMark: true, calculatorEnabled: false, calculatorPassword: '', examPassword: '',
  lockdownMode: 'warn', lockdownRequireFullscreen: true,
  lockdownGraceSeconds: 30, lockdownAutoSubmitAfter: 3,
  referenceContent: '', referenceConstants: '',
  scheduledStart: '', scheduledEnd: ''
};

// Reference type follows the material: a paper can carry a passage, a constants
// sheet, or both.
function referenceTypeFor(form) {
  const hasContent = String(form.referenceContent || '').trim().length > 0;
  const hasConstants = String(form.referenceConstants || '').trim().length > 0;
  if (hasContent && hasConstants) return 'reference';
  if (hasConstants) return 'constants';
  if (hasContent) return 'passage';
  return '';
}

const TABS = [
  { key: 'all', label: 'All' },
  { key: 'live', label: 'Live' },
  { key: 'scheduled', label: 'Scheduled' },
  { key: 'draft', label: 'Draft' },
  { key: 'closed', label: 'Closed' }
];

function toLocalInput(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function examStage(exam) {
  if (exam.status === 'active') return 'live';
  if (exam.status === 'closed') return 'closed';
  if (exam.scheduledStart) return 'scheduled';
  return 'draft';
}

function stageLabel(exam) {
  if (exam.status === 'active') return 'Open now';
  if (exam.status === 'closed') return 'Closed';
  if (exam.scheduledStart) return 'Scheduled';
  return 'Draft';
}

function resultsStage(exam) {
  if (!exam.resultsReleasedAt) return { key: 'hidden', label: 'Hidden', tone: 'tag-amber' };
  const released = new Date(exam.resultsReleasedAt).getTime();
  if (Number.isNaN(released)) return { key: 'hidden', label: 'Hidden', tone: 'tag-amber' };
  if (released <= Date.now()) return { key: 'released', label: 'Released', tone: 'tag-green' };
  return { key: 'scheduled', label: 'Scheduled', tone: 'tag-blue' };
}

function ExamCard({ exam, subjects, base, canManage, canRelease, acting, onEdit, onDelete, onStatus, onRelease }) {
  const subject = subjects.find((row) => String(row._id) === String(exam.subjectId));
  const stage = examStage(exam);
  const results = resultsStage(exam);
  return (
    <article className={`tw-exam-card tw-exam-${stage}`}>
      <div className="tw-exam-top">
        <div className="tw-exam-icon"><Icon name="presentation" size={20} /></div>
        <div className="tw-exam-title">
          <strong>{exam.title}</strong>
          <span>{subject?.name || 'No subject'}{exam.gradeLevel ? ` · Grade ${exam.gradeLevel}` : ''}</span>
        </div>
        <span className={`tag ${stage === 'live' ? 'tag-green' : stage === 'closed' ? 'tag-gray' : 'tag-amber'}`}>
          {stage === 'live' && <span className="tw-live-dot" />} {stageLabel(exam)}
        </span>
      </div>

      <div className="tw-exam-timeline">
        <div>
          <span>Opens</span>
          <strong>{exam.scheduledStart ? formatDateTime(exam.scheduledStart) : 'Manual start'}</strong>
        </div>
        <div>
          <span>Closes</span>
          <strong>{exam.scheduledEnd ? formatDateTime(exam.scheduledEnd) : 'Manual close'}</strong>
        </div>
      </div>

      <div className="tw-exam-metrics">
        <div><strong>{exam.durationMinutes}m</strong><span>Duration</span></div>
        <div><strong>{exam.maxMarks}</strong><span>Max marks</span></div>
        <div><strong>S{exam.semester}</strong><span>Semester</span></div>
        <div><strong>{exam.includeInFinalMark === false ? 'Info' : 'Counts'}</strong><span>Final mark</span></div>
        <div><strong>{exam.calculatorEnabled ? 'Locked' : 'None'}</strong><span>Calculator</span></div>
      </div>

      <div className="tw-exam-footer">
        <span className={`tag ${results.tone}`}>Results: {results.label}</span>
        <div className="tw-exam-actions">
          <Link className="btn btn-outline btn-sm" to={`${base}/exam-questions/${exam._id}`}>
            <Icon name="fileText" size={14} /> Questions
          </Link>
          <Link className="btn btn-outline btn-sm" to={`${base}/exam-results/${exam._id}`}>
            <Icon name="poll" size={14} /> Results
          </Link>
          {stage === 'live' && (
            <Link className="btn btn-outline btn-sm" to={`${base}/exam-live/${exam._id}`}>
              <Icon name="monitor" size={14} /> Live
            </Link>
          )}
          <RowMenu
            title="More exam actions"
            items={[
              canManage && (exam.status !== 'active'
                ? { label: exam.status === 'closed' ? 'Reopen exam' : 'Start exam now', onClick: () => onStatus(exam, 'active'), disabled: acting === exam._id }
                : { label: 'Close exam', onClick: () => onStatus(exam, 'closed'), disabled: acting === exam._id }),
              canRelease && { label: 'Release results now', onClick: () => onRelease(exam, new Date().toISOString()) },
              canRelease && { label: 'Schedule or hide results…', onClick: () => onRelease(exam, undefined) },
              canManage && { label: 'Edit exam', onClick: () => onEdit(exam) },
              canManage && exam.scheduledStart && { label: 'Clear schedule', onClick: () => onRelease(exam, 'clear-schedule') },
              canManage && { divider: true },
              canManage && { label: 'Delete exam', danger: true, onClick: () => onDelete(exam) }
            ].filter(Boolean)}
          />
        </div>
      </div>
    </article>
  );
}

export default function TeacherExams() {
  const { session } = useAuth();
  const { base, canAuthorExams } = useRoleFlags();
  const [exams, setExams] = useState([]);
  const [subjects, setSubjects] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [tab, setTab] = useState('all');
  const [search, setSearch] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState('');
  const [formLoading, setFormLoading] = useState(false);
  const [acting, setActing] = useState('');
  const [releaseTarget, setReleaseTarget] = useState(null);
  const [releaseDate, setReleaseDate] = useState('');

  const load = () => {
    setLoading(true);
    setError('');
    Promise.all([
      api.get('/admin/exams'),
      api.get('/admin/my-subjects')
    ])
      .then(([examRes, subjectRes]) => {
        setExams(examRes.data.exams || []);
        setSubjects(subjectRes.data.subjects || []);
      })
      .catch((err) => setError(err.response?.data?.error || 'Failed to load exams.'))
      .finally(() => setLoading(false));
  };

  useEffect(load, []);

  const canManage = canAuthorExams(subjects.length);
  const subjectName = (id) => subjects.find((row) => String(row._id) === String(id))?.name || 'No subject';
  // Mirrors the server's canManageExam: the creator, a flagged higher exam
  // creator, or a teacher assigned to the exam's subject may manage the paper.
  // Directors and academics stay read-only.
  const canManageExam = (exam) => {
    if (!canManage) return false;
    if (String(exam.createdBy) === String(session?.admin_id)) return true;
    if (session?.higher_exam_creator === true) return true;
    const role = session?.role;
    if (role !== 'homeroom_teacher' && role !== 'subject_teacher') return false;
    return Boolean(exam.subjectId)
      && subjects.some((subject) => String(subject._id) === String(exam.subjectId));
  };
  // Mirrors PUT /admin/exams/:id/results-release. A shared paper created by
  // another teacher is still visible here when it belongs to this teacher's
  // assigned subject or homeroom grade, and the release actions must remain
  // available for it instead of leaving an empty actions menu.
  const canReleaseExam = (exam) => {
    if (session?.role === 'admin' || session?.role === 'director') return true;
    if (String(exam.createdBy) === String(session?.admin_id)) return true;
    if (session?.role === 'subject_teacher' && exam.subjectId) {
      return subjects.some((subject) => String(subject._id) === String(exam.subjectId));
    }
    if (session?.role === 'homeroom_teacher') {
      return Number(session?.homeroom_grade) === Number(exam.gradeLevel);
    }
    return false;
  };

  const openCreate = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setFormError('');
    setShowForm(true);
  };

  const openEdit = (exam) => {
    setEditingId(exam._id);
    setForm({
      title: exam.title || '',
      gradeLevel: exam.gradeLevel ?? '',
      durationMinutes: exam.durationMinutes ?? '',
      subjectId: exam.subjectId || '',
      maxMarks: exam.maxMarks ?? '',
      semester: String(exam.semester || 1),
      includeInFinalMark: exam.includeInFinalMark !== false,
      calculatorEnabled: !!exam.calculatorEnabled,
      calculatorPassword: '',
      examPassword: '',
      lockdownMode: exam.lockdownMode || 'warn',
      lockdownRequireFullscreen: exam.lockdownRequireFullscreen !== false,
      lockdownGraceSeconds: exam.lockdownGraceSeconds || 30,
      lockdownAutoSubmitAfter: exam.lockdownAutoSubmitAfter || 3,
      referenceContent: exam.referenceContent || '',
      referenceConstants: exam.referenceConstants || '',
      scheduledStart: toLocalInput(exam.scheduledStart),
      scheduledEnd: toLocalInput(exam.scheduledEnd)
    });
    setFormError('');
    setShowForm(true);
  };

  const submitForm = async (event) => {
    event.preventDefault();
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
        lockdownMode: form.lockdownMode,
        lockdownRequireFullscreen: !!form.lockdownRequireFullscreen,
        lockdownGraceSeconds: Number(form.lockdownGraceSeconds) || 30,
        lockdownAutoSubmitAfter: Number(form.lockdownAutoSubmitAfter) || 3,
        referenceType: referenceTypeFor(form),
        referenceContent: form.referenceContent,
        referenceConstants: form.referenceConstants,
        scheduledStart: form.scheduledStart || null,
        scheduledEnd: form.scheduledEnd || null
      };
      if (form.calculatorPassword) payload.calculatorPassword = form.calculatorPassword;
      if (form.examPassword) payload.examPassword = form.examPassword;
      if (editingId) await api.put(`/admin/exams/${editingId}`, payload);
      else await api.post('/admin/exams', payload);
      setShowForm(false);
      setForm(EMPTY_FORM);
      setEditingId(null);
      setNotice(editingId ? 'Exam updated.' : 'Exam created.');
      load();
    } catch (err) {
      setFormError(err.response?.data?.error || 'Failed to save the exam.');
    } finally {
      setFormLoading(false);
    }
  };

  const setStatus = async (exam, status) => {
    setActing(exam._id);
    setNotice('');
    try {
      await api.put(`/admin/exams/${exam._id}`, { status });
      setNotice(status === 'active' ? 'Exam is now open.' : 'Exam closed.');
      load();
    } catch (err) {
      setNotice(err.response?.data?.error || 'Failed to update the exam.');
    } finally {
      setActing('');
    }
  };

  const removeExam = async (exam) => {
    if (!window.confirm(`Delete "${exam.title}"? This cannot be undone.`)) return;
    setActing(exam._id);
    try {
      await api.delete(`/admin/exams/${exam._id}`);
      setNotice('Exam deleted.');
      load();
    } catch (err) {
      setNotice(err.response?.data?.error || 'Failed to delete the exam.');
    } finally {
      setActing('');
    }
  };

  const openRelease = (exam, value) => {
    if (value === 'clear-schedule') {
      api.put(`/admin/exams/${exam._id}`, { scheduledStart: null, scheduledEnd: null })
        .then(() => { setNotice('Schedule cleared.'); load(); })
        .catch((err) => setNotice(err.response?.data?.error || 'Failed to clear the schedule.'));
      return;
    }
    if (value !== undefined) {
      api.put(`/admin/exams/${exam._id}/results-release`, { releaseDate: value })
        .then(() => { setNotice('Results released.'); load(); })
        .catch((err) => setNotice(err.response?.data?.error || 'Failed to update results.'));
      return;
    }
    setReleaseTarget(exam);
    setReleaseDate(toLocalInput(exam.resultsReleasedAt));
  };

  const saveRelease = async (event) => {
    event.preventDefault();
    if (!releaseTarget) return;
    try {
      await api.put(`/admin/exams/${releaseTarget._id}/results-release`, {
        releaseDate: releaseDate || null
      });
      setNotice(releaseDate ? 'Results release scheduled.' : 'Results hidden.');
      setReleaseTarget(null);
      load();
    } catch (err) {
      setNotice(err.response?.data?.error || 'Failed to update results.');
    }
  };

  const stats = useMemo(() => {
    const live = exams.filter((exam) => exam.status === 'active').length;
    const closed = exams.filter((exam) => exam.status === 'closed').length;
    const scheduled = exams.filter((exam) => exam.status !== 'active' && exam.status !== 'closed' && exam.scheduledStart).length;
    const drafts = exams.filter((exam) => exam.status === 'pending' && !exam.scheduledStart).length;
    const released = exams.filter((exam) => resultsStage(exam).key === 'released').length;
    return { total: exams.length, live, closed, scheduled, drafts, released };
  }, [exams]);

  const filtered = exams.filter((exam) => {
    if (tab !== 'all' && examStage(exam) !== tab) return false;
    if (search.trim()) {
      const haystack = [exam.title, subjectName(exam.subjectId), `grade ${exam.gradeLevel}`]
        .join(' ').toLowerCase();
      if (!haystack.includes(search.trim().toLowerCase())) return false;
    }
    return true;
  });

  if (loading) return <div className="page"><Spinner label="Loading your exams…" /></div>;
  if (error) return <div className="page"><ErrorState title="Could not load exams" message={error} onRetry={load} /></div>;

  return (
    <div className="page fade-in tw-page">
      <header className="tw-page-head">
        <div>
          <div className="tw-eyebrow">Assessment centre</div>
          <h1 className="tw-page-title">My exams</h1>
          <p className="tw-page-sub">Create papers for your subjects, open the exam room, and release results when ready.</p>
        </div>
        {canManage && (
          <button type="button" className="btn btn-primary" onClick={openCreate}>
            <Icon name="plus" size={16} /> New exam
          </button>
        )}
      </header>

      {notice && (
        <div className={`tw-notice${/failed|could not/i.test(notice) ? ' is-error' : ''}`} role="status">
          <Icon name={/failed|could not/i.test(notice) ? 'alertTriangle' : 'checkCircle'} size={17} />
          {notice}
        </div>
      )}

      {!canManage && (
        <div className="tw-notice">
          <Icon name="info" size={17} />
          {subjects.length === 0
            ? 'No subjects are assigned to you yet, so you cannot author exams. Ask the academic coordinator to assign your subjects.'
            : 'Your account can read exams but not author new ones.'}
        </div>
      )}

      <div className="tw-stat-grid tw-stat-grid-compact">
        <div className="stat-card glass tw-stat" style={{ '--stat-accent': 'var(--primary)' }}>
          <span className="stat-icon"><Icon name="presentation" size={20} /></span>
          <div className="stat-value" style={{ color: 'var(--primary)' }}>{stats.total}</div>
          <div className="stat-label">My exams</div>
        </div>
        <div className="stat-card glass tw-stat" style={{ '--stat-accent': 'var(--accent)' }}>
          <span className="stat-icon"><Icon name="zap" size={20} /></span>
          <div className="stat-value" style={{ color: 'var(--accent)' }}>{stats.live}</div>
          <div className="stat-label">Open now</div>
        </div>
        <div className="stat-card glass tw-stat" style={{ '--stat-accent': 'var(--amber)' }}>
          <span className="stat-icon"><Icon name="calendar" size={20} /></span>
          <div className="stat-value" style={{ color: 'var(--amber)' }}>{stats.scheduled}</div>
          <div className="stat-label">Scheduled</div>
        </div>
        <div className="stat-card glass tw-stat" style={{ '--stat-accent': 'var(--secondary)' }}>
          <span className="stat-icon"><Icon name="fileText" size={20} /></span>
          <div className="stat-value" style={{ color: 'var(--secondary)' }}>{stats.drafts}</div>
          <div className="stat-label">Drafts</div>
        </div>
        <div className="stat-card glass tw-stat" style={{ '--stat-accent': 'var(--success)' }}>
          <span className="stat-icon"><Icon name="checkCircle" size={20} /></span>
          <div className="stat-value" style={{ color: 'var(--success)' }}>{stats.released}</div>
          <div className="stat-label">Results released</div>
        </div>
      </div>

      <div className="tw-toolbar">
        <div className="tw-tabs" role="tablist" aria-label="Exam status">
          {TABS.map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={tab === item.key}
              className={tab === item.key ? 'is-active' : ''}
              onClick={() => setTab(item.key)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="tw-toolbar-right">
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search exam, subject or grade…"
            aria-label="Search exams"
          />
        </div>
      </div>

      {filtered.length === 0 ? (
        <section className="tw-card glass">
          <div className="tw-empty">
            <Icon name={exams.length ? 'search' : 'presentation'} size={30} />
            <strong>{exams.length ? 'No exams match this view' : 'No exams yet'}</strong>
            <span>{exams.length ? 'Try another status or search term.' : 'Create your first paper for a subject assigned to you.'}</span>
            {!exams.length && canManage && (
              <button type="button" className="btn btn-primary btn-sm" onClick={openCreate}>Create exam</button>
            )}
          </div>
        </section>
      ) : (
        <div className="tw-exam-grid">
          {filtered.map((exam) => (
            <ExamCard
              key={exam._id}
              exam={exam}
              subjects={subjects}
              base={base}
              canManage={canManageExam(exam)}
              canRelease={canReleaseExam(exam)}
              acting={acting}
              onEdit={openEdit}
              onDelete={removeExam}
              onStatus={setStatus}
              onRelease={openRelease}
            />
          ))}
        </div>
      )}

      <Modal
        open={showForm}
        onClose={() => { setShowForm(false); setForm(EMPTY_FORM); setEditingId(null); }}
        title={editingId ? 'Edit exam' : 'Create exam'}
        maxWidth={760}
      >
        <form className="tw-form" onSubmit={submitForm}>
          <div className="tw-form-row">
            <label className="tw-span-2">
              <span>Title</span>
              <input required value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} />
            </label>
          </div>
          <div className="tw-form-row tw-form-row-3">
            <label>
              <span>Grade</span>
              <input type="number" required min={1} max={12} value={form.gradeLevel} onChange={(event) => setForm({ ...form, gradeLevel: event.target.value })} />
            </label>
            <label>
              <span>Duration (min)</span>
              <input type="number" required min={1} value={form.durationMinutes} onChange={(event) => setForm({ ...form, durationMinutes: event.target.value })} />
            </label>
            <label>
              <span>Max marks</span>
              <input type="number" required min={1} value={form.maxMarks} onChange={(event) => setForm({ ...form, maxMarks: event.target.value })} />
            </label>
          </div>
          <div className="tw-form-row tw-form-row-3">
            <label>
              <span>Subject</span>
              <select value={form.subjectId} onChange={(event) => setForm({ ...form, subjectId: event.target.value })}>
                <option value="">None</option>
                {subjects.map((subject) => (
                  <option key={subject._id} value={subject._id}>
                    {subject.name}{subject.gradeLevel ? ` — Grade ${subject.gradeLevel}` : ''}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Semester</span>
              <select value={form.semester} onChange={(event) => setForm({ ...form, semester: event.target.value })}>
                <option value="1">Semester 1</option>
                <option value="2">Semester 2</option>
              </select>
            </label>
            <label>
              <span>Final mark</span>
              <select
                value={form.includeInFinalMark ? 'yes' : 'no'}
                onChange={(event) => setForm({ ...form, includeInFinalMark: event.target.value === 'yes' })}
              >
                <option value="yes">Counts toward final mark</option>
                <option value="no">Informational only</option>
              </select>
            </label>
          </div>
          <div className="tw-form-row">
            <label>
              <span>Opens at</span>
              <input type="datetime-local" value={form.scheduledStart} onChange={(event) => setForm({ ...form, scheduledStart: event.target.value })} />
            </label>
            <label>
              <span>Closes at</span>
              <input type="datetime-local" value={form.scheduledEnd} onChange={(event) => setForm({ ...form, scheduledEnd: event.target.value })} />
            </label>
          </div>
          <div className="tw-form-row">
            <label>
              <span>Exam password {editingId ? '(blank keeps current)' : ''}</span>
              <input
                type="password"
                minLength={4}
                required={!editingId}
                autoComplete="new-password"
                value={form.examPassword}
                placeholder={editingId ? 'Leave blank to keep' : 'Announce this at the exam centre'}
                onChange={(event) => setForm({ ...form, examPassword: event.target.value })}
              />
            </label>
            <label>
              <span>Calculator</span>
              <select
                value={form.calculatorEnabled ? 'locked' : 'none'}
                onChange={(event) => setForm({ ...form, calculatorEnabled: event.target.value === 'locked', calculatorPassword: '' })}
              >
                <option value="none">No calculator</option>
                <option value="locked">Password-protected calculator</option>
              </select>
            </label>
          </div>
          {form.calculatorEnabled && (
            <label>
              <span>{editingId ? 'New calculator password (blank keeps current)' : 'Calculator password'}</span>
              <input
                type="password"
                minLength={4}
                autoComplete="new-password"
                value={form.calculatorPassword}
                placeholder={editingId ? 'Leave blank to keep' : 'At least 4 characters'}
                onChange={(event) => setForm({ ...form, calculatorPassword: event.target.value })}
              />
            </label>
          )}
          <div className="tw-form-row tw-form-row-3">
            <label>
              <span>Exam security</span>
              <select
                value={form.lockdownMode}
                onChange={(event) => setForm({ ...form, lockdownMode: event.target.value })}
              >
                <option value="off">Off — record only</option>
                <option value="warn">Secure mode — warn and record</option>
                <option value="strict">Strict — auto-submit</option>
              </select>
            </label>
            <label>
              <span>Grace period (seconds)</span>
              <input
                type="number"
                min={5}
                max={300}
                value={form.lockdownGraceSeconds}
                disabled={form.lockdownMode === 'off'}
                onChange={(event) => setForm({ ...form, lockdownGraceSeconds: event.target.value })}
              />
            </label>
            <label>
              <span>Auto-submit after N focus losses</span>
              <input
                type="number"
                min={1}
                max={20}
                value={form.lockdownAutoSubmitAfter}
                disabled={form.lockdownMode !== 'strict'}
                onChange={(event) => setForm({ ...form, lockdownAutoSubmitAfter: event.target.value })}
              />
            </label>
          </div>
          <div className="tw-form-row">
            <label>
              <span>Require fullscreen</span>
              <select
                value={form.lockdownRequireFullscreen ? 'yes' : 'no'}
                disabled={form.lockdownMode === 'off'}
                onChange={(event) => setForm({ ...form, lockdownRequireFullscreen: event.target.value === 'yes' })}
              >
                <option value="yes">Yes — paper opens in fullscreen</option>
                <option value="no">No — warn without requiring fullscreen</option>
              </select>
            </label>
          </div>
          <p className="tw-muted" style={{ margin: 0, fontSize: 12 }}>
            Secure mode asks students to enter fullscreen and records every focus loss. Strict mode lets the
            server submit the paper after sustained absence or repeated focus loss. Off keeps proctoring
            report-only.
          </p>
          <details style={{ marginTop: 4 }}>
            <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: 13 }}>
              Reference material — reading passage / constants (optional)
            </summary>
            <div style={{ display: 'grid', gap: 10, marginTop: 10 }}>
              <label>
                <span>Reading passage</span>
                <textarea
                  rows={4}
                  maxLength={20000}
                  value={form.referenceContent}
                  placeholder="Paste the passage students should read. Comprehension questions can be generated from it."
                  onChange={(event) => setForm({ ...form, referenceContent: event.target.value })}
                />
              </label>
              <label>
                <span>Constants / formula sheet</span>
                <textarea
                  rows={3}
                  maxLength={20000}
                  value={form.referenceConstants}
                  placeholder="e.g. g = 9.8 m/s², c = 3.0 × 10⁸ m/s"
                  style={{ fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace' }}
                  onChange={(event) => setForm({ ...form, referenceConstants: event.target.value })}
                />
              </label>
              <p className="tw-muted" style={{ margin: 0, fontSize: 12 }}>
                Shown in a fixed panel beside the question for the whole paper. Leave blank for a normal exam.
              </p>
            </div>
          </details>
          <div className="tw-form-note">
            <Icon name="info" size={15} />
            {form.includeInFinalMark
              ? 'This paper contributes to the final mark. Results are calculated from exams flagged this way; manual marks can still override them.'
              : 'This paper is informational only. Its score is recorded and shown, but never touches the final mark.'}
            {!form.subjectId && form.includeInFinalMark ? ' Choose a subject for the result to reach a mark.' : ''}
          </div>
          {formError && <div className="tw-form-error">{formError}</div>}
          <div className="tw-form-actions">
            <button className="btn btn-primary" type="submit" disabled={formLoading}>
              {formLoading ? 'Saving…' : editingId ? 'Save changes' : 'Create exam'}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => { setShowForm(false); setForm(EMPTY_FORM); setEditingId(null); }}>
              Cancel
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(releaseTarget)}
        onClose={() => { setReleaseTarget(null); setReleaseDate(''); }}
        title={releaseTarget ? `Results for ${releaseTarget.title}` : 'Results release'}
        maxWidth={460}
      >
        <form className="tw-form" onSubmit={saveRelease}>
          <p className="tw-muted">Leave the date empty to hide results again. The release happens automatically at the chosen time.</p>
          <label>
            <span>Release date and time</span>
            <input type="datetime-local" value={releaseDate} onChange={(event) => setReleaseDate(event.target.value)} />
          </label>
          <div className="tw-form-actions">
            <button className="btn btn-primary" type="submit">{releaseDate ? 'Schedule release' : 'Hide results'}</button>
            <button type="button" className="btn btn-ghost" onClick={() => setReleaseTarget(null)}>Cancel</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
