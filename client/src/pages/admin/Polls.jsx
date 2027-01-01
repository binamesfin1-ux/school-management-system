import { useEffect, useMemo, useState } from 'react';
import api from '../../api';
import Icon from '../../components/Icon';
import Modal from '../../components/ui/Modal';
import RowMenu from '../../components/ui/RowMenu';
import '../pages.css';
import './pollsAdmin.css';

function fmtTime(d) {
  if (!d) return '—';
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  });
}

function fmtShort(d) {
  if (!d) return '';
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  });
}

function pollState(p) {
  if (p.state) return p.state;
  if (p.status === 'draft') return 'draft';
  if (p.status === 'closed' || p.closed) return 'closed';
  if (p.openingDate && new Date(p.openingDate).getTime() > Date.now()) return 'upcoming';
  if (p.closingDate && new Date(p.closingDate).getTime() <= Date.now()) return 'closed';
  return 'open';
}

function stateLabel(state) {
  if (state === 'draft') return 'Draft';
  if (state === 'upcoming') return 'Upcoming';
  if (state === 'closed') return 'Closed';
  return 'Open';
}

function stateIcon(state) {
  if (state === 'draft') return 'edit';
  if (state === 'upcoming') return 'clock';
  if (state === 'closed') return 'lock';
  return 'zap';
}

function stateTone(state) {
  if (state === 'upcoming') return 'violet';
  if (state === 'draft') return 'amber';
  if (state === 'closed') return 'slate';
  return 'green';
}

function audienceLabel(p) {
  const a = p.audience || {};
  const parts = [];
  if (a.gradeLevel) parts.push(`Grade ${a.gradeLevel}`);
  if (a.section) parts.push(`Section ${a.section}`);
  if (a.stream) parts.push(a.stream);
  return parts.length ? parts.join(' · ') : 'Whole school';
}

function timingLabel(p, state) {
  if (state === 'upcoming') {
    return p.openingDate ? `Opens ${fmtShort(p.openingDate)}` : 'Opening soon';
  }
  if (state === 'closed') {
    const when = p.closedAt || p.closingDate;
    return when ? `Closed ${fmtShort(when)}` : 'Closed';
  }
  if (state === 'draft') {
    return p.openingDate ? `Planned ${fmtShort(p.openingDate)}` : 'Not scheduled';
  }
  return p.closingDate ? `Closes ${fmtShort(p.closingDate)}` : 'No closing date';
}

function resultsRule(p) {
  if (p.resultsPolicy === 'after_vote') return 'After a student votes';
  if (p.resultsPolicy === 'after_close') return 'When the poll closes';
  if (p.resultsPolicy === 'scheduled') return p.resultsReleaseAt ? `Scheduled ${fmtTime(p.resultsReleaseAt)}` : 'Scheduled';
  return 'Visible while open';
}

function formResultsNote(policy) {
  if (policy === 'after_vote') return 'Students see results only after they submit a vote.';
  if (policy === 'after_close') return 'Students see results after the poll closes.';
  if (policy === 'scheduled') return 'Students see results after the release time you choose.';
  return 'Results are always visible to staff. This rule controls when students can see them.';
}

const STATUS_TABS = [
  { key: 'all', label: 'All polls' },
  { key: 'open', label: 'Open' },
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'draft', label: 'Drafts' },
  { key: 'closed', label: 'Closed' }
];

const CATEGORY_SUGGESTIONS = ['General', 'Academics', 'Events', 'Sports', 'Facilities', 'Wellbeing', 'Clubs'];

const EMPTY_FORM = {
  title: '',
  description: '',
  category: 'General',
  options: ['', ''],
  multiple: false,
  openingDate: '',
  closingDate: '',
  gradeLevel: '',
  section: '',
  stream: '',
  anonymous: false,
  allowVoteChange: true,
  resultsPolicy: 'always',
  resultsReleaseAt: ''
};

