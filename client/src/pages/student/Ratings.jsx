import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import api from '../../api';
import Icon from '../../components/Icon';
import RatingCard from '../../components/ratings/RatingCard';
import RatingWorkspace from '../../components/ratings/RatingWorkspace';
import StarRating from '../../components/ratings/StarRating';
import { EmptyState, ErrorState } from '../../components/ui/States';
import {
  RATING_CATEGORIES,
  CATEGORY_BY_TYPE,
  categoryCounts,
  filterItems,
  formatDate,
  humanize,
  itemSubtitle,
  summarize
} from './ratingsUtils';
import './ratings.css';

const ENDPOINTS = {
  teacher: '/ratings/teacher-targets',
  subject: '/ratings/subject-targets',
  exam: '/ratings/exam-targets',
  service: '/ratings/service-targets'
};

const EMPTY_ITEMS = { teacher: [], subject: [], exam: [], service: [] };

function ownScore(criteria = []) {
  if (!criteria.length) return 0;
  return criteria.reduce((sum, criterion) => sum + (Number(criterion.score) || 0), 0) / criteria.length;
}

function SkeletonGrid() {
  return (
    <div className="fr-grid" aria-hidden="true">
      {[0, 1, 2, 3, 4, 5].map((n) => (
        <div className="fr-skeleton" key={n}>
          <div className="fr-skeleton-top">
            <span className="fr-skeleton-avatar" />
            <span className="fr-skeleton-lines">
              <i /><i />
            </span>
          </div>
          <span className="fr-skeleton-block" />
          <span className="fr-skeleton-foot" />
        </div>
      ))}
    </div>
  );
}

