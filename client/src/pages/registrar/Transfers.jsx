import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import api from '../../api';
import { useAuth } from '../../context/AuthContext';
import Icon from '../../components/Icon';
import TransferActionDialog from '../../components/transfers/TransferActionDialog';
import TransferDetailsDrawer from '../../components/transfers/TransferDetailsDrawer';
import TransferFilters from '../../components/transfers/TransferFilters';
import TransferOverviewCards from '../../components/transfers/TransferOverviewCards';
import TransferRegister from '../../components/transfers/TransferRegister';
import TransferReportPanel from '../../components/transfers/TransferReportPanel';
import TransferRequestDrawer from '../../components/transfers/TransferRequestDrawer';
import TransferWorkflow from '../../components/transfers/TransferWorkflow';
import {
  STATUS_META, formatDate, otherSchoolName
} from '../../components/transfers/transferUtils';
import { usePortalBase, useRoleFlags } from '../../utils/portal';
import '../pages.css';
import './Transfers.css';

const DEFAULT_FILTERS = {
  search: '',
  status: '',
  direction: '',
  destinationSchoolId: '',
  grade: '',
  section: '',
  reason: '',
  initiatedBy: '',
  year: '',
  from: '',
  to: '',
  attention: '',
  sort: 'recent',
  dir: 'desc',
  page: 1,
  limit: 15
};

const AWAITING_GROUP = 'released,info_requested,failed';

const CARD_FILTERS = {
  total: { status: '', direction: '', attention: '' },
  awaitingDirector: { status: 'pending', direction: 'outgoing', attention: '' },
  awaitingReceiving: { status: AWAITING_GROUP, direction: '', attention: '' },
  completed: { status: 'approved', direction: '', attention: '' },
  actionRequired: { status: '', direction: '', attention: '1' },
  rejected: { status: 'rejected', direction: '', attention: '' },
  declined: { status: 'declined', direction: '', attention: '' },
  cancelled: { status: 'cancelled', direction: '', attention: '' }
};

const SORT_OPTIONS = [
  { value: 'recent', label: 'Most recent' },
  { value: 'oldest', label: 'Oldest first' },
  { value: 'student', label: 'Student name' },
  { value: 'destination', label: 'Destination school' },
  { value: 'effective', label: 'Effective date' },
  { value: 'updated', label: 'Last updated' },
  { value: 'status', label: 'Current status' }
];

function statusChipLabel(value) {
  if (value === AWAITING_GROUP) return 'Awaiting receiving school (all)';
  return String(value).split(',').map((status) => STATUS_META[status]?.label || status).join(', ');
}

function cleanParams(filters) {
  const params = {};
  for (const [key, value] of Object.entries(filters)) {
    if (value !== '' && value !== null && value !== undefined) params[key] = value;
  }
  return params;
}

