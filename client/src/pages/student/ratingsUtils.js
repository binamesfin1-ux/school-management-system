// Shared, data-only helpers for the Student Feedback & Ratings Center and the
// staff rating summary. Nothing here invents counts: every value is derived from
// the authenticated API response.

export const RATING_CATEGORIES = [
  {
    key: 'teachers',
    targetType: 'teacher',
    label: 'Teachers',
    singular: 'teacher',
    icon: 'users',
    blurb: 'Teaching clarity, support and classroom experience.'
  },
  {
    key: 'subjects',
    targetType: 'subject',
    label: 'Subjects',
    singular: 'subject',
    icon: 'bookOpen',
    blurb: 'Your eligible subjects for this academic year.'
  },
  {
    key: 'exams',
    targetType: 'exam',
    label: 'Exams',
    singular: 'exam',
    icon: 'fileText',
    blurb: 'Assessment experience, never marks or answer keys.'
  },
  {
    key: 'services',
    targetType: 'service',
    label: 'School Services',
    singular: 'service',
    icon: 'briefcase',
    blurb: 'Campus services and student support.'
  }
];

export const CATEGORY_BY_TYPE = Object.fromEntries(
  RATING_CATEGORIES.map((category) => [category.targetType, category])
);

const SERVICE_ICONS = {
  library: 'bookOpen',
  cafeteria: 'coffee',
  transport: 'building',
  internet: 'zap',
  guidance: 'heart',
  clinic: 'helpCircle'
};

const EXAM_STATUS = {
  pending: { label: 'Upcoming', tone: 'neutral' },
  active: { label: 'In progress', tone: 'info' },
  closed: { label: 'Completed', tone: 'success' }
};

const RATING_LABELS = ['No rating', 'Needs improvement', 'Fair', 'Good', 'Very good', 'Excellent'];

export function ratingLabel(value) {
  const numeric = Math.max(0, Math.min(5, Math.round(Number(value) || 0)));
  return RATING_LABELS[numeric];
}

export function serviceIcon(serviceId) {
  return SERVICE_ICONS[serviceId] || 'briefcase';
}

export function humanize(value) {
  return String(value || '')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function examStatus(item) {
  return EXAM_STATUS[item?.examStatus] || { label: 'Exam', tone: 'neutral' };
}

export function itemSubtitle(item, targetType) {
  if (targetType === 'teacher') {
    const role = item.roleLabel || humanize(item.role);
    if (item.homeroomGrade) return `${role} • Homeroom ${item.homeroomGrade}${item.homeroomSection || ''}`;
    return role || 'Teaching staff';
  }
  if (targetType === 'subject') {
    const bits = [`Grade ${item.gradeLevel}`];
    if (item.stream) bits.push(item.stream);
    if (item.isEes) bits.push('Decisive');
    return bits.join(' • ');
  }
  if (targetType === 'exam') {
    const status = examStatus(item).label;
    const bits = [status];
    if (item.gradeLevel) bits.push(`Grade ${item.gradeLevel}`);
    if (item.subject) bits.push(item.subject);
    return bits.join(' • ');
  }
  return 'School service';
}

export function searchText(item, targetType) {
  return [
    item.name,
    item.role,
    item.roleLabel,
    item.subject,
    item.stream,
    item.gradeLevel,
    item.serviceId,
    targetType,
    examStatus(item).label,
    ...(item.subjects || [])
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

export function statusOf(item) {
  if (item.blocked) {
    return { key: 'closed', label: 'Rating closed', tone: 'danger', canRate: false };
  }
  const hasCriteria = (item.criteria || []).length > 0;
  if ((item.myCriteria || []).length) {
    return { key: 'submitted', label: 'Submitted', tone: 'success', canRate: hasCriteria };
  }
  if (!hasCriteria) {
    return { key: 'unavailable', label: 'Not open yet', tone: 'neutral', canRate: false };
  }
  return { key: 'unrated', label: 'Not rated', tone: 'neutral', canRate: true };
}

export function filterItems(items, { query = '', filter = 'all', sort = 'recommended', targetType } = {}) {
  const term = query.trim().toLowerCase();
  const filtered = items.filter((item) => {
    if (term && !searchText(item, targetType).includes(term)) return false;
    const status = statusOf(item);
    if (filter === 'unrated') return status.key === 'unrated';
    if (filter === 'rated') return status.key === 'submitted';
    if (filter === 'closed') return status.key === 'closed' || status.key === 'unavailable';
    return true;
  });

  const byName = (a, b) => String(a.name || '').localeCompare(String(b.name || ''));
  const list = [...filtered];
  if (sort === 'name-desc') list.sort((a, b) => byName(b, a));
  else if (sort === 'name-asc') list.sort(byName);
  else if (sort === 'newest') {
    list.sort((a, b) => {
      const at = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const bt = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      return bt - at || byName(a, b);
    });
  } else {
    // Recommended: actionable items first, then the student's own completed
    // items, with closed/unavailable items last. Alphabetical inside each group.
    const rank = (item) => {
      const status = statusOf(item);
      if (status.key === 'unrated') return 0;
      if (status.key === 'submitted') return 1;
      if (status.key === 'unavailable') return 2;
      return 3;
    };
    list.sort((a, b) => rank(a) - rank(b) || byName(a, b));
  }
  return list;
}

export function summarize(itemsByType, history = []) {
  const all = Object.values(itemsByType).flat();
  const available = all.filter((item) => {
    const status = statusOf(item);
    return status.key === 'unrated';
  }).length;
  const submitted = history.length;
  const completedCategories = RATING_CATEGORIES.reduce((count, category) => {
    const items = itemsByType[category.targetType] || [];
    const eligible = items.filter((item) => !item.blocked && (item.criteria || []).length);
    if (!eligible.length) return count;
    return eligible.every((item) => (item.myCriteria || []).length) ? count + 1 : count;
  }, 0);
  const openCategories = RATING_CATEGORIES.reduce((count, category) => {
    const items = itemsByType[category.targetType] || [];
    return items.some((item) => statusOf(item).key === 'unrated') ? count + 1 : count;
  }, 0);
  return {
    available,
    submitted,
    completedCategories,
    openCategories,
    totalItems: all.length
  };
}

export function categoryCounts(itemsByType) {
  return RATING_CATEGORIES.reduce((out, category) => {
    out[category.targetType] = (itemsByType[category.targetType] || []).length;
    return out;
  }, {});
}

export function historyForType(history, targetType) {
  return history.filter((entry) => entry.targetType === targetType);
}
