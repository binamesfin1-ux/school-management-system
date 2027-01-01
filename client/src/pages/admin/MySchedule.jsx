import { useState, useEffect } from 'react';
import api from '../../api';
import '../pages.css';

// The teacher's own daily schedule. It reads the class timetables the students
// already see and keeps only the slots that belong to the signed-in teacher, so
// a teacher never has to open another class's timetable to find their next
// lesson. Days follow the shell's week order (Monday first).

const PALETTE = [
  ['#6366f1', '#818cf8'],
  ['#0ea5e9', '#38bdf8'],
  ['#10b981', '#34d399'],
  ['#f59e0b', '#fbbf24'],
  ['#ec4899', '#f472b6'],
  ['#8b5cf6', '#a78bfa'],
  ['#ef4444', '#f87171'],
  ['#14b8a6', '#2dd4bf'],
  ['#f97316', '#fb923c'],
  ['#22d3ee', '#67e8f9'],
  ['#84cc16', '#a3e635'],
  ['#e879f9', '#f0abfc']
];

function colorFor(label) {
  const key = (label || '').trim().toLowerCase();
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return PALETTE[hash % PALETTE.length];
}

// JS getDay(): 0 = Sunday. The schedule week runs Monday..Sunday, so Sunday
// folds onto index 6 instead of 0.
function todayIndex() {
  const d = new Date().getDay();
  return d === 0 ? 6 : d - 1;
}

export default function MySchedule() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [day, setDay] = useState(todayIndex());
  const [view, setView] = useState('day');

  useEffect(() => {
    api.get('/features/timetable/mine')
      .then((res) => setData(res.data))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <div className="page fade-in"><div className="spinner" /></div>;

  const { grid = {}, days = [], periods = [], teacher = '' } = data || {};
  const currentDay = grid[day] || [];
  const periodNumbers = periods.length ? periods : [1, 2, 3, 4, 5, 6, 7, 8];

  const colors = {};
  (grid[day] || []).forEach(e => { if (e.subjectName && !colors[e.subjectName]) colors[e.subjectName] = colorFor(e.subjectName); });

  const hasAny = Object.values(grid).some(list => list && list.length);

  return (
    <div className="page fade-in">
      <div className="page-head">
        <h2 className="page-title" style={{ marginBottom: 0 }}>My Schedule</h2>
      </div>
      <p className="text-muted" style={{ marginTop: 4, marginBottom: 16 }}>
        {teacher ? `${teacher} - ` : ''}Your daily classes, taken from the class timetables.
      </p>

      {!hasAny ? (
        <div className="glass panel empty">
          No classes are assigned to you on the timetable yet. Your coordinator sets these on the class timetable.
        </div>
      ) : (
        <>
          <div className="filters" style={{ marginBottom: 16 }}>
            <button className={`btn btn-sm ${view === 'day' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setView('day')}>Daily</button>
            <button className={`btn btn-sm ${view === 'week' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setView('week')}>Weekly</button>
          </div>

          {view === 'week' ? (
            <div className="glass panel">
              <div className="panel-title">Weekly Schedule</div>
              <div style={{ overflowX: 'auto', marginTop: 12 }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Period</th>
                      {days.map((d) => <th key={d}>{d.slice(0, 3)}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {periodNumbers.map((p) => (
                      <tr key={p}>
                        <td style={{ fontWeight: 700 }}>P{p}</td>
                        {days.map((d, di) => {
                          const entry = (grid[di] || []).find(e => e.period === p);
                          if (!entry) return <td key={d}><span className="text-muted">-</span></td>;
                          const pal = colorFor(entry.subjectName);
                          return (
                            <td key={d}>
                              <div style={{ fontWeight: 600, fontSize: 12.5, color: pal[0] }}>{entry.subjectName || 'Class'}</div>
                              <div className="text-muted" style={{ fontSize: 11 }}>
                                Gr {entry.gradeLevel}{entry.section ? entry.section : ''}
                                {entry.room ? ` - ${entry.room}` : ''}
                              </div>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <>
              <div className="filters" style={{ marginBottom: 16, flexWrap: 'wrap' }}>
                {days.map((d, i) => (
                  <button key={d} className={`btn btn-sm ${day === i ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setDay(i)}>
                    {d}{i === todayIndex() ? ' (today)' : ''}
                  </button>
                ))}
              </div>

              <div className="glass panel">
                <div className="panel-title">{days[day]} Schedule</div>
                {currentDay.length === 0 ? (
                  <div className="empty">No classes scheduled for {days[day]}.</div>
                ) : (
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr><th>Period</th><th>Subject</th><th>Class</th><th>Room</th></tr>
                      </thead>
                      <tbody>
                        {periodNumbers.map((p) => {
                          const entry = currentDay.find(e => e.period === p);
                          const pal = entry && entry.subjectName ? colorFor(entry.subjectName) : null;
                          return (
                            <tr key={p}>
                              <td style={{ fontWeight: 700 }}>P{p}</td>
                              <td>
                                {entry && entry.subjectName && pal ? (
                                  <span style={{
                                    display: 'inline-block', padding: '6px 14px', borderRadius: 8,
                                    color: '#fff', fontWeight: 600, fontSize: 13,
                                    background: `linear-gradient(135deg, ${pal[0]}, ${pal[1]})`
                                  }}>
                                    {entry.subjectName}
                                  </span>
                                ) : '-'}
                              </td>
                              <td>{entry ? `Grade ${entry.gradeLevel}${entry.section ? ` ${entry.section}` : ''}` : '-'}</td>
                              <td>{entry ? (entry.room || '-') : '-'}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
                {Object.keys(colors).length > 0 && (
                  <div className="tt-legend" style={{ marginTop: 12 }}>
                    {Object.entries(colors).map(([name, pal]) => (
                      <div key={name} className="tt-legend-item">
                        <span className="tt-swatch" style={{ background: pal[0] }} />
                        {name}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
