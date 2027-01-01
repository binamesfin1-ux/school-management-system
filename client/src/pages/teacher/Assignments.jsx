import { useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import api, { assetUrl } from '../../api';
import Icon from '../../components/Icon';
import Modal from '../../components/ui/Modal';
import RowMenu from '../../components/ui/RowMenu';
import { Spinner, ErrorState } from '../../components/ui/States';
import { formatDate, formatDateTime, initialsOf } from './teacherUtils';
import './teacher.css';

const EMPTY_FORM = {
  title: '', description: '', subjectName: '', gradeLevel: '', section: '', stream: '',
  dueDate: '', maxScore: 100
};

const TABS = [
  { key: 'all', label: 'All' },
  { key: 'published', label: 'Published' },
  { key: 'draft', label: 'Drafts' },
  { key: 'overdue', label: 'Overdue' }
];

function dueState(assignment) {
  if (!assignment.dueDate) return { key: 'none', label: 'No due date', tone: 'tag-blue' };
  const due = new Date(assignment.dueDate).getTime();
  if (Number.isNaN(due)) return { key: 'none', label: 'No due date', tone: 'tag-blue' };
  if (due < Date.now()) return { key: 'overdue', label: 'Past due', tone: 'tag-red' };
  if (due - Date.now() < 7 * 24 * 60 * 60 * 1000) return { key: 'soon', label: 'Due soon', tone: 'tag-amber' };
  return { key: 'upcoming', label: 'Upcoming', tone: 'tag-blue' };
}

function submissionScore(sub) {
  return sub.score === null || sub.score === undefined || sub.score === '' ? null : Number(sub.score);
}

export default function TeacherAssignments() {
  const { session } = useAuth();
  const [assignments, setAssignments] = useState([]);
  const [submissionMap, setSubmissionMap] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [tab, setTab] = useState('all');
  const [search, setSearch] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [file, setFile] = useState(null);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [acting, setActing] = useState('');
  const [grading, setGrading] = useState(null);
  const [scores, setScores] = useState({});
  const [feedbacks, setFeedbacks] = useState({});
  const [gradeSaving, setGradeSaving] = useState('');
  const fileRef = useRef(null);

  const load = () => {
    setLoading(true);
    setError('');
    api.get('/features/assignments/admin')
      .then(async (res) => {
        const own = (res.data.assignments || []).filter((row) => (
          String(row.assignedById || '') === String(session?.admin_id || '')
        ));
        setAssignments(own);
        const entries = await Promise.all(own.map(async (assignment) => {
          try {
            const subs = await api.get(`/features/assignments/${assignment._id}/submissions`);
            return [assignment._id, subs.data.submissions || []];
          } catch {
            return [assignment._id, []];
          }
        }));
        setSubmissionMap(Object.fromEntries(entries));
      })
      .catch((err) => setError(err.response?.data?.error || 'Failed to load assignments.'))
      .finally(() => setLoading(false));
  };

  useEffect(load, []);

  const refreshSubmissions = async (assignmentId) => {
    try {
      const res = await api.get(`/features/assignments/${assignmentId}/submissions`);
      setSubmissionMap((prev) => ({ ...prev, [assignmentId]: res.data.submissions || [] }));
    } catch {
      /* keep the last known list */
    }
  };

  const openGrading = (assignment) => {
    const subs = submissionMap[assignment._id] || [];
    const nextScores = {};
    const nextFeedback = {};
    subs.forEach((sub) => {
      nextScores[sub._id] = sub.score ?? '';
      nextFeedback[sub._id] = sub.feedback || '';
    });
    setScores(nextScores);
    setFeedbacks(nextFeedback);
    setGrading(assignment);
  };

  const create = async (status) => {
    if (!form.title.trim()) { setFormError('Give the assignment a title.'); return; }
    setSaving(true);
    setFormError('');
    try {
      const formData = new FormData();
      formData.append('title', form.title);
      formData.append('description', form.description);
      formData.append('subjectName', form.subjectName);
      formData.append('gradeLevel', form.gradeLevel ? Number(form.gradeLevel) : '');
      formData.append('section', form.section);
      formData.append('stream', form.stream);
      formData.append('dueDate', form.dueDate ? new Date(form.dueDate).toISOString() : '');
      formData.append('maxScore', form.maxScore);
      formData.append('status', status);
      if (file) formData.append('file', file);
      await api.post('/features/assignments', formData, { headers: { 'Content-Type': 'multipart/form-data' } });
      setShowForm(false);
      setForm(EMPTY_FORM);
      setFile(null);
      if (fileRef.current) fileRef.current.value = '';
      setNotice(status === 'draft' ? 'Draft saved. Students cannot see it yet.' : 'Assignment published.');
      load();
    } catch (err) {
      setFormError(err.response?.data?.error || 'Failed to create the assignment.');
    } finally {
      setSaving(false);
    }
  };

  const publish = async (assignment) => {
    setActing(assignment._id);
    try {
      await api.patch(`/features/assignments/${assignment._id}/publish`);
      setNotice('Assignment published. Students can now see it.');
      load();
    } catch (err) {
      setNotice(err.response?.data?.error || 'Failed to publish.');
    } finally {
      setActing('');
    }
  };

  const remove = async (assignment) => {
    if (!window.confirm(`Delete "${assignment.title}"? This cannot be undone.`)) return;
    setActing(assignment._id);
    try {
      await api.delete(`/features/assignments/${assignment._id}`);
      setNotice('Assignment deleted.');
      load();
    } catch (err) {
      setNotice(err.response?.data?.error || 'Failed to delete.');
    } finally {
      setActing('');
    }
  };

  const saveGrade = async (submission, silent = false) => {
    const value = scores[submission._id];
    if (value === '' || value === undefined || value === null) {
      if (!silent) setNotice('Enter a score before saving.');
      return false;
    }
    setGradeSaving(submission._id);
    if (!silent) setNotice('');
    try {
      await api.post(`/features/assignments/submissions/${submission._id}/grade`, {
        score: value,
        feedback: feedbacks[submission._id] || ''
      });
      if (!silent) {
        setNotice('Grade and feedback saved.');
        if (grading) await refreshSubmissions(grading._id);
      }
      return true;
    } catch (err) {
      setNotice(err.response?.data?.error || 'Failed to grade this submission.');
      return false;
    } finally {
      setGradeSaving('');
    }
  };

  const saveAll = async () => {
    if (!grading) return;
    const subs = submissionMap[grading._id] || [];
    let saved = 0;
    for (const sub of subs) {
      if (scores[sub._id] === '' || scores[sub._id] === undefined) continue;
      const ok = await saveGrade(sub, true);
      if (ok) saved += 1;
    }
    await refreshSubmissions(grading._id);
    setNotice(saved ? `Saved ${saved} grade${saved === 1 ? '' : 's'}.` : 'No scores to save yet.');
  };

  const stats = useMemo(() => {
    const allSubs = Object.values(submissionMap);
    const totalSubs = allSubs.reduce((sum, list) => sum + list.length, 0);
    const graded = allSubs.reduce((sum, list) => sum + list.filter((sub) => submissionScore(sub) !== null).length, 0);
    const pending = totalSubs - graded;
    const overdue = assignments.filter((assignment) => dueState(assignment).key === 'overdue').length;
    return {
      total: assignments.length,
      published: assignments.filter((assignment) => assignment.status !== 'draft').length,
      drafts: assignments.filter((assignment) => assignment.status === 'draft').length,
      overdue,
      totalSubs,
      graded,
      pending
    };
  }, [assignments, submissionMap]);

  const filtered = assignments.filter((assignment) => {
    if (tab === 'published' && assignment.status === 'draft') return false;
    if (tab === 'draft' && assignment.status !== 'draft') return false;
    if (tab === 'overdue' && dueState(assignment).key !== 'overdue') return false;
    if (search.trim()) {
      const haystack = [
        assignment.title, assignment.subjectName, assignment.section, assignment.stream,
        assignment.gradeLevel != null ? `grade ${assignment.gradeLevel}` : ''
      ].join(' ').toLowerCase();
      if (!haystack.includes(search.trim().toLowerCase())) return false;
    }
    return true;
  });

  const gradingSubs = grading ? (submissionMap[grading._id] || []) : [];

  if (loading) return <div className="page"><Spinner label="Loading your assignments…" /></div>;
  if (error) return <div className="page"><ErrorState title="Could not load assignments" message={error} onRetry={load} /></div>;

  return (
    <div className="page fade-in tw-page">
      <header className="tw-page-head">
        <div>
          <div className="tw-eyebrow">Homework & tasks</div>
          <h1 className="tw-page-title">My assignments</h1>
          <p className="tw-page-sub">Set work for your classes, track what has come in, and grade with feedback students can see.</p>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => { setShowForm(true); setFormError(''); }}>
          <Icon name="plus" size={16} /> New assignment
        </button>
      </header>

      {notice && (
        <div className={`tw-notice${/failed|could not|enter a score/i.test(notice) ? ' is-error' : ''}`} role="status">
          <Icon name={/failed|could not|enter a score/i.test(notice) ? 'alertTriangle' : 'checkCircle'} size={17} />
          {notice}
        </div>
      )}

      <div className="tw-stat-grid tw-stat-grid-compact">
        <div className="stat-card glass tw-stat" style={{ '--stat-accent': 'var(--primary)' }}>
          <span className="stat-icon"><Icon name="clipboard" size={20} /></span>
          <div className="stat-value" style={{ color: 'var(--primary)' }}>{stats.total}</div>
          <div className="stat-label">My assignments</div>
        </div>
        <div className="stat-card glass tw-stat" style={{ '--stat-accent': 'var(--accent)' }}>
          <span className="stat-icon"><Icon name="send" size={20} /></span>
          <div className="stat-value" style={{ color: 'var(--accent)' }}>{stats.published}</div>
          <div className="stat-label">Visible to students</div>
        </div>
        <div className="stat-card glass tw-stat" style={{ '--stat-accent': 'var(--amber)' }}>
          <span className="stat-icon"><Icon name="fileText" size={20} /></span>
          <div className="stat-value" style={{ color: 'var(--amber)' }}>{stats.drafts}</div>
          <div className="stat-label">Drafts</div>
        </div>
        <div className="stat-card glass tw-stat" style={{ '--stat-accent': 'var(--danger)' }}>
          <span className="stat-icon"><Icon name="clock" size={20} /></span>
          <div className="stat-value" style={{ color: 'var(--danger)' }}>{stats.overdue}</div>
          <div className="stat-label">Past due</div>
        </div>
        <div className="stat-card glass tw-stat" style={{ '--stat-accent': 'var(--secondary)' }}>
          <span className="stat-icon"><Icon name="inbox" size={20} /></span>
          <div className="stat-value" style={{ color: 'var(--secondary)' }}>{stats.totalSubs}</div>
          <div className="stat-label">Submissions</div>
        </div>
        <div className="stat-card glass tw-stat" style={{ '--stat-accent': 'var(--success)' }}>
          <span className="stat-icon"><Icon name="checkCircle" size={20} /></span>
          <div className="stat-value" style={{ color: 'var(--success)' }}>{stats.pending}</div>
          <div className="stat-label">Waiting to grade</div>
        </div>
      </div>

      <div className="tw-toolbar">
        <div className="tw-tabs" role="tablist" aria-label="Assignment status">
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
            placeholder="Search title, subject or class…"
            aria-label="Search assignments"
          />
        </div>
      </div>

      {filtered.length === 0 ? (
        <section className="tw-card glass">
          <div className="tw-empty">
            <Icon name={assignments.length ? 'search' : 'clipboard'} size={30} />
            <strong>{assignments.length ? 'No assignments match this view' : 'No assignments yet'}</strong>
            <span>{assignments.length ? 'Try another status or search term.' : 'Create your first task for a class.'}</span>
            {!assignments.length && (
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setShowForm(true)}>Create assignment</button>
            )}
          </div>
        </section>
      ) : (
        <div className="tw-assignment-grid">
          {filtered.map((assignment) => {
            const due = dueState(assignment);
            const subs = submissionMap[assignment._id] || [];
            const graded = subs.filter((sub) => submissionScore(sub) !== null).length;
            const late = subs.filter((sub) => sub.isLate).length;
            const pending = subs.length - graded;
            const progress = subs.length ? Math.round((graded / subs.length) * 100) : 0;
            return (
              <article key={assignment._id} className="tw-assignment-card">
                <div className="tw-assignment-top">
                  <span className={`tw-assignment-icon ${assignment.status === 'draft' ? 'is-draft' : ''}`}>
                    <Icon name={assignment.status === 'draft' ? 'fileText' : 'clipboard'} size={20} />
                  </span>
                  <div className="tw-assignment-title">
                    <strong>{assignment.title}</strong>
                    <span>
                      {assignment.subjectName || 'General'}
                      {assignment.gradeLevel ? ` · Grade ${assignment.gradeLevel}` : ''}
                      {assignment.section ? ` ${assignment.section}` : ''}
                      {assignment.stream ? ` · ${assignment.stream}` : ''}
                    </span>
                  </div>
                  <span className={`tag ${assignment.status === 'draft' ? 'tag-amber' : 'tag-green'}`}>
                    {assignment.status === 'draft' ? 'Draft' : 'Published'}
                  </span>
                </div>

                {assignment.description && <p className="tw-assignment-desc">{assignment.description}</p>}

                <div className="tw-assignment-meta">
                  <span className={`tag ${due.tone}`}><Icon name="calendar" size={13} /> {due.label}</span>
                  <span className="tw-muted">
                    {assignment.dueDate ? formatDateTime(assignment.dueDate) : 'No due date'} · {assignment.maxScore} pts
                  </span>
                </div>

                <div className="tw-progress">
                  <div className="tw-progress-head">
                    <span>{graded} of {subs.length} graded</span>
                    <strong>{progress}%</strong>
                  </div>
                  <div className="tw-progress-track"><span style={{ width: `${progress}%` }} /></div>
                  <div className="tw-progress-foot">
                    <span>{pending ? `${pending} waiting` : 'All graded'}</span>
                    {late > 0 && <span className="tw-late">{late} late</span>}
                  </div>
                </div>

                <div className="tw-assignment-actions">
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => openGrading(assignment)}>
                    <Icon name="edit" size={14} /> {pending ? `Grade ${pending}` : 'Open grading'}
                  </button>
                  {assignment.fileName && (
                    <a
                      className="btn btn-outline btn-sm"
                      href={assetUrl(`/api/features/assignments/${assignment._id}/attachment-staff`)}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <Icon name="file" size={14} /> Brief
                    </a>
                  )}
                  <RowMenu
                    title="Assignment actions"
                    items={[
                      assignment.status === 'draft' && {
                        label: 'Publish now',
                        onClick: () => publish(assignment),
                        disabled: acting === assignment._id
                      },
                      { label: 'Open submissions', onClick: () => openGrading(assignment) },
                      { divider: true },
                      { label: 'Delete assignment', danger: true, onClick: () => remove(assignment) }
                    ].filter(Boolean)}
                  />
                </div>
              </article>
            );
          })}
        </div>
      )}

      <Modal
        open={showForm}
        onClose={() => { setShowForm(false); setForm(EMPTY_FORM); setFile(null); setFormError(''); }}
        title="Create assignment"
        maxWidth={720}
      >
        <form className="tw-form" onSubmit={(event) => { event.preventDefault(); create('published'); }}>
          <label>
            <span>Title</span>
            <input required value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} />
          </label>
          <label>
            <span>Instructions</span>
            <textarea
              rows={4}
              value={form.description}
              onChange={(event) => setForm({ ...form, description: event.target.value })}
              placeholder="What should students do? Mention any format or length requirements."
            />
          </label>
          <div className="tw-form-row tw-form-row-3">
            <label>
              <span>Subject</span>
              <input value={form.subjectName} onChange={(event) => setForm({ ...form, subjectName: event.target.value })} placeholder="e.g. Biology" />
            </label>
            <label>
              <span>Grade</span>
              <select value={form.gradeLevel} onChange={(event) => setForm({ ...form, gradeLevel: event.target.value })}>
                <option value="">All grades</option>
                {[7, 8, 9, 10, 11, 12].map((grade) => <option key={grade} value={grade}>Grade {grade}</option>)}
              </select>
            </label>
            <label>
              <span>Max score</span>
              <input type="number" min={1} max={10000} value={form.maxScore} onChange={(event) => setForm({ ...form, maxScore: event.target.value })} />
            </label>
          </div>
          <div className="tw-form-row tw-form-row-3">
            <label>
              <span>Section (optional)</span>
              <input value={form.section} onChange={(event) => setForm({ ...form, section: event.target.value })} placeholder="A" />
            </label>
            <label>
              <span>Stream (optional)</span>
              <input value={form.stream} onChange={(event) => setForm({ ...form, stream: event.target.value })} placeholder="Natural" />
            </label>
            <label>
              <span>Due date</span>
              <input type="datetime-local" value={form.dueDate} onChange={(event) => setForm({ ...form, dueDate: event.target.value })} />
            </label>
          </div>
          <label>
            <span>Attachment (optional)</span>
            <input
              ref={fileRef}
              type="file"
              onChange={(event) => setFile(event.target.files?.[0] || null)}
            />
            {file && <small>{file.name}</small>}
          </label>
          <div className="tw-form-note">
            <Icon name="info" size={15} />
            Publishing makes the work visible immediately. Saving as a draft keeps it hidden until you publish.
          </div>
          {formError && <div className="tw-form-error">{formError}</div>}
          <div className="tw-form-actions">
            <button className="btn btn-primary" type="submit" disabled={saving}>
              {saving ? 'Saving…' : 'Publish assignment'}
            </button>
            <button className="btn btn-outline" type="button" disabled={saving} onClick={() => create('draft')}>
              Save draft
            </button>
            <button className="btn btn-ghost" type="button" onClick={() => setShowForm(false)}>Cancel</button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(grading)}
        onClose={() => setGrading(null)}
        title={grading ? `Grade: ${grading.title}` : 'Grading'}
        maxWidth={980}
      >
        {grading && (
          <div className="tw-grading">
            <div className="tw-grading-head">
              <div>
                <strong>{gradingSubs.length} submission{gradingSubs.length === 1 ? '' : 's'}</strong>
                <span className="tw-muted"> · {grading.maxScore} points · due {grading.dueDate ? formatDate(grading.dueDate) : 'without a date'}</span>
              </div>
              <button type="button" className="btn btn-primary btn-sm" onClick={saveAll} disabled={Boolean(gradeSaving)}>
                <Icon name="check" size={14} /> Save all entered
              </button>
            </div>

            {gradingSubs.length === 0 ? (
              <div className="tw-empty">
                <Icon name="inbox" size={28} />
                <strong>No submissions yet</strong>
                <span>Student work will appear here as it comes in.</span>
              </div>
            ) : (
              <div className="tw-grade-list">
                {gradingSubs.map((sub) => {
                  const stored = submissionScore(sub);
                  return (
                    <article key={sub._id} className="tw-grade-row">
                      <div className="tw-grade-top">
                        <span className="tw-avatar tw-avatar-sm">{initialsOf(sub.studentName)}</span>
                        <div className="tw-grade-who">
                          <strong>{sub.studentName || sub.studentId}</strong>
                          <span>
                            Submitted {formatDateTime(sub.submittedAt)}
                            {sub.isLate && <span className="tag tag-amber tw-inline-tag">Late</span>}
                            {stored !== null && <span className="tag tag-green tw-inline-tag">Graded</span>}
                          </span>
                        </div>
                        <div className="tw-grade-score">
                          <input
                            type="number"
                            min={0}
                            max={grading.maxScore}
                            value={scores[sub._id] ?? ''}
                            placeholder="—"
                            aria-label={`Score for ${sub.studentName || sub.studentId}`}
                            onChange={(event) => setScores({ ...scores, [sub._id]: event.target.value })}
                          />
                          <span>/ {grading.maxScore}</span>
                        </div>
                      </div>

                      {sub.content && <p className="tw-grade-answer">{sub.content}</p>}
                      <div className="tw-grade-files">
                        {sub.fileName && (
                          <a
                            href={assetUrl(`/api/features/assignments/submissions/${sub._id}/attachment-staff`)}
                            target="_blank"
                            rel="noreferrer"
                          >
                            <Icon name="file" size={14} /> {sub.fileName}
                          </a>
                        )}
                      </div>

                      <div className="tw-grade-feedback">
                        <textarea
                          rows={2}
                          value={feedbacks[sub._id] ?? ''}
                          placeholder="Feedback visible to the student"
                          aria-label={`Feedback for ${sub.studentName || sub.studentId}`}
                          onChange={(event) => setFeedbacks({ ...feedbacks, [sub._id]: event.target.value })}
                        />
                        <button
                          type="button"
                          className="btn btn-success btn-sm"
                          disabled={gradeSaving === sub._id}
                          onClick={() => saveGrade(sub)}
                        >
                          {gradeSaving === sub._id ? 'Saving…' : 'Save grade'}
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
