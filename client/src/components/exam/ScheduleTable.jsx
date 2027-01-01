import Icon from '../Icon';
import {
  scheduleDateLabels, scheduleStatus, scheduleDurationMinutes, formatDuration,
  timeRangeLabel, startCountdown
} from './timetableUtils';

// List view: a clean, dense table on desktop that collapses to stacked rows on
// small screens (see the 900px breakpoint in exam.css).
export default function ScheduleTable({ rows, now, conflicts, onSelect }) {
  const onKey = (e, row) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(row); }
  };

  return (
    <div className="exam-tt-wrap">
      <div className="exam-tt-scroll">
        <table className="exam-tt">
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Time</th>
              <th scope="col">Subject</th>
              <th scope="col">Examination</th>
              <th scope="col">Duration</th>
              <th scope="col">Status</th>
              <th scope="col" style={{ textAlign: 'right' }}>Action</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const status = scheduleStatus(row, now);
              const labels = scheduleDateLabels(row);
              const duration = scheduleDurationMinutes(row);
              const countdown = startCountdown(row, now);
              const conflict = conflicts.has(String(row._id));
              return (
                <tr
                  key={row._id}
                  className={`is-clickable${conflict ? ' exam-tt-rowconflict' : ''}`}
                  tabIndex={0}
                  onClick={() => onSelect(row)}
                  onKeyDown={(e) => onKey(e, row)}
                  aria-label={`${row.title}, ${labels.full}, ${timeRangeLabel(row)}`}
                >
                  <td>
                    <span className="exam-tt-date">
                      <span className="exam-tt-dateblock" aria-hidden="true">
                        <strong>{labels.day}</strong>
                        <span>{labels.monthShort}</span>
                      </span>
                      <span className="exam-tt-datetext">
                        <strong>{labels.weekday}</strong>
                        <span>{labels.monthDayYear}</span>
                      </span>
                    </span>
                  </td>
                  <td>
                    <span className="exam-tt-time">
                      {timeRangeLabel(row)}
                      {countdown && <span>{countdown}</span>}
                    </span>
                  </td>
                  <td><span className="exam-tt-subject">{row.subject || 'General'}</span></td>
                  <td>
                    <span className="exam-tt-exam">
                      <strong>{row.title}</strong>
                      {row.room && <span>{row.room}</span>}
                      {conflict && (
                        <span className="exam-tt-conflict">
                          <Icon name="alertTriangle" size={13} /> Schedule overlap detected
                        </span>
                      )}
                    </span>
                  </td>
                  <td className="text-muted">{duration ? formatDuration(duration) : '—'}</td>
                  <td><span className={`exam-status-tag ${status.tone}`}>{status.label}</span></td>
                  <td className="exam-tt-actions">
                    <button
                      type="button"
                      className="btn btn-sm btn-outline"
                      onClick={(e) => { e.stopPropagation(); onSelect(row); }}
                    >
                      View details
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
