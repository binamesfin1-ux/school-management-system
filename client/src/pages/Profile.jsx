import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../api';
import { useAuth } from '../context/AuthContext';
import NotificationPreferences from '../components/NotificationPreferences';
import AccountSecurityCard from '../components/AccountSecurityCard';
import DirectorAccessSettings from '../components/DirectorAccessSettings';
import Icon from '../components/Icon';
import ProfileHero from '../components/profile/ProfileHero';
import ProfileSkeleton from '../components/profile/ProfileSkeleton';
import MyRatings from './admin/MyRatings';
import '../components/premium.css';
import './pages.css';

const ROLE_LABELS = {
  admin: 'Director',
  academics: 'Academic Office',
  registrar: 'Registrar',
  homeroom_teacher: 'Homeroom Teacher',
  subject_teacher: 'Subject Teacher',
  cafeteria_manager: 'Cafeteria Manager',
  superadmin: 'Platform Owner',
  student: 'Student',
  parent: 'Family Member'
};

const WORKSPACE_HOME = {
  admin: '/admin/dashboard',
  academics: '/academics/dashboard',
  registrar: '/registrar/dashboard',
  cafeteria_manager: '/cafeteria/meal-station',
  homeroom_teacher: '/teacher/dashboard',
  subject_teacher: '/teacher/dashboard',
  parent: '/parent/dashboard',
  superadmin: '/superadmin/dashboard'
};

