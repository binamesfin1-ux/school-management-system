import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import api, { assetUrl } from '../../api';
import Modal from '../../components/ui/Modal';
import RowMenu from '../../components/ui/RowMenu';
import ReportCardDocument from '../../components/report/ReportCardDocument';
import '../pages.css';
import './reportCardsPremium.css';

// Report-card management centre (shared by the director and academics trees).
//
// The server owns every academic number: this page never averages, ranks or
// decides pass/fail. It generates class snapshots through the authoritative
// service, reviews the validation the service stored, writes the human
// comments, and moves cards through the publication gate. A published snapshot
// is never rewritten here — a regeneration that would change one parks a
// proposed correction that an authorised user must apply explicitly.

const EMPTY_TEMPLATE = {
  title: 'Official Academic Report',
  showLogo: true, showRank: true, showAttendance: true, showSubjects: true,
  showEes: true, showInsights: true, showComments: true, showSignatures: true,
  showProgression: true, showVerification: true,
  paperSize: 'a4', orientation: 'portrait', margin: 'normal',
  headerNote: '', footerNote: ''
};

const TEMPLATE_TOGGLES = [
  ['showLogo', 'School logo'],
  ['showRank', 'Class rank'],
  ['showAttendance', 'Attendance section'],
  ['showSubjects', 'Subject table'],
  ['showEes', 'Decisive column'],
  ['showInsights', 'Performance insights'],
  ['showComments', 'Comments'],
  ['showSignatures', 'Signature lines'],
  ['showProgression', 'Academic progression'],
  ['showVerification', 'Verification QR']
];

const PAGE_SIZES = [20, 50, 100];

function fmt(n, digits = 1) {
  return n === null || n === undefined || Number.isNaN(Number(n)) ? '—' : Number(n).toFixed(digits);
}

function fmtDate(value) {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString();
}

function fmtDateTime(value) {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString();
}

function initialsOf(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

// The single place that maps the two real backend states (draft / published)
// plus the workspace signals into the labels the page shows. Nothing here
// invents a lifecycle the server does not have.
function statusOf(card) {
  if (!card || card.missing || card.status === 'not_generated') {
    return { key: 'not_generated', label: 'Not generated', tone: 'gray', hint: 'No report card exists for this student in the selected academic year.' };
  }
  if (card.status === 'published') {
    return { key: 'published', label: 'Published', tone: 'green', hint: 'Visible in the student and family portals.' };
  }
  const blocking = (card.validation && card.validation.blocking) || [];
  const issues = (card.validation && card.validation.issues) || [];
  if (card.publishedAt) {
    return { key: 'unpublished', label: 'Unpublished', tone: 'slate', hint: 'Previously published, now withdrawn from family view. The snapshot is preserved.' };
  }
  if (card.pendingSnapshotAt || blocking.length) {
    return { key: 'needs_review', label: 'Needs review', tone: 'red', hint: blocking[0] || 'A proposed correction is waiting for review.' };
  }
  if (issues.length) {
    return { key: 'needs_review', label: 'Needs review', tone: 'amber', hint: issues[0] };
  }
  const complete = !card.validation || card.validation.complete !== false;
  if (complete) {
    return { key: 'ready', label: 'Ready to publish', tone: 'blue', hint: 'The draft passed the configured checks and can be published.' };
  }
  return { key: 'draft', label: 'Draft', tone: 'gray', hint: 'The draft is incomplete but has no recorded blocking error.' };
}

function useDebounced(value, delay = 300) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(t);
  }, [value, delay]);
  return debounced;
}

function StatusBadge({ card }) {
  const s = statusOf(card);
  return (
    <span className={`rc-badge rc-badge-${s.tone}`} title={s.hint}>
      <span className="rc-badge__dot" aria-hidden="true" />
      {s.label}
    </span>
  );
}

function StatCard({ label, value, detail, tone = '' }) {
  return (
    <div className={`rc-stat rc-stat--${tone || 'plain'}`}>
      <div className="rc-stat__label">{label}</div>
      <div className="rc-stat__value">{value === null || value === undefined ? '—' : value}</div>
      {detail && <div className="rc-stat__detail">{detail}</div>}
    </div>
  );
}

