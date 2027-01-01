import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import api, { assetUrl } from '../../api';
import Icon from '../../components/Icon';
import Modal from '../../components/ui/Modal';
import { Spinner, ErrorState } from '../../components/ui/States';
import { formatDate, formatDateRange, initialsOf, statusTone } from './teacherUtils';
import './teacher.css';

const MAX_SICK_CARD_MB = 5;
const REQUEST_TYPES = [
  { value: 'leave', label: 'Leave', hint: 'Planned time away from school' },
  { value: 'reason', label: 'Absence', hint: 'Explain an absence that happened' },
  { value: 'sick_card', label: 'Sick card', hint: 'Attach a medical document' }
];
const TYPE_LABELS = {
  leave_permission: 'Leave permission',
  absence_explanation: 'Absence explanation',
  staff_leave: 'Staff leave',
  leave: 'Leave',
  reason: 'Reason',
  sick_card: 'Sick card'
};
const TABS = [
  { key: 'pending_approval', label: 'Pending' },
  { key: 'approved', label: 'Approved' },
  { key: 'rejected', label: 'Rejected' },
  { key: 'all', label: 'All' }
];

function typeLabel(row) {
  return row.requestTypeLabel || TYPE_LABELS[row.requestType] || TYPE_LABELS[row.type] || 'Request';
}

function isPdf(name) {
  return /\.pdf$/i.test(String(name || ''));
}

