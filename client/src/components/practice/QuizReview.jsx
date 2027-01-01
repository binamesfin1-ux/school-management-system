import { useMemo, useRef, useState } from 'react';
import Icon from '../Icon';
import Markdown from '../studio/Markdown';
import '../../pages/student/practiceQuiz.css';

const OPTION_KEYS = ['A', 'B', 'C', 'D', 'E', 'F'];

function scoreColour(pct) {
  if (pct >= 80) return 'var(--success)';
  if (pct >= 50) return 'var(--amber)';
  return 'var(--danger)';
}

function verdict(pct) {
  if (pct >= 85) return 'Strong work — you can explain this topic clearly.';
  if (pct >= 65) return 'Solid understanding. A short review will close the gaps.';
  if (pct >= 40) return 'Good start. The explanations below show what to revisit.';
  return 'This topic needs another pass — review the explanations, then try again.';
}

function formatDuration(seconds) {
  const safe = Math.max(0, Math.round(seconds || 0));
  if (!safe) return '';
  if (safe < 60) return `${safe}s`;
  return `${Math.floor(safe / 60)}m ${safe % 60}s`;
}

function scrollToReview(el) {
  if (!el) return;
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
}

/**
 * Result summary plus question-by-question review. Answers are always the
 * server-stored rows, never a score computed in the browser.
 */
