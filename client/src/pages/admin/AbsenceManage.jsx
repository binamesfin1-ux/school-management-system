import { useState, useEffect, useRef } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useWorkspaceScope } from '../../context/WorkspaceScope';
import api, { assetUrl } from '../../api';
import Modal from '../../components/ui/Modal';
import RowMenu from '../../components/ui/RowMenu';
import DirectorAbsenceManage from './DirectorAbsenceManage';
import '../pages.css';

const TABS = ['pending_approval', 'pending', 'approved', 'rejected', 'all'];
const TYPE_FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'leave_permission', label: 'Leave Permission' },
  { key: 'absence_explanation', label: 'Absence Explanation' }
];
const STATUS_TAG = { pending_approval: 'tag-amber', pending: 'tag-blue', approved: 'tag-green', rejected: 'tag-red', revoked: 'tag-blue' };
const STATUS_LABEL = { pending_approval: 'Pending Approval', pending: 'Pending Parent', approved: 'Approved', rejected: 'Rejected', revoked: 'Revoked' };
const TYPE_LABEL = {
  leave_permission: 'Leave Permission',
  absence_explanation: 'Absence Explanation',
  staff_leave: 'Staff Leave',
  sick_card: 'Sick Card',
  reason: 'Reason',
  leave: 'Leave',
  absence: 'Absence'
};
const CATEGORY_LABEL = {
  sick_medical: 'Sick / Medical',
  family_emergency: 'Family Emergency',
  personal_reasons: 'Personal Reasons',
  family_reasons: 'Family Reasons',
  bereavement: 'Bereavement',
  other: 'Other'
};
const REQUEST_TYPES = ['leave', 'reason', 'sick_card'];
// Matches PHOTO_MB in server/src/utils/uploadLimits.js, which is also the cap the
// absence uploader enforces, so the two limits cannot drift apart.
const MAX_SICK_CARD_MB = 5;

const ROLE_LABEL = {
  admin: 'Director', academics: 'Academic office', registrar: 'Registrar',
  homeroom_teacher: 'Homeroom teacher', subject_teacher: 'Subject teacher',
  student: 'Student', parent: 'Parent'
};

function fmtDate(d) { return d ? String(d).slice(0, 10) : '-'; }

function typeLabel(row) {
  return row?.requestTypeLabel
    || TYPE_LABEL[row?.requestType]
    || TYPE_LABEL[row?.type]
    || row?.requestType
    || row?.type
    || '-';
}

function isPdf(name) {
  return /\.pdf$/i.test(String(name || ''));
}

function attendanceLine(row) {
  const summary = row?.attendanceSummary;
  if (!summary) return '';
  const applied = Array.isArray(summary.appliedDates) ? summary.appliedDates.length : 0;
  const conflicts = Array.isArray(summary.conflicts) ? summary.conflicts.length : 0;
  const missing = Array.isArray(summary.missing) ? summary.missing.length : 0;
  if (!applied && !conflicts && !missing) return '';
  const parts = [];
  if (applied) parts.push(`${applied} applied`);
  if (conflicts) parts.push(`${conflicts} preserved`);
  if (missing) parts.push(`${missing} no record`);
  return parts.join(' - ');
}

// Who has to answer, phrased for the reader. Stored on the request server-side
// when it is raised, so this only ever explains what is already recorded.
function approverText(r) {
  const roles = r.approverRoles || [];
  if (!roles.length) return 'Unassigned';
  return roles.map(x => ROLE_LABEL[x] || x).join(' + ');
}

