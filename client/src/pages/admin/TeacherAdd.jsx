import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { usePortalBase, useRoleFlags } from '../../utils/portal';
import api from '../../api';
import Icon from '../../components/Icon';
import { EmptyState } from '../../components/ui/States';
import {
  ROLE_RESPONSIBILITIES,
  TEACHING_ROLES,
  isTeachingRole,
  roleLabel
} from '../../utils/workforce';
import './Workforce.css';

const GRADES = [7, 8, 9, 10, 11, 12];

const ROLE_OPTIONS = [
  {
    value: 'homeroom_teacher',
    icon: 'users',
    label: 'Homeroom Teacher',
    description: 'Leads one class and enters marks for that homeroom.'
  },
  {
    value: 'subject_teacher',
    icon: 'bookOpen',
    label: 'Subject Teacher',
    description: 'Teaches assigned subjects and enters their marks.'
  },
  {
    value: 'academics',
    icon: 'award',
    label: 'Academic Coordinator',
    description: 'Runs curriculum, structure, exams and mark oversight.'
  },
  {
    value: 'registrar',
    icon: 'idCard',
    label: 'Registrar',
    description: 'Runs admissions, enrolment records and registrar operations.'
  },
  {
    value: 'cafeteria_manager',
    icon: 'coffee',
    label: 'Cafeteria Manager',
    description: 'Runs meal service, the weekly menu and the serving roster.'
  }
];

const PORTAL_LABELS = {
  homeroom_teacher: 'Staff / Teacher portal',
  subject_teacher: 'Staff / Teacher portal',
  academics: 'Academics workspace',
  registrar: 'Registrar workspace',
  cafeteria_manager: 'Cafeteria workspace',
  admin: 'Director portal'
};

const ROLE_DESCRIPTIONS = {
  homeroom_teacher: 'Class teacher for one grade and section, with marks entry for that class. May also teach assigned subjects.',
  subject_teacher: 'Teaches the subjects assigned here. A homeroom placement is optional and can be added below.',
  academics: 'Curriculum, academic structure, exams and mark oversight across the school.',
  registrar: 'Admissions queue, enrolment records and the registrar workspace.',
  cafeteria_manager: 'Meal station, weekly menu and serving roster in the cafeteria workspace.'
};

function initialForm() {
  return {
    username: '',
    fullName: '',
    email: '',
    password: '',
    role: 'subject_teacher',
    department: '',
    categoryId: '',
    higherExamCreator: false,
    hsEnabled: false,
    homeroomGrade: '',
    homeroomSection: '',
    selectedSubjects: []
  };
}

