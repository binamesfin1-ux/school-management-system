import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../../api';
import { useAuth } from '../../context/AuthContext';
import { useRoleFlags } from '../../utils/portal';
import Icon from '../../components/Icon';
import RowMenu from '../../components/ui/RowMenu';
import { EmptyState, ErrorState } from '../../components/ui/States';
import { WorkerAvatar } from '../../components/workforce/WorkforceBits';
import CapabilityGuide from '../../components/staff-categories/CapabilityGuide';
import CategoryDetailsDrawer from '../../components/staff-categories/CategoryDetailsDrawer';
import CategoryFormDrawer from '../../components/staff-categories/CategoryFormDrawer';
import CategoryMembersDialog from '../../components/staff-categories/CategoryMembersDialog';
import DeleteCategoryDialog from '../../components/staff-categories/DeleteCategoryDialog';
import UnassignedStaffDialog from '../../components/staff-categories/UnassignedStaffDialog';
import {
  BLANK_CATEGORY,
  CATEGORY_FILTERS,
  CATEGORY_SORTS,
  CATEGORY_TEMPLATES,
  categoryAccessSummary,
  categoryAccent,
  categoryIcon,
  categoryMatches,
  categoryNeedsReview,
  reviewReason,
  restrictedSelected,
  sortCategories
} from '../../utils/staffCategories';
import { TEACHING_ROLES } from '../../utils/workforce';
import './Workforce.css';
import './StaffCategories.css';

function plural(count, singular, pluralWord = `${singular}s`) {
  return `${count} ${count === 1 ? singular : pluralWord}`;
}

function CardSkeleton() {
  return (
    <div className="sc-card sc-card-skeleton" aria-hidden="true">
      <div className="sc-skeleton sc-skeleton-line" />
      <div className="sc-skeleton sc-skeleton-line long" />
      <div className="sc-skeleton sc-skeleton-line short" />
      <div className="sc-skeleton sc-skeleton-block" />
    </div>
  );
}

function OverviewCard({ icon, label, value, sub, tone = 'blue', onClick, active = false, disabled = false }) {
  const content = (
    <>
      <span className={`sc-stat-icon sc-tone-${tone}`}><Icon name={icon} size={18} /></span>
      <span className="sc-stat-body">
        <span className="sc-stat-label">{label}</span>
        <strong className="sc-stat-value">{value}</strong>
        <span className="sc-stat-sub">{sub}</span>
      </span>
      {onClick && !disabled && <Icon name="chevronRight" size={15} className="sc-stat-chevron" />}
    </>
  );
  if (onClick) {
    return (
      <button
        type="button"
        className={`sc-stat${active ? ' is-selected' : ''}${disabled ? ' is-disabled' : ''}`}
        onClick={onClick}
        disabled={disabled}
        aria-pressed={active}
      >
        {content}
      </button>
    );
  }
  return <div className="sc-stat">{content}</div>;
}

