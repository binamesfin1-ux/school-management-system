import { useMemo } from 'react';
import Icon from '../Icon';
import DayDetails from './DayDetails';
import {
  formatLongDate, monthLabel, monthMatrix, recordsByDate, statusMeta, ymd
} from './attendanceUtils';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const LEGEND = ['present', 'absent', 'late', 'excused', 'granted_leave', 'approved_absence'];

function sameDayYmd(a, b) {
  return ymd(a) === ymd(b);
}

function cellDescription(date, records) {
  const base = formatLongDate(date);
  if (!records.length) return `${base}. No attendance recorded.`;
  const labels = [...new Set(records.map(r => statusMeta(r.status).label))];
  return `${base}. ${labels.join(', ')}.`;
}

export default function AttendanceCalendar({
  cursor,
  onShiftMonth,
  onToday,
  monthRecords = [],
  loading = false,
  error = '',
  onRetry,
  selected,
  onSelect
}) {
  const today = new Date();
  const byDate = useMemo(() => recordsByDate(monthRecords), [monthRecords]);
  const selectedRecords = byDate.get(selected) || [];
  const cells = useMemo(() => monthMatrix(cursor), [cursor]);
  const skeleton = loading && monthRecords.length === 0;

  return (
    <section className="att-panel att-calendar" aria-labelledby="att-calendar-title">
      <header className="att-panel-head">
        <div>
          <div className="att-panel-kicker"><Icon name="calendar" size={15} /> Monthly view</div>
          <h2 id="att-calendar-title" className="att-panel-title">Attendance calendar</h2>
          <p className="att-panel-sub">Select a date to see exactly what was recorded that day.</p>
        </div>
        <div className="att-cal-nav">
          <button
            type="button"
            className="att-icon-btn"
            onClick={() => onShiftMonth(-1)}
            aria-label="Previous month"
          >
            <Icon name="chevronLeft" size={16} />
          </button>
          <span className="att-cal-month" aria-live="polite">{monthLabel(cursor)}</span>
          <button
            type="button"
            className="att-icon-btn"
            onClick={() => onShiftMonth(1)}
            aria-label="Next month"
          >
            <Icon name="chevronRight" size={16} />
          </button>
          <button type="button" className="btn btn-ghost btn-sm att-today-btn" onClick={onToday}>
            Today
          </button>
        </div>
      </header>

      {error ? (
        <div className="att-inline-error" role="alert">
          <Icon name="alertCircle" size={16} />
          <span>{error}</span>
          {onRetry && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={onRetry}>
              <Icon name="refresh" size={13} /> Retry
            </button>
          )}
        </div>
      ) : null}

      <div className="att-cal-wrap" aria-busy={loading ? 'true' : 'false'}>
        <div className="att-cal-dow-row" aria-hidden="true">
          {WEEKDAYS.map(day => <div key={day} className="att-cal-dow">{day}</div>)}
        </div>

        {skeleton ? (
          <div className="att-cal-grid" aria-label="Loading attendance calendar">
            {Array.from({ length: 42 }, (_, i) => (
              <div key={i} className="att-cal-skeleton" />
            ))}
          </div>
        ) : (
          <div className="att-cal-grid" role="group" aria-label={`Attendance calendar for ${monthLabel(cursor)}`}>
            {cells.map((date) => {
              const key = ymd(date);
              const inMonth = date.getMonth() === cursor.getMonth();
              const weekend = date.getDay() === 0 || date.getDay() === 6;
              const dayRecords = byDate.get(key) || [];
              const isToday = sameDayYmd(date, today);
              const isSelected = key === selected;
              const marks = dayRecords.slice(0, 3);
              return (
                <button
                  key={key}
                  type="button"
                  className={[
                    'att-cal-cell',
                    inMonth ? '' : 'is-out',
                    weekend ? 'is-weekend' : '',
                    isToday ? 'is-today' : '',
                    isSelected ? 'is-selected' : '',
                    dayRecords.length ? 'has-record' : ''
                  ].filter(Boolean).join(' ')}
                  onClick={() => onSelect(date)}
                  aria-pressed={isSelected}
                  aria-label={cellDescription(date, dayRecords)}
                >
                  <span className="att-cal-daynum">{date.getDate()}</span>
                  <span className="att-cal-marks" aria-hidden="true">
                    {marks.map((record, i) => {
                      const meta = statusMeta(record.status);
                      return (
                        <span key={`${record._id || record.status}-${i}`} className={`att-cal-mark att-tone-${meta.tone}`}>
                          <Icon name={meta.icon} size={12} strokeWidth={2.4} />
                        </span>
                      );
                    })}
                    {dayRecords.length > 3 && <span className="att-cal-more">+{dayRecords.length - 3}</span>}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {!skeleton && loading && (
          <div className="att-cal-updating" role="status">
            <span className="spinner spinner-sm" /> Updating month…
          </div>
        )}
      </div>

      <div className="att-legend" aria-label="Attendance status legend">
        {LEGEND.map((status) => {
          const meta = statusMeta(status);
          return (
            <span key={status} className="att-legend-item">
              <span className={`att-legend-dot att-tone-${meta.tone}`}><Icon name={meta.icon} size={11} /></span>
              {meta.label}
            </span>
          );
        })}
        <span className="att-legend-item">
          <span className="att-legend-dot is-none" /> No record
        </span>
      </div>

      <DayDetails
        date={selected}
        records={selectedRecords}
        loading={loading && !byDate.has(selected)}
      />
    </section>
  );
}
