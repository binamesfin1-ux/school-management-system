import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useRoleFlags } from '../../utils/portal';
import api from '../../api';
import Icon from '../../components/Icon';
import { Spinner, ErrorState } from '../../components/ui/States';
import {
  colorForSubject, currentDayNumber, formatDate, formatDateRange, formatDateTime,
  initialsOf, minutesOf, nowMinutes, todayName
} from './teacherUtils';
import './teacher.css';

const QUICK_ACTIONS = [
  { to: 'my-schedule', label: 'My schedule', icon: 'clock' },
  { to: 'marks-entry', label: 'Enter marks', icon: 'clipboardList' },
  { to: 'assignments', label: 'New assignment', icon: 'fileText' },
  { to: 'exams', label: 'Exam centre', icon: 'presentation' },
  { to: 'absence', label: 'Request leave', icon: 'calendarOff' },
  { to: 'ai-tools', label: 'AI teaching tools', icon: 'bot' }
];

function StatCard({ icon, label, value, tone, hint }) {
  return (
    <div className="stat-card glass tw-stat" style={{ '--stat-accent': tone }}>
      <span className="stat-icon"><Icon name={icon} size={20} /></span>
      <div className="stat-value" style={{ color: tone }}>{value}</div>
      <div className="stat-label">{label}</div>
      {hint && <div className="tw-stat-hint">{hint}</div>}
    </div>
  );
}

function CardHead({ icon, title, note, to, linkLabel }) {
  return (
    <div className="tw-card-head">
      <div>
        <div className="tw-card-title"><Icon name={icon} size={17} /> {title}</div>
        {note && <div className="tw-card-note">{note}</div>}
      </div>
      {to && <Link className="tw-link" to={to}>{linkLabel || 'Open'} <Icon name="chevronRight" size={14} /></Link>}
    </div>
  );
}

function DayTimeline({ entries, loading }) {
  if (loading) return <Spinner label="Loading today's timetable…" />;
  if (!entries.length) {
    return (
      <div className="tw-empty">
        <Icon name="calendarOff" size={26} />
        <strong>No lessons scheduled today</strong>
        <span>Your timetable is clear. Use the time for planning or grading.</span>
      </div>
    );
  }
  const now = nowMinutes();
  return (
    <div className="tw-timeline">
      {entries.map((entry) => {
        const start = minutesOf(entry.startTime);
        const end = minutesOf(entry.endTime);
        const live = start != null && end != null && start <= now && now < end;
        const done = end != null && now >= end;
        const color = colorForSubject(entry.subjectName);
        return (
          <div key={entry.id || `${entry.day}-${entry.period}`} className={`tw-timeline-row${live ? ' is-live' : ''}${done ? ' is-done' : ''}`}>
            <div className="tw-timeline-time">
              <strong>{entry.startTime || `P${entry.period}`}</strong>
              <span>{entry.endTime || ''}</span>
            </div>
            <span className="tw-timeline-dot" style={{ background: color[0] }} />
            <div className="tw-timeline-main">
              <div className="tw-timeline-subject">{entry.subjectName || 'Lesson'}</div>
              <div className="tw-timeline-meta">
                {entry.classLabel || `Grade ${entry.gradeLevel || ''}`}{entry.room ? ` · ${entry.room}` : ''}
              </div>
            </div>
            {live && <span className="tag tag-green">Now</span>}
            {!live && !done && <span className="tag">P{entry.period}</span>}
          </div>
        );
      })}
    </div>
  );
}

function GradingQueue({ overview, base }) {
  const rows = overview.gradingQueue || [];
  if (!rows.length) {
    return (
      <div className="tw-empty">
        <Icon name="checkCircle" size={26} />
        <strong>Nothing waiting to be graded</strong>
        <span>Submissions that need a score or feedback will appear here.</span>
      </div>
    );
  }
  return (
    <div className="tw-list">
      {rows.map((row) => (
        <Link key={row.id} className="tw-list-row" to={`${base}/assignments`}>
          <span className="tw-list-icon"><Icon name="fileText" size={17} /></span>
          <span className="tw-list-main">
            <strong>{row.title}</strong>
            <small>{row.subjectName || 'General'}{row.gradeLevel ? ` · Grade ${row.gradeLevel}` : ''}{row.dueDate ? ` · due ${formatDate(row.dueDate)}` : ''}</small>
          </span>
          <span className="tag tag-amber">{row.pending} to grade</span>
        </Link>
      ))}
    </div>
  );
}

