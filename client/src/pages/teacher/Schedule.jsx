import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import api from '../../api';
import Icon from '../../components/Icon';
import { Spinner, ErrorState } from '../../components/ui/States';
import {
  colorForSubject, currentDayNumber, minutesOf, nowMinutes, todayName
} from './teacherUtils';
import './teacher.css';

const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function dayNumberFor(name) {
  const index = DAY_NAMES.indexOf(name);
  return index >= 0 ? index + 1 : null;
}

function ScheduleEntry({ entry, compact = false }) {
  const color = colorForSubject(entry.subjectName);
  return (
    <div className={`tw-lesson${compact ? ' is-compact' : ''}`} style={{ '--lesson-color': color[0], '--lesson-soft': `${color[0]}1f` }}>
      <div className="tw-lesson-subject">{entry.subjectName || 'Lesson'}</div>
      <div className="tw-lesson-meta">{entry.classLabel || `Grade ${entry.gradeLevel || ''}`}</div>
      {entry.room && <div className="tw-lesson-room"><Icon name="pin" size={12} /> {entry.room}</div>}
    </div>
  );
}

export default function TeacherSchedule() {
  const { session } = useAuth();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [view, setView] = useState('week');
  const [selectedDay, setSelectedDay] = useState(currentDayNumber());

  const load = () => {
    if (!session?.admin_id) {
      setError('This account has no teaching profile.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    api.get(`/admin/timetable/teacher/${encodeURIComponent(session.admin_id)}`)
      .then((res) => setData(res.data))
      .catch((err) => setError(err.response?.data?.error || 'Failed to load your timetable.'))
      .finally(() => setLoading(false));
  };

  useEffect(load, [session?.admin_id]);

  const entries = data?.entries || [];
  const config = data?.config || {};
  const summary = data?.summary || {};

  const days = useMemo(() => {
    const configured = (config.days || []).map(dayNumberFor).filter(Boolean);
    const fromEntries = [...new Set(entries.map((entry) => Number(entry.day)))].filter(Boolean);
    const numbers = [...new Set([...configured, ...fromEntries])].sort((a, b) => a - b);
    return (numbers.length ? numbers : [1, 2, 3, 4, 5]).map((number) => ({
      number,
      name: DAY_NAMES[number - 1]
    }));
  }, [config.days, entries]);

  const periods = useMemo(() => {
    const configured = (config.periods || [])
      .filter((period) => period.kind === 'lesson' && Number.isInteger(Number(period.number)))
      .map((period) => ({
        number: Number(period.number),
        label: period.label || `Period ${period.number}`,
        startTime: period.startTime || '',
        endTime: period.endTime || ''
      }));
    if (configured.length) return configured;
    const numbers = [...new Set(entries.map((entry) => Number(entry.period)))].filter(Boolean).sort((a, b) => a - b);
    return (numbers.length ? numbers : [1, 2, 3, 4, 5, 6, 7, 8]).map((number) => ({
      number, label: `Period ${number}`, startTime: '', endTime: ''
    }));
  }, [config.periods, entries]);

  const entriesByDay = useMemo(() => {
    const map = new Map();
    days.forEach((day) => map.set(day.number, []));
    entries.forEach((entry) => {
      const list = map.get(Number(entry.day));
      if (list) list.push(entry);
    });
    map.forEach((list) => list.sort((a, b) => Number(a.period) - Number(b.period)));
    return map;
  }, [days, entries]);

  const subjectLoad = useMemo(() => {
    const counts = new Map();
    entries.forEach((entry) => {
      const key = entry.subjectName || 'Lesson';
      counts.set(key, (counts.get(key) || 0) + 1);
    });
    return [...counts.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
  }, [entries]);

  const rooms = useMemo(() => [...new Set(entries.map((entry) => entry.room).filter(Boolean))], [entries]);
  const activeDay = days.find((day) => day.number === selectedDay) || days[0];
  const dayEntries = activeDay ? (entriesByDay.get(activeDay.number) || []) : [];
  const freeToday = Math.max(0, periods.length - dayEntries.length);
  const totalFree = Math.max(0, periods.length * days.length - entries.length);
  const now = nowMinutes();
  const liveEntry = dayEntries.find((entry) => {
    const start = minutesOf(entry.startTime);
    const end = minutesOf(entry.endTime);
    return start != null && end != null && start <= now && now < end;
  });
  const nextEntry = dayEntries.find((entry) => {
    const start = minutesOf(entry.startTime);
    return start != null && start > now;
  });

  if (loading) return <div className="page"><Spinner label="Loading your timetable…" /></div>;
  if (error) return <div className="page"><ErrorState title="Could not load your timetable" message={error} onRetry={load} /></div>;
  if (!data) return null;

  const noLessons = entries.length === 0;

  return (
    <div className="page fade-in tw-page tw-print">
      <header className="tw-page-head">
        <div>
          <div className="tw-eyebrow">{data.context?.academicYearName || 'Teaching workspace'}</div>
          <h1 className="tw-page-title">My schedule</h1>
          <p className="tw-page-sub">
            {data.teacher?.name || session?.full_name || 'Teacher'} · {todayName()}
          </p>
        </div>
        <div className="tw-head-actions">
          <div className="tw-segment" role="group" aria-label="Schedule view">
            <button type="button" className={view === 'day' ? 'is-active' : ''} onClick={() => setView('day')}>Day</button>
            <button type="button" className={view === 'week' ? 'is-active' : ''} onClick={() => setView('week')}>Week</button>
          </div>
          <button type="button" className="btn btn-outline" onClick={() => window.print()}>
            <Icon name="print" size={16} /> Print
          </button>
        </div>
      </header>

      {noLessons ? (
        <section className="tw-card glass">
          <div className="tw-empty">
            <Icon name="calendarOff" size={30} />
            <strong>No lessons on your timetable yet</strong>
            <span>Your coordinator sets lessons on the class timetable. Once published, they appear here automatically.</span>
          </div>
        </section>
      ) : (
        <>
          <div className="tw-stat-grid tw-stat-grid-compact">
            <div className="stat-card glass tw-stat" style={{ '--stat-accent': 'var(--primary)' }}>
              <span className="stat-icon"><Icon name="calendar" size={20} /></span>
              <div className="stat-value" style={{ color: 'var(--primary)' }}>{summary.scheduledPeriods ?? entries.length}</div>
              <div className="stat-label">Weekly periods</div>
            </div>
            <div className="stat-card glass tw-stat" style={{ '--stat-accent': 'var(--accent)' }}>
              <span className="stat-icon"><Icon name="clock" size={20} /></span>
              <div className="stat-value" style={{ color: 'var(--accent)' }}>{summary.teachingHours ?? '—'}</div>
              <div className="stat-label">Teaching hours</div>
            </div>
            <div className="stat-card glass tw-stat" style={{ '--stat-accent': 'var(--secondary)' }}>
              <span className="stat-icon"><Icon name="users" size={20} /></span>
              <div className="stat-value" style={{ color: 'var(--secondary)' }}>{summary.classes ?? new Set(entries.map((entry) => entry.classLabel)).size}</div>
              <div className="stat-label">Classes</div>
            </div>
            <div className="stat-card glass tw-stat" style={{ '--stat-accent': 'var(--amber)' }}>
              <span className="stat-icon"><Icon name="clock" size={20} /></span>
              <div className="stat-value" style={{ color: 'var(--amber)' }}>{totalFree}</div>
              <div className="stat-label">Free periods this week</div>
            </div>
          </div>

          {(liveEntry || nextEntry) && (
            <div className="tw-now-strip">
              <span className={`tw-now-dot${liveEntry ? ' is-live' : ''}`} />
              <div>
                <div className="tw-now-label">{liveEntry ? 'Happening now' : 'Next lesson today'}</div>
                <strong>{(liveEntry || nextEntry).subjectName || 'Lesson'}</strong>
                <span>
                  {(liveEntry || nextEntry).startTime || `P${(liveEntry || nextEntry).period}`}
                  {(liveEntry || nextEntry).endTime ? `–${(liveEntry || nextEntry).endTime}` : ''}
                  {' · '}{(liveEntry || nextEntry).classLabel || `Grade ${(liveEntry || nextEntry).gradeLevel || ''}`}
                  {(liveEntry || nextEntry).room ? ` · ${(liveEntry || nextEntry).room}` : ''}
                </span>
              </div>
            </div>
          )}

          {view === 'day' ? (
            <>
              <div className="tw-day-tabs" role="tablist" aria-label="School days">
                {days.map((day) => (
                  <button
                    key={day.number}
                    type="button"
                    role="tab"
                    aria-selected={activeDay?.number === day.number}
                    className={activeDay?.number === day.number ? 'is-active' : ''}
                    onClick={() => setSelectedDay(day.number)}
                  >
                    <span>{day.name.slice(0, 3)}</span>
                    <small>{entriesByDay.get(day.number)?.length || 0}</small>
                  </button>
                ))}
              </div>

              <section className="tw-card glass">
                <div className="tw-card-head">
                  <div>
                    <div className="tw-card-title"><Icon name="calendar" size={17} /> {activeDay?.name}</div>
                    <div className="tw-card-note">{dayEntries.length} lesson{dayEntries.length === 1 ? '' : 's'} · {freeToday} free period{freeToday === 1 ? '' : 's'}</div>
                  </div>
                </div>

                <div className="tw-day-grid">
                  {periods.map((period) => {
                    const entry = dayEntries.find((row) => Number(row.period) === period.number);
                    const start = period.startTime;
                    const end = period.endTime;
                    const isNow = minutesOf(start) != null && minutesOf(end) != null
                      && minutesOf(start) <= now && now < minutesOf(end);
                    return (
                      <div key={period.number} className={`tw-period-row${entry ? '' : ' is-free'}${isNow ? ' is-live' : ''}`}>
                        <div className="tw-period-time">
                          <strong>{start || `P${period.number}`}</strong>
                          <span>{end || period.label}</span>
                        </div>
                        <div className="tw-period-body">
                          {entry ? <ScheduleEntry entry={entry} /> : (
                            <div className="tw-free-slot">
                              <Icon name="coffee" size={16} />
                              <span>Free period</span>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            </>
          ) : (
            <section className="tw-card glass">
              <div className="tw-card-head">
                <div>
                  <div className="tw-card-title"><Icon name="table" size={17} /> Weekly timetable</div>
                  <div className="tw-card-note">{entries.length} lessons across {days.length} school days</div>
                </div>
              </div>
              <div className="tw-schedule-scroll">
                <table className="tw-schedule-table">
                  <thead>
                    <tr>
                      <th className="tw-schedule-period">Period</th>
                      {days.map((day) => (
                        <th key={day.number} className={day.number === currentDayNumber() ? 'is-today' : ''}>
                          {day.name}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {periods.map((period) => (
                      <tr key={period.number}>
                        <th className="tw-schedule-period">
                          <strong>{period.startTime || `P${period.number}`}</strong>
                          {period.endTime && <span>{period.endTime}</span>}
                        </th>
                        {days.map((day) => {
                          const entry = (entriesByDay.get(day.number) || []).find((row) => Number(row.period) === period.number);
                          return (
                            <td key={day.number} className={day.number === currentDayNumber() ? 'is-today' : ''}>
                              {entry ? <ScheduleEntry entry={entry} compact /> : <span className="tw-free-dash">—</span>}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          <div className="tw-grid tw-grid-split">
            <section className="tw-card glass">
              <div className="tw-card-head">
                <div className="tw-card-title"><Icon name="bookOpen" size={17} /> Subject load</div>
              </div>
              {subjectLoad.length ? (
                <div className="tw-load-list">
                  {subjectLoad.map((row) => (
                    <div key={row.name} className="tw-bar-row">
                      <div className="tw-bar-label"><span>{row.name}</span><strong>{row.count}</strong></div>
                      <div className="tw-bar"><i style={{ width: `${Math.max(4, (row.count / subjectLoad[0].count) * 100)}%` }} /></div>
                    </div>
                  ))}
                </div>
              ) : <div className="tw-muted">No lessons yet.</div>}
            </section>

            <section className="tw-card glass">
              <div className="tw-card-head">
                <div className="tw-card-title"><Icon name="building" size={17} /> Rooms & notes</div>
              </div>
              <div className="tw-room-list">
                {rooms.length ? rooms.map((room) => (
                  <span key={room} className="tw-room-chip"><Icon name="pin" size={14} /> {room}</span>
                )) : <div className="tw-muted">No room is set on your lessons.</div>}
              </div>
              {data.issues?.length ? (
                <div className="tw-issue-note">
                  <Icon name="alertTriangle" size={16} />
                  {data.issues.length} timetable issue{data.issues.length === 1 ? '' : 's'} affect your lessons. Ask your coordinator to review them.
                </div>
              ) : (
                <div className="tw-ok-note"><Icon name="checkCircle" size={16} /> No timetable conflicts on your lessons.</div>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
