import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../../api';
import Icon from '../Icon';
import Modal from '../ui/Modal';
import { Spinner, ErrorState } from '../ui/States';
import {
  auditActionLabel,
  auditDetailText,
  employmentMeta,
  formatDate,
  formatDateTime,
  homeroomLabel,
  isTeachingRole,
  presenceMeta,
  referenceEntries,
  roleLabel,
  workerResponsibilities
} from '../../utils/workforce';
import { EmploymentBadge, PresenceIndicator, RoleBadge, WorkerAvatar } from './WorkforceBits';

function InfoItem({ label, value, muted = false }) {
  return (
    <div className="wf-info-item">
      <div className="wf-info-label">{label}</div>
      <div className={`wf-info-value${muted ? ' muted' : ''}`}>{value}</div>
    </div>
  );
}

/**
 * Read-only quick view for one worker, loaded from the same profile endpoint the
 * full page uses. It deliberately repeats nothing that the endpoint does not
 * return: there is no password, hash or reset token in this payload, and the
 * drawer never invents assignments for non-teaching roles.
 */
export default function WorkerQuickView({
  open,
  workerId,
  base,
  onClose,
  canManage,
  isSelf = false,
  onEdit,
  onStatus,
  onDelete
}) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!open || !workerId) return undefined;
    let active = true;
    setLoading(true);
    setError('');
    setData(null);
    api.get(`/admin/teachers/${workerId}`)
      .then((res) => {
        if (!active) return;
        setData(res.data || null);
      })
      .catch((err) => {
        if (!active) return;
        setError(err.response?.data?.error || 'The worker profile could not be loaded.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [open, workerId, reload]);

  const worker = data?.teacher;
  const assignments = data?.assignments || [];
  const category = data?.category || null;
  const audit = data?.audit || [];
  const references = data?.references || null;
  const manageable = worker ? canManage(worker) : false;
  const employment = worker ? employmentMeta(worker) : null;
  const presence = worker ? presenceMeta(worker) : null;
  const responsibilities = worker ? workerResponsibilities(worker, assignments) : null;
  const linked = referenceEntries(references);
  const linkedTotal = Number(references?.total) || 0;
  const homeroom = worker ? homeroomLabel(worker, assignments) : '';

  const footer = (
    <button type="button" className="btn btn-outline" onClick={onClose}>Close</button>
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Worker quick view"
      placement="right"
      maxWidth={480}
      label={worker ? `${worker.fullName || worker.username} quick view` : 'Worker quick view'}
      footer={footer}
    >
      {loading && <Spinner label="Loading worker…" />}
      {!loading && error && (
        <ErrorState
          title="Quick view unavailable"
          message={error}
          onRetry={() => setReload((value) => value + 1)}
        />
      )}
      {!loading && !error && worker && (
        <>
          <div className="wf-drawer-identity">
            <WorkerAvatar worker={worker} size="xl" />
            <div className="wf-drawer-id-main">
              <div className="wf-drawer-name">{worker.fullName || worker.full_name || worker.username}</div>
              <div className="wf-drawer-username">@{worker.username}</div>
              <div className="wf-drawer-badges">
                <RoleBadge role={worker.role} />
                <EmploymentBadge worker={worker} />
                <PresenceIndicator worker={worker} />
              </div>
            </div>
          </div>

          <section className="wf-drawer-section">
            <div className="wf-drawer-section-title">
              <Icon name="idCard" size={13} /> Employment
            </div>
            <div className="wf-info-grid">
              <InfoItem label="Employment status" value={employment.label} />
              <InfoItem label="Presence" value={presence.detail} />
              <InfoItem label="Department" value={worker.department || 'Not recorded'} muted={!worker.department} />
              <InfoItem label="Staff category" value={category ? category.name : 'No category'} muted={!category} />
              <InfoItem label="Joined" value={worker.createdAt ? formatDate(worker.createdAt) : 'Not recorded'} muted={!worker.createdAt} />
              <InfoItem label="Last seen" value={worker.lastSeen ? formatDateTime(worker.lastSeen) : 'No presence recorded'} muted={!worker.lastSeen} />
            </div>
            {worker.isActive === false && worker.inactiveReason && (
              <div className="wf-modal-note" style={{ marginTop: 10, marginBottom: 0 }}>
                <strong>Inactive reason:</strong> {worker.inactiveReason}
              </div>
            )}
          </section>

          <section className="wf-drawer-section">
            <div className="wf-drawer-section-title">
              <Icon name="clipboardList" size={13} /> Responsibilities
            </div>
            <div className="wf-drawer-resp">
              {responsibilities?.lines?.length ? responsibilities.lines.map((line) => (
                <div className="wf-drawer-resp-line" key={line.label}>
                  <div className="wf-drawer-resp-label">{line.label}</div>
                  <div className={`wf-drawer-resp-value${line.muted ? ' text-muted' : ''}`}>{line.value}</div>
                </div>
              )) : (
                <div className="wf-drawer-note">
                  {isTeachingRole(worker.role)
                    ? 'No homeroom or subject assignments are recorded for this teacher yet.'
                    : 'This role has no class assignments. Its responsibilities are described by the role itself.'}
                </div>
              )}
              {isTeachingRole(worker.role) && homeroom && (
                <div className="wf-drawer-note">Homeroom placement: {homeroom}.</div>
              )}
            </div>
          </section>

          <section className="wf-drawer-section">
            <div className="wf-drawer-section-title">
              <Icon name="user" size={13} /> Account & contact
            </div>
            <div className="wf-info-grid">
              <InfoItem label="Username" value={worker.username || '—'} />
              <InfoItem label="Role" value={roleLabel(worker.role)} />
              <InfoItem label="Email" value={worker.email || 'Not recorded'} muted={!worker.email} />
              <InfoItem label="Phone" value={worker.phone || 'Not recorded'} muted={!worker.phone} />
              {worker.higherExamCreator && (
                <InfoItem label="Exam access" value="Higher exam creator" />
              )}
            </div>
            {category?.permissions?.length > 0 && (
              <div className="wf-modal-note" style={{ marginTop: 10, marginBottom: 0 }}>
                <strong>Category access:</strong> {category.permissions.join(', ')}
              </div>
            )}
          </section>

          <section className="wf-drawer-section">
            <div className="wf-drawer-section-title">
              <Icon name="history" size={13} /> Linked records
            </div>
            {linkedTotal > 0 ? (
              <>
                <div className="wf-drawer-note" style={{ marginBottom: 8 }}>
                  This account is named by {linkedTotal} school record{linkedTotal === 1 ? '' : 's'}.
                  Deactivation keeps those records resolving; permanent deletion is not available.
                </div>
                <div className="wf-chips" style={{ padding: 0 }}>
                  {linked.map((item) => (
                    <span className="wf-chip" key={item.key}>
                      {item.label} <strong>{item.count}</strong>
                    </span>
                  ))}
                </div>
              </>
            ) : (
              <div className="wf-drawer-note">
                No exams, classes, assignments or other school records reference this account.
                Deactivation is still the safer way to retire a worker.
              </div>
            )}
          </section>

          <section className="wf-drawer-section">
            <div className="wf-drawer-section-title">
              <Icon name="activity" size={13} /> Recent activity
            </div>
            {audit.length === 0 ? (
              <div className="wf-drawer-note">No recorded activity for this worker yet.</div>
            ) : (
              <div className="wf-timeline">
                {audit.slice(0, 8).map((entry) => {
                  const detail = auditDetailText(entry);
                  return (
                    <div className="wf-timeline-item" key={entry._id}>
                      <span className="wf-timeline-dot" aria-hidden="true" />
                      <div className="wf-timeline-main">
                        <div className="wf-timeline-title">{auditActionLabel(entry.action)}</div>
                        <div className="wf-timeline-meta">
                          {formatDateTime(entry.createdAt)}
                          {detail ? ` · ${detail}` : ''}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="wf-drawer-section">
            <div className="wf-drawer-section-title">
              <Icon name="settings" size={13} /> Quick actions
            </div>
            <div className="wf-drawer-actions">
              <Link className="wf-drawer-action" to={`${base}/teacher/${worker._id}`} onClick={onClose}>
                <Icon name="user" size={15} /> Open full profile
              </Link>
              {manageable && (
                <button type="button" className="wf-drawer-action" onClick={() => onEdit(worker)}>
                  <Icon name="edit" size={15} /> Edit worker details
                </button>
              )}
              {manageable && (
                <button
                  type="button"
                  className="wf-drawer-action"
                  onClick={() => onStatus(worker)}
                  disabled={isSelf && worker.isActive !== false}
                  title={isSelf && worker.isActive !== false ? 'You cannot deactivate your own account.' : undefined}
                >
                  <Icon name="power" size={15} />
                  {worker.isActive === false ? 'Reactivate account' : 'Deactivate account'}
                </button>
              )}
              {manageable && linkedTotal === 0 && (
                <button
                  type="button"
                  className="wf-drawer-action danger"
                  onClick={() => onDelete(worker)}
                  disabled={isSelf}
                  title={isSelf ? 'You cannot delete your own account.' : undefined}
                >
                  <Icon name="trash" size={15} /> Delete account permanently
                </button>
              )}
              {!manageable && (
                <div className="wf-drawer-note">
                  You can view this account, but only the director can change a non-teaching
                  worker. The academic coordinator manages teacher accounts.
                </div>
              )}
              <div className="wf-drawer-note">
                Passwords, password hashes and reset tokens are never shown in this view.
              </div>
            </div>
          </section>
        </>
      )}
    </Modal>
  );
}
