import { formatDateTime, relativeTime, roleLabel } from './workforce';

export const BLANK_CATEGORY = Object.freeze({
  _id: null,
  name: '',
  description: '',
  icon: '',
  color: '',
  permissions: []
});

// Starting points for the empty state. A template fills the name, description
// and visual identity only. It deliberately does not choose any capability:
// a category's name must never decide its access.
export const CATEGORY_TEMPLATES = Object.freeze([
  {
    key: 'teaching',
    name: 'Teaching Team',
    description: 'Teachers who share planning, assessment and classroom responsibilities.',
    icon: 'grad',
    color: 'teal'
  },
  {
    key: 'administration',
    name: 'Administrative Team',
    description: 'Registrar, office and administrative staff who keep school records moving.',
    icon: 'briefcase',
    color: 'blue'
  },
  {
    key: 'academic',
    name: 'Academic Coordination',
    description: 'Staff who coordinate curriculum, examinations and academic oversight.',
    icon: 'bookOpen',
    color: 'violet'
  },
  {
    key: 'support',
    name: 'Support Services',
    description: 'Operational staff who support meals, transport and the school day.',
    icon: 'coffee',
    color: 'amber'
  }
]);

export const CATEGORY_FILTERS = Object.freeze([
  { key: 'all', label: 'All categories' },
  { key: 'with-members', label: 'With members' },
  { key: 'without-members', label: 'Without members' },
  { key: 'with-access', label: 'With additional access' },
  { key: 'without-access', label: 'Role access only' },
  { key: 'review', label: 'Needs review' }
]);

export const CATEGORY_SORTS = Object.freeze([
  { key: 'name:asc', label: 'Name A–Z' },
  { key: 'name:desc', label: 'Name Z–A' },
  { key: 'members:desc', label: 'Most members' },
  { key: 'members:asc', label: 'Fewest members' },
  { key: 'access:desc', label: 'Most additional access' },
  { key: 'updated:desc', label: 'Recently updated' }
]);

export function permissionMap(catalog) {
  const map = new Map();
  for (const group of catalog?.groups || []) {
    for (const capability of group.capabilities || []) {
      map.set(capability.key, { ...capability, groupKey: group.key, groupLabel: group.label });
    }
  }
  return map;
}

export function permissionLabel(catalog, key) {
  return permissionMap(catalog).get(key)?.label || humanizePermission(key);
}

export function humanizePermission(key) {
  const tail = String(key || '').split('.').slice(1).join('.') || String(key || '');
  return tail.replace(/[_.]/g, ' ').replace(/\b\w/g, (character) => character.toUpperCase());
}

export function selectedCapabilities(catalog, permissions = []) {
  const map = permissionMap(catalog);
  return permissions.map((key) => map.get(key) || {
    key,
    label: humanizePermission(key),
    description: 'This capability is not in the current catalogue.',
    restricted: true,
    restrictedReason: 'This identifier is not recognised. Remove it before saving.',
    groupKey: 'other',
    groupLabel: 'Other capabilities'
  });
}

export function selectedGroups(catalog, permissions = []) {
  const byGroup = new Map();
  for (const capability of selectedCapabilities(catalog, permissions)) {
    const key = capability.groupKey || 'other';
    if (!byGroup.has(key)) {
      byGroup.set(key, {
        key,
        label: capability.groupLabel || 'Other capabilities',
        capabilities: []
      });
    }
    byGroup.get(key).capabilities.push(capability);
  }
  return [...byGroup.values()];
}

export function restrictedSelected(catalog, permissions = []) {
  return selectedCapabilities(catalog, permissions).filter((capability) => capability.restricted);
}

export function categoryNeedsReview(category, catalog) {
  if (!category || !catalog) return false;
  const map = permissionMap(catalog);
  return (category.permissions || []).some((key) => {
    const capability = map.get(key);
    return !capability || capability.restricted;
  });
}

export function reviewReason(category, catalog) {
  const map = permissionMap(catalog);
  const unknown = (category.permissions || []).filter((key) => !map.has(key));
  if (unknown.length) {
    return `${unknown.length} unrecognised capability${unknown.length === 1 ? '' : 's'} need removal.`;
  }
  const restricted = restrictedSelected(catalog, category.permissions);
  if (restricted.length) {
    return `${restricted.length} restricted grant${restricted.length === 1 ? '' : 's'} should be reviewed.`;
  }
  return '';
}

export function categoryAccent(color) {
  return ['blue', 'teal', 'violet', 'amber', 'rose', 'slate'].includes(color) ? color : 'slate';
}

export function categoryIcon(icon) {
  const allowed = ['users', 'grad', 'bookOpen', 'briefcase', 'clipboard', 'coffee', 'shield', 'sparkles'];
  return allowed.includes(icon) ? icon : 'layers';
}

export function categorySearchText(category) {
  return [
    category?.name,
    category?.description,
    ...(category?.permissions || [])
  ].filter(Boolean).join(' ').toLowerCase();
}

export function categoryMatches(category, { search = '', filter = 'all' }, catalog) {
  const query = String(search || '').trim().toLowerCase();
  if (query && !categorySearchText(category).includes(query)) return false;
  const members = Number(category?.memberCount || 0);
  const access = (category?.permissions || []).length;
  switch (filter) {
    case 'with-members': return members > 0;
    case 'without-members': return members === 0;
    case 'with-access': return access > 0;
    case 'without-access': return access === 0;
    case 'review': return categoryNeedsReview(category, catalog);
    default: return true;
  }
}

