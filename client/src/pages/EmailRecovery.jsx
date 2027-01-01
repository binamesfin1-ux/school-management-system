import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../api';
import Icon from '../components/Icon';
import './ForgotPassword.css';

const OTP_LENGTH = 6;
const OTP_TTL_SECONDS = 10 * 60;
const EMPTY_DIGITS = ['', '', '', '', '', ''];

// Geometry for the verified-code animation: six boxes on a circle, opposite
// boxes joined by thin lines (0-3, 1-4, 2-5), plus the circle and hexagon ring.
const ORBIT_STAGE = 208;
const ORBIT_CENTER = ORBIT_STAGE / 2;
const ORBIT_RADIUS = 72;
const ORBIT_POINTS = Array.from({ length: OTP_LENGTH }, (_, index) => {
  const angle = (Math.PI * 2 * index) / OTP_LENGTH - Math.PI / 2;
  return {
    x: ORBIT_CENTER + Math.cos(angle) * ORBIT_RADIUS,
    y: ORBIT_CENTER + Math.sin(angle) * ORBIT_RADIUS
  };
});
const ORBIT_POLYGON = ORBIT_POINTS.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(' ');
const ORBIT_LINKS = [[0, 3], [1, 4], [2, 5]];

function StepHead({ step, title, children }) {
  return (
    <div className="rc-step-head">
      <span className="rc-step-kicker">Step {step} of 3</span>
      <h2>{title}</h2>
      {children && <p>{children}</p>}
    </div>
  );
}

function VerifiedOrbit({ digits }) {
  return (
    <div
      className="rc-orbit"
      role="img"
      aria-label="Six code boxes arranged in a circle, linked by lines and opposite-box connections, revolving to show success"
    >
      <div className="rc-orbit-stage" aria-hidden="true">
        <div className="rc-orbit-rotor">
          <svg className="rc-orbit-lines" viewBox={`0 0 ${ORBIT_STAGE} ${ORBIT_STAGE}`} focusable="false">
            <circle cx={ORBIT_CENTER} cy={ORBIT_CENTER} r={ORBIT_RADIUS} className="rc-orbit-ring" />
            <polygon points={ORBIT_POLYGON} className="rc-orbit-ring rc-orbit-hex" />
            {ORBIT_LINKS.map(([from, to]) => (
              <line
                key={`${from}-${to}`}
                x1={ORBIT_POINTS[from].x}
                y1={ORBIT_POINTS[from].y}
                x2={ORBIT_POINTS[to].x}
                y2={ORBIT_POINTS[to].y}
                className="rc-orbit-link"
              />
            ))}
          </svg>
          {ORBIT_POINTS.map((point, index) => (
            <span
              key={index}
              className="rc-orbit-node"
              style={{ left: `${point.x}px`, top: `${point.y}px` }}
            >
              <span>{digits[index] || '•'}</span>
            </span>
          ))}
        </div>
        <span className="rc-orbit-core">
          <Icon name="check" size={28} />
        </span>
      </div>
    </div>
  );
}

