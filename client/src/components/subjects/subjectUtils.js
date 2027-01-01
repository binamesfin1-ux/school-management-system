export const GENERAL_STREAM_LABEL = 'General / No stream';

export const SORT_OPTIONS = [
  { value: 'grade', label: 'Grade' },
  { value: 'name', label: 'Subject name' },
  { value: 'stream', label: 'Stream' },
  { value: 'ees', label: 'Decisive status' },
  { value: 'updated', label: 'Last updated' }
];

export const PAGE_SIZE_OPTIONS = [10, 25, 50, 100];

export const EMPTY_USAGE = Object.freeze({
  teacherAssignments: 0,
  exams: 0,
  marks: 0,
  timetableEntries: 0,
  questionBank: 0,
  learningResources: 0,
  assignments: 0,
  total: 0
});

export function formatDate(value, fallback = 'Not recorded') {
  if (!value) return fallback;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return fallback;
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

export function usageOf(subject) {
  return { ...EMPTY_USAGE, ...(subject?.usage || {}) };
}

export function dependencyItems(usage) {
  const value = { ...EMPTY_USAGE, ...(usage || {}) };
  return [
    { key: 'teacherAssignments', label: 'Teacher assignments', value: value.teacherAssignments },
    { key: 'exams', label: 'Exams', value: value.exams },
    { key: 'marks', label: 'Marks', value: value.marks },
    { key: 'timetableEntries', label: 'Timetable entries', value: value.timetableEntries },
    { key: 'questionBank', label: 'Question bank', value: value.questionBank },
    { key: 'learningResources', label: 'Learning resources', value: value.learningResources },
    { key: 'assignments', label: 'Assignments', value: value.assignments }
  ];
}

export function usageSummary(subject) {
  const usage = usageOf(subject);
  if (!usage.total) return 'Not yet used';
  return `${usage.total} linked record${usage.total === 1 ? '' : 's'}`;
}

export function gradeOptions(facets) {
  const found = new Set((facets?.grades || []).map(Number).filter(Number.isInteger));
  // The application accepts grades 0-13, but a school-facing picker should not
  // invent a Grade 0 or Grade 13. Show the conventional 1-12 range plus any
  // grade that actually exists in this school's records.
  for (let grade = 1; grade <= 12; grade += 1) found.add(grade);
  return [...found].sort((a, b) => a - b);
}

export function parsePositiveInt(value, fallback) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : fallback;
}

export function exportParams(source) {
  const keys = ['q', 'grade', 'stream', 'ees', 'usage', 'shared', 'sort', 'dir'];
  const read = (key) => (
    source && typeof source.get === 'function' ? source.get(key) : source?.[key]
  );
  const params = {};
  for (const key of keys) {
    const value = read(key);
    if (value && value !== 'all') params[key] = value;
  }
  return params;
}

export function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function severityLabel(severity) {
  if (severity === 'error') return 'Critical';
  if (severity === 'warning') return 'Needs attention';
  return 'Information';
}

export function severityClass(severity) {
  if (severity === 'error') return 'is-error';
  if (severity === 'warning') return 'is-warning';
  return 'is-info';
}
