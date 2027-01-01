// One place decides what a student can do with an exam. The dashboard and the
// exam list both read the same enriched payload (exam + session + resultsReleased)
// from the server, so they must also share the decision — otherwise the dashboard
// offers "Take Exam" for a paper the exam list correctly calls "Not open yet", and
// the button never becomes "View Result" after release.

export function untilText(target, now = Date.now()) {
  const ms = new Date(target).getTime() - now;
  if (!Number.isFinite(ms)) return '';
  if (ms <= 0) return 'opening now';
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return 'in under a minute';
  if (mins < 60) return `in ${mins} min`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `in ${hours}h`;
  return `in ${Math.floor(hours / 24)}d`;
}

export function formatWhen(target) {
  const d = new Date(target);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

// Returns the single action a student may take. `kind` is stable and drives CSS;
// `to` is present only when the action is a real navigation.
export function examAction(item, now = Date.now()) {
  const exam = item?.exam || {};
  const session = item?.session;
  const released = !!item?.resultsReleased;

  if (session?.status === 'submitted' && !released) {
    return { kind: 'awaiting', label: 'Awaiting Result Release', disabled: true };
  }
  if (session?.status === 'submitted') {
    return { kind: 'result', label: 'View Result', to: `/student/exam-result/${session._id}` };
  }
  if (session?.status === 'in_progress') {
    return { kind: 'resume', label: 'Resume Exam', to: `/student/exam-session/${exam._id}` };
  }
  if (exam.status === 'active') {
    return { kind: 'start', label: 'Start Exam', to: `/student/exam-session/${exam._id}` };
  }
  if (exam.status === 'pending') {
    return exam.scheduledStart
      ? { kind: 'scheduled', label: `Opens ${untilText(exam.scheduledStart, now)}`, disabled: true }
      : { kind: 'notopen', label: 'Not Open Yet', disabled: true };
  }
  return { kind: 'closed', label: 'Closed', disabled: true };
}

// A short, human clue about *when* the exam is available, so the dashboard is
// never silent about whether an exam is live right now.
export function examAvailability(item, now = Date.now()) {
  const exam = item?.exam || {};
  const { session } = item;
  if (session?.status === 'submitted') {
    return item.resultsReleased ? 'Result ready' : 'Awaiting result release';
  }
  if (session?.status === 'in_progress') return 'In progress — resume to continue';
  if (exam.status === 'active') {
    if (exam.scheduledEnd) return `Open now · closes ${untilText(exam.scheduledEnd, now)}`;
    return 'Open now';
  }
  if (exam.status === 'pending') {
    return exam.scheduledStart ? `Opens ${formatWhen(exam.scheduledStart)} · ${untilText(exam.scheduledStart, now)}` : 'Not open yet';
  }
  return 'Closed';
}