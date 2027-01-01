import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import api from '../../api';
import Icon from '../../components/Icon';
import Modal from '../../components/ui/Modal';
import RowMenu from '../../components/ui/RowMenu';
import { EmptyState, ErrorState, Spinner } from '../../components/ui/States';
import { useRoleFlags } from '../../utils/portal';
import { P } from '../../auth/permissions';
import SubjectForm from '../../components/subjects/SubjectForm';
import SubjectDetailsDrawer from '../../components/subjects/SubjectDetailsDrawer';
import CurriculumMatrix from '../../components/subjects/CurriculumMatrix';
import CurriculumHealth from '../../components/subjects/CurriculumHealth';
import {
  PAGE_SIZE_OPTIONS, SORT_OPTIONS, dependencyItems, downloadBlob, exportParams,
  formatDate, parsePositiveInt, usageOf, usageSummary
} from '../../components/subjects/subjectUtils';
import '../pages.css';
import './subjects.css';

const VIEW_KEY = 'eduos.subjects.view';
const PAGE_SIZE_KEY = 'eduos.subjects.pageSize';
const VALID_TABS = ['directory', 'matrix', 'health'];
const VALID_EES = ['all', 'yes', 'no'];
const VALID_USAGE = ['all', 'used', 'unused'];
const VALID_SHARED = ['all', 'yes', 'no'];
const VALID_SORTS = SORT_OPTIONS.map((option) => option.value);

const INITIAL_LIST_STATE = {
  data: null,
  loading: true,
  refreshing: false,
  loadedOnce: false,
  error: ''
};

function listReducer(state, action) {
  switch (action.type) {
    case 'start':
      return {
        ...state,
        loading: !action.refresh,
        refreshing: action.refresh,
        error: ''
      };
    case 'success':
      return {
        data: action.data,
        loading: false,
        refreshing: false,
        loadedOnce: true,
        error: ''
      };
    case 'error':
      return {
        ...state,
        loading: false,
        refreshing: false,
        error: action.error
      };
    default:
      return state;
  }
}

const INITIAL_MATRIX_STATE = { data: null, loading: false, error: '' };

function matrixReducer(state, action) {
  switch (action.type) {
    case 'start':
      return { data: null, loading: true, error: '' };
    case 'success':
      return { data: action.data, loading: false, error: '' };
    case 'error':
      return { ...state, loading: false, error: action.error };
    default:
      return state;
  }
}

