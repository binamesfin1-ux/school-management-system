import { useState, useEffect, useMemo, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import api, { assetUrl } from '../api';
import { useAuth } from '../context/AuthContext';
import BrandMark from '../components/BrandMark';
import Icon from '../components/Icon';
import SiteFooter from '../components/SiteFooter';
import { staffLanding } from '../components/RootRedirect';
import { canOpenExamShellConfig, openExamShellConfig } from '../utils/examShell';
import './login.css';

// The platform owner is not school-scoped. This is the sentinel the API uses to
// mean "no school", so the same form can serve every role without a second
// page and without the owner having to pick a school from a list.
const PLATFORM = '__superadmin__';

export default function UnifiedLogin() {
  const [schools, setSchools] = useState([]);
  const [schoolsLoading, setSchoolsLoading] = useState(true);
  const [schoolQuery, setSchoolQuery] = useState('');
  const [schoolOpen, setSchoolOpen] = useState(false);
  const [schoolActive, setSchoolActive] = useState(-1);
  const [form, setForm] = useState({ schoolId: PLATFORM, username: '', password: '' });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [showRequest, setShowRequest] = useState(false);
  const [reqForm, setReqForm] = useState({ schoolName: '', contactName: '', contactEmail: '', region: '', adminUsername: '', adminFullName: '', adminPassword: '', message: '' });
  const [reqMsg, setReqMsg] = useState('');
  const [reqErr, setReqErr] = useState('');
  const [reqLoading, setReqLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showReqPassword, setShowReqPassword] = useState(false);
  const { session, setSession } = useAuth();
  const navigate = useNavigate();
  const schoolBoxRef = useRef(null);

  const isPlatform = form.schoolId === PLATFORM;

  useEffect(() => {
    if (session) {
      if (session.portal === 'admin') {
        navigate(staffLanding(session));
      }
      else if (session.portal === 'student') {
        if (session.resumeExamId) navigate(`/student/exam-session/${session.resumeExamId}`);
        else if (session.is_suspended) navigate('/student/suspended');
        else navigate(session.must_change_password ? '/student/change-password' : '/student/dashboard');
      }
      else if (session.portal === 'parent') navigate(session.must_change_password ? '/parent/change-password' : '/parent/dashboard');
      else if (session.portal === 'applicant') navigate('/applicant');
      else if (session.portal === 'superadmin') navigate(session.must_change_password ? '/superadmin/change-password' : '/superadmin/dashboard');
      return;
    }
    // No school is pre-selected: defaulting to the first school in the list
    // signed people in as nobody in particular and was the most common reason
    // for "my password is correct but it will not let me in".
    api.get('/auth/schools').then(res => {
      setSchools(res.data.schools || []);
    }).catch(() => {}).finally(() => setSchoolsLoading(false));
  }, []);

  const schoolOptions = useMemo(() => {
    const q = schoolQuery.trim().toLowerCase();
    const matches = q ? schools.filter(s => s.name.toLowerCase().includes(q)) : schools;
    const platform = { id: PLATFORM, name: 'EduOS Platform', meta: 'Platform owner', logo: '', platform: true };
    const showPlatform = !q || 'eduos platform owner'.includes(q);
    return [
      ...(showPlatform ? [platform] : []),
      ...matches.map(s => ({ id: s._id, name: s.name, meta: '', logo: s.logo || '', platform: false }))
    ];
  }, [schools, schoolQuery]);

  // Heads the card with the school's own logo once one is selected, so people
  // can see they picked the right school before typing anything.
  const selectedSchool = isPlatform ? null : schools.find(s => s._id === form.schoolId);
  const schoolDisplayValue = schoolOpen
    ? schoolQuery
    : (selectedSchool?.name || 'EduOS Platform');

  useEffect(() => {
    if (!schoolOpen) return undefined;
    const closeOnOutsidePress = (event) => {
      if (!schoolBoxRef.current?.contains(event.target)) {
        setSchoolOpen(false);
        setSchoolQuery('');
        setSchoolActive(-1);
      }
    };
    document.addEventListener('pointerdown', closeOnOutsidePress);
    return () => document.removeEventListener('pointerdown', closeOnOutsidePress);
  }, [schoolOpen]);

  useEffect(() => {
    if (!schoolOpen || schoolActive < 0) return;
    document.getElementById(`login-school-option-${schoolActive}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [schoolOpen, schoolActive]);

  const closeSchoolMenu = () => {
    setSchoolOpen(false);
    setSchoolQuery('');
    setSchoolActive(-1);
  };

  const chooseSchool = (option) => {
    if (!option) return;
    setForm(prev => ({ ...prev, schoolId: option.id }));
    closeSchoolMenu();
    setError('');
  };

  const openSchoolMenu = () => {
    if (schoolOpen) return;
    setSchoolOpen(true);
    setSchoolQuery('');
    setSchoolActive(schoolOptions.findIndex(option => option.id === form.schoolId));
  };

  const handleSchoolKeyDown = (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!schoolOpen) {
        setSchoolOpen(true);
        setSchoolQuery('');
        setSchoolActive(schoolOptions.length ? 0 : -1);
        return;
      }
      setSchoolActive(prev => Math.min((prev < 0 ? -1 : prev) + 1, schoolOptions.length - 1));
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!schoolOpen) {
        setSchoolOpen(true);
        setSchoolQuery('');
        setSchoolActive(schoolOptions.length - 1);
        return;
      }
      setSchoolActive(prev => Math.max(prev - 1, 0));
      return;
    }
    if (event.key === 'Enter' && schoolOpen) {
      event.preventDefault();
      const option = schoolOptions[schoolActive]
        || (schoolQuery.trim() ? schoolOptions.find(item => !item.platform) : null);
      if (option) chooseSchool(option);
      return;
    }
    if (event.key === 'Escape') {
      closeSchoolMenu();
      return;
    }
    if (event.key === 'Tab') closeSchoolMenu();
  };

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (!form.username.trim() || !form.password) {
      setError('Enter your username and password.');
      return;
    }
    setLoading(true);
    try {
      const res = await api.post('/auth/login', {
        // The platform owner sends the sentinel; everyone else sends a real
        // school id, so the server never has to guess which one they meant.
        schoolId: isPlatform ? '' : form.schoolId,
        username: form.username.trim(),
        password: form.password
      });
      const portal = res.data.portal;
      if (res.data.token) localStorage.setItem('token', res.data.token);

      if (portal === 'admin') {
        setSession({ portal: 'admin', ...res.data.admin, school_suspended: false });
        // The server owns this: a registrar lands on admissions, a home-room
        // teacher on their class, academics on their own dashboard.
        navigate(res.data.redirect || '/admin/dashboard');
      } else if (portal === 'student') {
        setSession({ portal: 'student', school_id: res.data.student.school_id, student_id: res.data.student.student_id, first_name: res.data.student.first_name, last_name: res.data.student.last_name, must_change_password: res.data.must_change_password, is_suspended: false, school_logo: res.data.student.school_logo || '', resumeExamId: res.data.resumeExamId });
        if (res.data.resumeExamId) navigate(`/student/exam-session/${res.data.resumeExamId}`);
        else navigate(res.data.must_change_password ? '/student/change-password' : '/student/dashboard');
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
      } else if (portal === 'applicant') {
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
      } else {
        setSession({ portal: 'superadmin', ...res.data });
        navigate(res.data.must_change_password ? '/superadmin/change-password' : '/superadmin/dashboard');
      }
    } catch (err) {
      const data = err.response?.data || {};
      if (data.suspended) {
        setSession({ portal: 'student', school_id: form.schoolId, student_id: form.username, is_suspended: true });
        navigate('/student/suspended');
        return;
      }
      if (data.schoolSuspended) {
        setError(data.reason || 'This school is currently suspended. Please contact your school administrator.');
        setLoading(false);
        return;
      }
      setError(data.error || 'Sign in failed. Check your school, username and password, then try again.');
      // The most common mistake on this form: the school is still on the
      // platform option while a school account is being used. Say so, instead
      // of leaving them to guess why "correct" credentials fail.
      if (isPlatform && !data.error && !data.suspended && !data.schoolSuspended) {
        setError('Sign in failed. If this is a school account (director, staff, student or parent), select your school above first.');
      }
    } finally {
      setLoading(false);
    }
  };

  const submitSchoolRequest = async (e) => {
    e.preventDefault();
    setReqErr(''); setReqMsg(''); setReqLoading(true);
    try {
      await api.post('/auth/school-request', reqForm);
      setReqMsg('Your request has been submitted. The platform owner will review it and approve your school.');
      setShowRequest(false);
      setTimeout(() => { setReqMsg(''); }, 8000);
    } catch (err) {
      setReqErr(err.response?.data?.error || 'Failed to submit request.');
    }
    setReqLoading(false);
  };

  const inp = (setter) => ({ onChange: (e) => setter(e.target.value) });

  return (
    <div className="auth-frame">
    <main className={`auth-page${showRequest ? ' is-request' : ''}`}>
      <span className="auth-glow auth-glow-a" aria-hidden="true" />
      <span className="auth-glow auth-glow-b" aria-hidden="true" />

      <div className="auth-shell">
        <aside className="auth-brand">
          <div className="auth-brand-top">
            <span className="auth-brand-mark"><BrandMark size={28} /></span>
            <span className="auth-brand-id">
              <strong>EduOS One</strong>
              <span>School platform</span>
            </span>
          </div>

          <div className="auth-brand-copy">
            <span className="auth-kicker"><span className="auth-kicker-dot" /> Welcome back</span>
            <h1>Your school,{' '}<br /><span>beautifully connected.</span></h1>
            <p>One secure workspace for every role.</p>
          </div>

          <div className="auth-brand-chips">
            <span><Icon name="shield" size={14} /> Secure</span>
            <span><Icon name="users" size={14} /> All roles</span>
            <span><Icon name="sparkles" size={14} /> Unified</span>
          </div>

          <Link to="/welcome" className="auth-home"><Icon name="chevronLeft" size={14} /> Back to home</Link>
        </aside>

        <section className={`auth-panel${showRequest ? ' auth-panel-request' : ''}`} aria-labelledby="auth-title">
          {showRequest ? (
            <form className="auth-request" onSubmit={submitSchoolRequest}>
              <button
                type="button"
                className="auth-request-back"
                onClick={() => { setShowRequest(false); setReqErr(''); }}
              >
                <Icon name="chevronLeft" size={14} /> Back to sign in
              </button>

              <header className="auth-request-head">
                <span className="auth-request-icon"><Icon name="building" size={22} /></span>
                <div>
                  <p className="auth-eyebrow">New school</p>
                  <h2 id="auth-title">Request access</h2>
                  <p className="auth-request-sub">Bring your school onto EduOS. Submit the details below and the platform owner will review your request.</p>
                </div>
              </header>

              <div className="auth-request-section">
                <div className="auth-request-section-head">
                  <span className="auth-request-step">01</span>
                  <h3>School details</h3>
                </div>

                <div className="auth-field">
                  <label htmlFor="req-school-name">School name<span className="auth-required">*</span></label>
                  <div className="auth-control">
                    <Icon name="building" size={16} />
                    <input
                      id="req-school-name"
                      placeholder="e.g. Bluebell Academy"
                      value={reqForm.schoolName}
                      {...inp(v => setReqForm({ ...reqForm, schoolName: v }))}
                      required
                    />
                  </div>
                </div>

                <div className="auth-request-grid">
                  <div className="auth-field">
                    <label htmlFor="req-region">Region or city</label>
                    <div className="auth-control">
                      <Icon name="map" size={16} />
                      <input id="req-region" placeholder="e.g. Addis Ababa" value={reqForm.region} {...inp(v => setReqForm({ ...reqForm, region: v }))} />
                    </div>
                  </div>
                  <div className="auth-field">
                    <label htmlFor="req-contact-name">Contact name</label>
                    <div className="auth-control">
                      <Icon name="user" size={16} />
                      <input id="req-contact-name" placeholder="Director or principal" value={reqForm.contactName} {...inp(v => setReqForm({ ...reqForm, contactName: v }))} />
                    </div>
                  </div>
                </div>

                <div className="auth-field">
                  <label htmlFor="req-contact-email">Contact email</label>
                  <div className="auth-control">
                    <Icon name="mail" size={16} />
                    <input id="req-contact-email" type="email" placeholder="name@school.edu" value={reqForm.contactEmail} {...inp(v => setReqForm({ ...reqForm, contactEmail: v }))} />
                  </div>
                  <p className="auth-request-hint">We&apos;ll only use this to reach you about this request.</p>
                </div>
              </div>

              <div className="auth-request-section">
                <div className="auth-request-section-head">
                  <span className="auth-request-step">02</span>
                  <h3>Director account</h3>
                </div>

                <div className="auth-request-grid">
                  <div className="auth-field">
                    <label htmlFor="req-admin-name">Full name<span className="auth-required">*</span></label>
                    <div className="auth-control">
                      <Icon name="user" size={16} />
                      <input id="req-admin-name" placeholder="Full name" value={reqForm.adminFullName} {...inp(v => setReqForm({ ...reqForm, adminFullName: v }))} required />
                    </div>
                  </div>
                  <div className="auth-field">
                    <label htmlFor="req-admin-user">Username<span className="auth-required">*</span></label>
                    <div className="auth-control">
                      <Icon name="key" size={16} />
                      <input id="req-admin-user" placeholder="e.g. bluebell.director" value={reqForm.adminUsername} {...inp(v => setReqForm({ ...reqForm, adminUsername: v }))} autoComplete="off" spellCheck={false} required />
                    </div>
                  </div>
                </div>

                <div className="auth-field">
                  <label htmlFor="req-admin-pass">Password<span className="auth-required">*</span></label>
                  <div className="auth-control auth-password">
                    <Icon name="lock" size={16} />
                    <input
                      id="req-admin-pass"
                      type={showReqPassword ? 'text' : 'password'}
                      placeholder="At least 6 characters"
                      value={reqForm.adminPassword}
                      {...inp(v => setReqForm({ ...reqForm, adminPassword: v }))}
                      autoComplete="new-password"
                      required
                    />
                    <button
                      type="button"
                      className={`auth-reveal${showReqPassword ? ' is-on' : ''}`}
                      onClick={() => setShowReqPassword(v => !v)}
                      aria-label={showReqPassword ? 'Hide password' : 'Show password'}
                      aria-pressed={showReqPassword}
                    >
                      <Icon name="eye" size={16} />
                    </button>
                  </div>
                  <p className="auth-request-hint">The director can change this after signing in.</p>
                </div>

                <div className="auth-field">
                  <label htmlFor="req-message">Anything else?</label>
                  <textarea
                    id="req-message"
                    rows={2}
                    placeholder="Optional note for the platform owner"
                    value={reqForm.message}
                    {...inp(v => setReqForm({ ...reqForm, message: v }))}
                  />
                </div>
              </div>

              {reqErr && (
                <div className="auth-error" role="alert">
                  <Icon name="alertCircle" size={16} />
                  <span>{reqErr}</span>
                </div>
              )}

              <div className="auth-request-actions">
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setShowRequest(false); setReqErr(''); }}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={reqLoading}>
                  <span>{reqLoading ? 'Submitting...' : 'Submit request'}</span>
                  <Icon name={reqLoading ? 'clock' : 'send'} size={15} />
                </button>
              </div>

              <p className="auth-request-note">
                <Icon name="shield" size={13} /> Reviewed by the EduOS platform owner. Your details stay private.
              </p>
            </form>
          ) : (
          <>
          <header className="auth-head">
            {selectedSchool?.logo
              ? <img src={assetUrl(selectedSchool.logo)} alt="" className="auth-school-logo" />
              : <span className="auth-head-icon"><BrandMark size={23} /></span>}
            <div>
              <p className="auth-eyebrow">{isPlatform ? 'Platform owner' : selectedSchool?.name || 'School workspace'}</p>
              <h2 id="auth-title">Sign in</h2>
            </div>
          </header>

          {reqMsg && (
            <div className="auth-success" role="status">
              <Icon name="checkCircle" size={16} />
              <span>{reqMsg}</span>
            </div>
          )}

          <form className="auth-form" onSubmit={submit}>
            <div className="auth-field auth-school" ref={schoolBoxRef}>
              <div className="auth-label-row">
                <label htmlFor="login-school">School</label>
                {!isPlatform && (
                  <button
                    type="button"
                    className="auth-inline-link"
                    onClick={() => chooseSchool({ id: PLATFORM })}
                  >
                    <Icon name="shield" size={12} /> Platform owner
                  </button>
                )}
              </div>
              <div className="auth-control">
                <Icon name={schoolOpen ? 'search' : 'building'} size={16} />
                <input
                  id="login-school"
                  role="combobox"
                  aria-expanded={schoolOpen}
                  aria-controls="login-school-options"
                  aria-autocomplete="list"
                  aria-activedescendant={schoolOpen && schoolActive >= 0 ? `login-school-option-${schoolActive}` : undefined}
                  value={schoolDisplayValue}
                  onChange={(e) => {
                    setSchoolQuery(e.target.value);
                    setSchoolOpen(true);
                    setSchoolActive(-1);
                  }}
                  onFocus={openSchoolMenu}
                  onKeyDown={handleSchoolKeyDown}
                  placeholder="Search schools"
                  autoComplete="off"
                  spellCheck={false}
                />
                <Icon name="chevronDown" size={15} className={`auth-school-caret${schoolOpen ? ' is-open' : ''}`} />
              </div>

              {schoolOpen && (
                <div className="auth-school-menu">
                  <div className="auth-school-options" id="login-school-options" role="listbox" aria-label="Schools">
                    {schoolsLoading && !schools.length && !schoolQuery ? (
                      <div className="auth-school-empty" role="status">Loading schools…</div>
                    ) : schoolOptions.length === 0 ? (
                      <div className="auth-school-empty">No schools found</div>
                    ) : schoolOptions.map((option, index) => {
                      const selected = option.id === form.schoolId;
                      return (
                        <button
                          key={option.id}
                          id={`login-school-option-${index}`}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          className={`auth-school-option${index === schoolActive ? ' is-active' : ''}${selected ? ' is-selected' : ''}`}
                          onMouseEnter={() => setSchoolActive(index)}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => chooseSchool(option)}
                        >
                          <span className="auth-school-option-icon">
                            {option.logo
                              ? <img src={assetUrl(option.logo)} alt="" />
                              : <Icon name={option.platform ? 'shield' : 'building'} size={14} />}
                          </span>
                          <span className="auth-school-option-copy">
                            <strong>{option.name}</strong>
                            {option.meta && <small>{option.meta}</small>}
                          </span>
                          {selected && <Icon name="check" size={15} />}
                        </button>
                      );
                    })}
                  </div>
                  <div className="auth-school-menu-foot">
                    <button
                      type="button"
                      className="auth-school-request"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => { closeSchoolMenu(); setShowRequest(true); setReqErr(''); }}
                    >
                      <span>Can’t find your school? Request access</span>
                      <Icon name="chevronRight" size={14} />
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="auth-field">
              <label htmlFor="login-username">Username or ID</label>
              <div className="auth-control">
                <Icon name="user" size={16} />
                <input
                  id="login-username"
                  placeholder="Username or Student ID"
                  value={form.username}
                  onChange={(e) => setForm({ ...form, username: e.target.value })}
                  autoComplete="username"
                  spellCheck={false}
                />
              </div>
            </div>

            <div className="auth-field">
              <div className="auth-label-row">
                <label htmlFor="login-password">Password</label>
                <Link to="/forgot-password" className="auth-inline-link">Forgot password?</Link>
              </div>
              <div className="auth-control auth-password">
                <Icon name="lock" size={16} />
                <input
                  id="login-password"
                  type={showPassword ? 'text' : 'password'}
                  placeholder="Your password"
                  value={form.password}
                  onChange={(e) => setForm({ ...form, password: e.target.value })}
                  autoComplete="current-password"
                />
                <button
                  type="button"
                  className={`auth-reveal${showPassword ? ' is-on' : ''}`}
                  onClick={() => setShowPassword(v => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                >
                  <Icon name="eye" size={16} />
                </button>
              </div>
            </div>

            {error && (
              <div className="auth-error" role="alert">
                <Icon name="alertCircle" size={16} />
                <span>{error}</span>
              </div>
            )}

            <p className="auth-applicant-note">
              Applied for admission? Sign in with the applicant username and password issued at
              registration to check whether your application is accepted or rejected.
            </p>

            <button className="btn btn-primary btn-block auth-submit" disabled={loading}>
              <span>{loading ? 'Signing in…' : 'Sign In'}</span>
              <Icon name="chevronRight" size={16} />
            </button>
          </form>

          <div className="auth-foot">
            <div className="auth-links">
              <Link to="/register">Register enrollment</Link>
              <button
                type="button"
                className="auth-inline-link"
                onClick={() => { setShowRequest(true); setReqErr(''); }}
              >
                Request school access
                <Icon name="chevronRight" size={13} />
              </button>
            </div>
            {canOpenExamShellConfig && (
              <div className="auth-shell-tools">
                <button
                  type="button"
                  className="auth-shell-config"
                  onClick={openExamShellConfig}
                >
                  <Icon name="settings" size={14} />
                  Admin configuration
                </button>
              </div>
            )}
          </div>
          </>
          )}
        </section>
      </div>
    </main>
    <SiteFooter variant="public" />
    </div>
  );
}
