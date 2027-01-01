import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import api from '../../api';
import ExamActionButton from '../../components/ExamActionButton';
import { ProgressLine } from '../../components/charts';
import { examAvailability, examAction } from '../../utils/exam';
import { EmptyState, Spinner } from '../../components/ui/States';
import Icon from '../../components/Icon';
import '../pages.css';
import '../../components/charts.css';

// The dashboard is the landing page every portal opens on, so it pulls the
// highlights from the other student pages: the exam timetable (upcoming exams),
// released results (progress line), the school calendar (events), attendance
// and the account's own stat sheet. Each card deep-links to its page.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const MEAL_META = {
  breakfast: { label: 'Breakfast', icon: 'coffee' },
  lunch: { label: 'Lunch', icon: 'utensils' },
  dinner: { label: 'Dinner', icon: 'utensils' },
};

// What a student actually needs: the meal being served now, or the next one up
// once the current one has closed — never the whole day's list.
function nextMealInfo(meals) {
  if (!meals || !Array.isArray(meals.today)) return null;
  const toMin = (s) => {
    const [h, m] = String(s || '').split(':').map(Number);
    return (Number(h) || 0) * 60 + (Number(m) || 0);
  };
  if (meals.currentMeal) {
    const meal = meals.today.find((x) => x.mealType === meals.currentMeal);
    return { mealType: meals.currentMeal, meal, state: 'now' };
  }
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const upcoming = meals.today
    .filter((x) => toMin((x.window && x.window.from) || x.servedFrom) > nowMin)
    .sort((a, b) => toMin((a.window && a.window.from) || a.servedFrom) - toMin((b.window && b.window.from) || b.servedFrom));
  if (upcoming.length) return { mealType: upcoming[0].mealType, meal: upcoming[0], state: 'next' };
  const nextDow = meals.dayOfWeek >= 7 ? 1 : meals.dayOfWeek + 1;
  const tomorrow = (meals.week || []).find((w) => w.dayOfWeek === nextDow && w.mealType === 'breakfast');
  return {
    mealType: 'breakfast',
    meal: tomorrow || { window: meals.windows && meals.windows.breakfast, items: [] },
    state: 'tomorrow'
  };
}

const QUICK_LINKS = [
  { to: '/student/timetable', label: 'Timetable', icon: 'calendar' },
  { to: '/student/exams', label: 'Exams', icon: 'clipboardList' },
  { to: '/student/report-card', label: 'Report Card', icon: 'fileText' },
  { to: '/student/attendance', label: 'Attendance', icon: 'checkCircle' },
  { to: '/student/learning', label: 'Learning', icon: 'bookOpen' },
  { to: '/student/calendar', label: 'Events', icon: 'star' },
  { to: '/student/academic-planner', label: 'Academic Planner', icon: 'trend' },
  { to: '/student/behavior', label: 'Behavior', icon: 'activity' },
  { to: '/student/analytics', label: 'My Analytics', icon: 'poll' },
];

// Events `date` is a plain YYYY-MM-DD string; ExamSchedule `date` is a real Date.
function badgeParts(input) {
  if (input == null) return { day: '', mon: '' };
  if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}/.test(input)) {
    const [, m, d] = input.split('-').map(Number);
    return { day: String(d).padStart(2, '0'), mon: MONTHS[(m || 1) - 1] || '' };
  }
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) return { day: '', mon: '' };
  return { day: String(d.getDate()).padStart(2, '0'), mon: MONTHS[d.getMonth()] || '' };
}

function shortLabel(p) {
  const base = p.subjectName || p.title || 'Exam';
  return base.length > 10 ? `${base.slice(0, 9)}…` : base;
}