function readStored(key, fallback) {
  try {
    return window.localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

function storeValue(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Preferences are a convenience; a private-mode storage failure must not
    // stop the page from working.
  }
}

function useIsMobile() {
  const [isMobile, setIsMobile] = useState(() => (
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(max-width: 760px)').matches
      : false
  ));
  useEffect(() => {
    if (!window.matchMedia) return undefined;
    const query = window.matchMedia('(max-width: 760px)');
    const onChange = (event) => setIsMobile(event.matches);
    if (query.addEventListener) query.addEventListener('change', onChange);
    else query.addListener?.(onChange);
    return () => {
      if (query.removeEventListener) query.removeEventListener('change', onChange);
      else query.removeListener?.(onChange);
    };
  }, []);
  return isMobile;
}

function pageNumbers(page, pages) {
  if (pages <= 7) return Array.from({ length: pages }, (_, index) => index + 1);
  const values = new Set([1, pages, page - 1, page, page + 1]);
  if (page <= 3) [2, 3, 4].forEach((value) => values.add(value));
  if (page >= pages - 2) [pages - 3, pages - 2, pages - 1].forEach((value) => values.add(value));
  return [...values].filter((value) => value >= 1 && value <= pages).sort((a, b) => a - b);
}

function SummaryCard({ icon, label, value, hint, tone = 'blue', loading, onClick }) {
  const content = (
    <>
      <span className={`subjects-summary-icon is-${tone}`} aria-hidden="true"><Icon name={icon} size={18} /></span>
      <div className="subjects-summary-copy">
        <span>{label}</span>
        {loading ? <span className="subjects-skeleton-line" /> : <strong>{value}</strong>}
        {hint && <small>{hint}</small>}
      </div>
    </>
  );
  if (onClick) {
    return (
      <button type="button" className="subjects-summary-card is-clickable" onClick={onClick}>
        {content}
      </button>
    );
  }
  return <div className="subjects-summary-card">{content}</div>;
}

function SortHeader({ label, value, sort, dir, onSort }) {
  const active = sort === value;
  return (
    <th scope="col" aria-sort={active ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className={`subjects-sort${active ? ' is-active' : ''}`} onClick={() => onSort(value)}>
        {label}
        {active && <Icon name="chevronDown" size={13} className={dir === 'asc' ? 'is-asc' : ''} />}
      </button>
    </th>
  );
}

function DirectorySkeleton({ canManage }) {
  return (
    <div className="subjects-panel subjects-skeleton-panel" aria-hidden="true">
      <div className="subjects-skeleton-toolbar">
        <span className="subjects-skeleton-block" />
        <span className="subjects-skeleton-block" />
        <span className="subjects-skeleton-block" />
      </div>
      {Array.from({ length: 6 }, (_, index) => (
        <div key={index} className="subjects-skeleton-row">
          <span className="subjects-skeleton-dot" />
          <span className="subjects-skeleton-line is-wide" />
          <span className="subjects-skeleton-line" />
          <span className="subjects-skeleton-line" />
          {canManage && <span className="subjects-skeleton-line is-short" />}
        </div>
      ))}
    </div>
  );
}

function SubjectIdentity({ subject, onOpen }) {
  return (
    <button type="button" className="subjects-identity" onClick={() => onOpen(subject._id)}>
      <span className="subjects-identity-mark" aria-hidden="true">{subject.name.trim().charAt(0).toUpperCase()}</span>
      <span>
        <strong>{subject.name}</strong>
        <small>
          {subject.gradeLabel} · {subject.streamLabel}
          {subject.shared && <span className="subjects-shared-label">Shared subject</span>}
        </small>
      </span>
    </button>
  );
}

function SubjectCard({ subject, canManage, selected, onSelect, onOpen, onEdit, onDelete }) {
  return (
    <article className={`subjects-card${selected ? ' is-selected' : ''}`}>
      <div className="subjects-card-top">
        {canManage && (
          <label className="subjects-select">
            <input
              type="checkbox"
              checked={selected}
              onChange={() => onSelect(subject._id)}
              aria-label={`Select ${subject.name}, ${subject.gradeLabel}, ${subject.streamLabel}`}
            />
          </label>
        )}
        <SubjectIdentity subject={subject} onOpen={onOpen} />
        <RowMenu items={[
          { label: 'View details', onClick: () => onOpen(subject._id) },
          ...(canManage ? [
            { divider: true },
            { label: 'Edit', onClick: () => onEdit(subject) },
            { label: 'Delete', danger: true, onClick: () => onDelete(subject) }
          ] : [])
        ]} />
      </div>
      <div className="subjects-card-badges">
        <span className="tag tag-blue">{subject.gradeLabel}</span>
        <span className="tag tag-gray">{subject.streamLabel}</span>
        <span className={`tag ${subject.isEes ? 'tag-green' : 'tag-amber'}`}>
          {subject.isEes ? 'Decisive' : 'Non-decisive'}
        </span>
      </div>
      <div className="subjects-card-meta">
        <div>
          <span>Usage</span>
          <strong>{usageSummary(subject)}</strong>
        </div>
        <div>
          <span>Updated</span>
          <strong>{formatDate(subject.updatedAt, 'Not recorded')}</strong>
        </div>
      </div>
    </article>
  );
}

export default function AdminSubjects() {
  const { canEditCurriculum, isAcademic, can } = useRoleFlags();
  const canManage = isAcademic && canEditCurriculum;
  const canExport = can(P.REPORTS_EXPORT);
  const isMobile = useIsMobile();

  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get('tab') || 'directory';
  const tab = VALID_TABS.includes(rawTab) ? rawTab : 'directory';
  const q = (searchParams.get('q') || '').slice(0, 100);
  const rawGrade = searchParams.get('grade') || 'all';
  const gradeNumber = Number(rawGrade);
  const grade = rawGrade === 'all'
    ? 'all'
    : (Number.isInteger(gradeNumber) && gradeNumber >= 0 && gradeNumber <= 13 ? String(gradeNumber) : 'all');
  const rawStream = (searchParams.get('stream') || '').trim();
  const stream = rawStream && rawStream.length <= 80 ? rawStream : 'all';
  const rawEes = searchParams.get('ees') || 'all';
  const ees = VALID_EES.includes(rawEes) ? rawEes : 'all';
  const rawUsage = searchParams.get('usage') || 'all';
  const usage = VALID_USAGE.includes(rawUsage) ? rawUsage : 'all';
  const rawShared = searchParams.get('shared') || 'all';
  const shared = VALID_SHARED.includes(rawShared) ? rawShared : 'all';
  const rawSort = searchParams.get('sort') || 'grade';
  const sort = VALID_SORTS.includes(rawSort) ? rawSort : 'grade';
  const dir = searchParams.get('dir') === 'desc' ? 'desc' : 'asc';
  const page = parsePositiveInt(searchParams.get('page'), 1);
  const storedLimit = parsePositiveInt(readStored(PAGE_SIZE_KEY, '25'), 25);
  const requestedLimit = parsePositiveInt(searchParams.get('limit'), storedLimit);
  const limit = PAGE_SIZE_OPTIONS.includes(requestedLimit) ? requestedLimit : 25;

  const [view, setView] = useState(() => (readStored(VIEW_KEY, 'table') === 'card' ? 'card' : 'table'));
  const [searchInput, setSearchInput] = useState(q);
  const [lastQuery, setLastQuery] = useState(q);
  if (q !== lastQuery) {
    // Back/forward navigation changes the URL, not the input. Adjust the local
    // draft during render so the box always reflects the active query.
    setLastQuery(q);
    setSearchInput(q);
  }
  const [listState, dispatchList] = useReducer(listReducer, INITIAL_LIST_STATE);
  const { data, loading, refreshing, loadedOnce, error } = listState;
  const loadedOnceRef = useRef(false);
  const [reloadKey, setReloadKey] = useState(0);

  const [matrixState, dispatchMatrix] = useReducer(matrixReducer, INITIAL_MATRIX_STATE);
  const { data: matrixData, loading: matrixLoading, error: matrixError } = matrixState;
  const [matrixReloadKey, setMatrixReloadKey] = useState(0);

  const [selectedIds, setSelectedIds] = useState([]);
  const [detailId, setDetailId] = useState(null);
  const [showAdd, setShowAdd] = useState(false);
  const [addForm, setAddForm] = useState({ name: '', gradeLevel: '', stream: '', isEes: false });
  const [addError, setAddError] = useState('');
  const [addFields, setAddFields] = useState({});
  const [editTarget, setEditTarget] = useState(null);
  const [editForm, setEditForm] = useState({ name: '', gradeLevel: '', stream: '', isEes: false });
  const [editError, setEditError] = useState('');
  const [editFields, setEditFields] = useState({});
  const [pendingSave, setPendingSave] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [bulkEesTarget, setBulkEesTarget] = useState(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [actionError, setActionError] = useState('');
  const [actionNotice, setActionNotice] = useState('');
  const [conflictSubject, setConflictSubject] = useState(null);

  const listParams = useMemo(() => {
    const params = { page, limit, sort, dir };
    if (q) params.q = q;
    if (grade !== 'all') params.grade = grade;
    if (stream !== 'all') params.stream = stream;
    if (ees !== 'all') params.ees = ees;
    if (usage !== 'all') params.usage = usage;
    if (shared !== 'all') params.shared = shared;
    return params;
  }, [page, limit, sort, dir, q, grade, stream, ees, usage, shared]);
  const paramsKey = JSON.stringify(listParams);

  const updateParams = useCallback((changes, { resetPage = false } = {}) => {
    // A different query is a different result set. Clear the current-page
    // selection so a bulk action can never reach a row the user cannot see.
    setSelectedIds([]);
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      for (const [key, value] of Object.entries(changes)) {
        if (value === '' || value === null || value === undefined || value === 'all') next.delete(key);
        else next.set(key, String(value));
      }
      if (resetPage) next.delete('page');
      return next;
    }, { replace: true });
  }, [setSearchParams]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    dispatchList({ type: 'start', refresh: loadedOnceRef.current });
    api.get('/admin/subjects', { params: listParams, signal: controller.signal })
      .then((res) => {
        if (!active) return;
        loadedOnceRef.current = true;
        dispatchList({ type: 'success', data: res.data || null });
      })
      .catch((err) => {
        if (!active || err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError') return;
        dispatchList({
          type: 'error',
          error: err.response?.data?.error || 'Could not load the subject catalogue.'
        });
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [paramsKey, reloadKey, listParams]);

  useEffect(() => {
    if (tab !== 'matrix') return undefined;
    const controller = new AbortController();
    let active = true;
    dispatchMatrix({ type: 'start' });
    api.get('/admin/subjects/matrix', { signal: controller.signal })
      .then((res) => {
        if (active) dispatchMatrix({ type: 'success', data: res.data || null });
      })
      .catch((err) => {
        if (!active || err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError') return;
        dispatchMatrix({
          type: 'error',
          error: err.response?.data?.error || 'Could not load the curriculum structure.'
        });
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [tab, matrixReloadKey]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = searchInput.trim();
      if (next !== q) updateParams({ q: next }, { resetPage: true });
    }, 260);
    return () => window.clearTimeout(timer);
  }, [searchInput, q, updateParams]);

  useEffect(() => {
    storeValue(VIEW_KEY, view);
  }, [view]);

  useEffect(() => {
    if (!actionNotice) return undefined;
    const timer = window.setTimeout(() => setActionNotice(''), 5000);
    return () => window.clearTimeout(timer);
  }, [actionNotice]);

  const summary = data?.summary || {};
  const facets = data?.facets || { grades: [], streams: [] };
  const context = data?.context || {};
  const academicYearLabel = context.currentAcademicYear
    ? `${context.currentAcademicYear}${context.academicYearIsCurrent === false ? ' (latest)' : ''}`
    : '';
  const diagnostics = data?.diagnostics || [];
  const pagination = data?.pagination || { page: 1, limit, total: 0, pages: 1 };
  const subjects = data?.subjects || [];
  const total = pagination.total || 0;
  const allEmpty = (summary.totalConfigurations || 0) === 0;
  const hasFilters = !!(q || grade !== 'all' || stream !== 'all' || ees !== 'all' || usage !== 'all' || shared !== 'all');
  const activeFilterCount = [q, grade !== 'all', stream !== 'all', ees !== 'all', usage !== 'all', shared !== 'all']
    .filter(Boolean).length;
  const selectedSubjects = subjects.filter((subject) => selectedIds.includes(subject._id));
  const allVisibleSelected = subjects.length > 0 && subjects.every((subject) => selectedIds.includes(subject._id));
  const initialLoading = loading && !loadedOnce;
  const summaryUnavailable = !!error && !loadedOnce;
  const countsUnavailable = initialLoading || summaryUnavailable;
  const rangeStart = total ? (pagination.page - 1) * pagination.limit + 1 : 0;
  const rangeEnd = total ? Math.min(pagination.page * pagination.limit, total) : 0;

  const openSubject = (subjectId) => setDetailId(subjectId);
  const refreshAll = () => {
    setReloadKey((key) => key + 1);
    setMatrixReloadKey((key) => key + 1);
  };
  const openAdd = () => {
    setAddForm({ name: '', gradeLevel: '', stream: '', isEes: false });
    setAddError('');
    setAddFields({});
    setConflictSubject(null);
    setShowAdd(true);
  };
  const startEdit = (subject) => {
    setDetailId(null);
    setEditTarget(subject);
    setEditForm({
      name: subject.name,
      gradeLevel: String(subject.gradeLevel),
      stream: subject.stream || '',
      isEes: !!subject.isEes
    });
    setEditError('');
    setEditFields({});
    setConflictSubject(null);
  };

  const notify = (message) => {
    setActionError('');
    setActionNotice(message);
  };

  const reportActionError = (message) => {
    setActionNotice('');
    setActionError(message);
  };

  const readApiError = (err, setFields, setMessage, fallback) => {
    setActionError('');
    setActionNotice('');
    const payload = err.response?.data || {};
    if (Array.isArray(payload.fields)) {
      setFields(Object.fromEntries(payload.fields.map((field) => [field.field, field.message])));
    } else if (payload.field) {
      setFields({ [payload.field]: payload.error });
    } else {
      setFields({});
    }
    setMessage(payload.error || fallback);
    if (payload.duplicate) {
      setConflictSubject({
        ...payload.duplicate,
        label: `${payload.duplicate.name} · ${payload.duplicate.gradeLabel} · ${payload.duplicate.streamLabel}`
      });
    } else {
      setConflictSubject(null);
    }
  };

  const payloadFrom = (form) => ({
    name: String(form.name || '').trim(),
    gradeLevel: form.gradeLevel === '' ? '' : Number(form.gradeLevel),
    stream: form.stream || '',
    isEes: !!form.isEes
  });

  const handleAdd = async (event) => {
    event.preventDefault();
    setSaving(true);
    setAddError('');
    setAddFields({});
    setConflictSubject(null);
    try {
      await api.post('/admin/subjects', payloadFrom(addForm));
      setShowAdd(false);
      notify('Subject configuration added.');
      refreshAll();
    } catch (err) {
      readApiError(err, setAddFields, setAddError, 'Could not add the subject configuration.');
    } finally {
      setSaving(false);
    }
  };

  const saveEdit = async (subjectId, form) => {
    setSaving(true);
    setEditError('');
    setEditFields({});
    setConflictSubject(null);
    try {
      await api.put(`/admin/subjects/${subjectId}`, payloadFrom(form));
      setEditTarget(null);
      setPendingSave(null);
      notify('Subject configuration updated.');
      refreshAll();
    } catch (err) {
      setPendingSave(null);
      readApiError(err, setEditFields, setEditError, 'Could not update the subject configuration.');
    } finally {
      setSaving(false);
    }
  };

  const handleEdit = (event) => {
    event.preventDefault();
    if (!editTarget) return;
    setEditFields({});
    setEditError('');
    setConflictSubject(null);
    const gradeChanged = Number(editForm.gradeLevel) !== Number(editTarget.gradeLevel);
    const streamChanged = String(editForm.stream || '') !== String(editTarget.stream || '');
    const eesChanged = !!editForm.isEes !== !!editTarget.isEes;
    const nameChanged = editForm.name.trim() !== editTarget.name;
    const inUse = usageOf(editTarget).total > 0;
    if (inUse && (gradeChanged || streamChanged)) {
      const fields = {};
      if (gradeChanged) fields.gradeLevel = 'Grade cannot be changed while this configuration is in use.';
      if (streamChanged) fields.stream = 'Stream cannot be changed while this configuration is in use.';
      setEditFields(fields);
      setEditError('Revert the grade or stream change, or remove the linked records first. Name and decisive status changes are still allowed.');
      return;
    }
    if (inUse && (nameChanged || eesChanged)) {
      setPendingSave({ target: editTarget, form: { ...editForm } });
      return;
    }
    saveEdit(editTarget._id, editForm);
  };

  const openDelete = (subject) => {
    setDetailId(null);
    setDeleteTarget(subject);
  };

  const confirmDelete = async () => {
    if (!deleteTarget || usageOf(deleteTarget).total > 0) return;
    setDeleting(true);
    try {
      const deletedId = deleteTarget._id;
      await api.delete(`/admin/subjects/${deletedId}`);
      setSelectedIds((ids) => ids.filter((id) => id !== deletedId));
      setDeleteTarget(null);
      notify('Subject configuration deleted.');
      refreshAll();
    } catch (err) {
      reportActionError(err.response?.data?.error || 'Could not delete the subject configuration.');
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  };

  const confirmBulkEes = async () => {
    if (bulkEesTarget === null || selectedSubjects.length === 0) return;
    setBulkBusy(true);
    try {
      const res = await api.post('/admin/subjects/bulk-ees', {
        ids: selectedSubjects.map((subject) => subject._id),
        isEes: bulkEesTarget
      });
      setBulkEesTarget(null);
      setSelectedIds([]);
      notify(`Decisive status updated for ${res.data?.updated || 0} configuration${res.data?.updated === 1 ? '' : 's'}.`);
      refreshAll();
    } catch (err) {
      reportActionError(err.response?.data?.error || 'Could not update the selected subjects.');
      setBulkEesTarget(null);
    } finally {
      setBulkBusy(false);
    }
  };

  const handleExport = async () => {
    setExporting(true);
    setActionError('');
    setActionNotice('');
    try {
      const res = await api.get('/admin/subjects/export', {
        params: exportParams(listParams),
        responseType: 'blob'
      });
      downloadBlob(res.data, `subjects-${new Date().toISOString().slice(0, 10)}.csv`);
      notify('The filtered subject report is ready.');
    } catch {
      reportActionError('Could not export the subject report. Check your export permission and try again.');
    } finally {
      setExporting(false);
    }
  };

  const changeSort = (value) => {
    const nextDir = sort === value && dir === 'asc' ? 'desc' : 'asc';
    updateParams({ sort: value, dir: nextDir }, { resetPage: true });
  };

  const changeLimit = (value) => {
    const next = Number(value);
    storeValue(PAGE_SIZE_KEY, String(next));
    updateParams({ limit: String(next), page: '' });
  };

  const resetFilters = () => {
    setSearchInput('');
    updateParams({
      q: '', grade: 'all', stream: 'all', ees: 'all', usage: 'all', shared: 'all',
      sort: 'grade', dir: 'asc', page: ''
    }, { resetPage: true });
  };

  const toggleSelect = (subjectId) => {
    setSelectedIds((current) => (
      current.includes(subjectId)
        ? current.filter((id) => id !== subjectId)
        : [...current, subjectId]
    ));
  };

  const toggleSelectAll = () => {
    if (allVisibleSelected) setSelectedIds([]);
    else setSelectedIds(subjects.map((subject) => subject._id));
  };

  const renderPagination = () => {
    if (!total) return null;
    return (
      <div className="subjects-pagination">
        <div className="subjects-pagination-summary">
          Showing {rangeStart}–{rangeEnd} of {total} configuration{total === 1 ? '' : 's'}
        </div>
        <div className="subjects-pagination-controls">
          <label className="subjects-page-size">
            <span>Rows</span>
            <select value={limit} onChange={(event) => changeLimit(event.target.value)} aria-label="Rows per page">
              {PAGE_SIZE_OPTIONS.map((size) => <option key={size} value={size}>{size}</option>)}
            </select>
          </label>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => updateParams({ page: String(pagination.page - 1) })}
            disabled={pagination.page <= 1}
            aria-label="Previous page"
          >
            <Icon name="chevronLeft" size={14} /> Prev
          </button>
          {pageNumbers(pagination.page, pagination.pages).map((number, index, list) => {
            const previous = list[index - 1];
            return (
              <span key={number} className="subjects-page-number-wrap">
                {previous && number - previous > 1 && <span className="subjects-page-gap">…</span>}
                <button
                  type="button"
                  className={`subjects-page-number${number === pagination.page ? ' is-active' : ''}`}
                  onClick={() => updateParams({ page: String(number) })}
                  aria-current={number === pagination.page ? 'page' : undefined}
                >
                  {number}
                </button>
              </span>
            );
          })}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => updateParams({ page: String(pagination.page + 1) })}
            disabled={pagination.page >= pagination.pages}
            aria-label="Next page"
          >
            Next <Icon name="chevronRight" size={14} />
          </button>
        </div>
      </div>
    );
  };

  const renderDirectory = () => {
    if (initialLoading) return <DirectorySkeleton canManage={canManage} />;
    if (error && !loadedOnce) {
      return (
        <div className="subjects-panel">
          <ErrorState
            title="Subject catalogue unavailable"
            message={error}
            onRetry={() => setReloadKey((key) => key + 1)}
          />
        </div>
      );
    }
    if (allEmpty && !hasFilters) {
      return (
        <div className="subjects-panel">
          <EmptyState
            icon="book"
            title="No subjects configured yet"
            hint={canManage
              ? 'Add the first subject configuration to start building this school’s curriculum.'
              : 'The academic coordinator has not configured any subjects for this school yet.'}
            action={canManage
              ? <button className="btn btn-primary btn-sm" type="button" onClick={openAdd}><Icon name="plus" size={14} /> Add subject</button>
              : undefined}
          />
        </div>
      );
    }
    if (!subjects.length) {
      return (
        <div className="subjects-panel">
          <EmptyState
            icon="search"
            title="No matching subject configurations"
            hint="Your search or filters did not match any configuration. Clear them to see the full catalogue."
            action={<button className="btn btn-outline btn-sm" type="button" onClick={resetFilters}>Reset filters</button>}
          />
        </div>
      );
    }

    return (
      <div className={`subjects-panel${refreshing ? ' is-refreshing' : ''}`}>
        {error && <div className="alert alert-error" role="alert"><Icon name="alertCircle" size={16} /><span>{error}</span></div>}
        {canManage && selectedSubjects.length > 0 && (
          <div className="subjects-bulk-bar">
            <span><strong>{selectedSubjects.length}</strong> selected</span>
            <div className="subjects-bulk-actions">
              <button className="btn btn-outline btn-sm" type="button" onClick={() => setBulkEesTarget(true)}>
                Mark Decisive
              </button>
              <button className="btn btn-ghost btn-sm" type="button" onClick={() => setBulkEesTarget(false)}>
                Clear Decisive
              </button>
              <button className="btn btn-ghost btn-sm" type="button" onClick={() => setSelectedIds([])}>
                Clear selection
              </button>
            </div>
          </div>
        )}

        {view === 'table' && !isMobile ? (
          <div className="subjects-table-wrap">
            <table className="data-table subjects-table">
              <thead>
                <tr>
                  {canManage && (
                    <th scope="col" className="subjects-check-col">
                      <input
                        type="checkbox"
                        checked={allVisibleSelected}
                        onChange={toggleSelectAll}
                        aria-label="Select all visible subject configurations"
                      />
                    </th>
                  )}
                  <SortHeader label="Subject" value="name" sort={sort} dir={dir} onSort={changeSort} />
                  <SortHeader label="Grade" value="grade" sort={sort} dir={dir} onSort={changeSort} />
                  <SortHeader label="Stream" value="stream" sort={sort} dir={dir} onSort={changeSort} />
                  <SortHeader label="Decisive" value="ees" sort={sort} dir={dir} onSort={changeSort} />
                  <th scope="col">Usage</th>
                  <SortHeader label="Updated" value="updated" sort={sort} dir={dir} onSort={changeSort} />
                  <th scope="col" className="subjects-actions-col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {subjects.map((subject) => {
                  const selected = selectedIds.includes(subject._id);
                  return (
                    <tr key={subject._id} className={selected ? 'is-selected' : ''}>
                      {canManage && (
                        <td className="subjects-check-col">
                          <input
                            type="checkbox"
                            checked={selected}
                            onChange={() => toggleSelect(subject._id)}
                            aria-label={`Select ${subject.name}, ${subject.gradeLabel}, ${subject.streamLabel}`}
                          />
                        </td>
                      )}
                      <td><SubjectIdentity subject={subject} onOpen={openSubject} /></td>
                      <td><span className="subjects-grade-value">{subject.gradeLabel}</span></td>
                      <td><span className="subjects-stream-value">{subject.streamLabel}</span></td>
                      <td>
                        <span className={`tag ${subject.isEes ? 'tag-green' : 'tag-amber'}`}>
                          {subject.isEes ? 'Yes' : 'No'}
                        </span>
                      </td>
                      <td>
                        <div className="subjects-usage-cell">
                          <strong>{subject.used ? usageSummary(subject) : 'Not used'}</strong>
                          {subject.used && <small>{subject.usage.teacherAssignments} teacher link{subject.usage.teacherAssignments === 1 ? '' : 's'}</small>}
                        </div>
                      </td>
                      <td><span className="subjects-updated">{formatDate(subject.updatedAt, 'Not recorded')}</span></td>
                      <td className="subjects-actions-col">
                        <RowMenu items={[
                          { label: 'View details', onClick: () => openSubject(subject._id) },
                          ...(canManage ? [
                            { divider: true },
                            { label: 'Edit', onClick: () => startEdit(subject) },
                            { label: 'Delete', danger: true, onClick: () => openDelete(subject) }
                          ] : [])
                        ]} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="subjects-card-grid">
            {subjects.map((subject) => (
              <SubjectCard
                key={subject._id}
                subject={subject}
                canManage={canManage}
                selected={selectedIds.includes(subject._id)}
                onSelect={toggleSelect}
                onOpen={openSubject}
                onEdit={startEdit}
                onDelete={openDelete}
              />
            ))}
          </div>
        )}
        {renderPagination()}
      </div>
    );
  };

  return (
    <div className="page fade-in subjects-page">
      <header className="subjects-hero">
        <div className="subjects-hero-main">
          <div className="page-kicker">
            <Icon name="book" size={14} />
            {context.schoolName || 'School workspace'}
            <span className="subjects-kicker-dot">·</span>
            {academicYearLabel || 'No current academic year'}
          </div>
          <div className="subjects-title-row">
            <h2 className="page-title subjects-title">Subjects &amp; Curriculum</h2>
            <span className={`tag ${canManage ? 'tag-blue' : 'tag-gray'}`}>
              {canManage ? 'Curriculum manager' : 'Read-only oversight'}
            </span>
          </div>
          <p className="subjects-subtitle">
            {canManage
              ? 'Manage your school’s subjects, grade structure, streams, and examination classifications.'
              : 'Review your school’s subjects, grade structure, streams, and examination classifications.'}
          </p>
          <div className="subjects-meta">
            <span>
              <Icon name="calendar" size={14} /> {academicYearLabel || 'Academic year not set'}
            </span>
            <span><Icon name="clock" size={14} /> Updated {formatDate(context.lastUpdated, 'not recorded')}</span>
            <span><Icon name="lock" size={14} /> School-wide catalogue</span>
            <span><Icon name="layers" size={14} /> Not versioned by academic year</span>
          </div>
        </div>
        <div className="subjects-hero-actions">
          <button className="btn btn-ghost btn-sm" type="button" onClick={refreshAll} aria-label="Refresh subject data">
            <Icon name="refresh" size={15} /> Refresh
          </button>
          {canExport && (
            <button className="btn btn-outline" type="button" onClick={handleExport} disabled={exporting || total === 0}>
              <Icon name="download" size={15} /> {exporting ? 'Exporting…' : 'Export report'}
            </button>
          )}
          {canManage ? (
            <button className="btn btn-primary" type="button" onClick={openAdd}>
              <Icon name="plus" size={15} /> Add subject
            </button>
          ) : (
            <button className="btn btn-primary" type="button" onClick={() => updateParams({ tab: 'matrix' })}>
              <Icon name="layers" size={15} /> View curriculum
            </button>
          )}
        </div>
      </header>

      {actionError && (
        <div className="alert alert-error" role="alert">
          <Icon name="alertCircle" size={16} />
          <span>{actionError}</span>
          <button type="button" className="subjects-alert-close" onClick={() => setActionError('')} aria-label="Dismiss error">×</button>
        </div>
      )}
      {actionNotice && (
        <div className="alert alert-info" role="status">
          <Icon name="checkCircle" size={16} />
          <span>{actionNotice}</span>
        </div>
      )}

      {!summaryUnavailable && (
        <div className="subjects-summary-grid">
          <SummaryCard
            icon="layers"
            label="Subject configurations"
            value={summary.totalConfigurations ?? 0}
            hint={initialLoading ? undefined : `${summary.usedConfigurations ?? 0} currently in use`}
            loading={initialLoading}
          />
          <SummaryCard icon="book" label="Unique subjects" value={summary.uniqueSubjects ?? 0} hint="Distinct subject names" tone="violet" loading={initialLoading} />
          <SummaryCard icon="grad" label="Grades covered" value={summary.gradesCovered ?? 0} hint="Grades with a configuration" tone="green" loading={initialLoading} />
          <SummaryCard icon="filter" label="Streams covered" value={summary.streamsCovered ?? 0} hint="Non-general streams" tone="amber" loading={initialLoading} />
          <SummaryCard icon="checkCircle" label="Decisive configurations" value={summary.eesConfigurations ?? 0} hint="Included in decisive calculations" tone="green" loading={initialLoading} />
          <SummaryCard
            icon={summary.configurationIssues ? 'alertTriangle' : 'shield'}
            label="Configuration issues"
            value={summary.configurationIssues ?? 0}
            hint={initialLoading
              ? undefined
              : (summary.configurationIssues ? 'Review curriculum health' : 'No issues detected')}
            tone={initialLoading ? 'blue' : (summary.configurationIssues ? 'red' : 'green')}
            loading={initialLoading}
            onClick={() => updateParams({ tab: 'health' })}
          />
        </div>
      )}

      <div className="subjects-workspace">
        <div className="subjects-tabs" role="tablist" aria-label="Subject workspace views">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'directory'}
            className={`subjects-tab${tab === 'directory' ? ' is-active' : ''}`}
            onClick={() => updateParams({ tab: 'directory' })}
          >
            <Icon name="table" size={15} /> Directory
            <span className="subjects-tab-count">{countsUnavailable ? '–' : (summary.totalConfigurations ?? 0)}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'matrix'}
            className={`subjects-tab${tab === 'matrix' ? ' is-active' : ''}`}
            onClick={() => updateParams({ tab: 'matrix' })}
          >
            <Icon name="grid" size={15} /> Grade &amp; stream
            <span className="subjects-tab-count">{countsUnavailable ? '–' : (summary.gradesCovered ?? 0)}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'health'}
            className={`subjects-tab${tab === 'health' ? ' is-active' : ''}`}
            onClick={() => updateParams({ tab: 'health' })}
          >
            <Icon name="shield" size={15} /> Curriculum health
            <span className={`subjects-tab-count${!countsUnavailable && summary.configurationIssues ? ' is-warning' : ''}`}>
              {countsUnavailable ? '–' : (summary.configurationIssues ?? 0)}
            </span>
          </button>
        </div>

        {tab === 'directory' && (
          <>
            <div className="subjects-toolbar">
              <div className="subjects-search">
                <Icon name="search" size={16} />
                <input
                  value={searchInput}
                  onChange={(event) => setSearchInput(event.target.value)}
                  placeholder="Search subject, grade or stream"
                  aria-label="Search subjects"
                  maxLength={100}
                />
                {searchInput && (
                  <button type="button" className="subjects-search-clear" onClick={() => setSearchInput('')} aria-label="Clear search">
                    ×
                  </button>
                )}
              </div>

              <label className="subjects-filter">
                <span>Grade</span>
                <select value={grade} onChange={(event) => updateParams({ grade: event.target.value }, { resetPage: true })}>
                  <option value="all">All grades</option>
                  {facets.grades
                    .filter((value) => value >= 0 && value <= 13)
                    .map((value) => <option key={value} value={value}>Grade {value}</option>)}
                </select>
              </label>

              <label className="subjects-filter">
                <span>Stream</span>
                <select value={stream} onChange={(event) => updateParams({ stream: event.target.value }, { resetPage: true })}>
                  <option value="all">All streams</option>
                  {facets.streams.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </label>

              <label className="subjects-filter">
                <span>Decisive</span>
                <select value={ees} onChange={(event) => updateParams({ ees: event.target.value }, { resetPage: true })}>
                  <option value="all">All</option>
                  <option value="yes">Decisive only</option>
                  <option value="no">Non-decisive only</option>
                </select>
              </label>

              <label className="subjects-filter">
                <span>Usage</span>
                <select value={usage} onChange={(event) => updateParams({ usage: event.target.value }, { resetPage: true })}>
                  <option value="all">All</option>
                  <option value="used">In use</option>
                  <option value="unused">Not used</option>
                </select>
              </label>

              <label className="subjects-filter">
                <span>Shared</span>
                <select value={shared} onChange={(event) => updateParams({ shared: event.target.value }, { resetPage: true })}>
                  <option value="all">All</option>
                  <option value="yes">Across multiple configurations</option>
                  <option value="no">Single configuration</option>
                </select>
              </label>

              <label className="subjects-filter">
                <span>Sort</span>
                <select value={sort} onChange={(event) => updateParams({ sort: event.target.value, dir: 'asc' }, { resetPage: true })}>
                  {SORT_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </label>

              <button
                type="button"
                className="subjects-dir-toggle"
                onClick={() => updateParams({ dir: dir === 'asc' ? 'desc' : 'asc' }, { resetPage: true })}
                aria-label={`Sort ${dir === 'asc' ? 'descending' : 'ascending'}`}
                title={`Sort ${dir === 'asc' ? 'descending' : 'ascending'}`}
              >
                <Icon name="trend" size={15} className={dir === 'asc' ? 'is-asc' : 'is-desc'} />
              </button>

              <button className="btn btn-ghost btn-sm" type="button" onClick={resetFilters} disabled={!activeFilterCount && sort === 'grade' && dir === 'asc'}>
                <Icon name="refresh" size={14} /> Reset filters
              </button>

              {!isMobile && (
                <div className="subjects-view-toggle" role="group" aria-label="Directory view">
                  <button
                    type="button"
                    className={view === 'table' ? 'is-active' : ''}
                    onClick={() => setView('table')}
                    aria-label="Table view"
                    aria-pressed={view === 'table'}
                  >
                    <Icon name="table" size={15} />
                  </button>
                  <button
                    type="button"
                    className={view === 'card' ? 'is-active' : ''}
                    onClick={() => setView('card')}
                    aria-label="Card view"
                    aria-pressed={view === 'card'}
                  >
                    <Icon name="grid" size={15} />
                  </button>
                </div>
              )}
            </div>

            <div className="subjects-results-line">
              <span>
                <strong>{total}</strong> matching configuration{total === 1 ? '' : 's'}
                {activeFilterCount > 0 ? ` · ${activeFilterCount} filter${activeFilterCount === 1 ? '' : 's'} active` : ''}
              </span>
              {refreshing && <span className="subjects-refreshing"><span className="spinner spinner-sm" /> Updating…</span>}
            </div>

            {renderDirectory()}
          </>
        )}

        {tab === 'matrix' && (
          <div className="subjects-panel">
            <CurriculumMatrix
              data={matrixData}
              loading={matrixLoading || (tab === 'matrix' && !matrixData && !matrixError)}
              error={matrixError}
              onRetry={() => setMatrixReloadKey((key) => key + 1)}
              onOpenSubject={openSubject}
              canManage={canManage}
            />
          </div>
        )}

        {tab === 'health' && (
          <div className="subjects-panel">
            {initialLoading ? (
              <Spinner label="Loading curriculum health…" />
            ) : error && !loadedOnce ? (
              <ErrorState
                title="Curriculum health unavailable"
                message={error}
                onRetry={() => setReloadKey((key) => key + 1)}
              />
            ) : (
              <>
                {error && <div className="alert alert-error" role="alert"><Icon name="alertCircle" size={16} /><span>{error}</span></div>}
                <CurriculumHealth
                  diagnostics={diagnostics}
                  truncated={!!data?.diagnosticsTruncated}
                  onOpenSubject={openSubject}
                />
              </>
            )}
          </div>
        )}
      </div>

      <Modal
        open={showAdd}
        onClose={() => { if (!saving) setShowAdd(false); }}
        title={<span className="subjects-modal-title">Add subject configuration</span>}
        maxWidth={580}
        label="Add subject configuration"
      >
        <p className="subjects-modal-intro">
          A subject is defined once per grade and stream. Add another configuration for the same
          subject when it is genuinely offered in another grade or stream.
        </p>
        {conflictSubject && (
          <div className="alert alert-info subjects-conflict">
            <Icon name="info" size={16} />
            <div>
              <span>{conflictSubject.label} already exists.</span>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => {
                  setShowAdd(false);
                  setConflictSubject(null);
                  setDetailId(conflictSubject._id);
                }}
              >
                Open existing configuration
              </button>
            </div>
          </div>
        )}
        <SubjectForm
          value={addForm}
          onChange={setAddForm}
          onSubmit={handleAdd}
          onCancel={() => setShowAdd(false)}
          error={addError}
          fieldErrors={addFields}
          facets={facets}
          submitLabel="Add subject"
          busy={saving}
        />
      </Modal>

      <Modal
        open={!!editTarget}
        onClose={() => { if (!saving) setEditTarget(null); }}
        title={<span className="subjects-modal-title">Edit subject configuration</span>}
        maxWidth={580}
        label="Edit subject configuration"
      >
        {editTarget && (
          <>
            <p className="subjects-modal-intro">
              {editTarget.name} · {editTarget.gradeLabel} · {editTarget.streamLabel}
            </p>
            {conflictSubject && (
              <div className="alert alert-info subjects-conflict">
                <Icon name="info" size={16} />
                <div>
                  <span>{conflictSubject.label} already exists.</span>
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    onClick={() => {
                      setEditTarget(null);
                      setConflictSubject(null);
                      setDetailId(conflictSubject._id);
                    }}
                  >
                    Open existing configuration
                  </button>
                </div>
              </div>
            )}
            <SubjectForm
              value={editForm}
              onChange={setEditForm}
              onSubmit={handleEdit}
              onCancel={() => { if (!saving) setEditTarget(null); }}
              error={editError}
              fieldErrors={editFields}
              facets={facets}
              current={editTarget}
              dependencies={editTarget.usage}
              submitLabel="Save changes"
              mode="edit"
              busy={saving}
            />
          </>
        )}
      </Modal>

      <Modal
        open={!!pendingSave}
        onClose={() => { if (!saving) setPendingSave(null); }}
        title={<span className="subjects-modal-title">Confirm subject change</span>}
        maxWidth={500}
        label="Confirm subject change"
        footer={pendingSave ? (
          <div className="subjects-modal-actions">
            <button className="btn btn-ghost btn-sm" type="button" onClick={() => setPendingSave(null)} disabled={saving}>Cancel</button>
            <button className="btn btn-primary btn-sm" type="button" onClick={() => saveEdit(pendingSave.target._id, pendingSave.form)} disabled={saving}>
              {saving ? 'Saving…' : 'Confirm change'}
            </button>
          </div>
        ) : undefined}
      >
        {pendingSave && (
          <div className="subjects-confirm">
            <div className="subjects-confirm-warning">
              <Icon name="alertTriangle" size={18} />
              <p>
                <strong>{pendingSave.target.name}</strong> is already referenced by{' '}
                {usageOf(pendingSave.target).total} linked record{usageOf(pendingSave.target).total === 1 ? '' : 's'}.
              </p>
            </div>
            <p className="subjects-muted">
              Decisive changes affect future decisive pass/fail calculations. Existing historical results
              are not recalculated automatically. Grade or stream changes are blocked by the server
              while the configuration is in use.
            </p>
            <div className="subjects-confirm-deps">
              {dependencyItems(usageOf(pendingSave.target)).filter((item) => item.value > 0).map((item) => (
                <span key={item.key}><strong>{item.value}</strong> {item.label}</span>
              ))}
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={!!deleteTarget}
        onClose={() => { if (!deleting) setDeleteTarget(null); }}
        title={<span className="subjects-modal-title">Delete subject configuration</span>}
        maxWidth={500}
        label="Delete subject configuration"
        footer={deleteTarget ? (
          <div className="subjects-modal-actions">
            <button className="btn btn-ghost btn-sm" type="button" onClick={() => setDeleteTarget(null)} disabled={deleting}>Cancel</button>
            <button
              className="btn btn-danger btn-sm"
              type="button"
              onClick={confirmDelete}
              disabled={deleting || usageOf(deleteTarget).total > 0}
            >
              {deleting ? 'Deleting…' : 'Delete configuration'}
            </button>
          </div>
        ) : undefined}
      >
        {deleteTarget && (
          <div className="subjects-confirm">
            {usageOf(deleteTarget).total > 0 ? (
              <>
                <div className="subjects-confirm-warning">
                  <Icon name="alertTriangle" size={18} />
                  <p>
                    <strong>{deleteTarget.name}</strong> cannot be deleted because it is referenced by{' '}
                    {usageOf(deleteTarget).total} linked record{usageOf(deleteTarget).total === 1 ? '' : 's'}.
                  </p>
                </div>
                <p className="subjects-muted">
                  Remove or reassign those links first. Deleting a configuration while exams, marks,
                  timetable rows, assignments or teacher links still point at it would break existing
                  curriculum records.
                </p>
                <div className="subjects-confirm-deps">
                  {dependencyItems(usageOf(deleteTarget)).filter((item) => item.value > 0).map((item) => (
                    <span key={item.key}><strong>{item.value}</strong> {item.label}</span>
                  ))}
                </div>
              </>
            ) : (
              <>
                <p>
                  Delete <strong>{deleteTarget.name}</strong> for {deleteTarget.gradeLabel} · {deleteTarget.streamLabel}?
                </p>
                <p className="subjects-muted">
                  This configuration has no linked teacher assignments, exams, marks, timetable rows,
                  question-bank items, learning resources or assignments. Deletion cannot be undone.
                </p>
              </>
            )}
          </div>
        )}
      </Modal>

      <Modal
        open={bulkEesTarget !== null}
        onClose={() => { if (!bulkBusy) setBulkEesTarget(null); }}
        title={<span className="subjects-modal-title">Update decisive designation</span>}
        maxWidth={520}
        label="Update decisive designation"
        footer={bulkEesTarget !== null ? (
          <div className="subjects-modal-actions">
            <button className="btn btn-ghost btn-sm" type="button" onClick={() => setBulkEesTarget(null)} disabled={bulkBusy}>Cancel</button>
            <button className="btn btn-primary btn-sm" type="button" onClick={confirmBulkEes} disabled={bulkBusy || !selectedSubjects.length}>
              {bulkBusy ? 'Updating…' : `Apply to ${selectedSubjects.length}`}
            </button>
          </div>
        ) : undefined}
      >
        <div className="subjects-confirm">
          <p>
            Set <strong>{bulkEesTarget ? 'Decisive' : 'Non-decisive'}</strong> for the selected{' '}
            {selectedSubjects.length} configuration{selectedSubjects.length === 1 ? '' : 's'}?
          </p>
          <div className="subjects-bulk-preview">
            {selectedSubjects.map((subject) => (
              <div key={subject._id}>
                <span>{subject.name} · {subject.gradeLabel} · {subject.streamLabel}</span>
                <small>{subject.isEes ? 'Currently decisive' : 'Currently non-decisive'} → {bulkEesTarget ? 'Decisive' : 'Non-decisive'}</small>
              </div>
            ))}
          </div>
          <p className="subjects-muted">
            This changes the designation for future decisive calculations only. Historical results are not
            recalculated automatically.
          </p>
        </div>
      </Modal>

      {detailId && (
        <SubjectDetailsDrawer
          key={detailId}
          subjectId={detailId}
          canManage={canManage}
          onClose={() => setDetailId(null)}
          onEdit={startEdit}
          onDelete={openDelete}
          onOpenSubject={(id) => setDetailId(id)}
        />
      )}
    </div>
  );
}
