import { useState, useEffect, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import api from '../../api';
import Icon from '../../components/Icon';
import ExamScheduleSection from '../../components/exam/ExamScheduleSection';
import { isUpcoming, scheduleDayKey, dayKeyFromDate } from '../../components/exam/timetableUtils';
import '../../components/exam/exam.css';
import '../pages.css';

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

function ExamStat({ label, value, foot, icon, tone }) {
  return (
    <article className={`exam-stat ${tone || ''}`}>
      <div className="exam-stat-head">
        <span className="exam-stat-label">{label}</span>
        <span className="exam-stat-icon"><Icon name={icon} size={16} /></span>
      </div>
      <strong className="exam-stat-value">{value}</strong>
      {foot && <span className="exam-stat-foot">{foot}</span>}
    </article>
  );
}

export default function Timetable() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [day, setDay] = useState(0);
  const tab = searchParams.get('tab') === 'exam' ? 'exam' : 'week';
  const setTab = (next) => {
    if (next === 'exam') setSearchParams({ tab: 'exam' }, { replace: true });
    else setSearchParams({}, { replace: true });
  };

  const [schedule, setSchedule] = useState([]);
  const [scheduleMeta, setScheduleMeta] = useState({});
  const [exams, setExams] = useState([]);
  const [scheduleLoading, setScheduleLoading] = useState(false);
  const [scheduleError, setScheduleError] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    api.get('/features/timetable')
      .then((res) => setData(res.data))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  // The exam-day timetable comes from the schedule the academic coordinator
  // publishes, and the online exam list is fetched alongside it so a scheduled
  // paper can offer its Start/Result action. Both are read-only.
  useEffect(() => {
    if (tab !== 'exam') return undefined;
    let alive = true;
    setScheduleLoading(true);
    api.get('/student/exam-schedule')
      .then((res) => {
        if (!alive) return;
        setSchedule(res.data.schedule || []);
        setScheduleMeta(res.data.meta || {});
        setScheduleError('');
      })
      .catch((err) => { if (alive) setScheduleError(err?.response?.data?.error || 'We couldn\'t load your exam schedule.'); })
      .finally(() => { if (alive) setScheduleLoading(false); });
    api.get('/exams/available')
      .then((res) => { if (alive) setExams(res.data.exams || []); })
      .catch(() => { if (alive) setExams([]); });
    return () => { alive = false; };
  }, [tab, reloadKey]);

  useEffect(() => {
    if (tab !== 'exam') return undefined;
    const id = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(id);
  }, [tab]);

  const derived = useMemo(() => {
    const todayKey = dayKeyFromDate(new Date(now));
    const d = new Date(now);
    const dow = d.getDay();
    d.setDate(d.getDate() + (dow === 0 ? 0 : 7 - dow));
    const endOfWeek = dayKeyFromDate(d);
    return {
      upcoming: schedule.filter(r => isUpcoming(r, now)).length,
      today: schedule.filter(r => scheduleDayKey(r) === todayKey).length,
      week: schedule.filter(r => { const k = scheduleDayKey(r); return k >= todayKey && k <= endOfWeek; }).length,
      total: schedule.length
    };
  }, [schedule, now]);

  if (loading) return <div className="page fade-in"><div className="spinner" /></div>;

  const { grid = {}, days = [], periods = [] } = data || {};
  const currentDay = grid[day] || [];
  const periodNumbers = periods.length ? periods : [1, 2, 3, 4, 5, 6, 7, 8];

  const colors = {};
  currentDay.forEach(e => { if (e.subjectName && !colors[e.subjectName]) colors[e.subjectName] = colorFor(e.subjectName); });

  const student = scheduleMeta.student;

  return (
    <div className="page fade-in">
      <h2 className="page-title">My Timetable</h2>

      <div className="filters" style={{ marginBottom: 16 }}>
        <button className={`btn btn-sm ${tab === 'week' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setTab('week')}>Weekly Classes</button>
        <button className={`btn btn-sm ${tab === 'exam' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setTab('exam')}>
          Exam Schedule{schedule.length > 0 ? ` (${schedule.length})` : ''}
        </button>
      </div>

      {tab === 'exam' ? (
        <>
          <header className="exam-hero" style={{ marginBottom: 16 }}>
            <div className="exam-hero-main">
              <span className="exam-eyebrow"><span className="exam-eyebrow-dot" /> Exam schedule</span>
              <h1 className="exam-title">Exam Timetable</h1>
              <p className="exam-subtitle">Every examination your school has scheduled, in list, calendar and upcoming views.</p>
            </div>
            <div className="exam-hero-aside">
              <div className="exam-hero-context">
                {scheduleMeta.academicYear?.name && (
                  <span className="exam-chip"><Icon name="grad" size={13} /> {scheduleMeta.academicYear.name}</span>
                )}
                {scheduleMeta.semester?.name && (
                  <span className="exam-chip"><Icon name="calendar" size={13} /> {scheduleMeta.semester.name}</span>
                )}
                {student && (
                  <span className="exam-chip">
                    <Icon name="user" size={13} /> Grade {student.grade}{student.section ? ` · Section ${student.section}` : ''}
                  </span>
                )}
                {scheduleMeta.lastUpdated && (
                  <span className="exam-chip is-muted">
                    <Icon name="refresh" size={13} />
                    Updated {new Date(scheduleMeta.lastUpdated).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}
                  </span>
                )}
              </div>
            </div>
          </header>

          <div className={`exam-stat-grid${scheduleLoading ? ' is-updating' : ''}`}>
            <ExamStat label="Upcoming exams" value={derived.upcoming} tone="exam-tone-blue" icon="calendar" foot="Papers still ahead" />
            <ExamStat label="Today's exams" value={derived.today} tone="exam-tone-green" icon="clock" foot={derived.today === 0 ? 'None scheduled today' : 'Happening today'} />
            <ExamStat label="This week" value={derived.week} tone="exam-tone-amber" icon="activity" foot="Papers in the current week" />
            <ExamStat label="Scheduled" value={derived.total} tone="exam-tone-gray" icon="clipboardList" foot="Published by your school" />
          </div>

          {scheduleError && schedule.length > 0 && (
            <div className="exam-banner is-danger" role="alert" style={{ marginTop: 16 }}>
              <span className="exam-banner-icon"><Icon name="alertCircle" size={16} /></span>
              <span className="exam-banner-body">Could not refresh the timetable. Showing the last loaded schedule. {scheduleError}</span>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setReloadKey(k => k + 1)}>Retry</button>
            </div>
          )}

          <div style={{ marginTop: 16 }}>
            <ExamScheduleSection
              schedule={schedule}
              meta={scheduleMeta}
              exams={exams}
              now={now}
              loading={scheduleLoading}
              error={scheduleError}
              onRetry={() => setReloadKey(k => k + 1)}
            />
          </div>
        </>
      ) : (
        <>
          <div className="filters" style={{ marginBottom: 16 }}>
            {days.map((d, i) => (
              <button key={d} className={`btn btn-sm ${day === i ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setDay(i)}>{d}</button>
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
                    <tr><th>Period</th><th>Subject</th><th>Teacher</th></tr>
                  </thead>
                  <tbody>
                    {periodNumbers.map((p) => {
                      const entry = currentDay.find(e => e.period === p);
                      const subj = entry ? (entry.subjectName || 'Subject') : null;
                      const pal = subj ? (colors[subj] || ['#475569', '#64748b']) : null;
                      return (
                        <tr key={p}>
                          <td style={{ fontWeight: 700 }}>P{p}</td>
                          <td>
                            {entry && subj && pal ? (
                              <span
                                style={{
                                  display: 'inline-block', padding: '6px 14px', borderRadius: 8,
                                  color: '#fff', fontWeight: 600, fontSize: 13,
                                  background: `linear-gradient(135deg, ${pal[0]}, ${pal[1]})`
                                }}
                              >
                                {subj}
                              </span>
                            ) : '—'}
                          </td>
                          <td>{entry ? (entry.teacherName || '—') : '—'}</td>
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
    </div>
  );
}