export default function TeacherAbsence() {
  const { session } = useAuth();
  const role = session?.role;
  const isHomeroom = role === 'homeroom_teacher';
  const destination = 'the academic office and the director';

  const [rows, setRows] = useState([]);
  const [mine, setMine] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [tab, setTab] = useState('pending_approval');
  const [typeFilter, setTypeFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [acting, setActing] = useState('');
  const [attachment, setAttachment] = useState(null);

  const [form, setForm] = useState({ type: 'leave', fromDate: '', toDate: '', reason: '' });
  const [file, setFile] = useState(null);
  const [sending, setSending] = useState(false);
  const fileRef = useRef(null);

  const [rejecting, setRejecting] = useState(null);
  const [rejectReason, setRejectReason] = useState('');

  const loadQueue = () => {
    setLoading(true);
    setError('');
    api.get('/absence/all', { params: { scope: 'incoming' } })
      .then((res) => setRows(res.data.requests || []))
      .catch((err) => setError(err.response?.data?.error || 'Failed to load requests.'))
      .finally(() => setLoading(false));
  };

  const loadMine = () => {
    api.get('/absence/my-requests')
      .then((res) => setMine(res.data.requests || []))
      .catch(() => setMine([]));
  };

  useEffect(() => {
    loadQueue();
    loadMine();
  }, []);

  const submitRequest = async (event) => {
    event.preventDefault();
    if (!form.fromDate) { setNotice('Pick a start date.'); return; }
    if (file && file.size > MAX_SICK_CARD_MB * 1024 * 1024) {
      setNotice(`That file is too large. Keep it under ${MAX_SICK_CARD_MB} MB.`);
      return;
    }
    setSending(true);
    setNotice('');
    try {
      const formData = new FormData();
      formData.append('type', form.type);
      formData.append('fromDate', form.fromDate);
      formData.append('toDate', form.toDate || form.fromDate);
      formData.append('reason', form.reason);
      if (file) formData.append('document', file);
      await api.post('/absence/staff-request', formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      setForm({ type: 'leave', fromDate: '', toDate: '', reason: '' });
      setFile(null);
      if (fileRef.current) fileRef.current.value = '';
      setNotice(`Request sent to ${destination}.`);
      loadMine();
      loadQueue();
    } catch (err) {
      setNotice(err.response?.data?.error || 'Could not send the request.');
    } finally {
      setSending(false);
    }
  };

  const decide = async (row, decision, remarks = '') => {
    setActing(row._id);
    setNotice('');
    try {
      await api.post(`/absence/${row._id}/decision`, { decision, remarks });
      setNotice(decision === 'approve' ? 'Request approved.' : 'Request rejected.');
      setRejecting(null);
      setRejectReason('');
      loadQueue();
    } catch (err) {
      setNotice(err.response?.data?.error || 'Failed to save the decision.');
    } finally {
      setActing('');
    }
  };

  const submitRejection = async (event) => {
    event.preventDefault();
    if (!rejecting) return;
    await decide(rejecting, 'reject', rejectReason.trim());
  };

  const openAttachment = (row) => {
    if (row.fileUrl) setAttachment(row);
  };

  const filteredRows = rows.filter((row) => {
    if (tab !== 'all' && row.status !== tab) return false;
    if (typeFilter !== 'all' && row.requestType !== typeFilter) return false;
    if (search.trim()) {
      const haystack = [
        row.studentName, row.studentId, row.reason, row.fromDate, row.toDate, typeLabel(row)
      ].filter(Boolean).join(' ').toLowerCase();
      if (!haystack.includes(search.trim().toLowerCase())) return false;
    }
    return true;
  });

  const pendingCount = rows.filter((row) => row.status === 'pending_approval').length;
  const approvedCount = rows.filter((row) => row.status === 'approved').length;
  const rejectedCount = rows.filter((row) => row.status === 'rejected').length;
  const myOpen = mine.filter((row) => row.status === 'pending' || row.status === 'pending_approval').length;

  if (loading) return <div className="page"><Spinner label="Loading leave and absence…" /></div>;
  if (error) return <div className="page"><ErrorState title="Could not load requests" message={error} onRetry={loadQueue} /></div>;

  return (
    <div className="page fade-in tw-page">
      <header className="tw-page-head">
        <div>
          <div className="tw-eyebrow">Leave & absence</div>
          <h1 className="tw-page-title">Your leave, your class queue</h1>
          <p className="tw-page-sub">Ask for time away, follow the decision, and review requests from your homeroom.</p>
        </div>
      </header>

      {notice && (
        <div className={`tw-notice${/failed|could not|too large|pick/i.test(notice) ? ' is-error' : ''}`} role="status">
          <Icon name={/failed|could not|too large|pick/i.test(notice) ? 'alertTriangle' : 'checkCircle'} size={17} />
          {notice}
        </div>
      )}

      <div className="tw-stat-grid tw-stat-grid-compact">
        <div className="stat-card glass tw-stat" style={{ '--stat-accent': 'var(--amber)' }}>
          <span className="stat-icon"><Icon name="inbox" size={20} /></span>
          <div className="stat-value" style={{ color: 'var(--amber)' }}>{pendingCount}</div>
          <div className="stat-label">Waiting on a decision</div>
        </div>
        <div className="stat-card glass tw-stat" style={{ '--stat-accent': 'var(--accent)' }}>
          <span className="stat-icon"><Icon name="checkCircle" size={20} /></span>
          <div className="stat-value" style={{ color: 'var(--accent)' }}>{approvedCount}</div>
          <div className="stat-label">Approved requests</div>
        </div>
        <div className="stat-card glass tw-stat" style={{ '--stat-accent': 'var(--danger)' }}>
          <span className="stat-icon"><Icon name="x" size={20} /></span>
          <div className="stat-value" style={{ color: 'var(--danger)' }}>{rejectedCount}</div>
          <div className="stat-label">Rejected requests</div>
        </div>
        <div className="stat-card glass tw-stat" style={{ '--stat-accent': 'var(--primary)' }}>
          <span className="stat-icon"><Icon name="calendarOff" size={20} /></span>
          <div className="stat-value" style={{ color: 'var(--primary)' }}>{myOpen}</div>
          <div className="stat-label">My open requests</div>
        </div>
      </div>

      <div className="tw-grid tw-grid-split">
        <section className="tw-card glass">
          <div className="tw-card-head">
            <div>
              <div className="tw-card-title"><Icon name="send" size={17} /> Ask for leave or absence</div>
              <div className="tw-card-note">This sends a request to {destination}. It does not approve anything.</div>
            </div>
          </div>

          <form className="tw-form" onSubmit={submitRequest}>
            <div className="tw-type-picker" role="radiogroup" aria-label="Request type">
              {REQUEST_TYPES.map((type) => (
                <button
                  key={type.value}
                  type="button"
                  role="radio"
                  aria-checked={form.type === type.value}
                  className={form.type === type.value ? 'is-active' : ''}
                  onClick={() => setForm({ ...form, type: type.value })}
                >
                  <strong>{type.label}</strong>
                  <span>{type.hint}</span>
                </button>
              ))}
            </div>

            <div className="tw-form-row">
              <label>
                <span>From</span>
                <input
                  type="date"
                  required
                  value={form.fromDate}
                  onChange={(event) => setForm({ ...form, fromDate: event.target.value })}
                />
              </label>
              <label>
                <span>To</span>
                <input
                  type="date"
                  min={form.fromDate || undefined}
                  value={form.toDate}
                  onChange={(event) => setForm({ ...form, toDate: event.target.value })}
                />
              </label>
            </div>

            <label>
              <span>Reason</span>
              <textarea
                rows={3}
                required
                value={form.reason}
                onChange={(event) => setForm({ ...form, reason: event.target.value })}
                placeholder="Explain the reason for this request"
              />
            </label>

            {form.type === 'sick_card' && (
              <label>
                <span>Medical document (optional, PDF/JPG/PNG, max {MAX_SICK_CARD_MB} MB)</span>
                <input
                  ref={fileRef}
                  type="file"
                  accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png"
                  onChange={(event) => setFile(event.target.files?.[0] || null)}
                />
                {file && <small>{file.name}</small>}
              </label>
            )}

            <div className="tw-form-actions">
              <button className="btn btn-primary" type="submit" disabled={sending}>
                {sending ? 'Sending…' : 'Send request'}
              </button>
            </div>
          </form>
        </section>

        <section className="tw-card glass">
          <div className="tw-card-head">
            <div>
              <div className="tw-card-title"><Icon name="history" size={17} /> My requests</div>
              <div className="tw-card-note">Decisions are recorded here once the office or director answers.</div>
            </div>
          </div>
          {mine.length === 0 ? (
            <div className="tw-empty">
              <Icon name="calendarOff" size={26} />
              <strong>No requests yet</strong>
              <span>Your leave history will appear here.</span>
            </div>
          ) : (
            <div className="tw-list">
              {mine.map((row) => (
                <div key={row._id} className="tw-list-row tw-list-row-static">
                  <span className="tw-list-icon"><Icon name="calendarOff" size={17} /></span>
                  <span className="tw-list-main">
                    <strong>{typeLabel(row)}</strong>
                    <small>{formatDateRange(row.fromDate, row.toDate)}</small>
                    {row.staffRemarks && <small className="tw-quote">“{row.staffRemarks}”</small>}
                  </span>
                  <span className={`tag ${statusTone(row.status)}`}>
                    {row.status === 'pending_approval' ? 'Pending' : row.status === 'pending' ? 'Parent' : row.status}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <section className="tw-card glass">
        <div className="tw-card-head">
          <div>
            <div className="tw-card-title"><Icon name="inbox" size={17} /> Requests from my class</div>
            <div className="tw-card-note">
              {isHomeroom
                ? 'Only requests from your homeroom class are shown. You can decide them here.'
                : 'Only homeroom teachers decide student leave requests. You can still raise your own leave above.'}
            </div>
          </div>
        </div>

        <div className="tw-toolbar">
          <div className="tw-tabs" role="tablist" aria-label="Request status">
            {TABS.map((item) => (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={tab === item.key}
                className={tab === item.key ? 'is-active' : ''}
                onClick={() => setTab(item.key)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div className="tw-toolbar-right">
            <select value={typeFilter} onChange={(event) => setTypeFilter(event.target.value)} aria-label="Filter by request type">
              <option value="all">All types</option>
              <option value="leave_permission">Leave permission</option>
              <option value="absence_explanation">Absence explanation</option>
            </select>
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search student, reason or date…"
              aria-label="Search requests"
            />
          </div>
        </div>

        {filteredRows.length === 0 ? (
          <div className="tw-empty">
            <Icon name="inbox" size={26} />
            <strong>No requests match this view</strong>
            <span>Try another status, type or search term.</span>
          </div>
        ) : (
          <div className="tw-request-grid">
            {filteredRows.map((row) => (
              <article key={row._id} className="tw-request-card">
                <div className="tw-request-top">
                  <span className="tw-avatar">{initialsOf(row.studentName)}</span>
                  <div className="tw-request-who">
                    <strong>{row.studentName || row.studentId}</strong>
                    <span>
                      {row.grade != null ? `Grade ${row.grade}${row.section ? ` ${row.section}` : ''}` : 'Student'}
                    </span>
                  </div>
                  <span className={`tag ${statusTone(row.status)}`}>
                    {row.status === 'pending_approval' ? 'Pending' : row.status === 'pending' ? 'Parent' : row.status}
                  </span>
                </div>

                <div className="tw-request-detail">
                  <div><span>Type</span><strong>{typeLabel(row)}</strong></div>
                  <div><span>Dates</span><strong>{formatDateRange(row.fromDate, row.toDate)}</strong></div>
                  <div><span>Sent</span><strong>{formatDate(row.createdAt)}</strong></div>
                </div>

                {row.reason && <p className="tw-request-reason">{row.reason}</p>}
                {row.attendanceIssue && <div className="tw-request-warning"><Icon name="alertTriangle" size={14} /> {row.attendanceIssue}</div>}

                <div className="tw-request-actions">
                  {row.fileUrl && (
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => openAttachment(row)}>
                      <Icon name="file" size={14} /> Attachment
                    </button>
                  )}
                  {row.status === 'pending_approval' && row.canDecide ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-success btn-sm"
                        disabled={acting === row._id}
                        onClick={() => decide(row, 'approve')}
                      >
                        <Icon name="check" size={14} /> Approve
                      </button>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        disabled={acting === row._id}
                        onClick={() => { setRejecting(row._id); setRejectReason(''); }}
                      >
                        <Icon name="x" size={14} /> Reject
                      </button>
                    </>
                  ) : row.status === 'pending_approval' ? (
                    <span className="tw-muted">{isHomeroom ? 'Not yours to decide' : 'Homeroom teacher decides'}</span>
                  ) : row.status === 'pending' ? (
                    <span className="tw-muted">Waiting on parent</span>
                  ) : (
                    <span className="tw-muted">Closed</span>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <Modal
        open={Boolean(rejecting)}
        onClose={() => { setRejecting(null); setRejectReason(''); }}
        title="Reject this request?"
        maxWidth={460}
      >
        <form className="tw-form" onSubmit={submitRejection}>
          <p className="tw-muted">The reason is optional, but the teacher and student will see it.</p>
          <label>
            <span>Remarks</span>
            <textarea
              rows={3}
              value={rejectReason}
              onChange={(event) => setRejectReason(event.target.value)}
              placeholder="Why is this request being rejected?"
            />
          </label>
          <div className="tw-form-actions">
            <button className="btn btn-primary" type="submit" disabled={acting === rejecting}>
              {acting === rejecting ? 'Saving…' : 'Reject request'}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setRejecting(null)}>Cancel</button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(attachment)}
        onClose={() => setAttachment(null)}
        title={attachment ? `Attachment from ${attachment.studentName || attachment.studentId}` : 'Attachment'}
        maxWidth={640}
      >
        {attachment && (
          <div className="tw-attachment">
            {isPdf(attachment.fileName || attachment.fileUrl) ? (
              <iframe title="Absence attachment" src={assetUrl(attachment.fileUrl)} />
            ) : (
              <img src={assetUrl(attachment.fileUrl)} alt="Absence attachment" />
            )}
            {attachment.reason && <p className="tw-muted">Reason: {attachment.reason}</p>}
          </div>
        )}
      </Modal>
    </div>
  );
}
