// Pure presentation helpers for the Student Assignment Center.
//
// Everything here reads real assignment/submission/draft records from the API.
// Keeping the state mapping in one place means the overview cards, tabs, cards
// and workspace all describe an assignment the same way.

const DAY_MS = 24 * 60 * 60 * 1000;

export function asDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function startOfDay(date) {
  const next = new Date(date);
  next.setHours(0, 0, 0, 0);
  return next;
}

export function formatDateTime(value) {
  const date = asDate(value);
  if (!date) return 'No deadline';
  return date.toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  });
}

export function formatDate(value) {
  const date = asDate(value);
  if (!date) return '—';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function formatShortDate(value) {
  const date = asDate(value);
  if (!date) return '—';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function formatTime(value) {
  const date = asDate(value);
  if (!date) return '';
  return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

export function formatFileSize(bytes) {
  const size = Number(bytes);
  if (!Number.isFinite(size) || size <= 0) return '';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

export function fileTypeLabel(fileName) {
  const name = String(fileName || '');
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot + 1).toUpperCase() : 'FILE';
}

// A deadline label is about the deadline, not about whether the work was handed
// in. The card shows submission state separately, so a late submission still
// carries its true deadline state.
export function deadlineInfo(assignment, now = new Date()) {
  const due = asDate(assignment?.dueDate);
  if (!due) {
    return { tone: 'none', label: 'No deadline', detail: 'No deadline set', due: null };
  }
  const diff = due.getTime() - now.getTime();
  const detail = `Due ${formatDateTime(due)}`;
  if (diff < 0) {
    const overdueHours = Math.max(1, Math.floor(Math.abs(diff) / (60 * 60 * 1000)));
    const label = overdueHours < 24
      ? `Past due by ${overdueHours} hour${overdueHours === 1 ? '' : 's'}`
      : `Past due by ${Math.floor(overdueHours / 24)} day${Math.floor(overdueHours / 24) === 1 ? '' : 's'}`;
    return { tone: 'danger', label, detail, due };
  }
  const days = Math.round((startOfDay(due).getTime() - startOfDay(now).getTime()) / DAY_MS);
  if (days === 0) {
    const hours = Math.max(1, Math.ceil(diff / (60 * 60 * 1000)));
    return {
      tone: hours <= 3 ? 'danger' : 'warning',
      label: hours <= 1 ? 'Due within the hour' : `Due today · ${hours}h left`,
      detail,
      due
    };
  }
  if (days === 1) return { tone: 'warning', label: 'Due tomorrow', detail, due };
  if (days <= 7) return { tone: 'warning', label: `Due in ${days} days`, detail, due };
  if (days <= 14) return { tone: 'info', label: 'Due next week', detail, due };
  return { tone: 'neutral', label: `Due ${formatShortDate(due)}`, detail, due };
}

export function isOverdue(assignment, now = new Date()) {
  const due = asDate(assignment?.dueDate);
  return Boolean(due && due.getTime() < now.getTime());
}

export function isDueSoon(assignment, now = new Date()) {
  const due = asDate(assignment?.dueDate);
  if (!due) return false;
  const diff = due.getTime() - now.getTime();
  return diff >= 0 && diff <= 7 * DAY_MS;
}

export function isInProgress(assignment) {
  return Boolean(!assignment?.submission && assignment?.draft);
}

export function isSubmitted(assignment) {
  return Boolean(assignment?.submission);
}

export function isReturned(assignment) {
  return assignment?.submission?.status === 'graded';
}

export function isPastDueWork(assignment, now = new Date()) {
  return Boolean(!assignment?.submission && isOverdue(assignment, now));
}

export function isLateSubmission(assignment) {
  const sub = assignment?.submission;
  if (!sub) return false;
  if (sub.isLate === true) return true;
  const due = asDate(assignment?.dueDate);
  const submittedAt = asDate(sub.submittedAt);
  return Boolean(due && submittedAt && submittedAt.getTime() > due.getTime());
}

export function submissionState(assignment) {
  if (isReturned(assignment)) {
    return { key: 'returned', label: 'Feedback ready', tone: 'green' };
  }
  if (isSubmitted(assignment)) {
    return { key: 'submitted', label: 'Submitted · awaiting review', tone: 'blue' };
  }
  if (isInProgress(assignment)) {
    return { key: 'in_progress', label: 'Draft saved', tone: 'amber' };
  }
  return { key: 'todo', label: 'Not started', tone: 'gray' };
}

export function actionFor(assignment) {
  if (isReturned(assignment)) return { label: 'View feedback', icon: 'award' };
  if (isSubmitted(assignment)) return { label: 'View submission', icon: 'eye' };
  if (isInProgress(assignment)) return { label: 'Continue work', icon: 'send' };
  return { label: 'Start working', icon: 'arrowRight' };
}

export function viewMatches(assignment, view, now = new Date()) {
  switch (view) {
    case 'todo': return !assignment.submission;
    case 'in-progress': return isInProgress(assignment);
    case 'submitted': return isSubmitted(assignment);
    case 'returned': return isReturned(assignment);
    case 'past-due': return isPastDueWork(assignment, now);
    default: return true;
  }
}

export function deadlineMatches(assignment, filter, now = new Date()) {
  if (!filter || filter === 'all') return true;
  const due = asDate(assignment?.dueDate);
  if (filter === 'none') return !due;
  if (!due) return false;
  if (filter === 'overdue') return due.getTime() < now.getTime();
  if (filter === 'today') return startOfDay(due).getTime() === startOfDay(now).getTime();
  if (filter === 'week') {
    const diff = due.getTime() - now.getTime();
    return diff >= 0 && diff <= 7 * DAY_MS;
  }
  if (filter === 'soon') {
    return !assignment.submission && isDueSoon(assignment, now);
  }
  return true;
}

export function searchMatches(assignment, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  const haystack = [
    assignment?.title,
    assignment?.subjectName,
    assignment?.assignedByName,
    assignment?.description
  ].filter(Boolean).join(' ').toLowerCase();
  return haystack.includes(q);
}

export function summarize(assignments, now = new Date()) {
  const list = Array.isArray(assignments) ? assignments : [];
  return {
    total: list.length,
    todo: list.filter(a => !a.submission).length,
    dueSoon: list.filter(a => !a.submission && isDueSoon(a, now)).length,
    submitted: list.filter(a => isSubmitted(a)).length,
    returned: list.filter(a => isReturned(a)).length,
    pastDue: list.filter(a => isPastDueWork(a, now)).length
  };
}

function statusRank(assignment) {
  if (isInProgress(assignment)) return 0;
  if (!assignment.submission) return 1;
  if (isReturned(assignment)) return 3;
  return 2;
}

function dueForSort(assignment) {
  return asDate(assignment?.dueDate)?.getTime() ?? Number.POSITIVE_INFINITY;
}

function createdAt(assignment) {
  return asDate(assignment?.createdAt)?.getTime() ?? 0;
}

export function sortAssignments(assignments, sort = 'priority') {
  const list = [...(Array.isArray(assignments) ? assignments : [])];
  const byDue = (a, b) => dueForSort(a) - dueForSort(b) || createdAt(b) - createdAt(a);
  switch (sort) {
    case 'due-asc':
      return list.sort(byDue);
    case 'due-desc':
      return list.sort((a, b) => {
        const ad = dueForSort(a);
        const bd = dueForSort(b);
        if (ad === Number.POSITIVE_INFINITY && bd === Number.POSITIVE_INFINITY) return createdAt(b) - createdAt(a);
        if (ad === Number.POSITIVE_INFINITY) return 1;
        if (bd === Number.POSITIVE_INFINITY) return -1;
        return bd - ad;
      });
    case 'recent':
      return list.sort((a, b) => createdAt(b) - createdAt(a));
    case 'subject':
      return list.sort((a, b) => {
        const bySubject = String(a.subjectName || '').localeCompare(String(b.subjectName || ''));
        return bySubject || byDue(a, b);
      });
    case 'status':
      return list.sort((a, b) => statusRank(a) - statusRank(b) || byDue(a, b));
    default:
      // The default puts unfinished work first, then the nearest real deadline.
      return list.sort((a, b) => {
        const aDone = a.submission ? 1 : 0;
        const bDone = b.submission ? 1 : 0;
        if (aDone !== bDone) return aDone - bDone;
        return byDue(a, b);
      });
  }
}

export function filterAssignments(assignments, {
  view = 'all',
  search = '',
  subject = 'all',
  deadline = 'all',
  sort = 'priority'
} = {}, now = new Date()) {
  const filtered = (Array.isArray(assignments) ? assignments : []).filter(a => (
    viewMatches(a, view, now) &&
    deadlineMatches(a, deadline, now) &&
    (subject === 'all' || a.subjectName === subject) &&
    searchMatches(a, search)
  ));
  return sortAssignments(filtered, sort);
}

export function upcomingAssignments(assignments, limit = 4, now = new Date()) {
  return (Array.isArray(assignments) ? assignments : [])
    .filter(a => !a.submission && asDate(a.dueDate))
    .sort((a, b) => dueForSort(a) - dueForSort(b))
    .slice(0, limit);
}

export function recentFeedback(assignments, limit = 3) {
  return (Array.isArray(assignments) ? assignments : [])
    .filter(a => isReturned(a))
    .sort((a, b) => {
      const ag = asDate(a.submission?.gradedAt)?.getTime() || asDate(a.submission?.submittedAt)?.getTime() || 0;
      const bg = asDate(b.submission?.gradedAt)?.getTime() || asDate(b.submission?.submittedAt)?.getTime() || 0;
      return bg - ag;
    })
    .slice(0, limit);
}

export function scorePercent(assignment) {
  const rawScore = assignment?.submission?.score;
  if (rawScore === null || rawScore === undefined || rawScore === '') return null;
  const score = Number(rawScore);
  const max = Number(assignment?.maxScore);
  if (!Number.isFinite(score) || !Number.isFinite(max) || max <= 0) return null;
  return Math.round((score / max) * 100);
}

export function tutorLink(assignment, prompt) {
  const params = new URLSearchParams();
  if (assignment?.subjectName) params.set('subject', assignment.subjectName.slice(0, 80));
  if (assignment?.title) params.set('topic', assignment.title.slice(0, 120));
  if (prompt) params.set('q', prompt.slice(0, 600));
  return `/student/tutor?${params.toString()}`;
}
