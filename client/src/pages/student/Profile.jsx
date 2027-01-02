import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import api from '../../api';
import { useAuth } from '../../context/AuthContext';
import NotificationPreferences from '../../components/NotificationPreferences';
import AccountSecurityCard from '../../components/AccountSecurityCard';
import Icon from '../../components/Icon';
import ProfileHero from '../../components/profile/ProfileHero';
import ProfileSkeleton from '../../components/profile/ProfileSkeleton';
import { sanitizeHtml } from '../../utils/sanitizeHtml';
import '../../components/premium.css';
import '../pages.css';

const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

// Human label for the printout's status line.
function idCardStatus(card) {
  if (!card) return { label: 'No school card on file yet', tone: 'muted' };
  if (card.status === 'active') {
    return {
      tone: 'ok',
      label: `Active · expires ${card.expiresAt ? new Date(card.expiresAt).toLocaleDateString() : '—'}`
    };
  }
  if (card.status === 'expired') {
    return {
      tone: 'bad',
      label: `Expired ${card.expiresAt ? new Date(card.expiresAt).toLocaleDateString() : ''}`
    };
  }
  return { tone: 'bad', label: String(card.status || 'inactive').toUpperCase() };
}

function fmtCardDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString();
}

// One student ID card as a standalone printable page — school name, photo,
// name, class, the student's ID number, validity and the QR code itself.
function idCardSheetHtml(d) {
  const esc = escHtml;
  const s = d.student || {};
  const card = d.card || null;
  const cardState = idCardStatus(card);
  const name = s.name || `${s.firstName || ''} ${s.lastName || ''}`.trim() || 'Student';
  const initials = `${(s.firstName || '?')[0] || ''}${(s.lastName || '')[0] || ''}`.toUpperCase();
  const photo = s.photo
    ? `<img src="${esc(s.photo)}" alt="" />`
    : `<span aria-hidden="true">${esc(initials)}</span>`;
  const classLine = [
    s.grade != null ? `Grade ${esc(s.grade)}` : '',
    s.section ? `Section ${esc(s.section)}` : '',
    s.stream ? esc(s.stream) : ''
  ].filter(Boolean).join(' &middot; ');
  const cardPill = !card
    ? 'No card'
    : card.status === 'active' ? 'Active'
      : card.status === 'expired' ? 'Expired'
        : String(card.status || 'inactive').toUpperCase();
  const pillTone = cardState.tone === 'ok' ? 'ok' : cardState.tone === 'bad' ? 'bad' : 'muted';
  const kind = card && card.kind
    ? ({ original: 'Original issue', renewal: 'Renewal', replacement: 'Replacement' }[card.kind] || card.kind)
    : '—';
  const issuedOn = card ? fmtCardDate(card.issuedAt) : '—';
  const validUntil = card ? fmtCardDate(card.expiresAt) : '—';
  const note = card
    ? 'Present the QR code at the meal station. Keep the card clean, flat and away from heat. If found, return it to the school office.'
    : 'This QR code is linked to your student ID and still works at the meal station. Ask the school office to issue your printed card.';

  return `<!doctype html><html><head><meta charset="utf-8" /><title>ID Card — ${esc(name)}</title>
<style>
  @page { size: A4; margin: 12mm; }
  * { box-sizing: border-box; }
  body { margin: 0; color: #111827; background: #fff;
         font-family: system-ui, -apple-system, "Segoe UI", Arial, sans-serif;
         -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .page { display: flex; flex-direction: column; align-items: center; }
  .sheet-head { width: 85.6mm; display: flex; align-items: flex-end; justify-content: space-between;
                gap: 4mm; margin-bottom: 4mm; }
  .sheet-school { max-width: 62mm; overflow: hidden; color: #2563eb; font-size: 2.5mm; font-weight: 700;
                  letter-spacing: .45mm; text-overflow: ellipsis; text-transform: uppercase; white-space: nowrap; }
  .sheet-title { margin: .8mm 0 0; color: #0f172a; font-size: 5mm; font-weight: 800; letter-spacing: -.1mm; }
  .sheet-ref { color: #64748b; font-family: ui-monospace, Menlo, monospace; font-size: 2.4mm; letter-spacing: .3mm; }
  .card { display: flex; flex-direction: column; width: 85.6mm; height: 54mm; overflow: hidden;
          border: .35mm solid #e2e8f0; border-radius: 3.5mm; background: #fff;
          box-shadow: 0 2mm 6mm rgba(15, 23, 42, .14); page-break-inside: avoid; }
  .band { height: 3.2mm; flex: 0 0 3.2mm; background: linear-gradient(90deg, #2563eb, #6366f1); }
  .top { display: flex; flex: 1; gap: 3mm; min-height: 0; padding: 2.7mm 3.4mm 0; }
  .photo { display: grid; place-items: center; flex: 0 0 17mm; width: 17mm; height: 22mm;
           overflow: hidden; border-radius: 2mm; background: #e5e7eb; }
  .photo img { display: block; width: 100%; height: 100%; object-fit: cover; object-position: 50% 25%; }
  .photo span { color: #6b7280; font-size: 5mm; font-weight: 800; }
  .meta { display: flex; flex: 1; flex-direction: column; min-width: 0; }
  .school { overflow: hidden; color: #6b7280; font-size: 2.1mm; letter-spacing: .35mm;
            text-overflow: ellipsis; text-transform: uppercase; white-space: nowrap; }
  .eyebrow { margin-top: .5mm; color: #2563eb; font-size: 1.9mm; font-weight: 700;
             letter-spacing: .45mm; text-transform: uppercase; }
  .name { margin-top: .7mm; overflow: hidden; font-size: 4.2mm; font-weight: 800; line-height: 1.05;
          text-overflow: ellipsis; white-space: nowrap; }
  .sub { margin-top: .8mm; color: #374151; font-size: 2.7mm; }
  .idline { display: flex; align-items: baseline; gap: 1.2mm; margin-top: auto; }
  .idline .label { color: #9ca3af; font-size: 1.9mm; letter-spacing: .4mm; text-transform: uppercase; }
  .idline strong { color: #111827; font-family: ui-monospace, Menlo, monospace;
                   font-size: 3mm; font-weight: 700; letter-spacing: .3mm; }
  .foot { display: flex; flex: 0 0 auto; align-items: center; gap: 3mm; padding: 1.8mm 3.4mm 2.6mm;
          border-top: .2mm solid #f1f5f9; }
  .qrbox { display: grid; place-items: center; flex: 0 0 15mm; width: 15mm; height: 15mm;
           padding: .8mm; border: .25mm solid #e2e8f0; border-radius: 1.4mm; }
  .qrbox svg { display: block; width: 100%; height: 100%; }
  .footmeta { flex: 1; min-width: 0; }
  .scan { color: #2563eb; font-size: 1.9mm; font-weight: 700; letter-spacing: .35mm; text-transform: uppercase; }
  .code { margin-top: .4mm; font-family: ui-monospace, Menlo, monospace;
          font-size: 3.2mm; font-weight: 700; letter-spacing: .45mm; }
  .statusrow { display: flex; align-items: center; gap: 2mm; margin-top: 1mm; flex-wrap: wrap; }
  .pill { padding: .5mm 1.4mm; border-radius: 99mm; font-size: 1.8mm; font-weight: 700;
          letter-spacing: .25mm; text-transform: uppercase; }
  .pill.ok { color: #166534; background: #dcfce7; }
  .pill.bad { color: #991b1b; background: #fee2e2; }
  .pill.muted { color: #475569; background: #e2e8f0; }
  .valid { color: #6b7280; font-size: 2mm; }
  .details { width: 85.6mm; margin-top: 6mm; padding-top: 4mm; border-top: .3mm solid #e5e7eb; }
  .details h2 { margin: 0 0 2.5mm; color: #64748b; font-size: 2.4mm; letter-spacing: .4mm; text-transform: uppercase; }
  .facts { display: grid; grid-template-columns: 1fr 1fr; gap: 2.5mm 5mm; margin: 0; }
  .facts dt { color: #9ca3af; font-size: 2mm; letter-spacing: .3mm; text-transform: uppercase; }
  .facts dd { margin: .4mm 0 0; color: #111827; font-size: 2.8mm; font-weight: 600; overflow-wrap: anywhere; }
  .note { width: 85.6mm; margin-top: 4mm; padding: 3mm 3.5mm; border-radius: 2mm;
          background: #f8fafc; color: #475569; font-size: 2.5mm; line-height: 1.55; }
  .note strong { color: #111827; }
</style></head><body><div class="page">
  <header class="sheet-head">
    <div>
      <div class="sheet-school">${esc(d.schoolName || 'School')}</div>
      <h1 class="sheet-title">Student identification card</h1>
    </div>
    <div class="sheet-ref">${esc(s.studentId || '')}</div>
  </header>

  <div class="card">
    <div class="band"></div>
    <div class="top">
      <div class="photo">${photo}</div>
      <div class="meta">
        <div class="school">${esc(d.schoolName || 'School ID Card')}</div>
        <div class="eyebrow">Student ID</div>
        <div class="name">${esc(name)}</div>
        <div class="sub">${classLine || 'Class not recorded'}</div>
        <div class="idline"><span class="label">ID</span><strong>${esc(s.studentId || '—')}</strong></div>
      </div>
    </div>
    <div class="foot">
      <div class="qrbox">${d.qr || ''}</div>
      <div class="footmeta">
        <div class="scan">Scan at meal station</div>
        <div class="code">${esc(s.studentId || '')}</div>
        <div class="statusrow">
          <span class="pill ${pillTone}">${esc(cardPill)}</span>
          <span class="valid">Valid until ${esc(validUntil)}</span>
        </div>
      </div>
    </div>
  </div>

  <section class="details">
    <h2>Card details</h2>
    <dl class="facts">
      <div><dt>Student</dt><dd>${esc(name)}</dd></div>
      <div><dt>Student ID</dt><dd>${esc(s.studentId || '—')}</dd></div>
      <div><dt>Class</dt><dd>${classLine || '—'}</dd></div>
      <div><dt>Card type</dt><dd>${esc(kind)}</dd></div>
      <div><dt>Issued</dt><dd>${esc(issuedOn)}</dd></div>
      <div><dt>Valid until</dt><dd>${esc(validUntil)}</dd></div>
    </dl>
  </section>

  <div class="note"><strong>Using this card.</strong> ${esc(note)}</div>
</div></body></html>`;
}

