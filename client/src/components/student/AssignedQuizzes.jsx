import { useCallback, useEffect, useMemo, useState } from 'react';
import api from '../../api';
import Icon from '../Icon';
import QuizPlayer from '../practice/QuizPlayer';
import QuizReview from '../practice/QuizReview';
import '../../pages/pages.css';
import '../../pages/student/practiceQuiz.css';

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

function assignmentStatus(quiz) {
  if (quiz.attempt?.status === 'completed') return 'completed';
  if (quiz.attempt?.status === 'in_progress') return 'in progress';
  if (quiz.dueAt && new Date(quiz.dueAt).getTime() < Date.now()) return 'overdue';
  if (quiz.dueAt && new Date(quiz.dueAt).getTime() - Date.now() < 3 * 24 * 60 * 60 * 1000) return 'due soon';
  return 'not started';
}

// Teacher-assigned practice. The teacher owns the questions; the student gets
// one attempt, but answers autosave while the attempt is open.
export default function AssignedQuizzes({ onPracticeSimilar, onPracticeMissed, onTutor }) {
  const [quizzes, setQuizzes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [active, setActive] = useState(null);
  const [attempt, setAttempt] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await api.get('/quiz/assigned');
      setQuizzes(res.data.quizzes || []);
    } catch (err) {
      setQuizzes([]);
      setError(err.response?.data?.error || 'Could not load your assigned quizzes.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const open = async (id) => {
    setError('');
    try {
      const res = await api.get(`/quiz/assigned/${id}`);
      setActive(res.data.quiz);
      setAttempt(res.data.attempt);
    } catch (err) {
      setError(err.response?.data?.error || 'Could not open that quiz.');
    }
  };

  const activeId = active?._id;
  const saveDraft = useCallback(async (picks, marked) => {
    if (!activeId) return null;
    const rows = toAnswerRows(picks);
    const res = await api.patch(`/quiz/assigned/${activeId}/draft`, {
      answers: rows,
      markedQuestionIds: marked
    });
    setAttempt((prev) => ({
      ...prev,
      status: 'in_progress',
      draftAnswers: rows,
      markedQuestionIds: marked,
      startedAt: res.data.startedAt
    }));
    return res.data;
  }, [activeId]);

  const submit = async (picks) => {
    if (!activeId) return;
    setBusy(true);
    setError('');
    try {
      const res = await api.post(`/quiz/assigned/${activeId}/submit`, {
        answers: toAnswerRows(picks)
      });
      setActive(res.data.quiz);
      setAttempt(res.data.attempt);
      load();
    } catch (err) {
      setError(err.response?.data?.error || 'Could not submit your answers.');
    }
    setBusy(false);
  };

  const counts = useMemo(() => {
    const out = { completed: 0, open: 0, overdue: 0 };
    for (const quiz of quizzes) {
      const status = assignmentStatus(quiz);
      if (status === 'completed') out.completed += 1;
      else out.open += 1;
      if (status === 'overdue') out.overdue += 1;
    }
    return out;
  }, [quizzes]);

  if (active) {
    const completed = active && attempt && (attempt.status || 'completed') === 'completed';
    if (completed) {
      return (
        <QuizReview
          quiz={active}
          answers={attempt.answers || []}
          timeSpentSeconds={attempt.timeSpentSeconds || 0}
          eyebrow="Assigned practice · submitted"
          onBack={() => { setActive(null); setAttempt(null); }}
          backLabel="Back to assigned quizzes"
          onSimilar={onPracticeSimilar ? () => onPracticeSimilar(active) : undefined}
          onPracticeMissed={onPracticeMissed ? () => onPracticeMissed(active, attempt) : undefined}
          onTutor={onTutor ? () => onTutor(active) : undefined}
        />
      );
    }
    return (
      <QuizPlayer
        key={active._id}
        quiz={active}
        initialAnswers={toAnswerMap(attempt?.draftAnswers)}
        initialMarked={attempt?.markedQuestionIds || []}
        startedAt={attempt?.startedAt || null}
        onSaveDraft={saveDraft}
        onSubmit={submit}
        onExit={() => { setActive(null); setAttempt(null); }}
        busy={busy}
        error={error}
        exitLabel="Back to assigned"
      />
    );
  }

  return (
    <section className="pa-card pa-assigned">
      <div className="pa-section-head">
        <div>
          <div className="pa-eyebrow">From your teachers</div>
          <h3>Assigned practice</h3>
          <p className="pa-section-sub">Quizzes your teacher published for your grade and section. One attempt each.</p>
        </div>
        <div className="pa-assigned-counts">
          <span className="pa-assigned-count"><strong>{counts.open}</strong><small>open</small></span>
          <span className="pa-assigned-count"><strong>{counts.completed}</strong><small>done</small></span>
          {counts.overdue > 0 && <span className="pa-assigned-count is-warning"><strong>{counts.overdue}</strong><small>overdue</small></span>}
        </div>
      </div>

      {error && <div className="error-text">{error}</div>}

      {loading ? (
        <div className="pa-loading-inline"><span className="spinner" /> Loading assigned quizzes…</div>
      ) : quizzes.length === 0 ? (
        <div className="pa-empty">
          <Icon name="clipboardList" size={28} />
          <h3>No assigned practice yet</h3>
          <p>When a teacher publishes a practice quiz for your class, it will appear here.</p>
        </div>
      ) : (
        <div className="pa-assigned-list">
          {quizzes.map((quiz) => {
            const status = assignmentStatus(quiz);
            return (
              <button
                type="button"
                key={quiz._id}
                className={`pa-assigned-card is-${status.replace(/\s+/g, '-')}`}
                onClick={() => open(quiz._id)}
              >
                <span className="pa-assigned-icon" aria-hidden="true">
                  <Icon name={status === 'completed' ? 'checkCircle' : status === 'overdue' ? 'alert' : 'clipboardList'} size={18} />
                </span>
                <div className="pa-assigned-main">
                  <div className="pa-assigned-title-row">
                    <h4>{quiz.title}</h4>
                    <span className={`pa-status pa-status-${status.replace(/\s+/g, '-')}`}>{status}</span>
                  </div>
                  <div className="pa-assigned-meta">
                    <span>{quiz.subject}{quiz.topic ? ` · ${quiz.topic}` : ''}</span>
                    <span>{quiz.questionCount} questions</span>
                    <span>{quiz.difficulty}</span>
                    {quiz.dueAt && <span>Due {new Date(quiz.dueAt).toLocaleDateString()}</span>}
                  </div>
                </div>
                <div className="pa-assigned-side">
                  {quiz.attempt?.status === 'completed' ? (
                    <strong style={{ color: scoreColour(quiz.attempt.percentage) }}>{quiz.attempt.percentage}%</strong>
                  ) : quiz.attempt?.status === 'in_progress' ? (
                    <span className="pa-chip pa-chip-warning">In progress</span>
                  ) : (
                    <span className="pa-open-label">Open <Icon name="chevronRight" size={15} /></span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