function ApprovalQueue({ overview, base }) {
  const rows = overview.pendingAbsence || [];
  if (!rows.length) {
    return (
      <div className="tw-empty">
        <Icon name="inbox" size={26} />
        <strong>No leave requests waiting</strong>
        <span>Requests from your homeroom class will appear here.</span>
      </div>
    );
  }
  return (
    <div className="tw-list">
      {rows.map((row) => (
        <Link key={row.id} className="tw-list-row" to={`${base}/absence`}>
          <span className="tw-avatar">{initialsOf(row.studentName)}</span>
          <span className="tw-list-main">
            <strong>{row.studentName}</strong>
            <small>{row.requestTypeLabel} · {formatDateRange(row.fromDate, row.toDate)}</small>
          </span>
          <span className="tag tag-amber">Decide</span>
        </Link>
      ))}
    </div>
  );
}

function UpcomingExams({ overview, base }) {
  const rows = overview.upcomingExams || [];
  if (!rows.length) {
    return (
      <div className="tw-empty">
        <Icon name="presentation" size={26} />
        <strong>No exams scheduled</strong>
        <span>Exams you create or teach will appear here.</span>
      </div>
    );
  }
  return (
    <div className="tw-list">
      {rows.map((row) => (
        <Link key={row.id} className="tw-list-row" to={`${base}/exams`}>
          <span className="tw-list-icon"><Icon name="presentation" size={17} /></span>
          <span className="tw-list-main">
            <strong>{row.title}</strong>
            <small>{row.subjectName || 'No subject'} · Grade {row.gradeLevel} · {formatDateTime(row.scheduledStart)}</small>
          </span>
          <span className="tag tag-blue">Upcoming</span>
        </Link>
      ))}
    </div>
  );
}

function MyLeave({ overview, base }) {
  const rows = overview.myLeave || [];
  if (!rows.length) {
    return (
      <div className="tw-empty">
        <Icon name="calendarOff" size={26} />
        <strong>No leave requests yet</strong>
        <span>Ask for leave or explain an absence from the Leave & Absence page.</span>
        <Link className="btn btn-outline btn-sm" to={`${base}/absence`}>Request leave</Link>
      </div>
    );
  }
  return (
    <div className="tw-list">
      {rows.map((row) => (
        <Link key={row.id} className="tw-list-row" to={`${base}/absence`}>
          <span className="tw-list-main">
            <strong>{row.requestTypeLabel}</strong>
            <small>{formatDateRange(row.fromDate, row.toDate)}</small>
          </span>
          <span className={`tag ${row.status === 'approved' ? 'tag-green' : row.status === 'rejected' ? 'tag-red' : 'tag-amber'}`}>
            {row.status === 'pending_approval' ? 'Pending' : row.status}
          </span>
        </Link>
      ))}
    </div>
  );
}

function Performance({ overview, base }) {
  const performance = overview.performance || {};
  const subjects = performance.subjectAverages || [];
  const top = performance.topStudents || [];
  if (!subjects.length && !top.length) {
    return (
      <div className="tw-empty">
        <Icon name="trend" size={26} />
        <strong>Performance appears after marks are recorded</strong>
        <span>Once your classes have marks, subject averages and top students show here.</span>
      </div>
    );
  }
  return (
    <div className="tw-performance">
      <div>
        <div className="tw-mini-title">Subject averages</div>
        {subjects.length ? subjects.map((subject, index) => (
          <div key={`${subject.name}-${index}`} className="tw-bar-row">
            <div className="tw-bar-label"><span>{subject.name}</span><strong>{subject.average}%</strong></div>
            <div className="tw-bar"><i style={{ width: `${Math.max(2, subject.average)}%` }} /></div>
          </div>
        )) : <div className="tw-muted">No subject marks yet.</div>}
      </div>
      <div>
        <div className="tw-mini-title">Top students</div>
        {top.length ? top.map((student, index) => (
          <Link key={student.studentId} to={`${base}/student-marks/${student.studentId}`} className="tw-rank-row">
            <span className="tw-rank">{index + 1}</span>
            <span className="tw-list-main"><strong>{student.name}</strong><small>{student.classLabel}</small></span>
            <strong className="tw-rank-score">{student.average}%</strong>
          </Link>
        )) : <div className="tw-muted">No ranked students yet.</div>}
      </div>
    </div>
  );
}

