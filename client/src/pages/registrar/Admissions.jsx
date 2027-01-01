import { useState, useEffect } from 'react';
import api, { assetUrl } from '../../api';
import Icon from '../../components/Icon';
import { useRoleFlags } from '../../utils/portal';
import '../../components/portal.css';
import '../pages.css';
import '../../components/premium.css';

const STATUS_TABS = ['pending', 'additional_info_required', 'approved', 'rejected', 'incomplete', 'all'];
const STATUS_LABEL = { pending: 'Pending', additional_info_required: 'Info needed', approved: 'Approved', rejected: 'Rejected', incomplete: 'Incomplete', under_review: 'Under review' };
const STATUS_PM = { pending: 'amber', additional_info_required: 'amber', approved: 'green', rejected: 'red', incomplete: 'blue', under_review: 'blue' };

function fmtDate(d) { return d ? new Date(d).toLocaleString() : '—'; }
function money(p) { return p && p.amount ? `${p.amount} ${p.currency || ''}`.trim() : '—'; }

// Human wording for the stored email outcome of an approval.
function emailLabel(slot) {
  if (!slot || !slot.to) return 'no email on file';
  return slot.sent ? `sent to ${slot.to}` : `FAILED — ${slot.error || 'unknown error'}`;
}

function Field({ label, value }) {
  return (
    <div className="pm-fact">
      <span>{label}</span>
      <strong title={typeof value === 'string' ? value : undefined}>{value || '—'}</strong>
    </div>
  );
}

function Stat({ icon, tone, label, value, hint }) {
  return (
    <article className={`pm-stat pm-tone-${tone}`}>
      <span className="pm-stat-icon" aria-hidden="true"><Icon name={icon} size={18} /></span>
      <div className="pm-stat-body">
        <span className="pm-stat-value">{value}</span>
        <span className="pm-stat-label">{label}</span>
        {hint && <span className="pm-stat-hint">{hint}</span>}
      </div>
    </article>
  );
}