export default function ReportCards() {
  const { session } = useAuth();
  const location = useLocation();
  const role = session?.role || '';
  // The director browsing the academics workspace is read-only there — that
  // workspace's own rule, not the server's. In their own /admin tree they can
  // generate and publish, as can the academic coordinator anywhere.
  const inAcademicsWs = location.pathname.startsWith('/academics');
  const canManage = ['admin', 'director', 'academics'].includes(role) && !(role === 'admin' && inAcademicsWs);

  const [classes, setClasses] = useState({ grades: [], academicYears: [], hasBlankYear: false, currentAcademicYear: '' });
  const [filters, setFilters] = useState({ grade: '', section: '', academicYear: '', status: '', q: '' });
  const debouncedQ = useDebounced(filters.q);
  const [cards, setCards] = useState([]);
  const [overview, setOverview] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState(null);
  const [busy, setBusy] = useState('');

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const [viewing, setViewing] = useState(null);
  const [editing, setEditing] = useState(null);
  const [comments, setComments] = useState({ classTeacherComment: '', principalComment: '', extracurricular: '', awards: '' });
  const [subjectComments, setSubjectComments] = useState([]);
  const [commentsDirty, setCommentsDirty] = useState(false);

  const [template, setTemplate] = useState(EMPTY_TEMPLATE);
  const [savedTemplate, setSavedTemplate] = useState(null);
  const [showSettings, setShowSettings] = useState(false);
  const [settingsPreview, setSettingsPreview] = useState(null);

  const [requests, setRequests] = useState([]);
  const [canApprovePrints, setCanApprovePrints] = useState(false);
  const [showRequests, setShowRequests] = useState(false);
  const [requestsLoading, setRequestsLoading] = useState(false);
  const [reqFilter, setReqFilter] = useState({ status: '', q: '' });

  const [wizard, setWizard] = useState(null);
  const [publishDialog, setPublishDialog] = useState(null);
  const [revisions, setRevisions] = useState(null);
  const [issuesFor, setIssuesFor] = useState(null);

  const flash = (kind, text) => setToast({ kind, text, id: Date.now() });

  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), toast.kind === 'error' ? 9000 : 6000);
    return () => clearTimeout(t);
  }, [toast]);

  const dirtyTemplate = useMemo(() => {
    if (!savedTemplate) return false;
    return JSON.stringify(template) !== JSON.stringify(savedTemplate);
  }, [template, savedTemplate]);

  // Warn before leaving with unsaved print settings. Same contract as any
  // other unsaved form in the app.
  useEffect(() => {
    if (!dirtyTemplate) return undefined;
    const handler = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirtyTemplate]);

  // ---------- boot data ----------

  useEffect(() => {
    let cancelled = false;
    api.get('/report-cards/classes')
      .then(res => {
        if (cancelled) return;
        const data = res.data || {};
        setClasses({
          grades: data.grades || [],
          academicYears: data.academicYears || [],
          hasBlankYear: !!data.hasBlankYear,
          currentAcademicYear: data.currentAcademicYear || ''
        });
        setFilters(f => ({ ...f, academicYear: f.academicYear || data.currentAcademicYear || '' }));
      })
      .catch(() => {
        if (!cancelled) setError('Could not load the school’s classes and academic years.');
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    api.get('/report-cards/template')
      .then(res => {
        if (cancelled) return;
        const next = { ...EMPTY_TEMPLATE, ...(res.data.template || {}) };
        setTemplate(next);
        setSavedTemplate(next);
      })
      .catch(() => { /* settings are optional for reading the page */ });
    return () => { cancelled = true; };
  }, []);

  const loadRequests = useCallback(() => {
    setRequestsLoading(true);
    const params = {};
    if (reqFilter.status) params.status = reqFilter.status;
    if (reqFilter.q) params.q = reqFilter.q;
    return api.get('/report-cards/print-requests', { params })
      .then(res => {
        setRequests(res.data.requests || []);
        setCanApprovePrints(!!res.data.canApprove);
      })
      .catch(() => { /* surfaced when the panel is opened */ })
      .finally(() => setRequestsLoading(false));
  }, [reqFilter.status, reqFilter.q]);

  useEffect(() => { loadRequests(); }, [loadRequests]);

  // ---------- scope ----------

  const sectionOptions = useMemo(() => {
    const entry = classes.grades.find(g => String(g.grade) === String(filters.grade));
    return entry ? entry.sections : [];
  }, [classes.grades, filters.grade]);

  const scopeParams = useMemo(() => {
    const params = {};
    if (filters.grade) params.grade = Number(filters.grade);
    if (filters.section) params.section = filters.section;
    // `*` is the explicit read-only "all years" view: leave the parameter out.
    // Any concrete year — including the legacy empty year — is sent, so the
    // server never has to guess which scope was meant.
    if (filters.academicYear !== '*') params.academicYear = filters.academicYear;
    return params;
  }, [filters.grade, filters.section, filters.academicYear]);

  const loadOverview = useCallback(() => {
    return api.get('/report-cards/overview', { params: scopeParams })
      .then(res => setOverview(res.data))
      .catch(() => setOverview(null));
  }, [scopeParams]);

  const loadCards = useCallback(() => {
    if (!filters.grade) {
      setCards([]);
      setLoading(false);
      return Promise.resolve();
    }
    setLoading(true);
    const params = { ...scopeParams, includeMissing: 1 };
    if (filters.status) params.status = filters.status;
    if (debouncedQ) params.q = debouncedQ;
    return api.get('/report-cards', { params })
      .then(res => {
        setCards(res.data.cards || []);
        setError('');
      })
      .catch(e => {
        setError(e.response?.data?.error || 'Could not load report cards. The list below may be incomplete.');
        setCards([]);
      })
      .finally(() => setLoading(false));
  }, [filters.grade, filters.status, scopeParams, debouncedQ]);

  const refresh = useCallback(() => Promise.all([loadCards(), loadOverview()]), [loadCards, loadOverview]);

  useEffect(() => { loadCards(); }, [loadCards]);
  useEffect(() => { loadOverview(); }, [loadOverview]);
  useEffect(() => { setPage(1); }, [filters.grade, filters.section, filters.academicYear, filters.status, debouncedQ, pageSize]);

  // Settings preview: the real first card of the class, so the preview shows
  // genuine data rather than a mock report.
  useEffect(() => {
    if (!showSettings) return undefined;
    const first = cards.find(c => !c.missing);
    if (!first) { setSettingsPreview(null); return undefined; }
    let cancelled = false;
    api.get(`/report-cards/${first._id}`)
      .then(res => { if (!cancelled) setSettingsPreview(res.data.presentation || null); })
      .catch(() => { if (!cancelled) setSettingsPreview(null); });
    return () => { cancelled = true; };
  }, [showSettings, cards]);

  // ---------- derived ----------

  const pageRows = useMemo(() => {
    const start = (page - 1) * pageSize;
    return cards.slice(start, start + pageSize);
  }, [cards, page, pageSize]);

  const totalPages = Math.max(1, Math.ceil(cards.length / pageSize));

  // A refresh can shorten the list under the current page (publishing, deleting a
  // filter, a new search). Keep the page inside the real range.
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const activeChips = useMemo(() => {
    const chips = [];
    if (filters.academicYear === '*') chips.push({ key: 'academicYear', label: 'All academic years' });
    else if (filters.academicYear) chips.push({ key: 'academicYear', label: `Year ${filters.academicYear}` });
    else if (classes.hasBlankYear) chips.push({ key: 'academicYear', label: 'No academic year recorded' });
    if (filters.grade) chips.push({ key: 'grade', label: `Grade ${filters.grade}` });
    if (filters.section) chips.push({ key: 'section', label: `Section ${filters.section}` });
    if (filters.status) chips.push({ key: 'status', label: filters.status === 'published' ? 'Published only' : 'Drafts only' });
    if (debouncedQ) chips.push({ key: 'q', label: `Search “${debouncedQ}”` });
    return chips;
  }, [filters.academicYear, filters.grade, filters.section, filters.status, debouncedQ, classes.hasBlankYear]);

  const pendingRequestCount = requests.filter(r => r.status === 'pending' && !r.printedAt).length;
  const classLabel = filters.grade
    ? `Grade ${filters.grade}${filters.section ? ` · Section ${filters.section}` : ' · All sections'}`
    : 'No class selected';
  const yearLabel = filters.academicYear === '*'
    ? 'All academic years'
    : (filters.academicYear || 'No academic year recorded');
  // Generating and publishing need one year. The all-years view is for reading
  // and exporting only.
  const yearLocked = filters.academicYear === '*';

  // ---------- filter actions ----------

  const setFilter = (key, value) => {
    setFilters(f => {
      const next = { ...f, [key]: value };
      // Changing the grade invalidates a section that may not exist there.
      if (key === 'grade') next.section = '';
      return next;
    });
  };

  const resetFilters = () => {
    setFilters({ grade: '', section: '', academicYear: classes.currentAcademicYear || '', status: '', q: '' });
  };

  const clearChip = (key) => {
    if (key === 'q') setFilters(f => ({ ...f, q: '' }));
    else if (key === 'grade') setFilters(f => ({ ...f, grade: '', section: '' }));
    else if (key === 'academicYear') setFilters(f => ({ ...f, academicYear: classes.currentAcademicYear || '' }));
    else setFilters(f => ({ ...f, [key]: '' }));
  };

  // ---------- generation wizard ----------

  const openWizard = () => {
    if (!filters.grade) { flash('error', 'Select a grade first — a report card is generated per class.'); return; }
    if (yearLocked) { flash('error', 'Choose a specific academic year before generating drafts. “All academic years” is a read-only view.'); return; }
    setWizard({ step: 1, preview: null, result: null, running: false, error: '', issuesOnly: false });
  };

  const runValidation = async () => {
    setWizard(w => (w ? { ...w, step: 2, error: '', preview: null } : w));
    try {
      const res = await api.get('/report-cards/preview', { params: scopeParams });
      setWizard(w => (w ? { ...w, step: 3, preview: res.data } : w));
    } catch (e) {
      // If the dialog was closed while validating, stay closed instead of
      // popping it back open with a stale error.
      setWizard(w => (w ? { ...w, step: 1, error: e.response?.data?.error || 'Could not validate the class data.' } : w));
    }
  };

  const runGeneration = async () => {
    setWizard(w => (w ? { ...w, step: 4, running: true, error: '', result: null } : w));
    try {
      const res = await api.post('/report-cards/generate', scopeParams);
      setWizard(w => (w ? { ...w, step: 5, running: false, result: res.data } : w));
      const out = res.data;
      const parts = [];
      if (out.created) parts.push(`${out.created} created`);
      if (out.updated) parts.push(`${out.updated} updated`);
      if (out.pendingCorrections) parts.push(`${out.pendingCorrections} correction${out.pendingCorrections === 1 ? '' : 's'} awaiting review`);
      flash('success', parts.length ? `Drafts generated: ${parts.join(', ')}.` : 'Generation finished; no snapshots needed to change.');
      refresh();
    } catch (e) {
      setWizard(w => (w ? { ...w, step: 4, running: false, error: e.response?.data?.error || 'Generation failed. No records were left partially written.' } : w));
    }
  };

  // ---------- publication ----------

  const openPublishDialog = async (mode) => {
    if (!filters.grade) { flash('error', 'Select a grade first.'); return; }
    if (yearLocked) { flash('error', 'Choose a specific academic year before publishing. “All academic years” is a read-only view.'); return; }
    setPublishDialog({ mode, busy: false, result: null, error: '', summary: overview });
    try {
      const res = await api.get('/report-cards/overview', { params: scopeParams });
      setPublishDialog(d => (d ? { ...d, summary: res.data } : d));
    } catch { /* keep the cached summary */ }
  };

  const runPublish = async () => {
    const mode = publishDialog.mode;
    setPublishDialog(d => (d ? { ...d, busy: true, error: '' } : d));
    try {
      const res = await api.post('/report-cards/publish-class', {
        ...scopeParams,
        status: mode === 'unpublish' ? 'unpublish' : 'publish'
      });
      setPublishDialog(d => (d ? { ...d, busy: false, result: res.data } : d));
      const out = res.data;
      if (mode === 'unpublish') {
        flash('success', `${out.unpublished} report card(s) withdrawn from family view. Snapshots preserved.`);
      } else if (out.blocked) {
        flash('error', `${out.published} published, ${out.blocked} blocked by validation.`);
      } else {
        flash('success', `${out.published} report card(s) published.`);
      }
      refresh();
    } catch (e) {
      setPublishDialog(d => (d ? { ...d, busy: false, error: e.response?.data?.error || 'Could not update the class.' } : d));
    }
  };

  const toggleStatus = async (card) => {
    if (card.missing) return;
    const go = card.status === 'published' ? 'unpublish' : 'publish';
    if (go === 'unpublish' && !window.confirm(`Withdraw ${card.studentName}’s report card from the family portal?\n\nThe snapshot and comments are preserved; families will no longer see it.`)) return;
    setBusy(`${go}-${card._id}`);
    try {
      const res = await api.post(`/report-cards/${card._id}/${go}`);
      if (res.data.alreadyInState) flash('success', 'This card was already in that state.');
      else flash('success', go === 'publish' ? 'Report card published.' : 'Report card moved back to draft.');
      refresh();
    } catch (e) {
      flash('error', e.response?.data?.error || 'Could not update this card.');
    } finally {
      setBusy('');
    }
  };

  // ---------- cards ----------

  const openView = async (card) => {
    if (!card || card.missing) return;
    setViewing({ card, presentation: null, loading: true, reasons: [], pendingSummary: [] });
    try {
      const res = await api.get(`/report-cards/${card._id}`);
      setViewing(v => (v ? {
        card: res.data.card || card,
        presentation: res.data.presentation || null,
        loading: false,
        reasons: res.data.attentionReasons || [],
        pendingSummary: res.data.pendingSummary || []
      } : v));
    } catch (e) {
      setViewing(null);
      flash('error', e.response?.data?.error || 'Could not open this report card.');
    }
  };

  const openComments = (card) => {
    setEditing(card);
    setComments({
      classTeacherComment: card.classTeacherComment || '',
      principalComment: card.principalComment || '',
      extracurricular: card.extracurricular || '',
      awards: card.awards || ''
    });
    const existing = new Map((card.subjectTeacherComments || []).map(c => [String(c.subjectId), c.comment || '']));
    setSubjectComments((card.subjects || []).map(s => ({
      subjectId: String(s.subjectId || s.name),
      subjectName: s.name || '',
      comment: existing.get(String(s.subjectId)) || ''
    })));
    setCommentsDirty(false);
  };

  const closeComments = () => {
    if (commentsDirty && !window.confirm('Discard the unsaved comment changes?')) return;
    setEditing(null);
    setCommentsDirty(false);
  };

  const saveComments = async () => {
    setBusy('comments');
    try {
      await api.patch(`/report-cards/${editing._id}`, {
        ...comments,
        subjectTeacherComments: subjectComments.filter(s => s.subjectId && s.comment.trim())
      });
      flash('success', 'Comments saved. Regenerating the class will preserve them.');
      setEditing(null);
      setCommentsDirty(false);
      loadCards();
    } catch (e) {
      flash('error', e.response?.data?.error || 'Could not save the comments.');
    } finally {
      setBusy('');
    }
  };

  const openRevisions = async (card) => {
    if (!card || card.missing) return;
    setRevisions({ card, loading: true, data: null, error: '' });
    try {
      const res = await api.get(`/report-cards/${card._id}/revisions`);
      setRevisions(r => (r ? { card, loading: false, data: res.data, error: '' } : r));
    } catch (e) {
      setRevisions(r => (r ? { card, loading: false, data: null, error: e.response?.data?.error || 'Could not load the snapshot history.' } : r));
    }
  };

  const applyPending = async () => {
    const card = revisions?.card;
    if (!card) return;
    if (!window.confirm('Apply the proposed numbers to this published report card?\n\nThe version currently visible to families is archived in the snapshot history first.')) return;
    setBusy(`apply-${card._id}`);
    try {
      await api.post(`/report-cards/${card._id}/apply-pending`, {});
      flash('success', 'Correction applied. The previous published snapshot was archived.');
      await openRevisions(card);
      refresh();
    } catch (e) {
      flash('error', e.response?.data?.error || 'Could not apply the correction.');
    } finally {
      setBusy('');
    }
  };

  const discardPending = async () => {
    const card = revisions?.card;
    if (!card) return;
    if (!window.confirm('Discard the proposed correction and keep the published card unchanged?')) return;
    setBusy(`discard-${card._id}`);
    try {
      await api.post(`/report-cards/${card._id}/discard-pending`, {});
      flash('success', 'Proposed correction discarded. The published card was not touched.');
      await openRevisions(card);
      refresh();
    } catch (e) {
      flash('error', e.response?.data?.error || 'Could not discard the correction.');
    } finally {
      setBusy('');
    }
  };

  // ---------- printing ----------

  // The newest useful print request for a card: an approved one wins, then a
  // pending one, then a rejected one (so the requester can try again).
  const printRequestFor = (card) => {
    const forCard = requests.filter(r => String(r.cardId || '') === String(card?._id) && !r.printedAt);
    return forCard.find(r => r.status === 'approved')
      || forCard.find(r => r.status === 'pending')
      || forCard.find(r => r.status === 'rejected')
      || null;
  };

  const doPrint = async (card) => {
    const request = requests.find(r => String(r.cardId || '') === String(card._id) && r.status === 'approved' && !r.printedAt);
    if (request) {
      try { await api.post(`/report-cards/print-requests/${request._id}/print`); }
      catch { /* the browser dialog still opens; the stamp is best-effort */ }
    }
    window.print();
    setTimeout(loadRequests, 400);
  };

  const requestPrint = async (card) => {
    setBusy(`req-${card._id}`);
    try {
      await api.post('/report-cards/print-request', { cardId: card._id, reason: 'Single report card' });
      flash('success', 'Print request filed — the coordinator or the director will approve it.');
      loadRequests();
    } catch (e) {
      flash('error', e.response?.data?.error || 'Could not file the print request.');
    } finally {
      setBusy('');
    }
  };

  const decidePrint = async (request, decision) => {
    setBusy(`dec-${request._id}`);
    try {
      await api.post(`/report-cards/print-requests/${request._id}/decide`, { decision });
      flash('success', decision === 'approved' ? 'Print request approved.' : 'Print request rejected.');
      loadRequests();
    } catch (e) {
      flash('error', e.response?.data?.error || 'Could not decide this request.');
    } finally {
      setBusy('');
    }
  };

  const markPrinted = async (request) => {
    setBusy(`printed-${request._id}`);
    try {
      await api.post(`/report-cards/print-requests/${request._id}/print`);
      flash('success', 'Marked as printed.');
      loadRequests();
    } catch (e) {
      flash('error', e.response?.data?.error || 'Could not mark this request as printed.');
    } finally {
      setBusy('');
    }
  };

  // ---------- print settings ----------

  const saveTemplate = async () => {
    setBusy('template');
    try {
      const res = await api.put('/report-cards/template', template);
      const next = { ...EMPTY_TEMPLATE, ...(res.data.template || {}) };
      setTemplate(next);
      setSavedTemplate(next);
      flash('success', 'Print settings saved. New previews and printouts use them.');
    } catch (e) {
      flash('error', e.response?.data?.error || 'Could not save the print settings.');
    } finally {
      setBusy('');
    }
  };

  const toggleSettings = () => {
    if (showSettings && dirtyTemplate && !window.confirm('Close print settings and discard the unsaved changes?')) return;
    if (showSettings && dirtyTemplate) {
      setTemplate(savedTemplate || EMPTY_TEMPLATE);
    }
    setShowSettings(s => !s);
  };

  // ---------- export ----------

  const exportInventory = async () => {
    if (!filters.grade) { flash('error', 'Select a class before exporting its inventory.'); return; }
    setBusy('export');
    try {
      const params = { ...scopeParams };
      if (filters.status) params.status = filters.status;
      if (debouncedQ) params.q = debouncedQ;
      const res = await api.get('/report-cards/export', { params, responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      const yearPart = filters.academicYear === '*' ? 'all-years' : (filters.academicYear || 'no-year');
      a.download = `report-card-inventory-${[filters.grade, filters.section, yearPart].filter(Boolean).join('-') || 'school'}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      flash('success', 'Inventory exported as CSV.');
    } catch (e) {
      flash('error', e.response?.data?.error || 'Could not export the inventory.');
    } finally {
      setBusy('');
    }
  };

  // ---------- row rendering ----------

  const rowActions = (card) => {
    if (card.missing) {
      return [{ label: 'Generate drafts for this class', disabled: !canManage, onClick: openWizard }];
    }
    const items = [
      { label: 'View report card', onClick: () => openView(card) },
      { label: 'Edit comments', onClick: () => openComments(card) }
    ];
    if (card.needsAttention) {
      items.push({ label: 'Review validation issues', onClick: () => setIssuesFor({ card, reasons: card.attentionReasons || [] }) });
    }
    if ((card.revision || 1) > 1 || card.pendingSnapshotAt) {
      items.push({ label: 'Snapshot history', onClick: () => openRevisions(card) });
    }
    if (canManage) {
      items.push({ divider: true });
      items.push({
        label: card.status === 'published' ? 'Unpublish' : 'Publish',
        danger: card.status === 'published',
        disabled: busy === `publish-${card._id}` || busy === `unpublish-${card._id}`,
        onClick: () => toggleStatus(card)
      });
    }
    return items;
  };

  const renderPreview = (entry) => (
    <ReportCardDocument report={entry.presentation} rawCard={entry.card} />
  );

  // ---------- wizard body ----------

  const renderWizard = () => {
    if (!wizard) return null;
    const p = wizard.preview;
    const noStudents = p && p.students === 0;
    const stepLabels = ['Scope', 'Validate', 'Results', 'Generate', 'Summary'];

    return (
      <>
        <ol className="rc-steps" aria-label="Generate drafts progress">
          {stepLabels.map((label, i) => {
            const n = i + 1;
            const state = wizard.step === n ? 'current' : wizard.step > n ? 'done' : 'todo';
            return (
              <li key={label} className={`rc-step rc-step--${state}`}>
                <span className="rc-step__num">{state === 'done' ? '✓' : n}</span>
                <span className="rc-step__label">{label}</span>
              </li>
            );
          })}
        </ol>

        {wizard.error && <div className="rc-alert rc-alert--error" role="alert">{wizard.error}</div>}

        {wizard.step === 1 && (
          <div className="rc-wizard-body">
            <p className="rc-lead">
              Drafts are recalculated from the school’s recorded marks, pass rules and attendance by the
              authoritative academic service. Comments already written are preserved.
            </p>
            <dl className="rc-detail-list">
              <div><dt>Academic year</dt><dd>{yearLabel}</dd></div>
              <div><dt>Grade</dt><dd>Grade {filters.grade}</dd></div>
              <div><dt>Section</dt><dd>{filters.section || 'All sections'}</dd></div>
              <div><dt>Eligible students</dt><dd>{overview ? overview.students : '—'}</dd></div>
              <div><dt>Existing report cards</dt><dd>{overview ? overview.withCards : '—'}</dd></div>
              <div><dt>Published (never overwritten)</dt><dd>{overview ? overview.published : '—'}</dd></div>
            </dl>
            <p className="rc-hint">
              The next step validates the class data and shows exactly what will be created, regenerated or
              skipped. Nothing is written until you confirm.
            </p>
          </div>
        )}

        {wizard.step === 2 && (
          <div className="rc-wizard-body rc-wizard-loading" role="status" aria-live="polite">
            <div className="rc-spinner" aria-hidden="true" />
            <p className="rc-lead">Validating academic data for the selected class…</p>
            <ul className="rc-checklist">
              <li>Required marks for every configured subject</li>
              <li>Subject assignments for the grade and stream</li>
              <li>Pass rules and attendance for the academic year</li>
              <li>Existing drafts, published cards and comment history</li>
            </ul>
          </div>
        )}

        {wizard.step === 3 && p && (
          <div className="rc-wizard-body">
            <div className="rc-mini-stats">
              <div><span>Students</span><b>{p.students}</b></div>
              <div><span>New drafts</span><b>{p.created}</b></div>
              <div><span>Regenerated</span><b>{p.updated}</b></div>
              <div><span>Unchanged</span><b>{p.unchanged}</b></div>
              <div><span>Published protected</span><b>{p.publishedProtected}</b></div>
              <div><span>Blocked</span><b>{p.skipped}</b></div>
              <div><span>Needs review</span><b>{p.needsReview}</b></div>
            </div>

            {p.publishedProtected > 0 && (
              <div className="rc-alert rc-alert--warning">
                {p.publishedProtected} published report card(s) would change. They will <strong>not</strong> be
                overwritten: the new numbers are saved as a proposed correction for explicit review.
              </div>
            )}
            {p.skipped > 0 && (
              <div className="rc-alert rc-alert--error">
                {p.skipped} student(s) cannot be generated because required data is missing. They are listed below.
              </div>
            )}

            <label className="rc-check rc-check--inline">
              <input
                type="checkbox"
                checked={wizard.issuesOnly}
                onChange={e => setWizard(w => ({ ...w, issuesOnly: e.target.checked }))}
              />
              Only show students with issues
            </label>

            <div className="rc-table-wrap rc-table-wrap--modal">
              <table className="rc-table rc-table--compact">
                <thead>
                  <tr><th>Student</th><th>Action</th><th>Average</th><th>Validation</th></tr>
                </thead>
                <tbody>
                  {(p.details || [])
                    .filter(d => !wizard.issuesOnly || (d.issues && d.issues.length) || (d.blocking && d.blocking.length))
                    .map(d => (
                      <tr key={d.studentId}>
                        <td>{d.studentName}<div className="rc-subtle">{d.studentId}</div></td>
                        <td><span className={`rc-badge rc-badge-${d.action === 'skipped' || d.action === 'failed' ? 'red' : d.action === 'pending_correction' ? 'amber' : 'gray'}`}>
                          {d.action === 'created' ? 'Create' : d.action === 'updated' ? 'Regenerate' : d.action === 'unchanged' ? 'Unchanged'
                            : d.action === 'pending_correction' ? 'Correction' : d.action === 'skipped' ? 'Skipped' : 'Failed'}
                        </span></td>
                        <td>{fmt(d.average)}</td>
                        <td className="rc-cell-issues">
                          {[...(d.blocking || []), ...(d.issues || [])].length === 0
                            ? <span className="rc-ok">Ready</span>
                            : [...(d.blocking || []), ...(d.issues || [])].map((issue, i) => <div key={i}>{issue}</div>)}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
            {noStudents && <div className="rc-alert rc-alert--warning">No students are enrolled in this class yet.</div>}
          </div>
        )}

        {wizard.step === 4 && (
          <div className="rc-wizard-body">
            {wizard.running ? (
              <div className="rc-wizard-loading" role="status" aria-live="polite">
                <div className="rc-progress rc-progress--indeterminate"><span /></div>
                <p className="rc-lead">Generating and preserving snapshots… This runs on the server and may take a moment for a full class.</p>
              </div>
            ) : (
              <>
                <div className="rc-alert rc-alert--warning">
                  This will create or refresh <strong>{p ? p.created + p.updated : 0}</strong> draft snapshot(s) for
                  Grade {filters.grade}{filters.section ? ` ${filters.section}` : ''}, {yearLabel}.
                  Published cards are protected; their numbers never change without an explicit correction.
                </div>
                <button className="rc-btn rc-btn-primary rc-btn--lg" onClick={runGeneration}>
                  Generate {p ? p.created + p.updated : 0} draft(s)
                </button>
              </>
            )}
          </div>
        )}

        {wizard.step === 5 && wizard.result && (
          <div className="rc-wizard-body">
            <div className="rc-mini-stats">
              <div><span>Created</span><b>{wizard.result.created}</b></div>
              <div><span>Regenerated</span><b>{wizard.result.updated}</b></div>
              <div><span>Unchanged</span><b>{wizard.result.unchanged}</b></div>
              <div><span>Skipped</span><b>{wizard.result.skipped}</b></div>
              <div><span>Comments preserved</span><b>{wizard.result.commentsPreserved}</b></div>
              <div><span>Corrections pending</span><b>{wizard.result.pendingCorrections}</b></div>
            </div>
            {wizard.result.failures?.length > 0 && (
              <div className="rc-alert rc-alert--error">
                <strong>{wizard.result.failures.length} student(s) failed.</strong> Their previous snapshots were left untouched.
                <ul>
                  {wizard.result.failures.map(f => <li key={f.studentId}>{f.studentName} — {f.error}</li>)}
                </ul>
              </div>
            )}
            {wizard.result.pendingCorrections > 0 && (
              <div className="rc-alert rc-alert--warning">
                {wizard.result.pendingCorrections} published card(s) have a proposed correction waiting. Open the card’s
                snapshot history to compare and apply it.
              </div>
            )}
            {wizard.result.needsReview > 0 && (
              <p className="rc-hint">{wizard.result.needsReview} draft(s) need review before publication. Use “Review validation issues” on the row.</p>
            )}
          </div>
        )}
      </>
    );
  };

  const wizardFooter = () => {
    if (!wizard) return null;
    const close = () => setWizard(null);
    if (wizard.step === 1) {
      return (
        <div className="rc-modal-actions">
          <button className="rc-btn" onClick={close}>Cancel</button>
          <button className="rc-btn rc-btn-primary" onClick={runValidation}>Validate class data</button>
        </div>
      );
    }
    if (wizard.step === 3) {
      const canGo = wizard.preview && wizard.preview.students > 0;
      return (
        <div className="rc-modal-actions">
          <button className="rc-btn" onClick={() => setWizard(w => ({ ...w, step: 1 }))}>Back</button>
          <button className="rc-btn rc-btn-primary" disabled={!canGo} onClick={() => setWizard(w => ({ ...w, step: 4 }))}>
            Continue to generate
          </button>
        </div>
      );
    }
    if (wizard.step === 4 && !wizard.running) {
      return (
        <div className="rc-modal-actions">
          <button className="rc-btn" onClick={() => setWizard(w => ({ ...w, step: 3 }))}>Back</button>
          <button className="rc-btn rc-btn-primary" onClick={runGeneration}>Confirm generation</button>
        </div>
      );
    }
    if (wizard.step === 5) {
      return (
        <div className="rc-modal-actions">
          <button className="rc-btn rc-btn-primary" onClick={close}>Done</button>
        </div>
      );
    }
    return null;
  };

  // ---------- render ----------

  return (
    <div className="reportcards-page">
      <section className="rc-hero" aria-labelledby="rc-title">
        <div className="rc-hero__content">
          <div className="rc-kicker">Academic records</div>
          <h1 className="rc-hero__title" id="rc-title">Report Cards</h1>
          <p className="rc-hero__subtitle">Generate, review, publish, and preserve official student academic records.</p>
          <div className="rc-hero__meta">
            <span className="rc-meta-pill">
              <span className="rc-meta-pill__label">Academic year</span>
              <span className="rc-meta-pill__value">{yearLabel}</span>
            </span>
            <span className="rc-meta-pill">
              <span className="rc-meta-pill__label">Class</span>
              <span className="rc-meta-pill__value">{classLabel}</span>
            </span>
            {overview && (
              <span className="rc-meta-pill">
                <span className="rc-meta-pill__label">Records</span>
                <span className="rc-meta-pill__value">{overview.withCards} of {overview.students}</span>
              </span>
            )}
          </div>
        </div>

        <div className="rc-hero__actions">
          <div className="rc-actions">
            {canManage && (
              <button
                type="button"
                className="rc-btn rc-btn-primary"
                onClick={openWizard}
                disabled={!filters.grade || yearLocked}
                title={yearLocked
                  ? 'Choose a specific academic year first. “All academic years” is a read-only view.'
                  : filters.grade ? 'Validate the class, then generate or regenerate its draft snapshots.' : 'Select a grade first.'}
              >
                Generate drafts
              </button>
            )}
            {canManage && (
              <button type="button" className="rc-btn" onClick={toggleSettings} aria-expanded={showSettings}>
                Print settings
              </button>
            )}
            <button
              type="button"
              className="rc-btn"
              onClick={() => setShowRequests(s => !s)}
              aria-expanded={showRequests}
              title="Requests to print a report card on paper. Separate from generating or publishing."
            >
              Print requests{pendingRequestCount > 0 ? <span className="rc-count">{pendingRequestCount}</span> : null}
            </button>
            <button
              type="button"
              className="rc-btn"
              onClick={exportInventory}
              disabled={!filters.grade || busy === 'export'}
              title="Download the filtered snapshot inventory as CSV."
            >
              {busy === 'export' ? 'Exporting…' : 'Export inventory'}
            </button>
          </div>

          {canManage && (
            <div className="rc-actions rc-actions--publication">
              <span className="rc-actions__label">Publication</span>
              <button
                type="button"
                className="rc-btn"
                onClick={() => openPublishDialog('publish')}
                disabled={!filters.grade || yearLocked}
                title={yearLocked
                  ? 'Choose a specific academic year first. Publication never spans years.'
                  : 'Make every valid draft in this class visible to students and families.'}
              >
                Publish class
              </button>
              <button
                type="button"
                className="rc-btn rc-btn--danger-ghost"
                onClick={() => openPublishDialog('unpublish')}
                disabled={!filters.grade || yearLocked}
                title={yearLocked
                  ? 'Choose a specific academic year first. Publication never spans years.'
                  : 'Withdraw the class from family view. Snapshots are never deleted.'}
              >
                Unpublish class
              </button>
            </div>
          )}
        </div>
      </section>

      <section className="rc-stats" aria-label="Report card overview">
        <StatCard
          label="Total students"
          value={overview ? overview.students : '—'}
          detail={overview ? overview.progressText : 'Select a class to see eligible students.'}
        />
        <StatCard
          label="Drafts generated"
          value={overview ? overview.drafts : '—'}
          detail={overview ? `${overview.ready} ready for publication` : 'Draft snapshots in this scope.'}
          tone="blue"
        />
        <StatCard
          label="Ready for publication"
          value={overview ? overview.ready : '—'}
          detail="A subset of drafts that passed the stored validation."
          tone="teal"
        />
        <StatCard
          label="Published"
          value={overview ? overview.published : '—'}
          detail="Visible in the student and family portals."
          tone="green"
        />
        <StatCard
          label="Needs attention"
          value={overview ? overview.needsAttention : '—'}
          detail={overview
            ? [overview.pendingCorrections ? `${overview.pendingCorrections} proposed correction(s)` : '', `${overview.notGenerated} not generated`].filter(Boolean).join(' · ')
            : 'Missing data or unresolved issues.'}
          tone="amber"
        />
      </section>

      {showSettings && (
        <section className="rc-panel rc-settings" aria-labelledby="rc-settings-title">
          <header className="rc-panel__header">
            <div>
              <h2 className="rc-panel__title" id="rc-settings-title">Print settings</h2>
              <p className="rc-panel__subtitle">These are the settings the report renderer actually reads. Changes never alter a stored snapshot.</p>
            </div>
            <div className="rc-panel__header-actions">
              {dirtyTemplate && <span className="rc-chip rc-chip--warn">Unsaved changes</span>}
              <button type="button" className="rc-btn rc-btn--sm" onClick={toggleSettings}>Close</button>
            </div>
          </header>
          <div className="rc-settings__body">
            <div className="rc-settings__form">
              <div className="rc-field">
                <label htmlFor="rc-template-title">Report title</label>
                <input
                  id="rc-template-title"
                  value={template.title || ''}
                  maxLength={120}
                  onChange={e => setTemplate({ ...template, title: e.target.value })}
                />
              </div>

              <fieldset className="rc-fieldset">
                <legend>Included sections</legend>
                <div className="rc-toggle-grid">
                  {TEMPLATE_TOGGLES.map(([key, label]) => (
                    <label key={key} className="rc-check">
                      <input
                        type="checkbox"
                        checked={!!template[key]}
                        onChange={e => setTemplate({ ...template, [key]: e.target.checked })}
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
              </fieldset>

              <div className="rc-field-row">
                <div className="rc-field">
                  <label htmlFor="rc-paper">Paper size</label>
                  <select id="rc-paper" value={template.paperSize} onChange={e => setTemplate({ ...template, paperSize: e.target.value })}>
                    <option value="a4">A4</option>
                    <option value="letter">Letter</option>
                  </select>
                </div>
                <div className="rc-field">
                  <label htmlFor="rc-orientation">Orientation</label>
                  <select id="rc-orientation" value={template.orientation} onChange={e => setTemplate({ ...template, orientation: e.target.value })}>
                    <option value="portrait">Portrait</option>
                    <option value="landscape">Landscape</option>
                  </select>
                </div>
                <div className="rc-field">
                  <label htmlFor="rc-margin">Margins</label>
                  <select id="rc-margin" value={template.margin} onChange={e => setTemplate({ ...template, margin: e.target.value })}>
                    <option value="narrow">Narrow (8 mm)</option>
                    <option value="normal">Normal (14 mm)</option>
                    <option value="wide">Wide (22 mm)</option>
                  </select>
                </div>
              </div>

              <div className="rc-field-row">
                <div className="rc-field">
                  <label htmlFor="rc-header-note">Header note</label>
                  <input id="rc-header-note" value={template.headerNote || ''} maxLength={240} onChange={e => setTemplate({ ...template, headerNote: e.target.value })} />
                </div>
                <div className="rc-field">
                  <label htmlFor="rc-footer-note">Footer note</label>
                  <input id="rc-footer-note" value={template.footerNote || ''} maxLength={240} onChange={e => setTemplate({ ...template, footerNote: e.target.value })} />
                </div>
              </div>

              <p className="rc-hint">
                Logo, school identity and the verification reference come from the school profile and the stored snapshot —
                they are not editable here because the renderer reads them from those records.
              </p>

              <div className="rc-modal-actions">
                <button
                  type="button"
                  className="rc-btn"
                  disabled={!dirtyTemplate || busy === 'template'}
                  onClick={() => setTemplate(savedTemplate || EMPTY_TEMPLATE)}
                >
                  Discard changes
                </button>
                <button type="button" className="rc-btn rc-btn-primary" onClick={saveTemplate} disabled={!dirtyTemplate || busy === 'template'}>
                  {busy === 'template' ? 'Saving…' : 'Save settings'}
                </button>
              </div>
            </div>

            <div className="rc-settings__preview">
              <div className="rc-settings__preview-head">
                <span>Live preview</span>
                {settingsPreview && <span className="rc-chip">Uses stored snapshot values</span>}
              </div>
              {settingsPreview ? (
                <div className="rc-settings__paper">
                  {renderPreview({ presentation: { ...settingsPreview, template: { ...template } }, card: null })}
                </div>
              ) : (
                <div className="rc-settings__placeholder">
                  Generate a draft for this class to preview the document with real academic data.
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {showRequests && (
        <section className="rc-panel" aria-labelledby="rc-requests-title">
          <header className="rc-panel__header">
            <div>
              <h2 className="rc-panel__title" id="rc-requests-title">Print requests</h2>
              <p className="rc-panel__subtitle">
                Paper fulfilment only. Generating a digital report card and publishing it are separate operations.
              </p>
            </div>
            <div className="rc-panel__header-actions">
              <button type="button" className="rc-btn rc-btn--sm" onClick={() => setShowRequests(false)}>Close</button>
            </div>
          </header>
          <div className="rc-filters rc-filters--compact">
            <div className="rc-filter">
              <label className="rc-filter__label" htmlFor="rc-req-status">Request status</label>
              <select
                id="rc-req-status"
                className="rc-filter__select"
                value={reqFilter.status}
                onChange={e => setReqFilter(f => ({ ...f, status: e.target.value }))}
              >
                <option value="">All requests</option>
                <option value="pending">Pending</option>
                <option value="approved">Approved</option>
                <option value="rejected">Rejected</option>
              </select>
            </div>
            <div className="rc-filter rc-filter--grow">
              <label className="rc-filter__label" htmlFor="rc-req-q">Search</label>
              <input
                id="rc-req-q"
                className="rc-filter__input"
                placeholder="Requester or reason"
                value={reqFilter.q}
                onChange={e => setReqFilter(f => ({ ...f, q: e.target.value }))}
              />
            </div>
          </div>
          {requestsLoading ? (
            <div className="rc-skeleton rc-skeleton--rows" aria-hidden="true"><span /><span /><span /></div>
          ) : requests.length === 0 ? (
            <div className="rc-empty rc-empty--inset">
              <div className="rc-empty__title">No print requests</div>
              <div className="rc-empty__subtitle">Staff who cannot print directly can file a request from a report card’s preview.</div>
            </div>
          ) : (
            <div className="rc-table-wrap">
              <table className="rc-table">
                <thead>
                  <tr>
                    <th>Request</th><th>Student / scope</th><th>Requested by</th><th>Requested</th>
                    <th>Decision</th><th>Printed</th><th aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {requests.map(r => (
                    <tr key={r._id}>
                      <td data-label="Request"><span className="rc-mono">{String(r._id).slice(-8).toUpperCase()}</span></td>
                      <td data-label="Student / scope">
                        {r.card ? (
                          <>
                            <div className="rc-cell-strong">{r.card.studentName}</div>
                            <div className="rc-subtle">
                              Grade {r.card.grade}{r.card.section ? ` · ${r.card.section}` : ''} · {r.card.academicYear || 'No year'}
                              {' · '}
                              <span className={r.card.status === 'published' ? 'rc-ok' : 'rc-warn'}>
                                {r.card.status === 'published' ? 'Published' : 'Draft'}
                              </span>
                            </div>
                          </>
                        ) : (
                          <>
                            <div className="rc-cell-strong">Grade {r.grade ?? '—'}{r.section ? ` · ${r.section}` : ''}</div>
                            <div className="rc-subtle">{r.academicYear || 'No year'} · whole class</div>
                          </>
                        )}
                      </td>
                      <td data-label="Requested by">
                        <div>{r.requesterName || '—'}</div>
                        <div className="rc-subtle">{r.requesterRole || ''}</div>
                      </td>
                      <td data-label="Requested">{fmtDate(r.createdAt)}</td>
                      <td data-label="Decision">
                        <span className={`rc-badge rc-badge-${r.status === 'approved' ? 'green' : r.status === 'rejected' ? 'red' : 'amber'}`}>
                          {r.status === 'approved' ? 'Approved' : r.status === 'rejected' ? 'Rejected' : 'Pending'}
                        </span>
                        {r.decidedByName && <div className="rc-subtle">{r.decidedByName}</div>}
                      </td>
                      <td data-label="Printed">
                        {r.printedAt
                          ? <span className="rc-badge rc-badge-slate">Printed {fmtDate(r.printedAt)}</span>
                          : <span className="rc-subtle">—</span>}
                      </td>
                      <td data-label="Actions" className="rc-cell-actions">
                        <RowMenu
                          title="Request actions"
                          items={[
                            r.cardId ? { label: 'Open report card', onClick: () => openView({ _id: r.cardId, ...r.card }) } : null,
                            canApprovePrints && r.status === 'pending' ? { label: 'Approve', onClick: () => decidePrint(r, 'approved') } : null,
                            canApprovePrints && r.status === 'pending' ? { label: 'Reject', danger: true, onClick: () => decidePrint(r, 'rejected') } : null,
                            r.status === 'approved' && !r.printedAt ? { label: 'Mark as printed', onClick: () => markPrinted(r) } : null
                          ].filter(Boolean)}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      <section className="rc-panel" aria-labelledby="rc-list-title">
        <header className="rc-panel__header">
          <div>
            <h2 className="rc-panel__title" id="rc-list-title">Student report cards</h2>
            <p className="rc-panel__subtitle">
              {filters.grade
                ? `${classLabel} · ${yearLabel}`
                : 'Choose a class to see its students and their report-card status.'}
            </p>
          </div>
          {overview && filters.grade && !yearLocked && (
            <div className="rc-progress-block">
              <div className="rc-progress"><span style={{ width: `${overview.progressPct}%` }} /></div>
              <span className="rc-progress__label">{overview.progressText}</span>
            </div>
          )}
        </header>

        <div className="rc-filters">
          <div className="rc-filter">
            <label className="rc-filter__label" htmlFor="rc-year">Academic year</label>
            <select id="rc-year" className="rc-filter__select" value={filters.academicYear} onChange={e => setFilter('academicYear', e.target.value)}>
              {classes.academicYears.map(y => <option key={y} value={y}>{y}</option>)}
              {(classes.hasBlankYear || classes.academicYears.length === 0) && (
                <option value="">No academic year recorded</option>
              )}
              <option value="*">All academic years (read-only)</option>
            </select>
          </div>
          <div className="rc-filter">
            <label className="rc-filter__label" htmlFor="rc-grade">Grade</label>
            <select id="rc-grade" className="rc-filter__select" value={filters.grade} onChange={e => setFilter('grade', e.target.value)}>
              <option value="">Select a grade</option>
              {classes.grades.map(g => (
                <option key={g.grade} value={g.grade}>Grade {g.grade} · {g.students} student{g.students === 1 ? '' : 's'}</option>
              ))}
            </select>
          </div>
          <div className="rc-filter">
            <label className="rc-filter__label" htmlFor="rc-section">Section</label>
            <select
              id="rc-section"
              className="rc-filter__select"
              value={filters.section}
              onChange={e => setFilter('section', e.target.value)}
              disabled={!filters.grade || sectionOptions.length === 0}
            >
              <option value="">All sections</option>
              {sectionOptions.map(s => <option key={s.section} value={s.section}>Section {s.section} · {s.students}</option>)}
            </select>
          </div>
          <div className="rc-filter">
            <label className="rc-filter__label" htmlFor="rc-status">Status</label>
            <select id="rc-status" className="rc-filter__select" value={filters.status} onChange={e => setFilter('status', e.target.value)}>
              <option value="">All statuses</option>
              <option value="draft">Drafts</option>
              <option value="published">Published</option>
            </select>
          </div>
          <div className="rc-filter rc-filter--grow">
            <label className="rc-filter__label" htmlFor="rc-search">Student search</label>
            <input
              id="rc-search"
              className="rc-filter__input"
              placeholder="Name or student ID"
              value={filters.q}
              onChange={e => setFilter('q', e.target.value)}
            />
          </div>
          <button type="button" className="rc-btn rc-btn--sm rc-filter__reset" onClick={resetFilters}>
            Reset filters
          </button>
        </div>

        {activeChips.length > 0 && (
          <div className="rc-chips" aria-label="Active filters">
            {activeChips.map(chip => (
              chip.key === 'academicYear' ? (
                <span key={chip.key} className="rc-chip rc-chip--static" title="Academic year context — change it in the filter above.">
                  {chip.label}
                </span>
              ) : (
                <button key={chip.key} type="button" className="rc-chip" onClick={() => clearChip(chip.key)} title="Remove this filter">
                  {chip.label}<span aria-hidden="true">×</span>
                </button>
              )
            ))}
          </div>
        )}

        {error ? (
          <div className="rc-empty rc-empty--inset" role="alert">
            <div className="rc-empty__title">Report cards could not be loaded</div>
            <div className="rc-empty__subtitle">{error}</div>
            <button type="button" className="rc-btn" onClick={() => { setError(''); refresh(); }}>Try again</button>
          </div>
        ) : !filters.grade ? (
          <div className="rc-empty">
            <div className="rc-empty__title">Select a class to begin</div>
            <div className="rc-empty__subtitle">
              Choose a grade and section to view eligible students, generate drafts, and manage publication.
            </div>
          </div>
        ) : loading ? (
          <div className="rc-skeleton rc-skeleton--table" aria-hidden="true">
            {Array.from({ length: 6 }, (_, i) => <span key={i} />)}
          </div>
        ) : cards.length === 0 ? (
          <div className="rc-empty">
            <div className="rc-empty__title">
              {filters.status || debouncedQ ? 'No matching students' : 'No report cards yet'}
            </div>
            <div className="rc-empty__subtitle">
              {filters.status || debouncedQ
                ? 'No records match the current filters. Clear the filters to see the whole class.'
                : 'Generate draft report cards for the selected class and academic year to begin reviewing student academic records.'}
            </div>
            {(filters.status || debouncedQ) ? (
              <button type="button" className="rc-btn" onClick={resetFilters}>Clear filters</button>
            ) : canManage ? (
              <button type="button" className="rc-btn rc-btn-primary" onClick={openWizard}>Generate drafts</button>
            ) : null}
          </div>
        ) : (
          <>
            {overview && overview.withCards === 0 && overview.students > 0 && (
              <div className="rc-empty rc-empty--inset rc-first-run">
                <div className="rc-empty__title">No report cards yet</div>
                <div className="rc-empty__subtitle">
                  Generate draft report cards for the selected class and academic year to begin reviewing student academic records.
                </div>
                {canManage && (
                  <button type="button" className="rc-btn rc-btn--primary" onClick={openWizard}>Generate drafts</button>
                )}
              </div>
            )}
            <div className="rc-table-wrap">
              <table className="rc-table">
                <thead>
                  <tr>
                    <th>Student</th>
                    <th>Student ID</th>
                    <th>Grade / Section</th>
                    <th className="rc-num">Academic average</th>
                    <th className="rc-num">Rank</th>
                    <th>Attendance</th>
                    <th>Report-card status</th>
                    <th>Last generated</th>
                    <th aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {pageRows.map(card => {
                    const rowKey = card._id || `missing-${card.studentId}`;
                    const avatar = card.profileImage ? assetUrl(card.profileImage) : '';
                    return (
                      <tr key={rowKey} className={card.missing ? 'rc-row--missing' : ''}>
                        <td data-label="Student">
                          <div className="rc-student">
                            <span className="rc-avatar" aria-hidden="true">
                              {avatar ? <img src={avatar} alt="" /> : initialsOf(card.studentName)}
                            </span>
                            <span className="rc-cell-strong">{card.studentName || '—'}</span>
                          </div>
                        </td>
                        <td data-label="Student ID"><span className="rc-mono">{card.studentId || '—'}</span></td>
                        <td data-label="Grade / Section">
                          {card.grade ?? '—'}{card.section ? ` · ${card.section}` : ''}
                        </td>
                        <td data-label="Academic average" className="rc-num">
                          {card.missing ? '—' : fmt(card.evaluationAverage, 1)}
                          {!card.missing && card.overallAverage !== null && card.overallAverage !== card.evaluationAverage && (
                            <div className="rc-subtle">total {fmt(card.overallAverage, 1)}</div>
                          )}
                        </td>
                        <td data-label="Rank" className="rc-num">{card.missing ? '—' : (card.rank ?? '—')}</td>
                        <td data-label="Attendance">
                          {!card.missing && card.attendance && card.attendance.rate !== null && card.attendance.rate !== undefined
                            ? `${card.attendance.rate}%`
                            : '—'}
                          {!card.missing && card.attendance && card.attendance.total
                            ? <div className="rc-subtle">{card.attendance.present}/{card.attendance.total} present</div>
                            : null}
                        </td>
                        <td data-label="Report-card status">
                          <StatusBadge card={card} />
                          {card.pendingSnapshotAt && <div className="rc-badge rc-badge-amber rc-badge--sub">Correction pending</div>}
                          {card.missing && <div className="rc-subtle">Eligible student</div>}
                        </td>
                        <td data-label="Last generated">
                          {card.missing ? '—' : fmtDate(card.lastGeneratedAt || card.updatedAt || card.createdAt)}
                        </td>
                        <td data-label="Actions" className="rc-cell-actions">
                          <RowMenu title={`Actions for ${card.studentName || 'student'}`} items={rowActions(card)} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="rc-pagination">
              <span className="rc-subtle">
                Showing {cards.length === 0 ? 0 : (page - 1) * pageSize + 1}–{Math.min(page * pageSize, cards.length)} of {cards.length}
              </span>
              <div className="rc-pagination__controls">
                <label className="rc-subtle" htmlFor="rc-page-size">Rows</label>
                <select id="rc-page-size" className="rc-filter__select rc-filter__select--sm" value={pageSize} onChange={e => setPageSize(Number(e.target.value))}>
                  {PAGE_SIZES.map(n => <option key={n} value={n}>{n}</option>)}
                </select>
                <button type="button" className="rc-btn rc-btn--sm" disabled={page <= 1} onClick={() => setPage(p => Math.max(1, p - 1))}>Previous</button>
                <span className="rc-subtle">Page {page} of {totalPages}</span>
                <button type="button" className="rc-btn rc-btn--sm" disabled={page >= totalPages} onClick={() => setPage(p => Math.min(totalPages, p + 1))}>Next</button>
              </div>
            </div>
          </>
        )}
      </section>

      {/* ---------- toasts ---------- */}
      {toast && (
        <div className={`rc-toast rc-toast--${toast.kind}`} role={toast.kind === 'error' ? 'alert' : 'status'}>
          <span>{toast.text}</span>
          <button type="button" onClick={() => setToast(null)} aria-label="Dismiss notification">×</button>
        </div>
      )}

      {/* ---------- generate wizard ---------- */}
      <Modal
        open={!!wizard}
        onClose={() => setWizard(null)}
        title="Generate draft report cards"
        maxWidth={900}
        footer={wizardFooter()}
      >
        {renderWizard()}
      </Modal>

      {/* ---------- publish / unpublish ---------- */}
      <Modal
        open={!!publishDialog}
        onClose={() => { if (!publishDialog?.busy) setPublishDialog(null); }}
        title={publishDialog?.mode === 'unpublish' ? 'Unpublish class' : 'Publish class'}
        maxWidth={620}
      >
        {publishDialog && (
          <div className="rc-dialog">
            {publishDialog.result ? (
              <>
                <div className={`rc-alert ${publishDialog.mode === 'unpublish' ? 'rc-alert--warning' : publishDialog.result.blocked ? 'rc-alert--error' : 'rc-alert--success'}`}>
                  {publishDialog.mode === 'unpublish'
                    ? `${publishDialog.result.unpublished} report card(s) withdrawn from family view.`
                    : `${publishDialog.result.published} report card(s) are now published.`}
                </div>
                <div className="rc-mini-stats">
                  <div><span>Changed</span><b>{publishDialog.result.modified}</b></div>
                  <div><span>Already in state</span><b>{publishDialog.result.alreadyInState}</b></div>
                  <div><span>Blocked by validation</span><b>{publishDialog.result.blocked}</b></div>
                  <div><span>Students without cards</span><b>{publishDialog.result.withoutCards}</b></div>
                </div>
                {publishDialog.result.blocked > 0 && (
                  <p className="rc-hint">Blocked cards keep their draft state and their data. Resolve their validation issues, then publish again.</p>
                )}
                {publishDialog.mode === 'publish' && publishDialog.result.withoutCards > 0 && (
                  <p className="rc-hint">{publishDialog.result.withoutCards} eligible student(s) have no report card and were not published.</p>
                )}
                <div className="rc-modal-actions">
                  <button type="button" className="rc-btn rc-btn-primary" onClick={() => setPublishDialog(null)}>Done</button>
                </div>
              </>
            ) : (
              <>
                {publishDialog.error && <div className="rc-alert rc-alert--error" role="alert">{publishDialog.error}</div>}
                <p className="rc-lead">
                  {publishDialog.mode === 'unpublish'
                    ? 'Withdrawing makes these records invisible in the student and family portals. Snapshots, comments and audit history are preserved — nothing is deleted.'
                    : 'Publishing makes eligible report cards available through the authorised student and family interfaces.'}
                </p>
                <dl className="rc-detail-list">
                  <div><dt>Academic year</dt><dd>{yearLabel}</dd></div>
                  <div><dt>Class</dt><dd>Grade {filters.grade}{filters.section ? ` · Section ${filters.section}` : ' · All sections'}</dd></div>
                  <div><dt>Eligible students</dt><dd>{publishDialog.summary ? publishDialog.summary.students : '—'}</dd></div>
                  <div><dt>Report cards generated</dt><dd>{publishDialog.summary ? publishDialog.summary.withCards : '—'}</dd></div>
                  <div>
                    <dt>{publishDialog.mode === 'unpublish' ? 'Currently published' : 'Drafts in scope'}</dt>
                    <dd>{publishDialog.summary ? (publishDialog.mode === 'unpublish' ? publishDialog.summary.published : publishDialog.summary.drafts) : '—'}</dd>
                  </div>
                  {publishDialog.mode === 'publish' && (
                    <div>
                      <dt>Will be published</dt>
                      <dd>{publishDialog.summary ? Math.max(0, publishDialog.summary.drafts - publishDialog.summary.blocked) : '—'}</dd>
                    </div>
                  )}
                  <div><dt>Blocked by validation</dt><dd>{publishDialog.summary ? publishDialog.summary.blocked : '—'}</dd></div>
                  <div><dt>Students without a card</dt><dd>{publishDialog.summary ? publishDialog.summary.notGenerated : '—'}</dd></div>
                </dl>
                {publishDialog.mode === 'publish' && publishDialog.summary && publishDialog.summary.drafts > publishDialog.summary.ready && (
                  <div className="rc-alert rc-alert--warning">
                    {publishDialog.summary.drafts - publishDialog.summary.ready} draft(s) still carry review notes (for example missing
                    attendance). They have no blocking errors, so they will be published. Review the list first if the term is not complete.
                  </div>
                )}
                {publishDialog.mode === 'publish' && publishDialog.summary && publishDialog.summary.blocked > 0 && (
                  <div className="rc-alert rc-alert--error">
                    {publishDialog.summary.blocked} draft(s) have blocking validation errors and will be skipped, keeping their draft state.
                  </div>
                )}
                <div className="rc-modal-actions">
                  <button type="button" className="rc-btn" onClick={() => setPublishDialog(null)} disabled={publishDialog.busy}>Cancel</button>
                  <button
                    type="button"
                    className={`rc-btn ${publishDialog.mode === 'unpublish' ? 'rc-btn--danger' : 'rc-btn-primary'}`}
                    onClick={runPublish}
                    disabled={publishDialog.busy || !publishDialog.summary}
                  >
                    {publishDialog.busy
                      ? (publishDialog.mode === 'unpublish' ? 'Withdrawing…' : 'Publishing…')
                      : (publishDialog.mode === 'unpublish' ? 'Confirm unpublish' : 'Confirm publish')}
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </Modal>

      {/* ---------- preview ---------- */}
      <Modal
        open={!!viewing}
        onClose={() => setViewing(null)}
        title={viewing ? `${viewing.card.studentName || 'Report card'}${viewing.card.status === 'published' ? ' · Published' : ' · Draft'}` : 'Report card'}
        maxWidth={980}
      >
        {viewing && (
          <div className="rc-preview">
            {viewing.loading ? (
              <div className="rc-skeleton rc-skeleton--rows"><span /><span /><span /></div>
            ) : (
              <>
                <div className={`rc-alert ${viewing.card.status === 'published' ? 'rc-alert--success' : 'rc-alert--warning'} rc-no-print`}>
                  {viewing.card.status === 'published'
                    ? 'Published — this is the version visible to the student and their family.'
                    : viewing.card.publishedAt
                      ? 'Unpublished — historically published, currently withdrawn from family view. The snapshot is preserved.'
                      : 'Draft — not visible to students or families. Printing here does not publish it.'}
                </div>

                {viewing.reasons?.length > 0 && (
                  <div className="rc-alert rc-alert--warning rc-no-print">
                    <strong>Needs attention</strong>
                    <ul>{viewing.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
                  </div>
                )}

                {viewing.pendingSummary?.length > 0 && (
                  <div className="rc-alert rc-alert--error rc-no-print">
                    <strong>A proposed correction is waiting.</strong> The numbers below are what families currently see.
                    <button type="button" className="rc-btn rc-btn--sm" onClick={() => { setViewing(null); openRevisions(viewing.card); }}>Review snapshot history</button>
                  </div>
                )}

                {renderPreview(viewing)}

                <div className="rc-modal-actions rc-no-print">
                  {canManage ? (
                    <button type="button" className="rc-btn rc-btn-primary" onClick={() => doPrint(viewing.card)}>Print</button>
                  ) : (() => {
                    const request = printRequestFor(viewing.card);
                    if (request && request.status === 'approved') {
                      return <button type="button" className="rc-btn rc-btn-primary" onClick={() => doPrint(viewing.card)}>Print</button>;
                    }
                    if (request && request.status === 'pending') {
                      return <span className="rc-subtle">Waiting for print approval…</span>;
                    }
                    if (request && request.status === 'rejected') {
                      return (
                        <button
                          type="button"
                          className="rc-btn"
                          onClick={() => requestPrint(viewing.card)}
                          disabled={busy === `req-${viewing.card._id}`}
                          title="The previous request was rejected. You may file a new one."
                        >
                          Request approval again
                        </button>
                      );
                    }
                    return (
                      <button type="button" className="rc-btn" onClick={() => requestPrint(viewing.card)} disabled={busy === `req-${viewing.card._id}`}>
                        Request approval to print
                      </button>
                    );
                  })()}
                  <button type="button" className="rc-btn" onClick={() => { setViewing(null); openComments(viewing.card); }}>Edit comments</button>
                  {((viewing.card.revision || 1) > 1 || viewing.card.pendingSnapshot) && (
                    <button type="button" className="rc-btn" onClick={() => { setViewing(null); openRevisions(viewing.card); }}>Snapshot history</button>
                  )}
                  <button type="button" className="rc-btn" onClick={() => setViewing(null)}>Close</button>
                </div>
              </>
            )}
          </div>
        )}
      </Modal>

      {/* ---------- comments ---------- */}
      <Modal
        open={!!editing}
        onClose={closeComments}
        title={`Comments — ${editing?.studentName || ''}`}
        maxWidth={640}
      >
        {editing && (
          <div className="rc-dialog">
            <p className="rc-hint">
              Comments are attached to this snapshot and preserved by every regeneration.
              They are not part of the academic calculation.
            </p>
            {[['classTeacherComment', 'Class teacher comment'], ['principalComment', 'Principal comment'],
              ['extracurricular', 'Extracurricular'], ['awards', 'Awards']].map(([key, label]) => (
              <div className="rc-field" key={key}>
                <label htmlFor={`rc-comment-${key}`}>{label}</label>
                <textarea
                  id={`rc-comment-${key}`}
                  rows={key === 'classTeacherComment' || key === 'principalComment' ? 3 : 2}
                  maxLength={800}
                  value={comments[key]}
                  onChange={e => { setComments({ ...comments, [key]: e.target.value }); setCommentsDirty(true); }}
                />
              </div>
            ))}
            {subjectComments.length > 0 && (
              <fieldset className="rc-fieldset">
                <legend>Subject teacher comments</legend>
                <div className="rc-stack">
                  {subjectComments.map((s, i) => (
                    <div className="rc-field" key={s.subjectId}>
                      <label htmlFor={`rc-subject-comment-${i}`}>{s.subjectName}</label>
                      <input
                        id={`rc-subject-comment-${i}`}
                        value={s.comment}
                        maxLength={500}
                        placeholder="Optional subject remark"
                        onChange={e => {
                          setSubjectComments(list => list.map((x, j) => (j === i ? { ...x, comment: e.target.value } : x)));
                          setCommentsDirty(true);
                        }}
                      />
                    </div>
                  ))}
                </div>
              </fieldset>
            )}
            <div className="rc-modal-actions">
              <button type="button" className="rc-btn" onClick={closeComments}>Cancel</button>
              <button type="button" className="rc-btn rc-btn-primary" onClick={saveComments} disabled={busy === 'comments'}>
                {busy === 'comments' ? 'Saving…' : 'Save comments'}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* ---------- snapshot history / correction ---------- */}
      <Modal
        open={!!revisions}
        onClose={() => setRevisions(null)}
        title={`Snapshot history — ${revisions?.card?.studentName || ''}`}
        maxWidth={760}
      >
        {revisions && (
          <div className="rc-dialog">
            {revisions.loading ? (
              <div className="rc-skeleton rc-skeleton--rows"><span /><span /><span /></div>
            ) : revisions.error ? (
              <div className="rc-alert rc-alert--error" role="alert">{revisions.error}</div>
            ) : revisions.data ? (
              <>
                <div className="rc-detail-list rc-detail-list--tight">
                  <div><dt>Current revision</dt><dd>{revisions.data.card.revision || 1}</dd></div>
                  <div><dt>Status</dt><dd>{revisions.data.card.status === 'published' ? 'Published' : 'Draft'}</dd></div>
                  <div><dt>Archived revisions</dt><dd>{revisions.data.revisions.length}</dd></div>
                </div>

                {revisions.data.pending && (
                  <div className="rc-alert rc-alert--error">
                    <strong>Proposed correction · {fmtDateTime(revisions.data.pending.at)}</strong>
                    {revisions.data.pending.byName ? ` by ${revisions.data.pending.byName}` : ''}
                    <ul className="rc-change-list">
                      {(revisions.data.pending.summary || []).map((c, i) => <li key={i}>{c}</li>)}
                    </ul>
                    <details className="rc-diff">
                      <summary>Preview the proposed version</summary>
                      <div className="rc-diff__paper">
                        <ReportCardDocument
                          rawCard={{
                            ...revisions.data.card,
                            ...revisions.data.pending.snapshot,
                            status: 'draft',
                            publishedAt: null,
                            publishedByName: ''
                          }}
                        />
                      </div>
                    </details>
                    {canManage && (
                      <div className="rc-modal-actions">
                        <button type="button" className="rc-btn" onClick={discardPending} disabled={busy === `discard-${revisions.card._id}`}>
                          Discard correction
                        </button>
                        <button type="button" className="rc-btn rc-btn-primary" onClick={applyPending} disabled={busy === `apply-${revisions.card._id}`}>
                          {busy === `apply-${revisions.card._id}` ? 'Applying…' : 'Apply correction'}
                        </button>
                      </div>
                    )}
                  </div>
                )}

                <div className="rc-revisions">
                  <div className="rc-revisions__item rc-revisions__item--current">
                    <div className="rc-revisions__head">
                      <span className="rc-badge rc-badge-blue">Revision {revisions.data.card.revision || 1} · current</span>
                    </div>
                    <div className="rc-subtle">
                      Evaluation average {fmt(revisions.data.current.evaluationAverage, 1)} ·
                      {' '}rank {revisions.data.current.rank ?? '—'} ·
                      {' '}result {revisions.data.current.result || '—'}
                    </div>
                  </div>
                  {revisions.data.revisions.length === 0 ? (
                    <div className="rc-empty rc-empty--inset">
                      <div className="rc-empty__title">No superseded snapshots</div>
                      <div className="rc-empty__subtitle">This card has not been regenerated since it was first created.</div>
                    </div>
                  ) : revisions.data.revisions.map(rev => (
                    <div className="rc-revisions__item" key={`${rev.revision}-${rev.createdAt}`}>
                      <div className="rc-revisions__head">
                        <span className="rc-badge rc-badge-gray">Revision {rev.revision}</span>
                        <span className="rc-subtle">{fmtDateTime(rev.createdAt)}{rev.byName ? ` · ${rev.byName}` : ''}</span>
                      </div>
                      {rev.reason && <div className="rc-subtle">{rev.reason}</div>}
                      {rev.changes?.length > 0 ? (
                        <ul className="rc-change-list">{rev.changes.map((c, i) => <li key={i}>{c}</li>)}</ul>
                      ) : (
                        <div className="rc-subtle">No field-level summary was recorded.</div>
                      )}
                    </div>
                  ))}
                </div>
                <div className="rc-modal-actions">
                  <button type="button" className="rc-btn" onClick={() => setRevisions(null)}>Close</button>
                </div>
              </>
            ) : null}
          </div>
        )}
      </Modal>

      {/* ---------- validation issues ---------- */}
      <Modal
        open={!!issuesFor}
        onClose={() => setIssuesFor(null)}
        title={`Validation issues — ${issuesFor?.card?.studentName || ''}`}
        maxWidth={560}
      >
        {issuesFor && (
          <div className="rc-dialog">
            <StatusBadge card={issuesFor.card} />
            {issuesFor.reasons.length === 0 ? (
              <p className="rc-lead">No blocking issues were recorded for this snapshot.</p>
            ) : (
              <ul className="rc-change-list">{issuesFor.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
            )}
            <p className="rc-hint">
              Regenerating the class recalculates this snapshot from the current marks. Comments are preserved,
              and a published card is never overwritten without an explicit correction.
            </p>
            <div className="rc-modal-actions">
              <button type="button" className="rc-btn" onClick={() => setIssuesFor(null)}>Close</button>
              {canManage && (
                <button type="button" className="rc-btn rc-btn-primary" onClick={() => { setIssuesFor(null); openWizard(); }}>
                  Regenerate class
                </button>
              )}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
