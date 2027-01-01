import { useEffect, useMemo, useRef, useState } from 'react';
import api from '../../api';
import { useAuth } from '../../context/AuthContext';
import Icon from '../../components/Icon';
import Modal from '../../components/ui/Modal';
import { EmptyState } from '../../components/ui/States';
import {
  buildFallbackFilename, exportErrorMessage, formatNumber, saveBlob, filenameFromHeaders
} from '../../utils/exportUtils';

const STEPS = [
  { key: 'dataset', label: 'Dataset' },
  { key: 'scope', label: 'Scope' },
  { key: 'fields', label: 'Columns' },
  { key: 'review', label: 'Review' }
];

const EMPTY_FILTERS = {
  academicYear: 'all',
  grades: [],
  sections: [],
  subjects: [],
  exams: [],
  semesters: [],
  statuses: [],
  teachers: [],
  categories: [],
  from: '',
  to: '',
  search: ''
};

function emptyFilters() {
  return { ...EMPTY_FILTERS };
}

function defaultFields(dataset) {
  return dataset ? dataset.fields.filter((field) => field.default).map((field) => field.key) : [];
}

function stringList(value, max = 200) {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => String(entry)).filter(Boolean).slice(0, max);
}

// A saved configuration is only a set of choices. Everything in it is filtered
// against the dataset the server currently publishes (a field or filter that no
// longer exists is dropped), and the server re-validates the whole request again
// on preview and generation.
function normalizeSavedFilters(raw, dataset) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const supports = new Set(dataset.supports || []);
  return {
    academicYear: supports.has('academicYear') && typeof source.academicYear === 'string' && source.academicYear
      ? source.academicYear
      : 'all',
    grades: supports.has('grades') ? stringList(source.grades).filter((g) => /^\d{1,2}$/.test(g)) : [],
    sections: supports.has('sections') ? stringList(source.sections) : [],
    subjects: supports.has('subjects') ? stringList(source.subjects) : [],
    exams: supports.has('exams') ? stringList(source.exams) : [],
    semesters: supports.has('semesters') ? stringList(source.semesters).filter((s) => s === '1' || s === '2') : [],
    statuses: supports.has('statuses') ? stringList(source.statuses) : [],
    teachers: supports.has('teachers') ? stringList(source.teachers) : [],
    categories: supports.has('categories') ? stringList(source.categories) : [],
    from: supports.has('dates') && typeof source.from === 'string' ? source.from.slice(0, 10) : '',
    to: supports.has('dates') && typeof source.to === 'string' ? source.to.slice(0, 10) : '',
    search: supports.has('search') ? String(source.search || '').slice(0, 80) : ''
  };
}

function storageKey(schoolId) {
  return `eduos.export.configs.${schoolId || 'school'}`;
}

function readSavedConfigs(schoolId) {
  try {
    const raw = window.localStorage.getItem(storageKey(schoolId));
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((entry) => entry && entry.name && entry.dataset) : [];
  } catch {
    return [];
  }
}

function writeSavedConfigs(schoolId, configs) {
  try {
    window.localStorage.setItem(storageKey(schoolId), JSON.stringify(configs));
    return true;
  } catch {
    return false;
  }
}

// Filter dependencies live here so the picker and the prune-on-change logic use
// exactly the same rule. A grade change narrows sections, subjects and exams.
function sectionsForGrades(options, grades) {
  const all = (options.sections || []).map(String);
  if (!grades.length) return all.sort();
  const fromClasses = [...new Set((options.classes || [])
    .filter((entry) => grades.includes(String(entry.grade)) && entry.section)
    .map((entry) => String(entry.section)))];
  return (fromClasses.length ? fromClasses : all).sort();
}

function subjectsForGrades(options, grades) {
  return (options.subjects || []).filter((subject) => !grades.length
    || subject.gradeLevel == null
    || grades.includes(String(subject.gradeLevel)));
}

function examsForGrades(options, grades) {
  return (options.exams || []).filter((exam) => !grades.length
    || exam.gradeLevel == null
    || grades.includes(String(exam.gradeLevel)));
}

function yearLabel(filters, catalog) {
  if (!filters || filters.academicYear === 'all') return 'All academic years';
  if (filters.academicYear === 'current') {
    const current = catalog?.options?.currentAcademicYear;
    return current ? `Current academic year (${current})` : 'Current academic year';
  }
  return `Academic year ${filters.academicYear}`;
}

function buildFilterChips(dataset, filters, catalog) {
  if (!dataset) return [];
  const supports = new Set(dataset.supports || []);
  const chips = [];
  if (supports.has('academicYear')) chips.push(yearLabel(filters, catalog));
  if (filters.grades.length) chips.push(`Grade${filters.grades.length > 1 ? 's' : ''} ${filters.grades.join(', ')}`);
  if (filters.sections.length) chips.push(`Section${filters.sections.length > 1 ? 's' : ''} ${filters.sections.join(', ')}`);
  if (filters.semesters.length) chips.push(`Semester ${filters.semesters.join(' & ')}`);
  if (filters.subjects.length) chips.push(`${filters.subjects.length} subject${filters.subjects.length > 1 ? 's' : ''}`);
  if (filters.exams.length) chips.push(`${filters.exams.length} exam${filters.exams.length > 1 ? 's' : ''}`);
  if (filters.teachers.length) chips.push(`${filters.teachers.length} staff member${filters.teachers.length > 1 ? 's' : ''}`);
  if (filters.statuses.length) {
    const labels = dataset.statusOptions || [];
    chips.push(labels.filter((option) => filters.statuses.includes(option.value)).map((option) => option.label).join(', ') || `${filters.statuses.length} statuses`);
  }
  if (filters.categories.length) {
    const labels = (catalog?.options?.activityCategories || []);
    chips.push(labels.filter((option) => filters.categories.includes(option.value)).map((option) => option.label).join(', ') || `${filters.categories.length} categories`);
  }
  if (filters.from || filters.to) {
    chips.push(`Dates: ${filters.from || 'start'} to ${filters.to || 'today'}`);
  }
  if (filters.search) chips.push(`Search: “${filters.search}”`);
  return chips;
}

