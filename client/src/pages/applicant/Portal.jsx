import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import api, { assetUrl } from '../../api';
import { useAuth } from '../../context/AuthContext';
import BrandMark from '../../components/BrandMark';
import Icon from '../../components/Icon';
import SiteFooter from '../../components/SiteFooter';
import '../pages.css';
import '../login.css';
import './applicant.css';

const STATUS = {
  pending: { label: 'Submitted — waiting for review', tone: 'info', step: 1 },
  under_review: { label: 'Admissions is reviewing your application', tone: 'info', step: 2 },
  additional_info_required: { label: 'The school needs more information', tone: 'warn', step: 2 },
  approved: { label: 'Approved — welcome to the school', tone: 'ok', step: 3 },
  rejected: { label: 'Not approved', tone: 'bad', step: 3 }
};

function fmtDate(value) {
  if (!value) return '—';
  try {
    return new Date(value).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  } catch { return '—'; }
}

function fmtDateTime(value) {
  if (!value) return '';
  try {
    return new Date(value).toLocaleString(undefined, {
      year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
    });
  } catch { return ''; }
}

function bytes(n) {
  if (!n) return '';
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export default function ApplicantPortal() {
  const { session, logout } = useAuth();
  const navigate = useNavigate();
  const [app, setApp] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [uploading, setUploading] = useState(false);
  const [checking, setChecking] = useState(false);
  const [resubmitting, setResubmitting] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [sendingReply, setSendingReply] = useState(false);
  const [file, setFile] = useState(null);
  const [notice, setNotice] = useState('');
  const [reply, setReply] = useState('');
  const fileRef = useRef(null);

  const load = async (silent = false) => {
    if (!silent) setError('');
    try {
      const res = await api.get('/applicant/application');
      setApp(res.data.application);
    } catch (err) {
      if (err.response?.status === 401) {
        navigate('/login', { replace: true });
        return;
      }
      if (!silent) setError(err.response?.data?.error || 'Could not load your application right now.');
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Stay on the pending page and pick up registrar messages without a manual
  // reload. Once approved/rejected the server moves the account on, so stop.
  const currentStatus = app?.status || '';
  const portalOpen = currentStatus && currentStatus !== 'approved' && currentStatus !== 'rejected';
  useEffect(() => {
    if (!portalOpen) return undefined;
    let active = true;
    const refresh = async () => {
      if (!active || document.visibilityState === 'hidden') return;
      try {
        const res = await api.get('/applicant/application', { silent: true });
        if (active) setApp(res.data.application);
      } catch (err) {
        if (active && err.response?.status === 401) {
          active = false;
          navigate('/login', { replace: true });
        }
      }
    };
    const timer = window.setInterval(refresh, 15000);
    const onVisibility = () => { if (document.visibilityState === 'visible') refresh(); };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [portalOpen, navigate]);

  const checkForUpdates = async () => {
    setChecking(true);
    await load(false);
    setChecking(false);
  };

  const sendReply = async () => {
    const message = reply.trim();
    if (!message) return;
    setError(''); setNotice(''); setSendingReply(true);
    try {
      const res = await api.post('/applicant/application/messages', { message });
      setApp(res.data.application);
      setReply('');
      setNotice('Reply sent to the admissions office.');
    } catch (err) {
      setError(err.response?.data?.error || 'Could not send your reply right now.');
    } finally {
      setSendingReply(false);
    }
  };

  const upload = async () => {
    if (!file) { setError('Choose a PDF, JPG or PNG report card first.'); return; }
    setError(''); setNotice(''); setUploading(true);
    try {
      const fd = new FormData();
      fd.append('reportCard', file);
      await api.put('/applicant/application/report-card', fd, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      setFile(null);
      if (fileRef.current) fileRef.current.value = '';
      setNotice('Report card uploaded. Send it back to the school when you are ready.');
      await load();
    } catch (err) {
      setError(err.response?.data?.error || 'The report card could not be uploaded.');
    } finally {
      setUploading(false);
    }
  };

  const resubmit = async () => {
    setError(''); setNotice(''); setResubmitting(true);
    try {
      const res = await api.post('/applicant/application/resubmit');
      setApp(res.data.application);
      setNotice('Your application is back with the admissions team.');
    } catch (err) {
      setError(err.response?.data?.error || 'Could not resubmit your application.');
    } finally {
      setResubmitting(false);
    }
  };

  const acknowledgeRejection = async () => {
    setError(''); setNotice(''); setDeletingAccount(true);
    try {
      await api.post('/applicant/application/acknowledge-rejection');
      await logout();
    } catch (err) {
      setError(err.response?.data?.error || 'Could not delete the accounts.');
      setDeletingAccount(false);
    }
  };

  if (loading) {
    return (
      <div className="public-route">
        <div className="login-wrap">
          <div className="glass login-card" style={{ textAlign: 'center' }}>
            <div className="spinner" aria-label="Loading" />
          </div>
        </div>
        <SiteFooter variant="public" />
      </div>
    );
  }

  if (!app) {
    return (
      <div className="public-route">
        <div className="login-wrap">
          <div className="glass login-card">
            <BrandMark size={34} style={{ margin: '0 auto 12px' }} />
            <h1 className="login-title" style={{ fontSize: 22 }}>Applicant Portal</h1>
            <div className="error-text" style={{ margin: '14px 0' }}>{error || 'Your application could not be found.'}</div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'center' }}>
              <button className="btn btn-primary" onClick={load}>Try again</button>
              <button className="btn btn-ghost" onClick={logout}>Sign out</button>
            </div>
          </div>
        </div>
        <SiteFooter variant="public" />
      </div>
    );
  }

  const status = STATUS[app.status] || { label: app.status, tone: 'info', step: 1 };
  const mayReplace = app.status === 'pending' || app.status === 'under_review' || app.status === 'additional_info_required';
  const canResubmit = app.status === 'additional_info_required';
  const token = assetUrl('/api/applicant/application/report-card');
  const previewKey = `${app.reportCard?.id || 'none'}-${app.reportCard?.uploadedAt || ''}`;
  const messages = app.messages || [];
  const canMessageRegistrar = app.canMessageRegistrar ?? (
    messages.some((item) => item.senderRole !== 'applicant') && !['approved', 'rejected'].includes(app.status)
  );

  return (
    <div className="applicant-shell">
      <header className="applicant-topbar glass">
        <div className="applicant-brand">
          <BrandMark size={30} />
          <div>
            <strong>Applicant Portal</strong>
            <span>{app.student.fullName || 'Your application'}</span>
          </div>
        </div>
        <div className="applicant-actions">
          <Link to="/security" className="btn btn-ghost btn-sm">Account security</Link>
          <button className="btn btn-ghost btn-sm" onClick={logout}>Sign out</button>
        </div>
      </header>

      <main className="applicant-main">
        <section className="glass applicant-hero">
          <div>
            <span className="enroll-hero-kicker">{app.academicYear || 'Admissions'} · Grade {app.grade}{app.section ? ` ${app.section}` : ''}</span>
            <h1 className="enroll-hero-title" style={{ fontSize: 26, marginTop: 6 }}>{app.student.fullName}</h1>
            <p className="text-muted" style={{ marginTop: 6 }}>
              Application <strong>{app.applicationNumber || app.id}</strong> · submitted {fmtDate(app.submittedAt || app.createdAt)}
            </p>
          </div>
          <span className={`applicant-status ${status.tone}`}>{status.label}</span>
        </section>

        {error && <div className="alert alert-error" style={{ marginBottom: 16 }}>{error}</div>}
        {notice && <div className="alert" style={{ marginBottom: 16 }}>{notice}</div>}

        <section className="glass applicant-card" aria-label="Messages with the registrar">
          <div className="applicant-card-head">
            <div>
              <h2 className="applicant-card-title">Messages with the registrar</h2>
              <p className="text-muted" style={{ fontSize: 13, margin: '4px 0 0' }}>
                The admissions office starts the conversation. You cannot message the registrar first —
                once they send you a message, you can reply here while your application is pending.
              </p>
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={checkForUpdates}
              disabled={checking}
            >
              {checking ? 'Checking…' : 'Check for updates'}
            </button>
          </div>
          {messages.length > 0 ? (
            <div className="applicant-message-list">
              {messages.map((item, index) => {
                const mine = item.senderRole === 'applicant';
                return (
                  <article
                    key={item.id || `${item.createdAt || 'message'}-${index}`}
                    className={`applicant-message ${item.kind === 'request_info' ? 'is-request' : ''} ${mine ? 'is-mine' : ''}`}
                  >
                    <div className="applicant-message-head">
                      <span className="applicant-message-kind">
                        {mine ? 'Your reply' : item.kind === 'request_info' ? 'Information request' : 'Admissions update'}
                      </span>
                      <span className="applicant-message-meta">
                        {mine ? 'You' : (item.senderName || 'Admissions office')}
                        {item.createdAt ? ` · ${fmtDateTime(item.createdAt)}` : ''}
                      </span>
                    </div>
                    {item.body && <p className="applicant-message-body">{item.body}</p>}
                    {item.items?.length > 0 && (
                      <ul className="applicant-message-items">
                        {item.items.map((entry) => <li key={entry}>{entry}</li>)}
                      </ul>
                    )}
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="applicant-message-empty">
              No messages from the registrar yet. The school will message you here first; once they
              do, you can reply on this page.
            </div>
          )}
          {canMessageRegistrar && (
            <form
              className="applicant-reply"
              onSubmit={(e) => { e.preventDefault(); sendReply(); }}
            >
              <label className="lb" htmlFor="applicant-reply">Reply to the admissions office</label>
              <textarea
                id="applicant-reply"
                rows={3}
                maxLength={2000}
                value={reply}
                onChange={(e) => setReply(e.target.value)}
                placeholder="Type your reply here…"
                disabled={sendingReply}
              />
              <div className="applicant-reply-actions">
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={sendingReply || !reply.trim()}
                >
                  {sendingReply ? 'Sending…' : 'Send reply'}
                </button>
                <span className="text-muted">Your reply appears in this conversation for admissions staff.</span>
              </div>
            </form>
          )}
        </section>

        <section className="glass applicant-card">
          <h2 className="applicant-card-title">Progress</h2>
          <div className="applicant-timeline">
            {[
              ['Application submitted', 1],
              ['Admissions review', 2],
              ['Decision', 3]
            ].map(([label, step]) => (
              <div key={label} className={`applicant-step ${status.step >= step ? 'done' : ''}`}>
                <span className="applicant-dot">{status.step > step ? <Icon name="check" size={13} /> : step}</span>
                <span>{label}</span>
              </div>
            ))}
          </div>
          {app.status === 'additional_info_required' && (
            <div className="alert alert-error" style={{ marginTop: 16 }}>
              <strong>The school needs something from you</strong>
              <p style={{ marginTop: 6 }}>
                Read the information request in “Messages with the registrar” above, upload any requested
                document, then send your application back to admissions.
              </p>
            </div>
          )}
          {app.status === 'rejected' && (
            <div className="alert alert-error" style={{ marginTop: 16 }}>
              <strong>This application was not approved.</strong>
              <p style={{ marginTop: 6 }}>{app.rejectionReason || 'The school did not provide a reason.'}</p>
              <p style={{ marginTop: 12, fontSize: 13 }}>
                The same reason was emailed to the applicant and guardian. Both the applicant and
                family accounts will be permanently deleted when you acknowledge this notice.
              </p>
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={acknowledgeRejection}
                disabled={deletingAccount}
                style={{ marginTop: 10 }}
              >
                {deletingAccount ? 'Deleting accounts...' : 'OK — delete both accounts'}
              </button>
            </div>
          )}
          {app.status === 'approved' && (
            <div className="alert" style={{ marginTop: 16 }}>
              <strong>You are approved.</strong>
              <p style={{ marginTop: 6 }}>
                Your student ID is <strong>{app.studentId}</strong>. Sign in with the same username and
                password to enter the student workspace.
              </p>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                style={{ marginTop: 10 }}
                onClick={logout}
              >
                Go to sign in
              </button>
            </div>
          )}
        </section>

        <section className="glass applicant-card">
          <div className="applicant-card-head">
            <div>
              <h2 className="applicant-card-title">Previous-year report card</h2>
              <p className="text-muted" style={{ fontSize: 13 }}>
                Stored privately. Only you and authorised admissions staff can open this file.
              </p>
            </div>
            {app.reportCard && (
              <a className="btn btn-ghost btn-sm" href={`${token}?download=1`} target="_blank" rel="noreferrer">
                Download
              </a>
            )}
          </div>

          {app.reportCard ? (
            <div className="applicant-doc">
              <div className="applicant-doc-meta">
                <span className="applicant-doc-name">{app.reportCard.originalFilename}</span>
                <span className="text-muted">{bytes(app.reportCard.fileSize)} · uploaded {fmtDate(app.reportCard.uploadedAt)}</span>
                <span className={`applicant-doc-status ${app.reportCard.reviewStatus}`}>
                  {app.reportCard.reviewStatus.replace(/_/g, ' ')}
                </span>
                {app.reportCard.reviewNotes && <span className="text-muted">{app.reportCard.reviewNotes}</span>}
              </div>
              <div className="applicant-doc-preview">
                {app.reportCard.fileType === 'application/pdf' ? (
                  <iframe key={previewKey} title="Previous-year report card" src={token} />
                ) : (
                  <img key={previewKey} src={token} alt="Previous-year report card" />
                )}
              </div>
            </div>
          ) : (
            <div className="alert alert-error">No report card is on file yet.</div>
          )}

          {mayReplace && (
            <div className="applicant-upload">
              <label className="lb" htmlFor="replacement-report">Upload a clearer or corrected copy</label>
              <input
                id="replacement-report"
                ref={fileRef}
                type="file"
                accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                onChange={(e) => setFile(e.target.files[0] || null)}
              />
              <div className="text-muted" style={{ fontSize: 12 }}>PDF, JPG or PNG · up to 10 MB. Your previous upload is kept in the audit trail.</div>
              <button className="btn btn-primary btn-sm" onClick={upload} disabled={uploading || !file}>
                {uploading ? 'Uploading…' : 'Upload report card'}
              </button>
            </div>
          )}

          {canResubmit && (
            <div className="applicant-resubmit">
              <button className="btn btn-primary" onClick={resubmit} disabled={resubmitting}>
                {resubmitting ? 'Sending…' : 'Send application back to admissions'}
              </button>
              <span className="text-muted">Only do this once you have supplied everything requested.</span>
            </div>
          )}
        </section>

        <section className="glass applicant-card">
          <h2 className="applicant-card-title">Your details</h2>
          <div className="applicant-grid">
            <div><span>Student email</span><strong>{app.student.email || '—'}</strong></div>
            <div><span>Student phone</span><strong>{app.student.phone || '—'}</strong></div>
            <div><span>Guardian</span><strong>{app.parent.fullName || '—'}</strong></div>
            <div><span>Guardian email</span><strong>{app.parent.email || '—'}</strong></div>
            <div><span>Username</span><strong>{app.username}</strong></div>
            <div><span>Academic year</span><strong>{app.academicYear || '—'}</strong></div>
          </div>
          <p className="text-muted" style={{ fontSize: 12, marginTop: 14 }}>
            Need to change your sign-in name or password? Open <Link to="/security">Account security</Link>.
            {session?.school_logo ? '' : ''}
          </p>
        </section>
      </main>
      <SiteFooter variant="public" />
    </div>
  );
}