// One Profile page shared by every portal that does not already have its own
// (the student portal keeps its fuller page). The role is shown, never
// editable: staff cannot promote or demote themselves from here — role
// changes are the director's staff-management action.
export default function Profile() {
  const { setSession } = useAuth();
  const [profile, setProfile] = useState(null);
  const [fullName, setFullName] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [dateOfBirth, setDateOfBirth] = useState('');
  const [contacts, setContacts] = useState([]);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const fileRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    api.get('/profile')
      .then(res => {
        if (cancelled) return;
        const p = res.data.profile;
        setProfile(p);
        setFullName(p.fullName || '');
        setFirstName(p.firstName || '');
        setLastName(p.lastName || '');
        setEmail(p.email || '');
        setPhone(p.phone || '');
        setAddress(p.address || '');
        setDateOfBirth(p.dateOfBirth ? String(p.dateOfBirth).slice(0, 10) : '');
        setContacts(Array.isArray(p.emergencyContacts) ? p.emergencyContacts.map(c => ({ ...c })) : []);
      })
      .catch(e => {
        if (!cancelled) setErr(e.response?.data?.error || 'Could not load your profile.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [reloadKey]);

  const retryLoad = () => {
    setErr('');
    setLoading(true);
    setReloadKey(k => k + 1);
  };

  const applySession = (p) => {
    setSession(s => {
      if (!s) return s;
      const next = { ...s };
      if (p.portal === 'student') {
        next.first_name = p.firstName;
        next.last_name = p.lastName;
      } else if (p.fullName != null) {
        next.full_name = p.fullName;
      }
      next.profile_image = p.profileImage || '';
      return next;
    });
  };

  const saveName = async (e) => {
    e.preventDefault();
    setErr(''); setMsg('');
    setBusy(true);
    try {
      const payload = profile.portal === 'student'
        ? { firstName: firstName.trim(), lastName: lastName.trim() }
        : profile.portal === 'admin'
          ? {
              fullName: fullName.trim(),
              email: email.trim(),
              phone: phone.trim(),
              address: address.trim(),
              dateOfBirth: dateOfBirth || null,
              emergencyContacts: contacts
            }
          : profile.portal === 'parent'
            ? {
                fullName: fullName.trim(),
                email: email.trim(),
                phone: phone.trim(),
                address: address.trim(),
                dateOfBirth: dateOfBirth || null,
                emergencyContacts: contacts
              }
            : { fullName: fullName.trim() };
      const res = await api.put('/profile', payload);
      setProfile(res.data.profile);
      applySession(res.data.profile);
      setMsg('Details updated. The school leadership has been notified of the change.');
    } catch (e) {
      setErr(e.response?.data?.error || 'Could not save your details.');
    }
    setBusy(false);
  };

  const uploadPhoto = async (image) => {
    setErr(''); setMsg('');
    setBusy(true);
    try {
      const res = await api.put('/profile/photo', { image });
      setProfile(res.data.profile);
      applySession(res.data.profile);
      setMsg('Photo updated. The school leadership has been notified of the change.');
    } catch (e) {
      setErr(e.response?.data?.error || 'Could not upload the photo.');
    }
    setBusy(false);
  };

  const pickPhoto = (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) return setErr('Image must be under 5MB.');
    const reader = new FileReader();
    reader.onload = () => uploadPhoto(reader.result);
    reader.readAsDataURL(file);
  };

  const removePhoto = () => uploadPhoto('');

  if (loading && !profile) {
    return <div className="pm-page pf-page fade-in"><ProfileSkeleton /></div>;
  }

  if (!profile) {
    return (
      <div className="pm-page pf-page fade-in">
        <section className="pm-panel">
          <div className="pm-panel-head">
            <div>
              <span className="pm-panel-kicker">Account profile</span>
              <h2 className="pm-panel-title">We could not load your profile</h2>
              <p className="pm-panel-sub">{err || 'Check your connection and try again.'}</p>
            </div>
          </div>
          <button type="button" className="btn btn-primary btn-sm" onClick={retryLoad}>
            <Icon name="refresh" size={14} /> Try again
          </button>
        </section>
      </div>
    );
  }

  const isStudent = profile.portal === 'student';
  const isStaff = profile.portal === 'admin';
  const isParent = profile.portal === 'parent';
  const canEditContact = isStaff || isParent;
  const displayName = isStudent
    ? `${profile.firstName} ${profile.lastName}`
    : (profile.fullName || '');
  const initials = displayName.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('') || '?';
  const roleLabel = ROLE_LABELS[profile.role] || ROLE_LABELS[profile.portal] || profile.role || 'Account';
  const managesWorkspace = profile.role === 'academics' || profile.role === 'registrar';
  const workspaceHome = WORKSPACE_HOME[profile.role] || '/admin/dashboard';

  const checklist = [
    { label: 'Profile photo', done: !!profile.profileImage },
    ...(canEditContact ? [
      { label: 'Email address', done: !!profile.email },
      { label: 'Phone number', done: !!profile.phone },
      { label: 'Emergency contact', done: contacts.length > 0 },
      { label: 'Home address', done: !!profile.address }
    ] : [])
  ];
  const completed = checklist.filter(item => item.done).length;
  const completion = checklist.length ? Math.round((completed / checklist.length) * 100) : 100;

  const heroChips = [
    { icon: 'shield', label: roleLabel, tone: 'accent' },
    ...(canEditContact && profile.email ? [{ icon: 'mail', label: profile.email }] : []),
    ...(canEditContact && profile.phone ? [{ icon: 'phone', label: profile.phone }] : []),
    { icon: 'checkCircle', label: 'Active account', tone: 'ok' }
  ];

  return (
    <div className="pm-page pf-page fade-in">
      <ProfileHero
        kicker="Account profile"
        name={displayName || 'Account'}
        handle={profile.username}
        image={profile.profileImage}
        initials={initials}
        chips={heroChips}
        actions={(
          <>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => fileRef.current && fileRef.current.click()}
              disabled={busy}
            >
              <Icon name="camera" size={14} /> {profile.profileImage ? 'Replace photo' : 'Add photo'}
            </button>
            {profile.profileImage && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={removePhoto} disabled={busy}>
                Remove
              </button>
            )}
            <input
              ref={fileRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              style={{ display: 'none' }}
              onChange={pickPhoto}
            />
          </>
        )}
      />

      {err && <div className="pf-alert is-error"><Icon name="alertCircle" size={15} /> {err}</div>}
      {msg && <div className="pf-alert is-ok"><Icon name="checkCircle" size={15} /> {msg}</div>}

      <div className="pm-stat-grid">
        <div className="pm-stat pm-tone-violet">
          <span className="pm-stat-icon"><Icon name="shield" size={18} /></span>
          <div className="pm-stat-body">
            <span className="pm-stat-value pf-stat-text">{roleLabel}</span>
            <span className="pm-stat-label">Account role</span>
            <span className="pm-stat-hint">Managed by the school</span>
          </div>
        </div>
        <div className="pm-stat pm-tone-blue">
          <span className="pm-stat-icon"><Icon name="key" size={18} /></span>
          <div className="pm-stat-body">
            <span className="pm-stat-value pf-stat-text">{profile.username || '—'}</span>
            <span className="pm-stat-label">Sign-in username</span>
            <span className="pm-stat-hint">Editable under security</span>
          </div>
        </div>
        <div className="pm-stat pm-tone-green">
          <span className="pm-stat-icon"><Icon name={canEditContact ? 'phone' : 'idCard'} size={18} /></span>
          <div className="pm-stat-body">
            <span className="pm-stat-value">{canEditContact ? contacts.length : 'Verified'}</span>
            <span className="pm-stat-label">{canEditContact ? 'Emergency contacts' : 'Account status'}</span>
            <span className="pm-stat-hint">{canEditContact ? 'Shown to the school office' : 'Used for account recovery'}</span>
          </div>
        </div>
        <div className="pm-stat pm-tone-amber">
          <span className="pm-stat-icon"><Icon name="camera" size={18} /></span>
          <div className="pm-stat-body">
            <span className="pm-stat-value">{profile.profileImage ? 'Set' : 'None'}</span>
            <span className="pm-stat-label">Profile photo</span>
            <span className="pm-stat-hint">JPG, PNG or WebP</span>
          </div>
        </div>
      </div>

      <div className="pf-layout">
        <div className="pf-main">
          <section className="pm-panel" id="account-details">
            <div className="pm-panel-head">
              <div>
                <span className="pm-panel-kicker">Personal information</span>
                <h2 className="pm-panel-title">Account details</h2>
                <p className="pm-panel-sub">
                  Keep your contact information current. Changes are shared with the school office.
                </p>
              </div>
              <span className="pf-lock-chip"><Icon name="lock" size={11} /> Role locked</span>
            </div>

            <form className="pf-form" onSubmit={saveName}>
              {isStudent ? (
                <div className="pf-form-grid">
                  <div className="pf-field">
                    <label htmlFor="profile-first-name">First name</label>
                    <input id="profile-first-name" value={firstName} onChange={e => setFirstName(e.target.value)} maxLength={50} required />
                  </div>
                  <div className="pf-field">
                    <label htmlFor="profile-last-name">Last name</label>
                    <input id="profile-last-name" value={lastName} onChange={e => setLastName(e.target.value)} maxLength={50} required />
                  </div>
                </div>
              ) : (
                <div className="pf-form-grid">
                  <div className="pf-field is-full">
                    <label htmlFor="profile-full-name">Full name</label>
                    <input id="profile-full-name" value={fullName} onChange={e => setFullName(e.target.value)} maxLength={80} required />
                  </div>
                </div>
              )}

              <div className="pf-form-grid">
                <div className="pf-field is-full">
                  <label htmlFor="profile-role">Role</label>
                  <input id="profile-role" value={roleLabel} disabled />
                  <span className="pf-help">
                    Your role is set by the school and can't be changed here.
                  </span>
                </div>
              </div>

              {canEditContact && (
                <div className="pf-form-grid">
                  <div className="pf-field">
                    <label htmlFor="profile-email">Email</label>
                    <input id="profile-email" type="email" value={email} onChange={e => setEmail(e.target.value)} maxLength={120} />
                  </div>
                  <div className="pf-field">
                    <label htmlFor="profile-phone">Phone</label>
                    <input id="profile-phone" value={phone} onChange={e => setPhone(e.target.value)} maxLength={30} />
                  </div>
                </div>
              )}

              {canEditContact && (
                <>
                  <div className="pf-form-grid">
                    <div className="pf-field">
                      <label htmlFor="profile-dob">Date of birth</label>
                      <input
                        id="profile-dob"
                        type="date"
                        value={dateOfBirth}
                        onChange={e => setDateOfBirth(e.target.value)}
                        max={new Date().toISOString().slice(0, 10)}
                      />
                    </div>
                    <div className="pf-field">
                      <label htmlFor="profile-address">Address</label>
                      <input id="profile-address" value={address} onChange={e => setAddress(e.target.value)} maxLength={200} />
                    </div>
                  </div>

                  <div className="pf-subhead">Emergency contacts</div>
                  <span className="pf-help">
                    The office uses these if they need to reach someone about you urgently.
                  </span>
                  <div className="pf-contacts">
                    {contacts.length === 0 && (
                      <div className="pf-empty">No emergency contacts recorded yet.</div>
                    )}
                    {contacts.map((c, i) => (
                      <div key={i} className="pf-contact-row">
                        <span className="pf-contact-index">{String(i + 1).padStart(2, '0')}</span>
                        <input
                          aria-label={`Contact ${i + 1} name`}
                          placeholder="Name"
                          value={c.name || ''}
                          onChange={e => setContacts(list => list.map((x, j) => j === i ? { ...x, name: e.target.value } : x))}
                        />
                        <input
                          aria-label={`Contact ${i + 1} relation`}
                          placeholder="Relation"
                          value={c.relation || ''}
                          onChange={e => setContacts(list => list.map((x, j) => j === i ? { ...x, relation: e.target.value } : x))}
                        />
                        <input
                          aria-label={`Contact ${i + 1} phone`}
                          placeholder="Phone"
                          value={c.phone || ''}
                          onChange={e => setContacts(list => list.map((x, j) => j === i ? { ...x, phone: e.target.value } : x))}
                        />
                        <button
                          type="button"
                          className="pf-contact-remove"
                          aria-label={`Remove contact ${i + 1}`}
                          onClick={() => setContacts(list => list.filter((_, j) => j !== i))}
                        >
                          <Icon name="trash" size={15} />
                        </button>
                      </div>
                    ))}
                  </div>
                  <div>
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      onClick={() => setContacts(list => [...list, { name: '', relation: '', phone: '', isPrimary: list.length === 0 }])}
                    >
                      <Icon name="plus" size={14} /> Add emergency contact
                    </button>
                  </div>
                </>
              )}

              <div className="pf-form-actions">
                <span className="pf-help">Changes are recorded in the school audit trail.</span>
                <button className="btn btn-primary" disabled={busy}>
                  <Icon name="check" size={15} /> {busy ? 'Saving…' : 'Save changes'}
                </button>
              </div>
            </form>
          </section>

          <AccountSecurityCard
            username={profile.username || ''}
            onUsernameChange={(next) => setProfile((p) => (p ? { ...p, username: next } : p))}
          />

          {managesWorkspace && <DirectorAccessSettings workspace={profile.role} />}

          {isStaff && (
            <section className="pm-panel">
              <MyRatings embedded />
            </section>
          )}

          {profile.portal !== 'superadmin' && <NotificationPreferences />}
        </div>

        <aside className="pf-side">
          <section className="pm-panel">
            <div className="pm-panel-head">
              <div>
                <span className="pm-panel-kicker">Profile health</span>
                <h2 className="pm-panel-title">Profile strength</h2>
              </div>
              <span className="pf-strength-value">{completion}%</span>
            </div>
            <div className="pf-progress" aria-hidden="true">
              <span style={{ width: `${completion}%` }} />
            </div>
            <ul className="pf-checklist">
              {checklist.map((item) => (
                <li key={item.label} className={`pf-check${item.done ? ' is-done' : ''}`}>
                  <span className="pf-check-icon">
                    <Icon name={item.done ? 'check' : 'plus'} size={11} />
                  </span>
                  {item.label}
                </li>
              ))}
            </ul>
          </section>

          <section className="pm-panel">
            <div className="pm-panel-head">
              <div>
                <span className="pm-panel-kicker">At a glance</span>
                <h2 className="pm-panel-title">Your account</h2>
              </div>
            </div>
            <div className="pf-facts">
              <div className="pf-fact"><span>Role</span><strong>{roleLabel}</strong></div>
              <div className="pf-fact"><span>Username</span><strong>@{profile.username || 'account'}</strong></div>
              {canEditContact && <div className="pf-fact"><span>Email</span><strong>{profile.email || 'Not set'}</strong></div>}
              {canEditContact && <div className="pf-fact"><span>Phone</span><strong>{profile.phone || 'Not set'}</strong></div>}
              {canEditContact && <div className="pf-fact"><span>Address</span><strong>{profile.address || 'Not set'}</strong></div>}
              <div className="pf-fact"><span>Photo</span><strong>{profile.profileImage ? 'Uploaded' : 'Not uploaded'}</strong></div>
            </div>
          </section>

          <section className="pm-panel">
            <div className="pm-panel-head">
              <div>
                <span className="pm-panel-kicker">Shortcuts</span>
                <h2 className="pm-panel-title">Quick links</h2>
              </div>
            </div>
            <div className="pf-quick-list">
              <Link to="/security" className="pm-quick">
                <span className="pm-quick-icon"><Icon name="shield" size={15} /></span>
                <span className="pm-quick-copy">
                  <strong>Account recovery</strong>
                  <span>Recovery questions and sign-in overview</span>
                </span>
                <Icon name="chevronRight" size={14} />
              </Link>
              {profile.portal !== 'superadmin' && (
                <a href="#notifications" className="pm-quick">
                  <span className="pm-quick-icon"><Icon name="bell" size={15} /></span>
                  <span className="pm-quick-copy">
                    <strong>Notification settings</strong>
                    <span>Choose how the school reaches you</span>
                  </span>
                  <Icon name="chevronRight" size={14} />
                </a>
              )}
              <Link to={workspaceHome} className="pm-quick">
                <span className="pm-quick-icon"><Icon name="dashboard" size={15} /></span>
                <span className="pm-quick-copy">
                  <strong>Back to workspace</strong>
                  <span>Return to your dashboard</span>
                </span>
                <Icon name="chevronRight" size={14} />
              </Link>
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
