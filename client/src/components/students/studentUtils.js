// Pure formatting and identity helpers for the student directory. Kept out of
// the component module so React Fast Refresh stays reliable when the visuals
// are edited.
export function fullName(student) {
  const first = student?.firstName ?? student?.first_name ?? '';
  const last = student?.lastName ?? student?.last_name ?? '';
  return `${first} ${last}`.trim() || 'Unnamed student';
}

export function studentIdOf(student) {
  return student?.studentId ?? student?.student_id ?? '';
}

export function initialsFor(student) {
  const first = (student?.firstName ?? student?.first_name ?? '').trim();
  const last = (student?.lastName ?? student?.last_name ?? '').trim();
  const initials = `${first[0] || ''}${last[0] || ''}`.toUpperCase();
  return initials || '?';
}

export function formatAverage(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '';
  return number.toFixed(2);
}

export function formatShortDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}
