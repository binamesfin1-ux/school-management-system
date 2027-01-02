import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../../api';
import Icon from '../../components/Icon';
import ModelSelector from '../../components/ModelSelector';
import { displayModelName } from '../../modelNames';
import AssignedQuizzes from '../../components/student/AssignedQuizzes';
import QuizPlayer from '../../components/practice/QuizPlayer';
import QuizReview from '../../components/practice/QuizReview';
import '../pages.css';
import './practiceQuiz.css';

const DIFFICULTIES = [
  { value: 'easy', label: 'Easy', hint: 'Build the fundamentals', detail: 'Recall and recognition — every answer is stated directly.' },
  { value: 'medium', label: 'Standard', hint: 'Strengthen understanding', detail: 'Exam-style questions that apply ideas in two steps.' },
  { value: 'hard', label: 'Hard', hint: 'Challenge yourself', detail: 'Multi-step reasoning and analysis for deeper mastery.' }
];

const COUNTS = [5, 10, 15, 20];
const QUESTION_STYLES = [
  { value: 'mcq', label: 'Multiple choice', hint: 'Four options per question' },
  { value: 'true_false', label: 'True / False', hint: 'Quick factual checks' },
  { value: 'mixed', label: 'Mixed', hint: 'Both formats together' }
];
const TIME_LIMITS = [
  { value: 0, label: 'No time limit' },
  { value: 600, label: '10 minutes' },
  { value: 1200, label: '20 minutes' },
  { value: 1800, label: '30 minutes' },
  { value: 2700, label: '45 minutes' }
];
const OTHER_SUBJECT = '__other__';

function scoreColour(pct) {
  if (pct >= 80) return 'var(--success)';
  if (pct >= 50) return 'var(--amber)';
  return 'var(--danger)';
}

function toAnswerMap(rows) {
  const map = {};
  for (const row of rows || []) {
    if (Number.isInteger(row?.selectedIndex)) map[String(row.questionId)] = row.selectedIndex;
  }
  return map;
}

function toAnswerRows(picks) {
  return Object.entries(picks || {})
    .filter(([, selectedIndex]) => Number.isInteger(selectedIndex))
    .map(([questionId, selectedIndex]) => ({ questionId, selectedIndex }));
}