function CategoryCard({ category, members, catalog, canManage, onOpen, onMembers, onEdit, onAccess, onDelete }) {
  const count = Number(category.memberCount || members.length || 0);
  const access = categoryAccessSummary(category, catalog, 3);
  const review = catalog ? categoryNeedsReview(category, catalog) : false;
  const accent = categoryAccent(category.color);

  const menu = [
    { label: 'View details', icon: 'eye', onClick: () => onOpen(category) },
    { label: 'Manage members', icon: 'users', onClick: () => onMembers(category) },
    canManage && { divider: true },
    canManage && { label: 'Edit category', icon: 'edit', onClick: () => onEdit(category) },
    canManage && { label: 'Manage access', icon: 'key', onClick: () => onAccess(category) },
    canManage && { divider: true },
    canManage && { label: 'Delete category', icon: 'trash', danger: true, onClick: () => onDelete(category) }
  ].filter(Boolean);

  return (
    <article className={`sc-card sc-color-${accent}`}>
      <button
        type="button"
        className="sc-card-body"
        onClick={() => onOpen(category)}
        aria-label={`View ${category.name} category details`}
      >
        <span className="sc-card-head">
          <span className={`sc-category-icon sc-color-${accent}`}>
            <Icon name={categoryIcon(category.icon)} size={19} />
          </span>
          <span className="sc-card-title-wrap">
            <span className="sc-card-title-row">
              <span className="sc-card-title">{category.name}</span>
              {review && (
                <span className="sc-review-badge" title={reviewReason(category, catalog)}>
                  <Icon name="alertTriangle" size={11} /> Review
                </span>
              )}
            </span>
            <span className="sc-card-description">
              {category.description || 'No description has been added for this category.'}
            </span>
          </span>
        </span>

        <span className="sc-card-access">
          <span className="sc-card-access-head">
            <Icon name={access.total ? 'key' : 'lock'} size={13} />
            {access.total
              ? `${access.total} additional capabilit${access.total === 1 ? 'y' : 'ies'}`
              : 'Role access only'}
          </span>
          {access.total > 0 ? (
            <span className="sc-access-labels">
              {access.shown.map((capability) => (
                <span
                  className={`sc-access-label${capability.restricted ? ' is-restricted' : ''}`}
                  key={capability.key}
                  title={capability.description}
                >
                  {capability.restricted && <Icon name="lock" size={10} />}
                  {capability.label}
                </span>
              ))}
              {access.remaining > 0 && <span className="sc-access-more">+{access.remaining} more</span>}
            </span>
          ) : (
            <span className="sc-card-access-note">Members keep only what their staff role provides.</span>
          )}
        </span>
      </button>

      <div className="sc-card-footer">
        <button
          type="button"
          className="sc-card-member-btn"
          onClick={() => onMembers(category)}
          aria-label={`Manage ${category.name} members`}
        >
          {members.length > 0 ? (
            <span className="sc-avatar-stack" aria-hidden="true">
              {members.slice(0, 3).map((member) => (
                <WorkerAvatar worker={member} key={member._id} />
              ))}
              {members.length > 3 && <span className="sc-avatar-more">+{members.length - 3}</span>}
            </span>
          ) : (
            <span className="sc-avatar-empty"><Icon name="users" size={13} /></span>
          )}
          <span>{count ? plural(count, 'member') : 'No members yet'}</span>
        </button>
        <div className="sc-card-controls">
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onOpen(category)}>
            View details
          </button>
          <RowMenu items={menu} title={`More actions for ${category.name}`} />
        </div>
      </div>
    </article>
  );
}

