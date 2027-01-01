import { useMemo, useState } from 'react';
import Icon from '../Icon';
import {
  monthGrid, groupByDayKey, dayKeyFromDate, scheduleDateLabels,
  scheduleStatus, timeRangeLabel
} from './timetableUtils';

const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

// Calendar view: exams placed on their real dates. Cells stay sparse — a dot and
// a count — so a busy week is still readable, and the agenda below carries the
// detail for whichever day is selected.
export default function ScheduleCalendar({ rows, now, onSelect }) {
  const today = new Date(now);
  const todayKey = dayKeyFromDate(today);
  const [cursor, setCursor] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1));
  const [selectedKey, setSelectedKey] = useState(todayKey);

  const byDay = useMemo(() => groupByDayKey(rows), [rows]);
  const weeks = useMemo(() => monthGrid(cursor.getFullYear(), cursor.getMonth()), [cursor]);

  const shift = (delta) => {
    setCursor(c => new Date(c.getFullYear(), c.getMonth() + delta, 1));
  };

  const selectedRows = byDay.get(selectedKey) || [];
  const selectedParts = selectedKey.split('-');
  const selectedDate = new Date(Number(selectedParts[0]), Number(selectedParts[1]) - 1, Number(selectedParts[2]), 12);

  return (
    <div className="exam-cal-panel">
      <div className="exam-cal-head">
        <div className="exam-cal-title">
          {cursor.toLocaleDateString([], { month: 'long', year: 'numeric' })}
        </div>
        <div className="exam-cal-nav">
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => shift(-1)} aria-label="Previous month">
            <Icon name="chevronLeft" size={15} />
          </button>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={() => { setCursor(new Date(today.getFullYear(), today.getMonth(), 1)); setSelectedKey(todayKey); }}
          >
            Today
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => shift(1)} aria-label="Next month">
            <Icon name="chevronRight" size={15} />
          </button>
        </div>
      </div>

      <div className="exam-cal-grid" role="grid" aria-label="Exam calendar">
        {DOW.map((d) => <div key={d} className="exam-cal-dow" aria-hidden="true">{d}</div>)}
        {weeks.flat().map((cell) => {
          const dayRows = byDay.get(cell.key) || [];
          const isPast = cell.key < todayKey;
          const classes = [
            'exam-cal-cell',
            cell.inMonth ? '' : 'is-out',
            isPast ? 'is-past' : '',
            dayRows.length ? 'has-exams' : '',
            cell.key === todayKey ? 'is-today' : '',
            cell.key === selectedKey ? 'is-selected' : ''
          ].filter(Boolean).join(' ');
          const label = cell.date.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })
            + (dayRows.length ? `, ${dayRows.length} exam${dayRows.length === 1 ? '' : 's'}` : '');
          return (
            <button
              type="button"
              key={cell.key}
              className={classes}
              onClick={() => setSelectedKey(cell.key)}
              aria-label={label}
              aria-pressed={cell.key === selectedKey}
            >
              <span className="exam-cal-daynum">{cell.date.getDate()}</span>
              {dayRows.length > 0 && (
                <>
                  <span className="exam-cal-marks" aria-hidden="true">
                    {dayRows.slice(0, 3).map((r) => (
                      <span
                        key={r._id}
                        className={`exam-cal-dot${scheduleStatus(r, now).key === 'live' ? ' is-live' : ''}`}
                      />
                    ))}
                    {dayRows.length > 3 && <span className="exam-cal-count">+{dayRows.length - 3}</span>}
                  </span>
                  <span className="exam-cal-chip" aria-hidden="true">{dayRows[0].title}</span>
                </>
              )}
            </button>
          );
        })}
      </div>

      <div className="exam-cal-legend">
        <span><i style={{ background: 'var(--primary)' }} /> Has exams</span>
        <span><i style={{ background: 'var(--accent)' }} /> Today</span>
        <span><i style={{ background: 'var(--amber)' }} /> In progress</span>
      </div>

      <div className="exam-agenda">
        <div className="exam-agenda-day">
          <strong>{selectedDate.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</strong>
          {selectedRows.length === 0 ? (
            <div className="text-muted" style={{ fontSize: 12.5 }}>No examinations scheduled for this day.</div>
          ) : (
            selectedRows.map((row) => {
              const labels = scheduleDateLabels(row);
              // Show each row's own weekday only implicitly; the day heading covers it.
              return (
                <button
                  key={row._id}
                  type="button"
                  className="exam-agenda-item"
                  onClick={() => onSelect(row)}
                  aria-label={`${row.title}, ${labels.full}, ${timeRangeLabel(row)}`}
                >
                  <span className="exam-agenda-time">{timeRangeLabel(row)}</span>
                  <span className="exam-agenda-main">
                    <strong>{row.title}</strong>
                    <span>{row.subject || 'General'}{row.room ? ` · ${row.room}` : ''}</span>
                  </span>
                  <Icon name="chevronRight" size={16} />
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