function Classes({ overview }) {
  const rows = overview.classes || [];
  if (!rows.length) {
    return (
      <div className="tw-empty">
        <Icon name="users" size={26} />
        <strong>No classes assigned yet</strong>
        <span>Your coordinator sets class assignments and the timetable.</span>
      </div>
    );
  }
  return (
    <div className="tw-class-grid">
      {rows.map((row) => (
        <div key={row.key} className="tw-class-card">
          <div className="tw-class-icon"><Icon name={row.isHomeroom ? 'usersRound' : 'bookOpen'} size={18} /></div>
          <div>
            <div className="tw-class-label">{row.label}</div>
            <div className="tw-class-meta">{row.studentCount} student{row.studentCount === 1 ? '' : 's'}</div>
          </div>
          {row.isHomeroom && <span className="tag tag-green">Homeroom</span>}
        </div>
      ))}
    </div>
  );
}

export default function TeacherDashboard() {
  const { session } = useAuth();
  const { base } = useRoleFlags();
  const [overview, setOverview] = useState(null);
  const [schedule, setSchedule] = useState(null);
  const [loading, setLoading] = useState(true);
  const [scheduleLoading, setScheduleLoading] = useState(true);
  const [error, setError] = useState('');

  const loadOverview = () => {
    setLoading(true);
    setError('');
    api.get('/admin/teacher-dashboard')
      .then((res) => setOverview(res.data))
      .catch((err) => setError(err.response?.data?.error || 'Failed to load your overview.'))
      .finally(() => setLoading(false));
  };

  useEffect(loadOverview, []);

  useEffect(() => {
    if (!session?.admin_id) {
      setScheduleLoading(false);
      return;
    }
    api.get(`/admin/timetable/teacher/${encodeURIComponent(session.admin_id)}`)
      .then((res) => setSchedule(res.data))
      .catch(() => {})
      .finally(() => setScheduleLoading(false));
  }, [session?.admin_id]);

  if (loading) return <div className="page"><Spinner label="Loading your workspace…" /></div>;
  if (error) {
    return (
      <div className="page">
        <ErrorState title="Could not load your overview" message={error} onRetry={loadOverview} />
      </div>
    );
  }
  if (!overview) return null;

  const stats = overview.stats || {};
  const profile = overview.profile || {};
  const name = session?.full_name || profile.name || 'Teacher';
  const dayNumber = currentDayNumber();
  const todayEntries = (schedule?.entries || overview.today?.entries || [])
    .filter((entry) => Number(entry.day) === dayNumber);
  const nextEntry = todayEntries.find((entry) => {
    const start = minutesOf(entry.startTime);
    return start == null || start >= nowMinutes();
  }) || todayEntries[0] || null;
  const summary = schedule?.summary || {};
  const homeRoom = profile.homeroom;

  return (
    <div className="page fade-in tw-page">
      <header className="tw-hero">
        <div className="tw-hero-main">
          <div className="tw-avatar tw-avatar-lg">{initialsOf(name)}</div>
          <div>
            <div className="tw-eyebrow">{overview.academicYear || 'Teaching workspace'}</div>
            <h1 className="tw-hero-title">Welcome back, {name.split(' ')[0]}</h1>
            <div className="tw-hero-meta">
              <span className={`tag ${profile.role === 'homeroom_teacher' ? 'tag-green' : 'tag-blue'}`}>
                {profile.role === 'homeroom_teacher' ? 'Homeroom teacher' : 'Subject teacher'}
              </span>
              {homeRoom && <span>{homeRoom.label}</span>}
              {!homeRoom && <span>{stats.subjects || 0} subject{stats.subjects === 1 ? '' : 's'} assigned</span>}
              <span>{todayName()}</span>
            </div>
          </div>
        </div>
        <div className="tw-hero-side">
          {nextEntry ? (
            <div className="tw-next-class">
              <span className="tw-next-label">Next lesson</span>
              <strong>{nextEntry.subjectName || 'Lesson'}</strong>
              <span>{nextEntry.startTime || `P${nextEntry.period}`}{nextEntry.endTime ? `–${nextEntry.endTime}` : ''} · {nextEntry.classLabel || `Grade ${nextEntry.gradeLevel || ''}`}{nextEntry.room ? ` · ${nextEntry.room}` : ''}</span>
            </div>
          ) : (
            <div className="tw-next-class is-empty">
              <span className="tw-next-label">Today</span>
              <strong>No lesson left</strong>
              <span>Your afternoon is free for planning.</span>
            </div>
          )}
          <Link className="btn btn-primary" to={`${base}/my-schedule`}>
            <Icon name="calendar" size={16} /> Full timetable
          </Link>
        </div>
      </header>

      <nav className="tw-quick" aria-label="Teacher quick actions">
        {QUICK_ACTIONS.map((action) => (
          <Link key={action.to} className="tw-quick-link" to={`${base}/${action.to}`}>
            <Icon name={action.icon} size={18} />
            <span>{action.label}</span>
          </Link>
        ))}
      </nav>

      <div className="tw-stat-grid">
        <StatCard icon="users" label="My students" value={stats.students ?? 0} tone="var(--primary)" hint={`${stats.classes ?? 0} class${stats.classes === 1 ? '' : 'es'}`} />
        <StatCard icon="book" label="Subjects" value={stats.subjects ?? 0} tone="var(--secondary)" />
        <StatCard icon="checkCircle" label="Marks recorded" value={stats.marks ?? 0} tone="var(--accent)" />
        <StatCard icon="fileText" label="To grade" value={stats.grading ?? 0} tone="var(--amber)" hint={`${stats.draftAssignments ?? 0} draft assignment${stats.draftAssignments === 1 ? '' : 's'}`} />
        <StatCard icon="calendarOff" label="Leave approvals" value={stats.pendingApprovals ?? 0} tone="var(--danger)" hint={`${stats.myOpenLeave ?? 0} of my requests open`} />
        <StatCard icon="presentation" label="Exams" value={stats.exams ?? 0} tone="var(--secondary)" hint={`${stats.upcomingExams ?? 0} upcoming · ${stats.liveExams ?? 0} live`} />
        <StatCard icon="clock" label="Weekly periods" value={summary.scheduledPeriods ?? '—'} tone="var(--primary)" hint={summary.teachingHours ? `${summary.teachingHours} teaching hours` : 'From your timetable'} />
        <StatCard icon="trophy" label="Classes" value={stats.classes ?? 0} tone="var(--accent)" hint={homeRoom ? `Homeroom ${homeRoom.label}` : 'Assigned classes'} />
      </div>

      <div className="tw-grid tw-grid-split">
        <section className="tw-card glass">
          <CardHead icon="clock" title="Today at a glance" note={`${todayEntries.length} lesson${todayEntries.length === 1 ? '' : 's'} · ${todayName()}`} to={`${base}/my-schedule`} linkLabel="Week view" />
          <DayTimeline entries={todayEntries} loading={scheduleLoading} />
        </section>

        <section className="tw-card glass">
          <CardHead icon="checkCircle" title="Grading queue" note={stats.grading ? `${stats.grading} submission${stats.grading === 1 ? '' : 's'} waiting` : 'All caught up'} to={`${base}/assignments`} />
          <GradingQueue overview={overview} base={base} />
        </section>

        <section className="tw-card glass">
          <CardHead icon="calendarOff" title="Leave decisions" note={stats.pendingApprovals ? 'Waiting on you' : 'Inbox clear'} to={`${base}/absence`} />
          <ApprovalQueue overview={overview} base={base} />
        </section>

        <section className="tw-card glass">
          <CardHead icon="presentation" title="Upcoming exams" note="Scheduled papers" to={`${base}/exams`} />
          <UpcomingExams overview={overview} base={base} />
        </section>

        <section className="tw-card glass">
          <CardHead icon="calendar" title="My leave requests" note="Your own history" to={`${base}/absence`} />
          <MyLeave overview={overview} base={base} />
        </section>

        <section className="tw-card glass">
          <CardHead icon="trend" title="Class performance" note={`${overview.performance?.markCount ?? 0} marks in scope`} to={`${base}/class-list`} linkLabel="Class list" />
          <Performance overview={overview} base={base} />
        </section>

        <section className="tw-card glass tw-span-2">
          <CardHead icon="users" title="My classes" note="Students and homeroom responsibility" />
          <Classes overview={overview} />
        </section>
      </div>
    </div>
  );
}
