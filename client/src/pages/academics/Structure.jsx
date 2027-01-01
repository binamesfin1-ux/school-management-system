import { useCallback, useEffect, useMemo, useState } from 'react';
import api from '../../api';
import Icon from '../../components/Icon';
import Modal from '../../components/ui/Modal';
import { useRoleFlags } from '../../utils/portal';
import '../../components/portal.css';
import '../pages.css';
import './Structure.css';

const TABS = [
  { id: 'years', label: 'Academic years', icon: 'calendar' },
  { id: 'terms', label: 'Terms', icon: 'layers' },
  { id: 'semesters', label: 'Semesters', icon: 'clock' },
  { id: 'scales', label: 'Grade scales', icon: 'award' }
];

const STATUS_META = {
  draft: { label: 'Draft', tone: 'muted', description: 'Configured but not in use.' },
  current: { label: 'Current', tone: 'green', description: 'The one active year. Registration is open.' },
  ending: { label: 'Ending', tone: 'amber', description: 'Year-end review is open. Registration is paused.' },
  ended: { label: 'Ended', tone: 'blue', description: 'Read-only historical record.' }
};

const WIZARD_STEPS = [
  { id: 1, label: 'Readiness' },
  { id: 2, label: 'Outcomes' },
  { id: 3, label: 'Grade 10 streams' },
  { id: 4, label: 'Promotion preview' },
  { id: 5, label: 'Final confirmation' }
];

function fmtDate(value) {
  if (!value) return 'Not set';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Not set';
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function dateInput(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString().slice(0, 10);
}

function fmtRange(start, end) {
  return `${fmtDate(start)} - ${fmtDate(end)}`;
}

function errorMessage(err, fallback) {
  return err?.response?.data?.error || err?.message || fallback;
}

function statusOf(year) {
  return STATUS_META[year?.status] || STATUS_META.draft;
}

function percent(part, total) {
  if (!total) return 0;
  return Math.round((Number(part || 0) / Number(total)) * 100);
}

function Badge({ tone = 'muted', children }) {
  return <span className={`ay-badge ay-badge-${tone}`}>{children}</span>;
}

function Stat({ label, value, hint, tone = 'default' }) {
  return (
    <div className={`ay-stat ay-stat-${tone}`}>
      <span className="ay-stat-label">{label}</span>
      <strong className="ay-stat-value">{value}</strong>
      {hint ? <span className="ay-stat-hint">{hint}</span> : null}
    </div>
  );
}

function EmptyState({ icon = 'calendar', title, copy, action }) {
  return (
    <div className="ay-empty">
      <span className="ay-empty-icon"><Icon name={icon} size={22} /></span>
      <h3>{title}</h3>
      <p>{copy}</p>
      {action}
    </div>
  );
}

function Field({ label, hint, children, htmlFor }) {
  return (
    <label className="ay-field" htmlFor={htmlFor}>
      <span className="ay-field-label">{label}</span>
      {children}
      {hint ? <span className="ay-field-hint">{hint}</span> : null}
    </label>
  );
}

function FormError({ message }) {
  if (!message) return null;
  return (
    <div className="ay-inline-error" role="alert">
      <Icon name="alert" size={15} />
      <span>{message}</span>
    </div>
  );
}

function Notice({ notice, onDismiss }) {
  if (!notice) return null;
  return (
    <div className={`ay-notice ay-notice-${notice.type}`} role="status" aria-live="polite">
      <Icon name={notice.type === 'error' ? 'alert' : 'check'} size={16} />
      <span>{notice.text}</span>
      <button type="button" className="ay-icon-btn" onClick={onDismiss} aria-label="Dismiss message">
        <Icon name="x" size={14} />
      </button>
    </div>
  );
}

function ConfirmDialog({ state, onCancel, onConfirm, busy }) {
  return (
    <Modal
      open={!!state}
      onClose={busy ? undefined : onCancel}
      title={state?.title || 'Confirm'}
      maxWidth={480}
      footer={(
        <div className="ay-modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>Cancel</button>
          <button type="button" className={`btn ${state?.danger ? 'btn-danger' : 'btn-primary'}`} onClick={onConfirm} disabled={busy}>
            {busy ? 'Working...' : (state?.confirmLabel || 'Confirm')}
          </button>
        </div>
      )}
    >
      <p className="ay-confirm-copy">{state?.copy}</p>
      {state?.meta ? <div className="ay-confirm-meta">{state.meta}</div> : null}
    </Modal>
  );
}

function YearForm({ open, editing, form, setForm, onClose, onSave, busy, error }) {
  const locked = editing && ['current', 'ending', 'ended'].includes(editing.status);
  const update = (key, value) => setForm((prev) => ({ ...prev, [key]: value }));
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editing ? 'Edit academic year' : 'Create academic year'}
      maxWidth={620}
      footer={(
        <div className="ay-modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="btn btn-primary" onClick={onSave} disabled={busy}>
            {busy ? 'Saving...' : (editing ? 'Save changes' : 'Create year')}
          </button>
        </div>
      )}
    >
      <div className="ay-form-grid">
        <Field label="Year name" hint="Example: 2026/2027. The name is referenced by enrollments." htmlFor="ay-year-name">
          <input
            id="ay-year-name"
            value={form.name}
            onChange={(e) => update('name', e.target.value)}
            placeholder="2026/2027"
            maxLength={80}
            disabled={locked}
          />
        </Field>
        <Field label="Start date" htmlFor="ay-year-start">
          <input id="ay-year-start" type="date" value={form.startDate} onChange={(e) => update('startDate', e.target.value)} />
        </Field>
        <Field label="End date" htmlFor="ay-year-end">
          <input id="ay-year-end" type="date" value={form.endDate} onChange={(e) => update('endDate', e.target.value)} />
        </Field>
        {!editing ? (
          <label className="ay-check ay-check-wide">
            <input
              type="checkbox"
              checked={!!form.makeCurrent}
              onChange={(e) => update('makeCurrent', e.target.checked)}
            />
            <span>
              <strong>Make this the current academic year</strong>
              <small>Only one year can be current. Registration opens for it immediately.</small>
            </span>
          </label>
        ) : null}
      </div>
      {locked ? (
        <p className="ay-form-note">
          The name is locked once a year is current because enrollments and records already reference it. Dates remain editable until the year ends.
        </p>
      ) : null}
      <FormError message={error} />
    </Modal>
  );
}

