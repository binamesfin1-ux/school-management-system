import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import api from '../../api';
import Icon from '../../components/Icon';
import Modal from '../../components/ui/Modal';
import RowMenu from '../../components/ui/RowMenu';
import { EmptyState, ErrorState } from '../../components/ui/States';
import StudentQuickView from '../../components/students/StudentQuickView';
import StudentAbsenceDrawer from '../../components/students/StudentAbsenceDrawer';
import {
  GradeSection, PerformanceMeter, RankValue, RiskBadge, StatusBadge, StreamValue,
  StudentAvatar, StudentIdentity
} from '../../components/students/StudentVisuals';
import { fullName, studentIdOf } from '../../components/students/studentUtils';
import { useRoleFlags } from '../../utils/portal';
import '../pages.css';
import './Students.css';

const EMPTY_FILTERS = {
  search: '', grade: '', section: '', stream: '', status: '', risk: '', year: '', sex: ''
};

const PAGE_SIZES = [10, 25, 50, 100];
const VIEW_KEY = 'eduos.students.view';
const PAGE_SIZE_KEY = 'eduos.students.pageSize';

const STATUS_OPTIONS = [
  { value: 'active', label: 'Active' },
  { value: 'suspended', label: 'Suspended' },
  { value: 'graduated', label: 'Graduated' },
  { value: 'transferred', label: 'Transferred' },
  { value: 'withdrawn', label: 'Withdrawn' },
  { value: 'inactive', label: 'Inactive' }
];

const STATUS_LABELS = Object.fromEntries(STATUS_OPTIONS.map((s) => [s.value, s.label]));

const RISK_OPTIONS = [
  { value: 'Safe', label: 'Safe' },
  { value: 'Watch', label: 'Watch' },
  { value: 'High Risk', label: 'High risk' },
  { value: 'Critical', label: 'Critical' }
];

const SORT_OPTIONS = [
  { value: 'name:asc', label: 'Name (A–Z)' },
  { value: 'name:desc', label: 'Name (Z–A)' },
  { value: 'studentId:asc', label: 'Student ID' },
  { value: 'grade:asc', label: 'Grade' },
  { value: 'average:desc', label: 'Average (high to low)' },
  { value: 'rank:asc', label: 'Rank (best first)' },
  { value: 'status:asc', label: 'Enrollment status' }
];

const LIFECYCLE_COPY = {
  promote: {
    title: 'Promote student',
    confirm: 'Promote',
    description: 'The student moves to the next grade using the school\'s existing promotion rules. A Grade 12 student is marked as graduated. Their academic history is kept.'
  },
  transfer: {
    title: 'Transfer student',
    confirm: 'Transfer',
    description: 'The student leaves this school\'s active roster and is recorded as transferred. Their record and history remain available to the school.'
  },
  reactivate: {
    title: 'Reactivate student',
    confirm: 'Reactivate',
    description: 'The student returns to the active roster. Previous enrollment and academic history are preserved.'
  },
  restore: {
    title: 'Restore student access',
    confirm: 'Restore access',
    description: 'The student can sign in again and returns to the active roster. Their discipline and academic history are preserved.'
  }
};

