import React, { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { usePortalBase, useRoleFlags } from '../../utils/portal';
import api from '../../api';
import '../pages.css';

const ROLE_HINTS = {
    admin: 'Full oversight of the school, settings and both staff workspaces.',
  academics: 'Runs the Academics workspace: curriculum, grade scales, exams and mark oversight.',
  registrar: 'Runs the Registrar workspace: admissions queue, enrollments and payment settings.',
  cafeteria_manager: 'Runs the Cafeteria workspace: meal station, weekly menu and serving roster.',
  homeroom_teacher: 'Class teacher for one grade/section, with marks entry for that class.',
  subject_teacher: 'Teaches assigned subjects and enters their marks.'
};

export default function AdminTeacherEdit() {
  const { id } = useParams();
  const { isDirector, isAcademic } = useRoleFlags();
  const base = usePortalBase();
  const navigate = useNavigate();
  // The workflow: the director manages every staff account; the academic
  // coordinator manages teachers and cannot change roles.
  const isDirectorCaller = isDirector;
  const canManageStaff = isDirector || isAcademic;
  const staffListPath = `${base}/teachers`;
  const [form, setForm] = useState({
    username: '', fullName: '', role: 'subject_teacher',
    department: '', categoryId: '',
    higherExamCreator: false,
    hsEnabled: false, homeroomGrade: '', homeroomSection: '', selectedSubjects: []
  });
  const [allSubjects, setAllSubjects] = useState([]);
  const [categories, setCategories] = useState([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    Promise.all([
      api.get('/admin/teachers'),
      api.get('/admin/subjects'),
      api.get('/admin/staff-categories')
    ])
      .then(([teacherRes, subjectRes, catRes]) => {
        const teachers = teacherRes.data.teachers || [];
        const assignments = teacherRes.data.assignments || [];
        const teacher = teachers.find((t) => t._id === id);
        if (!teacher) { setError('Staff account not found.'); return; }
        const myAssignments = assignments.filter((a) => a.adminId === id);
        const subAssigns = myAssignments.filter((a) => a.assignmentType === 'subject').map((a) => a.subjectId?._id || a.subjectId);
        const homeroom = myAssignments.find((a) => a.assignmentType === 'homeroom');
        const hGrade = homeroom?.gradeLevel ?? teacher.homeroomGrade ?? '';
        const hSection = homeroom?.section ?? teacher.homeroomSection ?? '';
        setForm((p) => ({
          ...p,
          username: teacher.username || '',
          fullName: teacher.fullName || teacher.full_name || '',
          role: teacher.role || 'subject_teacher',
          department: teacher.department || '',
          categoryId: teacher.categoryId ? String(teacher.categoryId) : '',
          higherExamCreator: !!teacher.higherExamCreator,
          hsEnabled: !!(hGrade && hSection),
          homeroomGrade: hGrade,
          homeroomSection: hSection,
          selectedSubjects: subAssigns
        }));
        setAllSubjects(subjectRes.data.subjects || []);
        setCategories(catRes.data.categories || []);
      })
      .catch(() => setError('Failed to load data.'))
      .finally(() => setLoading(false));
  }, [id]);

  if (!canManageStaff) {
    return (
      <div className="page fade-in">
        <div className="empty" style={{ paddingTop: 80 }}>
          <div style={{ fontSize: 48, marginBottom: 16 }}>🔒</div>
          <div style={{ fontSize: 18, fontWeight: 600, marginBottom: 8 }}>Staff management</div>
          <div className="text-muted">Only the director and the academic coordinator can edit staff accounts.</div>
        </div>
      </div>
    );
  }

  const handleChange = (e) => {
    const { name, value } = e.target;
    setForm((prev) => ({ ...prev, [name]: value }));
  };

  const toggleSubject = (subjectId) => {
    setForm((prev) => {
      const exists = prev.selectedSubjects.includes(subjectId);
      return {
        ...prev,
        selectedSubjects: exists
          ? prev.selectedSubjects.filter((s) => s !== subjectId)
          : [...prev.selectedSubjects, subjectId]
      };
    });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setSaving(true);
    try {
      const payload = {
        username: form.username,
        fullName: form.fullName,
      department: form.department,
      categoryId: form.categoryId || '',
      assignments: []
    };
      // Only the director submits a role; the server rejects role changes from
      // anyone else, so leaving it out keeps the academic coordinator's saves
      // clean. The higher-exam flag is director-only for the same reason.
      if (isDirectorCaller) {
        payload.role = form.role;
        payload.higherExamCreator = form.higherExamCreator;
      }
      if (form.homeroomGrade && form.homeroomSection) {
        payload.homeroomGrade = Number(form.homeroomGrade);
        payload.homeroomSection = form.homeroomSection;
      }
      // A teacher may be assigned a homeroom class AND subjects at once.
      if (form.hsEnabled && form.homeroomGrade && form.homeroomSection) {
        payload.assignments.push({
          assignmentType: 'homeroom',
          gradeLevel: Number(form.homeroomGrade),
          section: form.homeroomSection
        });
      }
      form.selectedSubjects.forEach((sid) => {
        payload.assignments.push({ assignmentType: 'subject', subjectId: sid });
      });
      await api.put(`/admin/teachers/${id}`, payload);
      navigate(staffListPath);
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to update staff account.');
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <div className="page"><div className="spinner" /></div>;

  return (
    <div className="page fade-in">
      <div className="page-head">
        <h2 className="page-title" style={{ marginBottom: 0 }}>Edit Staff Account</h2>
      </div>

      <div className="glass panel" style={{ maxWidth: 560 }}>
        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          <div>
            <label style={{ fontSize: 13, color: 'var(--text-muted)', display: 'block', marginBottom: 6 }}>Username</label>
            <input name="username" value={form.username} disabled style={{ opacity: 0.6 }} />
          </div>
          <div>
            <label style={{ fontSize: 13, color: 'var(--text-muted)', display: 'block', marginBottom: 6 }}>Full Name</label>
            <input name="fullName" value={form.fullName} onChange={handleChange} required />
          </div>
          <div>
            <label style={{ fontSize: 13, color: 'var(--text-muted)', display: 'block', marginBottom: 6 }}>Primary Role</label>
          <select name="role" value={form.role} onChange={handleChange} disabled={!isDirectorCaller}>
            {/* Only shown when the account being edited already is a director:
                a new director comes from the platform owner, never from here. */}
            {isDirectorCaller && form.role === 'admin' && <option value="admin">Director</option>}
            <option value="academics">Academics Coordinator</option>
              <option value="registrar">Registrar</option>
              <option value="cafeteria_manager">Cafeteria Manager</option>
              <option value="homeroom_teacher">Homeroom Teacher</option>
              <option value="subject_teacher">Subject Teacher</option>
            </select>
            <div className="text-muted" style={{ fontSize: 12, marginTop: 6 }}>
              {isDirectorCaller ? ROLE_HINTS[form.role] : 'Only the director can change a staff role.'}
            </div>
          </div>

          {isDirectorCaller && (
            <div className="flex items-center gap-2" style={{ fontSize: 13 }}>
              <input
                type="checkbox"
                checked={form.higherExamCreator}
                onChange={e => setForm(prev => ({ ...prev, higherExamCreator: e.target.checked }))}
                style={{ width: 'auto' }}
              />
              <span>Higher exam creator (can create exams across the school)</span>
            </div>
          )}

          <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div>
              <label style={{ fontSize: 13, color: 'var(--text-muted)', display: 'block', marginBottom: 6 }}>Department</label>
              <input name="department" value={form.department} onChange={handleChange} placeholder="e.g. Natural Science" maxLength={80} />
            </div>
            <div>
              <label style={{ fontSize: 13, color: 'var(--text-muted)', display: 'block', marginBottom: 6 }}>Staff category</label>
              <select name="categoryId" value={form.categoryId} onChange={handleChange}>
                <option value="">No category</option>
                {categories.map((c) => <option key={c._id} value={c._id}>{c.name}</option>)}
              </select>
            </div>
          </div>

          {(form.role === 'subject_teacher' || form.role === 'homeroom_teacher') && (
            <div className="glass" style={{ padding: 14, borderRadius: 10 }}>
              <div className="panel-title" style={{ fontSize: 14, marginBottom: 10 }}>Assignments (optional additional role)</div>

              <div style={{ marginBottom: 12 }}>
                <label className="flex items-center gap-2" style={{ fontSize: 14, marginBottom: 8, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={form.hsEnabled}
                    onChange={() => setForm((p) => ({ ...p, hsEnabled: !p.hsEnabled }))}
                    style={{ width: 'auto' }}
                  />
                  Also assign as Homeroom Teacher (grade/section)
                </label>
                {form.hsEnabled && (
                  <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                    <div>
                      <label style={{ fontSize: 13, color: 'var(--text-muted)', display: 'block', marginBottom: 6 }}>Homeroom Grade</label>
                      <select name="homeroomGrade" value={form.homeroomGrade} onChange={handleChange}>
                        <option value="">Select</option>
                        {[7,8,9,10,11,12].map(g => <option key={g} value={g}>Grade {g}</option>)}
                      </select>
                    </div>
                    <div>
                      <label style={{ fontSize: 13, color: 'var(--text-muted)', display: 'block', marginBottom: 6 }}>Homeroom Section</label>
                      <input name="homeroomSection" value={form.homeroomSection} onChange={handleChange} />
                    </div>
                  </div>
                )}
              </div>

              <div>
                <label style={{ fontSize: 13, color: 'var(--text-muted)', display: 'block', marginBottom: 6 }}>Assign Subjects</label>
                <div className="glass" style={{ padding: 12, borderRadius: 10, maxHeight: 200, overflowY: 'auto' }}>
                  {allSubjects.length === 0 ? (
                    <div className="text-muted" style={{ fontSize: 13 }}>No subjects available.</div>
                  ) : (
                    allSubjects.map((s) => (
                      <label key={s._id} className="flex items-center gap-2" style={{ padding: '6px 0', cursor: 'pointer', fontSize: 14 }}>
                        <input
                          type="checkbox"
                          checked={form.selectedSubjects.includes(s._id)}
                          onChange={() => toggleSubject(s._id)}
                          style={{ width: 'auto' }}
                        />
                        {s.name} <span className="text-muted" style={{ fontSize: 12 }}>({s.gradeLevel}{s.stream ? ` - ${s.stream}` : ''})</span>
                      </label>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {error && <div className="error-text">{error}</div>}
          <div className="flex gap-2 mt-2">
            <button className="btn btn-primary" disabled={saving}>{saving ? 'Saving...' : 'Save Changes'}</button>
            <button type="button" className="btn btn-ghost" onClick={() => navigate(staffListPath)}>Cancel</button>
          </div>
        </form>
      </div>
    </div>
  );
}
