import Icon from '../Icon';
import {
  scheduleDateLabels, scheduleStatus, scheduleDurationMinutes, formatDuration,
  timeRangeLabel, startCountdown
} from './timetableUtils';

// One scheduled paper as a row card, shared by the Upcoming view and the
// calendar agenda so both read identically.
export default function ScheduleRowCard({ row, now, conflict, onSelect }) {
  const status = scheduleStatus(row, now);
  const labels = scheduleDateLabels(row);
  const duration = scheduleDurationMinutes(row);
  const countdown = startCountdown(row, now);

  return (
    <button
      type="button"
      className={`exam-row-card${conflict ? ' is-conflict' : ''}`}
      onClick={() => onSelect(row)}
    >
      <span className="exam-row-date" aria-hidden="true">
        <strong>{labels.day}</strong>
        <span>{labels.monthShort}</span>
      </span>
      <span className="exam-row-main">
        <strong>{row.title}</strong>
        <span className="exam-row-meta">
          <span><Icon name="clock" size={12} />{timeRangeLabel(row)}</span>
          <span><Icon name="book" size={12} />{row.subject || 'General'}</span>
          {duration && <span><Icon name="activity" size={12} />{formatDuration(duration)}</span>}
          {row.room && <span><Icon name="building" size={12} />{row.room}</span>}
        </span>
        {countdown && <span className="exam-tt-countdown">{countdown}</span>}
        {conflict && (
          <span className="exam-tt-conflict"><Icon name="alertTriangle" size={13} /> Schedule overlap detected</span>
        )}
      </span>
      <span className="exam-row-side">
        <span className={`exam-status-tag ${status.tone}`}>{status.label}</span>
        <span className="exam-link-btn" aria-hidden="true">View details <Icon name="chevronRight" size={13} /></span>
      </span>
    </button>
  );
}
