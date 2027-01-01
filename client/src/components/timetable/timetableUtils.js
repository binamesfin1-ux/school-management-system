export const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

const PALETTE = [
  ['#4f46e5', '#818cf8'],
  ['#0284c7', '#38bdf8'],
  ['#059669', '#34d399'],
  ['#d97706', '#fbbf24'],
  ['#db2777', '#f472b6'],
  ['#7c3aed', '#a78bfa'],
  ['#dc2626', '#f87171'],
  ['#0f766e', '#2dd4bf'],
  ['#ea580c', '#fb923c'],
  ['#0891b2', '#67e8f9'],
  ['#65a30d', '#a3e635'],
  ['#c026d3', '#e879f9']
];

export function colorFor(label) {
  const key = String(label || '').trim().toLowerCase();
  let hash = 0;
  for (let index = 0; index < key.length; index += 1) hash = (hash * 31 + key.charCodeAt(index)) >>> 0;
  return PALETTE[hash % PALETTE.length];
}

export function dayName(value) {
  return DAY_NAMES[Number(value) - 1] || '';
}

export function lessonPeriods(config) {
  return (config?.periods || []).filter((period) => period.kind === 'lesson' && Number.isInteger(Number(period.number)));
}

export function periodNumber(period) {
  return Number(period.number);
}

export function periodLabel(period) {
  return period.label || `Period ${period.number}`;
}

export function formatTimeRange(start, end) {
  if (!start && !end) return '';
  return [start, end].filter(Boolean).join(' – ');
}

export function statusMeta(status) {
  if (status === 'published') return { label: 'Published', tone: 'green', hint: 'Students and teachers are using this version.' };
  if (status === 'changes_pending') return { label: 'Changes pending', tone: 'amber', hint: 'Edits are saved but not published yet.' };
  if (status === 'draft') return { label: 'Draft', tone: 'blue', hint: 'Only staff can see this working timetable.' };
  return { label: 'Not created', tone: 'gray', hint: 'Create the first lesson to start this timetable.' };
}

export function entryKey(day, period) {
  return `${Number(day)}|${Number(period)}`;
}

export function buildEntryMap(entries) {
  const map = new Map();
  for (const entry of entries || []) map.set(entryKey(entry.day, entry.period), entry);
  return map;
}

export function buildIssueMap(issues) {
  const map = new Map();
  for (const issue of issues || []) {
    for (const id of issue.entryIds || (issue.entryId ? [issue.entryId] : [])) {
      const list = map.get(id) || [];
      list.push(issue);
      map.set(id, list);
    }
  }
  return map;
}

export function highestSeverity(issues) {
  if (!issues?.length) return '';
  if (issues.some((issue) => issue.severity === 'error')) return 'error';
  if (issues.some((issue) => issue.severity === 'warning')) return 'warning';
  return 'info';
}

export function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function formatDateTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit'
  });
}

export function subjectsForClass(subjects, gradeLevel, stream) {
  const grade = Number(gradeLevel);
  return (subjects || []).filter((subject) => (
    Number(subject.gradeLevel) === grade
    && (!subject.stream || !stream || String(subject.stream).toLowerCase() === String(stream).toLowerCase())
  ));
}

export function teacherAssignmentFor(assignments, teacherId, subjectId, gradeLevel, section) {
  return (assignments || []).filter((assignment) => (
    String(assignment.adminId) === String(teacherId)
    && String(assignment.subjectId) === String(subjectId)
  )).some((assignment) => (
    (assignment.gradeLevel == null || Number(assignment.gradeLevel) === Number(gradeLevel))
    && (!assignment.section || String(assignment.section).toLowerCase() === String(section || '').toLowerCase())
  ));
}

export function filterEntries(entries, filters) {
  const q = String(filters.q || '').trim().toLowerCase();
  return (entries || []).filter((entry) => {
    if (filters.subjectId && String(entry.subjectId) !== String(filters.subjectId)) return false;
    if (filters.teacherId && String(entry.teacherId) !== String(filters.teacherId)) return false;
    if (filters.roomId && String(entry.roomId) !== String(filters.roomId)) return false;
    if (filters.conflictOnly && !entry._hasIssue) return false;
    if (!q) return true;
    return [
      entry.subjectName, entry.teacherName, entry.room, entry.notes, entry.classLabel, dayName(entry.day)
    ].some((value) => String(value || '').toLowerCase().includes(q));
  });
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function emptyForm(config, context, slot = {}) {
  const lessons = lessonPeriods(config);
  return {
    id: '',
    day: slot.day || (config?.days?.[0] ? DAY_NAMES.indexOf(config.days[0]) + 1 : 1),
    period: slot.period || lessons[0]?.number || 1,
    subjectId: '',
    subjectName: '',
    teacherId: '',
    teacherName: '',
    roomId: '',
    room: '',
    notes: '',
    gradeLevel: context?.gradeLevel || '',
    section: context?.section || '',
    stream: context?.stream || '',
    academicYearId: context?.academicYearId || ''
  };
}

export function formFromEntry(entry, context) {
  return {
    id: entry._id,
    day: entry.day,
    period: entry.period,
    subjectId: entry.subjectId || '',
    subjectName: entry.subjectName || '',
    teacherId: entry.teacherId || '',
    teacherName: entry.teacherName || '',
    roomId: entry.roomId || '',
    room: entry.room || '',
    notes: entry.notes || '',
    gradeLevel: entry.gradeLevel ?? context?.gradeLevel ?? '',
    section: entry.section ?? context?.section ?? '',
    stream: entry.stream ?? context?.stream ?? '',
    academicYearId: entry.academicYearId || context?.academicYearId || ''
  };
}