function TermForm({ open, editing, form, setForm, years, onClose, onSave, busy, error }) {
  const update = (key, value) => setForm((prev) => ({ ...prev, [key]: value }));
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editing ? 'Edit term' : 'Create term'}
      maxWidth={620}
      footer={(
        <div className="ay-modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="btn btn-primary" onClick={onSave} disabled={busy}>
            {busy ? 'Saving...' : (editing ? 'Save changes' : 'Create term')}
          </button>
        </div>
      )}
    >
      <div className="ay-form-grid">
        <Field label="Academic year" htmlFor="ay-term-year">
          <select id="ay-term-year" value={form.academicYearId} onChange={(e) => update('academicYearId', e.target.value)}>
            <option value="">Select a year</option>
            {years.map((year) => (
              <option key={year._id} value={year._id} disabled={['ending', 'ended'].includes(year.status)}>
                {year.name} {year.status === 'current' ? '(current)' : ''}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Term name" htmlFor="ay-term-name">
          <input id="ay-term-name" value={form.name} onChange={(e) => update('name', e.target.value)} placeholder="Term 1" maxLength={80} />
        </Field>
        <Field label="Start date" htmlFor="ay-term-start">
          <input id="ay-term-start" type="date" value={form.startDate} onChange={(e) => update('startDate', e.target.value)} />
        </Field>
        <Field label="End date" htmlFor="ay-term-end">
          <input id="ay-term-end" type="date" value={form.endDate} onChange={(e) => update('endDate', e.target.value)} />
        </Field>
        <Field label="Order" hint="Used to order terms inside the year." htmlFor="ay-term-order">
          <input id="ay-term-order" type="number" min="0" max="1000" value={form.order} onChange={(e) => update('order', e.target.value)} />
        </Field>
      </div>
      <p className="ay-form-note">A term must fall inside its academic year and may not overlap another term in the same year.</p>
      <FormError message={error} />
    </Modal>
  );
}

function SemesterForm({ open, editing, form, setForm, terms, years, onClose, onSave, busy, error }) {
  const update = (key, value) => setForm((prev) => ({ ...prev, [key]: value }));
  const yearNameFor = (id) => years.find((year) => String(year._id) === String(id))?.name || 'Unknown year';
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editing ? 'Edit semester' : 'Create semester'}
      maxWidth={620}
      footer={(
        <div className="ay-modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="btn btn-primary" onClick={onSave} disabled={busy}>
            {busy ? 'Saving...' : (editing ? 'Save changes' : 'Create semester')}
          </button>
        </div>
      )}
    >
      <div className="ay-form-grid">
        <Field label="Term" htmlFor="ay-semester-term">
          <select id="ay-semester-term" value={form.termId} onChange={(e) => update('termId', e.target.value)}>
            <option value="">Select a term</option>
            {terms.map((term) => (
              <option key={term._id} value={term._id}>{term.name} - {yearNameFor(term.academicYearId)}</option>
            ))}
          </select>
        </Field>
        <Field label="Semester name" htmlFor="ay-semester-name">
          <input id="ay-semester-name" value={form.name} onChange={(e) => update('name', e.target.value)} placeholder="Semester 1" maxLength={80} />
        </Field>
        <Field label="Start date" htmlFor="ay-semester-start">
          <input id="ay-semester-start" type="date" value={form.startDate} onChange={(e) => update('startDate', e.target.value)} />
        </Field>
        <Field label="End date" htmlFor="ay-semester-end">
          <input id="ay-semester-end" type="date" value={form.endDate} onChange={(e) => update('endDate', e.target.value)} />
        </Field>
        <Field label="Order" htmlFor="ay-semester-order">
          <input id="ay-semester-order" type="number" min="0" max="1000" value={form.order} onChange={(e) => update('order', e.target.value)} />
        </Field>
      </div>
      <p className="ay-form-note">A semester must fall inside its term and may not overlap another semester in the same term.</p>
      <FormError message={error} />
    </Modal>
  );
}

function ScaleForm({ open, editing, form, setForm, onClose, onSave, busy, error }) {
  const update = (key, value) => setForm((prev) => ({ ...prev, [key]: value }));
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editing ? 'Edit grade scale' : 'Create grade scale'}
      maxWidth={620}
      footer={(
        <div className="ay-modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="btn btn-primary" onClick={onSave} disabled={busy}>
            {busy ? 'Saving...' : (editing ? 'Save changes' : 'Create scale')}
          </button>
        </div>
      )}
    >
      <div className="ay-form-grid">
        <Field label="Grade level" htmlFor="ay-scale-grade">
          <input id="ay-scale-grade" type="number" min="0" max="13" value={form.gradeLevel} onChange={(e) => update('gradeLevel', e.target.value)} />
        </Field>
        <Field label="Letter" htmlFor="ay-scale-letter">
          <input id="ay-scale-letter" value={form.gradeLetter} onChange={(e) => update('gradeLetter', e.target.value)} placeholder="A" maxLength={10} />
        </Field>
        <Field label="Minimum score" htmlFor="ay-scale-min">
          <input id="ay-scale-min" type="number" min="0" max="100" step="0.01" value={form.minScore} onChange={(e) => update('minScore', e.target.value)} />
        </Field>
        <Field label="Maximum score" htmlFor="ay-scale-max">
          <input id="ay-scale-max" type="number" min="0" max="100" step="0.01" value={form.maxScore} onChange={(e) => update('maxScore', e.target.value)} />
        </Field>
        <Field label="Points" htmlFor="ay-scale-points">
          <input id="ay-scale-points" type="number" min="0" max="100" step="0.01" value={form.points} onChange={(e) => update('points', e.target.value)} />
        </Field>
        <Field label="Order" htmlFor="ay-scale-order">
          <input id="ay-scale-order" type="number" min="0" max="1000" value={form.order} onChange={(e) => update('order', e.target.value)} />
        </Field>
        <label className="ay-check ay-check-wide">
          <input type="checkbox" checked={!!form.isPass} onChange={(e) => update('isPass', e.target.checked)} />
          <span><strong>Passing grade</strong><small>Scores in this range count as a pass.</small></span>
        </label>
      </div>
      <p className="ay-form-note">Ranges for the same grade and school may not overlap.</p>
      <FormError message={error} />
    </Modal>
  );
}