// Open the sheet in an off-screen frame and hand it to the print dialog,
// without navigating away from the app.
function printIdCard(d) {
  const frame = document.createElement('iframe');
  frame.style.position = 'fixed';
  frame.style.right = '0';
  frame.style.bottom = '0';
  frame.style.width = '0';
  frame.style.height = '0';
  frame.style.border = '0';
  document.body.appendChild(frame);

  const doc = frame.contentDocument;
  doc.open();
  doc.write(idCardSheetHtml(d));
  doc.close();

  const openPrint = () => {
    frame.contentWindow.focus();
    frame.contentWindow.print();
    setTimeout(() => frame.remove(), 1000);
  };

  // Let the photo paint before opening the dialog. The race keeps a broken or
  // very slow image from blocking the printout altogether.
  const images = Array.from(doc.images || []).map((img) => (
    img.complete ? Promise.resolve() : new Promise((resolve) => {
      img.onload = resolve;
      img.onerror = resolve;
    })
  ));
  Promise.race([
    Promise.all(images),
    new Promise((resolve) => setTimeout(resolve, 1200))
  ]).then(() => setTimeout(openPrint, 150));
}

const dateInput = (value) => (value ? String(value).slice(0, 10) : '');

function warningTone(level) {
  const l = (level || '').toLowerCase();
  if (l === 'critical' || l === 'high') return 'danger';
  if (l === 'medium' || l === 'warning') return 'warning';
  return 'accent';
}

