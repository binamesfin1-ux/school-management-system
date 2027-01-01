import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import api from '../../api';
import Icon from '../../components/Icon';
import AssignmentCard from '../../components/assignments/AssignmentCard';
import AssignmentWorkspace from '../../components/assignments/AssignmentWorkspace';
import {
  deadlineInfo,
  deadlineMatches,
  filterAssignments,
  formatDateTime,
  formatShortDate,
  isLateSubmission,
  recentFeedback,
  searchMatches,
  submissionState,
  summarize,
  upcomingAssignments,
  viewMatches
} from './assignmentUtils';
import './assignments.css';

const VIEWS = [
  { key: 'all', label: 'All' },
  { key: 'todo', label: 'To do' },
  { key: 'in-progress', label: 'In progress' },
  { key: 'submitted', label: 'Submitted' },
  { key: 'returned', label: 'Returned' },
  { key: 'past-due', label: 'Past due' }
];

const EMPTY_VIEW_COPY = {
  all: {
    title: 'Nothing in this view',
    body: 'Choose another view or clear your filters to see all available assignments.'
  },
  todo: {
    title: 'No open assignments',
    body: 'Every assignment that has been published to you has a submission on record.'
  },
  'in-progress': {
    title: 'No drafts in progress',
    body: 'When you save a draft from an assignment workspace, it will appear here for you to continue.'
  },
  submitted: {
    title: 'No submissions yet',
    body: 'Work you submit will stay here while it waits for teacher review.'
  },
  returned: {
    title: 'No returned work yet',
    body: 'Graded assignments and teacher feedback will appear here once they are released.'
  },
  'past-due': {
    title: 'Nothing overdue',
    body: 'There are no unsubmitted assignments past their deadline.'
  }
};

function StatCard({ icon, label, value, hint, tone, active, loading, onClick }) {
  return (
    <button
      type="button"
      className={`ac-stat ${active ? 'is-active' : ''} ${tone ? `is-${tone}` : ''}`}
      onClick={onClick}
      aria-pressed={active}
      disabled={loading}
    >
      <span className="ac-stat-icon"><Icon name={icon} size={18} /></span>
      <span className="ac-stat-value">{loading ? '—' : value}</span>
      <span className="ac-stat-label">{label}</span>
      <span className="ac-stat-hint">{hint}</span>
    </button>
  );
}

function SkeletonList() {
  return (
    <div className="ac-skeleton-list" aria-hidden="true">
      {[0, 1, 2].map(item => (
        <div className="ac-skeleton-card" key={item}>
          <span className="ac-skeleton-line is-short" />
          <span className="ac-skeleton-line is-title" />
          <span className="ac-skeleton-line" />
          <span className="ac-skeleton-line is-medium" />
          <span className="ac-skeleton-line is-footer" />
        </div>
      ))}
    </div>
  );
}