export default function AcademicStructure() {
  const { canEditCurriculum } = useRoleFlags();
  const canEdit = !!canEditCurriculum;

  const [tab, setTab] = useState('years');
  const [years, setYears] = useState([]);
  const [terms, setTerms] = useState([]);
  const [semesters, setSemesters] = useState([]);
  const [scales, setScales] = useState([]);
  const [activeStudents, setActiveStudents] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState(null);

  const [termYearFilter, setTermYearFilter] = useState(null);
  const [semesterTermFilter, setSemesterTermFilter] = useState(null);

  const [modal, setModal] = useState(null);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState({});
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [confirm, setConfirm] = useState(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const [wizard, setWizard] = useState(null);
  const [wizardBusy, setWizardBusy] = useState(false);
  const [wizardError, setWizardError] = useState('');
  const [selections, setSelections] = useState({});
  const [preview, setPreview] = useState(null);
  const [targetYearId, setTargetYearId] = useState('');
  const [finalNotes, setFinalNotes] = useState('');
  const [finalConfirmed, setFinalConfirmed] = useState(false);
  const [result, setResult] = useState(null);
  const [record, setRecord] = useState(null);
  const [recordLoading, setRecordLoading] = useState(false);
  const [recordError, setRecordError] = useState('');

  const yearById = useMemo(() => {
    const map = new Map();
    years.forEach((year) => map.set(String(year._id), year));
    return map;
  }, [years]);

  const currentYear = useMemo(
    () => years.find((year) => year.isCurrent && ['current', 'ending'].includes(year.status)) || null,
    [years]
  );
  const draftYears = useMemo(() => years.filter((year) => year.status === 'draft'), [years]);

  const load = useCallback(async ({ quiet = false } = {}) => {
    if (!quiet) setLoading(true);
    setLoadError('');
    try {
      const [yearsRes, termsRes, semestersRes, scalesRes] = await Promise.all([
        api.get('/academic/years'),
        api.get('/academic/terms'),
        api.get('/academic/semesters'),
        api.get('/academic/grade-scales')
      ]);
      const nextYears = yearsRes.data.academicYears || [];
      setYears(nextYears);
      setActiveStudents(Number(yearsRes.data.activeStudents || 0));
      setTerms(termsRes.data.terms || []);
      setSemesters(semestersRes.data.semesters || []);
      setScales(scalesRes.data.gradeScales || []);
      setTermYearFilter((value) => (value == null
        ? String((nextYears.find((y) => y.isCurrent) || nextYears[0] || {})._id || '')
        : value));
      setSemesterTermFilter((value) => (value == null
        ? String((termsRes.data.terms || [])[0]?._id || '')
        : value));
    } catch (err) {
      setLoadError(errorMessage(err, 'The academic structure could not be loaded.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => setNotice(null), 7000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const filteredTerms = useMemo(() => {
    if (!termYearFilter) return terms;
    return terms.filter((term) => String(term.academicYearId) === String(termYearFilter));
  }, [terms, termYearFilter]);

  const filteredSemesters = useMemo(() => {
    if (!semesterTermFilter) return semesters;
    return semesters.filter((semester) => String(semester.termId) === String(semesterTermFilter));
  }, [semesters, semesterTermFilter]);

  const termsForSelectedYear = useMemo(() => {
    const editableYearIds = new Set(years.filter((year) => !['ending', 'ended'].includes(year.status)).map((y) => String(y._id)));
    return terms.filter((term) => editableYearIds.has(String(term.academicYearId)));
  }, [terms, years]);

  const openYearModal = (year = null) => {
    setEditing(year);
    setForm(year ? {
      name: year.name,
      startDate: dateInput(year.startDate),
      endDate: dateInput(year.endDate),
      makeCurrent: false
    } : { name: '', startDate: '', endDate: '', makeCurrent: false });
    setFormError('');
    setDirty(false);
    setModal('year');
  };

  const openTermModal = (term = null) => {
    setEditing(term);
    const defaultYear = currentYear?._id || draftYears[0]?._id || years[0]?._id || '';
    setForm(term ? {
      academicYearId: String(term.academicYearId),
      name: term.name,
      startDate: dateInput(term.startDate),
      endDate: dateInput(term.endDate),
      order: term.order || 1
    } : { academicYearId: String(defaultYear), name: '', startDate: '', endDate: '', order: 1 });
    setFormError('');
    setDirty(false);
    setModal('term');
  };

  const openSemesterModal = (semester = null) => {
    setEditing(semester);
    setForm(semester ? {
      termId: String(semester.termId),
      name: semester.name,
      startDate: dateInput(semester.startDate),
      endDate: dateInput(semester.endDate),
      order: semester.order || 1
    } : { termId: String(termsForSelectedYear[0]?._id || ''), name: '', startDate: '', endDate: '', order: 1 });
    setFormError('');
    setDirty(false);
    setModal('semester');
  };

  const openScaleModal = (scale = null) => {
    setEditing(scale);
    setForm(scale ? {
      gradeLevel: scale.gradeLevel,
      gradeLetter: scale.gradeLetter,
      minScore: scale.minScore,
      maxScore: scale.maxScore,
      points: scale.points || 0,
      isPass: scale.isPass !== false,
      order: scale.order || 0
    } : {
      gradeLevel: 9, gradeLetter: '', minScore: 0, maxScore: 100, points: 0, isPass: true, order: 0
    });
    setFormError('');
    setDirty(false);
    setModal('scale');
  };

  const markDirty = (updater) => {
    setDirty(true);
    updater();
  };

  const closeModal = () => {
    if (saving) return;
    if (dirty && !window.confirm('Discard the unsaved changes in this form?')) return;
    setModal(null);
    setEditing(null);
    setFormError('');
    setDirty(false);
  };

  const saveYear = async () => {
    if (saving) return;
    setFormError('');
    if (!String(form.name || '').trim()) { setFormError('A name is required.'); return; }
    if (!form.startDate || !form.endDate) { setFormError('Start and end dates are required.'); return; }
    if (new Date(form.endDate) <= new Date(form.startDate)) { setFormError('The end date must be after the start date.'); return; }
    setSaving(true);
    try {
      const body = {
        name: String(form.name).trim(),
        startDate: form.startDate,
        endDate: form.endDate
      };
      if (!editing && form.makeCurrent) body.isCurrent = true;
      if (editing) await api.put(`/academic/years/${editing._id}`, body);
      else await api.post('/academic/years', body);
      setModal(null);
      setEditing(null);
      setDirty(false);
      setNotice({ type: 'success', text: editing ? 'Academic year updated.' : 'Academic year created.' });
      await load({ quiet: true });
    } catch (err) {
      setFormError(errorMessage(err, 'The academic year could not be saved. Your entries are still here.'));
    } finally {
      setSaving(false);
    }
  };

  const saveTerm = async () => {
    if (saving) return;
    setFormError('');
    if (!form.academicYearId || !form.name || !form.startDate || !form.endDate) {
      setFormError('Choose a year and complete the name and dates.');
      return;
    }
    setSaving(true);
    try {
      const body = {
        academicYearId: form.academicYearId,
        name: form.name,
        startDate: form.startDate,
        endDate: form.endDate,
        order: form.order
      };
      if (editing) await api.put(`/academic/terms/${editing._id}`, body);
      else await api.post('/academic/terms', body);
      setModal(null);
      setEditing(null);
      setDirty(false);
      setNotice({ type: 'success', text: editing ? 'Term updated.' : 'Term created.' });
      await load({ quiet: true });
    } catch (err) {
      setFormError(errorMessage(err, 'The term could not be saved. Your entries are still here.'));
    } finally {
      setSaving(false);
    }
  };

  const saveSemester = async () => {
    if (saving) return;
    setFormError('');
    if (!form.termId || !form.name || !form.startDate || !form.endDate) {
      setFormError('Choose a term and complete the name and dates.');
      return;
    }
    setSaving(true);
    try {
      const body = {
        termId: form.termId,
        name: form.name,
        startDate: form.startDate,
        endDate: form.endDate,
        order: form.order
      };
      if (editing) await api.put(`/academic/semesters/${editing._id}`, body);
      else await api.post('/academic/semesters', body);
      setModal(null);
      setEditing(null);
      setDirty(false);
      setNotice({ type: 'success', text: editing ? 'Semester updated.' : 'Semester created.' });
      await load({ quiet: true });
    } catch (err) {
      setFormError(errorMessage(err, 'The semester could not be saved. Your entries are still here.'));
    } finally {
      setSaving(false);
    }
  };

  const saveScale = async () => {
    if (saving) return;
    setFormError('');
    const min = Number(form.minScore);
    const max = Number(form.maxScore);
    if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max) {
      setFormError('The minimum score must be lower than the maximum score.');
      return;
    }
    setSaving(true);
    try {
      const body = {
        gradeLevel: form.gradeLevel,
        gradeLetter: String(form.gradeLetter || '').trim(),
        minScore: min,
        maxScore: max,
        points: form.points,
        isPass: !!form.isPass,
        order: form.order
      };
      if (editing) await api.put(`/academic/grade-scales/${editing._id}`, body);
      else await api.post('/academic/grade-scales', body);
      setModal(null);
      setEditing(null);
      setDirty(false);
      setNotice({ type: 'success', text: editing ? 'Grade scale updated.' : 'Grade scale created.' });
      await load({ quiet: true });
    } catch (err) {
      setFormError(errorMessage(err, 'The grade scale could not be saved. Your entries are still here.'));
    } finally {
      setSaving(false);
    }
  };

  const requestSetCurrent = (year) => {
    setConfirm({
      title: 'Make this year current?',
      copy: `New registrations, imports and current-year screens will use ${year.name}. Only one academic year can be current.`,
      confirmLabel: 'Make current',
      action: async () => {
        await api.post(`/academic/years/${year._id}/set-current`);
        setNotice({ type: 'success', text: `${year.name} is now the current academic year.` });
        await load({ quiet: true });
      },
      meta: `${fmtRange(year.startDate, year.endDate)}${currentYear ? ` - ${currentYear.name} is currently active.` : ''}`
    });
  };

  const requestDeleteYear = (year) => {
    setConfirm({
      title: 'Delete this academic year?',
      copy: 'This is only allowed for a draft year with no terms or historical enrollment records.',
      confirmLabel: 'Delete year',
      danger: true,
      action: async () => {
        await api.delete(`/academic/years/${year._id}`);
        setNotice({ type: 'success', text: `${year.name} was deleted.` });
        await load({ quiet: true });
      },
      meta: year.name
    });
  };

  const requestDeleteTerm = (term) => {
    setConfirm({
      title: 'Delete this term?',
      copy: 'A term with semesters cannot be deleted. Deleting a term does not change student records.',
      confirmLabel: 'Delete term',
      danger: true,
      action: async () => {
        await api.delete(`/academic/terms/${term._id}`);
        setNotice({ type: 'success', text: `${term.name} was deleted.` });
        await load({ quiet: true });
      },
      meta: term.name
    });
  };

  const requestDeleteSemester = (semester) => {
    setConfirm({
      title: 'Delete this semester?',
      copy: 'Deleting a semester removes it from the calendar. Existing marks and report-card snapshots are not rewritten.',
      confirmLabel: 'Delete semester',
      danger: true,
      action: async () => {
        await api.delete(`/academic/semesters/${semester._id}`);
        setNotice({ type: 'success', text: `${semester.name} was deleted.` });
        await load({ quiet: true });
      },
      meta: semester.name
    });
  };

  const requestDeleteScale = (scale) => {
    setConfirm({
      title: 'Delete this grade scale?',
      copy: 'The range will no longer be offered for this grade. Existing report-card snapshots keep the values they already stored.',
      confirmLabel: 'Delete scale',
      danger: true,
      action: async () => {
        await api.delete(`/academic/grade-scales/${scale._id}`);
        setNotice({ type: 'success', text: 'Grade scale deleted.' });
        await load({ quiet: true });
      },
      meta: `Grade ${scale.gradeLevel} - ${scale.gradeLetter}`
    });
  };

  const runConfirm = async () => {
    if (!confirm || confirmBusy) return;
    setConfirmBusy(true);
    try {
      await confirm.action();
      setConfirm(null);
    } catch (err) {
      setNotice({ type: 'error', text: errorMessage(err, 'That action could not be completed.') });
    } finally {
      setConfirmBusy(false);
    }
  };

  const requestStartYearEnd = (year) => {
    setConfirm({
      title: 'Start the year-end review?',
      copy: 'Registration and imports will be paused while this year is marked Ending. Students are not moved until you complete the final confirmation.',
      confirmLabel: 'Start review',
      action: async () => {
        if (year.status === 'current') {
          await api.post(`/academic/years/${year._id}/end/initiate`);
        }
        await load({ quiet: true });
        await openWizard({ ...year, status: 'ending' });
      },
      meta: year.name
    });
  };

  const openWizard = async (year) => {
    setWizard({
      year,
      step: 1,
      readOnly: year.status === 'ended',
      readiness: null,
      plan: null
    });
    setWizardError('');
    setWizardBusy(true);
    setSelections({});
    setPreview(null);
    setResult(null);
    setTargetYearId('');
    setFinalNotes('');
    setFinalConfirmed(false);
    try {
      const res = await api.get(`/academic/years/${year._id}/readiness`);
      setWizard((prev) => prev ? {
        ...prev,
        year: res.data.academicYear || prev.year,
        readiness: res.data,
        plan: res.data.plan || []
      } : prev);
    } catch (err) {
      setWizardError(errorMessage(err, 'The year-end readiness review could not be loaded.'));
    } finally {
      setWizardBusy(false);
    }
  };

  const viewRecord = async (year) => {
    setRecord({ year });
    setRecordLoading(true);
    setRecordError('');
    try {
      const res = await api.get(`/academic/years/${year._id}/promotion`);
      setRecord({ year, batch: res.data.batch });
    } catch (err) {
      setRecordError(errorMessage(err, 'The completion record could not be loaded.'));
    } finally {
      setRecordLoading(false);
    }
  };

  const closeWizard = () => {
    if (wizardBusy) return;
    setWizard(null);
    setWizardError('');
    setPreview(null);
  };

  const loadPreview = async (nextSelections = selections) => {
    if (!wizard || wizardBusy) return false;
    setWizardBusy(true);
    setWizardError('');
    try {
      const res = await api.post(`/academic/years/${wizard.year._id}/promotion-preview`, {
        streams: nextSelections
      });
      setPreview(res.data);
      setWizard((prev) => prev ? { ...prev, plan: res.data.plan || [], readiness: res.data } : prev);
      return true;
    } catch (err) {
      setWizardError(errorMessage(err, 'The promotion preview could not be calculated.'));
      return false;
    } finally {
      setWizardBusy(false);
    }
  };

  const goToStep = async (step) => {
    if (!wizard) return;
    setWizardError('');
    if (step === 3) {
      setWizard((prev) => ({ ...prev, step: 3 }));
      return;
    }
    if (step === 4) {
      const ok = await loadPreview();
      if (ok) setWizard((prev) => ({ ...prev, step: 4 }));
      return;
    }
    if (step === 5) {
      if (!preview) {
        const ok = await loadPreview();
        if (!ok) return;
      }
      const suggested = draftYears.find((year) => String(year._id) !== String(wizard.year._id));
      if (!targetYearId && suggested) setTargetYearId(String(suggested._id));
      setWizard((prev) => ({ ...prev, step: 5 }));
      return;
    }
    setWizard((prev) => ({ ...prev, step }));
  };

  const finalize = async () => {
    if (!wizard || wizardBusy) return;
    if (!targetYearId) { setWizardError('Choose the next academic year. The system never invents one.'); return; }
    if (!finalConfirmed) { setWizardError('Tick the confirmation before finalizing.'); return; }
    const unresolved = (preview?.plan || []).filter((row) => !row.ready);
    if (unresolved.length) {
      setWizardError('The review still has blocked students. Return to the readiness step and resolve them.');
      return;
    }
    setWizardBusy(true);
    setWizardError('');
    try {
      const res = await api.post(`/academic/years/${wizard.year._id}/end/finalize`, {
        targetAcademicYearId: targetYearId,
        streams: selections,
        confirm: true,
        notes: finalNotes
      });
      setResult(res.data);
      setWizard((prev) => prev ? { ...prev, step: 6 } : prev);
      await load({ quiet: true });
    } catch (err) {
      const data = err?.response?.data;
      setWizardError(
        data?.error
        || 'The year could not be finalized. Nothing was partially promoted.'
      );
    } finally {
      setWizardBusy(false);
    }
  };

  const plan = preview?.plan || wizard?.plan || [];
  const readiness = preview || wizard?.readiness;
  const counts = readiness?.counts || {};
  const streamRows = plan.filter((row) => row.requiresStream);
  const selectedStreams = Object.keys(selections).filter((key) => String(selections[key] || '').trim()).length;

  return (
    <div className="ay-page">
      <header className="ay-hero">
        <div className="ay-hero-copy">
          <span className="ay-eyebrow"><Icon name="grad" size={15} /> Academic operations</span>
          <h1>Academic structure</h1>
          <p>One authoritative calendar for the school. Enrollment, results and year-end progression all read from here.</p>
        </div>
        <div className="ay-hero-actions">
          <button type="button" className="btn btn-ghost" onClick={() => load()} disabled={loading}>
            <Icon name="refresh" size={15} /> {loading ? 'Refreshing...' : 'Refresh'}
          </button>
          {canEdit ? (
            <button type="button" className="btn btn-primary" onClick={() => openYearModal()}>
              <Icon name="plus" size={15} /> New academic year
            </button>
          ) : null}
        </div>
      </header>

      <Notice notice={notice} onDismiss={() => setNotice(null)} />

      {loadError ? (
        <div className="ay-load-error" role="alert">
          <div>
            <strong>The academic structure could not be loaded.</strong>
            <p>{loadError}</p>
          </div>
          <button type="button" className="btn btn-outline" onClick={() => load()}>Retry</button>
        </div>
      ) : null}

      <section className="ay-current-card" aria-label="Current academic year">
        {loading && !currentYear ? (
          <div className="ay-skeleton ay-skeleton-current" />
        ) : currentYear ? (
          <>
            <div className="ay-current-main">
              <div className="ay-current-mark"><Icon name="calendar" size={24} /></div>
              <div>
                <div className="ay-current-kicker">Current academic year</div>
                <div className="ay-current-title-row">
                  <h2>{currentYear.name}</h2>
                  <Badge tone={statusOf(currentYear).tone}>{statusOf(currentYear).label}</Badge>
                </div>
                <p>{fmtRange(currentYear.startDate, currentYear.endDate)}</p>
                <small>{statusOf(currentYear).description}</small>
              </div>
            </div>
            <div className="ay-current-facts">
              <div><span>Active students</span><strong>{activeStudents}</strong></div>
              <div><span>Year enrollments</span><strong>{currentYear.enrollmentCount || 0}</strong></div>
              <div><span>Terms</span><strong>{terms.filter((term) => String(term.academicYearId) === String(currentYear._id)).length}</strong></div>
              <div><span>Grade scales</span><strong>{scales.length}</strong></div>
            </div>
            {canEdit ? (
              <div className="ay-current-actions">
                {currentYear.status === 'current' ? (
                  <button type="button" className="btn btn-primary" onClick={() => requestStartYearEnd(currentYear)}>
                    Start year-end review <Icon name="chevronRight" size={15} />
                  </button>
                ) : (
                  <button type="button" className="btn btn-primary" onClick={() => openWizard(currentYear)}>
                    Continue year-end review <Icon name="chevronRight" size={15} />
                  </button>
                )}
                <button type="button" className="btn btn-ghost" onClick={() => openYearModal(currentYear)}>Edit dates</button>
              </div>
            ) : null}
          </>
        ) : (
          <div className="ay-current-empty">
            <span className="ay-empty-icon"><Icon name="alert" size={22} /></span>
            <div>
              <h2>No current academic year</h2>
              <p>Registration and imports are unavailable until the Academics team creates and activates a year.</p>
            </div>
            {canEdit ? (
              <button type="button" className="btn btn-primary" onClick={() => openYearModal()}>
                <Icon name="plus" size={15} /> Create academic year
              </button>
            ) : null}
          </div>
        )}
      </section>

      <nav className="ay-tabs" aria-label="Academic structure sections">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`ay-tab ${tab === item.id ? 'active' : ''}`}
            onClick={() => setTab(item.id)}
            aria-current={tab === item.id ? 'page' : undefined}
          >
            <Icon name={item.icon} size={16} />
            <span>{item.label}</span>
            <Badge tone="muted">
              {item.id === 'years' ? years.length
                : item.id === 'terms' ? terms.length
                  : item.id === 'semesters' ? semesters.length
                    : scales.length}
            </Badge>
          </button>
        ))}
      </nav>

      {loading && !years.length ? (
        <div className="ay-loading-grid" aria-label="Loading academic structure">
          <div className="ay-skeleton" />
          <div className="ay-skeleton" />
          <div className="ay-skeleton" />
        </div>
      ) : null}

      {tab === 'years' ? (
        <section className="ay-section" aria-labelledby="ay-years-heading">
          <div className="ay-section-head">
            <div>
              <h2 id="ay-years-heading">Academic years</h2>
              <p>Set the one year the school operates in. Ending a year uses the review workflow, never a direct edit.</p>
            </div>
            {canEdit ? <button type="button" className="btn btn-outline" onClick={() => openYearModal()}>Add year</button> : null}
          </div>
          {!years.length && !loading ? (
            <EmptyState
              title="No academic years yet"
              copy="Create the first year, then make it current so registration can open."
              action={canEdit ? <button type="button" className="btn btn-primary" onClick={() => openYearModal()}>Create academic year</button> : null}
            />
          ) : (
            <div className="ay-year-grid">
              {years.map((year) => {
                const meta = statusOf(year);
                return (
                  <article key={year._id} className={`ay-year-card ay-year-${year.status}`}>
                    <div className="ay-year-top">
                      <div>
                        <div className="ay-year-kicker">{year.status === 'current' ? 'In operation' : meta.label}</div>
                        <h3>{year.name}</h3>
                        <p>{fmtRange(year.startDate, year.endDate)}</p>
                      </div>
                      <Badge tone={meta.tone}>{meta.label}</Badge>
                    </div>
                    <div className="ay-year-meta">
                      <span><Icon name="users" size={14} /> {year.enrollmentCount || 0} enrollments</span>
                      <span><Icon name="layers" size={14} /> {terms.filter((term) => String(term.academicYearId) === String(year._id)).length} terms</span>
                    </div>
                    {year.status === 'ended' && year.promotionSummary ? (
                      <div className="ay-year-outcome">
                        <span>{year.promotionSummary.promoted || 0} promoted</span>
                        <span>{year.promotionSummary.retained || 0} retained</span>
                        <span>{year.promotionSummary.graduated || 0} graduated</span>
                      </div>
                    ) : null}
                    <div className="ay-year-actions">
                      {canEdit && year.status === 'draft' ? (
                        <button type="button" className="btn btn-primary btn-sm" onClick={() => requestSetCurrent(year)}>Make current</button>
                      ) : null}
                      {canEdit && year.status === 'draft' ? (
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => openYearModal(year)}>Edit</button>
                      ) : null}
                      {canEdit && year.status === 'current' ? (
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => openYearModal(year)}>Edit dates</button>
                      ) : null}
                      {canEdit && year.status === 'ending' ? (
                        <button type="button" className="btn btn-primary btn-sm" onClick={() => openWizard(year)}>Continue review</button>
                      ) : null}
                      {year.status === 'ended' ? (
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => viewRecord(year)}>View results</button>
                      ) : null}
                      {canEdit && year.status === 'draft' ? (
                        <button type="button" className="ay-icon-btn ay-icon-danger" onClick={() => requestDeleteYear(year)} aria-label={`Delete ${year.name}`} title="Delete draft year">
                          <Icon name="trash" size={15} />
                        </button>
                      ) : null}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      ) : null}

      {tab === 'terms' ? (
        <section className="ay-section" aria-labelledby="ay-terms-heading">
          <div className="ay-section-head">
            <div>
              <h2 id="ay-terms-heading">Terms</h2>
              <p>Terms sit inside one academic year and cannot overlap. Calendar changes are frozen while a year is ending or ended.</p>
            </div>
            <div className="ay-section-tools">
              <label className="ay-compact-field">
                <span>Academic year</span>
                <select value={termYearFilter == null ? '' : termYearFilter} onChange={(e) => setTermYearFilter(e.target.value)}>
                  <option value="">All years</option>
                  {years.map((year) => <option key={year._id} value={year._id}>{year.name}</option>)}
                </select>
              </label>
              {canEdit ? <button type="button" className="btn btn-primary" onClick={() => openTermModal()}>Add term</button> : null}
            </div>
          </div>
          {!filteredTerms.length ? (
            <EmptyState
              icon="layers"
              title="No terms for this view"
              copy="A year can be configured with terms, and each term can then hold semesters."
              action={canEdit ? <button type="button" className="btn btn-primary" onClick={() => openTermModal()}>Create term</button> : null}
            />
          ) : (
            <div className="ay-table-card">
              <div className="ay-table-wrap">
                <table className="ay-table">
                  <thead>
                    <tr><th>Term</th><th>Academic year</th><th>Dates</th><th>Order</th><th>Semesters</th><th><span className="sr-only">Actions</span></th></tr>
                  </thead>
                  <tbody>
                    {filteredTerms.map((term) => {
                      const parent = yearById.get(String(term.academicYearId));
                      const locked = !parent || ['ending', 'ended'].includes(parent.status);
                      return (
                        <tr key={term._id}>
                          <td><strong>{term.name}</strong></td>
                          <td>{parent?.name || 'Unknown year'}</td>
                          <td className="ay-nowrap">{fmtRange(term.startDate, term.endDate)}</td>
                          <td>{term.order}</td>
                          <td>{semesters.filter((semester) => String(semester.termId) === String(term._id)).length}</td>
                          <td>
                            {canEdit && !locked ? (
                              <div className="ay-row-actions">
                                <button type="button" className="ay-icon-btn" onClick={() => openTermModal(term)} aria-label={`Edit ${term.name}`}><Icon name="edit" size={15} /></button>
                                <button type="button" className="ay-icon-btn ay-icon-danger" onClick={() => requestDeleteTerm(term)} aria-label={`Delete ${term.name}`}><Icon name="trash" size={15} /></button>
                              </div>
                            ) : <span className="ay-readonly">Read-only</span>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      ) : null}

      {tab === 'semesters' ? (
        <section className="ay-section" aria-labelledby="ay-semesters-heading">
          <div className="ay-section-head">
            <div>
              <h2 id="ay-semesters-heading">Semesters</h2>
              <p>Semesters belong to a term and stay inside its dates. Existing marks keep the semester value they were recorded with.</p>
            </div>
            <div className="ay-section-tools">
              <label className="ay-compact-field">
                <span>Term</span>
                <select value={semesterTermFilter == null ? '' : semesterTermFilter} onChange={(e) => setSemesterTermFilter(e.target.value)}>
                  <option value="">All terms</option>
                  {terms.map((term) => <option key={term._id} value={term._id}>{term.name} - {yearById.get(String(term.academicYearId))?.name || ''}</option>)}
                </select>
              </label>
              {canEdit ? <button type="button" className="btn btn-primary" onClick={() => openSemesterModal()}>Add semester</button> : null}
            </div>
          </div>
          {!filteredSemesters.length ? (
            <EmptyState
              icon="clock"
              title="No semesters for this view"
              copy="Create a term first, then add the teaching periods inside it."
              action={canEdit ? <button type="button" className="btn btn-primary" onClick={() => openSemesterModal()}>Create semester</button> : null}
            />
          ) : (
            <div className="ay-table-card">
              <div className="ay-table-wrap">
                <table className="ay-table">
                  <thead>
                    <tr><th>Semester</th><th>Term</th><th>Academic year</th><th>Dates</th><th>Order</th><th><span className="sr-only">Actions</span></th></tr>
                  </thead>
                  <tbody>
                    {filteredSemesters.map((semester) => {
                      const parent = terms.find((term) => String(term._id) === String(semester.termId));
                      const year = parent ? yearById.get(String(parent.academicYearId)) : null;
                      const locked = !year || ['ending', 'ended'].includes(year.status);
                      return (
                        <tr key={semester._id}>
                          <td><strong>{semester.name}</strong></td>
                          <td>{parent?.name || 'Unknown term'}</td>
                          <td>{year?.name || 'Unknown year'}</td>
                          <td className="ay-nowrap">{fmtRange(semester.startDate, semester.endDate)}</td>
                          <td>{semester.order}</td>
                          <td>
                            {canEdit && !locked ? (
                              <div className="ay-row-actions">
                                <button type="button" className="ay-icon-btn" onClick={() => openSemesterModal(semester)} aria-label={`Edit ${semester.name}`}><Icon name="edit" size={15} /></button>
                                <button type="button" className="ay-icon-btn ay-icon-danger" onClick={() => requestDeleteSemester(semester)} aria-label={`Delete ${semester.name}`}><Icon name="trash" size={15} /></button>
                              </div>
                            ) : <span className="ay-readonly">Read-only</span>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      ) : null}

      {tab === 'scales' ? (
        <section className="ay-section" aria-labelledby="ay-scales-heading">
          <div className="ay-section-head">
            <div>
              <h2 id="ay-scales-heading">Grade scales</h2>
              <p>Score bands and pass values by grade. Ranges for one grade may not overlap.</p>
            </div>
            {canEdit ? <button type="button" className="btn btn-primary" onClick={() => openScaleModal()}>Add scale</button> : null}
          </div>
          {!scales.length ? (
            <EmptyState
              icon="award"
              title="No grade scales configured"
              copy="Add a score range for each grade. This is a presentation scale; pass/fail still uses the school pass rules."
              action={canEdit ? <button type="button" className="btn btn-primary" onClick={() => openScaleModal()}>Create grade scale</button> : null}
            />
          ) : (
            <div className="ay-table-card">
              <div className="ay-table-wrap">
                <table className="ay-table">
                  <thead>
                    <tr><th>Grade</th><th>Letter</th><th>Range</th><th>Points</th><th>Result</th><th><span className="sr-only">Actions</span></th></tr>
                  </thead>
                  <tbody>
                    {[...scales].sort((a, b) => a.gradeLevel - b.gradeLevel || a.order - b.order).map((scale) => (
                      <tr key={scale._id}>
                        <td><strong>Grade {scale.gradeLevel}</strong></td>
                        <td><Badge tone="muted">{scale.gradeLetter}</Badge></td>
                        <td className="ay-nowrap">{scale.minScore} - {scale.maxScore}</td>
                        <td>{scale.points || 0}</td>
                        <td><Badge tone={scale.isPass ? 'green' : 'amber'}>{scale.isPass ? 'Pass' : 'Fail'}</Badge></td>
                        <td>
                          {canEdit ? (
                            <div className="ay-row-actions">
                              <button type="button" className="ay-icon-btn" onClick={() => openScaleModal(scale)} aria-label={`Edit grade ${scale.gradeLevel} ${scale.gradeLetter}`}><Icon name="edit" size={15} /></button>
                              <button type="button" className="ay-icon-btn ay-icon-danger" onClick={() => requestDeleteScale(scale)} aria-label={`Delete grade ${scale.gradeLevel} ${scale.gradeLetter}`}><Icon name="trash" size={15} /></button>
                            </div>
                          ) : <span className="ay-readonly">Read-only</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      ) : null}

      <YearForm
        open={modal === 'year'}
        editing={editing}
        form={form}
        setForm={(updater) => markDirty(() => setForm(updater))}
        onClose={closeModal}
        onSave={saveYear}
        busy={saving}
        error={formError}
      />
      <TermForm
        open={modal === 'term'}
        editing={editing}
        form={form}
        setForm={(updater) => markDirty(() => setForm(updater))}
        years={years}
        onClose={closeModal}
        onSave={saveTerm}
        busy={saving}
        error={formError}
      />
      <SemesterForm
        open={modal === 'semester'}
        editing={editing}
        form={form}
        setForm={(updater) => markDirty(() => setForm(updater))}
        terms={terms}
        years={years}
        onClose={closeModal}
        onSave={saveSemester}
        busy={saving}
        error={formError}
      />
      <ScaleForm
        open={modal === 'scale'}
        editing={editing}
        form={form}
        setForm={(updater) => markDirty(() => setForm(updater))}
        onClose={closeModal}
        onSave={saveScale}
        busy={saving}
        error={formError}
      />

      <ConfirmDialog
        state={confirm}
        busy={confirmBusy}
        onCancel={() => { if (!confirmBusy) setConfirm(null); }}
        onConfirm={runConfirm}
      />

      <Modal
        open={!!wizard}
        onClose={closeWizard}
        title={wizard ? `Year-end review - ${wizard.year.name}` : 'Year-end review'}
        maxWidth={1100}
        closeOnEsc={!wizardBusy}
        footer={(
          <div className="ay-wizard-footer">
            <div>
              {wizard?.step > 1 && wizard?.step < 6 ? (
                <button type="button" className="btn btn-ghost" onClick={() => setWizard((prev) => ({ ...prev, step: prev.step - 1 }))} disabled={wizardBusy}>
                  Back
                </button>
              ) : null}
            </div>
            <div className="ay-wizard-footer-right">
              <button type="button" className="btn btn-ghost" onClick={closeWizard} disabled={wizardBusy}>
                {wizard?.step === 6 ? 'Close' : 'Cancel'}
              </button>
              {wizard && wizard.step < 5 && !wizard.readOnly ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={wizardBusy || (wizard.step === 3 && streamRows.some((row) => !row.selectedStream && !selections[row.studentId]))}
                  onClick={() => goToStep(wizard.step + 1)}
                >
                  {wizardBusy ? 'Checking...' : wizard.step === 3 ? 'Review promotion' : 'Continue'}
                  <Icon name="chevronRight" size={15} />
                </button>
              ) : null}
              {wizard && wizard.step === 5 && !wizard.readOnly ? (
                <button type="button" className="btn btn-danger" onClick={finalize} disabled={wizardBusy || !finalConfirmed || !targetYearId || (counts.requiringReview || 0) > 0}>
                  {wizardBusy ? 'Finalizing...' : 'Finalize year'}
                </button>
              ) : null}
            </div>
          </div>
        )}
      >
        {!wizard ? null : wizardBusy && !readiness ? (
          <div className="ay-wizard-loading"><div className="ay-skeleton" /><div className="ay-skeleton" /></div>
        ) : (
          <div className="ay-wizard">
            <div className="ay-wizard-hero">
              <div>
                <span className="ay-eyebrow">Year-end workflow</span>
                <h2>{wizard.year.name}</h2>
                <p>Outcomes come from the same marks, subjects and pass rules used by report cards. Nothing is recalculated in the browser.</p>
              </div>
              <div className="ay-wizard-summary">
                <span>{counts.total || 0} students</span>
                <span>{counts.passed || 0} passed</span>
                <span>{counts.failed || 0} failed</span>
              </div>
            </div>

            <ol className="ay-steps" aria-label="Year-end steps">
              {WIZARD_STEPS.map((step) => (
                <li key={step.id} className={`${wizard.step === step.id ? 'active' : ''} ${wizard.step > step.id ? 'complete' : ''}`}>
                  <span className="ay-step-number">{wizard.step > step.id ? <Icon name="check" size={13} /> : step.id}</span>
                  <span>{step.label}</span>
                </li>
              ))}
            </ol>

            <FormError message={wizardError} />

            {wizard.step === 1 ? (
              <div className="ay-wizard-panel">
                <div className="ay-stat-grid">
                  <Stat label="Students reviewed" value={counts.total || 0} hint="Active students in this year" />
                  <Stat label="Passed" value={counts.passed || 0} tone="green" hint={`${percent(counts.passed, counts.total)}% of cohort`} />
                  <Stat label="Failed" value={counts.failed || 0} tone="amber" hint="Will remain in the same grade" />
                  <Stat label="Needs review" value={counts.requiringReview || 0} tone={(counts.requiringReview || 0) > 0 ? 'danger' : 'default'} hint="Missing outcomes or stream choices" />
                </div>
                <div className="ay-readiness-grid">
                  <div className="ay-panel">
                    <div className="ay-panel-title">
                      <h3>Readiness</h3>
                      <Badge tone={counts.requiringReview ? 'amber' : 'green'}>
                        {counts.requiringReview ? `${counts.requiringReview} blocked` : 'Ready'}
                      </Badge>
                    </div>
                    <div className="ay-checklist">
                      <div className={counts.pending ? 'warn' : 'ok'}>
                        <Icon name={counts.pending ? 'alert' : 'check'} size={15} />
                        <span>{counts.pending || 0} unresolved outcomes</span>
                      </div>
                      <div className={counts.grade10MissingStream ? 'warn' : 'ok'}>
                        <Icon name={counts.grade10MissingStream ? 'alert' : 'check'} size={15} />
                        <span>{counts.grade10MissingStream || 0} Grade 10 stream choices missing</span>
                      </div>
                      <div className="ok">
                        <Icon name="check" size={15} />
                        <span>{counts.promoted || 0} promote, {counts.retained || 0} retain, {counts.graduated || 0} graduate</span>
                      </div>
                      <div className="ok">
                        <Icon name="check" size={15} />
                        <span>Teacher accounts and assignments are not changed by progression</span>
                      </div>
                    </div>
                  </div>
                  <div className="ay-panel">
                    <div className="ay-panel-title">
                      <h3>Blocking students</h3>
                      <Badge tone={readiness?.blocking?.length ? 'amber' : 'muted'}>{readiness?.blocking?.length || 0}</Badge>
                    </div>
                    {readiness?.blocking?.length ? (
                      <ul className="ay-blocker-list">
                        {readiness.blocking.slice(0, 8).map((row) => (
                          <li key={row.studentId}>
                            <strong>{row.studentName}</strong>
                            <span>{row.studentId}</span>
                            <small>{row.issues.join(' ')}</small>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <div className="ay-mini-empty">
                        <Icon name="check" size={18} />
                        <span>No blocking issues. Continue to review every outcome.</span>
                      </div>
                    )}
                    {readiness?.blocking?.length > 8 ? <p className="ay-small-muted">+ {readiness.blocking.length - 8} more</p> : null}
                  </div>
                </div>
                <p className="ay-form-note">
                  Grade {readiness?.highestConfiguredGrade || 12} is the highest configured grade. Students who pass it follow the school graduation policy.
                </p>
              </div>
            ) : null}

            {wizard.step === 2 ? (
              <div className="ay-wizard-panel">
                <div className="ay-wizard-panel-head">
                  <div>
                    <h3>Outcome review</h3>
                    <p>Pass/fail is taken from recorded marks and the school pass mark. Non-decisive subjects do not decide senior pass/fail.</p>
                  </div>
                  <Badge tone={counts.requiringReview ? 'amber' : 'green'}>{plan.length} students</Badge>
                </div>
                <OutcomeTable rows={plan} />
              </div>
            ) : null}

            {wizard.step === 3 ? (
              <div className="ay-wizard-panel">
                <div className="ay-wizard-panel-head">
                  <div>
                    <h3>Grade 10 stream selection</h3>
                    <p>Only students who passed Grade 10 need a stream. No stream is assigned from marks, gender or assumptions.</p>
                  </div>
                  <Badge tone={streamRows.length ? 'amber' : 'green'}>{streamRows.length} required</Badge>
                </div>
                {streamRows.length ? (
                  <div className="ay-stream-list">
                    {streamRows.map((row) => (
                      <div key={row.studentId} className="ay-stream-row">
                        <div className="ay-stream-student">
                          <strong>{row.studentName}</strong>
                          <span>{row.studentId} - Grade {row.previousGrade}{row.previousSection ? ` ${row.previousSection}` : ''}</span>
                          <small>{row.average != null ? `${row.average}% average` : 'Average unavailable'} - pass mark {row.passMark}%</small>
                        </div>
                        <label className="ay-compact-field ay-stream-select">
                          <span>Grade 11 stream</span>
                          <select
                            value={selections[row.studentId] || ''}
                            onChange={(e) => {
                              const value = e.target.value;
                              setSelections((prev) => ({ ...prev, [row.studentId]: value }));
                              setPreview(null);
                            }}
                          >
                            <option value="">Choose a stream</option>
                            {(readiness?.availableStreams || []).map((stream) => <option key={stream} value={stream}>{stream}</option>)}
                          </select>
                        </label>
                        <Badge tone={selections[row.studentId] ? 'green' : 'amber'}>
                          {selections[row.studentId] || 'Required'}
                        </Badge>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="ay-mini-empty"><Icon name="check" size={18} /><span>No Grade 10 passers need a stream selection in this review.</span></div>
                )}
                <p className="ay-form-note">{selectedStreams} stream choice{selectedStreams === 1 ? '' : 's'} selected. Continue to recalculate the promotion preview on the server.</p>
              </div>
            ) : null}

            {wizard.step === 4 ? (
              <div className="ay-wizard-panel">
                <div className="ay-wizard-panel-head">
                  <div>
                    <h3>Promotion preview</h3>
                    <p>This is the server's final plan. Students are not moved until the last step.</p>
                  </div>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => loadPreview()} disabled={wizardBusy}>
                    <Icon name="refresh" size={14} /> Recalculate
                  </button>
                </div>
                <div className="ay-stat-grid">
                  <Stat label="Promote" value={counts.promoted || 0} tone="green" hint="Next grade in the new year" />
                  <Stat label="Retain" value={counts.retained || 0} tone="amber" hint="Same grade, new year enrollment" />
                  <Stat label="Graduate" value={counts.graduated || 0} tone="blue" hint="Highest configured grade" />
                  <Stat label="Blocked" value={counts.requiringReview || 0} tone={(counts.requiringReview || 0) ? 'danger' : 'default'} hint="Must be zero to finalize" />
                </div>
                <OutcomeTable rows={plan} compact />
              </div>
            ) : null}

            {wizard.step === 5 ? (
              <div className="ay-wizard-panel">
                <div className="ay-wizard-panel-head">
                  <div>
                    <h3>Final confirmation</h3>
                    <p>Choose the existing draft year that will become current. The system never creates or guesses the next year.</p>
                  </div>
                  <Badge tone={counts.requiringReview ? 'amber' : 'green'}>{counts.requiringReview ? 'Blocked' : 'Ready'}</Badge>
                </div>
                <div className="ay-final-grid">
                  <div className="ay-panel">
                    <label className="ay-field">
                      <span className="ay-field-label">Next academic year</span>
                      <select value={targetYearId} onChange={(e) => setTargetYearId(e.target.value)}>
                        <option value="">Choose a draft year</option>
                        {draftYears.map((year) => (
                          <option key={year._id} value={year._id}>{year.name} - {fmtRange(year.startDate, year.endDate)}</option>
                        ))}
                      </select>
                    </label>
                    {!draftYears.length ? (
                      <div className="ay-inline-error" role="alert">
                        <Icon name="alert" size={15} />
                        <span>There is no draft year to activate. Create the next academic year in the Academic years section first.</span>
                      </div>
                    ) : null}
                    <label className="ay-field">
                      <span className="ay-field-label">Review notes (optional)</span>
                      <textarea rows="3" value={finalNotes} onChange={(e) => setFinalNotes(e.target.value)} placeholder="Context for the audit trail" maxLength={500} />
                    </label>
                    <label className="ay-check ay-final-check">
                      <input type="checkbox" checked={finalConfirmed} onChange={(e) => setFinalConfirmed(e.target.checked)} />
                      <span>
                        <strong>I have reviewed the outcomes and stream selections.</strong>
                        <small>This will create new-year enrollments, preserve the old year, end {wizard.year.name}, and make the selected year current.</small>
                      </span>
                    </label>
                  </div>
                  <div className="ay-panel ay-final-summary">
                    <h4>What will happen</h4>
                    <ul>
                      <li><Icon name="check" size={14} /> {counts.promoted || 0} students move up one configured grade.</li>
                      <li><Icon name="check" size={14} /> {counts.retained || 0} students remain in the same grade with a new-year enrollment.</li>
                      <li><Icon name="check" size={14} /> {counts.graduated || 0} students follow the graduation policy.</li>
                      <li><Icon name="check" size={14} /> Prior year grade, stream, section, marks, exams, attendance and report cards are preserved.</li>
                      <li><Icon name="check" size={14} /> Teacher accounts, roles and subject/class assignments do not change.</li>
                    </ul>
                    <div className="ay-final-warning">
                      <Icon name="lock" size={15} />
                      <span>If the server rejects any part, no partial promotion is kept. You can correct the issue and retry.</span>
                    </div>
                  </div>
                </div>
              </div>
            ) : null}

            {wizard.step === 6 && result ? (
              <div className="ay-wizard-panel ay-success-panel">
                <div className="ay-success-icon"><Icon name="check" size={30} /></div>
                <h3>Academic year finalized</h3>
                <p>{wizard.year.name} has ended. The next year is now current and the new enrollments are recorded.</p>
                <div className="ay-stat-grid">
                  <Stat label="Promoted" value={result.summary?.promoted || 0} tone="green" />
                  <Stat label="Retained" value={result.summary?.retained || 0} tone="amber" />
                  <Stat label="Graduated" value={result.summary?.graduated || 0} tone="blue" />
                  <Stat label="Skipped" value={result.summary?.skipped || 0} />
                </div>
                <p className="ay-small-muted">A completion record is kept in the audit trail and can be reopened from the ended year card.</p>
              </div>
            ) : null}

            {wizard.readOnly && wizard.step < 6 ? (
              <div className="ay-wizard-panel">
                <OutcomeTable rows={plan} />
              </div>
            ) : null}
          </div>
        )}
      </Modal>

      <Modal
        open={!!record}
        onClose={() => { if (!recordLoading) setRecord(null); }}
        title={record ? `Completion record - ${record.year?.name || ''}` : 'Completion record'}
        maxWidth={980}
        footer={<div className="ay-modal-actions"><button type="button" className="btn btn-ghost" onClick={() => setRecord(null)}>Close</button></div>}
      >
        {recordLoading ? <div className="ay-wizard-loading"><div className="ay-skeleton" /><div className="ay-skeleton" /></div> : null}
        <FormError message={recordError} />
        {record?.batch ? (
          <div className="ay-record">
            <div className="ay-stat-grid">
              <Stat label="Promoted" value={record.batch.summary?.promoted || 0} tone="green" />
              <Stat label="Retained" value={record.batch.summary?.retained || 0} tone="amber" />
              <Stat label="Graduated" value={record.batch.summary?.graduated || 0} tone="blue" />
              <Stat label="Completed" value={fmtDate(record.batch.completedAt)} />
            </div>
            <p className="ay-small-muted">
              Operation {record.batch.operationId || record.batch._id}. This record was written by the final confirmation.
            </p>
            <OutcomeTable rows={record.batch.plan || []} compact />
          </div>
        ) : null}
      </Modal>
    </div>
  );
}

function OutcomeTable({ rows, compact = false }) {
  if (!rows?.length) {
    return <div className="ay-mini-empty"><Icon name="info" size={18} /><span>No students are in this review.</span></div>;
  }
  return (
    <div className="ay-table-wrap ay-outcome-wrap">
      <table className={`ay-table ay-outcome-table ${compact ? 'compact' : ''}`}>
        <thead>
          <tr>
            <th>Student</th>
            <th>Grade</th>
            <th>Average</th>
            <th>Result</th>
            <th>Action</th>
            <th>Next placement</th>
            <th>State</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const actionTone = row.action === 'promote' ? 'green'
              : row.action === 'retain' ? 'amber'
                : row.action === 'graduate' ? 'blue' : 'muted';
            return (
              <tr key={row.studentId} className={row.ready ? '' : 'blocked'}>
                <td>
                  <strong>{row.studentName}</strong>
                  <span className="ay-cell-sub">{row.studentId}</span>
                </td>
                <td>{row.previousGrade}{row.previousSection ? ` ${row.previousSection}` : ''}</td>
                <td>{row.average != null ? `${row.average}%` : 'Unavailable'}</td>
                <td>
                  <Badge tone={row.outcome === 'passed' ? 'green' : row.outcome === 'failed' ? 'amber' : 'danger'}>
                    {row.result}
                  </Badge>
                </td>
                <td><Badge tone={actionTone}>{row.action === 'promote' ? 'Promote' : row.action === 'retain' ? 'Retain' : row.action === 'graduate' ? 'Graduate' : 'Review'}</Badge></td>
                <td>
                  {row.action === 'graduate' ? 'Graduation policy'
                    : row.action === 'review' ? 'Not decided'
                      : `Grade ${row.proposedGrade}${row.proposedSection ? ` ${row.proposedSection}` : ''}${row.proposedStream ? ` - ${row.proposedStream}` : ''}`}
                </td>
                <td>
                  {row.ready ? <span className="ay-state-ok"><Icon name="check" size={13} /> Ready</span>
                    : <span className="ay-state-blocked" title={row.issues.join(' ')}><Icon name="alert" size={13} /> {row.issues.length} issue{row.issues.length === 1 ? '' : 's'}</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