export default function Ratings() {
  const [tab, setTab] = useState('teachers');
  const [view, setView] = useState('available');
  const [itemsByType, setItemsByType] = useState(EMPTY_ITEMS);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [lastLoaded, setLastLoaded] = useState(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [sort, setSort] = useState('recommended');
  const [workspace, setWorkspace] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [notice, setNotice] = useState('');
  const tabRefs = useRef({});

  const load = useCallback(async ({ quiet = false } = {}) => {
    if (quiet) setRefreshing(true);
    else setLoading(true);
    setError('');
    try {
      const [teacherRes, subjectRes, examRes, serviceRes, historyRes] = await Promise.all([
        api.get(ENDPOINTS.teacher),
        api.get(ENDPOINTS.subject),
        api.get(ENDPOINTS.exam),
        api.get(ENDPOINTS.service),
        api.get('/ratings/my-history')
      ]);
      setItemsByType({
        teacher: teacherRes.data.teachers || [],
        subject: subjectRes.data.subjects || [],
        exam: examRes.data.exams || [],
        service: serviceRes.data.services || []
      });
      setHistory(historyRes.data.ratings || []);
      setLastLoaded(new Date());
    } catch (err) {
      setError(err.response?.data?.error || 'We could not load your feedback opportunities.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(''), 6000);
    return () => clearTimeout(timer);
  }, [notice]);

  const category = RATING_CATEGORIES.find((entry) => entry.key === tab) || RATING_CATEGORIES[0];
  const items = itemsByType[category.targetType];
  const counts = useMemo(() => categoryCounts(itemsByType), [itemsByType]);
  const summary = useMemo(() => summarize(itemsByType, history), [itemsByType, history]);
  const visibleItems = useMemo(
    () => filterItems(items, { query: search, filter, sort, targetType: category.targetType }),
    [items, search, filter, sort, category.targetType]
  );
  const filteredHistory = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return history;
    return history.filter((entry) => [
      entry.name, entry.subtitle, entry.review, humanize(entry.targetType)
    ].filter(Boolean).join(' ').toLowerCase().includes(term));
  }, [history, search]);

  const hasAnyItems = summary.totalItems > 0;
  const hasFilters = Boolean(search.trim()) || filter !== 'all';

  const openWorkspace = (item, targetType) => {
    setSubmitError('');
    setWorkspace({ item, targetType });
  };

  const closeWorkspace = () => {
    if (submitting) return;
    setWorkspace(null);
    setSubmitError('');
  };

  const applyLocalUpdate = (targetType, targetId, data) => {
    setItemsByType((prev) => ({
      ...prev,
      [targetType]: (prev[targetType] || []).map((item) => {
        if (item.targetId !== targetId) return item;
        const summaryData = data.summary || {};
        return {
          ...item,
          myCriteria: data.myCriteria || [],
          review: data.review || '',
          submittedAt: data.submittedAt || new Date().toISOString(),
          rated: true,
          ...(summaryData.restricted ? {} : {
            avg: summaryData.avg || 0,
            count: summaryData.count || 0,
            overall: summaryData.overall || 0,
            ratingCount: summaryData.ratingCount || 0,
            criteriaStats: (summaryData.criteria || []).map((criterion) => ({
              name: criterion.name,
              avg: criterion.avg || 0,
              count: criterion.count || 0
            }))
          })
        };
      })
    }));
  };

  const applyHistoryUpdate = (targetType, targetId, data, editedItem) => {
    setHistory((prev) => {
      const existing = prev.find((entry) => entry.targetType === targetType && entry.targetId === targetId);
      const next = {
        targetType,
        targetId,
        name: editedItem.name,
        subtitle: itemSubtitle(editedItem, targetType),
        criteria: data.myCriteria || [],
        review: data.review || '',
        submittedAt: data.submittedAt || new Date().toISOString(),
        editable: !editedItem.blocked && (editedItem.criteria || []).length > 0,
        closed: Boolean(editedItem.blocked),
        unavailable: false
      };
      const rest = prev.filter((entry) => !(entry.targetType === targetType && entry.targetId === targetId));
      if (existing) return [next, ...rest];
      return [next, ...rest];
    });
  };

  const submitRating = async (criteria, review) => {
    if (!workspace) return;
    setSubmitting(true);
    setSubmitError('');
    const { item, targetType } = workspace;
    const wasRated = (item.myCriteria || []).length > 0;
    try {
      const res = await api.post('/ratings', {
        targetType,
        targetId: item.targetId,
        criteria,
        review
      });
      const data = res.data || {};
      applyLocalUpdate(targetType, item.targetId, data);
      applyHistoryUpdate(targetType, item.targetId, data, item);
      setWorkspace(null);
      setNotice(`${wasRated ? 'Your feedback for' : 'Thank you — your feedback for'} ${item.name} was ${wasRated ? 'updated' : 'submitted'}.`);
    } catch (err) {
      setSubmitError(err.response?.data?.error || 'We could not submit your rating. Your selections are still here — try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const switchTab = (key) => {
    setTab(key);
    setFilter('all');
    if (key !== 'exams' && sort === 'newest') setSort('recommended');
    if (view !== 'available') setView('available');
    setSearch('');
  };

  const onTabKeyDown = (event, key) => {
    const index = RATING_CATEGORIES.findIndex((entry) => entry.key === key);
    let next = null;
    if (event.key === 'ArrowRight') next = (index + 1) % RATING_CATEGORIES.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + RATING_CATEGORIES.length) % RATING_CATEGORIES.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = RATING_CATEGORIES.length - 1;
    if (next === null) return;
    event.preventDefault();
    const target = RATING_CATEGORIES[next];
    switchTab(target.key);
    tabRefs.current[target.key]?.focus();
  };

  const openHistory = (entry) => {
    if (!entry.editable) return;
    const live = (itemsByType[entry.targetType] || []).find((item) => item.targetId === entry.targetId);
    if (!live) return;
    openWorkspace(live, entry.targetType);
  };

  const clearFilters = () => {
    setSearch('');
    setFilter('all');
    setSort('recommended');
  };

  const statusLabel = loading ? 'Loading feedback' : error ? 'Connection problem' : 'Ready';
  const statusTone = loading ? 'loading' : error ? 'error' : 'ready';
  const statValue = (value) => (loading || (error && !hasAnyItems) ? '—' : value);

  return (
    <div className="page fade-in fr-page">
      <section className="fr-hero" aria-labelledby="student-voice-title">
        <div className="fr-hero-copy">
          <p className="fr-eyebrow"><Icon name="star" size={14} /> Student Voice</p>
          <h1 id="student-voice-title">Student Voice</h1>
          <p className="fr-hero-sub">
            Your feedback helps improve teaching, learning, examinations and school services.
          </p>
          <div className="fr-hero-pills">
            <span><Icon name="lock" size={13} /> Anonymous in reports</span>
            <span><Icon name="shield" size={13} /> One rating per item</span>
            <span><Icon name="users" size={13} /> Four feedback categories</span>
          </div>
          <div className={`fr-connection fr-connection--${statusTone}`} role="status" aria-live="polite">
            <span className="fr-connection-dot" aria-hidden="true" />
            {statusLabel}
            {lastLoaded && !loading && !error && (
              <span className="fr-connection-time">Updated {lastLoaded.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
            )}
          </div>
        </div>
        <div className="fr-hero-visual" aria-hidden="true">
          <span className="fr-hero-ring fr-hero-ring--one" />
          <span className="fr-hero-ring fr-hero-ring--two" />
          <span className="fr-hero-star"><Icon name="star" size={38} /></span>
          <span className="fr-hero-quote"><Icon name="comment" size={20} /></span>
        </div>
      </section>

      <section className="fr-stats" aria-label="Your feedback participation">
        <div className="fr-stat">
          <span className="fr-stat-icon"><Icon name="star" size={18} /></span>
          <div><strong>{statValue(summary.available)}</strong><span>Available to rate</span></div>
        </div>
        <div className="fr-stat">
          <span className="fr-stat-icon fr-stat-icon--green"><Icon name="checkCircle" size={18} /></span>
          <div><strong>{statValue(summary.submitted)}</strong><span>Ratings submitted</span></div>
        </div>
        <div className="fr-stat">
          <span className="fr-stat-icon fr-stat-icon--violet"><Icon name="award" size={18} /></span>
          <div><strong>{statValue(summary.completedCategories)}</strong><span>Categories completed</span></div>
        </div>
        <div className="fr-stat fr-stat--privacy">
          <span className="fr-stat-icon fr-stat-icon--amber"><Icon name="lock" size={18} /></span>
          <div><strong>Private</strong><span>Teacher averages stay hidden</span></div>
        </div>
      </section>

      {notice && (
        <div className="fr-notice" role="status" aria-live="polite">
          <Icon name="checkCircle" size={17} />
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice('')} aria-label="Dismiss confirmation">
            <Icon name="x" size={15} />
          </button>
        </div>
      )}

      {error && hasAnyItems && (
        <div className="fr-alert fr-alert--error" role="alert">
          <Icon name="alertCircle" size={17} />
          <span>{error}</span>
          <button type="button" className="btn btn-outline btn-sm" onClick={() => load({ quiet: true })} disabled={loading || refreshing}>
            <Icon name="refresh" size={14} /> Retry
          </button>
        </div>
      )}

      <div className="fr-viewbar">
        <div className="fr-viewswitch" role="group" aria-label="Feedback view">
          <button
            type="button"
            className={view === 'available' ? 'is-active' : ''}
            aria-pressed={view === 'available'}
            onClick={() => { setView('available'); setSearch(''); }}
          >
            <Icon name="layers" size={15} /> Available
          </button>
          <button
            type="button"
            className={view === 'submissions' ? 'is-active' : ''}
            aria-pressed={view === 'submissions'}
            onClick={() => { setView('submissions'); setSearch(''); }}
          >
            <Icon name="history" size={15} /> My submissions
            {history.length > 0 && <span className="fr-view-count">{history.length}</span>}
          </button>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm fr-refresh"
          onClick={() => load({ quiet: hasAnyItems })}
          disabled={loading || refreshing}
        >
          {refreshing ? <span className="spinner spinner-sm" aria-hidden="true" /> : <Icon name="refresh" size={14} />}
          {refreshing ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {view === 'available' && (
        <>
          <div className="fr-tabs" role="tablist" aria-label="Feedback categories">
            {RATING_CATEGORIES.map((entry) => {
              const active = entry.key === tab;
              return (
                <button
                  key={entry.key}
                  ref={(el) => { tabRefs.current[entry.key] = el; }}
                  id={`rating-tab-${entry.key}`}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-controls={`rating-panel-${entry.key}`}
                  tabIndex={active ? 0 : -1}
                  className={`fr-tab${active ? ' is-active' : ''}`}
                  onClick={() => switchTab(entry.key)}
                  onKeyDown={(event) => onTabKeyDown(event, entry.key)}
                >
                  <span className="fr-tab-icon"><Icon name={entry.icon} size={17} /></span>
                  <span className="fr-tab-label">{entry.label}</span>
                  <span className="fr-tab-count">{counts[entry.targetType] || 0}</span>
                </button>
              );
            })}
          </div>

          <div className="fr-toolbar">
            <div className="fr-search">
              <Icon name="search" size={16} />
              <input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder={`Search ${category.label.toLowerCase()}…`}
                aria-label={`Search ${category.label}`}
              />
              {search && (
                <button type="button" onClick={() => setSearch('')} aria-label="Clear search">
                  <Icon name="x" size={14} />
                </button>
              )}
            </div>
            <label className="fr-select">
              <span>Status</span>
              <select value={filter} onChange={(event) => setFilter(event.target.value)} aria-label="Filter by rating status">
                <option value="all">All</option>
                <option value="unrated">Not rated</option>
                <option value="rated">Rated</option>
                <option value="closed">Closed / unavailable</option>
              </select>
            </label>
            <label className="fr-select">
              <span>Sort</span>
              <select value={sort} onChange={(event) => setSort(event.target.value)} aria-label="Sort feedback items">
                <option value="recommended">Recommended</option>
                <option value="name-asc">Name A–Z</option>
                <option value="name-desc">Name Z–A</option>
                {category.targetType === 'exam' && <option value="newest">Newest exam</option>}
              </select>
            </label>
            {hasFilters && (
              <button type="button" className="fr-clear" onClick={clearFilters}>
                Clear filters
              </button>
            )}
          </div>

          <section
            id={`rating-panel-${category.key}`}
            role="tabpanel"
            aria-labelledby={`rating-tab-${category.key}`}
            className="fr-panel"
            aria-busy={loading}
          >
            <div className="fr-panel-head">
              <div>
                <h2>{category.label}</h2>
                <p>{category.blurb}</p>
              </div>
              <span className="fr-panel-count">{loading ? 'Loading…' : `${visibleItems.length} shown`}</span>
            </div>

            {loading ? (
              <SkeletonGrid />
            ) : error && !hasAnyItems ? (
              <ErrorState
                title="We couldn't load your feedback"
                message="Check your connection and try again. Nothing has been submitted or changed."
                onRetry={() => load()}
              />
            ) : !hasAnyItems ? (
              <EmptyState
                icon="star"
                title="No feedback opportunities yet"
                hint="There are no items available for rating right now. New opportunities will appear here when they are published."
              />
            ) : items.length === 0 ? (
              <EmptyState
                icon={category.icon}
                title={`No ${category.label.toLowerCase()} to rate yet`}
                hint={`The other feedback categories stay available. New ${category.label.toLowerCase()} will appear here when the school publishes them.`}
              />
            ) : visibleItems.length === 0 ? (
              <EmptyState
                icon="search"
                title="No matching items"
                hint="Try another search term or clear your filters."
                action={(
                  <button type="button" className="btn btn-outline btn-sm" onClick={clearFilters}>
                    Clear filters
                  </button>
                )}
              />
            ) : (
              <>
                {summary.available === 0 && summary.submitted > 0 && filter === 'all' && !search.trim() && (
                  <div className="fr-caught-up" role="status">
                    <Icon name="checkCircle" size={18} />
                    <div>
                      <strong>You're all caught up</strong>
                      <span>You've completed the feedback currently available to you. You can still review or edit a submitted rating.</span>
                    </div>
                  </div>
                )}
                <div className="fr-grid">
                  {visibleItems.map((item) => (
                    <RatingCard
                      key={`${category.targetType}:${item.targetId}`}
                      item={item}
                      targetType={category.targetType}
                      onOpen={openWorkspace}
                    />
                  ))}
                </div>
              </>
            )}
          </section>
        </>
      )}

      {view === 'submissions' && (
        <section className="fr-history" aria-labelledby="my-submissions-title" aria-busy={loading}>
          <div className="fr-panel-head">
            <div>
              <h2 id="my-submissions-title">My submissions</h2>
              <p>Only your own feedback appears here. Other students' ratings are never shown.</p>
            </div>
            <span className="fr-panel-count">{loading ? 'Loading…' : `${filteredHistory.length} submitted`}</span>
          </div>

          <div className="fr-toolbar fr-toolbar--history">
            <div className="fr-search">
              <Icon name="search" size={16} />
              <input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search your submissions…"
                aria-label="Search your submissions"
              />
              {search && (
                <button type="button" onClick={() => setSearch('')} aria-label="Clear search">
                  <Icon name="x" size={14} />
                </button>
              )}
            </div>
          </div>

          {loading ? (
            <SkeletonGrid />
          ) : error && !hasAnyItems ? (
            <ErrorState
              title="We couldn't load your submissions"
              message="Check your connection and try again. Nothing has been submitted or changed."
              onRetry={() => load()}
            />
          ) : filteredHistory.length === 0 ? (
            history.length === 0 ? (
              <EmptyState
                icon="history"
                title="No feedback submitted yet"
                hint="Choose an item in Available and share your first rating. Your submissions will be listed here."
                action={(
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => setView('available')}>
                    Browse feedback
                  </button>
                )}
              />
            ) : (
              <EmptyState
                icon="search"
                title="No matching submissions"
                hint="Try another search term or clear your search."
                action={(
                  <button type="button" className="btn btn-outline btn-sm" onClick={() => setSearch('')}>
                    Clear search
                  </button>
                )}
              />
            )
          ) : (
            <div className="fr-history-list">
              {filteredHistory.map((entry) => {
                const score = ownScore(entry.criteria);
                const categoryMeta = CATEGORY_BY_TYPE[entry.targetType];
                return (
                  <article className="fr-history-row" key={`${entry.targetType}:${entry.targetId}`}>
                    <span className={`fr-history-icon fr-history-icon--${entry.targetType}`} aria-hidden="true">
                      <Icon name={categoryMeta?.icon || 'star'} size={18} />
                    </span>
                    <div className="fr-history-main">
                      <div className="fr-history-title">
                        <h3>{entry.name}</h3>
                        <span className={`fr-status fr-status--${entry.closed ? 'danger' : entry.unavailable ? 'neutral' : 'success'}`}>
                          <span className="fr-status-dot" aria-hidden="true" />
                          {entry.closed ? 'Closed' : entry.unavailable ? 'Unavailable' : 'Submitted'}
                        </span>
                      </div>
                      <p>{entry.subtitle || humanize(entry.targetType)}</p>
                      <div className="fr-history-meta">
                        <span><Icon name="calendar" size={13} /> {formatDate(entry.submittedAt) || 'Date unavailable'}</span>
                        <span>{categoryMeta?.label}</span>
                        <span>{entry.criteria.length} criteria rated</span>
                      </div>
                      {entry.review && <p className="fr-history-review">“{entry.review}”</p>}
                    </div>
                    <div className="fr-history-side">
                      <div className="fr-history-score">
                        <StarRating value={score} readOnly size="sm" />
                        <strong>{score.toFixed(1)}</strong>
                      </div>
                      {entry.editable ? (
                        <button
                          type="button"
                          className="btn btn-outline btn-sm"
                          onClick={() => openHistory(entry)}
                        >
                          <Icon name="edit" size={14} /> Edit rating
                        </button>
                      ) : (
                        <span className="fr-history-locked">
                          <Icon name="lock" size={13} />
                          {entry.closed ? 'Rating closed' : 'Editing unavailable'}
                        </span>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {workspace && (
        <RatingWorkspace
          key={`${workspace.targetType}:${workspace.item.targetId}`}
          open
          item={workspace.item}
          targetType={workspace.targetType}
          onClose={closeWorkspace}
          onSubmit={submitRating}
          submitting={submitting}
          serverError={submitError}
        />
      )}
    </div>
  );
}
