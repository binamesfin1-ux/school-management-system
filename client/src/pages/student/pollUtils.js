// Helpers for the Student Polls & Voice Center.
//
// Everything here is derived from the poll record returned by the API. There is
// deliberately no sample data and no local "fake vote" state: a poll is only
// current if the server says it is, and result bars are only rendered when the
// server has allowed results to be released.

export const POLL_VIEWS = [
  { key: 'all', label: 'All polls' },
  { key: 'open', label: 'Open' },
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'voted', label: 'Voted' },
  { key: 'results', label: 'Results' },
  { key: 'closed', label: 'Closed' }
];

export const DEADLINE_OPTIONS = [
  { value: 'all', label: 'Any closing date' },
  { value: '24h', label: 'Closing in 24 hours' },
  { value: '7d', label: 'Closing in 7 days' },
  { value: 'none', label: 'No closing date' }
];

export const SORT_OPTIONS = [
  { value: 'closing', label: 'Closing soonest' },
  { value: 'newest', label: 'Newest first' },
  { value: 'title', label: 'Title A–Z' },
  { value: 'voted', label: 'Recently voted' }
];

export function asDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDateTime(value) {
  const date = asDate(value);
  if (!date) return '';
  return date.toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  });
}

export function formatShortDate(value) {
  const date = asDate(value);
  if (!date) return '';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function formatTime(value) {
  const date = asDate(value);
  if (!date) return '';
  return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

export function pollState(poll) {
  if (poll?.state) return poll.state;
  if (poll?.status === 'draft') return 'draft';
  if (poll?.status === 'closed' || poll?.closed) return 'closed';
  const now = Date.now();
  if (poll?.openingDate && new Date(poll.openingDate).getTime() > now) return 'upcoming';
  if (poll?.closingDate && new Date(poll.closingDate).getTime() <= now) return 'closed';
  return 'open';
}

export function isOpen(poll) { return pollState(poll) === 'open'; }
export function isUpcoming(poll) { return pollState(poll) === 'upcoming'; }
export function isClosed(poll) { return pollState(poll) === 'closed'; }

export function stateLabel(poll) {
  const state = pollState(poll);
  if (state === 'upcoming') return 'Upcoming';
  if (state === 'closed') return poll.resultsAvailable ? 'Results available' : 'Closed';
  return 'Open for votes';
}

export function stateTone(poll) {
  const state = pollState(poll);
  if (state === 'upcoming') return 'upcoming';
  if (state === 'closed') return poll.resultsAvailable ? 'results' : 'closed';
  return 'open';
}

export function timingInfo(poll, now = new Date()) {
  const state = pollState(poll);
  const opening = asDate(poll.openingDate);
  const closing = asDate(poll.closingDate);
  if (state === 'upcoming' && opening) {
    return {
      label: `Opens ${formatDateTime(opening)}`,
      detail: relativeDistance(opening, now, 'until opening')
    };
  }
  if (state === 'open') {
    if (!closing) return { label: 'No closing date', detail: 'Open until the school closes it' };
    return {
      label: `Closes ${formatDateTime(closing)}`,
      detail: relativeDistance(closing, now, 'left to vote')
    };
  }
  if (state === 'closed') {
    const when = poll.closedAt || closing;
    return {
      label: when ? `Closed ${formatShortDate(when)}` : 'Closed',
      detail: poll.resultsAvailable ? 'Results are available' : 'Results have not been released'
    };
  }
  return { label: 'Draft', detail: 'Not published to students' };
}

function relativeDistance(target, now, suffix) {
  const diff = target.getTime() - now.getTime();
  const abs = Math.abs(diff);
  const minutes = Math.round(abs / 60000);
  const hours = Math.round(abs / 3600000);
  const days = Math.round(abs / 86400000);
  let amount;
  if (minutes < 60) amount = `${minutes} min`;
  else if (hours < 48) amount = `${hours} hr`;
  else amount = `${days} days`;
  if (diff <= 0) return suffix === 'left to vote' ? 'Closed' : 'Opening time passed';
  return `${amount} ${suffix}`;
}

export function resultsPolicyLabel(poll) {
  if (poll.resultsPolicy === 'after_vote') return 'Results unlock after you vote.';
  if (poll.resultsPolicy === 'after_close') return 'Results unlock when the poll closes.';
  if (poll.resultsPolicy === 'scheduled') {
    const date = asDate(poll.resultsReleaseAt);
    return date ? `Results release ${formatDateTime(date)}.` : 'Results release after review.';
  }
  return 'Results are visible while the poll is open.';
}

export function audienceLabel(poll) {
  const audience = poll.audience || {};
  const parts = [];
  if (audience.gradeLevel) parts.push(`Grade ${audience.gradeLevel}`);
  if (audience.section) parts.push(`Section ${audience.section}`);
  if (audience.stream) parts.push(audience.stream);
  return parts.length ? parts.join(' · ') : 'All students';
}

export function searchMatches(poll, query) {
  const needle = String(query || '').trim().toLowerCase();
  if (!needle) return true;
  return [
    poll.title,
    poll.description,
    poll.category,
    poll.createdByName,
    ...(poll.options || [])
  ]
    .filter(Boolean)
    .some(value => String(value).toLowerCase().includes(needle));
}

export function deadlineMatches(poll, range, now = new Date()) {
  if (range === 'all') return true;
  const closing = asDate(poll.closingDate);
  if (range === 'none') return !closing;
  if (!closing) return false;
  const diff = closing.getTime() - now.getTime();
  if (diff < 0) return false;
  if (range === '24h') return diff <= 24 * 60 * 60 * 1000;
  if (range === '7d') return diff <= 7 * 24 * 60 * 60 * 1000;
  return true;
}

export function viewMatches(poll, view) {
  if (view === 'open') return isOpen(poll);
  if (view === 'upcoming') return isUpcoming(poll);
  if (view === 'voted') return Boolean(poll.hasVoted);
  // "Results" is the completed-poll shelf. An open poll that happens to allow
  // live totals still belongs in Open, and its live totals are visible in the
  // poll workspace.
  if (view === 'results') return isClosed(poll) && Boolean(poll.resultsAvailable);
  if (view === 'closed') return isClosed(poll);
  return true;
}

function closeSortValue(poll) {
  const closing = asDate(poll.closingDate);
  return closing ? closing.getTime() : Number.MAX_SAFE_INTEGER;
}

export function filterPolls(polls, { view = 'all', search = '', category = 'all', deadline = 'all', sort = 'closing' } = {}, now = new Date()) {
  const filtered = (polls || []).filter(poll => (
    viewMatches(poll, view)
    && (category === 'all' || poll.category === category)
    && deadlineMatches(poll, deadline, now)
    && searchMatches(poll, search)
  ));

  return filtered.sort((a, b) => {
    if (sort === 'newest') {
      return (asDate(b.publishedAt || b.createdAt)?.getTime() || 0) - (asDate(a.publishedAt || a.createdAt)?.getTime() || 0);
    }
    if (sort === 'title') return String(a.title).localeCompare(String(b.title));
    if (sort === 'voted') {
      return (asDate(b.votedAt)?.getTime() || 0) - (asDate(a.votedAt)?.getTime() || 0);
    }
    // Default: polls needing action surface first; closed polls sink.
    const priority = { open: 0, upcoming: 1, closed: 2, draft: 3 };
    const byState = (priority[pollState(a)] ?? 3) - (priority[pollState(b)] ?? 3);
    if (byState) return byState;
    return closeSortValue(a) - closeSortValue(b);
  });
}

export function summarize(polls, _now = new Date()) {
  const list = polls || [];
  return {
    open: list.filter(isOpen).length,
    awaiting: list.filter(poll => isOpen(poll) && !poll.hasVoted).length,
    participated: list.filter(poll => poll.hasVoted).length,
    results: list.filter(poll => isClosed(poll) && poll.resultsAvailable).length,
    upcoming: list.filter(isUpcoming).length,
    closed: list.filter(isClosed).length
  };
}

export function featuredPoll(polls, _now = new Date()) {
  const openPolls = (polls || []).filter(isOpen);
  if (openPolls.length) {
    return [...openPolls].sort((a, b) => {
      const aVoted = a.hasVoted ? 1 : 0;
      const bVoted = b.hasVoted ? 1 : 0;
      if (aVoted !== bVoted) return aVoted - bVoted;
      return closeSortValue(a) - closeSortValue(b);
    })[0];
  }
  const upcoming = (polls || [])
    .filter(isUpcoming)
    .sort((a, b) => {
      const aOpening = asDate(a.openingDate)?.getTime() || Number.MAX_SAFE_INTEGER;
      const bOpening = asDate(b.openingDate)?.getTime() || Number.MAX_SAFE_INTEGER;
      return aOpening - bOpening;
    });
  return upcoming[0] || null;
}

export function participationHistory(polls) {
  return (polls || [])
    .filter(poll => poll.hasVoted)
    .sort((a, b) => (asDate(b.votedAt)?.getTime() || 0) - (asDate(a.votedAt)?.getTime() || 0));
}

export function resultRows(poll) {
  const total = Number(poll.totalVotes || 0);
  return (poll.options || []).map((label, index) => {
    const count = Number((poll.voteCounts || [])[index] || 0);
    const percent = total ? (count / total) * 100 : 0;
    return {
      index,
      label,
      count,
      percent,
      selected: Array.isArray(poll.myVote) && poll.myVote.includes(index)
    };
  });
}

export function categoriesFrom(polls) {
  return [...new Set((polls || []).map(poll => poll.category).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b));
}

export function pollOptionLabel(poll, index) {
  return (poll.options || [])[index] || '';
}