function StatCard({ icon, label, value, hint, tone, active, loading, onClick }) {
  return (
    <button
      type="button"
      className={`ap-stat ap-tone-${tone}${active ? ' is-active' : ''}`}
      onClick={onClick}
      aria-pressed={active}
      disabled={loading}
    >
      <span className="ap-stat-icon"><Icon name={icon} size={19} /></span>
      <span className="ap-stat-copy">
        <span className="ap-stat-value">{loading ? '—' : value}</span>
        <span className="ap-stat-label">{label}</span>
        <span className="ap-stat-hint">{hint}</span>
      </span>
    </button>
  );
}

function CardSkeleton() {
  return (
    <div className="ap-card ap-card-skeleton" aria-hidden="true">
      <span className="ap-skeleton-line is-short" />
      <span className="ap-skeleton-line is-title" />
      <span className="ap-skeleton-line" />
      <span className="ap-skeleton-line is-medium" />
      <span className="ap-skeleton-line is-block" />
      <span className="ap-skeleton-line" />
    </div>
  );
}

function Field({ label, hint, className = '', children }) {
  return (
    <label className={`ap-field ${className}`.trim()}>
      <span className="ap-field-label">{label}</span>
      {children}
      {hint && <span className="ap-field-hint">{hint}</span>}
    </label>
  );
}

function ToggleCard({ checked, onChange, disabled, icon, title, description }) {
  return (
    <label className={`ap-toggle-card${checked ? ' is-checked' : ''}${disabled ? ' is-disabled' : ''}`}>
      <input
        type="checkbox"
        checked={checked}
        onChange={onChange}
        disabled={disabled}
      />
      <span className="ap-toggle-icon"><Icon name={icon} size={17} /></span>
      <span className="ap-toggle-copy">
        <strong>{title}</strong>
        <span>{description}</span>
      </span>
      <span className="ap-switch" aria-hidden="true"><span /></span>
    </label>
  );
}

