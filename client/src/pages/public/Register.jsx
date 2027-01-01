import { useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import api from '../../api';
import Icon from '../../components/Icon';
import SiteFooter from '../../components/SiteFooter';
import { useAuth } from '../../context/AuthContext';
import { EnrollSection, EnrollFile, EnrollNav, EnrollProgress } from '../../components/enroll';
import { progressOf } from '../../components/enrollProgress';
import '../pages.css';
import '../enroll.css';

// Both the file picker and the school's payment settings need the same ceilings
// the server enforces, so an oversized upload is refused with a sentence before
// it spends the round trip. Mirrors PHOTO_MB / DOC_MB in
// server/src/utils/uploadLimits.js.
const MAX_PHOTO_MB = 5;
const MAX_DOC_MB = 10;

const PAY_METHODS = ['Receipt', 'Telebirr', 'CBE Birr', 'Bank Transfer', 'Mobile Banking'];

const CONFIRMATION_KEY = 'eduos_registration_confirmation';

function loadStoredConfirmation() {
  try {
    const raw = sessionStorage.getItem(CONFIRMATION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && parsed.success ? parsed : null;
  } catch {
    return null;
  }
}

export default function Register() {
  const navigate = useNavigate();
  const { setSession } = useAuth();
  const storedConfirmation = loadStoredConfirmation();
  const [schools, setSchools] = useState([]);
  const [schoolId, setSchoolId] = useState(() => storedConfirmation?.schoolId || '');
  const [settings, setSettings] = useState(null);
  const [registration, setRegistration] = useState({
    loading: true,
    available: false,
    message: '',
    year: null
  });
  const [settingsError, setSettingsError] = useState('');
  const [regId, setRegId] = useState(() => sessionStorage.getItem('eduos_reg_id') || '');
  // The server issues a per-registration applicantToken on the first save and
  // requires it on every later step. It is kept in sessionStorage (not a
  // cookie) so a refresh or a payment redirect can resume the same draft.
  const [token, setToken] = useState(() => sessionStorage.getItem('eduos_applicant_token') || '');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [openingPortal, setOpeningPortal] = useState('');
  const [success, setSuccess] = useState(() => storedConfirmation?.success || null);
  const [credentials, setCredentials] = useState(() => storedConfirmation?.credentials || null);
  const [parentCredentials, setParentCredentials] = useState(() => storedConfirmation?.parentCredentials || null);
  const [submitEmail, setSubmitEmail] = useState(() => storedConfirmation?.submitEmail || null);
  const [parentSubmitEmail, setParentSubmitEmail] = useState(() => storedConfirmation?.parentSubmitEmail || null);
  const [existingReportCard, setExistingReportCard] = useState(false);

  const [student, setStudent] = useState({ fullName: '', age: '', email: '', phone: '' });
  const [studentFayda, setStudentFayda] = useState(null);
  const [parent, setParent] = useState({ fullName: '', age: '', phone: '', email: '', occupation: '' });
  const [parentFayda, setParentFayda] = useState(null);
  const [gradeForm, setGradeForm] = useState({ grade: 9, section: 'A', stream: '', academicYear: '' });
  const [photo, setPhoto] = useState(null);
  const [reportCard, setReportCard] = useState(null);
  const [parentPhoto, setParentPhoto] = useState(null);

  const [payMethod, setPayMethod] = useState('Receipt');
  const [paid, setPaid] = useState(false);
  const [needsText, setNeedsText] = useState(false);
  const [rawText, setRawText] = useState('');
  const [reference, setReference] = useState('');
  const [amount, setAmount] = useState('');
  const [receiptFile, setReceiptFile] = useState(null);

  const forgetRegistration = () => {
    sessionStorage.removeItem('eduos_reg_id');
    sessionStorage.removeItem('eduos_applicant_token');
    setRegId('');
    setToken('');
  };

  useEffect(() => {
    api.get('/auth/schools').then(res => {
      const list = res.data.schools || [];
      setSchools(list);
      // Only seed a default when nothing is chosen yet. Writing list[0] blindly
      // pointed a resumed draft at the first school, so the very next save came
      // back as 403 "This registration belongs to a different school."
      if (list.length) setSchoolId(prev => prev || list[0]._id);
    }).catch(() => {});
  }, []);

  const loadSchoolSettings = async (id) => {
    if (!id) return;
    setRegistration((prev) => ({ ...prev, loading: true, message: '' }));
    setSettingsError('');
    try {
      const res = await api.get(`/registrar/settings/${id}`);
      const year = res.data.registrationAcademicYear || null;
      setSettings(res.data.settings || null);
      setRegistration({
        loading: false,
        available: !!res.data.registrationAvailable && !!year,
        message: res.data.registrationUnavailableMessage || '',
        year
      });
      if (year) {
        setGradeForm((prev) => ({ ...prev, academicYear: year.name }));
      } else {
        setGradeForm((prev) => ({ ...prev, academicYear: '' }));
      }
    } catch (err) {
      setSettings(null);
      setRegistration({
        loading: false,
        available: false,
        message: 'We could not verify the school’s academic year. Registration is unavailable until it loads.',
        year: null
      });
      setSettingsError(err.response?.data?.error || err.message || 'The school could not be loaded.');
    }
  };

  useEffect(() => {
    if (!schoolId) return;
    loadSchoolSettings(schoolId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schoolId]);

  // Resume an in-progress draft after a refresh or an external bank redirect.
  useEffect(() => {
    if (!regId || !token) return;
    let cancelled = false;
    api.get(`/registrar/registration/${regId}`, { params: { applicantToken: token } })
      .then(res => {
        if (cancelled) return;
        const reg = res.data.registration;
        if (!reg || reg.status !== 'incomplete') {
          sessionStorage.removeItem('eduos_reg_id');
          sessionStorage.removeItem('eduos_applicant_token');
          setRegId('');
          setToken('');
          return;
        }
        setSchoolId(reg.schoolId);
        setStudent(s => ({ ...s, ...reg.studentInfo }));
        setParent(p => ({ ...p, ...reg.parentInfo }));
        setGradeForm(g => ({
          ...g,
          grade: reg.grade ?? g.grade,
          section: reg.section ?? g.section,
          stream: reg.stream ?? g.stream,
          academicYear: reg.academicYear ?? g.academicYear
        }));
        if (reg.payment && reg.payment.reference) setReference(reg.payment.reference);
        if (reg.payment && reg.payment.amount != null) setAmount(String(reg.payment.amount));
        // A resumed draft already holds the uploaded file on the server even
        // though the browser cannot restore a File object after a refresh.
        setExistingReportCard(!!(reg.reportCardDocument || (reg.studentInfo && reg.studentInfo.previousReportCardPath)));
      })
      .catch(err => {
        if (cancelled) return;
        // 403 = token no longer matches, 404 = the draft is gone (registrar
        // cleaned it up). Either way the stored ids are dead weight: leaving
        // them made every later save fail against a registration that does not
        // exist. Anything else (offline, server hiccup) keeps the draft so the
        // applicant does not lose what they typed.
        const status = err.response?.status;
        if (status === 403 || status === 404) forgetRegistration();
      });
    return () => { cancelled = true; };
  }, [regId, token]);

  const paymentMode = settings ? settings.mode : null;
  const paymentRequired = paymentMode === 'required';
  const registrationBlocked = !registration.loading && !registration.available;
  // Nothing to collect when the school is free. Until the settings load we show
  // the section so the applicant is not surprised by it appearing mid-typing.
  const payShown = paymentMode !== 'free';
  // Streams only branch from Grade 11, so the field stays hidden below that.
  const showStream = Number(gradeForm.grade) > 10;

  const required = {
    'School': !!schoolId,
    'Student name': !!student.fullName.trim(),
    'Student email': !!student.email.trim(),
    'Parent name': !!parent.fullName.trim(),
    'Report card': !!reportCard || existingReportCard,
    'Academic year': !!registration.year,
    'Stream': !showStream || !!gradeForm.stream
  };
  if (paymentRequired) required['Receipt'] = !!(receiptFile || paid || reference);
  const progress = progressOf(required);

  const navItems = [
    { id: 'sec-school', label: 'School', done: !!schoolId },
    { id: 'sec-student', label: 'Student', done: !!(student.fullName.trim() && student.email.trim()) },
    { id: 'sec-parent', label: 'Guardian', done: !!parent.fullName.trim() },
    { id: 'sec-grade', label: 'Grade', done: !!gradeForm.grade && !!gradeForm.section && (!showStream || !!gradeForm.stream) }
  ];
  if (payShown) navItems.push({ id: 'sec-payment', label: 'Payment', done: !paymentRequired || !!(receiptFile || paid || reference) });
  navItems.push({ id: 'sec-review', label: 'Review', done: progress.done === progress.total });

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (registrationBlocked || !registration.year) {
      setError(registration.message || 'No current academic year is configured. Student registration is temporarily unavailable. Please contact the Academics team to create and activate an academic year.');
      return;
    }
    if (showStream && !gradeForm.stream) {
      setError('Choose Natural Science or Social Science for a Grade 11 or 12 registration.');
      return;
    }
    setSubmitting(true);

    try {
      let activeId = regId;
      let activeToken = token;

      const remember = (reg, newToken) => {
        const t = newToken || activeToken;
        if (t) { setToken(t); sessionStorage.setItem('eduos_applicant_token', t); }
        if (reg && reg._id) { setRegId(reg._id); sessionStorage.setItem('eduos_reg_id', reg._id); }
        activeToken = t;
        if (reg && reg._id) activeId = reg._id;
      };

      const persist = async (payload) => {
        try {
          const res = await api.post('/registrar/registration', {
            schoolId,
            ...(activeId ? { existingId: activeId, applicantToken: activeToken } : {}),
            ...payload
          });
          remember(res.data.registration, res.data.applicantToken);
          return res.data.registration;
        } catch (err) {
          const code = err.response?.data?.code;
          if (code === 'no_current_academic_year') {
            setRegistration({
              loading: false,
              available: false,
              message: err.response?.data?.error || 'No current academic year is configured.',
              year: null
            });
          } else if (code === 'stale_academic_year') {
            loadSchoolSettings(schoolId);
          }
          // A stale draft pointed at another school would fail every save. Drop the
          // ids so the next attempt starts a fresh application instead of looping.
          if (err.response?.status === 403 && err.response?.data?.error?.includes('different school')) {
            forgetRegistration();
            throw new Error('That saved application belongs to a different school. Start a new application — nothing you typed on this screen was lost.');
          }
          throw err;
        }
      };

      const sendFile = async (name, file, step) => {
        const fd = new FormData();
        fd.append('schoolId', schoolId);
        if (activeId) {
          fd.append('existingId', activeId);
          fd.append('applicantToken', activeToken);
        }
        fd.append(name, file);
        if (step) fd.append('step', String(step));
        const res = await api.post('/registrar/registration', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
        remember(res.data.registration, res.data.applicantToken);
        return res.data.registration;
      };

      // On the receipt-text retry the details are already saved; only the
      // payment pass runs again, so typed values are never sent twice needlessly.
      if (!needsText) {
        if (!schoolId) throw new Error('Choose a school first.');
        if (!student.fullName.trim()) throw new Error('Student full name is required.');
        if (!student.email.trim()) throw new Error('Student email is required so the school has a contact address for this application.');
        if (!parent.fullName.trim()) throw new Error('Parent/guardian full name is required.');
        if (!reportCard && !existingReportCard) {
          throw new Error('Upload the previous academic year’s report card before submitting. It is required.');
        }

        await persist({ step: '2', studentInfo: { ...student, age: student.age ? Number(student.age) : undefined } });
        if (photo) await sendFile('studentPhoto', photo, 2);
        if (reportCard) await sendFile('reportCard', reportCard, 2);
        if (studentFayda) await sendFile('studentFayda', studentFayda, 2);

        await persist({ step: '3', parentInfo: { ...parent, age: parent.age ? Number(parent.age) : undefined } });
        if (parentPhoto) await sendFile('parentPhoto', parentPhoto, 3);
        if (parentFayda) await sendFile('parentFayda', parentFayda, 3);

        await persist({ step: '4', ...gradeForm, grade: Number(gradeForm.grade), stream: showStream ? gradeForm.stream : undefined });
      }

      if (payShown && (receiptFile || rawText || reference || paymentRequired)) {
        if (paymentRequired && !receiptFile && !paid && !reference) {
          throw new Error('This school requires a verified payment receipt. Attach your receipt to continue.');
        }
        const fd = new FormData();
        fd.append('method', payMethod);
        fd.append('applicantToken', activeToken);
        if (receiptFile) fd.append('receipt', receiptFile);
        if (rawText) fd.append('rawText', rawText);
        if (reference) fd.append('reference', reference);
        const res = await api.post(`/registrar/registration/${activeId}/payment`, fd, { headers: { 'Content-Type': 'multipart/form-data' } });
        const p = (res.data.registration && res.data.registration.payment) || {};
        if (res.data.needsText) {
          setNeedsText(true);
          setError('Receipt uploaded. It needs text verification — paste the amount and reference text from the receipt below, then submit again.');
          setSubmitting(false);
          return;
        }
        setPaid(true);
        if (p.amount) setAmount(String(p.amount));
        if (p.reference) setReference(p.reference);
        setNeedsText(false);
      }

      const res = await api.post(`/registrar/registration/${activeId}/submit`, { applicantToken: activeToken });
      const confirmation = {
        success: res.data.registration,
        credentials: res.data.credentials || null,
        parentCredentials: res.data.parentCredentials || null,
        submitEmail: res.data.email || null,
        parentSubmitEmail: res.data.parentEmail || null,
        schoolId
      };
      // Keep the issued sign-in details for this browser tab so a refresh never
      // loses the only copy when email delivery fails.
      try { sessionStorage.setItem(CONFIRMATION_KEY, JSON.stringify(confirmation)); } catch {}
      setSuccess(confirmation.success);
      setCredentials(confirmation.credentials);
      setParentCredentials(confirmation.parentCredentials);
      setSubmitEmail(confirmation.submitEmail);
      setParentSubmitEmail(confirmation.parentSubmitEmail);
      // The draft is spent once it is with the registrar; drop the local
      // session keys so a later visit starts a clean application.
      sessionStorage.removeItem('eduos_reg_id');
      sessionStorage.removeItem('eduos_applicant_token');
    } catch (err) {
      const code = err.response?.data?.code;
      if (code === 'no_current_academic_year') {
        setRegistration({
          loading: false,
          available: false,
          message: err.response?.data?.error || 'No current academic year is configured.',
          year: null
        });
      } else if (code === 'stale_academic_year') {
        loadSchoolSettings(schoolId);
      }
      setError(err.response?.data?.error || err.message || 'Failed to submit registration.');
    }
    setSubmitting(false);
  };

  // A brand-new applicant has no session yet. Linking straight to /applicant
  // would bounce off the route guard to the welcome page, so sign in with the
  // one-time credentials that were just issued and land on the pending page.
  const openPortal = async (kind) => {
    const creds = kind === 'parent' ? parentCredentials : credentials;
    if (!creds) { navigate('/login'); return; }
    setError('');
    setOpeningPortal(kind);
    try {
      const res = await api.post('/auth/login', {
        schoolId,
        username: creds.username,
        password: creds.password
      });
      if (res.data.token) localStorage.setItem('token', res.data.token);
      // Once the portal session is established, drop this tab's one-time
      // credential copy so returning to /register starts a fresh screen.
      try { sessionStorage.removeItem(CONFIRMATION_KEY); } catch {}
      const portal = res.data.portal;
      if (portal === 'applicant') {
        setSession({
          portal: 'applicant',
          school_id: res.data.applicant.school_id,
          registration_id: res.data.applicant.registration_id,
          username: res.data.applicant.username,
          application_number: res.data.applicant.application_number,
          full_name: res.data.applicant.full_name,
          status: res.data.applicant.status,
          school_logo: res.data.applicant.school_logo || ''
        });
        navigate('/applicant');
      } else if (portal === 'parent') {
        setSession({
          portal: 'parent',
          school_id: res.data.parent.school_id,
          username: res.data.parent.username,
          first_name: (res.data.parent.full_name || '').split(' ')[0],
          last_name: (res.data.parent.full_name || '').split(' ').slice(1).join(' '),
          full_name: res.data.parent.full_name,
          student_ids: res.data.parent.student_ids || [],
          must_change_password: res.data.must_change_password,
          school_logo: res.data.parent.school_logo || ''
        });
        navigate(res.data.redirect || (res.data.must_change_password ? '/parent/change-password' : '/parent/dashboard'));
      } else if (portal === 'student') {
        setSession({
          portal: 'student',
          school_id: res.data.student.school_id,
          student_id: res.data.student.student_id,
          first_name: res.data.student.first_name,
          last_name: res.data.student.last_name,
          must_change_password: res.data.must_change_password,
          is_suspended: false,
          school_logo: res.data.student.school_logo || '',
          resumeExamId: res.data.resumeExamId
        });
        navigate(res.data.redirect || '/student/dashboard');
      } else {
        navigate('/login');
      }
    } catch (err) {
      setError(err.response?.data?.error || 'Could not open the portal. Sign in with the credentials shown above.');
    } finally {
      setOpeningPortal('');
    }
  };

  if (success) {
    const emailSent = submitEmail && submitEmail.sent === true;
    const parentEmailSent = parentSubmitEmail && parentSubmitEmail.sent === true;
    const credentialCardStyle = {
      textAlign: 'left', border: '1px solid var(--border)', borderRadius: 'var(--radius-lg)',
      padding: 18, background: 'var(--surface-soft, rgba(255,255,255,0.03))', marginBottom: 16
    };
    return (
      <div className="public-route">
      <div className="page fade-in" style={{ paddingTop: 40 }}>
        <div className="glass enroll-success" style={{ maxWidth: 680 }}>
          <div className="enroll-success-icon"><Icon name="checkCircle" size={34} /></div>
          <h1 className="enroll-hero-title" style={{ fontSize: 22 }}>Application submitted</h1>
          <p className="text-muted" style={{ marginTop: 10 }}>
            Your request has been sent to the school for review. Your sign-in details were issued on
            this website now — keep them safe so you can return to the pending page even if email
            does not arrive.
          </p>
          <p className="text-muted" style={{ marginTop: 8, marginBottom: 18 }}>
            Application number: <strong style={{ color: 'var(--text-main)' }}>{credentials?.applicationNumber || success.applicationNumber || success._id}</strong>
          </p>

          <div className="alert" style={{ textAlign: 'left', marginBottom: 16 }}>
            Open the Applicant Portal below to stay on your pending application page and read
            messages from the registrar. The school will message you first — you cannot start a
            conversation, but once they message you, you can reply there or upload requested
            documents and resubmit. You can also sign in again later with the username and
            password below.
          </div>

          {credentials ? (
            <div style={credentialCardStyle}>
              <div style={{ fontWeight: 600, marginBottom: 10 }}>Your applicant sign-in</div>
              <div style={{ display: 'grid', gap: 8, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 14 }}>
                <div><span className="text-muted">Username</span><br /><strong>{credentials.username}</strong></div>
                <div><span className="text-muted">Password</span><br /><strong>{credentials.password}</strong></div>
              </div>
              <p style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 12, marginBottom: 0 }}>
                This password is shown only now on this page. Use it to open the Applicant Portal
                and stay on your pending page; the same details open the student workspace once you
                are approved. You can change it later in Account Security.
              </p>
            </div>
          ) : (
            <div className="alert" style={{ textAlign: 'left', marginBottom: 16 }}>
              This application had already been submitted, so its sign-in details are not shown again.
              Use the credentials you saved, or the school office can help.
            </div>
          )}

          {parentCredentials ? (
            <div style={credentialCardStyle}>
              <div style={{ fontWeight: 600, marginBottom: 10 }}>Family / guardian sign-in</div>
              <div style={{ display: 'grid', gap: 8, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 14 }}>
                <div><span className="text-muted">Username</span><br /><strong>{parentCredentials.username}</strong></div>
                <div><span className="text-muted">Password</span><br /><strong>{parentCredentials.password}</strong></div>
              </div>
              <p style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 12, marginBottom: 0 }}>
                This family password is shown only now. The guardian can sign in at the Family Portal
                with it; the student appears there once the school approves this application.
              </p>
            </div>
          ) : (
            <div className="alert" style={{ textAlign: 'left', marginBottom: 16 }}>
              This application had already been submitted, so the family sign-in details are not shown again.
              Use the credentials you saved, or the school office can help.
            </div>
          )}

          <div className={`alert ${emailSent ? '' : 'alert-error'}`} style={{ textAlign: 'left', marginBottom: 12 }}>
            {emailSent
              ? `Your sign-in details were also emailed to ${submitEmail.to || 'your student email'}.`
              : submitEmail?.status === 'unknown'
                ? 'Email delivery is not configured on this server. Your account was still created - use the details above.'
                : `We could not email your sign-in details${submitEmail?.error ? ` (${submitEmail.error})` : ''}. Your account was still created - use the details above.`}
          </div>

          {parentCredentials && (
            <div className={`alert ${parentEmailSent ? '' : 'alert-error'}`} style={{ textAlign: 'left', marginBottom: 18 }}>
              {parentEmailSent
                ? `The family sign-in details were also emailed to ${parentSubmitEmail.to || 'the guardian email'}.`
                : parentSubmitEmail?.status === 'unknown'
                  ? 'Email delivery is not configured on this server. The family account was still created - use the details above.'
                  : `We could not email the family sign-in details${parentSubmitEmail?.error ? ` (${parentSubmitEmail.error})` : ''}. The family account was still created - use the details above.`}
            </div>
          )}

          {error && <div className="alert alert-error" style={{ textAlign: 'left', marginBottom: 14 }}>{error}</div>}

          <div style={{ display: 'flex', justifyContent: 'center', gap: 12, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => openPortal('applicant')}
              disabled={!!openingPortal}
            >
              {openingPortal === 'applicant'
                ? 'Opening...'
                : credentials ? 'Open Applicant Portal' : 'Sign in to Applicant Portal'}
            </button>
            {parentCredentials && (
              <button
                type="button"
                className="btn btn-outline"
                onClick={() => openPortal('parent')}
                disabled={!!openingPortal}
              >
                {openingPortal === 'parent' ? 'Opening...' : 'Open Family Portal'}
              </button>
            )}
            <Link to="/login" className="btn btn-ghost">Go to sign in</Link>
          </div>
          <div style={{ textAlign: 'center', marginTop: 14 }}>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                sessionStorage.removeItem(CONFIRMATION_KEY);
                window.location.reload();
              }}
            >
              Start a new application
            </button>
          </div>
        </div>
      </div>
      <SiteFooter variant="public" />
      </div>
    );
  }

  return (
    <div className="public-route">
    <div className="page fade-in">
      <div className="enroll-wrap">
        <header className="enroll-hero">
          <div className="enroll-hero-top">
            <div>
              <span className="enroll-hero-kicker">New Applicant</span>
              <h1 className="enroll-hero-title">Student Registration</h1>
              <p className="enroll-hero-sub">
                One form, top to bottom. Submit the request to get applicant and family sign-in
                details straight away on the website; the school reviews the application afterwards.
              </p>
            </div>
            <Link to="/welcome" className="btn btn-ghost btn-sm">← Back</Link>
          </div>
          <EnrollProgress done={progress.done} total={progress.total} pct={progress.pct} label="Application completed" />
        </header>

        <div className="enroll-layout">
          <EnrollNav items={navItems} />

          <form onSubmit={submit} style={{ minWidth: 0 }}>
            {registration.loading && (
              <div className="alert" role="status" style={{ marginBottom: 16 }}>
                Checking the school’s current academic year...
              </div>
            )}
            {registrationBlocked && (
              <div className="alert alert-error" role="alert" style={{ marginBottom: 16 }}>
                <div>
                  <strong>Registration is temporarily unavailable.</strong>
                  <p style={{ marginTop: 6 }}>
                    {registration.message || 'No current academic year is configured. Student registration is temporarily unavailable. Please contact the Academics team to create and activate an academic year.'}
                  </p>
                </div>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => loadSchoolSettings(schoolId)} disabled={registration.loading}>
                  Retry
                </button>
              </div>
            )}
            {settingsError && !registrationBlocked && (
              <div className="alert alert-error" role="alert" style={{ marginBottom: 16 }}>{settingsError}</div>
            )}
            <EnrollSection
              id="sec-school"
              icon="building"
              title="School"
              subtitle="Choose the school this application is for."
            >
              <div className="form-grid">
                <div className="form-field wide">
                  <label>School <span className="req">*</span></label>
                  <select
                    value={schoolId}
                    onChange={(e) => setSchoolId(e.target.value)}
                    disabled={!!regId}
                    style={regId ? { opacity: 0.65 } : undefined}
                  >
                    {schools.map(s => <option key={s._id} value={s._id}>{s.name}</option>)}
                  </select>
                  {regId && (
                    <div className="text-muted" style={{ fontSize: 12 }}>
                      The school is locked because this application has already been started.{' '}
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ padding: '2px 8px', fontSize: 12, display: 'inline' }}
                        onClick={() => { forgetRegistration(); setError(''); }}
                      >
                        Start a new application
                      </button>
                    </div>
                  )}
                </div>
              </div>
              {paymentMode && (
                <p className="text-muted" style={{ fontSize: 12, marginTop: 12 }}>
                  Payment for this school: <strong style={{ color: 'var(--text-main)' }}>
                    {paymentMode === 'required' ? 'Required' : paymentMode === 'free' ? 'Not required' : 'Optional'}
                  </strong>
                  {settings && settings.amount > 0 && ` · ${settings.amount} ${settings.currency || 'ETB'}`}
                </p>
              )}
            </EnrollSection>

            <EnrollSection
              id="sec-student"
              icon="user"
              title="Student Details"
              subtitle="The student's name and where the school can reach them."
            >
              <div className="form-grid">
                <div className="form-field">
                  <label>Full Name <span className="req">*</span></label>
                  <input value={student.fullName} onChange={(e) => setStudent({ ...student, fullName: e.target.value })} placeholder="Full name" required />
                </div>
                <div className="form-field">
                  <label>Age</label>
                  <input type="number" min="5" max="25" value={student.age} onChange={(e) => setStudent({ ...student, age: e.target.value })} placeholder="Age" />
                </div>
                <div className="form-field">
                  <label>Phone</label>
                  <input value={student.phone} onChange={(e) => setStudent({ ...student, phone: e.target.value })} placeholder="Phone" />
                </div>
                <div className="form-field">
                  <label>Email <span className="req">*</span></label>
                  <input type="email" value={student.email} onChange={(e) => setStudent({ ...student, email: e.target.value })} placeholder="Email" />
                </div>
                <EnrollFile
                  label={`Fayda ID (optional · max ${MAX_DOC_MB} MB)`}
                  name="studentFayda"
                  accept="image/*,.pdf,.doc,.docx"
                  maxMb={MAX_DOC_MB}
                  file={studentFayda}
                  onPick={(_, f) => setStudentFayda(f)}
                />
                <EnrollFile
                  label={`Student Photo (optional · max ${MAX_PHOTO_MB} MB)`}
                  name="studentPhoto"
                  accept="image/*,.pdf,.doc,.docx"
                  maxMb={MAX_PHOTO_MB}
                  file={photo}
                  onPick={(_, f) => setPhoto(f)}
                />
                <EnrollFile
                  label={`Previous Year Report Card (required — PDF, JPG or PNG, max ${MAX_DOC_MB} MB)`}
                  name="reportCard"
                  accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                  maxMb={MAX_DOC_MB}
                  file={reportCard}
                  onPick={(_, f) => setReportCard(f)}
                  hint="Upload the report card from the student’s last completed academic year. It is stored privately and reviewed only by admissions staff."
                />
              </div>
            </EnrollSection>

            <EnrollSection
              id="sec-parent"
              icon="users"
              title="Parent / Guardian"
              subtitle="The family account is created from this and linked to the student."
            >
              <div className="form-grid">
                <div className="form-field">
                  <label>Full Name <span className="req">*</span></label>
                  <input value={parent.fullName} onChange={(e) => setParent({ ...parent, fullName: e.target.value })} placeholder="Full name" required />
                </div>
                <div className="form-field">
                  <label>Phone</label>
                  <input value={parent.phone} onChange={(e) => setParent({ ...parent, phone: e.target.value })} placeholder="Phone" />
                </div>
                <div className="form-field">
                  <label>Age</label>
                  <input type="number" min="18" max="100" value={parent.age} onChange={(e) => setParent({ ...parent, age: e.target.value })} placeholder="Age" />
                </div>
                <div className="form-field">
                  <label>Email</label>
                  <input type="email" value={parent.email} onChange={(e) => setParent({ ...parent, email: e.target.value })} placeholder="Email" />
                </div>
                <div className="form-field">
                  <label>Occupation (optional)</label>
                  <input value={parent.occupation} onChange={(e) => setParent({ ...parent, occupation: e.target.value })} placeholder="Occupation" />
                </div>
                <EnrollFile
                  label={`Fayda ID (optional · max ${MAX_DOC_MB} MB)`}
                  name="parentFayda"
                  accept="image/*,.pdf,.doc,.docx"
                  maxMb={MAX_DOC_MB}
                  file={parentFayda}
                  onPick={(_, f) => setParentFayda(f)}
                />
                <EnrollFile
                  label={`Parent Photo (optional · max ${MAX_PHOTO_MB} MB)`}
                  name="parentPhoto"
                  accept="image/*,.pdf,.doc,.docx"
                  maxMb={MAX_PHOTO_MB}
                  file={parentPhoto}
                  onPick={(_, f) => setParentPhoto(f)}
                />
              </div>
            </EnrollSection>

            <EnrollSection
              id="sec-grade"
              icon="grad"
              title="Grade, Section & Stream"
              subtitle="Where the student will be placed for the academic year."
            >
              <div className="form-grid">
                <div className="form-field">
                  <label>Grade (9–12)</label>
                  <select value={gradeForm.grade} onChange={(e) => setGradeForm({ ...gradeForm, grade: Number(e.target.value) })}>
                    {[9, 10, 11, 12].map(g => <option key={g} value={g}>{g}</option>)}
                  </select>
                </div>
                <div className="form-field">
                  <label>Section</label>
                  <input value={gradeForm.section} onChange={(e) => setGradeForm({ ...gradeForm, section: e.target.value })} placeholder="e.g. A" />
                </div>
                {showStream && (
                  <div className="form-field">
                    <label>Stream <span className="req">*</span></label>
                    <select value={gradeForm.stream} onChange={(e) => setGradeForm({ ...gradeForm, stream: e.target.value })}>
                      <option value="">Choose a stream</option>
                      <option value="Natural Science">Natural Science</option>
                      <option value="Social Science">Social Science</option>
                    </select>
                    <span className="text-muted" style={{ fontSize: 12 }}>
                      Natural Science or Social Science is required for Grade 11 and 12.
                    </span>
                  </div>
                )}
                <div className="form-field">
                  <label>Academic Year</label>
                  <input
                    value={registration.year?.name || ''}
                    readOnly
                    placeholder={registration.loading ? 'Loading...' : 'Set by the school'}
                    aria-readonly="true"
                  />
                  <span className="text-muted" style={{ fontSize: 12 }}>
                    {registration.year
                      ? 'This is the school’s current academic year. It is assigned by the server when you submit.'
                      : 'Registration is only available while the school has a current academic year.'}
                  </span>
                </div>
              </div>
            </EnrollSection>

            {payShown && (
              <EnrollSection
                id="sec-payment"
                icon="wallet"
                title={`Payment${paymentRequired ? ' (Required)' : ' (Optional)'}`}
                subtitle={paymentRequired
                  ? `This school requires a verified payment receipt to complete registration.${settings && settings.amount ? ` Amount: ${settings.amount} ${settings.currency || 'ETB'}.` : ''}`
                  : 'Only complete this step if your school requires payment. You can skip it otherwise.'}
                tag={paymentRequired
                  ? <span className="tag tag-red">Required</span>
                  : <span className="tag tag-amber">Optional</span>}
              >
                <div className="form-grid">
                  <div className="form-field">
                    <label>Payment Method</label>
                    <select value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
                      {PAY_METHODS.map(m => <option key={m} value={m}>{m}</option>)}
                    </select>
                  </div>
                  <div className="form-field">
                    <label>Reference (optional)</label>
                    <input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Receipt reference number" />
                  </div>
                  <div className="form-field">
                    <label>Amount Paid (optional)</label>
                    <input type="number" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Amount" />
                  </div>
                  <EnrollFile
                    label={`Receipt Image / PDF (max ${MAX_DOC_MB} MB)`}
                    name="receipt"
                    accept="image/*,.pdf"
                    maxMb={MAX_DOC_MB}
                    file={receiptFile}
                    onPick={(_, f) => setReceiptFile(f)}
                    wide
                    hint={paymentRequired ? 'Required to complete registration.' : 'Optional.'}
                  />
                </div>
                {needsText && (
                  <div className="form-field" style={{ marginTop: 14 }}>
                    <label>Receipt Text</label>
                    <textarea rows={4} value={rawText} onChange={(e) => setRawText(e.target.value)} placeholder="Paste the amount + reference text from the receipt" />
                  </div>
                )}
              </EnrollSection>
            )}

            <EnrollSection
              id="sec-review"
              icon="checkCircle"
              title="Review & Submit"
              subtitle="Check everything is right, then send your application to the school."
            >
              <div className="enroll-summary">
                <div className="enroll-summary-item">
                  <span>School</span>
                  <strong>{schools.find(s => s._id === schoolId)?.name || '—'}</strong>
                </div>
                <div className="enroll-summary-item">
                  <span>Student</span>
                  <strong>{student.fullName || '—'}</strong>
                </div>
                <div className="enroll-summary-item">
                  <span>Parent / Guardian</span>
                  <strong>{parent.fullName || '—'}</strong>
                </div>
                <div className="enroll-summary-item">
                  <span>Grade</span>
                  <strong>
                    Grade {gradeForm.grade}{gradeForm.grade > 10 ? ` · ${gradeForm.stream}` : ` · Section ${gradeForm.section}`}
                  </strong>
                </div>
                <div className="enroll-summary-item">
                  <span>Academic Year</span>
                  <strong>{registration.year?.name || 'Unavailable'}</strong>
                </div>
                {payShown && (
                  <div className="enroll-summary-item">
                    <span>Payment</span>
                    <strong>
                      {paid ? `Receipt attached${reference ? ` · ${reference}` : ''}` : paymentRequired ? 'Missing — required' : 'Optional / skipped'}
                    </strong>
                  </div>
                )}
              </div>
              {error && <div className="alert alert-error" role="alert" style={{ marginTop: 16 }}>{error}</div>}
              <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 18 }}>
                <button type="submit" className="btn btn-primary btn-lg" disabled={submitting || registration.loading || registrationBlocked}>
                  {submitting ? 'Submitting...' : needsText ? 'Verify & Submit' : 'Submit Registration'}
                </button>
              </div>
            </EnrollSection>

            <div className="enroll-actions">
              <span className="enroll-actions-note">
                {progress.done === progress.total
                  ? 'Ready to submit.'
                  : `${progress.total - progress.done} required field${progress.total - progress.done === 1 ? '' : 's'} left.`}
              </span>
              <Link to="/welcome" className="btn btn-ghost">Cancel</Link>
              <button type="submit" className="btn btn-primary" disabled={submitting}>
                {submitting ? 'Submitting...' : 'Submit Registration'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
    <SiteFooter variant="public" />
    </div>
  );
}