export default function Profile() {
  const { setSession } = useAuth();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [editOpen, setEditOpen] = useState(false);
  const [editForm, setEditForm] = useState({
    first_name: '',
    last_name: '',
    student_id: '',
    bio: '',
    emergencyContacts: [],
    medicalInfo: { allergies: '', medications: '', conditions: '', bloodType: '' },
    previousSchool: { name: '', address: '', attendedFrom: '', attendedTo: '', leavingReason: '' }
  });
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState('');
  const [privacy, setPrivacy] = useState(false);
  const [privacySaving, setPrivacySaving] = useState(false);
  const [photoUploading, setPhotoUploading] = useState(false);
  const [photoError, setPhotoError] = useState('');
  const [activeTab, setActiveTab] = useState('profile');
  const [historyData, setHistoryData] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [idCard, setIdCard] = useState(null);   // { schoolName, student, card, qr }
  const [idError, setIdError] = useState('');
  const [idLoading, setIdLoading] = useState(false);

  const loadIdCard = () => {
    setIdLoading(true);
    setIdError('');
    api.get('/cards/me')
      .then((res) => setIdCard(res.data))
      .catch((err) => setIdError(err.response?.data?.error || 'Could not load your ID card.'))
      .finally(() => setIdLoading(false));
  };

  const load = () => {
    setLoading(true);
    setLoadError('');
    api.get('/student/profile')
      .then((res) => {
        setData(res.data);
        const s = res.data?.student || {};
        setEditForm({
          first_name: s.first_name || '',
          last_name: s.last_name || '',
          student_id: s.student_id || '',
          bio: s.bio || '',
          emergencyContacts: s.emergencyContacts || [],
          medicalInfo: s.medicalInfo || { allergies: '', medications: '', conditions: '', bloodType: '' },
          previousSchool: {
            name: s.previousSchool?.name || '',
            address: s.previousSchool?.address || '',
            attendedFrom: dateInput(s.previousSchool?.attendedFrom),
            attendedTo: dateInput(s.previousSchool?.attendedTo),
            leavingReason: s.previousSchool?.leavingReason || ''
          }
        });
        setPrivacy(!!s.isPrivate);
        if (Array.isArray(s.academicHistory)) {
          setHistoryData(s.academicHistory);
          setHistoryLoaded(true);
        }
      })
      .catch((err) => {
        setLoadError(err.response?.data?.error || 'Failed to load profile.');
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => { load(); }, []);

  useEffect(() => {
    api.get('/cards/me')
      .then((res) => setIdCard(res.data))
      .catch((err) => setIdError(err.response?.data?.error || 'Could not load your ID card.'));
  }, []);

  useEffect(() => {
    if (!editOpen) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setEditOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editOpen]);

  const loadHistory = () => {
    if (historyLoading) return;
    setHistoryLoading(true);
    api.get('/student/academic-history')
      .then((res) => setHistoryData(res.data.academicHistory || []))
      .catch(() => setHistoryData([]))
      .finally(() => {
        setHistoryLoading(false);
        setHistoryLoaded(true);
      });
  };

  const selectTab = (key) => {
    setActiveTab(key);
    if (key === 'history' && !historyLoaded) loadHistory();
  };

  const handlePhoto = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setPhotoError('');
    if (file.size > 5 * 1024 * 1024) { setPhotoError('Image is too large (max 5 MB).'); e.target.value = ''; return; }
    const reader = new FileReader();
    reader.onload = async () => {
      setPhotoUploading(true);
      try {
        await api.put('/student/profile/photo', { image: reader.result });
        // Keep the shell's "Me" avatar in step with the photo we just saved,
        // so it updates without a re-login.
        setSession((s) => (s ? { ...s, profile_image: reader.result } : s));
        load();
      } catch (err) {
        setPhotoError(err.response?.data?.error || 'Failed to upload photo.');
      } finally {
        setPhotoUploading(false);
        e.target.value = '';
      }
    };
    reader.readAsDataURL(file);
  };

  const saveProfile = async () => {
    setEditError('');
    setEditSaving(true);
    try {
      await api.put('/student/profile', editForm);
      setEditOpen(false);
      load();
    } catch (err) {
      setEditError(err.response?.data?.error || 'Failed to update profile.');
    } finally {
      setEditSaving(false);
    }
  };

  const togglePrivacy = async () => {
    setPrivacySaving(true);
    try {
      await api.put('/student/profile/privacy', { isPrivate: !privacy });
      setPrivacy((p) => !p);
    } catch {} finally {
      setPrivacySaving(false);
    }
  };

  if (loading && !data) {
    return <div className="pm-page pf-page fade-in"><ProfileSkeleton /></div>;
  }

  if (!data) {
    return (
      <div className="pm-page pf-page fade-in">
        <section className="pm-panel">
          <div className="pm-panel-head">
            <div>
              <span className="pm-panel-kicker">Student record</span>
              <h2 className="pm-panel-title">We could not load your profile</h2>
              <p className="pm-panel-sub">{loadError || 'Check your connection and try again.'}</p>
            </div>
          </div>
          <button type="button" className="btn btn-primary btn-sm" onClick={load}>
            <Icon name="refresh" size={14} /> Try again
          </button>
        </section>
      </div>
    );
  }

  const student = data.student || {};
  const warnings = data.warnings || [];
  const emergencyContacts = student.emergencyContacts || [];
  const medicalInfo = student.medicalInfo || {};
  const displayName = `${student.first_name || ''} ${student.last_name || ''}`.trim() || 'Student';
  const initials = `${(student.first_name || '')[0] || ''}${(student.last_name || '')[0] || ''}`.toUpperCase();
  const handle = student.loginUsername || (student.student_id || '').toString().replace(/\s+/g, '') || 'student';
  const score = student.behaviorScore ?? null;
  const risk = (student.riskLevel || 'safe').toLowerCase();

  const riskColor = { safe: '#10b981', watch: '#f59e0b', high: '#f97316', critical: '#ef4444' }[risk] || '#10b981';
  const riskLabel = { safe: 'Safe', watch: 'Watch', high: 'High Risk', critical: 'Critical' }[risk] || 'Safe';
  const accountStatusRaw = student.suspended ? 'Suspended' : (student.status || 'Active');
  const accountStatus = accountStatusRaw.charAt(0).toUpperCase() + accountStatusRaw.slice(1);

  const circumference = 2 * Math.PI * 50;
  const offset = score != null ? circumference - (score / 100) * circumference : circumference;

  const medicalItems = [
    { label: 'Blood type', value: medicalInfo.bloodType },
    { label: 'Allergies', value: medicalInfo.allergies },
    { label: 'Medications', value: medicalInfo.medications },
    { label: 'Conditions', value: medicalInfo.conditions }
  ].filter(item => item.value);

  const checklist = [
    { label: 'Profile photo', done: !!student.profile_image },
    { label: 'Short bio', done: !!student.bio },
    { label: 'Emergency contact', done: emergencyContacts.length > 0 },
    { label: 'Medical information', done: medicalItems.length > 0 },
    { label: 'School ID card', done: !!idCard?.student?.studentId }
  ];
  const completed = checklist.filter(item => item.done).length;
  const completion = Math.round((completed / checklist.length) * 100);

  const heroChips = [
    student.grade != null && {
      icon: 'grad',
      label: `Grade ${student.grade}${student.section ? ` · ${student.section}` : ''}`,
      tone: 'accent'
    },
    student.stream && { icon: 'layers', label: student.stream },
    {
      icon: student.suspended ? 'alertTriangle' : 'checkCircle',
      label: student.suspended ? 'Suspended' : 'Active student',
      tone: student.suspended ? 'danger' : 'ok'
    },
    { icon: privacy ? 'lock' : 'eye', label: privacy ? 'Private profile' : 'Public profile' }
  ].filter(Boolean);

  const tabs = [
    { key: 'profile', label: 'Profile', icon: 'user' },
    { key: 'emergency', label: 'Emergency contacts', icon: 'phone', count: emergencyContacts.length },
    { key: 'medical', label: 'Medical info', icon: 'heart' },
    { key: 'history', label: 'Academic history', icon: 'history' }
  ];

  return (
    <div className="pm-page pf-page fade-in">
      <ProfileHero
        kicker="Student record"
        name={displayName}
        handle={handle}
        image={student.profile_image}
        initials={initials || '?'}
        bio={student.bio}
        chips={heroChips}
        actions={(
          <>
            <label className={`btn btn-outline btn-sm${photoUploading ? ' is-disabled' : ''}`}>
              <Icon name="camera" size={14} /> {photoUploading ? 'Uploading…' : 'Edit photo'}
              <input
                type="file"
                accept="image/jpeg,image/jpg,image/png,image/webp"
                style={{ display: 'none' }}
                onChange={handlePhoto}
                disabled={photoUploading}
              />
            </label>
            <button className="btn btn-primary btn-sm" type="button" onClick={() => setEditOpen(true)}>
              <Icon name="edit" size={14} /> Edit profile
            </button>
          </>
        )}
      />

      {photoError && <div className="pf-alert is-error"><Icon name="alertCircle" size={15} /> {photoError}</div>}

      <div className="pm-stat-grid">
        <div className="pm-stat pm-tone-violet">
          <span className="pm-stat-icon"><Icon name="activity" size={18} /></span>
          <div className="pm-stat-body">
            <span className="pm-stat-value">{score != null ? score : '--'}</span>
            <span className="pm-stat-label">Behavior score</span>
            <span className="pm-stat-hint">{riskLabel}</span>
          </div>
        </div>
        <div className="pm-stat pm-tone-amber">
          <span className="pm-stat-icon"><Icon name="alertTriangle" size={18} /></span>
          <div className="pm-stat-body">
            <span className="pm-stat-value">{warnings.length}</span>
            <span className="pm-stat-label">Warnings</span>
            <span className="pm-stat-hint">Recorded on file</span>
          </div>
        </div>
        <div className="pm-stat pm-tone-blue">
          <span className="pm-stat-icon"><Icon name="checkCircle" size={18} /></span>
          <div className="pm-stat-body">
            <span className="pm-stat-value pf-stat-text">{accountStatus}</span>
            <span className="pm-stat-label">Account status</span>
            <span className="pm-stat-hint">School-managed</span>
          </div>
        </div>
        <div className={`pm-stat ${risk === 'critical' || risk === 'high' ? 'pm-tone-red' : 'pm-tone-green'}`}>
          <span className="pm-stat-icon"><Icon name="shield" size={18} /></span>
          <div className="pm-stat-body">
            <span className="pm-stat-value pf-stat-text">{riskLabel}</span>
            <span className="pm-stat-label">Risk level</span>
            <span className="pm-stat-hint">Based on behavior</span>
          </div>
        </div>
      </div>

      <div className="pf-tabs" role="tablist" aria-label="Profile sections">
        {tabs.map((tab) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.key}
            className={`pf-tab${activeTab === tab.key ? ' is-active' : ''}`}
            onClick={() => selectTab(tab.key)}
          >
            <Icon name={tab.icon} size={14} /> {tab.label}
            {tab.count != null && tab.count > 0 && <span className="pf-tab-count">{tab.count}</span>}
          </button>
        ))}
      </div>

      {activeTab === 'profile' && (
        <div className="pf-layout">
          <div className="pf-main">
            <section className="pm-panel">
              <div className="pm-panel-head">
                <div>
                  <span className="pm-panel-kicker">Personal file</span>
                  <h2 className="pm-panel-title">Student details</h2>
                  <p className="pm-panel-sub">Your school record, ID and account visibility in one place.</p>
                </div>
                <button className="btn btn-outline btn-sm" type="button" onClick={() => setEditOpen(true)}>
                  <Icon name="edit" size={14} /> Edit
                </button>
              </div>
              <div className="pf-info-grid">
                <div className="pf-info-card"><span>Student ID</span><strong>{student.student_id || '—'}</strong></div>
                <div className="pf-info-card"><span>Class</span><strong>{student.grade != null ? `Grade ${student.grade}${student.section ? ` · ${student.section}` : ''}` : '—'}</strong></div>
                <div className="pf-info-card"><span>Stream</span><strong>{student.stream || '—'}</strong></div>
                <div className="pf-info-card"><span>Account status</span><strong>{accountStatus}</strong></div>
                <div className="pf-info-card"><span>Sign-in username</span><strong>@{handle}</strong></div>
                <div className="pf-info-card"><span>Profile visibility</span><strong>{privacy ? 'Private' : 'Public'}</strong></div>
              </div>
            </section>

            <section className="pm-panel">
              <div className="pm-panel-head">
                <div>
                  <span className="pm-panel-kicker">School identification</span>
                  <h2 className="pm-panel-title">My ID card</h2>
                  <p className="pm-panel-sub">Scans at the meal station. Print it or save it as a PDF — the printout includes your QR code and details.</p>
                </div>
                {idCard && (
                  <button className="btn btn-primary btn-sm" type="button" onClick={() => printIdCard(idCard)}>
                    <Icon name="printer" size={14} /> Print ID card
                  </button>
                )}
              </div>

              {idLoading ? (
                <div className="pf-skel" style={{ height: 190 }} />
              ) : idCard ? (
                <div className="pf-id-wrap">
                  <div className="pf-id-card">
                    <div className="pf-id-band" />
                    <div className="pf-id-top">
                      {idCard.student.photo ? (
                        <img src={idCard.student.photo} alt="" />
                      ) : (
                        <div className="pf-id-photo">
                          {(idCard.student.firstName || '?')[0]}{(idCard.student.lastName || '')[0]}
                        </div>
                      )}
                      <div className="pf-id-meta">
                        <div className="pf-id-school">{idCard.schoolName || 'School ID Card'}</div>
                        <div className="pf-id-name">{idCard.student.name}</div>
                        <div className="pf-id-sub">
                          Grade {idCard.student.grade}
                          {idCard.student.section ? ` · ${idCard.student.section}` : ''}
                          {idCard.student.stream ? ` · ${idCard.student.stream}` : ''}
                        </div>
                        <div className="pf-id-number">{idCard.student.studentId}</div>
                      </div>
                    </div>
                    <div className="pf-id-foot">
                      <div
                        className="pf-id-qr"
                        dangerouslySetInnerHTML={{ __html: sanitizeHtml(idCard.qr) }}
                      />
                      <div className="pf-id-code">{idCard.student.studentId}</div>
                    </div>
                  </div>

                  <div className="pf-id-side">
                    {(() => {
                      const st = idCardStatus(idCard.card);
                      return (
                        <span className={`tag ${st.tone === 'ok' ? 'tag-green' : st.tone === 'bad' ? 'tag-red' : ''}`}>
                          {st.label}
                        </span>
                      );
                    })()}
                    <p className="pf-help">
                      {idCard.card
                        ? 'This is the card the school has on file for you.'
                        : 'The school has not issued a card yet, but the QR still works at the meal station.'}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="pf-empty">
                  <div>{idError || 'Could not load your ID card.'}</div>
                  <button className="btn btn-outline btn-sm" type="button" onClick={loadIdCard} style={{ marginTop: 10 }}>
                    <Icon name="refresh" size={14} /> Retry
                  </button>
                </div>
              )}
            </section>

            <div className="pm-grid cols-2">
              <section className="pm-panel">
                <div className="pm-panel-head">
                  <div>
                    <span className="pm-panel-kicker">Conduct</span>
                    <h2 className="pm-panel-title">Behavior</h2>
                  </div>
                  <Link to="/student/behavior" className="pm-panel-link">View all <Icon name="chevronRight" size={12} /></Link>
                </div>
                <div className="pf-behavior">
                  <svg width="150" height="150" viewBox="0 0 140 140" role="img" aria-label={`Behavior score ${score != null ? score : 'unavailable'} out of 100`}>
                    <circle cx="70" cy="70" r="50" fill="none" stroke="rgba(255,255,255,.08)" strokeWidth="10" />
                    <circle
                      cx="70" cy="70" r="50" fill="none"
                      stroke={riskColor}
                      strokeWidth="10"
                      strokeLinecap="round"
                      strokeDasharray={circumference}
                      strokeDashoffset={offset}
                      transform="rotate(-90 70 70)"
                      style={{ transition: 'stroke-dashoffset 1s ease' }}
                    />
                    <text x="70" y="66" textAnchor="middle" fill="var(--text-main)" fontSize="28" fontWeight="800" fontFamily="IBM Plex Sans">
                      {score != null ? score : '--'}
                    </text>
                    <text x="70" y="84" textAnchor="middle" fill="var(--text-muted)" fontSize="11">/ 100</text>
                  </svg>
                  <span className="pf-chip" style={{ color: riskColor, borderColor: riskColor }}>{riskLabel}</span>
                </div>
              </section>

              <section className="pm-panel">
                <div className="pm-panel-head">
                  <div>
                    <span className="pm-panel-kicker">Conduct</span>
                    <h2 className="pm-panel-title">Recent warnings</h2>
                  </div>
                  <span className="pm-count-pill has-items">{warnings.length}</span>
                </div>
                {warnings.length === 0 ? (
                  <div className="pf-empty">No warnings — keep it up!</div>
                ) : (
                  <div className="pf-timeline">
                    {warnings.slice(0, 5).map((w, i) => (
                      <div key={i} className={`pf-timeline-item${warningTone(w.level) === 'danger' ? ' is-danger' : ''}`}>
                        <div className="pf-timeline-top">
                          <strong>{w.title || w.reason || 'Warning'}</strong>
                          <span>{w.date ? new Date(w.date).toLocaleDateString() : ''}</span>
                        </div>
                        {w.message && <div className="pf-timeline-note">{w.message}</div>}
                        {w.level && (
                          <span className={`pf-chip is-${warningTone(w.level)}`} style={{ marginTop: 6 }}>
                            {String(w.level).toUpperCase()}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>

            <AccountSecurityCard username={handle} />
            <NotificationPreferences />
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
                  <span className="pm-panel-kicker">Visibility</span>
                  <h2 className="pm-panel-title">Privacy settings</h2>
                </div>
              </div>
              <div className="pf-toggle-row" style={{ cursor: 'default' }}>
                <span className={`pf-toggle-icon ${privacy ? 'is-green' : 'is-amber'}`}>
                  <Icon name={privacy ? 'lock' : 'eye'} size={15} />
                </span>
                <span className="pf-toggle-copy">
                  <strong>{privacy ? 'Private profile' : 'Public profile'}</strong>
                  <small>
                    {privacy
                      ? 'Other students cannot see your details.'
                      : 'Other students can see your name and ID.'}
                  </small>
                </span>
              </div>
              <button
                type="button"
                className={`btn btn-sm ${privacy ? 'btn-outline' : 'btn-primary'}`}
                onClick={togglePrivacy}
                disabled={privacySaving}
                style={{ marginTop: 12, width: '100%' }}
              >
                {privacySaving ? 'Saving…' : privacy ? 'Make public' : 'Make private'}
              </button>
            </section>

            <section className="pm-panel">
              <div className="pm-panel-head">
                <div>
                  <span className="pm-panel-kicker">Shortcuts</span>
                  <h2 className="pm-panel-title">Quick links</h2>
                </div>
              </div>
              <div className="pf-quick-list">
                <Link to="/student/behavior" className="pm-quick">
                  <span className="pm-quick-icon"><Icon name="activity" size={15} /></span>
                  <span className="pm-quick-copy"><strong>View behavior</strong><span>Full conduct record and history</span></span>
                  <Icon name="chevronRight" size={14} />
                </Link>
                <Link to="/security" className="pm-quick">
                  <span className="pm-quick-icon"><Icon name="shield" size={15} /></span>
                  <span className="pm-quick-copy"><strong>Account recovery</strong><span>Recovery questions and sign-in overview</span></span>
                  <Icon name="chevronRight" size={14} />
                </Link>
                <button type="button" className="pm-quick" onClick={() => selectTab('history')}>
                  <span className="pm-quick-icon"><Icon name="history" size={15} /></span>
                  <span className="pm-quick-copy"><strong>Academic history</strong><span>Promotions, transfers and withdrawals</span></span>
                  <Icon name="chevronRight" size={14} />
                </button>
              </div>
            </section>
          </aside>
        </div>
      )}

      {activeTab === 'emergency' && (
        <section className="pm-panel">
          <div className="pm-panel-head">
            <div>
              <span className="pm-panel-kicker">Safety contacts</span>
              <h2 className="pm-panel-title">Emergency contacts</h2>
              <p className="pm-panel-sub">People the school can reach if there is an urgent issue.</p>
            </div>
            <button className="btn btn-outline btn-sm" type="button" onClick={() => setEditOpen(true)}>
              <Icon name="edit" size={14} /> Edit contacts
            </button>
          </div>
          {emergencyContacts.length === 0 ? (
            <div className="pf-empty">No emergency contacts on file.</div>
          ) : (
            <div className="pf-info-grid">
              {emergencyContacts.map((c, i) => (
                <div key={i} className="pf-contact-card">
                  <span className="pf-contact-avatar">{(c.name || '?')[0].toUpperCase()}</span>
                  <span className="pf-contact-copy">
                    <strong>{c.name || 'Contact'}</strong>
                    <span>{[c.relation, c.phone, c.email].filter(Boolean).join(' · ') || 'No contact details'}</span>
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {activeTab === 'medical' && (
        <section className="pm-panel">
          <div className="pm-panel-head">
            <div>
              <span className="pm-panel-kicker">Health file</span>
              <h2 className="pm-panel-title">Medical information</h2>
              <p className="pm-panel-sub">Only the school office uses this information when caring for you.</p>
            </div>
            <button className="btn btn-outline btn-sm" type="button" onClick={() => setEditOpen(true)}>
              <Icon name="edit" size={14} /> Edit medical info
            </button>
          </div>
          {medicalItems.length === 0 ? (
            <div className="pf-empty">No medical information on file.</div>
          ) : (
            <div className="pf-info-grid">
              {medicalItems.map((item) => (
                <div key={item.label} className="pf-info-card">
                  <span>{item.label}</span>
                  <strong>{item.value}</strong>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {activeTab === 'history' && (
        <section className="pm-panel">
          <div className="pm-panel-head">
            <div>
              <span className="pm-panel-kicker">Academic record</span>
              <h2 className="pm-panel-title">Academic history</h2>
              <p className="pm-panel-sub">Promotions, transfers and other changes to your school record.</p>
            </div>
          </div>
          {historyLoading ? (
            <div className="pf-skel" style={{ height: 150 }} />
          ) : historyData.length === 0 ? (
            <div className="pf-empty">No academic history recorded.</div>
          ) : (
            <div className="pf-timeline">
              {historyData.map((h, i) => (
                <div
                  key={i}
                  className={`pf-timeline-item${h.type === 'promotion' ? ' is-success' : h.type === 'withdrawal' ? ' is-danger' : ''}`}
                >
                  <div className="pf-timeline-top">
                    <strong>{h.type}</strong>
                    <span>{h.date ? new Date(h.date).toLocaleDateString() : ''}</span>
                  </div>
                  {(h.fromGrade != null || h.toGrade != null) && (
                    <div className="pf-timeline-note">
                      {h.fromGrade != null ? `Grade ${h.fromGrade}${h.fromSection ? `-${h.fromSection}` : ''}` : ''}
                      {h.toGrade != null ? `${h.fromGrade != null ? ' → ' : ''}Grade ${h.toGrade}` : ''}
                    </div>
                  )}
                  {h.reason && <div className="pf-timeline-note">{h.reason}</div>}
                  {h.notes && <div className="pf-timeline-note" style={{ fontStyle: 'italic' }}>{h.notes}</div>}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {editOpen && (
        <div className="pf-modal-backdrop" onClick={() => setEditOpen(false)}>
          <div
            className="pf-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="student-edit-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="pf-modal-head">
              <div>
                <span className="pm-panel-kicker">Student record</span>
                <h2 id="student-edit-title">Edit profile</h2>
                <p>Update your personal details, safety contacts and health information.</p>
              </div>
              <button
                type="button"
                className="pf-modal-close"
                aria-label="Close edit profile"
                onClick={() => setEditOpen(false)}
              >
                <Icon name="x" size={17} />
              </button>
            </div>

            <div className="pf-modal-body">
              <div className="pf-subhead">Basic information</div>
              <div className="pf-form-grid">
                <div className="pf-field">
                  <label htmlFor="edit-first-name">First name</label>
                  <input id="edit-first-name" value={editForm.first_name} onChange={(e) => setEditForm((f) => ({ ...f, first_name: e.target.value }))} />
                </div>
                <div className="pf-field">
                  <label htmlFor="edit-last-name">Last name</label>
                  <input id="edit-last-name" value={editForm.last_name} onChange={(e) => setEditForm((f) => ({ ...f, last_name: e.target.value }))} />
                </div>
                <div className="pf-field">
                  <label htmlFor="edit-student-id">Student ID</label>
                  <input id="edit-student-id" value={editForm.student_id} onChange={(e) => setEditForm((f) => ({ ...f, student_id: e.target.value }))} />
                </div>
                <div className="pf-field">
                  <label htmlFor="edit-bio">Short bio (max 300)</label>
                  <input id="edit-bio" maxLength={300} value={editForm.bio || ''} onChange={(e) => setEditForm((f) => ({ ...f, bio: e.target.value }))} />
                </div>
              </div>

              <div className="pf-subhead">Emergency contacts</div>
              <div className="pf-contacts">
                {(editForm.emergencyContacts || []).map((c, idx) => (
                  <div key={idx} className="pf-contact-row is-wide">
                    <span className="pf-contact-index">{String(idx + 1).padStart(2, '0')}</span>
                    <input
                      aria-label={`Contact ${idx + 1} name`}
                      placeholder="Name"
                      value={c.name || ''}
                      onChange={(e) => {
                        const contacts = [...(editForm.emergencyContacts || [])];
                        contacts[idx] = { ...contacts[idx], name: e.target.value };
                        setEditForm(f => ({ ...f, emergencyContacts: contacts }));
                      }}
                    />
                    <input
                      aria-label={`Contact ${idx + 1} relation`}
                      placeholder="Relation"
                      value={c.relation || ''}
                      onChange={(e) => {
                        const contacts = [...(editForm.emergencyContacts || [])];
                        contacts[idx] = { ...contacts[idx], relation: e.target.value };
                        setEditForm(f => ({ ...f, emergencyContacts: contacts }));
                      }}
                    />
                    <input
                      aria-label={`Contact ${idx + 1} phone`}
                      placeholder="Phone"
                      value={c.phone || ''}
                      onChange={(e) => {
                        const contacts = [...(editForm.emergencyContacts || [])];
                        contacts[idx] = { ...contacts[idx], phone: e.target.value };
                        setEditForm(f => ({ ...f, emergencyContacts: contacts }));
                      }}
                    />
                    <input
                      aria-label={`Contact ${idx + 1} email`}
                      placeholder="Email"
                      value={c.email || ''}
                      onChange={(e) => {
                        const contacts = [...(editForm.emergencyContacts || [])];
                        contacts[idx] = { ...contacts[idx], email: e.target.value };
                        setEditForm(f => ({ ...f, emergencyContacts: contacts }));
                      }}
                    />
                    <button
                      type="button"
                      className="pf-contact-remove"
                      aria-label={`Remove contact ${idx + 1}`}
                      onClick={() => {
                        const contacts = [...(editForm.emergencyContacts || [])];
                        contacts.splice(idx, 1);
                        setEditForm(f => ({ ...f, emergencyContacts: contacts }));
                      }}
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
                  onClick={() => {
                    setEditForm(f => ({ ...f, emergencyContacts: [...(f.emergencyContacts || []), { name: '', relation: '', phone: '', email: '' }] }));
                  }}
                >
                  <Icon name="plus" size={14} /> Add contact
                </button>
              </div>

              <div className="pf-subhead">Medical information</div>
              <div className="pf-form-grid">
                <div className="pf-field">
                  <label htmlFor="edit-blood">Blood type</label>
                  <input id="edit-blood" placeholder="e.g. O+" value={editForm.medicalInfo?.bloodType || ''} onChange={(e) => setEditForm(f => ({ ...f, medicalInfo: { ...f.medicalInfo, bloodType: e.target.value } }))} />
                </div>
                <div className="pf-field">
                  <label htmlFor="edit-allergies">Allergies</label>
                  <input id="edit-allergies" value={editForm.medicalInfo?.allergies || ''} onChange={(e) => setEditForm(f => ({ ...f, medicalInfo: { ...f.medicalInfo, allergies: e.target.value } }))} />
                </div>
                <div className="pf-field">
                  <label htmlFor="edit-medications">Medications</label>
                  <input id="edit-medications" value={editForm.medicalInfo?.medications || ''} onChange={(e) => setEditForm(f => ({ ...f, medicalInfo: { ...f.medicalInfo, medications: e.target.value } }))} />
                </div>
                <div className="pf-field">
                  <label htmlFor="edit-conditions">Conditions</label>
                  <input id="edit-conditions" value={editForm.medicalInfo?.conditions || ''} onChange={(e) => setEditForm(f => ({ ...f, medicalInfo: { ...f.medicalInfo, conditions: e.target.value } }))} />
                </div>
              </div>

              <div className="pf-subhead">Previous school</div>
              <div className="pf-form-grid">
                <div className="pf-field is-full">
                  <label htmlFor="edit-prev-name">School name</label>
                  <input id="edit-prev-name" value={editForm.previousSchool?.name || ''} onChange={(e) => setEditForm(f => ({ ...f, previousSchool: { ...f.previousSchool, name: e.target.value } }))} />
                </div>
                <div className="pf-field is-full">
                  <label htmlFor="edit-prev-address">Address</label>
                  <input id="edit-prev-address" value={editForm.previousSchool?.address || ''} onChange={(e) => setEditForm(f => ({ ...f, previousSchool: { ...f.previousSchool, address: e.target.value } }))} />
                </div>
                <div className="pf-field">
                  <label htmlFor="edit-prev-from">Attended from</label>
                  <input id="edit-prev-from" type="date" value={editForm.previousSchool?.attendedFrom || ''} onChange={(e) => setEditForm(f => ({ ...f, previousSchool: { ...f.previousSchool, attendedFrom: e.target.value } }))} />
                </div>
                <div className="pf-field">
                  <label htmlFor="edit-prev-to">Attended to</label>
                  <input id="edit-prev-to" type="date" value={editForm.previousSchool?.attendedTo || ''} onChange={(e) => setEditForm(f => ({ ...f, previousSchool: { ...f.previousSchool, attendedTo: e.target.value } }))} />
                </div>
                <div className="pf-field is-full">
                  <label htmlFor="edit-prev-reason">Reason for leaving</label>
                  <input id="edit-prev-reason" value={editForm.previousSchool?.leavingReason || ''} onChange={(e) => setEditForm(f => ({ ...f, previousSchool: { ...f.previousSchool, leavingReason: e.target.value } }))} />
                </div>
              </div>

              {editError && <div className="pf-alert is-error"><Icon name="alertCircle" size={15} /> {editError}</div>}
            </div>

            <div className="pf-modal-foot">
              <button type="button" className="btn btn-ghost" onClick={() => setEditOpen(false)}>Cancel</button>
              <button type="button" className="btn btn-primary" onClick={saveProfile} disabled={editSaving}>
                <Icon name="check" size={15} /> {editSaving ? 'Saving…' : 'Save changes'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
