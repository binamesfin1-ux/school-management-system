// Shared derivations for the Exam Center. Everything here is presentation only:
// it never decides whether an exam is passable or when it opens. Those answers
// come from the server (via `examAction`/`examAvailability`), so the Exam Center
// cannot disagree with the dashboard about a paper.

import { examAction, examAvailability, untilText, formatWhen } from '../../utils/exam';

export { examAction, examAvailability, untilText, formatWhen };

// The four tones every exam surface shares, mapped to the design tokens so a
// status means the same colour on a card, a chip and a stat.
export const TONE = {
  green: 'exam-tone-green',
  red: 'exam-tone-red',
  blue: 'exam-tone-blue',
  amber: 'exam-tone-amber',
  gray: 'exam-tone-gray'
};

// A single human description of where an exam stands, derived from the same
// enriched payload the action button reads.
export function examStatusMeta(item) {
  const exam = item?.exam || {};
  const session = item?.session;
  if (session?.status === 'in_progress') return { label: 'In progress', tone: TONE.amber, key: 'in_progress' };
  if (session?.status === 'submitted') {
    return item?.resultsReleased
      ? { label: 'Result ready', tone: TONE.green, key: 'released' }
      : { label: 'Awaiting release', tone: TONE.blue, key: 'awaiting' };
  }
  if (exam.status === 'active') return { label: 'Open now', tone: TONE.green, key: 'open' };
  if (exam.status === 'pending') {
    return exam.scheduledStart
      ? { label: 'Scheduled', tone: TONE.blue, key: 'scheduled' }
      : { label: 'Not open yet', tone: TONE.amber, key: 'notopen' };
  }
  return { label: 'Closed', tone: TONE.gray, key: 'closed' };
}

// Countdown broken into parts. Returns null when there is no target or it has
// already passed, so a caller never renders "in -3d".
export function countdownParts(target, now = Date.now()) {
  if (!target) return null;
  const ms = new Date(target).getTime() - now;
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const totalSeconds = Math.floor(ms / 1000);
  return {
    days: Math.floor(totalSeconds / 86400),
    hours: Math.floor((totalSeconds % 86400) / 3600),
    minutes: Math.floor((totalSeconds % 3600) / 60),
    seconds: totalSeconds % 60,
    total: totalSeconds
  };
}

const pad = (n) => String(n).padStart(2, '0');

// Concise text for tight spaces (the featured card shows the padded clock).
export function formatCountdown(parts) {
  if (!parts) return '';
  if (parts.days > 0) return `${parts.days}d ${pad(parts.hours)}h ${pad(parts.minutes)}m`;
  if (parts.hours > 0) return `${pad(parts.hours)}h ${pad(parts.minutes)}m ${pad(parts.seconds)}s`;
  return `${pad(parts.minutes)}m ${pad(parts.seconds)}s`;
}

// Two-letter monogram for a paper, used when no subject is recorded.
export function examMonogram(exam) {
  const source = String(exam?.title || '?').trim();
  const words = source.split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return source.slice(0, 2).toUpperCase();
}

export function formatDuration(minutes) {
  if (!minutes) return null;
  const m = Number(minutes);
  if (!Number.isFinite(m) || m <= 0) return null;
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem ? `${h}h ${rem}m` : `${h}h`;
}

export function formatDay(target) {
  const d = new Date(target);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString([], { dateStyle: 'medium' });
}

