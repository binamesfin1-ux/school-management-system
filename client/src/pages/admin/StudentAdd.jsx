import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useRoleFlags } from '../../utils/portal';
import api from '../../api';
import { EnrollSection, EnrollFile, EnrollNav, EnrollProgress } from '../../components/enroll';
import { progressOf } from '../../components/enrollProgress';
import '../pages.css';
import '../enroll.css';

// Bytes, and the same ceilings the server enforces. Checked here as well so a
// 40 MB phone photo is refused with a sentence instead of a failed upload.
// Mirrors PHOTO_MB / DOC_MB in server/src/utils/uploadLimits.js. Kept in step so the
// browser rejects an oversized file before spending the upload, and the server's 413
// (which fires if the browser check is bypassed) quotes the same number.
const MAX_PHOTO_MB = 5;
const MAX_DOC_MB = 10;

const DIETS = ['regular', 'vegetarian', 'vegan', 'halal', 'no-beef', 'no-pork', 'gluten-free', 'diabetic', 'other'];

// Same options the public wizard offers, so a Payment row reads identically no
// matter which door the student came through.
const PAY_METHODS = ['Receipt', 'Telebirr', 'CBE Birr', 'Bank Transfer', 'Mobile Banking'];

export default function AdminStudentAdd() {
  const { isRegistrar, base } = useRoleFlags();
  const navigate = useNavigate();
  const [form, setForm] = useState({
    // --- student ---
    firstName: '', lastName: '', sex: 'M', age: '', phone: '', email: '',
    faydaId: '', allergies: '', diet: 'regular', dietNote: '',
    // --- grade ---
    grade: '', section: '', stream: '', academicYear: String(new Date().getFullYear()),
    // --- account ---
    studentId: '', password: '',
    // --- guardian ---
    guardianName: '', guardianPhone: '', guardianAge: '', guardianEmail: '',
    guardianOccupation: '', guardianFaydaId: '', parentPassword: '',
    // --- health / history (the wizard collects these on paper) ---
    medicalAllergies: '', medicalMedications: '', medicalConditions: '', bloodType: '',
    previousSchoolName: '', previousSchoolAddress: '', previousSchoolFrom: '', previousSchoolTo: '', leavingReason: '',
    // --- payment ---
    paymentMethod: '', paymentReference: '', paymentAmount: ''
  });
  const [files, setFiles] = useState({});
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  // The school's own payment rules decide whether this section appears at all, so
  // they are read before rendering rather than hard-coded. Falls back to the same
  // default the wizard uses when a school has never saved settings.
  const [pay, setPay] = useState({ mode: 'optional', amount: 0, currency: 'ETB', receiptRequired: true, accountNumber: '' });
  const [yearState, setYearState] = useState({ loading: true, year: null, error: '' });

  useEffect(() => {
    let alive = true;
    api.get('/registrar/payment-settings')
      .then((res) => {
        if (!alive) return;
        const s = res.data?.settings;
        if (s) setPay(s);
      })
      .catch(() => {});
    api.get('/academic/current')
      .then((res) => {
        if (!alive) return;
        const year = res.data?.academicYear || null;
        setYearState({ loading: false, year, error: '' });
        if (year && year.status === 'current') {
          setForm((prev) => ({ ...prev, academicYear: year.name }));
        }
      })
      .catch((err) => {
        if (!alive) return;
        setYearState({
          loading: false,
          year: null,
          error: err.response?.data?.error || 'The current academic year could not be loaded.'
        });
      });
    return () => { alive = false; };
  }, []);

  // Enrollment is admissions work. The registrar owns it outright; the director
  // can see the form but the server refuses their submission.
  if (!isRegistrar) {
    return (
      <div className="page fade-in">
        <div className="empty" style={{ paddingTop: 80 }}>
          <div style={{ fontSize: 48, marginBottom: 16 }}>🔒</div>
          <div style={{ fontSize: 18, fontWeight: 600, marginBottom: 8 }}>Admissions Only</div>
          <div className="text-muted">
            Only the registrar can enroll students. Ask the admissions office to add this student.
          </div>
        </div>
      </div>
    );
  }

  const handleChange = (e) => {
    const { name, value } = e.target;
    setForm((prev) => ({ ...prev, [name]: value }));
  };

  const pick = (name, file) => setFiles((prev) => ({ ...prev, [name]: file }));

  const showStream = Number(form.grade) > 10;
  const payActive = pay.mode !== 'free';
  const payRequired = pay.mode === 'required';
  const registrationYear = yearState.year && yearState.year.status === 'current' ? yearState.year : null;
  const registrationBlocked = !yearState.loading && !registrationYear;

  const required = {
    'First name': !!form.firstName,
    'Last name': !!form.lastName,
    'Grade': !!form.grade,
    'Section': !!form.section,
    'Academic year': !!registrationYear
  };
  if (showStream) required['Stream'] = !!form.stream;
  if (payRequired) {
    required['Receipt'] = !!files.receipt;
    required['Reference'] = !!String(form.paymentReference || '').trim();
  }
  const progress = progressOf(required);

  const navItems = [
    { id: 'sec-student', label: 'Student', done: !!(form.firstName && form.lastName) },
    { id: 'sec-enrollment', label: 'Enrollment', done: !!(form.grade && form.section && (!showStream || form.stream)) },
    { id: 'sec-guardian', label: 'Guardian', done: !!(form.guardianName || form.guardianPhone || form.guardianEmail) },
    { id: 'sec-health', label: 'Health & Records', done: !!(form.allergies || form.medicalConditions || form.previousSchoolName) }
  ];
  if (payActive) {
    navItems.push({ id: 'sec-payment', label: 'Payment', done: payRequired ? !!(files.receipt && form.paymentReference) : true });
  }

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (yearState.loading) {
      setError('The current academic year is still loading. Try again in a moment.');
      return;
    }
    if (!registrationYear) {
      setError('No current academic year is configured. Student registration is temporarily unavailable. Please contact the Academics team to create and activate an academic year.');
      return;
    }

    // Photos are held to a smaller ceiling than scans and documents, so the cap
    // is per field rather than one number for the whole form.
    const DOC_FIELDS = ['reportCard', 'studentFayda', 'parentFayda', 'receipt'];
    const oversized = Object.entries(files).find(([field, f]) =>
      f && f.size > (DOC_FIELDS.includes(field) ? MAX_DOC_MB : MAX_PHOTO_MB) * 1024 * 1024
    );
    if (oversized) {
      setError(`"${oversized[1].name}" is too large. Photos must be under ${MAX_PHOTO_MB} MB and documents under ${MAX_DOC_MB} MB.`);
      return;
    }
    if (form.password && form.password.length < 6) {
      setError('The student password must be at least 6 characters.');
      return;
    }
    if (form.parentPassword && form.parentPassword.length < 6) {
      setError('The guardian password must be at least 6 characters.');
      return;
    }
    // Mirrors the server's rules so the registrar is told what is missing before a
    // round trip. The server still enforces both -- this is convenience, not the
    // gate.
    if (payRequired) {
      if (!files.receipt) {
        setError('This school requires payment. Upload a receipt to continue.');
        return;
      }
      if (!String(form.paymentReference || '').trim()) {
        setError('Enter the receipt reference so the payment can be traced.');
        return;
      }
    }

    setLoading(true);
    try {
      const fd = new FormData();
      fd.append('firstName', form.firstName);
      fd.append('lastName', form.lastName);
      fd.append('sex', form.sex);
      fd.append('age', form.age);
      fd.append('phone', form.phone);
      fd.append('email', form.email);
      fd.append('faydaId', form.faydaId);
      fd.append('allergies', form.allergies);
      fd.append('diet', form.diet);
      fd.append('dietNote', form.dietNote);
      fd.append('grade', form.grade);
      fd.append('section', form.section);
      if (showStream) fd.append('stream', form.stream);
      fd.append('academicYear', registrationYear.name);
      fd.append('studentId', form.studentId);
      fd.append('password', form.password);
      fd.append('guardianName', form.guardianName);
      fd.append('guardianPhone', form.guardianPhone);
      fd.append('guardianAge', form.guardianAge);
      fd.append('guardianEmail', form.guardianEmail);
      fd.append('guardianOccupation', form.guardianOccupation);
      fd.append('guardianFaydaId', form.guardianFaydaId);
      fd.append('parentPassword', form.parentPassword);
      if (payActive) {
        if (form.paymentMethod) fd.append('paymentMethod', form.paymentMethod);
        if (form.paymentReference) fd.append('paymentReference', form.paymentReference);
        // Blank falls back to the school's configured fee, which is what the
        // wizard does too.
        if (form.paymentAmount) fd.append('paymentAmount', form.paymentAmount);
      }
      fd.append('medicalInfo', JSON.stringify({
        allergies: form.medicalAllergies,
        medications: form.medicalMedications,
        conditions: form.medicalConditions,
        bloodType: form.bloodType
      }));
      fd.append('previousSchool', JSON.stringify({
        name: form.previousSchoolName,
        address: form.previousSchoolAddress,
        attendedFrom: form.previousSchoolFrom,
        attendedTo: form.previousSchoolTo,
        leavingReason: form.leavingReason
      }));
      for (const [field, file] of Object.entries(files)) {
        if (file) fd.append(field, file);
      }

      const res = await api.post('/admin/students', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      const created = res.data.student;
      const parent = res.data.parent;

      // The registrar has to hand the family its credentials. Show them once,
      // here, rather than making the office look them up afterwards.
      const lines = [`Student ID: ${created.studentId}`];
      if (form.password) {
        lines.push(`Student password: ${form.password}`);
      } else {
        lines.push(`Student password: ${created.mustChangePassword ? 'school default, must be changed at first sign-in' : '—'}`);
      }
      if (parent) {
        lines.push('', `Guardian username: ${parent.username}`);
        if (form.parentPassword) lines.push(`Guardian password: ${form.parentPassword}`);
        else lines.push('Guardian password: generated, must be reset at first sign-in');
      }
      window.alert(`Student enrolled.\n\n${lines.join('\n')}`);
      navigate(`${base}/students`);
    } catch (err) {
      const code = err.response?.data?.code;
      if (code === 'no_current_academic_year') {
        setYearState({ loading: false, year: null, error: err.response?.data?.error || '' });
      } else if (code === 'stale_academic_year') {
        setYearState((prev) => ({
          ...prev,
          year: prev.year ? { ...prev.year, name: err.response?.data?.currentAcademicYear || prev.year.name } : prev.year
        }));
      }
      setError(err.response?.data?.error || 'Failed to add student.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="page fade-in">
      <div className="enroll-wrap">
        <header className="enroll-hero">
          <div className="enroll-hero-top">
            <div>
              <span className="enroll-hero-kicker">Registrar · Admissions</span>
              <h1 className="enroll-hero-title">Enroll a Student</h1>
              <p className="enroll-hero-sub">
                Everything the online registration form asks for, on one page. A family that
                walked in can be enrolled here without being sent home to fill in a web form.
              </p>
            </div>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => navigate(`${base}/students`)}>
              ← Back to students
            </button>
          </div>
          <EnrollProgress
            done={progress.done}
            total={progress.total}
            pct={progress.pct}
            label="Required details completed"
          />
        </header>

        <div className="enroll-layout">
          <EnrollNav items={navItems} />

          <form onSubmit={handleSubmit} style={{ minWidth: 0 }}>
            {yearState.loading && (
              <div className="alert" role="status" style={{ marginBottom: 16 }}>
                Checking the school’s current academic year...
              </div>
            )}
            {registrationBlocked && (
              <div className="alert alert-error" role="alert" style={{ marginBottom: 16 }}>
                <div>
                  <strong>Student registration is temporarily unavailable.</strong>
                  <p style={{ marginTop: 6 }}>
                    {yearState.error || 'No current academic year is configured. Student registration is temporarily unavailable. Please contact the Academics team to create and activate an academic year.'}
                  </p>
                </div>
              </div>
            )}
            <EnrollSection
              id="sec-student"
              icon="user"
              title="Student Details"
              subtitle="Identity and contact information for the new student."
            >
              <div className="form-grid">
                <div className="form-field">
                  <label>First Name <span className="req">*</span></label>
                  <input name="firstName" placeholder="First name" value={form.firstName} onChange={handleChange} required />
                </div>
                <div className="form-field">
                  <label>Last Name <span className="req">*</span></label>
                  <input name="lastName" placeholder="Last name" value={form.lastName} onChange={handleChange} required />
                </div>
                <div className="form-field">
                  <label>Sex</label>
                  <select name="sex" value={form.sex} onChange={handleChange}>
                    <option value="M">Male</option>
                    <option value="F">Female</option>
                  </select>
                </div>
                <div className="form-field">
                  <label>Age</label>
                  <input name="age" type="number" min="5" max="25" placeholder="Age" value={form.age} onChange={handleChange} />
                </div>
                <div className="form-field">
                  <label>Phone</label>
                  <input name="phone" placeholder="Phone" value={form.phone} onChange={handleChange} />
                </div>
                <div className="form-field">
                  <label>Email</label>
                  <input name="email" type="email" placeholder="name@example.com" value={form.email} onChange={handleChange} />
                </div>
                <div className="form-field">
                  <label>Fayda ID</label>
                  <input name="faydaId" placeholder="National ID" value={form.faydaId} onChange={handleChange} />
                </div>
                <EnrollFile
                  label={`Student Photo (max ${MAX_PHOTO_MB} MB)`}
                  name="studentPhoto"
                  accept="image/*"
                  maxMb={MAX_PHOTO_MB}
                  file={files.studentPhoto}
                  onPick={pick}
                />
                <EnrollFile
                  label={`Fayda ID Scan (max ${MAX_DOC_MB} MB)`}
                  name="studentFayda"
                  accept="image/*,.pdf"
                  maxMb={MAX_DOC_MB}
                  file={files.studentFayda}
                  onPick={pick}
                />
                <EnrollFile
                  label={`Previous Report Card (max ${MAX_DOC_MB} MB)`}
                  name="reportCard"
                  accept="image/*,.pdf"
                  maxMb={MAX_DOC_MB}
                  file={files.reportCard}
                  onPick={pick}
                />
              </div>
            </EnrollSection>

            <EnrollSection
              id="sec-enrollment"
              icon="grad"
              title="Grade & Enrollment"
              subtitle="Placement and the student's login for the portal."
            >
              <div className="form-grid">
                <div className="form-field">
                  <label>Grade <span className="req">*</span></label>
                  <select name="grade" value={form.grade} onChange={handleChange} required>
                    <option value="">Select</option>
                    {[7, 8, 9, 10, 11, 12].map(g => <option key={g} value={g}>Grade {g}</option>)}
                  </select>
                </div>
                <div className="form-field">
                  <label>Section <span className="req">*</span></label>
                  <input name="section" placeholder="e.g. A" value={form.section} onChange={handleChange} required />
                </div>
                {showStream && (
                  <div className="form-field">
                    <label>Stream <span className="req">*</span></label>
                    <select name="stream" value={form.stream} onChange={handleChange} required>
                      <option value="">Select</option>
                      <option value="Social Science">Social Science</option>
                      <option value="Natural Science">Natural Science</option>
                    </select>
                  </div>
                )}
                <div className="form-field">
                  <label>Academic Year</label>
                  <input
                    name="academicYear"
                    value={registrationYear?.name || ''}
                    readOnly
                    placeholder={yearState.loading ? 'Loading...' : 'Set by Academics'}
                    aria-readonly="true"
                  />
                  <span className="text-muted" style={{ fontSize: 12 }}>
                    The current year is assigned by the server and cannot be typed over.
                  </span>
                </div>
                <div className="form-field">
                  <label>Student ID</label>
                  <input name="studentId" placeholder="Auto-generated if left blank" value={form.studentId} onChange={handleChange} />
                </div>
                <div className="form-field">
                  <label>Student Password</label>
                  <input name="password" type="password" minLength={6} autoComplete="new-password"
                    placeholder="Blank = school default, changed at first sign-in" value={form.password} onChange={handleChange} />
                </div>
              </div>
            </EnrollSection>

            <EnrollSection
              id="sec-guardian"
              icon="users"
              title="Parent / Guardian"
              subtitle="A guardian name creates their family-portal account and links it to this student. Leave it blank if the family has no account yet."
            >
              <div className="form-grid">
                <div className="form-field wide">
                  <label>Guardian Full Name</label>
                  <input name="guardianName" placeholder="Full name" value={form.guardianName} onChange={handleChange} />
                </div>
                <div className="form-field">
                  <label>Guardian Phone</label>
                  <input name="guardianPhone" placeholder="Phone" value={form.guardianPhone} onChange={handleChange} />
                </div>
                <div className="form-field">
                  <label>Guardian Age</label>
                  <input name="guardianAge" type="number" min="18" max="100" placeholder="Age" value={form.guardianAge} onChange={handleChange} />
                </div>
                <div className="form-field">
                  <label>Guardian Email</label>
                  <input name="guardianEmail" type="email" placeholder="name@example.com" value={form.guardianEmail} onChange={handleChange} />
                </div>
                <div className="form-field">
                  <label>Occupation</label>
                  <input name="guardianOccupation" placeholder="Occupation" value={form.guardianOccupation} onChange={handleChange} />
                </div>
                <div className="form-field">
                  <label>Guardian Fayda ID</label>
                  <input name="guardianFaydaId" placeholder="National ID" value={form.guardianFaydaId} onChange={handleChange} />
                </div>
                <div className="form-field">
                  <label>Guardian Password</label>
                  <input name="parentPassword" type="password" minLength={6} autoComplete="new-password"
                    placeholder="Blank = generated, reset at first sign-in" value={form.parentPassword} onChange={handleChange} />
                </div>
                <EnrollFile
                  label={`Guardian Photo (max ${MAX_PHOTO_MB} MB)`}
                  name="parentPhoto"
                  accept="image/*"
                  maxMb={MAX_PHOTO_MB}
                  file={files.parentPhoto}
                  onPick={pick}
                />
                <EnrollFile
                  label={`Guardian Fayda Scan (max ${MAX_DOC_MB} MB)`}
                  name="parentFayda"
                  accept="image/*,.pdf"
                  maxMb={MAX_DOC_MB}
                  file={files.parentFayda}
                  onPick={pick}
                />
              </div>
            </EnrollSection>

            <EnrollSection
              id="sec-health"
              icon="heart"
              title="Health & Previous School"
              subtitle="Meal needs, medical notes and where the student came from."
            >
              <div className="form-grid">
                <div className="form-field">
                  <label>Diet</label>
                  <select name="diet" value={form.diet} onChange={handleChange}>
                    {DIETS.map(d => <option key={d} value={d}>{d}</option>)}
                  </select>
                </div>
                <div className="form-field half">
                  <label>Allergies (comma separated)</label>
                  <input name="allergies" placeholder="e.g. peanuts, dust" value={form.allergies} onChange={handleChange} />
                </div>
                <div className="form-field half">
                  <label>Diet Notes</label>
                  <input name="dietNote" placeholder="Anything the kitchen should know" value={form.dietNote} onChange={handleChange} />
                </div>
                <div className="form-field half">
                  <label>Medical Allergies</label>
                  <input name="medicalAllergies" value={form.medicalAllergies} onChange={handleChange} />
                </div>
                <div className="form-field half">
                  <label>Medications</label>
                  <input name="medicalMedications" value={form.medicalMedications} onChange={handleChange} />
                </div>
                <div className="form-field half">
                  <label>Medical Conditions</label>
                  <input name="medicalConditions" value={form.medicalConditions} onChange={handleChange} />
                </div>
                <div className="form-field">
                  <label>Blood Type</label>
                  <input name="bloodType" placeholder="e.g. O+" value={form.bloodType} onChange={handleChange} />
                </div>
                <div className="form-field half">
                  <label>Previous School</label>
                  <input name="previousSchoolName" placeholder="School name" value={form.previousSchoolName} onChange={handleChange} />
                </div>
                <div className="form-field half">
                  <label>Previous School Address</label>
                  <input name="previousSchoolAddress" value={form.previousSchoolAddress} onChange={handleChange} />
                </div>
                <div className="form-field">
                  <label>Attended From</label>
                  <input name="previousSchoolFrom" type="date" value={form.previousSchoolFrom} onChange={handleChange} />
                </div>
                <div className="form-field">
                  <label>Attended To</label>
                  <input name="previousSchoolTo" type="date" value={form.previousSchoolTo} onChange={handleChange} />
                </div>
                <div className="form-field half">
                  <label>Leaving Reason</label>
                  <input name="leavingReason" value={form.leavingReason} onChange={handleChange} />
                </div>
              </div>
            </EnrollSection>

            {/* Hidden entirely when the school charges nothing, so the registrar is not
                asked for payment that does not apply. */}
            {payActive && (
              <EnrollSection
                id="sec-payment"
                icon="wallet"
                title="Payment"
                subtitle={payRequired
                  ? `This school requires ${pay.currency || 'ETB'} ${Number(pay.amount || 0).toLocaleString()} before enrolling a student.`
                  : `This school charges ${pay.currency || 'ETB'} ${Number(pay.amount || 0).toLocaleString()}. Record the payment only if you collected it.`}
                tag={payRequired
                  ? <span className="tag tag-red">Required</span>
                  : <span className="tag tag-amber">Optional</span>}
              >
                {pay.accountNumber && (
                  <p className="text-muted" style={{ fontSize: 12, marginBottom: 14 }}>
                    Pay to account: <strong style={{ color: 'var(--text-main)' }}>{pay.accountNumber}</strong>
                  </p>
                )}
                <div className="form-grid">
                  <div className="form-field">
                    <label>Method</label>
                    <select name="paymentMethod" value={form.paymentMethod} onChange={handleChange}>
                      <option value="">Select...</option>
                      {PAY_METHODS.map(m => <option key={m} value={m}>{m}</option>)}
                    </select>
                  </div>
                  <div className="form-field">
                    <label>Receipt Reference {payRequired && <span className="req">*</span>}</label>
                    <input
                      name="paymentReference"
                      placeholder="Transaction / receipt no."
                      value={form.paymentReference}
                      onChange={handleChange}
                    />
                  </div>
                  <div className="form-field">
                    <label>Amount Collected ({pay.currency || 'ETB'})</label>
                    <input
                      name="paymentAmount"
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder={String(pay.amount || 0)}
                      value={form.paymentAmount}
                      onChange={handleChange}
                    />
                  </div>
                  <EnrollFile
                    label={`Payment Receipt (max ${MAX_DOC_MB} MB)`}
                    name="receipt"
                    accept=".jpg,.jpeg,.png,.webp,.pdf"
                    maxMb={MAX_DOC_MB}
                    file={files.receipt}
                    onPick={pick}
                    wide
                    hint={payRequired ? 'Required to enrol this student.' : 'Optional.'}
                  />
                </div>
              </EnrollSection>
            )}

            {error && (
              <div className="alert alert-error" role="alert">
                {error}
              </div>
            )}

            <div className="enroll-actions">
              <span className="enroll-actions-note">
                {progress.done === progress.total
                  ? 'All required details are complete.'
                  : `${progress.total - progress.done} required field${progress.total - progress.done === 1 ? '' : 's'} left.`}
              </span>
              <button type="button" className="btn btn-ghost" onClick={() => navigate(`${base}/students`)}>Cancel</button>
              <button className="btn btn-primary btn-lg" disabled={loading || yearState.loading || registrationBlocked}>
                {loading ? 'Saving...' : 'Enroll Student'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
