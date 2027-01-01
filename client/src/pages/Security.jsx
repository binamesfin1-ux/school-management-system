import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import api, { fetchMe } from '../api';
import { useAuth } from '../context/AuthContext';
import BrandMark from '../components/BrandMark';
import Icon from '../components/Icon';
import SiteFooter from '../components/SiteFooter';
import './pages.css';
import './login.css';

function homeFor(session) {
  if (!session) return '/login';
  if (session.portal === 'student') return '/student/dashboard';
  if (session.portal === 'parent') return '/parent/dashboard';
  if (session.portal === 'applicant') return '/applicant';
  if (session.portal === 'superadmin') return '/superadmin/dashboard';
  if (session.role === 'homeroom_teacher' || session.role === 'subject_teacher') return '/teacher/dashboard';
  return '/admin/dashboard';
}

const EMPTY_QUESTIONS = [
  { question: '', answer: '' },
  { question: '', answer: '' },
  { question: '', answer: '' }
];

export default function Security() {
  const { session, setSession } = useAuth();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');

  const [username, setUsername] = useState('');
  const [usernamePassword, setUsernamePassword] = useState('');

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [recoveryPassword, setRecoveryPassword] = useState('');
  const [recovery, setRecovery] = useState(EMPTY_QUESTIONS);

  const load = async () => {
    setError('');
    try {
      const res = await api.get('/account/security');
      setData(res.data);
      setUsername(res.data.displayUsername || res.data.username || '');
      if (res.data.recovery?.questions?.length === 3) {
        setRecovery(res.data.recovery.questions.map((question) => ({ question, answer: '' })));
      }
    } catch (err) {
      if (err.response?.status === 401) navigate('/login', { replace: true });
      else setError(err.response?.data?.error || 'Could not load your account settings.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (key, fn) => {
    setBusy(key); setError(''); setNotice('');
    try {
      await fn();
    } catch (err) {
      setError(err.response?.data?.error || 'Something went wrong. Please try again.');
    } finally {
      setBusy('');
    }
  };

  const changeUsername = (e) => {
    e.preventDefault();
    run('username', async () => {
      await api.put('/account/username', { username: username.trim(), currentPassword: usernamePassword });
      setUsernamePassword('');
      const me = await fetchMe();
      if (me.data.loggedIn) setSession(me.data.session);
      setNotice('Your sign-in username has been updated.');
      await load();
    });
  };

  const changePassword = (e) => {
    e.preventDefault();
    run('password', async () => {
      await api.put('/account/password', { currentPassword, newPassword, confirmPassword });
      setCurrentPassword(''); setNewPassword(''); setConfirmPassword('');
      setNotice('Your password has been changed.');
    });
  };

  const saveRecovery = (e) => {
    e.preventDefault();
    run('recovery', async () => {
      if (new Set(recovery.map((r) => r.question)).size !== 3 || recovery.some((r) => !r.question)) {
        throw { response: { data: { error: 'Choose three different questions.' } } };
      }
      if (recovery.some((r) => r.answer.trim().length < 2)) {
        throw { response: { data: { error: 'Give an answer for every question.' } } };
      }
      await api.put('/account/recovery', { currentPassword: recoveryPassword, questions: recovery });
      setRecoveryPassword('');
      setNotice('Recovery questions saved. You can now reset your password without email.');
      await load();
    });
  };

  if (loading) {
    return <div className="container mt-5 text-center"><div className="spinner" aria-label="Loading" /></div>;
  }

  if (!data) {
    return (
      <div className="container mt-5">
        <div className="alert alert-error">{error || 'You need to sign in to manage your account.'}</div>
        <Link to="/login" className="btn btn-primary">Back to sign in</Link>
      </div>
    );
  }

  const options = data.availableQuestions || [];
  const isStudent = data.userType === 'student';

  return (
    <div className="public-route">
    <div className="page fade-in" style={{ width: '100%', maxWidth: 860, margin: '0 auto', paddingBottom: 48 }}>
      <div className="page-head" style={{ marginTop: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <BrandMark size={30} />
          <div>
            <h1 style={{ margin: 0, fontSize: 22 }}>Account security</h1>
            <p className="text-muted" style={{ margin: '3px 0 0', fontSize: 13 }}>
              Manage your sign-in name, password and recovery questions.
            </p>
          </div>
        </div>
        <Link to={homeFor(session)} className="btn btn-ghost btn-sm">← Back</Link>
      </div>

      {error && <div className="alert alert-error" style={{ marginBottom: 14 }}>{error}</div>}
      {notice && <div className="alert" style={{ marginBottom: 14 }}>{notice}</div>}

      <form className="glass panel" onSubmit={changeUsername} style={{ marginBottom: 16 }}>
        <h2 className="panel-title">Sign-in username</h2>
        <p className="panel-sub">
          {isStudent
            ? 'Your student ID always works. A username is an easier alternative you can choose.'
            : 'This is the name you type on the sign-in page.'}
        </p>
        {isStudent && (
          <div className="form-field" style={{ marginBottom: 12 }}>
            <label>Student ID (permanent)</label>
            <input value={data.studentId} disabled />
          </div>
        )}
        <div className="form-grid">
          <div className="form-field">
            <label htmlFor="security-username">Username</label>
            <input
              id="security-username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              required
            />
            <span className="field-help">3–40 letters, numbers, dots, underscores or hyphens.</span>
          </div>
          <div className="form-field">
            <label htmlFor="security-username-password">Current password</label>
            <input
              id="security-username-password"
              type="password"
              value={usernamePassword}
              onChange={(e) => setUsernamePassword(e.target.value)}
              autoComplete="current-password"
              required
            />
          </div>
        </div>
        <button className="btn btn-primary" style={{ marginTop: 14 }} disabled={busy === 'username'}>
          {busy === 'username' ? 'Saving…' : 'Save username'}
        </button>
      </form>

      <form className="glass panel" onSubmit={changePassword} style={{ marginBottom: 16 }}>
        <h2 className="panel-title">Password</h2>
        <p className="panel-sub">Use at least {data.passwordMinLength} characters and something you do not use elsewhere.</p>
        <div className="form-grid">
          <div className="form-field">
            <label htmlFor="security-current">Current password</label>
            <input id="security-current" type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} autoComplete="current-password" required />
          </div>
          <div className="form-field">
            <label htmlFor="security-new">New password</label>
            <input id="security-new" type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} autoComplete="new-password" minLength={data.passwordMinLength} required />
          </div>
          <div className="form-field">
            <label htmlFor="security-confirm">Confirm new password</label>
            <input id="security-confirm" type="password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} autoComplete="new-password" required />
          </div>
        </div>
        <button className="btn btn-primary" style={{ marginTop: 14 }} disabled={busy === 'password'}>
          {busy === 'password' ? 'Changing…' : 'Change password'}
        </button>
      </form>

      <form className="glass panel" onSubmit={saveRecovery}>
        <div className="panel-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Icon name="shield" size={17} /> Recovery questions
        </div>
        <p className="panel-sub">
          {data.recovery.configured
            ? 'Answer all three again to replace the questions currently saved.'
            : 'Set three questions so you can reset your password from the sign-in page even if you cannot receive email.'}
        </p>
        {recovery.map((row, index) => (
          <div key={index} style={{ display: 'grid', gap: 8, marginBottom: 14 }}>
            <div className="form-field">
              <label htmlFor={`recovery-q-${index}`}>Question {index + 1}</label>
              <select
                id={`recovery-q-${index}`}
                value={row.question}
                onChange={(e) => {
                  const next = [...recovery];
                  next[index] = { ...next[index], question: e.target.value };
                  setRecovery(next);
                }}
                required
              >
                <option value="">Choose a question…</option>
                {options.map((q) => (
                  <option key={q} value={q} disabled={recovery.some((r, i) => i !== index && r.question === q)}>{q}</option>
                ))}
              </select>
            </div>
            <div className="form-field">
              <label htmlFor={`recovery-a-${index}`}>Your answer</label>
              <input
                id={`recovery-a-${index}`}
                value={row.answer}
                onChange={(e) => {
                  const next = [...recovery];
                  next[index] = { ...next[index], answer: e.target.value };
                  setRecovery(next);
                }}
                autoComplete="off"
                required
              />
            </div>
          </div>
        ))}
        <div className="form-field" style={{ maxWidth: 320 }}>
          <label htmlFor="recovery-password">Current password</label>
          <input
            id="recovery-password"
            type="password"
            value={recoveryPassword}
            onChange={(e) => setRecoveryPassword(e.target.value)}
            autoComplete="current-password"
            required
          />
          <span className="field-help">Required so someone with an open session cannot lock you out.</span>
        </div>
        <button className="btn btn-primary" style={{ marginTop: 14 }} disabled={busy === 'recovery'}>
          {busy === 'recovery' ? 'Saving…' : 'Save recovery questions'}
        </button>
      </form>
    </div>
    <SiteFooter variant="public" />
    </div>
  );
}
