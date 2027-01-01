import { useState, useEffect, useCallback } from 'react';
import api from '../../api';
import RowMenu from '../../components/ui/RowMenu';
import Markdown from '../../components/studio/Markdown';
import '../pages.css';

// Browse and manage the school's reusable question pool. Teachers reach this
// from an exam's question page, where they can pull questions into the paper.
export default function QuestionBank({ subjects = [], defaultSubjectId = '', defaultGradeLevel = '', readOnly = false, onImport, selectedIds = [], onToggleSelect }) {
  const [questions, setQuestions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filters, setFilters] = useState({ subjectId: '', gradeLevel: '', search: '', used: '' });
  // 'school' = this school's own bank, 'platform' = every question any school
  // has shared (item 17).
  const [scope, setScope] = useState('school');
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({
    questionText: '', questionType: 'mcq', options: ['', '', '', ''],
    correctAnswer: '', points: 1, declaredDifficulty: 'medium', tags: ''
  });
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [msg, setMsg] = useState('');

  // Start from the exam's own subject/grade so the bank is pre-filtered to
  // something relevant instead of the teacher's whole school history.
  useEffect(() => {
    setFilters(f => ({
      ...f,
      subjectId: f.subjectId || defaultSubjectId || '',
      gradeLevel: f.gradeLevel || (defaultGradeLevel ? String(defaultGradeLevel) : '')
    }));
  }, [defaultSubjectId, defaultGradeLevel]);

  const fetchBank = useCallback(() => {
    setLoading(true);
    const params = {};
    if (scope === 'platform') params.scope = 'platform';
    if (filters.subjectId) params.subjectId = filters.subjectId;
    if (filters.gradeLevel) params.gradeLevel = filters.gradeLevel;
    if (filters.search) params.search = filters.search;
    if (filters.used) params.used = filters.used;
    api.get('/admin/question-bank', { params })
      .then(res => { setQuestions(res.data.questions || []); setError(''); })
      .catch(e => setError(e.response?.data?.error || 'Could not load the question bank.'))
      .finally(() => setLoading(false));
  }, [filters.subjectId, filters.gradeLevel, filters.search, filters.used, scope]);

  useEffect(() => { fetchBank(); }, [fetchBank]);

  const resetForm = () => {
    setForm({
      questionText: '', questionType: 'mcq', options: ['', '', '', ''],
      correctAnswer: '', points: 1, declaredDifficulty: 'medium', tags: ''
    });
    setFormError('');
  };

  const saveQuestion = async (e) => {
    e.preventDefault();
    setSaving(true);
    setFormError('');
    try {
      const payload = {
        ...form,
        points: Number(form.points),
        subjectId: filters.subjectId || null,
        gradeLevel: filters.gradeLevel ? Number(filters.gradeLevel) : null,
        tags: form.tags.split(',').map(t => t.trim()).filter(Boolean)
      };
      await api.post('/admin/question-bank', payload);
      setShowForm(false);
      resetForm();
      setMsg('Saved to the bank.');
      fetchBank();
    } catch (err) {
      setFormError(err.response?.data?.error || 'Failed to save.');
    } finally { setSaving(false); }
  };

  const removeQuestion = async (id) => {
    if (!window.confirm('Remove this question from the bank? Papers that already used it keep their copy.')) return;
    try {
      await api.delete(`/admin/question-bank/${id}`);
      fetchBank();
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to remove.');
    }
  };

  // Publish this question to the platform pool, or pull it back out. Only the
  // school that owns it can do either.
  const setShared = async (q) => {
    try {
      if (q.shared) {
        await api.delete(`/admin/question-bank/${q._id}/share`);
        setMsg('Kept private to this school.');
      } else {
        await api.post(`/admin/question-bank/${q._id}/share`);
        setMsg('Shared to the platform pool.');
      }
      fetchBank();
    } catch (err) {
      setError(err.response?.data?.error || 'Could not change sharing.');
    }
  };

  const runImport = async () => {
    if (!onImport || selectedIds.length === 0) return;
    setImporting(true);
    try {
      const res = await onImport(selectedIds);
      setMsg(`Added ${res.added} question(s) to this exam.`);
      // Clear the selection so the picked questions can be chosen again if the
      // teacher wants two of them in different papers.
      if (onToggleSelect) onToggleSelect(null);
      fetchBank();
    } catch (err) {
      setError(err.response?.data?.error || 'Could not add those questions.');
    } finally { setImporting(false); }
  };

  const toggle = (id) => {
    if (onToggleSelect) onToggleSelect(id);
  };

  return (
    <div>
      <div className="flex justify-between items-center" style={{ marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
        <h3 className="panel-title" style={{ margin: 0 }}>Question Bank</h3>
        <div className="flex gap-2" style={{ flexWrap: 'wrap' }}>
          <div className="filters" style={{ margin: 0 }}>
            <button
              className={`btn btn-sm ${scope === 'school' ? 'btn-primary' : 'btn-ghost'}`}
              onClick={() => setScope('school')}
            >
              My school
            </button>
            <button
              className={`btn btn-sm ${scope === 'platform' ? 'btn-primary' : 'btn-ghost'}`}
              onClick={() => setScope('platform')}
              title="Questions every school has shared"
            >
              Platform pool
            </button>
          </div>
          {!readOnly && scope === 'school' && (
            <button className="btn btn-sm btn-outline" onClick={() => { resetForm(); setShowForm(s => !s); }}>
              {showForm ? 'Cancel' : '+ New Question'}
            </button>
          )}
          {onImport && selectedIds.length > 0 && (
            <button className="btn btn-sm btn-primary" onClick={runImport} disabled={importing}>
              {importing ? 'Adding…' : `Add ${selectedIds.length} to this exam`}
            </button>
          )}
        </div>
      </div>

      <div className="text-muted" style={{ fontSize: 12, marginBottom: 12 }}>
        {scope === 'platform'
          ? 'Every question a school has shared with the platform. Selecting one copies it into your exam; the original stays with its owner.'
          : 'Questions saved here can be reused in any exam. Adding one copies it into the paper, so later edits here never change an exam students have already sat. Share a question to make it readable by every school.'}
      </div>

      <div className="flex gap-2" style={{ flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 12 }}>
        <div style={{ flex: 1, minWidth: 140 }}>
          <label className="text-muted" style={{ fontSize: 12 }}>Subject</label>
          <select value={filters.subjectId} onChange={e => setFilters({ ...filters, subjectId: e.target.value })}>
            <option value="">All subjects</option>
            {subjects.map(s => <option key={s._id} value={s._id}>{s.name}</option>)}
          </select>
        </div>
        <div style={{ flex: '0 0 110px' }}>
          <label className="text-muted" style={{ fontSize: 12 }}>Grade</label>
          <select value={filters.gradeLevel} onChange={e => setFilters({ ...filters, gradeLevel: e.target.value })}>
            <option value="">All</option>
            {Array.from({ length: 12 }, (_, i) => i + 1).map(g => <option key={g} value={g}>Grade {g}</option>)}
          </select>
        </div>
        <div style={{ flex: 1, minWidth: 160 }}>
          <label className="text-muted" style={{ fontSize: 12 }}>Search</label>
          <input
            value={filters.search}
            placeholder="Find in question text"
            onChange={e => setFilters({ ...filters, search: e.target.value })}
          />
        </div>
        <div style={{ flex: '0 0 150px' }}>
          <label className="text-muted" style={{ fontSize: 12 }}>Usage</label>
          <select value={filters.used} onChange={e => setFilters({ ...filters, used: e.target.value })}>
            <option value="">Any</option>
            <option value="never">Never used</option>
            <option value="used">Already used</option>
          </select>
        </div>
      </div>

      {showForm && !readOnly && scope === 'school' && (
        <div className="glass panel mb-4">
          <h4 className="panel-title">Save a reusable question</h4>
          <form onSubmit={saveQuestion} style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 720 }}>
            <div>
              <label className="text-muted" style={{ fontSize: 12 }}>Question Text</label>
              <textarea required rows={3} value={form.questionText} onChange={e => setForm({ ...form, questionText: e.target.value })} />
            </div>
            <div className="flex gap-3" style={{ flexWrap: 'wrap' }}>
              <div style={{ flex: 1, minWidth: 130 }}>
                <label className="text-muted" style={{ fontSize: 12 }}>Type</label>
                <select value={form.questionType} onChange={e => setForm({ ...form, questionType: e.target.value })}>
                  <option value="mcq">MCQ</option>
                  <option value="text">Text</option>
                </select>
              </div>
              <div style={{ flex: '0 0 110px' }}>
                <label className="text-muted" style={{ fontSize: 12 }}>Points</label>
                <input type="number" required min={1} value={form.points} onChange={e => setForm({ ...form, points: e.target.value })} />
              </div>
              <div style={{ flex: 1, minWidth: 130 }}>
                <label className="text-muted" style={{ fontSize: 12 }}>Difficulty</label>
                <select value={form.declaredDifficulty} onChange={e => setForm({ ...form, declaredDifficulty: e.target.value })}>
                  <option value="easy">Easy</option>
                  <option value="medium">Medium</option>
                  <option value="hard">Hard</option>
                </select>
              </div>
              <div style={{ flex: 1, minWidth: 140 }}>
                <label className="text-muted" style={{ fontSize: 12 }}>Tags (comma separated)</label>
                <input value={form.tags} placeholder="algebra, fractions" onChange={e => setForm({ ...form, tags: e.target.value })} />
              </div>
            </div>
            {form.questionType === 'mcq' && (
              <>
                <div>
                  <label className="text-muted" style={{ fontSize: 12 }}>Options</label>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {form.options.map((opt, i) => (
                      <input key={i} placeholder={`Option ${i + 1}`} value={opt} onChange={e => {
                        const opts = [...form.options];
                        opts[i] = e.target.value;
                        // Drop a stale correct answer that no longer exists,
                        // otherwise the server rejects an otherwise valid save.
                        const stillThere = opts.some(o => o.trim() && o.trim() === form.correctAnswer);
                        setForm({ ...form, options: opts, correctAnswer: stillThere ? form.correctAnswer : '' });
                      }} />
                    ))}
                  </div>
                </div>
                <div>
                  <label className="text-muted" style={{ fontSize: 12 }}>Correct Answer</label>
                  <select required value={form.correctAnswer} onChange={e => setForm({ ...form, correctAnswer: e.target.value })}>
                    <option value="">—</option>
                    {form.options.filter(o => o.trim()).map((opt, i) => (
                      <option key={i} value={opt}>{opt}</option>
                    ))}
                  </select>
                </div>
              </>
            )}
            {form.questionType === 'text' && (
              <div>
                <label className="text-muted" style={{ fontSize: 12 }}>Correct Answer</label>
                <input required value={form.correctAnswer} onChange={e => setForm({ ...form, correctAnswer: e.target.value })} />
              </div>
            )}
            <div className="flex gap-2">
              <button className="btn btn-primary" type="submit" disabled={saving}>{saving ? 'Saving...' : 'Save to Bank'}</button>
              <button className="btn btn-ghost" type="button" onClick={() => { setShowForm(false); resetForm(); }}>Cancel</button>
            </div>
          </form>
          {formError && <div className="error-text mt-2">{formError}</div>}
        </div>
      )}

      {msg && <div className="mb-2" style={{ color: 'var(--accent)', fontSize: 13 }}>{msg}</div>}
      {error && <div className="error-text mb-2">{error}</div>}

      {loading ? (
        <div className="spinner" />
      ) : questions.length === 0 ? (
        <div className="empty">
          {scope === 'platform'
            ? 'No shared questions for these filters yet. Schools publish questions from their own bank.'
            : 'No questions in the bank for these filters.'}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxHeight: 520, overflowY: 'auto' }}>
          {questions.map((q) => {
            const selected = selectedIds.includes(q._id);
            return (
              <div
                key={q._id}
                className="glass"
                style={{
                  padding: 12,
                  borderLeft: `3px solid ${selected ? 'var(--accent)' : 'var(--primary)'}`,
                  background: selected ? 'rgba(16,185,129,.08)' : undefined
                }}
              >
                <div className="flex justify-between items-center" style={{ marginBottom: 6, gap: 8, flexWrap: 'wrap' }}>
                  <div className="flex gap-2" style={{ flexWrap: 'wrap' }}>
                    <span className="tag tag-blue">{q.questionType === 'mcq' ? 'MCQ' : 'Text'} · {q.points}pt</span>
                    <span className="tag">{q.declaredDifficulty}</span>
                    {scope === 'platform' && q.subjectId?.name && <span className="tag tag-gray">{q.subjectId.name}</span>}
                    {q.shared && <span className="tag tag-green" title="Shared to every school">Shared</span>}
                    {q.sourceExamTitle && (
                      <span className="tag tag-blue" title="Filed automatically when this exam ended">
                        From “{q.sourceExamTitle}”
                      </span>
                    )}
                    {q.timesUsed > 0
                      ? <span className="tag tag-green" title="Times this question has been used in a paper">Used ×{q.timesUsed}</span>
                      : <span className="tag tag-amber">Never used</span>}
                    {(q.tags || []).map(t => <span key={t} className="tag tag-gray">{t}</span>)}
                  </div>
                    <div className="flex gap-2" style={{ flexWrap: 'wrap' }}>
                      {onImport && (
                        <label className="flex items-center gap-2 btn btn-sm btn-outline" style={{ cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={selected}
                            onChange={() => toggle(q._id)}
                            style={{ width: 'auto', minWidth: 0 }}
                          />
                          Select
                        </label>
                      )}
                      {!readOnly && scope === 'school' && (
                        <RowMenu items={[
                          { label: q.shared ? 'Unshare' : 'Share', onClick: () => setShared(q) },
                          { divider: true },
                          { label: 'Remove', danger: true, onClick: () => removeQuestion(q._id) }
                        ]} />
                      )}
                    </div>
                </div>
                <p style={{ fontSize: 13, margin: 0 }}><Markdown inline>{q.questionText}</Markdown></p>
                {q.questionType === 'mcq' && (q.options || []).length > 0 && (
                  <div className="text-muted" style={{ fontSize: 12, marginTop: 4 }}>
                    <Markdown inline>{q.options.map((o, i) => `${String.fromCharCode(65 + i)}) ${o}`).join('   ')}</Markdown>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}