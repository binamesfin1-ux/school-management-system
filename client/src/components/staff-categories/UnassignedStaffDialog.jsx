import { useEffect, useMemo, useState } from 'react';
import Icon from '../Icon';
import Modal from '../ui/Modal';
import { RoleBadge, WorkerAvatar } from '../workforce/WorkforceBits';
import { roleLabel } from '../../utils/workforce';

export default function UnassignedStaffDialog({
  open,
  staff = [],
  categories = [],
  currentUserId = '',
  assignmentEnabled = true,
  restrictedCategoryCount = 0,
  canChangeWorker = () => true,
  onClose,
  onAssign
}) {
  const [search, setSearch] = useState('');
  const [choices, setChoices] = useState({});
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (!open) return;
    setSearch('');
    setChoices({});
    setBusyId('');
    setError('');
    setNotice('');
  }, [open]);

  const categoryIds = useMemo(() => new Set(categories.map((category) => String(category._id))), [categories]);
  const unassigned = useMemo(() => staff
    .filter((worker) => canChangeWorker(worker))
    .filter((worker) => !worker.categoryId || !categoryIds.has(String(worker.categoryId)))
    .filter((worker) => {
      const query = search.trim().toLowerCase();
      if (!query) return true;
      return [worker.fullName, worker.username, worker.role, roleLabel(worker.role), worker.department]
        .filter(Boolean).join(' ').toLowerCase().includes(query);
    })
    .sort((left, right) => String(left.fullName || '').localeCompare(String(right.fullName || ''))),
  [staff, categoryIds, search, canChangeWorker]);

  const includesSelf = unassigned.some((worker) => String(worker._id) === String(currentUserId || ''));

  const assign = async (worker) => {
    const categoryId = choices[worker._id];
    if (!categoryId) return;
    setBusyId(String(worker._id));
    setError('');
    setNotice('');
    try {
      await onAssign(worker._id, categoryId);
      const category = categories.find((item) => String(item._id) === String(categoryId));
      setNotice(`${worker.fullName || worker.username} added to ${category?.name || 'the category'}. Their role did not change.`);
      setChoices((current) => ({ ...current, [worker._id]: '' }));
    } catch (err) {
      setError(err.response?.data?.error || err.message || 'The worker could not be assigned.');
    } finally {
      setBusyId('');
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Unassigned staff"
      maxWidth={740}
      label="Staff without a category"
      footer={<button type="button" className="btn btn-ghost" onClick={onClose}>Close</button>}
    >
      <div className="sc-unassigned">
        <div className="sc-members-intro">
          <span className="sc-category-icon sc-category-icon-lg sc-color-amber">
            <Icon name="users" size={20} />
          </span>
          <div>
            <strong>{unassigned.length} eligible staff member{unassigned.length === 1 ? '' : 's'} without a category</strong>
            <p>Categories are optional organisational groups. Assigning one adds only that category’s additional access and never changes the worker’s role.</p>
          </div>
        </div>

        {notice && <div className="sc-callout sc-callout-success" role="status"><Icon name="checkCircle" size={16} /><p>{notice}</p></div>}
        {error && <div className="sc-callout sc-callout-error" role="alert"><Icon name="alertCircle" size={16} /><p>{error}</p></div>}
        {includesSelf && (
          <div className="sc-callout sc-callout-info">
            <Icon name="shield" size={16} />
            <div>
              <strong>Your own account is included</strong>
              <p>You can join a category without additional access. Categories that grant access are hidden for your own account to prevent self-escalation.</p>
            </div>
          </div>
        )}

        {restrictedCategoryCount > 0 && (
          <div className="sc-callout sc-callout-warn">
            <Icon name="shield" size={16} />
            <div>
              <strong>Some categories are not listed</strong>
              <p>
                {restrictedCategoryCount} categor{restrictedCategoryCount === 1 ? 'y is' : 'ies are'} hidden
                because {restrictedCategoryCount === 1 ? 'it still carries' : 'they still carry'} restricted
                legacy access. Existing members keep that access, but new members cannot inherit it until a
                director removes the restricted grants.
              </p>
            </div>
          </div>
        )}

        <div className="sc-search sc-search-inline">
          <Icon name="search" size={16} />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search unassigned staff..."
            aria-label="Search unassigned staff"
          />
          {search && (
            <button type="button" className="sc-search-clear" onClick={() => setSearch('')} aria-label="Clear unassigned staff search">
              <Icon name="x" size={14} />
            </button>
          )}
        </div>

        {unassigned.length === 0 ? (
          <div className="sc-detail-empty">
            <Icon name="checkCircle" size={18} />
            <span>{search ? 'No unassigned staff match this search.' : 'Every eligible staff member belongs to a category.'}</span>
          </div>
        ) : (
          <div className="sc-candidate-list">
            {unassigned.map((worker) => {
              const isSelf = String(worker._id) === String(currentUserId || '');
              const availableCategories = isSelf
                ? categories.filter((category) => (category.permissions || []).length === 0)
                : categories;
              return (
                <div className="sc-candidate-row sc-unassigned-row" key={worker._id}>
                  <WorkerAvatar worker={worker} size="sm" />
                  <div className="sc-member-main">
                    <strong>{worker.fullName || worker.username}{isSelf ? ' (you)' : ''}</strong>
                    <span>@{worker.username} · {worker.department || 'No department'}</span>
                  </div>
                  <RoleBadge role={worker.role} />
                  <select
                    value={choices[worker._id] || ''}
                    onChange={(event) => setChoices((current) => ({ ...current, [worker._id]: event.target.value }))}
                    aria-label={`Assign ${worker.fullName || worker.username} to a category`}
                    disabled={!assignmentEnabled}
                    title={isSelf && availableCategories.length === 0
                      ? 'No category without additional access is available for your own account.'
                      : undefined}
                  >
                    <option value="">Choose category…</option>
                    {availableCategories.map((category) => (
                      <option value={category._id} key={category._id}>
                        {category.name}
                        {(category.permissions || []).length ? ` · ${category.permissions.length} extra` : ''}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    disabled={!assignmentEnabled || !choices[worker._id] || busyId === String(worker._id)}
                    onClick={() => assign(worker)}
                  >
                    {busyId === String(worker._id) ? 'Assigning…' : 'Assign'}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}
