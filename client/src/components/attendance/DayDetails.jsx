import { Link } from 'react-router-dom';
import Icon from '../Icon';
import { formatDateTime, formatLongDate, parseYmd, statusMeta } from './attendanceUtils';

const RECORDER_LABELS = {
  homeroom_teacher: 'Homeroom teacher',
  subject_teacher: 'Subject teacher',
  admin: 'School office',
  director: 'Director',
  academics: 'Academic office'
};

function recorderLabel(record) {
  return RECORDER_LABELS[record.recordedByType] || 'School office';
}

/**
 * The single description of a day's register, used both by the calendar's
 * detail strip and by the "Details" dialog in the history table. A day is never
 * described as absent unless an actual absent row exists.
 */
export default function DayDetails({ date, records = [], showLeaveLink = true, loading = false, className = '' }) {
  const parsed = parseYmd(date);
  const isWeekend = parsed ? parsed.getDay() === 0 || parsed.getDay() === 6 : false;
  const sorted = [...records].sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));

  return (
    <div className={`att-detail ${className}`.trim()}>
      <div className="att-detail-head">
        <div>
          <div className="att-detail-eyebrow">Selected day</div>
          <h3 className="att-detail-date">{formatLongDate(date)}</h3>
        </div>
        <span className={`att-detail-count${records.length ? '' : ' is-empty'}`}>
          {records.length ? `${records.length} record${records.length === 1 ? '' : 's'}` : 'No record'}
        </span>
      </div>

      {loading ? (
        <div className="att-detail-loading" role="status">
          <span className="spinner spinner-sm" /> Loading this day…
        </div>
      ) : records.length === 0 ? (
        <div className="att-detail-empty">
          <span className="att-detail-empty-icon"><Icon name="calendar" size={20} /></span>
          <div>
            <div className="att-detail-empty-title">
              {isWeekend ? 'No school register on this day' : 'No attendance recorded'}
            </div>
            <p>
              {isWeekend
                ? 'This is a weekend. Unrecorded days are never counted as absences.'
                : 'Your school has not recorded a session for this date. An unrecorded day is not counted as an absence.'}
            </p>
          </div>
        </div>
      ) : (
        <div className="att-detail-records">
          {sorted.map((record) => {
            const meta = statusMeta(record.status);
            return (
              <article key={record._id || `${record.date}-${record.status}`} className={`att-detail-record att-tone-${meta.tone}`}>
                <span className="att-detail-record-icon"><Icon name={meta.icon} size={17} /></span>
                <div className="att-detail-record-main">
                  <div className="att-detail-record-top">
                    <span className="att-detail-status">{meta.label}</span>
                    <span className="att-detail-recorder">Recorded by {recorderLabel(record)}</span>
                  </div>
                  {record.reason ? (
                    <p className="att-detail-reason"><span>Teacher note</span>{record.reason}</p>
                  ) : (
                    <p className="att-detail-reason is-muted">No note was added to this record.</p>
                  )}
                  {record.createdAt && (
                    <div className="att-detail-time">
                      <Icon name="clock" size={12} /> Entered {formatDateTime(record.createdAt)}
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      <div className="att-detail-foot">
        <span>Attendance records are official. Only your school can change them.</span>
        {showLeaveLink && (
          <Link to="/student/leave" className="att-detail-link">
            Request leave <Icon name="chevronRight" size={13} />
          </Link>
        )}
      </div>
    </div>
  );
}