function storedValue(key, fallback) {
  try {
    return window.localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

function initialFilters(searchParams) {
  return {
    search: searchParams.get('q') || '',
    grade: searchParams.get('grade') || '',
    section: searchParams.get('section') || '',
    stream: searchParams.get('stream') || '',
    status: searchParams.get('status') || '',
    risk: searchParams.get('risk') || '',
    year: searchParams.get('year') || '',
    sex: searchParams.get('sex') || ''
  };
}

function buildParams(filters, { page, pageSize, sortKey, sortDir, withMetrics }) {
  const params = { page, limit: pageSize, sort: sortKey, dir: sortDir, fields: 'directory' };
  if (withMetrics) params.metrics = 1;
  if (filters.search.trim()) params.search = filters.search.trim();
  if (filters.grade) params.grade = filters.grade;
  if (filters.section) params.section = filters.section;
  if (filters.stream) params.stream = filters.stream;
  if (filters.year) params.year = filters.year;
  if (filters.sex) params.sex = filters.sex;
  if (filters.status) {
    params.status = filters.status;
    // The stored status is the source of truth, but old records can carry the
    // boolean alone. The extra flag makes "Active" mean genuinely active.
    if (filters.status === 'active') params.suspended = 'false';
    if (filters.status === 'suspended') params.suspended = 'true';
  }
  if (filters.risk === 'attention') params.attention = 1;
  else if (filters.risk) params.risk = filters.risk;
  return params;
}

async function writeClipboard(text) {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '-1000px';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  const copied = document.execCommand && document.execCommand('copy');
  document.body.removeChild(area);
  if (!copied) throw new Error('Clipboard is unavailable.');
}

function SortHeader({ label, column, sortKey, sortDir, onSort, className = '' }) {
  const active = sortKey === column;
  return (
    <button
      type="button"
      className={`sp-sort${active ? ' is-active' : ''} ${className}`.trim()}
      onClick={() => onSort(column)}
      aria-label={`Sort by ${label}${active ? `, currently ${sortDir === 'asc' ? 'ascending' : 'descending'}` : ''}`}
    >
      <span>{label}</span>
      <span className={`sp-sort-icon${active ? ` sp-sort-${sortDir}` : ''}`} aria-hidden="true">
        <Icon name="chevronDown" size={12} />
      </span>
    </button>
  );
}

function TableSkeleton() {
  return (
    <div className="sp-table-wrap" aria-hidden="true">
      <table className="sp-table">
        <thead>
          <tr>
            {['Student', 'Student ID', 'Grade / Section', 'Stream', 'Academic performance', 'Rank', 'Risk', 'Status', 'Actions']
              .map((heading) => <th key={heading} scope="col">{heading}</th>)}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: 6 }).map((_, row) => (
            <tr key={row}>
              <td>
                <div className="sp-skel-row">
                  <span className="sp-skel sp-skel-avatar" />
                  <span className="sp-skel-lines">
                    <span className="sp-skel sp-skel-line" style={{ width: '72%' }} />
                    <span className="sp-skel sp-skel-line" style={{ width: '48%' }} />
                  </span>
                </div>
              </td>
              {Array.from({ length: 7 }).map((__, cell) => (
                <td key={cell}><span className="sp-skel sp-skel-line" style={{ width: cell === 3 ? '80%' : '55%' }} /></td>
              ))}
              <td><span className="sp-skel sp-skel-button" /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function GridSkeleton() {
  return (
    <div className="sp-grid" aria-hidden="true">
      {Array.from({ length: 6 }).map((_, index) => (
        <div className="sp-student-card sp-card-skeleton" key={index}>
          <span className="sp-skel sp-skel-avatar" style={{ width: 56, height: 56, margin: '0 auto' }} />
          <span className="sp-skel sp-skel-line" style={{ width: '60%', margin: '16px auto 8px' }} />
          <span className="sp-skel sp-skel-line" style={{ width: '40%', margin: '0 auto' }} />
          <span className="sp-skel sp-skel-line" style={{ width: '80%', margin: '20px auto 0' }} />
          <span className="sp-skel sp-skel-line" style={{ width: '70%', margin: '10px auto 0' }} />
        </div>
      ))}
    </div>
  );
}

function OverviewSkeleton() {
  return (
    <div className="sp-overview" aria-hidden="true">
      {Array.from({ length: 5 }).map((_, index) => (
        <div className="sp-stat sp-stat-skeleton" key={index}>
          <span className="sp-skel sp-skel-line" style={{ width: '45%' }} />
          <span className="sp-skel sp-skel-line" style={{ width: '30%', height: 30, marginTop: 14 }} />
          <span className="sp-skel sp-skel-line" style={{ width: '70%', marginTop: 12 }} />
        </div>
      ))}
    </div>
  );
}

export default function AdminStudents() {
  const { isDirector, isRegistrar, isAcademic, viewAs, base } = useRoleFlags();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [students, setStudents] = useState([]);
  const [metrics, setMetrics] = useState({});
  const [sections, setSections] = useState([]);
  const [streams, setStreams] = useState([]);
  const [grades, setGrades] = useState([]);
  const [years, setYears] = useState([]);
  const [total, setTotal] = useState(0);
  const [pages, setPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState('');

  const [overview, setOverview] = useState(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [overviewError, setOverviewError] = useState('');

  const [filters, setFilters] = useState(() => initialFilters(searchParams));
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(() => {
    const stored = Number(storedValue(PAGE_SIZE_KEY, '25'));
    return PAGE_SIZES.includes(stored) ? stored : 25;
  });
  const [sortKey, setSortKey] = useState('grade');
  const [sortDir, setSortDir] = useState('asc');
  const [view, setView] = useState(() => (storedValue(VIEW_KEY, 'table') === 'grid' ? 'grid' : 'table'));

  const [quickView, setQuickView] = useState(null);
  const [absenceStudent, setAbsenceStudent] = useState(null);
  const [notice, setNotice] = useState(null);

  const [importOpen, setImportOpen] = useState(false);
  const [importForm, setImportForm] = useState({ file: null, grade: '', section: 'A', stream: '' });
  const [importResult, setImportResult] = useState(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState('');
  const [currentYear, setCurrentYear] = useState(null);

  const [suspendTarget, setSuspendTarget] = useState(null);
  const [suspendReason, setSuspendReason] = useState('');
  const [suspendError, setSuspendError] = useState('');
  const [suspendBusy, setSuspendBusy] = useState(false);

  const [lifecycleTarget, setLifecycleTarget] = useState(null);
  const [lifecycleForm, setLifecycleForm] = useState({ reason: '', notes: '', transferredTo: '' });
  const [lifecycleError, setLifecycleError] = useState('');
  const [lifecycleBusy, setLifecycleBusy] = useState(false);

  const requestTicket = useRef(0);
  const searchRef = useRef(filters.search);

  const canView = isDirector || isRegistrar || isAcademic;
  const canEnroll = isRegistrar;
  const canEdit = isRegistrar || isAcademic;
  const canViewMarks = viewAs ? viewAs !== 'registrar' : !isRegistrar;
  const canDiscipline = isDirector && !viewAs;
  const canManageLifecycle = isDirector && !viewAs;
  // The export centre lives in the director's tree (/admin/export). Academic
  // and registrar accounts hold students.export, but sending them to /admin
  // would bounce them back to their own landing, so the roster keeps a
  // director-only export affordance until each workspace gets its own route.
  const canExport = isDirector && !viewAs;
  const registrationOpen = currentYear?.status === 'current';

  useEffect(() => {
    let alive = true;
    api.get('/academic/current')
      .then((res) => { if (alive) setCurrentYear(res.data?.academicYear || null); })
      .catch(() => { if (alive) setCurrentYear(null); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => setNotice(null), 4500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    try { window.localStorage.setItem(VIEW_KEY, view); } catch { /* private mode */ }
  }, [view]);

  useEffect(() => {
    try { window.localStorage.setItem(PAGE_SIZE_KEY, String(pageSize)); } catch { /* private mode */ }
  }, [pageSize]);

  const loadStudents = useCallback(async () => {
    if (!canView) return;
    const ticket = requestTicket.current + 1;
    requestTicket.current = ticket;
    setLoading(true);
    setListError('');
    try {
      const params = buildParams(filters, {
        page, pageSize, sortKey, sortDir, withMetrics: canViewMarks
      });
      const response = await api.get('/admin/students', { params });
      if (ticket !== requestTicket.current) return;
      const data = response.data || {};
      setStudents(Array.isArray(data.students) ? data.students : []);
      setMetrics(data.metrics || {});
      setSections(Array.isArray(data.sections) ? data.sections : []);
      setStreams(Array.isArray(data.streams) ? data.streams : []);
      setGrades(Array.isArray(data.grades) ? data.grades : []);
      setYears(Array.isArray(data.years) ? data.years : []);
      setTotal(Number.isFinite(data.total) ? data.total : (data.students || []).length);
      setPages(Number.isFinite(data.pages) ? Math.max(1, data.pages) : 1);
      if (data.page && data.page !== page) setPage(data.page);
    } catch (error) {
      if (ticket !== requestTicket.current) return;
      setListError(error.response?.data?.error || 'The student roster could not be loaded.');
      setStudents([]);
      setTotal(0);
      setPages(1);
    } finally {
      if (ticket === requestTicket.current) setLoading(false);
    }
  }, [canView, canViewMarks, filters, page, pageSize, sortKey, sortDir]);

  const loadOverview = useCallback(async () => {
    if (!canView) return;
    setOverviewLoading(true);
    setOverviewError('');
    try {
      const response = await api.get('/admin/students/overview');
      setOverview(response.data || null);
    } catch (error) {
      setOverviewError(error.response?.data?.error || 'The overview figures could not be loaded.');
    } finally {
      setOverviewLoading(false);
    }
  }, [canView]);

  // Search waits for typing to settle; a select, card or pagination change goes
  // out at once. Stale responses are discarded by the ticket in loadStudents.
  useEffect(() => {
    const searching = filters.search !== searchRef.current;
    searchRef.current = filters.search;
    const timer = window.setTimeout(loadStudents, searching ? 320 : 0);
    return () => window.clearTimeout(timer);
  }, [filters.search, loadStudents]);

  useEffect(() => {
    // Fetching the real aggregate cards is an external-system subscription;
    // the loading flag below is part of that request, not derived render state.
    // oxlint-disable-next-line react/set-state-in-effect
    if (canView) loadOverview();
  }, [canView, loadOverview]);

  const refreshAll = () => {
    loadStudents();
    loadOverview();
  };

  const updateFilter = (key, value) => {
    setFilters((current) => {
      const next = { ...current, [key]: value };
      if (key === 'grade') next.section = '';
      return next;
    });
    setPage(1);
  };

  const removeFilter = (key) => updateFilter(key, '');

  const resetFilters = () => {
    setFilters({ ...EMPTY_FILTERS });
    setPage(1);
  };

  const resetAll = () => {
    setFilters({ ...EMPTY_FILTERS });
    setPage(1);
    setSortKey('grade');
    setSortDir('asc');
  };

  const focusCard = (patch) => {
    setFilters({ ...EMPTY_FILTERS, ...patch });
    setPage(1);
  };

  const toggleSort = (key) => {
    if (sortKey === key) {
      setSortDir((current) => (current === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'average' ? 'desc' : 'asc');
    }
    setPage(1);
  };

  const changeSort = (value) => {
    const [key, direction] = String(value).split(':');
    setSortKey(key);
    setSortDir(direction === 'desc' ? 'desc' : 'asc');
    setPage(1);
  };

  const metricFor = (student) => {
    const key = `${student.grade}|${student.section}`;
    const list = metrics[key] || [];
    return list.find((entry) => entry.studentId === studentIdOf(student)) || null;
  };

  const openQuickView = (student) => setQuickView(student);

  const copyStudentId = async (student) => {
    const id = studentIdOf(student);
    try {
      await writeClipboard(id);
      setNotice({ kind: 'success', message: `Student ID ${id} copied to the clipboard.` });
    } catch {
      setNotice({ kind: 'error', message: 'Could not copy the student ID. Your browser blocked clipboard access.' });
    }
  };

  const openLifecycle = (student, action) => {
    setLifecycleTarget({ student, action });
    setLifecycleForm({ reason: '', notes: '', transferredTo: '' });
    setLifecycleError('');
  };

  const handleLifecycle = async () => {
    if (!lifecycleTarget) return;
    const { student, action } = lifecycleTarget;
    if (action === 'transfer' && !lifecycleForm.transferredTo.trim()) {
      setLifecycleError('Enter the destination school before transferring.');
      return;
    }
    setLifecycleBusy(true);
    setLifecycleError('');
    try {
      if (action === 'restore') {
        await api.put(`/admin/students/${student._id}/restore`, { reason: lifecycleForm.reason.trim() });
      } else {
        const body = {
          reason: lifecycleForm.reason.trim(),
          notes: lifecycleForm.notes.trim()
        };
        if (action === 'transfer') body.transferredTo = lifecycleForm.transferredTo.trim();
        await api.post(`/admin/lifecycle/${studentIdOf(student)}/${action}`, body);
      }
      setLifecycleTarget(null);
      setNotice({
        kind: 'success',
        message: `${fullName(student)} ${action === 'promote' ? 'was promoted' : action === 'transfer' ? 'was transferred' : action === 'restore' ? 'has access restored' : 'was reactivated'}.`
      });
      refreshAll();
    } catch (error) {
      setLifecycleError(error.response?.data?.error || 'The enrollment change could not be completed.');
    } finally {
      setLifecycleBusy(false);
    }
  };

  const handleSuspend = async () => {
    if (!suspendTarget) return;
    if (!suspendReason.trim()) {
      setSuspendError('Give a short reason. It is kept in the student\'s record.');
      return;
    }
    setSuspendBusy(true);
    setSuspendError('');
    try {
      await api.put(`/admin/students/${suspendTarget._id}/suspend`, { reason: suspendReason.trim() });
      setNotice({ kind: 'success', message: `${fullName(suspendTarget)} was suspended.` });
      setSuspendTarget(null);
      setSuspendReason('');
      refreshAll();
    } catch (error) {
      setSuspendError(error.response?.data?.error || 'The student could not be suspended.');
    } finally {
      setSuspendBusy(false);
    }
  };

  const handleImport = async (event) => {
    event.preventDefault();
    if (!registrationOpen) {
      setImportError('No current academic year is configured. Student registration is temporarily unavailable. Please contact the Academics team to create and activate an academic year.');
      return;
    }
    if (!importForm.file) {
      setImportError('Choose a CSV file first.');
      return;
    }
    setImporting(true);
    setImportError('');
    setImportResult(null);
    const formData = new FormData();
    formData.append('file', importForm.file);
    formData.append('academicYear', currentYear.name);
    if (importForm.grade) formData.append('grade', importForm.grade);
    if (importForm.section) formData.append('section', importForm.section);
    if (importForm.stream) formData.append('stream', importForm.stream);
    try {
      const response = await api.post('/admin/students/import', formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      setImportResult(response.data);
      setNotice({
        kind: response.data.failed > 0 ? 'warning' : 'success',
        message: `Import finished: ${response.data.imported || 0} added, ${response.data.updated || 0} updated, ${response.data.failed || 0} failed.`
      });
      refreshAll();
    } catch (error) {
      const code = error.response?.data?.code;
      if (code === 'no_current_academic_year' || code === 'stale_academic_year') {
        api.get('/academic/current')
          .then((res) => setCurrentYear(res.data?.academicYear || null))
          .catch(() => setCurrentYear(null));
      }
      setImportError(error.response?.data?.error || 'The file could not be imported.');
    } finally {
      setImporting(false);
    }
  };

  const actionItems = (student) => {
    const items = [
      { label: 'Quick view', icon: 'eye', onClick: () => openQuickView(student) }
    ];
    if (canViewMarks) {
      items.push({
        label: 'Academic record',
        icon: 'bookOpen',
        onClick: () => navigate(`${base}/student-marks/${student._id}`)
      });
    }
    items.push({
      label: 'Absence & leave',
      icon: 'calendar',
      onClick: () => setAbsenceStudent(student)
    });
    if (canDiscipline) {
      items.push({ divider: true });
      items.push({
        label: 'Behaviour',
        icon: 'shield',
        onClick: () => navigate(`${base}/behavior?studentId=${student._id}`)
      });
      items.push({
        label: 'Send warning',
        icon: 'alertTriangle',
        onClick: () => navigate(`${base}/send-warning?studentId=${student._id}`)
      });
    }
    if (canEdit) {
      items.push({ divider: true });
      items.push({
        label: 'Edit student',
        icon: 'edit',
        onClick: () => navigate(`${base}/student-edit/${student._id}`)
      });
    }
    const suspended = Boolean(student.isSuspended) || student.status === 'suspended';
    const active = !suspended && (!student.status || student.status === 'active');
    if (canManageLifecycle && active) {
      items.push({ divider: true });
      items.push({ label: 'Promote', icon: 'trend', onClick: () => openLifecycle(student, 'promote') });
      items.push({ label: 'Transfer', icon: 'send', onClick: () => openLifecycle(student, 'transfer') });
      items.push({ label: 'Suspend', icon: 'lock', danger: true, onClick: () => setSuspendTarget(student) });
    } else if (canManageLifecycle && suspended) {
      items.push({ divider: true });
      items.push({ label: 'Restore access', icon: 'refresh', onClick: () => openLifecycle(student, 'restore') });
    } else if (canManageLifecycle && ['transferred', 'withdrawn', 'inactive'].includes(student.status)) {
      items.push({ divider: true });
      items.push({ label: 'Reactivate', icon: 'refresh', onClick: () => openLifecycle(student, 'reactivate') });
    }
    return items;
  };

  const chips = [];
  if (filters.search.trim()) chips.push({ key: 'search', label: `Search: “${filters.search.trim()}”` });
  if (filters.grade) chips.push({ key: 'grade', label: `Grade ${filters.grade}` });
  if (filters.section) chips.push({ key: 'section', label: `Section ${filters.section}` });
  if (filters.stream) chips.push({ key: 'stream', label: filters.stream });
  if (filters.status) chips.push({ key: 'status', label: STATUS_LABELS[filters.status] || filters.status });
  if (filters.risk) {
    chips.push({
      key: 'risk',
      label: filters.risk === 'attention' ? 'Needs attention' : (RISK_OPTIONS.find((r) => r.value === filters.risk)?.label || filters.risk)
    });
  }
  if (filters.year) chips.push({ key: 'year', label: `Year ${filters.year}` });
  if (filters.sex) chips.push({ key: 'sex', label: filters.sex === 'M' ? 'Male' : filters.sex === 'F' ? 'Female' : filters.sex });

  const activeFilterCount = chips.length;
  const gradeEntries = Object.entries(overview?.gradeCounts || {})
    .map(([grade, count]) => ({ grade: Number(grade), count }))
    .filter((entry) => Number.isFinite(entry.grade))
    .sort((a, b) => a.grade - b.grade);
  const maxGradeCount = Math.max(1, ...gradeEntries.map((entry) => entry.count));

  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);
  const hasStudents = students.length > 0;
  const searchOnly = activeFilterCount === 1 && Boolean(filters.search.trim());
  const pageSubtitle = activeFilterCount > 0 && overview
    ? `${total} of ${overview.total} students match`
    : `${total} student${total === 1 ? '' : 's'}`;

  if (!canView) {
    return (
      <div className="page fade-in">
        <div className="glass panel">
          <EmptyState
            icon="lock"
            title="Restricted"
            hint="You do not have permission to view the student roster."
          />
        </div>
      </div>
    );
  }

  const lifecycleCopy = lifecycleTarget ? LIFECYCLE_COPY[lifecycleTarget.action] : null;

  return (
    <div className="page fade-in sp-page">
      <header className="sp-hero">
        <div className="sp-hero-copy">
          <nav className="sp-breadcrumb" aria-label="Breadcrumb">
            <Link to={base}>Dashboard</Link>
            <span aria-hidden="true">/</span>
            <span aria-current="page">Students</span>
          </nav>
          <div className="sp-title-row">
            <h1>Students</h1>
            {overview && (
              <span className="sp-count-pill">
                <Icon name="users" size={13} />
                {overview.total} enrolled
              </span>
            )}
          </div>
          <p className="sp-subtitle">
            Manage student records, monitor academic performance, and track enrollment across your school.
          </p>
          {!canEdit && (
            <p className="sp-scope-note">
              <Icon name="shield" size={13} />
              {viewAs
                ? `Read-only ${viewAs} workspace view.`
                : 'Admissions and enrollment changes are handled by the registrar.'}
            </p>
          )}
        </div>
        <div className="sp-hero-actions">
          {canEnroll && (
            <>
              <button
                type="button"
                className="btn btn-outline sp-action"
                onClick={() => { setImportOpen(true); setImportError(''); setImportResult(null); }}
                disabled={!registrationOpen}
                title={registrationOpen ? undefined : 'No current academic year is configured.'}
              >
                <Icon name="upload" size={16} />
                Import Students
              </button>
              {registrationOpen ? (
                <Link to={`${base}/student-add`} className="btn btn-primary sp-action">
                  <Icon name="plus" size={16} />
                  Add Student
                </Link>
              ) : (
                <button type="button" className="btn btn-primary sp-action" disabled title="No current academic year is configured.">
                  <Icon name="plus" size={16} />
                  Add Student
                </button>
              )}
            </>
          )}
          {canExport && (
            <Link to="/admin/export" className="btn btn-outline sp-action">
              <Icon name="export" size={16} />
              Export Data
            </Link>
          )}
          <RowMenu
            label="More"
            title="More student actions"
            align="right"
            triggerClassName="sp-more"
            items={[
              { label: 'Refresh roster', icon: 'refresh', onClick: refreshAll },
              { label: 'Reset filters & sorting', icon: 'x', onClick: resetAll }
            ]}
          />
        </div>
      </header>

      {overviewError && !overview ? (
        <div className="sp-overview-error" role="alert">
          <Icon name="alertTriangle" size={16} />
          <span>{overviewError}</span>
          <button type="button" className="btn btn-outline btn-sm" onClick={loadOverview}>Retry</button>
        </div>
      ) : !overview && overviewLoading ? (
        <OverviewSkeleton />
      ) : (
        <section className="sp-overview" aria-label="Student overview">
          <button type="button" className="sp-stat" onClick={resetFilters} aria-label="Show all students">
            <span className="sp-stat-top">
              <span className="sp-stat-label">Total students</span>
              <span className="sp-stat-icon"><Icon name="users" size={16} /></span>
            </span>
            <strong className="sp-stat-value">{overview ? overview.total : '—'}</strong>
            <span className="sp-stat-foot">
              {overview
                ? `${overview.active} active${overview.total - overview.active > 0 ? ` · ${overview.total - overview.active} other statuses` : ''}`
                : 'Loading'}
            </span>
          </button>

          <button
            type="button"
            className="sp-stat"
            onClick={() => focusCard({ status: 'active' })}
            aria-label="Show active students"
          >
            <span className="sp-stat-top">
              <span className="sp-stat-label">Active enrollment</span>
              <span className="sp-stat-icon sp-stat-icon-green"><Icon name="checkCircle" size={16} /></span>
            </span>
            <strong className="sp-stat-value">{overview ? overview.active : '—'}</strong>
            <span className="sp-stat-foot">
              {overview && overview.total > 0
                ? `${Math.round((overview.active / overview.total) * 100)}% of the roster`
                : 'No students enrolled yet'}
              {overview && overview.suspended > 0 ? ` · ${overview.suspended} suspended` : ''}
            </span>
          </button>

          <button
            type="button"
            className="sp-stat sp-stat-static"
            onClick={() => setNotice({
              kind: 'info',
              message: overview?.academicsAvailable === false
                ? 'School-wide academic averages are not available in the registrar workspace.'
                : overview?.averageCount
                  ? `The average covers ${overview.averageCount} students whose subject marks are complete. Students without complete marks are excluded, not counted as zero.`
                  : 'No student currently has a complete set of subject marks, so a school average is not available.'
            })}
            aria-label="About the school-wide average"
          >
            <span className="sp-stat-top">
              <span className="sp-stat-label">Academic performance</span>
              <span className="sp-stat-icon sp-stat-icon-violet"><Icon name="trend" size={16} /></span>
            </span>
            <strong className={`sp-stat-value${overview && (overview.average == null || overview.academicsAvailable === false) ? ' is-muted' : ''}`}>
              {overview
                ? overview.academicsAvailable === false
                  ? 'Not available'
                  : overview.average == null ? 'No data' : Number(overview.average).toFixed(2)
                : '—'}
            </strong>
            <span className="sp-stat-foot">
              {overview
                ? overview.academicsAvailable === false
                  ? 'Academic results are not part of this workspace'
                  : overview.averageCount > 0
                    ? `Mean of ${overview.averageCount} students with complete marks · /100`
                    : 'No complete mark sets recorded'
                : 'Loading'}
            </span>
          </button>

          <button
            type="button"
            className={`sp-stat${overview?.attention > 0 ? ' sp-stat-attention' : ''}`}
            onClick={() => focusCard({ risk: 'attention' })}
            aria-label="Show students requiring attention"
          >
            <span className="sp-stat-top">
              <span className="sp-stat-label">Requiring attention</span>
              <span className="sp-stat-icon sp-stat-icon-amber"><Icon name="alertTriangle" size={16} /></span>
            </span>
            <strong className="sp-stat-value">{overview ? overview.attention : '—'}</strong>
            <span className="sp-stat-foot">
              {overview
                ? overview.attention > 0
                  ? 'Watch, high risk or critical classifications'
                  : 'No student is currently flagged'
                : 'Loading'}
            </span>
          </button>

          <div className="sp-stat sp-grade-card">
            <span className="sp-stat-top">
              <span className="sp-stat-label">Grade distribution</span>
              <span className="sp-stat-icon"><Icon name="grad" size={16} /></span>
            </span>
            {overview && gradeEntries.length > 0 ? (
              <div className="sp-grade-list">
                {gradeEntries.map(({ grade, count }) => (
                  <button
                    type="button"
                    className="sp-grade-row"
                    key={grade}
                    onClick={() => focusCard({ grade: String(grade) })}
                    aria-label={`Filter by Grade ${grade}, ${count} student${count === 1 ? '' : 's'}`}
                  >
                    <span className="sp-grade-label">G{grade}</span>
                    <span className="sp-grade-track">
                      <span className="sp-grade-fill" style={{ width: `${Math.max(6, (count / maxGradeCount) * 100)}%` }} />
                    </span>
                    <span className="sp-grade-count">{count}</span>
                  </button>
                ))}
              </div>
            ) : (
              <span className="sp-grade-empty">No enrolled grades yet</span>
            )}
          </div>
        </section>
      )}

      <section className="sp-directory" aria-busy={loading} aria-label="Student directory">
        {loading && hasStudents && <span className="sp-load-bar" aria-hidden="true" />}
        <div className="sp-directory-head">
          <div>
            <div className="sp-directory-title-row">
              <h2>All Students</h2>
              <span className="sp-result-count" aria-live="polite">{pageSubtitle}</span>
            </div>
            <p>Browse, search, and manage student records.</p>
          </div>
          <div className="sp-view-controls">
            {view === 'grid' && (
              <label className="sp-sort-select">
                <span className="sr-only">Sort students</span>
                <select
                  value={`${sortKey}:${sortDir}`}
                  onChange={(event) => changeSort(event.target.value)}
                  aria-label="Sort students"
                >
                  {SORT_OPTIONS.map((option) => (
                    <option value={option.value} key={option.value}>{option.label}</option>
                  ))}
                </select>
              </label>
            )}
            <div className="sp-view-toggle" role="group" aria-label="Student view">
              <button
                type="button"
                className={`sp-view-button${view === 'table' ? ' is-active' : ''}`}
                onClick={() => setView('table')}
                aria-pressed={view === 'table'}
                title="Table view"
              >
                <Icon name="table" size={15} />
                <span className="sr-only">Table view</span>
              </button>
              <button
                type="button"
                className={`sp-view-button${view === 'grid' ? ' is-active' : ''}`}
                onClick={() => setView('grid')}
                aria-pressed={view === 'grid'}
                title="Grid view"
              >
                <Icon name="grid" size={15} />
                <span className="sr-only">Grid view</span>
              </button>
            </div>
          </div>
        </div>

        <div className="sp-toolbar">
          <label className="sp-search">
            <Icon name="search" size={17} />
            <span className="sr-only">Search students</span>
            <input
              type="search"
              value={filters.search}
              onChange={(event) => updateFilter('search', event.target.value)}
              placeholder="Search name, ID, or admission no."
              autoComplete="off"
            />
          </label>

          <label className="sp-filter">
            <span className="sr-only">Grade</span>
            <select value={filters.grade} onChange={(event) => updateFilter('grade', event.target.value)} aria-label="Filter by grade">
              <option value="">All grades</option>
              {grades.map((grade) => <option value={grade} key={grade}>Grade {grade}</option>)}
            </select>
          </label>

          <label className="sp-filter">
            <span className="sr-only">Section</span>
            <select value={filters.section} onChange={(event) => updateFilter('section', event.target.value)} aria-label="Filter by section">
              <option value="">All sections</option>
              {sections.map((section) => <option value={section} key={section}>Section {section}</option>)}
            </select>
          </label>

          <label className="sp-filter">
            <span className="sr-only">Stream</span>
            <select value={filters.stream} onChange={(event) => updateFilter('stream', event.target.value)} aria-label="Filter by stream">
              <option value="">All streams</option>
              {streams.map((stream) => <option value={stream} key={stream}>{stream}</option>)}
            </select>
          </label>

          <label className="sp-filter">
            <span className="sr-only">Enrollment status</span>
            <select value={filters.status} onChange={(event) => updateFilter('status', event.target.value)} aria-label="Filter by enrollment status">
              <option value="">All statuses</option>
              {STATUS_OPTIONS.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}
            </select>
          </label>

          <label className="sp-filter">
            <span className="sr-only">Academic risk</span>
            <select value={filters.risk} onChange={(event) => updateFilter('risk', event.target.value)} aria-label="Filter by risk classification">
              <option value="">All risk levels</option>
              {RISK_OPTIONS.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}
              <option value="attention">Needs attention</option>
            </select>
          </label>

          <label className="sp-filter">
            <span className="sr-only">Academic year</span>
            <select value={filters.year} onChange={(event) => updateFilter('year', event.target.value)} aria-label="Filter by academic year">
              <option value="">All years</option>
              {years.map((year) => <option value={year} key={year}>{year}</option>)}
            </select>
          </label>

          <label className="sp-filter">
            <span className="sr-only">Sex</span>
            <select value={filters.sex} onChange={(event) => updateFilter('sex', event.target.value)} aria-label="Filter by sex">
              <option value="">All sexes</option>
              <option value="M">Male</option>
              <option value="F">Female</option>
            </select>
          </label>

          {activeFilterCount > 0 && (
            <button type="button" className="btn btn-ghost btn-sm sp-reset" onClick={resetFilters}>
              <Icon name="x" size={13} />
              Reset filters
            </button>
          )}
        </div>

        {activeFilterCount > 0 && (
          <div className="sp-chips" aria-label="Active filters">
            <span className="sp-chips-label">{activeFilterCount} active</span>
            {chips.map((chip) => (
              <button
                type="button"
                className="sp-chip"
                key={chip.key}
                onClick={() => removeFilter(chip.key)}
                aria-label={`Remove filter ${chip.label}`}
              >
                {chip.label}
                <Icon name="x" size={12} />
              </button>
            ))}
            <button type="button" className="sp-chip-clear" onClick={resetFilters}>Clear all</button>
          </div>
        )}

        {listError ? (
          <ErrorState
            title="The student directory could not load"
            message={listError}
            onRetry={loadStudents}
          />
        ) : loading && !hasStudents ? (
          view === 'grid' ? <GridSkeleton /> : <TableSkeleton />
        ) : !hasStudents ? (
          <EmptyState
            icon={activeFilterCount > 0 ? 'search' : 'users'}
            title={activeFilterCount > 0 ? (searchOnly ? `No students match “${filters.search.trim()}”` : 'No students match these filters') : 'No students enrolled yet'}
            hint={activeFilterCount > 0
              ? 'Try changing your search term or clearing some filters.'
              : canEnroll
                ? registrationOpen
                  ? 'Add a student individually or import a CSV to start the school roster.'
                  : 'No current academic year is configured, so new students cannot be registered right now.'
                : 'Students appear here after the registrar enrolls them.'}
            action={activeFilterCount > 0 ? (
              <button type="button" className="btn btn-outline btn-sm" onClick={resetFilters}>
                Clear filters
              </button>
            ) : canEnroll && registrationOpen ? (
              <div className="sp-empty-actions">
                <button type="button" className="btn btn-outline btn-sm" onClick={() => setImportOpen(true)}>
                  <Icon name="upload" size={14} /> Import Students
                </button>
                <Link to={`${base}/student-add`} className="btn btn-primary btn-sm">
                  <Icon name="plus" size={14} /> Add Student
                </Link>
              </div>
            ) : null}
          />
        ) : view === 'table' ? (
          <div className="sp-table-wrap">
            <table className="sp-table">
              <caption className="sr-only">
                Student directory. {total} matching students. Page {page} of {pages}.
              </caption>
              <thead>
                <tr>
                  <th scope="col" aria-sort={sortKey === 'name' ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                    <SortHeader label="Student" column="name" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                  </th>
                  <th scope="col" aria-sort={sortKey === 'studentId' ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                    <SortHeader label="Student ID" column="studentId" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                  </th>
                  <th scope="col" aria-sort={sortKey === 'grade' ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                    <SortHeader label="Grade / Section" column="grade" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                  </th>
                  <th scope="col">Stream</th>
                  <th scope="col" aria-sort={sortKey === 'average' ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                    <SortHeader label="Academic performance" column="average" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                  </th>
                  <th scope="col" aria-sort={sortKey === 'rank' ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                    <SortHeader label="Rank" column="rank" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                  </th>
                  <th scope="col" aria-sort={sortKey === 'risk' ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                    <SortHeader label="Risk" column="risk" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                  </th>
                  <th scope="col" aria-sort={sortKey === 'status' ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                    <SortHeader label="Status" column="status" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} />
                  </th>
                  <th scope="col" className="sp-actions-head"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {students.map((student) => {
                  const id = studentIdOf(student);
                  const metric = metricFor(student);
                  return (
                    <tr key={student._id}>
                      <td className="sp-student-cell">
                        <StudentIdentity student={student} onOpen={openQuickView} />
                      </td>
                      <td>
                        <span className="sp-id-cell">
                          <span className="sp-id">{id}</span>
                          <button
                            type="button"
                            className="sp-copy"
                            onClick={() => copyStudentId(student)}
                            aria-label={`Copy student ID ${id}`}
                            title="Copy student ID"
                          >
                            <Icon name="copy" size={13} />
                          </button>
                        </span>
                      </td>
                      <td>
                        <GradeSection
                          grade={student.grade}
                          section={student.section}
                          onGrade={() => updateFilter('grade', String(student.grade))}
                          onSection={() => updateFilter('section', student.section || '')}
                        />
                      </td>
                      <td><StreamValue stream={student.stream} /></td>
                      <td>
                        {canViewMarks
                          ? <PerformanceMeter avg={metric?.avg} />
                          : <span className="sp-restricted" title="Academic marks are not available in this workspace.">—</span>}
                      </td>
                      <td>
                        {canViewMarks
                          ? <RankValue rank={metric?.rank} />
                          : <span className="sp-restricted" title="Rank is not available in this workspace.">—</span>}
                      </td>
                      <td><RiskBadge riskLevel={student.riskLevel} /></td>
                      <td><StatusBadge status={student.status} isSuspended={student.isSuspended} /></td>
                      <td className="sp-actions-cell">
                        <RowMenu
                          items={actionItems(student)}
                          title={`Actions for ${fullName(student)}`}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="sp-grid">
            {students.map((student) => {
              const metric = metricFor(student);
              return (
                <article className="sp-student-card" key={student._id}>
                  <div className="sp-card-top">
                    <StatusBadge status={student.status} isSuspended={student.isSuspended} />
                    <RowMenu items={actionItems(student)} title={`Actions for ${fullName(student)}`} />
                  </div>
                  <button type="button" className="sp-card-identity" onClick={() => openQuickView(student)} aria-label={`Open quick view for ${fullName(student)}`}>
                    <StudentAvatar student={student} size={56} />
                    <span className="sp-card-name">{fullName(student)}</span>
                    <span className="sp-card-id">{studentIdOf(student)}</span>
                  </button>
                  <div className="sp-card-placement">
                    <GradeSection grade={student.grade} section={student.section} />
                    <StreamValue stream={student.stream} />
                  </div>
                  <div className="sp-card-stats">
                    <div className="sp-card-stat">
                      <span className="sp-card-stat-label">Academic average</span>
                      {canViewMarks
                        ? <PerformanceMeter avg={metric?.avg} compact />
                        : <span className="sp-restricted">—</span>}
                    </div>
                    <div className="sp-card-stat">
                      <span className="sp-card-stat-label">Rank</span>
                      {canViewMarks
                        ? <RankValue rank={metric?.rank} compact />
                        : <span className="sp-restricted">—</span>}
                    </div>
                  </div>
                  <div className="sp-card-foot">
                    <RiskBadge riskLevel={student.riskLevel} />
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => openQuickView(student)}>
                      View profile
                      <Icon name="chevronRight" size={13} />
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {hasStudents && (
          <div className="sp-pagination">
            <div className="sp-range">
              Showing <strong>{from}–{to}</strong> of <strong>{total}</strong> students
            </div>
            <div className="sp-page-controls">
              <label className="sp-page-size">
                <span>Rows</span>
                <select
                  value={pageSize}
                  onChange={(event) => { setPageSize(Number(event.target.value)); setPage(1); }}
                  aria-label="Students per page"
                >
                  {PAGE_SIZES.map((size) => <option value={size} key={size}>{size}</option>)}
                </select>
              </label>
              <button
                type="button"
                className="sp-page-button"
                onClick={() => setPage(1)}
                disabled={page <= 1}
                aria-label="First page"
                title="First page"
              >
                <Icon name="chevronsLeft" size={15} />
              </button>
              <button
                type="button"
                className="sp-page-button"
                onClick={() => setPage((current) => Math.max(1, current - 1))}
                disabled={page <= 1}
                aria-label="Previous page"
                title="Previous page"
              >
                <Icon name="chevronLeft" size={15} />
              </button>
              <span className="sp-page-status" aria-live="polite">Page {page} of {pages}</span>
              <button
                type="button"
                className="sp-page-button"
                onClick={() => setPage((current) => Math.min(pages, current + 1))}
                disabled={page >= pages}
                aria-label="Next page"
                title="Next page"
              >
                <Icon name="chevronRight" size={15} />
              </button>
              <button
                type="button"
                className="sp-page-button"
                onClick={() => setPage(pages)}
                disabled={page >= pages}
                aria-label="Last page"
                title="Last page"
              >
                <Icon name="chevronsRight" size={15} />
              </button>
            </div>
          </div>
        )}
      </section>

      <StudentQuickView
        student={quickView}
        metric={quickView ? metricFor(quickView) : null}
        base={base}
        canEdit={canEdit}
        canViewMarks={canViewMarks}
        canDiscipline={canDiscipline}
        onClose={() => setQuickView(null)}
        onCopyId={copyStudentId}
      />

      <StudentAbsenceDrawer
        student={absenceStudent}
        onClose={() => setAbsenceStudent(null)}
      />

      <Modal
        open={Boolean(suspendTarget)}
        onClose={() => { if (!suspendBusy) setSuspendTarget(null); }}
        title="Suspend student"
        zIndex={1100}
        footer={(
          <>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSuspendTarget(null)} disabled={suspendBusy}>
              Cancel
            </button>
            <button type="button" className="btn btn-danger btn-sm" onClick={handleSuspend} disabled={suspendBusy || !suspendReason.trim()}>
              {suspendBusy ? 'Suspending…' : 'Confirm suspension'}
            </button>
          </>
        )}
      >
        {suspendTarget && (
          <div className="sp-dialog">
            <p className="sp-dialog-lead">
              Suspend <strong>{fullName(suspendTarget)}</strong> <span className="sp-mono">({studentIdOf(suspendTarget)})</span>?
            </p>
            <p className="sp-dialog-note">
              Suspension blocks portal access and moves the student out of the active roster. Academic and enrollment history are kept, and a director can restore access later.
            </p>
            <label className="lb" htmlFor="suspend-reason">Reason</label>
            <textarea
              id="suspend-reason"
              rows={3}
              value={suspendReason}
              onChange={(event) => setSuspendReason(event.target.value)}
              placeholder="Why is this student being suspended?"
            />
            {suspendError && <div className="error-text" role="alert">{suspendError}</div>}
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(lifecycleTarget)}
        onClose={() => { if (!lifecycleBusy) setLifecycleTarget(null); }}
        title={lifecycleCopy ? lifecycleCopy.title : 'Change enrollment'}
        zIndex={1100}
        footer={(
          <>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLifecycleTarget(null)} disabled={lifecycleBusy}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={handleLifecycle} disabled={lifecycleBusy}>
              {lifecycleBusy ? 'Saving…' : (lifecycleCopy ? lifecycleCopy.confirm : 'Confirm')}
            </button>
          </>
        )}
      >
        {lifecycleTarget && lifecycleCopy && (
          <div className="sp-dialog">
            <p className="sp-dialog-lead">
              {fullName(lifecycleTarget.student)} <span className="sp-mono">({studentIdOf(lifecycleTarget.student)})</span>
            </p>
            <p className="sp-dialog-note">{lifecycleCopy.description}</p>
            {lifecycleTarget.action === 'transfer' && (
              <div>
                <label className="lb" htmlFor="transfer-destination">Destination school</label>
                <input
                  id="transfer-destination"
                  value={lifecycleForm.transferredTo}
                  onChange={(event) => setLifecycleForm((form) => ({ ...form, transferredTo: event.target.value }))}
                  placeholder="Destination school name"
                />
              </div>
            )}
            {lifecycleTarget.action !== 'restore' && (
              <div>
                <label className="lb" htmlFor="lifecycle-reason">Reason</label>
                <textarea
                  id="lifecycle-reason"
                  rows={2}
                  value={lifecycleForm.reason}
                  onChange={(event) => setLifecycleForm((form) => ({ ...form, reason: event.target.value }))}
                  placeholder="Reason for this change"
                />
              </div>
            )}
            {lifecycleTarget.action !== 'restore' && (
              <div>
                <label className="lb" htmlFor="lifecycle-notes">Notes (optional)</label>
                <input
                  id="lifecycle-notes"
                  value={lifecycleForm.notes}
                  onChange={(event) => setLifecycleForm((form) => ({ ...form, notes: event.target.value }))}
                  placeholder="Additional notes"
                />
              </div>
            )}
            {lifecycleError && <div className="error-text" role="alert">{lifecycleError}</div>}
          </div>
        )}
      </Modal>

      <Modal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        title="Import students"
        maxWidth={620}
        zIndex={1100}
        footer={(
          <>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setImportOpen(false)}>Close</button>
            <button type="button" className="btn btn-primary btn-sm" onClick={handleImport} disabled={importing || !importForm.file || !registrationOpen}>
              {importing ? 'Importing…' : 'Import CSV'}
            </button>
          </>
        )}
      >
        <form onSubmit={handleImport} className="sp-import">
          <p className="sp-dialog-note">
            The roster CSV exported from your school imports unchanged. Existing student IDs update the matching record; new IDs create a student. Rows that fail are reported and skipped.
          </p>
          {!registrationOpen && (
            <div className="error-text" role="alert">
              No current academic year is configured. Student registration is temporarily unavailable. Please contact the Academics team to create and activate an academic year.
            </div>
          )}
          {registrationOpen && (
            <p className="sp-dialog-note">
              New students in this file are assigned to <strong>{currentYear.name}</strong>. A row that names a different academic year is rejected.
            </p>
          )}
          <div>
            <label className="lb" htmlFor="student-import-file">CSV file</label>
            <input
              id="student-import-file"
              type="file"
              accept=".csv,.txt"
              onChange={(event) => setImportForm((form) => ({ ...form, file: event.target.files[0] || null }))}
            />
          </div>
          <div className="sp-import-grid">
            <div>
              <label className="lb" htmlFor="import-grade">Fallback grade</label>
              <select id="import-grade" value={importForm.grade} onChange={(event) => setImportForm((form) => ({ ...form, grade: event.target.value }))}>
                <option value="">Use row value</option>
                {[7, 8, 9, 10, 11, 12].map((grade) => <option value={grade} key={grade}>Grade {grade}</option>)}
              </select>
            </div>
            <div>
              <label className="lb" htmlFor="import-section">Fallback section</label>
              <input id="import-section" value={importForm.section} onChange={(event) => setImportForm((form) => ({ ...form, section: event.target.value }))} />
            </div>
            <div>
              <label className="lb" htmlFor="import-stream">Fallback stream</label>
              <select id="import-stream" value={importForm.stream} onChange={(event) => setImportForm((form) => ({ ...form, stream: event.target.value }))}>
                <option value="">Use row value / not required</option>
                <option value="Social Science">Social Science</option>
                <option value="Natural Science">Natural Science</option>
              </select>
            </div>
          </div>
          <details className="sp-import-help">
            <summary>Expected columns</summary>
            <p>
              studentId (or Student ID), firstName (First), lastName (Last), sex, age, phone, email, faydaId,
              grade, section, stream, academicYear (Acad Year), guardianName, guardianPhone, guardianEmail.
              Blank grade, section or stream cells use the fallback values above.
            </p>
          </details>
          {importError && <div className="error-text" role="alert">{importError}</div>}
          {importResult && (
            <div className="sp-import-result" role="status">
              <div className="sp-import-tags">
                <span className="sp-import-tag is-good">Added {importResult.imported || 0}</span>
                <span className="sp-import-tag is-good">Updated {importResult.updated || 0}</span>
                <span className={`sp-import-tag${importResult.failed ? ' is-bad' : ''}`}>Failed {importResult.failed || 0}</span>
              </div>
              {importResult.errors && importResult.errors.length > 0 && (
                <ul className="sp-import-errors">
                  {importResult.errors.map((error, index) => (
                    <li key={index}>Row {error.row}: {error.message}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </form>
      </Modal>

      {notice && (
        <div className={`sp-toast sp-toast-${notice.kind}`} role="status" aria-live="polite">
          <Icon name={notice.kind === 'success' ? 'checkCircle' : notice.kind === 'error' ? 'alertCircle' : 'info'} size={17} />
          <span>{notice.message}</span>
          <button type="button" className="sp-toast-close" onClick={() => setNotice(null)} aria-label="Dismiss notification">
            <Icon name="x" size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
