import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { usePortalBase, useRoleFlags } from '../../utils/portal';
import api from '../../api';
import Icon from '../../components/Icon';
import Modal from '../../components/ui/Modal';
import RowMenu from '../../components/ui/RowMenu';
import { EmptyState, ErrorState } from '../../components/ui/States';
import WorkerQuickView from '../../components/workforce/WorkerQuickView';
import {
  EmploymentBadge,
  PresenceIndicator,
  RoleBadge,
  SelectCheckbox,
  SortHeader,
  WorkerAvatar,
  WorkerIdentity
} from '../../components/workforce/WorkforceBits';
import {
  STAFF_GROUPS,
  assignmentSummary,
  employmentMeta,
  homeroomLabel,
  isTeachingRole,
  presenceMeta,
  roleLabel,
  searchTextFor,
  sortDirectoryEntries,
  staffGroupForRole,
  staffGroupMeta,
  workerResponsibilities
} from '../../utils/workforce';
import './Workforce.css';
import '../../components/premium.css';

const PAGE_SIZES = [10, 25, 50];
const STAT_META = [
  {
    key: 'total', label: 'Total workers', icon: 'users', accent: 'var(--primary)',
    sub: 'Every staff account on record',
    apply: (setters) => setters.reset()
  },
  {
    key: 'teaching', label: 'Teaching staff', icon: 'grad', accent: 'var(--primary)',
    sub: 'Homeroom and subject teachers',
    apply: (setters) => setters.group('teaching')
  },
  {
    key: 'administration', label: 'Administration', icon: 'briefcase', accent: 'var(--secondary)',
    sub: 'Director and registrar office',
    apply: (setters) => setters.group('administration')
  },
  {
    key: 'academic_leadership', label: 'Academic leadership', icon: 'award', accent: 'var(--amber)',
    sub: 'Curriculum and academic oversight',
    apply: (setters) => setters.group('academic_leadership')
  },
  {
    key: 'support', label: 'Support staff', icon: 'coffee', accent: 'var(--accent)',
    sub: 'Operational and support roles',
    apply: (setters) => setters.group('support')
  },
  {
    key: 'online', label: 'Online now', icon: 'activity', accent: 'var(--accent)',
    sub: 'Active accounts connected now',
    apply: (setters) => setters.online()
  }
];

const SORT_OPTIONS = [
  ['name:asc', 'Name A–Z'],
  ['name:desc', 'Name Z–A'],
  ['role:asc', 'Role A–Z'],
  ['department:asc', 'Department A–Z'],
  ['status:desc', 'Active workers first'],
  ['status:asc', 'Inactive workers first']
];

function directoryExportName() {
  const stamp = new Date().toISOString().slice(0, 10);
  return `school-workforce-${stamp}.csv`;
}