export default function Assignments() {
  const [assignments, setAssignments] = useState([]);
  const [context, setContext] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [view, setView] = useState('all');
  const [search, setSearch] = useState('');
  const [subject, setSubject] = useState('all');
  const [deadline, setDeadline] = useState('all');
  const [sort, setSort] = useState('priority');
  const [selectedId, setSelectedId] = useState(null);
  const [now, setNow] = useState(() => new Date());
  const [searchParams, setSearchParams] = useSearchParams();

  const loadAssignments = useCallback(async (mode = 'refresh') => {
    if (mode === 'initial') setLoading(true);
    else setRefreshing(true);
    setError('');
    setNotice('');
    try {
      const res = await api.get('/features/assignments/student');
      setAssignments(res.data.assignments || []);
      setContext(res.data.context || null);
      setNow(new Date());
    } catch (err) {
      setError(err.response?.data?.error || 'We could not load your assignments. Check your connection and try again.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { loadAssignments('initial'); }, [loadAssignments]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (loading || error) return;
    const wanted = searchParams.get('assignment');
    if (!wanted) return;
    if (assignments.some(a => a._id === wanted)) {
      setSelectedId(wanted);
    } else {
      setNotice('That assignment is not available to you. It may have been unpublished, moved to another class, or removed.');
      setSearchParams({}, { replace: true });
    }
  }, [assignments, error, loading, searchParams, setSearchParams]);

  const counts = useMemo(() => summarize(assignments, now), [assignments, now]);
  const subjects = useMemo(() => (
    [...new Set(assignments.map(a => a.subjectName).filter(Boolean))].sort((a, b) => a.localeCompare(b))
  ), [assignments]);

  const tabCounts = useMemo(() => {
    const pool = assignments.filter(a => (
      deadlineMatches(a, deadline, now) &&
      (subject === 'all' || a.subjectName === subject) &&
      searchMatches(a, search)
    ));
    return VIEWS.reduce((acc, item) => {
      acc[item.key] = pool.filter(a => viewMatches(a, item.key, now)).length;
      return acc;
    }, {});
  }, [assignments, deadline, subject, search, now]);

  const filtered = useMemo(() => filterAssignments(assignments, {
    view, search, subject, deadline, sort
  }, now), [assignments, view, search, subject, deadline, sort, now]);

  const comingUp = useMemo(() => upcomingAssignments(assignments, 4, now), [assignments, now]);
  const feedback = useMemo(() => recentFeedback(assignments, 3), [assignments]);

  const selected = assignments.find(a => a._id === selectedId) || null;
  const hasFilterCriteria = Boolean(search.trim()) || subject !== 'all' || deadline !== 'all';
  const hasFilters = hasFilterCriteria || sort !== 'priority';
  const hasActiveScope = hasFilters || view !== 'all';
  const isFilterEmpty = assignments.length > 0 && filtered.length === 0 && hasFilterCriteria;

  const metaChips = [];
  if (context?.academicYear) {
    metaChips.push({
      icon: 'calendar',
      text: context.term ? `${context.academicYear} · ${context.term}` : context.academicYear
    });
  }
  if (context?.grade) {
    metaChips.push({
      icon: 'layers',
      text: `Grade ${context.grade}${context.section ? ` · Section ${context.section}` : ''}${context.stream ? ` · ${context.stream}` : ''}`
    });
  }
  if (!loading && !error) {
    metaChips.push({
      icon: 'clipboardList',
      text: counts.todo === 0
        ? 'No open assignments'
        : `${counts.todo} assignment${counts.todo === 1 ? '' : 's'} need${counts.todo === 1 ? 's' : ''} attention`
    });
  }

  function resetAll() {
    setView('all');
    setSearch('');
    setSubject('all');
    setDeadline('all');
    setSort('priority');
    setNotice('');
  }

  function applyOverview(nextView, nextDeadline = 'all') {
    setView(nextView);
    setDeadline(nextDeadline);
    setSearch('');
    setSubject('all');
    const reduceMotion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)').matches : false;
    const behavior = reduceMotion ? 'auto' : 'smooth';
    window.setTimeout(() => {
      document.getElementById('ac-list-panel')?.scrollIntoView({ behavior, block: 'start' });
    }, 0);
  }

  function openAssignment(assignment) {
    setSelectedId(assignment._id);
    setSearchParams({ assignment: assignment._id }, { replace: true });
  }

  function closeWorkspace() {
    setSelectedId(null);
    setSearchParams({}, { replace: true });
  }

  function handleDraftSaved(id, draft) {
    setAssignments(prev => prev.map(a => (a._id === id ? { ...a, draft } : a)));
  }

  function handleSubmitted(id, submission, updatedAssignment) {
    setAssignments(prev => prev.map(a => (
      a._id === id
        ? { ...a, ...(updatedAssignment || {}), submission, draft: null }
        : a
    )));
  }

  const summaryText = loading
    ? 'Loading assignments'
    : `${filtered.length} assignment${filtered.length === 1 ? '' : 's'} shown`;

  return (
    <div className="page fade-in ac-page">
      <section className="ac-hero" aria-labelledby="ac-page-title">
        <div className="ac-hero-copy">
          <div className="ac-eyebrow"><Icon name="clipboardList" size={13} /> Student Assignment Center</div>
          <h1 id="ac-page-title">My Assignments</h1>
          <p className="ac-hero-sub">Stay organized, meet your deadlines, and keep your learning moving forward.</p>
          <div className="ac-hero-meta">
            {metaChips.map(chip => (
              <span key={`${chip.icon}-${chip.text}`}><Icon name={chip.icon} size={14} /> {chip.text}</span>
            ))}
          </div>
        </div>
        <div className="ac-hero-tools">
          <div className="ac-search">
            <Icon name="search" size={16} />
            <label className="ac-visually-hidden" htmlFor="ac-search-input">Search assignments</label>
            <input
              id="ac-search-input"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search assignments, subjects, teachers…"
              autoComplete="off"
            />
            {search && (
              <button type="button" className="ac-search-clear" onClick={() => setSearch('')} aria-label="Clear search">
                <Icon name="x" size={14} />
              </button>
            )}
          </div>
          <div className="ac-hero-actions">
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => loadAssignments('refresh')}
              disabled={loading || refreshing}
            >
              <Icon name="refresh" size={14} className={refreshing ? 'ac-spin' : ''} />
              {refreshing ? 'Refreshing…' : 'Refresh'}
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={resetAll} disabled={!hasActiveScope}>
              View all
            </button>
          </div>
        </div>
      </section>

      {notice && (
        <div className="ac-alert ac-alert-warning" role="status">
          <Icon name="alertCircle" size={17} />
          <span>{notice}</span>
          <button type="button" className="ac-alert-close" onClick={() => setNotice('')} aria-label="Dismiss message">
            <Icon name="x" size={14} />
          </button>
        </div>
      )}

      {error && assignments.length > 0 && (
        <div className="ac-alert ac-alert-danger" role="alert">
          <Icon name="alertCircle" size={17} />
          <span>{error}</span>
          <button type="button" className="btn btn-outline btn-sm" onClick={() => loadAssignments('refresh')}>
            Try again
          </button>
        </div>
      )}

      {!(error && assignments.length === 0) && (
        <section className="ac-stats" aria-label="Academic workload overview" aria-busy={loading}>
          <StatCard
            icon="clipboardList" label="Total assignments" hint="Published to you"
            value={counts.total} active={view === 'all' && deadline === 'all' && !search && subject === 'all'}
            loading={loading} onClick={() => applyOverview('all')}
          />
          <StatCard
            icon="bookOpen" label="To do" hint="No submission yet"
            value={counts.todo} tone="blue" active={view === 'todo' && deadline === 'all'}
            loading={loading} onClick={() => applyOverview('todo')}
          />
          <StatCard
            icon="clock" label="Due soon" hint="Within the next 7 days"
            value={counts.dueSoon} tone="amber" active={view === 'todo' && deadline === 'soon'}
            loading={loading} onClick={() => applyOverview('todo', 'soon')}
          />
          <StatCard
            icon="checkCircle" label="Submitted" hint="Waiting or graded"
            value={counts.submitted} tone="green" active={view === 'submitted' && deadline === 'all'}
            loading={loading} onClick={() => applyOverview('submitted')}
          />
          <StatCard
            icon="award" label="Feedback ready" hint="Graded and returned"
            value={counts.returned} tone="green" active={view === 'returned' && deadline === 'all'}
            loading={loading} onClick={() => applyOverview('returned')}
          />
          <StatCard
            icon="alertCircle" label="Past due" hint="Still unsubmitted"
            value={counts.pastDue} tone="danger" active={view === 'past-due' && deadline === 'all'}
            loading={loading} onClick={() => applyOverview('past-due')}
          />
        </section>
      )}

      {loading ? (
        <div className="ac-layout ac-layout-loading" aria-busy="true" aria-label="Loading assignments">
          <section className="ac-list-panel ac-panel">
            <SkeletonList />
          </section>
          <aside className="ac-aside" aria-hidden="true">
            <div className="ac-panel ac-skeleton-side">
              <span className="ac-skeleton-line is-short" />
              <span className="ac-skeleton-line is-title" />
              <span className="ac-skeleton-line" />
            </div>
          </aside>
        </div>
      ) : error && assignments.length === 0 ? (
        <section className="ac-state ac-state-error" role="alert">
          <div className="ac-state-icon"><Icon name="alertCircle" size={28} /></div>
          <div>
            <div className="ac-eyebrow">Connection problem</div>
            <h2>We couldn&apos;t load your assignments</h2>
            <p>This is not an empty assignment list. The request did not reach the server, so nothing has been lost. Try again in a moment.</p>
            <div className="ac-state-actions">
              <button type="button" className="btn btn-primary" onClick={() => loadAssignments('initial')}>Try again</button>
              <Link className="btn btn-ghost" to="/student/timetable">Open my timetable</Link>
            </div>
          </div>
        </section>
      ) : assignments.length === 0 ? (
        <section className="ac-state ac-state-empty" aria-labelledby="ac-empty-title">
          <div className="ac-state-icon"><Icon name="clipboardList" size={30} /></div>
          <div>
            <div className="ac-eyebrow">All clear</div>
            <h2 id="ac-empty-title">You&apos;re all caught up!</h2>
            <p>
              There are no assignments available to you right now. When your teachers publish new work, it will appear
              here with its instructions, deadline, and submission options.
            </p>
            <div className="ac-state-actions">
              <Link className="btn btn-primary" to="/student/timetable">View my timetable</Link>
              <Link className="btn btn-outline" to="/student/calendar">School calendar</Link>
              <button type="button" className="btn btn-ghost" onClick={() => loadAssignments('refresh')} disabled={refreshing}>
                <Icon name="refresh" size={14} className={refreshing ? 'ac-spin' : ''} />
                {refreshing ? 'Refreshing…' : 'Refresh assignments'}
              </button>
            </div>
            <p className="ac-empty-foot">
              Looking for extra practice? <Link to="/student/practice-quiz">Open the BnexusAI Practice Arena</Link>.
            </p>
          </div>
        </section>
      ) : (
        <>
          {comingUp.length > 0 && (
            <section className="ac-coming" aria-labelledby="ac-coming-title">
              <div className="ac-coming-head">
                <div>
                  <div className="ac-eyebrow">Priority queue</div>
                  <h2 id="ac-coming-title">Coming up</h2>
                </div>
                <button type="button" className="ac-text-link as-button" onClick={() => applyOverview('todo')}>
                  View all open work <Icon name="arrowRight" size={14} />
                </button>
              </div>
              <div className="ac-coming-grid">
                {comingUp.map(assignment => {
                  const due = deadlineInfo(assignment, now);
                  const state = submissionState(assignment);
                  return (
                    <button
                      type="button"
                      className="ac-coming-item"
                      key={assignment._id}
                      onClick={() => openAssignment(assignment)}
                    >
                      <span className="ac-coming-subject">{assignment.subjectName || 'General'}</span>
                      <strong>{assignment.title}</strong>
                      <span className={`ac-deadline ac-deadline-${due.tone}`}>
                        <Icon name="clock" size={13} />
                        <time dateTime={assignment.dueDate || undefined}>{due.label}</time>
                      </span>
                      <span className="ac-coming-state">
                        {state.key === 'in_progress' ? 'Draft saved' : 'Not started'}
                        <Icon name="arrowRight" size={13} />
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          <div className="ac-layout">
            <section className="ac-list-panel ac-panel" id="ac-list-panel" aria-labelledby="ac-list-title">
              <div className="ac-list-head">
                <div>
                  <div className="ac-eyebrow">Your work</div>
                  <h2 id="ac-list-title">Assignments</h2>
                </div>
                <span className="ac-result-count" aria-live="polite">{summaryText}</span>
              </div>

              <div className="ac-tabs" role="group" aria-label="Assignment views">
                {VIEWS.map(item => (
                  <button
                    type="button"
                    key={item.key}
                    className={view === item.key ? 'is-active' : ''}
                    aria-pressed={view === item.key}
                    onClick={() => setView(item.key)}
                  >
                    {item.label}
                    <span className="ac-tab-count">{tabCounts[item.key] || 0}</span>
                  </button>
                ))}
              </div>

              <div className="ac-filterbar">
                <label>
                  <span className="ac-visually-hidden">Filter by subject</span>
                  <select value={subject} onChange={(e) => setSubject(e.target.value)}>
                    <option value="all">All subjects</option>
                    {subjects.map(name => <option key={name} value={name}>{name}</option>)}
                  </select>
                </label>
                <label>
                  <span className="ac-visually-hidden">Filter by deadline</span>
                  <select value={deadline} onChange={(e) => setDeadline(e.target.value)}>
                    <option value="all">Any deadline</option>
                    <option value="soon">Due in 7 days</option>
                    <option value="today">Due today</option>
                    <option value="week">Next 7 days</option>
                    <option value="overdue">Past deadline</option>
                    <option value="none">No deadline</option>
                  </select>
                </label>
                <label>
                  <span className="ac-visually-hidden">Sort assignments</span>
                  <select value={sort} onChange={(e) => setSort(e.target.value)}>
                    <option value="priority">Priority order</option>
                    <option value="due-asc">Due date: soonest</option>
                    <option value="due-desc">Due date: latest</option>
                    <option value="recent">Recently assigned</option>
                    <option value="subject">Subject</option>
                    <option value="status">Status</option>
                  </select>
                </label>
                {hasFilters && (
                  <button type="button" className="ac-clear-filters" onClick={resetAll}>
                    <Icon name="x" size={13} /> Clear filters
                  </button>
                )}
              </div>

              {isFilterEmpty ? (
                <div className="ac-state ac-state-filter" role="status">
                  <div className="ac-state-icon"><Icon name="filter" size={24} /></div>
                  <div>
                    <h3>No assignments match these filters.</h3>
                    <p>Try adjusting your filters or viewing all assignments.</p>
                    <button type="button" className="btn btn-outline btn-sm" onClick={resetAll}>Clear filters</button>
                  </div>
                </div>
              ) : filtered.length === 0 ? (
                <div className="ac-state ac-state-filter" role="status">
                  <div className="ac-state-icon"><Icon name="checkCircle" size={24} /></div>
                  <div>
                    <h3>{EMPTY_VIEW_COPY[view]?.title || EMPTY_VIEW_COPY.all.title}</h3>
                    <p>{EMPTY_VIEW_COPY[view]?.body || EMPTY_VIEW_COPY.all.body}</p>
                    {view !== 'all' && (
                      <button type="button" className="btn btn-outline btn-sm" onClick={() => setView('all')}>View all assignments</button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="ac-list">
                  {filtered.map(assignment => (
                    <AssignmentCard
                      key={assignment._id}
                      assignment={assignment}
                      now={now}
                      onOpen={openAssignment}
                    />
                  ))}
                </div>
              )}
            </section>

            <aside className="ac-aside" aria-label="Assignment support">
              <section className="ac-panel ac-side-card">
                <div className="ac-side-head">
                  <div>
                    <div className="ac-eyebrow">Recent work</div>
                    <h2>Feedback &amp; returns</h2>
                  </div>
                  <Icon name="award" size={18} />
                </div>
                {feedback.length === 0 ? (
                  <p className="ac-muted-copy">
                    Returned work and teacher feedback will appear here after your teacher grades a submission.
                  </p>
                ) : (
                  <div className="ac-feedback-list">
                    {feedback.map(assignment => (
                      <button
                        type="button"
                        className="ac-feedback-item"
                        key={assignment._id}
                        onClick={() => openAssignment(assignment)}
                      >
                        <span className="ac-feedback-subject">{assignment.subjectName || 'General'}</span>
                        <strong>{assignment.title}</strong>
                        <span className="ac-feedback-score">
                          {assignment.submission.score != null
                            ? `${assignment.submission.score}/${assignment.maxScore}${isLateSubmission(assignment) ? ' · late' : ''}`
                            : 'Feedback ready'}
                        </span>
                        <span className="ac-feedback-date">
                          {formatShortDate(assignment.submission.gradedAt || assignment.submission.submittedAt)}
                          <Icon name="arrowRight" size={13} />
                        </span>
                      </button>
                    ))}
                  </div>
                )}
                {feedback.length > 0 && (
                  <button type="button" className="ac-text-link as-button ac-side-link" onClick={() => applyOverview('returned')}>
                    View all returned work <Icon name="arrowRight" size={14} />
                  </button>
                )}
              </section>

              <section className="ac-panel ac-side-card ac-study-card">
                <div className="ac-side-head">
                  <div>
                    <div className="ac-eyebrow">Study support</div>
                    <h2>Work through it with BnexusAI</h2>
                  </div>
                  <Icon name="sparkles" size={18} />
                </div>
                <p className="ac-muted-copy">
                  BnexusAI can explain a task, break it into steps, or help you plan your week. It never submits work
                  or changes a teacher&apos;s instructions.
                </p>
                <div className="ac-study-actions">
                  {comingUp[0] ? (
                    <Link
                      className="btn btn-outline btn-sm"
                      to={`/student/tutor?subject=${encodeURIComponent(comingUp[0].subjectName || '')}&topic=${encodeURIComponent(comingUp[0].title)}&q=${encodeURIComponent(`Help me break this assignment into smaller steps: ${comingUp[0].title}`)}`}
                    >
                      <Icon name="sparkles" size={14} /> Plan my next task
                    </Link>
                  ) : (
                    <Link className="btn btn-outline btn-sm" to="/student/tutor">
                      <Icon name="sparkles" size={14} /> Open BnexusAI
                    </Link>
                  )}
                  <Link className="btn btn-ghost btn-sm" to="/student/timetable">
                    <Icon name="clock" size={14} /> Open timetable
                  </Link>
                </div>
              </section>

              <section className="ac-panel ac-side-card ac-aside-note">
                <div className="ac-eyebrow">How this works</div>
                <ul>
                  <li><Icon name="clock" size={14} /> Deadline labels use the browser&apos;s local time.</li>
                  <li><Icon name="lock" size={14} /> Drafts are private until you submit.</li>
                  <li><Icon name="award" size={14} /> Scores and feedback stay hidden until released.</li>
                </ul>
              </section>
            </aside>
          </div>
        </>
      )}

      <AssignmentWorkspace
        assignment={selected}
        open={Boolean(selected)}
        onClose={closeWorkspace}
        onSaved={handleDraftSaved}
        onSubmitted={handleSubmitted}
      />

      <span className="ac-visually-hidden">
        {context?.serverNow ? `Server time ${formatDateTime(context.serverNow)}` : ''}
      </span>
    </div>
  );
}
