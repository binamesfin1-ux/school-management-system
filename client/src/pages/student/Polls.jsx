import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import api from '../../api';
import Icon from '../../components/Icon';
import PollCard from '../../components/polls/PollCard';
import PollWorkspace from '../../components/polls/PollWorkspace';
import {
  DEADLINE_OPTIONS,
  POLL_VIEWS,
  SORT_OPTIONS,
  categoriesFrom,
  deadlineMatches,
  featuredPoll,
  filterPolls,
  formatDateTime,
  formatShortDate,
  isClosed,
  isOpen,
  isUpcoming,
  participationHistory,
  pollState,
  searchMatches,
  stateLabel,
  stateTone,
  summarize,
  timingInfo,
  viewMatches
} from './pollUtils';
import './polls.css';

const VIEW_EMPTY = {
  all: {
    title: 'Nothing in this view',
    body: 'Clear the filters to see every poll available to you.'
  },
  open: {
    title: 'No polls are open right now',
    body: 'Your school has not opened a poll for your class at the moment. Upcoming and past polls remain available below.'
  },
  upcoming: {
    title: 'No upcoming polls',
    body: 'Published polls with a future opening time will appear here.'
  },
  voted: {
    title: 'You have not voted yet',
    body: 'Polls you take part in will stay here so you can review them and check whether results are available.'
  },
  results: {
    title: 'No results available',
    body: 'Results appear only when a poll’s release rule allows them. Closed polls may still be awaiting release.'
  },
  closed: {
    title: 'No closed polls',
    body: 'Polls stay here after they close, subject to your school’s retention rules.'
  }
};

function StatCard({ icon, label, value, hint, tone, active, loading, onClick }) {
  return (
    <button
      type="button"
      className={`pv-stat ${active ? 'is-active' : ''} ${tone ? `is-${tone}` : ''}`}
      onClick={onClick}
      aria-pressed={active}
      disabled={loading}
    >
      <span className="pv-stat-icon"><Icon name={icon} size={18} /></span>
      <span className="pv-stat-value">{loading ? '—' : value}</span>
      <span className="pv-stat-label">{label}</span>
      <span className="pv-stat-hint">{hint}</span>
    </button>
  );
}

function LoadingSkeleton() {
  return (
    <div className="pv-skeleton-grid" aria-hidden="true">
      {[0, 1, 2, 3].map(item => (
        <div className="pv-skeleton-card" key={item}>
          <span className="pv-skeleton-line is-short" />
          <span className="pv-skeleton-line is-title" />
          <span className="pv-skeleton-line" />
          <span className="pv-skeleton-line is-medium" />
          <span className="pv-skeleton-line is-footer" />
        </div>
      ))}
    </div>
  );
}

function EmptyState({ title, body, onRefresh, onClear, showLinks = false }) {
  return (
    <div className="pv-empty">
      <span className="pv-empty-icon"><Icon name="poll" size={34} /></span>
      <span className="pv-eyebrow">Student voice</span>
      <h2>{title}</h2>
      <p>{body}</p>
      <div className="pv-empty-actions">
        {onClear && <button type="button" className="btn btn-primary" onClick={onClear}>Clear filters</button>}
        {onRefresh && <button type="button" className="btn btn-ghost" onClick={onRefresh}><Icon name="refresh" size={15} />Refresh polls</button>}
        {showLinks && <Link className="btn btn-ghost" to="/student/calendar">School events</Link>}
        {showLinks && <Link className="btn btn-ghost" to="/student/dashboard">Back to dashboard</Link>}
      </div>
    </div>
  );
}

function FeaturedPoll({ poll, now, onOpen }) {
  const timing = timingInfo(poll, now);
  const state = pollState(poll);
  return (
    <section className={`pv-featured is-${stateTone(poll)}`} aria-labelledby="pv-featured-title">
      <div className="pv-featured-copy">
        <span className="pv-eyebrow"><Icon name="zap" size={13} />{state === 'upcoming' ? 'Coming to your class' : 'Needs your voice'}</span>
        <h2 id="pv-featured-title">{poll.title}</h2>
        <p>{poll.description || 'Open the poll to read the question, check the rules and cast your vote.'}</p>
        <div className="pv-featured-meta">
          <span><Icon name="clock" size={14} />{timing.label}</span>
          <span><Icon name="poll" size={14} />{poll.category || 'General'}</span>
          <span><Icon name={poll.anonymous ? 'lock' : 'users'} size={14} />{poll.anonymous ? 'Private choice' : 'Totals visible'}</span>
        </div>
      </div>
      <div className="pv-featured-side">
        <span className="pv-featured-open">{state === 'upcoming' ? 'Upcoming' : poll.hasVoted ? 'Voted' : 'Open now'}</span>
        <strong>{timing.detail || 'Make your voice heard'}</strong>
        <button type="button" className="btn btn-primary" onClick={() => onOpen(poll)}>
          {state === 'upcoming' ? 'View details' : poll.hasVoted ? 'Review poll' : 'Vote now'}<Icon name="chevronRight" size={16} />
        </button>
      </div>
    </section>
  );
}

