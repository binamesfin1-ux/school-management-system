import { useEffect, useMemo, useState } from 'react';
import Icon from '../../../components/Icon';
import { Spinner } from '../../../components/ui/States';
import {
  EVENT_META, SectionEmpty, addDays, fmtDate, kindColor, monthLabel, monthMatrix,
  sameDay, startOfDay, weekDays, ymd
} from './shared';

const VIEWS = [
  { key: 'month', label: 'Month' },
  { key: 'week', label: 'Week' },
  { key: 'agenda', label: 'Agenda' },
];

const KIND_ORDER = ['exam', 'event', 'goal', 'task', 'session'];

function eventsOn(events, day) {
  return events
    .filter(e => sameDay(e.date, day))
    .sort((a, b) => (KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)) || new Date(a.date) - new Date(b.date));
}

function Chip({ event, onClick }) {
  const meta = EVENT_META[event.kind] || EVENT_META.task;
  return (
    <span
      className={`ap-cal-chip${event.done ? ' done' : ''}`}
      style={{ '--ap-kind': kindColor(event.kind) }}
      title={`${meta.label}: ${event.title}`}
      onClick={onClick ? (e) => { e.stopPropagation(); onClick(event); } : undefined}
    >
      {event.title}
    </span>
  );
}

export default function Calendar({ events, loading, onRequestRange, onNewTask }) {
  const [view, setView] = useState('month');
  const [cursor, setCursor] = useState(() => startOfDay(new Date()));
  const [selected, setSelected] = useState(() => startOfDay(new Date()));
  const today = startOfDay(new Date());

  const range = useMemo(() => {
    if (view === 'month') {
      const cells = monthMatrix(cursor);
      return [cells[0], cells[cells.length - 1]];
    }
    if (view === 'week') {
      const days = weekDays(cursor);
      return [days[0], days[6]];
    }
    const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
    return [first, addDays(first, 45)];
  }, [view, cursor]);

  useEffect(() => {
    onRequestRange(range[0], range[1]);
  }, [range, onRequestRange]);

  const shift = (dir) => {
    setCursor(c => view === 'week' ? addDays(c, dir * 7) : new Date(c.getFullYear(), c.getMonth() + dir, 1));
  };

  const label = view === 'week'
    ? `${weekDays(cursor)[0].toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} – ${weekDays(cursor)[6].toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}`
    : monthLabel(cursor);

  const selectedEvents = eventsOn(events, selected);
  const agendaDays = useMemo(() => {
    const map = new Map();
    for (const e of events) {
      const key = ymd(e.date);
      if (!map.has(key)) map.set(key, { date: startOfDay(e.date), events: [] });
      map.get(key).events.push(e);
    }
    return [...map.values()].sort((a, b) => a.date - b.date);
  }, [events]);

  return (
    <>
      <div className="ap-section-head">
        <div>
          <h2 className="ap-section-title">Calendar</h2>
          <p className="ap-section-sub">Your exams, school events, tasks, goal deadlines and planned sessions in one view.</p>
        </div>
        <button type="button" className="btn btn-primary btn-sm" onClick={onNewTask}><Icon name="plus" size={14} /> Add task</button>
      </div>

      <div className="ap-card">
        <div className="ap-cal-toolbar">
          <div className="ap-cal-cursor">
            <div className="ap-cal-nav">
              <button type="button" className="ap-icon-btn" onClick={() => shift(-1)} aria-label="Previous"><Icon name="chevronLeft" size={16} /></button>
              <button type="button" className="ap-icon-btn" onClick={() => shift(1)} aria-label="Next"><Icon name="chevronRight" size={16} /></button>
            </div>
            <div className="ap-cal-month">{label}</div>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setCursor(today); setSelected(today); }}>Today</button>
          </div>
          <div className="ap-viewtabs">
            {VIEWS.map(v => (
              <button key={v.key} type="button" className={`ap-viewtab${view === v.key ? ' active' : ''}`} onClick={() => setView(v.key)}>{v.label}</button>
            ))}
          </div>
        </div>

        {loading && <Spinner label="Loading your calendar…" />}

        {!loading && view === 'month' && (
          <>
            <div className="ap-cal-grid">
              {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(d => <div key={d} className="ap-cal-dow">{d}</div>)}
              {monthMatrix(cursor).map(day => {
                const dayEvents = eventsOn(events, day);
                const inMonth = day.getMonth() === cursor.getMonth();
                return (
                  <button
                    key={ymd(day)}
                    type="button"
                    className={`ap-cal-cell${inMonth ? '' : ' out'}${sameDay(day, today) ? ' today' : ''}${sameDay(day, selected) ? ' selected' : ''}`}
                    onClick={() => setSelected(day)}
                  >
                    <span className="ap-cal-daynum">{day.getDate()}</span>
                    {dayEvents.slice(0, 3).map(e => <Chip key={e.id} event={e} />)}
                    {dayEvents.length > 3 && <span className="ap-cal-more">+{dayEvents.length - 3} more</span>}
                  </button>
                );
              })}
            </div>
          </>
        )}

        {!loading && view === 'week' && (
          <div className="ap-cal-week">
            {weekDays(cursor).map(day => {
              const dayEvents = eventsOn(events, day);
              return (
                <div key={ymd(day)} className={`ap-cal-weekcol${sameDay(day, today) ? ' today' : ''}`}>
                  <div className="ap-cal-weekhead">
                    <b>{day.getDate()}</b>
                    <span>{day.toLocaleDateString(undefined, { weekday: 'short' })}</span>
                  </div>
                  {dayEvents.length === 0 && <span className="ap-cal-more">—</span>}
                  {dayEvents.map(e => <Chip key={e.id} event={e} onClick={() => setSelected(day)} />)}
                </div>
              );
            })}
          </div>
        )}

        {!loading && view === 'agenda' && (
          <>
            {agendaDays.length === 0 && <SectionEmpty icon="calendar" title="Nothing scheduled" hint="Try another month, or add a task." />}
            <div className="flex flex-col gap-4">
              {agendaDays.map(group => (
                <div key={ymd(group.date)}>
                  <div className="ap-section-sub" style={{ fontWeight: 700, color: 'var(--text-main)', marginBottom: 8 }}>
                    {sameDay(group.date, today) ? 'Today · ' : ''}{fmtDate(group.date)}
                  </div>
                  <div className="ap-day-detail">
                    {group.events.map(e => {
                      const meta = EVENT_META[e.kind] || EVENT_META.task;
                      return (
                        <div key={e.id} className="ap-day-detail-item" style={{ '--ap-kind': kindColor(e.kind) }}>
                          <Icon name={meta.icon} size={18} />
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontWeight: 650, fontSize: 13.5 }}>{e.title}</div>
                            <div className="ap-meta">
                              <span>{meta.label}</span>
                              {e.subject && <span>{e.subject}</span>}
                              {e.time && <span><Icon name="clock" size={13} /> {e.time}</span>}
                              {e.location && <span><Icon name="building" size={13} /> {e.location}</span>}
                              {meta.official && <span className="ap-pill ap-pill-muted">Official</span>}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}

        <div className="ap-legend">
          {KIND_ORDER.map(kind => (
            <span key={kind} className="ap-legend-item">
              <span className="ap-legend-swatch" style={{ '--ap-kind': kindColor(kind) }} />
              {EVENT_META[kind].label}
            </span>
          ))}
        </div>
      </div>

      <div className="ap-card">
        <div className="ap-card-head">
          <h3 className="ap-card-title"><Icon name="calendar" size={17} /> {sameDay(selected, today) ? 'Today' : fmtDate(selected)}</h3>
        </div>
        {selectedEvents.length === 0 && <SectionEmpty icon="calendar" title="Nothing on this day" hint="Pick another day on the calendar." />}
        <div className="ap-day-detail">
          {selectedEvents.map(e => {
            const meta = EVENT_META[e.kind] || EVENT_META.task;
            return (
              <div key={e.id} className="ap-day-detail-item" style={{ '--ap-kind': kindColor(e.kind) }}>
                <Icon name={meta.icon} size={18} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 650, fontSize: 13.5 }}>{e.title}</div>
                  <div className="ap-meta">
                    <span>{meta.label}</span>
                    {e.subject && <span>{e.subject}</span>}
                    {e.time && <span><Icon name="clock" size={13} /> {e.time}</span>}
                    {e.portion && <span>{e.portion}</span>}
                    {e.durationMinutes && <span>{e.durationMinutes} min</span>}
                    {e.planTitle && <span><Icon name="bookOpen" size={13} /> {e.planTitle}</span>}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}
