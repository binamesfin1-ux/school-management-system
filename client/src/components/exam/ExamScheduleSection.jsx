import { useEffect, useMemo, useState } from 'react';
import Icon from '../Icon';
import { EmptyState, ErrorState, Spinner } from '../ui/States';
import ScheduleTable from './ScheduleTable';
import ScheduleCalendar from './ScheduleCalendar';
import ScheduleUpcoming from './ScheduleUpcoming';
import ScheduleDrawer from './ScheduleDrawer';
import {
  scheduleDayKey, dayKeyFromDate, isUpcoming,
  detectConflicts, sortRows
} from './timetableUtils';

// UI preferences only — never schedule data. Remembered per tab session so
// flipping to Available Exams and back keeps the student's chosen view.
function usePref(key, initial) {
  const [value, setValue] = useState(() => {
    try { return sessionStorage.getItem(key) || initial; } catch { return initial; }
  });
  useEffect(() => {
    try { sessionStorage.setItem(key, value); } catch { /* storage unavailable */ }
  }, [key, value]);
  return [value, setValue];
}

const norm = (s) => String(s || '').toLowerCase().trim();

// Best-effort link from a scheduled paper to an online exam the student may act
// on. An exact title match wins; failing that, a matching subject. No match
// simply means the timetable row has no start/result action.
function matchExam(row, exams) {
  const title = norm(row.title);
  const subject = norm(row.subject);
  const byTitle = exams.find(i => norm(i.exam?.title) === title);
  if (byTitle) return byTitle;
  if (!subject) return null;
  // Fall back to subject only when it is unambiguous, so a paper is never wired
  // to the wrong online exam just because two share a subject.
  const bySubject = exams.filter(i => norm(i.exam?.subjectName) === subject);
  return bySubject.length === 1 ? bySubject[0] : null;
}

const FILTERS = [
  { key: 'all', label: 'All exams' },
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'today', label: 'Today' },
  { key: 'week', label: 'This week' },
  { key: 'completed', label: 'Completed' }
];

