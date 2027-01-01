import { useEffect, useMemo, useState } from 'react';
import Icon from '../Icon';
import Modal from '../ui/Modal';
import { RoleBadge, WorkerAvatar } from '../workforce/WorkforceBits';
import { roleLabel } from '../../utils/workforce';
import { categoryAccent, categoryIcon } from '../../utils/staffCategories';

function matches(worker, query) {
  if (!query) return true;
  return [
    worker.fullName,
    worker.username,
    worker.role,
    roleLabel(worker.role),
    worker.department
  ].filter(Boolean).join(' ').toLowerCase().includes(query);
}

export default function CategoryMembersDialog({
  open,
  category,
  staff = [],
  categories = [],
  assignmentEnabled = true,
  restrictedCount = 0,
  currentUserId = '',
  canChangeWorker = () => true,
  onClose,
  onAssign
}) {
  const [search, setSearch] = useState('');
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (!open) return;
    setSearch('');
    setBusyId('');
    setError('');
    setNotice('');
  }, [open, category?._id]);

  const categoryId = category?._id;
  const members = useMemo(
    () => staff.filter((worker) => String(worker.categoryId || '') === String(categoryId || '')),
    [staff, categoryId]
  );
  const memberIds = useMemo(() => new Set(members.map((member) => String(member._id))), [members]);
  const categoryNames = useMemo(
    () => new Map(categories.map((item) => [String(item._id), item.name])),
    [categories]
  );
  const query = search.trim().toLowerCase();
  const candidates = useMemo(
    () => staff
      .filter((worker) => String(worker._id) !== String(currentUserId || ''))
      .filter((worker) => canChangeWorker(worker))
      .filter((worker) => !memberIds.has(String(worker._id)))
      .filter((worker) => matches(worker, query))
      .sort((left, right) => String(left.fullName || '').localeCompare(String(right.fullName || ''))),
    [staff, memberIds, currentUserId, query, canChangeWorker]
  );
  const permissionCount = (category?.permissions || []).length;
  const canAdd = assignmentEnabled && restrictedCount === 0;

  const changeMembership = async (worker, nextCategoryId) => {
    setBusyId(String(worker._id));
    setError('');
    setNotice('');
    try {
      await onAssign(worker._id, nextCategoryId);
      setNotice(nextCategoryId
        ? `${worker.fullName || worker.username} ${worker.categoryId ? 'moved into' : 'added to'} ${category?.name || 'the category'}. Their role did not change.`
        : `${worker.fullName || worker.username} removed from ${category?.name || 'the category'}. Their role and other access did not change.`);
    } catch (err) {
      setError(err.response?.data?.error || err.message || 'The membership could not be changed.');
    } finally {
      setBusyId('');
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Manage members${category?.name ? ` · ${category.name}` : ''}`}
      maxWidth={780}
      label={`Manage members for ${category?.name || 'staff category'}`}
      footer={<button type="button" className="btn btn-ghost" onClick={onClose}>Done</button>}
    >
      <div className="sc-members-dialog">
        <div className="sc-members-intro">
          <span className={`sc-category-icon sc-category-icon-lg sc-color-${categoryAccent(category?.color)}`}>
            <Icon name={category?.icon ? categoryIcon(category.icon) : 'users'} size={20} />
          </span>
          <div>
            <strong>{category?.name || 'Staff category'}</strong>
            <p>
              Each worker belongs to one category. {permissionCount > 0
                ? <>Adding someone grants the category’s <b>{permissionCount} additional capabilit{permissionCount === 1 ? 'y' : 'ies'}</b> on top of their role; it does not change their role.</>
                : 'This category has no additional access. Membership is organisational only.'}
            </p>
          </div>
          <span className="sc-members-count">{members.length} member{members.length === 1 ? '' : 's'}</span>
        </div>

        {!assignmentEnabled && (
          <div className="sc-callout sc-callout-info">
            <Icon name="info" size={16} />
            <div>
              <strong>Read-only membership</strong>
              <p>Your role can review this category but cannot assign or remove members.</p>
            </div>
          </div>
        )}

        {assignmentEnabled && restrictedCount > 0 && (
          <div className="sc-callout sc-callout-warn">
            <Icon name="shield" size={16} />
            <div>
              <strong>New members cannot be added yet</strong>
              <p>
                This category still carries {restrictedCount} restricted legacy grant{restrictedCount === 1 ? '' : 's'}.
                Existing members keep that access, but a new member must not inherit it. Remove the restricted
                capability from the category’s access before adding anyone else.
              </p>
            </div>
          </div>
        )}

        {notice && <div className="sc-callout sc-callout-success" role="status"><Icon name="checkCircle" size={16} /><p>{notice}</p></div>}
        {error && <div className="sc-callout sc-callout-error" role="alert"><Icon name="alertCircle" size={16} /><p>{error}</p></div>}

        <section className="sc-members-section" aria-labelledby="sc-current-members">
          <div className="sc-members-section-head">
            <div>
              <h3 id="sc-current-members">Current members</h3>
              <p>Removing a member only removes this category membership and its additional grants.</p>
            </div>
          </div>
          {members.length === 0 ? (
            <div className="sc-detail-empty">
              <Icon name="users" size={18} />
              <span>No staff members in this category yet.</span>
            </div>
          ) : (
            <div className="sc-member-manage-list">
              {members.map((member) => (
                <div className="sc-member-manage-row" key={member._id}>
                  <WorkerAvatar worker={member} size="sm" />
                  <div className="sc-member-main">
                    <strong>{member.fullName || member.username}</strong>
                    <span>@{member.username} · {member.department || 'No department'}</span>
                  </div>
                  <RoleBadge role={member.role} />
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm sc-remove-member"
                    disabled={!assignmentEnabled || !canChangeWorker(member) || busyId === String(member._id)}
                    title={!assignmentEnabled
                      ? 'Membership is read-only for your role.'
                      : !canChangeWorker(member) ? 'Your role can only manage teacher accounts.' : 'Remove from this category'}
                    onClick={() => changeMembership(member, null)}
                  >
                    {busyId === String(member._id) ? 'Removing…' : 'Remove'}
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        {canAdd && (
        <section className="sc-members-section" aria-labelledby="sc-add-members">
          <div className="sc-members-section-head">
            <div>
              <h3 id="sc-add-members">Add staff</h3>
              <p>Find a worker by name, username, role or department. Their current role is always shown.</p>
            </div>
          </div>
          <div className="sc-search sc-search-inline sc-members-search">
            <Icon name="search" size={16} />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search by name, username, role, or department..."
              aria-label="Search staff to add"
              autoComplete="off"
            />
            {search && (
              <button type="button" className="sc-search-clear" onClick={() => setSearch('')} aria-label="Clear staff search">
                <Icon name="x" size={14} />
              </button>
            )}
          </div>
          {candidates.length === 0 ? (
            <div className="sc-detail-empty">
              <Icon name="search" size={18} />
              <span>{query ? `No available staff match “${search}”.` : 'Every eligible staff member is already in this category.'}</span>
            </div>
          ) : (
            <div className="sc-candidate-list" role="list">
              {candidates.map((worker) => {
                const currentCategory = worker.categoryId ? categoryNames.get(String(worker.categoryId)) : '';
                return (
                  <div className="sc-candidate-row" key={worker._id} role="listitem">
                    <WorkerAvatar worker={worker} size="sm" />
                    <div className="sc-member-main">
                      <strong>{worker.fullName || worker.username}</strong>
                      <span>@{worker.username} · {worker.department || 'No department'}</span>
                    </div>
                    <RoleBadge role={worker.role} />
                    <span className={`sc-current-category${currentCategory ? '' : ' is-empty'}`}>
                      {currentCategory || 'No category'}
                    </span>
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      disabled={!assignmentEnabled || busyId === String(worker._id)}
                      onClick={() => changeMembership(worker, categoryId)}
                      title={currentCategory ? `Move from ${currentCategory}` : 'Add to this category'}
                    >
                      {busyId === String(worker._id)
                        ? 'Saving…'
                        : currentCategory ? 'Move here' : 'Add'}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
          <p className="sc-members-note">
            <Icon name="info" size={13} />
            Moving a worker to this category removes the additional grants derived from their previous category. It never changes their role or deletes their account.
          </p>
        </section>
        )}
      </div>
    </Modal>
  );
}