export function formatTime(target) {
  const d = new Date(target);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function formatDateTime(target) {
  const d = new Date(target);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

// The subject label a card shows, falling back to the monogram source.
export function examSubjectLabel(item) {
  return item?.subjectName || item?.exam?.subject?.name || 'General';
}

// --- Available-tab derivations -------------------------------------------

// Split the enriched exam list into the groups the Available tab renders. The
// order is deliberate: anything the student can act on now, then what opens
// next, then papers already sat.
export function groupAvailable(items = []) {
  const open = [];
  const upcoming = [];
  const sat = [];
  const closed = [];
  for (const item of items) {
    const session = item.session;
    const status = item.exam?.status;
    if (session?.status === 'in_progress') { open.push(item); continue; }
    if (session?.status === 'submitted') { sat.push(item); continue; }
    if (status === 'active') { open.push(item); continue; }
    if (status === 'pending') { upcoming.push(item); continue; }
    closed.push(item);
  }
  upcoming.sort((a, b) => {
    const at = a.exam?.scheduledStart ? new Date(a.exam.scheduledStart).getTime() : Infinity;
    const bt = b.exam?.scheduledStart ? new Date(b.exam.scheduledStart).getTime() : Infinity;
    return at - bt;
  });
  return { open, upcoming, sat, closed };
}

// The single paper worth leading with: an in-progress session first, then an exam
// open right now, then the soonest scheduled one.
export function pickFeatured(items = []) {
  const inProgress = items.find(i => i.session?.status === 'in_progress');
  if (inProgress) return { item: inProgress, reason: 'in_progress' };
  const live = items.find(i => !i.session && i.exam?.status === 'active');
  if (live) return { item: live, reason: 'open' };
  const scheduled = items
    .filter(i => !i.session && i.exam?.status === 'pending' && i.exam?.scheduledStart)
    .sort((a, b) => new Date(a.exam.scheduledStart) - new Date(b.exam.scheduledStart));
  if (scheduled[0]) return { item: scheduled[0], reason: 'scheduled' };
  return { item: null, reason: null };
}

// --- Result derivations --------------------------------------------------

const mean = (nums) => (nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null);
const round1 = (n) => (n == null ? null : Math.round(n * 10) / 10);

// Every released entry across all years, newest first. Withheld papers are kept
// out: their score is null and they must never be averaged as a zero.
export function allResultEntries(years = []) {
  return years
    .flatMap(y => (y.exams || []).map(e => ({ ...e, academicYear: y.academicYear })))
    .sort((a, b) => new Date(b.submittedAt || b.startedAt || 0) - new Date(a.submittedAt || a.startedAt || 0));
}

export function releasedEntries(years = []) {
  return allResultEntries(years).filter(e => e.score !== null);
}

// A compact overview for the results stat strip and the page-level stat grid.
export function resultOverview(years = [], meta = {}) {
  const entries = allResultEntries(years);
  const released = entries.filter(e => e.score !== null);
  const scores = released.map(e => e.score);
  const decided = released.filter(e => e.passed !== null);
  const passed = decided.filter(e => e.passed === 'Passed').length;
  return {
    totalExams: meta.totalExams ?? entries.length,
    releasedCount: meta.releasedCount ?? released.length,
    completedCount: entries.filter(e => e.status === 'submitted').length,
    pendingCount: entries.filter(e => e.pendingRelease).length,
    inProgressCount: entries.filter(e => e.status === 'in_progress').length,
    average: round1(mean(scores)),
    passRate: decided.length ? Math.round((passed / decided.length) * 100) : null,
    passedCount: passed,
    failedCount: decided.length - passed,
    passMark: meta.passMark ?? null,
    yearsCount: years.length
  };
}

// Per-subject averages for released papers, best first. Subjects only appear
// once at least one of their papers has a visible mark.
export function subjectAverages(years = []) {
  const bySubject = new Map();
  for (const entry of releasedEntries(years)) {
    const name = entry.subjectName || 'General';
    if (!bySubject.has(name)) bySubject.set(name, []);
    bySubject.get(name).push(entry.score);
  }
  return [...bySubject.entries()]
    .map(([name, scores]) => ({ name, average: round1(mean(scores)), count: scores.length }))
    .sort((a, b) => b.average - a.average);
}

// Chronological direction of released scores, split in half. Needs at least four
// marked papers before it claims a direction: three points make a line that
// means nothing.
export function performanceTrend(years = []) {
  const scores = releasedEntries(years).map(e => e.score).reverse();
  if (scores.length < 4) return { direction: 'unknown', delta: null, sample: scores.length };
  const half = Math.floor(scores.length / 2);
  const earlier = mean(scores.slice(0, half));
  const later = mean(scores.slice(half));
  const delta = round1(later - earlier);
  const direction = delta > 2 ? 'up' : delta < -2 ? 'down' : 'flat';
  return { direction, delta, sample: scores.length };
}

export function resultInsights(years = []) {
  const subjects = subjectAverages(years);
  return {
    subjects,
    best: subjects[0] || null,
    focus: subjects.length > 1 ? subjects[subjects.length - 1] : null,
    trend: performanceTrend(years)
  };
}