export default function StaffCategories() {
  const { session } = useAuth();
  const { isDirector, isAcademic, base } = useRoleFlags();
  const canManage = Boolean(isDirector);
  const canManageMembers = Boolean(isDirector || isAcademic);
  const currentUserId = session?.admin_id || '';

  const [categories, setCategories] = useState([]);
  const [staff, setStaff] = useState([]);
  const [catalog, setCatalog] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [staffError, setStaffError] = useState('');
  const [catalogError, setCatalogError] = useState('');
  const [notice, setNotice] = useState(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [sort, setSort] = useState('name:asc');
  const [guideOpen, setGuideOpen] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [formCategory, setFormCategory] = useState(null);
  const [formMode, setFormMode] = useState('create');
  const [formSection, setFormSection] = useState('details');
  const [detailCategory, setDetailCategory] = useState(null);
  const [membersCategory, setMembersCategory] = useState(null);
  const [unassignedOpen, setUnassignedOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [detailRefresh, setDetailRefresh] = useState(0);
  const directoryRef = useRef(null);

  useEffect(() => {
    let active = true;
    Promise.allSettled([
      api.get('/admin/staff-categories'),
      api.get('/admin/teachers')
    ]).then(([categoryResult, staffResult]) => {
      if (!active) return;
      if (categoryResult.status === 'fulfilled') {
        setCategories(categoryResult.value.data.categories || []);
        setError('');
      } else {
        setError(categoryResult.reason?.response?.data?.error || 'Staff categories could not be loaded.');
      }
      if (staffResult.status === 'fulfilled') {
        setStaff(staffResult.value.data.teachers || []);
        setStaffError('');
      } else {
        setStaffError(staffResult.reason?.response?.data?.error || 'Staff membership data could not be loaded.');
      }
    }).finally(() => {
      if (active) setLoading(false);
    });

    api.get('/admin/staff-categories/permission-catalog')
      .then((response) => {
        if (active) {
          setCatalog(response.data);
          setCatalogError('');
        }
      })
      .catch((err) => {
        if (active) setCatalogError(err.response?.data?.error || 'The capability catalogue could not be loaded.');
      });

    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => setNotice(null), 6500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const categoryIds = useMemo(() => new Set(categories.map((category) => String(category._id))), [categories]);
  const membersByCategory = useMemo(() => {
    const map = new Map();
    for (const category of categories) map.set(String(category._id), []);
    for (const worker of staff) {
      const key = String(worker.categoryId || '');
      if (key && map.has(key)) map.get(key).push(worker);
    }
    return map;
  }, [categories, staff]);

  const staffLoaded = !loading && !staffError;
  const effectiveCategories = useMemo(() => categories.map((category) => ({
    ...category,
    memberCount: staffLoaded
      ? (membersByCategory.get(String(category._id)) || []).length
      : Number(category.memberCount || 0)
  })), [categories, membersByCategory, staffLoaded]);

  const categorizedStaff = useMemo(
    () => staff.filter((worker) => worker.categoryId && categoryIds.has(String(worker.categoryId))).length,
    [staff, categoryIds]
  );
  const unassignedStaff = useMemo(
    () => staff.filter((worker) => !worker.categoryId || !categoryIds.has(String(worker.categoryId))),
    [staff, categoryIds]
  );
  const additionalGrants = useMemo(
    () => categories.reduce((total, category) => total + (category.permissions || []).length, 0),
    [categories]
  );
  const uniqueCapabilities = useMemo(() => {
    const set = new Set();
    for (const category of categories) {
      for (const permission of category.permissions || []) set.add(permission);
    }
    return set.size;
  }, [categories]);
  const reviewCategories = useMemo(
    () => (catalog ? effectiveCategories.filter((category) => categoryNeedsReview(category, catalog)) : []),
    [effectiveCategories, catalog]
  );

  // A legacy category can still carry a restricted grant so existing members
  // keep their access, but new members must not inherit it. Only categories
  // without restricted grants are offered for new assignments; the server
  // enforces the same rule even if this catalogue failed to load.
  const assignableCategories = useMemo(
    () => (catalog
      ? effectiveCategories.filter((category) => restrictedSelected(catalog, category.permissions).length === 0)
      : effectiveCategories),
    [effectiveCategories, catalog]
  );
  const memberDialogRestrictedCount = useMemo(
    () => (catalog && membersCategory
      ? restrictedSelected(catalog, membersCategory.permissions).length
      : 0),
    [catalog, membersCategory]
  );
  const blockedAssignmentCategoryCount = effectiveCategories.length - assignableCategories.length;

  const filteredCategories = useMemo(
    () => sortCategories(
      effectiveCategories.filter((category) => categoryMatches(category, { search, filter }, catalog)),
      sort
    ),
    [effectiveCategories, search, filter, sort, catalog]
  );

  const filterLabel = CATEGORY_FILTERS.find((item) => item.key === filter)?.label || 'All categories';
  const sortLabel = CATEGORY_SORTS.find((item) => item.key === sort)?.label || 'Name A–Z';
  const filterOptions = useMemo(
    () => (catalog ? CATEGORY_FILTERS : CATEGORY_FILTERS.filter((item) => item.key !== 'review')),
    [catalog]
  );
  const filtersActive = Boolean(search.trim()) || filter !== 'all' || sort !== 'name:asc';
  const activeFilterCount = [
    Boolean(search.trim()),
    filter !== 'all',
    sort !== 'name:asc'
  ].filter(Boolean).length;

  const scrollToDirectory = () => {
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    directoryRef.current?.scrollIntoView?.({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
  };

  const clearFilters = () => {
    setSearch('');
    setFilter('all');
    setSort('name:asc');
  };

  const notify = (message, type = 'success') => setNotice({ message, type });

  const openCreate = (template = null) => {
    setFormCategory(template ? {
      ...BLANK_CATEGORY,
      name: template.name || '',
      description: template.description || '',
      icon: template.icon || '',
      color: template.color || ''
    } : null);
    setFormMode('create');
    setFormSection('details');
    setFormOpen(true);
  };

  const openEdit = (category) => {
    setDetailCategory(null);
    setFormCategory(category);
    setFormMode('edit');
    setFormSection('details');
    setFormOpen(true);
  };

  const openAccess = (category) => {
    setDetailCategory(null);
    setFormCategory(category);
    setFormMode('access');
    setFormSection('access');
    setFormOpen(true);
  };

  const openMembers = (category) => {
    setDetailCategory(null);
    setMembersCategory(category);
  };

  const handleSaved = (saved, action) => {
    if (!saved?._id) return;
    setCategories((current) => {
      const exists = current.some((category) => String(category._id) === String(saved._id));
      return exists
        ? current.map((category) => (String(category._id) === String(saved._id) ? { ...category, ...saved } : category))
        : [...current, saved];
    });
    setFormOpen(false);
    setFormCategory(null);
    setDetailRefresh((value) => value + 1);
    notify(action === 'created'
      ? `${saved.name} was created. No role was changed.`
      : `${saved.name} was updated. Category access takes effect for members on their next request.`);
  };

  const handleAssign = async (workerId, categoryId) => {
    const response = await api.put(`/admin/staff/${workerId}/category`, { categoryId: categoryId || null });
    const updated = response.data.teacher;
    if (updated) {
      setStaff((current) => current.map((worker) => (
        String(worker._id) === String(workerId) ? { ...worker, ...updated } : worker
      )));
    }
    setDetailRefresh((value) => value + 1);
    return response.data;
  };

  const handleDelete = async (category) => {
    const response = await api.delete(`/admin/staff-categories/${category._id}`);
    setCategories((current) => current.filter((item) => String(item._id) !== String(category._id)));
    setStaff((current) => current.map((worker) => (
      String(worker.categoryId || '') === String(category._id) ? { ...worker, categoryId: null } : worker
    )));
    setDeleteTarget(null);
    setDetailCategory(null);
    setDetailRefresh((value) => value + 1);
    notify(`${category.name} was deleted. ${plural(Number(response.data.unassigned || 0), 'member')} unassigned; roles were unchanged.`);
  };

  const canChangeWorker = (worker) => canManage || TEACHING_ROLES.includes(worker.role);

  if (error && !loading && categories.length === 0) {
    return (
      <div className="sc-page">
        <header className="sc-header">
          <div>
            <nav className="sc-breadcrumb" aria-label="Breadcrumb">
              <Link to={`${base}/dashboard`}>Dashboard</Link>
              <Icon name="chevronRight" size={12} />
              <span>Staff Management</span>
              <Icon name="chevronRight" size={12} />
              <span>Staff Categories</span>
            </nav>
            <h1>Staff Categories</h1>
            <p>Organize your workforce and manage additional access without changing anyone’s role.</p>
          </div>
        </header>
        <div className="sc-panel">
          <ErrorState title="Staff categories unavailable" message={error} onRetry={() => window.location.reload()} />
        </div>
      </div>
    );
  }

  return (
    <div className="sc-page">
      <header className="sc-header">
        <div>
          <nav className="sc-breadcrumb" aria-label="Breadcrumb">
            <Link to={`${base}/dashboard`}>Dashboard</Link>
            <Icon name="chevronRight" size={12} />
            <span>Staff Management</span>
            <Icon name="chevronRight" size={12} />
            <span>Staff Categories</span>
          </nav>
          <h1>Staff Categories</h1>
          <p>Organize your workforce and manage additional access without changing anyone’s role.</p>
        </div>
        <div className="sc-header-actions">
          <button type="button" className="btn btn-ghost" onClick={() => setGuideOpen(true)}>
            <Icon name="key" size={16} /> Permission guide
          </button>
          {canManage && (
            <button type="button" className="btn btn-primary" onClick={() => openCreate()}>
              <Icon name="plus" size={16} /> New Category
            </button>
          )}
        </div>
      </header>

      {notice && (
        <div className={`sc-callout sc-callout-${notice.type === 'error' ? 'error' : 'success'} sc-page-notice`} role={notice.type === 'error' ? 'alert' : 'status'}>
          <Icon name={notice.type === 'error' ? 'alertCircle' : 'checkCircle'} size={16} />
          <p>{notice.message}</p>
          <button type="button" className="sc-callout-close" onClick={() => setNotice(null)} aria-label="Dismiss message">
            <Icon name="x" size={13} />
          </button>
        </div>
      )}

      {catalogError && (
        <div className="sc-callout sc-callout-warn sc-page-notice" role="status">
          <Icon name="alertTriangle" size={16} />
          <p>{catalogError} You can still review categories and membership, but capability editing is unavailable until the catalogue loads.</p>
        </div>
      )}

      <section className="sc-overview" aria-label="Staff category overview">
        <OverviewCard
          icon="briefcase"
          label="Total categories"
          value={loading ? '—' : effectiveCategories.length}
          sub="School-defined groups"
          tone="blue"
          active={filter === 'all' && !search && sort === 'name:asc'}
          onClick={() => { clearFilters(); scrollToDirectory(); }}
        />
        <OverviewCard
          icon="users"
          label="Categorized staff"
          value={staffLoaded ? categorizedStaff : '—'}
          sub={staffLoaded ? `${plural(categorizedStaff, 'staff account')} with a category` : 'Membership data unavailable'}
          tone="green"
          active={filter === 'with-members'}
          onClick={() => { setFilter('with-members'); setSearch(''); scrollToDirectory(); }}
        />
        <OverviewCard
          icon="user"
          label="Unassigned staff"
          value={staffLoaded ? unassignedStaff.length : '—'}
          sub={staffLoaded ? 'Not in any category' : 'Membership data unavailable'}
          tone="amber"
          onClick={staffLoaded ? () => setUnassignedOpen(true) : undefined}
          disabled={!staffLoaded}
        />
        <OverviewCard
          icon="key"
          label="Additional capabilities"
          value={loading ? '—' : additionalGrants}
          sub={additionalGrants ? `${plural(uniqueCapabilities, 'unique capability', 'unique capabilities')} across categories` : 'No extra access configured'}
          tone="violet"
          active={filter === 'with-access'}
          onClick={() => { setFilter('with-access'); setSearch(''); scrollToDirectory(); }}
        />
        {reviewCategories.length > 0 && (
          <OverviewCard
            icon="alertTriangle"
            label="Review recommended"
            value={reviewCategories.length}
            sub="Restricted or unrecognised grants"
            tone="red"
            active={filter === 'review'}
            onClick={() => { setFilter('review'); setSearch(''); scrollToDirectory(); }}
          />
        )}
      </section>

      {staffError && (
        <div className="sc-callout sc-callout-warn sc-page-notice" role="status">
          <Icon name="alertTriangle" size={16} />
          <p>{staffError} Counts fall back to the last recorded totals, and member management may be unavailable.</p>
        </div>
      )}

      <section className="sc-directory" ref={directoryRef} aria-labelledby="sc-directory-title">
        <div className="sc-directory-head">
          <div>
            <h2 id="sc-directory-title">Your Staff Categories</h2>
            <p>Create and manage groups of staff who share responsibilities or need the same additional access.</p>
          </div>
          {!loading && !error && categories.length > 0 && (
            <span className="sc-directory-count">
              {filteredCategories.length === categories.length
                ? plural(categories.length, 'category', 'categories')
                : `${filteredCategories.length} of ${categories.length} categories`}
            </span>
          )}
        </div>

        {categories.length > 0 && (
          <>
            <div className="sc-toolbar">
              <div className="sc-search">
                <Icon name="search" size={17} />
                <input
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search categories by name or description..."
                  aria-label="Search staff categories"
                  autoComplete="off"
                />
                {search && (
                  <button type="button" className="sc-search-clear" onClick={() => setSearch('')} aria-label="Clear category search">
                    <Icon name="x" size={14} />
                  </button>
                )}
              </div>
              <label className="sc-select-wrap">
                <span className="sc-sr-only">Filter categories</span>
                <Icon name="filter" size={15} />
                <select value={filter} onChange={(event) => setFilter(event.target.value)} aria-label="Filter categories">
                  {filterOptions.map((item) => (
                    <option value={item.key} key={item.key}>{item.label}</option>
                  ))}
                </select>
              </label>
              <label className="sc-select-wrap">
                <span className="sc-sr-only">Sort categories</span>
                <Icon name="layers" size={15} />
                <select value={sort} onChange={(event) => setSort(event.target.value)} aria-label="Sort categories">
                  {CATEGORY_SORTS.map((item) => (
                    <option value={item.key} key={item.key}>{item.label}</option>
                  ))}
                </select>
              </label>
              {filtersActive && (
                <button type="button" className="sc-link-btn sc-clear-filters" onClick={clearFilters}>
                  Clear all
                </button>
              )}
            </div>

            {filtersActive && (
              <div className="sc-chips" aria-label={`${activeFilterCount} active filter${activeFilterCount === 1 ? '' : 's'}`}>
                {search.trim() && (
                  <span className="sc-chip">
                    Search: <strong>{search.trim()}</strong>
                    <button type="button" className="sc-chip-x" onClick={() => setSearch('')} aria-label="Remove search filter">
                      <Icon name="x" size={11} />
                    </button>
                  </span>
                )}
                {filter !== 'all' && (
                  <span className="sc-chip">
                    <strong>{filterLabel}</strong>
                    <button type="button" className="sc-chip-x" onClick={() => setFilter('all')} aria-label="Remove category filter">
                      <Icon name="x" size={11} />
                    </button>
                  </span>
                )}
                {sort !== 'name:asc' && (
                  <span className="sc-chip">
                    Sorted: <strong>{sortLabel}</strong>
                    <button type="button" className="sc-chip-x" onClick={() => setSort('name:asc')} aria-label="Reset category sorting">
                      <Icon name="x" size={11} />
                    </button>
                  </span>
                )}
              </div>
            )}
          </>
        )}

        {loading ? (
          <div className="sc-grid" aria-busy="true" aria-label="Loading staff categories">
            <CardSkeleton />
            <CardSkeleton />
            <CardSkeleton />
          </div>
        ) : error ? (
          <div className="sc-panel">
            <ErrorState title="Staff categories unavailable" message={error} onRetry={() => window.location.reload()} />
          </div>
        ) : categories.length === 0 ? (
          <div className="sc-empty">
            <div className="sc-empty-icon"><Icon name="briefcase" size={28} /></div>
            <h3>Organize your workforce around shared responsibilities</h3>
            <p>
              Staff categories help you group workers who need the same additional access. Categories add capabilities
              on top of each member’s role. They never replace a role or change existing security restrictions.
            </p>
            {canManage ? (
              <>
                <button type="button" className="btn btn-primary" onClick={() => openCreate()}>
                  <Icon name="plus" size={16} /> Create your first category
                </button>
                <div className="sc-templates">
                  <div className="sc-templates-head">
                    <strong>Or start with a safe template</strong>
                    <span>We’ll prefill a name, description and appearance only. You review access before saving.</span>
                  </div>
                  <div className="sc-template-grid">
                    {CATEGORY_TEMPLATES.map((template) => (
                      <button type="button" className="sc-template" key={template.key} onClick={() => openCreate(template)}>
                        <span className={`sc-category-icon sc-color-${template.color}`}>
                          <Icon name={template.icon} size={17} />
                        </span>
                        <span>
                          <strong>{template.name}</strong>
                          <small>{template.description}</small>
                        </span>
                        <Icon name="chevronRight" size={14} className="sc-template-chevron" />
                      </button>
                    ))}
                  </div>
                  <p className="sc-template-note">
                    <Icon name="shield" size={13} />
                    Templates never grant capabilities automatically. The new category starts with no additional access.
                  </p>
                </div>
              </>
            ) : (
              <p className="sc-empty-readonly">The director has not created any staff categories yet.</p>
            )}
          </div>
        ) : filteredCategories.length === 0 ? (
          <EmptyState
            icon="search"
            title="No categories match your filters"
            hint="Try a different search term or clear the filters to see every category."
            action={(
              <button type="button" className="btn btn-outline btn-sm" onClick={clearFilters}>
                <Icon name="refresh" size={14} /> Clear filters
              </button>
            )}
          />
        ) : (
          <div className="sc-grid">
            {filteredCategories.map((category) => (
              <CategoryCard
                key={category._id}
                category={category}
                members={membersByCategory.get(String(category._id)) || []}
                catalog={catalog}
                canManage={canManage}
                onOpen={(item) => setDetailCategory(item)}
                onMembers={openMembers}
                onEdit={openEdit}
                onAccess={openAccess}
                onDelete={(item) => setDeleteTarget(item)}
              />
            ))}
          </div>
        )}
      </section>

      <CapabilityGuide open={guideOpen} catalog={catalog} onClose={() => setGuideOpen(false)} />

      <CategoryFormDrawer
        open={formOpen}
        category={formCategory}
        catalog={catalog}
        mode={formMode}
        initialSection={formSection}
        onClose={() => { setFormOpen(false); setFormCategory(null); }}
        onSaved={handleSaved}
      />

      <CategoryDetailsDrawer
        open={Boolean(detailCategory)}
        category={detailCategory}
        catalog={catalog}
        refreshToken={detailRefresh}
        base={base}
        canManage={canManage}
        canManageMembers={canManageMembers}
        onClose={() => setDetailCategory(null)}
        onEdit={openEdit}
        onManageAccess={openAccess}
        onManageMembers={openMembers}
        onDelete={(item) => { setDetailCategory(null); setDeleteTarget(item); }}
      />

      <CategoryMembersDialog
        open={Boolean(membersCategory)}
        category={membersCategory}
        staff={staff}
        categories={effectiveCategories}
        assignmentEnabled={canManageMembers}
        restrictedCount={memberDialogRestrictedCount}
        currentUserId={currentUserId}
        canChangeWorker={canChangeWorker}
        onClose={() => setMembersCategory(null)}
        onAssign={handleAssign}
      />

      <UnassignedStaffDialog
        open={unassignedOpen}
        staff={staff}
        categories={assignableCategories}
        currentUserId={currentUserId}
        assignmentEnabled={canManageMembers}
        restrictedCategoryCount={blockedAssignmentCategoryCount}
        canChangeWorker={canChangeWorker}
        onClose={() => setUnassignedOpen(false)}
        onAssign={handleAssign}
      />

      <DeleteCategoryDialog
        open={Boolean(deleteTarget)}
        category={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onDelete={handleDelete}
      />
    </div>
  );
}