export function sortCategories(categories, sort = 'name:asc') {
  const [field, direction] = String(sort).split(':');
  const sign = direction === 'desc' ? -1 : 1;
  return [...categories].sort((left, right) => {
    let a;
    let b;
    if (field === 'members') {
      a = Number(left.memberCount || 0);
      b = Number(right.memberCount || 0);
    } else if (field === 'access') {
      a = (left.permissions || []).length;
      b = (right.permissions || []).length;
    } else if (field === 'updated') {
      a = left.updatedAt ? new Date(left.updatedAt).getTime() : 0;
      b = right.updatedAt ? new Date(right.updatedAt).getTime() : 0;
    } else {
      a = String(left.name || '').toLowerCase();
      b = String(right.name || '').toLowerCase();
    }
    if (a < b) return -1 * sign;
    if (a > b) return 1 * sign;
    return String(left.name || '').localeCompare(String(right.name || ''));
  });
}

export function categoryMemberSummary(members) {
  const count = members.length;
  if (!count) return 'No members yet';
  if (count === 1) return `1 member · ${roleLabel(members[0].role)}`;
  return `${count} members`;
}

export function categoryAccessSummary(category, catalog, limit = 3) {
  const capabilities = selectedCapabilities(catalog, category?.permissions || []);
  return {
    total: capabilities.length,
    shown: capabilities.slice(0, limit),
    remaining: Math.max(0, capabilities.length - limit)
  };
}

export function auditEventFor(entry, categoryId, catalog) {
  const details = entry?.details || {};
  const permissionName = (key) => permissionLabel(catalog, key);
  const time = entry?.createdAt ? relativeTime(entry.createdAt) : '';
  const exactTime = entry?.createdAt ? formatDateTime(entry.createdAt) : '';
  const actor = entry?.actorName || (entry?.actorType === 'admin' ? 'Director' : 'System');

  switch (entry?.action) {
    case 'staff_category_create':
      return {
        key: 'created',
        icon: 'plus',
        tone: 'blue',
        title: 'Category created',
        detail: details.permissionCount
          ? `${details.permissionCount} additional capabilit${details.permissionCount === 1 ? 'y' : 'ies'} configured.`
          : 'Created without additional access.',
        time,
        exactTime,
        actor
      };
    case 'staff_category_update': {
      const changes = details.changes || {};
      const added = changes.capabilities?.added || details.addedPermissions || [];
      const removed = changes.capabilities?.removed || details.removedPermissions || [];
      const context = [];
      if (changes.name) context.push(`Renamed from “${changes.name.from}” to “${changes.name.to}”.`);
      if (changes.description) context.push('The purpose description changed.');
      if (changes.color || changes.icon) context.push('The visual identity changed.');
      if (added.length || removed.length) {
        const parts = [];
        if (added.length) parts.push(`${added.length} capabilit${added.length === 1 ? 'y' : 'ies'} added`);
        if (removed.length) parts.push(`${removed.length} removed`);
        return {
          key: 'access', icon: 'lock', tone: 'amber', title: 'Additional access updated',
          detail: [
            `${parts.join(' · ')}.`,
            removed.length ? `Removed: ${removed.map(permissionName).join(', ')}.` : '',
            ...context
          ].filter(Boolean).join(' '),
          time, exactTime, actor
        };
      }
      if (changes.name) {
        return {
          key: 'renamed', icon: 'edit', tone: 'violet', title: 'Category renamed',
          detail: `Renamed from “${changes.name.from}” to “${changes.name.to}”.`,
          time, exactTime, actor
        };
      }
      if (changes.description) {
        return {
          key: 'description', icon: 'edit', tone: 'violet', title: 'Description updated',
          detail: 'The category’s purpose description changed.', time, exactTime, actor
        };
      }
      if (changes.color || changes.icon) {
        return {
          key: 'identity', icon: 'sparkles', tone: 'blue', title: 'Category appearance updated',
          detail: 'The category’s visual identity changed.', time, exactTime, actor
        };
      }
      return {
        key: 'updated', icon: 'edit', tone: 'blue', title: 'Category updated',
        detail: 'Category details changed.', time, exactTime, actor
      };
    }
    case 'staff_category_assign': {
      const name = details.fullName || 'A staff member';
      if (String(details.categoryId || '') === String(categoryId || '')) {
        const moved = details.previousCategoryId && String(details.previousCategoryId) !== String(details.categoryId);
        return {
          key: 'member-added', icon: 'users', tone: 'green',
          title: moved ? 'Member moved into category' : 'Member added',
          detail: moved
            ? `${name} moved from ${details.previousCategoryName || 'another category'}.`
            : `${name} joined this category. Their role did not change.`,
          time, exactTime, actor
        };
      }
      if (String(details.previousCategoryId || '') === String(categoryId || '')) {
        return {
          key: 'member-removed', icon: 'users', tone: 'amber', title: 'Member removed',
          detail: `${name} left this category. Their role and other access did not change.`,
          time, exactTime, actor
        };
      }
      return {
        key: 'member-moved', icon: 'users', tone: 'blue', title: 'Membership updated',
        detail: `${name} moved to ${details.categoryName || 'another category'}.`,
        time, exactTime, actor
      };
    }
    case 'staff_category_delete':
      return {
        key: 'deleted', icon: 'trash', tone: 'red', title: 'Category deleted',
        detail: `${details.memberCount || 0} member${Number(details.memberCount) === 1 ? '' : 's'} unassigned; the audit record was kept.`,
        time, exactTime, actor
      };
    default:
      return {
        key: entry?.action || 'event',
        icon: 'history',
        tone: 'gray',
        title: String(entry?.action || 'Category event').replace(/[_.]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
        detail: details.name ? `Category: ${details.name}` : '',
        time,
        exactTime,
        actor
      };
  }
}

export function displayCount(value) {
  return Number.isFinite(Number(value)) ? Number(value) : 0;
}