export default function Polls() {
  const [polls, setPolls] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [flash, setFlash] = useState(null);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [sort, setSort] = useState('newest');
  const [composerOpen, setComposerOpen] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState('');
  const [creating, setCreating] = useState('');
  const [acting, setActing] = useState('');

  const load = async ({ mode = 'initial' } = {}) => {
    if (mode === 'initial') setLoading(true);
    else if (mode === 'refresh') setRefreshing(true);
    try {
      const res = await api.get('/polls');
      setPolls(res.data.polls || []);
    } catch (e) {
      setFlash({ tone: 'error', text: e.response?.data?.error || 'Failed to load polls.' });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const counts = useMemo(() => {
    const base = { all: polls.length, open: 0, upcoming: 0, draft: 0, closed: 0 };
    polls.forEach(poll => {
      const state = pollState(poll);
      if (base[state] !== undefined) base[state] += 1;
    });
    return base;
  }, [polls]);

  const totalVotes = useMemo(
    () => polls.reduce((sum, poll) => sum + Number(poll.totalVotes || 0), 0),
    [polls]
  );

  const categories = useMemo(() => {
    const set = new Set(polls.map(poll => poll.category || 'General').filter(Boolean));
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [polls]);

  const visiblePolls = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = polls.filter(poll => {
      const state = pollState(poll);
      if (statusFilter !== 'all' && state !== statusFilter) return false;
      if (categoryFilter !== 'all' && (poll.category || 'General') !== categoryFilter) return false;
      if (!needle) return true;
      return [
        poll.title,
        poll.description,
        poll.category,
        poll.createdByName,
        audienceLabel(poll),
        ...(poll.options || [])
      ]
        .filter(Boolean)
        .some(value => String(value).toLowerCase().includes(needle));
    });

    const closingTime = (poll) => {
      if (!poll.closingDate) return Number.MAX_SAFE_INTEGER;
      const time = new Date(poll.closingDate).getTime();
      return Number.isNaN(time) ? Number.MAX_SAFE_INTEGER : time;
    };
    const createdTime = (poll) => {
      const time = new Date(poll.createdAt || poll.publishedAt || 0).getTime();
      return Number.isNaN(time) ? 0 : time;
    };

    return [...filtered].sort((a, b) => {
      if (sort === 'closing') return closingTime(a) - closingTime(b);
      if (sort === 'votes') return Number(b.totalVotes || 0) - Number(a.totalVotes || 0);
      if (sort === 'title') return String(a.title || '').localeCompare(String(b.title || ''));
      return createdTime(b) - createdTime(a);
    });
  }, [polls, query, statusFilter, categoryFilter, sort]);

  const hasFilters = Boolean(query.trim()) || statusFilter !== 'all' || categoryFilter !== 'all' || sort !== 'newest';

  function clearFilters() {
    setQuery('');
    setStatusFilter('all');
    setCategoryFilter('all');
    setSort('newest');
  }

  function openComposer() {
    setForm(EMPTY_FORM);
    setFormError('');
    setComposerOpen(true);
  }

  function closeComposer() {
    if (creating) return;
    setComposerOpen(false);
    setFormError('');
  }

  const set = (key, value) => {
    setForm(current => ({ ...current, [key]: value }));
    if (formError) setFormError('');
  };

  const setOption = (index, value) => {
    setForm(current => {
      const options = current.options.map((option, i) => (i === index ? value : option));
      return { ...current, options };
    });
    if (formError) setFormError('');
  };

  const addOption = () => {
    setForm(current => (
      current.options.length >= 20
        ? current
        : { ...current, options: [...current.options, ''] }
    ));
  };

  const removeOption = (index) => {
    setForm(current => {
      if (current.options.length <= 2) return current;
      return { ...current, options: current.options.filter((_, i) => i !== index) };
    });
  };

  const create = async (status) => {
    const title = form.title.trim();
    const options = form.options.map(item => item.trim()).filter(Boolean);
    if (!title) { setFormError('Enter a poll title.'); return; }
    if (options.length < 2) { setFormError('Add at least two poll options.'); return; }
    const unique = new Set(options.map(option => option.toLocaleLowerCase()));
    if (unique.size !== options.length) { setFormError('Poll options must be different from one another.'); return; }
    if (form.openingDate && form.closingDate
      && new Date(form.closingDate).getTime() <= new Date(form.openingDate).getTime()) {
      setFormError('The closing time must be after the opening time.');
      return;
    }
    if (form.closingDate && new Date(form.closingDate).getTime() <= Date.now()) {
      setFormError('The closing time must be in the future.');
      return;
    }
    if (form.resultsPolicy === 'scheduled' && !form.resultsReleaseAt) {
      setFormError('Choose when results should be released.');
      return;
    }
    if (form.resultsPolicy === 'scheduled'
      && new Date(form.resultsReleaseAt).getTime() <= Date.now()) {
      setFormError('The results release time must be in the future.');
      return;
    }

    setCreating(status);
    setFormError('');
    try {
      await api.post('/polls', {
        title,
        description: form.description.trim(),
        category: form.category.trim() || 'General',
        options,
        multiple: form.multiple,
        openingDate: form.openingDate || null,
        closingDate: form.closingDate || null,
        gradeLevel: form.gradeLevel || null,
        section: form.section.trim(),
        stream: form.stream.trim(),
        anonymous: form.anonymous,
        allowVoteChange: form.anonymous ? false : form.allowVoteChange,
        resultsPolicy: form.resultsPolicy,
        resultsReleaseAt: form.resultsPolicy === 'scheduled' ? form.resultsReleaseAt : null,
        status
      });
      setComposerOpen(false);
      setForm(EMPTY_FORM);
      setFlash({
        tone: 'success',
        text: status === 'draft'
          ? 'Poll saved as a draft. Publish it when you are ready.'
          : 'Poll published to its audience.'
      });
      await load({ mode: 'silent' });
    } catch (err) {
      setFormError(err.response?.data?.error || 'Failed to create poll.');
    }
    setCreating('');
  };

  const publish = async (p) => {
    if (!window.confirm(`Publish "${p.title}" to ${audienceLabel(p)}?`)) return;
    setActing(p._id);
    setFlash(null);
    try {
      await api.post(`/polls/${p._id}/publish`);
      await load({ mode: 'silent' });
      setFlash({ tone: 'success', text: 'Poll published.' });
    } catch (e) {
      setFlash({ tone: 'error', text: e.response?.data?.error || 'Failed to publish poll.' });
    }
    setActing('');
  };

  const closePoll = async (p) => {
    if (!window.confirm(`Close poll "${p.title}"? Students will no longer be able to vote.`)) return;
    setActing(p._id);
    setFlash(null);
    try {
      await api.post(`/polls/${p._id}/close`);
      await load({ mode: 'silent' });
      setFlash({ tone: 'success', text: 'Poll closed.' });
    } catch (e) {
      setFlash({ tone: 'error', text: e.response?.data?.error || 'Failed to close poll.' });
    }
    setActing('');
  };

  const del = async (p) => {
    if (!window.confirm(`Delete poll "${p.title}" and all its votes? This cannot be undone.`)) return;
    setActing(p._id);
    setFlash(null);
    try {
      await api.delete(`/polls/${p._id}`);
      await load({ mode: 'silent' });
      setFlash({ tone: 'success', text: 'Poll deleted.' });
    } catch (e) {
      setFlash({ tone: 'error', text: e.response?.data?.error || 'Failed to delete poll.' });
    }
    setActing('');
  };

  return (
    <div className="ap-page">
      <header className="ap-hero">
        <div className="ap-hero-copy">
          <span className="ap-eyebrow"><Icon name="poll" size={14} />School polls</span>
          <h1>Polls &amp; student voice</h1>
          <p>
            Create a poll, choose who can take part, and control when students see the results.
            Every response is recorded through the school&apos;s official polling system.
          </p>
          <div className="ap-hero-meta">
            <span><Icon name="activity" size={14} />{counts.open} open now</span>
            <span><Icon name="users" size={14} />{totalVotes} response{totalVotes === 1 ? '' : 's'} recorded</span>
            <span><Icon name="shield" size={14} />One vote per student</span>
          </div>
        </div>
        <div className="ap-hero-actions">
          <button
            type="button"
            className="btn btn-ghost ap-refresh-btn"
            onClick={() => load({ mode: 'refresh' })}
            disabled={refreshing}
          >
            <Icon name="refresh" size={16} />{refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
          <button type="button" className="btn btn-primary" onClick={openComposer}>
            <Icon name="plus" size={17} />New poll
          </button>
        </div>
      </header>

      {flash && (
        <div className={`ap-flash is-${flash.tone}`} role={flash.tone === 'error' ? 'alert' : 'status'}>
          <Icon name={flash.tone === 'error' ? 'alertCircle' : 'checkCircle'} size={17} />
          <span>{flash.text}</span>
          <button type="button" onClick={() => setFlash(null)} aria-label="Dismiss message">
            <Icon name="x" size={15} />
          </button>
        </div>
      )}

      <section className="ap-stats" aria-label="Poll summary">
        <StatCard
          icon="poll"
          tone="blue"
          label="All polls"
          value={counts.all}
          hint="Every poll in the school"
          active={statusFilter === 'all'}
          loading={loading}
          onClick={() => setStatusFilter('all')}
        />
        <StatCard
          icon="zap"
          tone="green"
          label="Open now"
          value={counts.open}
          hint="Accepting student votes"
          active={statusFilter === 'open'}
          loading={loading}
          onClick={() => setStatusFilter('open')}
        />
        <StatCard
          icon="clock"
          tone="violet"
          label="Upcoming"
          value={counts.upcoming}
          hint="Published with a future start"
          active={statusFilter === 'upcoming'}
          loading={loading}
          onClick={() => setStatusFilter('upcoming')}
        />
        <StatCard
          icon="edit"
          tone="amber"
          label="Drafts"
          value={counts.draft}
          hint="Visible only to staff"
          active={statusFilter === 'draft'}
          loading={loading}
          onClick={() => setStatusFilter('draft')}
        />
        <StatCard
          icon="lock"
          tone="slate"
          label="Closed"
          value={counts.closed}
          hint="Voting has ended"
          active={statusFilter === 'closed'}
          loading={loading}
          onClick={() => setStatusFilter('closed')}
        />
      </section>

      <section className="ap-toolbar" aria-label="Poll filters">
        <div className="ap-tabs" role="group" aria-label="Filter by status">
          {STATUS_TABS.map(tab => (
            <button
              key={tab.key}
              type="button"
              className={statusFilter === tab.key ? 'is-active' : ''}
              onClick={() => setStatusFilter(tab.key)}
              aria-pressed={statusFilter === tab.key}
            >
              {tab.label}
              <span>{counts[tab.key]}</span>
            </button>
          ))}
        </div>
        <div className="ap-controls">
          <label className="ap-search">
            <span className="ap-visually-hidden">Search polls</span>
            <Icon name="search" size={16} />
            <input
              type="search"
              value={query}
              onChange={event => setQuery(event.target.value)}
              placeholder="Search polls, options or audience"
            />
            {query && (
              <button type="button" onClick={() => setQuery('')} aria-label="Clear search">
                <Icon name="x" size={14} />
              </button>
            )}
          </label>
          <label className="ap-select">
            <span className="ap-visually-hidden">Filter by category</span>
            <Icon name="filter" size={15} />
            <select value={categoryFilter} onChange={event => setCategoryFilter(event.target.value)}>
              <option value="all">All categories</option>
              {categories.map(category => (
                <option key={category} value={category}>{category}</option>
              ))}
            </select>
          </label>
          <label className="ap-select">
            <span className="ap-visually-hidden">Sort polls</span>
            <Icon name="layers" size={15} />
            <select value={sort} onChange={event => setSort(event.target.value)}>
              <option value="newest">Newest first</option>
              <option value="closing">Closing soonest</option>
              <option value="votes">Most responses</option>
              <option value="title">Title A–Z</option>
            </select>
          </label>
          {hasFilters && (
            <button type="button" className="ap-clear" onClick={clearFilters}>
              <Icon name="x" size={14} />Clear filters
            </button>
          )}
        </div>
      </section>

      {loading ? (
        <div className="ap-grid" aria-busy="true">
          {[0, 1, 2, 3].map(item => <CardSkeleton key={item} />)}
        </div>
      ) : polls.length === 0 ? (
        <div className="ap-empty">
          <span className="ap-empty-icon"><Icon name="poll" size={32} /></span>
          <span className="ap-eyebrow">Student voice</span>
          <h2>No polls yet</h2>
          <p>Create your first poll to gather feedback from students, a class or the whole school.</p>
          <button type="button" className="btn btn-primary" onClick={openComposer}>
            <Icon name="plus" size={16} />Create a poll
          </button>
        </div>
      ) : visiblePolls.length === 0 ? (
        <div className="ap-empty">
          <span className="ap-empty-icon"><Icon name="search" size={30} /></span>
          <span className="ap-eyebrow">No matches</span>
          <h2>No polls match these filters</h2>
          <p>Try another search, status or category. Every poll is still in the school&apos;s list.</p>
          <button type="button" className="btn btn-primary" onClick={clearFilters}>
            <Icon name="refresh" size={15} />Clear filters
          </button>
        </div>
      ) : (
        <>
          <div className="ap-list-head">
            <span>
              Showing <strong>{visiblePolls.length}</strong> of {polls.length} poll{polls.length === 1 ? '' : 's'}
            </span>
            {hasFilters && <span className="ap-filter-chip">Filtered</span>}
          </div>
          <div className="ap-grid">
            {visiblePolls.map(p => {
              const state = pollState(p);
              const tone = stateTone(state);
              const draft = state === 'draft';
              const closed = state === 'closed';
              const total = Number(p.totalVotes || 0);
              const menu = [
                draft && {
                  label: 'Publish poll',
                  key: 'publish',
                  icon: 'send',
                  disabled: acting === p._id,
                  onClick: () => publish(p)
                },
                !draft && !closed && {
                  label: 'Close poll',
                  key: 'close',
                  icon: 'lock',
                  disabled: acting === p._id,
                  onClick: () => closePoll(p)
                },
                { divider: true },
                {
                  label: 'Delete poll',
                  key: 'delete',
                  icon: 'trash',
                  danger: true,
                  disabled: acting === p._id,
                  onClick: () => del(p)
                }
              ].filter(Boolean);

              return (
                <article key={p._id} className={`ap-card ap-tone-${tone}${draft ? ' is-draft' : ''}`}>
                  <div className="ap-card-top">
                    <div className="ap-card-badges">
                      <span className="ap-category"><Icon name="tag" size={12} />{p.category || 'General'}</span>
                      <span className="ap-status">
                        <Icon name={stateIcon(state)} size={12} />{stateLabel(state)}
                      </span>
                    </div>
                    <RowMenu title="Poll actions" items={menu} />
                  </div>

                  <h3 className="ap-card-title">{p.title}</h3>
                  <p className="ap-card-desc">
                    {p.description || 'No description was added. Open the poll to review its options and rules.'}
                  </p>

                  <div className="ap-card-facts">
                    <span><Icon name="users" size={14} />{audienceLabel(p)}</span>
                    <span><Icon name="calendar" size={14} />{timingLabel(p, state)}</span>
                    <span><Icon name={p.anonymous ? 'lock' : 'eye'} size={14} />{p.anonymous ? 'Private choice' : 'Named records kept private'}</span>
                    <span><Icon name="listChecks" size={14} />{p.multiple ? 'Multiple choice' : 'Single choice'} · {p.optionCount || p.options?.length || 0} options</span>
                  </div>

                  {draft && (
                    <div className="ap-draft-note">
                      <Icon name="edit" size={15} />
                      <span>Only staff can see this draft. Publish it from the actions menu when it is ready.</span>
                    </div>
                  )}

                  <div className="ap-options">
                    <div className="ap-options-head">
                      <span className="ap-eyebrow">Option breakdown</span>
                      <span>{total} vote{total === 1 ? '' : 's'} cast</span>
                    </div>
                    <ul className="ap-option-list">
                      {(p.options || []).map((option, index) => {
                        const count = p.voteCounts?.[index] || 0;
                        const pct = total ? Math.round((count / total) * 100) : 0;
                        return (
                          <li key={index}>
                            <div className="ap-option-label">
                              <span>{option}</span>
                              <span>{count} · {pct}%</span>
                            </div>
                            <div
                              className="ap-option-track"
                              role="progressbar"
                              aria-label={`${option}: ${count} of ${total} votes`}
                              aria-valuemin={0}
                              aria-valuemax={100}
                              aria-valuenow={pct}
                            >
                              <span style={{ width: `${total ? Math.max(2, Math.min(100, pct)) : 0}%` }} />
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                    {total === 0 && (
                      <p className="ap-options-empty">
                        {draft ? 'Publish the poll to open voting.' : 'No responses yet.'}
                      </p>
                    )}
                  </div>

                  <div className="ap-card-footer">
                    <div className="ap-card-footer-copy">
                      <span><Icon name="user" size={13} />{p.createdByName || 'Admin'}</span>
                      <span><Icon name="eye" size={13} />Student results: {resultsRule(p)}</span>
                      <span><Icon name="clock" size={13} />
                        {p.openingDate ? `Opens ${fmtTime(p.openingDate)}` : 'Opens immediately'}
                        {' · '}
                        {p.closingDate ? `Closes ${fmtTime(p.closingDate)}` : 'No closing date'}
                      </span>
                      {p.allowVoteChange === false && (
                        <span><Icon name="lock" size={13} />Vote changes off</span>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}

      <Modal
        open={composerOpen}
        onClose={closeComposer}
        title={(
          <span className="ap-modal-title">
            <span className="ap-modal-title-icon"><Icon name="poll" size={16} /></span>
            Create a new poll
          </span>
        )}
        maxWidth={880}
        footer={(
          <>
            <button type="button" className="btn btn-ghost" onClick={closeComposer} disabled={Boolean(creating)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => create('draft')}
              disabled={Boolean(creating)}
            >
              {creating === 'draft' ? 'Saving…' : 'Save as draft'}
            </button>
            <button
              type="submit"
              form="poll-composer-form"
              className="btn btn-primary"
              disabled={Boolean(creating)}
            >
              <Icon name="send" size={15} />{creating === 'open' ? 'Publishing…' : 'Publish poll'}
            </button>
          </>
        )}
      >
        <form
          id="poll-composer-form"
          className="ap-form"
          onSubmit={event => { event.preventDefault(); create('open'); }}
        >
          {formError && (
            <div className="ap-form-error" role="alert">
              <Icon name="alertCircle" size={17} />
              <span>{formError}</span>
            </div>
          )}

          <section className="ap-form-section">
            <div className="ap-form-section-head">
              <span className="ap-step">1</span>
              <div>
                <h3>Poll details</h3>
                <p>The question students will see at the top of the poll.</p>
              </div>
            </div>
            <div className="ap-form-grid">
              <Field label="Poll title" className="ap-span-2">
                <input
                  value={form.title}
                  onChange={event => set('title', event.target.value)}
                  placeholder="What should students decide?"
                  maxLength={200}
                  autoFocus
                />
              </Field>
              <Field label="Category" hint="Used for filtering and the category badge.">
                <input
                  value={form.category}
                  onChange={event => set('category', event.target.value)}
                  placeholder="General"
                  maxLength={80}
                  list="ap-category-suggestions"
                />
                <datalist id="ap-category-suggestions">
                  {CATEGORY_SUGGESTIONS.map(item => <option key={item} value={item} />)}
                </datalist>
              </Field>
              <Field label="Description" hint="Optional context shown before students vote." className="ap-span-2">
                <textarea
                  value={form.description}
                  onChange={event => set('description', event.target.value)}
                  placeholder="Add context students need before voting"
                  rows={3}
                  maxLength={4000}
                />
              </Field>
            </div>
          </section>

          <section className="ap-form-section">
            <div className="ap-form-section-head">
              <span className="ap-step">2</span>
              <div>
                <h3>Answer options</h3>
                <p>Add between 2 and 20 choices. Options must be different from one another.</p>
              </div>
            </div>
            <div className="ap-option-editor">
              {form.options.map((option, index) => (
                <div className="ap-option-row" key={index}>
                  <span className="ap-option-index">{index + 1}</span>
                  <input
                    value={option}
                    onChange={event => setOption(index, event.target.value)}
                    placeholder={`Option ${index + 1}`}
                    maxLength={200}
                    aria-label={`Option ${index + 1}`}
                  />
                  <button
                    type="button"
                    className="ap-option-remove"
                    onClick={() => removeOption(index)}
                    disabled={form.options.length <= 2}
                    aria-label={`Remove option ${index + 1}`}
                    title={form.options.length <= 2 ? 'At least two options are required' : 'Remove option'}
                  >
                    <Icon name="x" size={15} />
                  </button>
                </div>
              ))}
              <button
                type="button"
                className="ap-add-option"
                onClick={addOption}
                disabled={form.options.length >= 20}
              >
                <Icon name="plus" size={15} />Add another option
              </button>
            </div>
            <div className="ap-toggle-grid">
              <ToggleCard
                checked={form.multiple}
                onChange={event => set('multiple', event.target.checked)}
                icon="listChecks"
                title="Allow multiple choices"
                description="Students may select more than one option."
              />
              <ToggleCard
                checked={form.anonymous}
                onChange={event => {
                  const checked = event.target.checked;
                  setForm(current => ({
                    ...current,
                    anonymous: checked,
                    allowVoteChange: checked ? false : current.allowVoteChange
                  }));
                  if (formError) setFormError('');
                }}
                icon="lock"
                title="Private choice"
                description="Hide individual selections; only totals are shown."
              />
              <ToggleCard
                checked={form.allowVoteChange && !form.anonymous}
                onChange={event => set('allowVoteChange', event.target.checked)}
                disabled={form.anonymous}
                icon="refresh"
                title="Allow vote changes while open"
                description={form.anonymous ? 'Unavailable for private-choice polls.' : 'Students can revise their vote while the poll is open.'}
              />
            </div>
          </section>

          <section className="ap-form-section">
            <div className="ap-form-section-head">
              <span className="ap-step">3</span>
              <div>
                <h3>Schedule &amp; audience</h3>
                <p>Leave the audience blank to share the poll with the whole school.</p>
              </div>
            </div>
            <div className="ap-form-grid">
              <Field label="Opening date" hint="Optional. Voting opens immediately when left blank.">
                <input
                  type="datetime-local"
                  value={form.openingDate}
                  onChange={event => set('openingDate', event.target.value)}
                />
              </Field>
              <Field label="Closing date" hint="Optional. The poll stays open until staff close it when blank.">
                <input
                  type="datetime-local"
                  value={form.closingDate}
                  onChange={event => set('closingDate', event.target.value)}
                />
              </Field>
              <Field label="Audience grade">
                <select value={form.gradeLevel} onChange={event => set('gradeLevel', event.target.value)}>
                  <option value="">Whole school</option>
                  {Array.from({ length: 12 }, (_, i) => i + 1).map(grade => (
                    <option key={grade} value={grade}>Grade {grade}</option>
                  ))}
                </select>
              </Field>
              <div className="ap-form-pair">
                <Field label="Audience section">
                  <input
                    value={form.section}
                    onChange={event => set('section', event.target.value)}
                    placeholder="e.g. A"
                    maxLength={30}
                  />
                </Field>
                <Field label="Audience stream">
                  <input
                    value={form.stream}
                    onChange={event => set('stream', event.target.value)}
                    placeholder="e.g. Natural"
                    maxLength={30}
                  />
                </Field>
              </div>
            </div>
          </section>

          <section className="ap-form-section">
            <div className="ap-form-section-head">
              <span className="ap-step">4</span>
              <div>
                <h3>Student results release</h3>
                <p>Staff always see live results. Choose when students can see them.</p>
              </div>
            </div>
            <div className="ap-form-grid">
              <Field label="Release rule" className="ap-span-2">
                <select value={form.resultsPolicy} onChange={event => set('resultsPolicy', event.target.value)}>
                  <option value="always">Visible while the poll is open</option>
                  <option value="after_vote">After a student votes</option>
                  <option value="after_close">When the poll closes</option>
                  <option value="scheduled">At a scheduled time</option>
                </select>
              </Field>
              {form.resultsPolicy === 'scheduled' && (
                <Field label="Results release time" className="ap-span-2">
                  <input
                    type="datetime-local"
                    value={form.resultsReleaseAt}
                    onChange={event => set('resultsReleaseAt', event.target.value)}
                  />
                </Field>
              )}
            </div>
            <div className="ap-form-note">
              <Icon name="info" size={16} />
              <span>
                {formResultsNote(form.resultsPolicy)}
                {form.anonymous && ' Private-choice polls do not allow vote changes, so the recorded choice cannot be reviewed or edited.'}
              </span>
            </div>
          </section>
        </form>
      </Modal>
    </div>
  );
}
