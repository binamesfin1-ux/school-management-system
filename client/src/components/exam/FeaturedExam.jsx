import { useEffect, useState } from 'react';
import Icon from '../Icon';
import ExamActionButton from '../ExamActionButton';
import {
  examSubjectLabel, formatDuration, formatDateTime,
  countdownParts, formatCountdown, TONE
} from './examUtils';

const REASON = {
  in_progress: { kicker: 'In progress', icon: 'clock', tone: TONE.amber, target: 'session-end', label: 'Time remaining', note: 'Your answers are saved — pick up where you left off.' },
  open: { kicker: 'Open now', icon: 'zap', tone: TONE.green, target: 'ends', label: 'Closes in', note: 'The paper is live. Once it closes you cannot start it again.' },
  scheduled: { kicker: 'Up next', icon: 'calendar', tone: TONE.blue, target: 'starts', label: 'Opens in', note: 'It opens automatically — no need to refresh.' }
};

// The paper the student should look at first, led with a live countdown. The
// button is still the shared ExamActionButton, so what it offers matches every
// other surface.
export default function FeaturedExam({ item, reason, now }) {
  const [tick, setTick] = useState(() => Date.now());
  const meta = REASON[reason] || REASON.open;

  useEffect(() => {
    const id = setInterval(() => setTick(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  if (!item) return null;
  const exam = item.exam || {};
  const subject = examSubjectLabel(item);
  const duration = formatDuration(exam.durationMinutes);

  let target = null;
  if (meta.target === 'session-end') target = item.session?.endTime || null;
  if (meta.target === 'ends') target = exam.scheduledEnd || null;
  if (meta.target === 'starts') target = exam.scheduledStart || null;

  const parts = countdownParts(target, tick);

  return (
    <section className={`exam-featured ${meta.tone}`} aria-label="Featured exam">
      <div className="exam-featured-main">
        <span className="exam-featured-kicker">
          <Icon name={meta.icon} size={14} /> {meta.kicker}
        </span>
        <h3 className="exam-featured-title">{exam.title}</h3>
        <div className="exam-featured-meta">
          <span><Icon name="book" size={14} />{subject}</span>
          {duration && <span><Icon name="clock" size={14} />{duration}</span>}
          {exam.questionCount > 0 && <span><Icon name="clipboardList" size={14} />{exam.questionCount} questions</span>}
          {exam.scheduledStart && reason === 'scheduled' && (
            <span><Icon name="calendar" size={14} />{formatDateTime(exam.scheduledStart)}</span>
          )}
          {exam.scheduledEnd && reason === 'open' && (
            <span><Icon name="calendar" size={14} />Closes {formatDateTime(exam.scheduledEnd)}</span>
          )}
        </div>
        <div className="exam-featured-action">
          <ExamActionButton item={item} now={now} />
          {reason === 'in_progress' && (
            <span className="text-muted" style={{ fontSize: 12 }}>Sitting: {exam.title}</span>
          )}
        </div>
      </div>

      <div className="exam-featured-aside">
        {parts ? (
          <>
            <span className="exam-countdown-label">{meta.label}</span>
            <span className="exam-countdown" aria-label={`${meta.label} ${formatCountdown(parts)}`}>
              {parts.days > 0 && (
                <>
                  <span className="exam-countdown-unit"><strong>{parts.days}</strong><span>days</span></span>
                  <span className="exam-countdown-sep">:</span>
                </>
              )}
              <span className="exam-countdown-unit"><strong>{String(parts.hours).padStart(2, '0')}</strong><span>hrs</span></span>
              <span className="exam-countdown-sep">:</span>
              <span className="exam-countdown-unit"><strong>{String(parts.minutes).padStart(2, '0')}</strong><span>min</span></span>
              <span className="exam-countdown-sep">:</span>
              <span className="exam-countdown-unit"><strong>{String(parts.seconds).padStart(2, '0')}</strong><span>sec</span></span>
            </span>
          </>
        ) : (
          <>
            <span className="exam-countdown-label">Status</span>
            <strong className="exam-countdown" style={{ fontSize: 18 }}>{meta.kicker}</strong>
          </>
        )}
        <span className="exam-countdown-note">{meta.note}</span>
      </div>
    </section>
  );
}