export default function AdminTeacherAdd() {
  const { isDirector, isAcademic } = useRoleFlags();
  const base = usePortalBase();
  const navigate = useNavigate();
  const canManageStaff = isDirector || isAcademic;

  const [form, setForm] = useState(initialForm);
  const [errors, setErrors] = useState({});
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [categories, setCategories] = useState([]);
  const [subjects, setSubjects] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [optionsLoading, setOptionsLoading] = useState(true);
  const [subjectSearch, setSubjectSearch] = useState('');

  useEffect(() => {
    let active = true;
    setOptionsLoading(true);
    Promise.allSettled([
      api.get('/admin/staff-categories'),
      api.get('/admin/subjects'),
      api.get('/admin/teachers')
    ]).then(([categoryResult, subjectResult, staffResult]) => {
      if (!active) return;
      if (categoryResult.status === 'fulfilled') {
        setCategories(categoryResult.value.data?.categories || []);
      }
      if (subjectResult.status === 'fulfilled') {
        setSubjects(subjectResult.value.data?.subjects || []);
      }
      if (staffResult.status === 'fulfilled') {
        const list = staffResult.value.data?.departments || [];
        const seen = new Set();
        list.forEach((item) => {
          const value = String(item || '').trim();
          if (value) seen.add(value);
        });
        setDepartments([...seen].sort((a, b) => a.localeCompare(b)));
      }
    }).finally(() => {
      if (active) setOptionsLoading(false);
    });
    return () => { active = false; };
  }, []);

  const roleOptions = useMemo(
    () => ROLE_OPTIONS.filter((option) => isDirector || TEACHING_ROLES.includes(option.value)),
    [isDirector]
  );

  const selectedCategory = categories.find(
    (category) => String(category._id) === String(form.categoryId)
  ) || null;

  const teaching = isTeachingRole(form.role);
  const homeroomActive = teaching && (form.role === 'homeroom_teacher' || form.hsEnabled);

  const visibleSubjects = useMemo(() => {
    const query = subjectSearch.trim().toLowerCase();
    if (!query) return subjects;
    return subjects.filter((subject) => {
      const haystack = [subject.name, subject.gradeLevel, subject.stream]
        .filter(Boolean).join(' ').toLowerCase();
      return haystack.includes(query);
    });
  }, [subjects, subjectSearch]);

  const selectedSubjectNames = useMemo(() => {
    const byId = new Map(subjects.map((subject) => [String(subject._id), subject]));
    return form.selectedSubjects
      .map((id) => byId.get(String(id)))
      .filter(Boolean)
      .map((subject) => subject.name);
  }, [form.selectedSubjects, subjects]);

  const updateField = (name, value) => {
    setForm((previous) => ({ ...previous, [name]: value }));
    setErrors((previous) => (previous[name] ? { ...previous, [name]: '' } : previous));
  };

  const chooseRole = (nextRole) => {
    setForm((previous) => {
      const nextTeaching = isTeachingRole(nextRole);
      const keepHomeroom = nextRole === 'homeroom_teacher';
      return {
        ...previous,
        role: nextRole,
        hsEnabled: keepHomeroom,
        homeroomGrade: nextTeaching ? previous.homeroomGrade : '',
        homeroomSection: nextTeaching ? previous.homeroomSection : '',
        selectedSubjects: nextTeaching ? previous.selectedSubjects : [],
        higherExamCreator: nextTeaching ? previous.higherExamCreator : false
      };
    });
    setErrors({});
    setError('');
  };

  const toggleSubject = (subjectId) => {
    setForm((previous) => {
      const id = String(subjectId);
      const exists = previous.selectedSubjects.some((value) => String(value) === id);
      return {
        ...previous,
        selectedSubjects: exists
          ? previous.selectedSubjects.filter((value) => String(value) !== id)
          : [...previous.selectedSubjects, id]
      };
    });
  };

  const selectVisibleSubjects = () => {
    setForm((previous) => {
      const next = new Set(previous.selectedSubjects.map(String));
      visibleSubjects.forEach((subject) => next.add(String(subject._id)));
      return { ...previous, selectedSubjects: [...next] };
    });
  };

  const validate = () => {
    const next = {};
    const username = form.username.trim();
    const fullName = form.fullName.trim();
    if (username.length < 3 || username.length > 40) {
      next.username = 'Use between 3 and 40 characters.';
    }
    if (!fullName) next.fullName = 'A full name is required.';
    else if (fullName.length > 120) next.fullName = 'Use 120 characters or fewer.';
    if (!form.password) next.password = 'Set a starting password.';
    else if (form.password.length < 6) next.password = 'Use at least 6 characters.';
    if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
      next.email = 'Enter a valid email address, or leave it empty.';
    }
    if (form.department.trim().length > 80) next.department = 'Use 80 characters or fewer.';
    if (homeroomActive) {
      if (!form.homeroomGrade) next.homeroomGrade = 'Choose a grade.';
      if (!form.homeroomSection.trim()) next.homeroomSection = 'Enter a section.';
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    setError('');
    if (!validate()) {
      setError('Check the highlighted fields before creating the account.');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        username: form.username.trim(),
        fullName: form.fullName.trim(),
        email: form.email.trim(),
        password: form.password,
        role: form.role,
        department: form.department.trim(),
        categoryId: form.categoryId || '',
        assignments: []
      };
      if (isDirector && teaching) {
        payload.higherExamCreator = form.higherExamCreator === true;
      }
      if (homeroomActive) {
        const grade = Number(form.homeroomGrade);
        const section = form.homeroomSection.trim();
        payload.homeroomGrade = grade;
        payload.homeroomSection = section;
        payload.assignments.push({ assignmentType: 'homeroom', gradeLevel: grade, section });
      }
      form.selectedSubjects.forEach((subjectId) => {
        payload.assignments.push({ assignmentType: 'subject', subjectId });
      });
      await api.post('/admin/teachers', payload);
      navigate(`${base}/teachers`, { replace: true });
    } catch (err) {
      setError(err.response?.data?.error || 'The worker account could not be created.');
    } finally {
      setSaving(false);
    }
  };

  if (!canManageStaff) {
    return (
      <div className="page fade-in">
        <div className="wf-page">
          <EmptyState
            icon="lock"
            title="Staff management is restricted"
            hint="Only the director and the academic coordinator can add workers."
          />
        </div>
      </div>
    );
  }

  return (
    <div className="wf-page page fade-in">
      <header className="wf-header">
        <div>
          <nav className="wf-breadcrumb" aria-label="Breadcrumb">
            <Link to={`${base}/dashboard`}>Dashboard</Link>
            <Icon name="chevronRight" size={12} />
            <Link to={`${base}/teachers`}>Workforce</Link>
            <Icon name="chevronRight" size={12} />
            <span>Add Worker</span>
          </nav>
          <h1 className="wf-title">Add Worker</h1>
          <p className="wf-description">
            Create a staff account with the right role and responsibilities. The account starts
            active, can sign in to its own workspace immediately, and can be deactivated later
            without losing any school records.
          </p>
        </div>
      </header>

      <form className="wf-form-shell" onSubmit={handleSubmit} noValidate>
        {error && (
          <div className="wf-banner warn" role="alert">
            <Icon name="alertTriangle" size={15} />
            <span>{error}</span>
          </div>
        )}

        <section className="wf-form-card">
          <div className="wf-form-card-head">
            <span className="wf-form-card-icon"><Icon name="user" size={16} /></span>
            <div>
              <h2 className="wf-form-card-title">Worker identity</h2>
              <p className="wf-form-card-sub">
                The name shown across the school and the credentials used to sign in.
              </p>
            </div>
          </div>
          <div className="wf-form-card-body">
            <div className="wf-form-grid">
              <div className="wf-form-field">
                <label htmlFor="wf-full-name">Full name</label>
                <input
                  id="wf-full-name"
                  value={form.fullName}
                  onChange={(event) => updateField('fullName', event.target.value)}
                  maxLength={120}
                  autoComplete="off"
                  placeholder="e.g. Amina Bekele"
                  aria-invalid={Boolean(errors.fullName)}
                />
                {errors.fullName ? <span className="wf-field-error">{errors.fullName}</span> : <small>Shown on the directory and profile.</small>}
              </div>
              <div className="wf-form-field">
                <label htmlFor="wf-username">Username</label>
                <input
                  id="wf-username"
                  value={form.username}
                  onChange={(event) => updateField('username', event.target.value)}
                  maxLength={40}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="e.g. amina.bekele"
                  aria-invalid={Boolean(errors.username)}
                />
                {errors.username ? <span className="wf-field-error">{errors.username}</span> : <small>3–40 characters, unique within this school.</small>}
              </div>
              <div className="wf-form-field">
                <label htmlFor="wf-email">Email (optional)</label>
                <input
                  id="wf-email"
                  type="email"
                  value={form.email}
                  onChange={(event) => updateField('email', event.target.value)}
                  autoComplete="off"
                  placeholder="name@example.com"
                  aria-invalid={Boolean(errors.email)}
                />
                {errors.email ? <span className="wf-field-error">{errors.email}</span> : <small>When set, the sign-in details are emailed to this address.</small>}
              </div>
              <div className="wf-form-field">
                <label htmlFor="wf-password">Starting password</label>
                <div className="wf-password-wrap">
                  <input
                    id="wf-password"
                    type={showPassword ? 'text' : 'password'}
                    value={form.password}
                    onChange={(event) => updateField('password', event.target.value)}
                    autoComplete="new-password"
                    aria-invalid={Boolean(errors.password)}
                    placeholder="At least 6 characters"
                  />
                  <button
                    type="button"
                    className="wf-password-toggle"
                    onClick={() => setShowPassword((value) => !value)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    title={showPassword ? 'Hide password' : 'Show password'}
                  >
                    <Icon name={showPassword ? 'x' : 'eye'} size={15} />
                  </button>
                </div>
                {errors.password ? <span className="wf-field-error">{errors.password}</span> : <small>Stored as a hash and never shown again.</small>}
              </div>
            </div>
          </div>
        </section>

        <section className="wf-form-card">
          <div className="wf-form-card-head">
            <span className="wf-form-card-icon"><Icon name="shield" size={16} /></span>
            <div>
              <h2 className="wf-form-card-title">Role &amp; placement</h2>
              <p className="wf-form-card-sub">
                The role decides which workspace the worker can open. A second director account
                is created by the platform owner, not from this screen.
              </p>
            </div>
          </div>
          <div className="wf-form-card-body">
            <div className="wf-role-grid" role="radiogroup" aria-label="Worker role">
              {roleOptions.map((option) => (
                <label className="wf-role-card" key={option.value}>
                  <input
                    type="radio"
                    name="worker-role"
                    value={option.value}
                    checked={form.role === option.value}
                    onChange={() => chooseRole(option.value)}
                  />
                  <span className="wf-role-badge-selected" aria-hidden="true"><Icon name="check" size={10} /></span>
                  <span className="wf-role-icon"><Icon name={option.icon} size={14} /></span>
                  <span className="wf-role-card-main">
                    <span className="wf-role-card-title">{option.label}</span>
                    <span className="wf-role-card-desc">{option.description}</span>
                  </span>
                </label>
              ))}
            </div>

            <div className="wf-form-grid" style={{ marginTop: 14 }}>
              <div className="wf-form-field">
                <label htmlFor="wf-department">Department</label>
                <input
                  id="wf-department"
                  value={form.department}
                  onChange={(event) => updateField('department', event.target.value)}
                  list="wf-form-departments"
                  maxLength={80}
                  placeholder="e.g. Natural Science"
                  aria-invalid={Boolean(errors.department)}
                />
                <datalist id="wf-form-departments">
                  {departments.map((value) => <option value={value} key={value} />)}
                </datalist>
                {errors.department ? <span className="wf-field-error">{errors.department}</span> : <small>Free-text organisational label, separate from the role.</small>}
              </div>
              <div className="wf-form-field">
                <label htmlFor="wf-category">Staff category</label>
                <select
                  id="wf-category"
                  value={form.categoryId}
                  onChange={(event) => updateField('categoryId', event.target.value)}
                >
                  <option value="">{optionsLoading ? 'Loading categories…' : 'No category'}</option>
                  {categories.map((category) => (
                    <option value={String(category._id)} key={category._id}>{category.name}</option>
                  ))}
                </select>
                <small>
                  {selectedCategory?.permissions?.length
                    ? `This category also grants ${selectedCategory.permissions.length} additional permission${selectedCategory.permissions.length === 1 ? '' : 's'}.`
                    : 'Optional director-defined label. It cannot exceed the role’s permissions.'}
                </small>
              </div>
            </div>

            {isDirector && teaching && (
              <label className="wf-toggle-line" style={{ marginTop: 12 }}>
                <input
                  type="checkbox"
                  checked={form.higherExamCreator}
                  onChange={(event) => updateField('higherExamCreator', event.target.checked)}
                />
                <span>
                  <strong>Higher exam creator</strong>
                  <span>
                    Allows this teacher to create exams across the school, in addition to the
                    subjects assigned below.
                  </span>
                </span>
              </label>
            )}
          </div>
        </section>

        <section className="wf-form-card">
          <div className="wf-form-card-head">
            <span className="wf-form-card-icon"><Icon name="clipboardList" size={16} /></span>
            <div>
              <h2 className="wf-form-card-title">Responsibilities</h2>
              <p className="wf-form-card-sub">
                {teaching
                  ? 'Assign a homeroom class and the subjects this teacher will handle.'
                  : 'This role has no class or subject assignments; its responsibilities come from the role itself.'}
              </p>
            </div>
          </div>
          <div className="wf-form-card-body">
            {!teaching ? (
              <>
                <div className="wf-modal-note">
                  {ROLE_DESCRIPTIONS[form.role] || 'The role description is not available.'}
                </div>
                <div className="wf-summary-list">
                  <div className="wf-summary-row">
                    <span>Role responsibilities</span>
                    <span>{ROLE_RESPONSIBILITIES[form.role] || roleLabel(form.role)}</span>
                  </div>
                  <div className="wf-summary-row">
                    <span>Workspace</span>
                    <span>{PORTAL_LABELS[form.role] || 'Staff workspace'}</span>
                  </div>
                </div>
                <p className="wf-form-card-sub" style={{ marginTop: 10 }}>
                  Class and subject assignments are not applicable to this role and are never
                  created for it.
                </p>
              </>
            ) : (
              <>
                {form.role === 'homeroom_teacher' ? (
                  <div className="wf-modal-note">
                    <strong>Homeroom placement is required</strong> for a Homeroom Teacher. This
                    class becomes the teacher's homeroom for attendance and mark entry.
                  </div>
                ) : (
                  <label className="wf-toggle-line" style={{ marginBottom: 12 }}>
                    <input
                      type="checkbox"
                      checked={form.hsEnabled}
                      onChange={(event) => {
                        updateField('hsEnabled', event.target.checked);
                        if (!event.target.checked) {
                          setErrors((previous) => ({ ...previous, homeroomGrade: '', homeroomSection: '' }));
                        }
                      }}
                    />
                    <span>
                      <strong>Also assign a homeroom class</strong>
                      <span>Optional. A subject teacher can lead one homeroom as well as teach subjects.</span>
                    </span>
                  </label>
                )}

                {homeroomActive && (
                  <div className="wf-form-grid" style={{ marginBottom: 14 }}>
                    <div className="wf-form-field">
                      <label htmlFor="wf-homeroom-grade">Homeroom grade</label>
                      <select
                        id="wf-homeroom-grade"
                        value={form.homeroomGrade}
                        onChange={(event) => updateField('homeroomGrade', event.target.value)}
                        aria-invalid={Boolean(errors.homeroomGrade)}
                      >
                        <option value="">Select a grade</option>
                        {GRADES.map((grade) => (
                          <option value={grade} key={grade}>Grade {grade}</option>
                        ))}
                      </select>
                      {errors.homeroomGrade && <span className="wf-field-error">{errors.homeroomGrade}</span>}
                    </div>
                    <div className="wf-form-field">
                      <label htmlFor="wf-homeroom-section">Section</label>
                      <input
                        id="wf-homeroom-section"
                        value={form.homeroomSection}
                        onChange={(event) => updateField('homeroomSection', event.target.value)}
                        maxLength={20}
                        placeholder="e.g. A"
                        aria-invalid={Boolean(errors.homeroomSection)}
                      />
                      {errors.homeroomSection ? <span className="wf-field-error">{errors.homeroomSection}</span> : <small>Use the section label used on the class list.</small>}
                    </div>
                  </div>
                )}

                <div className="wf-subject-toolbar">
                  <div className="wf-subject-search">
                    <Icon name="search" size={14} />
                    <input
                      value={subjectSearch}
                      onChange={(event) => setSubjectSearch(event.target.value)}
                      placeholder="Search subjects by name, grade or stream..."
                      aria-label="Search subjects"
                    />
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm btn-outline"
                    onClick={selectVisibleSubjects}
                    disabled={visibleSubjects.length === 0}
                  >
                    Select visible
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => setForm((previous) => ({ ...previous, selectedSubjects: [] }))}
                    disabled={form.selectedSubjects.length === 0}
                  >
                    Clear
                  </button>
                </div>

                <div className="wf-subject-grid" role="group" aria-label="Assign subjects">
                  {optionsLoading ? (
                    <div className="wf-form-card-sub">Loading subjects…</div>
                  ) : visibleSubjects.length === 0 ? (
                    <div className="wf-form-card-sub">
                      {subjects.length === 0
                        ? 'No subjects have been created for this school yet.'
                        : 'No subjects match this search.'}
                    </div>
                  ) : visibleSubjects.map((subject) => {
                    const id = String(subject._id);
                    const checked = form.selectedSubjects.some((value) => String(value) === id);
                    return (
                      <label className="wf-subject-option" key={id}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleSubject(id)}
                        />
                        <span>
                          <span className="wf-subject-name">{subject.name}</span>
                          <span className="wf-subject-meta">
                            {[subject.gradeLevel ? `Grade ${subject.gradeLevel}` : '', subject.stream]
                              .filter(Boolean).join(' · ') || 'All grades'}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
                <div className="wf-selected-summary">
                  <Icon name="book" size={13} />
                  <span>
                    <strong>{form.selectedSubjects.length}</strong> subject
                    {form.selectedSubjects.length === 1 ? '' : 's'} selected
                    {selectedSubjectNames.length > 0 ? `: ${selectedSubjectNames.join(', ')}` : ''}
                  </span>
                </div>
                <p className="wf-form-card-sub" style={{ marginTop: 8 }}>
                  Assignments are optional here and can be changed later from the worker's edit
                  screen. A teacher with no assignment still has an account, but no classes or
                  subjects to work with.
                </p>
              </>
            )}
          </div>
        </section>

        <section className="wf-form-card">
          <div className="wf-form-card-head">
            <span className="wf-form-card-icon"><Icon name="key" size={16} /></span>
            <div>
              <h2 className="wf-form-card-title">Account summary</h2>
              <p className="wf-form-card-sub">
                A final check before the account is created. Access is governed by the role and
                staff category; this form cannot grant director-only actions.
              </p>
            </div>
          </div>
          <div className="wf-form-card-body">
            <div className="wf-summary-list">
              <div className="wf-summary-row">
                <span>Sign-in workspace</span>
                <span>{PORTAL_LABELS[form.role] || 'Staff workspace'}</span>
              </div>
              <div className="wf-summary-row">
                <span>Employment</span>
                <span>Active when created</span>
              </div>
              <div className="wf-summary-row">
                <span>Role</span>
                <span>{roleLabel(form.role)}</span>
              </div>
              <div className="wf-summary-row">
                <span>Department</span>
                <span>{form.department.trim() || 'Not set'}</span>
              </div>
              <div className="wf-summary-row">
                <span>Staff category</span>
                <span>{selectedCategory ? selectedCategory.name : 'No category'}</span>
              </div>
              <div className="wf-summary-row">
                <span>Homeroom</span>
                <span>
                  {homeroomActive && form.homeroomGrade && form.homeroomSection
                    ? `Grade ${form.homeroomGrade}-${form.homeroomSection.trim()}`
                    : teaching ? 'Not set' : 'Not applicable'}
                </span>
              </div>
              <div className="wf-summary-row">
                <span>Subjects</span>
                <span>
                  {teaching
                    ? (selectedSubjectNames.length ? selectedSubjectNames.join(', ') : 'None assigned')
                    : 'Not applicable'}
                </span>
              </div>
            </div>
            <p className="wf-form-card-sub" style={{ marginTop: 10 }}>
              If an email is provided, the sign-in details are sent after the account is created.
              The starting password is hashed immediately and is never readable from the directory.
            </p>
          </div>
        </section>

        <div className="wf-form-footer">
          <span className="wf-form-footer-note">
            The new account appears in the workforce directory immediately.
          </span>
          <Link to={`${base}/teachers`} className="btn btn-ghost">Cancel</Link>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            <Icon name="plus" size={15} /> {saving ? 'Creating worker…' : 'Add Worker'}
          </button>
        </div>
      </form>
    </div>
  );
}