function csvCell(value) {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function downloadCsv(entries) {
  const header = [
    'Full name', 'Username', 'Role', 'Staff category', 'Department',
    'Employment status', 'Presence', 'Homeroom', 'Subjects', 'Email', 'Joined'
  ];
  const rows = entries.map((entry) => {
    const worker = entry.worker;
    const employment = employmentMeta(worker);
    return [
      worker.fullName || worker.full_name || '',
      worker.username || '',
      roleLabel(worker.role),
      entry.category ? entry.category.name : 'No category',
      worker.department || '',
      employment.label,
      presenceMeta(worker).label,
      homeroomLabel(worker, entry.assignments) || '',
      entry.responsibilities.subjects.join(', '),
      worker.email || '',
      worker.createdAt ? new Date(worker.createdAt).toISOString().slice(0, 10) : ''
    ].map(csvCell).join(',');
  });
  const blob = new Blob([`\uFEFF${header.join(',')}\r\n${rows.join('\r\n')}\r\n`], {
    type: 'text/csv;charset=utf-8;'
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = directoryExportName();
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function PageSkeleton({ view }) {
  return (
    <div className="wf-skeleton-wrap" aria-hidden="true">
      {view === 'grid' ? (
        <div className="wf-grid" style={{ padding: 0 }}>
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div className="wf-skeleton wf-skeleton-card" key={i} />
          ))}
        </div>
      ) : (
        [0, 1, 2, 3, 4, 5].map((i) => (
          <div className="wf-skeleton-row" key={i}>
            <div className="wf-skeleton wf-skeleton-avatar" />
            <div className="wf-skeleton-lines">
              <div className="wf-skeleton wf-skeleton-line medium" />
              <div className="wf-skeleton wf-skeleton-line short" />
            </div>
            <div className="wf-skeleton wf-skeleton-line long" style={{ flex: 1 }} />
            <div className="wf-skeleton wf-skeleton-line short" style={{ flex: 0.6 }} />
          </div>
        ))
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Dialogs                                                            */
/* ------------------------------------------------------------------ */

function StatusDialog({ worker, open, onClose, onDone, isSelf }) {
  const [nextActive, setNextActive] = useState(true);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open || !worker) return;
    setNextActive(worker.isActive === false || isSelf);
    setReason('');
    setError('');
    setSaving(false);
  }, [open, worker, isSelf]);

  const submit = async (event) => {
    event.preventDefault();
    if (!worker) return;
    setSaving(true);
    setError('');
    try {
      await api.patch(`/admin/teachers/${worker._id}/status`, {
        isActive: nextActive,
        reason: nextActive ? '' : reason.trim()
      });
      onDone(nextActive);
    } catch (err) {
      setError(err.response?.data?.error || 'The employment status could not be changed.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={saving ? undefined : onClose}
      title={worker?.isActive === false ? 'Reactivate worker' : 'Change employment status'}
      maxWidth={520}
      label="Change employment status"
    >
      {worker && (
        <form onSubmit={submit}>
          <div className="wf-modal-note">
            <strong>{worker.fullName || worker.username}</strong> · {roleLabel(worker.role)}.
            Employment status is separate from presence: switching an account off signs the
            worker out and blocks sign-in, but keeps every exam, class and mark record intact.
          </div>
          <div className="wf-form-field full">
            <label>New employment status</label>
            <div className="wf-radio-row">
              <label className="wf-radio">
                <input
                  type="radio"
                  name="employment-status"
                  checked={nextActive}
                  onChange={() => setNextActive(true)}
                />
                Active
              </label>
              <label className="wf-radio">
                <input
                  type="radio"
                  name="employment-status"
                  checked={!nextActive}
                  onChange={() => setNextActive(false)}
                  disabled={isSelf}
                />
                Inactive
              </label>
            </div>
            {isSelf && (
              <small>You cannot deactivate your own account.</small>
            )}
          </div>
          {!nextActive && (
            <div className="wf-form-field full" style={{ marginTop: 12 }}>
              <label htmlFor="wf-inactive-reason">Reason (optional)</label>
              <input
                id="wf-inactive-reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                maxLength={200}
                placeholder="e.g. Left the school at the end of term"
              />
              <small>Shown to directors on this directory and the worker profile.</small>
            </div>
          )}
          {error && <div className="error-text" role="alert" style={{ marginTop: 10 }}>{error}</div>}
          <div className="flex gap-2 mt-2" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>Cancel</button>
            <button
              type="submit"
              className={`btn ${nextActive ? 'btn-primary' : 'btn-danger'}`}
              disabled={saving}
            >
              {saving ? 'Saving…' : nextActive ? 'Reactivate account' : 'Deactivate account'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function DeleteDialog({ worker, open, onClose, onDone, onSwitchToStatus, isSelf }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [references, setReferences] = useState(null);

  useEffect(() => {
    if (!open || !worker) return;
    setSaving(false);
    setError('');
    setReferences(null);
  }, [open, worker]);

  const submit = async () => {
    if (!worker) return;
    setSaving(true);
    setError('');
    try {
      await api.delete(`/admin/teachers/${worker._id}`);
      onDone();
    } catch (err) {
      const data = err.response?.data;
      if (err.response?.status === 409 && data?.references) setReferences(data.references);
      setError(data?.error || 'The worker could not be deleted.');
    } finally {
      setSaving(false);
    }
  };

  const blocked = Boolean(references && Number(references.total) > 0);

  return (
    <Modal
      open={open}
      onClose={saving ? undefined : onClose}
      title="Delete worker permanently"
      maxWidth={540}
      label="Delete worker permanently"
    >
      {worker && (
        <>
          <div className="wf-modal-note">
            <strong>{worker.fullName || worker.username}</strong> · {roleLabel(worker.role)}.
            Permanent deletion removes the account. It is only possible when no school record
            references the worker; otherwise deactivate the account so historical records keep
            resolving.
          </div>
          {blocked && (
            <div className="wf-banner warn" style={{ marginBottom: 12 }} role="alert">
              <Icon name="alertTriangle" size={15} />
              <span>
                This worker is referenced by {Number(references.total)} record
                {Number(references.total) === 1 ? '' : 's'} and cannot be deleted.
                Deactivate the account instead.
              </span>
            </div>
          )}
          {error && <div className="error-text" role="alert">{error}</div>}
          <div className="flex gap-2 mt-2" style={{ justifyContent: 'flex-end', flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>Cancel</button>
            {(blocked || isSelf) && (
              <button
                type="button"
                className="btn btn-outline"
                onClick={() => onSwitchToStatus(worker)}
                disabled={saving || isSelf}
                title={isSelf ? 'You cannot deactivate your own account.' : undefined}
              >
                Deactivate instead
              </button>
            )}
            <button
              type="button"
              className="btn btn-danger"
              onClick={submit}
              disabled={saving || blocked || isSelf}
            >
              {saving ? 'Deleting…' : 'Delete permanently'}
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}

function BulkDialog({ open, action, ids = [], count, departments, onClose, onDone }) {
  const [department, setDepartment] = useState('');
  const [nextActive, setNextActive] = useState(false);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);

  useEffect(() => {
    if (!open) return;
    setDepartment('');
    setNextActive(false);
    setReason('');
    setSaving(false);
    setError('');
    setResult(null);
  }, [open, action]);

  const submit = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      const res = await api.patch('/admin/teachers/bulk', {
        ids,
        action,
        ...(action === 'department'
          ? { department: department.trim() }
          : { isActive: nextActive, reason: nextActive ? '' : reason.trim() })
      });
      setResult(res.data);
      onDone(res.data);
    } catch (err) {
      setError(err.response?.data?.error || 'The bulk change could not be completed.');
    } finally {
      setSaving(false);
    }
  };

  const updatedCount = result?.updated?.length || 0;
  const failedCount = result?.failed?.length || 0;

  return (
    <Modal
      open={open}
      onClose={saving ? undefined : onClose}
      title={action === 'department' ? 'Move workers to a department' : 'Change employment status'}
      maxWidth={560}
      label="Bulk workforce change"
    >
      <form onSubmit={submit}>
        {!result && (
          <div className="wf-modal-note">
            Applying this change to <strong>{count}</strong> selected worker{count === 1 ? '' : 's'}.
            Each account is checked and authorised individually; the result names any worker that
            could not be changed. Bulk delete and role changes are not available.
          </div>
        )}
        {!result && action === 'department' && (
          <div className="wf-form-field full">
            <label htmlFor="wf-bulk-department">Department</label>
            <input
              id="wf-bulk-department"
              value={department}
              onChange={(event) => setDepartment(event.target.value)}
              list="wf-department-list"
              maxLength={80}
              required
              placeholder="e.g. Natural Science"
            />
            <datalist id="wf-department-list">
              {departments.map((item) => <option value={item} key={item} />)}
            </datalist>
            <small>This replaces the current free-text department on each selected account.</small>
          </div>
        )}
        {!result && action === 'status' && (
          <>
            <div className="wf-form-field full">
              <label>New employment status</label>
              <div className="wf-radio-row">
                <label className="wf-radio">
                  <input
                    type="radio"
                    name="bulk-status"
                    checked={nextActive}
                    onChange={() => setNextActive(true)}
                  />
                  Active
                </label>
                <label className="wf-radio">
                  <input
                    type="radio"
                    name="bulk-status"
                    checked={!nextActive}
                    onChange={() => setNextActive(false)}
                  />
                  Inactive
                </label>
              </div>
              <small>Your own account is skipped automatically; the result will say so.</small>
            </div>
            {!nextActive && (
              <div className="wf-form-field full" style={{ marginTop: 12 }}>
                <label htmlFor="wf-bulk-reason">Reason (optional)</label>
                <input
                  id="wf-bulk-reason"
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  maxLength={200}
                  placeholder="Applied to every inactive account in this selection"
                />
              </div>
            )}
          </>
        )}
        {error && <div className="error-text" role="alert" style={{ marginTop: 10 }}>{error}</div>}
        {result && (
          <div style={{ marginTop: 12 }}>
            <div className={`wf-result-item ${failedCount ? 'fail' : 'ok'}`} style={{ fontWeight: 700 }}>
              {updatedCount} updated{failedCount ? ` · ${failedCount} could not be changed` : ''}.
            </div>
            {failedCount > 0 && (
              <div className="wf-result-list" role="log">
                {result.failed.map((item) => (
                  <div className="wf-result-item fail" key={`${item.id}-${item.error}`}>
                    <strong>{item.name || item.id}</strong> — {item.error}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        <div className="flex gap-2 mt-2" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>
            {result ? 'Close' : 'Cancel'}
          </button>
          {!result && (
            <button
              type="submit"
              className={`btn ${action === 'status' && !nextActive ? 'btn-danger' : 'btn-primary'}`}
              disabled={saving || (action === 'department' && !department.trim())}
            >
              {saving ? 'Applying…' : 'Apply to selected'}
            </button>
          )}
        </div>
      </form>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Report                                                             */
/* ------------------------------------------------------------------ */

function countBy(entries, getLabel) {
  const map = new Map();
  entries.forEach((entry) => {
    const label = getLabel(entry) || 'Not recorded';
    map.set(label, (map.get(label) || 0) + 1);
  });
  return [...map.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

function ReportRows({ items, total }) {
  if (!items.length) return <div className="wf-report-label">No workers in this scope.</div>;
  return (
    <>
      {items.map((item) => (
        <div className="wf-report-row" key={item.label}>
          <span className="wf-report-label" title={item.label}>{item.label}</span>
          <span className="wf-report-value">{item.count}</span>
          <div className="wf-report-bar">
            <i style={{ width: `${Math.max(3, Math.round((item.count / Math.max(total, 1)) * 100))}%` }} />
          </div>
        </div>
      ))}
    </>
  );
}

function WorkforceReport({ open, entries, allCount, canExport, onClose, onExport }) {
  const report = useMemo(() => {
    const total = entries.length;
    const teaching = entries.filter((entry) => isTeachingRole(entry.worker.role));
    const active = entries.filter((entry) => entry.worker.isActive !== false).length;
    const inactive = total - active;
    const online = entries.filter((entry) => entry.worker.isActive !== false && entry.worker.isOnline).length;
    return {
      total,
      active,
      inactive,
      online,
      groups: STAFF_GROUPS.map((group) => ({
        label: group.label,
        count: entries.filter((entry) => entry.groupKey === group.key).length
      })),
      roles: countBy(entries, (entry) => roleLabel(entry.worker.role)),
      departments: countBy(entries, (entry) => entry.worker.department),
      teaching: teaching.length,
      homeroom: teaching.filter((entry) => entry.responsibilities.homeroomCount > 0).length,
      subjects: teaching.filter((entry) => entry.responsibilities.subjectCount > 0).length,
      unassigned: teaching.filter((entry) => entry.responsibilities.totalAssignments === 0).length
    };
  }, [entries]);

  const filtered = entries.length !== allCount;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Workforce report"
      maxWidth={760}
      label="Workforce report"
      footer={(
        <div className="flex gap-2" style={{ justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-ghost" onClick={onClose}>Close</button>
          {canExport && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={onExport}
              disabled={entries.length === 0}
            >
              <Icon name="download" size={14} /> Export this view
            </button>
          )}
        </div>
      )}
    >
      {entries.length === 0 ? (
        <EmptyState
          icon="poll"
          title="Nothing to report in this scope"
          hint="Clear the current filters or add workers to the directory first."
        />
      ) : (
        <>
          <div className="wf-modal-note">
            <strong>{filtered ? 'Current filtered view' : 'Whole directory'}.</strong>{' '}
            {report.total} of {allCount} worker{allCount === 1 ? '' : 's'} included.
            Figures are calculated from the school's staff records, not a sample or estimate.
          </div>
          <div className="wf-report-grid">
            <div className="wf-report-block">
              <div className="wf-report-title">Headcount by category</div>
              <ReportRows items={report.groups} total={report.total} />
            </div>
            <div className="wf-report-block">
              <div className="wf-report-title">Employment & presence</div>
              <div className="wf-report-list">
                <div className="wf-report-list-item"><span>Active employment</span><strong>{report.active}</strong></div>
                <div className="wf-report-list-item"><span>Inactive employment</span><strong>{report.inactive}</strong></div>
                <div className="wf-report-list-item"><span>Online now</span><strong>{report.online}</strong></div>
                <div className="wf-report-list-item"><span>Total in scope</span><strong>{report.total}</strong></div>
              </div>
            </div>
            <div className="wf-report-block">
              <div className="wf-report-title">Roles</div>
              <ReportRows items={report.roles} total={report.total} />
            </div>
            <div className="wf-report-block">
              <div className="wf-report-title">Departments</div>
              <ReportRows items={report.departments.slice(0, 8)} total={report.total} />
            </div>
            <div className="wf-report-block wf-report-wide">
              <div className="wf-report-title">Teaching assignment coverage</div>
              <div className="wf-report-list">
                <div className="wf-report-list-item"><span>Teaching staff in scope</span><strong>{report.teaching}</strong></div>
                <div className="wf-report-list-item"><span>With a homeroom</span><strong>{report.homeroom}</strong></div>
                <div className="wf-report-list-item"><span>With at least one subject</span><strong>{report.subjects}</strong></div>
                <div className="wf-report-list-item"><span>No assignment recorded yet</span><strong>{report.unassigned}</strong></div>
              </div>
            </div>
          </div>
        </>
      )}
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                               */
/* ------------------------------------------------------------------ */

export default function AdminTeachers() {
  const { session } = useAuth();
  const { isDirector, isAcademic, viewAs } = useRoleFlags();
  const base = usePortalBase();
  const navigate = useNavigate();
  // A director reviewing the academic workspace is an overseer, not the owner
  // of the directory: they may read it but the "Read-only oversight" banner on
  // AcademicsLayout has to be true. The director's own /admin/teachers screen
  // keeps full management.
  const isOversight = Boolean(viewAs);
  const canViewStaff = isDirector || isAcademic;
  const canManageStaff = !isOversight && (isDirector || isAcademic);

  const [teachers, setTeachers] = useState([]);
  const [assignments, setAssignments] = useState([]);
  const [categories, setCategories] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [loadedOnce, setLoadedOnce] = useState(false);

  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [group, setGroup] = useState('all');
  const [role, setRole] = useState('');
  const [department, setDepartment] = useState('');
  const [status, setStatus] = useState('');
  const [presence, setPresence] = useState('');
  const [sortKey, setSortKey] = useState('name');
  const [sortDir, setSortDir] = useState('asc');
  const [view, setView] = useState(() => {
    try {
      return window.localStorage.getItem('edu.workforce.view') === 'grid' ? 'grid' : 'table';
    } catch {
      return 'table';
    }
  });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const [selected, setSelected] = useState(() => new Set());
  const [quickId, setQuickId] = useState('');
  const [statusTarget, setStatusTarget] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [bulkAction, setBulkAction] = useState(null);
  const [reportOpen, setReportOpen] = useState(false);
  const [notice, setNotice] = useState(null);

  useEffect(() => {
    try {
      window.localStorage.setItem('edu.workforce.view', view);
    } catch {
      // A private browser can refuse storage; the view still works for this visit.
    }
  }, [view]);

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(searchInput.trim()), 220);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    let active = true;
    if (loadedOnce) setRefreshing(true);
    else setLoading(true);
    setLoadError('');
    api.get('/admin/teachers')
      .then((res) => {
        if (!active) return;
        setTeachers(res.data?.teachers || []);
        setAssignments(res.data?.assignments || []);
        setCategories(res.data?.categories || []);
        setDepartments(res.data?.departments || []);
        setLoadedOnce(true);
      })
      .catch((err) => {
        if (!active) return;
        setLoadError(err.response?.data?.error || 'The staff directory could not be loaded.');
      })
      .finally(() => {
        if (!active) return;
        setLoading(false);
        setRefreshing(false);
      });
    return () => { active = false; };
    // loadedOnce is deliberately not a dependency: it only chooses between the
    // first-load skeleton and a quiet background refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadKey]);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => setNotice(null), 6000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const categoryById = useMemo(() => {
    const map = {};
    categories.forEach((category) => { map[String(category._id)] = category; });
    return map;
  }, [categories]);

  const entries = useMemo(() => {
    const byWorker = new Map();
    assignments.forEach((assignment) => {
      const key = String(assignment.adminId);
      if (!byWorker.has(key)) byWorker.set(key, []);
      byWorker.get(key).push(assignment);
    });
    return teachers.map((worker) => {
      const workerAssignments = byWorker.get(String(worker._id)) || [];
      const responsibilities = workerResponsibilities(worker, workerAssignments);
      const category = categoryById[String(worker.categoryId || '')] || null;
      const groupKey = staffGroupForRole(worker.role);
      return {
        id: String(worker._id),
        worker,
        assignments: workerAssignments,
        responsibilities,
        category,
        groupKey,
        search: searchTextFor(worker, responsibilities, category ? category.name : '')
      };
    });
  }, [teachers, assignments, categoryById]);

  const canManageWorker = (worker) => canManageStaff
    && (isDirector || (isAcademic && isTeachingRole(worker.role)));

  const stats = useMemo(() => {
    const count = (key) => entries.filter((entry) => entry.groupKey === key).length;
    return {
      total: entries.length,
      teaching: count('teaching'),
      administration: count('administration'),
      academic_leadership: count('academic_leadership'),
      support: count('support'),
      other: count('other'),
      online: entries.filter((entry) => entry.worker.isActive !== false && entry.worker.isOnline).length,
      inactive: entries.filter((entry) => entry.worker.isActive === false).length
    };
  }, [entries]);

  const insights = useMemo(() => {
    const teachingEntries = entries.filter((entry) => isTeachingRole(entry.worker.role));
    const unassigned = teachingEntries.filter((entry) => entry.responsibilities.totalAssignments === 0);
    const homerooms = teachingEntries.filter((entry) => entry.responsibilities.homeroomCount > 0);
    const totalAssignments = teachingEntries.reduce(
      (sum, entry) => sum + (entry.responsibilities.totalAssignments || 0), 0
    );
    const noDepartment = entries.filter((entry) => !String(entry.worker.department || '').trim()).length;
    return {
      teaching: teachingEntries.length,
      unassigned: unassigned.length,
      homerooms: homerooms.length,
      totalAssignments,
      noDepartment,
      departments: countBy(entries, (entry) => entry.worker.department).slice(0, 6)
    };
  }, [entries]);

  const roleOptions = useMemo(() => {
    const values = [...new Set(entries.map((entry) => entry.worker.role).filter(Boolean))];
    return values.sort((a, b) => roleLabel(a).localeCompare(roleLabel(b)));
  }, [entries]);

  const departmentOptions = useMemo(() => {
    const values = new Set(departments);
    entries.forEach((entry) => {
      const value = String(entry.worker.department || '').trim();
      if (value) values.add(value);
    });
    return [...values].sort((a, b) => a.localeCompare(b));
  }, [departments, entries]);

  const filtered = useMemo(() => {
    const tokens = search.toLowerCase().split(/\s+/).filter(Boolean);
    const result = entries.filter((entry) => {
      if (group !== 'all' && entry.groupKey !== group) return false;
      if (role && entry.worker.role !== role) return false;
      if (department && String(entry.worker.department || '') !== department) return false;
      if (status === 'active' && entry.worker.isActive === false) return false;
      if (status === 'inactive' && entry.worker.isActive !== false) return false;
      if (presence === 'online' && !(entry.worker.isActive !== false && entry.worker.isOnline)) return false;
      if (presence === 'offline' && entry.worker.isOnline) return false;
      if (tokens.length && !tokens.every((token) => entry.search.includes(token))) return false;
      return true;
    });
    return sortDirectoryEntries(result, sortKey, sortDir);
  }, [entries, group, role, department, status, presence, search, sortKey, sortDir]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageEntries = useMemo(
    () => filtered.slice((safePage - 1) * pageSize, safePage * pageSize),
    [filtered, safePage, pageSize]
  );

  useEffect(() => { setPage(1); }, [search, group, role, department, status, presence, sortKey, sortDir, pageSize]);

  useEffect(() => {
    setSelected((previous) => {
      const manageable = new Set(
        entries.filter((entry) => canManageWorker(entry.worker)).map((entry) => entry.id)
      );
      const next = new Set([...previous].filter((id) => manageable.has(id)));
      return next.size === previous.size ? previous : next;
    });
    // canManageWorker is derived from the stable role flags above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, isDirector, isAcademic, viewAs]);

  useEffect(() => { setSelected(new Set()); }, [search, group, role, department, status, presence]);

  const refresh = () => setReloadKey((key) => key + 1);

  const filtersActive = Boolean(search || group !== 'all' || role || department || status || presence);
  const clearFilters = () => {
    setSearchInput('');
    setSearch('');
    setGroup('all');
    setRole('');
    setDepartment('');
    setStatus('');
    setPresence('');
  };

  const applyGroup = (nextGroup) => {
    setGroup(nextGroup);
    setPresence('');
  };

  const sortHandler = (key) => {
    if (sortKey === key) setSortDir((direction) => (direction === 'asc' ? 'desc' : 'asc'));
    else {
      setSortKey(key);
      setSortDir(key === 'status' ? 'desc' : 'asc');
    }
  };

  const currentSort = `${sortKey}:${sortDir}`;

  const activeGroup = group === 'all' ? null : staffGroupMeta(group);
  const directoryTitle = group === 'all' ? 'All workers' : activeGroup.label;
  const directoryDescription = group === 'all'
    ? 'Every member of the school team, including inactive employment accounts.'
    : activeGroup.description;

  const statSetters = {
    reset: () => { setGroup('all'); setPresence(''); },
    group: (key) => applyGroup(key),
    online: () => { setGroup('all'); setPresence('online'); }
  };

  const pageManageable = pageEntries.filter((entry) => canManageWorker(entry.worker));
  const pageAllSelected = pageManageable.length > 0
    && pageManageable.every((entry) => selected.has(entry.id));
  const pageSomeSelected = pageManageable.some((entry) => selected.has(entry.id));

  const togglePageSelection = () => {
    setSelected((previous) => {
      const next = new Set(previous);
      pageManageable.forEach((entry) => {
        if (pageAllSelected) next.delete(entry.id);
        else next.add(entry.id);
      });
      return next;
    });
  };

  const toggleOne = (id) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const openQuick = (worker) => setQuickId(String(worker._id));

  const quickWorker = entries.find((entry) => entry.id === quickId)?.worker || null;
  const isSelf = (worker) => String(worker?._id) === String(session?.admin_id || '');

  const actionItemsFor = (worker) => {
    const manageable = canManageWorker(worker);
    const self = isSelf(worker);
    return [
      { label: 'Quick view', icon: 'eye', onClick: () => openQuick(worker) },
      { label: 'Full profile', icon: 'user', to: `${base}/teacher/${worker._id}` },
      ...(manageable ? [
        { divider: true },
        { label: 'Edit worker', icon: 'edit', to: `${base}/teacher-edit/${worker._id}` },
        {
          label: worker.isActive === false ? 'Reactivate account' : 'Deactivate account',
          icon: 'power',
          disabled: self && worker.isActive !== false,
          onClick: () => setStatusTarget(worker)
        },
        {
          label: 'Delete permanently',
          icon: 'trash',
          danger: true,
          disabled: self,
          onClick: () => setDeleteTarget(worker)
        }
      ] : [])
    ];
  };

  const handleStatusDone = (nextActive) => {
    const worker = statusTarget;
    setStatusTarget(null);
    refresh();
    setNotice({
      tone: 'success',
      text: `${worker?.fullName || 'Worker'} is now ${nextActive ? 'active' : 'inactive'}. Historical records were kept.`
    });
  };

  const handleDeleteDone = () => {
    const worker = deleteTarget;
    setDeleteTarget(null);
    setQuickId('');
    refresh();
    setNotice({ tone: 'success', text: `${worker?.fullName || 'Worker'} was permanently deleted.` });
  };

  const handleBulkDone = (result) => {
    const updated = result?.updated?.length || 0;
    const failed = result?.failed?.length || 0;
    const updatedIds = new Set((result?.updated || []).map((item) => String(item._id)));
    setSelected((previous) => new Set([...previous].filter((id) => !updatedIds.has(id))));
    refresh();
    setNotice({
      tone: failed ? 'warn' : 'success',
      text: failed
        ? `${updated} worker${updated === 1 ? '' : 's'} updated; ${failed} could not be changed. Review the list for details.`
        : `${updated} worker${updated === 1 ? '' : 's'} updated.`
    });
  };

  const handleExport = () => {
    if (!isDirector || filtered.length === 0) return;
    downloadCsv(filtered);
    setNotice({
      tone: 'success',
      text: `Exported ${filtered.length} worker${filtered.length === 1 ? '' : 's'} from the current view.`
    });
  };

  if (!canViewStaff) {
    return (
      <div className="page fade-in">
        <div className="wf-page">
          <EmptyState
            icon="lock"
            title="Staff management is restricted"
            hint="Only the director and the academic coordinator can open the school workforce directory."
          />
        </div>
      </div>
    );
  }

  const pageNumbers = [];
  const windowStart = Math.max(1, Math.min(safePage - 2, totalPages - 4));
  for (let index = windowStart; index <= Math.min(totalPages, windowStart + 4); index += 1) {
    pageNumbers.push(index);
  }

  const showEmpty = !loading && !loadError && filtered.length === 0;
  const showDirectoryBody = !loadError;

  return (
    <div className="pm-page page fade-in">
      <header className="pm-hero">
        <div className="pm-hero-copy">
          <nav className="wf-breadcrumb" aria-label="Breadcrumb">
            <Link to={`${base}/dashboard`}>Dashboard</Link>
            <Icon name="chevronRight" size={12} />
            <span>Workforce</span>
          </nav>
          <span className="pm-kicker"><span className="pm-kicker-dot" aria-hidden="true" />Workforce workspace</span>
          <h1 className="pm-title">School Workforce</h1>
          <p className="pm-subtitle">
            One directory for every person who keeps the school running - teaching staff,
            administration, academic leadership and support. Manage employment, responsibilities
            and account access without losing the records they are part of.
          </p>
          <div className="pm-chips">
            <span className="pm-chip"><Icon name="users" size={13} /> {stats.total} people</span>
            <span className="pm-chip"><Icon name="checkCircle" size={13} /> {stats.total - stats.inactive} active</span>
            <span className="pm-chip is-accent"><Icon name="activity" size={13} /> {stats.online} online now</span>
            {isOversight && (
              <span className="pm-chip is-warning"><Icon name="lock" size={13} /> Read-only oversight</span>
            )}
          </div>
        </div>
        <div className="pm-hero-actions">
          {canManageStaff && (
            <Link to={`${base}/teacher-add`} className="btn btn-primary">
              <Icon name="plus" size={15} /> Add Worker
            </Link>
          )}
          <button type="button" className="btn btn-outline" onClick={() => setReportOpen(true)}>
            <Icon name="poll" size={15} /> Workforce report
          </button>
          {isDirector && (
            <button
              type="button"
              className="btn btn-outline"
              onClick={handleExport}
              disabled={filtered.length === 0}
              title={filtered.length === 0 ? 'There are no workers in this view to export.' : undefined}
            >
              <Icon name="download" size={15} /> Export directory
            </button>
          )}
          {canManageStaff && (
            <Link to={`${base}/staff-categories`} className="btn btn-ghost">
              <Icon name="layers" size={15} /> Staff categories
            </Link>
          )}
        </div>
      </header>

      {notice && (
        <div className={`wf-banner ${notice.tone}`} role="status">
          <Icon name={notice.tone === 'success' ? 'checkCircle' : 'alertTriangle'} size={15} />
          <span>{notice.text}</span>
          <button type="button" className="wf-banner-x" onClick={() => setNotice(null)} aria-label="Dismiss message">
            <Icon name="x" size={13} />
          </button>
        </div>
      )}

      <section className="pm-stat-grid" aria-label="Workforce overview">
        {STAT_META.map((stat) => {
          const value = stats[stat.key] || 0;
          const selectedCard = stat.key === 'total'
            ? group === 'all' && !presence
            : stat.key === 'online'
              ? presence === 'online'
              : group === stat.key;
          return (
            <button
              type="button"
              key={stat.key}
              className={`pm-stat wf-stat-button${selectedCard ? ' is-selected' : ''}`}
              style={{ '--pm-tone': stat.accent }}
              onClick={() => stat.apply(statSetters)}
              aria-pressed={selectedCard}
            >
              <span className="pm-stat-icon"><Icon name={stat.icon} size={17} /></span>
              <span className="pm-stat-body">
                <span className="pm-stat-value">{value}</span>
                <span className="pm-stat-label">{stat.label}</span>
                <span className="pm-stat-hint">{stat.sub}</span>
                {stat.key === 'total' && (
                  <span className="pm-stat-split">
                    <span><i className="wf-dot wf-dot-green" />{stats.total - stats.inactive} active</span>
                    <span><i className="wf-dot wf-dot-red" />{stats.inactive} inactive</span>
                  </span>
                )}
                {stat.key === 'teaching' && (
                  <span className="pm-stat-split">
                    <span><i className="wf-dot wf-dot-green" />{stats.total ? Math.round((stats.teaching / stats.total) * 100) : 0}% of team</span>
                  </span>
                )}
                {stat.key === 'online' && (
                  <span className="pm-stat-split">
                    <span><i className="wf-dot wf-dot-green" />Live presence</span>
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </section>

      <section className="pm-grid cols-3" aria-label="Workforce insights">
        <section className="pm-panel" aria-label="Departments">
          <div className="pm-panel-head">
            <div>
              <span className="pm-panel-kicker">Distribution</span>
              <h2 className="pm-panel-title">Departments</h2>
              <p className="pm-panel-sub">Where the team sits today.</p>
            </div>
            <span className="pm-count-pill">{departmentOptions.length}</span>
          </div>
          {!insights.departments.length ? (
            <div className="pm-empty">
              <span className="pm-empty-icon"><Icon name="building" size={16} /></span>
              <div>
                <strong>No departments recorded</strong>
                <p>Add departments to workers to see the split here.</p>
              </div>
            </div>
          ) : (
            <div className="pm-bars">
              {insights.departments.map((item) => (
                <div className="pm-bar-row" key={item.label}>
                  <span className="pm-bar-label" title={item.label}>{item.label}</span>
                  <span className="pm-bar-track">
                    <span
                      className="pm-bar-fill"
                      style={{ width: `${Math.round((item.count / insights.departments[0].count) * 100)}%` }}
                    />
                  </span>
                  <strong>{item.count}</strong>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="pm-panel" aria-label="Teaching coverage">
          <div className="pm-panel-head">
            <div>
              <span className="pm-panel-kicker">Coverage</span>
              <h2 className="pm-panel-title">Teaching load</h2>
              <p className="pm-panel-sub">Assignments carried by teaching staff.</p>
            </div>
            <span className={`pm-count-pill ${insights.unassigned ? 'has-items' : 'is-clear'}`}>
              {insights.unassigned ? `${insights.unassigned} unassigned` : 'All assigned'}
            </span>
          </div>
          <div className="pm-facts">
            <div className="pm-fact"><span>Teaching staff</span><strong>{insights.teaching}</strong></div>
            <div className="pm-fact"><span>Homeroom leads</span><strong>{insights.homerooms}</strong></div>
            <div className="pm-fact"><span>Assignments</span><strong>{insights.totalAssignments}</strong></div>
            <div className="pm-fact"><span>Unassigned</span><strong>{insights.unassigned}</strong></div>
          </div>
          <div className={`pm-alert ${insights.unassigned ? 'is-warning' : 'is-success'}`} style={{ marginTop: 12 }}>
            <Icon name={insights.unassigned ? 'alert' : 'checkCircle'} size={16} />
            <span>
              {insights.unassigned
                ? `${insights.unassigned} teaching account${insights.unassigned === 1 ? ' has' : 's have'} no subject or homeroom yet.`
                : 'Every teaching account carries at least one assignment.'}
            </span>
          </div>
        </section>

        <section className="pm-panel" aria-label="Account health">
          <div className="pm-panel-head">
            <div>
              <span className="pm-panel-kicker">Accounts</span>
              <h2 className="pm-panel-title">Account health</h2>
              <p className="pm-panel-sub">Access and record completeness.</p>
            </div>
            <span className="pm-count-pill">{stats.online} online</span>
          </div>
          <div className="pm-facts">
            <div className="pm-fact"><span>Active</span><strong>{stats.total - stats.inactive}</strong></div>
            <div className="pm-fact"><span>Inactive</span><strong>{stats.inactive}</strong></div>
            <div className="pm-fact"><span>Online now</span><strong>{stats.online}</strong></div>
            <div className="pm-fact"><span>No department</span><strong>{insights.noDepartment}</strong></div>
          </div>
          <div className={`pm-alert ${insights.noDepartment ? 'is-info' : 'is-success'}`} style={{ marginTop: 12 }}>
            <Icon name={insights.noDepartment ? 'building' : 'checkCircle'} size={16} />
            <span>
              {insights.noDepartment
                ? `${insights.noDepartment} worker${insights.noDepartment === 1 ? '' : 's'} have no department recorded.`
                : 'Every worker is filed under a department.'}
            </span>
          </div>
        </section>
      </section>

      <nav className="wf-nav" aria-label="Workforce categories">
        <button
          type="button"
          className={`wf-nav-item${group === 'all' ? ' is-active' : ''}`}
          onClick={() => applyGroup('all')}
          aria-pressed={group === 'all'}
        >
          All Workers <span className="wf-nav-count">{stats.total}</span>
        </button>
        {STAFF_GROUPS.map((item) => (
          <button
            type="button"
            key={item.key}
            className={`wf-nav-item${group === item.key ? ' is-active' : ''}`}
            onClick={() => applyGroup(item.key)}
            aria-pressed={group === item.key}
          >
            {item.label} <span className="wf-nav-count">{stats[item.key] || 0}</span>
          </button>
        ))}
      </nav>

      <section className="pm-panel wf-directory wf-dir-panel" aria-busy={loading || refreshing}>
        <div className="wf-dir-head">
          <div>
            <h2 className="wf-dir-title">{directoryTitle}</h2>
            <p className="wf-dir-sub">{directoryDescription}</p>
          </div>
          <div className="wf-dir-count">
            {refreshing
              ? 'Updating…'
              : <><strong>{filtered.length}</strong> of {stats.total} workers</>}
          </div>
        </div>

        <div className="wf-toolbar">
          <div className="wf-search">
            <Icon name="search" size={15} />
            <input
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="Search by name, username, role, or department..."
              aria-label="Search workers by name, username, role, or department"
              type="search"
            />
          </div>
          <select
            className="wf-filter"
            value={role}
            onChange={(event) => setRole(event.target.value)}
            aria-label="Filter by role"
          >
            <option value="">All roles</option>
            {roleOptions.map((value) => (
              <option value={value} key={value}>{roleLabel(value)}</option>
            ))}
          </select>
          <select
            className="wf-filter"
            value={department}
            onChange={(event) => setDepartment(event.target.value)}
            aria-label="Filter by department"
          >
            <option value="">All departments</option>
            {departmentOptions.map((value) => (
              <option value={value} key={value}>{value}</option>
            ))}
          </select>
          <select
            className="wf-filter"
            value={status}
            onChange={(event) => setStatus(event.target.value)}
            aria-label="Filter by employment status"
          >
            <option value="">Any employment status</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </select>
          <select
            className="wf-filter"
            value={presence}
            onChange={(event) => setPresence(event.target.value)}
            aria-label="Filter by presence"
          >
            <option value="">Any presence</option>
            <option value="online">Online now</option>
            <option value="offline">Offline</option>
          </select>
          <select
            className="wf-filter"
            value={currentSort}
            onChange={(event) => {
              const [key, direction] = event.target.value.split(':');
              setSortKey(key);
              setSortDir(direction);
            }}
            aria-label="Sort workers"
          >
            {SORT_OPTIONS.map(([value, label]) => (
              <option value={value} key={value}>{label}</option>
            ))}
          </select>
          <div className="wf-toolbar-spacer" />
          <div className="wf-view-toggle" role="group" aria-label="Directory view">
            <button
              type="button"
              className={`wf-view-btn${view === 'table' ? ' is-active' : ''}`}
              onClick={() => setView('table')}
              aria-label="Table view"
              aria-pressed={view === 'table'}
              title="Table view"
            >
              <Icon name="table" size={16} />
            </button>
            <button
              type="button"
              className={`wf-view-btn${view === 'grid' ? ' is-active' : ''}`}
              onClick={() => setView('grid')}
              aria-label="Grid view"
              aria-pressed={view === 'grid'}
              title="Grid view"
            >
              <Icon name="grid" size={16} />
            </button>
          </div>
        </div>

        {(filtersActive) && (
          <div className="wf-chips" aria-label="Active filters">
            {search && (
              <span className="wf-chip">
                Search: <strong>{search}</strong>
                <button
                  type="button"
                  className="wf-chip-x"
                  onClick={() => { setSearchInput(''); setSearch(''); }}
                  aria-label="Clear search filter"
                >
                  <Icon name="x" size={11} />
                </button>
              </span>
            )}
            {group !== 'all' && (
              <span className="wf-chip">
                Category: <strong>{staffGroupMeta(group).label}</strong>
                <button
                  type="button"
                  className="wf-chip-x"
                  onClick={() => applyGroup('all')}
                  aria-label="Clear category filter"
                >
                  <Icon name="x" size={11} />
                </button>
              </span>
            )}
            {role && (
              <span className="wf-chip">
                Role: <strong>{roleLabel(role)}</strong>
                <button type="button" className="wf-chip-x" onClick={() => setRole('')} aria-label="Clear role filter">
                  <Icon name="x" size={11} />
                </button>
              </span>
            )}
            {department && (
              <span className="wf-chip">
                Department: <strong>{department}</strong>
                <button type="button" className="wf-chip-x" onClick={() => setDepartment('')} aria-label="Clear department filter">
                  <Icon name="x" size={11} />
                </button>
              </span>
            )}
            {status && (
              <span className="wf-chip">
                Employment: <strong>{status === 'active' ? 'Active' : 'Inactive'}</strong>
                <button type="button" className="wf-chip-x" onClick={() => setStatus('')} aria-label="Clear employment status filter">
                  <Icon name="x" size={11} />
                </button>
              </span>
            )}
            {presence && (
              <span className="wf-chip">
                Presence: <strong>{presence === 'online' ? 'Online now' : 'Offline'}</strong>
                <button type="button" className="wf-chip-x" onClick={() => setPresence('')} aria-label="Clear presence filter">
                  <Icon name="x" size={11} />
                </button>
              </span>
            )}
            <button type="button" className="wf-clear" onClick={clearFilters}>Clear all filters</button>
          </div>
        )}

        {selected.size > 0 && (
          <div className="wf-bulkbar" role="region" aria-label="Bulk actions">
            <span className="wf-bulk-count">{selected.size} selected</span>
            <div className="wf-bulk-actions">
              <button type="button" className="btn btn-sm btn-outline" onClick={() => setBulkAction('department')}>
                <Icon name="building" size={13} /> Move to department
              </button>
              <button type="button" className="btn btn-sm btn-outline" onClick={() => setBulkAction('status')}>
                <Icon name="power" size={13} /> Change employment status
              </button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setSelected(new Set())}>
                Clear selection
              </button>
            </div>
          </div>
        )}

        {loadError ? (
          <div className="wf-inline-state">
            <ErrorState
              title="The workforce directory could not be loaded"
              message={loadError}
              onRetry={() => setReloadKey((key) => key + 1)}
            />
          </div>
        ) : loading ? (
          <PageSkeleton view={view} />
        ) : showEmpty ? (
          <div className="wf-inline-state">
            {stats.total === 0 ? (
              <EmptyState
                icon="users"
                title="No workers yet"
                hint={canManageStaff
                  ? 'Add the first member of your school team to begin building the workforce directory.'
                  : 'The academic coordinator has not added any staff records yet.'}
                action={canManageStaff
                  ? <Link to={`${base}/teacher-add`} className="btn btn-primary"><Icon name="plus" size={14} /> Add Worker</Link>
                  : undefined}
              />
            ) : (
              <EmptyState
                icon="search"
                title="No workers match these filters"
                hint="Try a different search, remove a filter, or clear everything to see the whole team."
                action={<button type="button" className="btn btn-outline" onClick={clearFilters}>Clear all filters</button>}
              />
            )}
          </div>
        ) : view === 'table' ? (
          <div className="wf-table-scroll">
            <table className="wf-table" aria-label="School workforce directory">
              <thead>
                <tr>
                  <th className="wf-col-check">
                    <SelectCheckbox
                      checked={pageAllSelected}
                      indeterminate={!pageAllSelected && pageSomeSelected}
                      onChange={togglePageSelection}
                      label="Select manageable workers on this page"
                      disabled={pageManageable.length === 0}
                    />
                  </th>
                  <th aria-sort={sortKey === 'name' ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                    <SortHeader label="Employee" column="name" sortKey={sortKey} sortDir={sortDir} onSort={sortHandler} />
                  </th>
                  <th aria-sort={sortKey === 'role' ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                    <SortHeader label="Role" column="role" sortKey={sortKey} sortDir={sortDir} onSort={sortHandler} />
                  </th>
                  <th aria-sort={sortKey === 'department' ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                    <SortHeader label="Department" column="department" sortKey={sortKey} sortDir={sortDir} onSort={sortHandler} />
                  </th>
                  <th>Responsibilities</th>
                  <th>Assignments</th>
                  <th aria-sort={sortKey === 'status' ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                    <SortHeader label="Employment status" column="status" sortKey={sortKey} sortDir={sortDir} onSort={sortHandler} />
                  </th>
                  <th>Presence</th>
                  <th className="wf-col-actions">Actions</th>
                </tr>
              </thead>
              <tbody>
                {pageEntries.map((entry) => {
                  const worker = entry.worker;
                  const manageable = canManageWorker(worker);
                  const selectedRow = selected.has(entry.id);
                  return (
                    <tr key={entry.id} className={selectedRow ? 'is-selected' : ''}>
                      <td>
                        <SelectCheckbox
                          checked={selectedRow}
                          onChange={() => toggleOne(entry.id)}
                          label={`Select ${worker.fullName || worker.username}`}
                          disabled={!manageable}
                          title={!manageable ? 'The academic coordinator can only select teacher accounts.' : undefined}
                        />
                      </td>
                      <td>
                        <WorkerIdentity
                          worker={worker}
                          to={`${base}/teacher/${worker._id}`}
                          note={worker.isActive === false
                            ? (worker.inactiveReason ? `Inactive · ${worker.inactiveReason}` : 'Inactive employment account')
                            : undefined}
                        />
                      </td>
                      <td><RoleBadge role={worker.role} /></td>
                      <td className="wf-dept">
                        {worker.department
                          ? <strong>{worker.department}</strong>
                          : <span className="wf-resp-muted">Not recorded</span>}
                        <div className="wf-identity-note">
                          {entry.category ? entry.category.name : 'No staff category'}
                        </div>
                      </td>
                      <td>
                        <div className="wf-resp">
                          {entry.responsibilities.lines.length === 0 ? (
                            <span className="wf-resp-muted">No responsibilities recorded</span>
                          ) : entry.responsibilities.lines.map((line) => (
                            <div className="wf-resp-line" key={line.label}>
                              <strong>{line.label}</strong>
                              <span title={line.value}>{line.value}</span>
                            </div>
                          ))}
                        </div>
                      </td>
                      <td>
                        <span className="wf-assignment-count">
                          {isTeachingRole(worker.role)
                            ? assignmentSummary(worker, entry.responsibilities) || 'None recorded'
                            : <span className="wf-resp-muted">Role-based</span>}
                        </span>
                      </td>
                      <td><EmploymentBadge worker={worker} /></td>
                      <td><PresenceIndicator worker={worker} /></td>
                      <td>
                        <div className="wf-actions-cell">
                          <button
                            type="button"
                            className="wf-icon-btn"
                            onClick={() => openQuick(worker)}
                            title="Quick view"
                            aria-label={`Quick view ${worker.fullName || worker.username}`}
                          >
                            <Icon name="eye" size={15} />
                          </button>
                          <RowMenu items={actionItemsFor(worker)} title={`Actions for ${worker.fullName || worker.username}`} />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="wf-grid">
            {pageEntries.map((entry) => {
              const worker = entry.worker;
              const manageable = canManageWorker(worker);
              const selectedCard = selected.has(entry.id);
              return (
                <article className={`wf-card${selectedCard ? ' is-selected' : ''}`} key={entry.id}>
                  <div className="wf-card-top">
                    <label className="wf-card-select">
                      <input
                        type="checkbox"
                        className="wf-check"
                        checked={selectedCard}
                        onChange={() => toggleOne(entry.id)}
                        disabled={!manageable}
                        aria-label={`Select ${worker.fullName || worker.username}`}
                        title={!manageable ? 'The academic coordinator can only select teacher accounts.' : undefined}
                      />
                      Select
                    </label>
                    <RoleBadge role={worker.role} />
                  </div>
                  <div className="wf-card-identity">
                    <WorkerAvatar worker={worker} />
                    <div style={{ minWidth: 0 }}>
                      <Link to={`${base}/teacher/${worker._id}`} className="wf-card-name" title={worker.fullName}>
                        {worker.fullName || worker.full_name || worker.username}
                      </Link>
                      <span className="wf-username">@{worker.username}</span>
                    </div>
                  </div>
                  <div className="wf-card-meta">
                    <EmploymentBadge worker={worker} />
                    <PresenceIndicator worker={worker} />
                  </div>
                  <div className="wf-card-rows">
                    <div className="wf-card-row">
                      <span>Department</span>
                      <span title={worker.department || 'Not recorded'}>{worker.department || 'Not recorded'}</span>
                    </div>
                    <div className="wf-card-row">
                      <span>Responsibilities</span>
                      <span title={entry.responsibilities.lines[0]?.value || 'None recorded'}>
                        {entry.responsibilities.lines[0]?.value || 'None recorded'}
                      </span>
                    </div>
                    <div className="wf-card-row">
                      <span>Assignments</span>
                      <span>
                        {isTeachingRole(worker.role)
                          ? assignmentSummary(worker, entry.responsibilities) || 'None recorded'
                          : 'Role-based'}
                      </span>
                    </div>
                  </div>
                  <div className="wf-card-actions">
                    <button type="button" className="btn btn-sm btn-outline" onClick={() => openQuick(worker)}>
                      Quick view
                    </button>
                    <RowMenu items={actionItemsFor(worker)} title={`Actions for ${worker.fullName || worker.username}`} />
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {showDirectoryBody && !loading && filtered.length > 0 && (
          <div className="wf-pagination">
            <div className="wf-page-info">
              Showing <strong>{(safePage - 1) * pageSize + 1}–{Math.min(safePage * pageSize, filtered.length)}</strong>
              {' '}of <strong>{filtered.length}</strong>
              {' '}worker{filtered.length === 1 ? '' : 's'}
              <span aria-hidden="true"> · </span>
              <label>
                <span className="wf-sr-only">Workers per page</span>
                <select
                  className="wf-filter"
                  style={{ minHeight: 28, minWidth: 74, padding: '2px 8px' }}
                  value={pageSize}
                  onChange={(event) => setPageSize(Number(event.target.value))}
                  aria-label="Workers per page"
                >
                  {PAGE_SIZES.map((size) => <option value={size} key={size}>{size} / page</option>)}
                </select>
              </label>
            </div>
            <div className="wf-page-buttons">
              <button
                type="button"
                className="wf-page-btn"
                onClick={() => setPage(Math.max(1, safePage - 1))}
                disabled={safePage <= 1}
                aria-label="Previous page"
              >
                <Icon name="chevronLeft" size={13} />
              </button>
              {pageNumbers.map((number) => (
                <button
                  type="button"
                  key={number}
                  className={`wf-page-btn${number === safePage ? ' is-active' : ''}`}
                  onClick={() => setPage(number)}
                  aria-label={`Page ${number}`}
                  aria-current={number === safePage ? 'page' : undefined}
                >
                  {number}
                </button>
              ))}
              <button
                type="button"
                className="wf-page-btn"
                onClick={() => setPage(Math.min(totalPages, safePage + 1))}
                disabled={safePage >= totalPages}
                aria-label="Next page"
              >
                <Icon name="chevronRight" size={13} />
              </button>
            </div>
          </div>
        )}
      </section>

      <WorkerQuickView
        open={Boolean(quickId)}
        workerId={quickId}
        base={base}
        onClose={() => setQuickId('')}
        canManage={canManageWorker}
        isSelf={isSelf(quickWorker)}
        onEdit={(worker) => {
          setQuickId('');
          navigate(`${base}/teacher-edit/${worker._id}`);
        }}
        onStatus={(worker) => {
          setQuickId('');
          setStatusTarget(worker);
        }}
        onDelete={(worker) => {
          setQuickId('');
          setDeleteTarget(worker);
        }}
      />

      <StatusDialog
        open={Boolean(statusTarget)}
        worker={statusTarget}
        isSelf={isSelf(statusTarget)}
        onClose={() => setStatusTarget(null)}
        onDone={handleStatusDone}
      />

      <DeleteDialog
        open={Boolean(deleteTarget)}
        worker={deleteTarget}
        isSelf={isSelf(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onDone={handleDeleteDone}
        onSwitchToStatus={(worker) => {
          setDeleteTarget(null);
          setStatusTarget(worker);
        }}
      />

      <BulkDialog
        open={Boolean(bulkAction)}
        action={bulkAction}
        ids={[...selected]}
        count={selected.size}
        departments={departmentOptions}
        onClose={() => setBulkAction(null)}
        onDone={handleBulkDone}
      />

      <WorkforceReport
        open={reportOpen}
        entries={filtered}
        allCount={entries.length}
        canExport={isDirector}
        onClose={() => setReportOpen(false)}
        onExport={handleExport}
      />
    </div>
  );
}