export default function ExamScheduleSection({ schedule = [], meta = {}, exams = [], now, loading, error, onRetry }) {
  const [view, setView] = usePref('examCenter.view', 'list');
  const [sort, setSort] = usePref('examCenter.sort', 'date');
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [subject, setSubject] = useState('all');
  const [selected, setSelected] = useState(null);

  const todayKey = dayKeyFromDate(new Date(now));
  const endOfWeek = useMemo(() => {
    const d = new Date(now);
    const dow = d.getDay();
    d.setDate(d.getDate() + (dow === 0 ? 0 : 7 - dow));
    return dayKeyFromDate(d);
  }, [now]);

  const subjects = useMemo(
    () => [...new Set(schedule.map(r => r.subject).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [schedule]
  );
  const conflicts = useMemo(() => detectConflicts(schedule), [schedule]);

  const counts = useMemo(() => ({
    all: schedule.length,
    upcoming: schedule.filter(r => isUpcoming(r, now)).length,
    today: schedule.filter(r => scheduleDayKey(r) === todayKey).length,
    week: schedule.filter(r => { const k = scheduleDayKey(r); return k >= todayKey && k <= endOfWeek; }).length,
    completed: schedule.filter(r => !isUpcoming(r, now)).length
  }), [schedule, now, todayKey, endOfWeek]);

  const rows = useMemo(() => {
    const query = norm(search);
    const filtered = schedule.filter((row) => {
      if (subject !== 'all' && (row.subject || 'General') !== subject) return false;
      const key = scheduleDayKey(row);
      if (filter === 'upcoming' && !isUpcoming(row, now)) return false;
      if (filter === 'today' && key !== todayKey) return false;
      if (filter === 'week' && !(key >= todayKey && key <= endOfWeek)) return false;
      if (filter === 'completed' && isUpcoming(row, now)) return false;
      if (!query) return true;
      return [row.title, row.subject, row.room, row.portionStart, row.portionEnd, row.notes]
        .some((v) => norm(v).includes(query));
    });
    return sortRows(filtered, sort, now);
  }, [schedule, search, subject, filter, sort, now, todayKey, endOfWeek]);

  const activeFilter = filter !== 'all' || subject !== 'all' || search.trim() !== '';
  const clearFilters = () => { setFilter('all'); setSubject('all'); setSearch(''); };

  if (loading && schedule.length === 0) {
    return <div className="glass panel"><Spinner label="Loading your exam timetable…" /></div>;
  }
  if (error && schedule.length === 0) {
    return (
      <div className="glass panel">
        <ErrorState title="We couldn't load your exam schedule" message={error} onRetry={onRetry} />
      </div>
    );
  }
  if (schedule.length === 0) {
    return (
      <div className="glass card">
        <EmptyState
          icon="calendar"
          title="No exams scheduled yet"
          hint="Examinations scheduled by your school will appear here automatically — you never need to add them yourself."
        />
      </div>
    );
  }

  const conflictRows = conflicts.size;
  const selectedConflicts = selected ? (conflicts.get(String(selected._id)) || []) : [];
  const matchedItem = selected ? matchExam(selected, exams) : null;

  return (
    <section className="exam-section" aria-label="Exam timetable">
      <div className="exam-schedule-toolbar">
        <div className="exam-search">
          <Icon name="search" size={15} />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by exam or subject…"
            aria-label="Search exams"
          />
          {search && (
            <button type="button" className="exam-search-clear" onClick={() => setSearch('')} aria-label="Clear search">
              <Icon name="x" size={14} />
            </button>
          )}
        </div>

        {subjects.length > 1 && (
          <select className="exam-select" value={subject} onChange={(e) => setSubject(e.target.value)} aria-label="Filter by subject">
            <option value="all">All subjects</option>
            {subjects.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        )}

        <select className="exam-select" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort exams">
          <option value="date">Sort: Nearest first</option>
          <option value="startTime">Sort: Start time</option>
          <option value="subject">Sort: Subject</option>
          <option value="status">Sort: Status</option>
        </select>

        <div className="exam-view-switch" role="tablist" aria-label="Timetable view">
          <button type="button" role="tab" aria-selected={view === 'list'} className={`exam-view-btn${view === 'list' ? ' is-active' : ''}`} onClick={() => setView('list')}>
            <Icon name="clipboardList" size={14} /> List
          </button>
          <button type="button" role="tab" aria-selected={view === 'calendar'} className={`exam-view-btn${view === 'calendar' ? ' is-active' : ''}`} onClick={() => setView('calendar')}>
            <Icon name="calendar" size={14} /> Calendar
          </button>
          <button type="button" role="tab" aria-selected={view === 'upcoming'} className={`exam-view-btn${view === 'upcoming' ? ' is-active' : ''}`} onClick={() => setView('upcoming')}>
            <Icon name="clock" size={14} /> Upcoming
          </button>
        </div>
      </div>

      <div className="exam-chip-row">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            className={`exam-chip-btn${filter === f.key ? ' is-active' : ''}`}
            onClick={() => setFilter(f.key)}
            aria-pressed={filter === f.key}
          >
            {f.label} {counts[f.key] > 0 && <span style={{ opacity: .7 }}>{counts[f.key]}</span>}
          </button>
        ))}
        {activeFilter && (
          <button type="button" className="exam-chip-btn" onClick={clearFilters}>
            <Icon name="x" size={12} /> Clear filters
          </button>
        )}
      </div>

      {conflictRows > 0 && (
        <div className="exam-conflict-note" role="note">
          <Icon name="alertTriangle" size={16} />
          <span>
            <strong>Schedule overlap detected.</strong> {conflictRows === 1 ? 'One examination' : `${conflictRows} examinations`}{' '}
            overlap with another paper. The school sets the timetable — contact the academic office if a clash needs clarifying.
          </span>
        </div>
      )}

      {rows.length === 0 ? (
        <div className="glass card">
          <EmptyState
            icon="search"
            title="No exams match your filters"
            hint="Try a different search, subject or time filter."
            action={<button type="button" className="btn btn-outline btn-sm" onClick={clearFilters}>Clear filters</button>}
          />
        </div>
      ) : view === 'calendar' ? (
        <ScheduleCalendar rows={rows} now={now} onSelect={setSelected} />
      ) : view === 'upcoming' ? (
        <ScheduleUpcoming rows={rows} now={now} conflicts={conflicts} onSelect={setSelected} />
      ) : (
        <ScheduleTable rows={rows} now={now} conflicts={conflicts} onSelect={setSelected} />
      )}

      <ScheduleDrawer
        row={selected}
        now={now}
        conflictTitles={selectedConflicts}
        matchedItem={matchedItem}
        section={meta.student?.section}
        onClose={() => setSelected(null)}
      />
    </section>
  );
}