export default function EmailRecovery({ schools = [], platform }) {
  const [schoolId, setSchoolId] = useState('');
  const [method, setMethod] = useState('username');
  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('');

  const [step, setStep] = useState('locate'); // locate | otp | reset | done
  const [locating, setLocating] = useState(false);
  const [formError, setFormError] = useState('');

  const [challengeToken, setChallengeToken] = useState('');
  const [emailHints, setEmailHints] = useState([]);
  const [expiresAt, setExpiresAt] = useState('');
  const [resendAt, setResendAt] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const [otpDigits, setOtpDigits] = useState(EMPTY_DIGITS);
  const [checking, setChecking] = useState(false);
  const [otpError, setOtpError] = useState('');
  const [resendNotice, setResendNotice] = useState('');
  const [attemptsRemaining, setAttemptsRemaining] = useState(null);
  const [locked, setLocked] = useState(false);
  const [shakeNonce, setShakeNonce] = useState(0);
  const [verified, setVerified] = useState(false);
  const [recovered, setRecovered] = useState(null);
  const [resetToken, setResetToken] = useState('');

  const [resending, setResending] = useState(false);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [resetError, setResetError] = useState('');
  const [saving, setSaving] = useState(false);

  const otpRefs = useRef([]);
  const checkingRef = useRef(false);

  const effectiveSchoolId = schoolId || (schools.length === 1 ? schools[0]._id : '');

  // The live countdown only needs to run while the code entry screen is open.
  useEffect(() => {
    if (step !== 'otp' || verified) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [step, verified]);

  // Put the caret in the first digit box when the code screen opens.
  useEffect(() => {
    if (step !== 'otp' || verified) return undefined;
    const timer = setTimeout(() => otpRefs.current[0]?.focus(), 40);
    return () => clearTimeout(timer);
  }, [step, verified]);

  const secondsLeft = expiresAt
    ? Math.max(0, Math.ceil((new Date(expiresAt).getTime() - now) / 1000))
    : 0;
  const expired = Boolean(expiresAt) && secondsLeft <= 0;
  const resendSeconds = resendAt
    ? Math.max(0, Math.ceil((new Date(resendAt).getTime() - now) / 1000))
    : 0;
  const timerMinutes = Math.floor(secondsLeft / 60).toString().padStart(2, '0');
  const timerSeconds = (secondsLeft % 60).toString().padStart(2, '0');

  function resetChallengeState() {
    setChallengeToken('');
    setEmailHints([]);
    setExpiresAt('');
    setResendAt('');
    setOtpDigits(EMPTY_DIGITS);
    setOtpError('');
    setResendNotice('');
    setAttemptsRemaining(null);
    setLocked(false);
    setShakeNonce(0);
    setVerified(false);
    setRecovered(null);
    setResetToken('');
    setPassword('');
    setConfirm('');
    setResetError('');
    setResendNotice('');
  }

  function startOver() {
    resetChallengeState();
    setStep('locate');
    setFormError('');
    setOtpError('');
  }

  async function submitLocate(e) {
    e.preventDefault();
    if (locating) return;
    setFormError('');
    setLocating(true);
    try {
      const payload = { schoolId: effectiveSchoolId };
      if (method === 'username') payload.username = username.trim();
      else payload.fullName = fullName.trim();
      const res = await api.post('/auth/recovery/email/start', payload);
      resetChallengeState();
      setChallengeToken(res.data.challengeToken || '');
      setEmailHints(Array.isArray(res.data.emailHints) ? res.data.emailHints : []);
      setExpiresAt(res.data.expiresAt || '');
      setResendAt(res.data.resendAvailableAt || '');
      setNow(Date.now());
      setStep('otp');
    } catch (err) {
      setFormError(err.response?.data?.error || 'Could not find that account right now. Please try again.');
    } finally {
      setLocating(false);
    }
  }

  async function resendCode() {
    if (resending || checking || locked || !challengeToken) return;
    setResending(true);
    setOtpError('');
    setResendNotice('');
    try {
      const res = await api.post('/auth/recovery/email/resend', { challengeToken });
      setExpiresAt(res.data.expiresAt || '');
      setResendAt(res.data.resendAvailableAt || '');
      if (Array.isArray(res.data.emailHints)) setEmailHints(res.data.emailHints);
      setOtpDigits(EMPTY_DIGITS);
      setAttemptsRemaining(null);
      setLocked(false);
      setShakeNonce(0);
      setNow(Date.now());
      setResendNotice(res.data.message || 'A new 6-digit code is on its way.');
      setTimeout(() => otpRefs.current[0]?.focus(), 40);
    } catch (err) {
      const data = err.response?.data || {};
      if (data.code === 'resend_cooldown' && typeof data.retryAfter === 'number') {
        setResendAt(Date.now() + data.retryAfter * 1000);
        setOtpError(data.error || 'Please wait before requesting another code.');
      } else if (data.code === 'too_many_resends' || data.code === 'otp_expired') {
        setLocked(true);
        setOtpError(data.error || 'This recovery session has ended. Start again.');
      } else {
        setOtpError(data.error || 'Could not resend the code. Please try again.');
      }
    } finally {
      setResending(false);
    }
  }

  async function submitOtp(code) {
    if (checkingRef.current || locked || verified) return;
    if (code.length !== OTP_LENGTH) {
      setOtpError(`Enter all ${OTP_LENGTH} digits from the email.`);
      return;
    }
    checkingRef.current = true;
    setChecking(true);
    setOtpError('');
    setResendNotice('');
    try {
      const res = await api.post('/auth/recovery/email/verify', { challengeToken, otp: code });
      setVerified(true);
      setRecovered({
        username: res.data.username || '',
        studentId: res.data.studentId || '',
        displayName: res.data.displayName || '',
        userType: res.data.userType || ''
      });
      setResetToken(res.data.resetToken || '');
    } catch (err) {
      const data = err.response?.data || {};
      setOtpError(data.error || "That code isn't correct. Check the email and try again.");
      if (typeof data.attemptsRemaining === 'number') setAttemptsRemaining(data.attemptsRemaining);
      if (data.code === 'too_many_attempts' || data.code === 'otp_already_used' || data.code === 'otp_expired') {
        if (data.code !== 'otp_expired') setLocked(true);
      }
      // Wrong code: the boxes stay as a plain row (no circle, no success
      // animation), shake once, clear, and ask for the code again.
      setOtpDigits(EMPTY_DIGITS);
      setShakeNonce((value) => value + 1);
      setTimeout(() => otpRefs.current[0]?.focus(), 0);
    } finally {
      checkingRef.current = false;
      setChecking(false);
    }
  }

  function applyDigits(raw, startIndex = 0) {
    const clean = String(raw || '').replace(/\D/g, '').slice(0, OTP_LENGTH);
    if (!clean) return;
    const next = [...otpDigits];
    for (let index = 0; index < clean.length && startIndex + index < OTP_LENGTH; index += 1) {
      next[startIndex + index] = clean[index];
    }
    setOtpDigits(next);
    setOtpError('');
    const focusIndex = Math.min(OTP_LENGTH - 1, startIndex + clean.length);
    setTimeout(() => otpRefs.current[focusIndex]?.focus(), 0);
    if (next.every(Boolean)) submitOtp(next.join(''));
  }

  function handleDigitChange(index, raw) {
    const clean = String(raw || '').replace(/\D/g, '');
    if (!clean) {
      const next = [...otpDigits];
      next[index] = '';
      setOtpDigits(next);
      setOtpError('');
      return;
    }
    if (clean.length > 1) {
      applyDigits(clean, index);
      return;
    }
    const next = [...otpDigits];
    next[index] = clean;
    setOtpDigits(next);
    setOtpError('');
    if (index < OTP_LENGTH - 1) otpRefs.current[index + 1]?.focus();
    if (next.every(Boolean)) submitOtp(next.join(''));
  }

  function handleDigitKeyDown(index, event) {
    if (event.key === 'Backspace' && !otpDigits[index] && index > 0) {
      event.preventDefault();
      const next = [...otpDigits];
      next[index - 1] = '';
      setOtpDigits(next);
      otpRefs.current[index - 1]?.focus();
      return;
    }
    if (event.key === 'ArrowLeft' && index > 0) {
      event.preventDefault();
      otpRefs.current[index - 1]?.focus();
      return;
    }
    if (event.key === 'ArrowRight' && index < OTP_LENGTH - 1) {
      event.preventDefault();
      otpRefs.current[index + 1]?.focus();
    }
  }

  function goToReset() {
    setStep('reset');
    setPassword('');
    setConfirm('');
    setResetError('');
  }

  async function submitNewPassword(e) {
    e.preventDefault();
    if (saving) return;
    setResetError('');
    if (password !== confirm) {
      setResetError('The two passwords do not match.');
      return;
    }
    if (password.length < 8) {
      setResetError('Choose a password of at least 8 characters.');
      return;
    }
    setSaving(true);
    try {
      await api.post('/auth/recovery/reset', { resetToken, password, confirmPassword: confirm });
      setStep('done');
    } catch (err) {
      setResetError(err.response?.data?.error || 'Could not reset your password. Please start again.');
    } finally {
      setSaving(false);
    }
  }

  if (step === 'done') {
    return (
      <div className="rc-done" role="status" aria-live="polite">
        <span className="rc-done-icon"><Icon name="checkCircle" size={34} /></span>
        <h2>Password updated</h2>
        <p>
          Your password for <strong>{recovered?.username || 'your account'}</strong> is ready.
          Sign in with your username and new password.
        </p>
        <Link to="/login" className="btn btn-primary btn-block">Go to sign in</Link>
      </div>
    );
  }

  if (step === 'reset') {
    return (
      <form className="rc-form" onSubmit={submitNewPassword}>
        <StepHead step={3} title="Choose a new password">
          Your identity is confirmed. Set a new password for the account shown below.
        </StepHead>
        <div className="rc-identity">
          <span className="rc-identity-kicker"><Icon name="checkCircle" size={13} /> Code verified</span>
          <strong>{recovered?.username}</strong>
          {recovered?.studentId && recovered.studentId !== recovered.username ? (
            <small>Student ID: {recovered.studentId}</small>
          ) : null}
        </div>
        <div>
          <label className="lb" htmlFor="rc-new-password">New password</label>
          <input
            id="rc-new-password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
            placeholder="At least 8 characters"
            autoFocus
            required
          />
        </div>
        <div>
          <label className="lb" htmlFor="rc-confirm-password">Confirm password</label>
          <input
            id="rc-confirm-password"
            type="password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            autoComplete="new-password"
            placeholder="Repeat the new password"
            required
          />
        </div>
        {resetError && (
          <div className="rc-alert is-error" role="alert">
            <Icon name="alert" size={15} />
            <span>{resetError}</span>
          </div>
        )}
        <button className="btn btn-primary btn-block rc-primary-btn" disabled={saving}>
          {saving ? 'Updating password…' : 'Update password'}
        </button>
        <button type="button" className="rc-link-btn rc-center" onClick={startOver}>
          Start over
        </button>
      </form>
    );
  }

  if (step === 'otp' && verified) {
    return (
      <div className="rc-verified-wrap">
        <div className="rc-verified-copy" role="status" aria-live="polite">
          <span className="rc-verified-kicker">Identity verified</span>
          <strong className="rc-success-word">Success</strong>
          <p>The code matched. Choose a new password to finish recovering your account.</p>
        </div>
        <VerifiedOrbit digits={otpDigits} />
        <div className="rc-recovered">
          <span className="rc-recovered-label">Your username</span>
          <strong>{recovered?.username}</strong>
          {recovered?.studentId && recovered.studentId !== recovered.username ? (
            <small>Student ID: {recovered.studentId}</small>
          ) : null}
          {recovered?.displayName ? <small>{recovered.displayName}</small> : null}
        </div>
        <button
          type="button"
          className="btn btn-primary btn-block rc-primary-btn"
          onClick={goToReset}
          autoFocus
        >
          Choose a new password →
        </button>
      </div>
    );
  }

  if (step === 'otp') {
    return (
      <div className="rc-otp-panel">
        <StepHead step={2} title="Check your email">
          Enter the six-digit code we emailed to confirm the account is yours.
        </StepHead>
        <div className="rc-alert is-info">
          <Icon name="mail" size={15} />
          <div>
            {emailHints.length === 0 && (
              <span>If those details match an account with an email on file, a 6-digit code is on its way.</span>
            )}
            {emailHints.length === 1 && (
              <span>We sent a 6-digit code to <strong>{emailHints[0]}</strong>.</span>
            )}
            {emailHints.length > 1 && (
              <span>
                We sent a 6-digit code to each matching email on file: <strong>{emailHints.join(', ')}</strong>.
              </span>
            )}
          </div>
        </div>

        <div className="rc-timer-row">
          <span className={`rc-timer ${expired ? 'is-expired' : ''}`}>
            <Icon name="clock" size={13} />
            {expired ? 'Code expired — send a new code' : `Code expires in ${timerMinutes}:${timerSeconds}`}
          </span>
          <span className="rc-attempts">
            {typeof attemptsRemaining === 'number'
              ? `${attemptsRemaining} attempt${attemptsRemaining === 1 ? '' : 's'} left`
              : `${OTP_LENGTH}-digit code`}
          </span>
        </div>
        <div className="rc-timer-bar" aria-hidden="true">
          <span style={{ width: `${Math.max(0, Math.min(100, (secondsLeft / OTP_TTL_SECONDS) * 100))}%` }} />
        </div>

        <form
          className="rc-form rc-otp-form"
          onSubmit={(e) => {
            e.preventDefault();
            submitOtp(otpDigits.join(''));
          }}
        >
          <div
            key={shakeNonce}
            className={`rc-otp-boxes ${shakeNonce > 0 ? 'is-shaking' : ''}`}
            role="group"
            aria-label={`${OTP_LENGTH}-digit verification code`}
          >
            {otpDigits.map((digit, index) => (
              <input
                key={index}
                ref={(el) => { otpRefs.current[index] = el; }}
                className={`rc-otp-box ${digit ? 'is-filled' : ''}`}
                type="text"
                inputMode="numeric"
                autoComplete={index === 0 ? 'one-time-code' : 'off'}
                pattern="[0-9]*"
                maxLength={OTP_LENGTH}
                value={digit}
                aria-label={`Digit ${index + 1} of ${OTP_LENGTH}`}
                disabled={locked || checking}
                onChange={(e) => handleDigitChange(index, e.target.value)}
                onKeyDown={(e) => handleDigitKeyDown(index, e)}
                onPaste={(e) => {
                  e.preventDefault();
                  applyDigits(e.clipboardData.getData('text'), index);
                }}
                onFocus={(e) => e.target.select()}
                onClick={(e) => e.target.select()}
              />
            ))}
          </div>

          {otpError && (
            <div className="rc-alert is-error" role="alert">
              <Icon name="alert" size={15} />
              <span>{otpError}</span>
            </div>
          )}
          {resendNotice && !otpError && (
            <div className="rc-alert is-success" role="status">
              <Icon name="checkCircle" size={15} />
              <span>{resendNotice}</span>
            </div>
          )}

          <button
            type="submit"
            className="btn btn-primary btn-block rc-primary-btn"
            disabled={checking || locked || otpDigits.some((digit) => !digit)}
          >
            {checking ? 'Checking code…' : 'Verify code'}
          </button>
        </form>

        <div className="rc-resend-row">
          <button
            type="button"
            className="rc-link-btn"
            onClick={resendCode}
            disabled={resending || checking || locked || resendSeconds > 0}
          >
            <Icon name="refresh" size={13} />
            {resending
              ? 'Sending new code…'
              : resendSeconds > 0
                ? `Resend in ${resendSeconds}s`
                : 'Resend code'}
          </button>
          <button type="button" className="rc-link-btn rc-link-muted" onClick={startOver}>
            Start over
          </button>
        </div>
        <p className="rc-privacy">
          <Icon name="shield" size={13} />
          Never share this code. EduOS staff will never ask you for it.
        </p>
      </div>
    );
  }

  return (
    <form className="rc-form" onSubmit={submitLocate}>
      <StepHead step={1} title="Find your account">
        Know your username? Use it. Forgot your username or student ID? Enter your full name
        and we will locate the account and email a code to the address on file.
      </StepHead>
      <div>
        <label className="lb" htmlFor="rc-school">School</label>
        <select
          id="rc-school"
          value={effectiveSchoolId}
          onChange={(e) => setSchoolId(e.target.value)}
          required
        >
          <option value="">Choose your school…</option>
          {schools.map((school) => (
            <option key={school._id} value={school._id}>{school.name}</option>
          ))}
          <option value={platform}>Platform owner</option>
        </select>
      </div>

      <div>
        <span className="lb">How would you like to find your account?</span>
        <div className="rc-seg" role="group" aria-label="Find my account by">
          <button
            type="button"
            className={method === 'username' ? 'is-active' : ''}
            aria-pressed={method === 'username'}
            onClick={() => { setMethod('username'); setFormError(''); }}
          >
            I know my username
          </button>
          <button
            type="button"
            className={method === 'name' ? 'is-active' : ''}
            aria-pressed={method === 'name'}
            onClick={() => { setMethod('name'); setFormError(''); }}
          >
            I forgot my username
          </button>
        </div>
      </div>

      {method === 'username' ? (
        <div>
          <label className="lb" htmlFor="rc-username">Username or student ID</label>
          <input
            id="rc-username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            placeholder="e.g. STU1001 or your username"
            autoFocus
            required
          />
          <p className="login-hint">Students can enter their student ID or chosen login username.</p>
        </div>
      ) : (
        <div>
          <label className="lb" htmlFor="rc-fullname">Full name</label>
          <input
            id="rc-fullname"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            autoComplete="name"
            placeholder="e.g. Meron Ejigu"
            autoFocus
            required
          />
          <p className="login-hint">
            Enter your full name as the school recorded it. We will locate matching accounts
            and email the code to the address on file.
          </p>
        </div>
      )}

      {formError && (
        <div className="rc-alert is-error" role="alert">
          <Icon name="alert" size={15} />
          <span>{formError}</span>
        </div>
      )}

      <button type="submit" className="btn btn-primary btn-block rc-primary-btn" disabled={locating || !effectiveSchoolId}>
        {locating ? 'Finding your account…' : 'Send verification code'}
      </button>
      <p className="rc-privacy">
        <Icon name="shield" size={13} />
        Codes go only to the email already on record — you never type an address here.
      </p>
    </form>
  );
}
