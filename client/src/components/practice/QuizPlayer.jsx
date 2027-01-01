import { useEffect, useMemo, useRef, useState } from 'react';
import Icon from '../Icon';
import Modal from '../ui/Modal';
import Markdown from '../studio/Markdown';
import '../../pages/student/practiceQuiz.css';

const OPTION_KEYS = ['A', 'B', 'C', 'D', 'E', 'F'];

function formatClock(seconds) {
  const safe = Math.max(0, seconds || 0);
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function timeAgo(value) {
  if (!value) return '';
  const secs = Math.max(0, Math.round((Date.now() - new Date(value).getTime()) / 1000));
  if (secs < 10) return 'just now';
  if (secs < 60) return `${secs}s ago`;
  return `${Math.round(secs / 60)}m ago`;
}

/**
 * The one interactive practice player. Both the teacher-assigned quiz surface
 * and the AI self-test use it, so navigation, autosave, timing and submit
 * confirmation behave identically in both places.
 */
export default function QuizPlayer({
  quiz,
  initialAnswers = {},
  initialMarked = [],
  startedAt = null,
  timeLimitSeconds = 0,
  onSaveDraft,
  onSubmit,
  onExit,
  busy = false,
  error = '',
  exitLabel = 'Back to arena'
}) {
  const questions = quiz?.questions || [];
  const [picks, setPicks] = useState(initialAnswers || {});
  const [marked, setMarked] = useState(() => new Set(initialMarked || []));
  const [index, setIndex] = useState(0);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [saveState, setSaveState] = useState(Object.keys(initialAnswers || {}).length ? 'saved' : 'idle');
  const [savedAt, setSavedAt] = useState(null);
  const [serverStartedAt, setServerStartedAt] = useState(startedAt || null);
  const [now, setNow] = useState(Date.now());

  const firstChange = useRef(true);
  const autoSubmitted = useRef(false);
  const [fallbackStartedAt] = useState(Date.now());

  const current = questions[index] || null;
  const answeredCount = Object.keys(picks).filter((id) => Number.isInteger(picks[id])).length;
  const markedCount = marked.size;
  const unansweredCount = Math.max(0, questions.length - answeredCount);
  const progress = questions.length ? Math.round((answeredCount / questions.length) * 100) : 0;

  const startMs = serverStartedAt
    ? new Date(serverStartedAt).getTime()
    : fallbackStartedAt;
  const remaining = timeLimitSeconds
    ? Math.max(0, Math.ceil((startMs + timeLimitSeconds * 1000 - now) / 1000))
    : null;
  const lowTime = remaining !== null && remaining <= 60;

  useEffect(() => {
    if (!timeLimitSeconds) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [timeLimitSeconds]);

  const persistNow = async () => {
    if (!onSaveDraft) return;
    setSaveState('saving');
    try {
      const res = await onSaveDraft(picks, [...marked]);
      setSaveState('saved');
      setSavedAt(new Date());
      if (res?.startedAt) setServerStartedAt(res.startedAt);
      return res;
    } catch {
      setSaveState('error');
      return null;
    }
  };

  // Debounced autosave. The first render is skipped so simply opening a quiz
  // does not write an empty draft. Every later answer/mark change is saved.
  useEffect(() => {
    if (!onSaveDraft) return undefined;
    if (firstChange.current) {
      firstChange.current = false;
      return undefined;
    }
    let alive = true;
    setSaveState('saving');
    const timer = setTimeout(async () => {
      try {
        const res = await onSaveDraft(picks, [...marked]);
        if (!alive) return;
        setSaveState('saved');
        setSavedAt(new Date());
        if (res?.startedAt) setServerStartedAt(res.startedAt);
      } catch {
        if (alive) setSaveState('error');
      }
    }, 650);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [picks, marked, onSaveDraft]);

  // The server also finalizes an expired quiz, but the player submits at zero so
  // the student sees the result immediately instead of on the next request.
  useEffect(() => {
    if (remaining !== 0 || autoSubmitted.current || busy) return;
    autoSubmitted.current = true;
    onSubmit?.(picks, { auto: true });
  }, [remaining, onSubmit, picks, busy]);

  const saveLabel = useMemo(() => {
    if (saveState === 'saving') return 'Saving…';
    if (saveState === 'saved') return savedAt ? `Saved ${timeAgo(savedAt)}` : 'Answers saved';
    if (saveState === 'error') return 'Save failed';
    return 'Answers save as you work';
  }, [saveState, savedAt]);

  const choose = (questionId, optionIndex) => {
    if (busy || remaining === 0) return;
    setPicks((prev) => ({ ...prev, [questionId]: optionIndex }));
  };

  const toggleMark = () => {
    if (!current) return;
    setMarked((prev) => {
      const next = new Set(prev);
      if (next.has(String(current._id))) next.delete(String(current._id));
      else next.add(String(current._id));
      return next;
    });
  };

  const submit = () => {
    setConfirmOpen(false);
    if (busy) return;
    onSubmit?.(picks, { auto: false });
  };

  if (!questions.length) {
    return (
      <div className="pa-card pa-empty">
        <Icon name="alert" size={28} />
        <h3>This quiz has no questions.</h3>
        <button type="button" className="btn btn-ghost" onClick={onExit}>{exitLabel}</button>
      </div>
    );
  }

  return (
    <div className="pa-player">
      <header className="pa-player-head">
        <div className="pa-player-title">
          <div className="pa-eyebrow">{quiz.subject} · {quiz.topic}</div>
          <h2>{quiz.title || `${quiz.subject} practice`}</h2>
          <div className="pa-player-tags">
            <span className="pa-chip pa-chip-soft"><Icon name="layers" size={12} /> {questions.length} questions</span>
            {quiz.requestedCount > questions.length && (
              <span className="pa-chip pa-chip-warning">Asked for {quiz.requestedCount} · generated {questions.length}</span>
            )}
            <span className="pa-chip pa-chip-soft"><Icon name="activity" size={12} /> {quiz.difficulty || 'medium'}</span>
          </div>
        </div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onExit}>
          <Icon name="chevronLeft" size={15} /> {exitLabel}
        </button>
      </header>

      <div className="pa-player-layout">
        <main className="pa-player-main">
          <div className="pa-progress-block">
            <div className="pa-progress-text">
              <span>Question {index + 1} of {questions.length}</span>
              <span>{answeredCount} answered · {markedCount} marked</span>
            </div>
            <div className="pa-progress" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
              <span style={{ width: `${progress}%` }} />
            </div>
          </div>

          {error && <div className="error-text pa-player-error">{error}</div>}

          <div className="pa-question-card">
            <div className="pa-question-top">
              <span className="pa-question-number">Question {index + 1}</span>
              {current?.kind === 'true_false' && <span className="pa-chip pa-chip-soft">True / False</span>}
              <button
                type="button"
                className={`pa-mark-btn${marked.has(String(current?._id)) ? ' is-marked' : ''}`}
                onClick={toggleMark}
                aria-pressed={marked.has(String(current?._id))}
              >
                <Icon name="star" size={14} />
                {marked.has(String(current?._id)) ? 'Marked for review' : 'Mark for review'}
              </button>
            </div>
            <h3 className="pa-question-text"><Markdown inline>{current?.questionText || ''}</Markdown></h3>
            <div className="pa-options">
              {(current?.options || []).map((option, oi) => {
                const selected = picks[current._id] === oi;
                return (
                  <button
                    key={`${current._id}-${oi}`}
                    type="button"
                    className={`pq-option pa-option${selected ? ' is-selected' : ''}`}
                    onClick={() => choose(current._id, oi)}
                    aria-pressed={selected}
                    disabled={busy || remaining === 0}
                  >
                    <span className="pq-option-key">{OPTION_KEYS[oi] || oi + 1}</span>
                    <span><Markdown inline>{option}</Markdown></span>
                    {selected && <Icon name="checkCircle" size={17} />}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="pa-player-footer">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setIndex((i) => Math.max(0, i - 1))}
              disabled={index === 0 || busy}
            >
              <Icon name="chevronLeft" size={16} /> Previous
            </button>
            <span className="pa-footer-hint">
              {remaining !== null && lowTime ? `Hurry — ${formatClock(remaining)} left` : 'Unanswered questions count as wrong.'}
            </span>
            {index < questions.length - 1 ? (
              <button type="button" className="btn btn-primary" onClick={() => setIndex((i) => Math.min(questions.length - 1, i + 1))} disabled={busy}>
                Next <Icon name="chevronRight" size={16} />
              </button>
            ) : (
              <button type="button" className="btn btn-primary" onClick={() => setConfirmOpen(true)} disabled={busy}>
                {busy ? 'Submitting…' : 'Review & submit'}
              </button>
            )}
          </div>

          <div className="pa-submit-mobile">
            <button type="button" className="btn btn-primary" onClick={() => setConfirmOpen(true)} disabled={busy}>
              {busy ? 'Submitting…' : `Submit quiz · ${unansweredCount} unanswered`}
            </button>
          </div>
        </main>

        <aside className="pa-player-rail" aria-label="Quiz status and navigator">
          <div className={`pa-rail-timer${lowTime ? ' is-low' : ''}`}>
            <span className="pa-rail-label">{timeLimitSeconds > 0 ? 'Time remaining' : 'Untimed practice'}</span>
            <strong>{timeLimitSeconds > 0 ? formatClock(remaining) : '∞'}</strong>
            <small>{timeLimitSeconds > 0 ? 'Server-enforced limit' : 'Work at your own pace'}</small>
          </div>

          <div className="pa-rail-card">
            <div className="pa-rail-head">
              <span>Question navigator</span>
              <span>{answeredCount}/{questions.length}</span>
            </div>
            <div className="pa-navigator" aria-label="Question navigator">
              {questions.map((q, qi) => {
                const isAnswered = Number.isInteger(picks[q._id]);
                const isMarked = marked.has(String(q._id));
                return (
                  <button
                    key={q._id}
                    type="button"
                    className={`pa-nav-dot${qi === index ? ' is-current' : ''}${isAnswered ? ' is-answered' : ''}${isMarked ? ' is-marked' : ''}`}
                    onClick={() => setIndex(qi)}
                    aria-label={`Question ${qi + 1}${isAnswered ? ', answered' : ', unanswered'}${isMarked ? ', marked for review' : ''}`}
                    aria-current={qi === index ? 'step' : undefined}
                  >
                    {qi + 1}
                  </button>
                );
              })}
            </div>
            <div className="pa-rail-legend">
              <span><i className="is-answered" /> Answered</span>
              <span><i className="is-marked" /> Marked</span>
              <span><i className="is-current" /> Current</span>
            </div>
          </div>

          <div className={`pa-rail-card pa-save-card is-${saveState}`} role="status" aria-live="polite">
            <div className="pa-rail-head">
              <span>Autosave</span>
              {saveState === 'error' ? <Icon name="alert" size={14} /> : <Icon name="checkCircle" size={14} />}
            </div>
            <p>{saveLabel}</p>
            {saveState === 'error' && onSaveDraft && (
              <button type="button" className="pa-retry-save" onClick={persistNow}>Retry save</button>
            )}
          </div>

          <div className="pa-rail-card pa-rail-submit">
            <div className="pa-rail-summary">
              <div><strong>{answeredCount}</strong><span>answered</span></div>
              <div><strong>{unansweredCount}</strong><span>left</span></div>
              <div><strong>{markedCount}</strong><span>marked</span></div>
            </div>
            <button type="button" className="btn btn-primary" onClick={() => setConfirmOpen(true)} disabled={busy}>
              {busy ? 'Submitting…' : 'Review & submit'}
            </button>
          </div>
        </aside>
      </div>

      <Modal
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        title="Submit this practice quiz?"
        maxWidth={480}
        footer={(
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setConfirmOpen(false)}>Keep working</button>
            <button type="button" className="btn btn-primary" onClick={submit} disabled={busy}>
              {busy ? 'Submitting…' : 'Submit answers'}
            </button>
          </>
        )}
      >
        <div className="pa-confirm-grid">
          <div><strong>{answeredCount}</strong><span>Answered</span></div>
          <div><strong>{unansweredCount}</strong><span>Unanswered</span></div>
          <div><strong>{markedCount}</strong><span>Marked</span></div>
        </div>
        <p className="pa-confirm-note">
          You can review your answers and explanations after submitting. Practice results never
          change your official marks.
        </p>
      </Modal>
    </div>
  );
}