function PollGroup({ title, description, polls, now, onOpen }) {
  if (!polls.length) return null;
  return (
    <section className="pv-group" aria-labelledby={`pv-group-${title.replace(/\s+/g, '-').toLowerCase()}`}>
      <div className="pv-group-head">
        <div>
          <span className="pv-eyebrow">{title}</span>
          {description && <p>{description}</p>}
        </div>
        <span className="pv-group-count">{polls.length}</span>
      </div>
      <div className="pv-card-grid">
        {polls.map(poll => <PollCard key={poll._id} poll={poll} now={now} onOpen={onOpen} />)}
      </div>
    </section>
  );
}

export default function Polls() {
  const [polls, setPolls] = useState([]);
  const [context, setContext] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [view, setView] = useState('all');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('all');
  const [deadline, setDeadline] = useState('all');
  const [sort, setSort] = useState('closing');
  const [statFilter, setStatFilter] = useState('');
  const [selectedId, setSelectedId] = useState(null);
  const [now, setNow] = useState(() => new Date());
  const [searchParams, setSearchParams] = useSearchParams();

  const loadPolls = useCallback(async (mode = 'refresh') => {
    if (mode === 'initial') setLoading(true);
    else setRefreshing(true);
    setError('');
    setNotice('');
    try {
      const res = await api.get('/polls');
      setPolls(res.data.polls || []);
      setContext(res.data.context || null);
      setNow(new Date());
    } catch (err) {
      setError(err.response?.data?.error || 'We could not load school polls. Check your connection and try again.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { loadPolls('initial'); }, [loadPolls]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (loading || error) return;
    const wanted = searchParams.get('poll');
    if (!wanted) return;
    if (polls.some(poll => poll._id === wanted)) {
      setSelectedId(wanted);
    } else {
      setNotice('That poll is not available to you. It may be unpublished, intended for another class, or removed.');
      setSearchParams({}, { replace: true });
    }
  }, [polls, error, loading, searchParams, setSearchParams]);

  const counts = useMemo(() => summarize(polls, now), [polls, now]);
  const categories = useMemo(() => categoriesFrom(polls), [polls]);
  const history = useMemo(() => participationHistory(polls), [polls]);
  const featured = useMemo(() => featuredPoll(polls, now), [polls, now]);

  const statPool = useMemo(() => {
    if (statFilter === 'awaiting') return polls.filter(poll => isOpen(poll) && !poll.hasVoted);
    if (statFilter === 'open') return polls.filter(isOpen);
    if (statFilter === 'participation') return polls.filter(poll => poll.hasVoted);
    if (statFilter === 'results') return polls.filter(poll => isClosed(poll) && poll.resultsAvailable);
    return polls;
  }, [polls, statFilter]);

  const tabCounts = useMemo(() => {
    const pool = statPool.filter(poll => (
      (category === 'all' || poll.category === category)
      && deadlineMatches(poll, deadline, now)
      && searchMatches(poll, search)
    ));
    return POLL_VIEWS.reduce((acc, item) => {
      acc[item.key] = pool.filter(poll => viewMatches(poll, item.key)).length;
      return acc;
    }, {});
  }, [statPool, category, deadline, search, now]);

  const filtered = useMemo(() => filterPolls(statPool, {
    view, search, category, deadline, sort
  }, now), [statPool, view, search, category, deadline, sort, now]);

  const hasFilterCriteria = Boolean(search.trim()) || category !== 'all' || deadline !== 'all';
  const hasFilters = hasFilterCriteria || sort !== 'closing' || Boolean(statFilter);
  const hasActiveScope = hasFilters || view !== 'all';
  const isFilterEmpty = polls.length > 0 && filtered.length === 0 && (hasFilterCriteria || Boolean(statFilter));
  const isViewEmpty = polls.length > 0 && filtered.length === 0 && !hasFilterCriteria && !statFilter;
  const groupByState = view === 'all' && !hasFilterCriteria && !statFilter;
  const selected = polls.find(poll => poll._id === selectedId) || null;

  const metaChips = [];
  if (context?.grade) {
    let text = `Grade ${context.grade}`;
    if (context.section) text += ` · Section ${context.section}`;
    if (context.stream) text += ` · ${context.stream}`;
    metaChips.push({ icon: 'users', text });
  }
  metaChips.push({ icon: 'poll', text: counts.open === 1 ? '1 poll open now' : `${counts.open} polls open now` });
  metaChips.push({ icon: 'checkCircle', text: 'One vote per poll' });

  function clearAll() {
    setSearch('');
    setCategory('all');
    setDeadline('all');
    setSort('closing');
    setStatFilter('');
    setView('all');
  }

  function chooseView(key) {
    setView(key);
    setStatFilter('');
  }

  function toggleStat(key) {
    setStatFilter(current => current === key ? '' : key);
    setView('all');
  }

  function openPoll(poll) {
    setSelectedId(poll._id);
    setSearchParams({ poll: poll._id }, { replace: true });
  }

  function closePoll() {
    setSelectedId(null);
    setSearchParams({}, { replace: true });
  }

  function updatePoll(updated) {
    setPolls(current => current.map(poll => poll._id === updated._id ? updated : poll));
  }

  const openPolls = filtered.filter(isOpen);
  const upcomingPolls = filtered.filter(isUpcoming);
  const closedPolls = filtered.filter(isClosed);
  const activeViewLabel = POLL_VIEWS.find(item => item.key === view)?.label || 'Polls';
  const showFeatured = Boolean(featured) && view === 'all' && !hasFilters;
  const allOpenPollsVoted = counts.open > 0 && counts.awaiting === 0;

  return (
    <div className="pv-page">
      <header className="pv-hero">
        <div className="pv-hero-copy">
          <span className="pv-eyebrow"><Icon name="poll" size={14} />School Polls</span>
          <h1>Your school. Your voice.</h1>
          <p className="pv-hero-sub">
            Take part in school decisions, share what matters to you and see the results your school
            chooses to release. Every response is recorded through the school’s official polling system.
          </p>
          <div className="pv-hero-meta">
            {metaChips.map(chip => (
              <span key={chip.text}><Icon name={chip.icon} size={14} />{chip.text}</span>
            ))}
          </div>
        </div>
        <div className="pv-hero-tools">
          <label className="pv-search">
            <span className="pv-visually-hidden">Search polls</span>
            <Icon name="search" size={17} />
            <input
              value={search}
              onChange={event => setSearch(event.target.value)}
              placeholder="Search polls, topics or categories"
              type="search"
            />
            {search && (
              <button type="button" onClick={() => setSearch('')} aria-label="Clear poll search">
                <Icon name="x" size={15} />
              </button>
            )}
          </label>
          <div className="pv-hero-actions">
            <button type="button" className="btn btn-primary" onClick={() => chooseView('open')}>
              <Icon name="poll" size={16} />Browse open polls
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => loadPolls('refresh')} disabled={refreshing}>
              <Icon name="refresh" size={16} />{refreshing ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>
        </div>
      </header>

      {notice && (
        <div className="pv-notice" role="status">
          <Icon name="alertCircle" size={17} />
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice('')} aria-label="Dismiss notice"><Icon name="x" size={15} /></button>
        </div>
      )}

      {error && polls.length > 0 && (
        <div className="pv-alert is-error" role="alert">
          <Icon name="alertCircle" size={18} />
          <span>{error}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => loadPolls('refresh')}>Retry</button>
        </div>
      )}

      <section className="pv-stats" aria-label="Your participation overview" aria-busy={loading}>
        <StatCard
          icon="poll"
          label="Open polls"
          value={counts.open}
          hint="Published and accepting votes"
          tone="open"
          active={statFilter === 'open'}
          loading={loading}
          onClick={() => toggleStat('open')}
        />
        <StatCard
          icon="zap"
          label="Awaiting your vote"
          value={counts.awaiting}
          hint="Open polls you have not answered"
          tone="action"
          active={statFilter === 'awaiting'}
          loading={loading}
          onClick={() => toggleStat('awaiting')}
        />
        <StatCard
          icon="checkCircle"
          label="Your participation"
          value={counts.participated}
          hint="Polls with a recorded vote"
          tone="done"
          active={statFilter === 'participation'}
          loading={loading}
          onClick={() => toggleStat('participation')}
        />
        <StatCard
          icon="trend"
          label="Results available"
          value={counts.results}
          hint="Released under each poll’s rules"
          tone="results"
          active={statFilter === 'results'}
          loading={loading}
          onClick={() => toggleStat('results')}
        />
      </section>

      {loading && <LoadingSkeleton />}

      {!loading && error && polls.length === 0 && (
        <div className="pv-error">
          <span className="pv-error-icon"><Icon name="alertTriangle" size={30} /></span>
          <span className="pv-eyebrow">Connection problem</span>
          <h2>We could not load the polls</h2>
          <p>{error}</p>
          <button type="button" className="btn btn-primary" onClick={() => loadPolls('initial')}>
            <Icon name="refresh" size={16} />Try again
          </button>
        </div>
      )}

      {!loading && !error && polls.length === 0 && (
        <EmptyState
          title="Your voice belongs here."
          body="There are no polls available to you right now. When your school publishes a poll for your class, it will appear here and you can take part directly."
          onRefresh={() => loadPolls('refresh')}
          showLinks
        />
      )}

      {!loading && polls.length > 0 && (
        <>
          {showFeatured && <FeaturedPoll poll={featured} now={now} onOpen={openPoll} />}

          {counts.open === 0 && (counts.upcoming > 0 || counts.closed > 0) && view === 'all' && !hasFilterCriteria && !statFilter && (
            <div className="pv-inline-note">
              <Icon name="clock" size={18} />
              <div><strong>No polls are open right now.</strong> Upcoming and past polls are listed below.</div>
            </div>
          )}
          {allOpenPollsVoted && view === 'all' && !hasFilterCriteria && !statFilter && (
            <div className="pv-inline-note is-success">
              <Icon name="checkCircle" size={18} />
              <div><strong>You have voted in every open poll.</strong> New polls will appear here when your school publishes them.</div>
            </div>
          )}

          <section className="pv-nav" aria-label="Poll views">
            <div className="pv-tabs" role="group" aria-label="Filter by poll status">
              {POLL_VIEWS.map(item => (
                <button
                  key={item.key}
                  type="button"
                  className={view === item.key && !statFilter ? 'is-active' : ''}
                  onClick={() => chooseView(item.key)}
                  aria-pressed={view === item.key && !statFilter}
                >
                  {item.label}<span>{tabCounts[item.key] || 0}</span>
                </button>
              ))}
            </div>
            <div className="pv-filterbar">
              <label>
                <span className="pv-visually-hidden">Filter by category</span>
                <Icon name="filter" size={15} />
                <select value={category} onChange={event => setCategory(event.target.value)}>
                  <option value="all">All categories</option>
                  {categories.map(item => <option key={item} value={item}>{item}</option>)}
                </select>
              </label>
              <label>
                <span className="pv-visually-hidden">Filter by closing date</span>
                <Icon name="calendar" size={15} />
                <select value={deadline} onChange={event => setDeadline(event.target.value)}>
                  {DEADLINE_OPTIONS.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
                </select>
              </label>
              <label>
                <span className="pv-visually-hidden">Sort polls</span>
                <Icon name="layers" size={15} />
                <select value={sort} onChange={event => setSort(event.target.value)}>
                  {SORT_OPTIONS.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
                </select>
              </label>
              {hasActiveScope && (
                <button type="button" className="pv-clear" onClick={clearAll}>
                  <Icon name="x" size={14} />Clear filters
                </button>
              )}
            </div>
            <div className="pv-results-line" aria-live="polite">
              <span>
                {filtered.length} poll{filtered.length === 1 ? '' : 's'}
                {statFilter === 'awaiting' ? ' awaiting your vote' : ''}
                {search.trim() ? ` matching “${search.trim()}”` : ''}
              </span>
              {hasFilterCriteria && <span className="pv-filter-chip">Filtered</span>}
            </div>
          </section>

          {isFilterEmpty && (
            <EmptyState
              title="No polls match those filters"
              body="Try a different search, category or closing date. Your school’s other polls are still available."
              onClear={clearAll}
            />
          )}

          {isViewEmpty && (
            <EmptyState
              title={VIEW_EMPTY[view].title}
              body={VIEW_EMPTY[view].body}
              onClear={hasActiveScope ? clearAll : undefined}
              onRefresh={!hasActiveScope ? () => loadPolls('refresh') : undefined}
            />
          )}

          {!isFilterEmpty && !isViewEmpty && (
            <div className="pv-content">
              <div className="pv-main" id="poll-list">
                {groupByState ? (
                  <>
                    <PollGroup
                      title="Open now"
                      description="Polls accepting votes from your class right now."
                      polls={openPolls}
                      now={now}
                      onOpen={openPoll}
                    />
                    <PollGroup
                      title="Coming up"
                      description="Published polls that have not opened yet."
                      polls={upcomingPolls}
                      now={now}
                      onOpen={openPoll}
                    />
                    <PollGroup
                      title="Closed & results"
                      description="Past polls and any results released under their rules."
                      polls={closedPolls}
                      now={now}
                      onOpen={openPoll}
                    />
                  </>
                ) : (
                  <PollGroup
                    title={activeViewLabel}
                    description={statFilter === 'awaiting' ? 'Open polls you have not answered yet.' : ''}
                    polls={filtered}
                    now={now}
                    onOpen={openPoll}
                  />
                )}
              </div>

              <aside className="pv-aside" aria-label="Participation history and poll help">
                <section className="pv-side-card">
                  <div className="pv-side-head">
                    <div>
                      <span className="pv-eyebrow">Your history</span>
                      <h2>Participation</h2>
                    </div>
                    <span className="pv-side-count">{history.length}</span>
                  </div>
                  {history.length === 0 ? (
                    <div className="pv-history-empty">
                      <Icon name="history" size={20} />
                      <p>Your participation will appear here after your first recorded vote.</p>
                    </div>
                  ) : (
                    <ul className="pv-history">
                      {history.slice(0, 6).map(poll => {
                        return (
                          <li key={poll._id}>
                            <button type="button" onClick={() => openPoll(poll)}>
                              <span className={`pv-history-dot is-${stateTone(poll)}`} />
                              <span className="pv-history-copy">
                                <strong>{poll.title}</strong>
                                <span>
                                  {poll.votedAt ? `Voted ${formatShortDate(poll.votedAt)}` : 'Vote recorded'}
                                  {' · '}{stateLabel(poll)}
                                </span>
                              </span>
                              <Icon name="chevronRight" size={15} />
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                  {history.length > 6 && (
                    <button type="button" className="pv-side-link" onClick={() => { setView('voted'); setStatFilter(''); }}>
                      View all {history.length} voted polls<Icon name="chevronRight" size={14} />
                    </button>
                  )}
                </section>

                <section className="pv-side-card pv-how">
                  <span className="pv-eyebrow">How it works</span>
                  <h2>One voice, one vote.</h2>
                  <ul>
                    <li><span>1</span><div><strong>Check the rules</strong><p>Each poll shows who can vote, the closing time and how many options to choose.</p></div></li>
                    <li><span>2</span><div><strong>Make your choice</strong><p>Your selection is sent to the school’s official poll and confirmed by the server.</p></div></li>
                    <li><span>3</span><div><strong>See released results</strong><p>Results appear only when that poll’s release rule allows them.</p></div></li>
                  </ul>
                  <p className="pv-how-note">
                    <Icon name="lock" size={14} />
                    Individual students are never listed in results. Polls marked private also hide your own choice after voting.
                  </p>
                </section>

                {history.length > 0 && (
                  <section className="pv-side-card pv-side-summary">
                    <span className="pv-eyebrow">Your participation</span>
                    <div className="pv-side-summary-row">
                      <strong>{counts.participated}</strong>
                      <span>poll{counts.participated === 1 ? '' : 's'} joined</span>
                    </div>
                    <p>Viewing your own participation is private. It is not shown to other students.</p>
                    {history[0]?.votedAt && (
                      <small>Latest vote {formatDateTime(history[0].votedAt)}</small>
                    )}
                  </section>
                )}
              </aside>
            </div>
          )}
        </>
      )}

      <PollWorkspace
        poll={selected}
        open={Boolean(selected)}
        now={now}
        onClose={closePoll}
        onVoted={updatePoll}
      />
    </div>
  );
}
