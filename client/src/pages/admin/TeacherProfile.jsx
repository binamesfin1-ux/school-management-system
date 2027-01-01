import React, { useState, useEffect } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { usePortalBase, useRoleFlags } from '../../utils/portal';
import api from '../../api';
import Icon from '../../components/Icon';
import {
  EmploymentBadge,
  PresenceIndicator,
  RoleBadge,
  WorkerAvatar
} from '../../components/workforce/WorkforceBits';
import {
  isTeachingRole,
  referenceEntries,
  roleLabel
} from '../../utils/workforce';
import '../pages.css';
import './Workforce.css';

// Audit actions worth naming in plain English; anything else shows raw.
const ACTION_LABELS = {
  teacher_create: 'Account created',
  teacher_update: 'Account edited',
  teacher_delete: 'Account deleted',
  teacher_status_change: 'Employment status changed',
  teacher_department_change: 'Department changed',
  staff_category_assign: 'Category assigned',
  staff_category_unassign: 'Category removed',
  staff_category_create: 'Category created',
  staff_category_update: 'Category edited',
  staff_category_delete: 'Category deleted',
  send_warning: 'Warning sent',
  login: 'Signed in',
  logout: 'Signed out'
};

// One worker's profile (item 10): who they are, what they teach, which category
// they belong to, and the audit trail that names them — as actor or target.
export default function AdminTeacherProfile() {
  const { id } = useParams();
  const { isDirector, isAcademic } = useRoleFlags();
  const base = usePortalBase();
  const navigate = useNavigate();
  const canManageStaff = isDirector || isAcademic;

  const [teacher, setTeacher] = useState(null);
  const [assignments, setAssignments] = useState([]);
  const [category, setCategory] = useState(null);
  const [audit, setAudit] = useState([]);
  const [references, setReferences] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [statusBusy, setStatusBusy] = useState(false);

  useEffect(() => {
    setLoading(true);
    api.get(`/admin/teachers/${id}`)
      .then((res) => {
        setTeacher(res.data.teacher);
        setAssignments(res.data.assignments || []);
        setCategory(res.data.category || null);
        setAudit(res.data.audit || []);
        setReferences(res.data.references || null);
        setError('');
      })
      .catch((err) => setError(err.response?.data?.error || 'Failed to load worker.'))
      .finally(() => setLoading(false));
  }, [id, reloadKey]);

  const canManageWorker = teacher
    && (isDirector || (isAcademic && isTeachingRole(teacher.role)));
  const linkedRecords = referenceEntries(references);
  const linkedTotal = Number(references?.total) || 0;

  const handleDelete = async () => {
    if (!teacher) return;
    if (!window.confirm(`Delete worker "${teacher.fullName || teacher.username}" permanently? This is only possible when no school records reference the account.`)) return;
    try {
      await api.delete(`/admin/teachers/${id}`);
      navigate(`${base}/teachers`);
    } catch (err) {
      alert(err.response?.data?.error || 'Failed to delete worker.');
    }
  };

  const handleStatus = async () => {
    if (!teacher) return;
    const nextActive = teacher.isActive === false;
    const message = nextActive
      ? `Reactivate "${teacher.fullName || teacher.username}"? They will be able to sign in again.`
      : `Deactivate "${teacher.fullName || teacher.username}"? They will be signed out and blocked from signing in, while their records are kept.`;
    if (!window.confirm(message)) return;
    setStatusBusy(true);
    try {
      await api.patch(`/admin/teachers/${id}/status`, { isActive: nextActive });
      setReloadKey((key) => key + 1);
    } catch (err) {
      alert(err.response?.data?.error || 'Failed to change employment status.');
    } finally {
      setStatusBusy(false);
    }
  };

  if (!canManageStaff) {
    return (
      <div className="page fade-in">
        <div className="empty" style={{ paddingTop: 80 }}>
          <div style={{ fontSize: 48, marginBottom: 16 }}>🔒</div>
          <div style={{ fontSize: 18, fontWeight: 600, marginBottom: 8 }}>Staff management</div>
          <div className="text-muted">Only the director and the academic coordinator can view worker profiles.</div>
        </div>
      </div>
    );
  }

  if (loading) return <div className="page"><div className="spinner" /></div>;
  if (error || !teacher) {
    return (
      <div className="page fade-in">
        <div className="glass panel empty">{error || 'Worker not found.'}</div>
        <Link to={`${base}/teachers`} className="btn btn-ghost">Back to School Workers</Link>
      </div>
    );
  }

  const subjectAssigns = assignments.filter((a) => a.assignmentType === 'subject');
  const homeroom = assignments.find((a) => a.assignmentType === 'homeroom');
  const homeroomLabel = homeroom
    ? `Grade ${homeroom.gradeLevel}-${homeroom.section}`
    : teacher.homeroomGrade && teacher.homeroomSection
      ? `Grade ${teacher.homeroomGrade}-${teacher.homeroomSection}`
      : '-';

  const infoRow = (label, value) => (
    <div style={{ padding: '10px 0', borderBottom: '1px solid var(--card-border)' }}>
      <div className="text-muted" style={{ fontSize: 12, marginBottom: 2 }}>{label}</div>
      <div style={{ fontSize: 14 }}>{value || '—'}</div>
    </div>
  );

  return (
    <div className="page fade-in">
      <div className="page-head">
        <div>
          <Link to={`${base}/teachers`} className="text-muted" style={{ fontSize: 13 }}>← School Workers</Link>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 6 }}>
            <WorkerAvatar worker={teacher} size="lg" />
            <div>
              <h2 className="page-title" style={{ marginBottom: 2 }}>
                {teacher.fullName || teacher.username}
              </h2>
              <div className="flex items-center gap-2" style={{ flexWrap: 'wrap' }}>
                <span className="text-muted" style={{ fontSize: 13 }}>@{teacher.username}</span>
                <RoleBadge role={teacher.role} />
                <EmploymentBadge worker={teacher} />
              </div>
            </div>
          </div>
        </div>
        <div className="flex gap-2" style={{ flexWrap: 'wrap' }}>
          {canManageWorker && (
            <>
              <button className="btn btn-outline" onClick={() => navigate(`${base}/teacher-edit/${id}`)}>Edit</button>
              <button className="btn btn-outline" onClick={handleStatus} disabled={statusBusy}>
                <Icon name="power" size={14} />
                {statusBusy ? 'Saving…' : teacher.isActive === false ? 'Reactivate' : 'Deactivate'}
              </button>
              {linkedTotal === 0 && (
                <button className="btn btn-danger" onClick={handleDelete}>Delete</button>
              )}
            </>
          )}
        </div>
      </div>

      <div className="grid" style={{ gridTemplateColumns: 'minmax(280px, 1fr) minmax(320px, 1.4fr)', gap: 16, alignItems: 'start' }}>
        <div className="glass panel">
          <div className="panel-title">Account</div>
          {infoRow('Role', roleLabel(teacher.role))}
          {infoRow('Username', teacher.username)}
          {infoRow('Email', teacher.email)}
          {infoRow('Phone', teacher.phone)}
          {infoRow('Address', teacher.address)}
          {infoRow('Date of birth', teacher.dateOfBirth ? new Date(teacher.dateOfBirth).toLocaleDateString() : '')}
          {infoRow('Department', teacher.department)}
          {infoRow('Category', category ? category.name : 'No category')}
          {infoRow('Homeroom', homeroomLabel)}
          {infoRow('Employment status', <EmploymentBadge worker={teacher} />)}
          {infoRow('Presence', <PresenceIndicator worker={teacher} />)}
          {teacher.isActive === false && teacher.inactiveReason && infoRow('Inactive reason', teacher.inactiveReason)}
          {infoRow('Member since', teacher.createdAt ? new Date(teacher.createdAt).toLocaleDateString() : '')}
          {infoRow('Last seen', teacher.lastSeen ? new Date(teacher.lastSeen).toLocaleString() : '—')}
          {teacher.higherExamCreator && infoRow('Exam access', 'Higher exam creator')}
          {(teacher.emergencyContacts || []).length > 0 && (
            <div style={{ marginTop: 4 }}>
              <div className="panel-title" style={{ marginTop: 14 }}>Emergency contacts</div>
              {(teacher.emergencyContacts || []).map((c, i) => (
                <div key={i} style={{ padding: '8px 0', borderBottom: '1px solid var(--card-border)' }}>
                  <div style={{ fontSize: 14 }}>{c.name}{c.isPrimary ? ' (primary)' : ''}</div>
                  <div className="text-muted" style={{ fontSize: 12 }}>{c.relation}{c.phone ? ` · ${c.phone}` : ''}</div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div>
          <div className="glass panel" style={{ marginBottom: 16 }}>
            <div className="panel-title">Assignments</div>
            <div style={{ marginBottom: 10 }}>
              <span className="text-muted" style={{ fontSize: 12 }}>Subjects ({subjectAssigns.length})</span>
              <div style={{ fontSize: 14, marginTop: 4 }}>
                {subjectAssigns.length
                  ? subjectAssigns.map((a) => a.subjectId?.name || a.subjectId).join(', ')
                  : '—'}
              </div>
            </div>
            <div>
              <span className="text-muted" style={{ fontSize: 12 }}>Homeroom</span>
              <div style={{ fontSize: 14, marginTop: 4 }}>{homeroomLabel}</div>
            </div>
            {category && category.permissions?.length > 0 && (
              <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--card-border)' }}>
                <span className="text-muted" style={{ fontSize: 12 }}>Extra access from category</span>
                <div style={{ fontSize: 13, marginTop: 4 }}>{category.permissions.join(', ')}</div>
              </div>
            )}
          </div>

          <div className="glass panel" style={{ marginBottom: 16 }}>
            <div className="panel-title">Linked records</div>
            {linkedTotal > 0 ? (
              <>
                <div className="text-muted" style={{ fontSize: 12, lineHeight: 1.5, marginBottom: 10 }}>
                  This account is named by {linkedTotal} school record{linkedTotal === 1 ? '' : 's'}.
                  Deactivation keeps those records resolving, so permanent deletion is unavailable.
                </div>
                <div className="wf-chips" style={{ padding: 0 }}>
                  {linkedRecords.map((item) => (
                    <span className="wf-chip" key={item.key}>{item.label} <strong>{item.count}</strong></span>
                  ))}
                </div>
              </>
            ) : (
              <div className="text-muted" style={{ fontSize: 12, lineHeight: 1.5 }}>
                No exams, classes, assignments or other school records reference this account.
                Deactivation is still the safer way to retire a worker.
              </div>
            )}
          </div>

          <div className="glass panel">
            <div className="panel-title">Activity trail</div>
            {audit.length === 0 ? (
              <div className="text-muted" style={{ fontSize: 13 }}>No recorded activity for this worker yet.</div>
            ) : (
              <div style={{ maxHeight: 320, overflowY: 'auto' }}>
                {audit.map((e) => (
                  <div key={e._id} style={{ padding: '8px 0', borderBottom: '1px solid var(--card-border)', fontSize: 13 }}>
                    <div className="flex items-center gap-2" style={{ flexWrap: 'wrap' }}>
                      <strong>{ACTION_LABELS[e.action] || e.action}</strong>
                      <span className="text-muted" style={{ fontSize: 12 }}>
                        {e.createdAt ? new Date(e.createdAt).toLocaleString() : ''}
                      </span>
                    </div>
                    {e.details && Object.keys(e.details).length > 0 && (
                      <div className="text-muted" style={{ fontSize: 12, marginTop: 2 }}>
                        {Object.entries(e.details).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`).join(' · ')}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
