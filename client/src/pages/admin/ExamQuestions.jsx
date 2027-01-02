import { useState, useEffect, useRef } from 'react';
import { useParams } from 'react-router-dom';
import api from '../../api';
import { useRoleFlags } from '../../utils/portal';
import RowMenu from '../../components/ui/RowMenu';
import ModelSelector from '../../components/ModelSelector';
import Markdown from '../../components/studio/Markdown';
import QuestionBank from './QuestionBank';
import '../pages.css';

export default function ExamQuestions() {
  const { examId } = useParams();
  const { canAuthorExams, higherExamCreator, userId } = useRoleFlags();
  const [exam, setExam] = useState(null);
  const [questions, setQuestions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState({ questionText: '', questionType: 'mcq', options: ['', '', '', ''], correctAnswer: '', points: 1 });
  const [formError, setFormError] = useState('');
  const [formLoading, setFormLoading] = useState(false);
  const [aiForm, setAiForm] = useState({
    subject: '', grade: '', difficulty: 'medium', count: 5,
    topics: '', focusArea: '', referenceTitle: '', passage: '', constants: ''
  });
  const [aiModel, setAiModel] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiMsg, setAiMsg] = useState('');
  const [aiGen, setAiGen] = useState(null);
  const [aiService, setAiService] = useState(null);
  const [statusReady, setStatusReady] = useState(false);
  const [stopping, setStopping] = useState(false);
  const generatingRef = useRef(false);
  const [mySubjects, setMySubjects] = useState([]);
  const [aiSubjectId, setAiSubjectId] = useState('');
  const [bankSelection, setBankSelection] = useState([]);
  const [bankMsg, setBankMsg] = useState('');
  // Tabs keep the authoring tools from pushing the actual question list off the
  // screen on a small display.
  const [tab, setTab] = useState('questions');

  // Who may author here, mirroring the server's canManageExam: the creator, a
  // flagged higher exam creator, or a teacher assigned to this exam's subject.
  // Directors, academics and teachers of other subjects read the paper only.
  const isCreator = !!exam?.createdBy && !!userId
    && String(exam.createdBy) === String(userId);
  const teachesSubject = Boolean(exam?.subjectId)
    && mySubjects.some((subject) => String(subject._id) === String(exam.subjectId));
  const canManage = canAuthorExams(mySubjects.length)
    && (isCreator || higherExamCreator || teachesSubject);

  const fetchData = () => {
    api.get(`/admin/exams/${examId}/questions`).then(res => {
      setExam(res.data.exam);
      setQuestions(res.data.questions || []);
    }).catch(() => {}).finally(() => setLoading(false));
  };

  useEffect(() => { fetchData(); }, [examId]);

  // Only the subjects assigned to this account power the bank filter and the AI
  // form's context -- the whole catalogue for the director, academics and a
  // higher exam creator.
  useEffect(() => {
    api.get('/admin/my-subjects').then(res => setMySubjects(res.data.subjects || [])).catch(() => {});
  }, []);

  // Once both the exam and the teacher's subject list are loaded, pre-select the
  // subject this exam belongs to (it is always one of the teacher's classes).
  useEffect(() => {
    if (!exam || !mySubjects.length) return;
    const match = mySubjects.find(s => String(s._id) === String(exam.subjectId));
    if (match) {
      setAiSubjectId(String(match._id));
    }
    setAiForm(f => ({
      ...f,
      ...(match ? { subject: match.name, grade: match.gradeLevel } : {}),
      // Start from the exam's own reference material when the form is still
      // blank, so the author can top it up before generating.
      referenceTitle: f.referenceTitle || exam.referenceTitle || '',
      passage: f.passage || exam.referenceContent || '',
      constants: f.constants || exam.referenceConstants || ''
    }));
  }, [exam, mySubjects]);

  const aiSubjectMap = {};
  (mySubjects || []).forEach(s => { aiSubjectMap[s._id] = s; });

  const toggleBankQuestion = (id) => {
    if (id === null) { setBankSelection([]); return; }
    setBankSelection(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };

  const importFromBank = async (ids) => {
    const res = await api.post(`/admin/exams/${examId}/questions/from-bank`, { questionIds: ids });
    fetchData();
    return res.data;
  };

  const saveToBank = async (qid) => {
    setBankMsg('');
    try {
      await api.post(`/admin/exams/${examId}/questions/${qid}/to-bank`, {
        declaredDifficulty: 'medium'
      });
      setBankMsg('Saved to the bank. It can now be reused in any exam.');
      fetchData();
    } catch (err) {
      setBankMsg(err.response?.data?.error || 'Could not save to the bank.');
    }
  };

  // Re-attach to a generation that survived a refresh/navigation, and follow it
  // until it finishes. The interval is independent of aiGen state on purpose:
  // re-running this effect on every status object scheduled a fresh immediate
  // fetch each time, which turned polling into a tight loop.
  useEffect(() => {
    let cancelled = false;
    let timer;
    const check = async () => {
      try {
        const res = await api.get(`/exams/${examId}/generation-status`, { silent: true });
        if (cancelled) return;
        const g = res.data.aiGenerating || {};
        const wasGenerating = generatingRef.current;
        generatingRef.current = !!g.generating;
        setAiGen({
          generating: !!g.generating,
          cancelled: !!g.cancelled,
          cancelRequested: !!g.cancelRequested,
          count: g.count || 0,
          error: g.error || '',
          generated: g.generated || 0,
          finishedAt: g.finishedAt || null
        });
        setStatusReady(true);
        if (g.generating) {
          setAiLoading(true);
        } else {
          setAiLoading(false);
          if (wasGenerating) {
            fetchData();
            if (g.cancelled) setAiMsg('Generation stopped. No questions were saved.');
            else if (g.error) setAiMsg(`Generation failed: ${g.error}`);
            else setAiMsg(`Generated ${g.generated || 0} question(s).`);
          } else if (g.cancelled) {
            setAiMsg('Generation stopped. No questions were saved.');
          }
        }
      } catch (e) {
        // A swallowed 404 here is what made "Generate with AI" look like it did
        // nothing at all. Say what happened and stop treating the job as live.
        if (cancelled) return;
        setStatusReady(true);
        setAiLoading(false);
        generatingRef.current = false;
        setAiGen(prev => (prev ? { ...prev, generating: false } : prev));
        setAiMsg(e.response?.data?.error
          || (e.response?.status === 404 ? 'This exam no longer exists.' : 'Could not check generation status.'));
      }
    };
    check();
    timer = setInterval(check, 1500);
    return () => { cancelled = true; clearInterval(timer); };
  }, [examId]);

  // Provider readiness, re-checked when the teacher switches model.
  useEffect(() => {
    let cancelled = false;
    const suffix = aiModel ? `?model=${encodeURIComponent(aiModel)}` : '';
    api.get(`/exams/ai-status${suffix}`)
      .then(res => { if (!cancelled) setAiService(res.data); })
      .catch(err => {
        if (cancelled) return;
        setAiService({
          online: false,
          hasModel: false,
          provider: 'ollama',
          model: '',
          message: err.response?.data?.error || 'The BnexusAI service could not be reached.'
        });
      });
    return () => { cancelled = true; };
  }, [aiModel]);

  const resetForm = () => {
    setForm({ questionText: '', questionType: 'mcq', options: ['', '', '', ''], correctAnswer: '', points: 1 });
    setFormError('');
    setEditingId(null);
  };

  const openCreate = () => { resetForm(); setShowForm(true); };

  const openEdit = (q) => {
    setForm({
      questionText: q.questionText,
      questionType: q.questionType,
      options: q.options?.length >= 4 ? [...q.options] : [...(q.options || []), '', '', '', ''].slice(0, 4),
      correctAnswer: q.correctAnswer || '',
      points: q.points || 1
    });
    setEditingId(q._id);
    setShowForm(true);
  };

  const submitQuestion = async (e) => {
    e.preventDefault();
    setFormError('');
    setFormLoading(true);
    try {
      const payload = { ...form, points: Number(form.points) };
      if (editingId) {
        await api.put(`/admin/questions/${editingId}`, payload);
      } else {
        await api.post(`/admin/exams/${examId}/questions`, payload);
      }
      setShowForm(false);
      resetForm();
      fetchData();
    } catch (err) {
      setFormError(err.response?.data?.error || 'Failed to save question.');
    } finally { setFormLoading(false); }
  };

  const deleteQuestion = async (qid) => {
    if (!window.confirm('Delete this question?')) return;
    try { await api.delete(`/admin/questions/${qid}`); fetchData(); } catch {}
  };

  const stopGeneration = async () => {
    setStopping(true);
    try {
      await api.post(`/exams/${examId}/generation-stop`);
      generatingRef.current = false;
      setAiLoading(false);
      setAiGen({ generating: false, cancelled: true });
      setAiMsg('Generation stopped. No questions were saved.');
    } catch (err) {
      setAiMsg(err.response?.data?.error || 'Could not stop generation.');
    } finally {
      setStopping(false);
    }
  };

  const submitAi = (e) => {
    e.preventDefault();
    if (aiGen && aiGen.generating) stopGeneration();
    else generateAI(e);
  };

  const generateAI = async (e) => {
    e.preventDefault();
    setAiLoading(true);
    setAiMsg('');
    setAiGen({ generating: true });
    try {
      await api.post(`/exams/${examId}/generate-questions`, {
        subject: aiForm.subject,
        grade: Number(aiForm.grade),
        difficulty: aiForm.difficulty,
        count: Number(aiForm.count),
        topics: aiForm.topics,
        focusArea: aiForm.focusArea,
        referenceTitle: aiForm.referenceTitle,
        passage: aiForm.passage,
        constants: aiForm.constants,
        model: aiModel
      });
      // Async: generation runs in the background and is polled by the status effect.
      setAiMsg('BnexusAI started generating question(s). You can leave this page — it will keep running and save automatically.');
    } catch (err) {
      setAiGen(null);
      setAiLoading(false);
      if (err.response?.status === 503) {
        setAiMsg('AI service unavailable. Please try again later.');
      } else {
        setAiMsg(err.response?.data?.error || 'Generation failed.');
      }
    }
  };

  if (loading) return <div className="spinner" />;

  return (
    <div className="page">
      <div className="page-head">
        <h1 className="page-title">{exam ? exam.title : 'Exam'} — Questions</h1>
        {canManage && (
          <div className="flex gap-2">
            <button className="btn btn-primary" onClick={openCreate}>+ Add Question</button>
          </div>
        )}
      </div>

      <div className="flex gap-2 mb-4">
        {[
          ['questions', `Questions (${questions.length})`],
          ['bank', 'Question Bank'],
          ['ai', aiGen && aiGen.generating ? 'AI Generate — working' : 'AI Generate']
        ]
          .filter(([key]) => key === 'questions' || canManage)
          .map(([key, label]) => (
          <button
            key={key}
            className={`btn btn-sm ${tab === key ? 'btn-primary' : 'btn-ghost'}`}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {!statusReady && canManage && (
        <div className="text-muted mb-4" style={{ fontSize: 13 }}>Checking generation status…</div>
      )}

      {canManage && aiMsg && (
        <div
          className="mb-4"
          style={{ color: aiMsg.includes('unavailable') || aiMsg.includes('failed') ? 'var(--danger)' : 'var(--accent)', fontSize: 14 }}
        >
          {aiMsg}
        </div>
      )}

      {canManage && aiGen && aiGen.generating && tab !== 'ai' && (
        <div className="glass panel mb-4" role="status">
          <div className="flex items-center gap-3" style={{ flexWrap: 'wrap' }}>
            <span className="spinner" style={{ width: 18, height: 18, borderWidth: 2 }} />
            <div style={{ flex: 1, minWidth: 200 }}>
              <strong>Writing {aiGen.count || 0} question{(aiGen.count || 0) === 1 ? '' : 's'} with BnexusAI</strong>
              <div className="text-muted" style={{ fontSize: 12 }}>
                {aiGen.cancelRequested
                  ? 'Stopping… the batch will not be saved.'
                  : 'This keeps running if you leave the page. Questions appear here automatically.'}
              </div>
            </div>
            <button
              className="btn btn-danger btn-sm"
              type="button"
              onClick={stopGeneration}
              disabled={stopping || aiGen.cancelRequested}
              aria-label="Stop generation"
            >
              Stop
            </button>
          </div>
        </div>
      )}

      {!canManage ? (
        <div className="glass panel mb-4" style={{ borderColor: 'var(--accent)' }}>
          <div className="text-muted" style={{ fontSize: 13 }}>
            You're viewing these questions read-only. Only the exam's creator or a teacher assigned to its subject can add, edit, or delete questions.
          </div>
        </div>
      ) : null}

      {tab === 'bank' && canManage && (
        <div className="glass panel mb-4">
          <QuestionBank
            subjects={mySubjects}
            defaultSubjectId={exam?.subjectId || ''}
            defaultGradeLevel={exam?.gradeLevel || ''}
            selectedIds={bankSelection}
            onToggleSelect={toggleBankQuestion}
            onImport={importFromBank}
          />
        </div>
      )}

      {tab === 'ai' && canManage && (
      <div className="glass panel mb-4">
        <h3 className="panel-title">AI Generate Questions</h3>
        {!aiService ? (
          <div className="text-muted mb-2" style={{ fontSize: 13 }}>Checking BnexusAI connection…</div>
        ) : aiService.online && aiService.hasModel ? (
          <div className="mb-2" style={{ fontSize: 13 }}>
            <strong style={{ color: 'var(--success)' }}>BnexusAI · Connected</strong>
            <span className="text-muted" style={{ fontSize: 12, marginLeft: 8 }}>
              {`${aiService.model} · ${aiService.provider} ready`}
            </span>
          </div>
        ) : aiService.online ? (
          <div className="mb-2" style={{ fontSize: 13 }}>
            <strong style={{ color: 'var(--amber)' }}>BnexusAI · Model unavailable</strong>
            <div className="text-muted" style={{ fontSize: 12 }}>{aiService.message}</div>
          </div>
        ) : (
          <div className="mb-2" style={{ fontSize: 13 }}>
            <strong style={{ color: 'var(--danger)' }}>BnexusAI · Temporarily unavailable</strong>
            <div className="text-muted" style={{ fontSize: 12 }}>{aiService.message}</div>
          </div>
        )}
        <form onSubmit={submitAi} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div style={{ flex: 1, minWidth: 200 }}>
              <label className="text-muted" style={{ fontSize: 12 }}>Subject (your classes)</label>
              <select
                required
                value={aiSubjectId}
                onChange={e => {
                  const s = aiSubjectMap[e.target.value];
                  setAiSubjectId(e.target.value);
                  setAiForm(f => ({ ...f, subject: s ? s.name : '', grade: s ? Number(s.gradeLevel) : '' }));
                }}
              >
                <option value="">— Choose a subject —</option>
                {mySubjects.map(s => (
                  <option key={s._id} value={s._id}>
                    {s.name} — Grade {s.gradeLevel}{s.stream ? ` (${s.stream})` : ''}
                  </option>
                ))}
              </select>
              {mySubjects.length === 0 && (
                <div className="text-muted" style={{ fontSize: 12, marginTop: 6 }}>
                  No subjects are assigned to you yet — ask the academic coordinator to assign you a class.
                </div>
              )}
            </div>
            <div style={{ flex: 0.5, minWidth: 100 }}>
              <label className="text-muted" style={{ fontSize: 12 }}>Difficulty</label>
              <select value={aiForm.difficulty} onChange={e => setAiForm({ ...aiForm, difficulty: e.target.value })}>
                <option value="easy">Easy</option>
                <option value="medium">Medium</option>
                <option value="hard">Hard</option>
              </select>
            </div>
            <div style={{ flex: 0.5, minWidth: 80 }}>
              <label className="text-muted" style={{ fontSize: 12 }}>Count</label>
              <input type="number" required min={1} max={20} value={aiForm.count} onChange={e => setAiForm({ ...aiForm, count: e.target.value })} />
            </div>
            <ModelSelector onChange={setAiModel} label="Model" />
          </div>

          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 220 }}>
              <label className="text-muted" style={{ fontSize: 12 }} htmlFor="ai-topics">Topic / focus topics</label>
              <input
                id="ai-topics"
                value={aiForm.topics}
                placeholder="e.g. photosynthesis, respiration, transpiration"
                onChange={e => setAiForm({ ...aiForm, topics: e.target.value })}
              />
            </div>
            <div style={{ flex: 1, minWidth: 220 }}>
              <label className="text-muted" style={{ fontSize: 12 }} htmlFor="ai-focus-area">Focus area / emphasis</label>
              <input
                id="ai-focus-area"
                value={aiForm.focusArea}
                placeholder="e.g. diagram interpretation and numerical problems"
                onChange={e => setAiForm({ ...aiForm, focusArea: e.target.value })}
              />
            </div>
          </div>

          <div>
            <label className="text-muted" style={{ fontSize: 12 }} htmlFor="ai-reference-title">Reference title (optional)</label>
            <input
              id="ai-reference-title"
              value={aiForm.referenceTitle}
              placeholder="e.g. Unit 3 reading passage"
              onChange={e => setAiForm({ ...aiForm, referenceTitle: e.target.value })}
            />
          </div>

          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 260 }}>
              <label className="text-muted" style={{ fontSize: 12 }} htmlFor="ai-passage">Reading passage / source text (optional)</label>
              <textarea
                id="ai-passage"
                rows={3}
                value={aiForm.passage}
                placeholder="Paste a passage the questions should be based on."
                onChange={e => setAiForm({ ...aiForm, passage: e.target.value })}
              />
            </div>
            <div style={{ flex: 1, minWidth: 260 }}>
              <label className="text-muted" style={{ fontSize: 12 }} htmlFor="ai-constants">Constants / formula sheet (optional)</label>
              <textarea
                id="ai-constants"
                rows={3}
                value={aiForm.constants}
                placeholder="e.g. g = 9.8 m/s², v = d / t"
                onChange={e => setAiForm({ ...aiForm, constants: e.target.value })}
              />
            </div>
          </div>

          <div>
            <button
              className={`btn ${aiGen && aiGen.generating ? 'btn-danger' : 'btn-amber'}`}
              type="submit"
              disabled={
                stopping
                || (!aiGen?.generating && (
                  aiLoading
                  || !statusReady
                  || mySubjects.length === 0
                  || !!(aiService && (!aiService.online || !aiService.hasModel))
                ))
              }
            >
              {aiGen && aiGen.generating
                ? (stopping || aiGen.cancelRequested ? 'Stopping…' : 'Stop generation')
                : aiService && !aiService.online
                  ? 'BnexusAI unavailable'
                  : aiService && !aiService.hasModel
                    ? 'Model unavailable'
                    : !statusReady
                      ? 'Checking generation status…'
                      : aiLoading
                        ? 'Starting…'
                        : 'AI Generate'}
            </button>
          </div>
        </form>
        {aiGen && aiGen.generating && aiGen.cancelRequested && (
          <div className="mt-2 text-muted" style={{ fontSize: 13 }}>Stopping… the batch will not be saved.</div>
        )}
      </div>
      )}

      {showForm && canManage && tab === 'questions' && (
        <div className="glass panel mb-4">
          <h3 className="panel-title">{editingId ? 'Edit Question' : 'New Question'}</h3>
          <form onSubmit={submitQuestion} style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 700 }}>
            <div>
              <label className="text-muted" style={{ fontSize: 12 }}>Question Text</label>
              <textarea required rows={3} value={form.questionText} onChange={e => setForm({ ...form, questionText: e.target.value })} />
            </div>
            <div className="flex gap-3" style={{ flexWrap: 'wrap' }}>
              <div style={{ flex: 1, minWidth: 140 }}>
                <label className="text-muted" style={{ fontSize: 12 }}>Type</label>
                <select value={form.questionType} onChange={e => setForm({ ...form, questionType: e.target.value })}>
                  <option value="mcq">MCQ</option>
                  <option value="text">Text</option>
                </select>
              </div>
              <div style={{ flex: 1, minWidth: 100 }}>
                <label className="text-muted" style={{ fontSize: 12 }}>Points</label>
                <input type="number" required min={1} value={form.points} onChange={e => setForm({ ...form, points: e.target.value })} />
              </div>
            </div>
            {form.questionType === 'mcq' && (
              <>
                <div>
                  <label className="text-muted" style={{ fontSize: 12 }}>Options</label>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {form.options.map((opt, i) => (
                      <input key={i} placeholder={`Option ${i + 1}`} value={opt} onChange={e => {
                        const opts = [...form.options]; opts[i] = e.target.value; setForm({ ...form, options: opts });
                      }} />
                    ))}
                  </div>
                </div>
                <div>
                  <label className="text-muted" style={{ fontSize: 12 }}>Correct Answer (select option)</label>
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
              <button className="btn btn-primary" type="submit" disabled={formLoading}>{formLoading ? 'Saving...' : 'Save'}</button>
              <button className="btn btn-ghost" type="button" onClick={() => { setShowForm(false); resetForm(); }}>Cancel</button>
            </div>
          </form>
          {formError && <div className="error-text mt-2">{formError}</div>}
        </div>
      )}

      {bankMsg && (
        <div className="glass panel mb-4" style={{ fontSize: 13, color: bankMsg.includes('Could not') ? 'var(--danger)' : 'var(--accent)' }}>
          {bankMsg}
        </div>
      )}

      {tab === 'questions' && (
      <div className="glass panel">
        {questions.length === 0 ? (
          <div className="empty">No questions yet.</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {questions.map((q, idx) => (
              <div key={q._id} className="glass" style={{ padding: 16, borderLeft: '3px solid var(--primary)' }}>
                <div className="flex justify-between items-center" style={{ marginBottom: 8, flexWrap: 'wrap', gap: 8 }}>
                  <div className="flex gap-2" style={{ flexWrap: 'wrap' }}>
                    <span className="tag tag-blue">{q.questionType === 'mcq' ? 'MCQ' : 'Text'} · {q.points}pt</span>
                    {q.bankQuestionId && <span className="tag tag-green" title="Copied from the question bank">From bank</span>}
                    {q.difficultyBand && <span className="tag tag-amber">Seen as {q.difficultyBand}</span>}
                  </div>
                  {canManage && (
                    <RowMenu items={[
                      !q.bankQuestionId && { label: 'Save to Bank', onClick: () => saveToBank(q._id) },
                      { label: 'Edit', onClick: () => openEdit(q) },
                      { divider: true },
                      { label: 'Delete', danger: true, onClick: () => deleteQuestion(q._id) }
                    ]} />
                  )}
                </div>
                <p style={{ fontSize: 14, marginBottom: 8 }}><strong>Q{idx + 1}.</strong> <Markdown inline>{q.questionText}</Markdown></p>
                {q.questionType === 'mcq' && q.options && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 6 }}>
                    {q.options.map((opt, oi) => (
                      <div key={oi} style={{
                        padding: '6px 12px', borderRadius: 8, fontSize: 13,
                        background: opt === q.correctAnswer ? 'rgba(16,185,129,.15)' : 'rgba(255,255,255,.05)',
                        color: opt === q.correctAnswer ? 'var(--accent)' : 'var(--text-main)',
                        border: opt === q.correctAnswer ? '1px solid rgba(16,185,129,.3)' : '1px solid transparent'
                      }}>
                        <Markdown inline>{opt}</Markdown> {opt === q.correctAnswer && <span style={{ fontSize: 11, marginLeft: 6 }}>✓ Correct</span>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
      )}
    </div>
  );
}