function formatDate(value) {
  if (!value) return '';
  return new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function scrollToElement(el) {
  if (!el) return;
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
}

function aiMeta(status, checking, failed) {
  if (checking) {
    return { tone: 'info', label: 'Connecting…', detail: 'Checking the BnexusAI service.' };
  }
  if (failed) {
    return { tone: 'danger', label: 'Request failed', detail: 'The status check could not be completed. Retry before generating.' };
  }
  if (!status) {
    return { tone: 'info', label: 'Connecting…', detail: 'Checking the BnexusAI service.' };
  }
  if (status.online && status.hasModel) {
    return {
      tone: 'success',
      label: 'Connected',
      detail: `${displayModelName(status.model) || 'BnexusAI'} · ${status.provider || 'AI'} ready`
    };
  }
  if (status.online && !status.hasModel) {
    return {
      tone: 'warning',
      label: 'Model unavailable',
      detail: status.message || 'BnexusAI is reachable, but the selected model is not available. Try another model.'
    };
  }
  return {
    tone: 'warning',
    label: 'Temporarily unavailable',
    detail: status.message || 'The BnexusAI service could not be reached. Saved quizzes are still available.'
  };
}

export default function PracticeQuiz() {
  const navigate = useNavigate();

  const [subjects, setSubjects] = useState([]);
  const [subject, setSubject] = useState('');
  const [customSubject, setCustomSubject] = useState('');
  const [topic, setTopic] = useState('');
  const [instructions, setInstructions] = useState('');
  const [difficulty, setDifficulty] = useState('medium');
  const [count, setCount] = useState(5);
  const [questionStyle, setQuestionStyle] = useState('mcq');
  const [timeLimit, setTimeLimit] = useState(0);
  const [randomizeQuestions, setRandomizeQuestions] = useState(false);
  const [randomizeOptions, setRandomizeOptions] = useState(false);
  const [model, setModel] = useState('');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [attempted, setAttempted] = useState(false);

  const [aiStatus, setAiStatus] = useState(null);
  const [statusChecking, setStatusChecking] = useState(true);
  const [statusFailed, setStatusFailed] = useState(false);

  const [quizzes, setQuizzes] = useState([]);
  const [active, setActive] = useState(null);
  const [picks, setPicks] = useState({});
  const [marked, setMarked] = useState([]);
  const [busy, setBusy] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const [showBuilder, setShowBuilder] = useState(true);
  const [tab, setTab] = useState('self');

  const [historyQuery, setHistoryQuery] = useState('');
  const [historySubject, setHistorySubject] = useState('all');
  const [historyStatus, setHistoryStatus] = useState('all');
  const [historySort, setHistorySort] = useState('newest');

  const builderRef = useRef(null);
  const historyRef = useRef(null);
  const pollRef = useRef(null);

  const effectiveSubject = subject === OTHER_SUBJECT ? customSubject.trim() : subject;
  const activeId = active?._id;

  const loadQuizzes = useCallback(async () => {
    try {
      const res = await api.get('/quiz');
      setQuizzes(res.data.quizzes || []);
    } catch { /* history is not critical; generation still works */ }
  }, []);

  const loadSubjects = useCallback(async () => {
    try {
      const res = await api.get('/quiz/subjects');
      const list = res.data.subjects || [];
      setSubjects(list);
      setSubject((prev) => prev || list[0]?.name || '');
    } catch { /* free text still works */ }
  }, []);

  const refreshStatus = useCallback(async () => {
    setStatusChecking(true);
    setStatusFailed(false);
    try {
      const res = await api.get('/quiz/status');
      setAiStatus(res.data);
    } catch {
      setAiStatus(null);
      setStatusFailed(true);
    } finally {
      setStatusChecking(false);
    }
  }, []);

  useEffect(() => {
    loadSubjects();
    loadQuizzes();
    refreshStatus();
  }, [loadSubjects, loadQuizzes, refreshStatus]);

  // Reattach to a quiz that is still generating, even after a refresh. The
  // server owns the job, so leaving the page never cancels it.
  useEffect(() => {
    const generating = quizzes.find((q) => q.status === 'generating');
    if (!generating) {
      if (pollRef.current) clearInterval(pollRef.current);
      pollRef.current = null;
      return undefined;
    }
    let cancelled = false;
    if (pollRef.current) clearInterval(pollRef.current);
    pollRef.current = setInterval(async () => {
      try {
        const res = await api.get(`/quiz/${generating._id}`, { silent: true });
        if (cancelled) return;
        let quiz = res.data.quiz;
        if (quiz.status === 'generating') return;
        if (quiz.status === 'ready' && quiz.timeLimitSeconds && !quiz.startedAt) {
          try {
            const started = await api.patch(`/quiz/${quiz._id}/draft`, { answers: [], markedQuestionIds: [] });
            quiz = { ...quiz, startedAt: started.data.startedAt };
          } catch { /* the first real autosave also starts the clock */ }
        }
        if (pollRef.current) clearInterval(pollRef.current);
        pollRef.current = null;
        setActive((prev) => (prev && prev._id === quiz._id ? quiz : prev));
        loadQuizzes();
      } catch { /* a transient blip should not cancel polling */ }
    }, 2000);
    return () => {
      cancelled = true;
      if (pollRef.current) clearInterval(pollRef.current);
      pollRef.current = null;
    };
  }, [quizzes, loadQuizzes]);

  const aiBlocked = statusChecking || statusFailed || !aiStatus || !aiStatus.online || !aiStatus.hasModel;
  const meta = aiMeta(aiStatus, statusChecking, statusFailed);

  const buildConfig = () => ({
    subject: effectiveSubject,
    topic: topic.trim(),
    difficulty,
    count: Number(count),
    model,
    instructions: instructions.trim(),
    questionTypes: [questionStyle],
    timeLimitSeconds: Number(timeLimit),
    randomizeQuestions,
    randomizeOptions
  });

  const applyConfig = (cfg) => {
    const known = subjects.some((s) => s.name === cfg.subject);
    setSubject(known ? cfg.subject : OTHER_SUBJECT);
    setCustomSubject(known ? '' : cfg.subject || '');
    setTopic(cfg.topic || '');
    setInstructions(cfg.instructions || '');
    setDifficulty(cfg.difficulty || 'medium');
    setCount(Number(cfg.count || cfg.requestedCount || cfg.questionCount || 5));
    const style = Array.isArray(cfg.questionTypes) ? cfg.questionTypes[0] : cfg.questionTypes;
    setQuestionStyle(['mcq', 'true_false', 'mixed'].includes(style) ? style : 'mcq');
    setTimeLimit(Number(cfg.timeLimitSeconds) || 0);
    setRandomizeQuestions(cfg.randomizeQuestions === true);
    setRandomizeOptions(cfg.randomizeOptions === true);
  };

  const generateFrom = async (cfg) => {
    setError('');
    setAttempted(true);
    if (!cfg.subject) { setError('Choose or type a subject before generating.'); return; }
    if (!cfg.topic) { setError('Enter the topic you want to practise.'); return; }
    if (aiBlocked) { setError(meta.detail); return; }
    setStarting(true);
    try {
      const res = await api.post('/quiz/generate', cfg);
      const placeholder = {
        _id: res.data.quizId,
        status: 'generating',
        subject: cfg.subject,
        topic: cfg.topic,
        difficulty: cfg.difficulty,
        questionCount: cfg.count,
        requestedCount: cfg.count,
        instructions: cfg.instructions,
        questionTypes: cfg.questionTypes,
        timeLimitSeconds: cfg.timeLimitSeconds,
        randomizeQuestions: cfg.randomizeQuestions,
        randomizeOptions: cfg.randomizeOptions,
        model: cfg.model,
        questions: []
      };
      setActive(placeholder);
      setPicks({});
      setMarked([]);
      setShowBuilder(false);
      setTab('self');
      await loadQuizzes();
      window.setTimeout(() => scrollToElement(builderRef.current), 50);
    } catch (err) {
      setError(err.response?.data?.error || 'Could not start the quiz. Please try again.');
      if (err.response?.data?.aiOffline) refreshStatus();
    } finally {
      setStarting(false);
    }
  };

  const generate = () => generateFrom(buildConfig());

  const openQuiz = async (id) => {
    setError('');
    try {
      const res = await api.get(`/quiz/${id}`);
      let quiz = res.data.quiz;
      // A timed quiz starts its clock when the student opens it, not when the
      // model finishes writing it. The empty draft is also the resume anchor.
      if (quiz.status === 'ready' && quiz.timeLimitSeconds && !quiz.startedAt) {
        try {
          const started = await api.patch(`/quiz/${quiz._id}/draft`, { answers: [], markedQuestionIds: [] });
          quiz = { ...quiz, startedAt: started.data.startedAt };
        } catch { /* the first real autosave also starts the clock */ }
      }
      setActive(quiz);
      setPicks(toAnswerMap(quiz.draftAnswers));
      setMarked(quiz.markedQuestionIds || []);
      setShowBuilder(false);
    } catch (err) {
      setError(err.response?.data?.error || 'Could not open that quiz.');
    }
  };

  const saveDraft = useCallback(async (nextPicks, nextMarked) => {
    if (!activeId) return null;
    const rows = toAnswerRows(nextPicks);
    const res = await api.patch(`/quiz/${activeId}/draft`, {
      answers: rows,
      markedQuestionIds: nextMarked
    });
    if (res.data.completed && res.data.quiz) {
      setActive(res.data.quiz);
      setPicks({});
      setMarked([]);
      loadQuizzes();
      return res.data;
    }
    return res.data;
  }, [activeId, loadQuizzes]);

  const submit = async (nextPicks) => {
    if (!activeId) return;
    setBusy(true);
    setError('');
    try {
      const res = await api.post(`/quiz/${activeId}/submit`, { answers: toAnswerRows(nextPicks) });
      setActive(res.data.quiz);
      setPicks({});
      setMarked([]);
      loadQuizzes();
    } catch (err) {
      setError(err.response?.data?.error || 'Could not submit your answers. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const removeQuiz = async (id) => {
    if (!window.confirm('Delete this practice quiz and its result? This cannot be undone.')) return;
    try {
      await api.delete(`/quiz/${id}`);
      setQuizzes((prev) => prev.filter((q) => q._id !== id));
      if (active?._id === id) setActive(null);
    } catch { /* leave the row; the next refresh reconciles */ }
  };

  const newPractice = () => {
    setActive(null);
    setPicks({});
    setMarked([]);
    setError('');
    setShowBuilder(true);
    setTab('self');
    window.setTimeout(() => scrollToElement(builderRef.current), 40);
  };

  const retryActive = () => {
    if (!active) return;
    const cfg = {
      subject: active.subject,
      topic: active.topic,
      difficulty: active.difficulty,
      count: active.requestedCount || active.questionCount || 5,
      model: active.model || model,
      instructions: active.instructions || '',
      questionTypes: active.questionTypes || ['mcq'],
      timeLimitSeconds: active.timeLimitSeconds || 0,
      randomizeQuestions: active.randomizeQuestions === true,
      randomizeOptions: active.randomizeOptions === true
    };
    applyConfig(cfg);
    generateFrom(cfg);
  };

  const similarActive = () => {
    if (!active) return;
    const cfg = {
      ...buildConfig(),
      subject: active.subject,
      topic: active.topic,
      difficulty: active.difficulty,
      count: active.requestedCount || active.questionCount || 5,
      questionTypes: active.questionTypes || ['mcq'],
      timeLimitSeconds: active.timeLimitSeconds || 0,
      randomizeQuestions: active.randomizeQuestions === true,
      randomizeOptions: active.randomizeOptions === true,
      instructions: [active.instructions, 'Create a fresh set of questions without repeating the previous quiz.'].filter(Boolean).join(' ').slice(0, 500)
    };
    applyConfig(cfg);
    generateFrom(cfg);
  };

  const practiceMissedFor = (quiz, answerRows) => {
    if (!quiz) return;
    const answerById = {};
    for (const row of answerRows || []) answerById[String(row.questionId)] = row;
    const missed = (quiz.questions || [])
      .filter((q) => !answerById[String(q._id)]?.isCorrect)
      .map((q) => q.questionText)
      .slice(0, 4)
      .join(' · ')
      .slice(0, 320);
    const cfg = {
      ...buildConfig(),
      subject: quiz.subject,
      topic: quiz.topic,
      difficulty: quiz.difficulty,
      count: quiz.requestedCount || quiz.questionCount || quiz.questions?.length || 5,
      questionTypes: quiz.questionTypes || ['mcq'],
      timeLimitSeconds: quiz.timeLimitSeconds || 0,
      randomizeQuestions: quiz.randomizeQuestions === true,
      randomizeOptions: quiz.randomizeOptions === true,
      instructions: `Focus on the ideas behind these questions I missed: ${missed}`.slice(0, 500)
    };
    applyConfig(cfg);
    setTab('self');
    generateFrom(cfg);
  };

  const practiceMissed = () => practiceMissedFor(active, active?.answers || []);
  const practiceMissedAssigned = (quiz, attempt) => practiceMissedFor(quiz, attempt?.answers || []);

  const practiceSimilarFromAssigned = (quiz) => {
    const cfg = {
      subject: quiz.subject,
      topic: quiz.topic || quiz.subject,
      difficulty: quiz.difficulty || 'medium',
      count: quiz.questionCount || 5,
      model,
      instructions: '',
      questionTypes: ['mcq'],
      timeLimitSeconds: 0,
      randomizeQuestions: false,
      randomizeOptions: false
    };
    applyConfig(cfg);
    setTab('self');
    generateFrom(cfg);
  };

  const openTutor = (quiz) => {
    const target = quiz || active;
    const params = new URLSearchParams();
    if (target?.subject) params.set('subject', target.subject);
    if (target?.topic) params.set('topic', target.topic);
    const prompt = target?.topic
      ? `Help me understand ${target.topic} better. I just practised it and want to review the ideas I found difficult.`
      : 'Help me review a topic I just practised.';
    params.set('q', prompt);
    navigate(`/student/tutor?${params.toString()}`);
  };

  const completed = useMemo(() => quizzes.filter((q) => q.status === 'completed'), [quizzes]);
  const overview = useMemo(() => {
    const totalQuestions = completed.reduce((sum, q) => sum + (q.questionCount || 0), 0);
    const average = completed.length
      ? Math.round(completed.reduce((sum, q) => sum + (q.percentage || 0), 0) / completed.length)
      : null;
    const subjectSet = new Set(completed.map((q) => q.subject).filter(Boolean));
    const lastSeven = completed.filter((q) => q.completedAt && Date.now() - new Date(q.completedAt).getTime() < 7 * 24 * 60 * 60 * 1000).length;
    return { totalQuestions, average, subjects: subjectSet.size, lastSeven };
  }, [completed]);

  const recentTopics = useMemo(() => {
    const seen = new Set();
    const out = [];
    for (const quiz of quizzes) {
      if (!quiz.topic || seen.has(quiz.topic.toLowerCase())) continue;
      seen.add(quiz.topic.toLowerCase());
      out.push(quiz.topic);
      if (out.length === 6) break;
    }
    return out;
  }, [quizzes]);

  const weakTopics = useMemo(() => {
    const map = new Map();
    for (const quiz of completed) {
      if (!quiz.topic) continue;
      const key = `${quiz.subject || 'General'} · ${quiz.topic}`;
      const row = map.get(key) || { key, subject: quiz.subject, topic: quiz.topic, total: 0, count: 0 };
      row.total += quiz.percentage || 0;
      row.count += 1;
      map.set(key, row);
    }
    return [...map.values()]
      .map((row) => ({ ...row, average: Math.round(row.total / row.count) }))
      .filter((row) => row.average < 70)
      .sort((a, b) => a.average - b.average)
      .slice(0, 4);
  }, [completed]);

  const historySubjects = useMemo(
    () => [...new Set(quizzes.map((q) => q.subject).filter(Boolean))].sort(),
    [quizzes]
  );

  const filteredHistory = useMemo(() => {
    const query = historyQuery.trim().toLowerCase();
    let rows = quizzes.filter((quiz) => {
      if (historySubject !== 'all' && quiz.subject !== historySubject) return false;
      if (historyStatus !== 'all' && quiz.status !== historyStatus) return false;
      if (!query) return true;
      return `${quiz.subject} ${quiz.topic} ${quiz.instructions || ''}`.toLowerCase().includes(query);
    });
    if (historySort === 'oldest') rows = [...rows].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
    else if (historySort === 'score') rows = [...rows].sort((a, b) => (b.percentage ?? -1) - (a.percentage ?? -1));
    else rows = [...rows].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    return rows;
  }, [quizzes, historyQuery, historySubject, historyStatus, historySort]);

  const generateLabel = starting
    ? 'Starting…'
    : statusChecking
      ? 'Checking BnexusAI…'
      : !aiStatus || !aiStatus.online
        ? 'BnexusAI unavailable'
        : !aiStatus.hasModel
          ? 'Model unavailable'
          : 'Generate quiz';

  const renderOverview = () => (
    <section className="pa-overview" aria-label="Learning overview">
      {completed.length === 0 ? (
        <div className="pa-card pa-onboarding">
          <div className="pa-onboarding-icon"><Icon name="sparkles" size={24} /></div>
          <div className="pa-onboarding-copy">
            <div className="pa-eyebrow">Learning overview</div>
            <h3>Your practice journey starts here</h3>
            <p>Create a quiz to test your understanding and discover what to practise next.</p>
            <div className="pa-onboarding-chips">
              <span><Icon name="bot" size={13} /> AI-written questions</span>
              <span><Icon name="clock" size={13} /> Instant explanations</span>
              <span><Icon name="trend" size={13} /> Progress insights</span>
            </div>
          </div>
          <button type="button" className="btn btn-primary btn-sm" onClick={newPractice}>Create your first quiz</button>
        </div>
      ) : (
        <div className="pa-stat-grid">
          <div className="pa-stat pa-tone-green">
            <span className="pa-stat-icon"><Icon name="checkCircle" size={18} /></span>
            <div className="pa-stat-body"><span>Quizzes completed</span><strong>{completed.length}</strong><small>{overview.lastSeven} in the last 7 days</small></div>
          </div>
          <div className="pa-stat pa-tone-violet">
            <span className="pa-stat-icon"><Icon name="trend" size={18} /></span>
            <div className="pa-stat-body"><span>Average score</span><strong style={{ color: scoreColour(overview.average) }}>{overview.average}%</strong><small>Practice performance</small></div>
          </div>
          <div className="pa-stat pa-tone-blue">
            <span className="pa-stat-icon"><Icon name="layers" size={18} /></span>
            <div className="pa-stat-body"><span>Questions practised</span><strong>{overview.totalQuestions}</strong><small>Across completed quizzes</small></div>
          </div>
          <div className="pa-stat pa-tone-amber">
            <span className="pa-stat-icon"><Icon name="bookOpen" size={18} /></span>
            <div className="pa-stat-body"><span>Subjects explored</span><strong>{overview.subjects}</strong><small>From your curriculum</small></div>
          </div>
        </div>
      )}
    </section>
  );

  const renderInsights = () => (
    <aside className="pa-card pa-insights" aria-label="Learning insights">
      <div className="pa-section-head">
        <div>
          <div className="pa-eyebrow">Learning insights</div>
          <h3>What to focus on next</h3>
        </div>
        <Icon name="activity" size={18} />
      </div>
      {completed.length === 0 ? (
        <p className="pa-muted-copy">Complete a quiz and this panel will show the topics worth revisiting, based on your real answers.</p>
      ) : (
        <>
          <div className="pa-insight-row">
            <span>Recent activity</span>
            <strong>{overview.lastSeven} quiz{overview.lastSeven === 1 ? '' : 'z'} this week</strong>
          </div>
          <div className="pa-insight-divider" />
          <div className="pa-eyebrow">Topics to revisit</div>
          {weakTopics.length === 0 ? (
            <p className="pa-muted-copy">No weak topic stands out yet. Your completed practice is holding above 70%.</p>
          ) : (
            <div className="pa-topic-list">
              {weakTopics.map((row) => (
                <button
                  type="button"
                  key={row.key}
                  className="pa-topic-row"
                  onClick={() => {
                    applyConfig({ subject: row.subject, topic: row.topic, difficulty: 'medium', count, questionTypes: [questionStyle], timeLimitSeconds: timeLimit });
                    newPractice();
                  }}
                >
                  <span className="pa-topic-copy">
                    <strong>{row.topic}</strong>
                    <small>{row.subject} · {row.count} quiz{row.count === 1 ? '' : 'z'}</small>
                    <span className="pa-topic-meter"><i style={{ width: `${Math.min(100, row.average)}%`, background: scoreColour(row.average) }} /></span>
                  </span>
                  <span className="pa-topic-score" style={{ color: scoreColour(row.average) }}>{row.average}%</span>
                </button>
              ))}
            </div>
          )}
          <p className="pa-academic-note">Suggestions come from your practice answers — never from official marks.</p>
        </>
      )}
    </aside>
  );

  const renderHistory = () => (
    <section ref={historyRef} className="pa-card pa-history" aria-label="Practice history">
      <div className="pa-section-head">
        <div>
          <div className="pa-eyebrow">Recent practice</div>
          <h3>Your history</h3>
        </div>
        <span className="pa-chip pa-chip-soft">{quizzes.length} saved</span>
      </div>

      {quizzes.length > 0 && (
        <div className="pa-history-toolbar">
          <label className="pa-search">
            <Icon name="search" size={15} />
            <input
              value={historyQuery}
              onChange={(e) => setHistoryQuery(e.target.value)}
              placeholder="Search topic or subject"
              aria-label="Search practice history"
            />
          </label>
          <select value={historySubject} onChange={(e) => setHistorySubject(e.target.value)} aria-label="Filter by subject">
            <option value="all">All subjects</option>
            {historySubjects.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
          <select value={historyStatus} onChange={(e) => setHistoryStatus(e.target.value)} aria-label="Filter by status">
            <option value="all">All statuses</option>
            <option value="completed">Completed</option>
            <option value="ready">Ready</option>
            <option value="generating">Generating</option>
            <option value="failed">Failed</option>
          </select>
          <select value={historySort} onChange={(e) => setHistorySort(e.target.value)} aria-label="Sort practice history">
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
            <option value="score">Highest score</option>
          </select>
        </div>
      )}

      {filteredHistory.length === 0 ? (
        <div className="pa-empty">
          <Icon name="bookOpen" size={26} />
          <h3>{quizzes.length ? 'No quizzes match those filters' : 'Your practice journey starts here'}</h3>
          <p>{quizzes.length ? 'Try clearing the search or choosing another subject.' : 'Create your first quiz to test your understanding and discover what to practise next.'}</p>
          {!quizzes.length && <button type="button" className="btn btn-primary btn-sm" onClick={newPractice}>Create your first quiz</button>}
        </div>
      ) : (
        <div className="pa-history-list">
          {filteredHistory.map((quiz) => (
            <div key={quiz._id} className={`pa-history-card is-${quiz.status}`}>
              <span className="pa-history-icon" aria-hidden="true">
                {quiz.status === 'generating' ? <span className="spinner pa-small-spinner" /> : <Icon name={quiz.status === 'completed' ? 'checkCircle' : quiz.status === 'failed' ? 'alert' : 'bookOpen'} size={18} />}
              </span>
              <button type="button" className="pa-history-main" onClick={() => openQuiz(quiz._id)}>
                <div className="pa-history-title-row">
                  <h4>{quiz.subject} — {quiz.topic}</h4>
                  <span className={`pa-status pa-status-${quiz.status}`}>{quiz.status}</span>
                </div>
                <div className="pa-history-meta">
                  <span>{formatDate(quiz.createdAt)}</span>
                  <span>{quiz.questionCount} questions</span>
                  <span>{quiz.difficulty}</span>
                  {quiz.timeLimitSeconds > 0 && <span>{Math.round(quiz.timeLimitSeconds / 60)} min</span>}
                  {quiz.hasDraft && <span className="pa-inline-warning">Draft saved</span>}
                </div>
              </button>
              <div className="pa-history-side">
                {quiz.status === 'completed' && (
                  <strong className="pa-history-score" style={{ color: scoreColour(quiz.percentage) }}>{quiz.percentage}%</strong>
                )}
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => openQuiz(quiz._id)}>
                  {quiz.status === 'completed' ? 'Review' : quiz.status === 'ready' ? 'Resume' : 'Open'}
                </button>
                <button type="button" className="pa-icon-btn" onClick={() => removeQuiz(quiz._id)} aria-label="Delete practice quiz">
                  <Icon name="trash" size={15} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );

  return (
    <div className="page fade-in pa-page">
      <header className="pa-hero">
        <span className="pa-hero-aurora" aria-hidden="true" />
        <div className="pa-hero-copy">
          <div className="pa-brand"><span className="pa-brand-mark"><Icon name="sparkles" size={16} /></span> BnexusAI Practice Arena</div>
          <h1>Practice Arena</h1>
          <p>Build confidence, test your understanding, and turn every mistake into a clear next step.</p>
          <div className="pa-hero-actions">
            <button type="button" className="btn btn-primary" onClick={newPractice}><Icon name="plus" size={16} /> New practice</button>
            <button type="button" className="btn btn-ghost" onClick={() => { setTab('self'); window.setTimeout(() => scrollToElement(historyRef.current), 60); }}><Icon name="clock" size={15} /> Recent practice</button>
          </div>
          <div className="pa-hero-chips">
            <span className="pa-hero-chip"><Icon name="checkCircle" size={14} /> {completed.length} completed</span>
            <span className="pa-hero-chip"><Icon name="trend" size={14} /> {overview.average == null ? 'No average yet' : `${overview.average}% average`}</span>
            <span className="pa-hero-chip is-soft"><Icon name="shield" size={14} /> Practice only</span>
          </div>
        </div>
        <div className="pa-hero-aside">
          <div className={`pa-ai-card is-${meta.tone}`} role="status" aria-live="polite">
            <div className="pa-ai-card-top">
              <span className="pa-ai-dot" />
              <div>
                <strong>{meta.label}</strong>
                <span>BnexusAI engine</span>
              </div>
              <button type="button" className="pa-icon-btn" onClick={refreshStatus} aria-label="Recheck BnexusAI connection" title="Recheck connection">
                <Icon name="refresh" size={15} />
              </button>
            </div>
            <p>{meta.detail}</p>
            <div className="pa-ai-card-foot">
              <span className={`pa-ai-state is-${meta.tone}`}>{statusChecking ? 'Checking' : meta.tone === 'success' ? 'Online' : 'Limited'}</span>
              <small>{aiBlocked ? 'Saved quizzes remain available.' : 'Ready for new practice.'}</small>
            </div>
          </div>
        </div>
      </header>

      <div className="pa-mode-nav" role="tablist" aria-label="Practice mode">
        <button type="button" role="tab" aria-selected={tab === 'assigned'} className={tab === 'assigned' ? 'is-active' : ''} onClick={() => setTab('assigned')}>
          <Icon name="clipboardList" size={16} /> Assigned to me
        </button>
        <button type="button" role="tab" aria-selected={tab === 'self'} className={tab === 'self' ? 'is-active' : ''} onClick={() => setTab('self')}>
          <Icon name="sparkles" size={16} /> Self-test with AI
        </button>
      </div>

      {renderOverview()}

      {tab === 'assigned' ? (
        <>
          <AssignedQuizzes
            onPracticeSimilar={practiceSimilarFromAssigned}
            onPracticeMissed={practiceMissedAssigned}
            onTutor={openTutor}
          />
          {renderInsights()}
        </>
      ) : (
        <>
          {active && (
            <section className="pa-active-workspace" aria-label="Current practice quiz">
              <div className="pa-active-banner">
                <div>
                  <div className="pa-eyebrow">Current practice</div>
                  <strong>{active.subject} · {active.topic}</strong>
                </div>
                <button type="button" className="btn btn-ghost btn-sm" onClick={newPractice}><Icon name="plus" size={15} /> New practice</button>
              </div>

              {error && <div className="error-text pa-active-error">{error}</div>}

              {active.status === 'generating' && (
                <div className="pa-card pa-generating">
                  <div className="pa-generating-orbit"><span className="spinner" /></div>
                  <div>
                    <div className="pa-eyebrow">Working on it</div>
                    <h2>BnexusAI is writing your questions</h2>
                    <p>
                      {active.requestedCount || active.questionCount || count} questions about
                      &ldquo;{active.topic}&rdquo;. The request is saved — this keeps running if you leave the page.
                    </p>
                    <div className="pa-generation-steps">
                      <span className="is-done"><Icon name="checkCircle" size={14} /> Request accepted</span>
                      <span className="is-active"><span className="spinner pa-tiny-spinner" /> Writing and validating questions</span>
                    </div>
                  </div>
                </div>
              )}

              {active.status === 'failed' && (
                <div className="pa-card pa-failed">
                  <Icon name="alert" size={26} />
                  <div>
                    <div className="pa-eyebrow">Generation failed</div>
                    <h2>We could not finish this quiz</h2>
                    <p>{active.error || 'The AI could not produce a usable quiz for that topic.'}</p>
                    <div className="pa-result-actions">
                      <button type="button" className="btn btn-primary" onClick={retryActive} disabled={aiBlocked || starting}><Icon name="refresh" size={15} /> {starting ? 'Starting…' : 'Try again'}</button>
                      <button type="button" className="btn btn-ghost" onClick={newPractice}>Edit the request</button>
                    </div>
                  </div>
                </div>
              )}

              {active.status === 'ready' && (
                <QuizPlayer
                  key={active._id}
                  quiz={active}
                  initialAnswers={picks}
                  initialMarked={marked}
                  startedAt={active.startedAt}
                  timeLimitSeconds={active.timeLimitSeconds || 0}
                  onSaveDraft={saveDraft}
                  onSubmit={submit}
                  onExit={newPractice}
                  busy={busy}
                  error={error}
                  exitLabel="Back to arena"
                />
              )}

              {active.status === 'completed' && (
                <QuizReview
                  quiz={active}
                  answers={active.answers || []}
                  timeSpentSeconds={active.timeSpentSeconds || 0}
                  onBack={newPractice}
                  onRetry={retryActive}
                  onSimilar={similarActive}
                  onPracticeMissed={practiceMissed}
                  onTutor={() => openTutor(active)}
                />
              )}
            </section>
          )}

          {showBuilder && (
            <section ref={builderRef} className="pa-card pa-builder" aria-label="Create a practice quiz">
              <div className="pa-section-head">
                <div>
                  <div className="pa-eyebrow">Self-test with AI</div>
                  <h2>Build a practice quiz</h2>
                  <p className="pa-section-sub">Choose what to practise, set the challenge, then let BnexusAI write it.</p>
                </div>
                <div className="pa-builder-steps" aria-hidden="true"><span>1</span><span>2</span><span>3</span><span>4</span></div>
              </div>

              <div className="pa-step">
                <div className="pa-step-label"><span>1</span><div><strong>Choose a subject</strong><small>From your school curriculum</small></div></div>
                <div className="pa-subject-grid">
                  {subjects.map((s) => (
                    <button
                      type="button"
                      key={s._id || s.name}
                      className={`pa-subject${subject === s.name ? ' is-selected' : ''}`}
                      onClick={() => setSubject(s.name)}
                      aria-pressed={subject === s.name}
                    >
                      <Icon name="bookOpen" size={16} />
                      <span>{s.name}</span>
                      {s.gradeLevel && <small>Grade {s.gradeLevel}</small>}
                    </button>
                  ))}
                  <button
                    type="button"
                    className={`pa-subject pa-subject-other${subject === OTHER_SUBJECT ? ' is-selected' : ''}`}
                    onClick={() => setSubject(OTHER_SUBJECT)}
                    aria-pressed={subject === OTHER_SUBJECT}
                  >
                    <Icon name="edit" size={16} />
                    <span>Other subject</span>
                    <small>Type it yourself</small>
                  </button>
                </div>
                {subject === OTHER_SUBJECT && (
                  <input
                    value={customSubject}
                    onChange={(e) => setCustomSubject(e.target.value)}
                    placeholder="e.g. Biology"
                    maxLength={60}
                    aria-label="Custom subject"
                    style={{ marginTop: 10 }}
                  />
                )}
                {attempted && !effectiveSubject && <div className="pa-field-error">Choose or type a subject.</div>}
              </div>

              <div className="pa-step">
                <div className="pa-step-label"><span>2</span><div><strong>Pick a topic</strong><small>Be specific for sharper questions</small></div></div>
                <input
                  className="pa-topic-input"
                  value={topic}
                  onChange={(e) => setTopic(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') generate(); }}
                  placeholder="What topic do you want to practice?"
                  maxLength={120}
                  aria-label="Practice topic"
                />
                {recentTopics.length > 0 && (
                  <div className="pa-suggestions">
                    <span>Previously practised</span>
                    {recentTopics.map((t) => (
                      <button key={t} type="button" onClick={() => setTopic(t)}>{t}</button>
                    ))}
                  </div>
                )}
                <label className="pa-instructions-label" htmlFor="pa-instructions">Add context for BnexusAI <span>optional</span></label>
                <textarea
                  id="pa-instructions"
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                  placeholder="e.g. Focus on calculation problems and common examination mistakes."
                  maxLength={500}
                  rows={3}
                />
                <div className="pa-counter">{instructions.length}/500</div>
                {attempted && !topic.trim() && <div className="pa-field-error">Enter the topic you want to practise.</div>}
              </div>

              <div className="pa-step">
                <div className="pa-step-label"><span>3</span><div><strong>Set the challenge</strong><small>Difficulty and length</small></div></div>
                <div className="pa-difficulty-grid">
                  {DIFFICULTIES.map((d) => (
                    <button
                      type="button"
                      key={d.value}
                      className={`pa-choice${difficulty === d.value ? ' is-selected' : ''}`}
                      onClick={() => setDifficulty(d.value)}
                      aria-pressed={difficulty === d.value}
                    >
                      <strong>{d.label}</strong>
                      <span>{d.hint}</span>
                      <small>{d.detail}</small>
                    </button>
                  ))}
                </div>
                <div className="pa-two-col">
                  <div>
                    <label className="pa-small-label">Questions</label>
                    <div className="pa-count-grid">
                      {COUNTS.map((n) => (
                        <button
                          type="button"
                          key={n}
                          className={count === n ? 'is-selected' : ''}
                          onClick={() => setCount(n)}
                          aria-pressed={count === n}
                        >{n}</button>
                      ))}
                    </div>
                    <div className="pa-hint">Up to 20. Larger quizzes take longer to generate.</div>
                  </div>
                  <div>
                    <label className="pa-small-label">Question style</label>
                    <div className="pa-style-grid">
                      {QUESTION_STYLES.map((style) => (
                        <button
                          type="button"
                          key={style.value}
                          className={questionStyle === style.value ? 'is-selected' : ''}
                          onClick={() => setQuestionStyle(style.value)}
                          aria-pressed={questionStyle === style.value}
                        >
                          <strong>{style.label}</strong>
                          <small>{style.hint}</small>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              <details className="pa-advanced" open={advancedOpen} onToggle={(e) => setAdvancedOpen(e.currentTarget.open)}>
                <summary><Icon name="settings" size={15} /> Advanced settings</summary>
                <div className="pa-advanced-grid">
                  <div>
                    <label className="pa-small-label" htmlFor="pa-time-limit">Time limit</label>
                    <select id="pa-time-limit" value={timeLimit} onChange={(e) => setTimeLimit(Number(e.target.value))}>
                      {TIME_LIMITS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                    </select>
                    <div className="pa-hint">The server records the attempt start and enforces the limit.</div>
                  </div>
                  <div>
                    <span className="pa-small-label">AI model</span>
                    <ModelSelector onChange={setModel} label="Model" />
                  </div>
                  <div className="pa-check-list">
                    <label><input type="checkbox" checked={randomizeQuestions} onChange={(e) => setRandomizeQuestions(e.target.checked)} /> Randomize question order</label>
                    <label><input type="checkbox" checked={randomizeOptions} onChange={(e) => setRandomizeOptions(e.target.checked)} /> Randomize answer order</label>
                  </div>
                </div>
              </details>

              <div className="pa-preview">
                <div>
                  <div className="pa-eyebrow">Ready to generate</div>
                  <div className="pa-preview-line">
                    <strong>{effectiveSubject || 'Choose a subject'}</strong>
                    <span>·</span>
                    <span>{topic.trim() || 'Add a topic'}</span>
                    <span>·</span>
                    <span>{DIFFICULTIES.find((d) => d.value === difficulty)?.label}</span>
                    <span>·</span>
                    <span>{count} questions</span>
                    <span>·</span>
                    <span>{QUESTION_STYLES.find((s) => s.value === questionStyle)?.label}</span>
                    {timeLimit > 0 && <><span>·</span><span>{Math.round(timeLimit / 60)} min</span></>}
                  </div>
                </div>
                <button type="button" className="btn btn-primary pa-generate-btn" onClick={generate} disabled={starting || aiBlocked}>
                  {starting ? <span className="spinner pa-tiny-spinner" /> : <Icon name="sparkles" size={16} />}
                  {generateLabel}
                </button>
              </div>

              {error && <div className="error-text pa-builder-error">{error}</div>}
              <p className="pa-academic-note">
                Practice only — this quiz is never graded into official marks, averages, rankings or transcripts.
              </p>
            </section>
          )}

          <div className="pa-arena-grid">
            <div className="pa-main-col">{renderHistory()}</div>
            {renderInsights()}
          </div>
        </>
      )}
    </div>
  );
}