export default function Dashboard() {
  useAuth();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [meals, setMeals] = useState(null);

  useEffect(() => {
    api.get('/student/dashboard')
      .then((res) => setData(res.data))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    api.get('/meals/mine')
      .then((res) => setMeals(res.data))
      .catch(() => {});
  }, []);

  if (loading) return <div className="page"><Spinner /></div>;
  if (!data) return <div className="page"><EmptyState icon="alertTriangle" title="Failed to load dashboard." hint="Check that the server is running, then try again." /></div>;

  const {
    student, passMark, subjectRows, overallAvg, eesAvg,
    status, classRank, allRecorded, exams, unreadWarnings, hasEES,
    upcomingExams, examProgress, events, attendance
  } = data;

  const grade = student.grade || student.year_level || '';
  const firstName = student.first_name || 'Student';
  const initials = `${(student.first_name || '')[0] || ''}${(student.last_name || '')[0] || ''}`.toUpperCase();
  const statusClass = status === 'Passed' || status === 'Promoted' ? 'tag-green' : (status === 'Failed' ? 'tag-red' : 'tag-amber');

  // Chart series: only released papers with a definitive percentage count.
  const series = (examProgress || [])
    .filter(p => p.pct != null)
    .map((p) => ({
      key: String(p.sessionId),
      label: shortLabel(p),
      value: p.pct,
      title: p.title,
      subjectName: p.subjectName,
      date: p.date,
      score: p.score,
      maxMarks: p.maxMarks
    }));
  const firstScore = series.length ? series[0].value : null;
  const bestScore = series.length ? Math.max(...series.map(s => s.value)) : null;
  const lastScore = series.length ? series[series.length - 1].value : null;
  const avgScore = series.length ? series.reduce((a, s) => a + s.value, 0) / series.length : null;

  // Exams the student can act on right now (start / resume / view result).
  const actionable = (exams || []).filter(item =>
    item.session || item.exam.status === 'active' || item.exam.status === 'pending'
  );

  // ---- Academic results roll-up ----
  const resultRows = subjectRows || [];
  const recordedCount = resultRows.filter(r => r.evaluated != null).length;
  const passCount = resultRows.filter(r => r.status === 'Pass').length;
  // "Decisive" subjects are the ones that decide pass/fail (grades 11-12).
  const showDecisive = Number(grade) >= 11 && hasEES;
  const toneFor = (v) => v == null ? 'var(--text-muted)' : (Number(v) >= passMark ? 'var(--success)' : 'var(--danger)');

  const today = new Date().toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });

  return (
    <div className="page fade-in">

      {/* ---------- Hero ---------- */}
      <header className="sd-hero">
        <div className="sd-hero-left">
          {student.profile_image ? (
            <img className="sd-avatar" src={student.profile_image} alt="" />
          ) : (
            <div className="sd-avatar">{initials}</div>
          )}
          <div>
            <div className="sd-hero-greeting">Welcome back, {firstName}</div>
            <div className="sd-hero-meta">
              Grade {grade}{student.section ? ` · Section ${student.section}` : ''}
              {student.stream ? ` · ${student.stream}` : ''} · ID {student.student_id || student._id}
            </div>
          </div>
        </div>
        <div className="sd-hero-right">
          <span className="sd-date-chip"><Icon name="calendar" size={16} /> {today}</span>
          <span className={`tag ${statusClass}`}>{status || 'Pending'}</span>
        </div>
      </header>

      {unreadWarnings && unreadWarnings.length > 0 && (
        <div className="glass card sd-warn" style={{ borderColor: 'var(--danger)' }}>
          <div className="flex items-center gap-2 mb-2" style={{ color: 'var(--danger)', fontWeight: 700, fontSize: 15 }}>
            <Icon name="alertTriangle" size={16} /> Warnings ({unreadWarnings.length})
          </div>
          {unreadWarnings.map((w, i) => (
            <div key={i} style={{ fontSize: 13, padding: '6px 0', borderBottom: '1px solid rgba(239,68,68,.15)' }}>
              {w.message || w.text || w}
            </div>
          ))}
        </div>
      )}

      {/* ---------- Stat row ---------- */}
      <div className="stat-cards">
        <div className="stat-card glass">
          <span className="stat-icon" style={{ '--stat-accent': 'var(--secondary)' }}><Icon name="trend" /></span>
          <div className="stat-value" style={{ color: 'var(--secondary)' }}>{overallAvg != null ? Number(overallAvg).toFixed(1) : '—'}</div>
          <div className="stat-label">Total Average</div>
        </div>
        <div className="stat-card glass">
          <span className="stat-icon" style={{ '--stat-accent': 'var(--primary)' }}><Icon name="trophy" /></span>
          <div className="stat-value" style={{ color: 'var(--primary)' }}>{classRank || '—'}</div>
          <div className="stat-label">Class Rank</div>
        </div>
        <div className="stat-card glass">
          <span className="stat-icon" style={{ '--stat-accent': 'var(--accent)' }}><Icon name="clipboardList" /></span>
          <div className="stat-value" style={{ color: 'var(--accent)' }}>{examProgress ? examProgress.length : 0}</div>
          <div className="stat-label">Exams Taken</div>
        </div>
        <div className="stat-card glass">
          <span className="stat-icon" style={{ '--stat-accent': '#f59e0b' }}><Icon name="checkCircle" /></span>
          <div className="stat-value" style={{ color: '#f59e0b' }}>{attendance && attendance.rate != null ? `${attendance.rate}%` : '—'}</div>
          <div className="stat-label">Attendance</div>
        </div>
      </div>

      {/* ---------- Overview grid ---------- */}
      <div className="sd-grid respons-grid" style={{ gridTemplateColumns: '1.05fr 1.35fr 1.05fr' }}>

        {/* Upcoming exams (from the timetable for this grade) */}
        <section className="sd-card">
          <div className="sd-card-head">
            <div className="sd-card-title"><Icon name="clock" /> Upcoming Exams</div>
            <Link to="/student/timetable" className="sd-card-link">Full schedule →</Link>
          </div>
          {(!upcomingExams || upcomingExams.length === 0) ? (
            <div className="empty">
              <Icon name="calendar" size={26} className="empty-icon" />
              <div className="empty-title">No exams scheduled</div>
              <div className="empty-hint">Your coordinator hasn't added any papers for your grade yet.</div>
            </div>
          ) : (
            <div className="sd-list">
              {upcomingExams.slice(0, 4).map((e) => {
                const { day, mon } = badgeParts(e.date);
                return (
                  <div key={e._id} className="sd-item">
                    <div className="sd-date-badge">
                      <div className="sd-day">{day}</div>
                      <div className="sd-mon">{mon}</div>
                    </div>
                    <div className="sd-item-main">
                      <div className="sd-item-title">{e.subject ? e.subject : e.title}</div>
                      <div className="sd-item-sub">
                        {e.title && e.subject ? `${e.title} · ` : ''}
                        {e.startTime ? `${e.startTime}${e.endTime ? ` – ${e.endTime}` : ''}` : ''}
                        {e.room ? ` · ${e.room}` : ''}
                      </div>
                    </div>
                  </div>
                );
              })}
              {upcomingExams.length > 4 && (
                <Link to="/student/timetable" className="text-muted" style={{ fontSize: 12, textAlign: 'center' }}>
                  View all {upcomingExams.length} scheduled exams
                </Link>
              )}
            </div>
          )}
        </section>

        {/* Exam progress line chart — one point per released exam result. */}
        <section className="sd-card">
          <div className="sd-card-head">
            <div className="sd-card-title"><Icon name="trend" /> Exam Progress</div>
            {series.length >= 2 && (
              <span className={`tag ${lastScore - firstScore >= 0 ? 'tag-green' : 'tag-red'}`}>
                {lastScore - firstScore >= 0 ? 'Improving' : 'Dropping'}
                {lastScore != null ? ` · last ${lastScore}%` : ''}
              </span>
            )}
          </div>
          <div className="sd-chart">
            <ProgressLine
              series={series}
              reference={passMark}
              suffix="%"
              height={230}
            />
          </div>
          {series.length > 0 && (
            <div className="sd-progress-metrics">
              <div className="sd-progress-metric">
                <span>Latest</span>
                <strong style={{ color: lastScore != null && lastScore >= passMark ? 'var(--success)' : 'var(--danger)' }}>
                  {lastScore != null ? `${lastScore}%` : '—'}
                </strong>
              </div>
              <div className="sd-progress-metric">
                <span>Best</span>
                <strong>{bestScore != null ? `${bestScore}%` : '—'}</strong>
              </div>
              <div className="sd-progress-metric">
                <span>Average</span>
                <strong>{avgScore != null ? `${avgScore.toFixed(1)}%` : '—'}</strong>
              </div>
              <div className="sd-progress-metric">
                <span>Pass mark</span>
                <strong>{passMark != null ? `${passMark}%` : '—'}</strong>
              </div>
            </div>
          )}
          <div className="sd-legend">
            <span><span className="sd-swatch-line" /> Score</span>
            <span><span className="sd-swatch-dash" /> Pass ({passMark}%)</span>
            <span><span className="sd-dot sd-dot-pass" /> Passed</span>
            <span><span className="sd-dot sd-dot-fail" /> Below pass</span>
          </div>
        </section>

        {/* Upcoming events */}
        <section className="sd-card">
          <div className="sd-card-head">
            <div className="sd-card-title"><Icon name="star" /> Upcoming Events</div>
            <Link to="/student/calendar" className="sd-card-link">Calendar →</Link>
          </div>
          {(!events || events.length === 0) ? (
            <div className="empty">
              <Icon name="calendar" size={26} className="empty-icon" />
              <div className="empty-title">No upcoming events</div>
              <div className="empty-hint">New school events will show up here.</div>
            </div>
          ) : (
            <div className="sd-list">
              {events.slice(0, 4).map((e) => {
                const { day, mon } = badgeParts(e.date);
                return (
                  <div key={e._id} className="sd-item">
                    <div className="sd-date-badge">
                      <div className="sd-day">{day}</div>
                      <div className="sd-mon">{mon}</div>
                    </div>
                    <div className="sd-item-main">
                      <div className="sd-item-title">{e.title}</div>
                      <div className="sd-item-sub">
                        {e.time ? `${e.time}` : ''}{e.location ? ` · ${e.location}` : ''}
                      </div>
                    </div>
                    <span className="tag tag-blue sd-item-tag">{e.category || 'general'}</span>
                  </div>
                );
              })}
              <Link to="/student/calendar" className="text-muted" style={{ fontSize: 12, textAlign: 'center' }}>
                View all events
              </Link>
            </div>
          )}
        </section>
      </div>

      {/* ---------- Meals ---------- */}
      {meals && (() => {
        const info = nextMealInfo(meals);
        if (!info) return null;
        const meta = MEAL_META[info.mealType] || { label: info.mealType, icon: 'utensils' };
        const slot = info.meal || {};
        const from = (slot.window && slot.window.from) || slot.servedFrom;
        const to = (slot.window && slot.window.to) || slot.servedUntil;
        const servedAt = info.state === 'now' && meals.served ? meals.served[info.mealType] : null;
        const heading = info.state === 'now'
          ? 'Serving now'
          : info.state === 'tomorrow' ? 'Up first tomorrow' : 'Up next';
        return (
          <section className="glass card sd-meals" style={{ marginBottom: 24 }}>
            <div className="sd-section-title">
              <h2>Meals</h2>
              <span>{servedAt ? "You've been served today" : 'The cafeteria is closed between meals'}</span>
            </div>

            <div className={`sd-meal-next ${info.state === 'now' ? 'now' : ''}`}>
              <div className="sd-meal-next-icon"><Icon name={meta.icon} size={24} /></div>
              <div className="sd-meal-next-main">
                <div className="sd-meal-next-top">
                  <span className={`tag ${info.state === 'now' ? 'tag-green' : 'tag-blue'}`}>{heading}</span>
                  <span className="sd-meal-next-name">{meta.label}{info.state === 'tomorrow' ? ' · tomorrow' : ''}</span>
                </div>
                <div className="sd-meal-window"><Icon name="clock" size={12} /> {from} – {to}</div>
                {slot.items && slot.items.length ? (
                  <div className="sd-meal-items">{slot.items.join(', ')}</div>
                ) : (
                  <div className="sd-meal-items text-muted">{slot.planned === undefined || slot.planned ? 'Menu to be confirmed' : 'No menu set'}</div>
                )}
              </div>
              {servedAt && <span className="tag tag-green sd-meal-next-served">Served</span>}
            </div>
          </section>
        );
      })()}

      {/* ---------- Exam quick actions ---------- */}
      {actionable.length > 0 && (
        <section className="glass card" style={{ marginBottom: 20 }}>
          <div className="sd-card-title" style={{ marginBottom: 4 }}><Icon name="zap" /> Open Now</div>
          <div className="sd-strip-note">Papers you can start, resume or review right now.</div>
          <div className="sd-actions">
            {actionable.slice(0, 6).map((item) => {
              const action = examAction(item);
              return (
                <div key={item.exam._id} className="sd-action-card">
                  <div className="flex justify-between items-center gap-2" style={{ flexWrap: 'wrap' }}>
                    <div className="sd-item-title" style={{ fontSize: 13.5 }}>{item.exam.title}</div>
                    <span className={`tag ${item.exam.status === 'active' ? 'tag-green' : item.exam.status === 'closed' ? 'tag-red' : 'tag-amber'}`}>
                      {action.label}
                    </span>
                  </div>
                  <div className="text-muted" style={{ fontSize: 12 }}>{examAvailability(item)}</div>
                  <ExamActionButton item={item} />
                </div>
              );
            })}
            {exams.length > actionable.length && (
              <Link to="/student/exams" className="sd-action-card" style={{ alignItems: 'center', justifyContent: 'center', textAlign: 'center', color: 'var(--primary)', fontWeight: 700 }}>
                See all exams →
              </Link>
            )}
          </div>
        </section>
      )}

      {/* ---------- Academic results ---------- */}
      <section className="glass card" style={{ marginBottom: 24 }}>
        <div className="sd-card-head" style={{ marginBottom: 12 }}>
          <div className="sd-card-title"><Icon name="award" /> Academic Results</div>
          <Link to="/student/report-card" className="sd-card-link">Report card →</Link>
        </div>
        <div className="sd-results-sub">
          <span>Semester scores for grade {grade}</span>
          <span className="sd-results-chip">Pass mark {passMark}%</span>
          {showDecisive && (
            <span className="sd-results-chip hot" title="Subjects that decide your pass or fail status">
              <Icon name="star" size={12} /> Decisive subjects decide pass / fail
            </span>
          )}
        </div>

        {!allRecorded && (
          <div className="sd-mark-warn">
            <Icon name="alertTriangle" size={15} /> Some marks have not been recorded yet. Results may be incomplete.
          </div>
        )}

        <div className="sd-result-summary">
          <div className="sd-result-metric">
            <span className="sd-result-metric-label">Overall average</span>
            <strong style={{ color: toneFor(overallAvg) }}>{overallAvg != null ? `${overallAvg}%` : '—'}</strong>
          </div>
          {showDecisive && (
            <div className="sd-result-metric">
              <span className="sd-result-metric-label">Decisive average</span>
              <strong style={{ color: toneFor(eesAvg) }}>{eesAvg != null ? `${eesAvg}%` : '—'}</strong>
            </div>
          )}
          <div className="sd-result-metric">
            <span className="sd-result-metric-label">Subjects passed</span>
            <strong>{passCount}<small>/{recordedCount}</small></strong>
          </div>
          <div className="sd-result-metric">
            <span className="sd-result-metric-label">Class rank</span>
            <strong>{classRank || '—'}</strong>
          </div>
          <div className="sd-result-metric">
            <span className="sd-result-metric-label">Pass / Fail status</span>
            <span className={`tag ${statusClass}`} style={{ alignSelf: 'flex-start' }}>{status || 'Pending'}</span>
          </div>
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Subject</th>
                <th>Sem 1</th>
                <th>Sem 2</th>
                <th>Overall Year</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {resultRows.map((row, i) => {
                const s1 = row.sem1 != null ? Number(row.sem1).toFixed(2) : null;
                const s2 = row.sem2 != null ? Number(row.sem2).toFixed(2) : null;
                const ovNum = row.evaluated != null ? Number(row.evaluated) : null;
                const passed = row.status === 'Pass';
                const failed = row.status === 'Fail';
                const statusLabel = passed ? 'Pass' : failed ? 'Fail' : 'Not graded';
                const statusCls = passed ? 'tag-green' : failed ? 'tag-red' : 'tag-gray';
                const ovColor = ovNum == null ? 'var(--text-faint)' : (ovNum >= passMark ? 'var(--success)' : 'var(--danger)');
                return (
                  <tr key={i}>
                    <td>
                      <div className="sd-subj">
                        <span className="sd-subj-name">{row.subject?.name || row.subject}</span>
                        {showDecisive && row.isEes && <span className="sd-subj-flag" title="Determines your pass / fail">Decisive</span>}
                      </div>
                    </td>
                    <td className={`sd-score${s1 == null ? ' na' : ''}`}>{s1 ?? '—'}</td>
                    <td className={`sd-score${s2 == null ? ' na' : ''}`}>{s2 ?? '—'}</td>
                    <td>
                      <div className="sd-overall">
                        <span className="sd-overall-val" style={{ color: ovColor }}>{ovNum != null ? ovNum.toFixed(2) : '—'}</span>
                        {ovNum != null && (
                          <span className="sd-overall-bar">
                            <i style={{ width: `${Math.max(0, Math.min(100, ovNum))}%`, background: ovColor }} />
                          </span>
                        )}
                      </div>
                    </td>
                    <td><span className={`tag ${statusCls}`}>{statusLabel}</span></td>
                  </tr>
                );
              })}
              {resultRows.length === 0 && (
                <tr><td colSpan={5} className="text-center text-muted">No results available.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* ---------- Quick links ---------- */}
      <div className="sd-card-title" style={{ marginBottom: 12 }}><Icon name="menuBars" size={16} /> Explore</div>
      <div className="sd-quick">
        {QUICK_LINKS.map((q) => (
          <Link key={q.to} to={q.to} className="sd-quick-link">
            <Icon name={q.icon} size={17} />
            {q.label}
          </Link>
        ))}
      </div>
    </div>
  );
}