function StaffAbsenceManage() {
  const { session } = useAuth();
  const role = session?.role;
  const isDirector = role === 'admin' || role === 'director';

  // Who signs off on a request the current role raises, phrased for the form
  // hint and the confirmation. Mirrors approverRolesFor() on the server:
  // student -> homeroom + academics; academics -> director; everyone else ->
  // academics + director.
  const destination = isDirector
    ? 'the academic office'
    : role === 'academics'
      ? 'the director'
      : 'the academic office and the director';

  const [tab, setTab] = useState('pending_approval');
  const [typeFilter, setTypeFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState('');
  const [acting, setActing] = useState('');
  const [imgModal, setImgModal] = useState(null);

  // My own request box. Staff ask here; they do not get a decision button here.
  const [form, setForm] = useState({ type: 'leave', fromDate: '', toDate: '', reason: '' });
  const [file, setFile] = useState(null);
  const [mine, setMine] = useState([]);
  const [sending, setSending] = useState(false);
  const fileRef = useRef(null);

  const load = () => {
    setLoading(true); setMsg('');
    // Everyone but the director and the registrar only ever sees the queue
    // addressed to them. Without this filter an academic office's own leave
    // request came straight back into its own "waiting on a decision" panel —
    // it looked like the request had been sent to the requester themselves.
    const params = tab !== 'all' ? { status: tab } : {};
    if (typeFilter !== 'all') params.requestType = typeFilter;
    if (search.trim()) params.search = search.trim();
    if (role !== 'registrar' && !isDirector) params.scope = 'incoming';
    api.get('/absence/all', { params })
      .then(res => setRows(res.data.requests || []))
      .catch(e => setMsg(e.response?.data?.error || 'Failed to load requests.'))
      .finally(() => setLoading(false));
  };
  useEffect(load, [tab, typeFilter, search]);

  const loadMine = () => {
    api.get('/absence/my-requests')
      .then(res => setMine(res.data.requests || []))
      .catch(() => setMine([]));
  };
  useEffect(loadMine, []);

  const decide = async (row, decision) => {
    let remarks = '';
    if (decision === 'reject') {
      const input = window.prompt('Reason for rejection (optional):', '');
      if (input === null) return;
      remarks = input;
    }
    setActing(row._id); setMsg('');
    try {
      await api.post(`/absence/${row._id}/decision`, { decision, remarks });
      setMsg(decision === 'approve' ? 'Approved.' : 'Rejected.');
      load();
    } catch (e) {
      setMsg(e.response?.data?.error || 'Failed to save decision.');
    }
    setActing('');
  };

  // The server already refuses anyone who is not on the request's approver list
  // (canStaffDecide), so the button is hidden rather than shown-then-rejected.
  // The registrar is on no list at all: it asks, it does not grant.
  const canDecide = (r) => r.status === 'pending_approval' && r.canDecide === true;

  const submitRequest = async (e) => {
    e.preventDefault();
    if (!form.fromDate) { setMsg('Pick a start date.'); return; }
    if (file && file.size > MAX_SICK_CARD_MB * 1024 * 1024) {
      setMsg(`That file is too large. Keep it under ${MAX_SICK_CARD_MB} MB.`);
      return;
    }
    setSending(true); setMsg('');
    try {
      const fd = new FormData();
      fd.append('type', form.type);
      fd.append('fromDate', form.fromDate);
      fd.append('toDate', form.toDate || form.fromDate);
      fd.append('reason', form.reason);
      if (file) fd.append('document', file);
      await api.post('/absence/staff-request', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      setForm({ type: 'leave', fromDate: '', toDate: '', reason: '' });
      setFile(null);
      if (fileRef.current) fileRef.current.value = '';
      setMsg(`Request sent. It went to ${destination} to decide.`);
      loadMine();
      load();
    } catch (e) {
      setMsg(e.response?.data?.error || 'Could not send the request.');
    }
    setSending('');
  };

  return (
    <div className="page fade-in">
      <div className="page-head">
        <h2 className="page-title" style={{ marginBottom: 0 }}>
          Leave / Absence
          {role === 'registrar' && <span className="tag tag-blue" style={{ marginLeft: 10, fontSize: 12 }}>Request Only</span>}
        </h2>
      </div>

      {msg && <div className="glass panel mb-4" style={{ borderColor: msg.includes('Failed') || msg.includes('Could not') || msg.includes('too large') || msg.includes('Pick') || msg.includes('Attach') ? 'var(--danger)' : 'var(--accent)' }}>
        <div className={msg.includes('Failed') || msg.includes('Could not') ? 'error-text' : 'success-text'}>{msg}</div>
      </div>}

      <div className="glass panel mb-4">
        <div className="panel-title">Ask for leave or absence</div>
        <div className="text-muted mb-3" style={{ fontSize: 13, maxWidth: 720 }}>
          This sends a request to the people who decide it — {destination}.
          It does not approve anything: you will see the answer under My requests once it is decided.
        </div>
        <form onSubmit={submitRequest} className="form-grid">
          <div className="form-field">
            <label className="text-muted" style={{ fontSize: 12 }}>Type</label>
            <select value={form.type} onChange={e => setForm({ ...form, type: e.target.value })}>
              {REQUEST_TYPES.map(t => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
            </select>
          </div>
          <div className="form-field">
            <label className="text-muted" style={{ fontSize: 12 }}>From</label>
            <input type="date" required value={form.fromDate} onChange={e => setForm({ ...form, fromDate: e.target.value })} />
          </div>
          <div className="form-field">
            <label className="text-muted" style={{ fontSize: 12 }}>To</label>
            <input type="date" min={form.fromDate || undefined} value={form.toDate} onChange={e => setForm({ ...form, toDate: e.target.value })} />
          </div>
          <div className="form-field half">
            <label className="text-muted" style={{ fontSize: 12 }}>Reason</label>
            <input required value={form.reason} onChange={e => setForm({ ...form, reason: e.target.value })} placeholder="Why are you away?" />
          </div>
          {form.type === 'sick_card' && (
            <div className="form-field">
              <label className="text-muted" style={{ fontSize: 12 }}>Medical document (optional, PDF/JPG/PNG, max {MAX_SICK_CARD_MB} MB)</label>
              <input ref={fileRef} type="file" accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png" onChange={e => setFile(e.target.files[0] || null)} />
            </div>
          )}
          <div className="form-actions">
            <button className="btn btn-primary" type="submit" disabled={sending}>{sending ? 'Sending...' : 'Send request'}</button>
          </div>
        </form>

        {mine.length > 0 && (
          <>
            <div className="page-section">My requests</div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr><th>Type</th><th>Dates</th><th>Reason</th><th>Sent to</th><th>Status</th></tr>
                </thead>
                <tbody>
                  {mine.map(r => (
                    <tr key={r._id}>
                      <td><span className="tag tag-blue" style={{ textTransform: 'capitalize' }}>{typeLabel(r)}</span></td>
                      <td>{r.fromDate && r.toDate ? `${fmtDate(r.fromDate)} - ${fmtDate(r.toDate)}` : '-'}</td>
                      <td style={{ fontSize: 13, maxWidth: 260 }}>{r.reason || '—'}</td>
                      <td style={{ fontSize: 12 }}>{approverText(r)}</td>
                      <td>
                        <span className={`tag ${STATUS_TAG[r.status] || 'tag-blue'}`}>{STATUS_LABEL[r.status] || r.status}</span>
                        {r.approvedByName && r.status === 'approved' && <div className="text-muted" style={{ fontSize: 11 }}>by {r.approvedByName}</div>}
                        {r.status === 'rejected' && r.staffRemarks && <div className="text-muted" style={{ fontSize: 11 }}>"{r.staffRemarks}"</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      <div className="glass panel">
        <div className="panel-title">
          Requests waiting on a decision
          {role === 'registrar' && <span className="text-muted" style={{ fontSize: 13, fontWeight: 400, marginLeft: 10 }}>
            You can read these but not decide them.
          </span>}
        </div>
        <div className="filters">
          {TABS.map(t => (
            <button key={t} className={`btn btn-sm ${tab === t ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setTab(t)} style={{ textTransform: 'capitalize' }}>
              {t === 'pending_approval' ? 'Pending' : t === 'pending' ? 'Pending Parent' : t === 'all' ? 'All' : t}
            </button>
          ))}
        </div>
        <div className="filters" style={{ marginTop: 8 }}>
          {TYPE_FILTERS.map(item => (
            <button
              key={item.key}
              className={`btn btn-sm ${typeFilter === item.key ? 'btn-primary' : 'btn-ghost'}`}
              onClick={() => setTypeFilter(item.key)}
            >
              {item.label}
            </button>
          ))}
          <input
            type="search"
            value={search}
            onChange={event => setSearch(event.target.value)}
            placeholder="Search student, reason or date..."
            aria-label="Search absence requests"
            style={{ marginLeft: 'auto', minWidth: 220 }}
          />
        </div>

        {loading ? <div className="spinner" /> : rows.length === 0 ? (
          <div className="empty">No requests found.</div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr><th>Requested by</th><th>Type</th><th>Category</th><th>Dates</th><th>Reason</th><th>File</th><th>Sent to</th><th>Status</th><th>Actions</th></tr>
              </thead>
              <tbody>
                {rows.map(r => (
                  <tr key={r._id}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{r.studentName || r.requestedByName || r.studentId || '—'}</div>
                      {r.isStaffRequest
                        ? <div className="text-muted" style={{ fontSize: 12 }}>{ROLE_LABEL[r.requesterRole] || r.requesterRole} · staff</div>
                        : r.grade != null && <div className="text-muted" style={{ fontSize: 12 }}>Grade {r.grade} · Section {r.section || '—'}</div>}
                    </td>
                    <td><span className="tag tag-blue" style={{ textTransform: 'capitalize' }}>{typeLabel(r)}</span></td>
                    <td style={{ fontSize: 12 }}>{CATEGORY_LABEL[r.reasonCategory] || r.reasonCategoryLabel || '-'}</td>
                    <td>{r.fromDate && r.toDate ? `${fmtDate(r.fromDate)} - ${fmtDate(r.toDate)}` : (r.dates || []).join(', ') || '-'}</td>
                    <td style={{ fontSize: 13, maxWidth: 200 }}>{r.reason || '-'}</td>
                    <td>
                      {r.fileUrl ? (
                        <button className="btn btn-ghost btn-sm" style={{ color: 'var(--primary)', fontSize: 12, padding: '2px 6px' }} onClick={() => setImgModal(r)}>View attachment</button>
                      ) : '-'}
                    </td>
                    <td style={{ fontSize: 12 }}>{approverText(r)}</td>
                    <td>
                      <span className={`tag ${STATUS_TAG[r.status] || 'tag-blue'}`}>{STATUS_LABEL[r.status] || r.status}</span>
                      {r.approvedByName && r.status === 'approved' && <div className="text-muted" style={{ fontSize: 11 }}>by {r.approvedByName}</div>}
                      {attendanceLine(r) && <div className="text-muted" style={{ fontSize: 11 }}>{attendanceLine(r)}</div>}
                      {r.attendanceIssue && <div className="text-muted" style={{ fontSize: 11, color: 'var(--warning)' }}>{r.attendanceIssue}</div>}
                      {r.staffRemarks && <div className="text-muted" style={{ fontSize: 11 }}>"{r.staffRemarks}"</div>}
                    </td>
                    <td>
                      {canDecide(r) ? (
                        <RowMenu items={[
                          { label: 'Approve', onClick: () => decide(r, 'approve'), disabled: acting === r._id },
                          { label: 'Reject', danger: true, onClick: () => decide(r, 'reject'), disabled: acting === r._id },
                        ]} />
                      ) : r.status === 'pending_approval' ? (
                        <span className="text-muted" style={{ fontSize: 12 }}>{isDirector ? 'Read only' : 'Not yours to decide'}</span>
                      ) : r.status === 'pending' ? (
                        <span className="text-muted" style={{ fontSize: 12 }}>Waiting on parent</span>
                      ) : (
                        <span className="text-muted" style={{ fontSize: 12 }}>Closed</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {imgModal && (
        <Modal
          open
          onClose={() => setImgModal(null)}
          maxWidth={600}
          zIndex={1000}
          label="Absence attachment"
          title={
            <>
              <span style={{ fontWeight: 600 }}>Attachment</span>
              <span className="text-muted" style={{ marginLeft: 8, fontSize: 13 }}>from {imgModal.studentName || imgModal.requestedByName || imgModal.studentId}</span>
            </>
          }
        >
          <div style={{ textAlign: 'center' }}>
            {isPdf(imgModal.fileName || imgModal.fileUrl) ? (
              <iframe
                title="Absence attachment"
                src={assetUrl(imgModal.fileUrl)}
                style={{ width: '100%', height: 480, border: '1px solid var(--card-border)', borderRadius: 8 }}
              />
            ) : (
              <img src={assetUrl(imgModal.fileUrl)} alt="Absence attachment" style={{ maxWidth: '100%', maxHeight: 500, borderRadius: 8 }} />
            )}
          </div>
          {imgModal.reason && (
            <div style={{ fontSize: 13, marginTop: 12 }}>
              <span className="text-muted">Reason: </span>{imgModal.reason}
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}

// The director's Leave & Absence page is a management workspace, not a
// requester form. A director reviewing the academics or registrar workspace is
// still in that workspace's scope, so those routes keep the existing staff page.
export default function AbsenceManage() {
  const { session } = useAuth();
  const workspaceScope = useWorkspaceScope();
  const role = session?.role;
  const directorWorkspace = (role === 'admin' || role === 'director') && !workspaceScope;
  if (directorWorkspace) return <DirectorAbsenceManage />;
  return <StaffAbsenceManage />;
}