export default function QuizReview({
  quiz,
  answers = [],
  timeSpentSeconds = 0,
  eyebrow = 'Practice result',
  onBack,
  backLabel = 'Back to Practice Arena',
  onRetry,
  retryLabel = 'Try a fresh quiz',
  onSimilar,
  onPracticeMissed,
  onTutor
}) {
  const [missedOnly, setMissedOnly] = useState(false);
  const reviewRef = useRef(null);
  const questions = quiz?.questions || [];
  const percentage = Number.isFinite(quiz?.percentage) ? quiz.percentage : 0;
  const answerById = useMemo(() => {
    const map = {};
    for (const row of answers || []) map[String(row.questionId)] = row;
    return map;
  }, [answers]);

  const rows = questions.map((q) => {
    const row = answerById[String(q._id)];
    const selectedIndex = Number.isInteger(row?.selectedIndex) ? row.selectedIndex : null;
    const correct = row?.isCorrect === true;
    return { q, row, selectedIndex, correct, unanswered: selectedIndex === null };
  });
  const correctCount = rows.filter((r) => r.correct).length;
  const unansweredCount = rows.filter((r) => r.unanswered).length;
  const incorrectCount = Math.max(0, rows.length - correctCount - unansweredCount);
  const visible = missedOnly ? rows.filter((r) => !r.correct) : rows;

  return (
    <div className="pa-result">
      <section className="pa-result-hero">
        <div
          className="pa-result-ring"
          style={{
            color: scoreColour(percentage),
            background: `color-mix(in srgb, ${scoreColour(percentage)} 15%, transparent)`,
            border: `2px solid ${scoreColour(percentage)}`
          }}
        >
          {percentage}%
        </div>
        <div className="pa-result-copy">
          <div className="pa-eyebrow"><Icon name="award" size={13} /> {eyebrow}</div>
          <h2>{quiz?.title || `${quiz?.subject} — ${quiz?.topic}`}</h2>
          <p>{verdict(percentage)}</p>
          <div className="pa-result-meta">
            <span><Icon name="checkCircle" size={13} /> {quiz?.score ?? correctCount} of {quiz?.totalPoints ?? rows.length} points</span>
            {timeSpentSeconds > 0 && <span><Icon name="clock" size={13} /> {formatDuration(timeSpentSeconds)}</span>}
            {quiz?.requestedCount > questions.length && <span>Generated {questions.length} of {quiz.requestedCount} requested</span>}
            {quiz?.completedAt && <span>{new Date(quiz.completedAt).toLocaleString()}</span>}
          </div>
        </div>
        <div className="pa-result-bar" aria-hidden="true">
          <i className="is-correct" style={{ width: `${rows.length ? (correctCount / rows.length) * 100 : 0}%` }} />
          <i className="is-wrong" style={{ width: `${rows.length ? (incorrectCount / rows.length) * 100 : 0}%` }} />
          <i className="is-empty" style={{ width: `${rows.length ? (unansweredCount / rows.length) * 100 : 0}%` }} />
        </div>
      </section>

      <div className="pa-result-stats">
        <div className="pa-result-stat is-good"><Icon name="checkCircle" size={16} /><strong>{correctCount}</strong><span>Correct</span></div>
        <div className="pa-result-stat is-bad"><Icon name="x" size={16} /><strong>{incorrectCount}</strong><span>Incorrect</span></div>
        <div className="pa-result-stat"><Icon name="helpCircle" size={16} /><strong>{unansweredCount}</strong><span>Unanswered</span></div>
      </div>

      <div className="pa-result-actions">
        <button type="button" className="btn btn-primary" onClick={() => scrollToReview(reviewRef.current)}><Icon name="bookOpen" size={15} /> Review answers</button>
        {onRetry && <button type="button" className="btn btn-outline" onClick={onRetry}><Icon name="refresh" size={15} /> {retryLabel}</button>}
        {onPracticeMissed && (incorrectCount + unansweredCount) > 0 && (
          <button type="button" className="btn btn-outline" onClick={onPracticeMissed}><Icon name="zap" size={15} /> Practice missed</button>
        )}
        {onSimilar && <button type="button" className="btn btn-ghost" onClick={onSimilar}><Icon name="sparkles" size={15} /> Similar quiz</button>}
        {onTutor && <button type="button" className="btn btn-ghost" onClick={onTutor}><Icon name="bot" size={15} /> Review with BnexusAI</button>}
        {onBack && <button type="button" className="btn btn-ghost" onClick={onBack}><Icon name="chevronLeft" size={15} /> {backLabel}</button>}
      </div>

      <div className="pa-review-head" ref={reviewRef}>
        <div>
          <div className="pa-eyebrow">Question review</div>
          <h3>See what happened and why</h3>
        </div>
        <div className="pa-review-toggle" role="group" aria-label="Filter reviewed questions">
          <button type="button" className={!missedOnly ? 'is-active' : ''} onClick={() => setMissedOnly(false)}>All {rows.length}</button>
          <button type="button" className={missedOnly ? 'is-active' : ''} onClick={() => setMissedOnly(true)}>Missed {incorrectCount + unansweredCount}</button>
        </div>
      </div>

      {visible.length === 0 ? (
        <div className="pa-empty pa-empty-small">
          <Icon name="checkCircle" size={24} />
          <p>No missed questions in this quiz.</p>
        </div>
      ) : visible.map(({ q, selectedIndex, correct, unanswered }) => (
        <div key={q._id} className={`pa-review-item${correct ? ' is-correct' : ' is-wrong'}`}>
          <div className="pa-review-question">
            <span className="pa-question-number">Q{rows.findIndex((r) => r.q._id === q._id) + 1}</span>
            <div>
              <h4><Markdown inline>{q.questionText}</Markdown></h4>
              <span className={`pa-chip ${correct ? 'pa-chip-success' : unanswered ? 'pa-chip-soft' : 'pa-chip-danger'}`}>
                {correct ? 'Correct' : unanswered ? 'Unanswered' : 'Incorrect'}
              </span>
            </div>
          </div>
          <div className="pa-review-options">
            {(q.options || []).map((option, oi) => {
              const isRight = oi === q.correctIndex;
              const isPicked = selectedIndex === oi;
              const cls = isRight ? ' is-correct' : (isPicked ? ' is-wrong' : '');
              return (
                <div key={`${q._id}-${oi}`} className={`pq-option pa-review-option${cls}`}>
                  <span className="pq-option-key">{OPTION_KEYS[oi] || oi + 1}</span>
                  <span><Markdown inline>{option}</Markdown></span>
                  {isRight && <strong>Correct answer</strong>}
                  {isPicked && !isRight && <strong>Your answer</strong>}
                </div>
              );
            })}
          </div>
          {q.explanation && (
            <div className="pq-explanation">
              <strong>Why:</strong> <Markdown inline>{q.explanation}</Markdown>
            </div>
          )}
        </div>
      ))}

      <p className="pa-academic-note">
        Practice results are kept separate from official exams, marks, averages and rankings.
      </p>
    </div>
  );
}