export default function Transfers() {
  const { session } = useAuth();
  const { isDirector: directorRole, isRegistrar: registrarRole, viewAs } = useRoleFlags();
  const portalBase = usePortalBase();
  const [searchParams, setSearchParams] = useSearchParams();
  const readOnly = !!viewAs;
  const isDirector = directorRole && !readOnly;
  const isRegistrar = registrarRole && !readOnly;
  // A director inspecting the registrar workspace may read the register, but
  // every write action stays hidden in this mirror view.
  const canManage = directorRole || registrarRole;
  const canCreate = !readOnly && canManage && (isDirector || isRegistrar);

  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const metaLoaded = useRef(false);
  const detailSeq = useRef(0);
  const overviewSeq = useRef(0);
  const [meta, setMeta] = useState({ reasons: [], destinations: [], grades: [], sections: [], years: [] });
  const [register, setRegister] = useState({ transfers: [], schools: [], total: 0, page: 1, pages: 1, limit: 15 });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [reloadToken, setReloadToken] = useState(0);
  const requestSeq = useRef(0);

  const [overview, setOverview] = useState(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [overviewError, setOverviewError] = useState('');
  const [activeCard, setActiveCard] = useState('');

  const [requestOpen, setRequestOpen] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailId, setDetailId] = useState('');
  const [detailData, setDetailData] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [action, setAction] = useState(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [reportOpen, setReportOpen] = useState(false);
  const [notice, setNotice] = useState(null);
  const noticeTimer = useRef(null);

  const showNotice = useCallback((kind, message) => {
    setNotice({ kind, message });
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 6000);
  }, []);

  useEffect(() => () => {
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
  }, []);

  // Search is debounced; everything else is applied immediately.
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(searchInput.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    setFilters((current) => current.search === debouncedSearch
      ? current
      : { ...current, search: debouncedSearch, page: 1 });
  }, [debouncedSearch]);

  const loadOverview = useCallback(async () => {
    if (!canManage) return;
    const seq = overviewSeq.current + 1;
    overviewSeq.current = seq;
    setOverviewLoading(true);
    setOverviewError('');
    try {
      const response = await api.get('/transfer/overview');
      if (overviewSeq.current !== seq) return;
      setOverview(response.data || null);
    } catch (err) {
      if (overviewSeq.current !== seq) return;
      setOverviewError(err.response?.data?.error || 'The transfer summary could not be loaded.');
    } finally {
      if (overviewSeq.current === seq) setOverviewLoading(false);
    }
  }, [canManage]);

  useEffect(() => { loadOverview(); }, [loadOverview]);

  useEffect(() => {
    if (!canManage) return undefined;
    const seq = requestSeq.current + 1;
    requestSeq.current = seq;
    const params = cleanParams({ ...filters, page: filters.page, limit: filters.limit });
    if (!params.limit) params.limit = filters.limit;
    if (!params.page) params.page = filters.page;
    if (!metaLoaded.current) params.meta = 1;
    const firstLoad = !metaLoaded.current && register.transfers.length === 0;
    if (firstLoad) setLoading(true);
    else setRefreshing(true);
    setError('');

    api.get('/transfer/all', { params })
      .then((response) => {
        if (requestSeq.current !== seq) return;
        const data = response.data || {};
        setRegister({
          transfers: data.transfers || [],
          schools: data.schools || [],
          total: data.total ?? (data.transfers || []).length,
          page: data.page ?? 1,
          pages: data.pages ?? 1,
          limit: data.limit ?? filters.limit
        });
        if (data.reasons || data.destinations) {
          setMeta({
            reasons: data.reasons || [],
            destinations: data.destinations || [],
            grades: data.grades || [],
            sections: data.sections || [],
            years: data.years || []
          });
          metaLoaded.current = true;
        }
      })
      .catch((err) => {
        if (requestSeq.current !== seq) return;
        setError(err.response?.data?.error || 'The transfer register could not be loaded.');
      })
      .finally(() => {
        if (requestSeq.current !== seq) return;
        setLoading(false);
        setRefreshing(false);
      });
    return () => { /* stale responses are ignored by sequence */ };
    // register.transfers is intentionally not a dependency: it would refetch on
    // every response.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters, reloadToken, canManage]);

  const updateFilter = (key, value) => {
    setActiveCard('');
    setFilters((current) => ({ ...current, [key]: value, page: 1 }));
  };

  const resetFilters = () => {
    setFilters({ ...DEFAULT_FILTERS, limit: filters.limit });
    setSearchInput('');
    setDebouncedSearch('');
    setActiveCard('');
  };

  const removeChip = (key) => {
    if (key === 'attention') {
      setFilters((current) => ({ ...current, attention: '', page: 1 }));
      setActiveCard('');
      return;
    }
    if (key === 'from' || key === 'to') {
      setFilters((current) => ({ ...current, [key]: '', page: 1 }));
      return;
    }
    setFilters((current) => ({ ...current, [key]: '', page: 1 }));
    if (key === 'status' || key === 'direction') setActiveCard('');
  };

  const selectCard = (key) => {
    const patch = CARD_FILTERS[key];
    if (!patch) return;
    if (key === 'total') {
      // "Total" means the whole register, not the previous filter plus a
      // cleared status, so it resets every narrowing control.
      setActiveCard(activeCard === key ? '' : key);
      setFilters((current) => ({ ...DEFAULT_FILTERS, limit: current.limit }));
      setSearchInput('');
      setDebouncedSearch('');
      return;
    }
    if (activeCard === key) {
      setActiveCard('');
      setFilters((current) => ({ ...current, status: '', direction: '', attention: '', page: 1 }));
      return;
    }
    setActiveCard(key);
    setFilters((current) => ({ ...current, ...patch, page: 1 }));
  };

  const hasFilters = !!(
    filters.search || filters.status || filters.direction || filters.destinationSchoolId
    || filters.grade || filters.section || filters.reason || filters.initiatedBy
    || filters.year || filters.from || filters.to || filters.attention
  );

  const chips = useMemo(() => {
    const list = [];
    if (filters.attention) list.push({ key: 'attention', label: 'Needs action' });
    if (filters.status) list.push({ key: 'status', label: `Status: ${statusChipLabel(filters.status)}` });
    if (filters.direction) list.push({ key: 'direction', label: filters.direction === 'outgoing' ? 'Outgoing' : 'Incoming' });
    if (filters.destinationSchoolId) {
      const school = meta.destinations.find((s) => String(s._id) === String(filters.destinationSchoolId));
      list.push({ key: 'destinationSchoolId', label: `Destination: ${school?.name || 'Selected school'}` });
    }
    if (filters.grade) list.push({ key: 'grade', label: `Grade ${filters.grade}` });
    if (filters.section) list.push({ key: 'section', label: `Section ${filters.section}` });
    if (filters.reason) {
      const reason = meta.reasons.find((r) => r.value === filters.reason);
      list.push({ key: 'reason', label: `Reason: ${reason?.label || filters.reason}` });
    }
    if (filters.initiatedBy) list.push({ key: 'initiatedBy', label: `Initiated by ${filters.initiatedBy}` });
    if (filters.year) list.push({ key: 'year', label: `Request year ${filters.year}` });
    if (filters.from) list.push({ key: 'from', label: `Requested from ${formatDate(filters.from)}` });
    if (filters.to) list.push({ key: 'to', label: `Requested to ${formatDate(filters.to)}` });
    return list;
  }, [filters, meta]);

  const openDetail = useCallback(async (transferOrId) => {
    const id = typeof transferOrId === 'string' ? transferOrId : transferOrId?._id;
    if (!id) return;
    const seq = detailSeq.current + 1;
    detailSeq.current = seq;
    setDetailId(String(id));
    setDetailOpen(true);
    setDetailLoading(true);
    setDetailError('');
    setDetailData(null);
    try {
      const response = await api.get(`/transfer/${id}`);
      if (detailSeq.current !== seq) return;
      setDetailData(response.data || null);
    } catch (err) {
      if (detailSeq.current !== seq) return;
      setDetailError(err.response?.data?.error || 'The transfer details could not be loaded.');
    } finally {
      if (detailSeq.current === seq) setDetailLoading(false);
    }
  }, []);

  const closeDetail = () => {
    detailSeq.current += 1;
    setDetailOpen(false);
    setDetailId('');
    setDetailData(null);
    setDetailError('');
    if (searchParams.get('transfer')) {
      const next = new URLSearchParams(searchParams);
      next.delete('transfer');
      setSearchParams(next, { replace: true });
    }
  };

  const transferParam = searchParams.get('transfer');
  useEffect(() => {
    if (transferParam && canManage) openDetail(transferParam);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transferParam, canManage]);

  const reloadAll = useCallback(() => {
    setReloadToken((token) => token + 1);
    loadOverview();
  }, [loadOverview]);

  const refreshDetail = useCallback(() => {
    if (detailId) openDetail(detailId);
  }, [detailId, openDetail]);

  const openAction = (kind, transfer) => {
    setAction({ kind, transfer, otherSchoolName: otherSchoolName(transfer, session?.school_id, register.schools) });
    setActionError('');
  };

  const successMessage = (kind, response) => {
    const status = response?.data?.transfer?.status;
    switch (kind) {
      case 'release': return 'Student released. The receiving school must still accept before the move is complete.';
      case 'reject': return 'Request rejected. The student remains enrolled at the origin.';
      case 'accept': return status === 'approved'
        ? 'Transfer completed. The receiving enrollment was updated.'
        : 'Acceptance was recorded, but the enrollment update did not complete. The transfer shows Processing Failed.';
      case 'decline': return 'Transfer declined. The student remains enrolled at the origin.';
      case 'cancel': return 'Transfer cancelled. The record and its history are preserved.';
      case 'requestInfo': return 'Information request sent. The transfer remains active.';
      case 'respondInfo': return 'Information provided. The transfer returned to the receiving school’s queue.';
      case 'retry': return status === 'approved' ? 'Enrollment retry succeeded. The transfer is complete.' : 'Retry attempted. Review the transfer state.';
      default: return 'Transfer updated.';
    }
  };

  const confirmAction = async ({ notes, reason }) => {
    if (!action || actionBusy) return;
    const { kind, transfer } = action;
    setActionBusy(true);
    setActionError('');
    const id = transfer?._id;
    const note = String(notes || '').trim();
    try {
      let response;
      if (kind === 'release' || kind === 'reject') {
        response = await api.post(`/transfer/${id}/decision`, {
          decision: kind === 'release' ? 'approved' : 'rejected',
          notes: note
        });
      } else if (kind === 'accept' || kind === 'decline') {
        response = await api.post(`/transfer/${id}/accept`, {
          decision: kind === 'accept' ? 'accepted' : 'declined',
          notes: note
        });
      } else if (kind === 'cancel') {
        response = await api.post(`/transfer/${id}/cancel`, { reason: reason || note });
      } else if (kind === 'requestInfo') {
        response = await api.post(`/transfer/${id}/request-info`, { notes: note });
      } else if (kind === 'respondInfo') {
        response = await api.post(`/transfer/${id}/respond-info`, { notes: note });
      } else if (kind === 'retry') {
        response = await api.post(`/transfer/${id}/retry`);
      } else {
        throw new Error('Unknown action');
      }
      setAction(null);
      showNotice('success', successMessage(kind, response));
      reloadAll();
      if (detailOpen && String(detailId) === String(id)) refreshDetail();
    } catch (err) {
      const data = err.response?.data || {};
      const uncertain = kind === 'accept' || kind === 'retry';
      if (data.code === 'processing_failed' || data.code === 'processing') {
        setAction(null);
        showNotice(
          'error',
          `${data.error || 'The transfer could not be processed.'} The latest server state is being shown; do not repeat the operation until you have reviewed it.`
        );
        reloadAll();
        if (detailOpen && String(detailId) === String(id)) refreshDetail();
      } else if (uncertain && err.response) {
        // The operation may have reached the server before the response was
        // lost. Close the dialog and show the authoritative state instead of
        // inviting an immediate duplicate retry.
        setAction(null);
        showNotice('error', `${data.error || 'The outcome is uncertain.'} The latest transfer state has been reloaded.`);
        reloadAll();
        if (detailOpen && String(detailId) === String(id)) refreshDetail();
      } else {
        setActionError(data.error || 'The action could not be completed.');
      }
    } finally {
      setActionBusy(false);
    }
  };

  const uploadDocument = async (file, category) => {
    if (!detailId) return;
    const extension = String(file.name || '').split('.').pop().toLowerCase();
    if (!['pdf', 'jpg', 'jpeg', 'png', 'webp', 'doc', 'docx'].includes(extension)) {
      throw new Error('Use a PDF, JPG, PNG, WEBP, DOC or DOCX file.');
    }
    if (file.size > 10 * 1024 * 1024) throw new Error('The document is larger than 10 MB.');
    const form = new FormData();
    form.append('category', category);
    form.append('file', file);
    await api.post(`/transfer/${detailId}/documents`, form, {
      headers: { 'Content-Type': 'multipart/form-data' }
    });
    showNotice('success', 'Document uploaded.');
    refreshDetail();
  };

  const deleteDocument = async (doc) => {
    if (!detailId) return;
    if (!window.confirm(`Remove “${doc.fileName}”? The removal is recorded in the timeline.`)) return;
    try {
      await api.delete(`/transfer/${detailId}/documents/${doc._id}`);
      showNotice('success', 'Document removed.');
      refreshDetail();
    } catch (err) {
      showNotice('error', err.response?.data?.error || 'The document could not be removed.');
    }
  };

  const downloadDocument = async (doc) => {
    if (!detailId) return;
    try {
      const response = await api.get(`/transfer/${detailId}/documents/${doc._id}/download`, {
        responseType: 'blob'
      });
      const url = URL.createObjectURL(response.data);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = doc.fileName || 'transfer-document';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      showNotice('error', err.response?.data?.error || 'The document could not be downloaded.');
    }
  };

  const exportRegister = async (overrides = {}) => {
    try {
      const params = cleanParams({
        ...filters,
        ...overrides,
        page: undefined,
        limit: undefined
      });
      const response = await api.get('/transfer/export.csv', { params, responseType: 'blob' });
      const url = URL.createObjectURL(response.data);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `transfer-register-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      if (response.headers?.['x-transfer-export-truncated'] === '1') {
        showNotice(
          'warning',
          'Export limited to the first 5,000 matching records. Narrow the filters to download a complete report.'
        );
      } else {
        showNotice('success', 'Transfer report exported.');
      }
    } catch (err) {
      showNotice('error', err.response?.data?.error || 'The transfer report could not be exported.');
    }
  };

  const onCreated = (payload = {}) => {
    if (payload.bulk) {
      const created = payload.created || [];
      const duplicates = payload.duplicates || [];
      const skipped = payload.skipped || [];
      const uploadFailures = payload.uploadFailures || 0;
      if (created.length || duplicates.length) reloadAll();
      const parts = [];
      if (created.length) parts.push(`${created.length} transfer request${created.length === 1 ? '' : 's'} created`);
      if (duplicates.length) parts.push(`${duplicates.length} already existed`);
      if (skipped.length) parts.push(`${skipped.length} skipped`);
      if (!created.length && !duplicates.length) {
        const firstSkip = skipped[0];
        const message = firstSkip
          ? `No transfer requests were created. ${firstSkip.name || firstSkip.studentId}: ${firstSkip.reason}`
          : 'No transfer requests were created.';
        showNotice('error', message);
        return;
      }
      let message = `${parts.join(' · ')}.`;
      if (skipped.length || uploadFailures) {
        if (uploadFailures) message += ` ${uploadFailures} document${uploadFailures === 1 ? '' : 's'} failed to upload.`;
        if (skipped.length) message += ' Review the skipped list before trying them again.';
        showNotice('warning', message);
      } else {
        message += isDirector
          ? ' Released to the receiving school.'
          : ' Submitted for director review.';
        showNotice('success', message);
      }
      return;
    }
    setRequestOpen(false);
    const { transfer, uploadFailures, duplicate } = payload;
    const message = duplicate
      ? 'This request already existed; the existing transfer was opened instead of creating a duplicate.'
      : isDirector
        ? 'Transfer released. The receiving school must still accept before the student moves.'
        : 'Transfer request submitted for director review. The student has not been released.';
    showNotice(uploadFailures ? 'warning' : 'success', `${message}${uploadFailures ? ` ${uploadFailures} document(s) could not be uploaded.` : ''}`);
    reloadAll();
    if (transfer?._id) openDetail(transfer._id);
  };

  const onSort = (field) => {
    if (field === 'recent') {
      setFilters((current) => {
        const next = current.sort === 'recent' ? 'oldest' : 'recent';
        return {
          ...current,
          sort: next,
          dir: next === 'oldest' ? 'asc' : 'desc',
          page: 1
        };
      });
      return;
    }
    setFilters((current) => ({
      ...current,
      sort: field,
      dir: current.sort === field && current.dir === 'asc' ? 'desc' : 'asc',
      page: 1
    }));
  };

  const changeSort = (value) => {
    const defaults = {
      recent: 'desc', oldest: 'asc', student: 'asc', destination: 'asc',
      effective: 'asc', updated: 'desc', status: 'asc'
    };
    setFilters((current) => ({ ...current, sort: value, dir: defaults[value] || 'asc', page: 1 }));
  };

  if (!canManage) {
    return (
      <div className="page fade-in">
        <div className="empty" style={{ paddingTop: 80 }}>
          <div style={{ fontSize: 44, marginBottom: 14 }}>🔒</div>
          <div style={{ fontSize: 18, fontWeight: 600, marginBottom: 8 }}>Student Transfers</div>
          <div className="text-muted">Only the registrar and the director can manage student transfers.</div>
        </div>
      </div>
    );
  }

  const overviewStats = overview ? {
    ...overview,
    total: overview.total,
    actionRequired: overview.actionRequired
  } : null;

  return (
    <div className="page fade-in tf-page">
      <header className="tf-hero">
        <div className="tf-hero-top">
          <nav className="tf-breadcrumb" aria-label="Breadcrumb">
            <span>Dashboard</span>
            <Icon name="chevronRight" size={12} />
            <span aria-current="page">Student Transfers</span>
          </nav>
          <span className="tf-eyebrow"><Icon name="sparkles" size={12} /> Enrollment operations</span>
        </div>

        <div className="tf-hero-main">
          <div className="tf-hero-copy">
            <h1>Student Transfers</h1>
            <p>Manage student transfers between schools, coordinate approvals, and maintain a complete record of student movement.</p>
            <div className="tf-hero-meta">
              <span><Icon name="users" size={13} /> Single or bulk requests</span>
              <span><Icon name="shield" size={13} /> Director release + receiving acceptance</span>
              <span><Icon name="history" size={13} /> Full audit trail</span>
            </div>
            {readOnly && (
              <p className="tf-readonly-note">
                <Icon name="eye" size={14} />
                You are viewing the registrar workspace. Transfer actions are read-only here.
              </p>
            )}
          </div>

          <div className="tf-hero-actions">
            {canCreate && (
              <button type="button" className="btn btn-primary" onClick={() => setRequestOpen(true)}>
                <Icon name="plus" size={15} /> New Transfer
              </button>
            )}
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => {
                resetFilters();
                document.getElementById('tf-register')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }}
            >
              <Icon name="history" size={15} /> View Transfer History
            </button>
            <button type="button" className="btn btn-outline" onClick={() => exportRegister()}>
              <Icon name="download" size={15} /> Export Transfer Report
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setReportOpen(true)}>
              <Icon name="trend" size={15} /> Reports
            </button>
          </div>
        </div>
      </header>

      {overviewError && (
        <div className="tf-banner tf-banner-error" role="alert">
          <Icon name="alertCircle" size={16} />
          <span>{overviewError}</span>
          <button type="button" className="tf-link-btn" onClick={loadOverview}>Try again</button>
        </div>
      )}

      <TransferOverviewCards
        stats={overviewStats}
        loading={overviewLoading}
        activeCard={activeCard}
        onSelect={selectCard}
        actionLabel={overview?.actionLabel || 'Needs action'}
      />

      <section className="tf-lifecycle" aria-labelledby="tf-lifecycle-title">
        <div className="tf-section-head">
          <div>
            <h2 id="tf-lifecycle-title">How a transfer moves</h2>
            <p>Release and acceptance are separate decisions. The student only moves when the receiving school accepts.</p>
          </div>
        </div>
        <TransferWorkflow />
      </section>

      <div id="tf-register" className="tf-register-wrap">
        <div className="tf-toolbar">
          <label className="tf-search tf-toolbar-search">
            <Icon name="search" size={16} />
            <span className="tf-sr-only">Search transfers</span>
            <input
              type="search"
              value={searchInput}
              onChange={(event) => { setActiveCard(''); setSearchInput(event.target.value); }}
              placeholder="Search student, ID, reference or destination school…"
            />
            {searchInput && (
              <button type="button" className="tf-search-clear" onClick={() => setSearchInput('')} aria-label="Clear search">
                <Icon name="x" size={13} />
              </button>
            )}
          </label>
          <div className="tf-toolbar-controls">
            <label className="tf-sort-select">
              <span>Sort</span>
              <select value={filters.sort} onChange={(event) => changeSort(event.target.value)} aria-label="Sort transfers">
                {SORT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="tf-icon-btn tf-refresh"
              onClick={reloadAll}
              aria-label="Refresh transfers"
              title="Refresh"
            >
              <Icon name="refresh" size={16} />
            </button>
            {refreshing && <span className="tf-updating" role="status">Updating…</span>}
          </div>
        </div>

        <TransferFilters
          open={filtersOpen}
          onToggle={() => setFiltersOpen((value) => !value)}
          filters={filters}
          meta={meta}
          onChange={updateFilter}
          onReset={resetFilters}
          chips={chips}
          onRemoveChip={removeChip}
        />

        <TransferRegister
          transfers={register.transfers}
          schools={register.schools}
          loading={loading}
          error={error}
          total={register.total}
          page={register.page}
          pages={register.pages}
          limit={register.limit}
          sort={filters.sort}
          sortDir={filters.dir}
          onSort={onSort}
          onPage={(page) => setFilters((current) => ({ ...current, page }))}
          onPageSize={(limit) => setFilters((current) => ({ ...current, limit, page: 1 }))}
          onOpen={openDetail}
          onNew={() => setRequestOpen(true)}
          onRetry={() => setReloadToken((token) => token + 1)}
          canCreate={canCreate}
          schoolId={session?.school_id}
          isDirector={isDirector}
          isRegistrar={isRegistrar}
          adminId={session?.admin_id}
          onAction={openAction}
          filtersActive={hasFilters}
          onClearFilters={resetFilters}
          directionFilter={filters.direction}
        />
      </div>

      <TransferRequestDrawer
        open={requestOpen}
        onClose={() => setRequestOpen(false)}
        onCreated={onCreated}
        destinations={meta.destinations}
        reasons={meta.reasons}
        isDirector={isDirector}
      />

      <TransferDetailsDrawer
        open={detailOpen}
        loading={detailLoading}
        error={detailError}
        data={detailData}
        onClose={closeDetail}
        onAction={openAction}
        onRetry={refreshDetail}
        onUploadDocument={uploadDocument}
        onDeleteDocument={deleteDocument}
        onDownloadDocument={downloadDocument}
        studentLinkBase={portalBase}
        busy={actionBusy}
        readOnly={readOnly}
      />

      <TransferActionDialog
        open={!!action}
        action={action}
        busy={actionBusy}
        error={actionError}
        onClose={() => { if (!actionBusy) { setAction(null); setActionError(''); } }}
        onConfirm={confirmAction}
      />

      <TransferReportPanel
        open={reportOpen}
        onClose={() => setReportOpen(false)}
        onExport={(reportFilters) => {
          setReportOpen(false);
          // The CSV must match the report view, not inherit hidden register
          // filters such as status or a search term.
          exportRegister({ ...DEFAULT_FILTERS, ...reportFilters });
        }}
      />

      {notice && (
        <div className={`tf-toast tf-toast-${notice.kind}`} role="status" aria-live="polite">
          <Icon
            name={notice.kind === 'success' ? 'checkCircle' : notice.kind === 'error' ? 'alertCircle' : 'info'}
            size={17}
          />
          <span>{notice.message}</span>
          <button type="button" className="tf-toast-close" onClick={() => setNotice(null)} aria-label="Dismiss notification">
            <Icon name="x" size={13} />
          </button>
        </div>
      )}
    </div>
  );
}
