import React, { useState, useEffect } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { useRoleFlags } from '../../utils/portal';
import { P } from '../../auth/permissions';
import api from '../../api';
import Icon from '../../components/Icon';
import RowMenu from '../../components/ui/RowMenu';
import EvidenceThumb from '../../components/EvidenceThumb';
import '../pages.css';

const EMPTY_ADDRESS = { country: '', region: '', city: '', subCity: '', woreda: '', kebele: '', houseNumber: '', street: '', postal: '' };
const EMPTY_MEDICAL = { allergies: '', medications: '', conditions: '', bloodType: '' };
const EMPTY_PREVIOUS = { name: '', address: '', attendedFrom: '', attendedTo: '', leavingReason: '' };

const DOC_TYPES = [
  ['identity', 'Identity'],
  ['birth-certificate', 'Birth certificate'],
  ['report-card', 'Report card'],
  ['transfer-letter', 'Transfer letter'],
  ['medical', 'Medical'],
  ['fee-clearance', 'Fee clearance'],
  ['other', 'Other']
];

// The date input wants yyyy-mm-dd; the server stores a full timestamp. Turn the
// stored value into something the plain input can round-trip without an error.
function toDateInput(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export default function AdminStudentEdit() {
  const { id } = useParams();
  const { isRegistrar, isAcademic, base, can } = useRoleFlags();
  const navigate = useNavigate();
  const [form, setForm] = useState({
    studentId: '', firstName: '', lastName: '', sex: 'M', age: '',
    grade: '', section: '', stream: '', academicYear: '', email: '',
    phone: '', faydaId: '', allergies: '', diet: 'regular', dietNote: '',
    medicalInfo: { ...EMPTY_MEDICAL },
    previousSchool: { ...EMPTY_PREVIOUS },
    address: { ...EMPTY_ADDRESS },
    emergencyContacts: [],
    admissionDate: '', admittedGrade: '', admissionNotes: ''
  });
  const [documents, setDocuments] = useState([]);
  const [timeline, setTimeline] = useState([]);
  const [examEvidence, setExamEvidence] = useState([]);
  const [evidenceState, setEvidenceState] = useState('loading');
  const [upload, setUpload] = useState({ file: null, type: 'other', description: '' });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.get('/admin/students')
      .then((res) => {
        const list = res.data.students || res.data || [];
        const student = list.find((s) => s._id === id);
        if (!student) { setError('Student not found.'); return; }
        const allergies = Array.isArray(student.allergies)
          ? student.allergies.join(', ')
          : (student.allergies || '');
        setForm({
          studentId: student.student_id || student.studentId || '',
          firstName: student.first_name || student.firstName || '',
          lastName: student.last_name || student.lastName || '',
          sex: student.sex || 'M',
          age: student.age || '',
          grade: student.grade || student.grade_level || '',
          section: student.section || '',
          stream: student.stream || '',
          academicYear: student.academic_year || student.academicYear || '',
          email: student.email || '',
          phone: student.phone || '',
          faydaId: student.faydaId || student.fayda_id || '',
          allergies,
          diet: student.diet || 'regular',
          dietNote: student.dietNote || '',
          medicalInfo: { ...EMPTY_MEDICAL, ...student.medicalInfo },
          previousSchool: { ...EMPTY_PREVIOUS, ...student.previousSchool },
          address: { ...EMPTY_ADDRESS, ...student.address },
          emergencyContacts: Array.isArray(student.emergencyContacts) ? student.emergencyContacts.map((c) => ({ ...c })) : [],
          admissionDate: toDateInput(student.admissionDate),
          admittedGrade: student.admittedGrade || '',
          admissionNotes: student.admissionNotes || ''
        });
        setDocuments(
          Array.isArray(student.documents)
            ? student.documents.map((d) => ({ ...d }))
            : []
        );
      })
      .catch(() => setError('Failed to load student data.'))
      .finally(() => setLoading(false));

    api.get(`/admin/students/${id}/timeline`)
      .then((res) => setTimeline(res.data.timeline || []))
      .catch(() => setTimeline([]));

    setEvidenceState('loading');
    api.get(`/admin/students/${id}/exam-evidence`)
      .then((res) => {
        setExamEvidence(res.data.evidence || []);
        setEvidenceState('ready');
      })
      .catch(() => {
        setExamEvidence([]);
        setEvidenceState('error');
      });
  }, [id]);

  // Correcting an enrolled student record is admissions work: the registrar owns
  // names, IDs and enrollment details. The academic coordinator may only move a
  // student between classes (grade/section/stream); the director may read the
  // record but the server refuses their changes.
  const canPlacement = isRegistrar || isAcademic;
  if (!canPlacement) {
    return (
      <div className="page fade-in">
        <div className="empty" style={{ paddingTop: 80 }}>
          <div style={{ fontSize: 48, marginBottom: 16 }}>🔒</div>
          <div style={{ fontSize: 18, fontWeight: 600, marginBottom: 8 }}>Admissions Only</div>
          <div className="text-muted">
            Only the registrar and the academic coordinator can change a student record. Ask the admissions office for changes.
          </div>
        </div>
      </div>
    );
  }

  const handleChange = (e) => {
    const { name, value } = e.target;
    setForm((prev) => ({ ...prev, [name]: value }));
  };

  // The academic coordinator's form is placement-only: grade, section, stream.
  // Everything else renders read-only for them so the server's field guard is
  // also visible in the UI (item 7).
  const academicOnly = isAcademic && !isRegistrar;
  const fieldProps = { disabled: academicOnly, readOnly: academicOnly };
  const academicNote = academicOnly
    ? 'Academic coordinator mode: only grade, section and stream can be changed; the rest is read-only.'
    : null;

  const handleNested = (group, field) => (e) => {
    const value = e.target.value;
    setForm((prev) => ({ ...prev, [group]: { ...prev[group], [field]: value } }));
  };

  const handleContactChange = (index, field) => (e) => {
    const value = field === 'isPrimary' ? e.target.checked : e.target.value;
    setForm((prev) => {
      const contacts = prev.emergencyContacts.map((c, i) => (i === index ? { ...c, [field]: value } : c));
      if (field === 'isPrimary' && value) {
        return {
          ...prev,
          emergencyContacts: contacts.map((c, i) => ({ ...c, isPrimary: i === index }))
        };
      }
      return { ...prev, emergencyContacts: contacts };
    });
  };

  const addContact = () => {
    setForm((prev) => ({
      ...prev,
      emergencyContacts: [...prev.emergencyContacts, { name: '', relation: '', phone: '', altPhone: '', email: '', address: '', isPrimary: prev.emergencyContacts.length === 0 }]
    }));
  };

  const removeContact = (index) => {
    setForm((prev) => ({
      ...prev,
      emergencyContacts: prev.emergencyContacts
        .filter((_, i) => i !== index)
        .map((c, i) => (i === 0 ? { ...c, isPrimary: true } : c))
    }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setSaving(true);
    try {
      // Academic coordinators must only ever move the student between classes
      // (item 7). Strip everything but the placement fields so a stale form
      // value can never leak into the record the registrar owns.
      if (academicOnly) {
        const payload = {
          grade: form.grade ? Number(form.grade) : '',
          section: form.section,
          stream: form.stream || ''
        };
        if (Number(payload.grade) <= 10) delete payload.stream;
        await api.put(`/admin/students/${id}`, payload);
        navigate(`${base}/students`);
        return;
      }
      const payload = {
        ...form,
        age: form.age ? Number(form.age) : '',
        grade: form.grade ? Number(form.grade) : '',
        allergies: form.allergies,
        medicalInfo: JSON.stringify(form.medicalInfo),
        previousSchool: JSON.stringify(form.previousSchool),
        address: JSON.stringify(form.address),
        emergencyContacts: JSON.stringify(form.emergencyContacts),
        admissionDate: form.admissionDate || null,
        admittedGrade: form.admittedGrade ? Number(form.admittedGrade) : '',
        admissionNotes: form.admissionNotes
      };
      if (Number(payload.grade) <= 10) delete payload.stream;
      await api.put(`/admin/students/${id}`, payload);
      navigate(`${base}/students`);
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to update student.');
    } finally {
      setSaving(false);
    }
  };

  const handleDocUpload = async (e) => {
    e.preventDefault();
    if (!upload.file) { setError('Choose a file first.'); return; }
    setError('');
    const fd = new FormData();
    fd.append('file', upload.file);
    fd.append('type', upload.type);
    fd.append('description', upload.description);
    try {
      const res = await api.post(`/admin/students/${id}/documents`, fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      setDocuments((docs) => [...docs, res.data.document]);
      setUpload({ file: null, type: 'other', description: '' });
    } catch (err) {
      setError(err.response?.data?.error || 'Upload failed.');
    }
  };

  const handleDocDelete = async (docId, name) => {
    if (!window.confirm(`Delete "${name}" from this student's record?`)) return;
    setError('');
    try {
      await api.delete(`/admin/students/${id}/documents/${docId}`);
      setDocuments((docs) => docs.filter((d) => String(d._id) !== String(docId)));
    } catch (err) {
      setError(err.response?.data?.error || 'Delete failed.');
    }
  };

  if (loading) return <div className="page"><div className="spinner" /></div>;

  const showStream = Number(form.grade) > 10;
  const canManageDocs = can(P.STUDENTS_DOCUMENTS);
  const kb = (b) => (b ? `${Math.max(1, Math.round(b / 1024))} KB` : '');

  return (
    <div className="page fade-in">
      <div className="page-head">
        <h2 className="page-title" style={{ marginBottom: 0 }}>Edit Student</h2>
      </div>

      {academicNote && (
        <div className="glass" style={{ padding: '10px 14px', marginBottom: 12, border: '1px solid var(--primary)', color: 'var(--primary)', fontSize: 13 }}>
          <Icon name="users" size={14} style={{ marginRight: 6, verticalAlign: -2 }} />
          {academicNote}
        </div>
      )}

      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        <div className="glass panel">
          <div className="panel-title">Enrollment</div>
          <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 14 }}>
            <div>
              <label className="lb">Student ID</label>
              <input name="studentId" value={form.studentId} onChange={handleChange} required {...fieldProps} />
            </div>
            <div>
              <label className="lb">Email</label>
              <input name="email" type="email" value={form.email} onChange={handleChange} {...fieldProps} />
            </div>
          </div>
          <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 14 }}>
            <div>
              <label className="lb">First Name</label>
              <input name="firstName" value={form.firstName} onChange={handleChange} required {...fieldProps} />
            </div>
            <div>
              <label className="lb">Last Name</label>
              <input name="lastName" value={form.lastName} onChange={handleChange} required {...fieldProps} />
            </div>
          </div>
          <div className="grid" style={{ gridTemplateColumns: '1fr 1fr 1fr', gap: 14 }}>
            <div>
              <label className="lb">Sex</label>
              <select name="sex" value={form.sex} onChange={handleChange} {...fieldProps}>
                <option value="M">Male</option>
                <option value="F">Female</option>
              </select>
            </div>
            <div>
              <label className="lb">Age</label>
              <input name="age" type="number" min="5" max="25" value={form.age} onChange={handleChange} required {...fieldProps} />
            </div>
            <div>
              <label className="lb">Phone</label>
              <input name="phone" value={form.phone} onChange={handleChange} {...fieldProps} />
            </div>
          </div>
          <div className="grid" style={{ gridTemplateColumns: showStream ? '1fr 1fr 1fr 1fr' : '1fr 1fr 1fr', gap: 14 }}>
            <div>
              <label className="lb">Grade</label>
              <select name="grade" value={form.grade} onChange={handleChange} required>
                <option value="">Select</option>
                {[7,8,9,10,11,12].map(g => <option key={g} value={g}>Grade {g}</option>)}
              </select>
            </div>
            <div>
              <label className="lb">Section</label>
              <input name="section" value={form.section} onChange={handleChange} required />
            </div>
            <div>
              <label className="lb">Academic Year</label>
              <input name="academicYear" value={form.academicYear} onChange={handleChange} required {...fieldProps} />
            </div>
            {showStream && (
              <div>
                <label className="lb">Stream</label>
                <select name="stream" value={form.stream} onChange={handleChange} required>
                  <option value="">Select</option>
                  <option value="Social Science">Social Science</option>
                  <option value="Natural Science">Natural Science</option>
                </select>
              </div>
            )}
          </div>
          <div className="grid" style={{ gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: 14 }}>
            <div>
              <label className="lb">Fayda ID</label>
              <input name="faydaId" value={form.faydaId} onChange={handleChange} {...fieldProps} />
            </div>
            <div>
              <label className="lb">Allergies</label>
              <input name="allergies" placeholder="Comma separated" value={form.allergies} onChange={handleChange} {...fieldProps} />
            </div>
            <div>
              <label className="lb">Diet</label>
              <select name="diet" value={form.diet} onChange={handleChange} {...fieldProps}>
                <option value="regular">Regular</option>
                <option value="vegetarian">Vegetarian</option>
                <option value="halal">Halal</option>
                <option value="special">Special</option>
              </select>
            </div>
            <div>
              <label className="lb">Diet Note</label>
              <input name="dietNote" value={form.dietNote} onChange={handleChange} {...fieldProps} />
            </div>
          </div>
        </div>

        {!academicOnly && (
        <div className="glass panel">
          <div className="panel-title">Admission</div>
          <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 14 }}>
            <div>
              <label className="lb">Admission Date</label>
              <input name="admissionDate" type="date" value={form.admissionDate} onChange={handleChange} />
            </div>
            <div>
              <label className="lb">Admitted To Grade</label>
              <input name="admittedGrade" type="number" min="1" max="12" value={form.admittedGrade} onChange={handleChange} />
            </div>
          </div>
          <div>
            <label className="lb">Admission Notes</label>
            <textarea name="admissionNotes" rows={2} value={form.admissionNotes} onChange={handleChange} />
          </div>
        </div>
        )}

        {!academicOnly && (
        <div className="glass panel">
          <div className="panel-title">Home Address</div>
          <div className="grid" style={{ gridTemplateColumns: '1fr 1fr 1fr', gap: 14 }}>
            <div>
              <label className="lb">Country</label>
              <input value={form.address.country} onChange={handleNested('address', 'country')} />
            </div>
            <div>
              <label className="lb">Region</label>
              <input value={form.address.region} onChange={handleNested('address', 'region')} />
            </div>
            <div>
              <label className="lb">City</label>
              <input value={form.address.city} onChange={handleNested('address', 'city')} />
            </div>
            <div>
              <label className="lb">Sub City</label>
              <input value={form.address.subCity} onChange={handleNested('address', 'subCity')} />
            </div>
            <div>
              <label className="lb">Woreda</label>
              <input value={form.address.woreda} onChange={handleNested('address', 'woreda')} />
            </div>
            <div>
              <label className="lb">Kebele</label>
              <input value={form.address.kebele} onChange={handleNested('address', 'kebele')} />
            </div>
            <div>
              <label className="lb">House Number</label>
              <input value={form.address.houseNumber} onChange={handleNested('address', 'houseNumber')} />
            </div>
            <div>
              <label className="lb">Street</label>
              <input value={form.address.street} onChange={handleNested('address', 'street')} />
            </div>
            <div>
              <label className="lb">Postal Code</label>
              <input value={form.address.postal} onChange={handleNested('address', 'postal')} />
            </div>
          </div>
        </div>
        )}

        {!academicOnly && (
        <div className="glass panel">
          <div className="panel-title">Emergency Contacts</div>
          {form.emergencyContacts.length === 0 && (
            <p className="text-muted" style={{ margin: '0 0 12px' }}>No emergency contacts recorded.</p>
          )}
          {form.emergencyContacts.map((c, i) => (
            <div key={i} className="glass" style={{ padding: 12, marginBottom: 12 }}>
              <div className="flex items-center" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
                <span style={{ fontWeight: 600, fontSize: 14 }}>Contact {i + 1} {c.isPrimary ? <span className="tag tag-green">Primary</span> : null}</span>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => removeContact(i)}>Remove</button>
              </div>
              <div className="grid" style={{ gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
                <div>
                  <label className="lb">Name</label>
                  <input value={c.name} onChange={handleContactChange(i, 'name')} required />
                </div>
                <div>
                  <label className="lb">Relation</label>
                  <input value={c.relation} onChange={handleContactChange(i, 'relation')} />
                </div>
                <div>
                  <label className="lb">Phone</label>
                  <input value={c.phone} onChange={handleContactChange(i, 'phone')} />
                </div>
                <div>
                  <label className="lb">Alternate Phone</label>
                  <input value={c.altPhone} onChange={handleContactChange(i, 'altPhone')} />
                </div>
                <div>
                  <label className="lb">Email</label>
                  <input type="email" value={c.email} onChange={handleContactChange(i, 'email')} />
                </div>
                <div>
                  <label className="lb">Address</label>
                  <input value={c.address} onChange={handleContactChange(i, 'address')} />
                </div>
              </div>
              <label className="flex items-center" style={{ gap: 6, marginTop: 8, fontSize: 13 }}>
                <input type="checkbox" checked={!!c.isPrimary} onChange={handleContactChange(i, 'isPrimary')} />
                Primary contact
              </label>
            </div>
          ))}
          <button type="button" className="btn btn-outline btn-sm" onClick={addContact}>Add Contact</button>
        </div>
        )}

        {!academicOnly && (
        <div className="glass panel">
          <div className="panel-title">Health &amp; Previous School</div>
          <div className="grid" style={{ gridTemplateColumns: '1fr 1fr 1fr', gap: 14 }}>
            <div>
              <label className="lb">Blood Type</label>
              <input value={form.medicalInfo.bloodType} onChange={handleNested('medicalInfo', 'bloodType')} />
            </div>
            <div>
              <label className="lb">Medications</label>
              <input value={form.medicalInfo.medications} onChange={handleNested('medicalInfo', 'medications')} />
            </div>
            <div>
              <label className="lb">Conditions</label>
              <input value={form.medicalInfo.conditions} onChange={handleNested('medicalInfo', 'conditions')} />
            </div>
          </div>
          <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 14 }}>
            <div>
              <label className="lb">Previous School</label>
              <input value={form.previousSchool.name} onChange={handleNested('previousSchool', 'name')} />
            </div>
            <div>
              <label className="lb">Previous School Address</label>
              <input value={form.previousSchool.address} onChange={handleNested('previousSchool', 'address')} />
            </div>
            <div>
              <label className="lb">Attended From</label>
              <input type="date" value={form.previousSchool.attendedFrom ? toDateInput(form.previousSchool.attendedFrom) : ''} onChange={handleNested('previousSchool', 'attendedFrom')} />
            </div>
            <div>
              <label className="lb">Attended To</label>
              <input type="date" value={form.previousSchool.attendedTo ? toDateInput(form.previousSchool.attendedTo) : ''} onChange={handleNested('previousSchool', 'attendedTo')} />
            </div>
          </div>
          <div>
            <label className="lb">Leaving Reason</label>
            <input value={form.previousSchool.leavingReason} onChange={handleNested('previousSchool', 'leavingReason')} />
          </div>
        </div>
        )}

        <div className="glass panel">
          <div className="panel-title">Documents</div>
          {documents.length === 0 && <p className="text-muted" style={{ margin: 0 }}>No documents on file.</p>}
          <ul className="list" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {documents.map((d) => (
              <li key={String(d._id)} className="flex items-center" style={{ justifyContent: 'space-between', gap: 12, padding: '8px 0', borderBottom: '1px solid var(--border)' }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {d.fileName}
                    <span className="tag tag-dark" style={{ marginLeft: 8, textTransform: 'capitalize' }}>{(d.type || 'other').replace('-', ' ')}</span>
                  </div>
                  <div className="text-muted" style={{ fontSize: 12 }}>{kb(d.sizeBytes)} · {new Date(d.uploadedAt).toLocaleDateString()} · by {d.uploadedBy || '-'}</div>
                  {d.description ? <div className="text-muted" style={{ fontSize: 12 }}>{d.description}</div> : null}
                </div>
                <RowMenu
                  title="Document actions"
                  items={[
                    { label: 'View', key: 'view', onClick: () => window.open(d.filePath, '_blank', 'noreferrer') },
                    canManageDocs && { label: 'Delete', key: 'delete', danger: true, onClick: () => handleDocDelete(d._id, d.fileName) }
                  ]}
                />
              </li>
            ))}
          </ul>
          {canManageDocs && (
            <form onSubmit={handleDocUpload} className="flex gap-2 mt-3" style={{ flexWrap: 'wrap', alignItems: 'flex-end' }}>
              <div>
                <label className="lb">File</label>
                <input type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,.doc,.docx" onChange={(e) => setUpload((u) => ({ ...u, file: e.target.files[0] }))} required />
              </div>
              <div>
                <label className="lb">Type</label>
                <select value={upload.type} onChange={(e) => setUpload((u) => ({ ...u, type: e.target.value }))}>
                  {DOC_TYPES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </div>
              <div>
                <label className="lb">Description</label>
                <input value={upload.description} onChange={(e) => setUpload((u) => ({ ...u, description: e.target.value }))} />
              </div>
              <button className="btn btn-primary btn-sm">Upload</button>
            </form>
          )}
        </div>

        <div className="glass panel" id="student-exam-evidence">
          <div className="flex items-center justify-between" style={{ gap: 12, flexWrap: 'wrap', marginBottom: 4 }}>
            <div className="panel-title" style={{ marginBottom: 0 }}>Exam Evidence</div>
            {evidenceState === 'ready' && (
              <span className={`tag ${examEvidence.length ? 'tag-red' : 'tag-gray'}`}>
                {examEvidence.length} photo{examEvidence.length === 1 ? '' : 's'}
              </span>
            )}
          </div>
          <p className="text-muted" style={{ fontSize: 12.5, margin: '0 0 12px', lineHeight: 1.5 }}>
            Camera snapshots captured automatically during proctored exams are attached to this student&apos;s file.
          </p>
          {evidenceState === 'loading' && <p className="text-muted" style={{ margin: 0, fontSize: 13 }}>Loading exam evidence…</p>}
          {evidenceState === 'error' && (
            <p className="text-muted" style={{ margin: 0, fontSize: 13 }}>
              Exam evidence could not be loaded right now. The student record itself is unaffected.
            </p>
          )}
          {evidenceState === 'ready' && examEvidence.length === 0 && (
            <p className="text-muted" style={{ margin: 0, fontSize: 13 }}>No camera evidence has been recorded for this student.</p>
          )}
          {evidenceState === 'ready' && examEvidence.length > 0 && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))', gap: 12 }}>
              {examEvidence.map((ev) => (
                <article
                  key={`${ev.sessionId}-${ev.at}-${ev.evidenceFile || ev.type}`}
                  style={{
                    display: 'flex', gap: 12, alignItems: 'flex-start', padding: 12,
                    border: '1px solid var(--card-border)', borderRadius: 12,
                    background: 'var(--surface-hover, rgba(148,163,184,.06))'
                  }}
                >
                  <EvidenceThumb
                    url={ev.evidenceUrl}
                    width={112}
                    height={84}
                    alt={`${ev.label || ev.type} evidence`}
                  />
                  <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span className="tag tag-red" style={{ alignSelf: 'flex-start' }}>{ev.label || ev.type}</span>
                    <div style={{ fontWeight: 600, fontSize: 13, lineHeight: 1.35 }}>{ev.examTitle || 'Exam'}</div>
                    <div className="text-muted" style={{ fontSize: 12 }}>
                      {ev.at ? new Date(ev.at).toLocaleString() : '—'}
                    </div>
                    {ev.detail ? <div className="text-muted" style={{ fontSize: 12, lineHeight: 1.45 }}>{ev.detail}</div> : null}
                    {ev.examId && !isRegistrar && (
                      <Link
                        to={`${base}/exam-live/${ev.examId}`}
                        style={{ fontSize: 12, fontWeight: 600, marginTop: 2 }}
                      >
                        Open exam monitor
                      </Link>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>

        <div className="glass panel">
          <div className="panel-title">Activity</div>
          {timeline.length === 0
            ? <p className="text-muted" style={{ margin: 0 }}>No recorded activity yet.</p>
            : (
              <ul className="list" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                {timeline.slice().reverse().map((t, i) => (
                  <li key={i} className="flex items-center" style={{ gap: 12, padding: '7px 0', borderBottom: '1px solid var(--card-border)' }}>
                    <span className="tag tag-dark" style={{ textTransform: 'capitalize', minWidth: 90, textAlign: 'center' }}>{t.kind}</span>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 14 }}>{t.title}</div>
                      <div className="text-muted" style={{ fontSize: 12 }}>{new Date(t.date).toLocaleString()}{t.by ? ` · by ${t.by}` : ''}</div>
                      {t.details ? <div className="text-muted" style={{ fontSize: 12 }}>{t.details}</div> : null}
                    </div>
                    {t.evidenceUrl && (
                      <EvidenceThumb
                        url={t.evidenceUrl}
                        width={58}
                        height={44}
                        alt={t.evidenceLabel || 'Exam evidence'}
                      />
                    )}
                  </li>
                ))}
              </ul>
            )}
        </div>

        {error && <div className="error-text">{error}</div>}
        <div className="flex gap-2">
          <button className="btn btn-primary" disabled={saving}>{saving ? 'Saving...' : academicOnly ? 'Save Placement' : 'Save Changes'}</button>
          <button type="button" className="btn btn-ghost" onClick={() => navigate(`${base}/students`)}>Cancel</button>
        </div>
      </form>
    </div>
  );
}