export default function RegistrarAdmissions() {
  // Approving, rejecting and verifying payments are admissions decisions. The
  // director may read the queue but not act on it.
  const { canEditAdmissions } = useRoleFlags();
  const [status, setStatus] = useState('pending');
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(null);
  const [msg, setMsg] = useState('');
  const [acting, setActing] = useState('');
  const [receipt, setReceipt] = useState(null);
  const [rawText, setRawText] = useState('');
  const [uploading, setUploading] = useState(false);
  const [emailNote, setEmailNote] = useState(null);
  const [currentYear, setCurrentYear] = useState(null);
  const [reportCard, setReportCard] = useState(null);
  const [docNote, setDocNote] = useState('');
  const [requestMessage, setRequestMessage] = useState('');
  const [requestItems, setRequestItems] = useState('');
  const [directMessage, setDirectMessage] = useState('');

  const loadCurrentYear = () => {
    api.get('/academic/current')
      .then(res => setCurrentYear(res.data?.academicYear || null))
      .catch(() => setCurrentYear(null));
  };
  useEffect(loadCurrentYear, []);

  const load = () => {
    setLoading(true);
    setMsg('');
    api.get('/registrar/registrations', { params: { status } })
      .then(res => setRows(res.data.registrations || []))
      .catch(e => setMsg(e.response?.data?.error || 'Failed to load registrations.'))
      .finally(() => setLoading(false));
  };
  useEffect(load, [status]);

  const openRegistration = async (reg) => {
    setSelected(reg);
    setReportCard(null);
    setDocNote('');
    setRequestMessage('');
    setRequestItems('');
    setDirectMessage('');
    try {
      const res = await api.get(`/registrar/registrations/${reg._id}`);
      setSelected(res.data.registration);
      setReportCard(res.data.reportCard || null);
    } catch (e) {
      setDocNote(e.response?.data?.error || 'The report card details could not be loaded.');
    }
  };

  const reviewDocument = async (decision) => {
    if (!selected) return;
    const note = decision === 'verified'
      ? ''
      : window.prompt('Note for the applicant (optional):', '') || '';
    setActing(selected._id); setMsg(''); setDocNote('');
    try {
      const res = await api.patch(`/registrar/registrations/${selected._id}/report-card`, {
        reviewStatus: decision,
        reviewNotes: note
      });
      setReportCard(res.data.reportCard);
      setDocNote(decision === 'verified'
        ? 'Report card marked verified.'
        : decision === 'replacement_requested'
          ? 'Replacement requested. The applicant will see the note in their portal.'
          : 'Report card marked rejected.');
    } catch (e) {
      setMsg(e.response?.data?.error || 'Could not save the report card decision.');
    }
    setActing('');
  };

  const requestInfo = async () => {
    if (!selected) return;
    if (!requestMessage.trim()) { setMsg('Write a message for the applicant first.'); return; }
    setActing(selected._id); setMsg(''); setDocNote('');
    try {
      const items = requestItems.split('\n').map((line) => line.trim()).filter(Boolean);
      const res = await api.post(`/registrar/registrations/${selected._id}/request-info`, {
        message: requestMessage.trim(),
        items
      });
      setSelected(res.data.registration);
      setRows(rows.map((r) => (r._id === selected._id ? res.data.registration : r)));
      setRequestMessage('');
      setRequestItems('');
      setDocNote('Request sent. The applicant can now update their application.');
    } catch (e) {
      setMsg(e.response?.data?.error || 'Could not send the request.');
    }
    setActing('');
  };

  // Update for the applicant's pending page. The first staff message starts the
  // conversation so the applicant can reply; status stays unchanged.
  const sendMessage = async () => {
    if (!selected) return;
    if (!directMessage.trim()) { setMsg('Write a message for the applicant first.'); return; }
    setActing(selected._id); setMsg('');
    try {
      const res = await api.post(`/registrar/registrations/${selected._id}/messages`, {
        message: directMessage.trim()
      });
      setSelected(res.data.registration);
      setRows(rows.map((r) => (r._id === selected._id ? res.data.registration : r)));
      setDirectMessage('');
      setMsg('Update sent to the applicant’s pending page. The application status did not change and the applicant can now reply.');
    } catch (e) {
      setMsg(e.response?.data?.error || 'Failed to send the message.');
    }
    setActing('');
  };

  const approve = async (reg) => {
    if (!currentYear || currentYear.status !== 'current') {
      setMsg('No current academic year is configured. Student registration is temporarily unavailable. Please contact the Academics team to create and activate an academic year.');
      return;
    }
    if (reg.academicYear && reg.academicYear !== currentYear.name) {
      setMsg(`This application belongs to ${reg.academicYear}, but the current academic year is ${currentYear.name}. It cannot be approved into a different year.`);
      return;
    }
    if (!window.confirm(`Approve registration for ${reg.studentInfo?.fullName}?`)) return;
    setActing(reg._id); setMsg(''); setEmailNote(null);
    try {
      const res = await api.post(`/registrar/registrations/${reg._id}/approve`);
      const updated = res.data.registration;
      const emails = res.data.emails || updated.credentialEmails || {};
      const line = (label, slot) => {
        if (!slot) return `${label}: not attempted`;
        const who = slot.to || 'no email on file';
        return slot.sent ? `${label} (${who}): sent` : `${label} (${who}): FAILED${slot.error ? ` — ${slot.error}` : ''}`;
      };
      window.confirm(
        `Credentials created for ${updated.studentInfo?.fullName}:\n\n`
        + `Student ID: ${res.data.student?.studentId}\n`
        + `Parent Username: ${res.data.parent?.username}\n\n`
        + `Email delivery:\n${line('Student', emails.student)}\n${line('Parent', emails.parent)}`
      );
      const failed = [emails.student, emails.parent].filter(s => s && !s.sent);
      setEmailNote(failed.length
        ? { failed: true, text: `Approved, but the credentials email did not go out to: ${failed.map(s => s.to || 'no email on file').join(', ')}. ${failed[0].error || ''}`.trim() }
        : { failed: false, text: 'Login details were emailed to the student and parent.' });
      setRows(rows.map(r => r._id === reg._id ? updated : r));
      setSelected(updated);
    } catch (e) {
      const code = e.response?.data?.code;
      if (code === 'stale_academic_year' || code === 'no_current_academic_year') loadCurrentYear();
      setMsg(e.response?.data?.error || 'Failed to approve registration.');
    }
    setActing('');
  };

  const reject = async (reg) => {
    const reason = window.prompt('Rejection reason (sent to the applicant and guardian):', '');
    if (reason === null) return;
    if (!reason.trim()) { setMsg('Write a reason before rejecting the application.'); return; }
    setActing(reg._id); setMsg('');
    try {
      const res = await api.post(`/registrar/registrations/${reg._id}/reject`, { reason });
      setRows(rows.map(r => r._id === reg._id ? res.data.registration : r));
      setSelected(res.data.registration);
    } catch (e) {
      setMsg(e.response?.data?.error || 'Failed to reject registration.');
    }
    setActing('');
  };

  const uploadReceipt = async (reg) => {
    if (!receipt) { setMsg('Choose a receipt file first.'); return; }
    setUploading(true); setMsg('');
    try {
      const fd = new FormData();
      fd.append('receipt', receipt);
      if (rawText) fd.append('rawText', rawText);
      // Staff-authenticated endpoint: the applicant token lives in the
      // applicant's browser and is deliberately not available to staff.
      const res = await api.post(`/registrar/registrations/${reg._id}/receipt`, fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      const updated = res.data.registration;
      setRows(rows.map(r => r._id === reg._id ? updated : r));
      setSelected(updated);
      setReceipt(null);
      setRawText('');
      if (res.data.needsText) setMsg('Receipt uploaded. Paste the receipt text and upload again to auto-extract the reference/amount.');
      else setMsg('Receipt uploaded. Verify it below to mark the payment as paid.');
    } catch (e) {
      setMsg(e.response?.data?.error || 'Failed to upload receipt.');
    }
    setUploading(false);
  };

  const verifyPayment = async (reg) => {
    if (!window.confirm(`Confirm you checked this receipt against the school's account? This marks the payment as paid and allows approval.`)) return;
    setActing(reg._id); setMsg('');
    try {
      const res = await api.post(`/registrar/registrations/${reg._id}/verify-payment`);
      const updated = res.data.registration;
      setRows(rows.map(r => r._id === reg._id ? updated : r));
      setSelected(updated);
      setMsg('Payment verified. The registration can now be approved.');
    } catch (e) {
      setMsg(e.response?.data?.error || 'Failed to verify payment.');
    }
    setActing('');
  };

  const pay = selected?.payment || {};
  const showDecide = selected && ['pending', 'incomplete', 'under_review', 'additional_info_required'].includes(selected.status);
  const registrationClosed = !currentYear || currentYear.status !== 'current';
  const staleSelectedYear = !!(selected?.academicYear && currentYear && selected.academicYear !== currentYear.name);
  const approvalBlocked = registrationClosed || staleSelectedYear;
  const pendingPayment = rows.filter((r) => r.payment?.required && !r.payment?.verified).length;
  const approvedInView = rows.filter((r) => r.status === 'approved').length;
  const generatedInView = rows.filter((r) => r.status === 'approved' && r.generated).length;

  return (
    <div className="pm-page page fade-in">
      <header className="pm-hero">
        <div className="pm-hero-copy">
          <span className="pm-kicker"><span className="pm-kicker-dot" aria-hidden="true" /> Registrar workspace</span>
          <h1 className="pm-title">Admissions queue</h1>
          <p className="pm-subtitle">
            Every application waiting on the office. Open a card to check documents, verify the
            receipt, request what is missing, or approve the family into the current year.
          </p>
          <div className="pm-chips">
            <span className="pm-chip"><Icon name="clipboardList" size={13} /> {rows.length} in this view</span>
            <span className="pm-chip"><Icon name="filter" size={13} /> {STATUS_LABEL[status] || 'All statuses'}</span>
            <span className={`pm-chip ${pendingPayment ? 'is-warning' : 'is-ok'}`}>
              <Icon name={pendingPayment ? 'alert' : 'checkCircle'} size={13} />
              {pendingPayment ? `${pendingPayment} payment${pendingPayment === 1 ? '' : 's'} unverified` : 'Payments in order'}
            </span>
            <span className="pm-chip"><Icon name="calendar" size={13} /> {currentYear?.name || 'No current year'}</span>
            {!canEditAdmissions && <span className="pm-chip is-warning"><Icon name="lock" size={13} /> Read only</span>}
          </div>
        </div>
      </header>

      {msg && (
        <div className={`pm-alert ${msg.includes('Failed') ? '' : 'is-success'}`} role="status">
          <Icon name={msg.includes('Failed') ? 'alert' : 'checkCircle'} size={17} />
          <span>{msg}</span>
        </div>
      )}

      {emailNote && (
        <div className={`pm-alert ${emailNote.failed ? 'is-warning' : 'is-success'}`} role="status">
          <Icon name={emailNote.failed ? 'alert' : 'mail'} size={17} />
          <span>{emailNote.text}</span>
        </div>
      )}

      {registrationClosed && (
        <div className="pm-alert" role="alert">
          <Icon name="lock" size={17} />
          <div>
            <strong>Registration is paused</strong>
            <p style={{ margin: '3px 0 0' }}>
              No current academic year is configured. Student registration is temporarily unavailable.
              Please contact the Academics team to create and activate an academic year.
            </p>
          </div>
        </div>
      )}
      {staleSelectedYear && (
        <div className="pm-alert is-warning" role="alert">
          <Icon name="alert" size={17} />
          <div>
            <strong>This application belongs to another year</strong>
            <p style={{ margin: '3px 0 0' }}>
              It was submitted for {selected.academicYear}; the current year is {currentYear.name}.
              It cannot be approved into a different year.
            </p>
          </div>
        </div>
      )}

      <section className="pm-stat-grid" aria-label="Queue summary">
        <Stat icon="clipboardList" tone="violet" label="In this view" value={rows.length} hint={STATUS_LABEL[status] || 'All applications'} />
        <Stat icon="creditCard" tone="amber" label="Payment unverified" value={pendingPayment} hint="Receipts waiting on review" />
        <Stat icon="checkCircle" tone="green" label="Approved here" value={approvedInView} hint="Ready or already enrolled" />
        <Stat icon="idCard" tone="blue" label="Accounts generated" value={generatedInView} hint="Student and parent logins" />
      </section>

      <section className="pm-panel" aria-label="Applications">
        <div className="pm-panel-head">
          <div>
            <span className="pm-panel-kicker">Queue</span>
            <h2 className="pm-panel-title">Applications</h2>
            <p className="pm-panel-sub">Select a row to open the full registration and its documents.</p>
          </div>
          <span className="pm-count-pill">{rows.length}</span>
        </div>

        <div className="filters" style={{ marginBottom: 12 }}>
          {STATUS_TABS.map(s => (
            <button key={s} className={`btn btn-sm ${status === s ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setStatus(s)} style={{ textTransform: 'capitalize' }}>{s}</button>
          ))}
        </div>

        {loading ? (
          <div className="pm-list">
            {[0, 1, 2, 3].map((key) => <div className="pm-skeleton" style={{ height: 58, marginTop: key ? 8 : 0 }} key={key} />)}
          </div>
        ) : rows.length === 0 ? (
          <div className="pm-empty">
            <span className="pm-empty-icon"><Icon name="inbox" size={17} /></span>
            <div>
              <strong>No registrations found</strong>
              <p>Nothing matches this status filter right now.</p>
            </div>
          </div>
        ) : (
          <div className="pm-list">
            {rows.map(r => {
              const rowPay = r.payment || {};
              const paymentTone = rowPay.required && !rowPay.verified ? 'amber' : rowPay.verified ? 'green' : 'muted';
              const paymentText = rowPay.required && !rowPay.verified
                ? (rowPay.duplicate ? 'Duplicate receipt' : 'Payment unverified')
                : rowPay.verified ? 'Payment verified' : 'No fee required';
              return (
                <div
                  className="pm-row"
                  key={r._id}
                  role="button"
                  tabIndex={0}
                  onClick={() => openRegistration(r)}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openRegistration(r); } }}
                  style={{ cursor: 'pointer' }}
                >
                  <div className="pm-row-main">
                    <span className="pm-avatar round" aria-hidden="true">
                      {(r.studentInfo?.fullName || '?').slice(0, 2).toUpperCase()}
                    </span>
                    <div>
                      <span className="pm-row-title">{r.studentInfo?.fullName || '—'}</span>
                      <span className="pm-row-sub">
                        {r.parentInfo?.fullName || 'No parent on file'} · Grade {r.grade ?? '—'} / {r.section || '—'} / {r.stream || '—'} · {fmtDate(r.createdAt)}
                      </span>
                    </div>
                  </div>
                  <div className="pm-row-side">
                    <span className={`pm-badge ${paymentTone}`} title={`${rowPay.method || 'No method'} · ${money(rowPay)}${rowPay.reference ? ` · ${rowPay.reference}` : ''}`}>
                      <span className="pm-badge-dot" /> {paymentText}
                    </span>
                    <span className={`pm-badge ${STATUS_PM[r.status] || 'blue'}`}>{STATUS_LABEL[r.status] || r.status}</span>
                    {r.status === 'approved' && r.generated && (
                      <span className="pm-badge muted">{r.generated.studentId}</span>
                    )}
                    <Icon name="chevronRight" size={14} />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {selected && (
        <section className="pm-panel" aria-label="Registration detail">
          <div className="pm-panel-head">
            <div>
              <span className="pm-panel-kicker">Application</span>
              <h2 className="pm-panel-title">{selected.studentInfo?.fullName || 'Registration detail'}</h2>
              <p className="pm-panel-sub">
                Submitted {fmtDate(selected.createdAt)} · Grade {selected.grade ?? '—'} · {selected.academicYear || 'Year not set'}
              </p>
            </div>
            <div className="pm-row-side">
              <span className={`pm-badge ${STATUS_PM[selected.status] || 'blue'}`}>{STATUS_LABEL[selected.status] || selected.status}</span>
              {showDecide && canEditAdmissions && (
                <>
                  <button className="btn btn-primary btn-sm" onClick={() => approve(selected)} disabled={acting === selected._id || approvalBlocked}>
                    {acting === selected._id ? 'Working...' : 'Approve'}
                  </button>
                  {selected.status !== 'approved' && (
                    <button className="btn btn-danger btn-sm" onClick={() => reject(selected)} disabled={acting === selected._id}>Reject</button>
                  )}
                </>
              )}
            </div>
          </div>

          <span className="pm-panel-kicker">Applicant details</span>
          <div className="pm-facts">
            <Field label="Student full name" value={selected.studentInfo?.fullName} />
            <Field label="Student email" value={selected.studentInfo?.email} />
            <Field label="Student age" value={selected.studentInfo?.age} />
            <Field label="Student phone" value={selected.studentInfo?.phone} />
            <Field label="Student Fayda ID" value={selected.studentInfo?.faydaId} />
            {selected.studentInfo?.faydaIdPath && (
              <div className="pm-fact"><span>Fayda file</span><strong><a href={selected.studentInfo.faydaIdPath} target="_blank" rel="noreferrer">View</a></strong></div>
            )}
            <Field label="Parent full name" value={selected.parentInfo?.fullName} />
            <Field label="Parent email" value={selected.parentInfo?.email} />
            <Field label="Parent phone" value={selected.parentInfo?.phone} />
            <Field label="Parent occupation" value={selected.parentInfo?.occupation} />
            <Field label="Parent age" value={selected.parentInfo?.age} />
            <Field label="Parent Fayda ID" value={selected.parentInfo?.faydaId} />
            {selected.parentInfo?.faydaIdPath && (
              <div className="pm-fact"><span>Fayda file</span><strong><a href={selected.parentInfo.faydaIdPath} target="_blank" rel="noreferrer">View</a></strong></div>
            )}
            <Field label="Grade" value={selected.grade} />
            <Field label="Section" value={selected.section} />
            <Field label="Stream" value={selected.stream} />
            <Field label="Academic year" value={selected.academicYear} />
            <Field label="Current academic year" value={currentYear?.name || 'Not configured'} />
            <Field label="Submitted" value={fmtDate(selected.createdAt)} />
          </div>

          <div className="pm-panel-head" style={{ marginTop: 18 }}>
            <div>
              <span className="pm-panel-kicker">Documents</span>
              <h3 className="pm-panel-title">Previous-year report card</h3>
            </div>
          </div>
          {docNote && <div className="pm-alert is-success" style={{ marginBottom: 10 }}><Icon name="checkCircle" size={16} /><span>{docNote}</span></div>}
          {reportCard ? (
            <div style={{ marginBottom: 16 }}>
              <div className="pm-facts" style={{ marginBottom: 10 }}>
                <Field label="File" value={reportCard.originalFilename} />
                <Field label="Type / size" value={`${reportCard.fileType} · ${Math.max(1, Math.round((reportCard.fileSize || 0) / 1024))} KB`} />
                <Field label="Uploaded" value={fmtDate(reportCard.uploadedAt)} />
                <Field label="Review" value={(reportCard.reviewStatus || '').replace(/_/g, ' ')} />
                {reportCard.reviewNotes && <Field label="Review note" value={reportCard.reviewNotes} />}
              </div>
              <div className="flex gap-2" style={{ flexWrap: 'wrap' }}>
                <a
                  className="btn btn-ghost btn-sm"
                  href={assetUrl(`/api/registrar/registrations/${selected._id}/report-card`)}
                  target="_blank"
                  rel="noreferrer"
                >Open report card</a>
                <a
                  className="btn btn-ghost btn-sm"
                  href={assetUrl(`/api/registrar/registrations/${selected._id}/report-card?download=1`)}
                >Download</a>
                {canEditAdmissions && (
                  <>
                    <button className="btn btn-success btn-sm" onClick={() => reviewDocument('verified')} disabled={acting === selected._id}>Mark verified</button>
                    <button className="btn btn-ghost btn-sm" onClick={() => reviewDocument('replacement_requested')} disabled={acting === selected._id}>Request clearer copy</button>
                    <button className="btn btn-danger btn-sm" onClick={() => reviewDocument('rejected')} disabled={acting === selected._id}>Reject document</button>
                  </>
                )}
              </div>
            </div>
          ) : (
            <div className="pm-alert" role="alert">
              <Icon name="alert" size={17} />
              <div>
                <strong>No previous-year report card is on file</strong>
                <p style={{ margin: '3px 0 0' }}>
                  This application cannot be approved until the document is supplied. Use the request form below.
                </p>
              </div>
            </div>
          )}

          {canEditAdmissions && ['pending', 'under_review', 'additional_info_required'].includes(selected.status) && (
            <div className="pm-form-card" style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--divider)' }}>
              <span className="pm-panel-kicker">Message the applicant</span>
              <p className="pm-muted" style={{ margin: '4px 0 10px', fontSize: 12 }}>
                Send an update to the applicant’s pending page. Your first message starts the
                conversation and lets the applicant reply; they cannot message first. This does not
                change the application status.
              </p>
              <div className="pm-field">
                <label htmlFor="admissions-direct-message">Update for the applicant</label>
                <textarea id="admissions-direct-message" rows={2} value={directMessage} onChange={(e) => setDirectMessage(e.target.value)} placeholder="Your application is in the queue and no action is needed right now." />
              </div>
              <div className="pm-form-actions">
                <button className="btn btn-primary" onClick={sendMessage} disabled={acting === selected._id || !directMessage.trim()}>
                  Send update to applicant
                </button>
              </div>
            </div>
          )}

          {canEditAdmissions && (
            <div className="pm-form-card" style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--divider)' }}>
              <span className="pm-panel-kicker">Request more information</span>
              <div className="pm-field">
                <label htmlFor="admissions-request-message">Message to the applicant</label>
                <textarea id="admissions-request-message" rows={3} value={requestMessage} onChange={(e) => setRequestMessage(e.target.value)} placeholder="Explain what is missing or unclear." />
              </div>
              <div className="pm-field">
                <label htmlFor="admissions-request-items">Checklist items (one per line, optional)</label>
                <textarea id="admissions-request-items" rows={2} value={requestItems} onChange={(e) => setRequestItems(e.target.value)} placeholder={'A clearer report card scan\nCorrected guardian phone number'} />
              </div>
              <div className="pm-form-actions">
                <button className="btn btn-amber" onClick={requestInfo} disabled={acting === selected._id || !requestMessage.trim()}>
                  Send request to applicant
                </button>
              </div>
            </div>
          )}

          {selected.admissionsMessageToApplicant && (
            <div className="pm-alert is-warning" style={{ marginTop: 14 }}>
              <Icon name="mail" size={17} />
              <div>
                <strong>Open information request</strong>
                <p style={{ margin: '3px 0 0' }}>{selected.admissionsMessageToApplicant}</p>
                {selected.outstandingRequirements?.length > 0 && (
                  <ul style={{ margin: '6px 0 0 16px', fontSize: 12 }}>{selected.outstandingRequirements.map((item) => <li key={item}>{item}</li>)}</ul>
                )}
              </div>
            </div>
          )}

          {selected.admissionsMessages?.length > 0 && (
            <div style={{ marginTop: 14 }}>
              <span className="pm-panel-kicker">Conversation with applicant</span>
              <ul style={{ margin: '8px 0 0 16px', padding: 0, fontSize: 12, lineHeight: 1.55 }}>
                {selected.admissionsMessages.slice(-10).map((entry, index) => {
                  const reply = entry.senderRole === 'applicant';
                  return (
                    <li key={entry._id || `${entry.createdAt || 'msg'}-${index}`} style={{ marginBottom: 6 }}>
                      <strong>{reply ? 'Applicant reply' : entry.kind === 'request_info' ? 'Information request' : 'Admissions update'}</strong>
                      {' · '}{reply ? (entry.senderName || 'Applicant') : (entry.senderName || 'Admissions office')}
                      {' · '}{fmtDate(entry.createdAt)}
                      <div>{entry.body}</div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--divider)' }}>
            <span className="pm-panel-kicker">Payment</span>
            <div className="pm-facts">
              <Field label="Verified" value={pay.verified ? `Yes — ${pay.verifiedBy || 'staff'}${pay.verifiedAt ? ` on ${fmtDate(pay.verifiedAt)}` : ''}` : 'Not verified'} />
              <Field label="Paid" value={pay.paid ? 'Yes' : 'No'} />
              <Field label="Method" value={pay.method} />
              <Field label="Amount" value={money(pay)} />
              <Field label="Reference" value={pay.reference} />
              <Field label="Receipt" value={pay.receiptPath ? <a href={pay.receiptPath} target="_blank" rel="noreferrer">View</a> : '—'} />
              <Field label="Duplicate" value={pay.duplicateOf ? `Yes (${pay.duplicateOf})` : 'No'} />
            </div>
          </div>

          {pay.required && !pay.verified && canEditAdmissions && (
            <div className="pm-alert is-warning" style={{ marginTop: 12 }}>
              <Icon name="creditCard" size={17} />
              <div>
                <strong>Payment verification</strong>
                <p style={{ margin: '3px 0 8px' }}>
                  {pay.duplicate
                    ? 'This receipt is already attached to another applicant and cannot be verified. Ask for a different receipt.'
                    : pay.receiptPath
                      ? 'Check the receipt against the school account, then verify it. Approval stays locked until you do.'
                      : 'This school requires payment. Upload the applicant receipt, then verify it.'}
                </p>
                <button
                  className="btn btn-success btn-sm"
                  onClick={() => verifyPayment(selected)}
                  disabled={acting === selected._id || !pay.receiptPath || !!pay.duplicate}
                >
                  {acting === selected._id ? 'Working...' : 'Verify payment'}
                </button>
              </div>
            </div>
          )}

          {selected.status === 'rejected' && (
            <div className="pm-alert" style={{ marginTop: 14 }}>
              <Icon name="alert" size={17} />
              <div>
                <strong>Rejection reason</strong>
                <p style={{ margin: '3px 0 0' }}>{selected.rejectionReason || '—'}</p>
              </div>
            </div>
          )}

          {selected.status === 'approved' && selected.generated && (
            <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--divider)' }}>
              <span className="pm-panel-kicker">Accounts generated</span>
              <div className="pm-facts">
                <Field label="Student ID" value={selected.generated.studentId} />
                <Field label="Student username" value={selected.generated.studentUsername} />
                <Field label="Parent username" value={selected.generated.parentUsername} />
              </div>
              {selected.credentialEmails && (
                <div className="pm-muted" style={{ marginTop: 10 }}>
                  Credentials email · Student: {emailLabel(selected.credentialEmails.student)} · Parent: {emailLabel(selected.credentialEmails.parent)}
                </div>
              )}
            </div>
          )}

          {selected.status === 'pending' && !pay.verified && canEditAdmissions && (
            <div className="pm-form-card" style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--divider)' }}>
              <span className="pm-panel-kicker">Upload receipt</span>
              <div className="pm-form-grid">
                <div className="pm-field">
                  <label htmlFor="admissions-receipt-file">Receipt file</label>
                  <input id="admissions-receipt-file" type="file" accept=".jpg,.jpeg,.png,.pdf" onChange={e => setReceipt(e.target.files[0] || null)} />
                </div>
                <div className="pm-field">
                  <label htmlFor="admissions-receipt-text">Receipt text (optional)</label>
                  <textarea id="admissions-receipt-text" rows={3} value={rawText} onChange={e => setRawText(e.target.value)} placeholder="Paste receipt text to extract amount / reference" />
                </div>
              </div>
              <div className="pm-form-actions">
                <button className="btn btn-amber" onClick={() => uploadReceipt(selected)} disabled={uploading}>{uploading ? 'Uploading...' : 'Upload receipt'}</button>
              </div>
            </div>
          )}

          {(selected.studentInfo?.photoPath || selected.parentInfo?.photoPath) && (
            <div className="pm-card-meta" style={{ marginTop: 14 }}>
              {selected.studentInfo?.photoPath && <a href={selected.studentInfo.photoPath} target="_blank" rel="noreferrer" className="pm-badge blue">Student photo</a>}
              {selected.parentInfo?.photoPath && <a href={selected.parentInfo.photoPath} target="_blank" rel="noreferrer" className="pm-badge blue">Parent photo</a>}
            </div>
          )}
        </section>
      )}

      <section className="pm-panel" aria-label="Payment settings note">
        <div className="pm-panel-head" style={{ marginBottom: 0 }}>
          <div>
            <span className="pm-panel-kicker">Finance</span>
            <h2 className="pm-panel-title">Payment verification</h2>
            <p className="pm-panel-sub">
              Registration payment rules (mode, amount, bank details) live in Payment Settings.
            </p>
          </div>
          <a href="/registrar/payment-settings" className="pm-panel-link">Open settings <Icon name="chevronRight" size={13} /></a>
        </div>
      </section>
    </div>
  );
}