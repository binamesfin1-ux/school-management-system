import Icon from '../../../components/Icon';
import { EmptyState } from '../../../components/ui/States';

export const DAY_MS = 24 * 60 * 60 * 1000;

export const SECTIONS = [
  { key: 'overview', label: 'Overview', icon: 'dashboard' },
  { key: 'marks', label: 'Mark Plan', icon: 'award' },
  { key: 'goals', label: 'Goals', icon: 'grad' },
  { key: 'tasks', label: 'My Tasks', icon: 'checkCircle' },
  { key: 'plans', label: 'Study Plans', icon: 'bookOpen' },
  { key: 'calendar', label: 'Calendar', icon: 'calendar' },
  { key: 'progress', label: 'Progress & Review', icon: 'trend' },
];

export const GOAL_TYPES = [
  { value: 'subject_target', label: 'Subject target', hint: 'Reach a score in one subject' },
  { value: 'exam_target', label: 'Exam target', hint: 'Aim for a mark on a specific exam' },
  { value: 'improvement', label: 'Improvement', hint: 'Move up from where you are now' },
  { value: 'study_consistency', label: 'Study consistency', hint: 'Study a set number of times' },
  { value: 'practice_completion', label: 'Practice completion', hint: 'Finish a number of practice sets' },
  { value: 'revision_completion', label: 'Revision completion', hint: 'Complete revision sessions' },
  { value: 'semester_average', label: 'Semester average', hint: 'Aim for an average this semester' },
  { value: 'yearly_average', label: 'Yearly average', hint: 'Aim for an average across the year' },
];

export const PRIORITIES = [
  { value: 'high', label: 'High', hint: 'Do this first' },
  { value: 'medium', label: 'Medium', hint: 'Normal priority' },
  { value: 'low', label: 'Low', hint: 'When there is time' },
];

export const EVENT_META = {
  exam: { label: 'Exam', icon: 'clipboardList', kind: '--ap-exam', official: true },
  event: { label: 'School event', icon: 'star', kind: '--ap-event', official: true },
  task: { label: 'Task', icon: 'checkCircle', kind: '--ap-task', official: false },
  goal: { label: 'Goal deadline', icon: 'grad', kind: '--ap-goal', official: false },
  session: { label: 'Study session', icon: 'bookOpen', kind: '--ap-session', official: false },
};

export function fmtDate(d) {
  if (!d) return '—';
  const x = new Date(d);
  if (Number.isNaN(x.getTime())) return '—';
  return x.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function fmtDateTime(d) {
  if (!d) return '—';
  const x = new Date(d);
  if (Number.isNaN(x.getTime())) return '—';
  return x.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function ymd(d) {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
}

export function startOfDay(d) {
  const x = new Date(d);
  return new Date(x.getFullYear(), x.getMonth(), x.getDate());
}

export function addDays(d, n) {
  const x = startOfDay(d);
  x.setDate(x.getDate() + n);
  return x;
}

export function sameDay(a, b) {
  if (!a || !b) return false;
  return ymd(a) === ymd(b);
}

export function relativeDay(d, now = new Date()) {
  const diff = Math.round((startOfDay(d) - startOfDay(now)) / DAY_MS);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  if (diff > 1 && diff < 7) return `In ${diff} days`;
  if (diff < -1 && diff > -7) return `${-diff} days ago`;
  return fmtDate(d);
}

export function monthMatrix(cursor) {
  const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
  const start = addDays(first, -first.getDay());
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

export function weekDays(cursor) {
  const start = addDays(cursor, -cursor.getDay());
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

export function monthLabel(d) {
  return d.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}

export function kindColor(kind) {
  return `var(${EVENT_META[kind]?.kind || '--ap-task'})`;
}

export function goalSubjectName(subjects, id) {
  return (subjects || []).find(s => s.subjectId === String(id))?.name || '';
}

/* ------------------------------------------------------------------ pieces */

export function Bar({ percent, tone }) {
  const p = percent == null ? 0 : Math.max(0, Math.min(100, percent));
  return (
    <div className={`ap-bar${tone ? ` tone-${tone}` : ''}`}>
      <span style={{ width: `${p}%` }} />
    </div>
  );
}

// The bar value for a goal: how close the student's own recorded value is to
// their own target. Computed even when no starting value was entered, so a goal
// is shaded as soon as there is a number to compare. Never a forecast.
export function goalPercent(g) {
  if (!g) return null;
  const target = Number(g.targetValue);
  const current = g.current == null ? null : Number(g.current);
  if (Number.isFinite(target) && target > 0 && current != null && Number.isFinite(current)) {
    return Math.max(0, Math.min(100, Math.round((current / target) * 100)));
  }
  return g.progressPercent != null ? g.progressPercent : null;
}

// The net distance to the target. Positive = still to go, negative = already
// past the target (a surplus), zero = exactly on it. Null when there is nothing
// to compare yet.
export function goalGap(g) {
  if (!g) return null;
  if (g.gap != null) return g.gap;
  if (g.targetValue == null || g.current == null) return null;
  const target = Number(g.targetValue);
  const current = Number(g.current);
  if (!Number.isFinite(target) || !Number.isFinite(current)) return null;
  return Math.round((target - current) * 100) / 100;
}

// A plain-language reading of the net gap.
export function goalGapText(g) {
  const d = goalGap(g);
  if (d == null) return null;
  if (d > 0) return `${d} to go`;
  if (d < 0) return `${Math.abs(d)} above target`;
  return 'On target';
}

export function PriorityPill({ value = 'medium' }) {
  const label = PRIORITIES.find(p => p.value === value)?.label || 'Medium';
  return <span className={`ap-pill ap-pill-${value}`}>{label}</span>;
}

export function StatusPill({ status }) {
  const map = { active: 'Active', achieved: 'Achieved', archived: 'Archived' };
  return (
    <span className={`ap-pill ap-pill-${status}`}>
      <span className="ap-pill-dot" />
      {map[status] || status}
    </span>
  );
}

export function StatCard({ icon, value, label, tone = 'blue', hint }) {
  return (
    <div className={`ap-stat ap-tone-${tone}`}>
      <div className="ap-stat-top">
        <div className="ap-stat-value">{value}</div>
        {icon && <span className="ap-stat-icon"><Icon name={icon} size={20} /></span>}
      </div>
      <div className="ap-stat-label">{label}</div>
      {hint && <div className="ap-stat-hint">{hint}</div>}
    </div>
  );
}

export function SectionEmpty({ icon, title, hint, action }) {
  return <EmptyState icon={icon} title={title} hint={hint} action={action} />;
}

export function Toasts({ items }) {
  if (!items.length) return null;
  return (
    <div className="ap-toast-wrap" aria-live="polite">
      {items.map(t => (
        <div key={t.id} className={`ap-toast ${t.type}`} role="status">
          <Icon name={t.type === 'error' ? 'alertCircle' : 'checkCircle'} size={16} />
          <span>{t.message}</span>
        </div>
      ))}
    </div>
  );
}