// Searchable multi-select. Kept local to the export center: it renders removable
// chips, filters its own options and never loads anything from the server.
function MultiSelect({ id, label, options, value, onChange, placeholder, disabled = false }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const rootRef = useRef(null);
  const labelId = `${id}-label`;
  const menuId = `${id}-menu`;

  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (event) => {
      if (rootRef.current && !rootRef.current.contains(event.target)) setOpen(false);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const selected = options.filter((option) => value.includes(String(option.value)));
  const needle = query.trim().toLowerCase();
  const visible = needle
    ? options.filter((option) => `${option.label} ${option.meta || ''}`.toLowerCase().includes(needle))
    : options;

  const toggle = (optionValue) => {
    const key = String(optionValue);
    onChange(value.includes(key) ? value.filter((entry) => entry !== key) : [...value, key]);
  };

  return (
    <div className="ec-field ec-multiselect" ref={rootRef}>
      <span className="ec-label" id={labelId}>{label}</span>
      <div className={`ec-ms-control${disabled ? ' is-disabled' : ''}`}>
        <div className="ec-ms-chips">
          {selected.length === 0 && <span className="ec-ms-placeholder">{placeholder || 'All'}</span>}
          {selected.map((option) => (
            <span className="ec-chip" key={option.value}>
              {option.label}
              <button
                type="button"
                className="ec-chip-remove"
                aria-label={`Remove ${option.label}`}
                onClick={() => toggle(option.value)}
                disabled={disabled}
              >
                ×
              </button>
            </span>
          ))}
        </div>
        <button
          type="button"
          className="ec-ms-toggle"
          aria-expanded={open}
          aria-controls={menuId}
          aria-labelledby={labelId}
          onClick={() => setOpen((current) => !current)}
          disabled={disabled || options.length === 0}
        >
          <Icon name="chevronDown" size={15} />
        </button>
      </div>
      {open && (
        <div className="ec-ms-menu" id={menuId} role="group" aria-labelledby={labelId}>
          {options.length > 8 && (
            <input
              type="search"
              className="ec-ms-search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={`Search ${label.toLowerCase()}…`}
              aria-label={`Search ${label}`}
            />
          )}
          <div className="ec-ms-list">
            {visible.length === 0 && <div className="ec-ms-empty">No matches.</div>}
            {visible.map((option) => {
              const checked = value.includes(String(option.value));
              return (
                <label className={`ec-ms-option${checked ? ' is-checked' : ''}`} key={option.value}>
                  <input type="checkbox" checked={checked} onChange={() => toggle(option.value)} />
                  <span className="ec-ms-option-label">{option.label}</span>
                  {option.meta && <span className="ec-ms-option-meta">{option.meta}</span>}
                </label>
              );
            })}
          </div>
          <div className="ec-ms-foot">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onChange([])} disabled={!value.length}>
              Clear
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(false)}>Done</button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function ExportWizard({ open, onClose, catalog, initialDataset = '', onExported }) {
  const { session } = useAuth();
  const [datasetKey, setDatasetKey] = useState('');
  const [step, setStep] = useState(0);
  const [filters, setFilters] = useState(emptyFilters);
  const [fields, setFields] = useState([]);
  const [format, setFormat] = useState('csv');
  const [datasetQuery, setDatasetQuery] = useState('');
  const [formError, setFormError] = useState('');
  const [preview, setPreview] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [previewNonce, setPreviewNonce] = useState(0);
  const [genState, setGenState] = useState('idle');
  const [genError, setGenError] = useState('');
  const [genFile, setGenFile] = useState('');
  const [genCount, setGenCount] = useState(0);
  const [saved, setSaved] = useState([]);
  const [savedError, setSavedError] = useState('');
  const [saveName, setSaveName] = useState('');
  const [saveMessage, setSaveMessage] = useState(null);

  const dataset = useMemo(
    () => (catalog?.datasets || []).find((entry) => entry.key === datasetKey) || null,
    [catalog, datasetKey]
  );
  const supports = useMemo(() => new Set(dataset?.supports || []), [dataset]);
  const options = catalog?.options || {};

  // Opening the wizard starts a fresh configuration. A dataset card passes its
  // key, which skips the picker and lands on scope selection.
  useEffect(() => {
    if (!open || !catalog) return;
    setSaved(readSavedConfigs(session?.school_id));
    setSavedError('');
    setDatasetQuery('');
    setSaveName('');
    setSaveMessage(null);
    setFormError('');
    setGenState('idle');
    setGenError('');
    setGenFile('');
    setGenCount(0);
    setPreview(null);
    setPreviewError('');
    setPreviewLoading(false);
    setFilters(emptyFilters());
    const chosen = initialDataset
      ? (catalog.datasets || []).find((entry) => entry.key === initialDataset)
      : null;
    if (chosen) {
      setDatasetKey(chosen.key);
      setFields(defaultFields(chosen));
      setFormat((chosen.formats && chosen.formats[0]) || 'csv');
      setStep(1);
    } else {
      setDatasetKey('');
      setFields([]);
      setFormat('csv');
      setStep(0);
    }
  }, [open, initialDataset, catalog, session?.school_id]);

  const chooseDataset = (key) => {
    const chosen = (catalog?.datasets || []).find((entry) => entry.key === key);
    if (!chosen) return;
    setDatasetKey(chosen.key);
    setFields(defaultFields(chosen));
    setFormat((chosen.formats && chosen.formats[0]) || 'csv');
    setFilters((current) => ({
      ...emptyFilters(),
      academicYear: chosen.supports.includes('academicYear') && current.academicYear !== 'all'
        ? current.academicYear
        : 'all'
    }));
    setStep(1);
    setFormError('');
    setGenState('idle');
    setGenError('');
    setGenFile('');
    setPreview(null);
    setPreviewError('');
  };

  const optionList = (list) => (list || []).map((entry) => ({
    value: String(entry.value ?? entry.id ?? entry),
    label: String(entry.label ?? entry.name ?? entry),
    meta: entry.meta || [
      entry.gradeLevel != null ? `Grade ${entry.gradeLevel}` : '',
      entry.stream || ''
    ].filter(Boolean).join(' · ')
  }));

  const gradeOptions = optionList((options.grades || []).map((grade) => ({ value: grade, label: `Grade ${grade}` })));

  const sectionOptions = useMemo(() => sectionsForGrades(options, filters.grades)
    .map((section) => ({ value: section, label: `Section ${section}` })), [options, filters.grades]);

  const subjectOptions = useMemo(() => subjectsForGrades(options, filters.grades)
    .map((subject) => ({
      value: String(subject.id),
      label: subject.name,
      meta: [subject.gradeLevel != null ? `Grade ${subject.gradeLevel}` : '', subject.stream]
        .filter(Boolean).join(' · ')
    })), [options, filters.grades]);

  const examOptions = useMemo(() => examsForGrades(options, filters.grades)
    .map((exam) => ({
      value: String(exam.id),
      label: exam.title,
      meta: [exam.academicYear, exam.semester ? `Semester ${exam.semester}` : '']
        .filter(Boolean).join(' · ')
    })), [options, filters.grades]);

  const staffOptions = useMemo(() => (options.staff || []).map((person) => ({
    value: String(person.id), label: person.fullName, meta: person.role
  })), [options.staff]);

  const statusOptions = useMemo(() => (dataset?.statusOptions || []).map((option) => ({
    value: option.value, label: option.label
  })), [dataset]);

  const categoryOptions = useMemo(() => (dataset?.categoryFilter
    ? (options.activityCategories || []).map((option) => ({ value: option.value, label: option.label }))
    : []), [dataset, options.activityCategories]);

  const yearOptions = useMemo(() => {
    const years = options.academicYears || [];
    const current = options.currentAcademicYear;
    const list = [{ value: 'all', label: 'All academic years' }];
    list.push({
      value: 'current',
      label: current ? `Current academic year (${current})` : 'Current academic year (not configured)',
      disabled: !current
    });
    for (const year of years) {
      if (!year.value) continue;
      list.push({ value: String(year.value), label: String(year.label || year.value) });
    }
    return list;
  }, [options.academicYears]);

  const updateFilter = (key, value) => {
    setFilters((current) => {
      const next = { ...current, [key]: value };
      // Sections, subjects and exams live inside grades. Dropping a grade must
      // not leave a filter pointing at a record the new scope does not contain.
      if (key === 'grades') {
        const grades = value;
        const allowedSections = new Set(sectionsForGrades(options, grades));
        next.sections = current.sections.filter((section) => allowedSections.has(section));
        const allowedSubjects = new Set(subjectsForGrades(options, grades).map((subject) => String(subject.id)));
        next.subjects = current.subjects.filter((subject) => allowedSubjects.has(subject));
        const allowedExams = new Set(examsForGrades(options, grades).map((exam) => String(exam.id)));
        next.exams = current.exams.filter((exam) => allowedExams.has(exam));
      }
      return next;
    });
    setFormError('');
    setGenState('idle');
    setGenError('');
  };

  const toggleField = (key) => {
    setFields((current) => (current.includes(key)
      ? current.filter((entry) => entry !== key)
      : [...current, key]));
    setGenState('idle');
    setGenError('');
  };

  const selectAllFields = () => {
    setFields((dataset?.fields || []).map((field) => field.key));
    setGenState('idle');
  };

  const clearFields = () => {
    // Import-critical columns stay selected: the server always includes them, and
    // the interface must not imply they were dropped.
    setFields((dataset?.fields || []).filter((field) => field.requiredImport).map((field) => field.key));
    setGenState('idle');
  };

  const fieldGroups = useMemo(() => {
    const groups = new Map();
    for (const field of (dataset?.fields || [])) {
      if (!groups.has(field.group)) groups.set(field.group, { key: field.group, label: field.groupLabel, fields: [] });
      groups.get(field.group).fields.push(field);
    }
    return [...groups.values()];
  }, [dataset]);

  const missingCritical = useMemo(() => (dataset ? dataset.fields
    .filter((field) => field.importCritical || field.requiredImport)
    .filter((field) => !fields.includes(field.key)) : []), [dataset, fields]);

  const compatibility = useMemo(() => {
    if (!dataset) return null;
    if (!dataset.importCompatible) {
      return { compatible: false, message: dataset.importNote || 'This is a reporting export, not an import file.' };
    }
    if (missingCritical.length) {
      return {
        compatible: false,
        message: `Reporting export. Re-import needs: ${missingCritical.map((field) => field.label).join(', ')}.`
      };
    }
    return { compatible: true, message: dataset.importNote || 'This file can be imported back into EduProject.' };
  }, [dataset, missingCritical]);

  const payload = useMemo(() => {
    if (!dataset) return null;
    return {
      dataset: dataset.key,
      format,
      fields,
      filters: {
        academicYear: supports.has('academicYear') ? filters.academicYear : 'all',
        grades: filters.grades,
        sections: filters.sections,
        subjects: filters.subjects,
        exams: filters.exams,
        semesters: filters.semesters,
        statuses: filters.statuses,
        teachers: filters.teachers,
        categories: filters.categories,
        from: filters.from || null,
        to: filters.to || null,
        search: filters.search.trim()
      }
    };
  }, [dataset, format, fields, filters, supports]);

  const payloadKey = useMemo(() => (payload ? JSON.stringify(payload) : ''), [payload]);

  // The preview is a real server query: exact count plus the first five rows,
  // already projected through the same field allowlist as the file.
  useEffect(() => {
    if (!open || step !== 3 || !payloadKey) return undefined;
    let active = true;
    setPreviewLoading(true);
    setPreview(null);
    setPreviewError('');
    setGenState('idle');
    setGenError('');
    setGenFile('');
    api.post('/admin/export/preview', JSON.parse(payloadKey))
      .then((response) => {
        if (active) setPreview(response.data);
      })
      .catch(async (error) => {
        if (active) setPreviewError(await exportErrorMessage(error, 'The preview could not be loaded.'));
      })
      .finally(() => {
        if (active) setPreviewLoading(false);
      });
    return () => { active = false; };
  }, [open, step, payloadKey, previewNonce]);

  const dateError = useMemo(
    () => (filters.from && filters.to && filters.from > filters.to
      ? 'The start date must be on or before the end date.'
      : ''),
    [filters.from, filters.to]
  );

  const goNext = () => {
    if (step === 0 && !dataset) {
      setFormError('Choose a dataset to export.');
      return;
    }
    if (step === 1 && dateError) {
      setFormError(dateError);
      return;
    }
    if (step === 2 && fields.length === 0) {
      setFormError('Select at least one column.');
      return;
    }
    setFormError('');
    setStep((current) => Math.min(STEPS.length - 1, current + 1));
  };

  const goBack = () => {
    setFormError('');
    setStep((current) => Math.max(0, current - 1));
  };

  const generate = async () => {
    if (!payloadKey || genState === 'generating') return;
    const body = JSON.parse(payloadKey);
    setGenState('generating');
    setGenError('');
    setGenFile('');
    try {
      const response = await api.post('/admin/export/generate', body, { responseType: 'blob' });
      const blob = response.data;
      if (!blob || !blob.size) {
        throw new Error('The server returned an empty file. Adjust the filters and try again.');
      }
      if ((blob.type || '').includes('application/json')) {
        const text = await blob.text();
        let message = 'The export could not be generated. Please try again.';
        try {
          const parsed = JSON.parse(text);
          if (parsed && parsed.error) message = parsed.error;
        } catch {
          /* keep the generic message */
        }
        throw new Error(message);
      }
      const fallback = buildFallbackFilename(body.dataset, body.filters, body.format);
      const filename = filenameFromHeaders(response.headers, fallback);
      saveBlob(blob, filename);
      setGenFile(filename);
      setGenCount(preview ? preview.count : 0);
      setGenState('done');
      if (typeof onExported === 'function') onExported();
    } catch (error) {
      setGenError(await exportErrorMessage(error));
      setGenState('failed');
    }
  };

  const applySaved = (config) => {
    const chosen = (catalog?.datasets || []).find((entry) => entry.key === config.dataset);
    setSavedError('');
    if (!chosen) {
      setSavedError('That saved configuration points at a dataset that is no longer available. Delete it and build a new export.');
      return;
    }
    const allowed = new Set(chosen.fields.map((field) => field.key));
    const nextFields = stringList(config.fields).filter((key) => allowed.has(key));
    for (const field of chosen.fields) {
      if (field.requiredImport && !nextFields.includes(field.key)) nextFields.push(field.key);
    }
    setDatasetKey(chosen.key);
    setFields(nextFields.length ? nextFields : defaultFields(chosen));
    setFormat(chosen.formats.includes(config.format) ? config.format : chosen.formats[0]);
    setFilters(normalizeSavedFilters(config.filters, chosen));
    setStep(1);
    setPreview(null);
    setPreviewError('');
    setGenState('idle');
    setGenError('');
    setFormError('');
  };

  const saveConfig = () => {
    if (!dataset) return;
    const name = saveName.trim().slice(0, 60);
    if (!name) {
      setSaveMessage({ kind: 'error', text: 'Give this configuration a name first.' });
      return;
    }
    const id = (typeof crypto !== 'undefined' && crypto.randomUUID)
      ? crypto.randomUUID()
      : `cfg-${Date.now()}`;
    const entry = {
      id,
      name,
      dataset: dataset.key,
      format,
      fields: [...fields],
      filters: { ...filters },
      savedAt: new Date().toISOString()
    };
    const next = [entry, ...saved.filter((config) => config.name !== name)].slice(0, 25);
    if (writeSavedConfigs(session?.school_id, next)) {
      setSaved(next);
      setSaveName('');
      setSaveMessage({ kind: 'ok', text: 'Configuration saved on this device. Exported data is never stored.' });
    } else {
      setSaveMessage({ kind: 'error', text: 'This browser blocked local storage, so the configuration could not be saved.' });
    }
  };

  const deleteSaved = (id) => {
    const next = saved.filter((config) => config.id !== id);
    if (writeSavedConfigs(session?.school_id, next)) {
      setSaved(next);
      setSavedError('');
    } else {
      setSavedError('The saved configuration could not be removed because local storage is unavailable.');
    }
  };

  const datasetMatches = useMemo(() => {
    if (!catalog) return [];
    const needle = datasetQuery.trim().toLowerCase();
    const categoryLabel = new Map((catalog.categories || []).map((category) => [category.key, category.label]));
    return (catalog.datasets || []).filter((entry) => {
      if (!needle) return true;
      return `${entry.label} ${entry.description} ${categoryLabel.get(entry.category) || ''}`
        .toLowerCase()
        .includes(needle);
    });
  }, [catalog, datasetQuery]);

  const categoriesForPicker = useMemo(() => {
    if (!catalog) return [];
    return (catalog.categories || [])
      .map((category) => ({
        ...category,
        datasets: category.datasets
          .map((key) => datasetMatches.find((entry) => entry.key === key))
          .filter(Boolean)
      }))
      .filter((category) => category.datasets.length);
  }, [catalog, datasetMatches]);

  const formatOptions = useMemo(() => {
    if (!dataset || !catalog) return [];
    return dataset.formats
      .map((key) => (catalog.formats || []).find((entry) => entry.key === key))
      .filter(Boolean);
  }, [dataset, catalog]);

  const filterChips = useMemo(
    () => buildFilterChips(dataset, filters, catalog),
    [dataset, filters, catalog]
  );

  const canGenerate = genState !== 'generating'
    && !previewLoading
    && !!preview
    && preview.count > 0;

  const stepTitle = dataset && step > 0 ? `${dataset.label} · ${STEPS[step].label}` : 'Create an export';

  return (
    <Modal
      open={open}
      onClose={genState === 'generating' ? undefined : onClose}
      title={stepTitle}
      maxWidth={1020}
      label="Create a school data export"
      footer={(
        <div className="ec-wizard-footer">
          <button
            type="button"
            className="btn btn-ghost"
            onClick={onClose}
            disabled={genState === 'generating'}
          >
            Cancel
          </button>
          <div className="ec-wizard-footer-right">
            {step > 0 && (
              <button
                type="button"
                className="btn btn-outline"
                onClick={goBack}
                disabled={genState === 'generating'}
              >
                <Icon name="chevronLeft" size={15} /> Back
              </button>
            )}
            {step < STEPS.length - 1 ? (
              <button type="button" className="btn btn-primary" onClick={goNext}>
                Continue <Icon name="chevronRight" size={15} />
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                onClick={generate}
                disabled={!canGenerate}
                aria-busy={genState === 'generating'}
              >
                {genState === 'generating' ? 'Generating…' : <><Icon name="download" size={15} /> Generate &amp; download</>}
              </button>
            )}
          </div>
        </div>
      )}
    >
      <div className="ec-wizard">
        <ol className="ec-steps" aria-label="Export steps">
          {STEPS.map((entry, index) => (
            <li
              key={entry.key}
              className={`ec-step${index === step ? ' is-active' : ''}${index < step ? ' is-done' : ''}`}
              aria-current={index === step ? 'step' : undefined}
            >
              <span className="ec-step-num" aria-hidden="true">
                {index < step ? <Icon name="check" size={12} /> : index + 1}
              </span>
              <span className="ec-step-label">{entry.label}</span>
            </li>
          ))}
        </ol>

        {step === 0 && (
          <div className="ec-step-body">
            <div className="ec-picker-head">
              <div>
                <h3 className="ec-h3">Choose what to export</h3>
                <p className="ec-hint">Every dataset comes from this school's records. Nothing is generated or sampled.</p>
              </div>
              <div className="ec-search">
                <Icon name="search" size={15} />
                <input
                  type="search"
                  value={datasetQuery}
                  onChange={(event) => setDatasetQuery(event.target.value)}
                  placeholder="Search datasets…"
                  aria-label="Search export datasets"
                />
              </div>
            </div>

            {categoriesForPicker.length === 0 && (
              <EmptyState icon="search" title="No dataset matches that search" hint="Try a broader word, or clear the search." />
            )}

            <div className="ec-picker-categories">
              {categoriesForPicker.map((category) => (
                <section key={category.key} className="ec-picker-category">
                  <h4 className="ec-picker-category-title">
                    <Icon name={category.icon} size={15} /> {category.label}
                  </h4>
                  <div className="ec-picker-grid">
                    {category.datasets.map((entry) => (
                      <button
                        type="button"
                        key={entry.key}
                        className={`ec-picker-item${datasetKey === entry.key ? ' is-selected' : ''}`}
                        aria-pressed={datasetKey === entry.key}
                        onClick={() => chooseDataset(entry.key)}
                      >
                        <span className="ec-picker-item-top">
                          <span className="ec-picker-item-label">{entry.label}</span>
                          {datasetKey === entry.key && <Icon name="checkCircle" size={16} />}
                        </span>
                        <span className="ec-picker-item-desc">{entry.description}</span>
                        <span className="ec-picker-item-tags">
                          <span className={`tag ${entry.importCompatible ? 'tag-green' : 'tag-gray'}`}>
                            {entry.importCompatible ? 'Import-compatible' : 'Reporting export'}
                          </span>
                          <span className="ec-formats">{entry.formats.map((key) => key.toUpperCase()).join(' · ')}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              ))}
            </div>

            {saved.length > 0 && (
              <div className="ec-saved">
                <div className="ec-saved-head">
                  <h4 className="ec-h4"><Icon name="fileText" size={14} /> Saved configurations</h4>
                  <span className="ec-hint">Stored in this browser for this school only.</span>
                </div>
                {savedError && <div className="ec-alert ec-alert-error" role="alert">{savedError}</div>}
                <ul className="ec-saved-list">
                  {saved.map((config) => {
                    const savedDataset = (catalog?.datasets || []).find((entry) => entry.key === config.dataset);
                    return (
                      <li key={config.id} className="ec-saved-item">
                        <div className="ec-saved-copy">
                          <strong>{config.name}</strong>
                          <span>
                            {savedDataset ? savedDataset.label : 'Unavailable dataset'}
                            {' · '}{String(config.format || 'csv').toUpperCase()}
                            {' · '}{yearLabel(normalizeSavedFilters(config.filters, savedDataset || { supports: [] }), catalog)}
                          </span>
                        </div>
                        <div className="ec-saved-actions">
                          <button type="button" className="btn btn-outline btn-sm" onClick={() => applySaved(config)}>
                            Load
                          </button>
                          <button type="button" className="btn btn-ghost btn-sm" onClick={() => deleteSaved(config.id)}>
                            Delete
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
        )}

        {step === 1 && dataset && (
          <div className="ec-step-body">
            <div className="ec-scope-head">
              <div>
                <h3 className="ec-h3">Scope this export</h3>
                <p className="ec-hint">{dataset.description}</p>
              </div>
              <span className="tag tag-gray">Same school data as every other page</span>
            </div>

            <div className="ec-form-grid">
              {supports.has('academicYear') && (
                <div className="ec-field">
                  <label className="ec-label" htmlFor="ec-year">Academic year</label>
                  <select
                    id="ec-year"
                    value={filters.academicYear}
                    onChange={(event) => updateFilter('academicYear', event.target.value)}
                  >
                    {yearOptions.map((option) => (
                      <option key={option.value} value={option.value} disabled={option.disabled}>{option.label}</option>
                    ))}
                  </select>
                  <span className="ec-help">Records are matched on the year stored with each record.</span>
                </div>
              )}
              {!supports.has('academicYear') && (
                <div className="ec-field ec-field-note">
                  <span className="ec-label">Academic year</span>
                  <span className="ec-note-inline">
                    <Icon name="info" size={14} /> {dataset.label} is not year-tagged. It is filtered by its own dates instead.
                  </span>
                </div>
              )}

              {supports.has('grades') && (
                <MultiSelect
                  id="ec-grades"
                  label="Grades"
                  options={gradeOptions}
                  value={filters.grades}
                  onChange={(value) => updateFilter('grades', value)}
                  placeholder="All grades"
                />
              )}

              {supports.has('sections') && (
                <MultiSelect
                  id="ec-sections"
                  label="Sections"
                  options={sectionOptions}
                  value={filters.sections}
                  onChange={(value) => updateFilter('sections', value)}
                  placeholder={filters.grades.length ? 'All sections in the selected grades' : 'All sections'}
                />
              )}

              {supports.has('semesters') && (
                <MultiSelect
                  id="ec-semesters"
                  label="Semesters"
                  options={optionList(options.semesters)}
                  value={filters.semesters}
                  onChange={(value) => updateFilter('semesters', value)}
                  placeholder="Both semesters"
                />
              )}

              {supports.has('subjects') && (
                <MultiSelect
                  id="ec-subjects"
                  label="Subjects"
                  options={subjectOptions}
                  value={filters.subjects}
                  onChange={(value) => updateFilter('subjects', value)}
                  placeholder={filters.grades.length ? 'All subjects in the selected grades' : 'All subjects'}
                />
              )}

              {supports.has('exams') && (
                <MultiSelect
                  id="ec-exams"
                  label="Exams"
                  options={examOptions}
                  value={filters.exams}
                  onChange={(value) => updateFilter('exams', value)}
                  placeholder="All exams"
                />
              )}

              {supports.has('teachers') && (
                <MultiSelect
                  id="ec-teachers"
                  label="Staff members"
                  options={staffOptions}
                  value={filters.teachers}
                  onChange={(value) => updateFilter('teachers', value)}
                  placeholder="All staff"
                />
              )}

              {supports.has('statuses') && (
                <MultiSelect
                  id="ec-statuses"
                  label="Status"
                  options={statusOptions}
                  value={filters.statuses}
                  onChange={(value) => updateFilter('statuses', value)}
                  placeholder="All statuses"
                />
              )}

              {supports.has('categories') && (
                <MultiSelect
                  id="ec-categories"
                  label="Activity category"
                  options={categoryOptions}
                  value={filters.categories}
                  onChange={(value) => updateFilter('categories', value)}
                  placeholder="All categories"
                />
              )}

              {supports.has('dates') && (
                <>
                  <div className="ec-field">
                    <label className="ec-label" htmlFor="ec-from">From date</label>
                    <input
                      id="ec-from"
                      type="date"
                      value={filters.from}
                      max={filters.to || undefined}
                      onChange={(event) => updateFilter('from', event.target.value)}
                    />
                  </div>
                  <div className="ec-field">
                    <label className="ec-label" htmlFor="ec-to">To date</label>
                    <input
                      id="ec-to"
                      type="date"
                      value={filters.to}
                      min={filters.from || undefined}
                      onChange={(event) => updateFilter('to', event.target.value)}
                    />
                  </div>
                </>
              )}

              {supports.has('search') && (
                <div className="ec-field ec-field-wide">
                  <label className="ec-label" htmlFor="ec-search">Find a record</label>
                  <input
                    id="ec-search"
                    type="search"
                    value={filters.search}
                    onChange={(event) => updateFilter('search', event.target.value)}
                    placeholder={dataset.key === 'students' ? 'Name, student ID, email or phone' : 'Name or identifier'}
                    maxLength={80}
                  />
                  <span className="ec-help">Server-side search, applied together with the filters above.</span>
                </div>
              )}
            </div>

            <div className="ec-scope-foot">
              <span className="ec-hint">
                {filters.academicYear === 'all' && supports.has('academicYear')
                  ? 'All available years will be included.'
                  : 'Only records matching every active filter are included.'}
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setFilters(emptyFilters())}
                disabled={JSON.stringify(filters) === JSON.stringify(emptyFilters())}
              >
                <Icon name="refresh" size={13} /> Reset scope
              </button>
            </div>
            {dateError && <div className="ec-alert ec-alert-error" role="alert">{dateError}</div>}
          </div>
        )}

        {step === 2 && dataset && (
          <div className="ec-step-body">
            <div className="ec-fields-head">
              <div>
                <h3 className="ec-h3">Choose columns</h3>
                <p className="ec-hint">
                  {dataset.importCompatible
                    ? 'Columns marked as needed for re-import stay selected so the file still imports.'
                    : 'This dataset is a reporting export; no column set makes it an import file.'}
                </p>
              </div>
              <div className="ec-fields-actions">
                <button type="button" className="btn btn-ghost btn-sm" onClick={selectAllFields}>Select all</button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={clearFields}>Clear</button>
              </div>
            </div>

            <div className="ec-field-count">
              <strong>{fields.length}</strong> of {dataset.fields.length} columns selected
            </div>

            <div className="ec-field-groups">
              {fieldGroups.map((group) => (
                <fieldset key={group.key} className="ec-fieldgroup">
                  <legend>{group.label}</legend>
                  {group.fields.map((field) => {
                    const checked = fields.includes(field.key);
                    return (
                      <label className={`ec-check${checked ? ' is-checked' : ''}`} key={field.key}>
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={field.requiredImport}
                          onChange={() => toggleField(field.key)}
                        />
                        <span className="ec-check-label">{field.label}</span>
                        {field.requiredImport && <span className="ec-check-tag">Required</span>}
                        {!field.requiredImport && field.importCritical && <span className="ec-check-tag">Needed for re-import</span>}
                        {field.sensitive && <span className="ec-check-tag ec-check-sensitive">Sensitive</span>}
                      </label>
                    );
                  })}
                </fieldset>
              ))}
            </div>

            {compatibility && (
              <div className={`ec-alert ${compatibility.compatible ? 'ec-alert-ok' : 'ec-alert-warn'}`}>
                <Icon name={compatibility.compatible ? 'checkCircle' : 'alertTriangle'} size={16} />
                <span>{compatibility.message}</span>
              </div>
            )}
          </div>
        )}

        {step === 3 && dataset && (
          <div className="ec-step-body">
            <div className="ec-review">
              <div className="ec-review-main">
                <h3 className="ec-h3">Review &amp; format</h3>
                <p className="ec-hint">{dataset.description}</p>

                <div className="ec-review-block">
                  <div className="ec-review-label">Academic year</div>
                  <div className="ec-review-value">
                    {supports.has('academicYear')
                      ? yearLabel(filters, catalog)
                      : 'Not year-scoped — filtered by the dataset\'s own dates.'}
                  </div>
                </div>

                <div className="ec-review-block">
                  <div className="ec-review-label">Active scope</div>
                  <div className="ec-chips">
                    {filterChips.map((chip) => <span className="ec-chip ec-chip-static" key={chip}>{chip}</span>)}
                  </div>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setStep(1)}>
                    <Icon name="edit" size={13} /> Edit scope
                  </button>
                </div>

                <div className="ec-review-block">
                  <div className="ec-review-label">Columns · {fields.length} selected</div>
                  <details className="ec-details">
                    <summary>Show columns</summary>
                    <ul className="ec-column-list">
                      {dataset.fields.filter((field) => fields.includes(field.key))
                        .map((field) => <li key={field.key}>{field.label}</li>)}
                    </ul>
                  </details>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setStep(2)}>
                    <Icon name="edit" size={13} /> Edit columns
                  </button>
                </div>

                <div className="ec-review-block">
                  <div className="ec-review-label">Format</div>
                  <div className="ec-format-grid">
                    {formatOptions.map((option) => (
                      <button
                        type="button"
                        key={option.key}
                        className={`ec-format-card${format === option.key ? ' is-active' : ''}`}
                        aria-pressed={format === option.key}
                        onClick={() => { setFormat(option.key); setGenState('idle'); }}
                      >
                        <span className="ec-format-name">{option.label}</span>
                        <span className="ec-format-desc">{option.description}</span>
                        {option.key === 'csv' && dataset.importCompatible && (
                          <span className="tag tag-green">Imports back</span>
                        )}
                      </button>
                    ))}
                  </div>
                  {format !== 'csv' && dataset.importCompatible && (
                    <div className="ec-note-inline">
                      <Icon name="alertCircle" size={14} /> Only the CSV file imports back into EduProject.
                    </div>
                  )}
                </div>

                {compatibility && (
                  <div className={`ec-alert ${compatibility.compatible ? 'ec-alert-ok' : 'ec-alert-warn'}`}>
                    <Icon name={compatibility.compatible ? 'checkCircle' : 'alertTriangle'} size={16} />
                    <span>{compatibility.message}</span>
                  </div>
                )}

                <div className="ec-save-box">
                  <div className="ec-review-label">Save this configuration</div>
                  <div className="ec-save-row">
                    <input
                      type="text"
                      value={saveName}
                      onChange={(event) => { setSaveName(event.target.value); setSaveMessage(null); }}
                      placeholder="e.g. Term 1 marks by grade"
                      maxLength={60}
                      aria-label="Name for this saved configuration"
                    />
                    <button type="button" className="btn btn-outline btn-sm" onClick={saveConfig} disabled={!saveName.trim()}>
                      Save
                    </button>
                  </div>
                  {saveMessage && (
                    <div className={`ec-save-message ${saveMessage.kind === 'error' ? 'is-error' : ''}`} role="status">
                      {saveMessage.text}
                    </div>
                  )}
                  <p className="ec-help">Stored in this browser for this school. Exported data is never stored.</p>
                </div>
              </div>

              <div className="ec-preview-panel" aria-live="polite">
                <div className="ec-preview-head">
                  <h4 className="ec-h4">Preview</h4>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setPreviewNonce((value) => value + 1)}
                    disabled={previewLoading}
                  >
                    <Icon name="refresh" size={13} /> Refresh
                  </button>
                </div>

                {previewLoading && (
                  <div className="ec-preview-loading">
                    <div className="ec-progress" role="progressbar" aria-label="Counting matching records">
                      <span />
                    </div>
                    <p className="ec-hint">Counting matching records on the server…</p>
                  </div>
                )}

                {!previewLoading && previewError && (
                  <div className="ec-alert ec-alert-error" role="alert">
                    <Icon name="alertTriangle" size={16} />
                    <span>{previewError}</span>
                  </div>
                )}

                {!previewLoading && !previewError && preview && preview.count === 0 && (
                  <EmptyState
                    icon="search"
                    title="No records match these filters"
                    hint="Nothing was generated. Widen the scope or clear a filter, then try again."
                    action={<button type="button" className="btn btn-outline btn-sm" onClick={() => setStep(1)}>Adjust filters</button>}
                  />
                )}

                {!previewLoading && !previewError && preview && preview.count > 0 && (
                  <>
                    <div
                      className="ec-count"
                      role="status"
                      aria-label={`${formatNumber(preview.count)} record${preview.count === 1 ? '' : 's'} will be exported`}
                    >
                      <strong>{formatNumber(preview.count)}</strong>
                      <span>record{preview.count === 1 ? '' : 's'} will be exported</span>
                    </div>
                    <div className="ec-count-meta">
                      {format.toUpperCase()} · {fields.length} columns · {yearLabel(filters, catalog)}
                    </div>
                    {preview.sample && preview.sample.length > 0 && (
                      <div className="ec-preview-table-wrap">
                        <table className="ec-preview-table">
                          <caption className="ec-hint">
                            First {preview.sample.length} row{preview.sample.length === 1 ? '' : 's'} of real data, limited to the selected columns.
                          </caption>
                          <thead>
                            <tr>
                              {preview.fields.map((field) => <th key={field.key}>{field.label}</th>)}
                            </tr>
                          </thead>
                          <tbody>
                            {preview.sample.map((row, rowIndex) => (
                              <tr key={rowIndex}>
                                {row.map((cell, cellIndex) => (
                                  <td key={cellIndex}>
                                    {cell === '' || cell === null || cell === undefined
                                      ? <span className="ec-empty-cell">—</span>
                                      : String(cell)}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </>
                )}

                {genState === 'done' && (
                  <div className="ec-alert ec-alert-ok" role="status">
                    <Icon name="checkCircle" size={16} />
                    <span>
                      Downloaded <strong>{genFile}</strong>
                      {genCount > 0 && <> · {formatNumber(genCount)} records</>}. It was generated from live school data.
                    </span>
                  </div>
                )}

                {genState === 'failed' && genError && (
                  <div className="ec-alert ec-alert-error" role="alert">
                    <Icon name="alertTriangle" size={16} />
                    <span>{genError}</span>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {formError && <div className="ec-alert ec-alert-error" role="alert">{formError}</div>}
      </div>
    </Modal>
  );
}
