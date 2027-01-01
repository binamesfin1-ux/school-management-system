import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../../api';
import Icon from '../Icon';
import Modal from '../ui/Modal';
import { EmploymentBadge, RoleBadge, WorkerAvatar } from '../workforce/WorkforceBits';
import {
  auditEventFor,
  categoryAccent,
  categoryIcon,
  categoryNeedsReview,
  reviewReason,
  selectedGroups
} from '../../utils/staffCategories';
import { formatDate, formatDateTime } from '../../utils/workforce';

const EMPTY_PERMISSIONS = Object.freeze([]);

function DetailSkeleton() {
  return (
    <div className="sc-detail-skeleton" aria-hidden="true">
      <div className="sc-skeleton sc-skeleton-identity" />
      <div className="sc-skeleton sc-skeleton-stats" />
      <div className="sc-skeleton sc-skeleton-block" />
      <div className="sc-skeleton sc-skeleton-block" />
    </div>
  );
}

export default function CategoryDetailsDrawer({
  open,
  category,
  catalog,
  refreshToken = 0,
  base = '/admin',
  canManage = false,
  canManageMembers = false,
  onClose,
  onEdit,
  onManageAccess,
  onManageMembers,
  onDelete
}) {
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const categoryId = category?._id || detail?.category?._id;

  useEffect(() => {
    if (!open || !category?._id) return undefined;
    let active = true;
    setLoading(true);
    setError('');
    api.get(`/admin/staff-categories/${category._id}`)
      .then((response) => {
        if (active) setDetail(response.data);
      })
      .catch((err) => {
        if (active) setError(err.response?.data?.error || 'The category could not be loaded.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [open, category?._id, refreshToken]);

  useEffect(() => {
    if (!open) setDetail(null);
  }, [open]);

  const current = detail?.category || category || null;
  const members = detail?.members || [];
  const activity = detail?.activity || [];
  const permissions = current?.permissions || EMPTY_PERMISSIONS;
  const groups = useMemo(() => selectedGroups(catalog, permissions), [catalog, permissions]);
  const restricted = useMemo(
    () => groups.flatMap((group) => group.capabilities).filter((capability) => capability.restricted),
    [groups]
  );
  const needsReview = categoryNeedsReview(current, catalog);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Category details"
      placement="right"
      maxWidth={640}
      label={`Category details${current?.name ? `: ${current.name}` : ''}`}
      footer={(
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>Close</button>
          {canManageMembers && current && (
            <button type="button" className="btn btn-primary" onClick={() => onManageMembers?.(current)}>
              Manage members
            </button>
          )}
        </>
      )}
    >
      {loading && !detail ? <DetailSkeleton /> : null}
      {error ? (
        <div className="sc-detail-error" role="alert">
          <Icon name="alertCircle" size={20} />
          <strong>Category unavailable</strong>
          <p>{error}</p>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>Close</button>
        </div>
      ) : null}

      {!error && current && (
        <div className="sc-detail">
          <div className={`sc-detail-identity sc-color-${categoryAccent(current.color)}`}>
            <span className={`sc-category-icon sc-category-icon-lg sc-color-${categoryAccent(current.color)}`}>
              <Icon name={categoryIcon(current.icon)} size={22} />
            </span>
            <div className="sc-detail-identity-main">
              <div className="sc-detail-kicker">Staff category</div>
              <h2>{current.name}</h2>
              <p>{current.description || 'No description has been added for this category.'}</p>
              <div className="sc-detail-badges">
                <span className="sc-meta-pill">
                  <Icon name="users" size={12} />
                  {Number(current.memberCount || members.length)} member{Number(current.memberCount || members.length) === 1 ? '' : 's'}
                </span>
                <span className="sc-meta-pill">
                  <Icon name="key" size={12} />
                  {permissions.length} additional capabilit{permissions.length === 1 ? 'y' : 'ies'}
                </span>
                {needsReview && (
                  <span className="sc-meta-pill is-warn">
                    <Icon name="alertTriangle" size={12} />
                    Needs review
                  </span>
                )}
              </div>
            </div>
          </div>

          {needsReview && (
            <div className="sc-callout sc-callout-warn" role="alert">
              <Icon name="alertTriangle" size={16} />
              <div>
                <strong>Review recommended</strong>
                <p>{reviewReason(current, catalog)}</p>
              </div>
            </div>
          )}

          <div className="sc-detail-actions">
            {canManage && (
              <>
                <button type="button" className="btn btn-outline btn-sm" onClick={() => onEdit?.(current)}>
                  <Icon name="edit" size={14} /> Edit category
                </button>
                <button type="button" className="btn btn-outline btn-sm" onClick={() => onManageAccess?.(current)}>
                  <Icon name="key" size={14} /> Manage access
                </button>
              </>
            )}
            {canManageMembers && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => onManageMembers?.(current)}>
                <Icon name="users" size={14} /> Manage members
              </button>
            )}
            {canManage && (
              <button type="button" className="btn btn-ghost btn-sm sc-danger-link" onClick={() => onDelete?.(current)}>
                <Icon name="trash" size={14} /> Delete
              </button>
            )}
          </div>

          <div className="sc-detail-stats">
            <div>
              <span>Created</span>
              <strong>{formatDate(current.createdAt) || 'Not recorded'}</strong>
            </div>
            <div>
              <span>Last updated</span>
              <strong>{formatDateTime(current.updatedAt) || 'Not recorded'}</strong>
            </div>
            <div>
              <span>Membership model</span>
              <strong>One category per worker</strong>
            </div>
          </div>

          <section className="sc-detail-section" aria-labelledby="sc-detail-members">
            <div className="sc-detail-section-head">
              <div>
                <h3 id="sc-detail-members">Members</h3>
                <p>Assigning a worker here adds this category’s capabilities without changing their role.</p>
              </div>
              {canManageMembers && (
                <button type="button" className="sc-link-btn" onClick={() => onManageMembers?.(current)}>
                  Manage members
                </button>
              )}
            </div>
            {members.length === 0 ? (
              <div className="sc-detail-empty">
                <Icon name="users" size={18} />
                <span>No staff members are assigned to this category yet.</span>
              </div>
            ) : (
              <div className="sc-member-list">
                {members.map((member) => (
                  <div className="sc-member-row" key={member._id}>
                    <WorkerAvatar worker={member} size="sm" />
                    <div className="sc-member-main">
                      <Link to={`${base}/teacher/${member._id}`} className="sc-member-name">
                        {member.fullName || member.username}
                      </Link>
                      <span className="sc-member-username">@{member.username}</span>
                    </div>
                    <div className="sc-member-meta">
                      <RoleBadge role={member.role} />
                      <span className="sc-member-department">{member.department || 'No department'}</span>
                    </div>
                    <EmploymentBadge worker={member} />
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="sc-detail-section" aria-labelledby="sc-detail-access">
            <div className="sc-detail-section-head">
              <div>
                <h3 id="sc-detail-access">Additional access</h3>
                <p>These grants are added to members’ existing role access. Roles are never changed here.</p>
              </div>
              {canManage && (
                <button type="button" className="sc-link-btn" onClick={() => onManageAccess?.(current)}>
                  Manage access
                </button>
              )}
            </div>
            {permissions.length === 0 ? (
              <div className="sc-detail-empty">
                <Icon name="lock" size={18} />
                <span>No additional access. Members keep only the capabilities of their staff role.</span>
              </div>
            ) : (
              <div className="sc-detail-access-groups">
                {groups.map((group) => (
                  <div className="sc-detail-access-group" key={group.key}>
                    <div className="sc-detail-access-head">
                      <span>{group.label}</span>
                      <strong>{group.capabilities.length}</strong>
                    </div>
                    <div className="sc-detail-cap-list">
                      {group.capabilities.map((capability) => (
                        <span className={`sc-detail-cap${capability.restricted ? ' is-restricted' : ''}`} key={capability.key}>
                          {capability.restricted ? <Icon name="lock" size={11} /> : <Icon name="check" size={11} />}
                          {capability.label}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
                {restricted.length > 0 && (
                  <div className="sc-inline-note is-warn">
                    <Icon name="alertTriangle" size={13} />
                    {restricted.length} restricted grant{restricted.length === 1 ? '' : 's'} still active. Review and remove them when appropriate.
                  </div>
                )}
              </div>
            )}
          </section>

          <section className="sc-detail-section" aria-labelledby="sc-detail-activity">
            <div className="sc-detail-section-head">
              <div>
                <h3 id="sc-detail-activity">Activity history</h3>
                <p>Recorded changes to this category and its membership.</p>
              </div>
            </div>
            {activity.length === 0 ? (
              <div className="sc-detail-empty">
                <Icon name="history" size={18} />
                <span>No recorded activity for this category yet.</span>
              </div>
            ) : (
              <ol className="sc-activity-list">
                {activity.map((entry) => {
                  const event = auditEventFor(entry, categoryId, catalog);
                  return (
                    <li className="sc-activity" key={entry._id || `${entry.action}-${entry.createdAt}`}>
                      <span className={`sc-activity-icon sc-tone-${event.tone}`}>
                        <Icon name={event.icon} size={14} />
                      </span>
                      <div className="sc-activity-main">
                        <div className="sc-activity-title">{event.title}</div>
                        {event.detail && <p>{event.detail}</p>}
                        <div className="sc-activity-meta">
                          <span>{event.actor}</span>
                          <span title={event.exactTime}>{event.time}</span>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </section>

          {canManage && (
            <div className="sc-detail-danger">
              <div>
                <strong>Delete this category</strong>
                <p>Members are unassigned, additional grants derived from it are removed, and its audit history is kept. No role is changed.</p>
              </div>
              <button type="button" className="btn btn-danger btn-sm" onClick={() => onDelete?.(current)}>
                Delete category
              </button>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
